<?php

namespace App\Services\Accounting;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\Customer;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Purchase;
use App\Models\SaleBatchAllocation;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\User;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\JournalDraft;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Alur Saldo Awal 3 Tab Multi-Row + Tombol "Sinkron ke COA" Idempotent:
 * - Tab A (Persediaan FIFO): langsung simpan ke `product_batches` (`source_name = 'saldo_awal'`) + tambah `products.product_quantity`.
 * - Tab B (Piutang Awal): langsung simpan ke `opening_receivables` per pelanggan (langsung muncul di Buku Pembantu Piutang).
 * - Tab C (Utang Awal): langsung simpan ke `purchases` (`SA-HUT-...`) per supplier (langsung muncul di Buku Pembantu Utang).
 * - Tombol "Sinkron ke COA": menjalankan SUM otomatis atas data tersimpan pada Tab A, B, C lalu membuat atau
 *   memperbarui (update/replace, anti-duplikasi) 1 jurnal pembuka (`reference_type = 'SALDO_AWAL'`,
 *   `reference_id = 'SALDO-AWAL-COA'`, `description = 'Saldo Awal Periode'`).
 */
class OpeningDirectSyncService
{
    public const SOURCE_MARKER = 'saldo_awal';

    public const REFERENCE_TYPE = 'SALDO_AWAL';

    public const REFERENCE_ID = 'SALDO-AWAL-COA';

    public function __construct(private readonly AccountingEngine $engine)
    {
    }

    /**
     * Mengembalikan seluruh data saldo awal tersimpan (Tab A, B, C), total SUM,
     * pratinjau 1 Jurnal Pembuka, dan status jurnal sinkron yang sudah ada.
     */
    public function workspace(): array
    {
        $syncJournal = $this->findSyncJournal();
        $syncEntryNo = $syncJournal?->entry_number;

        // Tab A: seluruh batch saldo awal (`source_name = 'saldo_awal'`)
        $batches = ProductBatch::with('product')
            ->withCount('allocations')
            ->where('source_name', self::SOURCE_MARKER)
            ->orderBy('purchase_date')
            ->orderBy('id')
            ->get();

        // Tab B: seluruh piutang saldo awal (bukan piutang transaksi POS BON/DP) yang dikelola lewat alur Sinkron ke COA
        $receivables = OpeningReceivable::with('customer')
            ->whereNull('sale_id')
            ->where('status', '!=', 'BATAL')
            ->where(function ($q) use ($syncEntryNo) {
                $q->whereNull('journal_entry_number');
                if ($syncEntryNo !== null) {
                    $q->orWhere('journal_entry_number', $syncEntryNo);
                }
            })
            ->orderBy('receivable_date')
            ->orderBy('id')
            ->get();

        // Tab C: seluruh utang saldo awal yang dikelola lewat alur Sinkron ke COA
        $payables = Purchase::where('purchase_number', 'like', OpeningSubledgerService::PAYABLE_PREFIX.'-%')
            ->where('status', '!=', 'BATAL')
            ->where(function ($q) use ($syncEntryNo) {
                $q->whereNull('journal_entry_number');
                if ($syncEntryNo !== null) {
                    $q->orWhere('journal_entry_number', $syncEntryNo);
                }
            })
            ->orderBy('purchase_date')
            ->orderBy('id')
            ->get();

        $invQty = (int) $batches->sum('initial_qty');
        $invTotal = round((float) $batches->sum(fn (ProductBatch $b) => (int) $b->initial_qty * (float) $b->batch_cost), 2);
        $recTotal = round((float) $receivables->sum('total_amount'), 2);
        $payTotal = round((float) $payables->sum('total_amount'), 2);

        $preview = $this->buildPreview($invTotal, $recTotal, $payTotal, $batches->count(), $invQty, $receivables->count(), $payables->count());

        $needsSync = $preview['has_data'] && (
            $syncJournal === null
            || $receivables->contains(fn (OpeningReceivable $r) => $r->journal_entry_number === null)
            || $payables->contains(fn (Purchase $p) => $p->journal_entry_number === null)
            || abs((float) $syncJournal->total_debit - $preview['total_debit']) >= 0.005
            || ! $this->journalMatchesPreview($syncJournal, $preview['lines'])
        );

        return [
            'inventory_batches' => $batches->map(fn (ProductBatch $b) => [
                'id' => $b->id,
                'product_id' => $b->product_id,
                'product_code' => $b->product?->product_code,
                'product_name' => $b->product?->product_name ?? "Produk #{$b->product_id}",
                'product_size' => $b->product?->product_size,
                'batch_code' => $b->batch_code,
                'purchase_date' => $b->purchase_date?->toDateString(),
                'initial_qty' => (int) $b->initial_qty,
                'remaining_qty' => (int) $b->remaining_qty,
                'batch_cost' => round((float) $b->batch_cost, 2),
                'subtotal' => round((int) $b->initial_qty * (float) $b->batch_cost, 2),
                'can_delete' => (int) $b->remaining_qty === (int) $b->initial_qty && (int) $b->allocations_count === 0,
            ])->values()->all(),
            'receivables' => $receivables->map(fn (OpeningReceivable $r) => [
                'id' => $r->id,
                'receivable_number' => $r->receivable_number,
                'customer_id' => $r->customer_id,
                'customer_name' => $r->customer_name,
                'invoice_number' => $r->invoice_number,
                'receivable_date' => $r->receivable_date?->toDateString(),
                'due_date' => $r->due_date?->toDateString(),
                'total_amount' => round((float) $r->total_amount, 2),
                'paid_amount' => round((float) $r->paid_amount, 2),
                'remaining_amount' => $r->remaining(),
                'status' => $r->status,
                'is_synced' => $r->journal_entry_number !== null,
                'can_delete' => (float) $r->paid_amount <= 0,
            ])->values()->all(),
            'payables' => $payables->map(fn (Purchase $p) => [
                'id' => $p->id,
                'purchase_number' => $p->purchase_number,
                'supplier_id' => $p->supplier_id,
                'supplier_name' => $p->supplier_name,
                'supplier_invoice' => $p->supplier_invoice,
                'purchase_date' => $p->purchase_date?->toDateString(),
                'due_date' => $p->due_date?->toDateString(),
                'total_amount' => round((float) $p->total_amount, 2),
                'paid_amount' => round((float) $p->paid_amount, 2),
                'remaining_amount' => $p->remaining(),
                'status' => $p->status,
                'is_synced' => $p->journal_entry_number !== null,
                'can_delete' => (float) $p->paid_amount <= 0,
            ])->values()->all(),
            'totals' => [
                'inventory_qty' => $invQty,
                'inventory_value' => $invTotal,
                'receivables_value' => $recTotal,
                'payables_value' => $payTotal,
                'balancing_capital' => $preview['balancing_capital'],
            ],
            'preview_journal' => $preview,
            'synced_journal' => $syncJournal ? $syncJournal->load('items.account')->toApiArray() : null,
            'needs_sync' => $needsSync,
        ];
    }

    /**
     * Tab A: Simpan multi-row Saldo Awal Persediaan langsung ke `product_batches` (`source_name = 'saldo_awal'`)
     * serta memperbarui `products.product_quantity` & `stock_movements`. Belum menjurnal hingga "Sinkron ke COA" diklik.
     *
     * @param  list<array{product_id: int, entry_date: string, quantity: int, unit_cost: float|int|string}>  $items
     */
    public function saveInventoryBatches(array $items, ?User $user): array
    {
        return DB::transaction(function () use ($items, $user) {
            if (count($items) === 0) {
                throw new PosRuleException('Tambahkan minimal 1 baris produk saldo awal persediaan.');
            }

            $productIds = collect($items)->pluck('product_id')->map(fn ($id) => (int) $id)->unique()->sort()->values()->all();
            $products = Product::whereIn('id', $productIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');

            $created = [];
            foreach ($items as $item) {
                $productId = (int) $item['product_id'];
                $qty = (int) $item['quantity'];
                $cost = round((float) $item['unit_cost'], 2);
                $entryDate = Carbon::parse($item['entry_date'])->toDateString();
                PeriodLock::assertOpen($entryDate);

                /** @var Product|null $product */
                $product = $products->get($productId);
                if (! $product) {
                    throw new PosRuleException("Produk #{$productId} tidak ditemukan.");
                }
                if ($qty <= 0 || $cost <= 0) {
                    throw new PosRuleException("Qty dan harga beli (HPP) untuk {$product->product_name} harus lebih dari 0.");
                }

                $batchCode = $this->nextOpeningBatchCode();
                $batch = ProductBatch::create([
                    'product_id' => $product->id,
                    'purchase_id' => null,
                    'opening_reference' => self::REFERENCE_ID,
                    'batch_code' => $batchCode,
                    'source_name' => self::SOURCE_MARKER,
                    'purchase_date' => $entryDate,
                    'batch_cost' => $cost,
                    'initial_qty' => $qty,
                    'remaining_qty' => $qty,
                    'branch_id' => $product->branch_id ?? 3,
                ]);

                $newQty = (int) $product->product_quantity + $qty;
                $product->product_quantity = $newQty;
                $product->stok_awal = (int) $product->stok_awal + $qty;
                if ((float) $product->product_cost <= 0) {
                    $product->product_cost = $cost;
                }
                $product->save();

                StockMovement::create([
                    'product_id' => $product->id,
                    'movement_type' => 'MASUK',
                    'quantity' => $qty,
                    'balance_after' => $newQty,
                    'reference_type' => 'OPENING_BALANCE',
                    'reference_id' => $batchCode,
                    'description' => "Saldo awal persediaan FIFO {$batchCode}",
                    'operator_name' => $user?->name ?? 'System',
                    'branch_id' => $product->branch_id ?? 3,
                ]);

                $created[] = [
                    'id' => $batch->id,
                    'batch_code' => $batch->batch_code,
                    'product_name' => $product->product_name,
                    'quantity' => $qty,
                    'unit_cost' => $cost,
                    'subtotal' => round($qty * $cost, 2),
                ];
            }

            return $created;
        }, 3);
    }

    /** Hapus batch saldo awal (`source_name = 'saldo_awal'`) yang belum terjual/terpakai. */
    public function deleteInventoryBatch(int $batchId, ?User $user): void
    {
        DB::transaction(function () use ($batchId, $user) {
            // Baca product_id tanpa kunci lalu kunci Product → ProductBatch (ikuti urutan kunci global).
            $productId = ProductBatch::where('source_name', self::SOURCE_MARKER)->findOrFail($batchId)->product_id;
            $product = Product::withTrashed()->lockForUpdate()->findOrFail($productId);
            $batch = ProductBatch::where('source_name', self::SOURCE_MARKER)->lockForUpdate()->findOrFail($batchId);
            if ((int) $batch->product_id !== (int) $product->id) {
                throw new PosRuleException("Batch {$batch->batch_code} tidak sesuai dengan produk yang dikunci.");
            }
            if ($batch->purchase_date !== null) {
                PeriodLock::assertOpen($batch->purchase_date->toDateString());
            }
            if ($syncJournal = $this->findSyncJournal(lock: true)) {
                PeriodLock::assertOpen($syncJournal->entry_date->toDateString());
            }
            $hasAlloc = SaleBatchAllocation::where('product_batch_id', $batch->id)->sharedLock()->exists();
            if ($hasAlloc || (int) $batch->remaining_qty !== (int) $batch->initial_qty) {
                throw new PosRuleException("Batch {$batch->batch_code} sudah terpakai oleh transaksi penjualan dan tidak dapat dihapus.");
            }

            $qty = (int) $batch->initial_qty;
            $newQty = max(0, (int) $product->product_quantity - $qty);
            $product->product_quantity = $newQty;
            $product->stok_awal = max(0, (int) $product->stok_awal - $qty);
            $product->save();

            StockMovement::create([
                'product_id' => $product->id,
                'movement_type' => 'KELUAR',
                'quantity' => $qty,
                'balance_after' => $newQty,
                'reference_type' => 'OPENING_REVERSAL',
                'reference_id' => $batch->batch_code,
                'description' => "Hapus baris saldo awal persediaan {$batch->batch_code}",
                'operator_name' => $user?->name ?? 'System',
                'branch_id' => $product->branch_id ?? 3,
            ]);

            $batch->delete();
        }, 3);
    }

    /**
     * Tab B: Simpan multi-row Saldo Awal Piutang langsung ke `opening_receivables` (Buku Pembantu Piutang).
     * Belum menjurnal hingga "Sinkron ke COA" diklik.
     */
    public function saveReceivables(string $date, array $items, ?User $user): array
    {
        return DB::transaction(function () use ($date, $items, $user) {
            if (count($items) === 0) {
                throw new PosRuleException('Tambahkan minimal 1 baris rincian piutang pelanggan.');
            }
            $recDate = Carbon::parse($date)->toDateString();
            PeriodLock::assertOpen($recDate);
            Account::where('account_code', OpeningSubledgerService::RECEIVABLE_ACCOUNT)->update(['is_active' => true]);

            $created = [];
            foreach ($items as $item) {
                $amount = round((float) $item['amount'], 2);
                if ($amount <= 0) {
                    throw new PosRuleException('Nominal sisa piutang harus lebih dari Rp 0.');
                }
                $customerId = ! empty($item['customer_id']) ? (int) $item['customer_id'] : null;
                $customerName = ! empty($item['customer_name']) ? trim((string) $item['customer_name']) : '';
                $customerPhone = ! empty($item['customer_phone']) ? trim((string) $item['customer_phone']) : null;

                if ($customerId) {
                    $cust = Customer::findOrFail($customerId);
                    $customerName = $cust->customer_name;
                    $customerPhone = $customerPhone ?: $cust->phone;
                } elseif ($customerName !== '') {
                    $cust = $this->findOrCreateCustomer($customerName, $customerPhone);
                    $customerId = $cust->id;
                } else {
                    throw new PosRuleException('Pilih pelanggan dari daftar atau ketik nama pelanggan.');
                }

                $dueDate = ! empty($item['due_date']) ? Carbon::parse($item['due_date'])->toDateString() : null;
                $number = DocumentNumber::next(OpeningReceivable::class, 'receivable_number', OpeningSubledgerService::RECEIVABLE_PREFIX, $recDate);

                $row = OpeningReceivable::create([
                    'receivable_number' => $number,
                    'customer_id' => $customerId,
                    'customer_name' => $customerName,
                    'customer_phone' => $customerPhone,
                    'invoice_number' => ! empty($item['invoice_number']) ? trim((string) $item['invoice_number']) : null,
                    'receivable_date' => $recDate,
                    'due_date' => $dueDate,
                    'total_amount' => $amount,
                    'paid_amount' => 0,
                    'status' => 'BELUM_LUNAS',
                    'journal_entry_number' => null,
                    'notes' => ! empty($item['notes']) ? trim((string) $item['notes']) : 'Saldo awal piutang (menunggu Sinkron ke COA)',
                    'operator_name' => $user?->name,
                ]);
                $created[] = $row->toApiArray();
            }

            return $created;
        }, 3);
    }

    /** Hapus baris saldo awal piutang yang belum pernah menerima pelunasan. */
    public function deleteReceivable(int $id): void
    {
        DB::transaction(function () use ($id) {
            $row = OpeningReceivable::whereNull('sale_id')->lockForUpdate()->findOrFail($id);
            PeriodLock::assertOpen($row->receivable_date->toDateString());
            if ($row->journal_entry_number !== null) {
                $linked = JournalEntry::where('entry_number', $row->journal_entry_number)->lockForUpdate()->first();
                if ($linked === null || $linked->reference_type !== self::REFERENCE_TYPE) {
                    throw new PosRuleException(
                        "Piutang {$row->receivable_number} bukan berasal dari Workspace Saldo Awal (terhubung ke jurnal {$row->journal_entry_number}). Batalkan lewat menu Void Saldo Awal Piutang."
                    );
                }
                PeriodLock::assertOpen($linked->entry_date->toDateString());
            }
            if ((float) $row->paid_amount > 0 || $row->payments()->exists()) {
                throw new PosRuleException("Piutang {$row->receivable_number} sudah memiliki riwayat pelunasan dan tidak dapat dihapus.");
            }
            $row->delete();
        }, 3);
    }

    /**
     * Tab C: Simpan multi-row Saldo Awal Utang langsung ke `purchases` (Buku Pembantu Utang).
     * Belum menjurnal hingga "Sinkron ke COA" diklik.
     */
    public function savePayables(string $date, array $items, ?User $user): array
    {
        return DB::transaction(function () use ($date, $items, $user) {
            if (count($items) === 0) {
                throw new PosRuleException('Tambahkan minimal 1 baris rincian utang supplier.');
            }
            $payDate = Carbon::parse($date)->toDateString();
            PeriodLock::assertOpen($payDate);

            $created = [];
            foreach ($items as $item) {
                $amount = round((float) $item['amount'], 2);
                if ($amount <= 0) {
                    throw new PosRuleException('Nominal sisa utang harus lebih dari Rp 0.');
                }
                $supplierId = ! empty($item['supplier_id']) ? (int) $item['supplier_id'] : null;
                $supplierName = ! empty($item['supplier_name']) ? trim((string) $item['supplier_name']) : '';
                if ($supplierId) {
                    $sup = Supplier::findOrFail($supplierId);
                    $supplierName = $sup->supplier_name;
                }
                if ($supplierName === '') {
                    throw new PosRuleException('Pilih supplier dari daftar atau ketik nama supplier.');
                }

                $dueDate = ! empty($item['due_date'])
                    ? Carbon::parse($item['due_date'])->toDateString()
                    : Carbon::parse($payDate)->addDays(30)->toDateString();
                $number = DocumentNumber::next(Purchase::class, 'purchase_number', OpeningSubledgerService::PAYABLE_PREFIX, $payDate);

                $row = Purchase::create([
                    'purchase_number' => $number,
                    'supplier_id' => $supplierId,
                    'supplier_name' => $supplierName,
                    'supplier_invoice' => ! empty($item['invoice_number']) ? trim((string) $item['invoice_number']) : null,
                    'purchase_date' => $payDate,
                    'payment_method' => 'TEMPO',
                    'due_date' => $dueDate,
                    'total_amount' => $amount,
                    'dpp_amount' => $amount,
                    'ppn_amount' => 0,
                    'paid_amount' => 0,
                    'returned_amount' => 0,
                    'status' => 'BELUM_LUNAS',
                    'journal_entry_number' => null,
                    'notes' => ! empty($item['notes']) ? trim((string) $item['notes']) : 'Saldo awal utang supplier (menunggu Sinkron ke COA)',
                    'operator_name' => $user?->name,
                ]);
                $created[] = $row->toApiArray();
            }

            return $created;
        }, 3);
    }

    /** Hapus baris saldo awal utang yang belum pernah dibayar. */
    public function deletePayable(int $id): void
    {
        DB::transaction(function () use ($id) {
            $row = Purchase::where('purchase_number', 'like', OpeningSubledgerService::PAYABLE_PREFIX.'-%')
                ->lockForUpdate()
                ->findOrFail($id);
            PeriodLock::assertOpen($row->purchase_date->toDateString());
            if ($row->journal_entry_number !== null) {
                $linked = JournalEntry::where('entry_number', $row->journal_entry_number)->lockForUpdate()->first();
                if ($linked === null || $linked->reference_type !== self::REFERENCE_TYPE) {
                    throw new PosRuleException(
                        "Utang {$row->purchase_number} bukan berasal dari Workspace Saldo Awal (terhubung ke jurnal {$row->journal_entry_number}). Batalkan lewat menu Void Saldo Awal Utang."
                    );
                }
                PeriodLock::assertOpen($linked->entry_date->toDateString());
            }
            if ((float) $row->paid_amount > 0 || $row->payments()->exists()) {
                throw new PosRuleException("Utang {$row->purchase_number} sudah memiliki pembayaran dan tidak dapat dihapus.");
            }
            $row->delete();
        }, 3);
    }

    /**
     * Tombol "Sinkron ke COA" (Idempotent / Anti-Duplikasi):
     * Menjalankan query SUM langsung atas `product_batches` (`source_name = 'saldo_awal'`),
     * `opening_receivables`, dan `purchases` (`SA-HUT-%`), lalu membuat atau memperbarui
     * 1 entri Jurnal Umum (`reference_type = 'SALDO_AWAL'`, `description = 'Saldo Awal Periode'`).
     */
    public function syncToCoa(string $syncDate, ?User $user): array
    {
        return DB::transaction(function () use ($syncDate, $user) {
            $date = Carbon::parse($syncDate)->toDateString();
            PeriodLock::assertOpen($date);

            Account::where('account_code', OpeningBalanceService::CAPITAL)->lockForUpdate()->first();
            Account::where('account_code', OpeningSubledgerService::RECEIVABLE_ACCOUNT)->update(['is_active' => true]);

            $existing = $this->findSyncJournal(lock: true);
            $existingNo = $existing?->entry_number;

            if ($existing) {
                PeriodLock::assertOpen($existing->entry_date->toDateString());
            }

            // Query SUM langsung di database
            $invTotal = round((float) DB::table('product_batches')
                ->where('source_name', self::SOURCE_MARKER)
                ->selectRaw('COALESCE(SUM(initial_qty * batch_cost), 0) as total')
                ->value('total'), 2);

            $recQuery = OpeningReceivable::whereNull('sale_id')
                ->where('status', '!=', 'BATAL')
                ->where(function ($q) use ($existingNo) {
                    $q->whereNull('journal_entry_number');
                    if ($existingNo !== null) {
                        $q->orWhere('journal_entry_number', $existingNo);
                    }
                });
            $recTotal = round((float) (clone $recQuery)->sum('total_amount'), 2);

            $payQuery = Purchase::where('purchase_number', 'like', OpeningSubledgerService::PAYABLE_PREFIX.'-%')
                ->where('status', '!=', 'BATAL')
                ->where(function ($q) use ($existingNo) {
                    $q->whereNull('journal_entry_number');
                    if ($existingNo !== null) {
                        $q->orWhere('journal_entry_number', $existingNo);
                    }
                });
            $payTotal = round((float) (clone $payQuery)->sum('total_amount'), 2);

            if ($invTotal <= 0 && $recTotal <= 0 && $payTotal <= 0) {
                if ($existing) {
                    $this->engine->deleteOpeningSyncEntry($existing);

                    return [
                        'action' => 'deleted',
                        'message' => 'Seluruh data saldo awal bernilai Rp 0 sehingga jurnal Saldo Awal sebelumnya telah dibersihkan.',
                        'journal' => null,
                        'totals' => ['inventory' => 0.0, 'receivables' => 0.0, 'payables' => 0.0, 'capital' => 0.0],
                    ];
                }
                throw new PosRuleException('Belum ada data saldo awal yang tersimpan di Tab A (Persediaan), Tab B (Piutang), atau Tab C (Utang). Simpan minimal 1 baris terlebih dahulu sebelum menekan Sinkron ke COA.');
            }

            $lines = [];
            $totalDebit = 0.0;
            $totalCredit = 0.0;

            if ($invTotal > 0) {
                $lines[] = ['code' => '1-104', 'debit' => $invTotal, 'credit' => 0.0, 'note' => 'Rekapitulasi Nilai Batch FIFO Saldo Awal'];
                $totalDebit = round($totalDebit + $invTotal, 2);
            }
            if ($recTotal > 0) {
                $lines[] = ['code' => '1-103', 'debit' => $recTotal, 'credit' => 0.0, 'note' => 'Rekapitulasi Buku Pembantu Piutang Awal'];
                $totalDebit = round($totalDebit + $recTotal, 2);
            }
            if ($payTotal > 0) {
                $lines[] = ['code' => '2-101', 'debit' => 0.0, 'credit' => $payTotal, 'note' => 'Rekapitulasi Buku Pembantu Utang Awal'];
                $totalCredit = round($totalCredit + $payTotal, 2);
            }

            $capital = round($totalDebit - $totalCredit, 2);
            if ($capital > 0) {
                $lines[] = ['code' => '3-101', 'debit' => 0.0, 'credit' => $capital, 'note' => 'Modal Awal / Ekuitas Penyeimbang Saldo Awal'];
                $totalCredit = round($totalCredit + $capital, 2);
            } elseif ($capital < 0) {
                $lines[] = ['code' => '3-101', 'debit' => abs($capital), 'credit' => 0.0, 'note' => 'Modal Awal / Ekuitas Penyeimbang Saldo Awal'];
                $totalDebit = round($totalDebit + abs($capital), 2);
            }

            $draft = new JournalDraft();
            foreach ($lines as $line) {
                if ($line['debit'] > 0) {
                    $draft->debit($line['code'], $line['debit'], $line['note']);
                } else {
                    $draft->credit($line['code'], $line['credit'], $line['note']);
                }
            }

            if ($existing) {
                // Idempotent: perbarui jurnal SALDO_AWAL lewat AccountingEngine (validasi seimbang, period lock & saldo kas)
                $journal = $this->engine->replaceOpeningSyncEntry(
                    $existing,
                    $draft->resolveItems(),
                    $date,
                    'Saldo Awal Periode'
                );
                $action = 'updated';
            } else {
                // Buat 1 entri Jurnal Umum baru lewat AccountingEngine
                $journal = $draft->post(
                    $this->engine,
                    self::REFERENCE_TYPE,
                    self::REFERENCE_ID,
                    'Saldo Awal Periode',
                    $date
                );
                $action = 'created';
            }

            // Tautkan seluruh rincian piutang & utang saldo awal ke nomor jurnal pembuka
            (clone $recQuery)->update(['journal_entry_number' => $journal->entry_number]);
            (clone $payQuery)->update(['journal_entry_number' => $journal->entry_number]);

            $msg = $action === 'updated'
                ? "Jurnal Saldo Awal ({$journal->entry_number}) berhasil diperbarui (anti-duplikasi) dengan Total Rp ".number_format($totalDebit, 0, ',', '.').'.'
                : "Sinkron ke COA berhasil! Jurnal Pembuka {$journal->entry_number} (Saldo Awal Periode) dibukukan sebesar Rp ".number_format($totalDebit, 0, ',', '.').'.';

            return [
                'action' => $action,
                'message' => $msg,
                'journal' => $journal->load('items.account')->toApiArray(),
                'totals' => [
                    'inventory' => $invTotal,
                    'receivables' => $recTotal,
                    'payables' => $payTotal,
                    'capital' => $capital,
                ],
            ];
        }, 3);
    }

    private function findSyncJournal(bool $lock = false): ?JournalEntry
    {
        $q = JournalEntry::where('reference_type', self::REFERENCE_TYPE)
            ->where('reference_id', self::REFERENCE_ID)
            ->orderBy('id');
        if ($lock) {
            $q->lockForUpdate();
        }

        return $q->first();
    }

    private function buildPreview(
        float $invTotal,
        float $recTotal,
        float $payTotal,
        int $batchCount,
        int $invQty,
        int $recCount,
        int $payCount
    ): array {
        $coa = Account::whereIn('account_code', ['1-104', '1-103', '2-101', '3-101'])->get()->keyBy('account_code');
        $lines = [];
        $debit = 0.0;
        $credit = 0.0;

        $add = function (string $code, float $d, float $c, string $note) use (&$lines, &$debit, &$credit, $coa): void {
            $acc = $coa->get($code);
            $lines[] = [
                'account_code' => $code,
                'account_name' => $acc?->account_name ?? $code,
                'account_type' => $acc?->account_type ?? 'ASSET',
                'debit' => round($d, 2),
                'credit' => round($c, 2),
                'note' => $note,
            ];
            $debit = round($debit + $d, 2);
            $credit = round($credit + $c, 2);
        };

        if ($invTotal > 0) {
            $add('1-104', $invTotal, 0.0, "SUM Batch FIFO Saldo Awal ({$batchCount} batch, {$invQty} unit)");
        }
        if ($recTotal > 0) {
            $add('1-103', $recTotal, 0.0, "SUM Buku Pembantu Piutang ({$recCount} faktur)");
        }
        if ($payTotal > 0) {
            $add('2-101', 0.0, $payTotal, "SUM Buku Pembantu Utang ({$payCount} faktur)");
        }

        $capital = round($debit - $credit, 2);
        if (abs($capital) >= 0.005) {
            if ($capital > 0) {
                $add('3-101', 0.0, $capital, 'Selisih otomatis penyeimbang (Modal Awal)');
            } else {
                $add('3-101', abs($capital), 0.0, 'Selisih otomatis penyeimbang (Modal Awal)');
            }
        }

        return [
            'lines' => $lines,
            'total_debit' => $debit,
            'total_credit' => $credit,
            'balancing_capital' => $capital,
            'is_balanced' => abs($debit - $credit) < 0.005,
            'has_data' => $invTotal > 0 || $recTotal > 0 || $payTotal > 0,
        ];
    }

    private function journalMatchesPreview(JournalEntry $journal, array $previewLines): bool
    {
        $journal->loadMissing('items.account');
        if ($journal->items->count() !== count($previewLines)) {
            return false;
        }
        $byCode = [];
        foreach ($journal->items as $it) {
            $byCode[$it->account->account_code] = [round((float) $it->debit, 2), round((float) $it->credit, 2)];
        }
        foreach ($previewLines as $pl) {
            if (! isset($byCode[$pl['account_code']])) {
                return false;
            }
            [$d, $c] = $byCode[$pl['account_code']];
            if (abs($d - $pl['debit']) >= 0.005 || abs($c - $pl['credit']) >= 0.005) {
                return false;
            }
        }

        return true;
    }

    private function nextOpeningBatchCode(): string
    {
        $maxSeq = 0;
        foreach (ProductBatch::where('batch_code', 'like', 'BATCH-AWAL-%')->lockForUpdate()->pluck('batch_code') as $code) {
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
