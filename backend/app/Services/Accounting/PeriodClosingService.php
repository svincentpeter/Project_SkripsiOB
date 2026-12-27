<?php

namespace App\Services\Accounting;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\AccountingPeriodClosing;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\JournalDraft;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Tutup buku bulanan: seluruh saldo akun pendapatan & beban sampai akhir bulan dipindahkan ke Laba Ditahan,
 * lalu transaksi bertanggal sampai hari itu dikunci. Bulan sebelumnya yang belum ditutup ikut tersapu.
 */
class PeriodClosingService
{
    public const RETAINED_EARNINGS = '3-102';

    public const DRAWINGS = '3-103';

    /** Percobaan ulang saat deadlock, mis. X 1-202 → nomor JRN vs saldo awal (nomor JRN → FK S 1-202). */
    private const ATTEMPTS = 3;

    public function __construct(
        private readonly AccountingEngine $engine,
        private readonly DepreciationService $depreciation,
    ) {
    }

    public function summary(): array
    {
        return [
            'lock_date' => PeriodLock::lockDate(),
            'suggested_period' => now()->subMonthNoOverflow()->format('Y-m'),
            'closings' => AccountingPeriodClosing::with(['closingEntry', 'closedByUser'])
                ->orderByDesc('end_date')->orderByDesc('id')->limit(24)->get()
                ->map(fn (AccountingPeriodClosing $c) => $c->toApiArray())->values()->all(),
        ];
    }

    public function close(string $period, ?string $notes, User $user): AccountingPeriodClosing
    {
        $end = Carbon::parse($period.'-01')->endOfMonth()->toDateString();
        if ($end >= now()->toDateString()) {
            throw new PosRuleException("Periode {$period} belum berakhir; tutup buku hanya untuk bulan yang sudah lewat.");
        }

        return DB::transaction(function () use ($period, $end, $notes, $user) {
            $this->serialize();
            // Kunci register sebelum bacaan biasa pertama: snapshot REPEATABLE READ lalu dibuat setelah kunci diperoleh,
            // sehingga saldo yang ditutup memuat penyusutan yang commit selama menunggu. Urutan X 3-102 → X 1-202 →
            // nomor JRN; tidak ada alur yang memegang 1-202 lalu meminta 3-102.
            FixedAssetService::lockRegister();

            $lock = PeriodLock::lockDate();
            if ($lock !== null && $end <= $lock) {
                throw new PosRuleException("Periode {$period} sudah termasuk periode yang ditutup (sampai {$lock}).");
            }

            // Basis akrual SAK EMKM: beban penyusutan sampai bulan ini harus dibukukan sebelum periodenya dikunci.
            $pending = $this->depreciation->pendingTotal($period, true);
            if ($pending > 0) {
                throw new PosRuleException('Penyusutan aset tetap sampai '.$period.' belum dibukukan (Rp '
                    .number_format($pending, 0, ',', '.').'). Jalankan penyusutan periode itu di tab Aset Tetap sebelum tutup buku.');
            }

            $draft = new JournalDraft();
            $netIncome = 0.0;
            $priveBalance = 0.0;
            $isYearEnd = str_ends_with($period, '-12');

            foreach (LedgerBalances::forRange(null, $end) as $b) {
                if ($isYearEnd && $b->account->account_code === self::DRAWINGS) {
                    $priveBalance = $b->signed('DEBIT');
                    continue;
                }
                if (! in_array($b->account->account_type, ['REVENUE', 'EXPENSE'], true)) {
                    continue;
                }
                $creditBalance = $b->signed('CREDIT');
                if ($creditBalance > 0) {
                    $draft->debit($b->account->account_code, $creditBalance, "Tutup {$b->account->account_name}");
                } elseif ($creditBalance < 0) {
                    $draft->credit($b->account->account_code, -$creditBalance, "Tutup {$b->account->account_name}");
                }
                $netIncome += $creditBalance;
            }

            $netIncome = round($netIncome, 2);
            if ($netIncome > 0) {
                $draft->credit(self::RETAINED_EARNINGS, $netIncome, "Laba bersih s/d {$end} ke Laba Ditahan");
            } elseif ($netIncome < 0) {
                $draft->debit(self::RETAINED_EARNINGS, -$netIncome, "Rugi bersih s/d {$end} ke Laba Ditahan");
            }

            // Tutup buku akhir tahun (Desember): tutup penuh saldo Prive Pemilik (3-103) ke Laba Ditahan (3-102).
            // Untuk bulan non-Desember: jika Desember tahun sebelumnya terlewat sehingga masih ada saldo Prive tahun lalu,
            // tutup HANYA porsi tahun lalu (s/d 31 Des tahun sebelumnya, dikurangi penutupan yang sudah terjadi tahun ini)
            // dan biarkan Prive tahun berjalan tetap utuh sampai penutupan Desember.
            $priveToClose = 0.0;
            $priveLabel = '';
            if ($isYearEnd) {
                $priveToClose = round($priveBalance, 2);
                $priveLabel = "akhir tahun {$period}";
            } else {
                $year = (int) substr($period, 0, 4);
                $priorYearEnd = ($year - 1).'-12-31';
                $priorDrawings = LedgerBalances::forRange(null, $priorYearEnd)
                    ->first(fn (AccountBalance $b) => $b->account->account_code === self::DRAWINGS);
                $priorBalance = $priorDrawings ? $priorDrawings->signed('DEBIT') : 0.0;
                if (abs($priorBalance) >= 0.005) {
                    $alreadyClosedInYear = (float) DB::table('journal_items as i')
                        ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
                        ->join('accounts as a', 'a.id', '=', 'i.account_id')
                        ->where('e.status', 'POSTED')
                        ->where('a.account_code', self::DRAWINGS)
                        ->whereIn('e.reference_type', LedgerBalances::CLOSING_TYPES)
                        ->whereBetween('e.entry_date', ["{$year}-01-01", $end])
                        ->selectRaw('COALESCE(SUM(i.debit - i.credit), 0) as net')
                        ->value('net');
                    $priveToClose = round($priorBalance + $alreadyClosedInYear, 2);
                    $priveLabel = "tahun lalu (s/d {$priorYearEnd})";
                }
            }

            if ($priveToClose > 0) {
                $draft->debit(self::RETAINED_EARNINGS, $priveToClose, "Tutup Prive Pemilik {$priveLabel} ke Laba Ditahan");
                $draft->credit(self::DRAWINGS, $priveToClose, "Tutup Prive Pemilik {$priveLabel}");
            } elseif ($priveToClose < 0) {
                $draft->debit(self::DRAWINGS, -$priveToClose, "Tutup saldo kredit Prive {$priveLabel}");
                $draft->credit(self::RETAINED_EARNINGS, -$priveToClose, "Penyesuaian penutupan Prive {$priveLabel} ke Laba Ditahan");
            }

            $entry = $draft->isEmpty()
                ? null
                : $draft->post($this->engine, 'PERIOD_CLOSING', "TUTUP-{$period}", $isYearEnd ? "Jurnal penutup akhir tahun {$period}" : "Jurnal penutup periode {$period}", $end);

            return AccountingPeriodClosing::create([
                'period' => $period,
                'end_date' => $end,
                'closing_entry_id' => $entry?->id,
                'net_income' => $netIncome,
                'notes' => $notes,
                'closed_by' => $user->id,
                'closed_at' => now(),
            ]);
        }, self::ATTEMPTS);
    }

    public function reopen(string $period, string $reason, User $user): AccountingPeriodClosing
    {
        return DB::transaction(function () use ($period, $reason, $user) {
            $this->serialize();

            $closing = AccountingPeriodClosing::whereNull('reopened_at')
                ->orderByDesc('end_date')->orderByDesc('id')
                ->lockForUpdate()->first();

            if ($closing === null || $closing->period !== $period) {
                throw new PosRuleException('Hanya periode terakhir yang ditutup yang dapat dibuka kembali.');
            }

            // Tandai dulu agar kunci periode terbuka sebelum jurnal pembalik (bertanggal akhir periode) dibukukan.
            $closing->update(['reopened_at' => now(), 'reopened_by' => $user->id, 'reopen_reason' => $reason]);

            if ($closing->closingEntry !== null) {
                $reversal = $this->engine->createEntry(
                    'PERIOD_REOPEN',
                    "BUKA-{$period}",
                    "Pembukaan kembali periode {$period}: {$reason}",
                    $closing->closingEntry->reversedItems('[BUKA KEMBALI] '),
                    $closing->end_date->toDateString(),
                    3,
                    $closing->closing_entry_id
                );
                $closing->update(['reopen_entry_id' => $reversal->id]);
            }

            return $closing->fresh(['closingEntry', 'closedByUser']);
        }, self::ATTEMPTS);
    }

    /** Satu tutup/buka buku pada satu waktu: kunci baris akun Laba Ditahan sebelum membaca status periode. */
    private function serialize(): void
    {
        Account::where('account_code', self::RETAINED_EARNINGS)->lockForUpdate()->first();
    }
}
