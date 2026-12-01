import React, { useState, useEffect, useCallback } from 'react';
import {
  ActiveScreen,
  CartItem,
  ChartOfAccount,
  CreateProductInput,
  DebtPaymentInput,
  ExpenseRecord,
  GoodsReceiptBatchInput,
  GoodsReceiptInput,
  JournalEntry,
  ManualJournalPayload,
  OpeningBalanceInput,
  PayableInvoice,
  PermissionKey,
  PosTransaction, 
  PriceAuditItem,
  ProductCategory,
  ProductItem, 
  ParkedTransaction,
  RolePermissionsConfig,
  ServiceCategoryItem,
  ServiceMasterItem, 
  StockMutation, 
  StoreSettings, 
  SupplierItem, 
  TireProduct, 
  UpdateProductInput,
  UserSession 
} from './shared/types';
import {
  DEFAULT_ROLE_PERMISSIONS,
  INITIAL_STORE_SETTINGS,
  INITIAL_SUPPLIERS,
  INITIAL_STOCK_MUTATIONS,
} from './shared/data/mockData';
import { LoginScreen } from './modules/auth';
import { formatRupiah } from './shared/utils/formatters';
import { setExportConfig } from './shared/export/exportConfig';
import {
  canSafelyDeleteProduct, 
  createProductWithInitialStock, 
  processGoodsReceipt 
} from './services/inventoryService';
import { 
  createServiceItem, 
  deleteOrToggleServiceItem, 
  updateServiceItem,
  deleteServiceItemPermanent,
  createServiceCategory,
  updateServiceCategory,
  deleteServiceCategory,
  fetchServiceCategoriesFromStorage
} from './services/serviceMasterService';
import { 
  fetchProductCategoriesFromStorage,
  createProductCategory,
  updateProductCategory,
  deleteProductCategory,
  toggleProductCategoryStatus
} from './services/productCategoryService';
import { 
  createSupplierItem, 
  deleteOrToggleSupplierItem, 
  updateSupplierItem 
} from './services/supplierService';
import { PosScreen } from './modules/pos';
import { ThermalReceiptScreen } from './modules/receipt';
import { ExecutiveDashboardScreen } from './modules/dashboard';
import { DailyReportsScreen } from './modules/reports';
import { InventoryScreen, InventorySubView } from './modules/inventory';
import { ExpensesScreen } from './modules/expenses';
import { GeneralLedgerScreen, AccountingTabKey } from './modules/accounting';
import { FinancialStatementsScreen } from './modules/accounting';
import { SettingsScreen } from './modules/settings';
import { OwnerApprovalsScreen, OwnerApprovalTab } from './modules/owner/OwnerApprovalsScreen';
import { ToastProvider, useDialog, useToast, AppNotification } from './shared/components';
import { WireframeGuideModal } from './shared/components/WireframeGuideModal';
import { HeaderNavbar } from './shared/components/HeaderNavbar';
import {
  accountingApi,
  apiClient,
  mapAccount,
  productApi,
  posApi,
  authApi,
  authToken,
  setUnauthorizedHandler,
  mapSaleToTransaction,
  inventoryApi,
  mapMovement,
  mapProductCategory,
  mapPurchaseToPayable,
  priceAuditApi,
  payablesFromPurchases,
  mapServiceCategory,
  mapSupplier,
  productPayload,
  restockBatchPayload,
  restockPayload,
  debtPaymentPayload,
  expenseApi,
  mapExpense,
  expenseFormData,
  cashApi,
} from './services/api';
import type { ApiCashSession, ApiJournal, ApiSale, CheckoutPayload, InventoryValuation, ApiExpenseCategory, CashBalances } from './services/api';
import {
  upsertParkedOrderToSupabase,
  deleteParkedOrderFromSupabase,
  upsertProductToSupabase,
  deleteProductFromSupabase,
  insertStockMutationToSupabase,
  upsertPayableToSupabase,
  saveStoreSettingsToSupabase,
  isScreenPermittedForRole,
  getDefaultScreenForUser,
  hasPermission,
} from './services';
import { Loader2 } from 'lucide-react';

export default function App() {
  return (
    <ToastProvider>
      <MainAppContent />
    </ToastProvider>
  );
}

function MainAppContent() {
  const toast = useToast();
  const dialog = useDialog();

  // Sesi login dari server (Laravel Sanctum); dipulihkan lewat /auth/me bila token masih ada.
  const [currentUser, setCurrentUser] = useState<UserSession | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(() => !!authToken.get());
  const [rolePermissions, setRolePermissions] = useState<RolePermissionsConfig>(DEFAULT_ROLE_PERMISSIONS);

  const [activeScreen, setActiveScreen] = useState<ActiveScreen>('dashboard');
  const [backendStatus, setBackendStatus] = useState<'supabase' | 'connected' | 'offline' | 'checking'>('checking');
  const [databaseName, setDatabaseName] = useState<string>('project-skripsi_ob');

  // Permission verification
  const isScreenPermitted = (screen: ActiveScreen): boolean => {
    return isScreenPermittedForRole(screen, currentUser?.role, rolePermissions);
  };
  const can = (key: PermissionKey): boolean => hasPermission(currentUser, rolePermissions, key);
  /** Peran yang boleh membaca saldo buku kas/bank (GET /accounting/cash-balances); laci kasir = akun 1-101. */
  const canReadCash = can('expenses') || can('accounting_hub') || can('financial_reports') || can('cash_session');

  // Auto-redirect if activeScreen is not permitted for current user
  useEffect(() => {
    if (currentUser && !isScreenPermitted(activeScreen)) {
      const fallbackScreen = getDefaultScreenForUser(currentUser.role, rolePermissions);
      setActiveScreen(fallbackScreen);
    }
  }, [currentUser, rolePermissions, activeScreen]);

  const startSession = useCallback(async (user: UserSession) => {
    const permissions = await authApi.getRolePermissions().catch(() => DEFAULT_ROLE_PERMISSIONS);
    setRolePermissions(permissions);
    setCurrentUser(user);
    setActiveScreen(getDefaultScreenForUser(user.role, permissions));
  }, []);

  useEffect(() => {
    if (!authToken.get()) return;
    authApi
      .me()
      .then(startSession)
      .catch(() => authToken.clear())
      .finally(() => setAuthChecking(false));
  }, [startSession]);

  // Token ditolak server (kedaluwarsa/dicabut) → kembali ke layar login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (!currentUser) return;
      setCurrentUser(null);
      setActiveScreen('dashboard');
      toast.warning('Sesi Berakhir', 'Sesi berakhir, silakan login kembali.');
    });
    return () => setUnauthorizedHandler(null);
  }, [currentUser, toast]);

  // Notification Read & Dismiss Tracking
  const [readNotifIds, setReadNotifIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('ob3_read_notif_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [dismissedNotifIds, setDismissedNotifIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('ob3_dismissed_notif_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem('ob3_read_notif_ids', JSON.stringify(readNotifIds));
  }, [readNotifIds]);

  useEffect(() => {
    localStorage.setItem('ob3_dismissed_notif_ids', JSON.stringify(dismissedNotifIds));
  }, [dismissedNotifIds]);

  // Core Data persistent in LocalStorage
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(() => {
    try {
      const saved = localStorage.getItem('ob3_store_settings');
      if (!saved) return INITIAL_STORE_SETTINGS;
      // Properti lama dibuang dari pengaturan tersimpan: fitur yang dihapus (spec 2026-09-30) dan provider
      // bank/QRIS yang kini hanya ada di server (spec payment hardening).
      const {
        edc_settings: _edc,
        coa_receivable_account: _receivable,
        bank_providers: _banks,
        qris_providers: _qris,
        ...settings
      } = JSON.parse(saved);
      return settings;
    } catch {
      return INITIAL_STORE_SETTINGS;
    }
  });

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [productCategories, setProductCategories] = useState<ProductCategory[]>([]);
  const [services, setServices] = useState<ServiceMasterItem[]>([]);
  const [serviceCategories, setServiceCategories] = useState<ServiceCategoryItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [transactions, setTransactions] = useState<PosTransaction[]>([]);

  const [parkedOrders, setParkedOrders] = useState<ParkedTransaction[]>(() => {
    try {
      const saved = localStorage.getItem('ob3_parked_orders');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem('ob3_parked_orders', JSON.stringify(parkedOrders));
  }, [parkedOrders]);

  const handleSaveParkedOrder = (order: ParkedTransaction) => {
    setParkedOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
    upsertParkedOrderToSupabase(order);
  };

  const handleDeleteParkedOrder = (orderId: string) => {
    setParkedOrders((prev) => prev.filter((o) => o.id !== orderId));
    deleteParkedOrderFromSupabase(orderId);
  };

  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [expenseCategories, setExpenseCategories] = useState<ApiExpenseCategory[]>([]);
  const [cashBalances, setCashBalances] = useState<CashBalances>({ '1-101': 0, '1-102': 0 });
  const [mutations, setMutations] = useState<StockMutation[]>([]);
  const [accounts, setAccounts] = useState<ChartOfAccount[]>([]);
  /** Naik setiap kali server membukukan jurnal; komponen laporan memuat ulang saat nilainya berubah. */
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const [payableInvoices, setPayableInvoices] = useState<PayableInvoice[]>([]);

  // Active Cart in POS
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem('ob3_cart');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Selected transaction for receipt view
  const [currentReceiptTx, setCurrentReceiptTx] = useState<PosTransaction | null>(null);
  const [inventoryValuation, setInventoryValuation] = useState<InventoryValuation | null>(null);
  const [priceAudits, setPriceAudits] = useState<PriceAuditItem[]>([]);
  const [unreviewedPriceAuditCount, setUnreviewedPriceAuditCount] = useState<number>(0);
  const [pendingCashSessions, setPendingCashSessions] = useState<ApiCashSession[]>([]);
  const [inventoryInitialSubView, setInventoryInitialSubView] = useState<InventorySubView | undefined>(undefined);
  const [ledgerInitialTab, setLedgerInitialTab] = useState<AccountingTabKey | undefined>(undefined);
  const [ownerApprovalInitialTab, setOwnerApprovalInitialTab] = useState<OwnerApprovalTab | undefined>(undefined);

  // Simulation & Modal states
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isEmptyState, setIsEmptyState] = useState<boolean>(false);
  const [showWireframeModal, setShowWireframeModal] = useState<boolean>(false);

  // Live time string
  const [timeString, setTimeString] = useState<string>('');

  // Clock effect
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTimeString(
        new Intl.DateTimeFormat('id-ID', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(now)
      );
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // 100% Dynamic Notifications derived directly from database records
  const notifications: AppNotification[] = React.useMemo(() => {
    const list: AppNotification[] = [];

    // -1. Prioritas Tertinggi Owner: Tutup Shift Kasir Menunggu ACC Owner
    pendingCashSessions.forEach((s) => {
      const id = `notif-shift-${s.id}`;
      const variance = s.variance ?? 0;
      const hasVar = Math.abs(variance) >= 0.005;
      list.push({
        id,
        type: 'CASH_SESSION_PENDING',
        title: `ACC Tutup Shift Kasir #${s.id} (${s.user_name || 'Kasir'})`,
        description: hasVar
          ? `Kas fisik ${formatRupiah(s.counted_cash ?? 0)} vs buku ${formatRupiah(s.expected_cash)} (Selisih ${formatRupiah(variance)}: "${s.variance_reason || '-'}"). Klik untuk ACC di halaman Persetujuan Owner.`
          : `Kas fisik cocok ${formatRupiah(s.counted_cash ?? 0)} dengan buku. Klik untuk ACC tutup shift di halaman Persetujuan Owner.`,
        timestamp: 'Menunggu ACC',
        isRead: readNotifIds.includes(id),
        sessionId: s.id,
      });
    });

    // 0. Penentuan / Perubahan Harga Jual oleh Role Kasir & Peringatan HPP Batch Baru (Prioritas Utama Owner)
    priceAudits
      .filter((a) =>
        ['pos_cashier_initial', 'pos_cashier_override', 'goods_receipt_margin_warning'].includes(a.change_source)
      )
      .slice(0, 8)
      .forEach((a) => {
        const id = `notif-price-${a.id}`;
        if (dismissedNotifIds.includes(id)) return;
        const isInitial = a.change_source === 'pos_cashier_initial';
        const isRestockWarn = a.change_source === 'goods_receipt_margin_warning';
        const title = isInitial
          ? `Harga Darurat Kasir: ${a.product_name}`
          : isRestockWarn
          ? `Peringatan HPP Batch Baru: ${a.product_name}`
          : `Ubah Harga Nota (Reimburse): ${a.product_name}`;
        const description = isRestockWarn
          ? a.reason || `HPP batch baru naik ke ${formatRupiah(a.reference_hpp)}; sesuaikan harga jual minimal +15%.`
          : `${a.actor_name} (${a.actor_role}) menentukan harga ${formatRupiah(a.new_price)} (+${a.markup_percent}% dari HPP ${formatRupiah(a.reference_hpp)})${a.sale_reference ? ` pada nota ${a.sale_reference}` : ''}. Alasan: "${a.reason || '-'}"`;

        list.push({
          id,
          type: 'PRICE_OVERRIDE',
          title,
          description,
          timestamp: a.sale_reference || 'Audit Harga',
          isRead: a.is_read_by_owner || readNotifIds.includes(id),
          auditId: a.id,
        });
      });

    // 1. Stok Kritis (Produk di bawah ambang batas)
    products
      .filter((p) => {
        const qty = p.product_quantity ?? p.stock ?? 0;
        const alertThreshold = p.product_stock_alert ?? p.min_stock ?? 5;
        return qty < alertThreshold;
      })
      .slice(0, 5)
      .forEach((p) => {
        const id = `notif-stock-${p.id}`;
        if (dismissedNotifIds.includes(id)) return;
        const qty = p.product_quantity ?? p.stock ?? 0;
        list.push({
          id,
          type: 'STOCK_LOW',
          title: `Stok Kritis: ${p.product_name || p.name}`,
          description: `Sisa stok tinggal ${qty} unit (di bawah ambang batas ${p.product_stock_alert ?? p.min_stock ?? 5} unit). Segera buat PO restock.`,
          timestamp: 'Stok Realtime',
          isRead: readNotifIds.includes(id),
        });
      });

    // 2. Jatuh Tempo Hutang Distributor
    payableInvoices
      .filter((p) => p.status !== 'LUNAS')
      .slice(0, 3)
      .forEach((p) => {
        const id = `notif-debt-${p.id}`;
        if (dismissedNotifIds.includes(id)) return;
        list.push({
          id,
          type: 'DEBT_DUE',
          title: `Hutang Supplier: ${p.supplier_name}`,
          description: `Faktur ${p.invoice_number} sisa tagihan ${formatRupiah(p.remaining_amount)} (Jatuh tempo: ${p.due_date}).`,
          timestamp: p.due_date || 'Segera',
          isRead: readNotifIds.includes(id),
        });
      });

    return list;
  }, [pendingCashSessions, priceAudits, products, payableInvoices, readNotifIds, dismissedNotifIds]);

  const refreshPriceAudits = () => {
    priceAuditApi
      .list({ limit: 30 })
      .then((res) => {
        setPriceAudits(res.items || []);
        setUnreviewedPriceAuditCount(res.summary?.unreviewed_owner_count ?? 0);
      })
      .catch(() => {});
  };

  const refreshPendingCashSessions = useCallback(() => {
    cashApi
      .sessions('PENDING_APPROVAL')
      .then((rows) => setPendingCashSessions(rows.filter((s) => s.status === 'PENDING_APPROVAL')))
      .catch(() => {});
  }, []);

  // Data POS (katalog & nota) selalu dari server Laravel sesuai izin peran.
  // Tahap 1 memuat data inti layar aktif (katalog, jasa, saldo kas, notifikasi harga) lebih dulu secara paralel,
  // lalu Tahap 2 memuat data pendukung (riwayat transaksi, mutasi stok, hutang, COA, beban) tanpa memblokir interaksi.
  const loadPosData = async (user: UserSession, permissions: RolePermissionsConfig) => {
    const allowed = (...keys: PermissionKey[]) => keys.some((k) => hasPermission(user, permissions, k));
    const catalog = allowed('pos', 'inventory_view');

    const [apiProducts, apiServices, apiProductCats, apiServiceCats] = await Promise.all([
      catalog ? productApi.list().catch(() => null) : null,
      catalog ? posApi.listServices().catch(() => null) : null,
      catalog ? inventoryApi.listProductCategories().catch(() => null) : null,
      catalog ? inventoryApi.listServiceCategories().catch(() => null) : null,
    ]);
    if (apiProducts) setProducts(apiProducts);
    if (apiServices) setServices(apiServices);
    if (apiProductCats) setProductCategories(apiProductCats.map(mapProductCategory));
    if (apiServiceCats) setServiceCategories(apiServiceCats.map(mapServiceCategory));

    if (allowed('expenses', 'accounting_hub', 'financial_reports', 'cash_session')) refreshCashBalances();
    if (allowed('inventory_view', 'accounting_hub', 'dashboard')) refreshPriceAudits();
    if (allowed('cash_session_approve')) refreshPendingCashSessions();

    // Tahap 2: data riwayat & backoffice dimuat paralel di latar belakang agar tampilan langsung responsif
    Promise.all([
      allowed('pos', 'receipt')
        ? posApi.listTransactions().then((apiSales) => {
            const txs = apiSales.map(mapSaleToTransaction);
            setTransactions(txs);
            setCurrentReceiptTx((prev) => prev ?? txs[0] ?? null);
          }).catch(() => {})
        : Promise.resolve(),
      catalog
        ? inventoryApi.listSuppliers().then((rows) => setSuppliers(rows.map(mapSupplier))).catch(() => {})
        : Promise.resolve(),
      allowed('goods_receipt', 'accounts_payable')
        ? inventoryApi.listPurchases('all').then((rows) => setPayableInvoices(payablesFromPurchases(rows))).catch(() => {})
        : Promise.resolve(),
      allowed('inventory_view')
        ? Promise.all([
            inventoryApi.listMovements(250).then((rows) => setMutations(rows.map(mapMovement))).catch(() => {}),
            inventoryApi.valuation().then(setInventoryValuation).catch(() => {}),
          ])
        : Promise.resolve(),
      allowed('accounting_hub', 'financial_reports', 'expenses')
        ? accountingApi.accounts().then((rows) => setAccounts(rows.map(mapAccount))).catch(() => {})
        : Promise.resolve(),
      allowed('expenses')
        ? Promise.all([
            expenseApi.list().then((rows) => setExpenses(rows.map(mapExpense))).catch(() => {}),
            expenseApi.categories().then(setExpenseCategories).catch(() => {}),
          ])
        : Promise.resolve(),
    ]);
  };

  const refreshPayables = () => {
    inventoryApi
      .listPurchases('all')
      .then((rows) => setPayableInvoices(payablesFromPurchases(rows)))
      .catch(() => {});
  };

  /** Kartu stok & keselarasan nilai FIFO dengan buku besar 1-104. */
  const refreshStockLedger = () => {
    inventoryApi.listMovements(250).then((rows) => setMutations(rows.map(mapMovement))).catch(() => {});
    inventoryApi.valuation().then(setInventoryValuation).catch(() => {});
  };

  /** Muat ulang daftar akun COA dari server setelah Owner menambah/mengubah/menghapus akun. */
  const refreshAccounts = async () => {
    try {
      const rows = await accountingApi.accounts();
      setAccounts(rows.map(mapAccount));
    } catch {
      // Abaikan jika peran tidak punya akses
    }
  };

  /** Saldo buku kas laci & bank hari ini (server). */
  const refreshCashBalances = () => {
    accountingApi.cashBalances().then(setCashBalances).catch(() => {});
  };

  const sessionUserId = currentUser?.id;
  useEffect(() => {
    if (!currentUser) return;
    let isMounted = true;
    const syncBackend = async () => {
      const healthPromise = apiClient
        .get<{ status: string; database: string; database_status: string }>('/health')
        .then((health) => {
          if (isMounted) {
            setBackendStatus(health.database_status === 'connected' ? 'connected' : 'offline');
            if (health.database) setDatabaseName(health.database);
          }
        })
        .catch(() => {
          if (isMounted) setBackendStatus('offline');
        });

      await Promise.all([healthPromise, loadPosData(currentUser, rolePermissions)]);
    };
    syncBackend();
    return () => { isMounted = false; };
  }, [sessionUserId]);

  useEffect(() => {
    localStorage.setItem('ob3_store_settings', JSON.stringify(storeSettings));
  }, [storeSettings]);

  useEffect(() => {
    setExportConfig(storeSettings, currentUser);
  }, [storeSettings, currentUser]);

  useEffect(() => {
    localStorage.setItem('ob3_cart', JSON.stringify(cart));
  }, [cart]);

  // Salinan akuntansi lokal lama (Tahap 4) dan penghitung laci per-browser (kini saldo buku 1-101) tidak dipakai lagi.
  useEffect(() => {
    ['ob3_journals', 'ob3_expenses', 'ob3_account_balances', 'ob3_period_info', 'ob3_cash_drawer'].forEach((key) => localStorage.removeItem(key));
  }, []);

  // Pantau shift tutup kasir yang menunggu ACC Owner secara berkala (tiap 25 detik) saat Owner/approver login.
  const canApproveShift = hasPermission(currentUser, rolePermissions, 'cash_session_approve');
  useEffect(() => {
    if (!currentUser || !canApproveShift) {
      setPendingCashSessions([]);
      return;
    }
    refreshPendingCashSessions();
    const timer = window.setInterval(refreshPendingCashSessions, 25000);
    return () => window.clearInterval(timer);
  }, [currentUser?.id, canApproveShift, refreshPendingCashSessions]);

  /** Server membukukan jurnal: muat ulang laporan akuntansi, saldo kas/bank, dan status ACC shift/nota. */
  const notifyLedgerChanged = (apiJournals: ApiJournal[]) => {
    if (canApproveShift) refreshPendingCashSessions();
    if (apiJournals.length === 0) return;
    setLedgerVersion((v) => v + 1);
    // Saldo kas/bank hanya dibaca peran yang diizinkan (sama seperti loadPosData).
    if (canReadCash) refreshCashBalances();
    // Jika pelunasan piutang dibukukan, muat ulang riwayat nota POS agar status BON/DP otomatis berubah ke LUNAS.
    if (apiJournals.some((j) => j.reference_type === 'RECEIVABLE_PAYMENT') && (can('pos') || can('receipt'))) {
      posApi
        .listTransactions()
        .then((apiSales) => setTransactions(apiSales.map(mapSaleToTransaction)))
        .catch(() => {});
    }
  };

  const handleCheckout = async (payload: CheckoutPayload): Promise<PosTransaction> => {
    const sale = await posApi.checkout(payload);
    const tx = mapSaleToTransaction(sale);

    setTransactions((prev) => [tx, ...prev]);
    setCurrentReceiptTx(tx);
    notifyLedgerChanged(sale.journals);
    handleRefreshProducts();

    toast.success('Transaksi Kasir Berhasil!', `Nota ${tx.invoice_number} dibukukan di server.`);
    return tx;
  };

  // BKK dibukukan server (nomor, jurnal Dr beban / Cr kas atau bank, lampiran nota).
  const handleAddExpense = async (record: ExpenseRecord): Promise<boolean> => {
    const category = expenseCategories.find((c) => c.name === record.category);
    if (!category) {
      toast.error('Kategori Tidak Dikenal', `Kategori "${record.category}" belum tersedia di server.`);
      return false;
    }
    try {
      const res = await expenseApi.create(expenseFormData(record, category.id));
      setExpenses((prev) => [mapExpense(res.expense), ...prev]);
      notifyLedgerChanged(res.journals);
      toast.success('Beban Toko Dibukukan', `${res.expense.reference} (${record.category}) sebesar ${formatRupiah(record.amount)} tersimpan di server.`);
      return true;
    } catch (err) {
      toast.error('Beban Ditolak Server', errorMessage(err));
      return false;
    }
  };

  // Pembatalan BKK: server membukukan jurnal pembalik yang tertaut ke jurnal asal.
  const handleVoidExpense = async (target: ExpenseRecord, reason: string): Promise<boolean> => {
    try {
      const res = await expenseApi.void(target.id, reason);
      const updated = mapExpense(res.expense);
      setExpenses((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      notifyLedgerChanged(res.journals);
      toast.warning('Pengeluaran Dibatalkan (VOID)', `${updated.reference} dibatalkan; jurnal pembalik dibukukan.`);
      return true;
    } catch (err) {
      toast.error('Pembatalan Ditolak', errorMessage(err));
      return false;
    }
  };

  // Void nota di server: jurnal pembalik + stok kembali ke batch FIFO asal
  const handleVoidTransaction = async (txId: string, voidReason: string) => {
    try {
      const sale = await posApi.voidTransaction(txId, voidReason);
      const tx = mapSaleToTransaction(sale);

      setTransactions((prev) => prev.map((t) => (t.id === txId ? tx : t)));
      if (currentReceiptTx?.id === txId) setCurrentReceiptTx(tx);
      notifyLedgerChanged(sale.journals);
      handleRefreshProducts();

      toast.warning(
        'Transaksi Dibatalkan (VOID)',
        `Nota ${tx.invoice_number} dibatalkan. Stok dikembalikan ke batch FIFO asal dan jurnal pembalik dibukukan.`
      );
    } catch (err) {
      toast.error('Gagal Membatalkan Nota', err instanceof Error ? err.message : 'Terjadi kesalahan pada server.');
    }
  };

  // Handle Inventory Stock Opname adjustment
  /** Pesan error server untuk toast. */
  const errorMessage = (err: unknown) => (err instanceof Error ? err.message : 'Terjadi kesalahan pada server.');

  /**
   * Dokumen sudah dibukukan server (201): galat saat memperbarui tampilan tidak boleh tampil sebagai "ditolak",
   * karena modal lalu tetap terbuka dan klik kedua membukukan retur/refund kedua.
   */
  const afterBooked = (update: () => void) => {
    try {
      update();
    } catch (err) {
      toast.warning('Sudah Dibukukan', `Dokumen tersimpan di server, tetapi tampilan gagal diperbarui (${errorMessage(err)}). Muat ulang halaman.`);
    }
  };

  // Retur penjualan di server: refund tunai dari laci (shift kasir harus buka), barang kembali ke batch FIFO asal.
  const handleSalesReturn = async (
    txId: string,
    items: { sale_detail_id: number; quantity: number }[],
    reason: string
  ): Promise<boolean> => {
    let res: Awaited<ReturnType<typeof posApi.createSalesReturn>>;
    try {
      res = await posApi.createSalesReturn(txId, { items, reason });
    } catch (err) {
      toast.error('Retur Ditolak', errorMessage(err));
      return false;
    }
    afterBooked(() => {
      if (res.journal) notifyLedgerChanged([res.journal]);
      handleRefreshProducts();
      const tx = mapSaleToTransaction(res.sale);
      setTransactions((prev) => prev.map((t) => (t.id === txId ? tx : t)));
      if (currentReceiptTx?.id === txId) setCurrentReceiptTx(tx);
      // Refund mengikuti cara bayar nota (dihitung server): tunai dari laci, QRIS/transfer dari Bank BCA.
      const { refund_cash: cash, refund_bank: bank } = res.sales_return;
      const parts = [
        cash > 0 ? `serahkan tunai ${formatRupiah(cash)} dari laci` : '',
        bank > 0 ? `transfer balik ${formatRupiah(bank)} dari Bank BCA` : '',
      ].filter(Boolean);
      toast.success('Retur Penjualan Dibukukan', `${res.sales_return.reference}${parts.length ? `: ${parts.join(' dan ')}` : ''}.`);
    });
    return true;
  };

  // Retur pembelian: hutang dikurangi dulu, sisanya refund kas/bank; persediaan dan daftar hutang dimuat ulang.
  const handlePurchaseReturn = async (
    purchaseId: number,
    payload: { product_id?: number; quantity: number; reason: string; refund_account_code?: '1-101' | '1-102' }
  ): Promise<boolean> => {
    let res: Awaited<ReturnType<typeof inventoryApi.returnPurchase>>;
    try {
      res = await inventoryApi.returnPurchase(purchaseId, payload);
    } catch (err) {
      toast.error('Retur Pembelian Ditolak', errorMessage(err));
      return false;
    }
    afterBooked(() => {
      if (res.journal) notifyLedgerChanged([res.journal]);
      refreshPayables();
      handleRefreshProducts();
      toast.success(
        'Retur Pembelian Dibukukan',
        `${res.purchase_return.reference}: ${formatRupiah(res.purchase_return.total_amount)} dikembalikan ke ${res.purchase.supplier_name}.`
      );
    });
    return true;
  };

  // Pembatalan penerimaan yang belum tersentuh: jurnal cermin pembelian.
  const handleCancelReceipt = async (purchaseId: number, reason: string): Promise<boolean> => {
    let res: Awaited<ReturnType<typeof inventoryApi.cancelPurchase>>;
    try {
      res = await inventoryApi.cancelPurchase(purchaseId, reason);
    } catch (err) {
      toast.error('Pembatalan Ditolak', errorMessage(err));
      return false;
    }
    afterBooked(() => {
      if (res.journal) notifyLedgerChanged([res.journal]);
      refreshPayables();
      handleRefreshProducts();
      toast.warning('Penerimaan Dibatalkan', `${res.purchase.purchase_number} dibatalkan (${res.purchase_return.reference}).`);
    });
    return true;
  };

  // Stock opname di server: FIFO + jurnal selisih persediaan (5-102)
  const handleStockOpname = async (items: { product_id: number; physical_qty: number }[], notes: string): Promise<boolean> => {
    if (items.length === 0) {
      toast.info('Tidak Ada Selisih', 'Stok fisik sama dengan stok sistem.');
      return true;
    }
    try {
      const res = await inventoryApi.stockOpname(items, notes);
      if (res.journal) notifyLedgerChanged([res.journal]);
      handleRefreshProducts();
      toast.success('Stock Opname Dibukukan', `${res.reference}: ${res.adjustments.length} produk disesuaikan, selisih nilai bersih ${formatRupiah(res.journal?.total_debit ?? 0)} dijurnal (FIFO).`);
      return true;
    } catch (err) {
      toast.error('Stock Opname Gagal', errorMessage(err));
      return false;
    }
  };

  const handleRefreshProducts = async () => {
    try {
      setProducts(await productApi.list());
    } catch (e) {
      console.warn('[Omah Ban] Gagal memuat ulang produk dari backend:', e);
    }
    if (can('inventory_view')) refreshStockLedger();
    if (can('inventory_view') || can('accounting_hub') || can('dashboard')) refreshPriceAudits();
  };

  /** Dipanggil setelah koreksi buku stok / rekonsiliasi Excel tersimpan di server. */
  const handleInventoryServerChanged = (journal?: ApiJournal | null) => {
    if (journal) notifyLedgerChanged([journal]);
    handleRefreshProducts();
  };

  const handlePostOpeningBalance = async () => {
    try {
      const res = await inventoryApi.postOpeningBalance();
      if (res.journal) notifyLedgerChanged([res.journal]);
      setInventoryValuation(res.valuation);
      toast.success('Saldo Awal Dibukukan', 'Akun Persediaan 1-104 kini sama dengan nilai stok FIFO.');
    } catch (err) {
      toast.error('Gagal Membukukan Saldo Awal', errorMessage(err));
    }
  };

  // Produk baru; stok awal dijurnal server sebagai saldo awal (Dr 1-104 / Cr 3-101)
  const handleCreateProduct = async (input: CreateProductInput): Promise<boolean> => {
    try {
      const res = await inventoryApi.createProduct(productPayload(input, productCategories));
      if (res.journal) notifyLedgerChanged([res.journal]);
      handleRefreshProducts();
      toast.success('Produk Ditambahkan', `${res.data.product_name} tersimpan di katalog.`);
      return true;
    } catch (err) {
      toast.error('Gagal Menyimpan Produk', errorMessage(err));
      return false;
    }
  };

  const handleUpdateProduct = async (productId: string, updates: UpdateProductInput): Promise<boolean> => {
    const current = products.find((p) => p.id === productId);
    if (!current) return false;
    try {
      await inventoryApi.updateProduct(
        productId,
        productPayload({ category: current.category, ...updates }, productCategories, {
          product_name: current.product_name,
          brand: current.brand,
          product_cost: current.product_cost,
          product_price: current.product_price,
          product_stock_alert: current.product_stock_alert,
        })
      );
      handleRefreshProducts();
      toast.success('Produk Diperbarui', 'Informasi produk tersimpan.');
      return true;
    } catch (err) {
      toast.error('Gagal Memperbarui Produk', errorMessage(err));
      return false;
    }
  };

  // Penerimaan barang di server: dokumen GR + batch FIFO + jurnal pembelian (TEMPO → hutang supplier)
  const handleGoodsReceipt = async (input: GoodsReceiptInput): Promise<boolean> => {
    try {
      const payload = restockPayload(input, suppliers);
      const res = await inventoryApi.restock(payload);
      // Barang bonus (harga pokok Rp 0) tidak dijurnal server.
      if (res.journal) notifyLedgerChanged([res.journal]);
      if (payload.payment_method === 'TEMPO') refreshPayables();
      handleRefreshProducts();
      toast.success('Penerimaan Barang Dibukukan', `${res.purchase.purchase_number}: ${formatRupiah(res.purchase.total_amount)} (${payload.payment_method}).`);
      return true;
    } catch (err) {
      toast.error('Penerimaan Barang Gagal', errorMessage(err));
      return false;
    }
  };

  // Penerimaan barang multi-item dalam satu dokumen GR & satu jurnal pembelian seimbang
  const handleGoodsReceiptBatch = async (input: GoodsReceiptBatchInput): Promise<boolean> => {
    try {
      const payload = restockBatchPayload(input, suppliers);
      const res = await inventoryApi.restock(payload);
      if (res.journal) notifyLedgerChanged([res.journal]);
      if (payload.payment_method === 'TEMPO') refreshPayables();
      handleRefreshProducts();
      const itemInfo = payload.items.length > 1 ? ` (${payload.items.length} jenis item)` : '';
      toast.success(
        'Penerimaan Barang Dibukukan',
        `${res.purchase.purchase_number}${itemInfo}: ${formatRupiah(res.purchase.total_amount)} (${payload.payment_method}).`
      );
      return true;
    } catch (err) {
      toast.error('Penerimaan Barang Gagal', errorMessage(err));
      return false;
    }
  };

  // Pelunasan hutang supplier per faktur di server (Dr 2-101 / Cr kas atau bank)
  const handlePayDebt = async (paymentInput: DebtPaymentInput) => {
    try {
      const res = await inventoryApi.payPurchase(paymentInput.payable_invoice_id, debtPaymentPayload(paymentInput));
      notifyLedgerChanged([res.journal]);
      setPayableInvoices((prev) => prev.map((inv) => (inv.id === String(res.purchase.id) ? mapPurchaseToPayable(res.purchase) : inv)));
      toast.success('Hutang Dibayar', `${formatRupiah(paymentInput.amount)} ke ${res.purchase.supplier_name} dibukukan.`);
    } catch (err) {
      toast.error('Pelunasan Hutang Gagal', errorMessage(err));
    }
  };

  // Jurnal penyesuaian manual dibukukan server (akun kontrol ditolak server).
  const handleAddManualJournal = async (payload: ManualJournalPayload): Promise<boolean> => {
    try {
      const journal = await accountingApi.createManualJournal(payload);
      notifyLedgerChanged([journal]);
      toast.success('Jurnal Penyesuaian Dibukukan', `${journal.entry_number} tersimpan di server.`);
      return true;
    } catch (err) {
      toast.error('Jurnal Ditolak Server', errorMessage(err));
      return false;
    }
  };

  // Tutup buku di server: jurnal penutup bertanggal akhir bulan + kunci periode.
  const handleClosePeriod = async (period: string, notes: string): Promise<boolean> => {
    try {
      const closing = await accountingApi.closePeriod(period, notes);
      setLedgerVersion((v) => v + 1);
      toast.success('Tutup Buku Berhasil', `Periode ${closing.period} dikunci. Laba ${formatRupiah(closing.net_income)} dipindahkan ke Laba Ditahan.`);
      return true;
    } catch (err) {
      toast.error('Tutup Buku Ditolak', errorMessage(err));
      return false;
    }
  };

  // Hanya pemilik; server menolak peran lain dan periode selain yang terakhir ditutup.
  const handleReopenPeriod = async (period: string, reason: string): Promise<boolean> => {
    try {
      await accountingApi.reopenPeriod(period, reason);
      setLedgerVersion((v) => v + 1);
      toast.warning('Periode Dibuka Kembali', `Periode ${period} dapat menerima transaksi lagi.`);
      return true;
    } catch (err) {
      toast.error('Gagal Membuka Periode', errorMessage(err));
      return false;
    }
  };

  // Saldo awal kas, bank, aset tetap & laba ditahan (sekali); selisihnya menjadi modal disetor.
  const handlePostAccountOpening = async (input: OpeningBalanceInput): Promise<boolean> => {
    try {
      const journal = await accountingApi.postOpeningBalance(input);
      notifyLedgerChanged([journal]);
      toast.success('Saldo Awal Dibukukan', `${journal.entry_number} mencatat saldo awal akun.`);
      return true;
    } catch (err) {
      toast.error('Saldo Awal Ditolak', errorMessage(err));
      return false;
    }
  };

  // Storno hanya untuk jurnal penyesuaian manual; transaksi lain dibatalkan dari modul asalnya.
  const handleReverseJournal = async (journal: JournalEntry, reason: string): Promise<boolean> => {
    try {
      const reversal = await accountingApi.reverseJournal(journal.journal_number, reason);
      notifyLedgerChanged([reversal]);
      toast.info('Jurnal Pembalik Dibukukan', `${reversal.entry_number} membalik ${journal.journal_number}.`);
      return true;
    } catch (err) {
      toast.error('Pembalikan Ditolak', errorMessage(err));
      return false;
    }
  };

  // Handle Delete Product (produk tanpa riwayat dihapus permanen; yang punya riwayat stok/penjualan diamankan server sebagai nonaktif)
  const handleDeleteOrDeactivateProduct = async (productId: string) => {
    const target = products.find((p) => p.id === productId);
    if (!target) return;
    const confirmed = await dialog.confirm({
      title: `Hapus Produk ${target.product_name}?`,
      message: 'Produk yang belum memiliki riwayat stok/penjualan akan dihapus permanen. Jika sudah memiliki histori, produk akan dinonaktifkan agar buku besar tetap aman.',
      confirmLabel: 'Ya, Hapus Produk',
      cancelLabel: 'Batal',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      const res = await inventoryApi.deleteProduct(productId);
      handleRefreshProducts();
      toast.info(res.data.deleted ? 'Produk Dihapus' : 'Produk Dinonaktifkan', res.message ?? '');
    } catch (err) {
      toast.error('Gagal Menghapus Produk', errorMessage(err));
    }
  };

  const reloadServices = async () => {
    setServices(await posApi.listServices());
    inventoryApi.listServiceCategories().then((rows) => setServiceCategories(rows.map(mapServiceCategory))).catch(() => {});
  };

  const handleSaveService = async (serviceData: Omit<ServiceMasterItem, 'id' | 'is_active'>, serviceId?: string) => {
    const current = services.find((s) => s.id === serviceId);
    try {
      await inventoryApi.saveService({ ...serviceData, is_active: current?.is_active ?? true }, serviceId);
      await reloadServices();
      toast.success('Jasa Disimpan', `${serviceData.service_name} tersimpan.`);
    } catch (err) {
      toast.error('Gagal Menyimpan Jasa', errorMessage(err));
    }
  };

  const handleToggleService = async (serviceId: string) => {
    const current = services.find((s) => s.id === serviceId);
    if (!current) return;
    try {
      await inventoryApi.saveService({ ...current, is_active: !current.is_active }, serviceId);
      await reloadServices();
    } catch (err) {
      toast.error('Gagal Mengubah Status Jasa', errorMessage(err));
    }
  };

  const handleDeleteServicePermanent = async (serviceId: string) => {
    try {
      const res = await inventoryApi.deleteService(serviceId);
      await reloadServices();
      toast.info(res.data?.deleted ? 'Jasa Dihapus' : 'Jasa Dinonaktifkan', res.message ?? '');
    } catch (err) {
      toast.error('Gagal Menghapus Jasa', errorMessage(err));
    }
  };

  const reloadProductCategories = async () => {
    setProductCategories((await inventoryApi.listProductCategories()).map(mapProductCategory));
  };

  const handleSaveProductCategory = async (
    categoryData: { category_code: string; category_name: string; description?: string; is_active?: boolean },
    categoryId?: string
  ) => {
    try {
      await inventoryApi.saveProductCategory(categoryData, categoryId);
      await reloadProductCategories();
      toast.success('Kategori Disimpan', `${categoryData.category_name} tersimpan.`);
    } catch (err) {
      toast.error('Gagal Menyimpan Kategori', errorMessage(err));
    }
  };

  const handleDeleteProductCategory = async (categoryId: string) => {
    try {
      await inventoryApi.deleteProductCategory(categoryId);
      await reloadProductCategories();
      toast.info('Kategori Dihapus', 'Kategori produk telah dihapus.');
    } catch (err) {
      toast.error('Gagal Menghapus Kategori', errorMessage(err));
    }
  };

  const handleToggleProductCategoryStatus = async (categoryId: string) => {
    const current = productCategories.find((c) => c.id === categoryId);
    if (!current) return;
    await handleSaveProductCategory({ ...current, description: current.description, is_active: !current.is_active }, categoryId);
  };

  const handleSaveServiceCategory = async (categoryData: { code: string; name: string; description?: string }, id?: string) => {
    try {
      await inventoryApi.saveServiceCategory(categoryData, id);
      await reloadServices();
      toast.success('Kategori Jasa Disimpan', `${categoryData.name} tersimpan.`);
    } catch (err) {
      toast.error('Gagal Menyimpan Kategori Jasa', errorMessage(err));
    }
  };

  const handleDeleteServiceCategory = async (id: string) => {
    try {
      await inventoryApi.deleteServiceCategory(id);
      await reloadServices();
      toast.info('Kategori Jasa Dihapus', 'Kategori jasa telah dihapus.');
    } catch (err) {
      toast.error('Gagal Menghapus Kategori Jasa', errorMessage(err));
    }
  };

  const reloadSuppliers = async () => {
    setSuppliers((await inventoryApi.listSuppliers()).map(mapSupplier));
  };

  const handleSaveSupplier = async (supplierData: Omit<SupplierItem, 'id' | 'is_active'>, supplierId?: string): Promise<boolean> => {
    const current = suppliers.find((s) => s.id === supplierId);
    try {
      await inventoryApi.saveSupplier({ ...supplierData, is_active: current?.is_active ?? true }, supplierId);
      await reloadSuppliers();
      toast.success('Supplier Disimpan', `${supplierData.supplier_name} tersimpan.`);
      return true;
    } catch (err) {
      toast.error('Gagal Menyimpan Supplier', errorMessage(err));
      return false;
    }
  };

  const handleToggleSupplier = async (supplierId: string) => {
    const current = suppliers.find((s) => s.id === supplierId);
    if (!current) return;
    try {
      await inventoryApi.saveSupplier({ ...current, is_active: !current.is_active }, supplierId);
      await reloadSuppliers();
    } catch (err) {
      toast.error('Gagal Mengubah Status Supplier', errorMessage(err));
    }
  };

  const handleResetData = async () => {
    const confirmed = await dialog.confirm({
      title: 'Bersihkan Data Lokal Browser?',
      message: 'Keranjang kasir, nota tertahan, dan pengaturan struk lokal di browser ini akan dihapus lalu halaman dimuat ulang. Anda perlu login kembali. Data di server tidak berubah.',
      confirmLabel: 'Bersihkan & Muat Ulang',
      cancelLabel: 'Batal',
      tone: 'warning',
    });
    if (confirmed) {
      localStorage.clear();
      window.location.reload();
    }
  };

  const handleLogout = async () => {
    await authApi.logout();
    setCurrentUser(null);
    setActiveScreen('dashboard');
    toast.info('Sesi Ditutup', 'Anda telah keluar dari sistem Omah Ban Cabang 3.');
  };

  const lowStockCount = products.filter((p) => p.stock < 5).length;
  const cartTotalQty = cart.reduce((acc, c) => acc + c.qty, 0);

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center gap-3 text-slate-600 font-['Plus_Jakarta_Sans',sans-serif]">
        <Loader2 className="w-7 h-7 motion-safe:animate-spin text-blue-600" />
        <span className="text-sm font-semibold text-slate-700">Memeriksa sesi login...</span>
      </div>
    );
  }

  // Jika belum login, tampilkan layar Login Omah Ban Cabang 3
  if (!currentUser) {
    return (
      <LoginScreen
        onLogin={async (user) => {
          await startSession(user);
          toast.success(`Selamat Datang, ${user.name}!`, `Berhasil masuk sebagai ${user.role} (${user.branch_name}).`);
        }}
      />
    );
  }

  return (
    <div className={`${activeScreen === 'pos' ? 'h-screen overflow-hidden' : 'min-h-screen'} bg-[#F8FAFC] text-slate-900 flex flex-col font-['Plus_Jakarta_Sans',sans-serif]`}>
      {isLoading && (
        <div className="fixed inset-0 z-50 bg-white/85 backdrop-blur-sm flex flex-col items-center justify-center text-indigo-600 gap-3 select-none">
          <Loader2 className="w-10 h-10 animate-spin text-indigo-600" />
          <span className="text-sm font-bold text-slate-900 tracking-wide">
            Memuat Data POS dan Keuangan Cabang 3...
          </span>
          <span className="text-xs text-slate-500">Sinkronisasi saldo stok FIFO dan buku besar SAK EMKM</span>
        </div>
      )}

      {activeScreen === 'pos' ? (
        <PosScreen
          products={products}
          services={services}
          parkedOrders={parkedOrders}
          onSaveParkedOrder={handleSaveParkedOrder}
          onDeleteParkedOrder={handleDeleteParkedOrder}
          cart={cart}
          setCart={setCart}
          onCheckout={handleCheckout}
          cashierName={currentUser.name}
          cashInDrawer={canReadCash ? cashBalances['1-101'] : null}
          canUseCashSession={can('cash_session')}
          timeString={timeString}
          currentUser={currentUser}
          canAccessBackoffice={isScreenPermitted('dashboard')}
          canAccessReceipts={isScreenPermitted('receipt')}
          onNavigateToReceipts={() => setActiveScreen('receipt')}
          canAccessReceivables={can('accounts_receivable')}
          onNavigateToReceivables={() => setActiveScreen('ledger')}
          onExitToBackoffice={() => {
            if (isScreenPermitted('dashboard')) {
              setActiveScreen('dashboard');
            } else if (isScreenPermitted('receipt')) {
              setActiveScreen('receipt');
            } else {
              toast.warning('Akses Terbatas', 'Petugas kasir hanya memiliki akses ke terminal POS.');
            }
          }}
          onOpenWireframeModal={() => setShowWireframeModal(true)}
          onLogout={handleLogout}
          isEmptyState={isEmptyState}
          storeSettings={storeSettings}
          categories={productCategories}
        />
      ) : (
        <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col font-['Plus_Jakarta_Sans',sans-serif] overflow-x-hidden">
          <HeaderNavbar
            activeScreen={activeScreen}
            setActiveScreen={(scr) => {
              if (scr !== 'inventory') setInventoryInitialSubView(undefined);
              if (scr !== 'ledger') setLedgerInitialTab(undefined);
              if (scr !== 'owner_approvals') setOwnerApprovalInitialTab(undefined);
              setActiveScreen(scr);
            }}
            cashInDrawer={canReadCash ? cashBalances['1-101'] : null}
            lowStockCount={lowStockCount}
            ownerPendingCount={pendingCashSessions.length + unreviewedPriceAuditCount}
            cartCount={cartTotalQty}
            notifications={notifications}
            onMarkNotificationRead={(id) => {
              setReadNotifIds((prev) => [...prev, id]);
              const target = notifications.find((n) => n.id === id);
              if (target?.auditId) {
                priceAuditApi.markRead(target.auditId).then(() => refreshPriceAudits()).catch(() => {});
              }
            }}
            onClearNotifications={() => {
              setDismissedNotifIds((prev) => [...prev, ...notifications.map((n) => n.id)]);
              priceAuditApi.markRead().then(() => refreshPriceAudits()).catch(() => {});
            }}
            onNavigateFromNotification={(target) => {
              if (target === 'owner_approvals_shifts') {
                setOwnerApprovalInitialTab('shifts');
                setActiveScreen('owner_approvals');
              } else if (target === 'owner_approvals_price') {
                setOwnerApprovalInitialTab('price_audits');
                setActiveScreen('owner_approvals');
              } else if (target === 'owner_approvals_receivables') {
                setOwnerApprovalInitialTab('receivables_payables');
                setActiveScreen('owner_approvals');
              } else if (target === 'owner_approvals_history') {
                setOwnerApprovalInitialTab('history');
                setActiveScreen('owner_approvals');
              } else if (target === 'inventory_audit_harga') {
                setInventoryInitialSubView('audit_harga');
                setActiveScreen('inventory');
              } else if (target === 'ledger_cash') {
                setLedgerInitialTab('cash');
                setActiveScreen('ledger');
              } else {
                setInventoryInitialSubView(undefined);
                setLedgerInitialTab(undefined);
                setOwnerApprovalInitialTab(undefined);
                setActiveScreen(target as ActiveScreen);
              }
            }}
            onOpenWireframeModal={() => setShowWireframeModal(true)}
            onResetData={handleResetData}
            currentTimeStr={timeString}
            backendStatus={backendStatus}
            databaseName={databaseName}
            currentUser={currentUser}
            rolePermissions={rolePermissions}
            onLogout={handleLogout}
          />

          <main className="flex-1 min-h-0 flex flex-col relative overflow-y-auto bg-[#F8FAFC]">
            {activeScreen === 'receipt' && (
              <ThermalReceiptScreen
                currentTransaction={currentReceiptTx}
                transactionsHistory={transactions}
                storeSettings={storeSettings}
                currentUser={currentUser}
                onBackToPos={() => setActiveScreen('pos')}
                onSelectTransaction={(tx) => setCurrentReceiptTx(tx)}
                onVoidTransaction={handleVoidTransaction}
                canVoid={can('sale_void')}
                onSalesReturn={handleSalesReturn}
                canReturn={can('sales_return')}
              />
            )}

            {activeScreen === 'dashboard' && (
              <ExecutiveDashboardScreen
                transactions={transactions}
                products={products}
                inventoryValuation={inventoryValuation}
                ledgerVersion={ledgerVersion}
                onNavigateToInventory={() => setActiveScreen('inventory')}
                onNavigateToPos={() => setActiveScreen('pos')}
              />
            )}

            {activeScreen === 'owner_approvals' && currentUser.role === 'OWNER' && (
              <OwnerApprovalsScreen
                initialTab={ownerApprovalInitialTab}
                ledgerVersion={ledgerVersion}
                payableInvoices={payableInvoices}
                unreviewedPriceAuditCount={unreviewedPriceAuditCount}
                onLedgerChanged={notifyLedgerChanged}
                onShiftApproved={refreshPendingCashSessions}
                onPriceAuditReviewed={refreshPriceAudits}
                onProductsChanged={handleRefreshProducts}
                onNavigateToReceivables={() => {
                  setLedgerInitialTab('receivables');
                  setActiveScreen('ledger');
                }}
                onNavigateToPayables={() => {
                  setLedgerInitialTab('payables');
                  setActiveScreen('ledger');
                }}
                onNavigateToCashBank={() => {
                  setLedgerInitialTab('cash');
                  setActiveScreen('ledger');
                }}
              />
            )}

            {activeScreen === 'inventory' && (
              <InventoryScreen
                initialSubView={inventoryInitialSubView}
                defaultPpnPercent={storeSettings.default_purchase_ppn_percent ?? 11}
                unreviewedPriceAuditCount={unreviewedPriceAuditCount}
                onPriceAuditReviewed={refreshPriceAudits}
                permissions={{
                  manage: can('inventory_manage'),
                  goodsReceipt: can('goods_receipt'),
                  stockOpname: can('stock_opname'),
                }}
                products={products}
                services={services}
                suppliers={suppliers}
                mutations={mutations}
                transactions={transactions}
                categories={productCategories}
                serviceCategories={serviceCategories}
                onCreateProduct={handleCreateProduct}
                onUpdateProduct={handleUpdateProduct}
                onGoodsReceipt={handleGoodsReceipt}
                onGoodsReceiptBatch={handleGoodsReceiptBatch}
                onDeleteOrDeactivateProduct={handleDeleteOrDeactivateProduct}
                onStockOpname={handleStockOpname}
                onServerChanged={handleInventoryServerChanged}
                ledgerValuation={inventoryValuation}
                onPostOpeningBalance={can('accounting_hub') ? handlePostOpeningBalance : undefined}
                onPurchaseReturn={can('purchase_return') ? handlePurchaseReturn : undefined}
                onCancelReceipt={can('purchase_return') ? handleCancelReceipt : undefined}
                onSaveService={handleSaveService}
                onToggleService={handleToggleService}
                onDeleteServicePermanent={handleDeleteServicePermanent}
                onSaveSupplier={handleSaveSupplier}
                onToggleSupplier={handleToggleSupplier}
                onSaveCategory={handleSaveProductCategory}
                onDeleteCategory={handleDeleteProductCategory}
                onToggleCategoryStatus={handleToggleProductCategoryStatus}
                onSaveServiceCategory={handleSaveServiceCategory}
                onDeleteServiceCategory={handleDeleteServiceCategory}
                onRefreshProducts={handleRefreshProducts}
                isEmptyState={isEmptyState}
              />
            )}

            {activeScreen === 'expenses' && (
              <ExpensesScreen
                expenses={expenses}
                onAddExpense={handleAddExpense}
                cashInDrawer={cashBalances['1-101']}
                bankBalance={cashBalances['1-102']}
                onVoidExpense={handleVoidExpense}
                storeSettings={storeSettings}
              />
            )}

            {activeScreen === 'ledger' && (
              <GeneralLedgerScreen
                ledgerVersion={ledgerVersion}
                initialTab={ledgerInitialTab}
                accounts={accounts}
                products={products}
                suppliers={suppliers}
                payableInvoices={payableInvoices}
                cashInDrawer={cashBalances['1-101']}
                cashDrawerLimit={storeSettings.cash_drawer_limit ?? 5000000}
                canApproveCash={can('cash_session_approve')}
                canMoveCash={can('cash_movement')}
                onLedgerChanged={notifyLedgerChanged}
                onShiftApproved={refreshPendingCashSessions}
                onAccountsChanged={refreshAccounts}
                onProductsChanged={handleRefreshProducts}
                onPayablesChanged={refreshPayables}
                canReopenPeriod={currentUser?.role === 'OWNER'}
                canUseHub={can('accounting_hub')}
                canUsePayables={can('accounts_payable')}
                canUseReceivables={can('accounts_receivable')}
                canManageFixedAssets={can('fixed_assets')}
                canReconcileBank={can('bank_reconciliation')}
                onAddManualJournal={handleAddManualJournal}
                onReverseJournal={handleReverseJournal}
                onClosePeriod={handleClosePeriod}
                onReopenPeriod={handleReopenPeriod}
                onPostOpeningBalance={handlePostAccountOpening}
                onPayDebt={handlePayDebt}
                onNavigateToFinancials={can('financial_reports') ? () => setActiveScreen('financials') : undefined}
              />
            )}

            {activeScreen === 'financials' && (
              <FinancialStatementsScreen refreshKey={ledgerVersion} />
            )}

            {activeScreen === 'daily_reports' && (
              <DailyReportsScreen ledgerVersion={ledgerVersion} canViewRecap={can('dashboard') || can('financial_reports')} />
            )}

            {activeScreen === 'settings' && (
              <SettingsScreen
                settings={storeSettings}
                onSaveSettings={(newSet) => {
                  setStoreSettings(newSet);
                  saveStoreSettingsToSupabase(newSet);
                }}
                currentUser={currentUser}
                currentPermissions={rolePermissions}
                onSavePermissions={async (newPerms) => {
                  setRolePermissions(await authApi.updateRolePermissions(newPerms));
                }}
              />
            )}
          </main>
        </div>
      )}

      {/* Buku Panduan Pengguna Toko (User Guide) Modal */}
      <WireframeGuideModal
        isOpen={showWireframeModal}
        onClose={() => setShowWireframeModal(false)}
      />
    </div>
  );
}
