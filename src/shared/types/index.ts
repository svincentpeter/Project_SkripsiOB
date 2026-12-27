export type ItemCategory = 'BAN_BARU' | 'VELG' | 'BAN_DALAM' | 'OLI_PELUMAS' | string;
export type TireBrand = 'Bridgestone' | 'Accelera' | 'Dunlop' | 'Forceum' | 'Hankook' | 'GTRadial' | 'HSR' | 'Enkei' | 'Rays' | 'Swallow' | 'Kingland' | string;
export type TireRing = 'R13' | 'R14' | 'R15' | 'R16' | 'R17' | 'R18' | 'R19' | 'R20+' | string;

export interface ProductCategory {
  id: string;
  category_code: string;
  category_name: string;
  description?: string;
  is_active: boolean;
  product_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface ServiceCategoryItem {
  id: string;
  code: string;
  name: string;
  description?: string;
  is_active: boolean;
  service_count?: number;
}

export type ServiceCategory = 'SPOORING' | 'BALANCING' | 'BONGKAR_PASANG' | 'PERBAIKAN_BAN' | 'NITROGEN' | 'JASA_MANUAL' | string;

export interface ProductBatch {
  id: string;
  product_id: string;
  batch_code: string;
  source_name: string;
  batch_cost: number;
  initial_qty: number;
  remaining_qty: number;
  purchase_date: string;
}

export interface ProductItem {
  id: string;
  category: ItemCategory;
  category_id?: number;
  brand_id?: number;
  brand: string;
  product_name: string;
  name: string;
  product_code: string;
  barcode: string;
  
  product_size?: string;
  size_width?: number;
  size_ratio?: string;
  ring?: string;
  motif?: string;
  pattern?: string;
  product_year?: number | string;
  condition_code: 'BARU';
  
  pcd?: string;
  rim_width?: number;
  offset_et?: number;
  color_finish?: string;
  
  valve_type?: string;
  
  product_quantity: number;
  stock: number;
  product_stock_alert: number;
  min_stock: number;
  product_cost: number;
  cost_price: number;
  cost?: number;
  product_price: number;
  price?: number;
  size?: string;
  is_active?: boolean;
  is_old_stock?: boolean;
  reference_price?: number;
  /** HPP patokan tertinggi antara product_cost dan seluruh batch FIFO aktif. */
  reference_hpp?: number;
  /** Standar harga jual minimal wajib (+15% dari reference_hpp). */
  min_selling_price?: number;
  stok_awal?: number;
  image_placeholder_color?: string;
  batches?: ProductBatch[];
}

export type TireProduct = ProductItem;

export interface ServiceMasterItem {
  id: string;
  service_code: string;
  service_name: string;
  category: ServiceCategory;
  standard_price: number;
  cost_price: number;
  description?: string;
  is_active: boolean;
}

export interface SupplierItem {
  id: string;
  supplier_code: string;
  supplier_name: string;
  phone: string;
  email?: string;
  address: string;
  contact_person: string;
  payment_terms_days: number;
  is_active: boolean;
}

export interface CartItem {
  item_type?: 'PRODUCT' | 'SERVICE';
  product: ProductItem;
  service?: ServiceMasterItem;
  qty: number;
  discount_per_item: number;
  custom_price?: number;
  custom_hpp?: number;
  custom_name_override?: string;
  note?: string;
  override_reason?: string;
  adjusted_by?: string;
  is_manual?: boolean;
}

export interface ParkedTransaction {
  id: string;
  reference: string;
  customer_name: string;
  vehicle_plate: string;
  vehicle_model: string;
  items: CartItem[];
  subtotal: number;
  total_discount: number;
  grand_total: number;
  notes?: string;
  created_at: string;
}

export interface PaymentProviderSetting {
  id: string | number;
  method_type: 'bank' | 'qris';
  provider_name: string;
  provider_code?: string;
  fee_percentage?: number;
  fee_threshold_amount?: number;
  is_active: boolean;
}

/** Metode pembayaran nota POS (Reguler, Split, BON Piutang, dan DP Uang Muka). */
export type PaymentMethod =
  | 'TUNAI'
  | 'TRANSFER'
  | 'TRANSFER_BCA'
  | 'QRIS'
  | 'SPLIT'
  | 'HUTANG_BON'
  | 'DP_TUNAI'
  | 'DP_TRANSFER'
  | 'DP_TRANSFER_BCA'
  | 'DP_QRIS'
  | 'DP_SPLIT';

export type TransactionTag = 'regular' | 'bon' | 'dp';

export interface SplitPaymentLine {
  id: string;
  method: PaymentMethod;
  amount: number;
  provider_name?: string;
  provider_id?: number; // id payment_provider_settings di server (fee dihitung server)
  fee_percentage?: number;
  fee_amount?: number;
  net_received?: number;
  note?: string;
}

export interface PosTransaction {
  id: string;
  reference: string; // "OB3-INV-202609-0142"
  invoice_number: string; // Alias kompatibilitas
  date: string;
  timestamp: string;
  cashier_name: string;
  customer_name: string;
  vehicle_plate: string; // Plat nomor
  vehicle_model?: string; // Jenis/tipe kendaraan
  items: CartItem[];
  subtotal: number;
  gross_sales_amount: number;
  total_discount: number;
  discount_amount: number;
  grand_total: number;
  total_amount: number;
  total_cost_hpp: number; // Total HPP FIFO
  total_hpp: number;
  gross_profit: number; // Omzet - HPP
  total_profit: number;
  payment_method: PaymentMethod;
  split_payments?: SplitPaymentLine[];
  amount_paid: number;
  paid_amount: number;
  change_amount: number;
  payment_reference?: string;
  payment_provider?: string;
  fee_percentage?: number;
  fee_amount?: number;
  net_received?: number;
  notes?: string;
  status: 'LUNAS' | 'BELUM_LUNAS' | 'DP' | 'VOID' | 'Completed';
  transaction_tag?: TransactionTag;
  dp_applied?: number;
  due_date?: string;
  remaining_amount?: number;
  stock_deducted: boolean;
  is_voided?: boolean;
  void_reason?: string;
  voided_at?: string;
  voided_by?: string;
  customer_phone?: string;
  mechanic_name?: string;
  /** Total refund retur penjualan (tunai dari laci). */
  returned_amount?: number;
  /** Daftar dokumen retur penjualan (jika ada). */
  returns?: unknown[];
  /** Baris nota dengan id baris server, untuk retur sebagian. */
  return_lines?: SaleReturnLine[];
}

export interface SaleReturnLine {
  sale_detail_id: number;
  name: string;
  item_type: 'PRODUCT' | 'SERVICE';
  quantity: number;
  returned_qty: number;
}

export interface StockMutation {
  id: string;
  tire_id: string;
  product_id?: string;
  tire_name: string;
  product_name?: string;
  tire_size: string;
  date: string;
  ref_doc: string; // "OB3-INV-0142" / "PO-SUP-889"
  type: 'MASUK' | 'KELUAR' | 'PENYESUAIAN';
  /** Mutasi hasil stock opname / rekonsiliasi stok (arahnya tetap di `type`). */
  is_opname?: boolean;
  qty: number;
  balance: number;
  notes: string;
  description?: string;
  operator: string;
}

export interface StockOpnameItem {
  tire_id: string;
  tire_name: string;
  product_size: string;
  system_stock: number;
  physical_stock: number;
  difference: number;
  cost_price: number;
  total_difference_val: number;
}

export type ExpenseCategory = 
  | 'Listrik & Air (PLN/PDAM)'
  | 'Gaji & Uang Makan Montir'
  | 'Sewa Lahan & Bangunan'
  | 'Transport & Pengiriman Ban'
  | 'ATK & Keperluan Bengkel'
  | 'Pemeliharaan Mesin Spooring & Balancing'
  | 'Konsumsi & Lembur Karyawan'
  | 'Pajak & Retribusi Daerah';

export type CashSource = 'Kas Tunai Laci Kasir' | 'Rekening Bank BCA (Cabang 3)';

export type ExpenseStatus = 'ACTIVE' | 'VOID';

export interface ExpenseRecord {
  id: string;
  reference: string;
  expense_number: string; // e.g. "BKK-202609-0001"
  bkk_number?: string;
  date: string;
  category: ExpenseCategory;
  category_id?: number;
  category_code?: string; // e.g. "6-102"
  amount: number;
  cash_source: CashSource;
  payment_method?: string;
  bank_name?: string;
  paid_to: string;
  description: string;
  receipt_image?: string; // compressed base64 (< 150KB)
  attachment_path?: string;
  approved_by: string;
  journal_id?: string;
  status?: ExpenseStatus; // 'ACTIVE' | 'VOID', defaults to 'ACTIVE'
  void_reason?: string;
  voided_at?: string;
  voided_by?: string;
  reversal_journal_id?: string;
  created_at: string;
}

export interface ExpenseCategoryMapping {
  category: ExpenseCategory;
  account_code: string;
  account_name: string;
  description: string;
  budget_monthly_limit?: number;
  default_cash_source?: CashSource;
}

export interface JournalLine {
  account_code: string;
  account_name: string;
  debit: number;
  credit: number;
  note?: string;
}

export interface JournalEntry {
  id: string;
  journal_number: string; // "JU-202609-0001"
  reference_number: string;
  date: string;
  ref_doc: string;
  description: string;
  lines: JournalLine[];
  status: 'POSTED' | 'VOID';
  total_debit?: number;
  total_credit?: number;
  reference_type?: string;
  /** true hanya untuk jurnal penyesuaian manual yang belum dibalik. */
  can_reverse?: boolean;
  reversed_by?: string | null;
  reversal_of?: string | null;
  created_by_name?: string | null;
}

export type ActiveScreen = 
  | 'pos'
  | 'receipt'
  | 'dashboard'
  | 'inventory'
  | 'expenses'
  | 'ledger'
  | 'financials'
  | 'settings'
  | 'daily_reports'
  | 'owner_approvals';

export interface StoreSettings {
  store_name: string;
  branch_name: string;
  tagline: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  city: string;
  
  invoice_header: string;
  invoice_footer_title: string;
  invoice_footer_notes: string;
  invoice_warranty_text: string;
  show_barcode_on_receipt: boolean;
  show_cashier_name: boolean;
  show_vehicle_info: boolean;
  paper_width_mm: number;
  
  bank_name: string;
  bank_account_number: string;
  bank_account_holder: string;
  qris_merchant_name: string;
  qris_nmid: string;
  
  default_payment_terms_days: number;

  // SAK EMKM Accounting Preferences
  coa_cash_account?: string;
  coa_bank_account?: string;
  coa_inventory_account?: string;
  coa_payable_account?: string;
  coa_equity_account?: string;
  coa_sales_account?: string;
  coa_cogs_account?: string;
  initial_cash_drawer?: number;
  initial_bank_balance?: number;
  /** Plafon aman kas tunai di laci (Rp). Jika saldo 1-101 melebihi batas ini, muncul pengingat setor ke bank (0 = nonaktif). */
  cash_drawer_limit?: number;
  /** Tarif default PPN pembelian/restok dari supplier (%), mis. 11 atau 12 (tetap bisa diubah manual per faktur). */
  default_purchase_ppn_percent?: number;
  active_fiscal_month?: string;
  active_fiscal_year?: number;
}

export interface CreateProductInput {
  category: ItemCategory;
  brand: string;
  product_name: string;
  product_code?: string;
  barcode?: string;
  
  size_width?: number;
  size_ratio?: string;
  ring?: string;
  motif?: string;
  product_year?: number | string;
  
  pcd?: string;
  rim_width?: number;
  offset_et?: number;
  color_finish?: string;
  
  valve_type?: string;
  
  product_cost: number;
  product_price: number;
  price_change_reason?: string;
  product_stock_alert: number;
  initial_stock?: number;
  supplier_name?: string;
}

export interface UpdateProductInput {
  category?: ItemCategory;
  brand?: string;
  product_name?: string;
  product_code?: string;
  barcode?: string;
  
  size_width?: number;
  size_ratio?: string;
  ring?: string;
  motif?: string;
  product_year?: number | string;
  
  pcd?: string;
  rim_width?: number;
  offset_et?: number;
  color_finish?: string;
  
  valve_type?: string;
  
  product_cost?: number;
  product_price?: number;
  price_change_reason?: string;
  product_stock_alert?: number;
  is_active?: boolean;
}

export type PaymentTerms = 'TUNAI_KAS' | 'TUNAI_BANK' | 'TEMPO_HUTANG';

export interface GoodsReceiptLineInput {
  product_id: string;
  incoming_qty: number;
  unit_cost: number;
  line_total?: number;
  selling_price?: number;
  price_change_reason?: string;
}

export interface GoodsReceiptInput {
  product_id: string;
  incoming_qty: number;
  unit_cost: number;
  /** Total faktur supplier (termasuk PPN bila ada); server membukukan hutang/kas dan persediaan persis sebesar ini. */
  invoice_total?: number;
  dpp_amount?: number;
  ppn_amount?: number;
  /** Harga jual katalog baru (opsional saat restock jika HPP batch baru naik atau harga lama Rp 0). */
  selling_price?: number;
  price_change_reason?: string;
  supplier_name: string;
  supplier_invoice?: string;
  receipt_date?: string;
  payment_terms?: PaymentTerms;
  due_date?: string;
  notes?: string;
  operator?: string;
}

export interface GoodsReceiptBatchInput {
  items: GoodsReceiptLineInput[];
  invoice_total?: number;
  dpp_amount?: number;
  ppn_amount?: number;
  supplier_id?: string;
  supplier_name: string;
  supplier_invoice?: string;
  receipt_date?: string;
  payment_terms?: PaymentTerms;
  due_date?: string;
  notes?: string;
  operator?: string;
}

export interface PayableInvoice {
  id: string;
  invoice_number: string; // e.g. "INV-BS-202608-01"
  supplier_name: string; // e.g. "PT Bridgestone Tire Indonesia"
  date: string;
  due_date: string;
  total_amount: number;
  paid_amount: number;
  /** Retur pembelian yang mengurangi hutang (sisa = total − dibayar − retur). */
  returned_amount?: number;
  remaining_amount: number;
  status: 'BELUM_LUNAS' | 'SEBAGIAN' | 'LUNAS';
  notes?: string;
  ref_doc?: string;
}

export interface DebtPaymentInput {
  payable_invoice_id: string;
  payment_date: string;
  amount: number;
  source_account_code: '1-101' | '1-102' | '3-101';
  notes?: string;
  operator?: string;
}

export interface ChartOfAccount {
  id?: number;
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normal_balance: 'DEBIT' | 'CREDIT';
  category_name?: string;
  /** Dari server; akun nonaktif ditolak saat pembukuan. */
  is_active?: boolean;
  /** Jumlah baris jurnal yang sudah memakai akun ini. */
  journal_items_count?: number;
  /** Akun inti sistem yang dipakai otomatis oleh POS/FIFO/Tutup Buku. */
  is_system?: boolean;
}

export interface BrandPricingItem {
  id: number;
  name: string;
  is_partner: boolean;
  min_markup_percent: number;
  default_markup_percent: number;
  product_count: number;
  active_product_count: number;
  zero_price_count: number;
  avg_current_markup_percent: number | null;
}

export interface LedgerTransaction {
  id: string;
  journal_id: string;
  journal_number: string;
  date: string;
  ref_doc: string;
  description: string;
  debit: number;
  credit: number;
  running_balance: number;
  note?: string;
}

export interface LedgerOpeningEntry {
  id: string;
  journal_number: string;
  date: string;
  reference_type: string;
  ref_doc: string;
  description: string;
  note?: string;
  debit: number;
  credit: number;
  signed_amount: number;
}

export interface LedgerAccountSummary {
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normal_balance: 'DEBIT' | 'CREDIT';
  prior_balance?: number;
  initial_balance: number;
  opening_entries?: LedgerOpeningEntry[];
  total_debit: number;
  total_credit: number;
  ending_balance: number;
  transactions: LedgerTransaction[];
}

export interface TrialBalanceRow {
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normal_balance?: 'DEBIT' | 'CREDIT';
  opening_debit?: number;
  opening_credit?: number;
  mutation_debit?: number;
  mutation_credit?: number;
  unadjusted_debit?: number;
  unadjusted_credit?: number;
  adjustment_debit?: number;
  adjustment_credit?: number;
  debit_balance: number;
  credit_balance: number;
}

export interface TrialBalanceResult {
  start_date?: string | null;
  end_date?: string;
  rows: TrialBalanceRow[];
  total_opening_debit?: number;
  total_opening_credit?: number;
  total_mutation_debit?: number;
  total_mutation_credit?: number;
  total_unadjusted_debit?: number;
  total_unadjusted_credit?: number;
  total_adjustment_debit?: number;
  total_adjustment_credit?: number;
  has_adjustments?: boolean;
  total_debit: number;
  total_credit: number;
  is_balanced: boolean;
  difference: number;
}

export type UserRole = 'OWNER' | 'KASIR' | 'GUDANG';

export type PermissionKey = 
  | 'dashboard'
  | 'pos'
  | 'receipt'
  | 'sale_void'
  | 'inventory_view'
  | 'inventory_manage'
  | 'goods_receipt'
  | 'stock_opname'
  | 'expenses'
  | 'accounts_payable'
  | 'accounts_receivable'
  | 'accounting_hub'
  | 'financial_reports'
  | 'fixed_assets'
  | 'bank_reconciliation'
  | 'role_settings'
  | 'cash_session'
  | 'cash_session_approve'
  | 'cash_movement'
  | 'sales_return'
  | 'purchase_return'
  | 'daily_reports';

export interface UserSession {
  id: string | number;
  username?: string;
  name: string;
  email: string;
  role: UserRole;
  avatar_url?: string;
  branch_name: string;
  phone?: string;
  is_active?: boolean;
  /** Izin efektif pengguna, dihitung server. */
  permissions?: Record<PermissionKey, boolean>;
}

export type RolePermissionsConfig = {
  KASIR: Record<PermissionKey, boolean>;
  GUDANG: Record<PermissionKey, boolean>;
};

// ==============================================================================
// Laporan akuntansi yang dihitung server (Tahap 4)
// ==============================================================================
export interface StatementLine {
  code: string | null;
  name: string;
  amount: number;
}

export interface StatementSection {
  lines: StatementLine[];
  total: number;
}

export interface IncomeStatement {
  revenue: StatementSection;
  contra_revenue: StatementSection;
  net_revenue: number;
  cost_of_sales: StatementSection;
  gross_profit: number;
  operating_expenses: StatementSection;
  /** Pendapatan di luar usaha (4-3xxx, mis. bunga bank), sesudah beban operasional. */
  other_income: StatementSection;
  net_income: number;
}

export interface BalanceSheet {
  as_of: string;
  current_assets: StatementSection;
  fixed_assets: StatementSection;
  total_assets: number;
  liabilities: StatementSection;
  equity: StatementSection;
  total_liabilities_and_equity: number;
  difference: number;
  is_balanced: boolean;
}

export interface EquityChanges {
  opening_equity: number;
  owner_contributions: number;
  /** Prive pemilik (3-103) periode ini, angka positif; disajikan sebagai pengurang ekuitas. */
  owner_drawings: number;
  net_income: number;
  closing_equity: number;
  difference: number;
}

export interface FinancialStatements {
  period: { start_date: string | null; end_date: string };
  income_statement: IncomeStatement;
  balance_sheet: BalanceSheet;
  equity_changes: EquityChanges;
}

/** Arus kas metode langsung; arus masuk positif, arus keluar negatif. */
export interface CashFlowReport {
  period: { start_date: string | null; end_date: string };
  operating: { customers: number; suppliers: number; expenses: number; other: number; net: number };
  investing: { fixed_assets: number; net: number };
  financing: { equity: number; net: number };
  net_change: number;
  beginning_cash: number;
  ending_cash: number;
  ending_cash_drawer: number;
  ending_bank: number;
  is_reconciled: boolean;
}

export interface PeriodClosingRecord {
  period: string;
  end_date: string;
  closing_entry_number: string | null;
  net_income: number;
  notes: string | null;
  closed_by: string | null;
  closed_at: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
}

export interface AccountingPeriodsInfo {
  lock_date: string | null;
  suggested_period: string;
  closings: PeriodClosingRecord[];
}

export type OpeningBalanceAccount = string;

export interface OpeningBalanceInput {
  date: string;
  allow_additional?: boolean;
  notes?: string;
  manual_capital?: number;
  balances: Record<string, number | undefined>;
}

export interface OpeningBalanceAccountRow {
  id: number;
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY';
  normal_balance: 'DEBIT' | 'CREDIT';
  is_active: boolean;
  is_subledger: boolean;
  subledger_kind: 'inventory' | 'receivables' | 'payables' | 'fixed_assets' | 'customer_dp' | null;
  is_balancing_equity: boolean;
  can_direct_input: boolean;
  opening_debit: number;
  opening_credit: number;
  opening_balance: number;
  ledger_balance: number;
}

export interface OpeningBalanceSummary {
  cutover_date: string | null;
  has_account_opening: boolean;
  account_opening_entry: unknown | null;
  accounts: OpeningBalanceAccountRow[];
  totals: {
    opening_debit: number;
    opening_credit: number;
    difference: number;
    is_balanced: boolean;
    total_assets: number;
    total_liabilities: number;
    total_equity: number;
    equation_difference: number;
  };
  subledgers: {
    inventory: {
      fifo_value: number;
      ledger_balance: number;
      difference: number;
      opening_posted: boolean;
    };
    receivables: {
      count: number;
      unpaid_count: number;
      total_original: number;
      total_paid: number;
      total_outstanding: number;
      ledger_balance: number;
      difference: number;
    };
    payables: {
      opening_count: number;
      opening_original: number;
      opening_outstanding: number;
      all_open_total: number;
      ledger_balance: number;
      difference: number;
    };
    fixed_assets?: {
      count: number;
      register_cost: number;
      register_accumulated: number;
      ledger_cost: number;
      ledger_accumulated: number;
      cost_difference: number;
      accumulated_difference: number;
    };
  };
  history: {
    id: number;
    entry_number: string;
    entry_date: string;
    reference_type: string;
    reference_id: string;
    description: string;
    total_debit: number;
    total_credit: number;
    created_by_name?: string | null;
    is_reversed?: boolean;
    reversed_by_entry_number?: string | null;
    reversal_of_entry_number?: string | null;
    can_void?: boolean;
    lines: { account_code: string; account_name: string; debit: number; credit: number; note?: string | null }[];
  }[];
}

export interface OpeningInventoryDocument {
  reference: string;
  date: string | null;
  journal_entry_number: string;
  description: string;
  total_value: number;
  item_count: number;
  total_qty: number;
  remaining_qty: number;
  status: 'AKTIF' | 'TERPAKAI' | 'BATAL';
  is_reversed: boolean;
  reversed_by: string | null;
  can_void: boolean;
  items: {
    id: number;
    batch_code: string;
    product_id: number;
    product_code: string | null;
    product_name: string;
    product_size: string | null;
    initial_qty: number;
    remaining_qty: number;
    unit_cost: number;
    total_value: number;
  }[];
}

export interface OpeningInventoryItemInput {
  product_id: number;
  quantity: number;
  unit_cost: number;
}

export interface OpeningInventoryInput {
  date: string;
  notes?: string;
  items: OpeningInventoryItemInput[];
}

export interface CustomerItem {
  id: number;
  customer_code: string;
  customer_name: string;
  phone: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
}

export interface OpeningDraftItem {
  id: number;
  kind: 'INVENTORY' | 'RECEIVABLE' | 'PAYABLE' | 'ACCOUNT';
  product_id: number | null;
  product_code: string | null;
  product_name: string | null;
  product_size: string | null;
  batch_code: string | null;
  entry_date: string | null;
  quantity: number | null;
  unit_cost: number | null;
  customer_id: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  invoice_number: string | null;
  due_date: string | null;
  account_code: string | null;
  amount: number;
  notes: string | null;
}

export interface OpeningDraftPreviewLine {
  account_code: string;
  account_name: string;
  account_type: string;
  debit: number;
  credit: number;
  note: string;
}

export interface OpeningDraftSummary {
  inventory: OpeningDraftItem[];
  receivables: OpeningDraftItem[];
  payables: OpeningDraftItem[];
  accounts: OpeningDraftItem[];
  totals: {
    inventory_qty: number;
    inventory_value: number;
    receivables_value: number;
    payables_value: number;
    draft_count: number;
  };
  preview_journal: {
    lines: OpeningDraftPreviewLine[];
    total_debit: number;
    total_credit: number;
    balancing_capital: number;
    is_balanced: boolean;
    can_sync: boolean;
  };
}

export interface OpeningWorkspaceBatch {
  id: number;
  product_id: number;
  product_code: string | null;
  product_name: string;
  product_size: string | null;
  batch_code: string;
  purchase_date: string | null;
  initial_qty: number;
  remaining_qty: number;
  batch_cost: number;
  subtotal: number;
  can_delete: boolean;
}

export interface OpeningWorkspaceReceivable {
  id: number;
  receivable_number: string;
  customer_id: number | null;
  customer_name: string;
  invoice_number: string | null;
  receivable_date: string | null;
  due_date: string | null;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: string;
  is_synced: boolean;
  can_delete: boolean;
}

export interface OpeningWorkspacePayable {
  id: number;
  purchase_number: string;
  supplier_id: number | null;
  supplier_name: string;
  supplier_invoice: string | null;
  purchase_date: string | null;
  due_date: string | null;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: string;
  is_synced: boolean;
  can_delete: boolean;
}

export interface OpeningWorkspaceData {
  inventory_batches: OpeningWorkspaceBatch[];
  receivables: OpeningWorkspaceReceivable[];
  payables: OpeningWorkspacePayable[];
  totals: {
    inventory_qty: number;
    inventory_value: number;
    receivables_value: number;
    payables_value: number;
    balancing_capital: number;
  };
  preview_journal: {
    lines: OpeningDraftPreviewLine[];
    total_debit: number;
    total_credit: number;
    balancing_capital: number;
    is_balanced: boolean;
    has_data: boolean;
  };
  synced_journal: {
    entry_number: string;
    entry_date: string;
    description: string;
    total_debit: number;
    total_credit: number;
    lines: { account_code: string; account_name: string; debit: number; credit: number; note?: string | null }[];
  } | null;
  needs_sync: boolean;
}

export interface OpeningReceivablePayment {
  id: number;
  opening_receivable_id: number;
  payment_date: string;
  amount: number;
  account_code: string;
  notes: string | null;
  operator_name: string | null;
  journal_entry_number: string | null;
}

export interface OpeningReceivable {
  id: number;
  receivable_number: string;
  customer_id?: number | null;
  sale_id?: number | null;
  source_type?: 'OPENING' | 'POS_BON' | 'POS_DP';
  customer_name: string;
  customer_phone: string | null;
  invoice_number: string | null;
  receivable_date: string;
  due_date: string | null;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  status: 'BELUM_LUNAS' | 'SEBAGIAN' | 'LUNAS' | 'BATAL';
  journal_entry_number: string | null;
  notes: string | null;
  operator_name: string | null;
  void_reason?: string | null;
  voided_by?: string | null;
  voided_at?: string | null;
  payments: OpeningReceivablePayment[];
}

export interface OpeningReceivableInput {
  customer_name: string;
  customer_phone?: string;
  invoice_number?: string;
  receivable_date: string;
  due_date?: string;
  amount: number;
  notes?: string;
}

export interface OpeningReceivablePaymentInput {
  payment_date: string;
  amount: number;
  account_code: '1-101' | '1-102';
  notes?: string;
}

export interface OpeningPayableInput {
  supplier_id?: number;
  supplier_name?: string;
  supplier_invoice?: string;
  payable_date: string;
  due_date?: string;
  amount: number;
  notes?: string;
}

export interface OpeningPayableBatchInput {
  payable_date: string;
  items: Omit<OpeningPayableInput, 'payable_date'>[];
}

export interface ManualJournalPayload {
  date: string;
  description: string;
  items: { account_code: string; debit: number; credit: number; note?: string }[];
}

// ==============================================================================
// Laporan operasional harian (sub-proyek 5): rekap harian, kas harian, dashboard
// ==============================================================================
export type PaymentGroup = 'TUNAI' | 'TRANSFER' | 'QRIS';

/** Satu hari rekap. Uang dari jurnal server (sama dengan Laba Rugi); jumlah nota & bauran bayar dari nota non-VOID. */
export interface DailyRecapRow {
  date: string;
  sales_count: number;
  product_qty: number;
  revenue: number;
  goods_revenue: number;
  service_revenue: number;
  contra_revenue: number;
  returns: number;
  net_revenue: number;
  cost_of_sales: number;
  gross_profit: number;
  operating_expenses: number;
  other_income: number;
  net_income: number;
  payment_mix: Record<PaymentGroup, number>;
  cash_in: number;
  cash_out: number;
  net_cash: number;
}

export type DailyRecapTotals = Omit<DailyRecapRow, 'date'>;

export interface DailyRecap {
  from: string;
  to: string;
  rows: DailyRecapRow[];
  totals: DailyRecapTotals;
}

export interface DailyCashAccount {
  code: string;
  name: string;
  opening: number;
  cash_in: number;
  cash_out: number;
  closing: number;
}

export interface DailyCashMovement {
  reference_type: string;
  cash_in: number;
  cash_out: number;
}

export interface DailyCashSale {
  id: number;
  reference: string;
  time: string | null;
  cashier_name: string;
  customer_name: string | null;
  vehicle_plate: string | null;
  total_amount: number;
  /** HPP nota; null untuk lingkup kasir (kasir tidak melihat harga pokok). */
  total_hpp: number | null;
  status: string;
  payments: { method: string; amount: number; fee_amount: number; net_received: number }[];
}

export interface DailyCashierRecap {
  cashier_name: string;
  sales_count: number;
  sales_total: number;
  void_count: number;
  void_total: number;
  by_method: Record<PaymentGroup, number> & { PIUTANG?: number };
}

export interface DailyCashExpense {
  reference: string;
  category: string | null;
  description: string;
  amount: number;
  payment_method: string;
}

/** Sesi kasir (sub-proyek 2) apa adanya dari server. */
export interface DailyCashSession {
  id: number;
  user_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  opening_float: number;
  expected_cash: number | null;
  counted_cash: number | null;
  variance: number | null;
  variance_reason: string | null;
  status: string;
}

/** Laporan kas harian; bagian buku besar bernilai null untuk lingkup kasir sendiri. */
export interface DailyCashReport {
  date: string;
  scope: 'all' | 'cashier';
  cashier: string | null;
  summary: DailyRecapRow | null;
  cash_accounts: DailyCashAccount[] | null;
  cash_movements: DailyCashMovement[] | null;
  sales: DailyCashSale[];
  cashiers: DailyCashierRecap[];
  expenses: DailyCashExpense[] | null;
  cash_sessions: DailyCashSession[];
}

/** Angka dashboard dari rekap server: hari ini, 7 hari terakhir, dan jumlah bulan berjalan. */
export interface DashboardSummary {
  today: DailyRecapRow;
  week: DailyRecapRow[];
  month: DailyRecapTotals;
}

/** Baris Audit Log Penentuan & Perubahan Harga Jual (Kasir POS / Owner / Restock Batch). */
export interface PriceAuditItem {
  id: number;
  product_id: number;
  product_code?: string | null;
  product_name: string;
  brand?: string | null;
  product_size?: string | null;
  ring?: string | null;
  current_catalog_price: number;
  sale_id?: number | null;
  sale_reference?: string | null;
  customer_name?: string | null;
  vehicle_plate?: string | null;
  old_cost: number;
  new_cost: number;
  reference_hpp: number;
  min_allowed_price: number;
  old_price: number;
  new_price: number;
  cost_change_percent?: number | null;
  price_change_percent?: number | null;
  markup_percent: number;
  profit_per_unit: number;
  change_source: string;
  changed_field?: string | null;
  context_month?: string | null;
  changed_by?: number | null;
  actor_name: string;
  actor_role: 'KASIR' | 'OWNER' | 'GUDANG' | string;
  applies_to: 'CATALOG' | 'CATALOG_AND_NOTA' | 'NOTA_ONLY' | string;
  reason?: string | null;
  is_read_by_owner: boolean;
  is_reviewed_by_owner: boolean;
  reviewed_at?: string | null;
  reviewed_by_name?: string | null;
  review_notes?: string | null;
  created_at?: string | null;
}

export interface PriceAuditSummary {
  total_logs: number;
  cashier_total_count: number;
  initial_price_count: number;
  reimburse_override_count: number;
  unread_owner_count: number;
  unreviewed_owner_count: number;
}


