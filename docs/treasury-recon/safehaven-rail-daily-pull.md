# SafeHaven rail statement daily pull

Daily ingest of SafeHaven `GET /transfers` + `GET /accounts/{id}/statement` for treasury recon. Persist is the #490 upsert path (unique `(rail, source, provider_row_id)`). No cache wipe. No money-moving endpoints (`POST /transfers` is never called).

Accounts:

| Role          | NUBAN (last4)                     | Pull                                                                     |
| ------------- | --------------------------------- | ------------------------------------------------------------------------ |
| `payout_main` | ••••6117                          | Outwards transfers (existing) + statement (existing) + Inwards transfers |
| `collection`  | ••••6023 (USEAZZA, SafeHaven MFB) | Statement + Inwards transfers                                            |

Collection `accountId` comes from `SAFEHAVEN_COLLECTION_ACCOUNT_ID` when set, otherwise `GET /accounts` lookup by NUBAN. If still unset, collection ingest is skipped with a warn log; the payout pull still runs.

Rows carry debit/credit NUBANs, narration, `paymentReference`, `sessionId`, amount, timestamp, and `raw_payload.azzaAccount` (`role`, `accountId`, `accountNumberLast4`) so Ops provider-ledger can tag which Azza account a row belongs to. Inwards counterparty name is stored in `credit_account_name` (sender). Account numbers in logs are last4 only.

Daily money check (`RailStatementMatchService`) still matches **payout-account outwards/debits only**. Collection rows and inwards credits are ingested but scoped out of payout↔rail exceptions.

Admin/elevatedAdmin can still trigger the same pull on demand:

`POST /api/liquidity-tracking/admin/safehaven-rail-statement-pull`

## Schedule

|                |                                                                   |
| -------------- | ----------------------------------------------------------------- |
| Cron           | `15 0 * * *`                                                      |
| Timezone       | `Africa/Lagos` (WAT, UTC+1, no DST)                               |
| Clock time     | **00:15 Africa/Lagos** every day                                  |
| UTC equivalent | 23:15 UTC the previous calendar day                               |
| `reconDate`    | **previous completed Lagos day**                                  |
| Window         | Lagos `reconDate` + T+1 lookback (`fromDate = D-1`, `toDate = D`) |

The tick is after Lagos midnight so yesterday is closed. Example: a 00:15 WAT tick on 18 Sep 2026 pulls `reconDate=2026-09-17` (`fromDate=2026-09-16`, `toDate=2026-09-17`).

Scheduler id: `safehaven-rail-statement-daily-pull` (BullMQ `upsertJobScheduler`, single-instance). Does **not** fire on process start.

## Feature flag

`TREASURY_RECON_ENABLED` — default **OFF** (missing row = false).

The scheduler is always registered. The worker no-ops and logs `TREASURY_RECON_ENABLED_off` until TC flips the flag. The Admin HTTP trigger is unflagged (dogfood).

## After-pull match (SE-TR-CLEAN-2)

A successful pull (daily job or Admin HTTP) runs `runRailStatementMatchJob` for
the same Lagos `reconDate` and `rail=safehaven`. Artifacts land in
`treasury_rail_match_artifacts`. Soft proposals stay `proposed` and are never
auto-explained.

Ops Daily money check Exceptions are inserted by Ops `runRailMatch`
(`treasuryException.runRailMatch` elevatedAdmin tRPC in azza-operations #99):
it calls `POST /api/liquidity-tracking/rail-match` or reads `open_exception`
artifacts. The bot does not write `treasury_exceptions`.

Admin pull response may include a `match` count summary. Match failure does
not fail the pull.

## Out of scope

PalmPay, HoneyCoin, Blockradar, Nuvion/Brails, flag flips, deploy.
