import React, { useEffect, useRef, useState } from 'react';
import { 
  CreditCard, 
  Plus, 
  Trash2, 
  Building2, 
  QrCode, 
  Sliders,
  Info, 
  AlertCircle
} from 'lucide-react';
import { PaymentProviderSetting, StoreSettings } from '../../../shared/types';
import { useDialog, useToast } from '../../../shared/components';
import { MoneyInput } from '../../../shared/components/MoneyInput';
import { paymentApi } from '../../../services/api/paymentApi';
import { clearServerDataCache } from '../../accounting/hooks/useServerData';
import { providerErrorMessage, validateProviderInput } from '../paymentProviderInput';

interface PaymentMethodsTabProps {
  settings: StoreSettings;
  onUpdateSettings: (updater: (prev: StoreSettings) => StoreSettings) => void;
}

export const PaymentMethodsTab: React.FC<PaymentMethodsTabProps> = ({
  settings,
  onUpdateSettings,
}) => {
  const toast = useToast();
  const dialog = useDialog();
  const [activeSubTab, setActiveSubTab] = useState<'bank' | 'qris' | 'account'>('bank');

  // Local state for adding Bank
  const [newBankName, setNewBankName] = useState('');
  const [newBankCode, setNewBankCode] = useState('');
  const [newBankActive, setNewBankActive] = useState(true);

  // Local state for adding QRIS
  const [newQrisName, setNewQrisName] = useState('');
  const [newQrisCode, setNewQrisCode] = useState('');
  const [newQrisFee, setNewQrisFee] = useState<number>(0.70);
  const [newQrisThreshold, setNewQrisThreshold] = useState<number>(0);
  const [newQrisActive, setNewQrisActive] = useState(true);

  // Bank transfer & provider QRIS disimpan di server (payment_provider_settings): checkout menghitung MDR dari sini.
  const [providers, setProviders] = useState<PaymentProviderSetting[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const loadSeq = useRef(0);
  // Nilai terakhir yang diketahui ada di server per baris: dipakai agar blur tanpa perubahan tidak mengirim PUT.
  const savedRows = useRef(new Map<string | number, string>());
  const rowKey = (p: PaymentProviderSetting) =>
    JSON.stringify([p.provider_name.trim(), p.provider_code?.trim() || null, p.fee_percentage ?? 0, p.fee_threshold_amount ?? 0]);

  /** Muat penuh dari server (tambah/hapus/gagal simpan). Respons yang datang terlambat dari muatan lama diabaikan. */
  const reloadProviders = async () => {
    const seq = ++loadSeq.current;
    try {
      const rows = await paymentApi.listProviders();
      if (seq !== loadSeq.current) return;
      savedRows.current = new Map(rows.map((r) => [r.id, rowKey(r)]));
      setProviders(rows);
      setLoadError(null);
      setLoaded(true);
    } catch {
      if (seq !== loadSeq.current) return;
      setLoadError('Gagal memuat provider pembayaran dari server.');
    }
  };

  useEffect(() => {
    reloadProviders();
  }, []);

  const bankProviders = providers.filter((p) => p.method_type === 'bank');
  const qrisProviders = providers.filter((p) => p.method_type === 'qris');
  const emptyText = (text: string) => (loadError ? 'Gagal memuat data dari server.' : loaded ? text : 'Memuat data...');

  /** Jalankan perubahan di server; true bila berhasil. Pesan galat selalu berbahasa Indonesia. */
  const runOnServer = async (
    action: () => Promise<unknown>,
    successTitle?: string,
    successMessage?: string,
    failTitle = 'Gagal Menyimpan Provider'
  ): Promise<boolean> => {
    try {
      await action();
      clearServerDataCache('pos:payment-options');
      if (successTitle) toast.success(successTitle, successMessage);
      return true;
    } catch (err) {
      toast.error(failTitle, providerErrorMessage(err));
      return false;
    }
  };

  /** Tambah/hapus: setelah aksi, muat ulang penuh agar tabel sama dengan server. */
  const saveToServer = async (
    action: () => Promise<unknown>,
    successTitle?: string,
    successMessage?: string,
    failTitle?: string
  ): Promise<boolean> => {
    const ok = await runOnServer(action, successTitle, successMessage, failTitle);
    await reloadProviders();
    return ok;
  };

  /** Ketikan di tabel hanya mengubah tampilan; baris disimpan ke server saat input kehilangan fokus. */
  const editLocal = (id: string | number, patch: Partial<PaymentProviderSetting>) =>
    setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const handleSaveRow = async (row: PaymentProviderSetting) => {
    const sent = rowKey(row);
    if (savedRows.current.get(row.id) === sent) return;

    const invalid = validateProviderInput(row);
    if (invalid) {
      toast.warning('Data Tidak Valid', invalid);
      await reloadProviders(); // kembalikan baris ke nilai server
      return;
    }

    try {
      const saved = await paymentApi.updateProvider(row.id, {
        provider_name: row.provider_name.trim(),
        provider_code: row.provider_code?.trim() || null,
        fee_percentage: row.fee_percentage ?? 0,
        fee_threshold_amount: row.fee_threshold_amount ?? 0,
      });
      clearServerDataCache('pos:payment-options');
      savedRows.current.set(row.id, rowKey(saved));
      // Gabungkan hanya baris ini, dan hanya bila belum diketik ulang selama PUT berjalan; baris lain tidak disentuh.
      setProviders((prev) => prev.map((p) => (p.id === row.id && rowKey(p) === sent ? saved : p)));
    } catch (err) {
      toast.error('Gagal Menyimpan Provider', providerErrorMessage(err));
      await reloadProviders();
    }
  };

  const handleToggleActive = async (id: string | number) => {
    const row = providers.find((p) => p.id === id);
    if (!row) return;
    try {
      const saved = await paymentApi.updateProvider(id, { is_active: !row.is_active });
      clearServerDataCache('pos:payment-options');
      setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, is_active: saved.is_active } : p)));
    } catch (err) {
      toast.error('Gagal Menyimpan Provider', providerErrorMessage(err));
      await reloadProviders();
    }
  };

  // ==================== BANK HANDLERS ====================
  const handleAddBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBankName.trim()) {
      toast.warning('Nama Bank Wajib', 'Masukkan nama bank transfer yang valid.');
      return;
    }

    const exists = bankProviders.some(
      (b) => b.provider_name.toLowerCase() === newBankName.trim().toLowerCase()
    );
    if (exists) {
      toast.warning('Bank Sudah Ada', `Bank "${newBankName.trim()}" sudah terdaftar.`);
      return;
    }

    const name = newBankName.trim();
    const ok = await saveToServer(
      () =>
        paymentApi.createProvider({
          method_type: 'bank',
          provider_name: name,
          provider_code: newBankCode.trim().toUpperCase() || name.toUpperCase(),
          fee_percentage: 0,
          fee_threshold_amount: 0,
          is_active: newBankActive,
        }),
      'Bank Ditambahkan',
      `Bank transfer ${name} berhasil ditambahkan.`
    );

    if (!ok) return;
    setNewBankName('');
    setNewBankCode('');
    setNewBankActive(true);
  };

  const handleUpdateBankField = (id: string | number, field: 'provider_name' | 'provider_code', val: string) => {
    editLocal(id, { [field]: val } as Partial<PaymentProviderSetting>);
  };

  const handleDeleteBank = async (id: string | number, name: string) => {
    const ok = await dialog.confirm({
      title: `Hapus Bank "${name}"?`,
      message: `Rekening bank "${name}" akan dihapus dari daftar master transfer bank.`,
      confirmLabel: 'Hapus Bank',
      cancelLabel: 'Batal',
      tone: 'danger',
    });
    if (!ok) return;
    saveToServer(() => paymentApi.deleteProvider(id), 'Bank Dihapus', `Bank ${name} telah dihapus dari sistem.`, 'Gagal Menghapus Provider');
  };

  // ==================== QRIS HANDLERS ====================
  const handleAddQris = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQrisName.trim()) {
      toast.warning('Nama Provider Wajib', 'Masukkan nama provider QRIS yang valid.');
      return;
    }

    const exists = qrisProviders.some(
      (q) => q.provider_name.toLowerCase() === newQrisName.trim().toLowerCase()
    );
    if (exists) {
      toast.warning('Provider Sudah Ada', `Provider QRIS "${newQrisName.trim()}" sudah terdaftar.`);
      return;
    }

    const name = newQrisName.trim();
    const invalid = validateProviderInput({
      provider_name: name,
      fee_percentage: Number(newQrisFee),
      fee_threshold_amount: Number(newQrisThreshold),
    });
    if (invalid) {
      toast.warning('Data Tidak Valid', invalid);
      return;
    }
    const ok = await saveToServer(
      () =>
        paymentApi.createProvider({
          method_type: 'qris',
          provider_name: name,
          provider_code: newQrisCode.trim().toUpperCase() || name.toUpperCase(),
          fee_percentage: Number(newQrisFee),
          fee_threshold_amount: Number(newQrisThreshold),
          is_active: newQrisActive,
        }),
      'Provider QRIS Ditambahkan',
      `Provider ${name} berhasil ditambahkan.`
    );

    if (!ok) return;
    setNewQrisName('');
    setNewQrisCode('');
    setNewQrisFee(0.30);
    setNewQrisThreshold(500000);
    setNewQrisActive(true);
  };

  const handleUpdateQrisField = (
    id: string | number,
    field: 'provider_name' | 'provider_code' | 'fee_percentage' | 'fee_threshold_amount',
    val: any
  ) => {
    editLocal(id, { [field]: val } as Partial<PaymentProviderSetting>);
  };

  const handleDeleteQris = async (id: string | number, name: string) => {
    const ok = await dialog.confirm({
      title: `Hapus Provider QRIS "${name}"?`,
      message: `Provider QRIS "${name}" akan dihapus dari pengaturan metode pembayaran.`,
      confirmLabel: 'Hapus Provider',
      cancelLabel: 'Batal',
      tone: 'danger',
    });
    if (!ok) return;
    saveToServer(() => paymentApi.deleteProvider(id), 'Provider QRIS Dihapus', `Provider ${name} telah dihapus.`, 'Gagal Menghapus Provider');
  };

  return (
    <div className="space-y-6">
      {/* Sub-Tabs Navigasi */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveSubTab('bank')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
            activeSubTab === 'bank'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>Transfer Bank</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
              activeSubTab === 'bank' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {bankProviders.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('qris')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
            activeSubTab === 'qris'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <QrCode className="w-4 h-4" />
          <span>Provider QRIS</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
              activeSubTab === 'qris' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {qrisProviders.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('account')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
            activeSubTab === 'account'
              ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>Rekening Utama Nota</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* SUBTAB 1: TRANSFER BANK                                                   */}
      {/* ========================================================================= */}
      <p className="text-[11px] text-slate-500">
        Bank transfer dan provider QRIS langsung tersimpan di server dan dipakai checkout untuk menghitung potongan MDR.
        Rekening Utama Nota tetap disimpan lewat tombol Simpan pengaturan.
      </p>
      {loadError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {activeSubTab === 'bank' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Form Tambah Bank */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Tambah Bank Transfer</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Bank ini akan langsung muncul di pilihan checkout kasir.
              </p>
            </div>

            <form onSubmit={handleAddBank} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Nama Bank
                </label>
                <input
                  type="text"
                  value={newBankName}
                  onChange={(e) => setNewBankName(e.target.value)}
                  placeholder="Contoh: BCA, Mandiri, BNI, BRI, Permata"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Kode Bank (Opsional)
                </label>
                <input
                  type="text"
                  value={newBankCode}
                  onChange={(e) => setNewBankCode(e.target.value)}
                  placeholder="Contoh: BCA, MDR, BNI"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newBankActive}
                    onChange={(e) => setNewBankActive(e.target.checked)}
                    className="w-4 h-4 rounded-sm text-blue-600 focus:ring-blue-500"
                  />
                  <span>Aktifkan Langsung untuk Kasir</span>
                </label>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Simpan Bank Baru</span>
              </button>
            </form>
          </div>

          {/* Tabel Master Transfer Bank */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Master Transfer Bank</h3>
                <p className="text-xs text-slate-500">
                  Total {bankProviders.length} bank terdaftar di sistem.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100/70 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left">Nama Bank</th>
                    <th className="px-4 py-3 text-left">Kode</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bankProviders.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-400 italic">
                        {emptyText('Belum ada data bank transfer.')}
                      </td>
                    </tr>
                  ) : (
                    bankProviders.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3">
                          <input
                            type="text"
                            value={b.provider_name}
                            onChange={(e) => handleUpdateBankField(b.id, 'provider_name', e.target.value)}
                            onBlur={() => handleSaveRow(b)}
                            className="bg-transparent border border-transparent hover:border-slate-200 focus:border-blue-500 focus:bg-white rounded-lg px-2 py-1 font-bold text-slate-900 text-xs w-full max-w-[200px]"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="text"
                            value={b.provider_code || ''}
                            onChange={(e) => handleUpdateBankField(b.id, 'provider_code', e.target.value)}
                            onBlur={() => handleSaveRow(b)}
                            placeholder="-"
                            className="bg-transparent border border-transparent hover:border-slate-200 focus:border-blue-500 focus:bg-white rounded-lg px-2 py-1 font-mono font-semibold text-slate-700 text-xs w-24"
                          />
                        </td>
                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(b.id)}
                            className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition-all cursor-pointer ${
                              b.is_active
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                            }`}
                          >
                            {b.is_active ? 'Aktif' : 'Nonaktif'}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteBank(b.id, b.provider_name)}
                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Hapus bank"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUBTAB 2: PROVIDER QRIS                                                   */}
      {/* ========================================================================= */}
      {activeSubTab === 'qris' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Form Tambah Provider QRIS */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Tambah Kanal QRIS Toko</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Atur Payment Gateway Midtrans (QRIS Dinamis otomatis) atau standee QRIS Statis toko beserta potongan MDR.
              </p>
            </div>

            <form onSubmit={handleAddQris} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Nama Kanal / Acquirer QRIS
                </label>
                <input
                  type="text"
                  value={newQrisName}
                  onChange={(e) => setNewQrisName(e.target.value)}
                  placeholder="Contoh: Midtrans QRIS, QRIS BCA (Statis)"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Kode Kanal
                </label>
                <input
                  type="text"
                  value={newQrisCode}
                  onChange={(e) => setNewQrisCode(e.target.value)}
                  placeholder="Contoh: MIDTRANS_QRIS, QRIS_BCA"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                />
              </div>

              {/* Card Pengaturan Potongan MDR */}
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-3">
                <div className="flex items-center gap-1.5 text-emerald-900 font-bold text-xs">
                  <Info className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Kalkulasi Potongan MDR Toko</span>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-emerald-950 mb-1">
                    Potongan QRIS (%)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="100"
                      value={newQrisFee}
                      onChange={(e) => setNewQrisFee(parseFloat(e.target.value) || 0)}
                      className="w-full bg-white border border-emerald-300 rounded-xl pl-3 pr-7 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-slate-400 font-bold">%</span>
                  </div>
                  <p className="text-[10px] text-emerald-800 mt-1">
                    Biaya dipotong dari penerimaan toko, bukan menambah total bayar customer.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-emerald-950 mb-1">
                    Batas Minimal Nominal (Rp)
                  </label>
                  <MoneyInput
                    value={newQrisThreshold}
                    onChange={(v) => setNewQrisThreshold(v)}
                    className="w-full bg-white border border-emerald-300 rounded-xl px-3 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                  <p className="text-[10px] text-emerald-800 mt-1">
                    Potongan MDR aktif jika pembayaran QRIS lebih besar dari nominal ini.
                  </p>
                </div>
              </div>

              <div className="pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newQrisActive}
                    onChange={(e) => setNewQrisActive(e.target.checked)}
                    className="w-4 h-4 rounded-sm text-blue-600 focus:ring-blue-500"
                  />
                  <span>Aktifkan untuk Kasir</span>
                </label>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Simpan Provider QRIS</span>
              </button>
            </form>
          </div>

          {/* Tabel Master QRIS */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Master Provider QRIS</h3>
                <p className="text-xs text-slate-500">
                  Daftar provider QRIS dengan fee MDR dan threshold potongan aktif.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100/70 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left">Nama</th>
                    <th className="px-4 py-3 text-left">Kode</th>
                    <th className="px-4 py-3 text-left">Potongan (%)</th>
                    <th className="px-4 py-3 text-left">Batas Nominal</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {qrisProviders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400 italic">
                        {emptyText('Belum ada provider QRIS.')}
                      </td>
                    </tr>
                  ) : (
                    qrisProviders.map((q) => (
                      <tr key={q.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3">
                          <input
                            type="text"
                            value={q.provider_name}
                            onChange={(e) => handleUpdateQrisField(q.id, 'provider_name', e.target.value)}
                            onBlur={() => handleSaveRow(q)}
                            className="bg-transparent border border-transparent hover:border-slate-200 focus:border-blue-500 focus:bg-white rounded-lg px-2 py-1 font-bold text-slate-900 text-xs w-full max-w-[140px]"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="text"
                            value={q.provider_code || ''}
                            onChange={(e) => handleUpdateQrisField(q.id, 'provider_code', e.target.value)}
                            onBlur={() => handleSaveRow(q)}
                            className="bg-transparent border border-transparent hover:border-slate-200 focus:border-blue-500 focus:bg-white rounded-lg px-2 py-1 font-mono font-semibold text-slate-700 text-xs w-20"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="relative w-24">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="100"
                              value={q.fee_percentage ?? 0}
                              onChange={(e) => handleUpdateQrisField(q.id, 'fee_percentage', parseFloat(e.target.value) || 0)}
                              onBlur={() => handleSaveRow(q)}
                              className="bg-slate-50 border border-slate-200 focus:border-emerald-500 focus:bg-white rounded-lg pl-2 pr-6 py-1 font-mono font-bold text-emerald-700 text-xs w-full"
                            />
                            <span className="absolute right-2 top-1 text-[11px] text-slate-400">%</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <MoneyInput
                            value={q.fee_threshold_amount ?? 0}
                            onChange={(v) => handleUpdateQrisField(q.id, 'fee_threshold_amount', v)}
                            onBlur={() => handleSaveRow(q)}
                            className="bg-slate-50 border border-slate-200 focus:border-emerald-500 focus:bg-white rounded-lg px-2 py-1 font-mono font-semibold text-slate-800 text-xs w-28"
                          />
                        </td>
                        <td className="px-4 py-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(q.id)}
                            className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition-all cursor-pointer ${
                              q.is_active
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                            }`}
                          >
                            {q.is_active ? 'Aktif' : 'Nonaktif'}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteQris(q.id, q.provider_name)}
                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Hapus provider"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUBTAB 4: REKENING UTAMA NOTA                                             */}
      {/* ========================================================================= */}
      {activeSubTab === 'account' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h3 className="text-base font-bold text-slate-900">Rekening Resmi Toko &amp; QRIS NMID</h3>
            <p className="text-xs text-slate-500">
              Informasi rekening resmi yang dicetak pada struk thermal 80mm untuk transfer pelanggan.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Nama Bank Utama
              </label>
              <input
                type="text"
                value={settings.bank_name}
                onChange={(e) => onUpdateSettings((p) => ({ ...p, bank_name: e.target.value }))}
                placeholder="Contoh: Bank Central Asia (BCA)"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-slate-900 text-xs font-bold shadow-2xs placeholder:text-slate-400"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Nomor Rekening
              </label>
              <input
                type="text"
                value={settings.bank_account_number}
                onChange={(e) => onUpdateSettings((p) => ({ ...p, bank_account_number: e.target.value }))}
                placeholder="Contoh: 8830-1928-33"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-slate-900 font-mono text-xs font-bold shadow-2xs placeholder:text-slate-400"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Atas Nama (Holder)
              </label>
              <input
                type="text"
                value={settings.bank_account_holder}
                onChange={(e) => onUpdateSettings((p) => ({ ...p, bank_account_holder: e.target.value }))}
                placeholder="Contoh: Agus Subagyo (Omah Ban Cabang 3)"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-slate-900 text-xs font-bold shadow-2xs placeholder:text-slate-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Nama Merchant QRIS
              </label>
              <input
                type="text"
                value={settings.qris_merchant_name}
                onChange={(e) => onUpdateSettings((p) => ({ ...p, qris_merchant_name: e.target.value }))}
                placeholder="Contoh: OMAH BAN CABANG 3"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-slate-900 text-xs font-bold shadow-2xs placeholder:text-slate-400"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                National Merchant ID (NMID)
              </label>
              <input
                type="text"
                value={settings.qris_nmid}
                onChange={(e) => onUpdateSettings((p) => ({ ...p, qris_nmid: e.target.value }))}
                placeholder="Contoh: ID1020039918231"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2 text-slate-900 font-mono text-xs shadow-2xs placeholder:text-slate-400"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
