<?php

namespace App\Services\Pos;

use App\Exceptions\PosRuleException;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\OpeningReceivablePayment;
use App\Models\Product;
use App\Models\ProductBatch;
use App\Models\Sale;
use App\Models\SaleBatchAllocation;
use App\Models\SaleDetail;
use App\Models\SalePayment;
use App\Models\SalesReturn;
use App\Models\SalesReturnItem;
use App\Models\StockMovement;
use App\Models\User;
use App\Services\Accounting\CashSessionService;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\JournalDraft;
use Illuminate\Support\Facades\DB;

/**
 * Retur penjualan sebagian. Untuk nota BON/DP berpiutang (OpeningReceivable), retur memotong sisa piutang (1-103)
 * lebih dulu; selebihnya dikembalikan mengikuti cara bayar nota & pelunasan piutang (tunai dari laci dengan shift
 * OPEN, QRIS/transfer dari Bank BCA). Barang kembali ke batch FIFO yang dulu dipakai, dengan modal alokasinya.
 * Jurnal SALES_RETURN: Dr 4-902 / Cr 1-103, 1-101 dan/atau 1-102 sebesar refund, Dr 1-104 / Cr 5-101 sebesar HPP.
 * Selain OWNER hanya boleh meretur nota berumur paling lama MAX_AGE_DAYS hari.
 */
class SalesReturnService
{
    public const SALES_RETURN = '4-902';

    public const MAX_AGE_DAYS = 30;

    public function __construct(private readonly AccountingEngine $engine)
    {
    }

    /**
     * @param  array<int, array{sale_detail_id: int|string, quantity: int|string}>  $items
     * @return array{sale: Sale, return: SalesReturn, journal: ?JournalEntry}
     */
    public function create(int $saleId, array $items, string $reason, User $user): array
    {
        return DB::transaction(function () use ($saleId, $items, $reason, $user) {
            // Urutan kunci: akun 1-101 → shift (SP2) → produk → nota → piutang → alokasi → nomor RTJ → batch. Produk
            // sebelum nota, sama seperti checkout (produk → nota terbaru lewat nomor dokumen → sale_details).
            // Pembayaran nota & pelunasan piutang dibaca biasa untuk tahu apakah pernah ada bagian tunai (perlu kunci shift).
            $paidCents = self::paidCentsByAccount($saleId);
            $session = null;
            if (($paidCents[PosAccounts::CASH] ?? 0) > 0 || OpeningReceivable::where('sale_id', $saleId)->exists()) {
                try {
                    $session = CashSessionService::requireOpen();
                } catch (PosRuleException) {
                    // Tunda penolakan sampai diketahui apakah bagian refund tunai aktual > 0 (retur yang seluruhnya
                    // memotong Piutang Usaha 1-103 tidak mengambil kas dari laci).
                    $session = null;
                }
            }

            // Baris nota tidak pernah berubah setelah checkout, jadi cukup dibaca biasa untuk mencari produknya.
            $productIds = SaleDetail::where('sale_id', $saleId)
                ->whereIn('id', array_map(fn ($row) => (int) $row['sale_detail_id'], $items))
                ->whereNotNull('product_id')
                ->pluck('product_id')->unique()->sort()->values();
            $products = Product::withTrashed()->whereIn('id', $productIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');

            // Kunci nota menyerialkan retur dan void nota yang sama.
            $sale = Sale::with('details')->lockForUpdate()->findOrFail($saleId);
            if ($sale->status === 'VOID') {
                throw new PosRuleException("Nota {$sale->reference} sudah VOID dan tidak bisa diretur.");
            }
            if ($user->role !== 'OWNER' && $sale->date->toDateString() < now()->subDays(self::MAX_AGE_DAYS)->toDateString()) {
                throw new PosRuleException("Nota {$sale->reference} berumur lebih dari ".self::MAX_AGE_DAYS.' hari; returnya hanya bisa dilakukan pemilik.');
            }

            $linkedReceivable = OpeningReceivable::where('sale_id', $sale->id)
                ->lockForUpdate()
                ->first();

            if ($linkedReceivable !== null) {
                if ($linkedReceivable->status === 'BATAL') {
                    throw new PosRuleException("Piutang nota {$sale->reference} sudah dibatalkan sehingga nota tidak bisa diretur.");
                }
                // Hitung ulang total pembayaran dari keadaan terkunci (checkout + pelunasan piutang).
                $paidCents = self::paidCentsByAccount($sale->id, $linkedReceivable);
            } elseif (array_sum($paidCents) !== (int) round((float) $sale->total_amount * 100)) {
                // Nota lama BON/DP belum lunas di kasir tanpa link Buku Pembantu Piutang: tidak bisa diikuti refund-nya.
                throw new PosRuleException("Nota {$sale->reference} tidak dibayar penuh di kasir (BON/DP lama); retur hanya lewat jurnal manual.");
            }

            // quantity_returned bisa diubah retur lain setelah read view transaksi ini dibuat (requireOpen() membaca
            // tanpa kunci), jadi alokasi dibaca ulang terkunci per primary key: kunci baris saja, tanpa gap.
            $allocationIds = SaleBatchAllocation::whereIn('sale_detail_id', $sale->details->pluck('id'))->pluck('id');
            $allocations = SaleBatchAllocation::whereIn('id', $allocationIds)->orderBy('id')->lockForUpdate()->get()->groupBy('sale_detail_id');
            foreach ($sale->details as $detail) {
                $detail->setRelation('allocations', $allocations->get($detail->id, collect()));
            }

            // Nomor RTJ lebih dulu: kunci baris RTJ terakhir bulan ini menyerialkan semua retur, sehingga kunci gap dari
            // pembacaan terkini retur sebelumnya di bawah ini tidak saling kunci dengan insert retur lain.
            $date = now()->toDateString();
            $reference = DocumentNumber::next(SalesReturn::class, 'reference', 'RTJ', $date);
            $returned = SalesReturnItem::whereIn('sale_detail_id', $sale->details->pluck('id'))
                ->selectRaw('sale_detail_id, SUM(quantity) as qty')
                ->groupBy('sale_detail_id')
                ->sharedLock()
                ->pluck('qty', 'sale_detail_id')
                ->map(fn ($qty) => (int) $qty)
                ->all();
            $priorCashBank = SalesReturn::where('sale_id', $sale->id)
                ->sharedLock()
                ->selectRaw('COALESCE(SUM(refund_cash), 0) as cash_sum, COALESCE(SUM(refund_bank), 0) as bank_sum')
                ->first();
            $cashBankRefundedBeforeCents = (int) round(((float) ($priorCashBank->cash_sum ?? 0) + (float) ($priorCashBank->bank_sum ?? 0)) * 100);

            // Retur pertama ditolak bila ada baris barang tanpa alokasi batch lengkap: nota itu masih bisa di-VOID.
            if ($returned === []) {
                foreach ($sale->details as $detail) {
                    if ($detail->product_id && $detail->allocations->sum('quantity_allocated') < $detail->quantity) {
                        throw new PosRuleException("Baris {$detail->item_name} tidak punya jejak batch FIFO lengkap, jadi nota {$sale->reference} tidak bisa diretur. Batalkan lewat VOID lalu input ulang penjualannya.");
                    }
                }
            }

            $lineNet = self::lineNetAfterNotaDiscount($sale);
            $return = SalesReturn::create([
                'reference' => $reference,
                'sale_id' => $sale->id,
                'return_date' => $date,
                'reason' => $reason,
                'cash_session_id' => $session?->id,
                'created_by' => $user->id,
                'operator_name' => $user->name,
            ]);

            $refundTotal = 0.0;
            $costTotal = 0.0;
            foreach ($items as $row) {
                $detail = $sale->details->firstWhere('id', (int) $row['sale_detail_id']);
                if (! $detail) {
                    throw new PosRuleException("Baris retur bukan bagian dari nota {$sale->reference}.");
                }

                // $returned ikut bertambah per baris, jadi sale_detail_id ganda dalam satu permintaan tetap dibatasi sisa.
                $qty = (int) $row['quantity'];
                $prev = $returned[$detail->id] ?? 0;
                if ($qty < 1 || $prev + $qty > $detail->quantity) {
                    throw new PosRuleException("Jumlah retur {$detail->item_name} melebihi sisa yang bisa diretur (".($detail->quantity - $prev).').');
                }
                $returned[$detail->id] = $prev + $qty;

                // Refund kumulatif: setelah semua unit kembali, Σ refund baris = nilai bersih baris, tepat sampai sen.
                $net = $lineNet[$detail->id];
                $refund = round(round($net * ($prev + $qty) / $detail->quantity, 2) - round($net * $prev / $detail->quantity, 2), 2);
                $cost = $detail->product_id
                    ? $this->restock($sale, $detail, $products->get($detail->product_id), $qty, $reference, $user)
                    : 0.0;

                SalesReturnItem::create([
                    'sales_return_id' => $return->id,
                    'sale_detail_id' => $detail->id,
                    'quantity' => $qty,
                    'refund_amount' => $refund,
                    'cost_amount' => $cost,
                ]);
                $refundTotal += $refund;
                $costTotal += $cost;
            }

            $refundTotal = round($refundTotal, 2);
            $costTotal = round($costTotal, 2);

            $refundCents = (int) round($refundTotal * 100);
            $remainingArCents = $linkedReceivable !== null ? max(0, (int) round($linkedReceivable->remaining() * 100)) : 0;
            $arCreditCents = min($refundCents, $remainingArCents);
            $cashBankRefundCents = $refundCents - $arCreditCents;
            $arCredit = $arCreditCents / 100;

            if ($cashBankRefundCents > 0 && array_sum($paidCents) < $cashBankRefundedBeforeCents + $cashBankRefundCents) {
                throw new PosRuleException("Nominal refund melebihi total pembayaran kas/bank yang tercatat pada nota {$sale->reference}.");
            }

            $byAccount = [];
            if ($arCreditCents > 0) {
                $byAccount[PosAccounts::RECEIVABLE] = $arCredit;
            }
            if ($cashBankRefundCents > 0) {
                // Kumulatif kas/bank per nota: setelah semua bagian terbayar dikembalikan, Σ tiap akun tepat sampai sen.
                $after = self::splitCents($paidCents, $cashBankRefundedBeforeCents + $cashBankRefundCents);
                $before = self::splitCents($paidCents, $cashBankRefundedBeforeCents);
                foreach ($after as $code => $cents) {
                    $delta = ($cents - ($before[$code] ?? 0)) / 100;
                    if ($delta > 0) {
                        $byAccount[$code] = $delta;
                    }
                }
            }

            $refundCash = $byAccount[PosAccounts::CASH] ?? 0.0;
            $refundBank = $byAccount[PosAccounts::BANK] ?? 0.0;
            if ($refundCash > 0 && $session === null) {
                throw new PosRuleException('Buka shift kasir dulu: bagian tunai retur penjualan dikembalikan dari laci.');
            }

            if ($linkedReceivable !== null && $arCreditCents > 0) {
                $paidAmount = (float) $linkedReceivable->paid_amount;
                $newRecTotal = round(max($paidAmount, (float) $linkedReceivable->total_amount - $arCredit), 2);
                $isCleared = $paidAmount >= $newRecTotal - 0.001;
                $newRecStatus = $isCleared ? 'LUNAS' : ($paidAmount > 0 ? 'SEBAGIAN' : 'BELUM_LUNAS');
                $linkedReceivable->update([
                    'total_amount' => $newRecTotal,
                    'status' => $newRecStatus,
                ]);
                if ($isCleared && $sale->status !== 'VOID') {
                    $sale->update(['status' => 'LUNAS']);
                }
            }

            $journal = $this->postJournal($sale, $return, $byAccount, $costTotal, $date);
            $return->update([
                'cash_session_id' => $refundCash > 0 ? $session?->id : null,
                'refund_amount' => $refundTotal,
                'refund_cash' => $refundCash,
                'refund_bank' => $refundBank,
                'cost_amount' => $costTotal,
                'journal_entry_number' => $journal?->entry_number,
            ]);

            return ['sale' => $sale->fresh(), 'return' => $return->fresh('items'), 'journal' => $journal];
        }, 3);
    }

    /**
     * Nilai bersih tiap baris setelah potongan per baris dan bagian diskon nota. Diskon nota dibagi proporsional
     * dalam sen; sisa pembulatan masuk ke baris terbesar, sehingga Σ = total nota.
     *
     * @return array<int, float> sale_detail_id => nilai
     */
    public static function lineNetAfterNotaDiscount(Sale $sale): array
    {
        $cents = $sale->details->mapWithKeys(fn (SaleDetail $d) => [$d->id => (int) round((float) $d->sub_total * 100)])->all();
        $subtotal = array_sum($cents);
        $notaDiscount = max(0, $subtotal - (int) round((float) $sale->total_amount * 100));

        $shares = [];
        foreach ($cents as $id => $c) {
            $shares[$id] = $subtotal > 0 ? (int) floor($c * $notaDiscount / $subtotal) : 0;
        }
        if ($cents !== []) {
            $largest = array_keys($cents, max($cents))[0];
            $shares[$largest] += $notaDiscount - array_sum($shares);
        }

        $net = [];
        foreach ($cents as $id => $c) {
            $net[$id] = ($c - $shares[$id]) / 100;
        }

        return $net;
    }

    /**
     * Unit kembali ke batch asal (alokasi terakhir lebih dulu) dengan modal alokasinya. Mengembalikan HPP yang dibalik.
     */
    private function restock(Sale $sale, SaleDetail $detail, ?Product $product, int $qty, string $reference, User $user): float
    {
        if (! $product) {
            throw new PosRuleException("Produk baris {$detail->item_name} sudah tidak ada; retur tidak bisa dibukukan.");
        }
        $need = $qty;
        $cost = 0.0;
        foreach ($detail->allocations->sortByDesc('id') as $allocation) {
            $take = min($need, $allocation->quantity_allocated - $allocation->quantity_returned);
            if ($take <= 0) {
                continue;
            }
            ProductBatch::whereKey($allocation->product_batch_id)->lockForUpdate()->firstOrFail()->increment('remaining_qty', $take);
            $allocation->increment('quantity_returned', $take);
            $cost += round($take * (float) $allocation->unit_cost, 2);
            $need -= $take;
            if ($need === 0) {
                break;
            }
        }
        if ($need > 0) {
            throw new PosRuleException("Baris {$detail->item_name} tidak punya jejak batch FIFO lengkap; batalkan nota lewat VOID.");
        }

        $product->increment('product_quantity', $qty);
        StockMovement::create([
            'product_id' => $product->id,
            'movement_type' => 'MASUK',
            'quantity' => $qty,
            'balance_after' => $product->product_quantity,
            'reference_type' => 'SALES_RETURN',
            'reference_id' => $reference,
            'description' => "Retur penjualan nota {$sale->reference}",
            'operator_name' => $user->name,
            'branch_id' => $product->branch_id ?? 3,
        ]);

        return round($cost, 2);
    }

    /**
     * Pembayaran nota per akun kas/bank dalam sen (gabungan pembayaran di kasir dan pelunasan piutang BON/DP).
     *
     * @return array<string, int>
     */
    private static function paidCentsByAccount(int $saleId, ?OpeningReceivable $linkedReceivable = null): array
    {
        $paid = [];
        foreach (SalePayment::where('sale_id', $saleId)->get(['account_code', 'amount']) as $payment) {
            $code = $payment->account_code === PosAccounts::CASH ? PosAccounts::CASH : PosAccounts::BANK;
            $paid[$code] = ($paid[$code] ?? 0) + (int) round((float) $payment->amount * 100);
        }

        $recPayments = $linkedReceivable !== null
            ? OpeningReceivablePayment::where('opening_receivable_id', $linkedReceivable->id)
                ->sharedLock()
                ->get(['account_code', 'amount'])
            : OpeningReceivablePayment::whereHas('receivable', fn ($q) => $q->where('sale_id', $saleId))
                ->get(['account_code', 'amount']);

        foreach ($recPayments as $payment) {
            $code = $payment->account_code === PosAccounts::CASH ? PosAccounts::CASH : PosAccounts::BANK;
            $paid[$code] = ($paid[$code] ?? 0) + (int) round((float) $payment->amount * 100);
        }

        return $paid;
    }

    /**
     * Bagi $cents menurut porsi pembayaran (dibulatkan ke bawah, sisa sen ke porsi terbesar), sehingga Σ = $cents.
     *
     * @param  array<string, int>  $paid
     * @return array<string, int>
     */
    private static function splitCents(array $paid, int $cents): array
    {
        $total = array_sum($paid);
        if ($total <= 0) {
            return [];
        }
        $shares = array_map(fn (int $p) => intdiv($cents * $p, $total), $paid);
        $largest = array_keys($paid, max($paid))[0];
        $shares[$largest] += $cents - array_sum($shares);

        return $shares;
    }

    /** @param  array<string, float>  $refundByAccount  akun kas/bank/piutang => bagian refund */
    private function postJournal(Sale $sale, SalesReturn $return, array $refundByAccount, float $cost, string $date): ?JournalEntry
    {
        $refund = round(array_sum($refundByAccount), 2);
        $draft = (new JournalDraft())->debit(self::SALES_RETURN, $refund, "Retur penjualan nota {$sale->reference}");
        foreach ($refundByAccount as $code => $amount) {
            $note = match ($code) {
                PosAccounts::CASH => "Refund tunai dari laci ({$return->reference})",
                PosAccounts::RECEIVABLE => "Pengurangan piutang usaha atas retur ({$return->reference})",
                default => "Refund QRIS/transfer dari Bank BCA ({$return->reference})",
            };
            $draft->credit($code, $amount, $note);
        }
        $draft->debit(PosAccounts::INVENTORY, $cost, "Barang retur kembali ke batch FIFO ({$return->reference})")
            ->credit(PosAccounts::COGS, $cost, "Pembalikan HPP retur ({$return->reference})");

        // Retur barang bonus tanpa nilai & tanpa HPP tidak menggerakkan akun apa pun.
        if ($draft->isEmpty()) {
            return null;
        }

        return $draft->post($this->engine, 'SALES_RETURN', $return->reference, "Retur penjualan {$return->reference} atas nota {$sale->reference}: {$return->reason}", $date);
    }
}
