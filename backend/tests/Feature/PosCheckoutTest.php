<?php

namespace Tests\Feature;

use App\Models\Brand;
use App\Models\JournalEntry;
use App\Models\QrisTransaction;
use App\Models\Sale;
use App\Models\SalePayment;
use App\Models\ServiceMaster;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\Concerns\CreatesPosFixtures;
use Tests\TestCase;

class PosCheckoutTest extends TestCase
{
    use CreatesPosFixtures;
    use DatabaseTransactions;

    public function test_cash_checkout_computes_change_fifo_cogs_and_balanced_journal(): void
    {
        // Dua batch: FIFO mengambil 1 unit @500rb lalu 1 unit @600rb.
        $product = $this->makeProduct(1000000, [[1, 500000, '2026-07-01'], [5, 600000, '2026-08-01']]);

        $res = $this->checkout([
            'items' => [$this->productLine($product, 2, null, 50000)],
            'discount_amount' => 100000,
            'payments' => [['method' => 'TUNAI', 'amount' => 1800000, 'tendered' => 2000000]],
        ])->assertCreated();

        $res->assertJsonPath('data.total_amount', 1800000)
            ->assertJsonPath('data.change_amount', 200000)
            ->assertJsonPath('data.total_hpp', 1100000)
            ->assertJsonPath('data.cashier_name', 'Test OWNER')
            ->assertJsonPath('data.status', 'LUNAS')
            ->assertJsonMissingPath('data.dp_applied')
            ->assertJsonMissingPath('data.booking_id')
            ->assertJsonMissingPath('data.due_date')
            ->assertJsonMissingPath('data.receivable_paid')
            ->assertJsonMissingPath('data.surcharge_amount');
        // Nota menyimpan kasir sebagai user_id (nama tampilan tidak unik).
        $this->assertEquals(
            User::where('email', 'test-owner@omahban.test')->value('id'),
            Sale::where('reference', $res->json('data.reference'))->value('user_id')
        );

        $this->assertSame(4, $product->fresh()->product_quantity);
        $this->assertSame(0, $product->batches()->orderBy('purchase_date')->first()->remaining_qty);

        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(1800000, $j['1-101']['debit']);
        $this->assertEquals(200000, $j['4-901']['debit']);
        $this->assertEquals(2000000, $j['4-101']['credit']);
        $this->assertEquals(1100000, $j['5-101']['debit']);
        $this->assertEquals(1100000, $j['1-104']['credit']);
    }

    public function test_qris_fee_is_booked_as_mdr_expense(): void
    {
        $product = $this->makeProduct();
        $provider = $this->paymentProvider('qris', 0.7);
        $res = $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 1000000, 'provider_id' => $provider->id]],
        ])->assertCreated();

        $res->assertJsonPath('data.fee_amount', 7000)
            ->assertJsonPath('data.net_received', 993000)
            ->assertJsonPath('data.payments.0.fee_percentage', 0.7)
            ->assertJsonPath('data.payments.0.provider_name', $provider->provider_name);
        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(993000, $j['1-102']['debit']);
        $this->assertEquals(7000, $j['6-109']['debit']);
    }

    public function test_qris_fee_follows_the_server_provider_threshold(): void
    {
        $product = $this->makeProduct(400000);
        $provider = $this->paymentProvider('qris', 0.3, 500000);
        $res = $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 400000, 'provider_id' => $provider->id]],
        ])->assertCreated();

        $res->assertJsonPath('data.fee_amount', 0)->assertJsonPath('data.payments.0.fee_percentage', 0);
        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(400000, $j['1-102']['debit']);
        $this->assertArrayNotHasKey('6-109', $j);
    }

    public function test_client_fee_percentage_is_rejected(): void
    {
        $product = $this->makeProduct();

        $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'TUNAI', 'amount' => 1000000, 'fee_percentage' => 0]],
        ])->assertStatus(422)->assertJsonValidationErrors('payments.0.fee_percentage');

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_qris_needs_an_active_qris_provider(): void
    {
        $product = $this->makeProduct();
        $payload = fn ($providerId) => [
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 1000000, 'provider_id' => $providerId]],
        ];

        $this->checkout($payload(null))->assertStatus(422)->assertJsonPath('message', 'Pilih provider QRIS agar potongan MDR dihitung server.');
        $this->checkout($payload($this->paymentProvider('qris', 0.3, 0, false)->id))->assertStatus(422)
            ->assertJsonPath('message', 'Provider pembayaran tidak ditemukan atau tidak aktif.');
        $this->checkout($payload($this->paymentProvider('bank')->id))->assertStatus(422);

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_transfer_books_the_bank_with_the_provider_name_from_the_server(): void
    {
        $product = $this->makeProduct();
        $bank = $this->paymentProvider('bank', 2.5);
        $res = $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1000000, 'provider_id' => $bank->id]],
        ])->assertCreated();

        $res->assertJsonPath('data.payment_provider', $bank->provider_name)->assertJsonPath('data.fee_amount', 0);
        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(1000000, $j['1-102']['debit']);
        $this->assertArrayNotHasKey('6-109', $j);
    }

    public function test_qris_reference_must_be_settled(): void
    {
        $product = $this->makeProduct();
        $provider = $this->paymentProvider('qris');
        $pay = fn (string $orderId) => [
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 1000000, 'provider_id' => $provider->id, 'reference' => $orderId]],
        ];

        $this->checkout($pay('POS-UNKNOWN-'.uniqid()))->assertStatus(422)
            ->assertJsonPath('message', 'Pembayaran QRIS belum diterima (status: tidak ditemukan).');
        $this->checkout($pay($this->qrisOrder(1000000, 'pending')))->assertStatus(422)
            ->assertJsonPath('message', 'Pembayaran QRIS belum diterima (status: pending).');
        $this->assertSame(10, $product->fresh()->product_quantity);

        $orderId = $this->qrisOrder(1000000);
        $res = $this->checkout($pay($orderId))->assertCreated()->assertJsonPath('data.payments.0.reference', $orderId);

        $this->assertEquals(
            SalePayment::where('sale_id', $res->json('data.id'))->value('id'),
            QrisTransaction::where('order_id', $orderId)->value('sale_payment_id')
        );
    }

    public function test_settled_qris_order_backs_only_one_sale(): void
    {
        $product = $this->makeProduct();
        $orderId = $this->qrisOrder(1000000);
        $payload = [
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 1000000, 'provider_id' => $this->paymentProvider('qris')->id, 'reference' => $orderId]],
        ];

        $this->checkout($payload)->assertCreated();
        $this->checkout($payload)->assertStatus(422)
            ->assertJsonPath('message', "Pembayaran QRIS {$orderId} sudah dipakai untuk nota lain.");

        $this->assertSame(9, $product->fresh()->product_quantity);
    }

    public function test_qris_amount_must_equal_the_settled_amount(): void
    {
        $product = $this->makeProduct();
        $orderId = $this->qrisOrder(900000);

        $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'QRIS', 'amount' => 1000000, 'provider_id' => $this->paymentProvider('qris')->id, 'reference' => $orderId]],
        ])->assertStatus(422)
            ->assertJsonPath('message', 'Nominal QRIS yang lunas (Rp 900.000) tidak sama dengan nominal pembayaran QRIS (Rp 1.000.000).');

        $this->assertNull(QrisTransaction::where('order_id', $orderId)->value('sale_payment_id'));
        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_one_qris_order_cannot_pay_two_rows_of_one_sale(): void
    {
        $product = $this->makeProduct();
        $provider = $this->paymentProvider('qris');
        $orderId = $this->qrisOrder(500000);
        $row = ['method' => 'QRIS', 'amount' => 500000, 'provider_id' => $provider->id, 'reference' => $orderId];

        $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [$row, $row],
        ])->assertStatus(422)->assertJsonPath('message', "Pembayaran QRIS {$orderId} sudah dipakai untuk nota lain.");

        // Kolom order_id tidak peka huruf besar/kecil: huruf berbeda tetap order yang sama.
        $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [$row, ['reference' => strtolower($orderId)] + $row],
        ])->assertStatus(422)->assertJsonPath('message', "Pembayaran QRIS {$orderId} sudah dipakai untuk nota lain.");

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_edc_methods_are_rejected(): void
    {
        $product = $this->makeProduct();

        foreach (['EDC_DEBIT', 'EDC_CREDIT'] as $method) {
            $this->checkout([
                'items' => [$this->productLine($product)],
                'payments' => [['method' => $method, 'amount' => 1000000, 'fee_percentage' => 2]],
            ])->assertStatus(422)->assertJsonValidationErrors('payments.0.method');
        }

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_split_cash_and_qris_books_mdr_to_expense_without_surcharge(): void
    {
        $product = $this->makeProduct();
        $res = $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [
                ['method' => 'TUNAI', 'amount' => 400000, 'tendered' => 400000],
                ['method' => 'QRIS', 'amount' => 600000, 'provider_id' => $this->paymentProvider('qris', 0.5)->id],
            ],
        ])->assertCreated();

        $res->assertJsonPath('data.payment_method', 'SPLIT')
            ->assertJsonPath('data.status', 'LUNAS')
            ->assertJsonPath('data.total_amount', 1000000)
            ->assertJsonPath('data.paid_amount', 1000000)
            ->assertJsonPath('data.fee_amount', 3000)
            ->assertJsonCount(2, 'data.payments')
            ->assertJsonMissingPath('data.payments.1.edc_bank')
            ->assertJsonMissingPath('data.payments.1.surcharge_amount');

        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(400000, $j['1-101']['debit']);
        $this->assertEquals(597000, $j['1-102']['debit']);
        $this->assertEquals(3000, $j['6-109']['debit']);
        $this->assertEquals(1000000, $j['4-101']['credit']);
        $this->assertArrayNotHasKey('4-103', $j);
        $this->assertArrayNotHasKey('1-103', $j);
        $this->assertArrayNotHasKey('2-103', $j);
    }

    public function test_bon_checkout_is_rejected(): void
    {
        $product = $this->makeProduct();

        $this->checkout([
            'items' => [$this->productLine($product)],
            'bon' => ['term_days' => 14],
        ])->assertStatus(422)->assertJsonValidationErrors('bon');

        $this->checkout([
            'items' => [$this->productLine($product)],
            'bon' => ['term_days' => 7],
            'payments' => [['method' => 'TUNAI', 'amount' => 1000000]],
        ])->assertStatus(422)->assertJsonValidationErrors('bon');

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_booking_id_is_rejected(): void
    {
        $product = $this->makeProduct();

        $this->checkout([
            'items' => [$this->productLine($product)],
            'booking_id' => 1,
            'payments' => [['method' => 'TUNAI', 'amount' => 1000000]],
        ])->assertStatus(422)->assertJsonValidationErrors('booking_id');

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_service_and_manual_lines(): void
    {
        $service = ServiceMaster::create([
            'service_code' => 'JASA-'.uniqid(), 'service_name' => 'Spooring 3D', 'category' => 'SPOORING',
            'standard_price' => 150000, 'cost_price' => 0, 'is_active' => true,
        ]);
        $product = $this->makeProduct();

        $res = $this->checkout([
            'items' => [
                ['type' => 'SERVICE', 'service_id' => $service->id, 'name' => 'x', 'quantity' => 1, 'unit_price' => 150000],
                ['type' => 'SERVICE', 'is_manual' => true, 'name' => 'Tambal Tubeless', 'quantity' => 4, 'unit_price' => 25000, 'cost_price' => 10000],
            ],
            'payments' => [['method' => 'TUNAI', 'amount' => 250000]],
        ])->assertCreated();

        // Jasa & item manual tidak menyentuh stok produk mana pun.
        $this->assertSame(10, $product->fresh()->product_quantity);
        $res->assertJsonPath('data.items.0.item_name', 'Spooring 3D')
            ->assertJsonPath('data.items.1.total_cost_hpp', 0)
            ->assertJsonPath('data.total_hpp', 0)
            ->assertJsonPath('data.total_profit', 250000);

        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertEquals(250000, $j['4-102']['credit']);
        $this->assertArrayNotHasKey('4-101', $j);
        $this->assertArrayNotHasKey('5-101', $j, 'Jasa manual tidak punya HPP');
    }

    public function test_zero_value_nota_is_saved_without_journal_and_can_be_voided(): void
    {
        $service = ServiceMaster::create([
            'service_code' => 'JASA-'.uniqid(), 'service_name' => 'Cek Tekanan Angin', 'category' => 'LAINNYA',
            'standard_price' => 0, 'cost_price' => 0, 'is_active' => true,
        ]);

        $res = $this->checkout([
            'items' => [['type' => 'SERVICE', 'service_id' => $service->id, 'name' => 'x', 'quantity' => 1, 'unit_price' => 0]],
            'payments' => [],
        ])->assertCreated()
            ->assertJsonPath('data.total_amount', 0)
            ->assertJsonPath('data.status', 'LUNAS')
            ->assertJsonPath('data.journals', []);

        $reference = $res->json('data.reference');
        $this->assertFalse(JournalEntry::where('reference_id', $reference)->exists());

        // Void nota tanpa jurnal: tidak ada jurnal pembalik yang dibuat.
        $this->postJson("/api/v1/pos/transactions/{$res->json('data.id')}/void", ['reason' => 'Salah input'])->assertOk();
        $this->assertFalse(JournalEntry::where('reference_id', $reference)->exists());
    }

    public function test_zero_value_manual_line_checkout_succeeds_without_journal(): void
    {
        $res = $this->checkout([
            'items' => [['type' => 'SERVICE', 'is_manual' => true, 'name' => 'Cek Angin Gratis', 'quantity' => 1, 'unit_price' => 0]],
        ])->assertCreated()->assertJsonPath('data.journals', []);

        $this->assertFalse(JournalEntry::where('reference_id', $res->json('data.reference'))->exists());
    }

    public function test_catalogue_product_at_zero_price_is_rejected(): void
    {
        $product = $this->makeProduct();
        $line = ['unit_price' => 0] + $this->productLine($product, 1);

        $this->checkout(['items' => [$line], 'payments' => []])
            ->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'masih Rp 0'));
    }

    public function test_manual_goods_line_is_rejected_without_side_effects(): void
    {
        $product = $this->makeProduct();

        $this->checkout([
            'items' => [
                $this->productLine($product),
                ['type' => 'PRODUCT', 'is_manual' => true, 'name' => 'Velg Non-Katalog', 'quantity' => 1, 'unit_price' => 500000, 'cost_price' => 300000],
            ],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1500000]],
        ])->assertStatus(422)->assertJsonPath('message', fn ($m) => str_contains($m, 'belum terdaftar di katalog'));

        $this->assertSame(10, $product->fresh()->product_quantity);
    }

    public function test_sale_never_carries_ppn(): void
    {
        $product = $this->makeProduct();
        $res = $this->checkout([
            'items' => [$this->productLine($product)],
            'tax_rate' => 11,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1000000]],
        ])->assertCreated();

        $this->assertEquals(1000000, $res->json('data.total_amount'));
        $this->assertArrayNotHasKey('tax_amount', $res->json('data'));
        $j = $this->journalByAccount($res->json('data.reference'));
        $this->assertArrayNotHasKey('2-1003', $j);
        $this->assertEquals(1000000, $j['1-102']['debit']);
    }

    public function test_insufficient_stock_is_rejected_without_side_effects(): void
    {
        $product = $this->makeProduct(1000000, [[2, 600000, '2026-08-01']]);
        $this->checkout([
            'items' => [$this->productLine($product, 1), $this->productLine($product, 2)],
            'payments' => [['method' => 'TUNAI', 'amount' => 3000000]],
        ])->assertStatus(422)->assertJsonPath('message', "Stok {$product->product_name} tidak cukup (sisa 2).");

        $this->assertSame(2, $product->fresh()->product_quantity);
    }

    public function test_payment_total_must_match_amount_due(): void
    {
        $product = $this->makeProduct();
        $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'TUNAI', 'amount' => 900000]],
        ])->assertStatus(422);
    }

    public function test_unknown_product_is_rejected(): void
    {
        $this->checkout([
            'items' => [['type' => 'PRODUCT', 'product_id' => 999999999, 'name' => 'Hantu', 'quantity' => 1, 'unit_price' => 1000]],
            'payments' => [['method' => 'TUNAI', 'amount' => 1000]],
        ])->assertStatus(422);
    }

    public function test_listing_and_detail_return_receipts(): void
    {
        $product = $this->makeProduct();
        $id = $this->checkout([
            'items' => [$this->productLine($product)],
            'payments' => [['method' => 'TUNAI', 'amount' => 1000000]],
        ])->json('data.id');

        $this->getJson("/api/v1/pos/transactions/{$id}")->assertOk()
            ->assertJsonPath('data.items.0.product.product_name', $product->product_name)
            ->assertJsonPath('data.journals.0.reference_type', 'POS_SALE');
        $this->getJson('/api/v1/pos/transactions')->assertOk()->assertJsonPath('data.0.id', $id);
    }

    public function test_kasir_cannot_use_nota_discount_to_push_product_below_catalog_price(): void
    {
        // Katalog Rp 1.000.000, HPP Rp 600.000 (min +15% = Rp 690.000).
        // Diskon nota Rp 100.000 membuat efektif Rp 900.000: masih di atas HPP+15%, tapi di bawah katalog untuk KASIR.
        $product = $this->makeProduct(1000000, [[5, 600000, '2026-08-01']]);
        $this->actingAsRole('KASIR');

        $this->checkout([
            'items' => [$this->productLine($product, 1)],
            'discount_amount' => 100000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 900000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'Role Kasir') && str_contains($m, 'diskon nota') && str_contains($m, 'katalog'));

        $this->assertSame(5, $product->fresh()->product_quantity);
    }

    public function test_owner_cannot_use_nota_discount_to_push_product_below_minimum_margin(): void
    {
        // Katalog Rp 1.000.000, HPP Rp 600.000 (min +15% = Rp 690.000).
        // Diskon nota Rp 350.000 membuat efektif Rp 650.000 < Rp 690.000 -> ditolak bahkan untuk OWNER.
        $product = $this->makeProduct(1000000, [[5, 600000, '2026-08-01']]);

        $this->checkout([
            'items' => [$this->productLine($product, 1)],
            'discount_amount' => 350000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 650000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'Diskon nota') && str_contains($m, 'minimal 15%'));

        // Multi-baris: produk 1.000.000 (HPP 800.000, min 920.000) + jasa 100.000 = subtotal 1.100.000.
        // Diskon nota 110.000 (10%) -> porsi produk 100.000 -> efektif produk 900.000 < 920.000 -> ditolak.
        $productB = $this->makeProduct(1000000, [[5, 800000, '2026-08-01']]);
        $service = ServiceMaster::create([
            'service_code' => 'JASA-'.uniqid(),
            'service_name' => 'Balancing',
            'category' => 'BALANCING',
            'standard_price' => 100000,
            'cost_price' => 0,
            'is_active' => true,
        ]);

        $this->checkout([
            'items' => [
                $this->productLine($productB, 1),
                ['type' => 'SERVICE', 'service_id' => $service->id, 'name' => 'Balancing', 'quantity' => 1, 'unit_price' => 100000],
            ],
            'discount_amount' => 110000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 990000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'Diskon nota') && str_contains($m, 'minimal 15%'));

        $this->assertSame(5, $product->fresh()->product_quantity);
        $this->assertSame(5, $productB->fresh()->product_quantity);
    }

    public function test_valid_nota_discount_succeeds_for_kasir_and_owner_with_balanced_journals(): void
    {
        // 1. KASIR: naikkan harga nota untuk reimburse (1.000.000 -> 1.200.000) lalu beri diskon nota 100.000
        //    Efektif = 1.100.000 >= katalog 1.000.000 & >= min 690.000 -> sukses 201.
        $product = $this->makeProduct(1000000, [[5, 600000, '2026-08-01']]);
        $this->actingAsRole('KASIR');

        $kasirProductRes = $this->checkout([
            'items' => [[
                'type' => 'PRODUCT',
                'product_id' => $product->id,
                'name' => $product->product_name,
                'quantity' => 1,
                'unit_price' => 1200000,
                'override_reason' => 'Permintaan pembeli untuk reimburse',
            ]],
            'discount_amount' => 100000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1100000]],
        ])->assertCreated()
            ->assertJsonPath('data.total_amount', 1100000)
            ->assertJsonPath('data.discount_amount', 100000);

        $jKasir = $this->journalByAccount($kasirProductRes->json('data.reference'));
        $this->assertEquals(1100000, $jKasir['1-102']['debit']);
        $this->assertEquals(100000, $jKasir['4-901']['debit']);
        $this->assertEquals(1200000, $jKasir['4-101']['credit']);

        // 2. KASIR: nota khusus jasa dengan diskon nota -> sukses 201.
        $service = ServiceMaster::create([
            'service_code' => 'JASA-'.uniqid(),
            'service_name' => 'Spooring 3D',
            'category' => 'SPOORING',
            'standard_price' => 200000,
            'cost_price' => 0,
            'is_active' => true,
        ]);

        $kasirServiceRes = $this->checkout([
            'items' => [[
                'type' => 'SERVICE',
                'service_id' => $service->id,
                'name' => 'Spooring 3D',
                'quantity' => 1,
                'unit_price' => 200000,
            ]],
            'discount_amount' => 25000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 175000]],
        ])->assertCreated()
            ->assertJsonPath('data.total_amount', 175000);

        $jService = $this->journalByAccount($kasirServiceRes->json('data.reference'));
        $this->assertEquals(175000, $jService['1-102']['debit']);
        $this->assertEquals(25000, $jService['4-901']['debit']);
        $this->assertEquals(200000, $jService['4-102']['credit']);

        // 3. OWNER: diskon nota menurunkan di bawah katalog (1.000.000 -> 800.000) tapi masih >= min 690.000 -> sukses 201.
        $this->actingAsRole('OWNER');
        $ownerRes = $this->checkout([
            'items' => [$this->productLine($product, 1)],
            'discount_amount' => 200000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 800000]],
        ])->assertCreated()
            ->assertJsonPath('data.total_amount', 800000)
            ->assertJsonPath('data.discount_amount', 200000);

        $jOwner = $this->journalByAccount($ownerRes->json('data.reference'));
        $this->assertEquals(800000, $jOwner['1-102']['debit']);
        $this->assertEquals(200000, $jOwner['4-901']['debit']);
        $this->assertEquals(1000000, $jOwner['4-101']['credit']);
    }

    public function test_inactive_service_is_rejected_at_checkout(): void
    {
        $service = ServiceMaster::create([
            'service_code' => 'JASA-OFF-'.uniqid(),
            'service_name' => 'Jasa Nonaktif',
            'category' => 'LAINNYA',
            'standard_price' => 100000,
            'cost_price' => 0,
            'is_active' => false,
        ]);

        $this->checkout([
            'items' => [[
                'type' => 'SERVICE',
                'service_id' => $service->id,
                'name' => 'Jasa Nonaktif',
                'quantity' => 1,
                'unit_price' => 100000,
            ]],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 100000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', 'Jasa "Jasa Nonaktif" tidak ditemukan atau sudah nonaktif.');
    }

    public function test_brand_specific_minimum_markup_error_shows_actual_brand_percentage(): void
    {
        $brand = Brand::create([
            'name' => 'PremiumTestBrand-'.uniqid(),
            'is_partner' => true,
            'min_markup_percent' => 25.00,
            'default_markup_percent' => 30.00,
        ]);

        // HPP Rp 1.000.000, merek min +25% -> min harga jual Rp 1.250.000.
        $product = $this->makeProduct(1400000, [[5, 1000000, '2026-08-01']]);
        $product->update(['brand' => $brand->name, 'brand_id' => $brand->id]);

        // 1. Pelanggaran di level baris (CartLines::build): pesan menampilkan "25%", bukan hardcoded "15%".
        $this->checkout([
            'items' => [$this->productLine($product, 1, 1200000)],
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1200000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'minimal 25%') && ! str_contains($m, '15%'));

        // 2. Pelanggaran lewat diskon nota (CartLines::enforceNotaDiscount): pesan juga menampilkan "25%".
        $this->checkout([
            'items' => [$this->productLine($product, 1)],
            'discount_amount' => 200000,
            'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 1200000]],
        ])->assertStatus(422)
            ->assertJsonPath('message', fn (string $m) => str_contains($m, 'minimal 25%') && ! str_contains($m, '15%'));

        $this->assertSame(5, $product->fresh()->product_quantity);
    }
}
