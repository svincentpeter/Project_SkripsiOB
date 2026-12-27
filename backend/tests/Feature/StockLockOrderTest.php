<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\ProductBatch;
use App\Services\Accounting\OpeningDirectSyncService;
use App\Services\AccountingEngine;
use App\Services\Inventory\GoodsReceiptService;
use App\Services\Inventory\PurchaseReturnService;
use App\Services\Inventory\StockOpnameService;
use App\Services\JournalDraft;
use App\Services\Pos\CartLines;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use PDOException;
use Tests\Concerns\CreatesPosFixtures;
use Tests\TestCase;

/**
 * Urutan kunci baris stok terhadap transaksi lain (koneksi kedua "side"). Tanpa DatabaseTransactions: koneksi kedua
 * harus melihat baris yang sudah di-commit, dan test opname butuh read view yang dibuat setelah fixture ter-commit.
 * Transaksi koneksi utama di-rollback sendiri; baris yang di-commit lewat side dihapus di tearDown. Setiap commit side
 * menjaga Σ nilai FIFO − saldo 1-104 tetap (modal 0, atau batch + jurnal dalam satu commit), jadi test lain yang
 * berjalan bersamaan di DB test yang sama tidak melihat selisih.
 */
class StockLockOrderTest extends TestCase
{
    use CreatesPosFixtures;

    /** @var array<int, int> */
    private array $sideProducts = [];

    /** @var array<int, int> */
    private array $sideJournals = [];

    private int $lockTimeout = 50;

    protected function setUp(): void
    {
        parent::setUp();
        config(['database.connections.side' => config('database.connections.'.config('database.default'))]);
        $this->lockTimeout = (int) DB::selectOne('SELECT @@SESSION.innodb_lock_wait_timeout AS t')->t;
    }

    protected function tearDown(): void
    {
        while (DB::transactionLevel() > 0) {
            DB::rollBack();
        }
        DB::statement('SET SESSION innodb_lock_wait_timeout = '.$this->lockTimeout);
        $side = DB::connection('side');
        while ($side->transactionLevel() > 0) {
            $side->rollBack();
        }
        $side->transaction(function () use ($side) {
            $side->table('journal_items')->whereIn('journal_entry_id', $this->sideJournals)->delete();
            $side->table('journal_entries')->whereIn('id', $this->sideJournals)->delete();
            $side->table('stock_movements')->whereIn('product_id', $this->sideProducts)->delete();
            $side->table('product_batches')->whereIn('product_id', $this->sideProducts)->delete();
            $side->table('products')->whereIn('id', $this->sideProducts)->delete();
        });
        DB::purge('side');
        parent::tearDown();
    }

    /** Jalankan $fn di koneksi side sebagai koneksi default (model & engine ikut), lalu commit. */
    private function onSide(callable $fn): mixed
    {
        $previous = DB::getDefaultConnection();
        DB::setDefaultConnection('side');
        try {
            return DB::transaction($fn);
        } finally {
            DB::setDefaultConnection($previous);
        }
    }

    private function sideProduct(array $batches): Product
    {
        $product = $this->makeProduct(1000000, $batches);
        $this->sideProducts[] = $product->id;

        return $product;
    }

    private function sideJournal(string $debit, string $credit, float $amount): void
    {
        $this->sideJournals[] = (new JournalDraft())
            ->debit($debit, $amount, 'Fixture StockLockOrderTest')
            ->credit($credit, $amount, 'Fixture StockLockOrderTest')
            ->post(app(AccountingEngine::class), 'TEST_ALIGN', 'TEST-LOCK-ORDER', 'Fixture StockLockOrderTest')
            ->id;
    }

    /**
     * Retur/pembatalan GR hanya mengunci batch produk GR itu. Dulu filter purchase_id (tanpa indeks) memindai seluruh
     * tabel dengan kunci next-key, sehingga batch produk lain yang dikunci checkout membuatnya menunggu (dan deadlock).
     */
    public function test_purchase_return_and_cancel_do_not_lock_other_products_batches(): void
    {
        $other = $this->onSide(fn () => $this->sideProduct([[1, 0, '2026-08-01']]));
        $side = DB::connection('side');

        DB::beginTransaction();
        $product = $this->makeProduct(800000, [[0, 450000, '2026-08-01']]);
        $receive = fn () => $this->postJson('/api/v1/inventory/restock', [
            'product_id' => $product->id, 'quantity' => 2, 'batch_cost' => 500000, 'purchase_date' => '2026-09-20',
            'source_name' => 'Toko Grosir', 'payment_method' => 'TUNAI',
        ])->assertCreated()->json('data.purchase.id');
        $returned = $receive();
        $cancelled = $receive();

        $side->beginTransaction();
        $side->table('product_batches')->where('product_id', $other->id)->lockForUpdate()->get();
        DB::statement('SET SESSION innodb_lock_wait_timeout = 1');

        $service = app(PurchaseReturnService::class);
        $user = auth()->user();
        $this->assertSame(1, $service->returnGoods($returned, 1, 'Ban cacat produksi', null, $user)['return']->quantity);
        $this->assertSame('BATAL', $service->cancel($cancelled, 'Salah input faktur', $user)['purchase']->status);
    }

    /**
     * Opname mengunci produk lebih dulu lalu membaca nilai "sebelum" secara terkini. Penjualan yang commit setelah
     * read view transaksi opname terbentuk tidak boleh dijurnal lagi ke 5-102.
     */
    public function test_opname_does_not_journal_a_sale_committed_after_its_snapshot_again(): void
    {
        $product = $this->onSide(function () {
            $product = $this->sideProduct([[2, 100000, '2026-07-01'], [2, 120000, '2026-08-01']]);
            $this->sideJournal('1-104', '3-101', 440000);

            return $product;
        });

        DB::beginTransaction();
        DB::select('select count(*) from product_batches'); // read view transaksi opname terbentuk di sini

        // Penjualan 1 unit di kasir lain: lapisan tertua 100rb, HPP dijurnal oleh penjualan itu sendiri.
        $this->onSide(function () use ($product) {
            ProductBatch::where('product_id', $product->id)->orderBy('purchase_date')->first()->decrement('remaining_qty');
            Product::whereKey($product->id)->decrement('product_quantity');
            $this->sideJournal('5-101', '1-104', 100000);
        });

        // Fisik 2: satu unit hilang lagi (lapisan 100rb yang tersisa), selisih nilai opname tepat 100rb.
        $out = app(StockOpnameService::class)->adjust([['product_id' => $product->id, 'physical_qty' => 2]], null, null);

        $this->assertSame(-1, $out['adjustments'][0]['difference']);
        $journal = $this->journalByAccount($out['reference'], 'STOCK_OPNAME');
        $this->assertEquals(100000, $journal['5-102']['debit']);
        $this->assertEquals(100000, $journal['1-104']['credit']);
    }

    /**
     * Nomor OPN dibaca lewat indeks stock_movements.reference_id. Tanpa indeks, SELECT … FOR UPDATE memindai seluruh
     * tabel dan menunggu setiap mutasi stok yang belum commit (checkout, retur, GR), lalu ikut menjadi korban deadlock.
     */
    public function test_opname_number_does_not_wait_for_other_uncommitted_stock_movements(): void
    {
        $other = $this->onSide(fn () => $this->sideProduct([[1, 0, '2026-08-01']]));
        $side = DB::connection('side');
        $side->beginTransaction();
        $side->table('stock_movements')->insert([
            'product_id' => $other->id, 'movement_type' => 'KELUAR', 'quantity' => 1, 'balance_after' => 0,
            'reference_type' => 'TEST', 'reference_id' => 'AAA-LOCK-TEST', 'created_at' => now(), 'updated_at' => now(),
        ]);

        DB::beginTransaction();
        $product = $this->makeProduct(800000, [[2, 0, '2026-08-01']]);
        DB::statement('SET SESSION innodb_lock_wait_timeout = 1');

        $out = app(StockOpnameService::class)->adjust([['product_id' => $product->id, 'physical_qty' => 1]], null, null);

        $this->assertStringStartsWith('OPN-', $out['reference']);
        $this->assertSame(-1, $out['adjustments'][0]['difference']);
    }

    /**
     * Checkout mengunci produk keranjang urut id, sama dengan void, retur dan opname. Keranjang [B, A] yang menunggu A
     * tidak boleh sudah memegang B (dua urutan berlawanan = deadlock).
     */
    public function test_checkout_locks_cart_products_in_id_order(): void
    {
        [$a, $b] = $this->onSide(fn () => [
            $this->sideProduct([[5, 0, '2026-08-01']]),
            $this->sideProduct([[5, 0, '2026-08-01']]),
        ]);
        $side = DB::connection('side');
        $side->beginTransaction();
        $side->table('products')->where('id', $a->id)->lockForUpdate()->first();

        DB::beginTransaction();
        DB::statement('SET SESSION innodb_lock_wait_timeout = 1');
        try {
            CartLines::build([$this->productLine($b), $this->productLine($a)]);
            $this->fail('Checkout tidak menunggu kunci produk A.');
        } catch (QueryException $e) {
            $this->assertStringContainsString('Lock wait timeout', $e->getMessage());
        }

        // Transaksi utama masih terbuka: kunci yang sudah didapat tetap dipegang. B harus masih bebas.
        $this->assertNotEmpty($side->select('SELECT id FROM products WHERE id = ? FOR UPDATE NOWAIT', [$b->id]));
    }

    /**
     * GoodsReceiptService::receiveMany() mengunci seluruh produk urut id menaik SEBELUM mengambil nomor GR.
     * Masukan [B, A] (higherId lalu lowerId) yang menunggu kunci A tidak boleh sudah mengunci B atau nomor GR.
     */
    public function test_goods_receipt_receive_many_locks_products_in_ascending_id_order(): void
    {
        [$a, $b] = $this->onSide(fn () => [
            $this->sideProduct([[2, 0, '2026-08-01']]),
            $this->sideProduct([[2, 0, '2026-08-01']]),
        ]);
        $this->assertLessThan($b->id, $a->id);

        $side = DB::connection('side');
        $side->beginTransaction();
        $side->table('products')->where('id', $a->id)->lockForUpdate()->first();

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });

        DB::beginTransaction();
        DB::statement('SET SESSION innodb_lock_wait_timeout = 1');
        try {
            app(GoodsReceiptService::class)->receiveMany([
                'source_name' => 'Supplier Lock Test',
                'purchase_date' => '2026-09-20',
                'payment_method' => 'TEMPO',
                'items' => [
                    ['product_id' => $b->id, 'quantity' => 1, 'batch_cost' => 0],
                    ['product_id' => $a->id, 'quantity' => 1, 'batch_cost' => 0],
                ],
            ], null);
            $this->fail('receiveMany tidak menunggu kunci produk A.');
        } catch (PDOException $e) {
            $this->assertStringContainsString('Lock wait timeout', $e->getMessage());
            $this->assertStringContainsString('`products`', strtolower($e->getMessage()));
            $this->assertStringContainsString('order by `id` asc for update', strtolower($e->getMessage()));
        }

        // B harus masih bebas karena receiveMany mengunci urut id menaik (A dulu, baru B) sebelum DocumentNumber GR.
        $this->assertNotEmpty($side->select('SELECT id FROM products WHERE id = ? FOR UPDATE NOWAIT', [$b->id]));

        // Nomor GR (`purchases ... for update`) belum boleh disentuh sebelum kunci produk selesai.
        $lockQueries = array_values(array_filter($queries, fn ($sql) => str_contains($sql, 'for update')));
        $this->assertEmpty(array_filter($lockQueries, fn ($sql) => str_contains($sql, '`purchases`')));
    }

    /**
     * OpeningDirectSyncService::deleteInventoryBatch() harus mengunci Product lebih dulu baru ProductBatch
     * (urutan kunci global), bukan kebalikannya (ProductBatch → Product).
     */
    public function test_opening_direct_sync_delete_inventory_batch_locks_product_before_batch(): void
    {
        [$product, $batch] = $this->onSide(function () {
            $product = $this->sideProduct([[0, 0, '2026-08-01']]);
            $batch = ProductBatch::create([
                'product_id' => $product->id,
                'batch_code' => 'BATCH-AWAL-LOCK-'.uniqid(),
                'source_name' => OpeningDirectSyncService::SOURCE_MARKER,
                'purchase_date' => '2026-08-01',
                'batch_cost' => 0,
                'initial_qty' => 3,
                'remaining_qty' => 3,
                'branch_id' => 3,
            ]);
            $product->update(['product_quantity' => 3, 'stok_awal' => 3]);

            return [$product, $batch];
        });

        $side = DB::connection('side');
        $side->beginTransaction();
        $side->table('products')->where('id', $product->id)->lockForUpdate()->first();

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });

        DB::beginTransaction();
        DB::statement('SET SESSION innodb_lock_wait_timeout = 1');
        try {
            app(OpeningDirectSyncService::class)->deleteInventoryBatch($batch->id, null);
            $this->fail('deleteInventoryBatch tidak menunggu kunci produk.');
        } catch (PDOException $e) {
            $this->assertStringContainsString('Lock wait timeout', $e->getMessage());
            $this->assertStringContainsString('`products`', strtolower($e->getMessage()));
            $this->assertStringContainsString('for update', strtolower($e->getMessage()));
        }

        // Batch harus masih bebas karena Product dikunci lebih dulu sebelum ProductBatch.
        $this->assertNotEmpty($side->select('SELECT id FROM product_batches WHERE id = ? FOR UPDATE NOWAIT', [$batch->id]));

        $lockQueries = array_values(array_filter($queries, fn ($sql) => str_contains($sql, 'for update')));
        $this->assertEmpty(array_filter($lockQueries, fn ($sql) => str_contains($sql, '`product_batches`')));
    }
}
