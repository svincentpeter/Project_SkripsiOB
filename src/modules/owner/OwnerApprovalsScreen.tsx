import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileCheck2,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
  Wallet,
} from 'lucide-react';
import { accountingApi, cashApi, priceAuditApi } from '../../services/api';
import type { ApiCashSession, ApiJournal } from '../../services/api';
import { localDate } from '../../services/accountingPeriod';
import type { OpeningReceivable, PayableInvoice, PriceAuditItem } from '../../shared/types';
import { formatDateIndo, formatRupiah } from '../../shared/utils/formatters';
import { TablePagination, useDialog, usePagination, useToast } from '../../shared/components';
import { PriceAuditLogView } from '../inventory/components/PriceAuditLogView';

export type OwnerApprovalTab = 'shifts' | 'price_audits' | 'receivables_payables' | 'history';

interface OwnerApprovalsScreenProps {
  initialTab?: OwnerApprovalTab;
  ledgerVersion: number;
  payableInvoices: PayableInvoice[];
  unreviewedPriceAuditCount: number;
  onLedgerChanged: (journals: ApiJournal[]) => void;
  onShiftApproved: () => void;
  onPriceAuditReviewed: () => void;
  onProductsChanged: () => void;
  onNavigateToReceivables: () => void;
  onNavigateToPayables: () => void;
  onNavigateToCashBank: () => void;
}

interface OwnerHistoryEntry {
  id: string;
  category: 'SHIFT' | 'PRICE_AUDIT';
  status: 'PENDING' | 'DONE';
  occurredAt: string;
  title: string;
  actor: string;
  summary: string;
  detail: string;
  reviewerName: string | null;
  reviewedAt: string | null;
  reference: string | null;
  decisionNote: string | null;
}

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Terjadi kesalahan pada server.';

const formatDateTimeIndo = (iso: string | null | undefined) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
};

const SOURCE_BADGE: Record<string, { label: string; cls: string }> = {
  POS_BON: { label: 'FAKTUR BON', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  POS_DP: { label: 'SISA DP', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  OPENING: { label: 'SALDO AWAL', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

export const OwnerApprovalsScreen: React.FC<OwnerApprovalsScreenProps> = ({
  initialTab,
  ledgerVersion,
  payableInvoices,
  unreviewedPriceAuditCount,
  onLedgerChanged,
  onShiftApproved,
  onPriceAuditReviewed,
  onProductsChanged,
  onNavigateToReceivables,
  onNavigateToPayables,
  onNavigateToCashBank,
}) => {
  const toast = useToast();
  const dialog = useDialog();

  const [activeTab, setActiveTab] = useState<OwnerApprovalTab>(initialTab ?? 'shifts');
  const [sessions, setSessions] = useState<ApiCashSession[]>([]);
  const [priceAudits, setPriceAudits] = useState<PriceAuditItem[]>([]);
  const [receivables, setReceivables] = useState<OpeningReceivable[]>([]);
  const [loading, setLoading] = useState(true);
  const [approvingId, setApprovingId] = useState<number | null>(null);

  // Filter untuk Tab Riwayat Keputusan & Notifikasi Owner
  const [historyFilter, setHistoryFilter] = useState<'ALL' | 'PENDING' | 'DONE' | 'SHIFT' | 'PRICE_AUDIT'>('ALL');
  const [historySearch, setHistorySearch] = useState('');

  // Filter untuk Riwayat Shift yang sudah ACC
  const [shiftSearch, setShiftSearch] = useState('');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [sessionRows, auditRes, receivableRows] = await Promise.all([
        cashApi.sessions().catch(() => [] as ApiCashSession[]),
        priceAuditApi.list({ limit: 100 }).catch(() => ({ items: [] as PriceAuditItem[], summary: null })),
        accountingApi.listOpeningReceivables().catch(() => [] as OpeningReceivable[]),
      ]);
      setSessions(sessionRows);
      setPriceAudits(auditRes.items || []);
      setReceivables(receivableRows);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [ledgerVersion]);

  const pendingShifts = useMemo(
    () => sessions.filter((s) => s.status === 'PENDING_APPROVAL'),
    [sessions]
  );

  const openShifts = useMemo(
    () => sessions.filter((s) => s.status === 'OPEN'),
    [sessions]
  );

  const approvedShifts = useMemo(() => {
    const q = shiftSearch.trim().toLowerCase();
    return sessions
      .filter((s) => s.status === 'CLOSED')
      .filter((s) => {
        if (!q) return true;
        return (
          String(s.id).includes(q) ||
          (s.user_name ?? '').toLowerCase().includes(q) ||
          (s.approved_by_name ?? '').toLowerCase().includes(q) ||
          (s.journal_entry_number ?? '').toLowerCase().includes(q)
        );
      });
  }, [sessions, shiftSearch]);

  const approvedShiftPagination = usePagination(approvedShifts, 8, [shiftSearch]);

  const activeReceivables = useMemo(
    () => receivables.filter((r) => r.status !== 'LUNAS' && r.status !== 'BATAL' && r.remaining_amount > 0),
    [receivables]
  );

  const activePayables = useMemo(
    () => payableInvoices.filter((p) => p.status !== 'LUNAS' && p.remaining_amount > 0),
    [payableInvoices]
  );

  const totalReceivableRemaining = useMemo(
    () => activeReceivables.reduce((sum, r) => sum + (r.remaining_amount || 0), 0),
    [activeReceivables]
  );

  const totalPayableRemaining = useMemo(
    () => activePayables.reduce((sum, p) => sum + (p.remaining_amount || 0), 0),
    [activePayables]
  );

  const todayIso = localDate();

  // Jejak riwayat terpadu (Shift Kasir + Audit Perubahan Harga)
  const historyEntries = useMemo<OwnerHistoryEntry[]>(() => {
    const list: OwnerHistoryEntry[] = [];

    sessions
      .filter((s) => s.status === 'PENDING_APPROVAL' || s.status === 'CLOSED')
      .forEach((s) => {
        const variance = s.variance ?? 0;
        const hasVar = Math.abs(variance) >= 0.005;
        list.push({
          id: `shift-${s.id}`,
          category: 'SHIFT',
          status: s.status === 'PENDING_APPROVAL' ? 'PENDING' : 'DONE',
          occurredAt: s.closed_at || s.opened_at,
          title: `Tutup Shift Kasir #${s.id}`,
          actor: s.user_name || 'Kasir',
          summary: `Kas fisik ${formatRupiah(s.counted_cash ?? 0)} vs buku ${formatRupiah(s.expected_cash)}`,
          detail: hasVar
            ? `Selisih ${formatRupiah(variance)}${s.variance_reason ? ` — "${s.variance_reason}"` : ''}`
            : 'Kas fisik cocok 100% dengan saldo buku 1-101 (Selisih Rp 0)',
          reviewerName: s.approved_by_name,
          reviewedAt: s.approved_at,
          reference: s.journal_entry_number || `SHIFT-${s.id}`,
          decisionNote:
            s.status === 'CLOSED'
              ? s.journal_entry_number
                ? `Di-ACC & selisih dijurnal (${s.journal_entry_number})`
                : 'Di-ACC Owner tanpa jurnal selisih'
              : 'Menunggu persetujuan (ACC) Owner',
        });
      });

    priceAudits
      .filter((a) =>
        ['pos_cashier_initial', 'pos_cashier_override', 'goods_receipt_margin_warning'].includes(a.change_source)
      )
      .forEach((a) => {
        const sourceLabel =
          a.change_source === 'pos_cashier_initial'
            ? 'Harga Darurat Kasir'
            : a.change_source === 'goods_receipt_margin_warning'
            ? 'Peringatan HPP Batch Baru'
            : 'Ubah Harga Nota (Reimburse)';

        list.push({
          id: `price-${a.id}`,
          category: 'PRICE_AUDIT',
          status: a.is_reviewed_by_owner ? 'DONE' : 'PENDING',
          occurredAt: a.created_at || '',
          title: `${sourceLabel}: ${a.product_name}`,
          actor: `${a.actor_name} (${a.actor_role})`,
          summary: `${formatRupiah(a.old_price)} → ${formatRupiah(a.new_price)} (HPP ${formatRupiah(a.reference_hpp)}, +${a.markup_percent}%)`,
          detail: a.reason ? `Alasan: "${a.reason}"` : 'Tanpa keterangan tambahan',
          reviewerName: a.reviewed_by_name || null,
          reviewedAt: a.reviewed_at || null,
          reference: a.sale_reference || a.product_code || `AUDIT-${a.id}`,
          decisionNote: a.is_reviewed_by_owner
            ? a.review_notes || 'Sudah ditinjau Owner'
            : 'Menunggu tinjauan Owner',
        });
      });

    return list.sort((a, b) => {
      const ta = a.occurredAt ? new Date(a.occurredAt).getTime() : 0;
      const tb = b.occurredAt ? new Date(b.occurredAt).getTime() : 0;
      return tb - ta;
    });
  }, [sessions, priceAudits]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return historyEntries.filter((entry) => {
      if (historyFilter === 'PENDING' && entry.status !== 'PENDING') return false;
      if (historyFilter === 'DONE' && entry.status !== 'DONE') return false;
      if (historyFilter === 'SHIFT' && entry.category !== 'SHIFT') return false;
      if (historyFilter === 'PRICE_AUDIT' && entry.category !== 'PRICE_AUDIT') return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.actor.toLowerCase().includes(q) ||
        entry.summary.toLowerCase().includes(q) ||
        entry.detail.toLowerCase().includes(q) ||
        (entry.reference ?? '').toLowerCase().includes(q) ||
        (entry.reviewerName ?? '').toLowerCase().includes(q)
      );
    });
  }, [historyEntries, historyFilter, historySearch]);

  const historyPagination = usePagination(filteredHistory, 10, [historyFilter, historySearch]);

  const totalDoneCount = useMemo(
    () => historyEntries.filter((e) => e.status === 'DONE').length,
    [historyEntries]
  );

  const approveShift = async (session: ApiCashSession) => {
    const adjustment = session.adjustment ?? 0;
    const parts = `selisih kas awal ${formatRupiah(session.opening_difference)} + selisih hitung ${formatRupiah(session.variance ?? 0)}`;
    const ok = await dialog.confirm({
      title: `Setujui (ACC) Shift #${session.id}?`,
      message:
        Math.abs(adjustment) >= 0.005
          ? `Selisih ${formatRupiah(adjustment)} (${parts}) akan dijurnal ke 6-110 Beban Selisih Kas agar saldo 1-101 cocok dengan kas fisik.`
          : 'Kas fisik cocok 100% dengan saldo buku (selisih Rp 0). Shift akan resmi berstatus Disetujui tanpa jurnal selisih.',
      confirmLabel: 'Setujui (ACC) Shift',
      cancelLabel: 'Batal',
      tone: 'primary',
    });
    if (!ok) return;

    setApprovingId(session.id);
    try {
      const res = await cashApi.approve(session.id);
      setSessions((prev) => prev.map((row) => (row.id === res.session.id ? res.session : row)));
      onLedgerChanged(res.journals);
      onShiftApproved();
      void loadData();
      toast.success(
        'Shift Disetujui (ACC Owner)',
        res.journals.length > 0
          ? `Selisih kas dibukukan (${res.journals[0].entry_number}).`
          : 'Kas fisik cocok dengan saldo buku; shift resmi disetujui dan tercatat di riwayat Owner.'
      );
    } catch (err) {
      toast.error('Persetujuan Ditolak', errorText(err));
    } finally {
      setApprovingId(null);
    }
  };

  return (
    <div className="max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-5 sm:py-6 space-y-5 font-['Plus_Jakarta_Sans',sans-serif]">
      {/* Page Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200">
                Khusus Role Owner • Pengendalian Internal
              </span>
              {(pendingShifts.length > 0 || unreviewedPriceAuditCount > 0) && (
                <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-300">
                  {pendingShifts.length + unreviewedPriceAuditCount} Menunggu Tindakan
                </span>
              )}
            </div>
            <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 mt-1">
              Pusat Persetujuan &amp; Riwayat Owner
            </h1>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              Otorisasi terpusat untuk ACC tutup shift kasir, tinjauan perubahan harga jual POS, pantauan piutang BON/DP &amp; utang jatuh tempo, beserta jejak riwayat keputusan Owner.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            loadData();
            onShiftApproved();
            onPriceAuditReviewed();
          }}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Muat Ulang</span>
        </button>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => setActiveTab('shifts')}
          className={`text-left rounded-2xl border p-3 sm:p-4 transition-all cursor-pointer ${
            activeTab === 'shifts'
              ? 'border-amber-400 bg-amber-50/70 ring-1 ring-amber-300'
              : pendingShifts.length > 0
              ? 'border-amber-200 bg-amber-50/40 hover:bg-amber-50/70'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 leading-tight">
              ACC Tutup Shift
            </span>
            <Wallet className={`w-4 h-4 shrink-0 ${pendingShifts.length > 0 ? 'text-amber-600' : 'text-slate-400'}`} />
          </div>
          <div className="mt-1.5 sm:mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className={`text-xl sm:text-2xl font-extrabold tabular-nums ${pendingShifts.length > 0 ? 'text-amber-800' : 'text-slate-900'}`}>
              {pendingShifts.length}
            </span>
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500">menunggu ACC</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 line-clamp-1">
            {openShifts.length > 0 ? `${openShifts.length} shift aktif` : 'Tidak ada shift aktif'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('price_audits')}
          className={`text-left rounded-2xl border p-3 sm:p-4 transition-all cursor-pointer ${
            activeTab === 'price_audits'
              ? 'border-blue-400 bg-blue-50/70 ring-1 ring-blue-300'
              : unreviewedPriceAuditCount > 0
              ? 'border-blue-200 bg-blue-50/40 hover:bg-blue-50/70'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 leading-tight">
              Audit Harga
            </span>
            <Tag className={`w-4 h-4 shrink-0 ${unreviewedPriceAuditCount > 0 ? 'text-blue-600' : 'text-slate-400'}`} />
          </div>
          <div className="mt-1.5 sm:mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className={`text-xl sm:text-2xl font-extrabold tabular-nums ${unreviewedPriceAuditCount > 0 ? 'text-blue-800' : 'text-slate-900'}`}>
              {unreviewedPriceAuditCount}
            </span>
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500">belum ditinjau</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 line-clamp-1">
            Override harga &amp; HPP batch
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('receivables_payables')}
          className={`text-left rounded-2xl border p-3 sm:p-4 transition-all cursor-pointer ${
            activeTab === 'receivables_payables'
              ? 'border-rose-400 bg-rose-50/60 ring-1 ring-rose-300'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 leading-tight">
              Piutang &amp; Utang
            </span>
            <Clock className="w-4 h-4 shrink-0 text-rose-500" />
          </div>
          <div className="mt-1.5 sm:mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900">
              {activeReceivables.length + activePayables.length}
            </span>
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500">tagihan aktif</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums line-clamp-1">
            Piutang {formatRupiah(totalReceivableRemaining)} • Utang {formatRupiah(totalPayableRemaining)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`text-left rounded-2xl border p-3 sm:p-4 transition-all cursor-pointer ${
            activeTab === 'history'
              ? 'border-emerald-400 bg-emerald-50/60 ring-1 ring-emerald-300'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 leading-tight">
              Jejak Owner
            </span>
            <History className="w-4 h-4 shrink-0 text-emerald-600" />
          </div>
          <div className="mt-1.5 sm:mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-xl sm:text-2xl font-extrabold tabular-nums text-emerald-800">
              {totalDoneCount}
            </span>
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500">selesai</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 line-clamp-1">
            Total {historyEntries.length} catatan audit
          </p>
        </button>
      </div>

      {/* Tab Navigation Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-1.5 flex flex-nowrap sm:flex-wrap items-center gap-1.5 shadow-2xs overflow-x-auto scrollbar-none">
        {(
          [
            {
              id: 'shifts',
              label: 'ACC Tutup Shift Kasir',
              icon: Wallet,
              badge: pendingShifts.length,
              badgeCls: 'bg-amber-600 text-white',
            },
            {
              id: 'price_audits',
              label: 'Audit Perubahan Harga',
              icon: Tag,
              badge: unreviewedPriceAuditCount,
              badgeCls: 'bg-blue-600 text-white',
            },
            {
              id: 'receivables_payables',
              label: 'Pantauan Piutang BON/DP & Utang',
              icon: Clock,
              badge: activeReceivables.length + activePayables.length,
              badgeCls: 'bg-slate-200 text-slate-700',
            },
            {
              id: 'history',
              label: 'Jejak Riwayat Notifikasi Owner',
              icon: History,
              badge: historyEntries.length,
              badgeCls: 'bg-emerald-100 text-emerald-800',
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold font-mono ${
                    isActive ? 'bg-white/20 text-white' : tab.badgeCls
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ACC TUTUP SHIFT KASIR */}
      {activeTab === 'shifts' && (
        <div className="space-y-4">
          {openShifts.length > 0 && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50/60 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-blue-900">
                <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                <span className="font-bold">Shift Kasir Sedang Berjalan:</span>
                <span>
                  {openShifts.map((s) => `#${s.id} ${s.user_name || 'Kasir'} (buka ${formatDateTimeIndo(s.opened_at)})`).join(' • ')}
                </span>
              </div>
              <button
                type="button"
                onClick={onNavigateToCashBank}
                className="text-blue-700 hover:text-blue-900 font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Buka Kas &amp; Bank</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-amber-50/40">
              <div className="flex items-center gap-2">
                <AlertTriangle className={`w-4 h-4 ${pendingShifts.length > 0 ? 'text-amber-600' : 'text-slate-400'}`} />
                <h2 className="text-sm font-extrabold text-slate-900">
                  Antrean Tutup Shift Menunggu ACC Owner ({pendingShifts.length})
                </h2>
              </div>
              <span className="text-[11px] text-slate-500">
                Selisih kas otomatis dijurnal ke <strong>6-110 Beban Selisih Kas</strong> saat disetujui.
              </span>
            </div>

            {loading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                <span>Memuat antrean shift kasir...</span>
              </div>
            ) : pendingShifts.length === 0 ? (
              <div className="p-8 text-center space-y-1.5">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                <p className="text-sm font-bold text-slate-800">Semua Tutup Shift Sudah Di-ACC</p>
                <p className="text-xs text-slate-500">
                  Belum ada shift kasir baru yang menunggu persetujuan Owner.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingShifts.map((s) => {
                  const variance = s.variance ?? 0;
                  const hasVar = Math.abs(variance) >= 0.005;
                  return (
                    <div
                      key={s.id}
                      className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-amber-50/30 transition-colors"
                    >
                      <div className="space-y-2 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-extrabold font-mono">
                            SHIFT #{s.id}
                          </span>
                          <span className="text-sm font-extrabold text-slate-900">
                            {s.user_name || 'Kasir'}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            Buka: {formatDateTimeIndo(s.opened_at)} • Tutup: {formatDateTimeIndo(s.closed_at)}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2">
                            <span className="text-[10px] font-bold uppercase text-slate-400 block">Kas Awal</span>
                            <span className="text-xs font-extrabold text-slate-800 font-mono tabular-nums">
                              {formatRupiah(s.opening_float)}
                            </span>
                          </div>
                          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2">
                            <span className="text-[10px] font-bold uppercase text-slate-400 block">Kas Buku (1-101)</span>
                            <span className="text-xs font-extrabold text-slate-900 font-mono tabular-nums">
                              {formatRupiah(s.expected_cash)}
                            </span>
                          </div>
                          <div className="rounded-xl bg-blue-50/70 border border-blue-200 px-3 py-2">
                            <span className="text-[10px] font-bold uppercase text-blue-600 block">Kas Fisik Kasir</span>
                            <span className="text-xs font-extrabold text-blue-900 font-mono tabular-nums">
                              {formatRupiah(s.counted_cash ?? 0)}
                            </span>
                          </div>
                          <div
                            className={`rounded-xl border px-3 py-2 ${
                              hasVar
                                ? 'bg-rose-50 border-rose-200'
                                : 'bg-emerald-50 border-emerald-200'
                            }`}
                          >
                            <span className="text-[10px] font-bold uppercase text-slate-500 block">Selisih Hitung</span>
                            <span
                              className={`text-xs font-extrabold font-mono tabular-nums ${
                                hasVar ? 'text-rose-700' : 'text-emerald-700'
                              }`}
                            >
                              {hasVar ? formatRupiah(variance) : 'Rp 0 (Cocok)'}
                            </span>
                          </div>
                        </div>

                        {s.variance_reason && (
                          <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                            <strong>Catatan Kasir:</strong> {s.variance_reason}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => approveShift(s)}
                          disabled={approvingId === s.id}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {approvingId === s.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4" />
                          )}
                          <span>ACC Shift #{s.id}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileCheck2 className="w-4 h-4 text-emerald-600" />
                <h3 className="text-sm font-extrabold text-slate-900">
                  Riwayat Shift yang Sudah Di-ACC Owner ({approvedShifts.length})
                </h3>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={shiftSearch}
                  onChange={(e) => setShiftSearch(e.target.value)}
                  placeholder="Cari kasir / ID / jurnal..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-blue-400"
                />
              </div>
            </div>

            {approvedShifts.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Belum ada riwayat shift yang disetujui.
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-xs text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] font-bold border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-2.5">Shift</th>
                        <th className="px-4 py-2.5">Kasir</th>
                        <th className="px-4 py-2.5">Tutup Shift</th>
                        <th className="px-4 py-2.5 text-right">Kas Buku</th>
                        <th className="px-4 py-2.5 text-right">Kas Fisik</th>
                        <th className="px-4 py-2.5 text-right">Selisih</th>
                        <th className="px-4 py-2.5">Di-ACC Oleh &amp; Waktu</th>
                        <th className="px-4 py-2.5">Jurnal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {approvedShiftPagination.pageItems.map((s) => {
                        const variance = s.variance ?? 0;
                        const hasVar = Math.abs(variance) >= 0.005;
                        return (
                          <tr key={s.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-mono font-bold text-slate-800">#{s.id}</td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900">{s.user_name || '-'}</td>
                            <td className="px-4 py-2.5 text-slate-600">{formatDateTimeIndo(s.closed_at)}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                              {formatRupiah(s.expected_cash)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900">
                              {formatRupiah(s.counted_cash ?? 0)}
                            </td>
                            <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-bold ${hasVar ? 'text-rose-600' : 'text-emerald-600'}`}>
                              {formatRupiah(variance)}
                            </td>
                            <td className="px-4 py-2.5">
                              <span className="font-bold text-emerald-700 block">{s.approved_by_name || 'Owner'}</span>
                              <span className="text-[11px] text-slate-500">{formatDateTimeIndo(s.approved_at)}</span>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                              {s.journal_entry_number || '-'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 py-2.5 border-t border-slate-100">
                  <TablePagination
                    page={approvedShiftPagination.page}
                    totalItems={approvedShiftPagination.totalItems}
                    pageSize={approvedShiftPagination.pageSize}
                    onPageChange={approvedShiftPagination.setPage}
                    onPageSizeChange={approvedShiftPagination.setPageSize}
                    itemLabel="shift"
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: AUDIT PERUBAHAN HARGA */}
      {activeTab === 'price_audits' && (
        <PriceAuditLogView
          canManageCatalog={true}
          onCatalogPriceUpdated={() => {
            onPriceAuditReviewed();
            onProductsChanged();
            loadData();
          }}
        />
      )}

      {/* TAB 3: PANTAUAN PIUTANG BON/DP & UTANG JATUH TEMPO */}
      {activeTab === 'receivables_payables' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs flex flex-col">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Piutang Pelanggan Aktif ({activeReceivables.length})
                </h2>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  Total Sisa Piutang (1-103): <strong className="text-slate-900">{formatRupiah(totalReceivableRemaining)}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateToReceivables}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition-colors cursor-pointer"
              >
                <span>Buka Pelunasan</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeReceivables.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Tidak ada piutang BON/DP atau saldo awal pelanggan yang belum lunas.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
                {activeReceivables.map((r) => {
                  const badge = SOURCE_BADGE[r.source_type || 'OPENING'] || SOURCE_BADGE.OPENING;
                  const isOverdue = Boolean(r.due_date && r.due_date < todayIso);
                  return (
                    <div key={r.id} className="p-3.5 sm:px-5 flex items-start justify-between gap-3 hover:bg-slate-50/70">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-extrabold ${badge.cls}`}>
                            {badge.label}
                          </span>
                          <span className="text-xs font-extrabold text-slate-900 truncate">
                            {r.customer_name}
                          </span>
                          {isOverdue && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              JATUH TEMPO
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 font-mono">
                          {r.receivable_number} {r.invoice_number ? `• ${r.invoice_number}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Jatuh tempo: {r.due_date ? formatDateIndo(r.due_date) : '-'} • Terbayar {formatRupiah(r.paid_amount)} / {formatRupiah(r.total_amount)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Sisa</span>
                        <span className="text-sm font-extrabold font-mono tabular-nums text-rose-700">
                          {formatRupiah(r.remaining_amount)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs flex flex-col">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Utang Supplier Aktif ({activePayables.length})
                </h2>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  Total Sisa Utang (2-101): <strong className="text-slate-900">{formatRupiah(totalPayableRemaining)}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateToPayables}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition-colors cursor-pointer"
              >
                <span>Buka Utang AP</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {activePayables.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Tidak ada faktur utang supplier yang belum lunas.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
                {activePayables.map((p) => {
                  const isOverdue = Boolean(p.due_date && p.due_date < todayIso);
                  return (
                    <div key={p.id} className="p-3.5 sm:px-5 flex items-start justify-between gap-3 hover:bg-slate-50/70">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-extrabold text-slate-900 truncate">
                            {p.supplier_name}
                          </span>
                          {isOverdue && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              JATUH TEMPO
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 font-mono">{p.invoice_number}</p>
                        <p className="text-[11px] text-slate-500">
                          Jatuh tempo: {p.due_date ? formatDateIndo(p.due_date) : '-'} • Total {formatRupiah(p.total_amount)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Sisa</span>
                        <span className="text-sm font-extrabold font-mono tabular-nums text-amber-800">
                          {formatRupiah(p.remaining_amount)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: JEJAK RIWAYAT NOTIFIKASI & KEPUTUSAN OWNER */}
      {activeTab === 'history' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Jejak Riwayat Notifikasi &amp; Keputusan Owner
              </h2>
              <p className="text-[11px] text-slate-500">
                Rekam jejak kronologis setiap tutup shift kasir &amp; perubahan harga jual beserta status persetujuan Owner (tidak hilang walau notifikasi lonceng dibersihkan).
              </p>
            </div>
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 min-w-0">
              <div className="flex flex-nowrap items-center gap-1 bg-slate-100 p-1 rounded-xl overflow-x-auto scrollbar-none max-w-full">
                {(
                  [
                    { id: 'ALL', label: 'Semua' },
                    { id: 'PENDING', label: 'Menunggu' },
                    { id: 'DONE', label: 'Sudah Diproses' },
                    { id: 'SHIFT', label: 'Shift Kasir' },
                    { id: 'PRICE_AUDIT', label: 'Audit Harga' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHistoryFilter(f.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      historyFilter === f.id
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Cari kasir, produk, ref..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-blue-400"
                />
              </div>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              Belum ada jejak riwayat yang cocok dengan filter ini.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[740px] text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] font-bold border-b border-slate-100">
                    <tr>
                      <th className="px-4 py-2.5">Waktu Kejadian</th>
                      <th className="px-4 py-2.5">Kategori &amp; Perihal</th>
                      <th className="px-4 py-2.5">Pelaku</th>
                      <th className="px-4 py-2.5">Ringkasan &amp; Catatan</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Keputusan Owner</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historyPagination.pageItems.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600 font-mono text-[11px]">
                          {formatDateTimeIndo(entry.occurredAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold whitespace-nowrap ${
                                entry.category === 'SHIFT'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-blue-100 text-blue-800'
                              }`}
                            >
                              {entry.category === 'SHIFT' ? 'SHIFT KASIR' : 'AUDIT HARGA'}
                            </span>
                            {entry.reference && (
                              <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">{entry.reference}</span>
                            )}
                          </div>
                          <span className="font-bold text-slate-900">{entry.title}</span>
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-700 whitespace-nowrap">
                          {entry.actor}
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          <p className="font-semibold text-slate-800 tabular-nums">{entry.summary}</p>
                          <p className="text-[11px] text-slate-500 mt-0.5">{entry.detail}</p>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {entry.status === 'PENDING' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                              <Clock className="w-3 h-3" />
                              Menunggu
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">
                              <CheckCircle2 className="w-3 h-3" />
                              Selesai
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {entry.status === 'DONE' ? (
                            <div>
                              <span className="font-bold text-emerald-700 block">
                                {entry.reviewerName || 'Owner'} • {formatDateTimeIndo(entry.reviewedAt)}
                              </span>
                              <span className="text-[11px] text-slate-500">{entry.decisionNote}</span>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setActiveTab(entry.category === 'SHIFT' ? 'shifts' : 'price_audits')
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold transition-colors cursor-pointer"
                            >
                              <span>Proses Sekarang</span>
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-2.5 border-t border-slate-100">
                <TablePagination
                  page={historyPagination.page}
                  totalItems={historyPagination.totalItems}
                  pageSize={historyPagination.pageSize}
                  onPageChange={historyPagination.setPage}
                  onPageSizeChange={historyPagination.setPageSize}
                  itemLabel="riwayat"
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
