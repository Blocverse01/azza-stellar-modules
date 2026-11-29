# SE-TR-RAIL-3 — canonical matcher

`RailStatementMatchService` / `RailStatementMatchJob` is the **only** hard/soft/T+1
rule engine. Ops #99 is a persist + UI wrapper.

## Which job opens exceptions

1. **This bot job decides candidates**
   - `POST /api/liquidity-tracking/rail-match` (FE_API_TOKEN)
   - `runRailStatementMatchJob` → `matchForLagosDay`
   - Persists `treasury_rail_match_artifacts`
   - Soft rows stay `proposed` (`autoClosed: false`). Never `explained`.
   - A successful SafeHaven pull (daily job or Admin HTTP) chains this job for
     that Lagos `reconDate` + `rail=safehaven`. Pull failure does not match.

2. **Ops `runRailMatch` materializes Daily money check rows**
   - Ops tRPC `treasuryException.runRailMatch` (elevatedAdmin)
   - Calls this API (preferred) or reads `open_exception` artifacts
   - Inserts `unmatched_provider_payout` / `unmatched_azza_payout` / `dual_rail_success`
   - Soft-accept opens `investigating`, never auto-`explained`
   - The bot does not write `treasury_exceptions`. Ops has no inbound bot hook;
     Finance/Admin Run rail match (or a later Ops cron) inserts the rows.

Do not copy `match.ts` into Ops.
