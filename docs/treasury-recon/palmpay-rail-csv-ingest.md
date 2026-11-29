# PalmPay rail statement CSV ingest

PalmPay full ledger for treasury recon is **CSV / statement ingest** — not a vendor list API, and not an Azza-keyed status poll labeled as full ledger. Product lock: Wave A2 addendum (17 Sep 2026).

## API gap (in-repo)

`src/fx/palmpay/` exposes create payout, `queryPayStatus(orderId)`, and merchant balance only. There is no list/history/statement endpoint in code or open vendor docs. Azza-keyed `queryPayStatus` is a **supplement**, not this ingest path, and must not be labeled a full payout pull.

Persist uses the same `RailStatementStore` upsert as SafeHaven / HoneyCoin: unique `(rail, source, provider_row_id)` with `rail=palmpay`, `source=statement`. Raw pages + per-row `payloadHash` are stored; batch `retainUntil` is ≥24 months. No cache wipe. No PalmPay HTTP calls.

Admin/elevatedAdmin trigger (same Daily money check gate as SafeHaven / HoneyCoin):

`POST /api/liquidity-tracking/admin/palmpay-rail-statement-ingest`

JSON body (10MB Express limit; CSV text capped at 8MB):

```json
{
  "reconDate": "2026-09-17",
  "csvText": "Order ID,Order No,...\n..."
}
```

`csv` is accepted as an alias for `csvText`. `reconDate` is optional and defaults to today in `Africa/Lagos`. Window on the batch is Lagos `reconDate` + T+1 lookback (`fromDate = D-1`, `toDate = D`). All parsed CSV rows are persisted (matcher already windows by occurred-at).

Ops UI file upload is a follow-up. Multipart is not wired on this route.

## Expected columns

No in-repo PalmPay merchant-dashboard statement sample exists. Column aliases come from the payout/query schema in `src/fx/palmpay/` (`orderId`, `orderNo`, `sessionId`, `amount`, `orderStatus`, `createdTime`, `completedTime`, payee fields) plus common Title Case export labels. Azza-side audit CSVs (`palmpay-payouts-verify-*`) are **not** merchant statements and were not used as the header source.

Fixture files under `__tests__/unit/fx/treasury-recon/fixtures/palmpay-example-*.csv` are **example-only**.

Header matching is case-insensitive and ignores spaces, underscores, hyphens, and slashes. At least one identity column is required.

| Canonical field | Accepted headers (examples) | Stored as |
|---|---|---|
| `orderId` | Order ID, Merchant Order ID, Reference, Payment Reference | `paymentReference` (Azza `idempotentKey`) |
| `orderNo` | Order No, PalmPay Order No, Transaction ID | `providerRowId` and `sessionId` |
| `sessionId` | Session ID, NIBSS Session ID | `sessionId` fallback if `orderNo` is blank |
| `amount` | Amount, Amount (NGN), Order Amount | `amountNative` (NGN) |
| `amountKobo` | Amount (Kobo), Amount in Kobo | `amountNative` after `/100` |
| `status` | Order Status, Status | `status` (`2` → `success`) |
| `createdTime` / `completedTime` | Create Time, Completed Time, Transaction Date | `providerOccurredAt` |
| `fee` / `feeKobo` | Fee, Fee (Kobo) | `feesNative` |
| `payeeName` | Payee Name, Beneficiary Name | `creditAccountName` |
| `payeeAccountNumber` | Payee Bank Acc No, Account Number | `creditAccountNumber` |
| `payeeBankCode` | Bank Code, Payee Bank Code | `destinationInstitutionCode` |
| `remark` | Remark, Narration | `narration` |
| `currency` | Currency | `currency` (default `NGN`) |

`sessionId` prefers `orderNo` because Azza’s live payout + webhook path stores `providerTransactionId = orderNo`. CSV Session ID is kept on the raw row and used when Order No is missing.

Amounts default to NGN major units (merchant statement). Use an explicit kobo header to convert.

Naive timestamps without a timezone are interpreted as `Africa/Lagos`. Epoch millis/seconds and ISO strings are also accepted.

## Out of scope

Matcher, Ops UI upload, Blockradar, Nuvion/Brails, vendor list API, status poll as ledger, merge, deploy.
