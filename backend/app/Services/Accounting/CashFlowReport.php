<?php

namespace App\Services\Accounting;

use App\Models\Account;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Laporan arus kas metode langsung. Setiap jurnal yang menyentuh kas laci/bank membagi baris non-kasnya
 * (kredit − debit) ke kelompok arus kas, sehingga total kelompok selalu sama dengan perubahan kas.
 *
 * Jurnal saldo awal akun (ACCOUNT_OPENING) bukan arus kas: aset tetap dan modal awalnya tidak
 * dikelompokkan sebagai investasi/pendanaan. Bila tanggalnya jatuh di dalam periode, kas awalnya
 * ditambahkan ke saldo kas awal agar saldo awal + perubahan kas tetap sama dengan saldo akhir.
 */
class CashFlowReport
{
    public const CASH_ACCOUNTS = ['1-101', '1-102'];

    public function build(?string $from, string $to): array
    {
        $accounts = Account::all()->keyBy('id');
        $cashIds = $accounts
            ->filter(fn (Account $a) => in_array($a->account_code, self::CASH_ACCOUNTS, true))
            ->keys()
            ->map(fn ($id) => (int) $id)
            ->values()
            ->all();
        $buckets = array_fill_keys(['customers', 'suppliers', 'expenses', 'other_operating', 'fixed_assets', 'equity'], 0.0);

        // Agregasi SQL per akun lawan untuk jurnal POSTED yang menyentuh kas/bank (hindari hidrasi ribuan model Eloquent).
        if ($cashIds !== []) {
            $rows = DB::table('journal_items as i')
                ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
                ->where('e.status', 'POSTED')
                ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
                ->where('e.entry_date', '<=', $to)
                ->where(fn ($q) => $q->whereNull('e.reference_type')->orWhereNotIn('e.reference_type', OpeningBalanceService::OPENING_TYPES))
                ->whereNotIn('i.account_id', $cashIds)
                ->whereExists(fn ($q) => $q->select(DB::raw(1))
                    ->from('journal_items as ci')
                    ->whereColumn('ci.journal_entry_id', 'e.id')
                    ->whereIn('ci.account_id', $cashIds))
                ->groupBy('i.account_id')
                ->selectRaw('i.account_id, SUM(i.credit - i.debit) as net')
                ->get();

            foreach ($rows as $row) {
                $account = $accounts->get((int) $row->account_id);
                if ($account !== null) {
                    $buckets[self::bucket($account)] += (float) $row->net;
                }
            }
        }

        $buckets = array_map(fn (float $v) => round($v, 2), $buckets);
        $operating = round($buckets['customers'] + $buckets['suppliers'] + $buckets['expenses'] + $buckets['other_operating'], 2);
        $netChange = round($operating + $buckets['fixed_assets'] + $buckets['equity'], 2);

        $beginning = $from === null ? 0.0 : round(array_sum(self::cashBalances(Carbon::parse($from)->subDay()->toDateString())), 2);
        $beginning = round($beginning + self::openingCashWithin($from, $to, $cashIds), 2);
        $ending = self::cashBalances($to);
        $endingTotal = round(array_sum($ending), 2);

        return [
            'period' => ['start_date' => $from, 'end_date' => $to],
            'operating' => [
                'customers' => $buckets['customers'],
                'suppliers' => $buckets['suppliers'],
                'expenses' => $buckets['expenses'],
                'other' => $buckets['other_operating'],
                'net' => $operating,
            ],
            'investing' => ['fixed_assets' => $buckets['fixed_assets'], 'net' => $buckets['fixed_assets']],
            'financing' => ['equity' => $buckets['equity'], 'net' => $buckets['equity']],
            'net_change' => $netChange,
            'beginning_cash' => $beginning,
            'ending_cash' => $endingTotal,
            'ending_cash_drawer' => $ending['1-101'],
            'ending_bank' => $ending['1-102'],
            'is_reconciled' => abs($beginning + $netChange - $endingTotal) < 0.005,
        ];
    }

    /**
     * @return array{'1-101': float, '1-102': float}
     */
    public static function cashBalances(string $asOf): array
    {
        $balances = ['1-101' => 0.0, '1-102' => 0.0];
        $rows = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->join('accounts as a', 'a.id', '=', 'i.account_id')
            ->where('e.status', 'POSTED')
            ->where('e.entry_date', '<=', $asOf)
            ->whereIn('a.account_code', self::CASH_ACCOUNTS)
            ->groupBy('a.account_code')
            ->selectRaw('a.account_code, SUM(i.debit - i.credit) as balance')
            ->get();

        foreach ($rows as $row) {
            if (array_key_exists($row->account_code, $balances)) {
                $balances[$row->account_code] = round((float) $row->balance, 2);
            }
        }

        return $balances;
    }

    /**
     * Kas laci + bank (debit − kredit) dari jurnal saldo awal akun yang bertanggal di dalam periode.
     *
     * @param  list<int>  $cashIds
     */
    private static function openingCashWithin(?string $from, string $to, array $cashIds): float
    {
        if ($cashIds === []) {
            return 0.0;
        }

        return (float) DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->whereIn('i.account_id', $cashIds)
            ->where('e.status', 'POSTED')
            ->whereIn('e.reference_type', OpeningBalanceService::OPENING_TYPES)
            ->when($from !== null, fn ($q) => $q->where('e.entry_date', '>=', $from))
            ->where('e.entry_date', '<=', $to)
            ->selectRaw('COALESCE(SUM(i.debit - i.credit), 0) as net')
            ->value('net');
    }

    private static function bucket(Account $account): string
    {
        $code = $account->account_code;

        return match (true) {
            // Bunga bank = arus kas operasi lain; bayar di muka & pelunasan akrual = pembayaran beban (SP4).
            $code === '4-201' => 'other_operating',
            in_array($code, ['1-105', '2-102'], true) => 'expenses',
            $account->account_type === 'REVENUE', in_array($code, ['1-103', '2-103'], true) => 'customers',
            str_starts_with($code, '5-'), in_array($code, ['1-104', '2-101'], true) => 'suppliers',
            $account->account_type === 'EXPENSE' => 'expenses',
            str_starts_with($code, '1-2') => 'fixed_assets',
            $account->account_type === 'EQUITY' => 'equity',
            default => 'other_operating',
        };
    }
}
