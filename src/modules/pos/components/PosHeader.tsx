import React from 'react';
import { ArrowLeft, Clock, HelpCircle, LogOut, Receipt, Search, Users, X } from 'lucide-react';
import { UserSession } from '../../../shared/types';
import { CashShiftControl, CashShiftStatus } from './CashShiftControl';
import logoOmahBan from '../../../assets/brand/logo-omah-ban.png';

interface PosHeaderProps {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  canAccessBackoffice: boolean;
  onExitToBackoffice?: () => void;
  parkedCount: number;
  onOpenParkedDrawer: () => void;
  cashInDrawer: number | null;
  canUseCashSession: boolean;
  shiftModalTrigger?: number;
  onShiftStatusChange?: (status: CashShiftStatus) => void;
  canAccessReceipts: boolean;
  onNavigateToReceipts?: () => void;
  canAccessReceivables?: boolean;
  onNavigateToReceivables?: () => void;
  onOpenGuide?: () => void;
  cashierName: string;
  currentUser?: UserSession | null;
  onRequestLogout?: () => void;
}

export const PosHeader: React.FC<PosHeaderProps> = ({
  searchInputRef,
  searchQuery,
  onSearchChange,
  canAccessBackoffice,
  onExitToBackoffice,
  parkedCount,
  onOpenParkedDrawer,
  cashInDrawer,
  canUseCashSession,
  shiftModalTrigger,
  onShiftStatusChange,
  canAccessReceipts,
  onNavigateToReceipts,
  canAccessReceivables = false,
  onNavigateToReceivables,
  onOpenGuide,
  cashierName,
  currentUser,
  onRequestLogout,
}) => {
  return (
    <header className="w-full min-h-14 py-2 lg:py-0 lg:h-13 px-3 sm:px-4 bg-white border-b border-slate-200 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 lg:gap-3 shrink-0 z-20">
      {/* Kiri: Navigasi Backoffice / Identitas Kasir */}
      <div className="flex items-center gap-2 shrink-0">
        {canAccessBackoffice && onExitToBackoffice ? (
          <button
            type="button"
            onClick={onExitToBackoffice}
            className="h-8 px-2 rounded-lg hover:bg-slate-100 active:scale-[0.98] text-slate-600 hover:text-slate-900 transition-[background-color,color,transform] duration-150 cursor-pointer flex items-center gap-1.5 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            title="Kembali ke Dashboard Backoffice"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="text-xs font-semibold hidden sm:inline">Dashboard</span>
          </button>
        ) : (
          <div
            className="flex items-center gap-2 h-8 px-1 shrink-0"
            title="Terminal Kasir Omah Ban Cabang 3"
          >
            <img src={logoOmahBan} alt="Omah Ban" className="h-5 w-auto object-contain shrink-0" />
            <div className="leading-tight hidden sm:block">
              <span className="font-bold text-xs text-slate-900 block">Kasir OB3</span>
            </div>
          </div>
        )}
      </div>

      {/* Tengah (Desktop >=1024px) / Baris ke-2 Penuh (Mobile & Tablet): Pencarian Cepat */}
      <div className="relative order-3 w-full lg:order-none lg:w-auto lg:flex-1 lg:max-w-2xl min-w-0">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Cari ukuran, merk, motif, tahun, atau jasa..."
          aria-label="Cari produk atau layanan jasa"
          className="w-full h-9 bg-slate-100 border border-transparent focus:bg-white rounded-lg pl-9 pr-12 text-xs sm:text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 transition-[background-color,border-color] duration-150"
        />
        {searchQuery ? (
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              searchInputRef.current?.focus();
            }}
            aria-label="Hapus kata kunci pencarian"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded bg-white/80 text-[10px] font-mono font-semibold text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
            F2
          </kbd>
        )}
      </div>

      {/* Kanan: Kontrol Operasional (Ghost style agar tenang, fokus utama tetap di Search & Shift) */}
      <div className="flex items-center gap-1 shrink-0">
        <CashShiftControl
          cashInDrawer={cashInDrawer}
          enabled={canUseCashSession}
          openModalTrigger={shiftModalTrigger}
          onShiftStatusChange={onShiftStatusChange}
        />

        <button
          type="button"
          onClick={onOpenParkedDrawer}
          className={`h-8 flex items-center gap-1.5 px-2.5 rounded-lg text-xs font-semibold transition-[background-color,color,transform] duration-150 active:scale-[0.98] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            parkedCount > 0
              ? 'bg-amber-50 text-amber-900 hover:bg-amber-100'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
          title="Lihat antrian nota yang sedang ditahan"
        >
          <Clock className={`w-3.5 h-3.5 shrink-0 ${parkedCount > 0 ? 'text-amber-700' : 'text-slate-500'}`} />
          <span className="hidden sm:inline">Antrian</span>
          {parkedCount > 0 && (
            <span className="min-w-4 h-4 px-1 rounded-full bg-amber-700 text-white text-[10px] font-bold tabular-nums flex items-center justify-center leading-none">
              {parkedCount}
            </span>
          )}
        </button>

        {canAccessReceipts && onNavigateToReceipts && (
          <button
            type="button"
            onClick={onNavigateToReceipts}
            className="h-8 flex items-center gap-1.5 px-2.5 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 active:scale-[0.98] text-xs font-semibold transition-[background-color,color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            title="Riwayat Transaksi dan Cetak Ulang Struk"
          >
            <Receipt className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span className="hidden md:inline">Struk</span>
          </button>
        )}

        {canAccessReceivables && onNavigateToReceivables && (
          <button
            type="button"
            onClick={onNavigateToReceivables}
            className="h-8 flex items-center gap-1.5 px-2.5 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 active:scale-[0.98] text-xs font-semibold transition-[background-color,color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            title="Terima Pelunasan Piutang Pelanggan (Buku Pembantu Piutang)"
          >
            <Users className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span className="hidden md:inline">Piutang</span>
          </button>
        )}

        {onOpenGuide && (
          <button
            type="button"
            onClick={onOpenGuide}
            aria-label="Buku Panduan Pengguna Toko"
            className="h-8 w-8 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-900 transition-colors cursor-pointer hidden md:flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            title="Buku Panduan Pengguna Toko"
          >
            <HelpCircle className="w-4 h-4" />
          </button>
        )}

        <div className="flex items-center gap-1.5 pl-2 ml-1 border-l border-slate-200">
          <div
            title={`${cashierName} (${currentUser?.role || 'KASIR'})`}
            className={`hidden xl:flex w-7 h-7 rounded-full items-center justify-center font-bold text-[10px] text-white shrink-0 select-none ${
              currentUser?.role === 'OWNER' ? 'bg-slate-800' : 'bg-blue-700'
            }`}
          >
            {cashierName.slice(0, 2).toUpperCase()}
          </div>

          {onRequestLogout && (
            <button
              type="button"
              onClick={onRequestLogout}
              className="h-8 flex items-center gap-1.5 px-2.5 rounded-lg text-rose-700 hover:bg-rose-50 active:scale-[0.98] text-xs font-semibold transition-[background-color,transform] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600"
              title="Keluar dari Sesi Kasir"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Keluar</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
