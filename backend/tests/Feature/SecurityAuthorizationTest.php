<?php

namespace Tests\Feature;

use App\Models\Brand;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\ProductPriceAudit;
use App\Models\Purchase;
use App\Models\RolePermission;
use App\Models\Supplier;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\Concerns\CreatesPosFixtures;
use Tests\TestCase;

class SecurityAuthorizationTest extends TestCase
{
    use CreatesPosFixtures;
    use DatabaseTransactions;

    public function test_gudang_cannot_mark_read_or_review_price_audits(): void
    {
        $product = $this->makeProduct(0, [[4, 1000000, '2026-08-01']]);
        $this->actingAsRole('KASIR');

        $this->checkout([
            'items' => [[
                'type' => 'PRODUCT',
                'product_id' => $product->id,
                'name' => $product->product_name,
                'quantity' => 1,
                'unit_price' => 1150000,
                'override_reason' => 'Harga katalog kosong saat transaksi',
            ]],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1150000]],
        ])->assertCreated();

        $audit = ProductPriceAudit::where('product_id', $product->id)->firstOrFail();

        $this->actingAsRole('GUDANG');

        $this->postJson('/api/v1/price-audits/mark-read', ['id' => $audit->id])->assertForbidden();
        $this->postJson('/api/v1/price-audits/mark-read')->assertForbidden();
        $this->postJson("/api/v1/price-audits/{$audit->id}/review", [
            'review_notes' => 'Coba setujui oleh gudang',
        ])->assertForbidden();

        $audit->refresh();
        $this->assertFalse($audit->is_read_by_owner);
        $this->assertFalse($audit->is_reviewed_by_owner);
    }

    public function test_owner_price_audit_review_enforces_dynamic_brand_min_markup_percent(): void
    {
        $brand = Brand::create([
            'name' => 'Michelin Premium '.uniqid(),
            'is_partner' => true,
            'min_markup_percent' => 25.00,
            'default_markup_percent' => 30.00,
        ]);

        $product = $this->makeProduct(0, [[4, 1000000, '2026-08-01']]);
        $product->update([
            'brand_id' => $brand->id,
            'brand' => $brand->name,
        ]);

        $this->actingAsRole('KASIR');
        $this->checkout([
            'items' => [[
                'type' => 'PRODUCT',
                'product_id' => $product->id,
                'name' => $product->product_name,
                'quantity' => 1,
                'unit_price' => 1250000,
                'override_reason' => 'Harga katalog kosong untuk merek premium',
            ]],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1250000]],
        ])->assertCreated();

        $audit = ProductPriceAudit::where('product_id', $product->id)->firstOrFail();

        $this->actingAsRole('OWNER');

        // Di atas +15% (1.15jt) tetapi di bawah standar merek +25% (1.25jt) harus ditolak dengan pesan +25%
        $this->postJson("/api/v1/price-audits/{$audit->id}/review", [
            'new_catalog_price' => 1200000,
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, '+25%') && ! str_contains($m, '+15%'));

        // Memenuhi +25% -> sukses
        $this->postJson("/api/v1/price-audits/{$audit->id}/review", [
            'review_notes' => 'Disetujui sesuai margin merek +30%',
            'new_catalog_price' => 1300000,
        ])->assertOk()
            ->assertJsonPath('data.is_reviewed_by_owner', true)
            ->assertJsonPath('data.current_catalog_price', 1300000);

        $this->assertEquals(1300000.0, (float) $product->fresh()->product_price);
        $this->postJson('/api/v1/price-audits/mark-read', ['id' => $audit->id])->assertOk();
    }

    public function test_non_owner_cannot_pay_supplier_payable_using_owner_capital_even_with_permission(): void
    {
        $supplier = Supplier::create([
            'supplier_code' => 'SUP-SEC-'.uniqid(),
            'supplier_name' => 'PT Supplier Modal Guard',
            'phone' => '0812345678',
            'payment_terms_days' => 30,
            'is_active' => true,
        ]);

        $product = $this->makeProduct(900000, [[2, 500000, '2026-08-01']]);

        $purchaseId = $this->postJson('/api/v1/inventory/restock', [
            'product_id' => $product->id,
            'quantity' => 4,
            'batch_cost' => 500000,
            'supplier_id' => $supplier->id,
            'payment_method' => 'TEMPO',
            'purchase_date' => now()->toDateString(),
        ])->assertCreated()->json('data.purchase.id');

        RolePermission::updateOrCreate(
            ['role' => 'GUDANG', 'permission_key' => 'accounts_payable'],
            ['is_allowed' => true]
        );

        $this->actingAsRole('GUDANG');

        $this->postJson("/api/v1/purchases/{$purchaseId}/payments", [
            'amount' => 500000,
            'account_code' => '3-101',
            'payment_date' => now()->toDateString(),
        ])->assertForbidden();

        $this->postJson('/api/v1/accounting/accounts-payable/pay', [
            'supplier_id' => $supplier->id,
            'amount' => 500000,
            'payment_method' => 'MODAL_OWNER',
            'payment_date' => now()->toDateString(),
        ])->assertForbidden();

        $purchase = Purchase::findOrFail($purchaseId);
        $this->assertEquals(0.0, (float) $purchase->paid_amount);
        $this->assertSame('BELUM_LUNAS', $purchase->status);
    }

    public function test_non_owner_cannot_delete_opening_workspace_rows_even_with_accounting_hub_permission(): void
    {
        $today = now()->toDateString();
        $product = Product::create([
            'product_name' => 'Ban Guard Workspace '.uniqid(),
            'product_code' => 'GW-'.uniqid(),
            'barcode' => 'BC-GW-'.uniqid(),
            'brand' => 'Bridgestone',
            'product_cost' => 500000,
            'product_price' => 900000,
            'product_quantity' => 0,
            'is_active' => true,
        ]);

        $batchId = $this->postJson('/api/v1/accounting/opening-balance/workspace/inventory', [
            'items' => [[
                'product_id' => $product->id,
                'entry_date' => $today,
                'quantity' => 3,
                'unit_cost' => 500000,
            ]],
        ])->assertCreated()->json('data.0.id');

        $recId = $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
            'date' => $today,
            'items' => [[
                'customer_name' => 'Pelanggan Guard Workspace',
                'amount' => 1000000,
            ]],
        ])->assertCreated()->json('data.0.id');

        $payId = $this->postJson('/api/v1/accounting/opening-balance/workspace/payables', [
            'date' => $today,
            'items' => [[
                'supplier_name' => 'Supplier Guard Workspace',
                'amount' => 1500000,
            ]],
        ])->assertCreated()->json('data.0.id');

        RolePermission::updateOrCreate(
            ['role' => 'KASIR', 'permission_key' => 'accounting_hub'],
            ['is_allowed' => true]
        );

        $this->actingAsRole('KASIR');

        $this->deleteJson("/api/v1/accounting/opening-balance/workspace/inventory/{$batchId}")->assertForbidden();
        $this->deleteJson("/api/v1/accounting/opening-balance/workspace/receivables/{$recId}")->assertForbidden();
        $this->deleteJson("/api/v1/accounting/opening-balance/workspace/payables/{$payId}")->assertForbidden();

        $this->assertTrue(ProductBatch::where('id', $batchId)->exists());
        $this->assertTrue(OpeningReceivable::where('id', $recId)->exists());
        $this->assertTrue(Purchase::where('id', $payId)->exists());
    }

    public function test_owner_cannot_delete_standalone_receivable_opening_via_workspace_endpoint(): void
    {
        $today = now()->toDateString();

        $created = $this->postJson('/api/v1/accounting/opening-balance/receivables', [
            'customer_name' => 'CV Standalone Piutang',
            'receivable_date' => $today,
            'amount' => 2500000,
        ])->assertCreated()->json('data');

        $recId = $created['receivable']['id'];
        $entryNumber = $created['journal']['entry_number'];

        $this->deleteJson("/api/v1/accounting/opening-balance/workspace/receivables/{$recId}")
            ->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'bukan berasal dari Workspace Saldo Awal'));

        $this->assertTrue(OpeningReceivable::where('id', $recId)->exists());
        $this->assertTrue(
            JournalEntry::where('entry_number', $entryNumber)
                ->where('reference_type', 'RECEIVABLE_OPENING')
                ->exists()
        );
    }

    public function test_owner_cannot_delete_standalone_payable_opening_via_workspace_endpoint(): void
    {
        $today = now()->toDateString();

        $created = $this->postJson('/api/v1/accounting/opening-balance/payables', [
            'supplier_name' => 'PT Standalone Utang',
            'payable_date' => $today,
            'amount' => 3200000,
        ])->assertCreated()->json('data');

        $purchaseId = $created['purchase']['id'];
        $entryNumber = $created['journal']['entry_number'];

        $this->deleteJson("/api/v1/accounting/opening-balance/workspace/payables/{$purchaseId}")
            ->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'bukan berasal dari Workspace Saldo Awal'));

        $this->assertTrue(Purchase::where('id', $purchaseId)->exists());
        $this->assertTrue(
            JournalEntry::where('entry_number', $entryNumber)
                ->where('reference_type', 'PAYABLE_OPENING')
                ->exists()
        );
    }
}
