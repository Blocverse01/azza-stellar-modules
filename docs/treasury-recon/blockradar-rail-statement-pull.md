# Blockradar rail statement pull (SE-TR-BR-1)

Full crypto withdrawal/deposit ingest for treasury recon. Persist is the same upsert path as SafeHaven/HoneyCoin (`treasury_rail_ingest_batches` + `treasury_rail_statement_rows`, unique `(rail, source, provider_row_id)`, `rail=blockradar`). No cache wipe. No new secrets. Uses existing `BLOCKRADAR_MASTER_WALLET_API_KEY`.

Admin/elevatedAdmin trigger:

`POST /api/liquidity-tracking/admin/blockradar-rail-statement-pull`

Body (optional): `{ "reconDate": "YYYY-MM-DD" }` — Lagos calendar day. Default is today in `Africa/Lagos`. Window is `reconDate` + T+1 lookback (`fromDate = D-1`, `toDate = D`).

## API endpoints (master key)

Base: `https://api.blockradar.co/v1`. Header: `x-api-key` = `BLOCKRADAR_MASTER_WALLET_API_KEY`.

| Call | Path | Query |
|---|---|---|
| List wallets | `GET /wallets` | `page` (1-based), `pageSize` (default 50, max 100) |
| List wallet txs | `GET /wallets/{walletId}/transactions` | same |
| List address txs | `GET /wallets/{walletId}/addresses/{addressId}/transactions` | same |

Paging stops on an empty/short page, known `totalPages`, or 200 pages. Newest-first is assumed (same as existing `getMasterWalletTransactions` / `getAddressTransactions`). A 404 on `GET /wallets` is treated as “list not available”; configured Azza wallets are still scanned. **HTTP 401 fails closed** (`AUTH_FAILED` / `BLOCKRADAR_AUTH_FAILED`) — the key may be stale. This pull does not rotate secrets and does not retry 401 as rate-limit.

## Wallets scanned

For every chain in `blockchainsEnabledOnBlockradar` that has a non-empty master wallet id:

1. Master wallet transactions (`role=master-wallet`)
2. `onramp-payout` platform address transactions (when an address id is configured)
3. `offramp-hot-wallet` platform address transactions (when an address id is configured)

Empty Arc/Stellar ids are skipped. Rows are date-filtered to the Lagos window, then deduped by Blockradar `id` before persist. Unmatched provider rows stay in the statement for `RailStatementMatchService` (soft matches remain propose-only).

## Hard match keys

| Statement field | Blockradar field | Azza counterpart |
|---|---|---|
| `providerRowId` | `id` | upsert identity; webhook `data.id` |
| `paymentReference` | `reference` | `crypto_payout_v2.id` (`azza-pay…`), `offramp-{offramp_awaiting_crypto_debit.id}`, savings/swap/agent references sent on withdraw |
| `sessionId` | `hash`, else `id` | `crypto_payout_v2.payout_transaction_hash`; offramp success stores hash on `crypto_transaction_id`; fail paths store Blockradar `id` |

Matcher already live: `paymentReference` ↔ Azza `idempotentKey`; `sessionId` ↔ `providerTransactionIds`. Soft amount/destination/time stays propose-only.

## Out of scope

Ops UI, PalmPay, matcher rule changes, daily scheduler, merge, deploy, Arc webhook settle fix.
