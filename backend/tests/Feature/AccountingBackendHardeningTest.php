<?php

namespace Tests\Feature;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\AccountingPeriodClosing;
use App\Models\ExpenseCategory;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\Purchase;
use App\Models\Supplier;
use App\Services\Accounting\BankReconciliationService;
use App\Services\Accounting\OpeningBalanceService;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\JournalDraft;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Carbon;
use Tests\TestCase;

class AccountingBackendHardeningTest extends TestCase
{
    use DatabaseTransactions;

    public function test_journal_draft_rejects_negative_amounts_instead_of_silently_dropping(): void
    {
        $this->expectException(PosRuleException::class);

        (new JournalDraft())->debit('1-101', -10000, 'Negatif');
    }

    public function test_accounting_engine_rejects_unknown_account_id_with_pos_rule_exception(): void
    {
        $cash = Account::where('account_code', '1-101')->firstOrFail();

        $this->expectException(PosRuleException::class);

        app(AccountingEngine::class)->createEntry(
            'MANUAL_ADJUSTMENT',
            'TEST-UNKNOWN-ACC',
            'Akun tidak valid',
            [
                ['account_id' => $cash->id, 'debit' => 10000, 'credit' => 0],
                ['account_id' => 999999999, 'debit' => 0, 'credit' => 10000],
            ],
            '2026-12-01'
        );
    }

    public function test_accounting_engine_refuses_direct_replace_or_delete_of_non_opening_sync_journal(): void
    {
        $engine = app(AccountingEngine::class);
        $entry = (new JournalDraft())
            ->debit('1-101', 50000, 'Kas masuk')
            ->credit('3-101', 50000, 'Modal')
            ->post($engine, 'MANUAL_ADJUSTMENT', 'MEMO-TEST-IMMUTABLE', 'Jurnal manual', '2026-12-01');

        try {
            $engine->replaceOpeningSyncEntry($entry, $entry->reversedItems('[TEST] '), '2026-12-01', 'Coba ubah');
            $this->fail('Seharusnya menolak ubah langsung jurnal non-SALDO_AWAL.');
        } catch (PosRuleException $e) {
            $this->assertStringContainsString('tidak dapat diubah langsung', $e->getMessage());
        }

        try {
            $engine->deleteOpeningSyncEntry($entry);
            $this->fail('Seharusnya menolak hapus langsung jurnal non-SALDO_AWAL.');
        } catch (PosRuleException $e) {
            $this->assertStringContainsString('tidak dapat dihapus', $e->getMessage());
        }
    }

    public function test_accounts_payable_report_excludes_voided_opening_payables(): void
    {
        $supplier = Supplier::create([
            'supplier_code' => 'SUP-VOID-TEST-'.uniqid(),
            'supplier_name' => 'PT Uji Void Utang',
            'phone' => '081234567890',
            'is_active' => true,
        ]);

        $created = $this->postJson('/api/v1/accounting/opening-balance/payables', [
            'supplier_id' => $supplier->id,
            'payable_date' => now()->toDateString(),
            'amount' => 3500000,
            'supplier_invoice' => 'INV-VOID-AP-01',
        ])->assertCreated()->json('data.purchase');

        $this->postJson("/api/v1/accounting/opening-balance/payables/{$created['id']}/void", [
            'reason' => 'Salah input saldo awal supplier',
        ])->assertCreated();

        $ap = $this->getJson('/api/v1/accounting/accounts-payable')
            ->assertOk()
            ->json('data');

        $match = collect($ap['suppliers'])->firstWhere('supplier_id', $supplier->id);
        $this->assertNull($match, 'Faktur saldo awal utang yang sudah BATAL tidak boleh masuk daftar hutang supplier.');
    }

    public function test_account_used_by_expense_category_cannot_be_deleted_deactivated_or_retyped(): void
    {
        $category = ExpenseCategory::firstOrFail();
        $account = Account::where('account_code', $category->default_account_code)->firstOrFail();

        $this->deleteJson("/api/v1/accounts/{$account->id}")
            ->assertStatus(422);

        $this->putJson("/api/v1/accounts/{$account->id}", [
            'is_active' => false,
        ])->assertStatus(422);

        $this->putJson("/api/v1/accounts/{$account->id}", [
            'account_code' => '6-999',
        ])->assertStatus(422);

        // Mengubah nama akun saja tetap diizinkan
        $this->putJson("/api/v1/accounts/{$account->id}", [
            'account_name' => $account->account_name.' (Diperbarui)',
        ])->assertOk();
    }

    public function test_unsynced_workspace_receivable_and_payable_cannot_be_paid_or_voided(): void
    {
        $today = now()->toDateString();

        $rec = $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
            'date' => $today,
            'items' => [
                ['customer_name' => 'Pelanggan Unsynced', 'amount' => 750000],
            ],
        ])->assertCreated()->json('data.0');

        $this->postJson("/api/v1/accounting/opening-balance/receivables/{$rec['id']}/payments", [
            'payment_date' => $today,
            'amount' => 250000,
            'account_code' => '1-102',
        ])->assertStatus(422);

        $this->postJson("/api/v1/accounting/opening-balance/receivables/{$rec['id']}/void", [
            'reason' => 'Coba void sebelum sinkron COA',
        ])->assertStatus(422);

        $pay = $this->postJson('/api/v1/accounting/opening-balance/workspace/payables', [
            'date' => $today,
            'items' => [
                ['supplier_name' => 'Supplier Unsynced', 'amount' => 900000],
            ],
        ])->assertCreated()->json('data.0');

        $this->postJson("/api/v1/purchases/{$pay['id']}/payments", [
            'payment_date' => $today,
            'amount' => 300000,
            'account_code' => '1-102',
        ])->assertStatus(422);

        $this->postJson("/api/v1/accounting/opening-balance/payables/{$pay['id']}/void", [
            'reason' => 'Coba void utang sebelum sinkron COA',
        ])->assertStatus(422);
    }

    public function test_workspace_synced_receivable_cannot_be_double_reversed_via_void_endpoint(): void
    {
        $today = now()->toDateString();

        $rec = $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
            'date' => $today,
            'items' => [
                ['customer_name' => 'Pelanggan Synced', 'amount' => 500000],
            ],
        ])->assertCreated()->json('data.0');

        $this->postJson('/api/v1/accounting/opening-balance/workspace/sync-coa', [
            'date' => $today,
        ])->assertSuccessful();

        $this->postJson("/api/v1/accounting/opening-balance/receivables/{$rec['id']}/void", [
            'reason' => 'Coba void via endpoint terpisah',
        ])->assertStatus(422);
    }

    public function test_workspace_mutations_respect_period_lock(): void
    {
        $lockedMonth = now()->subMonthNoOverflow()->format('Y-m');
        $lockedDate = Carbon::parse($lockedMonth.'-15')->toDateString();
        $lockEnd = Carbon::parse($lockedMonth.'-01')->endOfMonth()->toDateString();

        AccountingPeriodClosing::create([
            'period' => $lockedMonth,
            'end_date' => $lockEnd,
            'net_income' => 0,
            'closed_by' => auth()->id(),
            'closed_at' => now(),
        ]);

        $this->postJson('/api/v1/accounting/opening-balance/workspace/receivables', [
            'date' => $lockedDate,
            'items' => [
                ['customer_name' => 'Pelanggan Periode Kunci', 'amount' => 200000],
            ],
        ])->assertStatus(422);

        $this->postJson('/api/v1/accounting/opening-balance/workspace/payables', [
            'date' => $lockedDate,
            'items' => [
                ['supplier_name' => 'Supplier Periode Kunci', 'amount' => 200000],
            ],
        ])->assertStatus(422);
    }

    public function test_bank_reconciliation_excludes_all_opening_types_including_reversals(): void
    {
        $today = now()->toDateString();
        $period = now()->format('Y-m');

        $opening = app(OpeningBalanceService::class)->post($today, ['1-102' => 1500000], allowAdditional: true);
        app(OpeningBalanceService::class)->voidAccountOpening($opening->entry_number, 'Koreksi uji rekonsiliasi', auth()->user());

        $report = app(BankReconciliationService::class)->report($period);
        $entryNumbers = collect($report['outstanding_ledger'])->pluck('entry_number')->all();

        $this->assertNotContains($opening->entry_number, $entryNumbers);
        $reversal = JournalEntry::where('reversal_of_id', $opening->id)->firstOrFail();
        $this->assertNotContains($reversal->entry_number, $entryNumbers);
    }

    public function test_document_number_increments_correctly_past_9999(): void
    {
        $date = '2026-12-01';
        $prefix = 'TST';

        JournalEntry::create([
            'entry_number' => 'TST-202612-9999',
            'entry_date' => $date,
            'reference_type' => 'MANUAL_ADJUSTMENT',
            'reference_id' => 'REF-9999',
            'description' => 'Boundary 9999',
            'total_debit' => 100,
            'total_credit' => 100,
            'status' => 'POSTED',
            'branch_id' => 3,
        ]);

        $next1 = DocumentNumber::next(JournalEntry::class, 'entry_number', $prefix, $date);
        $this->assertSame('TST-202612-10000', $next1);

        JournalEntry::create([
            'entry_number' => $next1,
            'entry_date' => $date,
            'reference_type' => 'MANUAL_ADJUSTMENT',
            'reference_id' => 'REF-10000',
            'description' => 'Boundary 10000',
            'total_debit' => 100,
            'total_credit' => 100,
            'status' => 'POSTED',
            'branch_id' => 3,
        ]);

        $next2 = DocumentNumber::next(JournalEntry::class, 'entry_number', $prefix, $date);
        $this->assertSame('TST-202612-10001', $next2);
    }

    public function test_non_numeric_route_ids_return_404_and_invalid_date_ranges_return_422(): void
    {
        $this->getJson('/api/v1/expenses/not-a-number')->assertNotFound();
        $this->postJson('/api/v1/expenses/not-a-number/void', ['reason' => 'test'])->assertNotFound();
        $this->postJson('/api/v1/purchases/not-a-number/payments', [])->assertNotFound();

        $this->getJson('/api/v1/accounting/journals?start_date=2026-12-10&end_date=2026-12-01')
            ->assertStatus(422);
        $this->getJson('/api/v1/expenses?start_date=2026-12-10&end_date=2026-12-01')
            ->assertStatus(422);
    }

    public function test_health_endpoint_hides_database_name_when_app_debug_is_false(): void
    {
        config(['app.debug' => false]);

        $response = $this->getJson('/api/v1/health')->assertOk();
        $this->assertNull($response->json('database'));
        $this->assertSame('connected', $response->json('database_status'));
    }
}
