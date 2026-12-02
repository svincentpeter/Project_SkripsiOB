import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Landmark, Scale, Search } from 'lucide-react';
import { accountingApi, mapTrialBalance } from '../../../services/api';
import { PeriodSelection, currentMonth, resolvePeriod } from '../../../services/accountingPeriod';
import { formatRupiah } from '../../../shared/utils/formatters';
import { ExportMenu } from '../../../shared/export/ExportMenu';
import { useServerData } from '../hooks/useServerData';
import { PeriodPicker } from './PeriodPicker';
import { ServerStatus } from './ServerStatus';

interface TrialBalanceTabProps {
  refreshKey?: number;
  onNavigateToReports: () => void;
  onOpenLedger?: (accountCode: string) => void;
  onOpenOpeningBalance?: () => void;
}

const TYPE_LABEL: Record<string, string> = {
  ASSET: 'Aset',
  LIABILITY: 'Kewajiban',
  EQUITY: 'Ekuitas',
  REVENUE: 'Pendapatan',
  EXPENSE: 'HPP & Beban',
};

export const TrialBalanceTab: React.FC<TrialBalanceTabProps> = ({
  refreshKey = 0,
  onNavigateToReports,
  onOpenLedger,
  onOpenOpeningBalance,
}) => {
  const [period, setPeriod] = useState<PeriodSelection>({ kind: 'month', month: currentMonth() });
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [hideZero, setHideZero] = useState<boolean>(true);

  const range = resolvePeriod(period);
  const { data, loading, error, reload } = useServerData(
    () =>
      accountingApi
        .trialBalance({ start_date: range.start_date, end_date: range.end_date })
        .then(mapTrialBalance),
    [range.start_date, range.end_date, refreshKey],
    { cacheKey: `accounting:trial-balance:${range.start_date ?? ''}:${range.end_date}:v${refreshKey}` },
  );

  const isFiltered = searchQuery.trim() !== '' || typeFilter !== 'ALL';

  const filteredRows = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.toLowerCase().trim();
    return data.rows.filter((r) => {
      if (typeFilter !== 'ALL' && r.account_type !== typeFilter) return false;
      const isZero = Math.abs(r.debit_balance) < 0.005 && Math.abs(r.credit_balance) < 0.005;
      if (hideZero && isZero) return false;
      if (q) {
        return (
          r.account_code.toLowerCase().includes(q) ||
          r.account_name.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, searchQuery, typeFilter, hideZero]);

  const filteredTotals = useMemo(
    () =>
      filteredRows.reduce(
        (acc, r) => ({
          debit: acc.debit + r.debit_balance,
          credit: acc.credit + r.credit_balance,
        }),
        { debit: 0, credit: 0 },
      ),
    [filteredRows],
  );

  const moneyCell = (val: number) => (Math.abs(val) >= 0.005 ? formatRupiah(val) : '-');

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
            <Scale className="w-4 h-4 text-blue-700" />
            <span>Neraca Saldo (Trial Balance • Standar SAK EMKM)</span>
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Rekapitulasi saldo akhir seluruh akun Buku Besar dalam format 2 kolom standar (Debit &amp; Kredit). Klik kode akun untuk membuka kartu Buku Besar.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodPicker value={period} onChange={setPeriod} />
          {onOpenOpeningBalance && (
            <button
              type="button"
              onClick={onOpenOpeningBalance}
              className="px-3 py-1.5 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Landmark className="w-3.5 h-3.5" />
              <span>Saldo Awal</span>
            </button>
          )}
          {data && (
            <ExportMenu
              reportId="trial_balance"
              data={data}
              ctx={{ periodLabel: range.label, startDate: range.start_date, endDate: range.end_date }}
            />
          )}
        </div>
      </div>

      <ServerStatus loading={loading && !data} error={error} onRetry={reload} />

      {data && (
        <>
          <div
            role="status"
            className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 font-bold ${
              data.is_balanced
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div className="flex items-center gap-2">
              {data.is_balanced ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              <span>
                {data.is_balanced
                  ? 'Seimbang (Balance): Total Debit sama dengan Total Kredit.'
                  : `Tidak seimbang, selisih ${formatRupiah(data.difference)}.`}
              </span>
            </div>
            <span className="font-mono text-[11px] tabular-nums">
              Debit {formatRupiah(data.total_debit)} · Kredit {formatRupiah(data.total_credit)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari kode atau nama akun..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:bg-white focus:border-blue-500 outline-none"
              />
            </div>
            <select
              aria-label="Filter klasifikasi akun neraca saldo"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-semibold text-slate-700"
            >
              <option value="ALL">Kelompok: Semua</option>
              <option value="ASSET">Aset (1-xxx)</option>
              <option value="LIABILITY">Kewajiban (2-xxx)</option>
              <option value="EQUITY">Ekuitas (3-xxx)</option>
              <option value="REVENUE">Pendapatan (4-xxx)</option>
              <option value="EXPENSE">HPP &amp; Beban (5/6-xxx)</option>
            </select>
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 cursor-pointer font-semibold text-slate-700">
              <input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} />
              <span>Sembunyikan akun Rp 0</span>
            </label>
            {(searchQuery || typeFilter !== 'ALL' || !hideZero) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTypeFilter('ALL');
                  setHideZero(true);
                }}
                className="px-2.5 py-1.5 font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer"
              >
                Reset
              </button>
            )}
            <span className="text-[11px] font-semibold text-slate-500 ml-auto">
              Menampilkan <strong className="text-slate-800">{filteredRows.length}</strong> dari {data.rows.length} akun COA
            </span>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-2.5 px-3 text-left w-28">Kode Akun</th>
                  <th className="py-2.5 px-3 text-left">Nama Akun</th>
                  <th className="py-2.5 px-3 text-left w-32">Kelompok</th>
                  <th className="py-2.5 px-3 text-right w-40">Debit (Rp)</th>
                  <th className="py-2.5 px-3 text-right w-40">Kredit (Rp)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400 italic">
                      Tidak ada akun yang bersaldo pada periode ini.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((r) => {
                    const isZero = Math.abs(r.debit_balance) < 0.005 && Math.abs(r.credit_balance) < 0.005;
                    return (
                      <tr
                        key={r.account_code}
                        className={`hover:bg-slate-50/80 ${isZero ? 'text-slate-400' : 'text-slate-800'}`}
                      >
                        <td className="py-2 px-3 font-mono font-bold whitespace-nowrap">
                          {onOpenLedger ? (
                            <button
                              type="button"
                              onClick={() => onOpenLedger(r.account_code)}
                              className="text-blue-700 hover:underline cursor-pointer"
                              title={`Buka Buku Besar ${r.account_code}`}
                            >
                              {r.account_code}
                            </button>
                          ) : (
                            r.account_code
                          )}
                        </td>
                        <td className="py-2 px-3 font-semibold">{r.account_name}</td>
                        <td className="py-2 px-3 text-slate-500">{TYPE_LABEL[r.account_type] ?? r.account_type}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-blue-800 whitespace-nowrap">
                          {moneyCell(r.debit_balance)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-emerald-800 whitespace-nowrap">
                          {moneyCell(r.credit_balance)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="border-t-2 border-slate-300">
                {isFiltered && (
                  <tr className="bg-blue-50/70 font-bold text-blue-950 border-b border-slate-200">
                    <td colSpan={3} className="py-2 px-3">
                      SUBTOTAL FILTER ({filteredRows.length} akun)
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatRupiah(filteredTotals.debit)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatRupiah(filteredTotals.credit)}
                    </td>
                  </tr>
                )}
                <tr className="bg-slate-100 font-black text-slate-900">
                  <td colSpan={3} className="py-2.5 px-3">
                    TOTAL NERACA SALDO{' '}
                    <span className={`ml-2 text-[11px] font-bold ${data.is_balanced ? 'text-emerald-700' : 'text-rose-700'}`}>
                      ({data.is_balanced ? 'Seimbang / Balance' : `Selisih ${formatRupiah(data.difference)}`})
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatRupiah(data.total_debit)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatRupiah(data.total_credit)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <button
            type="button"
            onClick={onNavigateToReports}
            className="text-xs font-bold text-blue-700 hover:underline flex items-center gap-1 cursor-pointer"
          >
            <span>Lanjut ke Laporan Keuangan SAK EMKM</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </>
      )}
    </div>
  );
};
