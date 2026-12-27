<?php

namespace App\Services\Pos;

use App\Exceptions\PosRuleException;
use App\Models\Account;
use App\Models\Customer;
use App\Models\JournalEntry;
use App\Models\OpeningReceivable;
use App\Models\PaymentProviderSetting;
use App\Models\ProductPriceAudit;
use App\Models\QrisTransaction;
use App\Models\Sale;
use App\Models\SaleDetail;
use App\Models\SalePayment;
use App\Models\User;
use App\Services\Accounting\CashSessionService;
use App\Services\AccountingEngine;
use App\Services\DocumentNumber;
use App\Services\FifoCostingService;
use App\Services\JournalDraft;
use Illuminate\Support\Arr;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Checkout POS: server menghitung ulang seluruh angka dari baris keranjang dan pembayaran,
 * memotong stok FIFO, lalu membukukan jurnal SAK EMKM dalam satu transaksi DB.
 * Mendukung 3 mode transaksi (mengikuti ProjectOmahBan):
 * - regular (Lunas penuh): Tunai, Transfer, QRIS, atau split.
 * - bon (Piutang penuh): Rp 0 dibayar di kasir; 100% tagihan masuk 1-103 Piutang Usaha & Buku Pembantu Piutang.
 * - dp (Uang Muka / bayar sebagian): sebagian dibayar di kasir (0 < DP < Total), sisanya masuk 1-103 Piutang Usaha.
 */
class CheckoutService
{
    public function __construct(
        private readonly FifoCostingService $fifo,
        private readonly AccountingEngine $engine,
    ) {
    }

    public function checkout(array $data, ?User $user): Sale
    {
        return DB::transaction(function () use ($data, $user) {
            $tag = (string) ($data['transaction_tag'] ?? 'regular');
            $rawPayments = $data['payments'] ?? [];

            // Uang tunai hanya boleh masuk laci (akun 1-101) selama shift kasir dibuka.
            if (collect($rawPayments)->contains('method', 'TUNAI')) {
                CashSessionService::requireOpen();
            }
            $lines = CartLines::build($data['items'], $user);

            $subtotal = round(array_sum(array_column($lines, 'net')), 2);
            $notaDiscount = round((float) ($data['discount_amount'] ?? 0), 2);
            if ($notaDiscount > $subtotal) {
                throw new PosRuleException('Diskon nota melebihi subtotal belanja.');
            }
            CartLines::enforceNotaDiscount($lines, $notaDiscount, $user);
            $grandTotal = round($subtotal - $notaDiscount, 2);

            // Resolusi & validasi pelanggan untuk mode BON / DP (wajib nama pelanggan nyata untuk Buku Pembantu Piutang)
            $customer = null;
            $customerName = trim((string) ($data['customer_name'] ?? ''));
            $customerPhone = ! empty($data['customer_phone']) ? trim((string) $data['customer_phone']) : null;
            if (! empty($data['customer_id'])) {
                $customer = Customer::find((int) $data['customer_id']);
                if ($customer && $customerName === '') {
                    $customerName = $customer->customer_name;
                }
                if ($customer && $customerPhone === null && $customer->phone) {
                    $customerPhone = $customer->phone;
                }
            }

            if (in_array($tag, ['bon', 'dp'], true)) {
                if ($grandTotal <= 0) {
                    throw new PosRuleException('Transaksi BON/DP harus memiliki total tagihan lebih dari Rp 0.');
                }
                $normalizedName = mb_strtolower($customerName);
                if ($customerName === '' || in_array($normalizedName, ['pelanggan walk-in', 'pelanggan umum', 'umum', 'walk-in'], true)) {
                    throw new PosRuleException('Nama pelanggan wajib diisi untuk transaksi '.($tag === 'bon' ? 'BON (Piutang)' : 'DP (Uang Muka)').'.');
                }
                if (! $customer) {
                    $customer = Customer::where('customer_name', $customerName)->first();
                    if (! $customer) {
                        $customer = Customer::create([
                            'customer_code' => DocumentNumber::next(Customer::class, 'customer_code', 'PLG'),
                            'customer_name' => $customerName,
                            'phone' => $customerPhone,
                            'is_active' => true,
                            'branch_id' => 3,
                        ]);
                    }
                }
                if (! Account::where('account_code', PosAccounts::RECEIVABLE)->value('is_active')) {
                    Account::where('account_code', PosAccounts::RECEIVABLE)->update(['is_active' => true]);
                }
            }

            $payments = $this->buildPayments($rawPayments, $grandTotal, $tag);
            $paidTotal = round(array_sum(array_column($payments, 'amount')), 2);
            $unpaidAmount = round(max(0.0, $grandTotal - $paidTotal), 2);

            $reference = DocumentNumber::next(Sale::class, 'reference', 'OB3-INV');
            $date = now()->toDateString();
            $dueDate = in_array($tag, ['bon', 'dp'], true)
                ? (! empty($data['due_date']) ? Carbon::parse($data['due_date'])->toDateString() : now()->addDays(14)->toDateString())
                : null;
            if ($dueDate !== null && $dueDate < $date) {
                throw new PosRuleException('Tanggal jatuh tempo tidak boleh lebih awal dari tanggal transaksi.');
            }

            $single = count($payments) === 1 ? $payments[0] : null;
            $saleStatus = match ($tag) {
                'bon' => 'BELUM_LUNAS',
                'dp' => 'DP',
                default => 'LUNAS',
            };
            $salePaymentMethod = match ($tag) {
                'bon' => 'HUTANG_BON',
                'dp' => $single ? 'DP_'.$single['method'] : 'DP_SPLIT',
                default => $single['method'] ?? 'SPLIT',
            };

            $sale = Sale::create([
                'reference' => $reference,
                'date' => $date,
                'customer_name' => $customerName !== '' ? $customerName : 'Pelanggan Walk-In',
                'customer_phone' => $customerPhone,
                'vehicle_plate' => $data['vehicle_plate'] ?? 'Umum',
                'vehicle_model' => $data['vehicle_model'] ?? null,
                'cashier_name' => $user?->name ?? 'Kasir POS',
                'user_id' => $user?->id,
                'gross_sales_amount' => round(array_sum(array_column($lines, 'gross')), 2),
                'discount_amount' => round(array_sum(array_column($lines, 'discount')) + $notaDiscount, 2),
                'total_amount' => $grandTotal,
                'paid_amount' => $paidTotal,
                'dp_applied' => $tag === 'dp' ? $paidTotal : 0,
                'due_date' => $dueDate,
                'change_amount' => round(array_sum(array_column($payments, 'change_amount')), 2),
                'payment_method' => $salePaymentMethod,
                'payment_reference' => $single['reference'] ?? null,
                'payment_provider' => $single['provider_name'] ?? null,
                'fee_percentage' => $single['fee_percentage'] ?? 0,
                'fee_amount' => round(array_sum(array_column($payments, 'fee_amount')), 2),
                'net_received' => round(array_sum(array_column($payments, 'net_received')), 2),
                'total_hpp' => 0,
                'total_profit' => 0,
                'notes' => $data['notes'] ?? null,
                'status' => $saleStatus,
                'transaction_tag' => $tag,
                'stock_deducted' => true,
                'branch_id' => 3,
            ]);

            // HPP hanya dari FIFO: jasa (termasuk jasa manual) tidak punya harga pokok, jadi total_hpp = jurnal 5-101.
            $fifoCogs = $this->storeLines($sale, $lines, $user);
            $sale->update([
                'total_hpp' => $fifoCogs,
                'total_profit' => round($grandTotal - $fifoCogs, 2),
            ]);

            foreach ($payments as $payment) {
                $salePayment = SalePayment::create(['sale_id' => $sale->id] + Arr::except($payment, 'qris_transaction'));
                // Order QRIS terkunci ke baris ini selamanya (juga setelah void): satu pelunasan, satu nota.
                $payment['qris_transaction']?->update(['sale_payment_id' => $salePayment->id]);
            }

            // Ambil nomor PIU SEBELUM postJournal agar urutan kunci PIU → JRN sama dengan OpeningSubledgerService.
            $recNumber = null;
            if ($unpaidAmount > 0 && in_array($tag, ['bon', 'dp'], true)) {
                $prefix = $tag === 'bon' ? 'PIU-BON' : 'PIU-DP';
                $recNumber = DocumentNumber::next(OpeningReceivable::class, 'receivable_number', $prefix, $date);
            }

            $journal = $this->postJournal($sale, $lines, $payments, $notaDiscount, $fifoCogs, $unpaidAmount);

            // Daftarkan sisa tagihan BON / DP ke Buku Pembantu Piutang agar 1-103 selalu cocok 100% dan dapat dilunasi kasir.
            if ($recNumber !== null) {
                $recNote = $tag === 'bon'
                    ? "Faktur BON POS {$sale->reference}".($sale->notes ? " — {$sale->notes}" : '')
                    : "Sisa Faktur DP POS {$sale->reference} (Total Rp ".number_format($grandTotal, 0, ',', '.').', DP Rp '.number_format($paidTotal, 0, ',', '.').')'.($sale->notes ? " — {$sale->notes}" : '');

                OpeningReceivable::create([
                    'receivable_number' => $recNumber,
                    'customer_id' => $customer?->id,
                    'sale_id' => $sale->id,
                    'source_type' => $tag === 'bon' ? 'POS_BON' : 'POS_DP',
                    'customer_name' => $sale->customer_name,
                    'customer_phone' => $sale->customer_phone,
                    'invoice_number' => $sale->reference,
                    'receivable_date' => $date,
                    'due_date' => $dueDate,
                    'total_amount' => $unpaidAmount,
                    'paid_amount' => 0,
                    'status' => 'BELUM_LUNAS',
                    'journal_entry_number' => $journal?->entry_number,
                    'notes' => $recNote,
                    'operator_name' => $user?->name ?? $sale->cashier_name,
                ]);
            }

            return $sale->fresh();
        }, 3); // korban deadlock/lock-wait diulang; closure hanya menulis DB, jadi aman diulang
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function buildPayments(array $input, float $amountDue, string $tag = 'regular'): array
    {
        if ($tag === 'bon') {
            if (count($input) > 0) {
                throw new PosRuleException('Faktur BON (Piutang penuh) tidak menerima pembayaran di kasir. Gunakan mode Transaksi DP bila pelanggan membayar uang muka.');
            }

            return [];
        }

        $payments = [];
        $claimed = [];
        foreach ($input as $row) {
            $method = $row['method'];
            $amount = round((float) $row['amount'], 2);
            $provider = $this->provider($method, $row['provider_id'] ?? null);
            // Hanya QRIS yang kena MDR (beban toko), dihitung dari pengaturan provider di server.
            $fee = $method === 'QRIS'
                ? $provider->calculateQrisFee($amount)
                : ['fee_percentage' => 0.0, 'fee_amount' => 0.0];

            $tendered = $amount;
            if ($method === 'TUNAI') {
                $tendered = round((float) ($row['tendered'] ?? $amount), 2);
                if ($tendered < $amount) {
                    throw new PosRuleException('Uang tunai yang diterima kurang dari nominal pembayaran tunai.');
                }
            }

            // QRIS dinamis (ada nomor order Midtrans) harus lunas dan dipakai sekali. QRIS statis tanpa nomor order
            // dicatat atas konfirmasi kasir; pemeriksaannya lewat rekonsiliasi bank 1-102.
            $qris = null;
            if ($method === 'QRIS' && ! empty($row['reference'])) {
                $qris = $this->claimQris($row['reference'], $amount, $claimed);
                $claimed[] = $qris->id;
            }

            $payments[] = [
                'method' => $method,
                'account_code' => PosAccounts::forMethod($method),
                'amount' => $amount,
                'tendered_amount' => $tendered,
                'change_amount' => round($tendered - $amount, 2),
                'fee_percentage' => (float) $fee['fee_percentage'],
                'fee_amount' => (float) $fee['fee_amount'],
                'net_received' => round($amount - (float) $fee['fee_amount'], 2),
                'provider_name' => $provider?->provider_name,
                'reference' => $qris?->order_id ?? $row['reference'] ?? null,
                'qris_transaction' => $qris,
            ];
        }

        $paid = round(array_sum(array_column($payments, 'amount')), 2);

        if ($tag === 'dp') {
            if ($paid <= 0) {
                throw new PosRuleException('Transaksi DP wajib memiliki pembayaran uang muka. Gunakan mode Faktur BON bila belum ada pembayaran.');
            }
            if ($paid >= $amountDue - 0.001) {
                throw new PosRuleException('Nominal DP menutup seluruh tagihan (Rp '.number_format($amountDue, 0, ',', '.').'). Gunakan mode Lunas (Reguler).');
            }

            return $payments;
        }

        if (abs($paid - $amountDue) > 0.001) {
            throw new PosRuleException(
                'Total pembayaran (Rp '.number_format($paid, 0, ',', '.').') tidak sama dengan tagihan (Rp '.number_format($amountDue, 0, ',', '.').').'
            );
        }

        return $payments;
    }

    /**
     * Order QRIS Midtrans harus sudah lunas di qris_transactions (webhook, cek status, atau simulasi demo), belum
     * dipakai nota lain (juga tidak dua kali di checkout ini), dan nominal lunasnya sama dengan baris pembayaran.
     * Baris dikunci sampai transaksi selesai agar dua checkout bersamaan tidak memakai order yang sama.
     *
     * @param  array<int, int>  $claimed  id order yang sudah dipakai baris sebelumnya di checkout ini
     */
    private function claimQris(string $orderId, float $amount, array $claimed): QrisTransaction
    {
        $tx = QrisTransaction::where('order_id', $orderId)->lockForUpdate()->first();

        if (! $tx || ! $tx->isSettled()) {
            throw new PosRuleException('Pembayaran QRIS belum diterima (status: '.($tx?->transaction_status ?? 'tidak ditemukan').').');
        }
        if ($tx->sale_payment_id || in_array($tx->id, $claimed, true)) {
            throw new PosRuleException("Pembayaran QRIS {$tx->order_id} sudah dipakai untuk nota lain.");
        }
        if (abs((float) $tx->gross_amount - $amount) > 0.001) {
            throw new PosRuleException(
                'Nominal QRIS yang lunas (Rp '.number_format((float) $tx->gross_amount, 0, ',', '.').') tidak sama dengan nominal pembayaran QRIS (Rp '.number_format($amount, 0, ',', '.').').'
            );
        }

        return $tx;
    }

    /**
     * Provider dari pengaturan server, bukan nama/fee kiriman klien. QRIS wajib punya provider karena MDR-nya
     * dihitung dari sana; transfer boleh tanpa provider (hanya label bank). Semua transfer dan QRIS tetap
     * dibukukan ke satu rekening bank toko (1-102, PosAccounts::forMethod).
     */
    private function provider(string $method, mixed $id): ?PaymentProviderSetting
    {
        if ($method === 'TUNAI') {
            return null;
        }

        $type = $method === 'QRIS' ? 'qris' : 'bank';
        if (! $id) {
            if ($type === 'qris') {
                throw new PosRuleException('Pilih provider QRIS agar potongan MDR dihitung server.');
            }

            return null;
        }

        $provider = PaymentProviderSetting::active()->where('method_type', $type)->find($id);
        if (! $provider) {
            throw new PosRuleException('Provider pembayaran tidak ditemukan atau tidak aktif.');
        }

        return $provider;
    }

    /**
     * Simpan baris nota; baris produk katalog memotong stok FIFO dan mencatat Audit Log jika terjadi
     * penentuan harga baru (katalog Rp 0) atau override/kenaikan harga nota oleh kasir.
     */
    private function storeLines(Sale $sale, array $lines, ?User $user): float
    {
        $fifoCogs = 0.0;

        foreach ($lines as $line) {
            $detail = SaleDetail::create([
                'sale_id' => $sale->id,
                'product_id' => $line['product']?->id,
                'item_type' => $line['type'],
                'item_name' => $line['name'],
                'service_id' => $line['service_id'],
                'is_manual' => $line['is_manual'],
                'quantity' => $line['quantity'],
                'unit_price' => $line['unit_price'],
                'catalog_price' => $line['catalog_price'] ?? $line['unit_price'],
                'reference_hpp' => $line['reference_hpp'] ?? 0,
                'sub_total' => $line['net'],
                'discount_amount' => $line['discount'],
                'price_override_type' => $line['price_override_type'] ?? null,
                'price_override_reason' => $line['price_override_reason'] ?? null,
                'unit_cost_hpp' => 0,
                'total_cost_hpp' => 0,
                'profit_amount' => $line['net'],
            ]);

            if ($line['product']) {
                $product = $line['product'];
                $cogs = $this->fifo->allocateFifo($product->id, $line['quantity'], $detail->id, $sale->reference)['total_cogs'];
                $fifoCogs += $cogs;
                $detail->update([
                    'unit_cost_hpp' => round($cogs / $line['quantity'], 2),
                    'total_cost_hpp' => $cogs,
                    'profit_amount' => round($line['net'] - $cogs, 2),
                ]);

                if (! empty($line['price_override_type'])) {
                    $isInitial = $line['price_override_type'] === 'INITIAL_CASHIER_PRICE';
                    $oldPrice = (float) ($line['catalog_price'] ?? 0);
                    $newPrice = (float) $line['unit_price'];
                    $refHpp = (float) ($line['reference_hpp'] ?: $product->referenceHpp());

                    // Jika awalnya harga katalog Rp 0 (Owner lupa isi), simpan harga kasir sebagai harga katalog sementara
                    // agar transaksi berikutnya tidak Rp 0 lagi. Jika awalnya > Rp 0 (kasus reimburse), katalog tidak diubah.
                    if ($isInitial) {
                        $product->update(['product_price' => $newPrice]);
                    }

                    $priceChangePct = $oldPrice > 0 ? round((($newPrice - $oldPrice) / $oldPrice) * 100, 2) : 100.0;
                    $markupPct = $refHpp > 0 ? round((($newPrice - $refHpp) / $refHpp) * 100, 2) : null;
                    $isOwner = $user?->role === 'OWNER';

                    ProductPriceAudit::create([
                        'product_id' => $product->id,
                        'sale_id' => $sale->id,
                        'sale_detail_id' => $detail->id,
                        'old_cost' => (float) ($product->product_cost ?? 0),
                        'new_cost' => (float) ($product->product_cost ?? 0),
                        'reference_hpp' => $refHpp,
                        'old_price' => $oldPrice,
                        'new_price' => $newPrice,
                        'cost_change_percent' => 0,
                        'price_change_percent' => $priceChangePct,
                        'markup_percent' => $markupPct,
                        'change_source' => $isInitial ? 'pos_cashier_initial' : 'pos_cashier_override',
                        'changed_field' => $isInitial ? 'price' : 'nota_only_override',
                        'context_month' => $sale->date->format('Y-m'),
                        'changed_by' => $user?->id,
                        'actor_name' => $user?->name ?? $sale->cashier_name,
                        'actor_role' => $user?->role ?? 'KASIR',
                        'applies_to' => $isInitial ? 'CATALOG_AND_NOTA' : 'NOTA_ONLY',
                        'reason' => $line['price_override_reason'],
                        'is_read_by_owner' => $isOwner,
                        'is_reviewed_by_owner' => $isOwner,
                        'reviewed_at' => $isOwner ? now() : null,
                        'reviewed_by' => $isOwner ? $user?->id : null,
                    ]);
                }
            }
        }

        return round($fifoCogs, 2);
    }

    private function postJournal(Sale $sale, array $lines, array $payments, float $notaDiscount, float $fifoCogs, float $unpaidAmount = 0.0): ?JournalEntry
    {
        $ref = $sale->reference;
        $draft = new JournalDraft();

        foreach ($payments as $p) {
            $label = $sale->transaction_tag === 'dp' ? "Penerimaan DP {$p['method']} Nota {$ref}" : "Penerimaan {$p['method']} Nota {$ref}";
            $draft->debit($p['account_code'], $p['net_received'], $label);
        }
        if ($unpaidAmount > 0) {
            $piutangLabel = $sale->transaction_tag === 'dp'
                ? "Sisa Piutang Faktur DP Nota {$ref} ({$sale->customer_name})"
                : "Piutang Faktur BON Nota {$ref} ({$sale->customer_name})";
            $draft->debit(PosAccounts::RECEIVABLE, $unpaidAmount, $piutangLabel);
        }
        $draft->debit(PosAccounts::MDR_EXPENSE, array_sum(array_column($payments, 'fee_amount')), "Beban MDR QRIS Nota {$ref}");
        $draft->debit(PosAccounts::SALES_DISCOUNT, array_sum(array_column($lines, 'discount')) + $notaDiscount, "Diskon penjualan Nota {$ref}");

        $goods = array_sum(array_map(fn ($l) => $l['type'] === 'PRODUCT' ? $l['gross'] : 0, $lines));
        $services = array_sum(array_map(fn ($l) => $l['type'] === 'SERVICE' ? $l['gross'] : 0, $lines));
        $draft->credit(PosAccounts::REVENUE_GOODS, $goods, "Pendapatan ban & barang Nota {$ref}");
        $draft->credit(PosAccounts::REVENUE_SERVICE, $services, "Pendapatan jasa Nota {$ref}");

        $draft->debit(PosAccounts::COGS, $fifoCogs, "HPP FIFO Nota {$ref}");
        $draft->credit(PosAccounts::INVENTORY, $fifoCogs, "Pengurangan persediaan Nota {$ref}");

        // Nota bernilai Rp 0 (mis. jasa gratis tanpa HPP) tidak menggerakkan akun apa pun: tanpa jurnal.
        if ($draft->isEmpty()) {
            return null;
        }

        $tagTitle = match ($sale->transaction_tag) {
            'bon' => 'Penjualan POS BON (Piutang)',
            'dp' => 'Penjualan POS DP (Uang Muka)',
            default => 'Penjualan POS Kasir',
        };

        return $draft->post($this->engine, 'POS_SALE', $ref, "{$tagTitle} Nota {$ref} ({$sale->customer_name})", $sale->date->toDateString());
    }
}
