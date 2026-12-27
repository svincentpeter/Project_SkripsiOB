<?php

namespace Tests\Feature;

use App\Exceptions\PosRuleException;
use App\Models\JournalEntry;
use App\Models\RolePermission;
use App\Services\Accounting\FinancialReportService;
use App\Services\AccountingEngine;
use App\Services\JournalDraft;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Tests\TestCase;

class PeriodClosingTest extends TestCase
{
    use DatabaseTransactions;

    private function postJournal(string $date, string $debit, string $credit, float $amount): JournalEntry
    {
        return (new JournalDraft())
            ->debit($debit, $amount, 'uji')
            ->credit($credit, $amount, 'uji')
            ->post(app(AccountingEngine::class), 'TEST', 'PC-'.uniqid(), 'Uji tutup buku', $date);
    }

    private function postJanuary(): void
    {
        $this->postJournal('2020-01-10', '1-101', '4-101', 1000000);
        $this->postJournal('2020-01-20', '6-102', '1-101', 200000);
    }

    private function row(array $tb, string $code): array
    {
        return collect($tb['accounts'])->firstWhere('account_code', $code);
    }

    public function test_closing_zeroes_nominal_accounts_at_period_end_and_keeps_the_month_result(): void
    {
        $this->postJanuary();

        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01', 'notes' => 'Tutup Januari'])
            ->assertCreated()
            ->assertJsonPath('data.period', '2020-01')
            ->assertJsonPath('data.end_date', '2020-01-31')
            ->assertJsonPath('data.net_income', 800000);

        $closing = JournalEntry::where('reference_type', 'PERIOD_CLOSING')->where('reference_id', 'TUTUP-2020-01')->firstOrFail();
        $this->assertSame('2020-01-31', $closing->entry_date->toDateString());

        $reports = app(FinancialReportService::class);
        $tb = $reports->trialBalance('2020-01-31');
        $this->assertEquals(0, $this->row($tb, '4-101')['credit']);
        $this->assertEquals(0, $this->row($tb, '6-102')['debit']);
        $this->assertEquals(800000, $reports->incomeStatement('2020-01-01', '2020-01-31')['net_income']);
        $this->assertTrue($reports->balanceSheet('2020-01-31')['is_balanced']);
    }

    public function test_posting_into_a_closed_period_is_rejected(): void
    {
        $this->postJanuary();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();

        $this->expectException(PosRuleException::class);
        $this->postJournal('2020-01-15', '1-101', '4-101', 1000);
    }

    public function test_cannot_close_a_month_that_has_not_ended(): void
    {
        $this->postJson('/api/v1/accounting/periods/close', ['period' => now()->format('Y-m')])
            ->assertStatus(422)
            ->assertJsonPath('message', fn ($m) => str_contains($m, 'belum berakhir'));
    }

    public function test_cannot_close_a_month_inside_the_locked_range(): void
    {
        $this->postJanuary();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-02'])->assertCreated();

        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertStatus(422);
    }

    public function test_owner_can_reopen_the_latest_closing(): void
    {
        $this->postJanuary();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();

        $this->postJson('/api/v1/accounting/periods/2020-01/reopen', ['reason' => 'Ada nota tertinggal'])
            ->assertOk()
            ->assertJsonPath('data.reopen_reason', 'Ada nota tertinggal');

        $closing = JournalEntry::where('reference_id', 'TUTUP-2020-01')->firstOrFail();
        $reopen = JournalEntry::where('reference_type', 'PERIOD_REOPEN')->where('reversal_of_id', $closing->id)->firstOrFail();
        $this->assertSame('2020-01-31', $reopen->entry_date->toDateString());

        $this->postJournal('2020-01-25', '1-101', '4-101', 5000);
        $this->getJson('/api/v1/accounting/periods')->assertOk()->assertJsonPath('data.lock_date', null);
    }

    public function test_only_the_latest_closing_can_be_reopened(): void
    {
        $this->postJanuary();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-02'])->assertCreated();

        $this->postJson('/api/v1/accounting/periods/2020-01/reopen', ['reason' => 'x'])->assertStatus(422);
    }

    public function test_non_owner_with_accounting_access_cannot_reopen(): void
    {
        $this->postJanuary();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();

        RolePermission::where('role', 'GUDANG')->where('permission_key', 'accounting_hub')->update(['allowed' => true]);
        $this->actingAsRole('GUDANG');

        $this->getJson('/api/v1/accounting/periods')->assertOk();
        $this->postJson('/api/v1/accounting/periods/2020-01/reopen', ['reason' => 'x'])->assertForbidden();
    }

    public function test_kasir_cannot_close_periods(): void
    {
        $this->actingAsRole('KASIR');
        $this->getJson('/api/v1/accounting/periods')->assertForbidden();
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertForbidden();
    }

    public function test_non_december_closing_keeps_prive_balance_intact(): void
    {
        $this->postJournal('2020-01-10', '1-101', '4-101', 1000000);
        $this->postJournal('2020-01-15', '3-103', '1-101', 250000);

        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-01'])->assertCreated();

        $tb = app(FinancialReportService::class)->trialBalance('2020-01-31');
        $this->assertEquals(250000, $this->row($tb, '3-103')['debit']);
    }

    public function test_december_year_end_closing_closes_prive_to_retained_earnings_and_carries_forward_cleanly(): void
    {
        $this->postJournal('2020-12-05', '1-101', '4-101', 1500000);
        $this->postJournal('2020-12-10', '6-102', '1-101', 300000);
        $this->postJournal('2020-12-20', '3-103', '1-101', 400000);

        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2020-12', 'notes' => 'Tutup Tahun 2020'])
            ->assertCreated()
            ->assertJsonPath('data.period', '2020-12')
            ->assertJsonPath('data.net_income', 1200000);

        $reports = app(FinancialReportService::class);

        // Per 31 Des 2020: pendapatan, beban, dan Prive (3-103) seluruhnya nol; Neraca tetap seimbang
        $tbEnd = $reports->trialBalance('2020-12-31');
        $this->assertEquals(0, $this->row($tbEnd, '4-101')['credit']);
        $this->assertEquals(0, $this->row($tbEnd, '6-102')['debit']);
        $this->assertEquals(0, $this->row($tbEnd, '3-103')['debit']);
        $this->assertEquals(0, $this->row($tbEnd, '3-103')['credit']);
        $this->assertTrue($reports->balanceSheet('2020-12-31')['is_balanced']);

        // Perubahan Ekuitas Des 2020 tetap menampilkan Prive Rp 400.000 & Laba Rp 1.200.000 tanpa selisih
        $eq = $reports->equityChanges('2020-12-01', '2020-12-31');
        $this->assertEquals(400000, $eq['owner_drawings']);
        $this->assertEquals(1200000, $eq['net_income']);
        $this->assertEquals(0, $eq['difference']);

        // Estafet ke 1 Jan 2021: saldo awal Prive = Rp 0, saldo awal Kas & Laba Ditahan terbawa otomatis
        $tbNext = $reports->trialBalance('2021-01-31', '2021-01-01');
        $this->assertEquals(0, $this->row($tbNext, '3-103')['opening_debit']);
        $this->assertEquals(0, $this->row($tbNext, '3-103')['opening_credit']);
        $this->assertTrue($tbNext['is_balanced']);

        // Buka kembali Desember 2020: saldo Prive (3-103) pulih kembali ke Rp 400.000
        $this->postJson('/api/v1/accounting/periods/2020-12/reopen', ['reason' => 'Koreksi akhir tahun'])->assertOk();
        $tbReopened = $reports->trialBalance('2020-12-31');
        $this->assertEquals(400000, $this->row($tbReopened, '3-103')['debit']);
    }

    public function test_skipped_december_closes_only_prior_year_prive_on_january_close_and_does_not_double_close(): void
    {
        // Tahun 2020 (Desember dilewati tanpa tutup buku): ada pendapatan 1.000.000 & Prive 300.000.
        $this->postJournal('2020-11-10', '1-101', '4-101', 1000000);
        $this->postJournal('2020-11-15', '3-103', '1-101', 300000);

        // Januari 2021: ada pendapatan 500.000 & Prive baru 150.000.
        $this->postJournal('2021-01-05', '1-101', '4-101', 500000);
        $this->postJournal('2021-01-10', '3-103', '1-101', 150000);

        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2021-01', 'notes' => 'Tutup Jan 2021 (Des 2020 terlewat)'])
            ->assertCreated();

        $reports = app(FinancialReportService::class);
        $tbJan = $reports->trialBalance('2021-01-31');
        // Hanya Prive 2020 (300.000) yang ditutup ke 3-102; Prive Januari 2021 (150.000) tetap utuh.
        $this->assertEquals(150000, $this->row($tbJan, '3-103')['debit']);
        $this->assertEquals(0, $this->row($tbJan, '3-103')['credit']);
        $this->assertTrue($reports->balanceSheet('2021-01-31')['is_balanced']);
        $this->assertEquals(0, $reports->equityChanges('2021-01-01', '2021-01-31')['difference']);

        // Tutup Februari 2021 dengan Prive baru 100.000: Prive 2020 tidak boleh ditutup dua kali!
        $this->postJournal('2021-02-10', '3-103', '1-101', 100000);
        $this->postJson('/api/v1/accounting/periods/close', ['period' => '2021-02'])
            ->assertCreated();

        $tbFeb = $reports->trialBalance('2021-02-28');
        $this->assertEquals(250000, $this->row($tbFeb, '3-103')['debit']);
        $this->assertTrue($reports->balanceSheet('2021-02-28')['is_balanced']);
    }
}
