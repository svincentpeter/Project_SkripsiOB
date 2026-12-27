<?php

namespace Tests\Feature;

use App\Models\JournalEntry;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Supplier;
use App\Services\Inventory\InventoryValueJournal;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\Concerns\AlignsInventoryLedger;
use Tests\Concerns\CreatesPosFixtures;
use Tests\TestCase;

class GoodsReceiptTest extends TestCase
{
    use AlignsInventoryLedger;
    use CreatesPosFixtures;
    use DatabaseTransactions;

    private function supplier(int $terms = 14): Supplier
    {
        return Supplier::create([
            'supplier_code' => 'SUP-'.uniqid(), 'supplier_name' => 'PT Ban Uji '.uniqid(),
            'phone' => '0811', 'payment_terms_days' => $terms, 'is_active' => true,
        ]);
    }

    private function restock(Product $product, array $extra)
    {
        return $this->postJson('/api/v1/inventory/restock', $extra + [
            'product_id' => $product->id, 'quantity' => 4, 'batch_cost' => 500000, 'purchase_date' => '2026-09-20',
        ]);
    }

    public function test_cash_receipt_adds_batch_purchase_and_journal_keeping_valuation_aligned(): void
    {
        $this->alignInventoryLedger();
        $product = $this->makeProduct(800000, [[2, 450000, '2026-08-01']]);
        $this->alignInventoryLedger();

        $res = $this->restock($product, ['source_name' => 'Toko Grosir', 'payment_method' => 'TUNAI'])->assertCreated()
            ->assertJsonPath('data.purchase.status', 'LUNAS')
            ->assertJsonPath('data.purchase.total_amount', 2000000);

        // Nomor mengikuti bulan tanggal penerimaan (20 Sep 2026), bukan bulan hari ini.
        $this->assertMatchesRegularExpression('/^GR-202609-\d{4}$/', $res->json('data.purchase.purchase_number'));
        $this->assertSame(6, $product->fresh()->product_quantity);
        $j = $this->journalByAccount($res->json('data.purchase.purchase_number'), 'PURCHASE');
        $this->assertEquals(2000000, $j['1-104']['debit']);
        $this->assertEquals(2000000, $j['1-101']['credit']);
        $this->assertEquals(0.0, InventoryValueJournal::summary()['difference']);
    }

    public function test_tempo_receipt_creates_payable_with_supplier_terms(): void
    {
        $supplier = $this->supplier(14);
        $res = $this->restock($this->makeProduct(), ['supplier_id' => $supplier->id, 'payment_method' => 'TEMPO', 'supplier_invoice' => 'INV-77'])
            ->assertCreated()
            ->assertJsonPath('data.purchase.status', 'BELUM_LUNAS')
            ->assertJsonPath('data.purchase.due_date', '2026-10-04')
            ->assertJsonPath('data.purchase.supplier_name', $supplier->supplier_name);

        $j = $this->journalByAccount($res->json('data.purchase.purchase_number'), 'PURCHASE');
        $this->assertEquals(2000000, $j['2-101']['credit']);

        $this->getJson('/api/v1/purchases?status=open')->assertOk()
            ->assertJsonFragment(['purchase_number' => $res->json('data.purchase.purchase_number'), 'remaining_amount' => 2000000]);
        $this->getJson('/api/v1/accounting/accounts-payable')->assertOk()
            ->assertJsonFragment(['supplier_id' => $supplier->id, 'remaining_debt' => 2000000]);
    }

    public function test_pay_invoice_partially_then_fully_and_reject_overpayment(): void
    {
        $supplier = $this->supplier();
        $id = $this->restock($this->makeProduct(), ['supplier_id' => $supplier->id, 'payment_method' => 'TEMPO'])->json('data.purchase.id');

        $this->postJson("/api/v1/purchases/{$id}/payments", ['amount' => 2000001, 'account_code' => '1-102'])->assertStatus(422);

        $res = $this->postJson("/api/v1/purchases/{$id}/payments", ['amount' => 500000, 'account_code' => '1-101'])
            ->assertCreated()->assertJsonPath('data.purchase.status', 'SEBAGIAN');
        $lines = collect($res->json('data.journal.lines'));
        $this->assertEquals(500000, $lines->firstWhere('account_code', '2-101')['debit']);
        $this->assertEquals(500000, $lines->firstWhere('account_code', '1-101')['credit']);

        $this->postJson("/api/v1/purchases/{$id}/payments", ['amount' => 1500000, 'account_code' => '1-102'])
            ->assertCreated()->assertJsonPath('data.purchase.status', 'LUNAS');
        $this->postJson("/api/v1/purchases/{$id}/payments", ['amount' => 1, 'account_code' => '1-102'])->assertStatus(422);
    }

    public function test_supplier_payment_is_allocated_to_oldest_due_invoice(): void
    {
        $supplier = $this->supplier();
        $product = $this->makeProduct();
        $first = $this->restock($product, ['supplier_id' => $supplier->id, 'payment_method' => 'TEMPO', 'due_date' => '2026-10-01'])->json('data.purchase.id');
        $second = $this->restock($product, ['supplier_id' => $supplier->id, 'payment_method' => 'TEMPO', 'due_date' => '2026-11-01'])->json('data.purchase.id');

        $this->postJson('/api/v1/accounting/accounts-payable/pay', [
            'supplier_id' => $supplier->id, 'amount' => 2500000, 'payment_method' => 'BANK_BCA',
        ])->assertOk()->assertJsonCount(2, 'data');

        $purchases = collect($this->getJson('/api/v1/purchases')->json('data'))->keyBy('id');
        $this->assertSame('LUNAS', $purchases[$first]['status']);
        $this->assertEquals(500000, $purchases[$second]['paid_amount']);

        $this->postJson('/api/v1/accounting/accounts-payable/pay', [
            'supplier_id' => $supplier->id, 'amount' => 1500001, 'payment_method' => 'BANK_BCA',
        ])->assertStatus(422);
    }

    public function test_zero_cost_receipt_posts_no_journal_and_keeps_valuation_aligned(): void
    {
        $this->alignInventoryLedger();
        $product = $this->makeProduct(800000, [[2, 450000, '2026-08-01']]);
        $this->alignInventoryLedger();
        $before = InventoryValueJournal::summary()['difference'];

        // Barang bonus supplier: harga pokok Rp 0, tidak ada nilai yang dijurnal.
        $res = $this->restock($product, ['source_name' => 'Bonus Supplier', 'payment_method' => 'TEMPO', 'batch_cost' => 0])
            ->assertCreated()
            ->assertJsonPath('data.purchase.total_amount', 0)
            ->assertJsonPath('data.purchase.status', 'LUNAS')
            ->assertJsonPath('data.purchase.journal_entry_number', null)
            ->assertJsonPath('data.journal_entry_number', null)
            ->assertJsonPath('data.journal', null);

        $this->assertSame(6, $product->fresh()->product_quantity);
        $this->assertFalse(JournalEntry::where('reference_type', 'PURCHASE')
            ->where('reference_id', $res->json('data.purchase.purchase_number'))->exists());
        $this->assertEquals($before, InventoryValueJournal::summary()['difference']);
    }

    public function test_zero_cost_receipt_in_a_closed_period_is_rejected_without_changing_stock(): void
    {
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();
        $product = $this->makeProduct(800000, [[2, 450000, '2019-08-01']]);

        $this->restock($product, ['source_name' => 'Bonus Supplier', 'payment_method' => 'TUNAI', 'batch_cost' => 0, 'purchase_date' => '2020-01-15'])
            ->assertStatus(422);

        $this->assertSame(2, $product->fresh()->product_quantity);
    }

    public function test_invoice_total_books_payable_exactly_and_absorbs_rounding_in_batches(): void
    {
        $this->alignInventoryLedger();
        $product = $this->makeProduct(800000, [[2, 450000, '2026-08-01']]);
        $this->alignInventoryLedger();
        $supplier = $this->supplier();

        // Faktur Rp 100.000 untuk 3 unit: tidak habis dibagi, modal per unit tidak bisa 2 desimal persis.
        $res = $this->restock($product, [
            'supplier_id' => $supplier->id, 'payment_method' => 'TEMPO', 'quantity' => 3, 'batch_cost' => 33333.33,
            'invoice_total' => 100000, 'dpp_amount' => 90090, 'ppn_amount' => 9910,
        ])->assertCreated()
            ->assertJsonPath('data.purchase.total_amount', 100000)
            ->assertJsonPath('data.purchase.remaining_amount', 100000)
            ->assertJsonPath('data.purchase.dpp_amount', 90090)
            ->assertJsonPath('data.purchase.ppn_amount', 9910);

        $number = $res->json('data.purchase.purchase_number');
        $j = $this->journalByAccount($number, 'PURCHASE');
        $this->assertEquals(100000, $j['1-104']['debit']);
        $this->assertEquals(100000, $j['2-101']['credit']);

        $batches = ProductBatch::where('purchase_id', $res->json('data.purchase.id'))->orderBy('id')->get();
        $this->assertSame(3, (int) $batches->sum('initial_qty'));
        $this->assertEquals(100000, round($batches->sum(fn ($b) => $b->initial_qty * (float) $b->batch_cost), 2));
        $this->assertEquals([33333.33, 33333.34], $batches->map(fn ($b) => (float) $b->batch_cost)->all());
        $this->assertSame(5, $product->fresh()->product_quantity);
        $this->assertEquals(0.0, InventoryValueJournal::summary()['difference']);
    }

    public function test_invoice_total_far_from_quantity_times_cost_or_unbalanced_dpp_ppn_is_rejected(): void
    {
        $product = $this->makeProduct();
        $base = ['source_name' => 'Toko Grosir', 'payment_method' => 'TUNAI', 'quantity' => 3, 'batch_cost' => 33333.33];

        $this->restock($product, $base + ['invoice_total' => 100002])->assertStatus(422)
            ->assertJsonPath('message', fn ($m) => str_contains($m, 'Total faktur'));
        $this->restock($product, $base + ['invoice_total' => 0])->assertStatus(422);
        $this->restock($product, $base + ['invoice_total' => 100000, 'dpp_amount' => 90000, 'ppn_amount' => 9900])
            ->assertStatus(422)->assertJsonPath('message', fn ($m) => str_contains($m, 'DPP'));
        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_receipt_without_invoice_total_keeps_quantity_times_cost(): void
    {
        $res = $this->restock($this->makeProduct(), ['source_name' => 'Toko Grosir', 'payment_method' => 'TUNAI', 'quantity' => 3, 'batch_cost' => 33333.33])
            ->assertCreated()
            ->assertJsonPath('data.purchase.total_amount', 99999.99)
            ->assertJsonPath('data.purchase.dpp_amount', 0)
            ->assertJsonPath('data.purchase.ppn_amount', 0);

        $this->assertSame(1, ProductBatch::where('purchase_id', $res->json('data.purchase.id'))->count());
        $j = $this->journalByAccount($res->json('data.purchase.purchase_number'), 'PURCHASE');
        $this->assertEquals(99999.99, $j['1-101']['credit']);
    }

    public function test_permissions(): void
    {
        $product = $this->makeProduct();
        $this->actingAsRole('KASIR');
        $this->restock($product, ['source_name' => 'X', 'payment_method' => 'TUNAI'])->assertForbidden();

        $this->actingAsRole('GUDANG');
        $this->restock($product, ['source_name' => 'X', 'payment_method' => 'TUNAI'])->assertCreated();
        $this->getJson('/api/v1/purchases')->assertOk();
        $this->postJson('/api/v1/purchases/1/payments', ['amount' => 1, 'account_code' => '1-101'])->assertForbidden();
    }

    public function test_multi_item_out_of_order_and_duplicate_product_receipt_maintains_fifo_parity(): void
    {
        $this->alignInventoryLedger();
        $lower = $this->makeProduct(750000, [[1, 400000, '2026-08-01']]);
        $higher = $this->makeProduct(900000, [[2, 500000, '2026-08-01']]);
        $this->assertLessThan($higher->id, $lower->id);
        $this->alignInventoryLedger();

        // Kirim urutan [higherId, lowerId, higherId] (terbalik + produk duplikat dalam 1 GR).
        $res = $this->postJson('/api/v1/inventory/restock', [
            'source_name' => 'Distributor Multi Item',
            'purchase_date' => '2026-09-20',
            'payment_method' => 'TEMPO',
            'items' => [
                ['product_id' => $higher->id, 'quantity' => 2, 'batch_cost' => 520000, 'selling_price' => 920000],
                ['product_id' => $lower->id, 'quantity' => 3, 'batch_cost' => 410000],
                ['product_id' => $higher->id, 'quantity' => 1, 'batch_cost' => 540000, 'selling_price' => 950000],
            ],
        ])->assertCreated()
            ->assertJsonPath('data.purchase.status', 'BELUM_LUNAS')
            ->assertJsonPath('data.purchase.total_amount', 2810000);

        $this->assertCount(3, $res->json('data.batches'));
        $this->assertSame(4, $lower->fresh()->product_quantity);
        $this->assertSame(5, $higher->fresh()->product_quantity);
        $this->assertEquals(540000.0, (float) $higher->fresh()->product_cost);
        $this->assertEquals(950000.0, (float) $higher->fresh()->product_price);

        $j = $this->journalByAccount($res->json('data.purchase.purchase_number'), 'PURCHASE');
        $this->assertEquals(2810000.0, (float) $j['1-104']['debit']);
        $this->assertEquals(2810000.0, (float) $j['2-101']['credit']);
        $this->assertEquals(0.0, InventoryValueJournal::summary()['difference']);
    }
}
