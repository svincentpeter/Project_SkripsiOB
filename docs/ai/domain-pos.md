# Domain: POS, payments, void, QRIS & Midtrans Snap

Server-authoritative since stage 2.
Backend code: `backend/app/Services/Pos/*`, `Services/Payment/MidtransQrisService.php`,
`Http/Controllers/Api/v1/PriceAuditController.php`, `Services/Reports/DailyReportService.php`.
Frontend code: `src/modules/pos/`, `src/modules/receipt/`, `src/services/api/posApi.ts`, `posMappers.ts`, `paymentApi.ts`.

POS supports three transaction modes (`transaction_tag`):
- **`regular`** (paid in full at checkout): `TUNAI`, `TRANSFER`, `TRANSFER_BCA`, `QRIS` (dynamic QRIS, static QRIS, or
  Midtrans Snap), alone or `SPLIT`. Status: `LUNAS`.
- **`bon`** (full credit sale): Rp 0 paid at checkout (`payments` must be empty); 100% of `grandTotal` is booked to
  `1-103` (Piutang Usaha) and registered in `opening_receivables` (`source_type = 'POS_BON'`, `PIU-BON-YYYYMM-####`).
  Status: `BELUM_LUNAS`, `payment_method = 'HUTANG_BON'`.
- **`dp`** (down payment / partial payment): `0 < paid < grandTotal` collected at checkout; the remaining unpaid
  balance is booked to `1-103` (Piutang Usaha) and registered in `opening_receivables` (`source_type = 'POS_DP'`,
  `PIU-DP-YYYYMM-####`). Status: `DP`, `payment_method = 'DP_<METHOD>'` or `'DP_SPLIT'`.

Legacy physical EDC surcharges (`4-103`) and legacy booking fields (`booking_id`, `bon`) remain removed/prohibited;
Midtrans Snap (`POST /payment/midtrans/snap`) replaces physical EDC terminals for card/VA/e-wallet/QRIS acceptance.

## Checkout (`POST /pos/checkout`, permission `pos`)

**Request** (`PosCheckoutRequest`):
- `transaction_tag`: `'regular' | 'bon' | 'dp'` (defaults to `'regular'`).
- `customer_id`, `customer_name`, `customer_phone`, `vehicle_plate`, `vehicle_model`, `due_date`, `notes`: optional for
  `regular`; for `bon` and `dp`, a real customer name is mandatory (blank or walk-in placeholders like "Pelanggan Walk-In" / "Umum" are rejected 422), and `due_date` defaults to +14 days (cannot precede the sale date).
- `items[]`, each with `type` (`PRODUCT`/`SERVICE`), `product_id` / `service_id`, `name`, `quantity` (a whole number of
  at least 1), `unit_price`, `discount_per_item`, `override_reason`, `is_manual`, `cost_price`. `cost_price` is ignored:
  manual lines are services only and have no cost of sales.
- `discount_amount` (a discount on the whole receipt).
- `payments[]` (nullable; must be empty for `bon`), each with `method`, `amount`, `tendered`, `provider_id` (id in
  `payment_provider_settings`), `reference` (Midtrans order id for dynamic QRIS / Snap). `fee_percentage` is `prohibited`
  (422): the server computes the fee.
- Legacy `bon` and `booking_id` request fields are `prohibited` (422) so clients use `transaction_tag` (`'bon'` / `'dp'`).

Payment methods (`PosAccounts::CHECKOUT_METHODS`): `TUNAI`, `TRANSFER`, `TRANSFER_BCA`, `QRIS`. Any other method fails
validation on `payments.N.method` (422).

**Server flow** (`CheckoutService::checkout`, one transaction; three attempts on a deadlock or lock-wait timeout, lock
order in [domain-accounting.md](domain-accounting.md#cash-drawer-and-shifts)):
0. If any payment is `TUNAI`, an open cashier shift is required (`CashSessionService::requireOpen()`, 422
   "Shift kasir belum dibuka…"). Transfer/QRIS-only and `bon` sales need no shift.
1. `CartLines::build`:
   - All catalogue products are locked first, sorted by id, and must be active. Their summed quantity must not exceed
     `products.product_quantity`; otherwise the server returns 422 "Stok X tidak cukup".
   - The item name is replaced with the catalogue name.
   - A catalogue `PRODUCT` line priced Rp 0 or less is rejected (422, "Harga jual … masih Rp 0"). When a product's catalog
     `product_price` is Rp 0, the POS allows the Cashier to open the line-edit modal (`CartLineEditModal`), view the
     benchmark HPP (`reference_hpp` = max of active FIFO batch costs and `product_cost`), and set the selling price
     at or above `reference_hpp × (1 + minimumMarkupRate)` (brand or global minimum markup) with a mandatory
     `override_reason` (min 5 chars for KASIR). Upon checkout, the emergency price is saved to `products.product_price`
     (`applies_to = CATALOG_AND_NOTA`) and logged in `product_price_audits` for Owner notification/review.
   - When a product already has a catalog `product_price > 0`, the effective unit price after line discount
     (`unit_price - discount_per_item`) must be `>= minimumSellingPrice()`, and for role `KASIR` cannot be lowered below
     the catalog `product_price`. A cashier price increase (e.g., customer reimbursement request) requires
     `override_reason` (min 5 chars), applies only to that receipt (`applies_to = NOTA_ONLY`), and is logged in
     `product_price_audits` and `sale_details` (`catalog_price`, `reference_hpp`, `price_override_type`,
     `price_override_reason`).
   - **Inactive service rejection:** when `type === 'SERVICE'` and `service_id` is provided, `ServiceMaster` is queried
     and must exist with `is_active = true`; otherwise the server rejects with 422 ("Jasa … tidak ditemukan atau sudah
     nonaktif"). Zero-priced active services stay allowed.
   - Manual lines (`is_manual`) are services only: a manual `PRODUCT` line is rejected (422, "…belum terdaftar di
     katalog…"), because goods need a catalogue entry and a goods receipt to have FIFO cost. A manual `SERVICE` line
     books `4-102` with HPP 0. The POS "Input Manual" form (`ManualItemForm`) offers only services.
   - Per line: `gross = qty × unit_price`, `net = gross − qty × discount_per_item`.
2. Totals & **nota-level discount enforcement** (`CartLines::enforceNotaDiscount`):
   - `subtotal = Σnet`, `notaDiscount = discount_amount` (cannot exceed `subtotal`).
   - `CartLines::enforceNotaDiscount` allocates `notaDiscount` proportionally across positive-net lines in cents
     (remainder on the largest line, matching `SalesReturnService::lineNetAfterNotaDiscount`). If the resulting
     effective net unit price of any catalogue product falls below `minimumSellingPrice()` (minimum markup over
     `reference_hpp`), or for role `KASIR` falls below the catalog `product_price`, checkout is rejected (422).
   - `grandTotal = subtotal − notaDiscount`. There is **no tax**: the shop is non-PKP and charges no PPN.
     A `tax_rate` sent by an old client is ignored (`test_sale_never_carries_ppn`).
3. Customer & receivables prep (`bon` / `dp`):
   - Rejects `grandTotal <= 0` and blank/walk-in customer names; resolves or auto-creates a `Customer` (`PLG-…`) and
     ensures account `1-103` (Piutang Usaha) is active.
4. Payments:
   - `bon`: `payments` must be empty; `paidTotal = 0`, `unpaidAmount = grandTotal`.
   - `dp`: `0 < Σamount < grandTotal`; `unpaidAmount = grandTotal − paidTotal`.
   - `regular`: `Σamount` must equal `grandTotal` within 0.001; `unpaidAmount = 0`.
   - Cash: `tendered ≥ amount`, change is calculated per row, no fee, `provider_id` ignored.
   - Transfer: optional `provider_id` of an active `bank` provider (its name is stored); no fee.
   - QRIS: `provider_id` of an active `qris` provider is required; fee = `PaymentProviderSetting::calculateQrisFee`
     (`round(amount × pct / 100)` only when `amount > fee_threshold_amount`), `net_received = amount − fee`, MDR to `6-109`.
   - QRIS / Snap with a `reference` (dynamic): the `qris_transactions` row is locked and must be `settlement`, unused
     (`sale_payment_id` null, not twice in one checkout) and have `gross_amount` = the row amount; after the insert it
     is linked to the `sale_payments.id` for good (void does not release it). QRIS without a reference (static sticker)
     is cashier-attested; bank reconciliation of `1-102` is its check.
   - Every transfer and QRIS row is booked to the one bank account `1-102` (`PosAccounts::forMethod`); the provider
     only labels the bank the money came through.
5. The sale is saved:
   - Number: `OB3-INV-YYYYMM-####` via `DocumentNumber`.
   - `payment_method`: single method or `SPLIT` (`regular`), `HUTANG_BON` (`bon`), or `DP_<METHOD>`/`DP_SPLIT` (`dp`).
   - `status`: `LUNAS` (`regular`), `BELUM_LUNAS` (`bon`), or `DP` (`dp`).
6. Lines are saved. Each catalogue product line calls `FifoCostingService::allocateFifo`, which writes
   `sale_batch_allocations` and a KELUAR/SALE stock movement and sets line HPP from FIFO cost. If the product's batch
   layers hold fewer units than the line needs, the whole sale is rejected (422, "Lakukan stock opname…"); there is
   no `product_cost` fallback. `total_hpp` is the FIFO cost only, equal to the journaled `5-101`.
7. `SalePayment` rows are saved, any `PIU-BON`/`PIU-DP` number is reserved before posting (preserving lock order
   `PIU → JRN`), the journal is posted (see [domain-accounting.md](domain-accounting.md#posting-rules)), and for
   `bon`/`dp` an `OpeningReceivable` row is created linked to `sale_id` and `journal_entry_number`.

**Response:** `Sale::toReceiptArray()`, which includes `journals[]`. The frontend maps it with `mapSaleToTransaction`.
Sale statuses produced: `LUNAS`, `DP`, `BELUM_LUNAS`, and `VOID`. A returned sale keeps its live status (or flips
to `LUNAS` when a return clears the remaining BON/DP receivable); the receipt carries `returned_amount`, `returns[]`,
per-item `returned_qty` and the `SALES_RETURN` journals.

## Sales return (`POST /pos/transactions/{id}/returns`, permission `sales_return`)
Request `{reason (min 5), items[{sale_detail_id, quantity}]}`. `SalesReturnService::create`, one transaction (three
attempts on a deadlock or lock-wait timeout; lock order in
[domain-accounting.md](domain-accounting.md#cash-drawer-and-shifts)):
- **BON/DP receivable-first refund:** if the sale has a linked `OpeningReceivable` (`sale_id`), it is locked and
  checked (`status === 'BATAL'` is rejected 422). The return value first reduces remaining **Piutang Usaha (`1-103`)**
  (updating `opening_receivables.total_amount` and `status`, and marking `sales.status = 'LUNAS'` when remaining AR
  reaches 0). Any return amount exceeding the remaining receivable is refunded across cash/bank proportionally to the
  combined payments collected on the sale (both checkout `sale_payments` and `opening_receivable_payments`).
- **Cash/bank refund follows payment mix:** the share paid TUNAI comes from the drawer (`1-101`, requiring an OPEN
  cashier shift **only** when `refund_cash > 0` — a return fully absorbed by `1-103` needs no open shift; id stored on
  `sales_returns.cash_session_id`), and the share paid QRIS/transfer comes from Bank BCA (`1-102`, no shift). A split
  nota is divided by payment amount in cents, cumulatively per nota (`refund_cash`/`refund_bank` on `sales_returns`).
  Legacy BON/DP sales without an `OpeningReceivable` link whose payments do not equal `total_amount` are refused
  (correct with a manual journal).
- Non-OWNER users may only return notas at most `SalesReturnService::MAX_AGE_DAYS` (30) days old; older ones are 422.
- The refund is computed by the server: the line's net value minus its cent-exact share of the nota discount (shares
  proportional to `sub_total`, rounding remainder on the largest line). A partial return gets its share of that, and
  the return that empties a line gets the rest, so Σ refunds of a fully returned nota = the nota total. The QRIS MDR
  of the original sale is not refunded.
- Product units go back to the batches the sale consumed, newest allocation first, at the allocation's `unit_cost`;
  `sale_batch_allocations.quantity_returned` tracks what already came back. `product_quantity` goes up and a
  MASUK/`SALES_RETURN` movement is written. Service lines (catalogue or manual) return revenue only.
- Numbered `RTJ-YYYYMM-####`, dated today. Journal `SALES_RETURN`: Dr `4-902` / Cr `1-103`, `1-101` and/or `1-102` for
  the refund, Dr `1-104` / Cr `5-101` for the restored cost. A return worth Rp 0 with no cost posts nothing.
- Refused (422): a VOID sale; a quantity above what is left to return; a line of another nota; and the **first**
  return of a nota that has a product line without a complete allocation trail (old fallback costing, or
  allocations deleted by an Excel rebuild). Such a nota can still be voided.
- The UI is the "Retur" button in Riwayat Struk (`SalesReturnModal`); the toast shows the refund to hand over.

## Void (`POST /pos/transactions/{id}/void`, permission `sale_void`, OWNER-only by default)
`SaleVoidService` (one transaction, three attempts on a deadlock or lock-wait timeout):
- Refused if the sale is already VOID, and refused once the sale has any return (return the remaining units
  instead).
- Restores stock: every `sale_batch_allocations` row goes back to its batch, `product_quantity` goes back up, and a
  MASUK/SALE_VOID movement is written. Units without allocation rows come back as new `VOID-…` batches at their
  booked cost (the line's HPP minus its allocated cost, cent-split by `FifoCostingService::centLayers()`), dated the
  sale date, so the reversal's Dr `1-104` equals the restored FIFO value.
- Posts `POS_SALE_VOID`, a mirror of the original entry dated **today**.
- The sale is marked `VOID` with `voided_at`, `voided_by`, and `void_reason` (at least 5 characters).
- No refund is sent to Midtrans or the bank.

## QRIS & Midtrans Snap
- Config in `backend/config/midtrans.php` (`MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `MIDTRANS_IS_PRODUCTION`,
  `MIDTRANS_ALLOW_SIMULATION`). Sandbox is the default. **No fallback key.** `allow_simulation` is false by default
  and always false in production mode.
- Orders and settlements live in `qris_transactions` (one row per order id, see [data-model.md](data-model.md)).
- `POST /payment/qris/charge` calls Midtrans `/v2/charge` and records the order as `pending` at the requested amount.
  The response has `simulation_enabled`. A Midtrans failure (or no key) is a 422; only with simulation on does it
  return a fake EMV QR (`is_fallback: true`).
- **`POST /payment/midtrans/snap`** (`PaymentApiController::createSnapTransaction`, permission `pos`): creates a
  Midtrans Snap payment session (Credit/Debit Card, Virtual Account, E-Wallet, QRIS — replacing physical EDC),
  records the order in `qris_transactions`, and returns `token`, `redirect_url`, `client_key`, `snap_js_url`,
  `simulation_enabled`, and `is_production`.
- `GET /payment/qris/status/{orderId}` answers a settled row from the DB; otherwise it asks Midtrans and records a
  `settlement`/`capture` answer with Midtrans' `gross_amount` (source `STATUS_API`). Errors count as `pending`.
- `POST /payment/qris/simulate/{orderId}` is 403 unless simulation is on; then it settles an order created by
  `/charge` or `/snap` at its charged amount (source `SIMULATION`), 422 for an unknown order.
- The webhook (`POST /payment/midtrans/webhook`, public) checks `sha512(order_id.status_code.gross_amount.server_key)`
  with `hash_equals` and rejects everything when no server key is set. On settlement or capture it records the
  signed `gross_amount` (source `WEBHOOK`). Settling is idempotent: the first settlement wins.
- Frontend: `CheckoutModal` generates `POS-{Date.now()}`, and `QrisDynamicModal` charges and then polls every 2.5 s;
  its demo bar is shown only when `simulation_enabled`. The order id is sent as the payment `reference`.
- If checkout fails after a dynamic QRIS / Snap payment has settled (customer already paid), `CheckoutModal` keeps the
  settled order (`{orderId, amount}`, `src/modules/pos/settledQris.ts`) and reuses it on retry at the same total: no
  new charge, and the server's single-use check still applies. A different selection or total shows a warning instead.
  The kept order is component state, so a page reload loses it and the customer's money must then be followed up
  manually (refund, or record the sale by hand).

## Daily reports (`PIUTANG` bucket)
In `DailyReportService::dailyCash()` (`GET /reports/daily-cash`), the per-cashier recap (`cashiers[].by_method`)
aggregates live (non-VOID) sales into four buckets: `TUNAI`, `TRANSFER` (`TRANSFER` + `TRANSFER_BCA`), `QRIS`, and
**`PIUTANG`** (unpaid portion `max(0, total_amount − Σsale_payments.amount)` from `bon` and `dp` sales).

## Price audit governance (OWNER-only review & mark-read)
`PriceAuditController` manages `product_price_audits` created by POS cashier initial/override pricing, catalog edits,
and goods receipt margin warnings:
- `GET /price-audits` (permissions: `inventory_view`, `accounting_hub`, `dashboard`): lists audit entries and summary
  counts (`unread_owner_count`, `unreviewed_owner_count`, etc.).
- `POST /price-audits/{id}/review` (route permission `inventory_manage`, plus **controller check `role === 'OWNER'`**,
  HTTP 403 otherwise): marks an audit log reviewed/read and optionally updates the catalog `product_price` (subject to
  `minimumSellingPrice()` over `referenceHpp()`, logging an `owner_review_adjustment` audit row).
- `POST /price-audits/mark-read` (route permissions `inventory_view`, `accounting_hub`, `dashboard`, plus **controller
  check `role === 'OWNER'`**, HTTP 403 otherwise): marks one or all unread notifications as read by Owner.

## Fees and payment settings
- `payment_provider_settings` (bank and QRIS) is the only source of providers and fees. CRUD under
  `/settings/payment-providers` (writes need `role_settings`), cashier list `GET /pos/payment-options`.
- `CheckoutModal` loads `GET /pos/payment-options` each time it opens, shows the MDR preview from the same rows and
  sends only `provider_id`; the QRIS provider picker is shown for dynamic and static QRIS.
- Settings → "Metode Pembayaran" (`PaymentMethodsTab`) creates, toggles and deletes providers on the server and saves
  edited table cells on blur. `ob3_store_settings` no longer holds providers; `App.tsx` drops legacy
  `bank_providers`, `qris_providers`, `edc_settings` and `coa_receivable_account` when it loads the saved settings.

## Still client-side in POS
- Cart (`ob3_cart`) and on-screen totals (`calculateCartTotals`).
- Parked orders (`ob3_parked_orders`).
- Store settings (`ob3_store_settings`: receipt text, `default_purchase_ppn_percent`, `cash_drawer_limit`).
- Printing a cart or parked order before checkout builds a temporary receipt with a **random** `OB3-INV-…` number
  that is never saved.

The cash drawer is no longer client-side: the POS header shows the shift control (`CashShiftControl`): open shift with
a counted float, close shift with a counted drawer; the drawer amount shown is the `1-101` ledger balance
(see [domain-accounting.md](domain-accounting.md#cash-drawer-and-shifts)). The old `ob3_cash_drawer` counter is
removed on load.

## Known issues
1. A QRIS payment without a `reference` (static QRIS, or QRIS inside a split payment) is cashier-attested and not
   verified until bank reconciliation. Dynamic QRIS / Midtrans Snap is verified (settled, single use, amount).
2. `total_profit` ignores MDR fees.
3. Void has no period-lock check of its own. None is needed: the reversal is dated today and the engine's period
   lock applies to it, and only fully elapsed months can be closed.
