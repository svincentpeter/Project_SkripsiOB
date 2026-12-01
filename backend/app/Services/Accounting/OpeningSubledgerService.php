<?php

namespace App\Services\Accounting;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\OpeningReceivablePayment;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\Sale;
use App\Models\SaleBatchAllocation;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\FifoCostingService;
use App\Services\Inventory\InventoryValueJournal;
use App\Services\JournalDraft;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Pencatatan & pembatalan (void) saldo awal buku pembantu sesuai SAK EMKM:
 * 1. Saldo Awal Persediaan (1-104) → batch FIFO + jurnal Dr 1-104 / Cr 3-101 (+ daftar & void)
 * 2. Saldo Awal Piutang (1-103) → buku pembantu piutang + jurnal Dr 1-103 / Cr 3-101 (+ pelunasan & void)
 * 3. Saldo Awal Utang (2-101) → buku pembantu hutang supplier (purchases TEMPO) + jurnal Dr 3-101 / Cr 2-101 (+ batch & void)
 */
class OpeningSubledgerService
{
    public const INVENTORY_PREFIX = 'SA-INV';
    public const RECEIVABLE_PREFIX = 'SA-PIU';
    public const PAYABLE_PREFIX = 'SA-HUT';

    public const RECEIVABLE_ACCOUNT = '1-103';
    public const INVENTORY_ACCOUNT = '1-104';
    public const PAYABLE_ACCOUNT = '2-101';
    public const CAPITAL_ACCOUNT = '3-101';

    public function __construct(
        private readonly AccountingEngine $engine,
        private readonly FifoCostingService $fifo,
    ) {
    }

    /**
     * Daftar dokumen saldo awal persediaan (batch SA-INV-...) beserta status void-nya.
     *
     * @return list<array<string, mixed>>
     */
    public function listInventoryOpenings(): array
    {
        $journals = JournalEntry::with('reversal')
            ->where('status', 'POSTED')
            ->where('reference_type', 'OPENING_BALANCE')
            ->where('reference_id', 'like', self::INVENTORY_PREFIX.'-%')
            ->orderByDesc('entry_date')
            ->orderByDesc('id')
            ->get()
            ->keyBy('reference_id');

        $batches = ProductBatch::with(['product'])
            ->withCount('allocations')
            ->whereNotNull('opening_reference')
            ->orderByDesc('purchase_date')
            ->orderByDesc('id')
            ->get()
            ->groupBy('opening_reference');

        $docs = [];
        foreach ($journals as $ref => $journal) {
            $group = $batches->get($ref, collect());
            $isReversed = $journal->reversal !== null;
            $allUntouched = $group->isNotEmpty() && $group->every(
                fn (ProductBatch $b) => (int) $b->remaining_qty === (int) $b->initial_qty && (int) $b->allocations_count === 0
            );

            $docs[] = [
                'reference' => $ref,
                'date' => $journal->entry_date?->toDateString(),
                'journal_entry_number' => $journal->entry_number,
                'description' => $journal->description,
                'total_value' => round((float) $journal->total_debit, 2),
                'item_count' => $group->count(),
                'total_qty' => (int) $group->sum('initial_qty'),
                'remaining_qty' => (int) $group->sum('remaining_qty'),
                'status' => $isReversed ? 'BATAL' : ($allUntouched ? 'AKTIF' : 'TERPAKAI'),
                'is_reversed' => $isReversed,
                'reversed_by' => $journal->reversal?->entry_number,
                'can_void' => ! $isReversed && $allUntouched,
                'items' => $group->map(fn (ProductBatch $b) => [
                    'id' => $b->id,
                    'batch_code' => $b->batch_code,
                    'product_id' => $b->product_id,
                    'product_code' => $b->product?->product_code,
                    'product_name' => $b->product?->product_name ?? "Produk #{$b->product_id}",
                    'product_size' => $b->product?->product_size,
                    'initial_qty' => (int) $b->initial_qty,
                    'remaining_qty' => (int) $b->remaining_qty,
                    'unit_cost' => round((float) $b->batch_cost, 2),
                    'total_value' => round((int) $b->initial_qty * (float) $b->batch_cost, 2),
                ])->values()->all(),
            ];
        }

        return $docs;
    }

    /**
     * Input saldo awal persediaan per produk (FIFO batch + jurnal seimbang Dr 1-104 / Cr 3-101).
     *
     * @param  list<array{product_id: int, quantity: int, unit_cost: float|int|string}>  $items
     * @return array{reference: string, total_value: float, batches: list<array>, journal: JournalEntry, valuation: array}
     */
    public function postInventoryOpening(string $date, array $items, ?string $notes, ?User $user): array
    {
        return DB::transaction(function () use ($date, $items, $notes, $user) {
            PeriodLock::assertOpen($date);

            if (count($items) === 0) {
                throw new PosRuleException('Tambahkan minimal satu produk untuk saldo awal persediaan.');
            }

            // Urutkan & kunci produk berdasar ID naik agar bebas deadlock (mengikuti lock order inventori).
            $productIds = collect($items)->pluck('product_id')->map(fn ($id) => (int) $id)->unique()->sort()->values()->all();
            $products = Product::whereIn('id', $productIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');

            $reference = DocumentNumber::next(JournalEntry::class, 'reference_id', self::INVENTORY_PREFIX, $date);
            $draft = new JournalDraft();
            $createdBatches = [];
            $totalValue = 0.0;

            foreach ($items as $item) {
                $productId = (int) $item['product_id'];
                $qty = (int) $item['quantity'];
                $unitCost = round((float) $item['unit_cost'], 2);

                /** @var Product|null $product */
                $product = $products->get($productId);
                if (! $product) {
                    throw new PosRuleException("Produk #{$productId} tidak ditemukan.");
                }
                if ($qty <= 0 || $unitCost <= 0) {
                    throw new PosRuleException("Qty dan harga perolehan (HPP) untuk {$product->product_name} harus lebih dari 0.");
                }

                $lineValue = round($qty * $unitCost, 2);
                $totalValue = round($totalValue + $lineValue, 2);

                $batch = $this->fifo->addBatch(
                    $product->id,
                    $qty,
                    $unitCost,
                    'Saldo Awal Persediaan',
                    $date,
                    3,
                    'OPENING_BALANCE',
                    "Saldo awal persediaan {$reference}".($notes ? " — {$notes}" : '')
                );
                $batch->update(['opening_reference' => $reference]);

                $draft->debit(
                    self::INVENTORY_ACCOUNT,
                    $lineValue,
                    "Saldo awal {$qty} pcs {$product->product_name} @ Rp ".number_format($unitCost, 0, ',', '.')." ({$batch->batch_code})"
                );

                $createdBatches[] = [
                    'id' => $batch->id,
                    'batch_code' => $batch->batch_code,
                    'product_id' => $product->id,
                    'product_name' => $product->product_name,
                    'quantity' => $qty,
                    'unit_cost' => $unitCost,
                    'total_value' => $lineValue,
                ];
            }

            $draft->credit(
                self::CAPITAL_ACCOUNT,
                $totalValue,
                "Modal awal pemilik — saldo awal persediaan ({$reference})"
            );

            $desc = "Saldo awal persediaan ({$reference}, ".count($createdBatches).' item)'
                .($notes ? ": {$notes}" : '');
            $journal = $draft->post($this->engine, 'OPENING_BALANCE', $reference, $desc, $date);

            return [
                'reference' => $reference,
                'total_value' => $totalValue,
                'batches' => $createdBatches,
                'journal' => $journal,
                'valuation' => InventoryValueJournal::summary() + [
                    'opening_posted' => InventoryValueJournal::openingEntry() !== null,
                ],
            ];
        }, 3);
    }

    /**
     * Pembatalan (void) dokumen saldo awal persediaan (SA-INV-...) oleh OWNER bila seluruh batch belum terjual/terpakai.
     *
     * @return array{reference: string, journal: JournalEntry, valuation: array}
     */
    public function voidInventoryOpening(string $reference, string $reason, User $user): array
    {
        return DB::transaction(function () use ($reference, $reason, $user) {
            if (! str_starts_with($reference, self::INVENTORY_PREFIX.'-')) {
                throw new PosRuleException('Hanya dokumen saldo awal persediaan (SA-INV-...) yang dapat dibatalkan di sini.');
            }

            $journal = JournalEntry::with(['items.account', 'reversal'])
                ->where('reference_type', 'OPENING_BALANCE')
                ->where('reference_id', $reference)
                ->lockForUpdate()
                ->first();

            if (! $journal) {
                throw new PosRuleException("Dokumen saldo awal persediaan {$reference} tidak ditemukan.");
            }
            if ($journal->reversal !== null) {
                throw new PosRuleException("Dokumen {$reference} sudah pernah dibatalkan ({$journal->reversal->entry_number}).");
            }

            $entryDate = $journal->entry_date->toDateString();
            PeriodLock::assertOpen($entryDate);

            // Kunci produk terurut ID naik dulu (lock order inventori) baru batch.
            $batchIds = ProductBatch::where('opening_reference', $reference)->pluck('id')->all();
            if ($batchIds === []) {
                throw new PosRuleException("Batch FIFO untuk {$reference} tidak ditemukan atau bukan dokumen saldo awal terstruktur.");
            }

            $productIds = ProductBatch::whereIn('id', $batchIds)->pluck('product_id')->unique()->sort()->values()->all();
            $products = Product::withTrashed()->whereIn('id', $productIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            $batches = ProductBatch::whereIn('id', $batchIds)->orderBy('id')->lockForUpdate()->get();

            $hasAllocations = SaleBatchAllocation::whereIn('product_batch_id', $batchIds)->exists();
            if ($hasAllocations) {
                throw new PosRuleException("Sebagian stok dari {$reference} sudah terjual di POS; tidak dapat dibatalkan.");
            }

            foreach ($batches as $batch) {
                if ((int) $batch->remaining_qty !== (int) $batch->initial_qty) {
                    throw new PosRuleException("Batch {$batch->batch_code} sudah mengalami pengurangan stok; tidak dapat dibatalkan.");
                }
            }

            foreach ($batches as $batch) {
                /** @var Product $product */
                $product = $products->get($batch->product_id);
                $qty = (int) $batch->initial_qty;
                $batch->update(['remaining_qty' => 0]);

                $newQty = max(0, (int) $product->product_quantity - $qty);
                $product->update(['product_quantity' => $newQty]);

                StockMovement::create([
                    'product_id' => $product->id,
                    'movement_type' => 'KELUAR',
                    'quantity' => $qty,
                    'balance_after' => $newQty,
                    'reference_type' => 'OPENING_REVERSAL',
                    'reference_id' => $reference,
                    'description' => "Pembatalan saldo awal persediaan {$reference}: {$reason}",
                    'operator_name' => $user->name,
                    'branch_id' => $batch->branch_id ?? 3,
                ]);
            }

            $draft = new JournalDraft();
            foreach ($journal->items as $item) {
                $code = $item->account->account_code;
                if ((float) $item->debit > 0) {
                    $draft->credit($code, (float) $item->debit, "Pembatalan saldo awal persediaan {$reference}: {$reason}");
                }
                if ((float) $item->credit > 0) {
                    $draft->debit($code, (float) $item->credit, "Pembatalan saldo awal persediaan {$reference}: {$reason}");
                }
            }

            $reversal = $draft->post(
                $this->engine,
                OpeningBalanceService::REVERSAL_TYPE,
                $reference,
                "Pembatalan saldo awal persediaan {$reference} oleh {$user->name}: {$reason}",
                $entryDate,
                $journal->id
            );

            return [
                'reference' => $reference,
                'journal' => $reversal,
                'valuation' => InventoryValueJournal::summary() + [
                    'opening_posted' => InventoryValueJournal::openingEntry() !== null,
                ],
            ];
        }, 3);
    }

    /**
     * @return Collection<int, OpeningReceivable>
     */
    public function listReceivables(): Collection
    {
        return OpeningReceivable::with('payments')
            ->orderByDesc('receivable_date')
            ->orderByDesc('id')
            ->get();
    }

    /**
     * Input saldo awal piutang pelanggan (Buku Pembantu Piutang + Dr 1-103 / Cr 3-101).
     *
     * @return array{receivable: OpeningReceivable, journal: JournalEntry}
     */
    public function createReceivableOpening(array $data, ?User $user): array
    {
        return DB::transaction(function () use ($data, $user) {
            $date = Carbon::parse($data['receivable_date'])->toDateString();
            PeriodLock::assertOpen($date);

            $amount = round((float) $data['amount'], 2);
            if ($amount <= 0) {
                throw new PosRuleException('Nominal saldo awal piutang harus lebih dari 0.');
            }

            $dueDate = ! empty($data['due_date']) ? Carbon::parse($data['due_date'])->toDateString() : null;
            if ($dueDate !== null && $dueDate < $date) {
                throw new PosRuleException('Tanggal jatuh tempo piutang tidak boleh sebelum tanggal saldo awal.');
            }

            // Pastikan akun 1-103 aktif di COA.
            Account::where('account_code', self::RECEIVABLE_ACCOUNT)->update(['is_active' => true]);

            $number = DocumentNumber::next(OpeningReceivable::class, 'receivable_number', self::RECEIVABLE_PREFIX, $date);
            $customerName = trim((string) $data['customer_name']);
            $invoiceNo = ! empty($data['invoice_number']) ? trim((string) $data['invoice_number']) : null;
            $notes = ! empty($data['notes']) ? trim((string) $data['notes']) : null;

            $invLabel = $invoiceNo ? " (Ref: {$invoiceNo})" : '';
            $journal = (new JournalDraft())
                ->debit(self::RECEIVABLE_ACCOUNT, $amount, "Saldo awal piutang {$customerName}{$invLabel}")
                ->credit(self::CAPITAL_ACCOUNT, $amount, "Modal awal pemilik — saldo awal piutang {$customerName}")
                ->post(
                    $this->engine,
                    'RECEIVABLE_OPENING',
                    $number,
                    "Saldo awal piutang {$customerName}{$invLabel}".($notes ? " — {$notes}" : ''),
                    $date
                );

            $receivable = OpeningReceivable::create([
                'receivable_number' => $number,
                'customer_name' => $customerName,
                'customer_phone' => ! empty($data['customer_phone']) ? trim((string) $data['customer_phone']) : null,
                'invoice_number' => $invoiceNo,
                'receivable_date' => $date,
                'due_date' => $dueDate,
                'total_amount' => $amount,
                'paid_amount' => 0,
                'status' => 'BELUM_LUNAS',
                'journal_entry_number' => $journal->entry_number,
                'notes' => $notes,
                'operator_name' => $user?->name,
            ]);

            return [
                'receivable' => $receivable->load('payments'),
                'journal' => $journal,
            ];
        }, 3);
    }

    /**
     * Pembatalan (void) saldo awal piutang oleh OWNER selama belum pernah menerima pelunasan.
     *
     * @return array{receivable: OpeningReceivable, journal: JournalEntry}
     */
    public function voidReceivableOpening(int $receivableId, string $reason, User $user): array
    {
        return DB::transaction(function () use ($receivableId, $reason, $user) {
            $receivable = OpeningReceivable::lockForUpdate()->findOrFail($receivableId);
            if ($receivable->sale_id !== null) {
                throw new PosRuleException("Piutang {$receivable->receivable_number} berasal dari nota POS {$receivable->invoice_number}. Batalkan melalui Void Nota di Riwayat Struk.");
            }
            if ($receivable->status === 'BATAL') {
                throw new PosRuleException("Piutang {$receivable->receivable_number} sudah dibatalkan.");
            }
            if ((float) $receivable->paid_amount > 0 || $receivable->payments()->exists()) {
                throw new PosRuleException("Piutang {$receivable->receivable_number} sudah memiliki pelunasan dan tidak dapat dibatalkan.");
            }
            if ($receivable->journal_entry_number === null) {
                throw new PosRuleException("Piutang {$receivable->receivable_number} belum disinkronkan ke COA. Hapus langsung dari tab Workspace Saldo Awal.");
            }
            $linked = JournalEntry::where('entry_number', $receivable->journal_entry_number)->lockForUpdate()->first();
            if ($linked !== null && $linked->reference_type === OpeningDirectSyncService::REFERENCE_TYPE) {
                throw new PosRuleException("Piutang {$receivable->receivable_number} terhubung ke Jurnal Sinkron Workspace ({$linked->entry_number}). Hapus barisnya di tab Workspace Saldo Awal lalu klik Sinkron ke COA.");
            }

            $date = $receivable->receivable_date->toDateString();
            PeriodLock::assertOpen($date);

            $orig = JournalEntry::with('reversal')
                ->where('reference_type', 'RECEIVABLE_OPENING')
                ->where('reference_id', $receivable->receivable_number)
                ->lockForUpdate()
                ->first();
            if ($orig && $orig->reversal !== null) {
                throw new PosRuleException("Jurnal piutang {$receivable->receivable_number} sudah dibatalkan.");
            }

            $amount = round((float) $receivable->total_amount, 2);
            $journal = (new JournalDraft())
                ->debit(self::CAPITAL_ACCOUNT, $amount, "Pembatalan saldo awal piutang {$receivable->customer_name} ({$receivable->receivable_number}): {$reason}")
                ->credit(self::RECEIVABLE_ACCOUNT, $amount, "Pembatalan saldo awal piutang {$receivable->receivable_number}")
                ->post(
                    $this->engine,
                    OpeningBalanceService::REVERSAL_TYPE,
                    $receivable->receivable_number,
                    "Pembatalan saldo awal piutang {$receivable->customer_name} oleh {$user->name}: {$reason}",
                    $date,
                    $orig?->id
                );

            $receivable->update([
                'status' => 'BATAL',
                'void_reason' => $reason,
                'voided_by' => $user->name,
                'voided_at' => now(),
            ]);

            return [
                'receivable' => $receivable->fresh('payments'),
                'journal' => $journal,
            ];
        }, 3);
    }

    /**
     * Penerimaan pelunasan piutang saldo awal (Dr 1-101/1-102 / Cr 1-103).
     * Bila masuk ke Kas Laci (1-101), mewajibkan shift kasir terbuka agar laci selalu cocok.
     *
     * @return array{receivable: OpeningReceivable, payment: OpeningReceivablePayment, journal: JournalEntry}
     */
    public function payReceivable(int $receivableId, array $data, ?User $user): array
    {
        return DB::transaction(function () use ($receivableId, $data, $user) {
            $accountCode = (string) $data['account_code'];
            if (! in_array($accountCode, ['1-101', '1-102'], true)) {
                throw new PosRuleException('Akun penerimaan pelunasan piutang harus Kas Laci (1-101) atau Bank BCA (1-102).');
            }

            // Kunci shift kasir (S 1-101 -> S shift) lebih dulu sebelum baris domain untuk menjaga lock order bebas deadlock.
            if ($accountCode === CashSessionService::CASH) {
                CashSessionService::requireOpen();
            }

            $receivable = OpeningReceivable::lockForUpdate()->findOrFail($receivableId);
            if ($receivable->status === 'BATAL') {
                throw new PosRuleException("Piutang {$receivable->receivable_number} sudah dibatalkan.");
            }
            if ($receivable->status === 'LUNAS') {
                throw new PosRuleException("Piutang {$receivable->receivable_number} sudah lunas.");
            }
            if ($receivable->journal_entry_number === null) {
                throw new PosRuleException("Piutang {$receivable->receivable_number} belum disinkronkan ke COA. Klik Sinkron ke COA terlebih dahulu sebelum mencatat pelunasan.");
            }

            $amount = round((float) $data['amount'], 2);
            $remaining = $receivable->remaining();
            if ($amount <= 0) {
                throw new PosRuleException('Nominal pelunasan harus lebih dari 0.');
            }
            if ($amount > $remaining + 0.001) {
                throw new PosRuleException('Pembayaran melebihi sisa piutang (Rp '.number_format($remaining, 0, ',', '.').').');
            }

            $date = Carbon::parse($data['payment_date'] ?? now())->toDateString();
            PeriodLock::assertOpen($date);
            $recDate = $receivable->receivable_date->toDateString();
            if ($date < $recDate) {
                throw new PosRuleException("Tanggal pelunasan {$date} sebelum tanggal piutang {$recDate}.");
            }

            $notes = ! empty($data['notes']) ? trim((string) $data['notes']) : null;
            $journal = (new JournalDraft())
                ->debit($accountCode, $amount, "Penerimaan pelunasan piutang {$receivable->customer_name} ({$receivable->receivable_number})")
                ->credit(self::RECEIVABLE_ACCOUNT, $amount, "Pelunasan piutang {$receivable->receivable_number}")
                ->post(
                    $this->engine,
                    'RECEIVABLE_PAYMENT',
                    $receivable->receivable_number,
                    "Pelunasan piutang {$receivable->customer_name}".($notes ? " ({$notes})" : ''),
                    $date
                );

            $payment = OpeningReceivablePayment::create([
                'opening_receivable_id' => $receivable->id,
                'payment_date' => $date,
                'amount' => $amount,
                'account_code' => $accountCode,
                'notes' => $notes,
                'operator_name' => $user?->name,
                'journal_entry_number' => $journal->entry_number,
            ]);

            $paid = round((float) $receivable->paid_amount + $amount, 2);
            $isFullyPaid = $paid >= (float) $receivable->total_amount - 0.001;
            $receivable->update([
                'paid_amount' => $paid,
                'status' => $isFullyPaid ? 'LUNAS' : 'SEBAGIAN',
            ]);

            // Bila piutang berasal dari nota POS (BON / DP), sinkronkan status & total dibayar pada nota penjualan.
            if ($receivable->sale_id !== null) {
                $sale = Sale::lockForUpdate()->find($receivable->sale_id);
                if ($sale && $sale->status !== 'VOID') {
                    $newSalePaid = round(min((float) $sale->total_amount, (float) $sale->paid_amount + $amount), 2);
                    $sale->update([
                        'paid_amount' => $newSalePaid,
                        'status' => $isFullyPaid ? 'LUNAS' : $sale->status,
                    ]);
                }
            }

            return [
                'receivable' => $receivable->fresh('payments'),
                'payment' => $payment,
                'journal' => $journal,
            ];
        }, 3);
    }

    /**
     * Daftar faktur saldo awal utang supplier.
     *
     * @return Collection<int, Purchase>
     */
    public function listOpeningPayables(): Collection
    {
        return Purchase::with('payments')
            ->where('purchase_number', 'like', self::PAYABLE_PREFIX.'-%')
            ->orderByDesc('purchase_date')
            ->orderByDesc('id')
            ->get();
    }

    /**
     * Input saldo awal utang supplier (masuk ke Buku Pembantu Hutang `purchases` TEMPO + Dr 3-101 / Cr 2-101).
     * Pelunasan selanjutnya otomatis memakai PayableService (Dr 2-101 / Cr Kas, Bank, atau Modal Owner).
     *
     * @return array{purchase: Purchase, journal: JournalEntry}
     */
    public function createPayableOpening(array $data, ?User $user): array
    {
        return DB::transaction(function () use ($data, $user) {
            $date = Carbon::parse($data['payable_date'])->toDateString();
            PeriodLock::assertOpen($date);

            $amount = round((float) $data['amount'], 2);
            if ($amount <= 0) {
                throw new PosRuleException('Nominal saldo awal utang harus lebih dari 0.');
            }

            $supplier = ! empty($data['supplier_id']) ? Supplier::findOrFail($data['supplier_id']) : null;
            $supplierName = $supplier?->supplier_name ?? trim((string) ($data['supplier_name'] ?? ''));
            if ($supplierName === '') {
                throw new PosRuleException('Pilih supplier atau isi nama supplier untuk saldo awal utang.');
            }

            $dueDate = ! empty($data['due_date'])
                ? Carbon::parse($data['due_date'])->toDateString()
                : Carbon::parse($date)->addDays($supplier?->payment_terms_days ?: 30)->toDateString();
            if ($dueDate < $date) {
                throw new PosRuleException('Tanggal jatuh tempo utang tidak boleh sebelum tanggal saldo awal.');
            }

            $purchaseNumber = DocumentNumber::next(Purchase::class, 'purchase_number', self::PAYABLE_PREFIX, $date);
            $supplierInvoice = ! empty($data['supplier_invoice']) ? trim((string) $data['supplier_invoice']) : null;
            $notes = ! empty($data['notes']) ? trim((string) $data['notes']) : null;
            $invLabel = $supplierInvoice ? " (Faktur: {$supplierInvoice})" : '';

            $journal = (new JournalDraft())
                ->debit(self::CAPITAL_ACCOUNT, $amount, "Penyesuaian modal awal — saldo awal hutang {$supplierName}")
                ->credit(self::PAYABLE_ACCOUNT, $amount, "Saldo awal hutang dagang {$supplierName}{$invLabel}")
                ->post(
                    $this->engine,
                    'PAYABLE_OPENING',
                    $purchaseNumber,
                    "Saldo awal hutang supplier {$supplierName}{$invLabel}".($notes ? " — {$notes}" : ''),
                    $date
                );

            $purchase = Purchase::create([
                'purchase_number' => $purchaseNumber,
                'supplier_id' => $supplier?->id,
                'supplier_name' => $supplierName,
                'supplier_invoice' => $supplierInvoice,
                'purchase_date' => $date,
                'payment_method' => 'TEMPO',
                'due_date' => $dueDate,
                'total_amount' => $amount,
                'dpp_amount' => 0,
                'ppn_amount' => 0,
                'paid_amount' => 0,
                'returned_amount' => 0,
                'status' => 'BELUM_LUNAS',
                'journal_entry_number' => $journal->entry_number,
                'notes' => $notes ? "[Saldo Awal Utang] {$notes}" : '[Saldo Awal Utang]',
                'operator_name' => $user?->name,
            ]);

            return [
                'purchase' => $purchase->fresh('batches.product'),
                'journal' => $journal,
            ];
        }, 3);
    }

    /**
     * Pembatalan (void) saldo awal utang supplier (SA-HUT-...) oleh OWNER selama belum dibayar.
     *
     * @return array{purchase: Purchase, journal: JournalEntry}
     */
    public function voidPayableOpening(int $purchaseId, string $reason, User $user): array
    {
        return DB::transaction(function () use ($purchaseId, $reason, $user) {
            $purchase = Purchase::lockForUpdate()->findOrFail($purchaseId);
            if (! str_starts_with((string) $purchase->purchase_number, self::PAYABLE_PREFIX.'-')) {
                throw new PosRuleException("Faktur {$purchase->purchase_number} bukan saldo awal utang. Batalkan penerimaan barang lewat menu Retur / Batal Penerimaan.");
            }
            if ($purchase->status === 'BATAL') {
                throw new PosRuleException("Saldo awal utang {$purchase->purchase_number} sudah dibatalkan.");
            }
            if ((float) $purchase->paid_amount > 0 || $purchase->payments()->exists()) {
                throw new PosRuleException("Saldo awal utang {$purchase->purchase_number} sudah memiliki pembayaran dan tidak dapat dibatalkan.");
            }
            if ($purchase->journal_entry_number === null) {
                throw new PosRuleException("Saldo awal utang {$purchase->purchase_number} belum disinkronkan ke COA. Hapus langsung dari tab Workspace Saldo Awal.");
            }
            $linked = JournalEntry::where('entry_number', $purchase->journal_entry_number)->lockForUpdate()->first();
            if ($linked !== null && $linked->reference_type === OpeningDirectSyncService::REFERENCE_TYPE) {
                throw new PosRuleException("Saldo awal utang {$purchase->purchase_number} terhubung ke Jurnal Sinkron Workspace ({$linked->entry_number}). Hapus barisnya di tab Workspace Saldo Awal lalu klik Sinkron ke COA.");
            }

            $date = $purchase->purchase_date->toDateString();
            PeriodLock::assertOpen($date);

            $orig = JournalEntry::with('reversal')
                ->where('reference_type', 'PAYABLE_OPENING')
                ->where('reference_id', $purchase->purchase_number)
                ->lockForUpdate()
                ->first();
            if ($orig && $orig->reversal !== null) {
                throw new PosRuleException("Jurnal utang awal {$purchase->purchase_number} sudah dibatalkan.");
            }

            $amount = round((float) $purchase->total_amount, 2);
            $journal = (new JournalDraft())
                ->debit(self::PAYABLE_ACCOUNT, $amount, "Pembatalan saldo awal hutang {$purchase->supplier_name} ({$purchase->purchase_number}): {$reason}")
                ->credit(self::CAPITAL_ACCOUNT, $amount, "Pembatalan penyesuaian modal awal — {$purchase->purchase_number}")
                ->post(
                    $this->engine,
                    OpeningBalanceService::REVERSAL_TYPE,
                    $purchase->purchase_number,
                    "Pembatalan saldo awal utang {$purchase->supplier_name} oleh {$user->name}: {$reason}",
                    $date,
                    $orig?->id
                );

            $purchase->update([
                'status' => 'BATAL',
                'notes' => trim(($purchase->notes ? $purchase->notes.' | ' : '')."[BATAL oleh {$user->name}: {$reason}]"),
            ]);

            return [
                'purchase' => $purchase->fresh('batches.product'),
                'journal' => $journal,
            ];
        }, 3);
    }
}
