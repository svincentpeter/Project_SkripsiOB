import React, { useState, useEffect } from 'react';
import {
  X,
  Printer,
  Clock,
  Check,
  CreditCard,
  Banknote,
  QrCode,
  AlertCircle,
  FileText,
  Car,
  User,
  Tag,
  Landmark,
  Plus,
  Trash2,
  Layers,
  Calendar,
} from 'lucide-react';
import { CartItem, CustomerItem, PaymentMethod, SplitPaymentLine, TransactionTag } from '../../../shared/types';
import { formatRupiah } from '../../../shared/utils/formatters';
import { accountingApi } from '../../../services/api';
import { localDate } from '../../../services/accountingPeriod';
import { paymentApi, PaymentOptions } from '../../../services/api/paymentApi';
import { CheckoutPaymentMeta, providerIdOf } from '../../../services/api/posMappers';
import { useServerData } from '../../accounting/hooks/useServerData';
import { QrisDynamicModal } from './QrisDynamicModal';
import { MidtransSnapModal } from './MidtransSnapModal';
import { qrisCartKey, reusableSettledQris, SettledQris, settledQrisWarning } from '../settledQris';

interface CheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  cart: CartItem[];
  customerName: string;
  vehiclePlate: string;
  vehicleModel: string;
  totals: {
    subtotal: number;
    discount: number;
    grandTotal: number;
  };
  netPayable: number;
  onPrintPhysicalNota: () => void;
  onParkCart: () => void;
  onConfirmCheckout: (
    paymentMethod: PaymentMethod,
    cashTendered: number,
    notes?: string,
    paymentMeta?: CheckoutPaymentMeta
  ) => boolean | Promise<boolean>; // true = nota tercatat di server
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen,
  onClose,
  cart,
  customerName,
  vehiclePlate,
  vehicleModel,
  totals,
  netPayable,
  onPrintPhysicalNota,
  onParkCart,
  onConfirmCheckout,
}) => {
  const [transactionTag, setTransactionTag] = useState<TransactionTag>('regular');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [creditCustomerName, setCreditCustomerName] = useState<string>('');
  const [creditCustomerPhone, setCreditCustomerPhone] = useState<string>('');
  const [dueDate, setDueDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return localDate(d);
  });
  const [dpAmountInput, setDpAmountInput] = useState<string>('');

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('TUNAI');
  const [selectedBank, setSelectedBank] = useState<string>('BCA');
  const [selectedQris, setSelectedQris] = useState<string>('BCA');
  const [cashTenderedInput, setCashTenderedInput] = useState<string>('');
  const [transactionNotes, setTransactionNotes] = useState<string>('');

  // Daftar pelanggan terdaftar (untuk mode Transaksi DP & Faktur BON)
  const customersReq = useServerData<CustomerItem[]>(
    () => accountingApi.listCustomers(),
    [isOpen],
    { enabled: isOpen, cacheKey: 'pos:customers', ttlMs: 60_000 }
  );
  const customerList = customersReq.data ?? [];

  // Midtrans Payment Gateway (Pengganti EDC Fisik): QRIS Dinamis vs Midtrans Snap (Kartu Kredit/Debit, VA, E-Wallet)
  const [qrisFlowType, setQrisFlowType] = useState<'DYNAMIC' | 'SNAP'>('DYNAMIC');
  const [isQrisModalOpen, setIsQrisModalOpen] = useState<boolean>(false);
  const [isSnapModalOpen, setIsSnapModalOpen] = useState<boolean>(false);
  const [qrisOrderId, setQrisOrderId] = useState<string>('');
  // Order Midtrans lunas yang belum tercatat di nota (checkout gagal setelah pelanggan bayar): dipakai ulang,
  // bukan ditagih lagi. Tetap disimpan saat modal ditutup; dihapus hanya setelah checkout berhasil.
  const [settledQris, setSettledQris] = useState<SettledQris | null>(null);

  // Split Payment State
  const [isSplitMode, setIsSplitMode] = useState<boolean>(false);
  const [splitRows, setSplitRows] = useState<SplitPaymentLine[]>([]);

  // Provider transfer & Midtrans dari server: fee MDR yang tampil sama dengan yang dibukukan checkout.
  const paymentOptions = useServerData<PaymentOptions | null>(
    () => paymentApi.getPaymentOptions(),
    [isOpen],
    { enabled: isOpen, cacheKey: 'pos:payment-options', ttlMs: 120_000 }
  );
  const bankOptions = (paymentOptions.data?.bank_providers ?? []).filter((b) => b.is_active);
  const qrisOptions = (paymentOptions.data?.qris_providers ?? []).filter((q) => q.is_active);

  // Midtrans QRIS Dinamis & Midtrans Snap (Pengganti EDC) — tanpa standee QRIS manual fisik.
  const midtransQrisProvider =
    qrisOptions.find(
      (q) =>
        (q.provider_code || '').toUpperCase() === 'MIDTRANS_QRIS' ||
        (q.provider_name.toLowerCase().includes('midtrans') && q.provider_name.toLowerCase().includes('qris'))
    ) || qrisOptions[0];
  const midtransSnapProvider =
    qrisOptions.find(
      (q) =>
        (q.provider_code || '').toUpperCase() === 'MIDTRANS_SNAP' ||
        q.provider_name.toLowerCase().includes('snap')
    ) || midtransQrisProvider;

  // Pembayaran Midtrans menagih pelanggan sebelum checkout: jangan dibuka bila provider server belum siap.
  const providersPending = paymentOptions.loading || !!paymentOptions.error;
  const qrisUnavailable = providersPending || qrisOptions.length === 0;
  const [submitError, setSubmitError] = useState<string>('');

  useEffect(() => {
    if (bankOptions.length > 0 && !bankOptions.some((b) => b.provider_name === selectedBank)) {
      setSelectedBank(bankOptions[0].provider_name);
    }
  }, [bankOptions, selectedBank]);

  useEffect(() => {
    if (qrisOptions.length > 0 && !qrisOptions.some((q) => q.provider_name === selectedQris)) {
      setSelectedQris(qrisOptions[0].provider_name);
    }
  }, [qrisOptions, selectedQris]);

  // Helper parse rupiah (dipakai untuk Tunai & Nominal DP)
  const parseRupiahInput = (val: string): number => {
    const clean = val.replace(/[^0-9]/g, '');
    return parseInt(clean, 10) || 0;
  };

  const isCreditMode = transactionTag === 'bon' || transactionTag === 'dp';
  const dpAmount = transactionTag === 'dp' ? parseRupiahInput(dpAmountInput) : 0;
  const dpRemaining = transactionTag === 'dp' ? Math.max(0, netPayable - dpAmount) : 0;
  const chargeTarget = transactionTag === 'dp' ? dpAmount : transactionTag === 'bon' ? 0 : netPayable;
  const isDpInvalid = transactionTag === 'dp' && (dpAmount <= 0 || dpAmount >= netPayable);

  const effectiveCreditName = creditCustomerName.trim();
  const isCustomerInvalid =
    isCreditMode &&
    (!effectiveCreditName ||
      ['pelanggan walk-in', 'pelanggan umum', 'umum', 'walk-in'].includes(effectiveCreditName.toLowerCase()));

  // Dynamic fee calculations: tarif MDR mengikuti kanal Midtrans yang dipilih (QRIS Dinamis vs Snap EDC).
  const currentQrisSetting =
    qrisFlowType === 'SNAP' ? midtransSnapProvider : midtransQrisProvider;
  // Tanpa provider dari server tidak ada angka fee (jangan menebak dari nilai bawaan).
  const qrisFeePct = currentQrisSetting?.fee_percentage ?? 0;
  const qrisThreshold = currentQrisSetting?.fee_threshold_amount ?? 0;
  const qrisFeeAmount = (paymentMethod === 'QRIS' && chargeTarget > qrisThreshold && qrisFeePct > 0)
    ? Math.round(chargeTarget * (qrisFeePct / 100))
    : 0;
  const qrisNetReceived = Math.max(0, chargeTarget - qrisFeeAmount);

  // Helper calculation for individual split line: hanya QRIS di atas ambang yang kena MDR (beban toko).
  const calculateRowMeta = (row: SplitPaymentLine) => {
    let feePct = 0;
    let feeAmt = 0;

    if (row.method === 'QRIS') {
      const qSetting = qrisOptions.find((q) => q.provider_name === row.provider_name) || qrisOptions[0];
      feePct = qSetting?.fee_percentage ?? 0;
      const th = qSetting?.fee_threshold_amount ?? 0;
      if (row.amount > th && feePct > 0) {
        feeAmt = Math.round(row.amount * (feePct / 100));
      }
    }

    const netRec = Math.max(0, row.amount - feeAmt);
    return { feePct, feeAmt, netRec };
  };

  // Split calculations
  const totalSplitPaid = splitRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const splitRemaining = Math.max(0, netPayable - totalSplitPaid);
  const splitCashTotal = splitRows
    .filter((r) => r.method === 'TUNAI')
    .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const splitChange =
    totalSplitPaid > netPayable && splitCashTotal > 0
      ? Math.min(splitCashTotal, totalSplitPaid - netPayable)
      : 0;

  const isSplitShort = totalSplitPaid < netPayable;

  useEffect(() => {
    if (isOpen) {
      setTransactionTag('regular');
      setSelectedCustomerId('');
      setCreditCustomerName(customerName.trim());
      setCreditCustomerPhone('');
      const d = new Date();
      d.setDate(d.getDate() + 14);
      setDueDate(localDate(d));
      setDpAmountInput(netPayable > 1 ? String(Math.floor(netPayable * 0.5)) : '');
      setIsSplitMode(false);
      setSplitRows([]);
      setCashTenderedInput(String(netPayable));
      setSubmitError('');
    }
  }, [isOpen, netPayable, customerName]);

  if (!isOpen) return null;

  const cashTenderedVal = parseRupiahInput(cashTenderedInput);
  const changeAmount =
    transactionTag !== 'bon' && paymentMethod === 'TUNAI'
      ? Math.max(0, cashTenderedVal - chargeTarget)
      : 0;
  const isCashShort =
    transactionTag !== 'bon' && paymentMethod === 'TUNAI' && cashTenderedVal < chargeTarget;

  const handleSelectTag = (nextTag: TransactionTag) => {
    setTransactionTag(nextTag);
    setSubmitError('');
    if (nextTag !== 'regular') {
      setIsSplitMode(false);
      setSplitRows([]);
    }
    if (nextTag === 'dp') {
      const defDp = netPayable > 1 ? Math.floor(netPayable * 0.5) : 0;
      setDpAmountInput(defDp > 0 ? String(defDp) : '');
      setCashTenderedInput(defDp > 0 ? String(defDp) : '');
    } else if (nextTag === 'regular') {
      setCashTenderedInput(String(netPayable));
    }
  };

  const handleSetDpPercent = (pct: number) => {
    const val = Math.floor((netPayable * pct) / 100);
    setDpAmountInput(String(val));
    if (paymentMethod === 'TUNAI') setCashTenderedInput(String(val));
  };

  // Quick split actions
  const handleSplit5050 = () => {
    const half1 = Math.floor(netPayable / 2);
    const half2 = netPayable - half1;
    setSplitRows([
      {
        id: `split-${Date.now()}-1`,
        method: 'TUNAI',
        amount: half1,
      },
      {
        id: `split-${Date.now()}-2`,
        method: 'TRANSFER',
        provider_name: selectedBank || bankOptions[0]?.provider_name || 'BCA',
        amount: half2,
      },
    ]);
    setIsSplitMode(true);
  };

  const handleAddSplitRow = (targetMethod: PaymentMethod = 'TRANSFER') => {
    const currentPaid = splitRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const remainder = Math.max(0, netPayable - currentPaid);

    const newRow: SplitPaymentLine = {
      id: `split-${Date.now()}-${splitRows.length + 1}`,
      method: targetMethod,
      amount: remainder,
      provider_name: targetMethod === 'TRANSFER' || targetMethod === 'TRANSFER_BCA'
        ? (selectedBank || bankOptions[0]?.provider_name || 'BCA')
        : targetMethod === 'QRIS'
        ? (selectedQris || qrisOptions[0]?.provider_name || 'BCA')
        : undefined,
    };

    setSplitRows((prev) => [...prev, newRow]);
    setIsSplitMode(true);
  };

  const handleUpdateSplitRow = (index: number, patch: Partial<SplitPaymentLine>) => {
    setSplitRows((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], ...patch };
      return updated;
    });
  };

  const handleRemoveSplitRow = (index: number) => {
    setSplitRows((prev) => {
      const filtered = prev.filter((_, i) => i !== index);
      if (filtered.length <= 1) {
        // Still in split mode or user can revert
      }
      if (filtered.length === 0) {
        setIsSplitMode(false);
      }
      return filtered;
    });
  };

  const cartKey = qrisCartKey(cart, customerName, vehiclePlate);

  // Semua checkout lewat sini: order QRIS lunas yang tertunda baru dilepas setelah nota tercatat.
  const confirmCheckout = async (...args: Parameters<typeof onConfirmCheckout>) => {
    if (await onConfirmCheckout(...args)) setSettledQris(null);
  };

  const creditMeta = (): CheckoutPaymentMeta =>
    isCreditMode
      ? {
          transaction_tag: transactionTag,
          customer_id: selectedCustomerId ? Number(selectedCustomerId) : undefined,
          customer_name: effectiveCreditName,
          customer_phone: creditCustomerPhone.trim() || undefined,
          due_date: dueDate || undefined,
          ...(transactionTag === 'dp' ? { dp_amount: dpAmount } : {}),
        }
      : {};

  const submitSettledQris = (orderId: string) =>
    confirmCheckout('QRIS', chargeTarget, transactionNotes.trim() || undefined, {
      ...creditMeta(),
      provider_id: currentQrisSetting ? Number(currentQrisSetting.id) : providerIdOf(qrisOptions, selectedQris, true),
      reference: orderId,
    });

  const handleQrisPaymentSuccess = () => {
    setIsQrisModalOpen(false);
    setIsSnapModalOpen(false);
    setSettledQris({ orderId: qrisOrderId, amount: chargeTarget, cartKey });
    submitSettledQris(qrisOrderId);
  };

  const checkoutSelection = { isSplitMode, paymentMethod, qrisFlowType, netPayable: chargeTarget, cartKey };
  const settledWarning = settledQrisWarning(settledQris, checkoutSelection);

  const usesQris =
    transactionTag !== 'bon' &&
    (isSplitMode ? splitRows.some((r) => r.method === 'QRIS') : paymentMethod === 'QRIS');

  const isSubmitDisabled =
    isCustomerInvalid ||
    isDpInvalid ||
    (transactionTag === 'regular' && isSplitMode ? isSplitShort : isCashShort) ||
    (usesQris && providersPending);

  const handleFinalSubmit = () => {
    if (isCustomerInvalid) {
      setSubmitError('Isi nama pelanggan untuk transaksi BON (Piutang) atau Transaksi DP.');
      return;
    }
    if (isDpInvalid) {
      setSubmitError('Nominal DP harus lebih besar dari Rp 0 dan lebih kecil dari total tagihan.');
      return;
    }
    if (transactionTag === 'bon') {
      setSubmitError('');
      confirmCheckout('HUTANG_BON', 0, transactionNotes.trim() || undefined, creditMeta());
      return;
    }
    if (isSplitMode ? isSplitShort : isCashShort) return;

    // Server menolak QRIS tanpa provider (422) setelah pelanggan bayar: cegah sebelum QR ditampilkan.
    const qrisProviderMissing = isSplitMode
      ? splitRows.some((r) => r.method === 'QRIS' && providerIdOf(qrisOptions, r.provider_name, true) === undefined)
      : paymentMethod === 'QRIS' && !currentQrisSetting;
    if (usesQris && (providersPending || qrisProviderMissing)) {
      setSubmitError('Provider QRIS belum tersedia dari server. Muat ulang provider atau pilih metode lain.');
      return;
    }
    setSubmitError('');

    const reusable = reusableSettledQris(settledQris, checkoutSelection);
    if (reusable) {
      submitSettledQris(reusable.orderId);
      return;
    }

    if (!isSplitMode && paymentMethod === 'QRIS') {
      // Nomor order unik penuh: server menolak order Midtrans yang sudah dipakai nota lain.
      const generatedOrderId = `POS-${Date.now()}`;
      setQrisOrderId(generatedOrderId);
      if (qrisFlowType === 'SNAP') {
        setIsSnapModalOpen(true);
      } else {
        setIsQrisModalOpen(true);
      }
      return;
    }

    if (isSplitMode) {
      const detailedSplitRows: SplitPaymentLine[] = splitRows.map((row) => {
        const calcs = calculateRowMeta(row);
        return {
          ...row,
          provider_id:
            row.method === 'QRIS'
              ? providerIdOf(qrisOptions, row.provider_name, true)
              : row.method === 'TUNAI'
              ? undefined
              : providerIdOf(bankOptions, row.provider_name),
          fee_percentage: calcs.feePct,
          fee_amount: calcs.feeAmt,
          net_received: calcs.netRec,
        };
      });

      confirmCheckout('SPLIT', totalSplitPaid, transactionNotes.trim() || undefined, {
        split_payments: detailedSplitRows,
      });
      return;
    }

    const isTransfer = paymentMethod === 'TRANSFER' || paymentMethod === 'TRANSFER_BCA';
    const finalMethod: PaymentMethod = isTransfer
      ? selectedBank === 'BCA' ? 'TRANSFER_BCA' : 'TRANSFER'
      : paymentMethod;

    confirmCheckout(
      finalMethod,
      paymentMethod === 'TUNAI' ? cashTenderedVal : chargeTarget,
      transactionNotes.trim() || undefined,
      {
        ...creditMeta(),
        provider_id: isTransfer
          ? providerIdOf(bankOptions, selectedBank)
          : paymentMethod === 'QRIS'
          ? (currentQrisSetting ? Number(currentQrisSetting.id) : providerIdOf(qrisOptions, selectedQris, true))
          : undefined,
      }
    );
  };

  const handleParkAndClose = () => {
    onParkCart();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150">
      <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] border border-slate-200">
        {/* Header Modal */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-400/40 flex items-center justify-center text-blue-400">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black tracking-tight">
                Penyelesaian Pesanan &amp; Pembayaran
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-300 font-medium mt-0.5">
                <span className="flex items-center gap-1">
                  <User className="w-3.5 h-3.5 text-blue-400" />
                  {customerName.trim() || 'Pelanggan Umum'}
                </span>
                {vehiclePlate.trim() && (
                  <>
                    <span>&bull;</span>
                    <span className="flex items-center gap-1 font-mono font-bold text-amber-300">
                      <Car className="w-3.5 h-3.5" />
                      {vehiclePlate.trim()}
                    </span>
                  </>
                )}
                {vehicleModel.trim() && (
                  <>
                    <span>&bull;</span>
                    <span className="text-slate-400">{vehicleModel.trim()}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            title="Tutup (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Modal: 2 Kolom (Kiri: Faktur & Cetak | Kanan: Pembayaran) */}
        <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          {/* ==================== KOLOM KIRI: Rincian & Cetak Fisik ==================== */}
          <div className="p-4 sm:p-5 flex flex-col justify-between space-y-4 bg-white overflow-y-auto">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                  Rincian Barang &amp; Jasa ({cart.reduce((s, i) => s + i.qty, 0)} Item)
                </span>
                <span className="text-[11px] font-bold text-slate-600 font-mono">
                  {cart.length} Baris
                </span>
              </div>

              {/* List Item Singkat */}
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-48 overflow-y-auto custom-scrollbar bg-slate-50/50">
                {cart.map((item, idx) => {
                  const standardPrice =
                    item.item_type === 'SERVICE' && item.service
                      ? item.service.standard_price
                      : item.product?.product_price || item.product?.price || 0;
                  const activePrice = item.custom_price ?? standardPrice;
                  const lineTotal = Math.max(
                    0,
                    (activePrice - item.discount_per_item) * item.qty
                  );
                  const displayName =
                    item.custom_name_override ||
                    (item.item_type === 'SERVICE' && item.service
                      ? item.service.service_name
                      : item.product?.product_name);

                  return (
                    <div key={idx} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`text-[9px] font-black uppercase px-1.5 py-0.2 rounded ${
                              item.item_type === 'SERVICE'
                                ? 'bg-cyan-100 text-cyan-800'
                                : item.product?.category === 'VELG'
                                ? 'bg-amber-100 text-amber-800'
                                : item.product?.category === 'OLI_PELUMAS'
                                ? 'bg-orange-100 text-orange-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {item.item_type === 'SERVICE'
                              ? 'JASA'
                              : item.product?.category === 'OLI_PELUMAS'
                              ? 'OLI'
                              : (item.product?.category || 'BAN').replace('_', ' ')}
                          </span>
                          <span className="font-bold text-slate-900 truncate">{displayName}</span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5 font-mono">
                          {item.qty} &times; {formatRupiah(activePrice)}
                          {item.discount_per_item > 0 && (
                            <span className="text-amber-700 font-bold ml-1.5">
                              (Disc -{formatRupiah(item.discount_per_item)})
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="font-black text-slate-900 font-mono shrink-0">
                        {formatRupiah(lineTotal)}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Rincian Kalkulasi */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Total Belanja (Subtotal):</span>
                  <span className="font-bold font-mono text-slate-800">
                    {formatRupiah(totals.subtotal)}
                  </span>
                </div>
                {totals.discount > 0 && (
                  <div className="flex justify-between text-amber-700 font-medium">
                    <span>Diskon Keseluruhan:</span>
                    <span className="font-bold font-mono">-{formatRupiah(totals.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between items-center text-sm font-black pt-2 border-t border-slate-200">
                  <span className="text-slate-900">Total Tagihan Bersih:</span>
                  <span className="text-blue-700 font-mono text-base font-black">
                    {formatRupiah(netPayable)}
                  </span>
                </div>
              </div>

              {/* Catatan Transaksi */}
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">
                  Catatan Transaksi (Opsional)
                </label>
                <input
                  type="text"
                  value={transactionNotes}
                  onChange={(e) => setTransactionNotes(e.target.value)}
                  placeholder="Cth: Titip velg lama, garansi pasang 1 bulan..."
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 text-xs text-slate-900 font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Kotak Aksi: Cetak Nota Fisik Langsung */}
            <div className="pt-2">
              <div className="rounded-xl border border-sky-300 bg-gradient-to-r from-sky-50 to-blue-50 p-3 flex items-center justify-between gap-3 shadow-2xs">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center shrink-0">
                    <Printer className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-sky-950 leading-tight">
                      Cetak Nota Penjualan Fisik
                    </h4>
                    <p className="text-[10px] text-sky-700 leading-tight mt-0.5">
                      Cetak bukti fisik terlebih dahulu jika pelanggan/kantor butuh nota sebelum bayar.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onPrintPhysicalNota}
                  className="shrink-0 px-3 py-2 rounded-xl bg-white hover:bg-sky-100 border border-sky-300 text-sky-900 text-xs font-extrabold flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-sky-700" />
                  <span>Cetak Nota</span>
                </button>
              </div>
            </div>
          </div>

          {/* ==================== KOLOM KANAN: Pembayaran ==================== */}
          <div className="p-4 sm:p-5 flex flex-col justify-between space-y-4 bg-slate-50/70 overflow-y-auto">
            <div className="space-y-3.5">
              {/* Pilihan Mode Transaksi (Mengikuti ProjectOmahBan: Reguler Lunas, DP Uang Muka, BON Piutang) */}
              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                  Jenis Transaksi Pembayaran
                </label>
                <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Jenis Transaksi Pembayaran">
                  <button
                    type="button"
                    onClick={() => handleSelectTag('regular')}
                    className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      transactionTag === 'regular'
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    Lunas (Reguler)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectTag('dp')}
                    className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      transactionTag === 'dp'
                        ? 'bg-cyan-600 text-white border-cyan-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    Transaksi DP
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectTag('bon')}
                    className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      transactionTag === 'bon'
                        ? 'bg-violet-600 text-white border-violet-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    Faktur BON (Piutang)
                  </button>
                </div>
              </div>

              {/* Form Pelanggan & Jatuh Tempo untuk BON / DP (wajib nama pelanggan nyata untuk Buku Pembantu Piutang 1-103) */}
              {isCreditMode && (
                <div className="bg-white border border-violet-200 rounded-xl p-3 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-extrabold text-violet-950 flex items-center gap-1.5 whitespace-nowrap">
                      <User className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                      <span>Data Pelanggan Piutang</span>
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200 whitespace-nowrap shrink-0">
                      Buku Pembantu 1-103
                    </span>
                  </div>

                  {customerList.length > 0 && (
                    <select
                      aria-label="Pilih Pelanggan Terdaftar"
                      value={selectedCustomerId}
                      onChange={(e) => {
                        const cid = e.target.value;
                        setSelectedCustomerId(cid);
                        const found = customerList.find((c) => String(c.id) === cid);
                        if (found) {
                          setCreditCustomerName(found.customer_name);
                          setCreditCustomerPhone(found.phone ?? '');
                        }
                      }}
                      className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800"
                    >
                      <option value="">-- Pilih dari Master Pelanggan / Ketik Manual --</option>
                      {customerList.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.customer_name}
                          {c.phone ? ` (${c.phone})` : ''}
                        </option>
                      ))}
                    </select>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="block">
                      <span className="text-[11px] font-bold text-slate-600 block mb-0.5">
                        Nama Pelanggan <span className="text-rose-600">*</span>
                      </span>
                      <input
                        type="text"
                        value={creditCustomerName}
                        onChange={(e) => {
                          setSelectedCustomerId('');
                          setCreditCustomerName(e.target.value);
                        }}
                        placeholder="Cth: Bengkel Maju Jaya / Bpk. Budi"
                        className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 focus:bg-white focus:border-violet-500 outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] font-bold text-slate-600 block mb-0.5">No. HP (Opsional)</span>
                      <input
                        type="text"
                        value={creditCustomerPhone}
                        onChange={(e) => setCreditCustomerPhone(e.target.value)}
                        placeholder="0812..."
                        className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs text-slate-900 focus:bg-white focus:border-violet-500 outline-none"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="text-[11px] font-bold text-slate-600 flex items-center gap-1 mb-0.5">
                      <Calendar className="w-3 h-3 text-slate-500" />
                      <span>Tanggal Jatuh Tempo Pelunasan</span>
                    </span>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:bg-white focus:border-violet-500 outline-none"
                    />
                  </label>
                  {isCustomerInvalid && (
                    <p className="text-[11px] font-semibold text-rose-600">
                      Isi nama pelanggan asli (bukan Pelanggan Umum) agar tagihan dapat dilacak per pelanggan.
                    </p>
                  )}
                </div>
              )}

              {/* Ringkasan Faktur BON (Piutang Penuh — Rp 0 dibayar di kasir) */}
              {transactionTag === 'bon' && (
                <div className="bg-violet-50/80 border border-violet-200 rounded-xl p-3.5 space-y-2 text-xs text-violet-950">
                  <div className="font-extrabold flex items-center gap-1.5">
                    <Tag className="w-4 h-4 text-violet-700" />
                    <span>Ringkasan Faktur BON (Piutang Penuh)</span>
                  </div>
                  <p className="text-[11px] text-violet-800 leading-relaxed">
                    Barang/jasa langsung keluar (stok terpotong FIFO) dan 100% tagihan dicatat sebagai{' '}
                    <strong>Piutang Usaha (1-103)</strong>. Pelanggan dapat mencicil atau melunasi nanti lewat menu{' '}
                    <strong>Piutang (Buku Pembantu Piutang)</strong>.
                  </p>
                  <div className="pt-2 border-t border-violet-200 space-y-1 font-mono">
                    <div className="flex justify-between">
                      <span className="font-sans text-violet-800">Dibayar Sekarang di Kasir:</span>
                      <span className="font-bold">Rp 0</span>
                    </div>
                    <div className="flex justify-between text-sm font-black">
                      <span className="font-sans">Total Masuk Piutang (1-103):</span>
                      <span className="text-violet-800">{formatRupiah(netPayable)}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Input Nominal Uang Muka (DP) + Tombol Cepat 25% / 50% / 75% */}
              {transactionTag === 'dp' && (
                <div className="bg-cyan-50/80 border border-cyan-200 rounded-xl p-3 space-y-2 text-xs text-cyan-950">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold">Nominal Uang Muka (DP) Sekarang</span>
                    <div className="flex items-center gap-1">
                      {[25, 50, 75].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => handleSetDpPercent(pct)}
                          className="px-2 py-0.5 rounded-md bg-white hover:bg-cyan-100 border border-cyan-300 text-cyan-900 font-bold text-[10.5px] cursor-pointer"
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="relative">
                    <span className="absolute left-3 top-2 text-slate-400 font-bold text-xs">Rp</span>
                    <input
                      type="text"
                      aria-label="Nominal Uang Muka DP"
                      value={dpAmountInput ? formatRupiah(dpAmount).replace(/^Rp\s*/i, '') : ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDpAmountInput(raw);
                        if (paymentMethod === 'TUNAI') setCashTenderedInput(raw);
                      }}
                      placeholder="Masukkan nominal DP"
                      className="w-full pl-9 pr-3 py-1.5 bg-white border border-cyan-300 rounded-lg font-mono text-sm font-black text-slate-900 focus:border-cyan-600 outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-cyan-200/80">
                    <span className="text-cyan-800 font-semibold">Sisa Masuk Piutang Usaha (1-103):</span>
                    <span className="font-mono font-black text-violet-800">{formatRupiah(dpRemaining)}</span>
                  </div>
                  {isDpInvalid && (
                    <p className="text-[11px] font-semibold text-rose-600">
                      Nominal DP harus di antara Rp 1 dan {formatRupiah(Math.max(0, netPayable - 1))}. Untuk lunas penuh pilih mode Lunas; untuk Rp 0 pilih Faktur BON.
                    </p>
                  )}
                </div>
              )}

              {transactionTag !== 'bon' && (
                <div className="space-y-3.5">
                  {!isSplitMode ? (
                    /* ================= SINGLE PAYMENT MODE ================= */
                    <div className="space-y-3.5">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                            {transactionTag === 'dp' ? 'Metode Pembayaran DP' : 'Metode Pembayaran'}
                          </label>
                          {transactionTag === 'regular' && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={handleSplit5050}
                              className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                              title="Bagi 50% Tunai & 50% Transfer BCA"
                            >
                              <span>⚖️ Split 50:50</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAddSplitRow('TRANSFER')}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                              title="Buka multi-pembayaran (split payment)"
                            >
                              <Layers className="w-3 h-3 text-indigo-600" />
                              <span>Multi-Bayar</span>
                            </button>
                          </div>
                          )}
                        </div>

                        <div className="grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPaymentMethod('TUNAI')}
                            className={`py-2 px-1 rounded-xl text-xs font-bold border transition-all flex flex-col items-center gap-1 cursor-pointer ${
                              paymentMethod === 'TUNAI'
                                ? 'bg-emerald-50 border-emerald-500 text-emerald-900 shadow-xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <Banknote className="w-4 h-4 text-emerald-600" />
                            <span className="text-[11px] truncate">Tunai</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setPaymentMethod('TRANSFER')}
                            className={`py-2 px-1 rounded-xl text-xs font-bold border transition-all flex flex-col items-center gap-1 cursor-pointer ${
                              paymentMethod === 'TRANSFER' || paymentMethod === 'TRANSFER_BCA'
                                ? 'bg-blue-50 border-blue-500 text-blue-900 shadow-xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <Landmark className="w-4 h-4 text-blue-600" />
                            <span className="text-[11px] truncate">Transfer</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setPaymentMethod('QRIS')}
                            disabled={qrisUnavailable}
                            className={`py-2 px-1 rounded-xl text-xs font-bold border transition-all flex flex-col items-center gap-1 cursor-pointer ${
                              paymentMethod === 'QRIS'
                                ? 'bg-cyan-50 border-cyan-500 text-cyan-900 shadow-xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                            } disabled:opacity-50 disabled:cursor-not-allowed`}
                          >
                            <QrCode className="w-4 h-4 text-cyan-600" />
                            <span className="text-[11px] truncate">Midtrans</span>
                          </button>

                        </div>
                      </div>

                      {paymentMethod === 'TUNAI' && (
                        <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                          <label className="text-xs font-bold text-slate-700 block">
                            Nominal Uang Tunai Diterima (Rp)
                          </label>

                          <div className="relative">
                            <span className="absolute left-3 top-2.5 text-slate-400 font-bold text-xs">
                              Rp
                            </span>
                            <input
                              type="text"
                              value={
                                cashTenderedInput
                                  ? formatRupiah(parseRupiahInput(cashTenderedInput)).replace(/^Rp\s*/i, '')
                                  : ''
                              }
                              onChange={(e) => setCashTenderedInput(e.target.value)}
                              placeholder="0"
                              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 font-mono text-base font-black focus:bg-white focus:border-emerald-600 focus:outline-none"
                            />
                          </div>

                          {/* Kembalian Display */}
                          <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-600">Kembalian Kasir:</span>
                            <span
                              className={`font-mono text-base font-black ${
                                isCashShort
                                  ? 'text-rose-600'
                                  : changeAmount > 0
                                  ? 'text-blue-700'
                                  : 'text-slate-800'
                              }`}
                            >
                              {isCashShort
                                ? `Kurang ${formatRupiah(chargeTarget - cashTenderedVal)}`
                                : formatRupiah(changeAmount)}
                            </span>
                          </div>
                        </div>
                      )}

                      {(paymentMethod === 'TRANSFER' || paymentMethod === 'TRANSFER_BCA') && (
                        <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs space-y-2.5 text-blue-950">
                          <div className="font-bold flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                              <Landmark className="w-4 h-4 text-blue-700" />
                              <span>Pilih Bank Tujuan Transfer:</span>
                            </div>
                            <span className="text-[10px] font-bold bg-blue-100 text-blue-800 px-2 py-0.5 rounded-md">
                              Bebas Biaya Admin
                            </span>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {bankOptions.map((bank) => (
                              <button
                                key={bank.id || bank.provider_name}
                                type="button"
                                onClick={() => setSelectedBank(bank.provider_name)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                                  selectedBank === bank.provider_name
                                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                    : 'bg-white text-blue-950 border-blue-200 hover:bg-blue-100/60'
                                }`}
                              >
                                {bank.provider_name}
                              </button>
                            ))}
                          </div>

                          <div className="pt-1 text-[11px] text-blue-800 flex items-center justify-between border-t border-blue-200/60">
                            <span>{transactionTag === 'dp' ? 'Nominal Transfer DP:' : 'Nominal Transfer Pas:'}</span>
                            <span className="font-mono font-bold">{formatRupiah(chargeTarget)}</span>
                          </div>
                        </div>
                      )}

                      {paymentMethod === 'QRIS' && (
                        <div className="rounded-xl border border-cyan-200 bg-cyan-50/70 p-3.5 text-xs space-y-3 text-cyan-950">
                          {/* Midtrans Payment Gateway (Pengganti EDC Fisik): QRIS Dinamis vs Snap (Kartu/VA/E-Wallet) */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-bold flex items-center gap-1.5">
                              <QrCode className="w-4 h-4 text-cyan-700 shrink-0" />
                              <span>Midtrans Gateway (Pengganti EDC):</span>
                            </div>
                            <span className="text-[10px] font-black bg-cyan-700 text-white px-2 py-0.5 rounded-md uppercase tracking-wider shrink-0">
                              {qrisFlowType === 'DYNAMIC' ? 'QRIS Dinamis' : 'Midtrans Snap'}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5 bg-cyan-100/70 p-1 rounded-xl">
                            <button
                              type="button"
                              onClick={() => setQrisFlowType('DYNAMIC')}
                              className={`py-2 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                                qrisFlowType === 'DYNAMIC'
                                  ? 'bg-white text-cyan-950 shadow-xs'
                                  : 'text-cyan-800 hover:text-cyan-950'
                              }`}
                            >
                              <QrCode className="w-3.5 h-3.5 text-cyan-600 shrink-0" />
                              <span>QRIS Dinamis</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setQrisFlowType('SNAP')}
                              className={`py-2 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                                qrisFlowType === 'SNAP'
                                  ? 'bg-white text-indigo-950 shadow-xs'
                                  : 'text-cyan-800 hover:text-cyan-950'
                              }`}
                            >
                              <CreditCard className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                              <span>Kartu / VA (Snap)</span>
                            </button>
                          </div>

                          {qrisFlowType === 'DYNAMIC' ? (
                            <div className="bg-white/95 p-3 rounded-xl border border-cyan-200 space-y-1.5">
                              <div className="flex items-start gap-2 text-cyan-900">
                                <div className="w-6 h-6 rounded-lg bg-cyan-100 flex items-center justify-center text-cyan-700 shrink-0 mt-0.5">
                                  <QrCode className="w-3.5 h-3.5" />
                                </div>
                                <div>
                                  <span className="font-extrabold text-[11px] block">
                                    QRIS Universal Otomatis (Midtrans Core API)
                                  </span>
                                  <p className="text-[10px] text-cyan-700 mt-0.5 leading-snug">
                                    Muncul 1 kode QRIS di layar dengan nominal terkunci pas. Pelanggan bebas scan dari m-banking (BCA, Mandiri, BRI, BNI) maupun e-wallet (GoPay, OVO, DANA, ShopeePay) — status lunas &amp; MDR terverifikasi otomatis.
                                  </p>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="bg-white/95 p-3 rounded-xl border border-indigo-200 space-y-1.5">
                              <div className="flex items-start gap-2 text-indigo-950">
                                <div className="w-6 h-6 rounded-lg bg-indigo-100 flex items-center justify-center text-indigo-700 shrink-0 mt-0.5">
                                  <CreditCard className="w-3.5 h-3.5" />
                                </div>
                                <div>
                                  <span className="font-extrabold text-[11px] block">
                                    Midtrans Snap — Pengganti Mesin EDC Fisik
                                  </span>
                                  <p className="text-[10px] text-indigo-800/90 mt-0.5 leading-snug">
                                    Menerima <strong>Kartu Kredit / Debit (Visa, Mastercard, JCB)</strong>, Virtual Account (BCA, Mandiri, BRI, BNI, Permata), GoPay, ShopeePay &amp; QRIS tanpa mesin EDC bank. Mendukung popup layar kasir maupun QR link ke HP pelanggan (mode Sandbox mendukung simulasi bayar dummy).
                                  </p>
                                </div>
                              </div>
                            </div>
                          )}

                          <div className="pt-2 border-t border-cyan-200/80 space-y-1.5 text-[11px]">
                            {!currentQrisSetting ? (
                              <div className="flex items-center justify-between text-cyan-900">
                                <span>Potongan MDR:</span>
                                <span className="font-mono font-bold">-</span>
                              </div>
                            ) : netPayable > qrisThreshold && qrisFeePct > 0 ? (
                              <div className="flex items-center justify-between text-cyan-900">
                                <span>Potongan MDR ({qrisFeePct}% beban toko):</span>
                                <span className="font-mono font-bold text-rose-600">
                                  -{formatRupiah(qrisFeeAmount)}
                                </span>
                              </div>
                            ) : (
                              <div className="text-emerald-700 font-medium">
                                ✓ Bebas Potongan MDR (Nominal di bawah batas minimal {formatRupiah(qrisThreshold)})
                              </div>
                            )}
                            <div className="flex items-center justify-between text-cyan-950 font-bold">
                              <span>Toko Menerima Bersih:</span>
                              <span className="font-mono text-emerald-700 text-xs font-black">
                                {formatRupiah(qrisNetReceived)}
                              </span>
                            </div>
                            <div className="text-[10px] text-cyan-700">
                              * Pelanggan tetap membayar nominal pas: <b className="font-mono">{formatRupiah(netPayable)}</b>
                            </div>
                          </div>
                        </div>
                      )}

                    </div>
                  ) : (
                    /* ================= SPLIT / MULTI-PAYMENT MODE ================= */
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-600 animate-pulse" />
                          <label className="text-xs font-black text-indigo-950 uppercase tracking-wider block">
                            Multi-Bayar (Split Payment)
                          </label>
                          <span className="text-[10px] font-bold font-mono px-1.5 py-0.2 bg-indigo-100 text-indigo-800 rounded-full">
                            {splitRows.length} Metode
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleSplit5050}
                            className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                            title="Bagi rata 50:50 Tunai dan Transfer"
                          >
                            <span>⚖️ 50:50</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddSplitRow('TRANSFER')}
                            className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Tambah</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsSplitMode(false);
                              setSplitRows([]);
                            }}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 border border-slate-200 text-slate-600 hover:text-rose-600 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                            title="Kembali ke pembayaran tunggal"
                          >
                            <X className="w-3 h-3" />
                            <span className="hidden sm:inline">Tunggal</span>
                          </button>
                        </div>
                      </div>

                      {/* Payment Rows List */}
                      <div className="space-y-2.5 max-h-[340px] overflow-y-auto custom-scrollbar pr-1">
                        {splitRows.map((row, idx) => {
                          return (
                            <div key={row.id || idx} className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 shrink-0">
                                  #{idx + 1}
                                </span>
                                <div className="grid grid-cols-3 gap-1 flex-1">
                                  {(['TUNAI', 'TRANSFER', 'QRIS'] as PaymentMethod[]).map((m) => {
                                    const isActive =
                                      (m === 'TRANSFER' && (row.method === 'TRANSFER' || row.method === 'TRANSFER_BCA')) ||
                                      row.method === m;
                                    return (
                                      <button
                                        key={m}
                                        type="button"
                                        disabled={m === 'QRIS' && qrisUnavailable}
                                        onClick={() =>
                                          handleUpdateSplitRow(idx, {
                                            method: m,
                                            provider_name: m === 'TRANSFER' ? (selectedBank || 'BCA') : m === 'QRIS' ? (selectedQris || 'BCA') : undefined,
                                          })
                                        }
                                        className={`py-1 px-1 rounded-lg text-[10.5px] font-bold transition-all border text-center cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                          isActive
                                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                        }`}
                                      >
                                        {m === 'TRANSFER' ? 'Transfer' : m === 'TUNAI' ? 'Tunai' : 'QRIS'}
                                      </button>
                                    );
                                  })}
                                </div>
                                {splitRows.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSplitRow(idx)}
                                    className="w-7 h-7 rounded-lg text-rose-500 hover:bg-rose-50 border border-transparent hover:border-rose-200 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                    title="Hapus baris metode ini"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>

                              {/* Sub-selectors */}
                              {(row.method === 'TRANSFER' || row.method === 'TRANSFER_BCA') && (
                                <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 p-2 rounded-lg border border-slate-200/80">
                                  <span className="text-[10px] font-bold text-slate-500 mr-1">Bank:</span>
                                  {bankOptions.map((b) => (
                                    <button
                                      key={b.provider_name}
                                      type="button"
                                      onClick={() => handleUpdateSplitRow(idx, { provider_name: b.provider_name })}
                                      className={`px-2 py-0.5 rounded text-[10px] font-bold border transition-all cursor-pointer ${
                                        (row.provider_name || selectedBank) === b.provider_name
                                          ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                      }`}
                                    >
                                      {b.provider_name}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {row.method === 'QRIS' && (
                                <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 p-2 rounded-lg border border-slate-200/80">
                                  <span className="text-[10px] font-bold text-slate-500 mr-1">QRIS:</span>
                                  {qrisOptions.map((q) => (
                                    <button
                                      key={q.provider_name}
                                      type="button"
                                      onClick={() => handleUpdateSplitRow(idx, { provider_name: q.provider_name })}
                                      className={`px-2 py-0.5 rounded text-[10px] font-bold border transition-all cursor-pointer ${
                                        (row.provider_name || selectedQris) === q.provider_name
                                          ? 'bg-cyan-600 text-white border-cyan-600 shadow-2xs'
                                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                      }`}
                                    >
                                      {q.provider_name}
                                    </button>
                                  ))}
                                </div>
                              )}


                              {/* Amount input for this line */}
                              <div className="flex items-center gap-2">
                                <div className="relative flex-1">
                                  <span className="absolute left-2.5 top-1.5 text-slate-400 font-bold text-xs">Rp</span>
                                  <input
                                    type="text"
                                    value={row.amount ? formatRupiah(row.amount).replace('Rp ', '') : ''}
                                    onChange={(e) => {
                                      const val = parseRupiahInput(e.target.value);
                                      handleUpdateSplitRow(idx, { amount: val });
                                    }}
                                    placeholder="0"
                                    className="w-full pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-slate-900 font-mono text-sm font-bold focus:bg-white focus:border-indigo-600 focus:outline-none"
                                  />
                                </div>
                                {splitRemaining > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const currentWithoutThis = splitRows.reduce((sum, r, i) => i === idx ? sum : sum + (Number(r.amount) || 0), 0);
                                      const rem = Math.max(0, netPayable - currentWithoutThis);
                                      handleUpdateSplitRow(idx, { amount: rem });
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[10.5px] font-bold whitespace-nowrap cursor-pointer transition-colors shrink-0"
                                    title="Isi dengan sisa tagihan yang belum terbayar"
                                  >
                                    + Sisa ({formatRupiah(splitRemaining)})
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Split Status Summary Card */}
                      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5 text-xs shadow-2xs">
                        <div className="flex items-center justify-between text-slate-600">
                          <span>Total Tagihan:</span>
                          <span className="font-mono font-bold text-slate-900">{formatRupiah(netPayable)}</span>
                        </div>
                        <div className="flex items-center justify-between text-slate-600">
                          <span>Total Terbayar:</span>
                          <span className="font-mono font-black text-indigo-700">{formatRupiah(totalSplitPaid)}</span>
                        </div>
                        {splitRemaining > 0 ? (
                          <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between font-bold text-rose-600">
                            <span>⚠️ Masih Kurang:</span>
                            <span className="font-mono">{formatRupiah(splitRemaining)}</span>
                          </div>
                        ) : (
                          <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between font-bold text-emerald-700">
                            <span>✓ Status Pelunasan:</span>
                            <span>Lunas Pas</span>
                          </div>
                        )}
                        {splitChange > 0 && (
                          <div className="flex items-center justify-between font-bold text-blue-700">
                            <span>Kembalian Tunai:</span>
                            <span className="font-mono">{formatRupiah(splitChange)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer Modal Actions */}
            <div className="pt-4 border-t border-slate-200 space-y-2">
              {transactionTag !== 'bon' && (providersPending || qrisOptions.length === 0) && (
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                  <span>
                    {paymentOptions.error
                      ? `Gagal memuat provider pembayaran: ${paymentOptions.error}`
                      : paymentOptions.loading
                      ? 'Memuat provider pembayaran dari server...'
                      : 'Belum ada provider QRIS aktif; QRIS tidak dapat dipakai.'}
                  </span>
                  <button
                    type="button"
                    onClick={paymentOptions.reload}
                    className="px-2 py-0.5 rounded border border-amber-300 bg-white hover:bg-amber-100 cursor-pointer shrink-0"
                  >
                    Muat ulang
                  </button>
                </div>
              )}
              {settledWarning && <div className="text-[11px] font-semibold text-amber-700">{settledWarning}</div>}
              {submitError && <div className="text-[11px] font-semibold text-rose-700">{submitError}</div>}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleParkAndClose}
                  className="py-3 px-3 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shrink-0"
                  title="Tahan transaksi ini ke antrian pit servis"
                >
                  <Clock className="w-4 h-4 text-amber-700" />
                  <span className="hidden sm:inline">Tahan (Park)</span>
                </button>

                <button
                  type="button"
                  onClick={handleFinalSubmit}
                  disabled={isSubmitDisabled}
                  className={`flex-1 py-3 px-4 rounded-xl text-white font-black text-sm shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    transactionTag === 'bon'
                      ? 'bg-violet-600 hover:bg-violet-700 shadow-violet-600/20'
                      : transactionTag === 'dp'
                      ? 'bg-cyan-600 hover:bg-cyan-700 shadow-cyan-600/20'
                      : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/20'
                  }`}
                >
                  <Check className="w-4 h-4" />
                  <span>
                    {transactionTag === 'bon'
                      ? `Simpan Faktur BON / Piutang (${formatRupiah(netPayable)})`
                      : transactionTag === 'dp'
                      ? paymentMethod === 'QRIS'
                        ? qrisFlowType === 'SNAP'
                          ? `Bayar DP via Snap (${formatRupiah(dpAmount)})`
                          : `Bayar DP via QRIS (${formatRupiah(dpAmount)})`
                        : `Simpan Transaksi DP (${formatRupiah(dpAmount)})`
                      : isSplitMode
                      ? `Selesaikan Multi-Bayar (${formatRupiah(totalSplitPaid)})`
                      : paymentMethod === 'QRIS'
                      ? qrisFlowType === 'SNAP'
                        ? `Buka Midtrans Snap / EDC (${formatRupiah(netPayable)})`
                        : `Tampilkan QRIS Midtrans (${formatRupiah(netPayable)})`
                      : `Selesaikan Transaksi (${formatRupiah(netPayable)})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Dynamic QRIS Midtrans Gateway Modal */}
      <QrisDynamicModal
        isOpen={isQrisModalOpen}
        onClose={() => setIsQrisModalOpen(false)}
        orderId={qrisOrderId}
        grossAmount={chargeTarget}
        customerName={effectiveCreditName || customerName || vehiclePlate}
        onSuccess={handleQrisPaymentSuccess}
      />

      {/* Midtrans Snap (Pengganti EDC: Kartu Kredit/Debit, VA, E-Wallet, QRIS) Modal */}
      <MidtransSnapModal
        isOpen={isSnapModalOpen}
        onClose={() => setIsSnapModalOpen(false)}
        orderId={qrisOrderId}
        grossAmount={chargeTarget}
        customerName={effectiveCreditName || customerName || vehiclePlate}
        onSuccess={handleQrisPaymentSuccess}
      />
    </div>
  );
};
