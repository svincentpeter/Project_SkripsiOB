<?php

namespace App\Services\Accounting;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\Customer;
use App\Models\JournalEntry;
use App\Models\OpeningDraftItem;
use App\Models\OpeningReceivable;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\Inventory\InventoryValueJournal;
use App\Services\JournalDraft;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Alur Saldo Awal Terpadu (Staging Draft → Tombol "Sinkron ke COA" → 1 Jurnal Pembuka):
 * 1. User menyimpan rincian Batch FIFO Persediaan Awal (per item + tanggal masuk),
 *    Buku Pembantu Piutang Awal (per pelanggan), Buku Pembantu Utang Awal (per supplier),
 *    dan saldo awal akun neraca lainnya (Kas Laci, Bank BCA, dll.) ke tabel `opening_draft_items`.
 * 2. Preview menghitung SUM otomatis per kelompok beserta Modal Pemilik (3-101) penyeimbang.
 * 3. Saat tombol "Sinkron ke COA" ditekan, sistem secara atomik membentuk batch FIFO,
 *    mencatat buku pembantu piutang & utang, dan mem-posting 1 Jurnal Pembuka (Opening Balance)
 *    seimbang di Jurnal Umum.
 */
class OpeningSyncService
{
    public const SYNC_PREFIX = 'SA-SYNC';

    public function __construct(private readonly AccountingEngine $engine)
    {
    }

    /**
     * Mengembalikan seluruh item draft yang belum disinkronkan beserta pratinjau 1 Jurnal Pembuka.
     */
    public function getDraftSummary(): array
    {
        $items = OpeningDraftItem::with(['product', 'customer', 'supplier'])
            ->orderBy('kind')
            ->orderBy('entry_date')
            ->orderBy('id')
            ->get();

        $inventory = $items->where('kind', OpeningDraftItem::KIND_INVENTORY)->values();
        $receivables = $items->where('kind', OpeningDraftItem::KIND_RECEIVABLE)->values();
        $payables = $items->where('kind', OpeningDraftItem::KIND_PAYABLE)->values();
        $accounts = $items->where('kind', OpeningDraftItem::KIND_ACCOUNT)->values();

        $invTotal = round((float) $inventory->sum('amount'), 2);
        $recTotal = round((float) $receivables->sum('amount'), 2);
        $payTotal = round((float) $payables->sum('amount'), 2);

        $coaByCode = Account::orderBy('account_code')->get()->keyBy('account_code');
        $previewLines = [];
        $totalDebit = 0.0;
        $totalCredit = 0.0;

        $pushLine = function (string $code, float $debit, float $credit, string $note) use (&$previewLines, &$totalDebit, &$totalCredit, $coaByCode): void {
            $acc = $coaByCode->get($code);
            $previewLines[] = [
                'account_code' => $code,
                'account_name' => $acc?->account_name ?? $code,
                'account_type' => $acc?->account_type ?? 'ASSET',
                'debit' => round($debit, 2),
                'credit' => round($credit, 2),
                'note' => $note,
            ];
            $totalDebit = round($totalDebit + $debit, 2);
            $totalCredit = round($totalCredit + $credit, 2);
        };

        // Akun neraca langsung (Kas Laci, Bank BCA, Beban Dibayar di Muka, dll.)
        foreach ($accounts as $accDraft) {
            $acc = $coaByCode->get($accDraft->account_code);
            if (! $acc) {
                continue;
            }
            $amt = round((float) $accDraft->amount, 2);
            if (abs($amt) < 0.005) {
                continue;
            }
            $onDebit = ($acc->normal_balance === 'DEBIT') === ($amt > 0);
            $pushLine(
                $acc->account_code,
                $onDebit ? abs($amt) : 0.0,
                $onDebit ? 0.0 : abs($amt),
                $accDraft->notes ?: 'Saldo awal akun neraca'
            );
        }

        if ($invTotal > 0) {
            $qtySum = (int) $inventory->sum('quantity');
            $pushLine('1-104', $invTotal, 0.0, "Rekapitulasi Nilai Batch FIFO ({$inventory->count()} batch, {$qtySum} unit)");
        }
        if ($recTotal > 0) {
            $pushLine('1-103', $recTotal, 0.0, "Rekapitulasi Buku Pembantu Piutang ({$receivables->count()} faktur)");
        }
        if ($payTotal > 0) {
            $pushLine('2-101', 0.0, $payTotal, "Rekapitulasi Buku Pembantu Utang ({$payables->count()} faktur)");
        }

        $balancingCapital = round($totalDebit - $totalCredit, 2);
        if (abs($balancingCapital) >= 0.005) {
            if ($balancingCapital > 0) {
                $pushLine('3-101', 0.0, $balancingCapital, 'Selisih otomatis penyeimbang jurnal (Modal Awal)');
            } else {
                $pushLine('3-101', abs($balancingCapital), 0.0, 'Selisih otomatis penyeimbang jurnal (Modal Awal)');
            }
        }

        return [
            'inventory' => $inventory->map(fn (OpeningDraftItem $i) => $i->toApiArray())->all(),
            'receivables' => $receivables->map(fn (OpeningDraftItem $i) => $i->toApiArray())->all(),
            'payables' => $payables->map(fn (OpeningDraftItem $i) => $i->toApiArray())->all(),
            'accounts' => $accounts->map(fn (OpeningDraftItem $i) => $i->toApiArray())->all(),
            'totals' => [
                'inventory_qty' => (int) $inventory->sum('quantity'),
                'inventory_value' => $invTotal,
                'receivables_value' => $recTotal,
                'payables_value' => $payTotal,
                'draft_count' => $items->count(),
            ],
            'preview_journal' => [
                'lines' => $previewLines,
                'total_debit' => round($totalDebit, 2),
                'total_credit' => round($totalCredit, 2),
                'balancing_capital' => $balancingCapital,
                'is_balanced' => abs($totalDebit - $totalCredit) < 0.005,
                'can_sync' => count($previewLines) >= 2 && abs($totalDebit - $totalCredit) < 0.005,
            ],
        ];
    }

    /** Menambah satu item draft rincian saldo awal. */
    public function addDraftItem(array $data, ?User $user): OpeningDraftItem
    {
        $kind = strtoupper((string) $data['kind']);

        return DB::transaction(function () use ($kind, $data, $user) {
            if ($kind === OpeningDraftItem::KIND_INVENTORY) {
                $product = Product::findOrFail((int) $data['product_id']);
                $qty = (int) $data['quantity'];
                $unitCost = round((float) $data['unit_cost'], 2);
                if ($qty <= 0 || $unitCost <= 0) {
                    throw new PosRuleException('Qty dan harga beli (HPP) harus lebih dari 0.');
                }
                $entryDate = Carbon::parse($data['entry_date'])->toDateString();
                $batchCode = ! empty($data['batch_code'])
                    ? trim((string) $data['batch_code'])
                    : $this->nextOpeningBatchCode();

                return OpeningDraftItem::create([
                    'kind' => OpeningDraftItem::KIND_INVENTORY,
                    'product_id' => $product->id,
                    'batch_code' => $batchCode,
                    'entry_date' => $entryDate,
                    'quantity' => $qty,
                    'unit_cost' => $unitCost,
                    'amount' => round($qty * $unitCost, 2),
                    'notes' => ! empty($data['notes']) ? trim((string) $data['notes']) : null,
                    'created_by' => $user?->id,
                ])->load(['product', 'customer', 'supplier']);
            }

            if ($kind === OpeningDraftItem::KIND_RECEIVABLE) {
                $amount = round((float) $data['amount'], 2);
                if ($amount <= 0) {
                    throw new PosRuleException('Nominal piutang harus lebih dari 0.');
                }
                $customerId = ! empty($data['customer_id']) ? (int) $data['customer_id'] : null;
                $customerName = ! empty($data['customer_name']) ? trim((string) $data['customer_name']) : '';
                $customerPhone = ! empty($data['customer_phone']) ? trim((string) $data['customer_phone']) : null;

                if ($customerId) {
                    $cust = Customer::findOrFail($customerId);
                    $customerName = $cust->customer_name;
                    $customerPhone = $customerPhone ?: $cust->phone;
                } elseif ($customerName !== '') {
                    $cust = $this->findOrCreateCustomer($customerName, $customerPhone);
                    $customerId = $cust->id;
                } else {
                    throw new PosRuleException('Pilih pelanggan atau isi nama pelanggan.');
                }

                return OpeningDraftItem::create([
                    'kind' => OpeningDraftItem::KIND_RECEIVABLE,
                    'customer_id' => $customerId,
                    'customer_name' => $customerName,
                    'customer_phone' => $customerPhone,
                    'invoice_number' => ! empty($data['invoice_number']) ? trim((string) $data['invoice_number']) : null,
                    'due_date' => ! empty($data['due_date']) ? Carbon::parse($data['due_date'])->toDateString() : null,
                    'amount' => $amount,
                    'notes' => ! empty($data['notes']) ? trim((string) $data['notes']) : null,
                    'created_by' => $user?->id,
                ])->load(['product', 'customer', 'supplier']);
            }

            if ($kind === OpeningDraftItem::KIND_PAYABLE) {
                $amount = round((float) $data['amount'], 2);
                if ($amount <= 0) {
                    throw new PosRuleException('Nominal utang harus lebih dari 0.');
                }
                $supplierId = ! empty($data['supplier_id']) ? (int) $data['supplier_id'] : null;
                $supplierName = ! empty($data['supplier_name']) ? trim((string) $data['supplier_name']) : '';
                if ($supplierId) {
                    $sup = Supplier::findOrFail($supplierId);
                    $supplierName = $sup->supplier_name;
                }
                if ($supplierName === '') {
                    throw new PosRuleException('Pilih supplier atau isi nama supplier.');
                }

                return OpeningDraftItem::create([
                    'kind' => OpeningDraftItem::KIND_PAYABLE,
                    'supplier_id' => $supplierId,
                    'supplier_name' => $supplierName,
                    'invoice_number' => ! empty($data['invoice_number']) ? trim((string) $data['invoice_number']) : null,
                    'due_date' => ! empty($data['due_date']) ? Carbon::parse($data['due_date'])->toDateString() : null,
                    'amount' => $amount,
                    'notes' => ! empty($data['notes']) ? trim((string) $data['notes']) : null,
                    'created_by' => $user?->id,
                ])->load(['product', 'customer', 'supplier']);
            }

            if ($kind === OpeningDraftItem::KIND_ACCOUNT) {
                $code = trim((string) ($data['account_code'] ?? ''));
                $eligible = OpeningBalanceService::eligibleAccounts()->keyBy('account_code');
                if (! $eligible->has($code)) {
                    throw new PosRuleException("Akun {$code} tidak dapat diinput di saldo awal akun langsung (gunakan rincian sub-ledger terkait).");
                }
                $amount = round((float) $data['amount'], 2);
                if (abs($amount) < 0.005) {
                    OpeningDraftItem::where('kind', OpeningDraftItem::KIND_ACCOUNT)->where('account_code', $code)->delete();
                    throw new PosRuleException('Nominal akun harus tidak sama dengan Rp 0.');
                }
                if ($amount < 0 && $code !== '3-102') {
                    throw new PosRuleException("Saldo awal akun {$code} tidak boleh negatif.");
                }

                $existing = OpeningDraftItem::where('kind', OpeningDraftItem::KIND_ACCOUNT)
                    ->where('account_code', $code)
                    ->first();
                if ($existing) {
                    $existing->update([
                        'amount' => $amount,
                        'notes' => ! empty($data['notes']) ? trim((string) $data['notes']) : $existing->notes,
                    ]);

                    return $existing->fresh(['product', 'customer', 'supplier']);
                }

                return OpeningDraftItem::create([
                    'kind' => OpeningDraftItem::KIND_ACCOUNT,
                    'account_code' => $code,
                    'amount' => $amount,
                    'notes' => ! empty($data['notes']) ? trim((string) $data['notes']) : null,
                    'created_by' => $user?->id,
                ])->load(['product', 'customer', 'supplier']);
            }

            throw new PosRuleException("Jenis rincian saldo awal tidak dikenal: {$kind}.");
        });
    }

    public function deleteDraftItem(int $id): void
    {
        OpeningDraftItem::findOrFail($id)->delete();
    }

    /**
     * Tombol "Sinkron ke COA":
     * Menjalankan SUM otomatis seluruh draft (Batch FIFO, Buku Pembantu Piutang, Buku Pembantu Utang,
     * serta saldo awal akun neraca), membentuk batch FIFO & buku pembantu secara atomik,
     * dan mem-posting 1 Jurnal Pembuka (Opening Balance) di Jurnal Umum.
     */
    public function syncToCoa(string $syncDate, ?string $notes, ?User $user): array
    {
        return DB::transaction(function () use ($syncDate, $notes, $user) {
            $date = Carbon::parse($syncDate)->toDateString();
            PeriodLock::assertOpen($date);

            Account::where('account_code', OpeningBalanceService::CAPITAL)->lockForUpdate()->first();
            Account::where('account_code', OpeningSubledgerService::RECEIVABLE_ACCOUNT)->update(['is_active' => true]);

            $items = OpeningDraftItem::lockForUpdate()
                ->orderBy('kind')
                ->orderBy('entry_date')
                ->orderBy('id')
                ->get();

            if ($items->isEmpty()) {
                throw new PosRuleException('Belum ada rincian saldo awal yang tersimpan untuk disinkronkan ke COA.');
            }

            $invItems = $items->where('kind', OpeningDraftItem::KIND_INVENTORY)->values();
            $recItems = $items->where('kind', OpeningDraftItem::KIND_RECEIVABLE)->values();
            $payItems = $items->where('kind', OpeningDraftItem::KIND_PAYABLE)->values();
            $accItems = $items->where('kind', OpeningDraftItem::KIND_ACCOUNT)->values();

            $syncRef = DocumentNumber::next(JournalEntry::class, 'reference_id', self::SYNC_PREFIX, $date);
            $eligibleAccounts = OpeningBalanceService::eligibleAccounts()->keyBy('account_code');
            $draft = new JournalDraft();
            $capitalDelta = 0.0;

            // 1. Akun Neraca Langsung (Kas Laci, Bank BCA, dll.)
            foreach ($accItems as $accDraft) {
                $acc = $eligibleAccounts->get($accDraft->account_code);
                if (! $acc) {
                    continue;
                }
                $amt = round((float) $accDraft->amount, 2);
                if (abs($amt) < 0.005) {
                    continue;
                }
                $onDebit = ($acc->normal_balance === 'DEBIT') === ($amt > 0);
                $lineNote = $accDraft->notes ?: 'Saldo awal akun neraca';
                if ($onDebit) {
                    $draft->debit($acc->account_code, abs($amt), $lineNote);
                    $capitalDelta += abs($amt);
                } else {
                    $draft->credit($acc->account_code, abs($amt), $lineNote);
                    $capitalDelta -= abs($amt);
                }
            }

            // 2. Persediaan Awal (Batch FIFO per produk & tanggal masuk)
            $createdBatches = [];
            $invTotal = 0.0;
            if ($invItems->isNotEmpty()) {
                $productIds = $invItems->pluck('product_id')->filter()->map(fn ($id) => (int) $id)->unique()->sort()->values()->all();
                $products = Product::whereIn('id', $productIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');

                foreach ($invItems as $inv) {
                    /** @var Product|null $product */
                    $product = $products->get((int) $inv->product_id);
                    if (! $product) {
                        throw new PosRuleException("Produk #{$inv->product_id} tidak ditemukan.");
                    }
                    $qty = (int) $inv->quantity;
                    $unitCost = round((float) $inv->unit_cost, 2);
                    $lineVal = round($qty * $unitCost, 2);
                    $entryDate = $inv->entry_date ? $inv->entry_date->toDateString() : $date;

                    $batchCode = $inv->batch_code ?: $this->nextOpeningBatchCode();
                    while (ProductBatch::where('batch_code', $batchCode)->exists()) {
                        $batchCode = $this->nextOpeningBatchCode();
                    }

                    $batch = ProductBatch::create([
                        'product_id' => $product->id,
                        'purchase_id' => null,
                        'opening_reference' => $syncRef,
                        'batch_code' => $batchCode,
                        'source_name' => 'Saldo Awal Persediaan',
                        'purchase_date' => $entryDate,
                        'batch_cost' => $unitCost,
                        'initial_qty' => $qty,
                        'remaining_qty' => $qty,
                        'branch_id' => $product->branch_id ?? 3,
                    ]);

                    $newQty = (int) $product->product_quantity + $qty;
                    $product->product_quantity = $newQty;
                    $product->stok_awal = (int) $product->stok_awal + $qty;
                    if ((float) $product->product_cost <= 0) {
                        $product->product_cost = $unitCost;
                    }
                    $product->save();

                    StockMovement::create([
                        'product_id' => $product->id,
                        'movement_type' => 'MASUK',
                        'quantity' => $qty,
                        'balance_after' => $newQty,
                        'reference_type' => 'OPENING_BALANCE',
                        'reference_id' => $syncRef,
                        'description' => "Saldo awal persediaan {$batchCode} (Sinkron ke COA {$syncRef})",
                        'operator_name' => $user?->name ?? 'System',
                        'branch_id' => $product->branch_id ?? 3,
                    ]);

                    $invTotal = round($invTotal + $lineVal, 2);
                    $createdBatches[] = [
                        'id' => $batch->id,
                        'batch_code' => $batch->batch_code,
                        'product_id' => $product->id,
                        'product_name' => $product->product_name,
                        'entry_date' => $entryDate,
                        'quantity' => $qty,
                        'unit_cost' => $unitCost,
                        'total_value' => $lineVal,
                    ];
                }

                if ($invTotal > 0) {
                    $draft->debit(
                        OpeningSubledgerService::INVENTORY_ACCOUNT,
                        $invTotal,
                        'Rekapitulasi Nilai Batch FIFO ('.count($createdBatches).' batch)'
                    );
                    $capitalDelta += $invTotal;
                }
            }

            // 3. Buku Pembantu Piutang Awal (per pelanggan)
            $recTotal = round((float) $recItems->sum('amount'), 2);
            if ($recTotal > 0) {
                $draft->debit(
                    OpeningSubledgerService::RECEIVABLE_ACCOUNT,
                    $recTotal,
                    'Rekapitulasi Buku Pembantu Piutang ('.$recItems->count().' faktur)'
                );
                $capitalDelta += $recTotal;
            }

            // 4. Buku Pembantu Utang Awal (per supplier)
            $payTotal = round((float) $payItems->sum('amount'), 2);
            if ($payTotal > 0) {
                $draft->credit(
                    OpeningSubledgerService::PAYABLE_ACCOUNT,
                    $payTotal,
                    'Rekapitulasi Buku Pembantu Utang ('.$payItems->count().' faktur)'
                );
                $capitalDelta -= $payTotal;
            }

            // 5. Penyeimbang Otomatis: Modal Pemilik (3-101)
            $capitalDelta = round($capitalDelta, 2);
            if ($capitalDelta > 0) {
                $draft->credit(OpeningBalanceService::CAPITAL, $capitalDelta, 'Selisih otomatis penyeimbang jurnal (Modal Awal)');
            } elseif ($capitalDelta < 0) {
                $draft->debit(OpeningBalanceService::CAPITAL, abs($capitalDelta), 'Selisih otomatis penyeimbang jurnal (Modal Awal)');
            }

            if ($draft->isEmpty()) {
                throw new PosRuleException('Tidak ada nilai saldo awal yang valid untuk dijurnal.');
            }

            $desc = 'Jurnal Pembuka / Saldo Awal (Sinkron ke COA)'.($notes ? ": {$notes}" : '');
            $journal = $draft->post(
                $this->engine,
                OpeningBalanceService::REFERENCE_TYPE,
                $syncRef,
                $desc,
                $date
            );

            // 6. Simpan rincian Buku Pembantu Piutang & Utang terikat ke nomor jurnal pembuka yang sama
            $createdReceivables = [];
            foreach ($recItems as $rec) {
                $number = DocumentNumber::next(OpeningReceivable::class, 'receivable_number', OpeningSubledgerService::RECEIVABLE_PREFIX, $date);
                $custId = $rec->customer_id;
                $custName = $rec->customer_name;
                $custPhone = $rec->customer_phone;
                if (! $custId && $custName) {
                    $cust = $this->findOrCreateCustomer($custName, $custPhone);
                    $custId = $cust->id;
                }
                $row = OpeningReceivable::create([
                    'receivable_number' => $number,
                    'customer_id' => $custId,
                    'customer_name' => $custName,
                    'customer_phone' => $custPhone,
                    'invoice_number' => $rec->invoice_number,
                    'receivable_date' => $date,
                    'due_date' => $rec->due_date?->toDateString(),
                    'total_amount' => round((float) $rec->amount, 2),
                    'paid_amount' => 0,
                    'status' => 'BELUM_LUNAS',
                    'journal_entry_number' => $journal->entry_number,
                    'notes' => $rec->notes,
                    'operator_name' => $user?->name,
                ]);
                $createdReceivables[] = $row->load('payments')->toApiArray();
            }

            $createdPayables = [];
            foreach ($payItems as $pay) {
                $number = DocumentNumber::next(Purchase::class, 'purchase_number', OpeningSubledgerService::PAYABLE_PREFIX, $date);
                $amt = round((float) $pay->amount, 2);
                $row = Purchase::create([
                    'purchase_number' => $number,
                    'supplier_id' => $pay->supplier_id,
                    'supplier_name' => $pay->supplier_name,
                    'supplier_invoice' => $pay->invoice_number,
                    'purchase_date' => $date,
                    'payment_method' => 'TEMPO',
                    'due_date' => $pay->due_date?->toDateString() ?? Carbon::parse($date)->addDays(30)->toDateString(),
                    'total_amount' => $amt,
                    'dpp_amount' => $amt,
                    'ppn_amount' => 0,
                    'paid_amount' => 0,
                    'returned_amount' => 0,
                    'status' => 'BELUM_LUNAS',
                    'journal_entry_number' => $journal->entry_number,
                    'notes' => $pay->notes ?: 'Saldo awal utang supplier (Sinkron ke COA)',
                    'operator_name' => $user?->name,
                ]);
                $createdPayables[] = $row->toApiArray();
            }

            // 7. Bersihkan tabel draft yang sudah berhasil disinkronkan
            OpeningDraftItem::whereIn('id', $items->pluck('id')->all())->delete();

            return [
                'reference' => $syncRef,
                'journal' => $journal,
                'created_batches' => $createdBatches,
                'created_receivables' => $createdReceivables,
                'created_payables' => $createdPayables,
                'valuation' => InventoryValueJournal::summary() + [
                    'opening_posted' => InventoryValueJournal::openingEntry() !== null,
                ],
            ];
        }, 3);
    }

    private function nextOpeningBatchCode(): string
    {
        $maxSeq = 0;
        $patterns = array_merge(
            ProductBatch::where('batch_code', 'like', 'BATCH-AWAL-%')->lockForUpdate()->pluck('batch_code')->all(),
            OpeningDraftItem::where('batch_code', 'like', 'BATCH-AWAL-%')->lockForUpdate()->pluck('batch_code')->all()
        );
        foreach ($patterns as $code) {
            if (preg_match('/^BATCH-AWAL-(\d+)$/', (string) $code, $m)) {
                $maxSeq = max($maxSeq, (int) $m[1]);
            }
        }

        return sprintf('BATCH-AWAL-%02d', $maxSeq + 1);
    }

    private function findOrCreateCustomer(string $name, ?string $phone = null): Customer
    {
        $existing = Customer::whereRaw('LOWER(customer_name) = ?', [mb_strtolower($name)])->first();
        if ($existing) {
            return $existing;
        }
        $nextSeq = ((int) Customer::max('id')) + 1;
        $code = sprintf('CUST-%03d', $nextSeq);
        while (Customer::where('customer_code', $code)->exists()) {
            $nextSeq++;
            $code = sprintf('CUST-%03d', $nextSeq);
        }

        return Customer::create([
            'customer_code' => $code,
            'customer_name' => $name,
            'phone' => $phone,
            'is_active' => true,
            'branch_id' => 3,
        ]);
    }
}
