import React, { useEffect, useMemo, useState } from 'react';
import { BookMarked, ChevronDown, ChevronRight, Layers, Printer, Search } from 'lucide-react';
import { ChartOfAccount, LedgerAccountSummary } from '../../../shared/types';
import { accountingApi, mapLedger, mapTrialBalance } from '../../../services/api';
import { PeriodSelection, currentMonth, resolvePeriod } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { TablePagination, usePagination } from '../../../shared/components';
import { ExportMenu } from '../../../shared/export/ExportMenu';
import { useServerData } from '../hooks/useServerData';
import { LedgerPrintModal } from './LedgerPrintModal';
import { PeriodPicker } from './PeriodPicker';
import { ServerStatus } from './ServerStatus';

interface GeneralLedgerTabProps {
  accounts: ChartOfAccount[];
  refreshKey?: number;
  initialAccountCode?: string;
}

const GROUPS = [
  { prefix: '1-', label: '1 — Aset' },
  { prefix: '2-', label: '2 — Kewajiban' },
  { prefix: '3-', label: '3 — Ekuitas' },
  { prefix: '4-', label: '4 — Pendapatan' },
  { prefix: '5-', label: '5 — Harga Pokok (HPP)' },
  { prefix: '6-', label: '6 — Beban Operasional' },
];

/**
 * Mengonversi saldo bertanda (relatif ke saldo normal akun) menjadi posisi murni
 * Saldo Debit dan Saldo Kredit (Format 4 Kolom standar akuntansi SAK EMKM).
 */
export const splitSaldoFourColumn = (
  amountInNormalSign: number,
  normal: 'DEBIT' | 'CREDIT',
): { saldoDebit: number; saldoKredit: number; side: 'D' | 'K'; abs: number; abnormal: boolean } => {
  const debitMinusCredit = normal === 'DEBIT' ? amountInNormalSign : -amountInNormalSign;
  if (Math.abs(debitMinusCredit) < 0.005) {
    return {
      saldoDebit: 0,
      saldoKredit: 0,
      side: normal === 'DEBIT' ? 'D' : 'K',
      abs: 0,
      abnormal: false,
    };
  }
  if (debitMinusCredit > 0) {
    return {
      saldoDebit: debitMinusCredit,
      saldoKredit: 0,
      side: 'D',
      abs: debitMinusCredit,
      abnormal: normal === 'CREDIT',
    };
  }
  return {
    saldoDebit: 0,
    saldoKredit: Math.abs(debitMinusCredit),
    side: 'K',
    abs: Math.abs(debitMinusCredit),
    abnormal: normal === 'DEBIT',
  };
};

const moneyOrDash = (val: number) => (val > 0.004 ? formatRupiah(val) : '-');

export const GeneralLedgerTab: React.FC<GeneralLedgerTabProps> = ({
  accounts,
  refreshKey = 0,
  initialAccountCode,
}) => {
  const [accountCode, setAccountCode] = useState(initialAccountCode || '1-101');
  const [period, setPeriod] = useState<PeriodSelection>({ kind: 'month', month: currentMonth() });
  const [viewMode, setViewMode] = useState<'single' | 'all-active'>('single');
  const [isPrintOpen, setIsPrintOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'DEBIT' | 'CREDIT'>('ALL');
  const [accountSearch, setAccountSearch] = useState('');
  const [onlyWithBalance, setOnlyWithBalance] = useState(false);
  const [showOpeningDetail, setShowOpeningDetail] = useState(false);
  const range = resolvePeriod(period);

  useEffect(() => {
    if (initialAccountCode) {
      setAccountCode(initialAccountCode);
      setViewMode('single');
    }
  }, [initialAccountCode]);

  useEffect(() => {
    setShowOpeningDetail(false);
  }, [accountCode, range.start_date, range.end_date]);

  const summaryTb = useServerData(
    () =>
      accountingApi
        .trialBalance({ start_date: range.start_date, end_date: range.end_date })
        .then(mapTrialBalance),
    [range.start_date, range.end_date, refreshKey],
    { cacheKey: `accounting:trial-balance:${range.start_date ?? ''}:${range.end_date}:v${refreshKey}` },
  );

  const { data, loading, error, reload } = useServerData(
    () =>
      accountingApi
        .generalLedger({ account_code: accountCode, start_date: range.start_date, end_date: range.end_date })
        .then(mapLedger),
    [accountCode, range.start_date, range.end_date, refreshKey],
    {
      enabled: viewMode === 'single',
      cacheKey: `accounting:general-ledger:${accountCode}:${range.start_date ?? ''}:${range.end_date}:v${refreshKey}`,
    },
  );

  const sidebarAccounts = useMemo(() => {
    const tbByCode = new Map((summaryTb.data?.rows ?? []).map((r) => [r.account_code, r]));
    const source: ChartOfAccount[] =
      accounts.length > 0
        ? accounts
        : (summaryTb.data?.rows ?? []).map((r) => ({
            account_code: r.account_code,
            account_name: r.account_name,
            account_type: r.account_type,
            normal_balance: r.normal_balance ?? 'DEBIT',
          }));
    const q = accountSearch.toLowerCase().trim();
    return source
      .map((a) => {
        const tb = tbByCode.get(a.account_code);
        const endNet = tb
          ? (a.normal_balance === 'DEBIT' ? 1 : -1) * (tb.debit_balance - tb.credit_balance)
          : 0;
        const hasActivity = tb
          ? (tb.opening_debit ?? 0) !== 0 ||
            (tb.opening_credit ?? 0) !== 0 ||
            (tb.mutation_debit ?? 0) !== 0 ||
            (tb.mutation_credit ?? 0) !== 0 ||
            tb.debit_balance !== 0 ||
            tb.credit_balance !== 0
          : false;
        return { ...a, ending: endNet, hasActivity };
      })
      .filter((a) => {
        if (onlyWithBalance && !a.hasActivity && a.account_code !== accountCode) return false;
        if (q) {
          return a.account_code.toLowerCase().includes(q) || a.account_name.toLowerCase().includes(q);
        }
        return true;
      });
  }, [accounts, summaryTb.data, accountSearch, onlyWithBalance, accountCode]);

  const activeAccountCodes = useMemo(() => {
    const rows = summaryTb.data?.rows ?? [];
    return rows
      .filter(
        (r) =>
          (r.opening_debit ?? 0) !== 0 ||
          (r.opening_credit ?? 0) !== 0 ||
          (r.mutation_debit ?? 0) !== 0 ||
          (r.mutation_credit ?? 0) !== 0 ||
          r.debit_balance !== 0 ||
          r.credit_balance !== 0,
      )
      .map((r) => r.account_code);
  }, [summaryTb.data]);

  const activeCodesKey = activeAccountCodes.join(',');
  const allLedgersReq = useServerData<LedgerAccountSummary[]>(
    () =>
      accountingApi
        .generalLedgerBatch({
          account_codes: activeAccountCodes,
          start_date: range.start_date,
          end_date: range.end_date,
        })
        .then((rows) => rows.map(mapLedger)),
    [viewMode, activeCodesKey, range.start_date, range.end_date, refreshKey],
    {
      enabled: viewMode === 'all-active' && activeAccountCodes.length > 0,
      cacheKey: activeCodesKey
        ? `accounting:general-ledger-batch:${activeCodesKey}:${range.start_date ?? ''}:${range.end_date}:v${refreshKey}`
        : undefined,
    },
  );
  const allLedgers = activeAccountCodes.length > 0 ? allLedgersReq.data ?? [] : [];
  const allLoading = activeAccountCodes.length > 0 && allLedgersReq.loading && !allLedgersReq.data;

  const filteredTransactions = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.toLowerCase().trim();
    return data.transactions.filter((t) => {
      if (directionFilter === 'DEBIT' && !(t.debit > 0)) return false;
      if (directionFilter === 'CREDIT' && !(t.credit > 0)) return false;
      if (q) {
        return (
          (t.journal_number || '').toLowerCase().includes(q) ||
          (t.ref_doc || '').toLowerCase().includes(q) ||
          (t.description || '').toLowerCase().includes(q) ||
          (t.note || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, searchQuery, directionFilter]);

  const isFiltered = searchQuery.trim() !== '' || directionFilter !== 'ALL';
  const filteredSumDebit = useMemo(() => filteredTransactions.reduce((s, t) => s + t.debit, 0), [filteredTransactions]);
  const filteredSumCredit = useMemo(() => filteredTransactions.reduce((s, t) => s + t.credit, 0), [filteredTransactions]);

  const txPagination = usePagination(filteredTransactions, 20, [
    accountCode,
    range.start_date,
    range.end_date,
    searchQuery,
    directionFilter,
  ]);

  const accountMeta: ChartOfAccount = accounts.find((a) => a.account_code === accountCode) ?? {
    account_code: accountCode,
    account_name: data?.account_name ?? accountCode,
    account_type: data?.account_type ?? 'ASSET',
    normal_balance: data?.normal_balance ?? 'DEBIT',
  };
  const openingEntries = data?.opening_entries ?? [];
  const initialBal = data ? splitSaldoFourColumn(data.initial_balance, accountMeta.normal_balance) : null;
  const endingBal = data ? splitSaldoFourColumn(data.ending_balance, accountMeta.normal_balance) : null;

  return (
    <div className="space-y-4">
      {/* Mode Bar: Per Akun vs Semua Akun Bersaldo */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => setViewMode('single')}
            className={`px-3 py-1.5 rounded-md font-bold transition-colors cursor-pointer ${
              viewMode === 'single' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Per Akun (Split View)
          </button>
          <button
            type="button"
            onClick={() => setViewMode('all-active')}
            className={`px-3 py-1.5 rounded-md font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              viewMode === 'all-active' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Semua Akun Bersaldo ({activeAccountCodes.length})</span>
          </button>
        </div>
        <PeriodPicker value={period} onChange={setPeriod} />
      </div>

      {viewMode === 'all-active' ? (
        <div className="space-y-4">
          {allLoading && (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
              Memuat seluruh kartu buku besar bersaldo...
            </div>
          )}
          {!allLoading && allLedgers.length === 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
              Belum ada akun yang bersaldo atau bermutasi pada periode ini.
            </div>
          )}
          {!allLoading &&
            allLedgers.map((ledger) => {
              const initSplit = splitSaldoFourColumn(ledger.initial_balance, ledger.normal_balance);
              const endSplit = splitSaldoFourColumn(ledger.ending_balance, ledger.normal_balance);
              return (
                <div key={ledger.account_code} className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BookMarked className="w-4 h-4 text-blue-700" />
                      <h4 className="font-extrabold text-xs sm:text-sm text-slate-900">
                        Akun: <span className="font-mono text-blue-700">{ledger.account_code}</span> — {ledger.account_name}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountCode(ledger.account_code);
                        setViewMode('single');
                      }}
                      className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                    >
                      Buka Detail &amp; Cetak
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-slate-50/80 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                        <tr>
                          <th className="py-2 px-3 text-left w-24">Tanggal</th>
                          <th className="py-2 px-3 text-left">Uraian</th>
                          <th className="py-2 px-3 text-left w-32">Ref</th>
                          <th className="py-2 px-3 text-right w-28">Debit</th>
                          <th className="py-2 px-3 text-right w-28">Kredit</th>
                          <th className="py-2 px-3 text-right w-32 bg-slate-100/70">Saldo Debit</th>
                          <th className="py-2 px-3 text-right w-32 bg-slate-100/70">Saldo Kredit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className="bg-blue-50/50 font-semibold text-blue-950">
                          <td className="py-2 px-3 whitespace-nowrap">{range.start_date ? formatDateIndo(range.start_date) : '-'}</td>
                          <td className="py-2 px-3">Saldo awal</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-500">
                            {ledger.opening_entries?.[0]?.journal_number ?? 'SALDO-AWAL'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-400">-</td>
                          <td className="py-2 px-3 text-right font-mono text-slate-400">-</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums bg-blue-100/30">{moneyOrDash(initSplit.saldoDebit)}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums bg-blue-100/30">{moneyOrDash(initSplit.saldoKredit)}</td>
                        </tr>
                        {ledger.transactions.map((t) => {
                          const rowSplit = splitSaldoFourColumn(t.running_balance, ledger.normal_balance);
                          return (
                            <tr key={t.id} className="hover:bg-slate-50/70 text-slate-800">
                              <td className="py-1.5 px-3 whitespace-nowrap">{formatDateIndo(t.date)}</td>
                              <td className="py-1.5 px-3">{t.description}</td>
                              <td className="py-1.5 px-3 font-mono text-[11px] text-slate-500">{t.ref_doc || t.journal_number}</td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums text-blue-700">{moneyOrDash(t.debit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums text-emerald-700">{moneyOrDash(t.credit)}</td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums font-semibold bg-slate-50/70">
                                {moneyOrDash(rowSplit.saldoDebit)}
                              </td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums font-semibold bg-slate-50/70">
                                {moneyOrDash(rowSplit.saldoKredit)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="border-t border-slate-300 bg-slate-100 font-bold text-slate-900">
                        <tr>
                          <td colSpan={3} className="py-2 px-3">Saldo Akhir {ledger.account_code} — {ledger.account_name}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{moneyOrDash(ledger.total_debit)}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{moneyOrDash(ledger.total_credit)}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{moneyOrDash(endSplit.saldoDebit)}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{moneyOrDash(endSplit.saldoKredit)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              );
            })}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          {/* PANEL KIRI: Daftar Akun COA + Saldo Akhir */}
          <aside className="xl:col-span-3 bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs space-y-3 xl:sticky xl:top-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <h4 className="font-extrabold text-xs text-slate-900 uppercase tracking-wider">Daftar Akun Buku Besar</h4>
              <span className="text-[10px] font-bold text-slate-500">{sidebarAccounts.length} akun</span>
            </div>

            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={accountSearch}
                  onChange={(e) => setAccountSearch(e.target.value)}
                  placeholder="Cari akun (kode / nama)..."
                  className="w-full pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:bg-white focus:border-blue-500"
                />
              </div>
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyWithBalance}
                  onChange={(e) => setOnlyWithBalance(e.target.checked)}
                />
                <span>Hanya akun bersaldo / bermutasi</span>
              </label>
            </div>

            <div className="max-h-[540px] overflow-y-auto custom-scrollbar space-y-2.5 pr-1">
              {GROUPS.map((g) => {
                const items = sidebarAccounts.filter((a) => a.account_code.startsWith(g.prefix));
                if (items.length === 0) return null;
                return (
                  <div key={g.prefix} className="space-y-1">
                    <div className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider px-1.5">
                      {g.label}
                    </div>
                    {items.map((a) => {
                      const active = a.account_code === accountCode;
                      const bal = splitSaldoFourColumn(a.ending, a.normal_balance);
                      return (
                        <button
                          key={a.account_code}
                          type="button"
                          onClick={() => setAccountCode(a.account_code)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                            active
                              ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                              : 'bg-white text-slate-800 border-slate-100 hover:bg-slate-50 hover:border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className={`font-mono text-[11px] font-extrabold ${active ? 'text-blue-100' : 'text-blue-700'}`}>
                              {a.account_code}
                            </span>
                            <span
                              className={`font-mono text-[10.5px] tabular-nums font-bold ${
                                active
                                  ? 'text-white'
                                  : bal.abs === 0
                                  ? 'text-slate-400'
                                  : bal.abnormal
                                  ? 'text-rose-700'
                                  : 'text-slate-900'
                              }`}
                            >
                              {bal.abs === 0 ? '-' : `${formatRupiah(bal.abs)} (${bal.side})`}
                            </span>
                          </div>
                          <span className={`block text-[11px] truncate mt-0.5 ${active ? 'text-white font-semibold' : 'text-slate-600'}`}>
                            {a.account_name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* PANEL KANAN: Kartu Buku Besar Format 4 Kolom (Debit, Kredit, Saldo Debit, Saldo Kredit) */}
          <div className="xl:col-span-9 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                  <BookMarked className="w-4 h-4 text-blue-700" />
                  <span>Akun: {accountMeta.account_code} — {accountMeta.account_name}</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Format Buku Besar 4 Kolom Standar SAK EMKM • Saldo normal{' '}
                  <strong>{accountMeta.normal_balance === 'DEBIT' ? 'Debit (D)' : 'Kredit (K)'}</strong>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {data && (
                  <ExportMenu
                    reportId="general_ledger"
                    data={data}
                    ctx={{ periodLabel: range.label, startDate: range.start_date, endDate: range.end_date }}
                  />
                )}
                {data && (
                  <button
                    type="button"
                    onClick={() => setIsPrintOpen(true)}
                    className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Cetak</span>
                  </button>
                )}
              </div>
            </div>

            <ServerStatus loading={loading && !data} error={error} onRetry={reload} />

            {data && initialBal && endingBal && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-3">
                    <span className="text-[10px] font-bold text-blue-800 uppercase tracking-wider block">Saldo Awal</span>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span className="text-sm sm:text-base font-black font-mono tabular-nums text-blue-950">
                        {formatRupiah(initialBal.abs)}
                      </span>
                      <span className="px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 text-[10px] font-mono font-bold">
                        {initialBal.side}
                      </span>
                    </div>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Mutasi Debit</span>
                    <span className="text-sm sm:text-base font-black font-mono tabular-nums text-blue-700 block mt-0.5">
                      {formatRupiah(data.total_debit)}
                    </span>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Total Mutasi Kredit</span>
                    <span className="text-sm sm:text-base font-black font-mono tabular-nums text-emerald-700 block mt-0.5">
                      {formatRupiah(data.total_credit)}
                    </span>
                  </div>
                  <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
                    <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">Saldo Akhir</span>
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                      <span className={`text-sm sm:text-base font-black font-mono tabular-nums ${endingBal.abnormal ? 'text-rose-700' : 'text-emerald-950'}`}>
                        {formatRupiah(endingBal.abs)}
                      </span>
                      <span
                        className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-bold ${
                          endingBal.abnormal ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {endingBal.side}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Cari uraian, referensi, atau no. jurnal..."
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:border-blue-500 outline-none"
                    />
                  </div>
                  <select
                    aria-label="Filter arah mutasi buku besar"
                    value={directionFilter}
                    onChange={(e) => setDirectionFilter(e.target.value as 'ALL' | 'DEBIT' | 'CREDIT')}
                    className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-semibold text-slate-700"
                  >
                    <option value="ALL">Mutasi: Semua ({data.transactions.length})</option>
                    <option value="DEBIT">Debit Saja</option>
                    <option value="CREDIT">Kredit Saja</option>
                  </select>
                  {isFiltered && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setDirectionFilter('ALL');
                      }}
                      className="px-2.5 py-1.5 font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>

                {/* Tabel Buku Besar Format 4 Kolom Standar (Compact agar tidak terpotong) */}
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                      <tr>
                        <th className="py-2.5 px-2.5 text-left whitespace-nowrap">Tanggal</th>
                        <th className="py-2.5 px-2.5 text-left">Uraian</th>
                        <th className="py-2.5 px-2.5 text-left whitespace-nowrap">Ref</th>
                        <th className="py-2.5 px-2.5 text-right whitespace-nowrap">Debit</th>
                        <th className="py-2.5 px-2.5 text-right whitespace-nowrap">Kredit</th>
                        <th className="py-2.5 px-2.5 text-right whitespace-nowrap bg-slate-100/80">Saldo Debit</th>
                        <th className="py-2.5 px-2.5 text-right whitespace-nowrap bg-slate-100/80">Saldo Kredit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {/* Baris Saldo Awal */}
                      <tr className="bg-blue-50/70 font-bold text-blue-950">
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          {range.start_date ? formatDateIndo(range.start_date) : '-'}
                        </td>
                        <td className="py-2 px-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>Saldo awal</span>
                            {openingEntries.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setShowOpeningDetail((v) => !v)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 hover:bg-blue-200 text-blue-800 text-[10px] font-bold cursor-pointer"
                              >
                                {showOpeningDetail ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                <span>{openingEntries.length} jurnal pembuka</span>
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 font-mono text-[11px] text-blue-700 whitespace-nowrap">
                          {openingEntries[0]?.journal_number ?? 'SALDO-AWAL'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono text-slate-400">-</td>
                        <td className="py-2 px-2.5 text-right font-mono text-slate-400">-</td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums bg-blue-100/40 whitespace-nowrap">
                          {moneyOrDash(initialBal.saldoDebit)}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono tabular-nums bg-blue-100/40 whitespace-nowrap">
                          {moneyOrDash(initialBal.saldoKredit)}
                        </td>
                      </tr>

                      {/* Rincian Jurnal Pembuka (Expandable untuk audit) */}
                      {showOpeningDetail && openingEntries.length > 0 && (
                        <tr className="bg-amber-50/40">
                          <td colSpan={7} className="px-4 py-2.5">
                            <div className="text-[11px] space-y-1.5">
                              <div className="font-bold text-amber-950">
                                Komposisi Saldo Awal = Saldo Sebelum Periode ({formatRupiah(data.prior_balance ?? 0)}) + Jurnal Pembuka di Periode Ini:
                              </div>
                              <div className="border border-amber-200 rounded-lg bg-white overflow-hidden">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-amber-50 text-amber-900 font-bold">
                                    <tr>
                                      <th className="py-1.5 px-2.5 text-left">Tanggal</th>
                                      <th className="py-1.5 px-2.5 text-left">Ref Jurnal</th>
                                      <th className="py-1.5 px-2.5 text-left">Uraian</th>
                                      <th className="py-1.5 px-2.5 text-right">Debit</th>
                                      <th className="py-1.5 px-2.5 text-right">Kredit</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-amber-100">
                                    {openingEntries.map((oe) => (
                                      <tr key={oe.id}>
                                        <td className="py-1.5 px-2.5 whitespace-nowrap">{formatDateIndo(oe.date)}</td>
                                        <td className="py-1.5 px-2.5 font-mono font-bold text-amber-900 whitespace-nowrap">{oe.journal_number}</td>
                                        <td className="py-1.5 px-2.5 text-slate-700">{oe.description}</td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-blue-700 whitespace-nowrap">
                                          {moneyOrDash(oe.debit)}
                                        </td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                                          {moneyOrDash(oe.credit)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}

                      {filteredTransactions.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-400 italic">
                            Tidak ada mutasi transaksi pada periode ini.
                          </td>
                        </tr>
                      ) : (
                        txPagination.pageItems.map((t) => {
                          const rowSplit = splitSaldoFourColumn(t.running_balance, accountMeta.normal_balance);
                          return (
                            <tr key={t.id} className="text-slate-800 hover:bg-slate-50/70">
                              <td className="py-2 px-2.5 whitespace-nowrap">{formatDateIndo(t.date)}</td>
                              <td className="py-2 px-2.5">
                                <span className="font-medium text-slate-900">{t.description}</span>
                                {t.note && <span className="block text-[10px] text-slate-400">{t.note}</span>}
                              </td>
                              <td className="py-2 px-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap" title={t.journal_number}>
                                {t.ref_doc || t.journal_number}
                              </td>
                              <td className="py-2 px-2.5 text-right font-mono tabular-nums text-blue-700 whitespace-nowrap">
                                {moneyOrDash(t.debit)}
                              </td>
                              <td className="py-2 px-2.5 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">
                                {moneyOrDash(t.credit)}
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right font-mono tabular-nums font-bold bg-slate-50/70 whitespace-nowrap ${
                                  rowSplit.abnormal && rowSplit.saldoDebit > 0 ? 'text-rose-700' : 'text-slate-900'
                                }`}
                              >
                                {moneyOrDash(rowSplit.saldoDebit)}
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right font-mono tabular-nums font-bold bg-slate-50/70 whitespace-nowrap ${
                                  rowSplit.abnormal && rowSplit.saldoKredit > 0 ? 'text-rose-700' : 'text-slate-900'
                                }`}
                              >
                                {moneyOrDash(rowSplit.saldoKredit)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot className="border-t-2 border-slate-300">
                      {isFiltered && (
                        <tr className="bg-blue-50/60 font-bold text-blue-950 border-b border-slate-200">
                          <td colSpan={3} className="py-2 px-2.5">SUBTOTAL FILTER ({filteredTransactions.length} baris)</td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">{formatRupiah(filteredSumDebit)}</td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">{formatRupiah(filteredSumCredit)}</td>
                          <td colSpan={2} className="py-2 px-2.5 text-right text-[11px] font-normal text-slate-500">-</td>
                        </tr>
                      )}
                      <tr className="bg-slate-100 font-black text-slate-900">
                        <td colSpan={3} className="py-2.5 px-2.5">TOTAL MUTASI &amp; SALDO AKHIR</td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">{formatRupiah(data.total_debit)}</td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">{formatRupiah(data.total_credit)}</td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap bg-slate-200/60">
                          {moneyOrDash(endingBal.saldoDebit)}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap bg-slate-200/60">
                          {moneyOrDash(endingBal.saldoKredit)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <TablePagination
                  page={txPagination.page}
                  pageSize={txPagination.pageSize}
                  totalItems={filteredTransactions.length}
                  unfilteredTotal={data.transactions.length}
                  itemLabel="mutasi buku besar"
                  pageSizeOptions={[15, 20, 35, 50, 100]}
                  onPageChange={txPagination.setPage}
                  onPageSizeChange={txPagination.setPageSize}
                />

                <LedgerPrintModal
                  isOpen={isPrintOpen}
                  onClose={() => setIsPrintOpen(false)}
                  ledgerData={data}
                  accountMeta={accountMeta}
                  startDate={range.start_date}
                  endDate={range.end_date}
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
