import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Package,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  CustomerItem,
  OpeningBalanceSummary,
  OpeningWorkspaceData,
  ProductItem,
  SupplierItem,
} from '../../../shared/types';
import { accountingApi } from '../../../services/api';
import type { ApiJournal } from '../../../services/api';
import { localDate } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { MoneyInput, useToast } from '../../../shared/components';
import { useServerData } from '../hooks/useServerData';
import { ServerStatus } from './ServerStatus';

interface OpeningSyncPanelProps {
  cutoverDate: string;
  onCutoverDateChange: (d: string) => void;
  products: ProductItem[];
  suppliers: SupplierItem[];
  summary?: OpeningBalanceSummary | null;
  refreshKey?: number;
  onSynced?: (journal: ApiJournal | null) => void;
  onSubledgerSaved?: () => void;
  onNavigateToTrialBalance?: () => void;
  onNavigateToReceivables?: () => void;
  onNavigateToPayables?: () => void;
}

type FormTab = 'A' | 'B' | 'C';

interface InvRow {
  key: string;
  product_id: string;
  entry_date: string;
  quantity: number;
  unit_cost: number;
}

interface RecRow {
  key: string;
  customer_id: string;
  invoice_number: string;
  due_date: string;
  amount: number;
}

interface PayRow {
  key: string;
  supplier_id: string;
  invoice_number: string;
  due_date: string;
  amount: number;
}

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

const makeInvRow = (date: string): InvRow => ({
  key: uid(),
  product_id: '',
  entry_date: date,
  quantity: 1,
  unit_cost: 0,
});

const makeRecRow = (): RecRow => ({
  key: uid(),
  customer_id: '',
  invoice_number: '',
  due_date: '',
  amount: 0,
});

const makePayRow = (): PayRow => ({
  key: uid(),
  supplier_id: '',
  invoice_number: '',
  due_date: '',
  amount: 0,
});

const POSISI_LABEL: Record<string, string> = {
  ASSET: 'Aset',
  LIABILITY: 'Kewajiban',
  EQUITY: 'Ekuitas',
};

/**
 * Halaman Form Input Saldo Awal (3 Bagian Dinamis Multi-Row) + Tombol "Sinkron ke COA" Idempotent:
 * - Tab A: Saldo Awal Persediaan (FIFO Batch) → simpan langsung ke `product_batches` (`source_name = 'saldo_awal'`) + tambah stok produk.
 * - Tab B: Saldo Awal Piutang → simpan langsung ke `opening_receivables` per pelanggan (Buku Pembantu Piutang).
 * - Tab C: Saldo Awal Utang → simpan langsung ke `purchases` per supplier (Buku Pembantu Utang).
 * - Tombol "Sinkron ke COA": menjalankan SUM otomatis & membuat atau memperbarui (anti-duplikasi) 1 Jurnal Pembuka (`SALDO_AWAL`).
 */
export const OpeningSyncPanel: React.FC<OpeningSyncPanelProps> = ({
  cutoverDate,
  onCutoverDateChange,
  products,
  suppliers,
  refreshKey = 0,
  onSynced,
  onSubledgerSaved,
  onNavigateToTrialBalance,
  onNavigateToReceivables,
  onNavigateToPayables,
}) => {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<FormTab>('A');
  const [syncDate, setSyncDate] = useState<string>(localDate());
  const [localVer, setLocalVer] = useState(0);
  const bump = () => setLocalVer((v) => v + 1);

  const wsReq = useServerData<OpeningWorkspaceData>(
    () => accountingApi.getOpeningWorkspace(),
    [refreshKey, localVer],
    { cacheKey: `accounting:opening-workspace:v${refreshKey}:${localVer}` },
  );
  const custReq = useServerData<CustomerItem[]>(
    () => accountingApi.listCustomers(),
    [refreshKey, localVer],
    { cacheKey: `accounting:customers:v${refreshKey}:${localVer}` },
  );

  const ws = wsReq.data;
  const customers = custReq.data ?? [];

  const activeProducts = useMemo(
    () => products.filter((p) => p.is_active !== false).sort((a, b) => a.product_name.localeCompare(b.product_name)),
    [products],
  );
  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.is_active !== false).sort((a, b) => a.supplier_name.localeCompare(b.supplier_name)),
    [suppliers],
  );

  // Multi-row state Tab A, B, C
  const [invRows, setInvRows] = useState<InvRow[]>([makeInvRow(localDate())]);
  const [recRows, setRecRows] = useState<RecRow[]>([makeRecRow()]);
  const [payRows, setPayRows] = useState<PayRow[]>([makePayRow()]);

  // Quick customer add for Tab B
  const [showNewCust, setShowNewCust] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');

  // Loading & feedback states
  const [savingTab, setSavingTab] = useState<FormTab | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncBanner, setLastSyncBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    title: string;
    detail: string;
    journalNumber?: string;
  } | null>(null);

  // --- Handlers Tab A (Persediaan FIFO Multi-Row) ---
  const updateInvRow = (key: string, patch: Partial<InvRow>) => {
    setInvRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const next = { ...r, ...patch };
        if (patch.product_id && patch.product_id !== r.product_id) {
          const prod = activeProducts.find((p) => String(p.id) === patch.product_id);
          if (prod && prod.product_cost > 0 && r.unit_cost === 0) {
            next.unit_cost = prod.product_cost;
          }
        }
        return next;
      }),
    );
  };

  const handleSaveTabA = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = invRows.filter((r) => r.product_id && r.quantity > 0 && r.unit_cost > 0);
    if (valid.length === 0) {
      toast.warning('Form Persediaan Belum Lengkap', 'Pilih produk, isi Qty (≥ 1), dan Harga Beli Modal (HPP) > Rp 0 minimal pada 1 baris.');
      return;
    }
    setSavingTab('A');
    try {
      await accountingApi.saveWorkspaceInventory(
        valid.map((r) => ({
          product_id: Number(r.product_id),
          entry_date: r.entry_date || syncDate,
          quantity: Math.floor(r.quantity),
          unit_cost: r.unit_cost,
        })),
      );
      setInvRows([makeInvRow(syncDate)]);
      bump();
      onSubledgerSaved?.();
      setLastSyncBanner({
        type: 'warning',
        title: `${valid.length} Batch FIFO Persediaan Awal Tersimpan`,
        detail: 'Stok produk & antrean batch FIFO (`source_name = saldo_awal`) telah diperbarui. Sekarang klik tombol "Sinkron ke COA" di bawah agar masuk ke Jurnal Umum, Buku Besar, dan Neraca Saldo.',
      });
      toast.success('Persediaan Awal Tersimpan', `${valid.length} batch FIFO disimpan. Klik "Sinkron ke COA" untuk menjurnal.`);
    } catch (err) {
      toast.error('Gagal Simpan Persediaan Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setSavingTab(null);
    }
  };

  // --- Handlers Tab B (Piutang Awal Multi-Row) ---
  const handleQuickCreateCustomer = async () => {
    if (!newCustName.trim()) {
      toast.warning('Nama Pelanggan Kosong', 'Masukkan nama pelanggan atau bengkel terlebih dahulu.');
      return;
    }
    try {
      const created = await accountingApi.createCustomer({
        customer_name: newCustName.trim(),
        phone: newCustPhone.trim() || undefined,
      });
      setNewCustName('');
      setNewCustPhone('');
      setShowNewCust(false);
      // Otomatis pilih pelanggan baru pada baris kosong pertama
      setRecRows((prev) => {
        const emptyIdx = prev.findIndex((r) => !r.customer_id);
        if (emptyIdx === -1) return prev;
        return prev.map((r, i) => (i === emptyIdx ? { ...r, customer_id: String(created.id) } : r));
      });
      bump();
      toast.success('Pelanggan Terdaftar', `${created.customer_name} (${created.customer_code}) tersimpan di tabel customers.`);
    } catch (err) {
      toast.error('Gagal Tambah Pelanggan', err instanceof Error ? err.message : 'Terjadi kesalahan.');
    }
  };

  const handleSaveTabB = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = recRows.filter((r) => r.customer_id && r.amount > 0);
    if (valid.length === 0) {
      toast.warning('Form Piutang Belum Lengkap', 'Pilih pelanggan dan isi Nominal Sisa Piutang > Rp 0 (atau kosongkan jika cabang baru dari nol).');
      return;
    }
    setSavingTab('B');
    try {
      await accountingApi.saveWorkspaceReceivables(
        syncDate,
        valid.map((r) => ({
          customer_id: Number(r.customer_id),
          invoice_number: r.invoice_number.trim() || undefined,
          due_date: r.due_date || undefined,
          amount: r.amount,
        })),
      );
      setRecRows([makeRecRow()]);
      bump();
      onSubledgerSaved?.();
      setLastSyncBanner({
        type: 'warning',
        title: `${valid.length} Faktur Piutang Awal Tersimpan di Buku Pembantu Piutang`,
        detail: 'Data sudah masuk ke tabel opening_receivables dan siap dilunasi di kasir. Klik tombol "Sinkron ke COA" untuk merekap ke Jurnal Umum.',
      });
      toast.success('Piutang Awal Tersimpan', `${valid.length} rincian piutang masuk Buku Pembantu Piutang.`);
    } catch (err) {
      toast.error('Gagal Simpan Piutang Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setSavingTab(null);
    }
  };

  // --- Handlers Tab C (Utang Awal Multi-Row) ---
  const handleSaveTabC = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = payRows.filter((r) => r.supplier_id && r.amount > 0);
    if (valid.length === 0) {
      toast.warning('Form Utang Belum Lengkap', 'Pilih supplier dan isi Nominal Sisa Utang > Rp 0 (atau kosongkan jika cabang baru dari nol).');
      return;
    }
    setSavingTab('C');
    try {
      await accountingApi.saveWorkspacePayables(
        syncDate,
        valid.map((r) => ({
          supplier_id: Number(r.supplier_id),
          invoice_number: r.invoice_number.trim() || undefined,
          due_date: r.due_date || undefined,
          amount: r.amount,
        })),
      );
      setPayRows([makePayRow()]);
      bump();
      onSubledgerSaved?.();
      setLastSyncBanner({
        type: 'warning',
        title: `${valid.length} Faktur Utang Awal Tersimpan di Buku Pembantu Utang`,
        detail: 'Data sudah masuk ke tabel purchases (TEMPO) untuk pelunasan ke supplier. Klik tombol "Sinkron ke COA" untuk merekap ke Jurnal Umum.',
      });
      toast.success('Utang Awal Tersimpan', `${valid.length} rincian utang masuk Buku Pembantu Utang.`);
    } catch (err) {
      toast.error('Gagal Simpan Utang Awal', err instanceof Error ? err.message : 'Terjadi kesalahan server.');
    } finally {
      setSavingTab(null);
    }
  };

  // --- Delete saved rows ---
  const handleDeleteSaved = async (kind: FormTab, id: number) => {
    try {
      if (kind === 'A') await accountingApi.deleteWorkspaceInventory(id);
      if (kind === 'B') await accountingApi.deleteWorkspaceReceivable(id);
      if (kind === 'C') await accountingApi.deleteWorkspacePayable(id);
      bump();
      onSubledgerSaved?.();
      setLastSyncBanner({
        type: 'warning',
        title: 'Baris Saldo Awal Dihapus',
        detail: 'Klik tombol "Sinkron ke COA" lagi agar Jurnal Pembuka otomatis diperbarui (anti-duplikasi) mengikuti data terbaru.',
      });
    } catch (err) {
      toast.error('Tidak Dapat Menghapus', err instanceof Error ? err.message : 'Data sudah terpakai transaksi.');
    }
  };

  // --- Tombol "Sinkron ke COA" (Idempotent, SELALU AKTIF memberi respon jelas!) ---
  const handleSyncToCoa = async () => {
    // Cek apakah user masih punya input di form yang belum disimpan
    const unsavedInv = invRows.some((r) => r.product_id && r.quantity > 0 && r.unit_cost > 0);
    const unsavedRec = recRows.some((r) => r.customer_id && r.amount > 0);
    const unsavedPay = payRows.some((r) => r.supplier_id && r.amount > 0);
    if (unsavedInv || unsavedRec || unsavedPay) {
      setLastSyncBanner({
        type: 'warning',
        title: 'Ada Baris Input yang Belum Disimpan!',
        detail: 'Anda masih memiliki baris data yang baru diketik di form Tab A / B / C. Klik tombol "Simpan..." pada tab tersebut terlebih dahulu, lalu tekan "Sinkron ke COA".',
      });
      toast.warning('Simpan Form Dulu', 'Klik tombol Simpan pada tab yang diisi sebelum menekan Sinkron ke COA.');
      return;
    }

    setSyncing(true);
    try {
      const res = await accountingApi.syncWorkspaceToCoa(syncDate);
      bump();
      onSynced?.(res.journal);
      setLastSyncBanner({
        type: 'success',
        title:
          res.action === 'updated'
            ? `Jurnal Saldo Awal Diperbarui (Idempotent) — ${res.journal?.entry_number ?? ''}`
            : res.action === 'created'
            ? `Sinkron ke COA Berhasil! Jurnal Pembuka Dibuat — ${res.journal?.entry_number ?? ''}`
            : 'Jurnal Saldo Awal Dibersihkan',
        detail: res.message,
        journalNumber: res.journal?.entry_number,
      });
      toast.success('Sinkron ke COA Berhasil', res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menyinkronkan ke COA.';
      setLastSyncBanner({
        type: 'error',
        title: 'Sinkron ke COA Belum Dapat Diproses',
        detail: msg,
      });
      toast.error('Sinkron ke COA Ditolak', msg);
    } finally {
      setSyncing(false);
    }
  };

  const invFormSubtotal = invRows.reduce((s, r) => s + Math.max(0, r.quantity) * Math.max(0, r.unit_cost), 0);
  const recFormTotal = recRows.reduce((s, r) => s + Math.max(0, r.amount), 0);
  const payFormTotal = payRows.reduce((s, r) => s + Math.max(0, r.amount), 0);

  return (
    <div className="space-y-4">
      <ServerStatus loading={wsReq.loading && !ws} error={wsReq.error} onRetry={wsReq.reload} />

      {/* ================================================================= */}
      {/* BAR AKSI UTAMA: RINGKASAN SUM + TOMBOL "SINKRON KE COA"           */}
      {/* ================================================================= */}
      <div className="bg-white border-2 border-blue-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h4 className="text-sm sm:text-base font-black text-slate-900">
                Form Saldo Awal 3 Bagian (FIFO &amp; Buku Pembantu) + Sinkron ke COA
              </h4>
              {ws?.synced_journal && !ws.needs_sync && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10.5px] font-bold">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Tersinkron ({ws.synced_journal.entry_number})</span>
                </span>
              )}
              {ws?.needs_sync && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10.5px] font-bold">
                  <AlertTriangle className="w-3 h-3" />
                  <span>Perlu Sinkron ke COA</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 mt-1">
              Langkah 1: Simpan rincian di <strong>Tab A (Persediaan FIFO)</strong>, <strong>Tab B (Piutang Awal)</strong>, dan/atau <strong>Tab C (Utang Awal)</strong>.
              Langkah 2: Klik <strong>&ldquo;Sinkron ke COA&rdquo;</strong> untuk membuat / memperbarui 1 Jurnal Umum pembuka (anti-duplikasi).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="font-bold text-slate-700">Tanggal Jurnal:</label>
            <input
              type="date"
              value={syncDate}
              max={localDate()}
              onChange={(e) => {
                if (e.target.value) {
                  setSyncDate(e.target.value);
                  onCutoverDateChange(e.target.value);
                }
              }}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono font-bold text-slate-900"
            />
            <button
              type="button"
              onClick={handleSyncToCoa}
              disabled={syncing}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-extrabold rounded-xl inline-flex items-center gap-2 shadow-sm cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Menyinkronkan...' : ws?.synced_journal ? 'Sinkron Ulang ke COA' : 'Sinkron ke COA'}</span>
            </button>
          </div>
        </div>

        {/* Kartu Ringkasan 4 Angka SUM */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3">
            <span className="text-[10px] font-bold text-blue-800 uppercase block">1-104 Persediaan (Debit)</span>
            <span className="text-sm sm:text-base font-black font-mono tabular-nums text-blue-950 block mt-0.5">
              {formatRupiah(ws?.totals.inventory_value ?? 0)}
            </span>
            <span className="text-[10px] text-blue-700">
              {ws?.inventory_batches.length ?? 0} batch · {ws?.totals.inventory_qty ?? 0} unit
            </span>
          </div>
          <div className="bg-cyan-50/70 border border-cyan-200 rounded-xl p-3">
            <span className="text-[10px] font-bold text-cyan-800 uppercase block">1-103 Piutang Usaha (Debit)</span>
            <span className="text-sm sm:text-base font-black font-mono tabular-nums text-cyan-950 block mt-0.5">
              {formatRupiah(ws?.totals.receivables_value ?? 0)}
            </span>
            <span className="text-[10px] text-cyan-700">{ws?.receivables.length ?? 0} faktur pelanggan</span>
          </div>
          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3">
            <span className="text-[10px] font-bold text-amber-800 uppercase block">2-101 Utang Usaha (Kredit)</span>
            <span className="text-sm sm:text-base font-black font-mono tabular-nums text-amber-950 block mt-0.5">
              {formatRupiah(ws?.totals.payables_value ?? 0)}
            </span>
            <span className="text-[10px] text-amber-700">{ws?.payables.length ?? 0} faktur supplier</span>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
            <span className="text-[10px] font-bold text-emerald-800 uppercase block">3-101 Modal Awal (Otomatis)</span>
            <span className="text-sm sm:text-base font-black font-mono tabular-nums text-emerald-950 block mt-0.5">
              {formatRupiah(ws?.totals.balancing_capital ?? 0)}
            </span>
            <span className="text-[10px] text-emerald-700">Selisih penyeimbang (Balance)</span>
          </div>
        </div>

        {/* Banner Respon Langsung Setelah Simpan / Klik Sinkron ke COA */}
        {lastSyncBanner && (
          <div
            role="status"
            className={`p-3.5 rounded-xl border text-xs flex flex-wrap items-start justify-between gap-3 ${
              lastSyncBanner.type === 'success'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                : lastSyncBanner.type === 'warning'
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-rose-50 border-rose-300 text-rose-950'
            }`}
          >
            <div className="space-y-0.5">
              <p className="font-extrabold flex items-center gap-1.5">
                {lastSyncBanner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                )}
                <span>{lastSyncBanner.title}</span>
              </p>
              <p className="text-[11px] opacity-90">{lastSyncBanner.detail}</p>
            </div>
            {lastSyncBanner.type === 'success' && onNavigateToTrialBalance && (
              <button
                type="button"
                onClick={onNavigateToTrialBalance}
                className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold rounded-lg inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>Lihat di Neraca Saldo</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* 3 TAB DINAMIS MULTI-ROW: TAB A, TAB B, TAB C                      */}
      {/* ================================================================= */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="flex flex-wrap border-b border-slate-200 bg-slate-50 px-3 pt-2.5 gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('A')}
            className={`px-4 py-2.5 rounded-t-xl font-bold inline-flex items-center gap-2 border-t border-x cursor-pointer transition-colors ${
              activeTab === 'A'
                ? 'bg-white text-blue-700 border-slate-200 -mb-px'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <Package className="w-4 h-4" />
            <span>Tab A — Saldo Awal Persediaan (FIFO Batch)</span>
            <span className="px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-800 font-mono text-[10px]">
              {ws?.inventory_batches.length ?? 0}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('B')}
            className={`px-4 py-2.5 rounded-t-xl font-bold inline-flex items-center gap-2 border-t border-x cursor-pointer transition-colors ${
              activeTab === 'B'
                ? 'bg-white text-blue-700 border-slate-200 -mb-px'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Tab B — Saldo Awal Piutang</span>
            <span className="px-1.5 py-0.5 rounded-full bg-cyan-100 text-cyan-800 font-mono text-[10px]">
              {ws?.receivables.length ?? 0}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('C')}
            className={`px-4 py-2.5 rounded-t-xl font-bold inline-flex items-center gap-2 border-t border-x cursor-pointer transition-colors ${
              activeTab === 'C'
                ? 'bg-white text-blue-700 border-slate-200 -mb-px'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <CreditCard className="w-4 h-4" />
            <span>Tab C — Saldo Awal Utang</span>
            <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono text-[10px]">
              {ws?.payables.length ?? 0}
            </span>
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          {/* ==================== TAB A: PERSEDIAAN FIFO ==================== */}
          {activeTab === 'A' && (
            <>
              <form onSubmit={handleSaveTabA} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="text-xs sm:text-sm font-extrabold text-slate-900">
                      Input Multi-Row Saldo Awal Persediaan (FIFO Batch)
                    </h5>
                    <p className="text-[11px] text-slate-500">
                      Menyimpan ke tabel <code className="font-mono">product_batches</code> (<code className="font-mono">source_name = &apos;saldo_awal&apos;</code>) dan langsung menambah stok produk di tabel <code className="font-mono">products</code>.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInvRows((prev) => [...prev, makeInvRow(syncDate)])}
                    className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Baris</span>
                  </button>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                      <tr>
                        <th className="py-2 px-2.5 text-left min-w-[220px]">Pilih Produk</th>
                        <th className="py-2 px-2.5 text-left w-36">Tanggal Masuk</th>
                        <th className="py-2 px-2.5 text-right w-24">Qty Awal</th>
                        <th className="py-2 px-2.5 text-right w-40">Harga Beli Modal (HPP)</th>
                        <th className="py-2 px-2.5 text-right w-36">Subtotal</th>
                        <th className="py-2 px-2 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {invRows.map((row) => {
                        const sub = Math.max(0, row.quantity) * Math.max(0, row.unit_cost);
                        return (
                          <tr key={row.key}>
                            <td className="py-2 px-2.5">
                              <select
                                value={row.product_id}
                                onChange={(e) => updateInvRow(row.key, { product_id: e.target.value })}
                                className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg text-slate-900"
                              >
                                <option value="">-- Pilih Produk Ban --</option>
                                {activeProducts.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.product_name} {p.product_size ? `(${p.product_size})` : ''} — {p.brand}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-2.5">
                              <input
                                type="date"
                                value={row.entry_date}
                                max={localDate()}
                                onChange={(e) => updateInvRow(row.key, { entry_date: e.target.value })}
                                className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                              />
                            </td>
                            <td className="py-2 px-2.5">
                              <input
                                type="number"
                                min={1}
                                value={row.quantity}
                                onChange={(e) => updateInvRow(row.key, { quantity: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                                className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono text-right"
                              />
                            </td>
                            <td className="py-2 px-2.5">
                              <MoneyInput
                                value={row.unit_cost}
                                onChange={(v) => updateInvRow(row.key, { unit_cost: v })}
                                prefix="Rp"
                                className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                              />
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                              {formatRupiah(sub)}
                            </td>
                            <td className="py-2 px-2 text-center">
                              {invRows.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setInvRows((prev) => prev.filter((x) => x.key !== row.key))}
                                  className="text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-50 border-t border-slate-200 font-bold">
                      <tr>
                        <td colSpan={4} className="py-2 px-2.5 text-right text-slate-700">Total Input Form Ini:</td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums text-blue-800">{formatRupiah(invFormSubtotal)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingTab === 'A'}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{savingTab === 'A' ? 'Menyimpan...' : 'Simpan Saldo Awal Persediaan'}</span>
                  </button>
                </div>
              </form>

              {/* Daftar Batch FIFO Saldo Awal yang Sudah Tersimpan */}
              <div className="space-y-2 pt-3 border-t border-slate-100">
                <h6 className="text-xs font-extrabold text-slate-800">
                  Daftar Batch Saldo Awal Tersimpan di <code className="font-mono">product_batches</code> ({ws?.inventory_batches.length ?? 0} batch)
                </h6>
                {(ws?.inventory_batches.length ?? 0) === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4 text-center bg-slate-50 rounded-xl border border-slate-100">
                    Belum ada batch saldo awal yang disimpan lewat form ini.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                        <tr>
                          <th className="py-2 px-3 text-left">Produk Ban</th>
                          <th className="py-2 px-3 text-left">Kode Batch</th>
                          <th className="py-2 px-3 text-left">Tanggal Masuk</th>
                          <th className="py-2 px-3 text-right">Qty Awal / Sisa</th>
                          <th className="py-2 px-3 text-right">Harga Beli (HPP)</th>
                          <th className="py-2 px-3 text-right">Subtotal Nilai</th>
                          <th className="py-2 px-2 text-center w-14">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ws!.inventory_batches.map((b) => (
                          <tr key={b.id} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-semibold text-slate-900">
                              {b.product_name} {b.product_size ? `(${b.product_size})` : ''}
                            </td>
                            <td className="py-2 px-3 font-mono font-bold text-blue-700">{b.batch_code}</td>
                            <td className="py-2 px-3 whitespace-nowrap">{b.purchase_date ? formatDateIndo(b.purchase_date) : '-'}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              {b.initial_qty} / <strong className="text-emerald-700">{b.remaining_qty}</strong>
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(b.batch_cost)}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatRupiah(b.subtotal)}</td>
                            <td className="py-2 px-2 text-center">
                              {b.can_delete ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSaved('A', b.id)}
                                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  title="Hapus batch saldo awal"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-400">Terpakai</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-100 font-black border-t border-slate-300">
                        <tr>
                          <td colSpan={3} className="py-2 px-3">Total Persediaan Saldo Awal</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{ws!.totals.inventory_qty} unit</td>
                          <td />
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(ws!.totals.inventory_value)}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== TAB B: PIUTANG AWAL ==================== */}
          {activeTab === 'B' && (
            <>
              <form onSubmit={handleSaveTabB} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="text-xs sm:text-sm font-extrabold text-slate-900">
                      Input Multi-Row Saldo Awal Piutang (Buku Pembantu Piutang)
                    </h5>
                    <p className="text-[11px] text-slate-500">
                      Tersimpan langsung ke tabel <code className="font-mono">opening_receivables</code> per pelanggan. Boleh dikosongkan jika cabang baru buka dari nol.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewCust((v) => !v)}
                      className="px-3 py-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>+ Pelanggan Baru</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecRows((prev) => [...prev, makeRecRow()])}
                      className="px-3 py-1.5 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Tambah Baris</span>
                    </button>
                  </div>
                </div>

                {showNewCust && (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs">
                    <input
                      type="text"
                      value={newCustName}
                      onChange={(e) => setNewCustName(e.target.value)}
                      placeholder="Nama pelanggan / bengkel (mis. Bengkel Slamet Jaya)"
                      className="sm:col-span-2 py-1.5 px-2.5 bg-white border border-slate-300 rounded-lg"
                    />
                    <input
                      type="text"
                      value={newCustPhone}
                      onChange={(e) => setNewCustPhone(e.target.value)}
                      placeholder="No. HP (opsional)"
                      className="py-1.5 px-2.5 bg-white border border-slate-300 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={handleQuickCreateCustomer}
                      className="py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg cursor-pointer"
                    >
                      Simpan Pelanggan
                    </button>
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                      <tr>
                        <th className="py-2 px-2.5 text-left min-w-[220px]">Pilih Pelanggan</th>
                        <th className="py-2 px-2.5 text-left w-44">No. Faktur Lama (Opsional)</th>
                        <th className="py-2 px-2.5 text-left w-36">Tanggal Jatuh Tempo</th>
                        <th className="py-2 px-2.5 text-right w-44">Nominal Sisa Piutang</th>
                        <th className="py-2 px-2 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {recRows.map((row) => (
                        <tr key={row.key}>
                          <td className="py-2 px-2.5">
                            <select
                              value={row.customer_id}
                              onChange={(e) =>
                                setRecRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, customer_id: e.target.value } : r)))
                              }
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg text-slate-900"
                            >
                              <option value="">-- Pilih Pelanggan ({customers.length} terdaftar) --</option>
                              {customers.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.customer_name} ({c.customer_code})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="text"
                              value={row.invoice_number}
                              onChange={(e) =>
                                setRecRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, invoice_number: e.target.value } : r)))
                              }
                              placeholder="INV-OLD-01"
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="date"
                              value={row.due_date}
                              onChange={(e) =>
                                setRecRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, due_date: e.target.value } : r)))
                              }
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <MoneyInput
                              value={row.amount}
                              onChange={(v) =>
                                setRecRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, amount: v } : r)))
                              }
                              prefix="Rp"
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2 text-center">
                            {recRows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setRecRows((prev) => prev.filter((x) => x.key !== row.key))}
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50 border-t border-slate-200 font-bold">
                      <tr>
                        <td colSpan={3} className="py-2 px-2.5 text-right text-slate-700">Total Input Form Ini:</td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums text-cyan-800">{formatRupiah(recFormTotal)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingTab === 'B'}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{savingTab === 'B' ? 'Menyimpan...' : 'Simpan Saldo Awal Piutang'}</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <h6 className="text-xs font-extrabold text-slate-800">
                    Daftar Piutang Awal Tersimpan di Buku Pembantu Piutang ({ws?.receivables.length ?? 0} faktur)
                  </h6>
                  {onNavigateToReceivables && (
                    <button type="button" onClick={onNavigateToReceivables} className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer">
                      Buka Menu Pelunasan Piutang →
                    </button>
                  )}
                </div>
                {(ws?.receivables.length ?? 0) === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4 text-center bg-slate-50 rounded-xl border border-slate-100">
                    Belum ada saldo awal piutang (Rp 0 — normal untuk toko/cabang baru dari nol).
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                        <tr>
                          <th className="py-2 px-3 text-left">Nama Pelanggan</th>
                          <th className="py-2 px-3 text-left">No. Faktur Lama</th>
                          <th className="py-2 px-3 text-left">Jatuh Tempo</th>
                          <th className="py-2 px-3 text-right">Nominal Awal</th>
                          <th className="py-2 px-3 text-right">Sisa Piutang</th>
                          <th className="py-2 px-3 text-center">Status COA</th>
                          <th className="py-2 px-2 text-center w-14">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ws!.receivables.map((r) => (
                          <tr key={r.id}>
                            <td className="py-2 px-3 font-semibold text-slate-900">{r.customer_name}</td>
                            <td className="py-2 px-3 font-mono text-slate-600">{r.invoice_number || r.receivable_number}</td>
                            <td className="py-2 px-3 whitespace-nowrap">{r.due_date ? formatDateIndo(r.due_date) : '-'}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatRupiah(r.total_amount)}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-blue-800">{formatRupiah(r.remaining_amount)}</td>
                            <td className="py-2 px-3 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  r.is_synced ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {r.is_synced ? 'Tersinkron' : 'Belum Sinkron'}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-center">
                              {r.can_delete ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSaved('B', r.id)}
                                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  title="Hapus rincian piutang"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-400">Dicicil</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-100 font-black border-t border-slate-300">
                        <tr>
                          <td colSpan={3} className="py-2 px-3">Total Piutang Usaha</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(ws!.totals.receivables_value)}</td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== TAB C: UTANG AWAL ==================== */}
          {activeTab === 'C' && (
            <>
              <form onSubmit={handleSaveTabC} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="text-xs sm:text-sm font-extrabold text-slate-900">
                      Input Multi-Row Saldo Awal Utang (Buku Pembantu Utang)
                    </h5>
                    <p className="text-[11px] text-slate-500">
                      Tersimpan langsung ke tabel <code className="font-mono">purchases</code> (TEMPO) per supplier. Boleh dikosongkan jika cabang baru buka dari nol.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPayRows((prev) => [...prev, makePayRow()])}
                    className="px-3 py-1.5 text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Baris</span>
                  </button>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                      <tr>
                        <th className="py-2 px-2.5 text-left min-w-[220px]">Pilih Supplier</th>
                        <th className="py-2 px-2.5 text-left w-44">No. Faktur Lama (Opsional)</th>
                        <th className="py-2 px-2.5 text-left w-36">Tanggal Jatuh Tempo</th>
                        <th className="py-2 px-2.5 text-right w-44">Nominal Sisa Utang</th>
                        <th className="py-2 px-2 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {payRows.map((row) => (
                        <tr key={row.key}>
                          <td className="py-2 px-2.5">
                            <select
                              value={row.supplier_id}
                              onChange={(e) =>
                                setPayRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, supplier_id: e.target.value } : r)))
                              }
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg text-slate-900"
                            >
                              <option value="">-- Pilih Supplier ({activeSuppliers.length} terdaftar) --</option>
                              {activeSuppliers.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.supplier_name} ({s.supplier_code})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="text"
                              value={row.invoice_number}
                              onChange={(e) =>
                                setPayRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, invoice_number: e.target.value } : r)))
                              }
                              placeholder="FACT-OLD-99"
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="date"
                              value={row.due_date}
                              onChange={(e) =>
                                setPayRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, due_date: e.target.value } : r)))
                              }
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2.5">
                            <MoneyInput
                              value={row.amount}
                              onChange={(v) =>
                                setPayRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, amount: v } : r)))
                              }
                              prefix="Rp"
                              className="w-full py-1.5 px-2 bg-white border border-slate-300 rounded-lg font-mono"
                            />
                          </td>
                          <td className="py-2 px-2 text-center">
                            {payRows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setPayRows((prev) => prev.filter((x) => x.key !== row.key))}
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50 border-t border-slate-200 font-bold">
                      <tr>
                        <td colSpan={3} className="py-2 px-2.5 text-right text-slate-700">Total Input Form Ini:</td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums text-amber-800">{formatRupiah(payFormTotal)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingTab === 'C'}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{savingTab === 'C' ? 'Menyimpan...' : 'Simpan Saldo Awal Utang'}</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <h6 className="text-xs font-extrabold text-slate-800">
                    Daftar Utang Awal Tersimpan di Buku Pembantu Utang ({ws?.payables.length ?? 0} faktur)
                  </h6>
                  {onNavigateToPayables && (
                    <button type="button" onClick={onNavigateToPayables} className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer">
                      Buka Menu Pelunasan Utang →
                    </button>
                  )}
                </div>
                {(ws?.payables.length ?? 0) === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4 text-center bg-slate-50 rounded-xl border border-slate-100">
                    Belum ada saldo awal utang (Rp 0 — normal untuk toko/cabang baru dari nol).
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                        <tr>
                          <th className="py-2 px-3 text-left">Nama Supplier</th>
                          <th className="py-2 px-3 text-left">No. Faktur Lama</th>
                          <th className="py-2 px-3 text-left">Jatuh Tempo</th>
                          <th className="py-2 px-3 text-right">Nominal Awal</th>
                          <th className="py-2 px-3 text-right">Sisa Utang</th>
                          <th className="py-2 px-3 text-center">Status COA</th>
                          <th className="py-2 px-2 text-center w-14">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ws!.payables.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2 px-3 font-semibold text-slate-900">{p.supplier_name}</td>
                            <td className="py-2 px-3 font-mono text-slate-600">{p.supplier_invoice || p.purchase_number}</td>
                            <td className="py-2 px-3 whitespace-nowrap">{p.due_date ? formatDateIndo(p.due_date) : '-'}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatRupiah(p.total_amount)}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-800">{formatRupiah(p.remaining_amount)}</td>
                            <td className="py-2 px-3 text-center">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  p.is_synced ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {p.is_synced ? 'Tersinkron' : 'Belum Sinkron'}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-center">
                              {p.can_delete ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSaved('C', p.id)}
                                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  title="Hapus rincian utang"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-400">Dibayar</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-100 font-black border-t border-slate-300">
                        <tr>
                          <td colSpan={3} className="py-2 px-3">Total Utang Usaha</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{formatRupiah(ws!.totals.payables_value)}</td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ================================================================= */}
      {/* PRATINJAU 1 JURNAL PEMBUKA ("Saldo Awal Periode")                 */}
      {/* ================================================================= */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-xs sm:text-sm font-extrabold text-slate-900">
              Pratinjau 1 Entri Jurnal Umum (&ldquo;Saldo Awal Periode&rdquo;) — Hasil Query SUM
            </h5>
            <p className="text-[11px] text-slate-500">
              Jika Anda menambah/menghapus baris di Tab A, B, atau C lalu menekan <strong>Sinkron ke COA</strong> kembali, sistem akan memperbarui (timpa) jurnal ini tanpa membuat duplikasi.
            </p>
          </div>
          {ws?.synced_journal && (
            <span className="font-mono text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-800">
              No. Jurnal: {ws.synced_journal.entry_number}
            </span>
          )}
        </div>

        <div className="border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
              <tr>
                <th className="py-2 px-3 text-left w-28">Tanggal</th>
                <th className="py-2 px-3 text-left">Nama Akun (COA)</th>
                <th className="py-2 px-3 text-left w-24">Posisi</th>
                <th className="py-2 px-3 text-right w-36">Debit</th>
                <th className="py-2 px-3 text-right w-36">Kredit</th>
                <th className="py-2 px-3 text-left">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!ws?.preview_journal.has_data ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400 italic">
                    Belum ada data tersimpan pada Tab A, B, atau C. Simpan minimal 1 baris data lalu klik tombol &ldquo;Sinkron ke COA&rdquo;.
                  </td>
                </tr>
              ) : (
                ws.preview_journal.lines.map((line, idx) => (
                  <tr key={`${line.account_code}-${idx}`}>
                    <td className="py-2 px-3 whitespace-nowrap">{formatDateIndo(syncDate)}</td>
                    <td className="py-2 px-3 font-semibold text-slate-900">
                      <span className="font-mono font-bold text-blue-700 mr-1.5">{line.account_code}</span>
                      {line.account_name}
                    </td>
                    <td className="py-2 px-3 text-slate-600">{POSISI_LABEL[line.account_type] ?? line.account_type}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-blue-800 whitespace-nowrap">
                      {line.debit > 0 ? formatRupiah(line.debit) : '-'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-emerald-800 whitespace-nowrap">
                      {line.credit > 0 ? formatRupiah(line.credit) : '-'}
                    </td>
                    <td className="py-2 px-3 text-slate-500">{line.note}</td>
                  </tr>
                ))
              )}
            </tbody>
            {ws?.preview_journal.has_data && (
              <tfoot className="bg-slate-100 font-black border-t-2 border-slate-300">
                <tr>
                  <td colSpan={3} className="py-2.5 px-3">Total Jurnal Pembuka</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatRupiah(ws.preview_journal.total_debit)}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatRupiah(ws.preview_journal.total_credit)}</td>
                  <td className="py-2.5 px-3 text-emerald-700 font-bold">Seimbang (Balance)</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};
