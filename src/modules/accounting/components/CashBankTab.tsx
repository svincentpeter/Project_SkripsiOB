import React, { useState, useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Search, Wallet } from 'lucide-react';
import { cashApi } from '../../../services/api';
import type { ApiCashSession, ApiJournal, CashMovementType } from '../../../services/api';
import { localDate } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { MoneyInput } from '../../../shared/components/MoneyInput';
import { TablePagination, useDialog, usePagination, useToast } from '../../../shared/components';
import { useServerData } from '../hooks/useServerData';
import { ServerStatus } from './ServerStatus';

interface CashBankTabProps {
  refreshKey: number;
  /** Izin `cash_session_approve`. */
  canApprove: boolean;
  /** Izin `cash_movement`. */
  canMove: boolean;
  cashInDrawer?: number;
  cashDrawerLimit?: number;
  onLedgerChanged: (journals: ApiJournal[]) => void;
  onShiftApproved?: () => void;
}

const STATUS_LABEL: Record<ApiCashSession['status'], string> = {
  OPEN: 'Terbuka',
  PENDING_APPROVAL: 'Menunggu persetujuan',
  CLOSED: 'Disetujui',
};

const MOVEMENTS: { id: CashMovementType; label: string; journal: string }[] = [
  { id: 'DEPOSIT', label: 'Setor kas laci ke bank', journal: 'Dr 1-102 Bank / Cr 1-101 Kas laci' },
  { id: 'DRAWING', label: 'Prive (pengambilan pemilik)', journal: 'Dr 3-103 Prive / Cr kas laci atau bank' },
  { id: 'CAPITAL', label: 'Setoran modal pemilik', journal: 'Dr kas laci atau bank / Cr 3-101 Modal' },
];

const MOVEMENT_LABEL: Record<string, string> = {
  CASH_DEPOSIT: 'Setor bank',
  OWNER_DRAWING: 'Prive',
  CAPITAL_INJECTION: 'Setoran modal',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Terjadi kesalahan pada server.');
const timeText = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');

/** Persetujuan shift kasir (selisih kas dijurnal ke 6-110) dan mutasi kas pemilik: setor bank, prive, setoran modal. */
export const CashBankTab: React.FC<CashBankTabProps> = ({
  refreshKey,
  canApprove,
  canMove,
  cashInDrawer = 0,
  cashDrawerLimit = 5000000,
  onLedgerChanged,
  onShiftApproved,
}) => {
  const toast = useToast();
  const dialog = useDialog();
  const sessions = useServerData(
    () => cashApi.sessions(),
    [refreshKey, canApprove],
    { enabled: canApprove, cacheKey: `accounting:cash-sessions:v${refreshKey}` },
  );
  const movements = useServerData(
    () => cashApi.movements(),
    [refreshKey, canMove],
    { enabled: canMove, cacheKey: `accounting:cash-movements:v${refreshKey}` },
  );
  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [type, setType] = useState<CashMovementType>('DEPOSIT');
  const [account, setAccount] = useState<'1-101' | '1-102'>('1-101');
  const [amount, setAmount] = useState(0);
  const [date, setDate] = useState(localDate());
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Shift & Movement Filters
  const [shiftStatusFilter, setShiftStatusFilter] = useState<'ALL' | 'OPEN' | 'PENDING_APPROVAL' | 'CLOSED'>('ALL');
  const [shiftSearch, setShiftSearch] = useState('');
  const [movementTypeFilter, setMovementTypeFilter] = useState<'ALL' | 'CASH_DEPOSIT' | 'OWNER_DRAWING' | 'CAPITAL_INJECTION'>('ALL');
  const [movementSearch, setMovementSearch] = useState('');

  const filteredSessions = useMemo(() => {
    const rows = sessions.data ?? [];
    const q = shiftSearch.toLowerCase().trim();
    return rows.filter((s) => {
      if (shiftStatusFilter !== 'ALL' && s.status !== shiftStatusFilter) return false;
      if (q) {
        return (
          String(s.id).includes(q) ||
          (s.user_name ?? '').toLowerCase().includes(q) ||
          (s.journal_entry_number ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [sessions.data, shiftStatusFilter, shiftSearch]);

  const filteredMovements = useMemo(() => {
    const rows = movements.data ?? [];
    const q = movementSearch.toLowerCase().trim();
    return rows.filter((j) => {
      if (movementTypeFilter !== 'ALL' && j.reference_type !== movementTypeFilter) return false;
      if (q) {
        return (
          (j.entry_number ?? '').toLowerCase().includes(q) ||
          (j.reference_id ?? '').toLowerCase().includes(q) ||
          (j.description ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [movements.data, movementTypeFilter, movementSearch]);

  const sessionPagination = usePagination(filteredSessions, 10, [shiftStatusFilter, shiftSearch]);
  const movementPagination = usePagination(filteredMovements, 10, [movementTypeFilter, movementSearch]);

  const approve = async (session: ApiCashSession) => {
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
      onLedgerChanged(res.journals);
      onShiftApproved?.();
      sessions.reload();
      toast.success(
        'Shift Disetujui (ACC Owner)',
        res.journals.length > 0 ? `Selisih kas dibukukan (${res.journals[0].entry_number}).` : 'Kas fisik sama dengan saldo buku; shift resmi disetujui.'
      );
    } catch (err) {
      toast.error('Persetujuan Ditolak', errorText(err));
    } finally {
      setApprovingId(null);
    }
  };

  const submitMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount <= 0 || !description.trim()) return;
    setSubmitting(true);
    try {
      const journal = await cashApi.createMovement({
        type,
        date,
        amount,
        account_code: type === 'DEPOSIT' ? undefined : account,
        description: description.trim(),
      });
      onLedgerChanged([journal]);
      movements.reload();
      setAmount(0);
      setDescription('');
      toast.success('Mutasi Kas Dibukukan', `${journal.reference_id} (${journal.entry_number}) sebesar ${formatRupiah(journal.total_debit)}.`);
    } catch (err) {
      toast.error('Mutasi Kas Ditolak', errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  const field = 'w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white';
  const selected = MOVEMENTS.find((m) => m.id === type) ?? MOVEMENTS[0];

  return (
    <div className="space-y-5">
      {canApprove && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
          <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Shift Kasir & Persetujuan Selisih Kas</span>
          </h2>
          <p className="text-[11px] text-slate-500">
            Selisih (kas dihitung − saldo buku) dijurnal ke 6-110 Beban Selisih Kas saat disetujui, sehingga saldo 1-101 Kas Laci sama dengan uang fisik di laci.
          </p>
          {sessions.data && sessions.data.some((s) => s.status === 'PENDING_APPROVAL') && (
            <div role="status" className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-extrabold block">
                  {sessions.data.filter((s) => s.status === 'PENDING_APPROVAL').length} Tutup Shift Kasir Menunggu Persetujuan (ACC) Owner
                </span>
                <span className="text-[11px] text-amber-800">
                  Periksa kesesuaian kas fisik laci dengan kas buku pada tabel di bawah, lalu klik tombol <strong>Setujui</strong> untuk ACC.
                </span>
              </div>
              {shiftStatusFilter !== 'PENDING_APPROVAL' && (
                <button
                  type="button"
                  onClick={() => setShiftStatusFilter('PENDING_APPROVAL')}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer"
                >
                  Tampilkan Menunggu ACC
                </button>
              )}
            </div>
          )}
          <ServerStatus loading={sessions.loading && !sessions.data} error={sessions.error} onRetry={sessions.reload} />
          {sessions.data && sessions.data.length === 0 && <p className="text-xs text-slate-500">Belum ada shift kasir.</p>}
          {sessions.data && sessions.data.length > 0 && (
            <>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={shiftSearch}
                  onChange={(e) => setShiftSearch(e.target.value)}
                  placeholder="Cari nama kasir, ID shift, atau no. jurnal..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:border-blue-500 outline-none"
                />
              </div>
              <select
                aria-label="Filter status shift kasir"
                value={shiftStatusFilter}
                onChange={(e) => setShiftStatusFilter(e.target.value as any)}
                className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-semibold text-slate-700"
              >
                <option value="ALL">Status Shift: Semua ({sessions.data.length})</option>
                <option value="OPEN">Terbuka</option>
                <option value="PENDING_APPROVAL">Menunggu Persetujuan</option>
                <option value="CLOSED">Disetujui</option>
              </select>
              {(shiftSearch || shiftStatusFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setShiftSearch('');
                    setShiftStatusFilter('ALL');
                  }}
                  className="px-2.5 py-1.5 font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-2">Shift</th>
                    <th className="py-2 px-2">Kasir</th>
                    <th className="py-2 px-2">Dibuka / Ditutup</th>
                    <th className="py-2 px-2 text-right">Kas Seharusnya</th>
                    <th className="py-2 px-2 text-right">Kas Dihitung</th>
                    <th className="py-2 px-2 text-right">Selisih Dijurnal</th>
                    <th className="py-2 px-2">Alasan</th>
                    <th className="py-2 px-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSessions.length === 0 ? (
                    <tr><td colSpan={8} className="py-5 text-center text-slate-400">Tidak ada shift yang sesuai filter.</td></tr>
                  ) : (
                  sessionPagination.pageItems.map((s) => {
                    const adj = s.adjustment ?? 0;
                    return (
                      <tr key={s.id} className="border-b border-slate-100 align-top">
                        <td className="py-2 px-2 font-mono font-bold">#{s.id}</td>
                        <td className="py-2 px-2">{s.user_name ?? '-'}</td>
                        <td className="py-2 px-2 text-slate-600">
                          {timeText(s.opened_at)}
                          <br />
                          {timeText(s.closed_at)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono">{formatRupiah(s.expected_cash)}</td>
                        <td className="py-2 px-2 text-right font-mono">{s.counted_cash === null ? '-' : formatRupiah(s.counted_cash)}</td>
                        <td className={`py-2 px-2 text-right font-mono font-bold ${adj < 0 ? 'text-rose-700' : adj > 0 ? 'text-emerald-700' : 'text-slate-600'}`}>
                          {s.adjustment === null ? '-' : formatRupiah(s.adjustment)}
                          {s.opening_difference !== 0 && (
                            <span className="block text-[10px] font-normal text-slate-500">
                              awal {formatRupiah(s.opening_difference)} • hitung {s.variance === null ? '-' : formatRupiah(s.variance)}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-slate-600 max-w-[220px]">{[s.opening_note, s.variance_reason].filter(Boolean).join(' • ') || '-'}</td>
                        <td className="py-2 px-2">
                          {s.status === 'PENDING_APPROVAL' ? (
                            <button
                              type="button"
                              disabled={approvingId === s.id}
                              onClick={() => approve(s)}
                              className="px-2.5 py-1 font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg flex items-center gap-1 cursor-pointer"
                            >
                              {approvingId === s.id && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>Setujui</span>
                            </button>
                          ) : (
                            <span className="text-slate-600">
                              {STATUS_LABEL[s.status]}
                              {s.journal_entry_number ? ` (${s.journal_entry_number})` : ''}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                  )}
                </tbody>
              </table>
            </div>
            <TablePagination
              page={sessionPagination.page}
              pageSize={sessionPagination.pageSize}
              totalItems={filteredSessions.length}
              unfilteredTotal={sessions.data?.length}
              itemLabel="shift kasir"
              onPageChange={sessionPagination.setPage}
              onPageSizeChange={sessionPagination.setPageSize}
              compact
            />
            </>
          )}
        </section>
      )}

      {canMove && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Wallet className="w-4 h-4 text-blue-600" />
              <span>Mutasi Kas Pemilik</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 font-semibold">
                Saldo Kas Laci (1-101): <strong className="font-mono tabular-nums text-slate-900">{formatRupiah(cashInDrawer)}</strong>
              </span>
              {cashDrawerLimit > 0 && (
                <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-600">
                  Batas Aman: <strong className="font-mono tabular-nums">{formatRupiah(cashDrawerLimit)}</strong>
                </span>
              )}
            </div>
          </div>
          {cashDrawerLimit > 0 && cashInDrawer > cashDrawerLimit && (
            <div role="status" className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-extrabold block">
                    Kas Laci melebihi batas aman sebesar {formatRupiah(cashInDrawer - cashDrawerLimit)}
                  </span>
                  <span className="text-[11px] text-amber-800">
                    Disarankan segera menyetor kelebihan uang tunai ke Bank BCA (1-102) agar kas laci tetap aman.
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const excess = Math.floor(cashInDrawer - cashDrawerLimit);
                  setType('DEPOSIT');
                  setAmount(excess);
                  setDescription('Setor kelebihan kas laci ke Bank BCA');
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer"
              >
                Isi Setor Kelebihan ({formatRupiah(Math.floor(cashInDrawer - cashDrawerLimit))})
              </button>
            </div>
          )}
          <form onSubmit={submitMovement} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="block">
              <span className="block font-bold text-slate-700 mb-1">Jenis mutasi</span>
              <select value={type} onChange={(e) => setType(e.target.value as CashMovementType)} className={field}>
                {MOVEMENTS.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
              <span className="text-[10px] text-slate-500 mt-1 block font-mono">{selected.journal}</span>
            </label>
            {type !== 'DEPOSIT' && (
              <label className="block">
                <span className="block font-bold text-slate-700 mb-1">{type === 'DRAWING' ? 'Diambil dari' : 'Disetor ke'}</span>
                <select value={account} onChange={(e) => setAccount(e.target.value as '1-101' | '1-102')} className={field}>
                  <option value="1-101">1-101 Kas Laci</option>
                  <option value="1-102">1-102 Bank BCA</option>
                </select>
              </label>
            )}
            <label className="block">
              <span className="block font-bold text-slate-700 mb-1">Tanggal</span>
              <input type="date" required value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} className={field} />
            </label>
            <label className="block">
              <span className="block font-bold text-slate-700 mb-1">Nominal</span>
              <MoneyInput value={amount} onChange={setAmount} className={`${field} text-right font-mono`} />
            </label>
            <label className="block sm:col-span-2">
              <span className="block font-bold text-slate-700 mb-1">Keterangan</span>
              <input
                type="text"
                required
                maxLength={255}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="mis. Setor omzet harian ke BCA"
                className={field}
              />
            </label>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={submitting || amount <= 0 || !description.trim()}
                className="px-3.5 py-2 font-extrabold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-xl flex items-center gap-1.5 cursor-pointer"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Bukukan Mutasi</span>
              </button>
            </div>
          </form>

          <ServerStatus loading={movements.loading && !movements.data} error={movements.error} onRetry={movements.reload} />
          {movements.data && movements.data.length > 0 && (
            <>
            <div className="flex flex-wrap items-center gap-2 text-xs pt-2 border-t border-slate-100">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={movementSearch}
                  onChange={(e) => setMovementSearch(e.target.value)}
                  placeholder="Cari no. bukti atau keterangan mutasi kas..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:border-blue-500 outline-none"
                />
              </div>
              <select
                aria-label="Filter jenis mutasi kas pemilik"
                value={movementTypeFilter}
                onChange={(e) => setMovementTypeFilter(e.target.value as any)}
                className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-semibold text-slate-700"
              >
                <option value="ALL">Jenis: Semua ({movements.data.length})</option>
                <option value="CASH_DEPOSIT">Setor Bank</option>
                <option value="OWNER_DRAWING">Prive</option>
                <option value="CAPITAL_INJECTION">Setoran Modal</option>
              </select>
              {(movementSearch || movementTypeFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setMovementSearch('');
                    setMovementTypeFilter('ALL');
                  }}
                  className="px-2.5 py-1.5 font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-2">Tanggal</th>
                    <th className="py-2 px-2">No. Bukti</th>
                    <th className="py-2 px-2">Jenis</th>
                    <th className="py-2 px-2">Keterangan</th>
                    <th className="py-2 px-2 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMovements.length === 0 ? (
                    <tr><td colSpan={5} className="py-5 text-center text-slate-400">Tidak ada mutasi kas yang sesuai filter.</td></tr>
                  ) : (
                  movementPagination.pageItems.map((j) => (
                    <tr key={j.entry_number} className="border-b border-slate-100">
                      <td className="py-2 px-2">{formatDateIndo(j.entry_date)}</td>
                      <td className="py-2 px-2 font-mono">{j.reference_id}<br /><span className="text-slate-400">{j.entry_number}</span></td>
                      <td className="py-2 px-2">{MOVEMENT_LABEL[j.reference_type] ?? j.reference_type}</td>
                      <td className="py-2 px-2 text-slate-600">{j.description}</td>
                      <td className="py-2 px-2 text-right font-mono">{formatRupiah(j.total_debit)}</td>
                    </tr>
                  ))
                  )}
                </tbody>
              </table>
            </div>
            <TablePagination
              page={movementPagination.page}
              pageSize={movementPagination.pageSize}
              totalItems={filteredMovements.length}
              unfilteredTotal={movements.data?.length}
              itemLabel="mutasi kas"
              onPageChange={movementPagination.setPage}
              onPageSizeChange={movementPagination.setPageSize}
              compact
            />
            </>
          )}
        </section>
      )}
    </div>
  );
};
