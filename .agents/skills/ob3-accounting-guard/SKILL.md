---
name: ob3-accounting-guard
description: Enforce SAK EMKM double-entry invariants, MySQL lock ordering, COA integrity, non-negative cash/bank guards, FIFO sub-ledger parity, and Laravel 13 backend security whenever building, refactoring, or auditing Omah Ban Cabang 3 accounting, POS, or inventory backend code.
---

# OB3 Accounting & Backend Guardrail

Use this skill whenever touching `backend/app/Services/Accounting/`, `backend/app/Services/AccountingEngine.php`, `backend/app/Services/JournalDraft.php`, `backend/app/Services/Inventory/`, `backend/app/Services/Pos/`, `backend/app/Http/Controllers/Api/v1/`, or accounting migrations/tests.

## 1. Non-Negotiable SAK EMKM Accounting Invariants

1. **Single-writer ledger (`AccountingEngine`)**
   - Every journal mutation MUST go through `JournalDraft` → `AccountingEngine::createEntry()` (or `AccountingEngine::replaceOpeningSyncEntry()` / `deleteOpeningSyncEntry()` solely for idempotent `SALDO_AWAL` workspace sync).
   - Never call `JournalEntry::create()`, `JournalItem::create()`, `JournalItem::delete()`, or `JournalEntry::update()` directly in controllers or domain services.
   - Enforce ΣDebit = ΣCredit to the cent (zero tolerance), at least 2 non-zero lines, one side per line, and no negative amounts.
   - Never silently drop negative amounts in `JournalDraft`; throw `PosRuleException`.

2. **Immutable audit trail & reversals**
   - Posted operational journals are never edited or deleted; reverse via mirror entry with `reversal_of_id` set (`POS_SALE_VOID`, `VOID_EXPENSE`, `MANUAL_REVERSAL`, `GOODS_RECEIPT_CANCEL`, `FIXED_ASSET_VOID`, `OPENING_REVERSAL`, `PERIOD_REOPEN`).
   - Non-PKP business rule: **no PPN on sales**. Supplier invoice PPN is capitalized into FIFO batch cost (`1-104`).

3. **Current 3-Digit COA & Control Accounts**
   - Cash & Bank (non-negative guarded): `1-101` Kas Laci, `1-102` Bank BCA.
   - Sub-ledger control accounts (forbidden in manual journals): `1-103` Piutang Usaha, `1-104` Persediaan Barang Dagang (FIFO), `1-201` Peralatan Toko & Bengkel, `1-202` Akumulasi Penyusutan Peralatan, `2-101` Utang Usaha, `2-103` Uang Muka Pelanggan (inactive).
   - Equity: `3-101` Modal Pemilik, `3-102` Laba Ditahan, `3-103` Prive Pemilik (contra-equity; kept open Jan–Nov, automatically closed to `3-102` on December year-end closing).
   - Revenue & Contra-Revenue: `4-101` Penjualan, `4-102` Jasa, `4-201` Bunga Bank, `4-901` Potongan Penjualan, `4-902` Retur Penjualan.
   - Cost & Expenses: `5-101` HPP, `5-102` Selisih Persediaan, `6-101`..`6-108` Beban Operasional (referenced by `expense_categories`), `6-109` MDR QRIS, `6-110` Selisih Kas, `6-111` Penyusutan, `6-112` Administrasi Bank.
   - Never delete, deactivate, or rename the code of a system account or an account referenced by `expense_categories.default_account_code`, `journal_items`, or `opening_draft_items`.

4. **Sub-Ledger Parity & Unsynced Workspace Guard**
   - `1-104` ledger balance must equal `Σ(product_batches.remaining_qty * batch_cost)` via `InventoryValueJournal::record()`.
   - `1-103` and `2-101` must never be settled or voided for unsynced workspace rows (`journal_entry_number === null`).
   - Exclude `status = 'BATAL'` from open AP/AR sub-ledger aggregates (e.g., `accounts-payable`, CALK).
   - Exclude all `OpeningBalanceService::OPENING_TYPES` consistently in trial balance, cash flow, bank reconciliation, and daily cash operational movements.

## 2. Concurrency, Transactions & MySQL Lock Ordering

- Wrap every money- or stock-moving operation in `DB::transaction(..., 3)` (3 attempts to survive InnoDB deadlock retries).
- Respect the global lock order to prevent deadlocks:
  1. Cash drawer (`1-101`) or Retained Earnings (`3-102`) / Register (`1-202`) account row lock FIRST (`CashSessionService::requireOpen()` / `serialize()` / `FixedAssetService::lockRegister()`).
  2. Domain rows sorted by ascending primary key (`orderBy('id')->lockForUpdate()`).
  3. Document numbers (`DocumentNumber::next()`).
  4. Journal posting (`AccountingEngine::createEntry()`).
- Always enforce `PeriodLock::assertOpen($date)` on every create, update, void, and delete that affects accounting data (including opening workspace mutations).
- Never use `orderBy($column, 'desc')` alone for numeric sequence suffixes; use `LENGTH($column) DESC, $column DESC` (`DocumentNumber::next()`).

## 3. Laravel 13 API Security & Performance Rules

- Every protected route requires `auth:sanctum` + explicit `permission:<key>[,<key>]`.
- Every numeric route parameter `{id}` must include `->whereNumber('id')` to avoid 500 `TypeError`.
- Never expose raw exception messages (`$e->getMessage()`) or internal DB details on public endpoints (`/api/v1/health`).
- Validate `end_date` with `after_or_equal:start_date` whenever date ranges are accepted.
- Eager-load `items.account` whenever serializing `JournalEntry` collections.
- Keep composite indexes aligned with reporting queries: `journal_entries(status, entry_date)`, `journal_entries(reference_type, reference_id)`, `journal_items(account_id, journal_entry_id)`.

## 4. Mandatory Verification Before Completion

Run inside `backend/`:
```powershell
composer test
```
Every bug fix or accounting change must include a PHPUnit regression test (using `DatabaseTransactions`) verifying balanced journals, 422 business-rule rejections, 403 permission guards where relevant, and `InventoryValueJournal::summary()['difference'] == 0` for stock-affecting flows.
