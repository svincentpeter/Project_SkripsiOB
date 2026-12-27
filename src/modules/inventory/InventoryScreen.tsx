import React, { useState, useMemo, useEffect } from 'react';
import { 
  Package, 
  Tag, 
  Wrench, 
  Boxes, 
  Truck, 
  Search, 
  Plus, 
  Filter, 
  AlertTriangle, 
  TrendingDown, 
  XCircle, 
  CheckCircle2, 
  Layers, 
  Clock, 
  ChevronLeft,
  ChevronRight, 
  FileText, 
  Info,
  Calendar,
  DollarSign,
  Sparkles,
  Eye,
  Edit3,
  Power,
  Trash2,
  RotateCcw,
  ArrowDownLeft,
  X,
  FileSpreadsheet,
  ShieldCheck,
  Percent,
} from 'lucide-react';
import { 
  CreateProductInput, 
  GoodsReceiptBatchInput,
  GoodsReceiptInput, 
  ItemCategory, 
  PosTransaction, 
  ProductCategory, 
  ProductItem, 
  ServiceCategoryItem, 
  ServiceMasterItem, 
  StockMutation, 
  SupplierItem, 
  UpdateProductInput 
} from '../../shared/types';
import { formatRupiah } from '../../shared/utils/formatters';
import { matchesProductQuery } from '../../shared/utils/productMatcher';
import { collectUniqueRings, formatRingLabel, normalizeRingCode } from '../../shared/utils/ringFormat';
import { 
  calculateInventoryValuation, 
  canSafelyDeleteProduct 
} from '../../services/inventoryService';
import { 
  fetchProductCategoriesFromStorage, 
  createProductCategory, 
  updateProductCategory, 
  deleteProductCategory, 
  toggleProductCategoryStatus 
} from '../../services/productCategoryService';
import { 
  fetchServiceCategoriesFromStorage, 
  createServiceCategory, 
  updateServiceCategory, 
  deleteServiceCategory, 
  deleteServiceItemPermanent 
} from '../../services/serviceMasterService';
import { 
  CategoryManagementView, 
  GoodsReceiptWorkspace,
  ProductFormModal, 
  ServiceFormModal, 
  ServiceManagementView, 
  StockCardDrawer, 
  StockOpnameModal, 
  StockOpnameReceiptView, 
  SupplierFormModal,
  StockReconciliationModal,
  StockMonthlyLedgerView,
  PurchaseReturnModal,
  PriceAuditLogView,
  BrandMarkupSettingsView,
} from './components';
import type { PurchaseReturnPayload } from './components';
import { TablePagination, usePagination, useToast } from '../../shared/components';
import { ExportMenu } from '../../shared/export/ExportMenu';
import type { ApiJournal, InventoryValuation } from '../../services/api';

export type InventorySubView = 'katalog' | 'penerimaan' | 'margin_merek' | 'buku_fifo' | 'audit_harga' | 'kategori' | 'jasa' | 'stok_mutasi' | 'supplier';

interface InventoryScreenProps {
  initialSubView?: InventorySubView;
  defaultPpnPercent?: number;
  unreviewedPriceAuditCount?: number;
  onPriceAuditReviewed?: () => void;
  products: ProductItem[];
  services?: ServiceMasterItem[];
  suppliers?: SupplierItem[];
  mutations: StockMutation[];
  transactions?: PosTransaction[];
  categories?: ProductCategory[];
  serviceCategories?: ServiceCategoryItem[];
  onCreateProduct?: (input: CreateProductInput) => Promise<boolean>;
  onUpdateProduct?: (productId: string, updates: UpdateProductInput) => Promise<boolean>;
  onGoodsReceipt?: (input: GoodsReceiptInput) => Promise<boolean>;
  onGoodsReceiptBatch?: (input: GoodsReceiptBatchInput) => Promise<boolean>;
  onDeleteOrDeactivateProduct?: (productId: string) => void;
  onStockOpname: (items: { product_id: number; physical_qty: number }[], notes: string) => Promise<boolean>;
  onServerChanged?: (journal?: ApiJournal | null) => void;
  /** Nilai FIFO vs saldo buku 1-104. */
  ledgerValuation?: InventoryValuation | null;
  onPostOpeningBalance?: () => void;
  /** Retur pembelian / batal penerimaan (izin purchase_return). */
  onPurchaseReturn?: (purchaseId: number, payload: PurchaseReturnPayload) => Promise<boolean>;
  onCancelReceipt?: (purchaseId: number, reason: string) => Promise<boolean>;
  onSaveService?: (serviceData: Omit<ServiceMasterItem, 'id' | 'is_active'>, serviceId?: string) => void;
  onToggleService?: (serviceId: string) => void;
  onDeleteServicePermanent?: (serviceId: string) => void;
  onSaveSupplier?: (supplierData: Omit<SupplierItem, 'id' | 'is_active'>, supplierId?: string) => Promise<boolean>;
  onToggleSupplier?: (supplierId: string) => void;
  onSaveCategory?: (
    categoryData: { category_code: string; category_name: string; description?: string; is_active?: boolean },
    categoryId?: string
  ) => void;
  onDeleteCategory?: (categoryId: string) => void;
  onToggleCategoryStatus?: (categoryId: string) => void;
  onSaveServiceCategory?: (categoryData: { code: string; name: string; description?: string }, id?: string) => void;
  onDeleteServiceCategory?: (id: string) => void;
  onRefreshProducts?: () => void;
  isEmptyState?: boolean;
  /** Izin detail peran: kelola master data, penerimaan barang, stock opname. */
  permissions?: { manage: boolean; goodsReceipt: boolean; stockOpname: boolean };
}

export const InventoryScreen: React.FC<InventoryScreenProps> = ({
  initialSubView,
  defaultPpnPercent = 11,
  unreviewedPriceAuditCount = 0,
  onPriceAuditReviewed,
  products,
  services = [],
  suppliers = [],
  mutations,
  transactions = [],
  categories: propCategories,
  serviceCategories: propServiceCategories,
  onCreateProduct,
  onUpdateProduct,
  onGoodsReceipt,
  onGoodsReceiptBatch,
  onDeleteOrDeactivateProduct,
  onStockOpname,
  onServerChanged,
  ledgerValuation,
  onPostOpeningBalance,
  onPurchaseReturn,
  onCancelReceipt,
  onSaveService,
  onToggleService,
  onDeleteServicePermanent: propDeleteServicePermanent,
  onSaveSupplier,
  onToggleSupplier,
  onSaveCategory: propSaveCategory,
  onDeleteCategory: propDeleteCategory,
  onToggleCategoryStatus: propToggleCategoryStatus,
  onSaveServiceCategory: propSaveServiceCategory,
  onDeleteServiceCategory: propDeleteServiceCategory,
  onRefreshProducts,
  isEmptyState = false,
  permissions = { manage: true, goodsReceipt: true, stockOpname: true },
}) => {
  const toast = useToast();

  // Sub-Navigation Tab
  const [activeSubView, setActiveSubView] = useState<InventorySubView>(initialSubView || 'katalog');

  useEffect(() => {
    if (initialSubView) {
      setActiveSubView(initialSubView);
    }
  }, [initialSubView]);

  // Internal category state fallback
  const [internalCategories, setInternalCategories] = useState<ProductCategory[]>(() =>
    fetchProductCategoriesFromStorage()
  );
  const categories = propCategories || internalCategories;

  // Internal service categories state fallback
  const [internalServiceCategories, setInternalServiceCategories] = useState<ServiceCategoryItem[]>(() =>
    fetchServiceCategoriesFromStorage()
  );
  const serviceCategories = propServiceCategories || internalServiceCategories;

  // Internal services state fallback for delete
  const [internalServices, setInternalServices] = useState<ServiceMasterItem[]>(services);
  const currentServices = services.length > 0 ? services : internalServices;

  // Product Catalog Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('ALL');
  const [selectedBrand, setSelectedBrand] = useState<string>('ALL');
  const [selectedRing, setSelectedRing] = useState<string>('ALL');
  const [stockFilter, setStockFilter] = useState<
    'ALL' | 'AVAILABLE' | 'UNAVAILABLE' | 'SAFE' | 'LOW' | 'OUT' | 'ACTIVE' | 'INACTIVE' | 'NO_PRICE'
  >('ALL');

  // Supplier Tab Filters
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierStatusFilter, setSupplierStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [supplierTermFilter, setSupplierTermFilter] = useState<'ALL' | 'CASH' | 'TEMPO'>('ALL');

  // Modals & Drawers
  const [selectedTireForCard, setSelectedTireForCard] = useState<ProductItem | null>(null);
  const [showOpnameModal, setShowOpnameModal] = useState<boolean>(false);
  const [showProductFormModal, setShowProductFormModal] = useState<boolean>(false);
  const [productFormMode, setProductFormMode] = useState<'CREATE' | 'EDIT'>('CREATE');
  const [productToEdit, setProductToEdit] = useState<ProductItem | null>(null);

  const [pendingRestockProduct, setPendingRestockProduct] = useState<ProductItem | null>(null);

  const [showReconciliationModal, setShowReconciliationModal] = useState<boolean>(false);
  const [showPurchaseReturnModal, setShowPurchaseReturnModal] = useState<boolean>(false);

  const [showSupplierModal, setShowSupplierModal] = useState<boolean>(false);
  const [supplierFormMode, setSupplierFormMode] = useState<'CREATE' | 'EDIT'>('CREATE');
  const [supplierToEdit, setSupplierToEdit] = useState<SupplierItem | null>(null);

  // Valuation metrics
  const valuation = useMemo(() => calculateInventoryValuation(products), [products]);

  // Unique brands & rings for catalog filters
  const uniqueBrands = useMemo(() => {
    const brands = new Set<string>();
    products.forEach((p) => {
      if (p.brand) brands.add(p.brand);
    });
    return Array.from(brands).sort();
  }, [products]);

  const uniqueRings = useMemo(() => {
    return collectUniqueRings(products.map((p) => p.ring));
  }, [products]);

  const stockStatusCounts = useMemo(() => {
    if (isEmptyState) {
      return { all: 0, available: 0, unavailable: 0, low: 0, out: 0, inactive: 0 };
    }
    let available = 0;
    let unavailable = 0;
    let low = 0;
    let out = 0;
    let inactive = 0;
    products.forEach((p) => {
      const stock = p.stock || p.product_quantity || 0;
      const minAlert = p.product_stock_alert ?? p.min_stock ?? 5;
      const isActive = p.is_active !== false;
      if (isActive && stock > 0) available += 1;
      if (!isActive || stock <= 0) unavailable += 1;
      if (isActive && stock > 0 && stock < minAlert) low += 1;
      if (stock <= 0) out += 1;
      if (!isActive) inactive += 1;
    });
    return { all: products.length, available, unavailable, low, out, inactive };
  }, [products, isEmptyState]);

  const filteredSuppliers = useMemo(() => {
    const q = supplierSearch.toLowerCase().trim();
    return suppliers.filter((sup) => {
      const isActive = sup.is_active !== false;
      if (supplierStatusFilter === 'ACTIVE' && !isActive) return false;
      if (supplierStatusFilter === 'INACTIVE' && isActive) return false;
      if (supplierTermFilter === 'CASH' && (sup.payment_terms_days || 0) > 0) return false;
      if (supplierTermFilter === 'TEMPO' && (sup.payment_terms_days || 0) <= 0) return false;
      if (q) {
        const matchCode = (sup.supplier_code || '').toLowerCase().includes(q);
        const matchName = (sup.supplier_name || '').toLowerCase().includes(q);
        const matchPic = (sup.contact_person || '').toLowerCase().includes(q);
        const matchPhone = (sup.phone || '').toLowerCase().includes(q);
        const matchAddr = (sup.address || '').toLowerCase().includes(q);
        if (!matchCode && !matchName && !matchPic && !matchPhone && !matchAddr) return false;
      }
      return true;
    });
  }, [suppliers, supplierSearch, supplierStatusFilter, supplierTermFilter]);

  const supplierPagination = usePagination(filteredSuppliers, 10, [
    supplierSearch,
    supplierStatusFilter,
    supplierTermFilter,
  ]);

  // Filtered products for catalog
  const filteredProducts = useMemo(() => {
    if (isEmptyState) return [];
    return products.filter((p) => {
      // Category filter
      if (selectedCategoryFilter !== 'ALL') {
        const pCat = (p.category || '').toUpperCase().trim();
        const selCat = selectedCategoryFilter.toUpperCase().trim();
        if (pCat !== selCat) return false;
      }

      // Brand filter
      if (selectedBrand !== 'ALL' && p.brand !== selectedBrand) return false;

      // Ring filter
      if (selectedRing !== 'ALL' && normalizeRingCode(p.ring) !== selectedRing) return false;

      // Stock & availability status filter
      const stock = p.stock || p.product_quantity || 0;
      const minAlert = p.product_stock_alert ?? p.min_stock ?? 5;
      const isActive = p.is_active !== false;
      if (stockFilter === 'AVAILABLE' && (!isActive || stock <= 0)) return false;
      if (stockFilter === 'UNAVAILABLE' && (isActive && stock > 0)) return false;
      if (stockFilter === 'SAFE' && (!isActive || stock < minAlert)) return false;
      if (stockFilter === 'LOW' && (!isActive || stock <= 0 || stock >= minAlert)) return false;
      if (stockFilter === 'OUT' && stock > 0) return false;
      if (stockFilter === 'ACTIVE' && !isActive) return false;
      if (stockFilter === 'INACTIVE' && isActive) return false;
      if (stockFilter === 'NO_PRICE' && (!isActive || (p.product_price || p.price || 0) > 0)) return false;

      // Search query (token matcher mendukung format ukuran seperti 185/65/14 & 18565r14)
      const q = searchQuery.trim();
      if (q) {
        const matchPcd = p.pcd && p.pcd.toLowerCase().includes(q.toLowerCase());
        if (!matchPcd && !matchesProductQuery(p, q)) {
          return false;
        }
      }

      return true;
    });
  }, [products, isEmptyState, selectedCategoryFilter, selectedBrand, selectedRing, stockFilter, searchQuery]);

  // Pagination for Catalog Tab
  const [catalogPage, setCatalogPage] = useState<number>(1);
  const [catalogPageSize, setCatalogPageSize] = useState<number>(10);

  useEffect(() => {
    setCatalogPage(1);
  }, [searchQuery, selectedCategoryFilter, selectedBrand, selectedRing, stockFilter]);

  const totalCatalogPages = Math.ceil(filteredProducts.length / catalogPageSize) || 1;
  const paginatedProducts = useMemo(() => {
    const start = (catalogPage - 1) * catalogPageSize;
    return filteredProducts.slice(start, start + catalogPageSize);
  }, [filteredProducts, catalogPage, catalogPageSize]);

  // Category CRUD Handlers
  const handleSaveCategory = (
    categoryData: { category_code: string; category_name: string; description?: string; is_active?: boolean },
    categoryId?: string
  ) => {
    if (propSaveCategory) {
      propSaveCategory(categoryData, categoryId);
      return;
    }

    if (categoryId) {
      const res = updateProductCategory(internalCategories, categoryId, categoryData);
      if (res.success) {
        setInternalCategories(res.updatedCategories);
        toast.success('Berhasil', 'Kategori produk berhasil diperbarui.');
      } else {
        toast.error('Gagal', res.error || 'Terjadi kesalahan saat memperbarui kategori.');
      }
    } else {
      const res = createProductCategory(internalCategories, categoryData);
      if (res.success) {
        setInternalCategories(res.updatedCategories);
        toast.success('Berhasil', 'Kategori produk baru berhasil ditambahkan.');
      } else {
        toast.error('Gagal', res.error || 'Terjadi kesalahan saat menambahkan kategori.');
      }
    }
  };

  const handleDeleteCategory = (categoryId: string) => {
    if (propDeleteCategory) {
      propDeleteCategory(categoryId);
      return;
    }

    const res = deleteProductCategory(internalCategories, categoryId, products);
    if (res.success) {
      setInternalCategories(res.updatedCategories);
      toast.info('Kategori Dihapus', 'Kategori produk berhasil dihapus.');
    } else {
      toast.error('Gagal Menghapus', res.error || 'Kategori tidak dapat dihapus.');
    }
  };

  const handleToggleCategoryStatus = (categoryId: string) => {
    if (propToggleCategoryStatus) {
      propToggleCategoryStatus(categoryId);
      return;
    }
    const updated = toggleProductCategoryStatus(internalCategories, categoryId);
    setInternalCategories(updated);
  };

  // Service Category Handlers
  const handleSaveServiceCategory = (
    categoryData: { code: string; name: string; description?: string },
    id?: string
  ) => {
    if (propSaveServiceCategory) {
      propSaveServiceCategory(categoryData, id);
      return;
    }

    if (id) {
      const res = updateServiceCategory(internalServiceCategories, id, categoryData);
      if (res.success) {
        setInternalServiceCategories(res.updatedCategories);
        toast.success('Berhasil', 'Kategori jasa diperbarui.');
      } else {
        toast.error('Gagal', res.error || 'Gagal memperbarui kategori jasa.');
      }
    } else {
      const res = createServiceCategory(internalServiceCategories, categoryData);
      if (res.success) {
        setInternalServiceCategories(res.updatedCategories);
        toast.success('Berhasil', 'Kategori jasa baru ditambahkan.');
      } else {
        toast.error('Gagal', res.error || 'Gagal menambahkan kategori jasa.');
      }
    }
  };

  const handleDeleteServiceCategory = (id: string) => {
    if (propDeleteServiceCategory) {
      propDeleteServiceCategory(id);
      return;
    }

    const res = deleteServiceCategory(internalServiceCategories, id, currentServices);
    if (res.success) {
      setInternalServiceCategories(res.updatedCategories);
      toast.info('Dihapus', 'Kategori jasa berhasil dihapus.');
    } else {
      toast.error('Gagal Menghapus', res.error || 'Kategori masih digunakan oleh layanan aktif.');
    }
  };

  const handleDeleteServicePermanent = (serviceId: string) => {
    if (propDeleteServicePermanent) {
      propDeleteServicePermanent(serviceId);
      return;
    }
    const updated = deleteServiceItemPermanent(currentServices, serviceId);
    setInternalServices(updated);
    toast.info('Layanan Dihapus', 'Layanan jasa berhasil dihapus.');
  };

  // Restock trigger from card or catalog -> buka halaman Penerimaan Barang Multi-Item
  const handleOpenRestock = (product?: ProductItem) => {
    setPendingRestockProduct(product || null);
    setActiveSubView('penerimaan');
  };

  const handleOpenCreateProduct = () => {
    setProductFormMode('CREATE');
    setProductToEdit(null);
    setShowProductFormModal(true);
  };

  const handleOpenEditProduct = (prod: ProductItem) => {
    setProductFormMode('EDIT');
    setProductToEdit(prod);
    setShowProductFormModal(true);
  };

  return (
    <div className="flex-1 p-4 sm:p-6 overflow-y-auto custom-scrollbar bg-[#F8FAFC] text-slate-900 space-y-5">
      {/* Top Header & Navigation Container ("Terbungkus Rapi") */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-blue-700 uppercase tracking-wider mb-1">
              <Package className="w-4 h-4 text-blue-700" />
              <span>Sistem Informasi Inventori & Master • SAK EMKM Standar</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
              <span>Produk & Master Layanan Jasa</span>
              <span className="text-xs font-bold font-mono px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                Cabang 3 Magelang
              </span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Kelola katalog SKU produk, master kategori dinamis, tarif jasa servis bengkel, dan mutasi stok FIFO.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right hidden sm:block">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Valuasi Persediaan (HPP)</span>
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg inline-flex items-center gap-1 mt-0.5 font-mono">
                {ledgerValuation ? formatRupiah(ledgerValuation.fifo_value) : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* 4 Menu Utama Terkelompok (rapi, urut, tanpa overflow) */}
        {(() => {
          const isProductGroup =
            activeSubView === 'katalog' ||
            activeSubView === 'margin_merek' ||
            activeSubView === 'audit_harga' ||
            activeSubView === 'kategori';
          const isStockGroup =
            activeSubView === 'penerimaan' ||
            activeSubView === 'buku_fifo' ||
            activeSubView === 'stok_mutasi';

          return (
            <div className="space-y-2.5">
              <div
                role="tablist"
                aria-label="Menu utama inventori"
                className="flex flex-wrap items-center gap-1.5 p-1.5 bg-slate-100/90 rounded-xl border border-slate-200/80 text-xs font-bold"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isProductGroup}
                  onClick={() => {
                    if (!isProductGroup) setActiveSubView('katalog');
                  }}
                  className={`px-3.5 py-2 rounded-lg border transition-colors flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                    isProductGroup
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs font-extrabold'
                      : 'bg-white text-slate-700 border-slate-200/90 hover:text-slate-900 hover:border-slate-300 font-semibold'
                  }`}
                >
                  <Package className="w-4 h-4" />
                  <span>Produk &amp; Harga</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                      isProductGroup ? 'bg-white text-blue-700' : 'bg-blue-50 text-blue-700 border border-blue-200'
                    }`}
                  >
                    {products.length} SKU
                  </span>
                  {unreviewedPriceAuditCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold ${
                        isProductGroup ? 'bg-amber-300 text-slate-900' : 'bg-rose-600 text-white'
                      }`}
                      title="Ada notifikasi audit harga belum ditinjau"
                    >
                      {unreviewedPriceAuditCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={isStockGroup}
                  onClick={() => {
                    if (!isStockGroup) setActiveSubView(permissions.goodsReceipt ? 'penerimaan' : 'buku_fifo');
                  }}
                  className={`px-3.5 py-2 rounded-lg border transition-colors flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                    isStockGroup
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs font-extrabold'
                      : 'bg-white text-slate-700 border-slate-200/90 hover:text-slate-900 hover:border-slate-300 font-semibold'
                  }`}
                >
                  <Boxes className="w-4 h-4" />
                  <span>Stok &amp; Penerimaan</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubView === 'jasa'}
                  onClick={() => setActiveSubView('jasa')}
                  className={`px-3.5 py-2 rounded-lg border transition-colors flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                    activeSubView === 'jasa'
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs font-extrabold'
                      : 'bg-white text-slate-700 border-slate-200/90 hover:text-slate-900 hover:border-slate-300 font-semibold'
                  }`}
                >
                  <Wrench className="w-4 h-4" />
                  <span>Jasa &amp; Servis</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                      activeSubView === 'jasa' ? 'bg-white text-blue-700' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {currentServices.length}
                  </span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubView === 'supplier'}
                  onClick={() => setActiveSubView('supplier')}
                  className={`px-3.5 py-2 rounded-lg border transition-colors flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                    activeSubView === 'supplier'
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs font-extrabold'
                      : 'bg-white text-slate-700 border-slate-200/90 hover:text-slate-900 hover:border-slate-300 font-semibold'
                  }`}
                >
                  <Truck className="w-4 h-4" />
                  <span>Supplier</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                      activeSubView === 'supplier' ? 'bg-white text-blue-700' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {suppliers.length}
                  </span>
                </button>
              </div>

              {/* Sub-navigasi kontekstual: hanya muncul untuk fitur dalam grup aktif */}
              {isProductGroup && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveSubView('katalog')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'katalog'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <Package className="w-3.5 h-3.5" />
                    <span>Katalog Produk</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubView('margin_merek')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'margin_merek'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <Percent className="w-3.5 h-3.5" />
                    <span>Standar Margin Merek</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubView('audit_harga')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'audit_harga'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
                    <span>Audit Harga</span>
                    {unreviewedPriceAuditCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold bg-rose-600 text-white">
                        {unreviewedPriceAuditCount} Baru
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubView('kategori')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'kategori'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <Tag className="w-3.5 h-3.5" />
                    <span>Kategori Produk ({categories.length})</span>
                  </button>
                </div>
              )}

              {isStockGroup && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
                  {permissions.goodsReceipt && (
                    <button
                      type="button"
                      onClick={() => setActiveSubView('penerimaan')}
                      className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                        activeSubView === 'penerimaan'
                          ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                      }`}
                    >
                      <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Penerimaan Barang</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveSubView('buku_fifo')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'buku_fifo'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Buku Stok FIFO</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubView('stok_mutasi')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeSubView === 'stok_mutasi'
                        ? 'bg-blue-50 text-blue-700 border-blue-300 font-bold'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold'
                    }`}
                  >
                    <Boxes className="w-3.5 h-3.5" />
                    <span>Riwayat Mutasi &amp; Opname ({mutations.length})</span>
                  </button>
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* 3. Render Konten Sub-View Terpilih */}

      {/* SUB-VIEW: STANDAR MARGIN PENJUALAN PER MEREK */}
      {activeSubView === 'margin_merek' && (
        <div className="w-full space-y-4 animate-in fade-in duration-200">
          <BrandMarkupSettingsView
            canManage={permissions.manage}
            onProductsUpdated={() => {
              onRefreshProducts?.();
              onPriceAuditReviewed?.();
            }}
          />
        </div>
      )}

      {/* SUB-VIEW: AUDIT HARGA & NOTIFIKASI KASIR */}
      {activeSubView === 'audit_harga' && (
        <div className="w-full space-y-4 animate-in fade-in duration-200">
          <PriceAuditLogView
            canManageCatalog={permissions.manage}
            onCatalogPriceUpdated={() => {
              onRefreshProducts?.();
              onPriceAuditReviewed?.();
            }}
          />
        </div>
      )}

      {/* SUB-VIEW: BUKU STOK FIFO SPREADSHEET (PARITAS PROJECTOMAHBAN) */}
      {activeSubView === 'buku_fifo' && (
        <div className="w-full space-y-4 animate-in fade-in duration-200">
          <StockMonthlyLedgerView
            products={products}
            transactions={transactions}
            mutations={mutations}
            onServerChanged={onServerChanged}
          />
        </div>
      )}

      {/* SUB-VIEW 1: KATALOG PRODUK */}
      {activeSubView === 'katalog' && (
        <div className="w-full space-y-4 animate-in fade-in duration-200">
          {ledgerValuation && (
            <div
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 rounded-xl border text-xs ${
                Math.abs(ledgerValuation.difference) < 1
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-300 text-amber-900'
              }`}
            >
              <span>
                Nilai FIFO <strong>{formatRupiah(ledgerValuation.fifo_value)}</strong> · Saldo buku 1-104{' '}
                <strong>{formatRupiah(ledgerValuation.ledger_balance)}</strong> ·{' '}
                {Math.abs(ledgerValuation.difference) < 1
                  ? 'Selaras dengan buku besar'
                  : ledgerValuation.opening_posted
                    ? `Selisih ${formatRupiah(ledgerValuation.difference)}: telusuri lewat stock opname`
                    : `Selisih ${formatRupiah(ledgerValuation.difference)} belum dijurnal`}
              </span>
              {Math.abs(ledgerValuation.difference) >= 1 && !ledgerValuation.opening_posted && onPostOpeningBalance && (
                <button
                  type="button"
                  onClick={onPostOpeningBalance}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition-colors cursor-pointer"
                >
                  Bukukan Saldo Awal Persediaan
                </button>
              )}
            </div>
          )}

          {/* KPI Cards Ringkas */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
            <div className="bg-white border border-slate-200 p-3 sm:p-4 rounded-xl shadow-xs min-w-0">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                Total Unit Fisik
              </span>
              <span className="text-sm sm:text-lg lg:text-xl xl:text-2xl font-black text-slate-900 font-mono tabular-nums break-words block leading-snug">
                {valuation.totalPcs} <span className="text-xs text-slate-500 font-semibold font-sans">Unit</span>
              </span>
            </div>
            <div className="bg-white border border-slate-200 p-3 sm:p-4 rounded-xl shadow-xs min-w-0">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                Total Nilai HPP
              </span>
              <span className="text-sm sm:text-lg lg:text-xl xl:text-2xl font-black text-emerald-700 font-mono tabular-nums break-words block leading-snug">
                {ledgerValuation ? formatRupiah(ledgerValuation.fifo_value) : '—'}
              </span>
            </div>
            <div className="bg-white border border-slate-200 p-3 sm:p-4 rounded-xl shadow-xs min-w-0">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                Stok Kritis
              </span>
              <span className="text-sm sm:text-lg lg:text-xl xl:text-2xl font-black text-amber-700 font-mono tabular-nums break-words block leading-snug">
                {valuation.lowStockCount} <span className="text-xs text-slate-500 font-semibold font-sans">SKU</span>
              </span>
            </div>
            <div className="bg-white border border-slate-200 p-3 sm:p-4 rounded-xl shadow-xs min-w-0">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                Stok Habis
              </span>
              <span className="text-sm sm:text-lg lg:text-xl xl:text-2xl font-black text-rose-700 font-mono tabular-nums break-words block leading-snug">
                {valuation.outOfStockCount} <span className="text-xs text-slate-500 font-semibold font-sans">SKU</span>
              </span>
            </div>
          </div>

          {/* Main Unified Table Card ("Terbungkus Rapi") */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            {/* Table Top Controls & Action CTA */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                  <Package className="w-4 h-4 text-blue-700" />
                  <span>Daftar SKU & Katalog Master Produk</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Inventori persediaan ban, velg, suku cadang, dan harga jual retail Omah Ban.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ExportMenu
                  reportId="inventory_products"
                  data={filteredProducts}
                  ctx={{ periodLabel: `Kategori: ${selectedCategoryFilter}` }}
                />
                {permissions.stockOpname && (
                <button
                  type="button"
                  onClick={() => setShowReconciliationModal(true)}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                  title="Impor dan rekonsiliasi stok dari berkas Excel multi-sheet"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Import Excel Stok Ban</span>
                </button>
                )}
                {permissions.manage && (
                <button
                  type="button"
                  onClick={handleOpenCreateProduct}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Tambah Master Produk</span>
                </button>
                )}
              </div>
            </div>

            {/* Quick Availability Filter Pills (Tersedia vs Tidak Tersedia) */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setStockFilter('ALL')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'ALL'
                      ? 'bg-slate-900 text-white border-slate-900 shadow-2xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Semua ({stockStatusCounts.all})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('AVAILABLE')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'AVAILABLE'
                      ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs'
                      : 'bg-emerald-50/70 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  Produk Tersedia ({stockStatusCounts.available})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('UNAVAILABLE')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'UNAVAILABLE'
                      ? 'bg-rose-600 text-white border-rose-700 shadow-2xs'
                      : 'bg-rose-50/70 text-rose-800 border-rose-200 hover:bg-rose-100'
                  }`}
                >
                  Tidak Tersedia ({stockStatusCounts.unavailable})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('LOW')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'LOW'
                      ? 'bg-amber-600 text-white border-amber-700 shadow-2xs'
                      : 'bg-amber-50/70 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  Stok Menipis ({stockStatusCounts.low})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('OUT')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'OUT'
                      ? 'bg-rose-700 text-white border-rose-800 shadow-2xs'
                      : 'bg-white text-rose-700 border-slate-200 hover:bg-rose-50'
                  }`}
                >
                  Stok Habis ({stockStatusCounts.out})
                </button>
                <button
                  type="button"
                  onClick={() => setStockFilter('INACTIVE')}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                    stockFilter === 'INACTIVE'
                      ? 'bg-slate-700 text-white border-slate-800 shadow-2xs'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Nonaktif ({stockStatusCounts.inactive})
                </button>
              </div>

              {(searchQuery || selectedCategoryFilter !== 'ALL' || selectedBrand !== 'ALL' || selectedRing !== 'ALL' || stockFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategoryFilter('ALL');
                    setSelectedBrand('ALL');
                    setSelectedRing('ALL');
                    setStockFilter('ALL');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold rounded-lg border border-blue-200 transition-colors cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Filter</span>
                </button>
              )}
            </div>

            {/* Filter Bar Terpadu (Dinamis dari Master Kategori, Merek, Ring, Status) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
              {/* Search */}
              <div className="relative sm:col-span-2 lg:col-span-4">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Cari nama, kode SKU, merek, ukuran/ring (185/65/14), motif..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all"
                />
              </div>

              {/* Filter Kategori Dinamis */}
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter kategori produk"
                  value={selectedCategoryFilter}
                  onChange={(e) => setSelectedCategoryFilter(e.target.value)}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Semua Kategori</option>
                  {categories.map((c) => (
                    <option key={c.id || c.category_code} value={c.category_code}>
                      {c.category_name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Filter Merek */}
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter merek produk"
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Semua Merek ({uniqueBrands.length})</option>
                  {uniqueBrands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              {/* Filter Ring */}
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter ukuran ring"
                  value={selectedRing}
                  onChange={(e) => setSelectedRing(e.target.value)}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Semua Ring ({uniqueRings.length})</option>
                  {uniqueRings.map((r) => (
                    <option key={r} value={r}>
                      {formatRingLabel(r)}
                    </option>
                  ))}
                </select>
              </div>

              {/* Filter Status Ketersediaan & Stok */}
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter status ketersediaan dan stok"
                  value={stockFilter}
                  onChange={(e) => setStockFilter(e.target.value as any)}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Status: Semua</option>
                  <option value="AVAILABLE">Tersedia (Aktif &amp; Stok &gt; 0)</option>
                  <option value="UNAVAILABLE">Tidak Tersedia (Habis / Nonaktif)</option>
                  <option value="SAFE">Stok Aman (&ge; Batas Alert)</option>
                  <option value="LOW">Stok Menipis (&lt; Batas Alert)</option>
                  <option value="OUT">Stok Habis (0 Unit)</option>
                  <option value="ACTIVE">Produk Aktif Saja</option>
                  <option value="INACTIVE">Produk Nonaktif Saja</option>
                  <option value="NO_PRICE">Harga Jual Belum Diisi (Rp 0)</option>
                </select>
              </div>
            </div>

            {/* Tabel Katalog Produk */}
            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-semibold uppercase text-[11px] tracking-wider">
                    <th className="py-3 px-4 w-10 text-center">#</th>
                    <th className="py-3 px-4">Nama Produk & Spesifikasi</th>
                    <th className="py-3 px-4">Kategori & Brand</th>
                    <th className="py-3 px-4 text-center">Stok Fisik</th>
                    <th className="py-3 px-4 text-right">Harga HPP</th>
                    <th className="py-3 px-4 text-right">Harga Jual Retail</th>
                    <th className="py-3 px-4 text-center">Status</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredProducts.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-500">
                        <div className="max-w-sm mx-auto space-y-3 py-4 text-center">
                          <Package className="w-10 h-10 text-slate-300 mx-auto" />
                          <p className="font-semibold text-slate-700">Tidak ada produk ditemukan</p>
                          <p className="text-xs text-slate-400">
                            {searchQuery || selectedCategoryFilter !== 'ALL' || selectedBrand !== 'ALL' || selectedRing !== 'ALL' || stockFilter !== 'ALL'
                              ? 'Filter atau kata kunci pencarian aktif tidak cocok dengan produk manapun.'
                              : 'Klik tombol "+ Tambah Master Produk" untuk membuat SKU baru.'}
                          </p>
                          {(searchQuery || selectedCategoryFilter !== 'ALL' || selectedBrand !== 'ALL' || selectedRing !== 'ALL' || stockFilter !== 'ALL') && (
                            <button
                              type="button"
                              onClick={() => {
                                setSearchQuery('');
                                setSelectedCategoryFilter('ALL');
                                setSelectedBrand('ALL');
                                setSelectedRing('ALL');
                                setStockFilter('ALL');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold rounded-lg border border-blue-200 transition-colors cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reset Semua Filter & Pencarian
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    paginatedProducts.map((p, idx) => {
                      const stock = p.stock || p.product_quantity || 0;
                      const minAlert = p.product_stock_alert ?? p.min_stock ?? 5;
                      const isLow = stock > 0 && stock < minAlert;
                      const isOut = stock <= 0;
                      const itemIndex = (catalogPage - 1) * catalogPageSize + idx + 1;

                      const categoryObj = categories.find(
                        (c) => c.category_code.toUpperCase() === (p.category || '').toUpperCase()
                      );

                      return (
                        <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4 text-center text-slate-400 font-mono text-xs">{itemIndex}</td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{p.product_name || p.name}</div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                              <span className="font-mono text-slate-600 bg-slate-100 px-1.5 py-0.2 rounded border border-slate-200">
                                {p.product_code}
                              </span>
                              {p.ring && <span>• {p.ring}</span>}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-800">{p.brand}</div>
                            <span className="inline-block mt-0.5 px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
                              {categoryObj ? categoryObj.category_name : p.category}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${
                                isOut
                                  ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                  : isLow
                                  ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                  : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              }`}
                            >
                              {stock} Unit
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-slate-600">
                            {formatRupiah(p.product_cost || p.cost_price || 0)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                            {formatRupiah(p.product_price || p.price || 0)}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                p.is_active !== false
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                              }`}
                            >
                              {p.is_active !== false ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                onClick={() => setSelectedTireForCard(p)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition-colors cursor-pointer"
                                title="Lihat Kartu Stok"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                              {permissions.goodsReceipt && (
                              <button
                                onClick={() => handleOpenRestock(p)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                                title="Penerimaan Barang (Restock)"
                              >
                                <ArrowDownLeft className="w-4 h-4" />
                              </button>
                              )}
                              {permissions.manage && (
                              <button
                                onClick={() => handleOpenEditProduct(p)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer"
                                title="Edit Produk"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              )}
                              {permissions.manage && onUpdateProduct && (
                                <button
                                  type="button"
                                  onClick={() => onUpdateProduct(p.id, { is_active: p.is_active === false })}
                                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                                    p.is_active === false
                                      ? 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                                      : 'text-slate-500 hover:text-amber-700 hover:bg-amber-50'
                                  }`}
                                  title={p.is_active === false ? 'Aktifkan Produk' : 'Nonaktifkan Produk'}
                                  aria-label={
                                    p.is_active === false
                                      ? `Aktifkan produk ${p.product_name || p.name}`
                                      : `Nonaktifkan produk ${p.product_name || p.name}`
                                  }
                                >
                                  <Power className="w-4 h-4" />
                                </button>
                              )}
                              {permissions.manage && onDeleteOrDeactivateProduct && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteOrDeactivateProduct(p.id)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                                  title="Hapus Produk"
                                  aria-label={`Hapus produk ${p.product_name || p.name}`}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

            {/* Footer Summary Strip & Pagination Controls */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs text-slate-500">
              <div className="flex items-center gap-3">
                <span>
                  Menampilkan{' '}
                  <span className="font-bold text-slate-700">
                    {filteredProducts.length > 0 ? (catalogPage - 1) * catalogPageSize + 1 : 0} -{' '}
                    {Math.min(catalogPage * catalogPageSize, filteredProducts.length)}
                  </span>{' '}
                  dari <span className="font-bold text-slate-700">{filteredProducts.length}</span> produk SKU (Total {products.length})
                </span>
                <div className="flex items-center gap-1.5 border-l border-slate-200 pl-3">
                  <span className="text-[11px] text-slate-400">Baris:</span>
                  <select
                    value={catalogPageSize}
                    onChange={(e) => {
                      setCatalogPageSize(Number(e.target.value));
                      setCatalogPage(1);
                    }}
                    className="py-1 px-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-hidden"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </div>
              </div>

              {totalCatalogPages > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCatalogPage((prev) => Math.max(prev - 1, 1))}
                    disabled={catalogPage <= 1}
                    className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    title="Halaman Sebelumnya"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>

                  {Array.from({ length: totalCatalogPages }, (_, i) => i + 1).map((pageNum) => {
                    if (
                      pageNum === 1 ||
                      pageNum === totalCatalogPages ||
                      (pageNum >= catalogPage - 1 && pageNum <= catalogPage + 1)
                    ) {
                      return (
                        <button
                          key={pageNum}
                          type="button"
                          onClick={() => setCatalogPage(pageNum)}
                          className={`w-7 h-7 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                            catalogPage === pageNum
                              ? 'bg-blue-600 text-white shadow-2xs'
                              : 'border border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {pageNum}
                        </button>
                      );
                    }
                    if (pageNum === catalogPage - 2 || pageNum === catalogPage + 2) {
                      return (
                        <span key={pageNum} className="text-slate-400 px-0.5">
                          ...
                        </span>
                      );
                    }
                    return null;
                  })}

                  <button
                    type="button"
                    onClick={() => setCatalogPage((prev) => Math.min(prev + 1, totalCatalogPages))}
                    disabled={catalogPage >= totalCatalogPages}
                    className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    title="Halaman Selanjutnya"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 1B: PENERIMAAN BARANG MULTI-ITEM (GAYA CABANG 2) */}
      {activeSubView === 'penerimaan' && permissions.goodsReceipt && (
        <GoodsReceiptWorkspace
          products={products}
          suppliers={suppliers}
          categories={categories}
          defaultPpnPercent={defaultPpnPercent}
          initialProductToAdd={pendingRestockProduct}
          onConsumeInitialProduct={() => setPendingRestockProduct(null)}
          onBackToList={() => setActiveSubView('stok_mutasi')}
          onSubmitBatchReceipt={async (input) => {
            if (onGoodsReceiptBatch) {
              return onGoodsReceiptBatch(input);
            }
            if (onGoodsReceipt && input.items.length === 1) {
              const first = input.items[0];
              return onGoodsReceipt({
                product_id: first.product_id,
                incoming_qty: first.incoming_qty,
                unit_cost: first.unit_cost,
                invoice_total: input.invoice_total,
                dpp_amount: input.dpp_amount,
                ppn_amount: input.ppn_amount,
                selling_price: first.selling_price,
                price_change_reason: first.price_change_reason,
                supplier_name: input.supplier_name,
                supplier_invoice: input.supplier_invoice,
                receipt_date: input.receipt_date,
                payment_terms: input.payment_terms,
                due_date: input.due_date,
                notes: input.notes,
                operator: input.operator,
              });
            }
            return false;
          }}
        />
      )}

      {/* SUB-VIEW 2: KATEGORI PRODUK (CRUD LENGKAP) */}
      {activeSubView === 'kategori' && (
        <CategoryManagementView
          categories={categories}
          products={products}
          onSaveCategory={handleSaveCategory}
          onDeleteCategory={handleDeleteCategory}
          onToggleCategoryStatus={handleToggleCategoryStatus}
          readOnly={!permissions.manage}
        />
      )}

      {/* SUB-VIEW 3: MASTER JASA & SERVIS (CRUD LENGKAP) */}
      {activeSubView === 'jasa' && (
        <ServiceManagementView
          services={currentServices}
          serviceCategories={serviceCategories}
          onSaveService={(serviceData, id) => {
            onSaveService?.(serviceData, id);
          }}
          onToggleService={(id) => {
            onToggleService?.(id);
          }}
          onDeleteServicePermanent={handleDeleteServicePermanent}
          onSaveServiceCategory={handleSaveServiceCategory}
          onDeleteServiceCategory={handleDeleteServiceCategory}
          readOnly={!permissions.manage}
        />
      )}

      {/* SUB-VIEW 4: PENERIMAAN & STOK OPNAME */}
      {activeSubView === 'stok_mutasi' && (
        <StockOpnameReceiptView
          mutations={mutations}
          products={products}
          onOpenRestock={permissions.goodsReceipt ? () => handleOpenRestock() : undefined}
          onOpenOpname={permissions.stockOpname ? () => setShowOpnameModal(true) : undefined}
          onOpenPurchaseReturn={onPurchaseReturn && onCancelReceipt ? () => setShowPurchaseReturnModal(true) : undefined}
        />
      )}

      {/* SUB-VIEW 5: DISTRIBUTOR & SUPPLIER */}
      {activeSubView === 'supplier' && (
        <div className="w-full space-y-4 animate-in fade-in duration-200">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            {/* Table Top Controls & Action CTA */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-blue-700" />
                  <span>Distributor & Rekanan Pemasok Resmi</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Data rekanan pabrikan dan distributor ban, velg, serta suku cadang toko.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ExportMenu reportId="inventory_suppliers" data={filteredSuppliers} ctx={{ periodLabel: 'Filter Rekanan' }} />
                {permissions.manage && (
                <button
                  type="button"
                  onClick={() => {
                    setSupplierFormMode('CREATE');
                    setSupplierToEdit(null);
                    setShowSupplierModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Tambah Supplier</span>
                </button>
                )}
              </div>
            </div>

            {/* Supplier Filter Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
              <div className="relative sm:col-span-2 lg:col-span-5">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Cari kode, nama supplier, PIC, telepon, alamat..."
                  value={supplierSearch}
                  onChange={(e) => setSupplierSearch(e.target.value)}
                  className="w-full pl-9 pr-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all"
                />
              </div>
              <div className="lg:col-span-3">
                <select
                  aria-label="Filter status supplier"
                  value={supplierStatusFilter}
                  onChange={(e) => setSupplierStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Status: Semua ({suppliers.length})</option>
                  <option value="ACTIVE">Aktif ({suppliers.filter((s) => s.is_active !== false).length})</option>
                  <option value="INACTIVE">Nonaktif ({suppliers.filter((s) => s.is_active === false).length})</option>
                </select>
              </div>
              <div className="lg:col-span-3">
                <select
                  aria-label="Filter termin hutang supplier"
                  value={supplierTermFilter}
                  onChange={(e) => setSupplierTermFilter(e.target.value as 'ALL' | 'CASH' | 'TEMPO')}
                  className="w-full py-2 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">Termin: Semua</option>
                  <option value="CASH">Tunai (0 Hari)</option>
                  <option value="TEMPO">Tempo (&gt; 0 Hari)</option>
                </select>
              </div>
              <div className="lg:col-span-1 flex items-center justify-end">
                {(supplierSearch || supplierStatusFilter !== 'ALL' || supplierTermFilter !== 'ALL') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSupplierSearch('');
                      setSupplierStatusFilter('ALL');
                      setSupplierTermFilter('ALL');
                    }}
                    className="w-full py-2 px-2.5 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                    title="Reset Filter Supplier"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="lg:hidden">Reset</span>
                  </button>
                )}
              </div>
            </div>

            {/* Supplier Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead>
                    <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-semibold uppercase text-[11px] tracking-wider">
                      <th className="py-3 px-4 w-12 text-center">#</th>
                      <th className="py-3 px-4">Kode Supplier</th>
                      <th className="py-3 px-4">Nama Perusahaan / Distributor</th>
                      <th className="py-3 px-4">Kontak & Telepon</th>
                      <th className="py-3 px-4">Alamat Gudang / Kantor</th>
                      <th className="py-3 px-4 text-center">Termin Hutang (TOP)</th>
                      <th className="py-3 px-4 text-center">Status</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSuppliers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-12 text-center text-slate-500">
                          <div className="max-w-sm mx-auto space-y-2">
                            <Truck className="w-10 h-10 text-slate-300 mx-auto" />
                            <p className="font-semibold text-slate-700">
                              {suppliers.length === 0 ? 'Belum ada rekanan distributor' : 'Tidak ada supplier yang cocok'}
                            </p>
                            <p className="text-xs text-slate-400">
                              {suppliers.length === 0
                                ? 'Klik tombol "+ Tambah Supplier" untuk menambahkan mitra pemasok.'
                                : 'Sesuaikan kata kunci pencarian atau reset filter aktif.'}
                            </p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      supplierPagination.pageItems.map((sup, idx) => (
                        <tr key={sup.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4 text-center text-slate-400 font-mono text-xs">
                            {(supplierPagination.page - 1) * supplierPagination.pageSize + idx + 1}
                          </td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono font-bold text-xs">
                              {sup.supplier_code}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{sup.supplier_name}</div>
                            {sup.contact_person && (
                              <div className="text-xs text-slate-500">PIC: {sup.contact_person}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-600">
                            <div>{sup.phone}</div>
                            {sup.email && <div className="text-xs text-slate-400">{sup.email}</div>}
                          </td>
                          <td className="py-3 px-4 text-slate-500 max-w-xs truncate">{sup.address}</td>
                          <td className="py-3 px-4 text-center font-semibold text-slate-800">
                            {sup.payment_terms_days} Hari
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                sup.is_active !== false
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                              }`}
                            >
                              {sup.is_active !== false ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1">
                              {permissions.manage && (
                              <button
                                onClick={() => {
                                  setSupplierFormMode('EDIT');
                                  setSupplierToEdit(sup);
                                  setShowSupplierModal(true);
                                }}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition-colors cursor-pointer"
                                title="Edit Supplier"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              )}
                              {permissions.manage && onToggleSupplier && (
                                <button
                                  onClick={() => onToggleSupplier(sup.id)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                                  title="Ubah Status Supplier"
                                >
                                  <Power className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pagination Footer */}
            <TablePagination
              page={supplierPagination.page}
              pageSize={supplierPagination.pageSize}
              totalItems={filteredSuppliers.length}
              unfilteredTotal={suppliers.length}
              itemLabel="rekanan pemasok"
              onPageChange={supplierPagination.setPage}
              onPageSizeChange={supplierPagination.setPageSize}
            />
          </div>
        </div>
      )}

      {/* Modals & Drawers Shared */}
      {selectedTireForCard && (
        <StockCardDrawer
          product={selectedTireForCard}
          mutations={mutations}
          onClose={() => setSelectedTireForCard(null)}
          onOpenRestock={() => {
            const t = selectedTireForCard;
            setSelectedTireForCard(null);
            handleOpenRestock(t);
          }}
        />
      )}

      <ProductFormModal
        isOpen={showProductFormModal}
        mode={productFormMode}
        productToEdit={productToEdit}
        categories={categories}
        existingProducts={products}
        existingMutations={mutations}
        onClose={() => setShowProductFormModal(false)}
        onSaveCreate={async (input) => {
          if (await onCreateProduct?.(input)) setShowProductFormModal(false);
        }}
        onSaveEdit={async (id, updates) => {
          if (await onUpdateProduct?.(id, updates)) setShowProductFormModal(false);
        }}
      />

      {onPurchaseReturn && onCancelReceipt && (
        <PurchaseReturnModal
          isOpen={showPurchaseReturnModal}
          onClose={() => setShowPurchaseReturnModal(false)}
          onReturn={onPurchaseReturn}
          onCancelReceipt={onCancelReceipt}
        />
      )}

      <StockOpnameModal
        isOpen={showOpnameModal}
        products={products}
        existingMutations={mutations}
        onClose={() => setShowOpnameModal(false)}
        onSaveOpname={onStockOpname}
      />

      <SupplierFormModal
        isOpen={showSupplierModal}
        mode={supplierFormMode}
        supplierToEdit={supplierToEdit}
        existingSuppliers={suppliers}
        onClose={() => setShowSupplierModal(false)}
        onSave={async (data, id) => {
          if (await onSaveSupplier?.(data, id)) setShowSupplierModal(false);
        }}
      />

      <StockReconciliationModal
        isOpen={showReconciliationModal}
        onClose={() => setShowReconciliationModal(false)}
        onSuccessCommit={() => {
          onServerChanged?.(null);
          onRefreshProducts?.();
          toast.success('Rekonsiliasi Selesai', 'Stok produk ban dan kartu mutasi berhasil disinkronkan ke database!');
        }}
      />
    </div>
  );
};
