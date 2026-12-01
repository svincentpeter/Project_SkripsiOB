<?php

namespace App\Services\Accounting;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\FixedAsset;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\Purchase;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\Inventory\InventoryValueJournal;
use App\Services\JournalDraft;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Saldo awal akun neraca (SAK EMKM) yang tersinkronisasi dinamis dengan Chart of Accounts (COA).
 *
 * - Akun buku pembantu (1-104 Persediaan FIFO, 1-103 Piutang Dagang, 2-101 Hutang Dagang,
 *   1-201 & 1-202 Register Aset Tetap) dicatat melalui sub-ledger masing-masing agar
 *   Buku Pembantu === Buku Besar.
 * - Akun Prive (3-103) dikeluarkan dari saldo awal karena merupakan penarikan periode berjalan.
 * - Akun neraca aktif lainnya dapat diisi di sini pada tanggal cut-over; Modal Disetor (3-101)
 *   dapat dihitung otomatis sebagai penyeimbang atau diisi manual dengan validasi Debit = Kredit.
 */
class OpeningBalanceService
{
    public const REFERENCE_TYPE = 'ACCOUNT_OPENING';

    public const REVERSAL_TYPE = 'OPENING_REVERSAL';

    /** Semua reference_type jurnal saldo awal (termasuk pembaliknya agar tetap bersih di kolom Saldo Awal). */
    public const OPENING_TYPES = [
        'SALDO_AWAL',
        'ACCOUNT_OPENING',
        'OPENING_BALANCE',
        'RECEIVABLE_OPENING',
        'PAYABLE_OPENING',
        'OPENING_REVERSAL',
    ];

    /** Akun neraca dengan buku pembantu khusus (diisi lewat sub-ledger agar cocok 100%). */
    public const SUBLEDGER_CONTROL_ACCOUNTS = [
        '1-103' => 'receivables',
        '1-104' => 'inventory',
        '1-201' => 'fixed_assets',
        '1-202' => 'fixed_assets',
        '2-101' => 'payables',
        '2-103' => 'customer_dp',
    ];

    /** Akun neraca yang tidak relevan sebagai saldo awal cut-over (mis. Prive periode berjalan). */
    public const EXCLUDED_ACCOUNTS = ['3-103'];

    /** Daftar akun bawaan lama (dipertahankan sebagai konstanta referensi). */
    public const ACCOUNTS = ['1-101', '1-102', '1-105', '2-102', '3-102'];

    public const CAPITAL = '3-101';

    public const BALANCE_SHEET_TYPES = ['ASSET', 'LIABILITY', 'EQUITY'];

    public function __construct(private readonly AccountingEngine $engine)
    {
    }

    /** Jurnal ACCOUNT_OPENING aktif (belum dibatalkan) pertama, atau null. */
    public function current(): ?JournalEntry
    {
        return JournalEntry::where('reference_type', self::REFERENCE_TYPE)
            ->whereDoesntHave('reversal')
            ->orderBy('id')
            ->first();
    }

    /** Tanggal cut-over saldo awal (tanggal paling awal dari jurnal saldo awal aktif), atau null. */
    public function cutoverDate(): ?string
    {
        $earliest = JournalEntry::where('status', 'POSTED')
            ->whereIn('reference_type', ['SALDO_AWAL', 'ACCOUNT_OPENING', 'OPENING_BALANCE', 'RECEIVABLE_OPENING', 'PAYABLE_OPENING'])
            ->whereDoesntHave('reversal')
            ->orderBy('entry_date')
            ->orderBy('id')
            ->value('entry_date');

        return $earliest ? \Illuminate\Support\Carbon::parse($earliest)->toDateString() : null;
    }

    /**
     * Daftar akun neraca aktif dari COA yang dapat diinput langsung di Form Saldo Awal Akun.
     *
     * @return Collection<int, Account>
     */
    public static function eligibleAccounts(): Collection
    {
        return Account::query()
            ->where('is_active', true)
            ->whereIn('account_type', self::BALANCE_SHEET_TYPES)
            ->where('account_code', '!=', self::CAPITAL)
            ->whereNotIn('account_code', array_keys(self::SUBLEDGER_CONTROL_ACCOUNTS))
            ->whereNotIn('account_code', self::EXCLUDED_ACCOUNTS)
            ->orderBy('account_code')
            ->get();
    }

    /**
     * @param  array<string, float|int|string|null>  $balances  saldo di sisi normal akun; 3-102 boleh negatif
     * @param  float|null  $manualCapital  jika diisi, memvalidasi ketat bahwa Modal (3-101) sama dengan selisih penyeimbang (Debit = Kredit)
     */
    public function post(
        string $date,
        array $balances,
        bool $allowAdditional = false,
        ?string $notes = null,
        ?float $manualCapital = null,
    ): JournalEntry {
        return DB::transaction(function () use ($date, $balances, $allowAdditional, $notes, $manualCapital) {
            PeriodLock::assertOpen($date);

            // Kunci baris akun modal agar dua permintaan bersamaan tidak lolos pemeriksaan "belum ada" sekaligus.
            Account::where('account_code', self::CAPITAL)->lockForUpdate()->first();

            $hasExisting = JournalEntry::where('reference_type', self::REFERENCE_TYPE)
                ->whereDoesntHave('reversal')
                ->lockForUpdate()
                ->exists();
            if ($hasExisting && ! $allowAdditional) {
                throw new PosRuleException('Saldo awal akun sudah pernah dibukukan. Gunakan mode tambahan atau batalkan (void) jurnal saldo awal lama terlebih dahulu.');
            }

            $eligible = self::eligibleAccounts()->keyBy('account_code');
            $draft = new JournalDraft();
            $capital = 0.0;

            foreach ($balances as $code => $raw) {
                if ($raw === null || $raw === '') {
                    continue;
                }
                if ($code === self::CAPITAL) {
                    continue;
                }
                if (! $eligible->has($code)) {
                    if (array_key_exists($code, self::SUBLEDGER_CONTROL_ACCOUNTS)) {
                        $hint = match (self::SUBLEDGER_CONTROL_ACCOUNTS[$code]) {
                            'fixed_assets' => 'menu Aset Tetap (Register Aset Tetap dengan sumber Modal/Saldo Awal)',
                            'inventory' => 'tab Saldo Awal Persediaan (FIFO)',
                            'receivables' => 'tab Saldo Awal Piutang',
                            'payables' => 'tab Saldo Awal Utang',
                            default => 'buku pembantu terkait',
                        };
                        throw new PosRuleException("Akun {$code} adalah akun kontrol buku pembantu. Input saldo awalnya melalui {$hint} agar buku pembantu cocok 100% dengan buku besar.");
                    }
                    if (in_array($code, self::EXCLUDED_ACCOUNTS, true)) {
                        throw new PosRuleException("Akun {$code} (Prive Pemilik) adalah penarikan periode berjalan dan tidak diinput sebagai saldo awal cut-over.");
                    }
                    throw new PosRuleException("Akun {$code} tidak dapat diinput di saldo awal akun (bukan akun neraca aktif atau merupakan akun modal penyeimbang).");
                }

                $amount = round((float) $raw, 2);
                if ($amount == 0.0) {
                    continue;
                }
                if ($amount < 0 && $code !== '3-102') {
                    throw new PosRuleException("Saldo awal akun {$code} tidak boleh bernilai negatif.");
                }

                /** @var Account $account */
                $account = $eligible->get($code);
                $onDebit = ($account->normal_balance === 'DEBIT') === ($amount > 0);
                $lineNote = $notes ? "Saldo awal: {$notes}" : 'Saldo awal';
                $onDebit
                    ? $draft->debit($code, abs($amount), $lineNote)
                    : $draft->credit($code, abs($amount), $lineNote);
                $capital += $onDebit ? abs($amount) : -abs($amount);
            }

            if ($draft->isEmpty()) {
                throw new PosRuleException('Isi minimal satu saldo awal.');
            }

            $capital = round($capital, 2);

            if ($manualCapital !== null) {
                $manualCapital = round($manualCapital, 2);
                $diff = round(abs($manualCapital - $capital), 2);
                if ($diff >= 0.005) {
                    throw new PosRuleException(
                        'Neraca awal belum seimbang (selisih Rp '.number_format($diff, 0, ',', '.').'). '
                        .'Modal Disetor (3-101) seharusnya Rp '.number_format($capital, 0, ',', '.').' agar Total Debit = Total Kredit.'
                    );
                }
                $capital = $manualCapital;
            }

            if ($capital > 0) {
                $draft->credit(self::CAPITAL, $capital, $manualCapital !== null ? 'Modal disetor pemilik (saldo awal)' : 'Modal awal pemilik (penyeimbang saldo awal)');
            } elseif ($capital < 0) {
                $draft->debit(self::CAPITAL, -$capital, 'Penyesuaian modal awal (penyeimbang saldo awal)');
            }

            $refId = $hasExisting || JournalEntry::where('reference_type', self::REFERENCE_TYPE)->where('reference_id', 'SALDO-AWAL')->exists()
                ? DocumentNumber::next(JournalEntry::class, 'reference_id', 'SA-AKUN', $date)
                : 'SALDO-AWAL';
            $desc = $notes
                ? "Saldo awal akun neraca (COA): {$notes}"
                : ($hasExisting ? 'Tambahan saldo awal akun neraca (COA)' : 'Saldo awal akun neraca (cut-over COA)');

            return $draft->post($this->engine, self::REFERENCE_TYPE, $refId, $desc, $date);
        }, 3);
    }

    /**
     * Pembatalan (void) jurnal saldo awal akun oleh OWNER via jurnal pembalik bertanggal sama.
     * Menjaga audit trail (tidak menghapus jurnal POSTED) dan mematuhi batas saldo kas/bank tidak negatif.
     */
    public function voidAccountOpening(string $entryNumber, string $reason, User $user): JournalEntry
    {
        return DB::transaction(function () use ($entryNumber, $reason, $user) {
            Account::where('account_code', self::CAPITAL)->lockForUpdate()->first();

            $entry = JournalEntry::with(['items.account', 'reversal'])
                ->where('entry_number', $entryNumber)
                ->where('reference_type', self::REFERENCE_TYPE)
                ->lockForUpdate()
                ->first();

            if (! $entry) {
                throw new PosRuleException("Jurnal saldo awal akun {$entryNumber} tidak ditemukan.");
            }
            if ($entry->reversal !== null) {
                throw new PosRuleException("Jurnal {$entryNumber} sudah pernah dibatalkan ({$entry->reversal->entry_number}).");
            }

            $entryDate = $entry->entry_date->toDateString();
            PeriodLock::assertOpen($entryDate);

            $draft = new JournalDraft();
            foreach ($entry->items as $item) {
                $code = $item->account->account_code;
                if ((float) $item->debit > 0) {
                    $draft->credit($code, (float) $item->debit, "Pembatalan saldo awal {$entry->entry_number}: {$reason}");
                }
                if ((float) $item->credit > 0) {
                    $draft->debit($code, (float) $item->credit, "Pembatalan saldo awal {$entry->entry_number}: {$reason}");
                }
            }

            return $draft->post(
                $this->engine,
                self::REVERSAL_TYPE,
                $entry->entry_number,
                "Pembatalan saldo awal akun {$entry->entry_number} oleh {$user->name}: {$reason}",
                $entryDate,
                $entry->id
            );
        }, 3);
    }

    /**
     * Ringkasan saldo awal lengkap yang tersinkronisasi dengan COA, Buku Pembantu, dan Buku Besar.
     */
    public function summary(): array
    {
        $openingSums = DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->where('e.status', 'POSTED')
            ->whereIn('e.reference_type', self::OPENING_TYPES)
            ->groupBy('i.account_id')
            ->selectRaw('i.account_id, SUM(i.debit) as debit, SUM(i.credit) as credit')
            ->get()
            ->keyBy('account_id');

        $ledgerByCode = LedgerBalances::forRange(null, now()->toDateString())
            ->keyBy(fn (AccountBalance $b) => $b->account->account_code);

        $bsAccounts = Account::query()
            ->whereIn('account_type', self::BALANCE_SHEET_TYPES)
            ->where(function ($q) use ($openingSums) {
                $q->where('is_active', true)
                    ->orWhereIn('id', $openingSums->keys()->all());
            })
            ->orderBy('account_code')
            ->get();

        $rows = [];
        $totalOpeningDebit = 0.0;
        $totalOpeningCredit = 0.0;
        $totalAssets = 0.0;
        $totalLiabilities = 0.0;
        $totalEquity = 0.0;

        foreach ($bsAccounts as $account) {
            $openRow = $openingSums->get($account->id);
            $rawDebit = round((float) ($openRow?->debit ?? 0), 2);
            $rawCredit = round((float) ($openRow?->credit ?? 0), 2);
            $debitNet = round($rawDebit - $rawCredit, 2);
            $openingDebit = $debitNet > 0 ? $debitNet : 0.0;
            $openingCredit = $debitNet < 0 ? -$debitNet : 0.0;
            $openingNormal = $account->normal_balance === 'DEBIT' ? $debitNet : -$debitNet;

            // Sembunyikan akun non-saldo-awal (mis. 3-103 Prive) bila saldo awalnya Rp 0.
            $isExcluded = in_array($account->account_code, self::EXCLUDED_ACCOUNTS, true);
            if ($isExcluded && abs($debitNet) < 0.005) {
                continue;
            }

            $totalOpeningDebit += $openingDebit;
            $totalOpeningCredit += $openingCredit;

            if ($account->account_type === 'ASSET') {
                $totalAssets += $debitNet;
            } elseif ($account->account_type === 'LIABILITY') {
                $totalLiabilities += -$debitNet;
            } elseif ($account->account_type === 'EQUITY') {
                $totalEquity += -$debitNet;
            }

            /** @var AccountBalance|null $ledger */
            $ledger = $ledgerByCode->get($account->account_code);
            $ledgerBalance = $ledger ? $ledger->net() : 0.0;

            $subledgerKind = self::SUBLEDGER_CONTROL_ACCOUNTS[$account->account_code] ?? null;

            $rows[] = [
                'id' => $account->id,
                'account_code' => $account->account_code,
                'account_name' => $account->account_name,
                'account_type' => $account->account_type,
                'normal_balance' => $account->normal_balance,
                'is_active' => (bool) $account->is_active,
                'is_subledger' => $subledgerKind !== null,
                'subledger_kind' => $subledgerKind,
                'is_balancing_equity' => $account->account_code === self::CAPITAL,
                'can_direct_input' => (bool) $account->is_active
                    && $subledgerKind === null
                    && ! $isExcluded
                    && $account->account_code !== self::CAPITAL,
                'opening_debit' => round($openingDebit, 2),
                'opening_credit' => round($openingCredit, 2),
                'opening_balance' => round($openingNormal, 2),
                'ledger_balance' => round($ledgerBalance, 2),
            ];
        }

        $totalOpeningDebit = round($totalOpeningDebit, 2);
        $totalOpeningCredit = round($totalOpeningCredit, 2);
        $openingDiff = round(abs($totalOpeningDebit - $totalOpeningCredit), 2);

        // Sub-ledger: Persediaan FIFO
        $inventoryVal = InventoryValueJournal::summary() + [
            'opening_posted' => InventoryValueJournal::openingEntry() !== null,
        ];

        // Sub-ledger: Piutang Dagang (1-103) — abaikan faktur BATAL
        $receivables = OpeningReceivable::where('status', '!=', 'BATAL')->get();
        $recOriginal = round((float) $receivables->sum('total_amount'), 2);
        $recPaid = round((float) $receivables->sum('paid_amount'), 2);
        $recOutstanding = round($recOriginal - $recPaid, 2);
        $recLedger = isset($ledgerByCode['1-103']) ? $ledgerByCode['1-103']->signed('DEBIT') : 0.0;

        // Sub-ledger: Hutang Dagang (2-101) — abaikan faktur BATAL
        $openingPayables = Purchase::where('purchase_number', 'like', OpeningSubledgerService::PAYABLE_PREFIX.'-%')
            ->where('status', '!=', 'BATAL')
            ->get();
        $allTempoPayables = Purchase::where('payment_method', 'TEMPO')->where('status', '!=', 'BATAL')->get();
        $apOpenTotal = round((float) $allTempoPayables->sum(fn (Purchase $p) => $p->remaining()), 2);
        $apLedger = isset($ledgerByCode['2-101']) ? $ledgerByCode['2-101']->signed('CREDIT') : 0.0;

        // Sub-ledger: Aset Tetap (1-201 & 1-202)
        $activeAssets = FixedAsset::where('status', 'ACTIVE')->withSum('depreciations', 'amount')->get();
        $faCost = round((float) $activeAssets->sum('acquisition_cost'), 2);
        $faAccum = round((float) $activeAssets->sum(fn (FixedAsset $a) => (float) $a->opening_accumulated_depreciation + (float) ($a->depreciations_sum_amount ?? 0)), 2);
        $faLedgerCost = isset($ledgerByCode['1-201']) ? $ledgerByCode['1-201']->signed('DEBIT') : 0.0;
        $faLedgerAccum = isset($ledgerByCode['1-202']) ? $ledgerByCode['1-202']->signed('CREDIT') : 0.0;

        // Riwayat jurnal saldo awal
        $history = JournalEntry::with(['items.account', 'creator', 'reversal', 'reversalOf'])
            ->where('status', 'POSTED')
            ->whereIn('reference_type', self::OPENING_TYPES)
            ->orderByDesc('entry_date')
            ->orderByDesc('id')
            ->limit(50)
            ->get()
            ->map(function (JournalEntry $j) {
                $arr = $j->toApiArray();
                $arr['is_reversed'] = $j->reversal !== null;
                $arr['reversed_by_entry_number'] = $j->reversal?->entry_number;
                $arr['reversal_of_entry_number'] = $j->reversalOf?->entry_number;
                $arr['can_void'] = $j->reference_type === self::REFERENCE_TYPE
                    && $j->reversal === null
                    && $j->reversal_of_id === null;

                return $arr;
            })
            ->values()
            ->all();

        $firstAccountOpening = $this->current();

        return [
            'cutover_date' => $this->cutoverDate(),
            'has_account_opening' => $firstAccountOpening !== null,
            'account_opening_entry' => $firstAccountOpening?->toApiArray(),
            'accounts' => $rows,
            'totals' => [
                'opening_debit' => $totalOpeningDebit,
                'opening_credit' => $totalOpeningCredit,
                'difference' => $openingDiff,
                'is_balanced' => $openingDiff < 0.005,
                'total_assets' => round($totalAssets, 2),
                'total_liabilities' => round($totalLiabilities, 2),
                'total_equity' => round($totalEquity, 2),
                'equation_difference' => round($totalAssets - ($totalLiabilities + $totalEquity), 2),
            ],
            'subledgers' => [
                'inventory' => $inventoryVal,
                'receivables' => [
                    'count' => $receivables->count(),
                    'unpaid_count' => $receivables->where('status', '!=', 'LUNAS')->count(),
                    'total_original' => $recOriginal,
                    'total_paid' => $recPaid,
                    'total_outstanding' => $recOutstanding,
                    'ledger_balance' => round($recLedger, 2),
                    'difference' => round($recOutstanding - $recLedger, 2),
                ],
                'payables' => [
                    'opening_count' => $openingPayables->count(),
                    'opening_original' => round((float) $openingPayables->sum('total_amount'), 2),
                    'opening_outstanding' => round((float) $openingPayables->sum(fn (Purchase $p) => $p->remaining()), 2),
                    'all_open_total' => $apOpenTotal,
                    'ledger_balance' => round($apLedger, 2),
                    'difference' => round($apOpenTotal - $apLedger, 2),
                ],
                'fixed_assets' => [
                    'count' => $activeAssets->count(),
                    'register_cost' => $faCost,
                    'register_accumulated' => $faAccum,
                    'ledger_cost' => round($faLedgerCost, 2),
                    'ledger_accumulated' => round($faLedgerAccum, 2),
                    'cost_difference' => round($faCost - $faLedgerCost, 2),
                    'accumulated_difference' => round($faAccum - $faLedgerAccum, 2),
                ],
            ],
            'history' => $history,
        ];
    }
}
