import React, { useState } from 'react';
import { CalendarClock, Plus } from 'lucide-react';
import { accountingApi, mapJournalPage } from '../../../services/api';
import { PeriodSelection, currentMonth, resolvePeriod } from '../../../services/accountingPeriod';
import { formatDateIndo, formatRupiah } from '../../../shared/utils/formatters';
import { ExportMenu } from '../../../shared/export/ExportMenu';
import { useServerData } from '../hooks/useServerData';
import { PeriodPicker } from './PeriodPicker';
import { ServerStatus } from './ServerStatus';

interface AdjustingJournalTabProps {
  refreshKey?: number;
  onOpenAjpModal?: () => void;
  onOpenManualModal?: () => void;
}

const ADJUSTING_TYPES = [
  'ADJUSTING_ENTRY',
  'ADJUSTING_REVERSAL',
  'DEPRECIATION',
  'BANK_RECON_ADJUSTMENT',
  'MANUAL_ADJUSTMENT',
  'MANUAL_REVERSAL',
].join(',');

/**
 * Tampilan Jurnal Penyesuaian (AJP) 5 Kolom Standar Akuntansi:
 * Tanggal | Akun | Ref | Debit | Kredit (+ baris Total di bawah).
 */
export const AdjustingJournalTab: React.FC<AdjustingJournalTabProps> = ({
  refreshKey = 0,
  onOpenAjpModal,
  onOpenManualModal,
}) => {
  const [period, setPeriod] = useState<PeriodSelection>({ kind: 'month', month: currentMonth() });
  const range = resolvePeriod(period);

  const { data, loading, error, reload } = useServerData(
    () =>
      accountingApi
        .journals({
          start_date: range.start_date,
          end_date: range.end_date,
          types: ADJUSTING_TYPES,
          page: 1,
          per_page: 100,
        })
        .then(mapJournalPage),
    [range.start_date, range.end_date, refreshKey],
    { cacheKey: `accounting:adjusting-journals:${range.start_date ?? ''}:${range.end_date}:v${refreshKey}` },
  );

  const journals = data?.journals ?? [];

  // Urutkan kronologis dari tanggal terawal ke terakhir agar rapi seperti buku jurnal penyesuaian
  const orderedJournals = [...journals].sort((a, b) => {
    const cmp = (a.date || '').localeCompare(b.date || '');
    return cmp !== 0 ? cmp : (a.journal_number || '').localeCompare(b.journal_number || '');
  });

  const totalDebit = orderedJournals.reduce(
    (sum, j) => sum + j.lines.reduce((s, l) => s + (l.debit || 0), 0),
    0,
  );
  const totalCredit = orderedJournals.reduce(
    (sum, j) => sum + j.lines.reduce((s, l) => s + (l.credit || 0), 0),
    0,
  );

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-blue-700" />
            <span>Jurnal Penyesuaian (Adjusting Journal Entries)</span>
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Format standar 5 kolom (Tanggal, Akun, Ref, Debit, Kredit) mencakup AJP akrual/dibayar di muka, penyusutan aset tetap, rekonsiliasi bank, dan koreksi manual.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodPicker value={period} onChange={setPeriod} />
          <ExportMenu
            reportId="adjusting_journal"
            data={orderedJournals}
            ctx={{ periodLabel: range.label, startDate: range.start_date, endDate: range.end_date }}
          />
          {onOpenAjpModal && (
            <button
              type="button"
              onClick={onOpenAjpModal}
              className="px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              <span>+ AJP Akrual / Prabayar</span>
            </button>
          )}
          {onOpenManualModal && (
            <button
              type="button"
              onClick={onOpenManualModal}
              className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ Jurnal Manual</span>
            </button>
          )}
        </div>
      </div>

      <ServerStatus loading={loading && !data} error={error} onRetry={reload} />

      {data && (
        <div className="border border-slate-300 rounded-xl overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-emerald-50/90 text-slate-900 font-extrabold border-b-2 border-slate-300 text-[12px]">
                <th className="py-2.5 px-3 text-left w-32 border-r border-slate-200">Tanggal</th>
                <th className="py-2.5 px-3 text-left border-r border-slate-200">Akun</th>
                <th className="py-2.5 px-3 text-center w-24 border-r border-slate-200">Ref</th>
                <th className="py-2.5 px-3 text-right w-40 border-r border-slate-200">Debit</th>
                <th className="py-2.5 px-3 text-right w-40">Kredit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {orderedJournals.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400 italic">
                    Belum ada jurnal penyesuaian pada periode {range.label}. Klik tombol &ldquo;+ AJP Akrual / Prabayar&rdquo; atau &ldquo;+ Jurnal Manual&rdquo; untuk mencatat penyesuaian akhir bulan.
                  </td>
                </tr>
              ) : (
                orderedJournals.map((journal) => {
                  // Pastikan baris Debit tampil lebih dulu daripada baris Kredit (standar akuntansi)
                  const sortedLines = [...journal.lines].sort((a, b) => (b.debit > 0 ? 1 : 0) - (a.debit > 0 ? 1 : 0));
                  return (
                    <React.Fragment key={journal.id}>
                      {sortedLines.map((line, idx) => {
                        const isCredit = line.credit > 0 && !(line.debit > 0);
                        return (
                          <tr
                            key={`${journal.id}-${idx}`}
                            className={`hover:bg-slate-50/80 text-slate-900 ${
                              idx === 0 ? 'border-t border-slate-300' : ''
                            }`}
                            title={`${journal.journal_number} — ${journal.description}`}
                          >
                            <td className="py-2 px-3 whitespace-nowrap border-r border-slate-200 text-slate-700 font-medium">
                              {idx === 0 ? formatDateIndo(journal.date) : ''}
                            </td>
                            <td className={`py-2 px-3 border-r border-slate-200 ${isCredit ? 'pl-10 text-slate-700' : 'font-semibold text-slate-900'}`}>
                              <span>{line.account_name}</span>
                              {idx === sortedLines.length - 1 && journal.description && (
                                <span className="block text-[10.5px] text-slate-400 italic mt-0.5 font-normal">
                                  ({journal.description})
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-center font-mono text-[11px] font-bold text-slate-600 border-r border-slate-200 whitespace-nowrap">
                              {line.account_code}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 border-r border-slate-200 whitespace-nowrap">
                              {line.debit > 0 ? formatRupiah(line.debit) : ''}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                              {line.credit > 0 ? formatRupiah(line.credit) : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
            <tfoot className="border-t-2 border-slate-300">
              <tr className="bg-emerald-50/90 font-black text-slate-900 text-xs">
                <td colSpan={2} className="py-2.5 px-3 text-center border-r border-slate-200">
                  Total
                </td>
                <td className="py-2.5 px-3 border-r border-slate-200" />
                <td className="py-2.5 px-3 text-right font-mono tabular-nums border-r border-slate-200 whitespace-nowrap">
                  {formatRupiah(totalDebit)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                  {formatRupiah(totalCredit)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
};
