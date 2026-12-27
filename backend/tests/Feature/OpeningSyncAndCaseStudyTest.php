<?php

namespace Tests\Feature;

use App\Exceptions\PosRuleException;
use App\Models\Customer;
use App\Models\JournalEntry;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use App\Services\Accounting\OpeningDirectSyncService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Uji end-to-end studi kasus Toko Ban:
 * Input Rincian Draft (Batch FIFO per tanggal masuk + Buku Pembantu Piutang + Buku Pembantu Utang)
 * → Tombol "Sinkron ke COA" → 1 Jurnal Pembuka → Transaksi POS FIFO + Pelunasan Piutang oleh Kasir
 * → Verifikasi Buku Besar, Neraca Saldo, Laba Rugi, dan Neraca sesuai SAK EMKM.
 */
class OpeningSyncAndCaseStudyTest extends TestCase
{
    use DatabaseTransactions;

    private User $owner;

    private User $kasir;

    protected function setUp(): void
    {
        parent::setUp();
        // Bersihkan sisa baris jurnal/sesi di dalam transaksi DatabaseTransactions agar angka uji studi kasus eksak.
        DB::table('opening_draft_items')->delete();
        DB::table('opening_receivable_payments')->delete();
        DB::table('opening_receivables')->delete();
        DB::table('cash_sessions')->delete();
        DB::table('journal_items')->delete();
        DB::table('journal_entries')->delete();
        DB::table('customers')->delete();

        $this->owner = $this->actingAsRole('OWNER');
        $this->kasir = User::firstOrCreate(
            ['email' => 'kasir-case@omahban.test'],
            ['name' => 'Kasir OB3', 'username' => 'kasir-case', 'role' => 'KASIR', 'password' => 'secret-test', 'is_active' => true]
        );
    }

    public function test_full_case_study_draft_sync_fifo_sale_and_cashier_receivable_payment(): void
    {
        Carbon::setTestNow(Carbon::parse('2026-12-02 10:00:00'));

        try {
            $bridgestone = Product::create([
                'product_name' => 'Ban Bridgestone R15',
                'product_code' => 'BS-R15',
                'barcode' => '899000100001',
                'brand' => 'Bridgestone',
                'size_width' => 195,
                'size_ratio' => 65,
                'ring' => 'R15',
                'product_size' => '195/65 R15',
                'motif' => 'Ecopia',
                'condition_code' => 'BARU',
                'product_year' => '2026',
                'product_cost' => 500000,
                'product_price' => 700000,
                'product_quantity' => 0,
                'stok_awal' => 0,
                'product_stock_alert' => 5,
                'is_active' => true,
                'branch_id' => 3,
            ]);

            $dunlop = Product::create([
                'product_name' => 'Ban Dunlop R14',
                'product_code' => 'DL-R14',
                'barcode' => '899000100002',
                'brand' => 'Dunlop',
                'size_width' => 185,
                'size_ratio' => 70,
                'ring' => 'R14',
                'product_size' => '185/70 R14',
                'motif' => 'SP10',
                'condition_code' => 'BARU',
                'product_year' => '2026',
                'product_cost' => 400000,
                'product_price' => 550000,
                'product_quantity' => 0,
                'stok_awal' => 0,
                'product_stock_alert' => 5,
                'is_active' => true,
                'branch_id' => 3,
            ]);

            $supplier = Supplier::create([
                'supplier_code' => 'SUP-BS',
                'supplier_name' => 'PT Bridgestone Indonesia',
                'phone' => '021-555000',
                'payment_terms_days' => 30,
                'is_active' => true,
            ]);

            Sanctum::actingAs($this->owner);

            // Master Pelanggan
            $cust1 = $this->postJson('/api/v1/customers', [
                'customer_name' => 'Bengkel Mitra Mandiri',
                'phone' => '0811111111',
            ])->assertCreated()->json('data');

            $cust2 = $this->postJson('/api/v1/customers', [
                'customer_name' => 'Bengkel Slamet Jaya',
                'phone' => '0822222222',
            ])->assertCreated()->json('data');

            // A. Draft Saldo Awal Persediaan (3 batch FIFO dengan tanggal masuk berbeda)
            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'INVENTORY',
                'product_id' => $bridgestone->id,
                'entry_date' => '2026-11-15',
                'quantity' => 10,
                'unit_cost' => 500000,
            ])->assertCreated()->assertJsonPath('data.batch_code', 'BATCH-AWAL-01');

            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'INVENTORY',
                'product_id' => $bridgestone->id,
                'entry_date' => '2026-11-25',
                'quantity' => 5,
                'unit_cost' => 550000,
            ])->assertCreated()->assertJsonPath('data.batch_code', 'BATCH-AWAL-02');

            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'INVENTORY',
                'product_id' => $dunlop->id,
                'entry_date' => '2026-11-20',
                'quantity' => 10,
                'unit_cost' => 400000,
            ])->assertCreated()->assertJsonPath('data.batch_code', 'BATCH-AWAL-03');

            // B. Draft Buku Pembantu Piutang
            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'RECEIVABLE',
                'customer_id' => $cust1['id'],
                'invoice_number' => 'INV-OLD-01',
                'due_date' => '2026-12-15',
                'amount' => 1000000,
            ])->assertCreated();

            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'RECEIVABLE',
                'customer_id' => $cust2['id'],
                'invoice_number' => 'INV-OLD-02',
                'due_date' => '2026-12-20',
                'amount' => 2000000,
            ])->assertCreated();

            // C. Draft Buku Pembantu Utang
            $this->postJson('/api/v1/accounting/opening-balance/drafts', [
                'kind' => 'PAYABLE',
                'supplier_id' => $supplier->id,
                'invoice_number' => 'FACT-OLD-99',
                'due_date' => '2026-12-25',
                'amount' => 4750000,
            ])->assertCreated();

            // Pastikan draft BELUM mengubah stok maupun jurnal sebelum Sinkron ke COA
            $this->assertEquals(0, $bridgestone->fresh()->product_quantity);
            $this->assertEquals(0, JournalEntry::count());

            // Cek Preview Jurnal Pembuka
            $preview = $this->getJson('/api/v1/accounting/opening-balance/drafts')
                ->assertOk()
                ->json('data.preview_journal');
            $this->assertEquals(14750000.0, (float) $preview['total_debit']);
            $this->assertEquals(14750000.0, (float) $preview['total_credit']);
            $this->assertEquals(10000000.0, (float) $preview['balancing_capital']);

            // 3. Tekan tombol "Sinkron ke COA" pada 1 Desember
            $syncRes = $this->postJson('/api/v1/accounting/opening-balance/sync', [
                'date' => '2026-12-01',
                'notes' => 'Cut-over awal toko',
            ])->assertCreated()->json('data');

            // Tepat 1 Jurnal Pembuka terbentuk
            $this->assertEquals(1, JournalEntry::count());
            $this->assertEquals(14750000.0, (float) $syncRes['journal']['total_debit']);
            $this->assertEquals(14750000.0, (float) $syncRes['journal']['total_credit']);
            $this->assertEquals(15, $bridgestone->fresh()->product_quantity);
            $this->assertEquals(10, $dunlop->fresh()->product_quantity);

            // 4. Uji Jalan oleh Role KASIR pada 2 Desember
            Sanctum::actingAs($this->kasir);

            // Buka shift kasir (saldo awal kas 0)
            $this->postJson('/api/v1/cash-sessions/open', [
                'opening_float' => 0,
            ])->assertCreated();

            // Transaksi 1: Jual 12 unit Ban Bridgestone R15 tunai @ Rp 700.000 = Rp 8.400.000
            $saleRes = $this->postJson('/api/v1/pos/checkout', [
                'customer_name' => 'Pelanggan Umum',
                'vehicle_plate' => 'AA 1234 XY',
                'items' => [
                    [
                        'type' => 'PRODUCT',
                        'product_id' => $bridgestone->id,
                        'name' => 'Ban Bridgestone R15',
                        'quantity' => 12,
                        'unit_price' => 700000,
                        'discount' => 0,
                    ],
                ],
                'payments' => [
                    ['method' => 'TUNAI', 'amount' => 8400000, 'tendered_amount' => 8400000],
                ],
            ])->assertCreated()->json('data');

            // HPP FIFO = (10 * 500.000) + (2 * 550.000) = 6.100.000
            $this->assertEquals(6100000.0, (float) $saleRes['total_hpp']);
            $this->assertEquals(0, ProductBatch::where('batch_code', 'BATCH-AWAL-01')->value('remaining_qty'));
            $this->assertEquals(3, ProductBatch::where('batch_code', 'BATCH-AWAL-02')->value('remaining_qty'));

            // Transaksi 2: Kasir menerima pelunasan piutang Bengkel Slamet Jaya Rp 1.500.000 tunai
            $recList = $this->getJson('/api/v1/accounting/opening-balance/receivables')
                ->assertOk()
                ->json('data');
            $slamet = collect($recList)->firstWhere('invoice_number', 'INV-OLD-02');
            $this->assertNotNull($slamet);

            $payRes = $this->postJson("/api/v1/accounting/opening-balance/receivables/{$slamet['id']}/payments", [
                'payment_date' => '2026-12-02',
                'amount' => 1500000,
                'account_code' => '1-101',
                'notes' => 'Cicilan tunai di kasir',
            ])->assertCreated()->json('data');
            $this->assertEquals(500000.0, (float) $payRes['receivable']['remaining_amount']);

            // 5. Verifikasi seluruh Laporan Keuangan sebagai Owner
            Sanctum::actingAs($this->owner);

            // Neraca Saldo (Trial Balance)
            $tb = $this->getJson('/api/v1/accounting/trial-balance?start_date=2026-12-01&end_date=2026-12-31')
                ->assertOk()
                ->json('data');
            $this->assertTrue($tb['is_balanced']);
            $this->assertEquals(23150000.0, (float) $tb['total_debit']);
            $this->assertEquals(23150000.0, (float) $tb['total_credit']);

            $tbByCode = collect($tb['accounts'])->keyBy('account_code');
            $this->assertEquals(9900000.0, (float) $tbByCode['1-101']['debit']);
            $this->assertEquals(1500000.0, (float) $tbByCode['1-103']['debit']);
            $this->assertEquals(5650000.0, (float) $tbByCode['1-104']['debit']);
            $this->assertEquals(6100000.0, (float) $tbByCode['5-101']['debit']);
            $this->assertEquals(4750000.0, (float) $tbByCode['2-101']['credit']);
            $this->assertEquals(10000000.0, (float) $tbByCode['3-101']['credit']);
            $this->assertEquals(8400000.0, (float) $tbByCode['4-101']['credit']);

            // Laba Rugi & Neraca
            $fs = $this->getJson('/api/v1/accounting/financial-statements?start_date=2026-12-01&end_date=2026-12-31')
                ->assertOk()
                ->json('data');

            $this->assertEquals(8400000.0, (float) $fs['income_statement']['net_revenue']);
            $this->assertEquals(6100000.0, (float) $fs['income_statement']['cost_of_sales']['total']);
            $this->assertEquals(2300000.0, (float) $fs['income_statement']['gross_profit']);
            $this->assertEquals(2300000.0, (float) $fs['income_statement']['net_income']);

            $this->assertTrue($fs['balance_sheet']['is_balanced']);
            $this->assertEquals(17050000.0, (float) $fs['balance_sheet']['total_assets']);
            $this->assertEquals(17050000.0, (float) $fs['balance_sheet']['total_liabilities_and_equity']);

            // Pastikan 2 pelanggan terdaftar otomatis di master customers
            $this->assertEquals(2, Customer::count());
        } finally {
            Carbon::setTestNow();
        }
    }

    public function test_direct_multi_row_workspace_and_idempotent_sync_to_coa(): void
    {
        Carbon::setTestNow(Carbon::parse('2026-12-01 09:00:00'));

        try {
            $ban = Product::create([
                'product_name' => 'Ban Bridgestone R15',
                'product_code' => 'BS-WS-15',
                'barcode' => '899000200001',
                'brand' => 'Bridgestone',
                'size_width' => 195,
                'size_ratio' => 65,
                'ring' => 'R15',
                'product_size' => '195/65 R15',
                'motif' => 'Ecopia',
                'condition_code' => 'BARU',
                'product_year' => '2026',
                'product_cost' => 500000,
                'product_price' => 700000,
                'product_quantity' => 0,
                'stok_awal' => 0,
                'product_stock_alert' => 5,
                'is_active' => true,
                'branch_id' => 3,
            ]);

            $sup = Supplier::create([
                'supplier_code' => 'SUP-WS',
                'supplier_name' => 'PT Bridgestone Indonesia',
                'phone' => '021-555001',
                'payment_terms_days' => 30,
                'is_active' => true,
            ]);

            Sanctum::actingAs($this->owner);

            $cust = $this->postJson('/api/v1/customers', [
                'customer_name' => 'Bengkel Slamet Jaya',
            ])->assertCreated()->json('data');

            // Tab A: Simpan multi-row langsung ke product_batches (`source_name = 'saldo_awal'`) + tambah stok
            $this->postJson('/api/v1/accounting/opening-balance/workspace/inventory', [
                'items' => [
                    ['product_id' => $ban->id, 'entry_date' => '2026-11-15', 'quantity' => 10, 'unit_cost' => 500000],
                    ['product_id' => $ban->id, 'entry_date' => '2026-11-25', 'quantity' => 5, 'unit_cost' => 550000],
                ],
            ])->assertCreated();

            $this->assertEquals(15, $ban->fresh()->product_quantity);
            $this->assertEquals(2, ProductBatch::where('source_name', 'saldo_awal')->count());

            // Tab B: Simpan langsung ke opening_receivables
            $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
                'date' => '2026-12-01',
                'items' => [
                    ['customer_id' => $cust['id'], 'invoice_number' => 'INV-OLD-02', 'due_date' => '2026-12-20', 'amount' => 2000000],
                ],
            ])->assertCreated();

            // Tab C: Simpan langsung ke purchases (SA-HUT-...)
            $this->postJson('/api/v1/accounting/opening-balance/workspace/payables', [
                'date' => '2026-12-01',
                'items' => [
                    ['supplier_id' => $sup->id, 'invoice_number' => 'FACT-OLD-99', 'due_date' => '2026-12-25', 'amount' => 4750000],
                ],
            ])->assertCreated();

            // Sebelum Sinkron ke COA: belum ada jurnal SALDO_AWAL
            $this->assertEquals(0, JournalEntry::where('reference_type', 'SALDO_AWAL')->count());

            // Sinkron #1: membuat 1 Jurnal Umum ("Saldo Awal Periode")
            // Persediaan 7.750.000 + Piutang 2.000.000 = 9.750.000 Debit; Utang 4.750.000 + Modal 5.000.000 = 9.750.000 Kredit
            $sync1 = $this->postJson('/api/v1/accounting/opening-balance/workspace/sync-coa', [
                'date' => '2026-12-01',
            ])->assertCreated()->json('data');

            $this->assertSame('created', $sync1['action']);
            $this->assertEquals(9750000.0, (float) $sync1['journal']['total_debit']);
            $this->assertEquals(1, JournalEntry::where('reference_type', 'SALDO_AWAL')->count());
            $firstEntryNo = $sync1['journal']['entry_number'];

            // Tambah 1 piutang lagi Rp 1.000.000 lalu klik "Sinkron ke COA" ke-2 → IDEMPOTENT (update/replace, tidak duplikat!)
            $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
                'date' => '2026-12-01',
                'items' => [
                    ['customer_name' => 'Bengkel Mitra Mandiri', 'invoice_number' => 'INV-OLD-01', 'due_date' => '2026-12-15', 'amount' => 1000000],
                ],
            ])->assertCreated();

            $sync2 = $this->postJson('/api/v1/accounting/opening-balance/workspace/sync-coa', [
                'date' => '2026-12-01',
            ])->assertOk()->json('data');

            $this->assertSame('updated', $sync2['action']);
            $this->assertSame($firstEntryNo, $sync2['journal']['entry_number']);
            $this->assertEquals(1, JournalEntry::where('reference_type', 'SALDO_AWAL')->count());
            $this->assertEquals(10750000.0, (float) $sync2['journal']['total_debit']);
            $this->assertEquals(6000000.0, (float) $sync2['totals']['capital']);

            // Verifikasi langsung masuk & seimbang di Neraca Saldo dan Buku Besar
            $tb = $this->getJson('/api/v1/accounting/trial-balance?start_date=2026-12-01&end_date=2026-12-31')
                ->assertOk()
                ->json('data');
            $this->assertTrue($tb['is_balanced']);
            $this->assertEquals(10750000.0, (float) $tb['total_debit']);
            $this->assertEquals(10750000.0, (float) $tb['total_credit']);
        } finally {
            Carbon::setTestNow();
        }
    }

    public function test_delete_inventory_batch_deletes_untouched_batch_and_rejects_touched_batch(): void
    {
        $ban = Product::create([
            'product_name' => 'Ban Uji Hapus Batch R15',
            'product_code' => 'DEL-WS-15',
            'barcode' => '899000200099',
            'brand' => 'Bridgestone',
            'product_size' => '195/65 R15',
            'product_cost' => 500000,
            'product_price' => 700000,
            'product_quantity' => 0,
            'stok_awal' => 0,
            'product_stock_alert' => 5,
            'is_active' => true,
            'branch_id' => 3,
        ]);

        $service = app(OpeningDirectSyncService::class);
        $created = $service->saveInventoryBatches([
            ['product_id' => $ban->id, 'entry_date' => '2026-11-10', 'quantity' => 4, 'unit_cost' => 500000],
            ['product_id' => $ban->id, 'entry_date' => '2026-11-12', 'quantity' => 3, 'unit_cost' => 520000],
        ], $this->owner);

        $this->assertSame(7, (int) $ban->fresh()->product_quantity);
        $this->assertSame(7, (int) $ban->fresh()->stok_awal);

        // 1. Batch pertama belum terpakai → bisa dihapus bersih.
        $service->deleteInventoryBatch($created[0]['id'], $this->owner);
        $this->assertNull(ProductBatch::find($created[0]['id']));
        $this->assertSame(3, (int) $ban->fresh()->product_quantity);
        $this->assertSame(3, (int) $ban->fresh()->stok_awal);
        $this->assertTrue(StockMovement::where('product_id', $ban->id)
            ->where('reference_type', 'OPENING_REVERSAL')
            ->where('reference_id', $created[0]['batch_code'])
            ->exists());

        // 2. Batch kedua sudah terpakai sebagian → ditolak dengan PosRuleException dan tidak terhapus.
        ProductBatch::whereKey($created[1]['id'])->update(['remaining_qty' => 2]);
        try {
            $service->deleteInventoryBatch($created[1]['id'], $this->owner);
            $this->fail('Batch yang sudah terpakai seharusnya ditolak saat dihapus.');
        } catch (PosRuleException $e) {
            $this->assertStringContainsString('sudah terpakai', $e->getMessage());
        }
        $this->assertNotNull(ProductBatch::find($created[1]['id']));
    }
}
