import { apiClient } from './apiClient';
import type { ApiJournal } from './posMappers';
import type { ApiAccount, ApiJournalPage, ApiLedger, ApiTrialBalance } from './accountingMappers';
import type {
  AccountingPeriodsInfo,
  CashFlowReport,
  CustomerItem,
  FinancialStatements,
  ManualJournalPayload,
  OpeningBalanceInput,
  OpeningBalanceSummary,
  OpeningDraftItem,
  OpeningDraftSummary,
  OpeningInventoryDocument,
  OpeningInventoryInput,
  OpeningPayableBatchInput,
  OpeningPayableInput,
  OpeningReceivable,
  OpeningReceivableInput,
  OpeningReceivablePayment,
  OpeningReceivablePaymentInput,
  OpeningWorkspaceData,
  PeriodClosingRecord,
} from '../../shared/types';
import type { ApiPurchase, InventoryValuation } from './inventoryMappers';

interface Envelope<T> {
  success: boolean;
  message?: string;
  data: T;
}

export type ReportRange = { start_date?: string; end_date: string };
export type JournalQuery = {
  start_date?: string;
  end_date?: string;
  types?: string;
  search?: string;
  account_code?: string;
  page?: number;
  per_page?: number;
};
export type CashBalances = Record<'1-101' | '1-102', number>;

const data = <T>(request: Promise<Envelope<T>>): Promise<T> => request.then((r) => r.data);

export interface AccountPayload {
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normal_balance: 'DEBIT' | 'CREDIT';
  is_active?: boolean;
}

export const accountingApi = {
  accounts: () => data(apiClient.get<Envelope<ApiAccount[]>>('/accounts')),
  createAccount: (payload: AccountPayload) => data(apiClient.post<Envelope<ApiAccount>>('/accounts', payload)),
  updateAccount: (id: number, payload: Partial<AccountPayload>) =>
    data(apiClient.put<Envelope<ApiAccount>>(`/accounts/${id}`, payload)),
  deleteAccount: (id: number) => data(apiClient.delete<Envelope<{ deleted: boolean }>>(`/accounts/${id}`)),
  journals: (query: JournalQuery) => data(apiClient.get<Envelope<ApiJournalPage>>('/accounting/journals', query)),
  createManualJournal: (payload: ManualJournalPayload) =>
    data(apiClient.post<Envelope<ApiJournal>>('/accounting/journals/manual', payload)),
  reverseJournal: (entryNumber: string, reason: string) =>
    data(apiClient.post<Envelope<ApiJournal>>(`/accounting/journals/${encodeURIComponent(entryNumber)}/reverse`, { reason })),
  generalLedger: (query: { account_code: string; start_date?: string; end_date?: string }) =>
    data(apiClient.get<Envelope<ApiLedger>>('/accounting/general-ledger', query)),
  generalLedgerBatch: (query: { account_codes: string[]; start_date?: string; end_date?: string }) =>
    data(
      apiClient.get<Envelope<ApiLedger[]>>('/accounting/general-ledger/batch', {
        account_codes: query.account_codes.join(','),
        start_date: query.start_date,
        end_date: query.end_date,
      }),
    ),
  trialBalance: (query: string | { start_date?: string; end_date?: string; as_of?: string }) => {
    const params = typeof query === 'string' ? { as_of: query } : query;
    return data(apiClient.get<Envelope<ApiTrialBalance>>('/accounting/trial-balance', params));
  },
  financialStatements: (range: ReportRange) =>
    data(apiClient.get<Envelope<FinancialStatements>>('/accounting/financial-statements', range)),
  cashFlow: (range: ReportRange) => data(apiClient.get<Envelope<CashFlowReport>>('/accounting/cash-flow', range)),
  cashBalances: () => data(apiClient.get<Envelope<CashBalances>>('/accounting/cash-balances')),
  periods: () => data(apiClient.get<Envelope<AccountingPeriodsInfo>>('/accounting/periods')),
  closePeriod: (period: string, notes: string) =>
    data(apiClient.post<Envelope<PeriodClosingRecord>>('/accounting/periods/close', { period, notes })),
  reopenPeriod: (period: string, reason: string) =>
    data(apiClient.post<Envelope<PeriodClosingRecord>>(`/accounting/periods/${period}/reopen`, { reason })),
  openingBalance: () => data(apiClient.get<Envelope<ApiJournal | null>>('/accounting/opening-balance')),
  openingBalanceSummary: () => data(apiClient.get<Envelope<OpeningBalanceSummary>>('/accounting/opening-balance/summary')),
  postOpeningBalance: (input: OpeningBalanceInput) =>
    data(apiClient.post<Envelope<ApiJournal>>('/accounting/opening-balance', input)),
  voidOpeningAccount: (entryNumber: string, reason: string) =>
    data(apiClient.post<Envelope<ApiJournal>>(`/accounting/opening-balance/accounts/${encodeURIComponent(entryNumber)}/void`, { reason })),
  listOpeningInventory: () =>
    data(apiClient.get<Envelope<OpeningInventoryDocument[]>>('/accounting/opening-balance/inventory')),
  postOpeningInventory: (input: OpeningInventoryInput) =>
    data(
      apiClient.post<
        Envelope<{
          reference: string;
          total_value: number;
          batches: { id: number; batch_code: string; product_id: number; product_name: string; quantity: number; unit_cost: number; total_value: number }[];
          journal: ApiJournal;
          valuation: InventoryValuation;
        }>
      >('/accounting/opening-balance/inventory', input)
    ),
  voidOpeningInventory: (reference: string, reason: string) =>
    data(
      apiClient.post<Envelope<{ reference: string; journal: ApiJournal; valuation: InventoryValuation }>>(
        `/accounting/opening-balance/inventory/${encodeURIComponent(reference)}/void`,
        { reason }
      )
    ),
  listOpeningReceivables: () => data(apiClient.get<Envelope<OpeningReceivable[]>>('/accounting/opening-balance/receivables')),
  listOpeningReceivablesWithMeta: () =>
    apiClient
      .get<
        Envelope<OpeningReceivable[]> & {
          meta?: {
            ledger_balance: number;
            subledger_outstanding: number;
            unsynced_outstanding?: number;
            difference: number;
          };
        }
      >('/accounting/opening-balance/receivables')
      .then((res) => ({
        items: res.data,
        meta: res.meta ?? null,
      })),
  createOpeningReceivable: (input: OpeningReceivableInput) =>
    data(apiClient.post<Envelope<{ receivable: OpeningReceivable; journal: ApiJournal }>>('/accounting/opening-balance/receivables', input)),
  voidOpeningReceivable: (id: number, reason: string) =>
    data(apiClient.post<Envelope<{ receivable: OpeningReceivable; journal: ApiJournal }>>(`/accounting/opening-balance/receivables/${id}/void`, { reason })),
  payOpeningReceivable: (id: number, input: OpeningReceivablePaymentInput) =>
    data(
      apiClient.post<Envelope<{ receivable: OpeningReceivable; payment: OpeningReceivablePayment; journal: ApiJournal }>>(
        `/accounting/opening-balance/receivables/${id}/payments`,
        input
      )
    ),
  listOpeningPayables: () => data(apiClient.get<Envelope<ApiPurchase[]>>('/accounting/opening-balance/payables')),
  createOpeningPayable: (input: OpeningPayableInput) =>
    data(apiClient.post<Envelope<{ purchase: ApiPurchase; journal: ApiJournal }>>('/accounting/opening-balance/payables', input)),
  createOpeningPayablesBatch: (input: OpeningPayableBatchInput) =>
    data(apiClient.post<Envelope<{ purchases: ApiPurchase[]; journals: ApiJournal[] }>>('/accounting/opening-balance/payables', input)),
  voidOpeningPayable: (id: number, reason: string) =>
    data(apiClient.post<Envelope<{ purchase: ApiPurchase; journal: ApiJournal }>>(`/accounting/opening-balance/payables/${id}/void`, { reason })),
  listCustomers: (search?: string) =>
    data(apiClient.get<Envelope<CustomerItem[]>>('/customers', search ? { search } : undefined)),
  createCustomer: (payload: { customer_name: string; phone?: string; address?: string; notes?: string }) =>
    data(apiClient.post<Envelope<CustomerItem>>('/customers', payload)),
  getOpeningDrafts: () =>
    data(apiClient.get<Envelope<OpeningDraftSummary>>('/accounting/opening-balance/drafts')),
  addOpeningDraft: (payload: Record<string, unknown>) =>
    data(apiClient.post<Envelope<OpeningDraftItem>>('/accounting/opening-balance/drafts', payload)),
  deleteOpeningDraft: (id: number) =>
    data(apiClient.delete<Envelope<unknown>>(`/accounting/opening-balance/drafts/${id}`)),
  syncOpeningToCoa: (payload: { date: string; notes?: string }) =>
    data(
      apiClient.post<
        Envelope<{
          reference: string;
          journal: ApiJournal;
          created_batches: unknown[];
          created_receivables: OpeningReceivable[];
          created_payables: ApiPurchase[];
          valuation: InventoryValuation;
        }>
      >('/accounting/opening-balance/sync', payload)
    ),
  getOpeningWorkspace: () =>
    data(apiClient.get<Envelope<OpeningWorkspaceData>>('/accounting/opening-balance/workspace')),
  saveWorkspaceInventory: (items: { product_id: number; entry_date: string; quantity: number; unit_cost: number }[]) =>
    data(apiClient.post<Envelope<unknown[]>>('/accounting/opening-balance/workspace/inventory', { items })),
  deleteWorkspaceInventory: (id: number) =>
    data(apiClient.delete<Envelope<unknown>>(`/accounting/opening-balance/workspace/inventory/${id}`)),
  saveWorkspaceReceivables: (
    date: string,
    items: { customer_id?: number; customer_name?: string; invoice_number?: string; due_date?: string; amount: number }[]
  ) =>
    data(apiClient.post<Envelope<unknown[]>>('/accounting/opening-balance/workspace/receivables', { date, items })),
  deleteWorkspaceReceivable: (id: number) =>
    data(apiClient.delete<Envelope<unknown>>(`/accounting/opening-balance/workspace/receivables/${id}`)),
  saveWorkspacePayables: (
    date: string,
    items: { supplier_id?: number; supplier_name?: string; invoice_number?: string; due_date?: string; amount: number }[]
  ) =>
    data(apiClient.post<Envelope<unknown[]>>('/accounting/opening-balance/workspace/payables', { date, items })),
  deleteWorkspacePayable: (id: number) =>
    data(apiClient.delete<Envelope<unknown>>(`/accounting/opening-balance/workspace/payables/${id}`)),
  syncWorkspaceToCoa: (date: string) =>
    data(
      apiClient.post<
        Envelope<{
          action: 'created' | 'updated' | 'deleted';
          message: string;
          journal: ApiJournal | null;
          totals: { inventory: number; receivables: number; payables: number; capital: number };
        }>
      >('/accounting/opening-balance/workspace/sync-coa', { date })
    ),
};
