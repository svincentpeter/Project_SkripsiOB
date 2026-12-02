import React, { useEffect, useRef, useState } from 'react';
import {
  Banknote, BookMarked, BookOpen, CalendarClock, CreditCard, ExternalLink, Factory, FileText, Landmark, ListTree, Lock, LockOpen, Plus, RefreshCw, Scale, ShieldCheck, Users, Wallet,
} from 'lucide-react';
import {
  ChartOfAccount,
  DebtPaymentInput,
  JournalEntry,
  ManualJournalPayload,
  OpeningBalanceInput,
  PayableInvoice,
  ProductItem,
  SupplierItem,
} from '../../shared/types';
import { accountingApi } from '../../services/api';
import type { ApiJournal } from '../../services/api';
import { sakEmkmApi } from '../../services/api/sakEmkmApi';
import type { AdjustingEntryInput } from '../../shared/types/sakEmkm';
import { useDialog, useToast } from '../../shared/components';
import { previousMonth } from '../../services/accountingPeriod';
import { formatDateIndo } from '../../shared/utils/formatters';
import { ExportMenu } from '../../shared/export/ExportMenu';
import { clearServerDataCache, useServerData } from './hooks/useServerData';
import {
  AccountsPayableTab,
  AccountsReceivableTab,
  AdjustingEntryModal,
  AdjustingJournalTab,
  BankReconciliationTab,
  CashBankTab,
  ChartOfAccountsTab,
  FixedAssetsTab,
  GeneralLedgerTab,
  JournalTab,
  ManualJournalModal,
  OpeningBalanceTab,
  OpeningSubTab,
  PeriodClosingModal,
  SakEmkmReportTab,
  TrialBalanceTab,
} from './components';

export type AccountingTabKey =
  | 'opening-balance'
  | 'journals'
  | 'ledger'
  | 'trial-balance'
  | 'adjusting-journals'
  | 'accounts'
  | 'receivables'
  | 'payables'
  | 'reports'
  | 'cash'
  | 'fixed-assets'
  | 'bank-recon';

interface GeneralLedgerScreenProps {
  ledgerVersion: number;
  accounts: ChartOfAccount[];
  products?: ProductItem[];
  suppliers?: SupplierItem[];
  payableInvoices: PayableInvoice[];
  cashInDrawer: number;
  cashDrawerLimit?: number;
  canReopenPeriod: boolean;
  /** Akses `accounting_hub`. Tanpa itu hanya tab buku pembantu / kas yang diizinkan yang tampil. */
  canUseHub: boolean;
  /** Izin `accounts_payable`: tab Pembantu Utang (juga tampil dengan `accounting_hub`). */
  canUsePayables?: boolean;
  /** Izin `accounts_receivable`: tab Pembantu Piutang & Pelunasan Pelanggan (juga untuk Kasir). */
  canUseReceivables?: boolean;
  /** Izin `fixed_assets`: register aset tetap & penyusutan. */
  canManageFixedAssets?: boolean;
  /** Izin `bank_reconciliation`: rekonsiliasi Bank BCA (1-102). */
  canReconcileBank?: boolean;
  onAddManualJournal: (payload: ManualJournalPayload) => Promise<boolean>;
  onReverseJournal: (journal: JournalEntry, reason: string) => Promise<boolean>;
  onClosePeriod: (period: string, notes: string) => Promise<boolean>;
  onReopenPeriod: (period: string, reason: string) => Promise<boolean>;
  onPostOpeningBalance: (input: OpeningBalanceInput) => Promise<boolean>;
  onPayDebt: (input: DebtPaymentInput) => void;
  onNavigateToFinancials?: () => void;
  initialTab?: AccountingTabKey;
  /** Izin `cash_session_approve`: menyetujui tutup shift kasir. */
  canApproveCash?: boolean;
  /** Izin `cash_movement`: setor bank, prive, setoran modal. */
  canMoveCash?: boolean;
  /** Dipanggil saat tab di layar ini (Kas & Bank, Aset Tetap, Rekonsiliasi Bank, Saldo Awal) membukukan jurnal: App memuat ulang laporan dan saldo kas. */
  onLedgerChanged?: (journals: ApiJournal[]) => void;
  /** Dipanggil setelah Owner menambah/mengubah/menghapus akun COA agar daftar akun global disegarkan. */
  onAccountsChanged?: () => Promise<void> | void;
  /** Dipanggil setelah saldo awal persediaan menambah batch FIFO agar katalog produk disegarkan. */
  onProductsChanged?: () => void;
  /** Dipanggil setelah saldo awal utang dicatat agar daftar faktur hutang disegarkan. */
  onPayablesChanged?: () => void;
  /** Dipanggil setelah Owner menyetujui (ACC) shift kasir agar notifikasi lonceng langsung diperbarui. */
  onShiftApproved?: () => void;
}

const TABS: { id: AccountingTabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'opening-balance', label: 'Saldo Awal', icon: Landmark },
  { id: 'journals', label: 'Jurnal Umum', icon: BookOpen },
  { id: 'ledger', label: 'Buku Besar', icon: BookMarked },
  { id: 'trial-balance', label: 'Neraca Saldo', icon: Scale },
  { id: 'adjusting-journals', label: 'Jurnal Penyesuaian', icon: CalendarClock },
  { id: 'accounts', label: 'Daftar Akun (COA)', icon: ListTree },
  { id: 'receivables', label: 'Pembantu Piutang', icon: Users },
  { id: 'payables', label: 'Pembantu Utang', icon: CreditCard },
  { id: 'reports', label: 'Laporan Keuangan', icon: FileText },
  { id: 'cash', label: 'Kas & Bank', icon: Wallet },
  { id: 'fixed-assets', label: 'Aset Tetap', icon: Factory },
  { id: 'bank-recon', label: 'Rekonsiliasi Bank', icon: Banknote },
];

interface TabAccess {
  hub: boolean;
  payables: boolean;
  receivables: boolean;
  cash: boolean;
  fixedAssets: boolean;
  bankRecon: boolean;
}

/** Laporan hub butuh accounting_hub; buku pembantu, kas dan modul SAK EMKM punya kunci izin sendiri (tanpa 403). */
const isTabAllowed = (id: AccountingTabKey, access: TabAccess): boolean => {
  if (id === 'cash') return access.cash;
  if (id === 'fixed-assets') return access.fixedAssets;
  if (id === 'bank-recon') return access.bankRecon;
  if (id === 'payables') return access.hub || access.payables;
  if (id === 'receivables') return access.hub || access.receivables;
  return access.hub;
};

export const GeneralLedgerScreen: React.FC<GeneralLedgerScreenProps> = ({
  ledgerVersion,
  accounts,
  products = [],
  suppliers = [],
  payableInvoices,
  cashInDrawer,
  cashDrawerLimit = 5000000,
  canReopenPeriod,
  canUseHub,
  canUsePayables = false,
  canUseReceivables = false,
  canManageFixedAssets = false,
  canReconcileBank = false,
  onAddManualJournal,
  onReverseJournal,
  onClosePeriod,
  onReopenPeriod,
  onPostOpeningBalance,
  onPayDebt,
  onNavigateToFinancials,
  initialTab = 'journals',
  canApproveCash = false,
  canMoveCash = false,
  onLedgerChanged,
  onAccountsChanged,
  onProductsChanged,
  onPayablesChanged,
  onShiftApproved,
}) => {
  const access: TabAccess = {
    hub: canUseHub,
    payables: canUsePayables,
    receivables: canUseReceivables,
    cash: canApproveCash || canMoveCash,
    fixedAssets: canManageFixedAssets,
    bankRecon: canReconcileBank,
  };
  const visibleTabs = TABS.filter((t) => isTabAllowed(t.id, access));
  const [selectedTab, setSelectedTab] = useState<AccountingTabKey>(initialTab);
  useEffect(() => {
    if (initialTab) setSelectedTab(initialTab);
  }, [initialTab]);
  const [openingSubTab, setOpeningSubTab] = useState<OpeningSubTab>('sync');
  const [focusedLedgerAccount, setFocusedLedgerAccount] = useState<string | undefined>(undefined);
  const activeTab = visibleTabs.some((t) => t.id === selectedTab) ? selectedTab : visibleTabs[0]?.id;
  const onPayablesChangedRef = useRef(onPayablesChanged);
  onPayablesChangedRef.current = onPayablesChanged;
  useEffect(() => {
    if (activeTab === 'payables') {
      onPayablesChangedRef.current?.();
    }
  }, [activeTab, ledgerVersion]);
  const [isManualOpen, setIsManualOpen] = useState(false);
  const [isClosingOpen, setIsClosingOpen] = useState(false);
  const [isAdjustingOpen, setIsAdjustingOpen] = useState(false);
  const [manualRefresh, setManualRefresh] = useState(0);
  const effectiveVersion = ledgerVersion + manualRefresh;
  const toast = useToast();
  const dialog = useDialog();

  const handleForceRefresh = () => {
    clearServerDataCache('accounting:');
    setManualRefresh((n) => n + 1);
  };

  const openAccountLedger = (accountCode: string) => {
    setFocusedLedgerAccount(accountCode);
    setSelectedTab('ledger');
  };

  const openOpeningSubTab = (sub: OpeningSubTab) => {
    setOpeningSubTab(sub);
    setSelectedTab('opening-balance');
  };

  // Hanya POST yang ditangkap: pekerjaan setelah sukses di luar catch agar galat UI tidak tampil sebagai "ditolak" untuk AJP yang sudah dibukukan.
  const handleAdjustingEntry = async (input: AdjustingEntryInput): Promise<boolean> => {
    const res = await sakEmkmApi.createAdjustingEntry(input).catch((err: unknown) => {
      toast.error('AJP Ditolak Server', err instanceof Error ? err.message : 'Permintaan ditolak server.');
      return null;
    });
    if (!res) return false;
    onLedgerChanged?.(res.journals);
    toast.success('AJP Dibukukan', `${res.journals.map((j) => j.entry_number).join(' dan pembaliknya ')} tersimpan di server.`);
    return true;
  };

  // Endpoint periode khusus accounting_hub: tanpa akses itu jangan kirim permintaan.
  const periods = useServerData(
    () => accountingApi.periods(),
    [effectiveVersion, canUseHub],
    { enabled: canUseHub, cacheKey: `accounting:periods:v${effectiveVersion}` },
  );

  const lockDate = periods.data?.lock_date ?? null;
  const latestClosing = periods.data?.closings.find((c) => !c.reopened_at) ?? null;
  const badges: Partial<Record<AccountingTabKey, number>> = {
    payables: payableInvoices.filter((i) => i.status !== 'LUNAS').length,
  };

  const handleReopen = async () => {
    if (!latestClosing) return;
    const reason = await dialog.prompt({
      title: `Buka Kembali Periode ${latestClosing.period}`,
      message: 'Masukkan alasan membuka kembali periode tutup buku ini. Periode akan kembali menerima transaksi dan jurnal.',
      placeholder: 'Contoh: Koreksi jurnal penyesuaian akhir bulan',
      confirmLabel: 'Buka Periode',
      cancelLabel: 'Batal',
      tone: 'warning',
      required: true,
    });
    if (!reason?.trim()) return;
    await onReopenPeriod(latestClosing.period, reason.trim());
  };

  return (
    <div className="flex-1 p-4 sm:p-6 overflow-y-auto custom-scrollbar bg-[#F8FAFC] text-slate-900 space-y-5">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-blue-700 uppercase tracking-wider mb-1">
              <ShieldCheck className="w-4 h-4" />
              <span>Buku Kerja Akuntansi • SAK EMKM</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">Buku Besar & Siklus Akuntansi</h1>
            <p className="text-xs text-slate-500 mt-0.5">Semua angka dihitung server dari jurnal yang sudah dibukukan.</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleForceRefresh}
              title="Muat ulang data terbaru dari server"
              className="px-2.5 py-2 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>Segarkan</span>
            </button>
            {canUseHub && (
              <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-xl text-xs">
                <Lock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                <span className="text-slate-600 font-medium">
                  {lockDate ? `Terkunci s/d ${formatDateIndo(lockDate)}` : 'Belum ada periode ditutup'}
                </span>
                <button type="button" onClick={() => setIsClosingOpen(true)}
                  className="px-2.5 py-1 text-[11px] font-bold text-white bg-slate-800 hover:bg-slate-900 rounded-lg cursor-pointer">
                  Tutup Buku
                </button>
                {canReopenPeriod && latestClosing && (
                  <button type="button" onClick={handleReopen}
                    className="px-2.5 py-1 text-[11px] font-bold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded-lg flex items-center gap-1 cursor-pointer">
                    <LockOpen className="w-3 h-3" />
                    <span>Buka {latestClosing.period}</span>
                  </button>
                )}
                {latestClosing && <ExportMenu reportId="period_closing" data={latestClosing} ctx={{ periodLabel: latestClosing.period }} />}
              </div>
            )}

            {canUseHub && (
              <button type="button" onClick={() => setIsAdjustingOpen(true)}
                className="px-3 py-2 text-xs font-bold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                <span>AJP Akrual / Dibayar di Muka</span>
              </button>
            )}
            {canUseHub && (
              <button type="button" onClick={() => setIsManualOpen(true)}
                className="px-3 py-2 text-xs font-extrabold text-white bg-blue-600 hover:bg-blue-700 rounded-xl flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap">
                <Plus className="w-4 h-4 shrink-0" />
                <span>Jurnal Penyesuaian</span>
              </button>
            )}
          </div>
        </div>

        {(() => {
          type GroupDef = {
            id: string;
            label: string;
            icon: React.ComponentType<{ className?: string }>;
            tabs: AccountingTabKey[];
          };
          const groups: GroupDef[] = [
            { id: 'bookkeeping', label: 'Pembukuan', icon: BookOpen, tabs: ['opening-balance', 'journals', 'ledger', 'trial-balance', 'adjusting-journals'] },
            { id: 'treasury', label: 'Kas & Bank', icon: Wallet, tabs: ['cash', 'bank-recon'] },
            { id: 'payables', label: 'Utang & Piutang', icon: CreditCard, tabs: ['receivables', 'payables'] },
            { id: 'master', label: 'Aset & Akun', icon: ListTree, tabs: ['accounts', 'fixed-assets'] },
            { id: 'reports', label: 'Laporan SAK EMKM', icon: FileText, tabs: ['reports'] },
          ];

          const visibleGroups = groups
            .map((g) => ({
              ...g,
              allowedTabs: g.tabs.filter((t) => visibleTabs.some((vt) => vt.id === t)),
            }))
            .filter((g) => g.allowedTabs.length > 0);

          const activeGroup = visibleGroups.find((g) => activeTab && g.allowedTabs.includes(activeTab));

          return (
            <div className="space-y-2.5">
              <div
                role="tablist"
                aria-label="Menu utama akuntansi"
                className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 p-1.5 bg-slate-100 rounded-xl border border-slate-200 text-xs font-bold overflow-x-auto scrollbar-none"
              >
                {visibleGroups.map((group) => {
                  const Icon = group.icon;
                  const isActive = activeGroup?.id === group.id;
                  const groupBadge = group.allowedTabs.reduce((sum, id) => sum + (badges[id] ?? 0), 0);
                  return (
                    <button
                      key={group.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        if (!isActive) setSelectedTab(group.allowedTabs[0]);
                      }}
                      className={`px-3.5 py-2 rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-blue-600 text-white border-blue-700 shadow-xs font-extrabold'
                          : 'bg-white text-slate-700 border-slate-200/90 hover:text-slate-900 hover:border-slate-300'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{group.label}</span>
                      {groupBadge > 0 && (
                        <span
                          className={`px-1.5 rounded-full text-[10px] font-mono ${
                            isActive ? 'bg-white text-blue-700' : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {groupBadge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {activeGroup && activeGroup.allowedTabs.length > 1 && (
                <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 pt-0.5 text-xs overflow-x-auto scrollbar-none">
                  {activeGroup.allowedTabs.map((tabId) => {
                    const meta = TABS.find((t) => t.id === tabId);
                    if (!meta) return null;
                    const SubIcon = meta.icon;
                    const isSubActive = activeTab === tabId;
                    return (
                      <button
                        key={tabId}
                        type="button"
                        onClick={() => setSelectedTab(tabId)}
                        className={`px-3 py-1.5 rounded-lg border flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                          isSubActive
                            ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                        }`}
                      >
                        <SubIcon className="w-3.5 h-3.5" />
                        <span>{meta.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      <div className="pt-1">
        {activeTab === 'opening-balance' && (
          <OpeningBalanceTab
            refreshKey={effectiveVersion}
            isOwner={canReopenPeriod}
            initialSubTab={openingSubTab}
            products={products}
            suppliers={suppliers}
            onLedgerChanged={onLedgerChanged}
            onProductsChanged={onProductsChanged}
            onPayablesChanged={onPayablesChanged}
            onNavigateToTrialBalance={() => setSelectedTab('trial-balance')}
            onNavigateToLedger={openAccountLedger}
            onNavigateToAccounts={() => setSelectedTab('accounts')}
            onNavigateToReceivables={() => setSelectedTab('receivables')}
            onNavigateToPayables={() => setSelectedTab('payables')}
            onNavigateToFixedAssets={canManageFixedAssets ? () => setSelectedTab('fixed-assets') : undefined}
          />
        )}
        {activeTab === 'journals' && (
          <JournalTab refreshKey={effectiveVersion} onOpenManualModal={() => setIsManualOpen(true)} onReverseJournal={onReverseJournal} />
        )}
        {activeTab === 'ledger' && (
          <GeneralLedgerTab accounts={accounts} refreshKey={effectiveVersion} initialAccountCode={focusedLedgerAccount} />
        )}
        {activeTab === 'trial-balance' && (
          <TrialBalanceTab
            refreshKey={effectiveVersion}
            onNavigateToReports={() => setSelectedTab('reports')}
            onOpenLedger={openAccountLedger}
            onOpenOpeningBalance={() => openOpeningSubTab('sync')}
          />
        )}
        {activeTab === 'adjusting-journals' && (
          <AdjustingJournalTab
            refreshKey={effectiveVersion}
            onOpenAjpModal={() => setIsAdjustingOpen(true)}
            onOpenManualModal={() => setIsManualOpen(true)}
          />
        )}
        {activeTab === 'accounts' && (
          <ChartOfAccountsTab accounts={accounts} onAccountsChanged={onAccountsChanged ?? (() => {})} />
        )}
        {activeTab === 'receivables' && (
          <AccountsReceivableTab
            refreshKey={effectiveVersion}
            onLedgerChanged={onLedgerChanged}
            onNavigateToLedger={canUseHub ? openAccountLedger : undefined}
            onNavigateToOpeningReceivables={canUseHub ? () => openOpeningSubTab('sync') : undefined}
          />
        )}
        {activeTab === 'payables' && <AccountsPayableTab invoices={payableInvoices} cashInDrawer={cashInDrawer} onPayDebt={onPayDebt} />}
        {activeTab === 'reports' && <SakEmkmReportTab refreshKey={effectiveVersion} />}
        {activeTab === 'cash' && (
          <CashBankTab
            refreshKey={effectiveVersion}
            canApprove={canApproveCash}
            canMove={canMoveCash}
            cashInDrawer={cashInDrawer}
            cashDrawerLimit={cashDrawerLimit}
            onLedgerChanged={onLedgerChanged ?? (() => {})}
            onShiftApproved={onShiftApproved}
          />
        )}
        {activeTab === 'fixed-assets' && <FixedAssetsTab refreshKey={effectiveVersion} onJournalsPosted={onLedgerChanged} />}
        {activeTab === 'bank-recon' && <BankReconciliationTab refreshKey={effectiveVersion} onJournalsPosted={onLedgerChanged} lockDate={lockDate} />}
        {visibleTabs.length === 0 && (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-500">
            Peran Anda belum memiliki akses ke menu akuntansi mana pun. Hubungi pemilik untuk mengatur hak akses.
          </div>
        )}
      </div>

      {canUseHub && (
        <>
          <ManualJournalModal isOpen={isManualOpen} onClose={() => setIsManualOpen(false)} accounts={accounts} onSubmit={onAddManualJournal} />
          <AdjustingEntryModal isOpen={isAdjustingOpen} onClose={() => setIsAdjustingOpen(false)} accounts={accounts} onSubmit={handleAdjustingEntry} />
          <PeriodClosingModal
            isOpen={isClosingOpen}
            onClose={() => setIsClosingOpen(false)}
            suggestedPeriod={periods.data?.suggested_period ?? previousMonth()}
            lockDate={lockDate}
            onConfirm={onClosePeriod}
          />
        </>
      )}
    </div>
  );
};
