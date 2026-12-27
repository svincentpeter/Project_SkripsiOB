import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Landmark,
  Search,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { OpeningReceivable } from '../../../shared/types';
import { accountingApi } from '../../../services/api';
import type { ApiJournal } from '../../../services/api';
import { localDate } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { MoneyInput, TablePagination, usePagination, useToast } from '../../../shared/components';
import { useServerData } from '../hooks/useServerData';
import { ServerStatus } from './ServerStatus';

interface AccountsReceivableTabProps {
  refreshKey?: number;
  onLedgerChanged?: (journals: ApiJournal[]) => void;
  onNavigateToLedger?: (accountCode: string) => void;
  onNavigateToOpeningReceivables?: () => void;
}

export const AccountsReceivableTab: React.FC<AccountsReceivableTabProps> = ({
  refreshKey = 0,
  onLedgerChanged,
  onNavigateToLedger,
  onNavigateToOpeningReceivables,
}) => {
  const toast = useToast();
  const [localVersion, setLocalVersion] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'UNPAID' | 'OVERDUE' | 'PAID'>('ALL');
  const [customerFilter, setCustomerFilter] = useState('ALL');
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});

  const [payingItem, setPayingItem] = useState<OpeningReceivable | null>(null);
  const [payDate, setPayDate] = useState(localDate());
  const [payAmount, setPayAmount] = useState(0);
  const [payAccount, setPayAccount] = useState<'1-101' | '1-102'>('1-102');
  const [payNotes, setPayNotes] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);

  const listReq = useServerData(
    () => accountingApi.listOpeningReceivablesWithMeta(),
    [refreshKey, localVersion],
    { cacheKey: `accounting:receivables:v${refreshKey}:${localVersion}` },
  );

  useEffect(() => {
    if (!payingItem) return;
    setPayDate(localDate());
    setPayAmount(payingItem.remaining_amount);
    setPayAccount('1-102');
    setPayNotes(`Pelunasan piutang ${payingItem.customer_name}`);
  }, [payingItem]);

  useEffect(() => {
    if (!payingItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPayingItem(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [payingItem]);

  const activeItems = useMemo(
    () => (listReq.data?.items ?? []).filter((r) => r.status !== 'BATAL'),
    [listReq.data],
  );

  const uniqueCustomers = useMemo(() => {
    const set = new Set<string>();
    activeItems.forEach((r) => set.add(r.customer_name));
    return Array.from(set).sort();
  }, [activeItems]);

  const todayStr = localDate();

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return activeItems.filter((r) => {
      const matchesQ =
        !q ||
        r.receivable_number.toLowerCase().includes(q) ||
        r.customer_name.toLowerCase().includes(q) ||
        (r.invoice_number ?? '').toLowerCase().includes(q) ||
        (r.notes ?? '').toLowerCase().includes(q);
      const isOverdue = r.status !== 'LUNAS' && !!r.due_date && r.due_date < todayStr;
      let matchesStatus = true;
      if (statusFilter === 'UNPAID') matchesStatus = r.status !== 'LUNAS';
      if (statusFilter === 'OVERDUE') matchesStatus = isOverdue;
      if (statusFilter === 'PAID') matchesStatus = r.status === 'LUNAS';
      const matchesCustomer = customerFilter === 'ALL' || r.customer_name === customerFilter;
      return matchesQ && matchesStatus && matchesCustomer;
    });
  }, [activeItems, searchQuery, statusFilter, customerFilter, todayStr]);

  const pagination = usePagination(filteredItems, 15, [searchQuery, statusFilter, customerFilter]);

  const totalOriginal = activeItems.reduce((s, r) => s + r.total_amount, 0);
  const totalPaid = activeItems.reduce((s, r) => s + r.paid_amount, 0);
  const totalOutstanding = activeItems.reduce((s, r) => s + r.remaining_amount, 0);
  const unpaidCount = activeItems.filter((r) => r.status !== 'LUNAS').length;
  const overdueCount = activeItems.filter((r) => r.status !== 'LUNAS' && !!r.due_date && r.due_date < todayStr).length;
  const arLedger = listReq.data?.meta?.ledger_balance ?? totalOutstanding;
  const arDiff = listReq.data?.meta?.difference ?? 0;
  const unsyncedOutstanding = listReq.data?.meta?.unsynced_outstanding ?? 0;

  const toggleExpand = (id: number) =>
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingItem || payAmount <= 0 || payAmount > payingItem.remaining_amount + 0.01) return;
    setPaySubmitting(true);
    try {
      const res = await accountingApi.payOpeningReceivable(payingItem.id, {
        payment_date: payDate,
        amount: payAmount,
        account_code: payAccount,
        notes: payNotes.trim() || undefined,
      });
      setPayingItem(null);
      onLedgerChanged?.([res.journal]);
      setLocalVersion((v) => v + 1);
      toast.success(
        'Pelunasan Piutang Dibukukan',
        `${formatRupiah(payAmount)} dari ${res.receivable.customer_name} (${res.journal.entry_number}).`,
      );
    } catch (err) {
      toast.error('Pelunasan Piutang Ditolak', err instanceof Error ? err.message : 'Gagal membukukan pelunasan.');
    } finally {
      setPaySubmitting(false);
    }
  };

  return (
    <div className="w-full">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" />
              <span>Buku Pembantu Piutang Pelanggan (Accounts Receivable Sub-Ledger)</span>
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Kelola penerimaan pelunasan piutang usaha (akun 1-103) dan pantau riwayat cicilan per pelanggan.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onNavigateToOpeningReceivables && (
              <button
                type="button"
                onClick={onNavigateToOpeningReceivables}
                className="px-3 py-1.5 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Landmark className="w-3.5 h-3.5" />
                <span>Input Saldo Awal Piutang</span>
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

        <ServerStatus loading={listReq.loading && !listReq.data} error={listReq.error} onRetry={listReq.reload} />

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Tagihan Piutang</span>
            <span className="text-base sm:text-lg font-black font-mono tabular-nums text-slate-900 block mt-0.5">
              {formatRupiah(totalOriginal)}
            </span>
            <span className="text-[10px] text-slate-500 font-medium mt-0.5 block">{activeItems.length} dokumen aktif</span>
          </div>

          <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Sudah Diterima</span>
            <span className="text-base sm:text-lg font-black font-mono tabular-nums text-emerald-700 block mt-0.5">
              {formatRupiah(totalPaid)}
            </span>
            <span className="text-[10px] text-emerald-700 font-medium mt-0.5 block">Masuk Kas Laci &amp; Bank BCA</span>
          </div>

          <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3.5">
            <span className="text-[10px] font-bold text-blue-800 uppercase tracking-wider block">Sisa Piutang (Sub-Ledger)</span>
            <span className="text-base sm:text-lg font-black font-mono tabular-nums text-blue-950 block mt-0.5">
              {formatRupiah(totalOutstanding)}
            </span>
            <span className="text-[10px] text-blue-800 font-bold mt-0.5 block">
              {unpaidCount} belum lunas{overdueCount > 0 ? ` · ${overdueCount} jatuh tempo` : ''}
            </span>
          </div>

          <div
            className={`border rounded-xl p-3.5 ${
              Math.abs(arDiff) < 0.01
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <span className="text-[10px] font-bold uppercase tracking-wider block">Rekonsiliasi Buku Besar (1-103)</span>
            <span className="text-base sm:text-lg font-black font-mono tabular-nums block mt-0.5">
              {formatRupiah(arLedger)}
            </span>
            <span className="text-[10px] font-semibold mt-0.5 block">
              {Math.abs(arDiff) < 0.01 ? 'Cocok 100% dengan sub-ledger' : `Selisih ${formatRupiah(arDiff)}`}
            </span>
            {unsyncedOutstanding > 0 && (
              <span className="mt-1.5 px-2 py-1 rounded-md bg-amber-100/90 border border-amber-300 text-amber-900 text-[10px] font-semibold block leading-snug">
                {formatRupiah(unsyncedOutstanding)} menunggu &quot;Sinkron ke COA&quot; di Workspace Saldo Awal.
              </span>
            )}
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="Cari pelanggan, no. dokumen, no. nota..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-medium outline-none focus:border-blue-500"
              />
            </div>
            <select
              aria-label="Filter pelanggan piutang"
              value={customerFilter}
              onChange={(e) => setCustomerFilter(e.target.value)}
              className="px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-700 font-semibold"
            >
              <option value="ALL">Semua Pelanggan ({uniqueCustomers.length})</option>
              {uniqueCustomers.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs overflow-x-auto">
            {(
              [
                ['ALL', `Semua (${activeItems.length})`],
                ['UNPAID', `Belum Lunas (${unpaidCount})`],
                ['OVERDUE', `Jatuh Tempo (${overdueCount})`],
                ['PAID', `Lunas (${activeItems.length - unpaidCount})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-2.5 py-1 rounded-lg font-bold whitespace-nowrap cursor-pointer ${
                  statusFilter === key
                    ? key === 'OVERDUE'
                      ? 'bg-white text-rose-700 shadow-xs'
                      : 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Table */}
        <div className="w-full overflow-hidden rounded-xl border border-slate-200">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-xs text-left border-collapse">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                <tr>
                  <th className="py-2.5 px-3 w-8"></th>
                  <th className="py-2.5 px-3">No. Dokumen</th>
                  <th className="py-2.5 px-3">Pelanggan</th>
                  <th className="py-2.5 px-3">Tanggal</th>
                  <th className="py-2.5 px-3">Jatuh Tempo</th>
                  <th className="py-2.5 px-3 text-right">Total Piutang</th>
                  <th className="py-2.5 px-3 text-right">Sudah Diterima</th>
                  <th className="py-2.5 px-3 text-right bg-blue-50/50">Sisa Piutang</th>
                  <th className="py-2.5 px-3 text-center">Status</th>
                  <th className="py-2.5 px-3 text-center">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center">
                      <div className="flex flex-col items-center gap-1.5">
                        <AlertCircle className="w-7 h-7 text-slate-300" />
                        <span className="text-xs font-bold text-slate-600">
                          {activeItems.length === 0
                            ? 'Belum ada piutang usaha aktif tercatat.'
                            : 'Tidak ada piutang yang cocok dengan filter.'}
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  pagination.pageItems.map((r) => {
                    const expanded = !!expandedIds[r.id];
                    const isOverdue = r.status !== 'LUNAS' && !!r.due_date && r.due_date < todayStr;
                    return (
                      <React.Fragment key={r.id}>
                        <tr className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => toggleExpand(r.id)}
                              aria-label="Lihat riwayat cicilan"
                              className="p-1 rounded hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                            >
                              {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </button>
                          </td>
                          <td className="py-2 px-3 font-mono font-bold text-blue-700">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{r.receivable_number}</span>
                              {r.source_type === 'POS_BON' ? (
                                <span className="px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 font-sans text-[9px] font-extrabold uppercase">
                                  Faktur BON
                                </span>
                              ) : r.source_type === 'POS_DP' ? (
                                <span className="px-1.5 py-0.5 rounded bg-cyan-100 text-cyan-800 font-sans text-[9px] font-extrabold uppercase">
                                  Sisa DP
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-sans text-[9px] font-bold uppercase">
                                  Saldo Awal
                                </span>
                              )}
                            </div>
                            {r.invoice_number && (
                              <span className="block text-[10px] text-slate-400 font-sans">Ref: {r.invoice_number}</span>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span className="font-bold text-slate-900 block">{r.customer_name}</span>
                            {r.customer_phone && <span className="text-[10px] text-slate-500 mr-2">{r.customer_phone}</span>}
                            {r.notes && <span className="text-[10px] text-slate-400">{r.notes}</span>}
                          </td>
                          <td className="py-2 px-3 text-slate-600">{formatDateIndo(r.receivable_date)}</td>
                          <td className="py-2 px-3 text-slate-600">
                            {r.due_date ? (
                              <span className={`inline-flex items-center gap-1 ${isOverdue ? 'text-rose-700 font-bold' : ''}`}>
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>{formatDateIndo(r.due_date)}</span>
                              </span>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-800">
                            {formatRupiah(r.total_amount)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                            {formatRupiah(r.paid_amount)}
                            {r.payments.length > 0 && (
                              <span className="block text-[10px] font-sans font-normal text-slate-400">
                                {r.payments.length}x bayar
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-black text-blue-900 bg-blue-50/30">
                            {formatRupiah(r.remaining_amount)}
                          </td>
                          <td className="py-2 px-3 text-center">
                            {r.status === 'LUNAS' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                <CheckCircle2 className="w-3 h-3" /> Lunas
                              </span>
                            ) : r.status === 'SEBAGIAN' ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                                Sebagian
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                                Belum
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-center">
                            {r.remaining_amount > 0 ? (
                              <button
                                type="button"
                                onClick={() => setPayingItem(r)}
                                className="px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Wallet className="w-3 h-3" />
                                <span>Terima Bayar</span>
                              </button>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                        </tr>

                        {expanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={10} className="px-6 py-3">
                              <div className="text-[11px] space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-bold text-slate-700">
                                    Riwayat Pelunasan ({r.payments.length} transaksi) · Jurnal Awal:{' '}
                                    <span className="font-mono text-blue-700">{r.journal_entry_number ?? '-'}</span>
                                  </span>
                                </div>
                                {r.payments.length === 0 ? (
                                  <p className="text-slate-400 italic">Belum ada cicilan / pelunasan yang diterima.</p>
                                ) : (
                                  <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                                    <table className="w-full text-[11px]">
                                      <thead className="bg-slate-100 text-slate-600 font-bold">
                                        <tr>
                                          <th className="py-1.5 px-3 text-left">Tanggal</th>
                                          <th className="py-1.5 px-3 text-left">No. Jurnal</th>
                                          <th className="py-1.5 px-3 text-left">Masuk Akun</th>
                                          <th className="py-1.5 px-3 text-left">Catatan</th>
                                          <th className="py-1.5 px-3 text-right">Nominal</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100">
                                        {r.payments.map((p) => (
                                          <tr key={p.id}>
                                            <td className="py-1.5 px-3">{formatDateIndo(p.payment_date)}</td>
                                            <td className="py-1.5 px-3 font-mono font-semibold text-blue-700">
                                              {p.journal_entry_number ?? '-'}
                                            </td>
                                            <td className="py-1.5 px-3 font-mono">
                                              {p.account_code === '1-101' ? '1-101 Kas Laci' : '1-102 Bank BCA'}
                                            </td>
                                            <td className="py-1.5 px-3 text-slate-600">{p.notes ?? '-'}</td>
                                            <td className="py-1.5 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                                              {formatRupiah(p.amount)}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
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

        <TablePagination
          page={pagination.page}
          pageSize={pagination.pageSize}
          totalItems={filteredItems.length}
          unfilteredTotal={activeItems.length}
          itemLabel="dokumen piutang"
          onPageChange={pagination.setPage}
          onPageSizeChange={pagination.setPageSize}
        />
      </div>

      {/* Modal Terima Pelunasan Piutang */}
      {payingItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPayingItem(null);
          }}
        >
          <div role="dialog" aria-modal="true" className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">Terima Pelunasan Piutang</h3>
                <p className="text-[11px] text-slate-400">
                  {payingItem.receivable_number} · {payingItem.customer_name}
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup"
                onClick={() => setPayingItem(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitPayment} className="p-5 space-y-3.5 text-xs">
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between">
                <span className="font-bold text-blue-900">Sisa Piutang</span>
                <span className="font-mono font-black text-blue-900 tabular-nums">
                  {formatRupiah(payingItem.remaining_amount)}
                </span>
              </div>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Tanggal Terima Pelunasan</span>
                <input
                  type="date"
                  required
                  value={payDate}
                  min={payingItem.receivable_date}
                  max={localDate()}
                  onChange={(e) => e.target.value && setPayDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-600"
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Masuk ke Akun Kas / Bank</span>
                <select
                  value={payAccount}
                  onChange={(e) => setPayAccount(e.target.value as '1-101' | '1-102')}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-600"
                >
                  <option value="1-102">1-102 — Bank BCA (Transfer)</option>
                  <option value="1-101">1-101 — Kas Laci (Tunai — butuh Shift Kasir aktif)</option>
                </select>
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Nominal Diterima (Rp)</span>
                <MoneyInput
                  value={payAmount}
                  onChange={setPayAmount}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl text-right font-mono tabular-nums outline-none focus:border-blue-600"
                />
              </label>
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">Catatan (opsional)</span>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="Contoh: Transfer BCA pelunasan piutang"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-600"
                />
              </label>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 font-mono">
                Jurnal: Dr {payAccount === '1-101' ? '1-101 Kas Laci' : '1-102 Bank BCA'} / Cr 1-103 Piutang Dagang
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPayingItem(null)}
                  className="px-4 py-2 font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={paySubmitting || payAmount <= 0 || payAmount > payingItem.remaining_amount + 0.01}
                  className="px-4 py-2 font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  {paySubmitting ? 'Menyimpan…' : 'Bukukan Pelunasan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
