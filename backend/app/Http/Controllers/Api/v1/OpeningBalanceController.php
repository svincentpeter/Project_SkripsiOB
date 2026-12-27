<?php

namespace App\Http\Controllers\Api\v1;

use App\Http\Controllers\Controller;
use App\Services\Accounting\OpeningBalanceService;
use App\Services\Accounting\OpeningDirectSyncService;
use App\Services\Accounting\OpeningSubledgerService;
use App\Services\Accounting\OpeningSyncService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class OpeningBalanceController extends Controller
{
    public function __construct(
        private readonly OpeningBalanceService $openings,
        private readonly OpeningSubledgerService $subledgers,
        private readonly OpeningSyncService $sync,
        private readonly OpeningDirectSyncService $workspace,
    ) {
    }

    /** Workspace Saldo Awal 3 Tab (Persediaan FIFO, Piutang, Utang) + Pratinjau & Status Sinkron ke COA. */
    public function getWorkspace(): JsonResponse
    {
        return response()->json([
            'success' => true,
            'data' => $this->workspace->workspace(),
        ]);
    }

    /** Tab A: Simpan multi-row Saldo Awal Persediaan langsung ke product_batches (`source_name = 'saldo_awal'`). */
    public function storeWorkspaceInventory(Request $request): JsonResponse
    {
        $data = $request->validate([
            'items' => 'required|array|min:1|max:50',
            'items.*.product_id' => 'required|integer|exists:products,id',
            'items.*.entry_date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'items.*.quantity' => 'required|integer|min:1|max:100000',
            'items.*.unit_cost' => 'required|numeric|gt:0|max:1000000000',
        ]);

        $created = $this->workspace->saveInventoryBatches($data['items'], $request->user());

        return response()->json([
            'success' => true,
            'message' => count($created).' batch Saldo Awal Persediaan (FIFO) berhasil disimpan. Klik "Sinkron ke COA" untuk mem-posting Jurnal Pembuka.',
            'data' => $created,
        ], 201);
    }

    public function deleteWorkspaceInventory(Request $request, int $id): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat menghapus data pada Workspace Saldo Awal.');

        $this->workspace->deleteInventoryBatch($id, $request->user());

        return response()->json([
            'success' => true,
            'message' => 'Batch saldo awal persediaan dihapus. Klik "Sinkron ke COA" untuk memperbarui Jurnal Pembuka.',
        ]);
    }

    /** Tab B: Simpan multi-row Saldo Awal Piutang langsung ke opening_receivables (Buku Pembantu Piutang). */
    public function storeWorkspaceReceivables(Request $request): JsonResponse
    {
        $data = $request->validate([
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'items' => 'required|array|min:1|max:50',
            'items.*.customer_id' => 'nullable|integer|exists:customers,id',
            'items.*.customer_name' => 'required_without:items.*.customer_id|nullable|string|max:150',
            'items.*.customer_phone' => 'nullable|string|max:30',
            'items.*.invoice_number' => 'nullable|string|max:100',
            'items.*.due_date' => 'nullable|date_format:Y-m-d',
            'items.*.amount' => 'required|numeric|gt:0|max:10000000000',
            'items.*.notes' => 'nullable|string|max:255',
        ]);

        $created = $this->workspace->saveReceivables($data['date'], $data['items'], $request->user());

        return response()->json([
            'success' => true,
            'message' => count($created).' rincian Piutang Awal tersimpan di Buku Pembantu Piutang. Klik "Sinkron ke COA" untuk mem-posting Jurnal Pembuka.',
            'data' => $created,
        ], 201);
    }

    public function deleteWorkspaceReceivable(Request $request, int $id): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat menghapus data pada Workspace Saldo Awal.');

        $this->workspace->deleteReceivable($id);

        return response()->json([
            'success' => true,
            'message' => 'Rincian piutang awal dihapus. Klik "Sinkron ke COA" untuk memperbarui Jurnal Pembuka.',
        ]);
    }

    /** Tab C: Simpan multi-row Saldo Awal Utang langsung ke purchases (Buku Pembantu Utang). */
    public function storeWorkspacePayables(Request $request): JsonResponse
    {
        $data = $request->validate([
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'items' => 'required|array|min:1|max:50',
            'items.*.supplier_id' => 'nullable|integer|exists:suppliers,id',
            'items.*.supplier_name' => 'required_without:items.*.supplier_id|nullable|string|max:150',
            'items.*.invoice_number' => 'nullable|string|max:100',
            'items.*.due_date' => 'nullable|date_format:Y-m-d',
            'items.*.amount' => 'required|numeric|gt:0|max:10000000000',
            'items.*.notes' => 'nullable|string|max:255',
        ]);

        $created = $this->workspace->savePayables($data['date'], $data['items'], $request->user());

        return response()->json([
            'success' => true,
            'message' => count($created).' rincian Utang Awal tersimpan di Buku Pembantu Utang. Klik "Sinkron ke COA" untuk mem-posting Jurnal Pembuka.',
            'data' => $created,
        ], 201);
    }

    public function deleteWorkspacePayable(Request $request, int $id): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat menghapus data pada Workspace Saldo Awal.');

        $this->workspace->deletePayable($id);

        return response()->json([
            'success' => true,
            'message' => 'Rincian utang awal dihapus. Klik "Sinkron ke COA" untuk memperbarui Jurnal Pembuka.',
        ]);
    }

    /** Tombol "Sinkron ke COA" Idempotent (Anti-Duplikasi): buat atau update/replace 1 Jurnal Pembuka. */
    public function syncWorkspaceToCoa(Request $request): JsonResponse
    {
        $data = $request->validate([
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
        ], [
            'date.before_or_equal' => 'Tanggal Jurnal Saldo Awal tidak boleh melebihi hari ini.',
        ]);

        $out = $this->workspace->syncToCoa($data['date'], $request->user());

        return response()->json([
            'success' => true,
            'message' => $out['message'],
            'data' => $out,
        ], $out['action'] === 'created' ? 201 : 200);
    }

    /** Daftar rincian draft saldo awal + pratinjau 1 Jurnal Pembuka sebelum "Sinkron ke COA". */
    public function getDrafts(): JsonResponse
    {
        return response()->json([
            'success' => true,
            'data' => $this->sync->getDraftSummary(),
        ]);
    }

    /** Menyimpan satu baris rincian draft saldo awal (INVENTORY / RECEIVABLE / PAYABLE / ACCOUNT). */
    public function storeDraft(Request $request): JsonResponse
    {
        $data = $request->validate([
            'kind' => 'required|string|in:INVENTORY,RECEIVABLE,PAYABLE,ACCOUNT',
            'product_id' => 'required_if:kind,INVENTORY|nullable|integer|exists:products,id',
            'batch_code' => 'nullable|string|max:50',
            'entry_date' => 'required_if:kind,INVENTORY|nullable|date_format:Y-m-d|before_or_equal:today',
            'quantity' => 'required_if:kind,INVENTORY|nullable|integer|min:1|max:100000',
            'unit_cost' => 'required_if:kind,INVENTORY|nullable|numeric|gt:0|max:1000000000',
            'customer_id' => 'nullable|integer|exists:customers,id',
            'customer_name' => 'nullable|string|max:150',
            'customer_phone' => 'nullable|string|max:30',
            'supplier_id' => 'nullable|integer|exists:suppliers,id',
            'supplier_name' => 'nullable|string|max:150',
            'invoice_number' => 'nullable|string|max:100',
            'due_date' => 'nullable|date_format:Y-m-d',
            'account_code' => 'required_if:kind,ACCOUNT|nullable|string|max:20',
            'amount' => 'required_unless:kind,INVENTORY|nullable|numeric|max:10000000000',
            'notes' => 'nullable|string|max:255',
        ]);

        $item = $this->sync->addDraftItem($data, $request->user());

        return response()->json([
            'success' => true,
            'message' => 'Rincian saldo awal disimpan ke daftar siap sinkron.',
            'data' => $item->toApiArray(),
        ], 201);
    }

    /** Menghapus satu baris draft saldo awal sebelum disinkronkan. */
    public function destroyDraft(int $id): JsonResponse
    {
        $this->sync->deleteDraftItem($id);

        return response()->json([
            'success' => true,
            'message' => 'Baris draft saldo awal dihapus.',
        ]);
    }

    /** Tombol "Sinkron ke COA": mem-posting 1 Jurnal Pembuka dari seluruh rincian draft. */
    public function syncToCoa(Request $request): JsonResponse
    {
        $data = $request->validate([
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'notes' => 'nullable|string|max:200',
        ], [
            'date.before_or_equal' => 'Tanggal Jurnal Pembuka tidak boleh melebihi hari ini.',
        ]);

        $out = $this->sync->syncToCoa($data['date'], $data['notes'] ?? null, $request->user());

        return response()->json([
            'success' => true,
            'message' => "Sinkronisasi ke COA berhasil! Jurnal Pembuka {$out['journal']->entry_number} telah dibukukan.",
            'data' => [
                'reference' => $out['reference'],
                'journal' => $out['journal']->toApiArray(),
                'created_batches' => $out['created_batches'],
                'created_receivables' => $out['created_receivables'],
                'created_payables' => $out['created_payables'],
                'valuation' => $out['valuation'],
            ],
        ], 201);
    }

    /** Kompatibilitas lama: mengembalikan jurnal ACCOUNT_OPENING aktif pertama (atau null). */
    public function show(): JsonResponse
    {
        return response()->json(['success' => true, 'data' => $this->openings->current()?->toApiArray()]);
    }

    /** Ringkasan saldo awal lengkap sinkron COA + buku pembantu (persediaan, piutang, utang, aset tetap) + riwayat. */
    public function summary(): JsonResponse
    {
        return response()->json(['success' => true, 'data' => $this->openings->summary()]);
    }

    /** Membukukan saldo awal akun neraca dari COA (mendukung seluruh akun neraca aktif non-subledger). */
    public function store(Request $request): JsonResponse
    {
        $eligibleCodes = OpeningBalanceService::eligibleAccounts()->pluck('account_code')->all();
        $rules = [
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'allow_additional' => 'nullable|boolean',
            'notes' => 'nullable|string|max:200',
            'manual_capital' => 'nullable|numeric',
            'balances' => 'required|min:1|array:'.implode(',', $eligibleCodes),
        ];
        foreach ($eligibleCodes as $code) {
            $rules["balances.{$code}"] = $code === '3-102' ? 'nullable|numeric' : 'nullable|numeric|min:0';
        }
        $data = $request->validate($rules, [
            'balances.array' => 'Saldo awal akun hanya untuk akun neraca aktif non-subledger (bukan Persediaan 1-104, Piutang 1-103, Utang 2-101, Aset Tetap 1-201/1-202, maupun Prive 3-103).',
        ]);

        $journal = $this->openings->post(
            $data['date'],
            $data['balances'],
            (bool) ($data['allow_additional'] ?? false),
            $data['notes'] ?? null,
            isset($data['manual_capital']) ? (float) $data['manual_capital'] : null,
        );

        return response()->json([
            'success' => true,
            'message' => "Saldo awal akun dibukukan ({$journal->entry_number}).",
            'data' => $journal->toApiArray(),
        ], 201);
    }

    /** Pembatalan (void) jurnal saldo awal akun oleh OWNER via jurnal pembalik. */
    public function voidAccount(Request $request, string $entryNumber): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat membatalkan saldo awal.');
        $data = $request->validate([
            'reason' => 'required|string|min:5|max:255',
        ], [
            'reason.min' => 'Alasan pembatalan minimal 5 karakter.',
        ]);

        $reversal = $this->openings->voidAccountOpening($entryNumber, trim($data['reason']), $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal akun {$entryNumber} dibatalkan ({$reversal->entry_number}).",
            'data' => $reversal->toApiArray(),
        ], 201);
    }

    /** Daftar dokumen saldo awal persediaan (SA-INV-...) beserta rincian batch FIFO. */
    public function listInventory(): JsonResponse
    {
        return response()->json([
            'success' => true,
            'data' => $this->subledgers->listInventoryOpenings(),
        ]);
    }

    /** Input saldo awal persediaan per produk (FIFO batch + jurnal Dr 1-104 / Cr 3-101). */
    public function storeInventory(Request $request): JsonResponse
    {
        $data = $request->validate([
            'date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'notes' => 'nullable|string|max:200',
            'items' => 'required|array|min:1|max:50',
            'items.*.product_id' => 'required|integer|exists:products,id',
            'items.*.quantity' => 'required|integer|min:1|max:100000',
            'items.*.unit_cost' => 'required|numeric|gt:0|max:1000000000',
        ], [
            'date.before_or_equal' => 'Tanggal saldo awal tidak boleh melebihi hari ini.',
            'items.*.unit_cost.gt' => 'Harga perolehan (HPP) per unit harus lebih dari Rp 0.',
        ]);

        $out = $this->subledgers->postInventoryOpening($data['date'], $data['items'], $data['notes'] ?? null, $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal persediaan {$out['reference']} dibukukan ({$out['journal']->entry_number}).",
            'data' => [
                'reference' => $out['reference'],
                'total_value' => $out['total_value'],
                'batches' => $out['batches'],
                'journal' => $out['journal']->toApiArray(),
                'valuation' => $out['valuation'],
            ],
        ], 201);
    }

    /** Pembatalan (void) dokumen saldo awal persediaan (SA-INV-...) oleh OWNER. */
    public function voidInventory(Request $request, string $reference): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat membatalkan saldo awal persediaan.');
        $data = $request->validate([
            'reason' => 'required|string|min:5|max:255',
        ], [
            'reason.min' => 'Alasan pembatalan minimal 5 karakter.',
        ]);

        $out = $this->subledgers->voidInventoryOpening($reference, trim($data['reason']), $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal persediaan {$reference} dibatalkan ({$out['journal']->entry_number}).",
            'data' => [
                'reference' => $out['reference'],
                'journal' => $out['journal']->toApiArray(),
                'valuation' => $out['valuation'],
            ],
        ], 201);
    }

    /** Daftar saldo awal piutang pelanggan (Buku Pembantu Piutang) beserta rekonsiliasi saldo buku 1-103. */
    public function listReceivables(): JsonResponse
    {
        $receivables = $this->subledgers->listReceivables();
        $rows = $receivables->map(fn ($r) => $r->toApiArray())->values();

        $active = $receivables->where('status', '!=', 'BATAL');
        $syncedActive = $active->filter(fn ($r) => $r->journal_entry_number !== null);
        $unsyncedActive = $active->filter(fn ($r) => $r->journal_entry_number === null);
        $subledgerOutstanding = round((float) $syncedActive->sum('total_amount') - (float) $syncedActive->sum('paid_amount'), 2);
        $unsyncedOutstanding = round((float) $unsyncedActive->sum('total_amount') - (float) $unsyncedActive->sum('paid_amount'), 2);
        $ledgerBalance = round((float) DB::table('journal_items as i')
            ->join('journal_entries as e', 'e.id', '=', 'i.journal_entry_id')
            ->join('accounts as a', 'a.id', '=', 'i.account_id')
            ->where('e.status', 'POSTED')
            ->where('e.entry_date', '<=', now()->toDateString())
            ->where('a.account_code', OpeningSubledgerService::RECEIVABLE_ACCOUNT)
            ->selectRaw('COALESCE(SUM(i.debit - i.credit), 0) as balance')
            ->value('balance'), 2);

        return response()->json([
            'success' => true,
            'data' => $rows,
            'meta' => [
                'ledger_balance' => $ledgerBalance,
                'subledger_outstanding' => $subledgerOutstanding,
                'unsynced_outstanding' => $unsyncedOutstanding,
                'difference' => round($subledgerOutstanding - $ledgerBalance, 2),
            ],
        ]);
    }

    /** Input saldo awal piutang pelanggan (Dr 1-103 / Cr 3-101). */
    public function storeReceivable(Request $request): JsonResponse
    {
        $data = $request->validate([
            'customer_name' => 'required|string|max:150',
            'customer_phone' => 'nullable|string|max:30',
            'invoice_number' => 'nullable|string|max:100',
            'receivable_date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'due_date' => 'nullable|date_format:Y-m-d|after_or_equal:receivable_date',
            'amount' => 'required|numeric|gt:0|max:10000000000',
            'notes' => 'nullable|string|max:255',
        ], [
            'receivable_date.before_or_equal' => 'Tanggal saldo awal piutang tidak boleh melebihi hari ini.',
            'due_date.after_or_equal' => 'Jatuh tempo tidak boleh sebelum tanggal piutang.',
        ]);

        $out = $this->subledgers->createReceivableOpening($data, $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal piutang {$out['receivable']->receivable_number} dibukukan ({$out['journal']->entry_number}).",
            'data' => [
                'receivable' => $out['receivable']->toApiArray(),
                'journal' => $out['journal']->toApiArray(),
            ],
        ], 201);
    }

    /** Pembatalan (void) saldo awal piutang oleh OWNER selama belum ada pelunasan. */
    public function voidReceivable(Request $request, int $id): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat membatalkan saldo awal piutang.');
        $data = $request->validate([
            'reason' => 'required|string|min:5|max:255',
        ], [
            'reason.min' => 'Alasan pembatalan minimal 5 karakter.',
        ]);

        $out = $this->subledgers->voidReceivableOpening($id, trim($data['reason']), $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal piutang {$out['receivable']->receivable_number} dibatalkan ({$out['journal']->entry_number}).",
            'data' => [
                'receivable' => $out['receivable']->toApiArray(),
                'journal' => $out['journal']->toApiArray(),
            ],
        ], 201);
    }

    /** Pelunasan saldo awal piutang pelanggan (Dr 1-101/1-102 / Cr 1-103). */
    public function payReceivable(Request $request, int $id): JsonResponse
    {
        $data = $request->validate([
            'payment_date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'amount' => 'required|numeric|gt:0|max:10000000000',
            'account_code' => 'required|string|in:1-101,1-102',
            'notes' => 'nullable|string|max:255',
        ], [
            'payment_date.before_or_equal' => 'Tanggal pelunasan tidak boleh melebihi hari ini.',
        ]);

        $out = $this->subledgers->payReceivable($id, $data, $request->user());

        return response()->json([
            'success' => true,
            'message' => "Pelunasan piutang {$out['receivable']->receivable_number} dibukukan ({$out['journal']->entry_number}).",
            'data' => [
                'receivable' => $out['receivable']->toApiArray(),
                'payment' => $out['payment']->toApiArray(),
                'journal' => $out['journal']->toApiArray(),
            ],
        ], 201);
    }

    /** Daftar faktur saldo awal utang supplier. */
    public function listPayables(): JsonResponse
    {
        $rows = $this->subledgers->listOpeningPayables()->map(fn ($p) => $p->toApiArray())->values();

        return response()->json(['success' => true, 'data' => $rows]);
    }

    /**
     * Input saldo awal utang supplier (Buku Pembantu Hutang + Dr 3-101 / Cr 2-101).
     * Mendukung input tunggal (kompatibilitas lama) maupun batch multi-faktur (`items: [...]`).
     */
    public function storePayable(Request $request): JsonResponse
    {
        if ($request->has('items')) {
            $data = $request->validate([
                'payable_date' => 'required|date_format:Y-m-d|before_or_equal:today',
                'items' => 'required|array|min:1|max:50',
                'items.*.supplier_id' => 'nullable|integer|exists:suppliers,id',
                'items.*.supplier_name' => 'required_without:items.*.supplier_id|nullable|string|max:150',
                'items.*.supplier_invoice' => 'nullable|string|max:100',
                'items.*.due_date' => 'nullable|date_format:Y-m-d|after_or_equal:payable_date',
                'items.*.amount' => 'required|numeric|gt:0|max:10000000000',
                'items.*.notes' => 'nullable|string|max:255',
            ], [
                'payable_date.before_or_equal' => 'Tanggal saldo awal utang tidak boleh melebihi hari ini.',
                'items.*.due_date.after_or_equal' => 'Jatuh tempo tidak boleh sebelum tanggal utang.',
            ]);

            $results = DB::transaction(function () use ($data, $request) {
                $purchases = [];
                $journals = [];
                foreach ($data['items'] as $row) {
                    $row['payable_date'] = $data['payable_date'];
                    $out = $this->subledgers->createPayableOpening($row, $request->user());
                    $purchases[] = $out['purchase']->toApiArray();
                    $journals[] = $out['journal']->toApiArray();
                }

                return ['purchases' => $purchases, 'journals' => $journals];
            }, 3);

            return response()->json([
                'success' => true,
                'message' => count($results['purchases']).' faktur saldo awal utang dibukukan.',
                'data' => $results,
            ], 201);
        }

        $data = $request->validate([
            'supplier_id' => 'nullable|integer|exists:suppliers,id',
            'supplier_name' => 'required_without:supplier_id|nullable|string|max:150',
            'supplier_invoice' => 'nullable|string|max:100',
            'payable_date' => 'required|date_format:Y-m-d|before_or_equal:today',
            'due_date' => 'nullable|date_format:Y-m-d|after_or_equal:payable_date',
            'amount' => 'required|numeric|gt:0|max:10000000000',
            'notes' => 'nullable|string|max:255',
        ], [
            'payable_date.before_or_equal' => 'Tanggal saldo awal utang tidak boleh melebihi hari ini.',
            'due_date.after_or_equal' => 'Jatuh tempo tidak boleh sebelum tanggal utang.',
        ]);

        $out = $this->subledgers->createPayableOpening($data, $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal utang {$out['purchase']->purchase_number} dibukukan ({$out['journal']->entry_number}).",
            'data' => [
                'purchase' => $out['purchase']->toApiArray(),
                'journal' => $out['journal']->toApiArray(),
            ],
        ], 201);
    }

    /** Pembatalan (void) faktur saldo awal utang (SA-HUT-...) oleh OWNER selama belum dibayar. */
    public function voidPayable(Request $request, int $id): JsonResponse
    {
        abort_unless($request->user()?->role === 'OWNER', 403, 'Hanya Owner yang dapat membatalkan saldo awal utang.');
        $data = $request->validate([
            'reason' => 'required|string|min:5|max:255',
        ], [
            'reason.min' => 'Alasan pembatalan minimal 5 karakter.',
        ]);

        $out = $this->subledgers->voidPayableOpening($id, trim($data['reason']), $request->user());

        return response()->json([
            'success' => true,
            'message' => "Saldo awal utang {$out['purchase']->purchase_number} dibatalkan ({$out['journal']->entry_number}).",
            'data' => [
                'purchase' => $out['purchase']->toApiArray(),
                'journal' => $out['journal']->toApiArray(),
            ],
        ], 201);
    }
}
