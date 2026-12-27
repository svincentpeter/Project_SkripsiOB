<?php

namespace Tests\Feature;

use App\Models\Account;
use App\Models\CashSession;
use App\Models\Customer;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Sale;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class PosBonDpAndShiftTest extends TestCase
{
    use DatabaseTransactions;

    private User $owner;

    private User $kasir;

    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();

        $this->owner = User::firstOrCreate(
            ['email' => 'owner-bondp@omahban.test'],
            ['username' => 'owner_bondp', 'name' => 'Owner BON DP', 'password' => bcrypt('Secret123!'), 'role' => 'OWNER', 'is_active' => true]
        );
        $this->kasir = User::firstOrCreate(
            ['email' => 'kasir-bondp@omahban.test'],
            ['username' => 'kasir_bondp', 'name' => 'Kasir BON DP', 'password' => bcrypt('Secret123!'), 'role' => 'KASIR', 'is_active' => true]
        );

        // Bersihkan shift terbuka yang mungkin ada di DB testing transaksi ini.
        CashSession::where('status', '!=', CashSession::CLOSED)->delete();

        $this->product = Product::create([
            'product_code' => 'TEST-BON-DP-01',
            'barcode' => 'TEST-BON-DP-01',
            'product_name' => 'Ban Uji BON & DP 185/65 R15',
            'brand' => 'Accelera',
            'product_size' => '185/65 R15',
            'product_cost' => 500000,
            'product_price' => 800000,
            'product_quantity' => 10,
            'is_active' => true,
            'branch_id' => 3,
        ]);

        ProductBatch::create([
            'product_id' => $this->product->id,
            'batch_code' => 'BATCH-TEST-BON-01',
            'source_name' => 'Test Seed',
            'purchase_date' => now()->toDateString(),
            'batch_cost' => 500000,
            'initial_qty' => 10,
            'remaining_qty' => 10,
            'branch_id' => 3,
        ]);
    }

    public function test_pos_bon_creates_balanced_receivable_journal_and_kasir_can_settle(): void
    {
        // 1. Validasi: BON tanpa nama pelanggan ditolak 422
        $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'bon',
                'customer_name' => 'Pelanggan Umum',
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 1, 'unit_price' => 800000]],
                'payments' => [],
            ])
            ->assertStatus(422);

        // 2. Checkout BON valid
        $dueDate = now()->addDays(14)->toDateString();
        $res = $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'bon',
                'customer_name' => 'PT Bengkel Sejahtera',
                'customer_phone' => '08123456789',
                'due_date' => $dueDate,
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 2, 'unit_price' => 800000]],
                'payments' => [],
            ])
            ->assertCreated();

        $saleId = $res->json('data.id');
        $this->assertSame('BELUM_LUNAS', $res->json('data.status'));
        $this->assertSame('bon', $res->json('data.transaction_tag'));
        $this->assertSame('HUTANG_BON', $res->json('data.payment_method'));
        $this->assertEquals(1600000.0, (float) $res->json('data.remaining_amount'));

        // Cek stok FIFO terpotong 2 unit
        $this->assertSame(8, (int) $this->product->fresh()->product_quantity);

        // Cek jurnal seimbang: Dr 1-103 1.600.000, Dr 5-101 1.000.000 / Cr 4-101 1.600.000, Cr 1-104 1.000.000
        $journal = JournalEntry::with('items.account')->where('reference_id', $res->json('data.reference'))->firstOrFail();
        $this->assertEquals((float) $journal->total_debit, (float) $journal->total_credit);
        $dr103 = $journal->items->first(fn ($i) => $i->account->account_code === '1-103');
        $this->assertEquals(1600000.0, (float) $dr103->debit);

        // Cek otomatis terdaftar di Buku Pembantu Piutang & Master Pelanggan
        $rec = OpeningReceivable::where('sale_id', $saleId)->firstOrFail();
        $this->assertSame('POS_BON', $rec->source_type);
        $this->assertEquals(1600000.0, (float) $rec->total_amount);
        $this->assertTrue(Customer::where('customer_name', 'PT Bengkel Sejahtera')->exists());

        // 3. Kasir melunasi piutang via Bank BCA (1-102) → status nota & piutang otomatis LUNAS
        $this->actingAs($this->kasir)
            ->postJson("/api/v1/accounting/opening-balance/receivables/{$rec->id}/payments", [
                'payment_date' => now()->toDateString(),
                'amount' => 1600000,
                'account_code' => '1-102',
                'notes' => 'Pelunasan transfer BCA',
            ])
            ->assertCreated();

        $this->assertSame('LUNAS', $rec->fresh()->status);
        $this->assertSame('LUNAS', Sale::findOrFail($saleId)->status);
        $this->assertEquals(1600000.0, (float) Sale::findOrFail($saleId)->paid_amount);
    }

    public function test_pos_dp_books_partial_payment_and_remaining_receivable_and_void_guard(): void
    {
        // Validasi: DP >= total ditolak 422
        $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'dp',
                'customer_name' => 'Bpk. Santoso',
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 1, 'unit_price' => 800000]],
                'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 800000]],
            ])
            ->assertStatus(422);

        // Checkout DP valid: Total 800.000, DP Transfer BCA 300.000, Sisa Piutang 500.000
        $res = $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'dp',
                'customer_name' => 'Bpk. Santoso',
                'due_date' => now()->addDays(7)->toDateString(),
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 1, 'unit_price' => 800000]],
                'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 300000]],
            ])
            ->assertCreated();

        $saleId = $res->json('data.id');
        $this->assertSame('DP', $res->json('data.status'));
        $this->assertSame('dp', $res->json('data.transaction_tag'));
        $this->assertEquals(300000.0, (float) $res->json('data.dp_applied'));
        $this->assertEquals(500000.0, (float) $res->json('data.remaining_amount'));

        $journal = JournalEntry::with('items.account')->where('reference_id', $res->json('data.reference'))->firstOrFail();
        $this->assertEquals(300000.0, (float) $journal->items->first(fn ($i) => $i->account->account_code === '1-102')->debit);
        $this->assertEquals(500000.0, (float) $journal->items->first(fn ($i) => $i->account->account_code === '1-103')->debit);

        $rec = OpeningReceivable::where('sale_id', $saleId)->firstOrFail();
        $this->assertSame('POS_DP', $rec->source_type);
        $this->assertEquals(500000.0, (float) $rec->total_amount);

        // Void nota DP yang belum dilunasi → stok kembali, piutang jadi BATAL
        $this->actingAs($this->owner)
            ->postJson("/api/v1/pos/transactions/{$saleId}/void", ['reason' => 'Pelanggan batal pasang ban'])
            ->assertOk();

        $this->assertSame('VOID', Sale::findOrFail($saleId)->status);
        $this->assertSame('BATAL', $rec->fresh()->status);
        $this->assertSame(10, (int) $this->product->fresh()->product_quantity);
    }

    public function test_kasir_close_shift_appears_in_owner_pending_approval_and_clears_on_acc(): void
    {
        // Kasir buka shift
        $openRes = $this->actingAs($this->kasir)
            ->postJson('/api/v1/cash-sessions/open', [
                'opening_float' => 0,
                'opening_note' => 'Uji buka shift',
            ])
            ->assertCreated();
        $sessionId = $openRes->json('data.id');

        // Kasir tutup shift
        $this->actingAs($this->kasir)
            ->postJson("/api/v1/cash-sessions/{$sessionId}/close", [
                'counted_cash' => 0,
            ])
            ->assertOk();

        // Owner mengecek daftar shift PENDING_APPROVAL (sumber notifikasi lonceng Owner)
        $pending = $this->actingAs($this->owner)
            ->getJson('/api/v1/cash-sessions?status=PENDING_APPROVAL')
            ->assertOk()
            ->json('data');

        $this->assertTrue(collect($pending)->contains('id', $sessionId));

        // Owner klik Setujui (ACC) shift
        $this->actingAs($this->owner)
            ->postJson("/api/v1/cash-sessions/{$sessionId}/approve")
            ->assertOk();

        // Setelah di-ACC, shift hilang dari daftar PENDING_APPROVAL
        $pendingAfter = $this->actingAs($this->owner)
            ->getJson('/api/v1/cash-sessions?status=PENDING_APPROVAL')
            ->assertOk()
            ->json('data');
        $this->assertFalse(collect($pendingAfter)->contains('id', $sessionId));
    }

    public function test_bon_and_dp_checkout_generates_piu_before_jrn_and_avoids_redundant_account_update(): void
    {
        // Pastikan akun 1-103 sudah aktif terlebih dahulu.
        Account::where('account_code', '1-103')->update(['is_active' => true]);

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });

        // 1. Checkout BON ketika 1-103 sudah aktif: tidak boleh ada UPDATE accounts, dan lock PIU sebelum JRN.
        $bonRes = $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'bon',
                'customer_name' => 'Bengkel Lock Order BON',
                'due_date' => now()->addDays(14)->toDateString(),
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 1, 'unit_price' => 800000]],
                'payments' => [],
            ])
            ->assertCreated();

        $bonSaleId = $bonRes->json('data.id');
        $bonJournal = JournalEntry::where('reference_id', $bonRes->json('data.reference'))->firstOrFail();
        $bonRec = OpeningReceivable::where('sale_id', $bonSaleId)->firstOrFail();
        $this->assertStringStartsWith('PIU-BON-', $bonRec->receivable_number);
        $this->assertSame($bonJournal->entry_number, $bonRec->journal_entry_number);
        $this->assertEquals((float) $bonJournal->total_debit, (float) $bonJournal->total_credit);

        $accountUpdates = array_filter($queries, fn ($sql) => str_starts_with($sql, 'update `accounts`'));
        $this->assertEmpty($accountUpdates, 'Akun 1-103 yang sudah aktif tidak boleh di-UPDATE ulang.');

        $piuLockIdx = null;
        $jrnLockIdx = null;
        foreach ($queries as $idx => $sql) {
            if ($piuLockIdx === null && str_contains($sql, '`opening_receivables`') && str_contains($sql, 'for update')) {
                $piuLockIdx = $idx;
            }
            if ($jrnLockIdx === null && str_contains($sql, '`journal_entries`') && str_contains($sql, 'for update')) {
                $jrnLockIdx = $idx;
            }
        }
        $this->assertNotNull($piuLockIdx, 'Query lock nomor PIU tidak ditemukan.');
        $this->assertNotNull($jrnLockIdx, 'Query lock nomor JRN tidak ditemukan.');
        $this->assertLessThan($jrnLockIdx, $piuLockIdx, 'Urutan kunci harus PIU → JRN, bukan JRN → PIU.');

        // 2. Checkout DP ketika 1-103 nonaktif: akun 1-103 harus diaktifkan kembali, PIU-DP terhubung ke JRN seimbang.
        Account::where('account_code', '1-103')->update(['is_active' => false]);
        $queries = [];

        $dpRes = $this->actingAs($this->kasir)
            ->postJson('/api/v1/pos/checkout', [
                'transaction_tag' => 'dp',
                'customer_name' => 'Bengkel Lock Order DP',
                'due_date' => now()->addDays(7)->toDateString(),
                'items' => [['type' => 'PRODUCT', 'product_id' => $this->product->id, 'name' => $this->product->product_name, 'quantity' => 1, 'unit_price' => 800000]],
                'payments' => [['method' => 'TRANSFER_BCA', 'amount' => 250000]],
            ])
            ->assertCreated();

        $this->assertTrue((bool) Account::where('account_code', '1-103')->value('is_active'));
        $dpSaleId = $dpRes->json('data.id');
        $dpJournal = JournalEntry::where('reference_id', $dpRes->json('data.reference'))->firstOrFail();
        $dpRec = OpeningReceivable::where('sale_id', $dpSaleId)->firstOrFail();
        $this->assertStringStartsWith('PIU-DP-', $dpRec->receivable_number);
        $this->assertSame($dpJournal->entry_number, $dpRec->journal_entry_number);
        $this->assertEquals((float) $dpJournal->total_debit, (float) $dpJournal->total_credit);

        $dpPiuLockIdx = null;
        $dpJrnLockIdx = null;
        foreach ($queries as $idx => $sql) {
            if ($dpPiuLockIdx === null && str_contains($sql, '`opening_receivables`') && str_contains($sql, 'for update')) {
                $dpPiuLockIdx = $idx;
            }
            if ($dpJrnLockIdx === null && str_contains($sql, '`journal_entries`') && str_contains($sql, 'for update')) {
                $dpJrnLockIdx = $idx;
            }
        }
        $this->assertNotNull($dpPiuLockIdx);
        $this->assertNotNull($dpJrnLockIdx);
        $this->assertLessThan($dpJrnLockIdx, $dpPiuLockIdx);
    }
}
