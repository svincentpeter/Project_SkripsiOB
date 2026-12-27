<?php

namespace Tests\Feature;

use App\Models\BankReconciliation;
use App\Models\FixedAsset;
use App\Models\OpeningReceivable;
use App\Models\Purchase;
use App\Models\PurchasePayment;
use App\Models\PurchaseReturn;
use App\Models\Sale;
use App\Services\Accounting\BankReconciliationService;
use App\Services\Accounting\CashFlowReport;
use App\Services\Accounting\FinancialReportService;
use App\Services\AccountingEngine;
use App\Services\JournalDraft;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\TestCase;

class CalkReportTest extends TestCase
{
    use DatabaseTransactions;

    private const URL = '/api/v1/reports/calk';

    /** @param list<array{0: string, 1: float, 2: float}> $lines */
    private function postJournal(string $date, array $lines): void
    {
        $draft = new JournalDraft();
        foreach ($lines as [$code, $debit, $credit]) {
            $debit > 0 ? $draft->debit($code, $debit, 'uji') : $draft->credit($code, $credit, 'uji');
        }
        $draft->post(app(AccountingEngine::class), 'TEST', 'CALK-'.uniqid(), 'Uji CALK', $date);
    }

    public function test_calk_states_compliance_entity_and_policies(): void
    {
        $data = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data');

        $this->assertSame('2019-06', $data['period']);
        $this->assertSame('2019-06-30', $data['end_date']);
        $this->assertSame('Omah Ban Cabang 3', $data['entity']['name']);
        $this->assertStringContainsString('SAK EMKM', $data['compliance']);

        $policies = implode(' ', array_column($data['policies'], 'body'));
        $this->assertStringContainsString('FIFO', $policies);
        $this->assertStringContainsString('garis lurus', $policies);
        $this->assertStringContainsString('PPh Final sebesar 0,5%', $policies);
        $this->assertStringContainsString('non-PKP', $policies);
    }

    public function test_notes_agree_with_the_ledger_at_period_end(): void
    {
        $this->postJournal('2019-06-03', [['1-102', 5000000, 0], ['3-101', 0, 5000000]]);
        $this->postJournal('2019-06-04', [['1-105', 1200000, 0], ['1-102', 0, 1200000]]);
        $this->postJournal('2019-06-30', [['6-102', 300000, 0], ['2-102', 0, 300000]]);

        $purchase = Purchase::create([
            'purchase_number' => 'GR-CALK-'.uniqid(), 'supplier_name' => 'PT Uji Ban', 'purchase_date' => '2019-06-05',
            'payment_method' => 'TEMPO', 'total_amount' => 1000000, 'paid_amount' => 400000, 'status' => 'SEBAGIAN',
        ]);
        $this->postJournal('2019-06-05', [['1-104', 1000000, 0], ['2-101', 0, 1000000]]);
        PurchasePayment::create(['purchase_id' => $purchase->id, 'payment_date' => '2019-06-20', 'amount' => 400000, 'account_code' => '1-102']);
        $this->postJournal('2019-06-20', [['2-101', 400000, 0], ['1-102', 0, 400000]]);
        // Pembayaran sesudah akhir periode tidak mengurangi hutang per 30 Juni.
        PurchasePayment::create(['purchase_id' => $purchase->id, 'payment_date' => '2019-07-02', 'amount' => 100000, 'account_code' => '1-102']);

        $notes = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes');

        $cash = CashFlowReport::cashBalances('2019-06-30');
        $this->assertEquals(round($cash['1-101'] + $cash['1-102'], 2), $notes['cash_and_bank']['total']);
        $this->assertSame(['1-101', '1-102'], array_column($notes['cash_and_bank']['lines'], 'code'));

        $sheet = app(FinancialReportService::class)->balanceSheet('2019-06-30');
        $this->assertEquals($sheet['equity']['total'], $notes['equity']['total']);
        $prepaid = collect($sheet['current_assets']['lines'])->firstWhere('code', '1-105')['amount'];
        $accrued = collect($sheet['liabilities']['lines'])->firstWhere('code', '2-102')['amount'];
        $this->assertEquals($prepaid, $notes['prepaid_expenses']['balance']);
        $this->assertEquals($accrued, $notes['accrued_expenses']['balance']);

        // Setiap angka buku besar di CALK sama dengan baris laporan posisi keuangan pada tanggal yang sama.
        $line = fn (string $section, string $code) => (float) (collect($sheet[$section]['lines'])->firstWhere('code', $code)['amount'] ?? 0);
        foreach ($notes['cash_and_bank']['lines'] as $cashLine) {
            $this->assertEquals($line('current_assets', $cashLine['code']), $cashLine['amount']);
        }
        $this->assertEquals($line('current_assets', '1-104'), $notes['inventory']['ledger_balance']);
        $this->assertEquals($line('fixed_assets', '1-201'), $notes['fixed_assets']['ledger_cost']);
        $this->assertEquals(-$line('fixed_assets', '1-202'), $notes['fixed_assets']['ledger_accumulated']);
        $this->assertEquals($line('liabilities', '2-101'), $notes['payables']['ledger_balance']);
        $this->assertEquals($sheet['equity']['lines'], $notes['equity']['lines']);

        $supplier = collect($notes['payables']['suppliers'])->firstWhere('supplier_name', 'PT Uji Ban');
        $this->assertEquals(600000, $supplier['amount']);
        $this->assertEquals(
            round($notes['payables']['ledger_balance'] - $notes['payables']['subledger_total'], 2),
            $notes['payables']['other_adjustments']
        );
    }

    private function tempoPurchase(string $supplier, string $date, float $total): Purchase
    {
        $purchase = Purchase::create([
            'purchase_number' => 'GR-CALK-'.uniqid(), 'supplier_name' => $supplier, 'purchase_date' => $date,
            'payment_method' => 'TEMPO', 'total_amount' => $total, 'paid_amount' => 0, 'status' => 'BELUM_LUNAS',
        ]);
        $this->postJournal($date, [['1-104', $total, 0], ['2-101', 0, $total]]);

        return $purchase;
    }

    /** Retur/pembatalan seperti PurchaseReturnService: hutang berkurang sebesar payable_amount pada return_date. */
    private function returnGoods(Purchase $purchase, string $kind, string $date, float $payable): void
    {
        PurchaseReturn::create([
            'reference' => 'RTB-CALK-'.uniqid(), 'purchase_id' => $purchase->id, 'kind' => $kind, 'return_date' => $date,
            'reason' => 'uji', 'quantity' => 1, 'total_amount' => $payable, 'payable_amount' => $payable,
        ]);
        $this->postJournal($date, [['2-101', $payable, 0], ['1-104', 0, $payable]]);
    }

    public function test_payables_net_returns_and_cancellations_dated_within_the_period(): void
    {
        $baseline = fn (string $period) => $this->getJson(self::URL.'?period='.$period)->json('data.notes.payables.other_adjustments');
        $juneBefore = $baseline('2019-06');
        $mayBefore = $baseline('2019-05');

        $cancelled = $this->tempoPurchase('PT Batal Uji', '2019-05-10', 800000);
        $this->returnGoods($cancelled, 'CANCEL', '2019-06-12', 800000);
        $partial = $this->tempoPurchase('PT Retur Uji', '2019-06-05', 1000000);
        $this->returnGoods($partial, 'RETURN', '2019-06-15', 250000);

        $june = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.payables');
        $this->assertNull(collect($june['suppliers'])->firstWhere('supplier_name', 'PT Batal Uji'));
        $this->assertEquals(750000, collect($june['suppliers'])->firstWhere('supplier_name', 'PT Retur Uji')['amount']);
        $this->assertEquals($juneBefore, $june['other_adjustments']);

        // Per akhir Mei faktur itu belum dibatalkan, jadi masih terhutang penuh.
        $may = $this->getJson(self::URL.'?period=2019-05')->assertOk()->json('data.notes.payables');
        $this->assertEquals(800000, collect($may['suppliers'])->firstWhere('supplier_name', 'PT Batal Uji')['amount']);
        $this->assertEquals($mayBefore, $may['other_adjustments']);
    }

    public function test_cash_note_copies_the_bank_reconciliation_when_one_exists(): void
    {
        $this->getJson(self::URL.'?period=2019-06')->assertOk()
            ->assertJsonPath('data.notes.cash_and_bank.bank_statement_balance', null)
            ->assertJsonPath('data.notes.cash_and_bank.bank_reconciled', null);

        BankReconciliation::create(['period' => '2019-06', 'statement_ending_balance' => 1234567, 'branch_id' => 3]);
        $report = app(BankReconciliationService::class)->report('2019-06');

        $cash = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.cash_and_bank');
        $this->assertEquals(1234567, $cash['bank_statement_balance']);
        $this->assertSame($report['is_reconciled'], $cash['bank_reconciled']);
    }

    public function test_asset_voided_after_the_period_end_is_still_listed_for_that_period(): void
    {
        $id = $this->postJson('/api/v1/accounting/fixed-assets', [
            'name' => 'Dongkrak Buaya', 'category' => 'PERALATAN_BENGKEL', 'acquisition_date' => '2019-06-03',
            'acquisition_cost' => 1200000, 'useful_life_months' => 12, 'funding' => 'TUNAI',
        ])->assertCreated()->json('data.asset.id');
        $this->postJson("/api/v1/accounting/fixed-assets/{$id}/void", ['reason' => 'salah input'])->assertOk();

        $listed = fn (string $period) => collect($this->getJson(self::URL.'?period='.$period)->assertOk()->json('data.notes.fixed_assets.assets'))
            ->contains('name', 'Dongkrak Buaya');
        $this->assertTrue($listed('2019-06'));
        $this->assertFalse($listed(now()->format('Y-m')));

        FixedAsset::whereKey($id)->update(['voided_at' => '2019-07-01 00:00:00']);
        $this->assertTrue($listed('2019-06'));
        FixedAsset::whereKey($id)->update(['voided_at' => '2019-06-30 23:59:59']);
        $this->assertFalse($listed('2019-06'));
    }

    public function test_fixed_asset_note_follows_the_register_and_depreciation(): void
    {
        $this->postJson('/api/v1/accounting/fixed-assets', [
            'name' => 'Kompresor Angin', 'category' => 'PERALATAN_BENGKEL', 'acquisition_date' => '2019-06-03',
            'acquisition_cost' => 2400000, 'useful_life_months' => 24, 'funding' => 'TUNAI',
        ])->assertCreated();
        $this->postJson('/api/v1/accounting/fixed-assets/depreciation', ['period' => '2019-06'])->assertCreated();

        $note = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.fixed_assets');
        $asset = collect($note['assets'])->firstWhere('name', 'Kompresor Angin');

        $this->assertEquals(2400000, $asset['cost']);
        $this->assertEquals(100000, $asset['accumulated']);
        $this->assertEquals(2300000, $asset['book_value']);
        $this->assertSame('Peralatan & Mesin Bengkel', $asset['category']);
        $this->assertEquals(100000, $note['depreciation_expense']);
        $opex = app(FinancialReportService::class)->incomeStatement('2019-06-01', '2019-06-30')['operating_expenses']['lines'];
        $this->assertEquals(collect($opex)->firstWhere('code', '6-111')['amount'], $note['depreciation_expense']);

        $this->getJson(self::URL.'?period=2019-05')->assertOk()->assertJsonPath('data.notes.fixed_assets.assets', []);
    }

    public function test_inventory_breakdown_is_only_given_for_the_current_month(): void
    {
        $this->getJson(self::URL.'?period=2019-06')
            ->assertOk()
            ->assertJsonPath('data.notes.inventory.method', 'FIFO')
            ->assertJsonPath('data.notes.inventory.breakdown', [])
            ->assertJsonPath('data.notes.inventory.breakdown_as_of', null);

        $this->getJson(self::URL.'?period='.now()->format('Y-m'))
            ->assertOk()
            ->assertJsonPath('data.notes.inventory.breakdown_as_of', now()->toDateString());
    }

    public function test_period_is_required_and_cannot_be_in_the_future(): void
    {
        $this->getJson(self::URL)->assertStatus(422)->assertJsonValidationErrors('period');
        $this->getJson(self::URL.'?period='.now()->addMonthNoOverflow()->format('Y-m'))->assertStatus(422);
    }

    public function test_roles_without_report_access_are_forbidden(): void
    {
        $this->actingAsRole('KASIR');
        $this->getJson(self::URL.'?period=2019-06')->assertForbidden();
    }

    public function test_calk_includes_historical_voided_receivable_and_excludes_unsynced_workspace_rows(): void
    {
        $unique = uniqid();
        // 1. Piutang nota POS BON di Juni 2019 yang baru di-void di Juli 2019: tetap tampil di CALK Juni, hilang di Juli.
        $bonSale = Sale::create([
            'reference' => 'OB3-CALK-'.$unique,
            'date' => '2019-06-10',
            'customer_name' => 'PT Void Juli '.$unique,
            'cashier_name' => 'Kasir Uji',
            'gross_sales_amount' => 1500000,
            'discount_amount' => 0,
            'total_amount' => 1500000,
            'paid_amount' => 0,
            'change_amount' => 0,
            'payment_method' => 'BON',
            'status' => 'VOID',
            'transaction_tag' => 'bon',
            'voided_at' => '2019-07-05 10:00:00',
        ]);
        $this->postJournal('2019-06-10', [['1-103', 1500000, 0], ['4-101', 0, 1500000]]);
        $this->postJournal('2019-07-05', [['4-101', 1500000, 0], ['1-103', 0, 1500000]]);
        OpeningReceivable::create([
            'receivable_number' => 'PIU-BON-'.$unique,
            'sale_id' => $bonSale->id,
            'source_type' => 'POS_BON',
            'customer_name' => 'PT Void Juli '.$unique,
            'receivable_date' => '2019-06-10',
            'total_amount' => 1500000,
            'paid_amount' => 0,
            'status' => 'BATAL',
            'journal_entry_number' => 'JRN-SYNC-'.$unique,
            'voided_at' => '2019-07-05 10:00:00',
        ]);

        // 2. Baris workspace piutang & utang belum disinkron ke COA (journal_entry_number = null): harus dikecualikan.
        OpeningReceivable::create([
            'receivable_number' => 'SA-PIU-'.$unique,
            'customer_name' => 'PT Draft Piutang '.$unique,
            'receivable_date' => '2019-06-12',
            'total_amount' => 900000,
            'paid_amount' => 0,
            'status' => 'BELUM_LUNAS',
            'journal_entry_number' => null,
        ]);
        Purchase::create([
            'purchase_number' => 'SA-HUT-'.$unique,
            'supplier_name' => 'PT Draft Utang '.$unique,
            'purchase_date' => '2019-06-12',
            'payment_method' => 'TEMPO',
            'total_amount' => 700000,
            'paid_amount' => 0,
            'status' => 'BELUM_LUNAS',
            'journal_entry_number' => null,
        ]);

        $june = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data');
        $policies = implode(' ', array_column($june['policies'], 'body'));
        $this->assertStringContainsString('BON/DP', $policies);
        $this->assertStringContainsString('1-103', $policies);

        $juneRec = collect($june['notes']['receivables']['customers']);
        $this->assertEquals(1500000.0, $juneRec->firstWhere('customer_name', 'PT Void Juli '.$unique)['amount']);
        $this->assertNull($juneRec->firstWhere('customer_name', 'PT Draft Piutang '.$unique));
        $this->assertNull(collect($june['notes']['payables']['suppliers'])->firstWhere('supplier_name', 'PT Draft Utang '.$unique));

        $july = $this->getJson(self::URL.'?period=2019-07')->assertOk()->json('data');
        $this->assertNull(collect($july['notes']['receivables']['customers'])->firstWhere('customer_name', 'PT Void Juli '.$unique));

        // Endpoint daftar piutang mengecualikan baris belum sinkron dari subledger_outstanding & difference, dan melaporkannya di unsynced_outstanding.
        $listMeta = $this->getJson('/api/v1/accounting/opening-balance/receivables')->assertOk()->json('meta');
        $this->assertGreaterThanOrEqual(900000.0, (float) $listMeta['unsynced_outstanding']);
        $this->assertEquals(
            round((float) $listMeta['subledger_outstanding'] - (float) $listMeta['ledger_balance'], 2),
            (float) $listMeta['difference']
        );
    }

    public function test_voided_standalone_opening_receivable_is_excluded_from_creation_month_calk_while_pos_bon_void_is_kept(): void
    {
        $unique = uniqid();
        $juneBefore = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.receivables');
        $julyBefore = $this->getJson(self::URL.'?period=2019-07')->assertOk()->json('data.notes.receivables');

        // 1. Saldo awal piutang mandiri (SA-PIU-*) dibuat bulan Juni 2019 lalu di-void di bulan Juli 2019.
        //    Karena OPENING_REVERSAL dibukukan mundur ke receivable_date (2019-06-10), saldo 1-103 Juni = 0
        //    sehingga SA-PIU-* yang BATAL TIDAK boleh tampil di CALK Juni 2019.
        $openingRes = $this->postJson('/api/v1/accounting/opening-balance/receivables', [
            'customer_name' => 'PT Saldo Awal Void '.$unique,
            'receivable_date' => '2019-06-10',
            'amount' => 1200000,
            'invoice_number' => 'INV-SA-'.$unique,
        ])->assertCreated();
        $openingId = $openingRes->json('data.receivable.id');

        $this->postJson("/api/v1/accounting/opening-balance/receivables/{$openingId}/void", [
            'reason' => 'Salah input saldo awal piutang',
        ])->assertCreated();
        OpeningReceivable::whereKey($openingId)->update(['voided_at' => '2019-07-05 10:00:00']);

        // Verifikasi murni SA-PIU-* yang dibatalkan: saldo 1-103 dan other_adjustments Juni tidak berubah (selisih 0).
        $juneOnlySa = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.receivables');
        $this->assertNull(collect($juneOnlySa['customers'])->firstWhere('customer_name', 'PT Saldo Awal Void '.$unique));
        $this->assertEquals($juneBefore['ledger_balance'], $juneOnlySa['ledger_balance']);
        $this->assertEquals($juneBefore['subledger_total'], $juneOnlySa['subledger_total']);
        $this->assertEquals($juneBefore['other_adjustments'], $juneOnlySa['other_adjustments']);

        // 2. Nota POS BON dibuat bulan Juni 2019 dan di-void bulan Juli 2019 (POS_SALE_VOID bertanggal Juli 2019):
        //    saldo 1-103 per akhir Juni masih memuat 850.000, jadi HARUS tetap tampil di CALK Juni dan hilang di Juli.
        $bonSale = Sale::create([
            'reference' => 'OB3-BON-'.$unique,
            'date' => '2019-06-15',
            'customer_name' => 'CV POS BON Void '.$unique,
            'cashier_name' => 'Kasir Uji',
            'gross_sales_amount' => 850000,
            'discount_amount' => 0,
            'total_amount' => 850000,
            'paid_amount' => 0,
            'change_amount' => 0,
            'payment_method' => 'BON',
            'status' => 'VOID',
            'transaction_tag' => 'bon',
            'voided_at' => '2019-07-08 09:00:00',
        ]);
        $this->postJournal('2019-06-15', [['1-103', 850000, 0], ['4-101', 0, 850000]]);
        $this->postJournal('2019-07-08', [['4-101', 850000, 0], ['1-103', 0, 850000]]);
        OpeningReceivable::create([
            'receivable_number' => 'PIU-POS-'.$unique,
            'sale_id' => $bonSale->id,
            'source_type' => 'POS_BON',
            'customer_name' => 'CV POS BON Void '.$unique,
            'receivable_date' => '2019-06-15',
            'total_amount' => 850000,
            'paid_amount' => 0,
            'status' => 'BATAL',
            'journal_entry_number' => 'JRN-BON-'.$unique,
            'voided_at' => '2019-07-08 09:00:00',
        ]);

        $june = $this->getJson(self::URL.'?period=2019-06')->assertOk()->json('data.notes.receivables');
        $juneCustomers = collect($june['customers']);
        $this->assertNull($juneCustomers->firstWhere('customer_name', 'PT Saldo Awal Void '.$unique));
        $this->assertEquals(850000.0, $juneCustomers->firstWhere('customer_name', 'CV POS BON Void '.$unique)['amount']);
        $this->assertEquals(round($juneBefore['ledger_balance'] + 850000, 2), $june['ledger_balance']);
        $this->assertEquals($juneBefore['other_adjustments'], $june['other_adjustments']);

        $july = $this->getJson(self::URL.'?period=2019-07')->assertOk()->json('data.notes.receivables');
        $julyCustomers = collect($july['customers']);
        $this->assertNull($julyCustomers->firstWhere('customer_name', 'PT Saldo Awal Void '.$unique));
        $this->assertNull($julyCustomers->firstWhere('customer_name', 'CV POS BON Void '.$unique));
        $this->assertEquals($julyBefore['ledger_balance'], $july['ledger_balance']);
        $this->assertEquals($julyBefore['other_adjustments'], $july['other_adjustments']);
    }
}
