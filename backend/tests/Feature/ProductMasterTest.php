<?php

namespace Tests\Feature;

use App\Models\Brand;
use App\Models\Product;
use App\Models\ProductCategory;
use App\Models\ServiceMaster;
use App\Services\Inventory\InventoryValueJournal;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\Concerns\AlignsInventoryLedger;
use Tests\Concerns\CreatesPosFixtures;
use Tests\TestCase;

class ProductMasterTest extends TestCase
{
    use AlignsInventoryLedger;
    use CreatesPosFixtures;
    use DatabaseTransactions;

    private function productPayload(array $overrides = []): array
    {
        return $overrides + [
            'product_name' => 'Bridgestone Uji '.uniqid(),
            'brand' => 'Bridgestone',
            'product_size' => '185/65 R15',
            'ring' => 'R15',
            'product_cost' => 600000,
            'product_price' => 800000,
            'product_stock_alert' => 4,
        ];
    }

    public function test_new_product_with_initial_stock_books_opening_balance(): void
    {
        $this->alignInventoryLedger();

        $res = $this->postJson('/api/v1/products', $this->productPayload([
            'initial_batch' => ['source_name' => 'Stok awal gudang', 'batch_cost' => 600000, 'initial_qty' => 5],
        ]))->assertCreated();

        $res->assertJsonPath('data.product_quantity', 5)
            ->assertJsonPath('journal.reference_type', 'OPENING_BALANCE');
        $this->assertNotEmpty($res->json('data.product_code'));
        $this->assertStringStartsWith('899', $res->json('data.barcode'));
        $lines = collect($res->json('journal.lines'));
        $this->assertEquals(3000000, $lines->firstWhere('account_code', '1-104')['debit']);
        $this->assertEquals(3000000, $lines->firstWhere('account_code', '3-101')['credit']);
        $this->assertEquals(0.0, InventoryValueJournal::summary()['difference']);
    }

    public function test_product_without_stock_posts_no_journal_and_update_cannot_change_stock(): void
    {
        $category = ProductCategory::create(['category_code' => 'VELG-'.uniqid(), 'category_name' => 'Velg']);
        $res = $this->postJson('/api/v1/products', $this->productPayload(['category_id' => $category->id]))->assertCreated()
            ->assertJsonPath('journal', null)
            ->assertJsonPath('data.category_code', $category->category_code);

        $id = $res->json('data.id');
        $this->putJson("/api/v1/products/{$id}", $this->productPayload(['product_price' => 900000, 'product_quantity' => 99]))
            ->assertOk()
            ->assertJsonPath('data.product_price', '900000.00')
            ->assertJsonPath('data.product_quantity', 0);
    }

    public function test_delete_removes_clean_product_but_deactivates_product_with_history(): void
    {
        $clean = $this->postJson('/api/v1/products', $this->productPayload())->json('data.id');
        $this->deleteJson("/api/v1/products/{$clean}")->assertOk()->assertJsonPath('data.deleted', true);

        $withStock = $this->makeProduct();
        $this->deleteJson("/api/v1/products/{$withStock->id}")->assertOk()->assertJsonPath('data.deactivated', true);
        $this->assertFalse($withStock->fresh()->is_active);
    }

    public function test_product_categories_crud_and_in_use_guard(): void
    {
        $code = 'OLI-'.uniqid();
        $id = $this->postJson('/api/v1/product-categories', ['category_code' => $code, 'category_name' => 'Oli'])
            ->assertCreated()->json('data.id');
        $this->postJson('/api/v1/product-categories', ['category_code' => $code, 'category_name' => 'Dobel'])->assertStatus(422);
        $this->putJson("/api/v1/product-categories/{$id}", ['category_code' => $code, 'category_name' => 'Oli Mesin'])
            ->assertOk()->assertJsonPath('data.category_name', 'Oli Mesin');

        $this->postJson('/api/v1/products', $this->productPayload(['category_id' => $id]))->assertCreated();
        $this->deleteJson("/api/v1/product-categories/{$id}")->assertStatus(422);
        $this->getJson('/api/v1/product-categories')->assertOk()->assertJsonFragment(['id' => $id, 'products_count' => 1]);
    }

    public function test_service_categories_crud_and_in_use_guard(): void
    {
        $code = 'SPOORING-'.uniqid();
        $id = $this->postJson('/api/v1/service-categories', ['code' => $code, 'name' => 'Spooring'])->assertCreated()->json('data.id');
        ServiceMaster::create(['service_code' => 'S-'.uniqid(), 'service_name' => 'Spooring 3D', 'category' => $code, 'standard_price' => 100000, 'is_active' => true]);

        $this->deleteJson("/api/v1/service-categories/{$id}")->assertStatus(422);
        $this->getJson('/api/v1/service-categories')->assertOk()->assertJsonFragment(['id' => $id, 'service_count' => 1]);
    }

    public function test_kasir_reads_catalog_but_cannot_manage_it(): void
    {
        $this->actingAsRole('KASIR');
        $this->getJson('/api/v1/product-categories')->assertOk();
        $this->postJson('/api/v1/product-categories', ['category_code' => 'X', 'category_name' => 'X'])->assertForbidden();
        $this->postJson('/api/v1/products', $this->productPayload())->assertForbidden();
    }

    public function test_store_and_update_enforce_brand_specific_minimum_markup_with_dynamic_message(): void
    {
        $brand = Brand::create([
            'name' => 'MichelinUji-'.uniqid(),
            'is_partner' => true,
            'min_markup_percent' => 25.00,
            'default_markup_percent' => 30.00,
        ]);

        // Store dengan nama merek (case-insensitive) & harga +20% (< 25% merek) → ditolak 422 dengan pesan +25%.
        $this->postJson('/api/v1/products', $this->productPayload([
            'brand' => strtolower($brand->name),
            'product_cost' => 1000000,
            'product_price' => 1200000,
        ]))->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, '+25%') && ! str_contains($m, '+15%'));

        // Store dengan brand_id & harga +25% (Rp 1.250.000) → berhasil 201.
        $created = $this->postJson('/api/v1/products', $this->productPayload([
            'brand' => $brand->name,
            'brand_id' => $brand->id,
            'product_cost' => 1000000,
            'product_price' => 1250000,
        ]))->assertCreated();
        $id = $created->json('data.id');

        // Update menurunkan harga ke Rp 1.200.000 (+20% < +25%) → ditolak 422 dengan pesan +25%.
        $this->putJson("/api/v1/products/{$id}", $this->productPayload([
            'brand' => $brand->name,
            'brand_id' => $brand->id,
            'product_cost' => 1000000,
            'product_price' => 1200000,
        ]))->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, '+25%') && ! str_contains($m, '+15%'));

        // Update ke Rp 1.300.000 (+30% >= +25%) → berhasil 200.
        $this->putJson("/api/v1/products/{$id}", $this->productPayload([
            'brand' => $brand->name,
            'brand_id' => $brand->id,
            'product_cost' => 1000000,
            'product_price' => 1300000,
        ]))->assertOk()
            ->assertJsonPath('data.product_price', '1300000.00');
    }

    public function test_updating_product_to_unregistered_brand_clears_brand_id_and_allows_global_min_markup_on_pos(): void
    {
        $this->alignInventoryLedger();
        $brand = Brand::create([
            'name' => 'PirelliUji-'.uniqid(),
            'is_partner' => true,
            'min_markup_percent' => 25.00,
            'default_markup_percent' => 30.00,
        ]);

        $created = $this->postJson('/api/v1/products', $this->productPayload([
            'brand' => $brand->name,
            'brand_id' => $brand->id,
            'product_cost' => 1000000,
            'product_price' => 1250000,
            'initial_batch' => ['source_name' => 'Stok awal merek', 'batch_cost' => 1000000, 'initial_qty' => 4],
        ]))->assertCreated();
        $id = $created->json('data.id');
        $this->assertSame($brand->id, $created->json('data.brand_id'));

        // Ganti ke nama merek yang belum terdaftar di tabel brands (tanpa mengirim brand_id) dan set harga +15%.
        $unregisteredBrand = 'MerekLokalBebas-'.uniqid();
        $updated = $this->putJson("/api/v1/products/{$id}", $this->productPayload([
            'brand' => $unregisteredBrand,
            'product_cost' => 1000000,
            'product_price' => 1150000,
        ]))->assertOk()
            ->assertJsonPath('data.brand', $unregisteredBrand)
            ->assertJsonPath('data.brand_id', null)
            ->assertJsonPath('data.min_selling_price', 1150000);

        $product = Product::findOrFail($id);
        $this->assertNull($product->brand_id);

        // POS checkout pada +15% (Rp 1.150.000) harus lolos (tidak lagi terkunci +25% merek lama).
        $this->checkout([
            'items' => [$this->productLine($product, 1, 1150000)],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1150000]],
        ])->assertCreated()
            ->assertJsonPath('data.total_amount', 1150000);
        $this->assertEquals(0.0, InventoryValueJournal::summary()['difference']);
    }

    public function test_ring_filter_normalizes_bare_and_r_prefixed_values(): void
    {
        $tag = uniqid();
        $bare = $this->postJson('/api/v1/products', $this->productPayload([
            'product_name' => "Ban Ring Polos {$tag}",
            'ring' => '15',
        ]))->assertCreated()->json('data.id');

        $prefixed = $this->postJson('/api/v1/products', $this->productPayload([
            'product_name' => "Ban Ring R {$tag}",
            'ring' => 'R15',
        ]))->assertCreated()->json('data.id');

        $other = $this->postJson('/api/v1/products', $this->productPayload([
            'product_name' => "Ban Ring Lain {$tag}",
            'ring' => 'R16',
        ]))->assertCreated()->json('data.id');

        foreach (['15', 'R15', 'r15'] as $filter) {
            $ids = collect($this->getJson("/api/v1/products?ring={$filter}&search={$tag}")->assertOk()->json('data'))
                ->pluck('id')->all();
            $this->assertContains($bare, $ids, "Filter ring={$filter} harus menemukan ring='15'");
            $this->assertContains($prefixed, $ids, "Filter ring={$filter} harus menemukan ring='R15'");
            $this->assertNotContains($other, $ids, "Filter ring={$filter} tidak boleh menemukan ring='R16'");
        }
    }
}
