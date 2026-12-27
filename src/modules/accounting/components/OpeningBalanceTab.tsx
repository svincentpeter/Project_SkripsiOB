import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  BookMarked,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Factory,
  Landmark,
  ListTree,
  Package,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  OpeningBalanceSummary,
  OpeningInventoryDocument,
  OpeningReceivable,
  ProductItem,
  SupplierItem,
} from '../../../shared/types';
import { accountingApi, inventoryApi } from '../../../services/api';
import type { ApiJournal } from '../../../services/api';
import type { ApiPurchase } from '../../../services/api/inventoryMappers';
import { localDate } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { MoneyInput, useDialog, useToast } from '../../../shared/components';
import { useServerData } from '../hooks/useServerData';
import { OpeningSyncPanel } from './OpeningSyncPanel';
import { ServerStatus } from './ServerStatus';

export type OpeningSubTab = 'sync' | 'accounts' | 'inventory' | 'receivables' | 'payables';

interface OpeningBalanceTabProps {
  refreshKey?: number;
  isOwner?: boolean;
  initialSubTab?: OpeningSubTab;
  products: ProductItem[];
  suppliers: SupplierItem[];
  onLedgerChanged?: (journals: ApiJournal[]) => void;
  onProductsChanged?: () => void;
  onPayablesChanged?: () => void;
  onNavigateToTrialBalance?: () => void;
  onNavigateToLedger?: (accountCode: string) => void;
  onNavigateToAccounts?: () => void;
  onNavigateToReceivables?: () => void;
  onNavigateToPayables?: () => void;
  onNavigateToFixedAssets?: () => void;
}

const SUB_TABS: { id: OpeningSubTab; label: string; code: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'sync', label: 'Sinkron ke COA (Terpadu)', code: '1 JURNAL', icon: RefreshCw },
  { id: 'accounts', label: 'Neraca Awal Akun', code: 'COA', icon: Landmark },
  { id: 'inventory', label: 'Persediaan Awal', code: '1-104 FIFO', icon: Package },
  { id: 'receivables', label: 'Piutang Awal', code: '1-103 AR', icon: Users },
  { id: 'payables', label: 'Utang Awal', code: '2-101 AP', icon: CreditCard },
];

const GROUP_LABELS: Record<'ASSET' | 'LIABILITY' | 'EQUITY', string> = {
  ASSET: '1 — Aset (Harta Lancar & Aset Tetap)',
  LIABILITY: '2 — Liabilitas (Kewajiban)',
  EQUITY: '3 — Ekuitas (Modal & Laba Ditahan)',
};

const REF_LABELS: Record<string, string> = {
  ACCOUNT_OPENING: 'SALDO AWAL AKUN',
  OPENING_BALANCE: 'SALDO AWAL PERSEDIAAN',
  RECEIVABLE_OPENING: 'SALDO AWAL PIUTANG',
  PAYABLE_OPENING: 'SALDO AWAL UTANG',
  OPENING_REVERSAL: 'PEMBATALAN SALDO AWAL',
};

interface InventoryDraftLine {
  key: string;
  product_id: string;
  quantity: number;
  unit_cost: number;
}

interface PayableDraftLine {
  key: string;
  supplier_id: string;
  supplier_name: string;
  supplier_invoice: string;
  due_date: string;
  amount: number;
  notes: string;
}

const makeInvLine = (): InventoryDraftLine => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  product_id: '',
  quantity: 1,
  unit_cost: 0,
});

const makePayableLine = (): PayableDraftLine => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  supplier_id: '',
  supplier_name: '',
  supplier_invoice: '',
  due_date: '',
  amount: 0,
  notes: '',
});

/** Picker produk dengan pencarian cepat untuk ratusan SKU ban. */
const ProductSearchPicker: React.FC<{
  products: ProductItem[];
  value: string;
  onChange: (productId: string) => void;
}> = ({ products, value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(() => products.find((p) => String(p.id) === value), [products, value]);
  const matches = useMemo(() => {
    const q = query.toLowerCase().trim();
    const list = q
      ? products.filter(
          (p) =>
            p.product_name.toLowerCase().includes(q) ||
            (p.product_code ?? '').toLowerCase().includes(q) ||
            (p.product_size ?? '').toLowerCase().includes(q) ||
            (p.brand ?? '').toLowerCase().includes(q),
        )
      : products;
    return list.slice(0, 40);
  }, [products, query]);

  return (
    <div className="relative">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={open ? query : selected ? `${selected.product_code ? `${selected.product_code} — ` : ''}${selected.product_name}${selected.product_size ? ` (${selected.product_size})` : ''}` : ''}
          placeholder="Ketik nama, kode, merek, atau ukuran ban..."
          onFocus={() => {
            setOpen(true);
            setQuery('');
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 160)}
          className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-blue-600 outline-none"
        />
      </div>
      {open && (
        <div className="absolute z-30 mt-1 w-full max-h-56 overflow-y-auto bg-white border border-slate-300 rounded-xl shadow-lg divide-y divide-slate-100">
          {matches.length === 0 ? (
            <div className="px-3 py-2.5 text-[11px] text-slate-400">Produk tidak ditemukan.</div>
          ) : (
            matches.map((p) => (
              <button
                key={p.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(String(p.id));
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-2 hover:bg-blue-50 text-xs flex items-center justify-between gap-2 cursor-pointer ${
                  String(p.id) === value ? 'bg-blue-50/70 font-bold text-blue-900' : 'text-slate-800'
                }`}
              >
                <div className="min-w-0">
                  <span className="block truncate font-semibold">
                    {p.product_name} {p.product_size ? `(${p.product_size})` : ''}
                  </span>
                  <span className="text-[10px] text-slate-500 font-mono">
                    {p.product_code ?? '-'} · {p.brand} · Stok saat ini: {p.product_quantity}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-slate-600 shrink-0 tabular-nums">
                  HPP {formatRupiah(p.product_cost)}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export const OpeningBalanceTab: React.FC<OpeningBalanceTabProps> = ({
  refreshKey = 0,
  isOwner = false,
  initialSubTab = 'sync',
  products,
  suppliers,
  onLedgerChanged,
  onProductsChanged,
  onPayablesChanged,
  onNavigateToTrialBalance,
  onNavigateToLedger,
  onNavigateToAccounts,
  onNavigateToReceivables,
  onNavigateToPayables,
  onNavigateToFixedAssets,
}) => {
  const toast = useToast();
  const dialog = useDialog();
  const [subTab, setSubTab] = useState<OpeningSubTab>(initialSubTab);
  const [localVersion, setLocalVersion] = useState(0);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const summaryReq = useServerData<OpeningBalanceSummary>(
    () => accountingApi.openingBalanceSummary(),
    [refreshKey, localVersion],
    { cacheKey: `accounting:opening-summary:v${refreshKey}:${localVersion}` },
  );
  const invDocsReq = useServerData<OpeningInventoryDocument[]>(
    () => accountingApi.listOpeningInventory(),
    [subTab === 'inventory', refreshKey, localVersion],
    {
      enabled: subTab === 'inventory',
      cacheKey: `accounting:opening-inventory:v${refreshKey}:${localVersion}`,
    },
  );
  const receivablesReq = useServerData<OpeningReceivable[]>(
    () => accountingApi.listOpeningReceivables(),
    [subTab === 'receivables', refreshKey, localVersion],
    {
      enabled: subTab === 'receivables',
      cacheKey: `accounting:opening-receivables-list:v${refreshKey}:${localVersion}`,
    },
  );
  const payablesReq = useServerData<ApiPurchase[]>(
    () => accountingApi.listOpeningPayables(),
    [subTab === 'payables', refreshKey, localVersion],
    {
      enabled: subTab === 'payables',
      cacheKey: `accounting:opening-payables-list:v${refreshKey}:${localVersion}`,
    },
  );

  const summary = summaryReq.data;
  const refreshAll = () => setLocalVersion((v) => v + 1);

  // =========================================================================
  // Tanggal Cut-Over Terpadu (1 tanggal bersama untuk seluruh tab saldo awal)
  // =========================================================================
  const [cutoverDate, setCutoverDate] = useState(localDate());
  const [cutoverInitialized, setCutoverInitialized] = useState(false);

  useEffect(() => {
    if (summary?.cutover_date && !cutoverInitialized) {
      setCutoverDate(summary.cutover_date);
      setCutoverInitialized(true);
    }
  }, [summary?.cutover_date, cutoverInitialized]);

  // =========================================================================
  // 1. State: Neraca Awal Akun (COA) — Mode Otomatis vs Manual Modal 3-101
  // =========================================================================
  const [accNotes, setAccNotes] = useState('');
  const [accValues, setAccValues] = useState<Record<string, number | undefined>>({});
  const [capitalMode, setCapitalMode] = useState<'auto' | 'manual'>('auto');
  const [manualCapital, setManualCapital] = useState<number>(0);
  const [accSubmitting, setAccSubmitting] = useState(false);

  const directInputAccounts = useMemo(
    () => (summary?.accounts ?? []).filter((a) => a.can_direct_input),
    [summary],
  );

  const inputTotals = useMemo(() => {
    let debit = 0;
    let credit = 0;
    for (const acc of directInputAccounts) {
      const val = accValues[acc.account_code] ?? 0;
      if (!val) continue;
      const onDebit = (acc.normal_balance === 'DEBIT') === (val > 0);
      if (onDebit) debit += Math.abs(val);
      else credit += Math.abs(val);
    }
    const autoCapital = Math.round((debit - credit) * 100) / 100;
    const effectiveCapital = capitalMode === 'manual' ? manualCapital : autoCapital;
    const finalDebit = debit + (effectiveCapital < 0 ? Math.abs(effectiveCapital) : 0);
    const finalCredit = credit + (effectiveCapital > 0 ? effectiveCapital : 0);
    const diff = Math.round((finalDebit - finalCredit) * 100) / 100;
    return { debit, credit, autoCapital, effectiveCapital, finalDebit, finalCredit, diff };
  }, [directInputAccounts, accValues, capitalMode, manualCapital]);

  const hasAccountInput = useMemo(
    () => directInputAccounts.some((a) => (accValues[a.account_code] ?? 0) !== 0),
    [directInputAccounts, accValues],
  );

  const handleSubmitAccounts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasAccountInput || !summary) return;
    if (capitalMode === 'manual' && Math.abs(inputTotals.diff) >= 0.005) {
      toast.warning('Neraca Awal Belum Seimbang', `Selisih Debit − Kredit masih ${formatRupiah(Math.abs(inputTotals.diff))}.`);
      return;
    }
    setAccSubmitting(true);
    try {
      const cleaned: Record<string, number> = {};
      for (const acc of directInputAccounts) {
        const val = accValues[acc.account_code];
        if (val !== undefined && val !== 0) cleaned[acc.account_code] = val;
      }
      const journal = await accountingApi.postOpeningBalance({
        date: cutoverDate,
        allow_additional: summary.has_account_opening,
        notes: accNotes.trim() || undefined,
        manual_capital: capitalMode === 'manual' ? manualCapital : undefined,
        balances: cleaned,
      });
      setAccValues({});
      setManualCapital(0);
      setAccNotes('');
      onLedgerChanged?.([journal]);
      refreshAll();
      toast.success('Neraca Awal Akun Dibukukan', `Jurnal ${journal.entry_number} tersimpan dan langsung tampil di Neraca Saldo & Buku Besar.`);
    } catch (err) {
      toast.error('Saldo Awal Ditolak Server', err instanceof Error ? err.message : 'Gagal membukukan saldo awal.');
    } finally {
      setAccSubmitting(false);
    }
  };

  const handleVoidAccountJournal = async (entryNumber: string) => {
    const reason = await dialog.prompt({
      title: `Batalkan (Void) Saldo Awal ${entryNumber}`,
      message: 'Sistem akan membuat jurnal pembalik bertanggal cut-over agar saldo kembali Rp 0 dengan jejak audit lengkap.',
      placeholder: 'Contoh: Salah ketik nominal kas awal',
      confirmLabel: 'Batalkan Saldo Awal',
      cancelLabel: 'Tutup',
      tone: 'danger',
      required: true,
    });
    if (!reason || reason.trim().length < 5) {
      if (reason !== null) toast.warning('Alasan Terlalu Singkat', 'Isi alasan pembatalan minimal 5 karakter.');
      return;
    }
    try {
      const rev = await accountingApi.voidOpeningAccount(entryNumber, reason.trim());
      onLedgerChanged?.([rev]);
      refreshAll();
      toast.success('Saldo Awal Dibatalkan', `Jurnal pembalik ${rev.entry_number} telah dibukukan.`);
    } catch (err) {
      toast.error('Pembatalan Ditolak', err instanceof Error ? err.message : 'Gagal membatalkan saldo awal.');
    }
  };

  // =========================================================================
  // 2. State: Persediaan Awal (1-104 FIFO)
  // =========================================================================
  const [invNotes, setInvNotes] = useState('');
  const [invLines, setInvLines] = useState<InventoryDraftLine[]>([makeInvLine()]);
  const [invSubmitting, setInvSubmitting] = useState(false);
  const [syncFifoSubmitting, setSyncFifoSubmitting] = useState(false);
  const [expandedInvRefs, setExpandedInvRefs] = useState<Record<string, boolean>>({});

  const activeProducts = useMemo(
    () => products.filter((p) => p.is_active !== false).sort((a, b) => a.product_name.localeCompare(b.product_name)),
    [products],
  );

  const invTotal = useMemo(
    () => invLines.reduce((sum, l) => sum + Math.max(0, l.quantity) * Math.max(0, l.unit_cost), 0),
    [invLines],
  );

  const handleProductPick = (lineKey: string, productId: string) => {
    const picked = activeProducts.find((p) => String(p.id) === productId);
    setInvLines((prev) =>
      prev.map((l) =>
        l.key === lineKey
          ? { ...l, product_id: productId, unit_cost: picked && picked.product_cost > 0 ? picked.product_cost : l.unit_cost }
          : l,
      ),
    );
  };

  const handleSubmitInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = invLines.filter((l) => l.product_id && l.quantity > 0 && l.unit_cost > 0);
    if (valid.length === 0) {
      toast.warning('Data Belum Lengkap', 'Pilih produk, isi qty (≥ 1), dan HPP satuan (> Rp 0).');
      return;
    }
    setInvSubmitting(true);
    try {
      const res = await accountingApi.postOpeningInventory({
        date: cutoverDate,
        notes: invNotes.trim() || undefined,
        items: valid.map((l) => ({
          product_id: Number(l.product_id),
          quantity: Math.floor(l.quantity),
          unit_cost: l.unit_cost,
        })),
      });
      setInvLines([makeInvLine()]);
      setInvNotes('');
      onLedgerChanged?.([res.journal]);
      onProductsChanged?.();
      refreshAll();
      toast.success(
        'Saldo Awal Persediaan Dibukukan',
        `${res.reference} senilai ${formatRupiah(res.total_value)} masuk ke batch FIFO dan akun 1-104.`,
      );
    } catch (err) {
      toast.error('Gagal Simpan Persediaan Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setInvSubmitting(false);
    }
  };

  const handleVoidInventoryDoc = async (reference: string) => {
    const reason = await dialog.prompt({
      title: `Batalkan (Void) Persediaan Awal ${reference}`,
      message: 'Stok batch FIFO dari dokumen ini akan dinolkan dan jurnal pembalik Dr 3-101 / Cr 1-104 akan dibukukan (hanya bila seluruh unit belum terjual).',
      placeholder: 'Contoh: Salah input qty atau HPP satuan awal',
      confirmLabel: 'Batalkan Persediaan Awal',
      cancelLabel: 'Tutup',
      tone: 'danger',
      required: true,
    });
    if (!reason || reason.trim().length < 5) {
      if (reason !== null) toast.warning('Alasan Terlalu Singkat', 'Isi alasan pembatalan minimal 5 karakter.');
      return;
    }
    try {
      const res = await accountingApi.voidOpeningInventory(reference, reason.trim());
      onLedgerChanged?.([res.journal]);
      onProductsChanged?.();
      refreshAll();
      toast.success('Persediaan Awal Dibatalkan', `${reference} dibalik lewat jurnal ${res.journal.entry_number}.`);
    } catch (err) {
      toast.error('Pembatalan Ditolak', err instanceof Error ? err.message : 'Gagal membatalkan persediaan awal.');
    }
  };

  const handleSyncFifoGap = async () => {
    setSyncFifoSubmitting(true);
    try {
      const res = await inventoryApi.postOpeningBalance(cutoverDate);
      if (res.journal) onLedgerChanged?.([res.journal]);
      onProductsChanged?.();
      refreshAll();
      toast.success('FIFO Tersinkronisasi', 'Selisih nilai FIFO fisik telah dibukukan ke akun 1-104 & 3-101.');
    } catch (err) {
      toast.error('Sinkronisasi FIFO Gagal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setSyncFifoSubmitting(false);
    }
  };

  // =========================================================================
  // 3. State: Piutang Awal (1-103 AR) — Pure Setup + Void
  // =========================================================================
  const [recCustomer, setRecCustomer] = useState('');
  const [recPhone, setRecPhone] = useState('');
  const [recInvoice, setRecInvoice] = useState('');
  const [recDueDate, setRecDueDate] = useState('');
  const [recAmount, setRecAmount] = useState(0);
  const [recNotes, setRecNotes] = useState('');
  const [recSubmitting, setRecSubmitting] = useState(false);

  const handleSubmitReceivable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recCustomer.trim() || recAmount <= 0) return;
    setRecSubmitting(true);
    try {
      const res = await accountingApi.createOpeningReceivable({
        customer_name: recCustomer.trim(),
        customer_phone: recPhone.trim() || undefined,
        invoice_number: recInvoice.trim() || undefined,
        receivable_date: cutoverDate,
        due_date: recDueDate || undefined,
        amount: recAmount,
        notes: recNotes.trim() || undefined,
      });
      setRecCustomer('');
      setRecPhone('');
      setRecInvoice('');
      setRecDueDate('');
      setRecAmount(0);
      setRecNotes('');
      onLedgerChanged?.([res.journal]);
      refreshAll();
      toast.success(
        'Saldo Awal Piutang Dibukukan',
        `${res.receivable.receivable_number} (${res.receivable.customer_name}) masuk ke 1-103 & Pembantu Piutang.`,
      );
    } catch (err) {
      toast.error('Gagal Simpan Piutang Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setRecSubmitting(false);
    }
  };

  const handleVoidReceivable = async (r: OpeningReceivable) => {
    const reason = await dialog.prompt({
      title: `Batalkan (Void) Piutang Awal ${r.receivable_number}`,
      message: `Piutang atas nama ${r.customer_name} sebesar ${formatRupiah(r.total_amount)} akan dibatalkan via jurnal pembalik Dr 3-101 / Cr 1-103.`,
      placeholder: 'Contoh: Salah ketik nominal tagihan lama',
      confirmLabel: 'Batalkan Piutang Awal',
      cancelLabel: 'Tutup',
      tone: 'danger',
      required: true,
    });
    if (!reason || reason.trim().length < 5) {
      if (reason !== null) toast.warning('Alasan Terlalu Singkat', 'Isi alasan pembatalan minimal 5 karakter.');
      return;
    }
    try {
      const res = await accountingApi.voidOpeningReceivable(r.id, reason.trim());
      onLedgerChanged?.([res.journal]);
      refreshAll();
      toast.success('Piutang Awal Dibatalkan', `${r.receivable_number} dibalik (${res.journal.entry_number}).`);
    } catch (err) {
      toast.error('Pembatalan Ditolak', err instanceof Error ? err.message : 'Gagal membatalkan piutang awal.');
    }
  };

  // =========================================================================
  // 4. State: Utang Awal (2-101 AP) — Pure Setup Multi-Baris + Void
  // =========================================================================
  const [payLines, setPayLines] = useState<PayableDraftLine[]>([makePayableLine()]);
  const [paySubmitting, setPaySubmitting] = useState(false);

  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.is_active !== false).sort((a, b) => a.supplier_name.localeCompare(b.supplier_name)),
    [suppliers],
  );

  const payDraftTotal = useMemo(
    () => payLines.reduce((s, l) => s + Math.max(0, l.amount), 0),
    [payLines],
  );

  const handleSubmitPayablesBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = payLines.filter((l) => (l.supplier_id || l.supplier_name.trim()) && l.amount > 0);
    if (valid.length === 0) {
      toast.warning('Data Belum Lengkap', 'Pilih supplier (atau ketik nama manual) dan isi nominal utang > Rp 0.');
      return;
    }
    setPaySubmitting(true);
    try {
      const res = await accountingApi.createOpeningPayablesBatch({
        payable_date: cutoverDate,
        items: valid.map((l) => ({
          supplier_id: l.supplier_id ? Number(l.supplier_id) : undefined,
          supplier_name: !l.supplier_id ? l.supplier_name.trim() : undefined,
          supplier_invoice: l.supplier_invoice.trim() || undefined,
          due_date: l.due_date || undefined,
          amount: l.amount,
          notes: l.notes.trim() || undefined,
        })),
      });
      setPayLines([makePayableLine()]);
      onLedgerChanged?.(res.journals);
      onPayablesChanged?.();
      refreshAll();
      toast.success(
        'Saldo Awal Utang Dibukukan',
        `${res.purchases.length} faktur utang awal (${formatRupiah(payDraftTotal)}) masuk ke 2-101 & Pembantu Hutang.`,
      );
    } catch (err) {
      toast.error('Gagal Simpan Utang Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleVoidPayable = async (p: ApiPurchase) => {
    const reason = await dialog.prompt({
      title: `Batalkan (Void) Utang Awal ${p.purchase_number}`,
      message: `Faktur utang awal ${p.supplier_name} sebesar ${formatRupiah(Number(p.total_amount))} akan dibatalkan via jurnal pembalik Dr 2-101 / Cr 3-101.`,
      placeholder: 'Contoh: Salah pilih supplier atau nominal faktur',
      confirmLabel: 'Batalkan Utang Awal',
      cancelLabel: 'Tutup',
      tone: 'danger',
      required: true,
    });
    if (!reason || reason.trim().length < 5) {
      if (reason !== null) toast.warning('Alasan Terlalu Singkat', 'Isi alasan pembatalan minimal 5 karakter.');
      return;
    }
    try {
      const res = await accountingApi.voidOpeningPayable(p.id, reason.trim());
      onLedgerChanged?.([res.journal]);
      onPayablesChanged?.();
      refreshAll();
      toast.success('Utang Awal Dibatalkan', `${p.purchase_number} dibalik (${res.journal.entry_number}).`);
    } catch (err) {
      toast.error('Pembatalan Ditolak', err instanceof Error ? err.message : 'Gagal membatalkan utang awal.');
    }
  };

  const inputCls =
    'w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-none';

  return (
    <div className="space-y-4">
      {/* Header + Tanggal Cut-Over Terpadu + Persamaan Akuntansi */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
              <Landmark className="w-4 h-4 text-blue-700" />
              <span>Setup Saldo Awal / Neraca Awal (Cut-Over SAK EMKM)</span>
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5 max-w-3xl leading-relaxed">
              Halaman ini khusus untuk <strong>setup posisi awal</strong> pada 1 tanggal cut-over. Pelunasan operasional dilakukan di menu{' '}
              <strong>Pembantu Piutang</strong> dan <strong>Pembantu Hutang</strong>; Aset Tetap dikelola melalui <strong>Register Aset Tetap</strong>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onNavigateToAccounts && (
              <button
                type="button"
                onClick={onNavigateToAccounts}
                className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ListTree className="w-3.5 h-3.5" />
                <span>Daftar Akun (COA)</span>
              </button>
            )}
            {onNavigateToTrialBalance && (
              <button
                type="button"
                onClick={onNavigateToTrialBalance}
                className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Scale className="w-3.5 h-3.5" />
                <span>Cek Neraca Saldo</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Unified Cut-Over Date Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-blue-50/60 border border-blue-200/80 text-xs">
          <div className="flex items-center gap-2.5">
            <Calendar className="w-4 h-4 text-blue-700 shrink-0" />
            <div>
              <span className="font-extrabold text-blue-950 block">Tanggal Cut-Over Saldo Awal</span>
              <span className="text-[11px] text-blue-900/80">
                {summary?.cutover_date
                  ? `Tanggal cut-over tercatat: ${formatDateIndo(summary.cutover_date)}. Disarankan seluruh saldo awal (Akun, Persediaan, Piutang, Utang) memakai tanggal yang sama.`
                  : 'Tetapkan 1 tanggal mulai pembukuan sistem (mis. tanggal 1 awal bulan).'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              aria-label="Tanggal cut-over saldo awal"
              value={cutoverDate}
              max={localDate()}
              onChange={(e) => e.target.value && setCutoverDate(e.target.value)}
              className="px-3 py-1.5 text-xs font-bold border border-blue-300 rounded-lg bg-white text-slate-900"
            />
            {summary?.cutover_date && cutoverDate !== summary.cutover_date && (
              <button
                type="button"
                onClick={() => setCutoverDate(summary.cutover_date!)}
                className="px-2.5 py-1.5 text-[11px] font-bold text-blue-800 bg-white hover:bg-blue-100 border border-blue-300 rounded-lg cursor-pointer"
              >
                Samakan ({formatDateIndo(summary.cutover_date)})
              </button>
            )}
          </div>
        </div>

        <ServerStatus loading={summaryReq.loading && !summary} error={summaryReq.error} onRetry={summaryReq.reload} />

        {summary && (
          <>
            {/* Persamaan Akuntansi KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Aset Awal</span>
                <span className="text-sm sm:text-base font-black font-mono tabular-nums text-slate-900">
                  {formatRupiah(summary.totals.total_assets)}
                </span>
                <span className="text-[10px] text-slate-500 block mt-0.5">Kas, Bank, Piutang, Persediaan, Aset Tetap</span>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Liabilitas Awal</span>
                <span className="text-sm sm:text-base font-black font-mono tabular-nums text-amber-800">
                  {formatRupiah(summary.totals.total_liabilities)}
                </span>
                <span className="text-[10px] text-slate-500 block mt-0.5">Utang Dagang Supplier &amp; Kewajiban Lain</span>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Ekuitas Awal</span>
                <span className="text-sm sm:text-base font-black font-mono tabular-nums text-emerald-700">
                  {formatRupiah(summary.totals.total_equity)}
                </span>
                <span className="text-[10px] text-slate-500 block mt-0.5">Modal Pemilik (3-101) &amp; Laba Ditahan</span>
              </div>
              <div
                className={`border rounded-xl p-3 ${
                  summary.totals.is_balanced
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider flex items-center gap-1">
                  {summary.totals.is_balanced ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                  <span>Neraca Awal</span>
                </span>
                <span className="text-sm sm:text-base font-black font-mono tabular-nums block mt-0.5">
                  {formatRupiah(summary.totals.opening_debit)}
                </span>
                <span className="text-[10px] font-semibold block mt-0.5">
                  {summary.totals.is_balanced
                    ? 'Seimbang: Debit = Kredit'
                    : `Selisih ${formatRupiah(summary.totals.difference)}`}
                </span>
              </div>
            </div>

            {/* 4 Sub-Tab Switcher */}
            <div className="flex flex-wrap items-center gap-1.5 p-1.5 bg-slate-100 border border-slate-200 rounded-xl text-xs">
              {SUB_TABS.map((t) => {
                const Icon = t.icon;
                const active = subTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSubTab(t.id)}
                    className={`px-3 py-2 rounded-lg border font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                        active ? 'bg-blue-500 text-white' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {t.code}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* =================================================================== */}
      {/* SUB-TAB 0: ALUR TERPADU → TOMBOL SINKRON KE COA (1 JURNAL PEMBUKA)  */}
      {/* =================================================================== */}
      {subTab === 'sync' && (
        <OpeningSyncPanel
          cutoverDate={cutoverDate}
          onCutoverDateChange={setCutoverDate}
          products={products}
          suppliers={suppliers}
          summary={summary}
          refreshKey={refreshKey + localVersion}
          onSubledgerSaved={() => {
            onProductsChanged?.();
            onPayablesChanged?.();
            refreshAll();
          }}
          onSynced={(journal) => {
            if (journal) onLedgerChanged?.([journal]);
            onProductsChanged?.();
            onPayablesChanged?.();
            refreshAll();
          }}
          onNavigateToTrialBalance={onNavigateToTrialBalance}
          onNavigateToReceivables={onNavigateToReceivables}
          onNavigateToPayables={onNavigateToPayables}
        />
      )}

      {/* =================================================================== */}
      {/* SUB-TAB 1: NERACA AWAL AKUN (COA)                                   */}
      {/* =================================================================== */}
      {summary && subTab === 'accounts' && (
        <form onSubmit={handleSubmitAccounts} className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h4 className="font-extrabold text-sm text-slate-900">Neraca Awal Akun COA (Aset, Liabilitas, Ekuitas)</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Akun kontrol buku pembantu (Persediaan, Piutang, Utang, Aset Tetap) terhubung langsung ke sub-ledger masing-masing. Prive (3-103) tidak masuk saldo awal.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setCapitalMode('auto')}
                className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                  capitalMode === 'auto' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Modal 3-101 Otomatis
              </button>
              <button
                type="button"
                onClick={() => {
                  setCapitalMode('manual');
                  setManualCapital(inputTotals.autoCapital);
                }}
                className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                  capitalMode === 'manual' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Input Manual (Debit = Kredit)
              </button>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[880px] text-xs">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3 text-left w-24">Kode COA</th>
                  <th className="py-2.5 px-3 text-left">Nama Akun Neraca</th>
                  <th className="py-2.5 px-3 text-right w-32 bg-blue-50/40">Tercatat (Dr)</th>
                  <th className="py-2.5 px-3 text-right w-32 bg-blue-50/40">Tercatat (Cr)</th>
                  <th className="py-2.5 px-3 text-right w-36">Buku Besar Kini</th>
                  <th className="py-2.5 px-3 text-right w-56">Input Saldo Awal ({formatDateIndo(cutoverDate)})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(['ASSET', 'LIABILITY', 'EQUITY'] as const).map((groupType) => {
                  const groupRows = summary.accounts.filter((a) => a.account_type === groupType);
                  if (groupRows.length === 0) return null;
                  return (
                    <React.Fragment key={groupType}>
                      <tr className="bg-slate-100/80 font-extrabold text-slate-700 text-[11px]">
                        <td colSpan={6} className="py-2 px-3">
                          {GROUP_LABELS[groupType]}
                        </td>
                      </tr>
                      {groupRows.map((acc) => (
                        <tr key={acc.account_code} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 font-mono font-bold text-slate-900">
                            {onNavigateToLedger ? (
                              <button
                                type="button"
                                onClick={() => onNavigateToLedger(acc.account_code)}
                                className="text-blue-700 hover:underline cursor-pointer"
                                title="Buka Buku Besar akun ini"
                              >
                                {acc.account_code}
                              </button>
                            ) : (
                              acc.account_code
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span className="font-semibold text-slate-800">{acc.account_name}</span>
                            <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                              ({acc.normal_balance === 'DEBIT' ? 'D' : 'K'})
                            </span>
                            {acc.is_balancing_equity && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                {capitalMode === 'auto' ? 'Penyeimbang Otomatis' : 'Input Manual'}
                              </span>
                            )}
                            {acc.account_code === '3-102' && (
                              <span className="block text-[10px] text-slate-400">Isi negatif jika akumulasi rugi.</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 bg-blue-50/20">
                            {acc.opening_debit > 0 ? formatRupiah(acc.opening_debit) : '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 bg-blue-50/20">
                            {acc.opening_credit > 0 ? formatRupiah(acc.opening_credit) : '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                            {acc.ledger_balance !== 0 ? formatRupiah(acc.ledger_balance) : '-'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {acc.can_direct_input ? (
                              acc.account_code === '3-102' ? (
                                <MoneyInput
                                  allowNegative
                                  aria-label={`Saldo awal ${acc.account_code}`}
                                  placeholder="0"
                                  value={accValues[acc.account_code] ?? 0}
                                  onChange={(v) =>
                                    setAccValues((prev) => ({
                                      ...prev,
                                      [acc.account_code]: v === 0 ? undefined : v,
                                    }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-right font-mono tabular-nums"
                                />
                              ) : (
                                <MoneyInput
                                  value={accValues[acc.account_code] ?? 0}
                                  onChange={(v) =>
                                    setAccValues((prev) => ({ ...prev, [acc.account_code]: v === 0 ? undefined : v }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-right font-mono tabular-nums"
                                />
                              )
                            ) : acc.is_balancing_equity ? (
                              capitalMode === 'manual' ? (
                                <MoneyInput
                                  allowNegative
                                  aria-label="Modal Pemilik (3-101)"
                                  value={manualCapital}
                                  onChange={(v) => setManualCapital(v)}
                                  className="w-full px-2.5 py-1.5 text-xs border border-emerald-400 rounded-lg bg-emerald-50/40 text-right font-mono font-bold tabular-nums text-emerald-900"
                                />
                              ) : (
                                <span className="text-[11px] font-mono font-bold text-emerald-700">
                                  {hasAccountInput ? `${formatRupiah(inputTotals.autoCapital)} (Otomatis)` : 'Otomatis'}
                                </span>
                              )
                            ) : acc.subledger_kind === 'inventory' ? (
                              <button
                                type="button"
                                onClick={() => setSubTab('inventory')}
                                className="px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                              >
                                Isi di Persediaan Awal →
                              </button>
                            ) : acc.subledger_kind === 'receivables' ? (
                              <button
                                type="button"
                                onClick={() => setSubTab('receivables')}
                                className="px-2.5 py-1 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                              >
                                Isi di Piutang Awal →
                              </button>
                            ) : acc.subledger_kind === 'payables' ? (
                              <button
                                type="button"
                                onClick={() => setSubTab('payables')}
                                className="px-2.5 py-1 text-[11px] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg cursor-pointer"
                              >
                                Isi di Utang Awal →
                              </button>
                            ) : acc.subledger_kind === 'fixed_assets' ? (
                              onNavigateToFixedAssets ? (
                                <button
                                  type="button"
                                  onClick={onNavigateToFixedAssets}
                                  className="px-2.5 py-1 text-[11px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Factory className="w-3 h-3" />
                                  <span>Register Aset Tetap →</span>
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-500">Via Register Aset Tetap</span>
                              )
                            ) : (
                              <span className="text-[10px] text-slate-400">Nonaktif / Historis</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-100 font-black border-t-2 border-slate-300 text-slate-900">
                <tr>
                  <td colSpan={2} className="py-2 px-3">TOTAL SALDO AWAL TERCATAT</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(summary.totals.opening_debit)}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(summary.totals.opening_credit)}</td>
                  <td colSpan={2} className="py-2 px-3 text-right font-mono text-[11px] tabular-nums">
                    {hasAccountInput ? (
                      <span className={Math.abs(inputTotals.diff) < 0.005 ? 'text-emerald-700' : 'text-rose-700'}>
                        Input: Dr {formatRupiah(inputTotals.finalDebit)} · Cr {formatRupiah(inputTotals.finalCredit)}
                        {Math.abs(inputTotals.diff) >= 0.005 && ` (Selisih ${formatRupiah(Math.abs(inputTotals.diff))})`}
                      </span>
                    ) : (
                      <span className="text-slate-500 font-normal">Belum ada angka input baru</span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <input
              type="text"
              value={accNotes}
              onChange={(e) => setAccNotes(e.target.value)}
              placeholder="Catatan neraca awal (opsional, mis. Kas laci & Bank BCA per cut-over)"
              className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 outline-none"
            />
            <button
              type="submit"
              disabled={!hasAccountInput || accSubmitting || (capitalMode === 'manual' && Math.abs(inputTotals.diff) >= 0.005)}
              className="px-4 py-2 text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-700 rounded-xl disabled:opacity-50 cursor-pointer shrink-0"
            >
              {accSubmitting
                ? 'Membukukan…'
                : summary.has_account_opening
                ? 'Bukukan Tambahan Neraca Awal'
                : 'Bukukan Neraca Awal Akun'}
            </button>
          </div>
        </form>
      )}

      {/* =================================================================== */}
      {/* SUB-TAB 2: PERSEDIAAN AWAL (1-104 FIFO + DAFTAR BATCH + VOID)      */}
      {/* =================================================================== */}
      {summary && subTab === 'inventory' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h4 className="font-extrabold text-sm text-slate-900">Saldo Awal Persediaan Barang Dagang (1-104 • FIFO)</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Menambah lapisan stok FIFO per SKU ban pada tanggal cut-over sekaligus membukukan jurnal Dr 1-104 / Cr 3-101.
              </p>
            </div>
            {onNavigateToLedger && (
              <button
                type="button"
                onClick={() => onNavigateToLedger('1-104')}
                className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookMarked className="w-3.5 h-3.5" />
                <span>Buku Besar 1-104</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-slate-500 uppercase block">Nilai Persediaan FIFO Fisik</span>
              <span className="text-base font-black font-mono tabular-nums text-slate-900">
                {formatRupiah(summary.subledgers.inventory.fifo_value)}
              </span>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-slate-500 uppercase block">Saldo Buku Besar (1-104)</span>
              <span className="text-base font-black font-mono tabular-nums text-blue-800">
                {formatRupiah(summary.subledgers.inventory.ledger_balance)}
              </span>
            </div>
            <div
              className={`border rounded-xl p-3 ${
                Math.abs(summary.subledgers.inventory.difference) < 0.01
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span className="text-[10px] font-bold uppercase block">Selisih FIFO vs Buku Besar</span>
              <span className="text-base font-black font-mono tabular-nums">
                {formatRupiah(summary.subledgers.inventory.difference)}
              </span>
            </div>
          </div>

          {!summary.subledgers.inventory.opening_posted && Math.abs(summary.subledgers.inventory.difference) >= 0.01 && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-amber-900">
                <p className="font-bold">
                  Ditemukan selisih stok FIFO migrasi yang belum dibukukan ke 1-104 sebesar {formatRupiah(summary.subledgers.inventory.difference)}.
                </p>
                <p className="text-[11px] mt-0.5">
                  Sinkronkan sekali agar batch migrasi lama masuk ke buku besar 1-104 &amp; 3-101.
                </p>
              </div>
              <button
                type="button"
                disabled={syncFifoSubmitting}
                onClick={handleSyncFifoGap}
                className="px-3.5 py-2 font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncFifoSubmitting ? 'animate-spin' : ''}`} />
                <span>{syncFifoSubmitting ? 'Menyinkronkan…' : 'Sinkronkan Nilai FIFO ke 1-104'}</span>
              </button>
            </div>
          )}

          {/* Multi-row Form Input Persediaan Awal dengan Searchable Picker */}
          <form onSubmit={handleSubmitInventory} className="space-y-3 border border-slate-200 rounded-xl p-4 bg-slate-50/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h5 className="font-bold text-xs text-slate-800">
                Input Batch Saldo Awal Persediaan (Tanggal Cut-Over: {formatDateIndo(cutoverDate)})
              </h5>
              <input
                type="text"
                value={invNotes}
                onChange={(e) => setInvNotes(e.target.value)}
                placeholder="Catatan dokumen (opsional, mis. Stok awal gudang ban)"
                className="sm:w-80 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg outline-none focus:border-blue-500"
              />
            </div>

            <div className="border border-slate-200 rounded-xl bg-white overflow-visible">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 text-left">Cari &amp; Pilih Produk Ban</th>
                    <th className="py-2 px-3 text-right w-24">Qty Awal</th>
                    <th className="py-2 px-3 text-right w-44">HPP Satuan (Rp)</th>
                    <th className="py-2 px-3 text-right w-36">Subtotal</th>
                    <th className="py-2 px-3 text-center w-12">Hapus</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invLines.map((line) => (
                    <tr key={line.key}>
                      <td className="py-2 px-3">
                        <ProductSearchPicker
                          products={activeProducts}
                          value={line.product_id}
                          onChange={(id) => handleProductPick(line.key, id)}
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          min={1}
                          step={1}
                          aria-label="Qty awal"
                          value={line.quantity}
                          onChange={(e) =>
                            setInvLines((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, quantity: Math.max(1, Number(e.target.value) || 1) } : l)),
                            )
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg text-right font-mono tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <MoneyInput
                          value={line.unit_cost}
                          onChange={(v) =>
                            setInvLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, unit_cost: v } : l)))
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg text-right font-mono tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold tabular-nums text-slate-900">
                        {formatRupiah(line.quantity * line.unit_cost)}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <button
                          type="button"
                          disabled={invLines.length <= 1}
                          onClick={() => setInvLines((prev) => prev.filter((l) => l.key !== line.key))}
                          className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                          aria-label="Hapus baris"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => setInvLines((prev) => [...prev, makeInvLine()])}
                className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Baris Produk</span>
              </button>
              <div className="flex items-center gap-4">
                <div className="text-right text-xs">
                  <span className="text-[10px] text-slate-500 block">Jurnal: Dr 1-104 / Cr 3-101</span>
                  <span className="font-mono font-black text-slate-900 tabular-nums">{formatRupiah(invTotal)}</span>
                </div>
                <button
                  type="submit"
                  disabled={invSubmitting || invTotal <= 0}
                  className="px-4 py-2 text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-700 rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  {invSubmitting ? 'Menyimpan…' : 'Bukukan Persediaan Awal'}
                </button>
              </div>
            </div>
          </form>

          {/* Daftar Dokumen Saldo Awal Persediaan Tercatat */}
          <div className="space-y-2">
            <h5 className="font-extrabold text-xs uppercase tracking-wider text-slate-600">
              Daftar Saldo Awal Persediaan Tercatat ({(invDocsReq.data ?? []).length} dokumen)
            </h5>
            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full min-w-[740px] text-xs">
                <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 w-8"></th>
                    <th className="py-2 px-3 text-left">No. Dokumen</th>
                    <th className="py-2 px-3 text-left">Tanggal</th>
                    <th className="py-2 px-3 text-left">No. Jurnal</th>
                    <th className="py-2 px-3 text-right">Item / Qty</th>
                    <th className="py-2 px-3 text-right">Nilai FIFO</th>
                    <th className="py-2 px-3 text-center">Status</th>
                    {isOwner && <th className="py-2 px-3 text-center">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(invDocsReq.data ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={isOwner ? 8 : 7} className="py-6 text-center text-slate-400">
                        Belum ada dokumen saldo awal persediaan (SA-INV) yang diinput.
                      </td>
                    </tr>
                  ) : (
                    (invDocsReq.data ?? []).map((doc) => {
                      const expanded = !!expandedInvRefs[doc.reference];
                      return (
                        <React.Fragment key={doc.reference}>
                          <tr className={`hover:bg-slate-50/70 ${doc.status === 'BATAL' ? 'opacity-60 line-through' : ''}`}>
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                onClick={() => setExpandedInvRefs((prev) => ({ ...prev, [doc.reference]: !prev[doc.reference] }))}
                                className="p-1 rounded hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                                aria-label="Lihat rincian produk"
                              >
                                {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              </button>
                            </td>
                            <td className="py-2 px-3 font-mono font-bold text-blue-700">{doc.reference}</td>
                            <td className="py-2 px-3 text-slate-600">{doc.date ? formatDateIndo(doc.date) : '-'}</td>
                            <td className="py-2 px-3 font-mono text-slate-700">{doc.journal_entry_number}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              {doc.item_count} SKU · {doc.remaining_qty}/{doc.total_qty} pcs
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold tabular-nums text-slate-900">
                              {formatRupiah(doc.total_value)}
                            </td>
                            <td className="py-2 px-3 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  doc.status === 'BATAL'
                                    ? 'bg-rose-100 text-rose-800'
                                    : doc.status === 'TERPAKAI'
                                    ? 'bg-blue-100 text-blue-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {doc.status === 'BATAL' ? 'Batal' : doc.status === 'TERPAKAI' ? 'Sebagian Terjual' : 'Aktif'}
                              </span>
                            </td>
                            {isOwner && (
                              <td className="py-2 px-3 text-center">
                                {doc.can_void ? (
                                  <button
                                    type="button"
                                    onClick={() => handleVoidInventoryDoc(doc.reference)}
                                    className="px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>Void</span>
                                  </button>
                                ) : (
                                  <span className="text-[10px] text-slate-400">-</span>
                                )}
                              </td>
                            )}
                          </tr>
                          {expanded && doc.items.length > 0 && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={isOwner ? 8 : 7} className="px-6 py-2.5">
                                <table className="w-full text-[11px] bg-white border border-slate-200 rounded-lg overflow-hidden">
                                  <thead className="bg-slate-100 text-slate-600 font-bold">
                                    <tr>
                                      <th className="py-1.5 px-2.5 text-left">Batch</th>
                                      <th className="py-1.5 px-2.5 text-left">Produk</th>
                                      <th className="py-1.5 px-2.5 text-right">Qty Awal</th>
                                      <th className="py-1.5 px-2.5 text-right">Sisa</th>
                                      <th className="py-1.5 px-2.5 text-right">HPP</th>
                                      <th className="py-1.5 px-2.5 text-right">Total</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {doc.items.map((it) => (
                                      <tr key={it.id}>
                                        <td className="py-1.5 px-2.5 font-mono text-slate-500">{it.batch_code}</td>
                                        <td className="py-1.5 px-2.5 font-semibold text-slate-800">
                                          {it.product_name} {it.product_size ? `(${it.product_size})` : ''}
                                        </td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{it.initial_qty}</td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{it.remaining_qty}</td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{formatRupiah(it.unit_cost)}</td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-bold">{formatRupiah(it.total_value)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-TAB 3: PIUTANG AWAL (1-103 AR — PURE SETUP + VOID)             */}
      {/* =================================================================== */}
      {summary && subTab === 'receivables' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h4 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                <span>Setup Saldo Awal Piutang Usaha (1-103 • AR)</span>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">Opsional</span>
              </h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Khusus input tagihan pelanggan sebelum cut-over (Dr 1-103 / Cr 3-101). Penerimaan pelunasan operasional dilakukan di tab <strong>Pembantu Piutang</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onNavigateToReceivables && (
                <button
                  type="button"
                  onClick={onNavigateToReceivables}
                  className="px-3 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Kelola Pelunasan di Pembantu Piutang</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
              {onNavigateToLedger && (
                <button
                  type="button"
                  onClick={() => onNavigateToLedger('1-103')}
                  className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BookMarked className="w-3.5 h-3.5" />
                  <span>Buku Besar 1-103</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-slate-500 uppercase block">Total Piutang Awal Aktif</span>
              <span className="text-base font-black font-mono tabular-nums text-slate-900">
                {formatRupiah(summary.subledgers.receivables.total_original)}
              </span>
              <span className="text-[10px] text-slate-500 block">{summary.subledgers.receivables.count} dokumen aktif</span>
            </div>
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-blue-800 uppercase block">Sisa Piutang (Sub-Ledger)</span>
              <span className="text-base font-black font-mono tabular-nums text-blue-950">
                {formatRupiah(summary.subledgers.receivables.total_outstanding)}
              </span>
            </div>
            <div
              className={`border rounded-xl p-3 ${
                Math.abs(summary.subledgers.receivables.difference) < 0.01
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span className="text-[10px] font-bold uppercase block">Saldo Buku Besar (1-103)</span>
              <span className="text-base font-black font-mono tabular-nums">
                {formatRupiah(summary.subledgers.receivables.ledger_balance)}
              </span>
              <span className="text-[10px] font-semibold block">
                {Math.abs(summary.subledgers.receivables.difference) < 0.01
                  ? 'Cocok 100% dengan sub-ledger'
                  : `Selisih ${formatRupiah(summary.subledgers.receivables.difference)}`}
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmitReceivable} className="border border-slate-200 rounded-xl p-4 bg-slate-50/40 space-y-3 text-xs">
            <h5 className="font-bold text-slate-800">
              Tambah Saldo Awal Piutang Pelanggan (Tanggal Cut-Over: {formatDateIndo(cutoverDate)})
            </h5>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">
                  Nama Pelanggan <span className="text-rose-600">*</span>
                </span>
                <input
                  type="text"
                  required
                  value={recCustomer}
                  onChange={(e) => setRecCustomer(e.target.value)}
                  placeholder="Contoh: PT Transportasi Magelang / Bpk. Budi"
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">No. Telepon (opsional)</span>
                <input
                  type="text"
                  value={recPhone}
                  onChange={(e) => setRecPhone(e.target.value)}
                  placeholder="0812..."
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">No. Nota / Faktur Lama (opsional)</span>
                <input
                  type="text"
                  value={recInvoice}
                  onChange={(e) => setRecInvoice(e.target.value)}
                  placeholder="INV-LAMA-001"
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Jatuh Tempo (opsional)</span>
                <input
                  type="date"
                  value={recDueDate}
                  min={cutoverDate}
                  onChange={(e) => setRecDueDate(e.target.value)}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">
                  Nominal Piutang (Rp) <span className="text-rose-600">*</span>
                </span>
                <MoneyInput value={recAmount} onChange={setRecAmount} className={`${inputCls} text-right font-mono tabular-nums`} />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Catatan (opsional)</span>
                <input
                  type="text"
                  value={recNotes}
                  onChange={(e) => setRecNotes(e.target.value)}
                  placeholder="Catatan piutang cut-over"
                  className={inputCls}
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] font-mono text-slate-500">Jurnal: Dr 1-103 Piutang Usaha / Cr 3-101 Modal Pemilik</span>
              <button
                type="submit"
                disabled={recSubmitting || !recCustomer.trim() || recAmount <= 0}
                className="px-4 py-2 text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-700 rounded-xl disabled:opacity-50 cursor-pointer"
              >
                {recSubmitting ? 'Menyimpan…' : 'Bukukan Piutang Awal'}
              </button>
            </div>
          </form>

          {/* Tabel Daftar Piutang Awal Tercatat (Setup + Void Only) */}
          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[740px] text-xs">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3 text-left">No. Dokumen</th>
                  <th className="py-2 px-3 text-left">Pelanggan</th>
                  <th className="py-2 px-3 text-left">Tanggal</th>
                  <th className="py-2 px-3 text-left">Jatuh Tempo</th>
                  <th className="py-2 px-3 text-right">Nominal Awal</th>
                  <th className="py-2 px-3 text-right">Sisa</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  {isOwner && <th className="py-2 px-3 text-center">Koreksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(receivablesReq.data ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={isOwner ? 8 : 7} className="py-6 text-center text-slate-400">
                      Belum ada saldo awal piutang yang dicatat.
                    </td>
                  </tr>
                ) : (
                  (receivablesReq.data ?? []).map((r) => (
                    <tr key={r.id} className={`hover:bg-slate-50/70 ${r.status === 'BATAL' ? 'opacity-60 line-through' : ''}`}>
                      <td className="py-2 px-3 font-mono font-bold text-blue-700">
                        {r.receivable_number}
                        {r.invoice_number && <span className="block text-[10px] text-slate-400 font-sans">Ref: {r.invoice_number}</span>}
                      </td>
                      <td className="py-2 px-3">
                        <span className="font-bold text-slate-900 block">{r.customer_name}</span>
                        {r.void_reason && <span className="text-[10px] text-rose-600 no-underline block">Batal: {r.void_reason}</span>}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{formatDateIndo(r.receivable_date)}</td>
                      <td className="py-2 px-3 text-slate-600">{r.due_date ? formatDateIndo(r.due_date) : '-'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(r.total_amount)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-blue-900">{formatRupiah(r.remaining_amount)}</td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            r.status === 'BATAL'
                              ? 'bg-rose-100 text-rose-800'
                              : r.status === 'LUNAS'
                              ? 'bg-emerald-100 text-emerald-800'
                              : r.status === 'SEBAGIAN'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {r.status === 'BATAL' ? 'Batal' : r.status === 'LUNAS' ? 'Lunas' : r.status === 'SEBAGIAN' ? 'Sebagian' : 'Belum'}
                        </span>
                      </td>
                      {isOwner && (
                        <td className="py-2 px-3 text-center">
                          {r.status !== 'BATAL' && r.paid_amount === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleVoidReceivable(r)}
                              className="px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                              <span>Void</span>
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">-</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-TAB 4: UTANG AWAL (2-101 AP — PURE SETUP MULTI-BARIS + VOID)   */}
      {/* =================================================================== */}
      {summary && subTab === 'payables' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h4 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                <span>Setup Saldo Awal Utang Supplier (2-101 • AP)</span>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">Opsional</span>
              </h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Input satu atau beberapa faktur tempo supplier sebelum cut-over (Dr 3-101 / Cr 2-101). Pelunasan utang dilakukan di tab <strong>Pembantu Hutang</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onNavigateToPayables && (
                <button
                  type="button"
                  onClick={onNavigateToPayables}
                  className="px-3 py-1.5 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Kelola Pelunasan di Pembantu Hutang</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
              {onNavigateToLedger && (
                <button
                  type="button"
                  onClick={() => onNavigateToLedger('2-101')}
                  className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BookMarked className="w-3.5 h-3.5" />
                  <span>Buku Besar 2-101</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-slate-500 uppercase block">Saldo Awal Utang Aktif (SA-HUT)</span>
              <span className="text-base font-black font-mono tabular-nums text-slate-900">
                {formatRupiah(summary.subledgers.payables.opening_original)}
              </span>
              <span className="text-[10px] text-slate-500 block">{summary.subledgers.payables.opening_count} faktur aktif</span>
            </div>
            <div className="bg-amber-50/60 border border-amber-200 rounded-xl p-3">
              <span className="text-[10px] font-bold text-amber-800 uppercase block">Total Sisa Hutang (Sub-Ledger)</span>
              <span className="text-base font-black font-mono tabular-nums text-amber-900">
                {formatRupiah(summary.subledgers.payables.all_open_total)}
              </span>
            </div>
            <div
              className={`border rounded-xl p-3 ${
                Math.abs(summary.subledgers.payables.difference) < 0.01
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span className="text-[10px] font-bold uppercase block">Saldo Buku Besar (2-101)</span>
              <span className="text-base font-black font-mono tabular-nums">
                {formatRupiah(summary.subledgers.payables.ledger_balance)}
              </span>
              <span className="text-[10px] font-semibold block">
                {Math.abs(summary.subledgers.payables.difference) < 0.01
                  ? 'Cocok 100% dengan pembantu hutang'
                  : `Selisih ${formatRupiah(summary.subledgers.payables.difference)}`}
              </span>
            </div>
          </div>

          {/* Multi-row Form Input Utang Awal */}
          <form onSubmit={handleSubmitPayablesBatch} className="border border-slate-200 rounded-xl p-4 bg-slate-50/40 space-y-3 text-xs">
            <h5 className="font-bold text-slate-800">
              Tambah Faktur Saldo Awal Utang Supplier (Tanggal Cut-Over: {formatDateIndo(cutoverDate)})
            </h5>
            <div className="border border-slate-200 rounded-xl bg-white overflow-x-auto">
              <table className="w-full min-w-[780px] text-xs">
                <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 text-left w-56">Supplier (Master / Manual)</th>
                    <th className="py-2 px-3 text-left w-36">No. Faktur Supplier</th>
                    <th className="py-2 px-3 text-left w-36">Jatuh Tempo</th>
                    <th className="py-2 px-3 text-right w-40">Nominal (Rp)</th>
                    <th className="py-2 px-3 text-left">Catatan</th>
                    <th className="py-2 px-2 text-center w-10">Hapus</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payLines.map((line) => (
                    <tr key={line.key}>
                      <td className="py-2 px-2.5 space-y-1">
                        <select
                          aria-label="Pilih supplier master"
                          value={line.supplier_id}
                          onChange={(e) =>
                            setPayLines((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, supplier_id: e.target.value } : l)),
                            )
                          }
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          <option value="">-- Ketik nama supplier manual --</option>
                          {activeSuppliers.map((s) => (
                            <option key={s.id} value={String(s.id)}>
                              {s.supplier_code} — {s.supplier_name}
                            </option>
                          ))}
                        </select>
                        {!line.supplier_id && (
                          <input
                            type="text"
                            value={line.supplier_name}
                            onChange={(e) =>
                              setPayLines((prev) =>
                                prev.map((l) => (l.key === line.key ? { ...l, supplier_name: e.target.value } : l)),
                              )
                            }
                            placeholder="Nama supplier manual..."
                            className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded-lg"
                          />
                        )}
                      </td>
                      <td className="py-2 px-2.5">
                        <input
                          type="text"
                          value={line.supplier_invoice}
                          onChange={(e) =>
                            setPayLines((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, supplier_invoice: e.target.value } : l)),
                            )
                          }
                          placeholder="INV-SUP-..."
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-2.5">
                        <input
                          type="date"
                          value={line.due_date}
                          min={cutoverDate}
                          onChange={(e) =>
                            setPayLines((prev) =>
                              prev.map((l) => (l.key === line.key ? { ...l, due_date: e.target.value } : l)),
                            )
                          }
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-2.5">
                        <MoneyInput
                          value={line.amount}
                          onChange={(v) =>
                            setPayLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, amount: v } : l)))
                          }
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-right font-mono tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-2.5">
                        <input
                          type="text"
                          value={line.notes}
                          onChange={(e) =>
                            setPayLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, notes: e.target.value } : l)))
                          }
                          placeholder="Opsional"
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          disabled={payLines.length <= 1}
                          onClick={() => setPayLines((prev) => prev.filter((l) => l.key !== line.key))}
                          className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                          aria-label="Hapus baris utang"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => setPayLines((prev) => [...prev, makePayableLine()])}
                className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Baris Faktur</span>
              </button>
              <div className="flex items-center gap-4">
                <div className="text-right text-xs">
                  <span className="text-[10px] text-slate-500 block">Jurnal: Dr 3-101 / Cr 2-101</span>
                  <span className="font-mono font-black text-slate-900 tabular-nums">{formatRupiah(payDraftTotal)}</span>
                </div>
                <button
                  type="submit"
                  disabled={paySubmitting || payDraftTotal <= 0}
                  className="px-4 py-2 text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-700 rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  {paySubmitting ? 'Menyimpan…' : 'Bukukan Utang Awal'}
                </button>
              </div>
            </div>
          </form>

          {/* Tabel Daftar Faktur Saldo Awal Utang (Setup + Void Only) */}
          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[740px] text-xs">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3 text-left">No. Dokumen</th>
                  <th className="py-2 px-3 text-left">Supplier</th>
                  <th className="py-2 px-3 text-left">Tanggal</th>
                  <th className="py-2 px-3 text-left">Jatuh Tempo</th>
                  <th className="py-2 px-3 text-right">Nominal Awal</th>
                  <th className="py-2 px-3 text-right">Sisa</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  {isOwner && <th className="py-2 px-3 text-center">Koreksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(payablesReq.data ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={isOwner ? 8 : 7} className="py-6 text-center text-slate-400">
                      Belum ada faktur saldo awal utang yang dicatat.
                    </td>
                  </tr>
                ) : (
                  (payablesReq.data ?? []).map((p) => (
                    <tr key={p.id} className={`hover:bg-slate-50/70 ${p.status === 'BATAL' ? 'opacity-60 line-through' : ''}`}>
                      <td className="py-2 px-3 font-mono font-bold text-amber-800">
                        {p.purchase_number}
                        {p.supplier_invoice && <span className="block text-[10px] text-slate-400 font-sans">Faktur: {p.supplier_invoice}</span>}
                      </td>
                      <td className="py-2 px-3 font-bold text-slate-900">{p.supplier_name}</td>
                      <td className="py-2 px-3 text-slate-600">{formatDateIndo(p.purchase_date)}</td>
                      <td className="py-2 px-3 text-slate-600">{p.due_date ? formatDateIndo(p.due_date) : '-'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(Number(p.total_amount))}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-amber-900">
                        {formatRupiah(p.status === 'BATAL' ? 0 : Number(p.remaining_amount))}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            p.status === 'BATAL'
                              ? 'bg-rose-100 text-rose-800'
                              : p.status === 'LUNAS'
                              ? 'bg-emerald-100 text-emerald-800'
                              : p.status === 'SEBAGIAN'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {p.status === 'BATAL' ? 'Batal' : p.status === 'LUNAS' ? 'Lunas' : p.status === 'SEBAGIAN' ? 'Sebagian' : 'Belum'}
                        </span>
                      </td>
                      {isOwner && (
                        <td className="py-2 px-3 text-center">
                          {p.status !== 'BATAL' && Number(p.paid_amount) === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleVoidPayable(p)}
                              className="px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                              <span>Void</span>
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">-</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Riwayat Jurnal Saldo Awal (Audit Trail + Void untuk ACCOUNT_OPENING) */}
      {summary && summary.history.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
          <h4 className="font-extrabold text-xs uppercase tracking-wider text-slate-600">
            Riwayat Jurnal Saldo Awal Tercatat ({summary.history.length})
          </h4>
          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full min-w-[720px] text-xs">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3 text-left">Tanggal</th>
                  <th className="py-2 px-3 text-left">No. Jurnal</th>
                  <th className="py-2 px-3 text-left">Jenis</th>
                  <th className="py-2 px-3 text-left">Referensi &amp; Keterangan</th>
                  <th className="py-2 px-3 text-right">Debit</th>
                  <th className="py-2 px-3 text-right">Kredit</th>
                  {isOwner && <th className="py-2 px-3 text-center">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.history.map((h) => (
                  <tr key={h.id} className={h.is_reversed ? 'opacity-60' : ''}>
                    <td className="py-2 px-3 text-slate-600 whitespace-nowrap">{formatDateIndo(h.entry_date)}</td>
                    <td className="py-2 px-3 font-mono font-bold text-blue-700 whitespace-nowrap">
                      {h.entry_number}
                      {h.is_reversed && h.reversed_by_entry_number && (
                        <span className="block text-[10px] text-rose-600 font-normal">Dibalik: {h.reversed_by_entry_number}</span>
                      )}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                          h.reference_type === 'OPENING_REVERSAL'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-blue-50 text-blue-800 border-blue-200'
                        }`}
                      >
                        {REF_LABELS[h.reference_type] ?? h.reference_type}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-800">
                      <span className="font-mono text-[10px] text-slate-500 mr-1.5">{h.reference_id}</span>
                      {h.description}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{formatRupiah(h.total_debit)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900">{formatRupiah(h.total_credit)}</td>
                    {isOwner && (
                      <td className="py-2 px-3 text-center">
                        {h.can_void ? (
                          <button
                            type="button"
                            onClick={() => handleVoidAccountJournal(h.entry_number)}
                            className="px-2 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Ban className="w-3 h-3" />
                            <span>Void</span>
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-400">-</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
