<?php

namespace App\Services\Accounting;

use App\Models\Account;
use App\Models\JournalItem;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Laporan SAK EMKM dari jurnal POSTED. Akun dikelompokkan dari tipe & saldo normal di COA,
 * sehingga akun baru otomatis ikut tanpa mengubah kode ini.
 */
class FinancialReportService
{
    /** Jenis jurnal penyesuaian (AJP) untuk mode Neraca Saldo Sebelum vs Setelah Penyesuaian. */
    public const ADJUSTMENT_TYPES = [
        'ADJUSTING_ENTRY',
        'ADJUSTING_REVERSAL',
        'DEPRECIATION',
        'BANK_RECON_ADJUSTMENT',
        'MANUAL_ADJUSTMENT',
        'MANUAL_REVERSAL',
    ];

    /**
     * Neraca Saldo 6 kolom (Saldo Awal Dr/Cr, Mutasi Periode Dr/Cr, Saldo Akhir Dr/Cr)
     * sekaligus rincian Sebelum Penyesuaian (Unadjusted) vs AJP vs Setelah Penyesuaian.
     * Jurnal saldo awal (ACCOUNT_OPENING, OPENING_BALANCE, RECEIVABLE_OPENING, PAYABLE_OPENING, OPENING_REVERSAL)
     * di dalam periode dimasukkan ke kolom Saldo Awal agar tidak tercampur dengan mutasi operasional.
     */
    public function trialBalance(string $asOf, ?string $startDate = null): array
    {
        $openingTypes = OpeningBalanceService::OPENING_TYPES;
        $adjustmentTypes = self::ADJUSTMENT_TYPES;

        $openingSums = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->where('e.status', 'POSTED')
            ->where(function ($q) use ($startDate, $asOf, $openingTypes) {
                if ($startDate !== null) {
                    $q->where('e.entry_date', '<', $startDate)
                        ->orWhere(function ($in) use ($startDate, $asOf, $openingTypes) {
                            $in->where('e.entry_date', '>=', $startDate)
                                ->where('e.entry_date', '<=', $asOf)
                                ->whereIn('e.reference_type', $openingTypes);
                        });
                } else {
                    $q->where('e.entry_date', '<=', $asOf)
                        ->whereIn('e.reference_type', $openingTypes);
                }
            })
            ->groupBy('i.account_id')
            ->selectRaw('i.account_id, SUM(i.debit) as debit, SUM(i.credit) as credit')
            ->get()
            ->keyBy('account_id');

        $mutationSums = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->where('e.status', 'POSTED')
            ->when($startDate !== null, fn ($q) => $q->where('e.entry_date', '>=', $startDate))
            ->where('e.entry_date', '<=', $asOf)
            ->where(fn ($q) => $q->whereNull('e.reference_type')->orWhereNotIn('e.reference_type', $openingTypes))
            ->groupBy('i.account_id')
            ->selectRaw('i.account_id, SUM(i.debit) as debit, SUM(i.credit) as credit')
            ->get()
            ->keyBy('account_id');

        $adjustmentSums = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->where('e.status', 'POSTED')
            ->when($startDate !== null, fn ($q) => $q->where('e.entry_date', '>=', $startDate))
            ->where('e.entry_date', '<=', $asOf)
            ->whereIn('e.reference_type', $adjustmentTypes)
            ->groupBy('i.account_id')
            ->selectRaw('i.account_id, SUM(i.debit) as debit, SUM(i.credit) as credit')
            ->get()
            ->keyBy('account_id');

        $rows = Account::orderBy('account_code')->get()->map(function (Account $account) use ($openingSums, $mutationSums, $adjustmentSums) {
            $openRow = $openingSums->get($account->id);
            $mutRow = $mutationSums->get($account->id);
            $adjRow = $adjustmentSums->get($account->id);

            $openRawD = round((float) ($openRow?->debit ?? 0), 2);
            $openRawC = round((float) ($openRow?->credit ?? 0), 2);
            $openNet = round($openRawD - $openRawC, 2);
            $openingDebit = $openNet > 0 ? $openNet : 0.0;
            $openingCredit = $openNet < 0 ? -$openNet : 0.0;

            $mutDebit = round((float) ($mutRow?->debit ?? 0), 2);
            $mutCredit = round((float) ($mutRow?->credit ?? 0), 2);

            $adjDebit = round((float) ($adjRow?->debit ?? 0), 2);
            $adjCredit = round((float) ($adjRow?->credit ?? 0), 2);

            $unadjNet = round(($openRawD + $mutDebit - $adjDebit) - ($openRawC + $mutCredit - $adjCredit), 2);
            $unadjDebit = $unadjNet > 0 ? $unadjNet : 0.0;
            $unadjCredit = $unadjNet < 0 ? -$unadjNet : 0.0;

            $endNet = round(($openRawD + $mutDebit) - ($openRawC + $mutCredit), 2);
            $endDebit = $endNet > 0 ? $endNet : 0.0;
            $endCredit = $endNet < 0 ? -$endNet : 0.0;

            return [
                'account_code' => $account->account_code,
                'account_name' => $account->account_name,
                'account_type' => $account->account_type,
                'normal_balance' => $account->normal_balance,
                'opening_debit' => $openingDebit,
                'opening_credit' => $openingCredit,
                'mutation_debit' => $mutDebit,
                'mutation_credit' => $mutCredit,
                'unadjusted_debit' => $unadjDebit,
                'unadjusted_credit' => $unadjCredit,
                'adjustment_debit' => $adjDebit,
                'adjustment_credit' => $adjCredit,
                'debit' => $endDebit,
                'credit' => $endCredit,
            ];
        })->values()->all();

        $totalOpeningDebit = round(array_sum(array_column($rows, 'opening_debit')), 2);
        $totalOpeningCredit = round(array_sum(array_column($rows, 'opening_credit')), 2);
        $totalMutationDebit = round(array_sum(array_column($rows, 'mutation_debit')), 2);
        $totalMutationCredit = round(array_sum(array_column($rows, 'mutation_credit')), 2);
        $totalUnadjustedDebit = round(array_sum(array_column($rows, 'unadjusted_debit')), 2);
        $totalUnadjustedCredit = round(array_sum(array_column($rows, 'unadjusted_credit')), 2);
        $totalAdjustmentDebit = round(array_sum(array_column($rows, 'adjustment_debit')), 2);
        $totalAdjustmentCredit = round(array_sum(array_column($rows, 'adjustment_credit')), 2);
        $totalDebit = round(array_sum(array_column($rows, 'debit')), 2);
        $totalCredit = round(array_sum(array_column($rows, 'credit')), 2);

        $openingDiff = round(abs($totalOpeningDebit - $totalOpeningCredit), 2);
        $mutationDiff = round(abs($totalMutationDebit - $totalMutationCredit), 2);
        $difference = round(abs($totalDebit - $totalCredit), 2);

        return [
            'start_date' => $startDate,
            'end_date' => $asOf,
            'as_of' => $asOf,
            'accounts' => $rows,
            'total_opening_debit' => $totalOpeningDebit,
            'total_opening_credit' => $totalOpeningCredit,
            'total_mutation_debit' => $totalMutationDebit,
            'total_mutation_credit' => $totalMutationCredit,
            'total_unadjusted_debit' => $totalUnadjustedDebit,
            'total_unadjusted_credit' => $totalUnadjustedCredit,
            'total_adjustment_debit' => $totalAdjustmentDebit,
            'total_adjustment_credit' => $totalAdjustmentCredit,
            'has_adjustments' => ($totalAdjustmentDebit > 0 || $totalAdjustmentCredit > 0),
            'total_debit' => $totalDebit,
            'total_credit' => $totalCredit,
            'difference' => $difference,
            'is_balanced' => $difference < 0.005 && $openingDiff < 0.005 && $mutationDiff < 0.005,
        ];
    }

    public function generalLedger(string $accountCode, ?string $from, ?string $to): array
    {
        $account = Account::where('account_code', $accountCode)->firstOrFail();
        $sign = $account->normal_balance === 'DEBIT' ? 1 : -1;
        $openingTypes = OpeningBalanceService::OPENING_TYPES;

        $priorBalance = 0.0;
        if ($from !== null) {
            $prior = self::postedItems($account->id)
                ->where('e.entry_date', '<', $from)
                ->selectRaw('COALESCE(SUM(journal_items.debit), 0) as d, COALESCE(SUM(journal_items.credit), 0) as c')
                ->first();
            $priorBalance = round($sign * ((float) $prior->d - (float) $prior->c), 2);
        }

        $openingItems = self::postedItems($account->id)
            ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
            ->when($to !== null, fn ($q) => $q->where('e.entry_date', '<=', $to))
            ->whereIn('e.reference_type', $openingTypes)
            ->orderBy('e.entry_date')->orderBy('e.id')->orderBy('journal_items.id')
            ->get([
                'journal_items.id', 'journal_items.debit', 'journal_items.credit', 'journal_items.note',
                'e.entry_number', 'e.entry_date', 'e.reference_type', 'e.reference_id', 'e.description',
            ]);

        $periodOpeningDelta = 0.0;
        $openingEntries = [];
        foreach ($openingItems as $item) {
            $debit = (float) $item->debit;
            $credit = (float) $item->credit;
            $signed = round($sign * ($debit - $credit), 2);
            $periodOpeningDelta = round($periodOpeningDelta + $signed, 2);
            $openingEntries[] = [
                'id' => $item->id,
                'entry_number' => $item->entry_number,
                'date' => Carbon::parse($item->entry_date)->toDateString(),
                'reference_type' => $item->reference_type,
                'reference_id' => $item->reference_id,
                'description' => $item->description,
                'note' => $item->note,
                'debit' => $debit,
                'credit' => $credit,
                'signed_amount' => $signed,
            ];
        }

        $opening = round($priorBalance + $periodOpeningDelta, 2);

        $items = self::postedItems($account->id)
            ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
            ->when($to !== null, fn ($q) => $q->where('e.entry_date', '<=', $to))
            ->where(fn ($q) => $q->whereNull('e.reference_type')->orWhereNotIn('e.reference_type', $openingTypes))
            ->orderBy('e.entry_date')->orderBy('e.id')->orderBy('journal_items.id')
            ->get([
                'journal_items.id', 'journal_items.debit', 'journal_items.credit', 'journal_items.note',
                'e.entry_number', 'e.entry_date', 'e.reference_type', 'e.reference_id', 'e.description',
            ]);

        $running = $opening;
        $totalDebit = 0.0;
        $totalCredit = 0.0;
        $mutations = [];
        foreach ($items as $item) {
            $debit = (float) $item->debit;
            $credit = (float) $item->credit;
            $totalDebit += $debit;
            $totalCredit += $credit;
            $running = round($running + $sign * ($debit - $credit), 2);
            $mutations[] = [
                'id' => $item->id,
                'entry_number' => $item->entry_number,
                'date' => Carbon::parse($item->entry_date)->toDateString(),
                'reference_type' => $item->reference_type,
                'reference_id' => $item->reference_id,
                'description' => $item->description,
                'note' => $item->note,
                'debit' => $debit,
                'credit' => $credit,
                'running_balance' => $running,
            ];
        }

        return [
            'account' => [
                'account_code' => $account->account_code,
                'account_name' => $account->account_name,
                'account_type' => $account->account_type,
                'normal_balance' => $account->normal_balance,
            ],
            'start_date' => $from,
            'end_date' => $to,
            'prior_balance' => $priorBalance,
            'opening_balance' => $opening,
            'opening_entries' => $openingEntries,
            'total_debit' => round($totalDebit, 2),
            'total_credit' => round($totalCredit, 2),
            'ending_balance' => $running,
            'mutations' => $mutations,
        ];
    }

    public function incomeStatement(?string $from, string $to): array
    {
        $sections = ['revenue' => [], 'contra_revenue' => [], 'cost_of_sales' => [], 'operating_expenses' => [], 'other_income' => []];
        foreach (LedgerBalances::forRange($from, $to, excludeClosing: true) as $b) {
            $key = self::incomeSection($b->account);
            if ($key !== null && $b->net() != 0.0) {
                $sections[$key][] = self::line($b->account, $b->net());
            }
        }

        $revenue = self::section($sections['revenue']);
        $contra = self::section($sections['contra_revenue']);
        $cost = self::section($sections['cost_of_sales']);
        $opex = self::section($sections['operating_expenses']);
        $other = self::section($sections['other_income']);
        $netRevenue = round($revenue['total'] - $contra['total'], 2);
        $grossProfit = round($netRevenue - $cost['total'], 2);

        return [
            'revenue' => $revenue,
            'contra_revenue' => $contra,
            'net_revenue' => $netRevenue,
            'cost_of_sales' => $cost,
            'gross_profit' => $grossProfit,
            'operating_expenses' => $opex,
            'other_income' => $other,
            'net_income' => round($grossProfit - $opex['total'] + $other['total'], 2),
        ];
    }

    public function balanceSheet(string $asOf): array
    {
        $sections = ['current_assets' => [], 'fixed_assets' => [], 'liabilities' => [], 'equity' => []];
        $unclosedEarnings = 0.0;

        foreach (LedgerBalances::forRange(null, $asOf) as $b) {
            $type = $b->account->account_type;
            if ($type === 'REVENUE' || $type === 'EXPENSE') {
                $unclosedEarnings += $b->signed('CREDIT');
                continue;
            }
            $key = match ($type) {
                'ASSET' => str_starts_with($b->account->account_code, '1-2') ? 'fixed_assets' : 'current_assets',
                'LIABILITY' => 'liabilities',
                default => 'equity',
            };
            $sections[$key][] = self::line($b->account, $b->signed($type === 'ASSET' ? 'DEBIT' : 'CREDIT'));
        }
        $sections['equity'][] = ['code' => null, 'name' => 'Laba (Rugi) Periode Berjalan (belum ditutup)', 'amount' => round($unclosedEarnings, 2)];

        $current = self::section($sections['current_assets']);
        $fixed = self::section($sections['fixed_assets']);
        $liabilities = self::section($sections['liabilities']);
        $equity = self::section($sections['equity']);
        $totalAssets = round($current['total'] + $fixed['total'], 2);
        $totalLiabilitiesAndEquity = round($liabilities['total'] + $equity['total'], 2);
        $difference = round($totalAssets - $totalLiabilitiesAndEquity, 2);

        return [
            'as_of' => $asOf,
            'current_assets' => $current,
            'fixed_assets' => $fixed,
            'total_assets' => $totalAssets,
            'liabilities' => $liabilities,
            'equity' => $equity,
            'total_liabilities_and_equity' => $totalLiabilitiesAndEquity,
            'difference' => $difference,
            'is_balanced' => abs($difference) < 0.005,
        ];
    }

    public function equityChanges(?string $from, string $to): array
    {
        $priorOpening = $from === null
            ? 0.0
            : $this->balanceSheet(Carbon::parse($from)->subDay()->toDateString())['equity']['total'];

        // Jurnal saldo awal yang bertanggal di dalam periode masuk ke Ekuitas Awal, bukan Setoran Modal berjalan.
        $openingTypes = OpeningBalanceService::OPENING_TYPES;
        $openingEquityDelta = (float) DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->join('accounts as a', 'a.id', '=', 'i.account_id')
            ->where('e.status', 'POSTED')
            ->where('a.account_type', 'EQUITY')
            ->whereIn('e.reference_type', $openingTypes)
            ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
            ->where('e.entry_date', '<=', $to)
            ->selectRaw('COALESCE(SUM(i.credit - i.debit), 0) as net')
            ->value('net');

        $opening = round($priorOpening + $openingEquityDelta, 2);

        // Mutasi ekuitas operasional (mengeluarkan jurnal tutup buku dan jurnal saldo awal).
        $excludeTypes = array_merge(LedgerBalances::CLOSING_TYPES, $openingTypes);
        $opEquity = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->join('accounts as a', 'a.id', '=', 'i.account_id')
            ->where('e.status', 'POSTED')
            ->where('a.account_type', 'EQUITY')
            ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
            ->where('e.entry_date', '<=', $to)
            ->where(fn ($q) => $q->whereNull('e.reference_type')->orWhereNotIn('e.reference_type', $excludeTypes))
            ->groupBy('a.normal_balance')
            ->selectRaw('a.normal_balance, COALESCE(SUM(i.debit), 0) as d, COALESCE(SUM(i.credit), 0) as c')
            ->get()
            ->keyBy('normal_balance');

        $debitRow = $opEquity->get('DEBIT');
        $creditRow = $opEquity->get('CREDIT');
        $drawings = round($debitRow ? ((float) $debitRow->d - (float) $debitRow->c) : 0.0, 2);
        $contributions = round($creditRow ? ((float) $creditRow->c - (float) $creditRow->d) : 0.0, 2);

        $netIncome = $this->incomeStatement($from, $to)['net_income'];
        $closing = $this->balanceSheet($to)['equity']['total'];

        return [
            'opening_equity' => $opening,
            'owner_contributions' => $contributions,
            'owner_drawings' => $drawings,
            'net_income' => $netIncome,
            'closing_equity' => $closing,
            'difference' => round($closing - $opening - $contributions + $drawings - $netIncome, 2),
        ];
    }

    public function financialStatements(?string $from, string $to): array
    {
        return [
            'period' => ['start_date' => $from, 'end_date' => $to],
            'income_statement' => $this->incomeStatement($from, $to),
            'balance_sheet' => $this->balanceSheet($to),
            'equity_changes' => $this->equityChanges($from, $to),
        ];
    }

    private static function postedItems(int $accountId): Builder
    {
        return JournalItem::query()
            ->join('journal_entries as e', 'e.id', '=', 'journal_items.journal_entry_id')
            ->where('journal_items.account_id', $accountId)
            ->where('e.status', 'POSTED');
    }

    /**
     * Bagian laba rugi sebuah akun; dipakai juga oleh rekap harian agar angkanya sama dengan Laba Rugi.
     * 4-2xx (bunga/jasa giro) bukan pendapatan usaha: disajikan sesudah beban operasional, di luar laba kotor.
     */
    public static function incomeSection(Account $account): ?string
    {
        return match ($account->account_type) {
            'REVENUE' => match (true) {
                $account->normal_balance !== 'CREDIT' => 'contra_revenue',
                str_starts_with($account->account_code, '4-2') => 'other_income',
                default => 'revenue',
            },
            'EXPENSE' => str_starts_with($account->account_code, '5-') ? 'cost_of_sales' : 'operating_expenses',
            default => null,
        };
    }

    /** @return array{code: string, name: string, amount: float} */
    private static function line(Account $account, float $amount): array
    {
        return ['code' => $account->account_code, 'name' => $account->account_name, 'amount' => round($amount, 2)];
    }

    /**
     * @param  list<array{amount: float}>  $lines
     * @return array{lines: list<array>, total: float}
     */
    private static function section(array $lines): array
    {
        return ['lines' => $lines, 'total' => round(array_sum(array_column($lines, 'amount')), 2)];
    }
}
