# Alerts and monitoring catalog

This lists only alerts and monitors that exist in the code. "Ops alert" means a
message sent with `sendTechnicalIssueAlert` to Azza's internal ops WhatsApp line
(the sender itself is monorepo only: `src/app/support/whatsapp.ts`). Line numbers
refer to files in this repository unless marked "monorepo only".

Snapshot: `Azza-whatsapp-bot` `main` at `feaeabac0ed8`, 29 Nov 2026.

## Summary against the requested categories

| Category | In code? | Where |
| --- | --- | --- |
| Liquidity (fiat provider balances) | Yes, ops alert, hourly | §1 |
| Low float (Blockradar payout float on Base) | Yes, ops alert on refusal | §2 |
| Swap failures (Stellar to Base float top-up) | Yes, ops alert | §3 |
| Stranded payouts | Partly: ops alert for **partner** withdrawals only; Blockradar GBP payouts are auto-reconciled without an alert | §4 |
| Gas (Base master and offramp wallet ETH) | Yes, ops alert, every 15 min and before each payout | §5 |
| Provider health score and circuit breaker | Yes, as routing logic and logs/metrics; **no ops alert** | §6 |
| Savings reconciliation | Job exists (every 10 min); **exception lists are not alerted** | §7 |
| Savings low funds (treasury shortage) | Yes, ops alert | §8 |
| Utilization guard | Yes, as a withdrawal guard; **no alert** | §9 |
| Savings stage failures | Yes, ops alert | §10 |

### Missing from the code

- No ops alert when `SavingsReconciliationJob` finds `missingPositions`,
  `strandedUserStellarUsdc`, `sourceWithoutCredit` or `creditWithoutStake`. They are
  only in the job result (visible in Bull Board).
- No alert when the Blend pool utilization guard delays withdrawals.
- No alert on a provider circuit breaker opening (fiat router or Blockradar API
  breaker). They log and record metrics only.
- No low-balance alert for the Stellar XLM fee payer. A short balance blocks new
  savings quotes with an error (`SavingsFeeService.ts` line 100) but does not page.
- No stranded-payout alert for Blockradar GBP/USD/CAD cashouts. The 5-minute
  reconciler settles them silently.
- No alert when the Stellar `offramp-hot-wallet` USDC balance is low. It only shows
  up as a `source_insufficient` float top-up failure (§3).
- The hourly liquidity report does not include Blockradar fiat or Nuvion balances
  (§1).
- No uptime monitors or heartbeats are defined in code. Logs ship to Better Stack
  (`src/resources/logger/logtail.ts`), but no Better Stack monitors, heartbeats or
  dashboards are configured from this codebase.

## 1. Hourly liquidity report

- Code: `src/app/alerts/liquidity.ts`, `handleHourlyLiquidityReport` (from line 160),
  alert sent at line 212. Schedule `0 * * * *` at lines 115–124.
- Providers checked: PalmPay, SafeHaven MFB, Nomba, Brails, HoneyCoin, Payd
  (provider list from line 47). Thresholds use `checkProviderLowLiquidity` in
  `src/app/alerts/liquidity-utils.ts`.
- Fires when a "hot" provider is low or its balance read fails, or when there is no
  hot provider and a "warm" one is low or failing.
- Not Stellar-specific. Listed because it is the existing payout liquidity alert.

## 2. Blockradar payout float low

- Code: `src/fx/blockradar-fiat/float-alerts.ts` line 17 (`alertPayoutFloatLow`).
- Trigger: Blockradar refuses a USD/CAD/GBP payout for insufficient balance
  (`BlockradarFiatExecutor.ts` line 496).
- Message: "Blockradar payout float low … Top up USDC on Base in the offramp hot wallet."
- Cooldown: 30 minutes per environment and sender (lines 7–9, Redis `SET NX EX`).

## 3. Float top-up (Stellar to Base swap) in progress and failed

- In progress: `float-alerts.ts` line 46 (`alertFloatTopUpInProgress`), sent after a
  swap is executed (`float-topup.ts` line 749).
- Failed: `float-alerts.ts` line 70 (`alertFloatTopUpFailed`). Sent by the `fail`
  helper in `ensureOfframpFloatForPayout` (`float-topup.ts` lines 512–537) for
  reasons `swap_failed`, `swap_timeout`, `swap_quote_failed`, `swap_rejected`,
  `source_insufficient` and `unsupported_source`, and separately for an `uncertain:`
  execute outcome (lines 721–741).
- The failed message states "No Blockradar payout was created. User refund has been
  queued." The user's phone is masked to the last 4 digits (`maskPhoneLast4`, line 11).
- No cooldown: one alert per affected order.

## 4. Stranded payouts

- **Partner withdrawals** (crypto payouts to partner wallets, not GBP cashouts):
  `src/app/partner/payout-reconciliation.ts` line 19 (`sweepStrandedPartnerPayouts`),
  alert at line 43. A withdrawal in `processing` for more than 15 minutes
  (line 10) is reported. It deliberately does not auto-resolve. Runs every 15 minutes
  (monorepo only: `src/background-processing/single-instance-workers.ts` lines 518–523).
- **Blockradar fiat cashouts**: no alert. `BlockradarFiatReconcilerService.sweep`
  settles in-doubt payouts every 5 minutes (monorepo only:
  `src/fx/fiat-payout/initialization.ts` lines 58–67) and logs failures with
  `Effect.logWarning` (`BlockradarFiatReconcilerService.ts` around line 350).
- **Admin retry result**: `float-alerts.ts` line 99 (`alertBlockradarCashoutRetry`)
  reports the outcome of each ops-signed cashout retry.
- **Low-liquidity parking**: when a payout is parked because the chosen provider is
  short, `LowLiquidityRetryService` sends "Payout parked", "blocked", "retried" and
  "completed" alerts (`src/fx/fiat-payout/low-liquidity/LowLiquidityRetryService.ts`
  lines 142–178 for messages; sent at lines 245, 277, 529 and 590; wired to
  `sendTechnicalIssueAlert` in `low-liquidity/integration.ts` lines 466–467).

## 5. Gas (Base)

- Code: `src/fx/blockradar-fiat/offramp-gas.ts`.
- What it watches: native ETH on the Base master wallet (pays gas for gasless USDC
  sends) and the Base offramp hot wallet (lines 193–245).
- Levels: warn below 0.001 ETH, critical below 0.0001 ETH by default (lines 52–53),
  overridable with `BLOCKRADAR_GAS_*` variables (lines 64–83).
- Alerts: warn, critical and recovery messages (`formatGasAlertMessage`, line 152),
  sent at line 265 with a 1-hour cooldown per level (line 54, `decideGasAlert` line 123).
- Monitor: `runOfframpGasMonitor` (line 357), every 15 minutes (monorepo only:
  `single-instance-workers.ts` lines 750–762).
- Before each payout: `checkOfframpGasBeforeExecute` (line 323) alerts if the master
  is critical, and blocks the payout only when `BLOCKRADAR_GAS_BLOCK_PAYOUTS=true`.
- There is no Stellar XLM gas alert (see "Missing").

## 6. Provider health and circuit breaker

- Fiat routing health score: `src/fx/fiat-payout/provider-router/ProviderRouterService.ts`
  lines 377–416. Unhealthy below 50% success rate or more than 5 consecutive failures
  (`constants.ts` lines 19–20).
- Circuit breaker: `src/fx/fiat-payout/provider-router/CircuitBreakerService.ts`.
  Opens at 5 failures, closes after 3 successes, backoff 1 to 30 minutes
  (`constants.ts` lines 183–189). State changes are recorded as metrics
  (`CircuitBreakerService.ts` line 132; the metrics module is monorepo only).
- Blockradar API breaker: `src/app/Blockradar/BlockradarCircuitBreaker.ts`. Opens for
  30 s after 5 failures within 60 s and writes an error log (lines 26–34).
- None of these send an ops alert.

## 7. Savings reconciliation

- Code: `src/fx/savings/reconciliation/SavingsReconciliationJob.ts` line 28.
- Schedule: every 10 minutes, `immediately: true` (monorepo only:
  `single-instance-workers.ts` lines 550–556).
- Returns: recovered and re-queued attempts, `sourceWithoutCredit` (line 587),
  `creditWithoutStake` (line 596), expired reservations (lines 606–633),
  `missingPositions` and `strandedUserStellarUsdc` (lines 786–836), treasury
  accounting totals (lines 947–950).
- Alerting: none for these lists. The worker sends user notifications for
  recovered stakes and withdrawals only (monorepo only:
  `single-instance-workers.ts` lines 564–583).

## 8. Savings treasury low funds

- Code: `src/app/alerts/savings.ts` line 12 (`sendSavingsTreasuryShortageAlert`).
- Trigger: a withdrawal confirmation finds that the destination
  `savings-hot-wallet` cannot cover it (`src/fx/savings/index.ts` lines 827–835).
- Message includes network, balance, reserved, unreserved, required and shortfall.
- Cooldown: 15 minutes per environment, pool and network (lines 9 and 16), across
  concurrent withdrawals. The lock is released if sending fails so a later attempt
  can retry.

## 9. Utilization guard

- Code: `src/fx/savings/domain/UtilizationGuardService.ts`, threshold 0.85 (line 4).
- Used at withdrawal quote (`index.ts` line 577) and before unstaking
  (`queue/worker.ts` line 561). At or above the threshold the withdrawal is delayed
  and rechecked every 5 minutes, up to 60 minutes.
- No alert.

## 10. Savings stage failures

- Terminal deposit failure: `src/fx/savings/shared/deposit-failure.ts` builds a
  `supportAlert`; sent from webhook handling at `src/runtime/blockradar-webhook.ts`
  line 108, and from queue results (monorepo only: `src/background-processing/workers.ts`
  lines 732–733).
- Withdrawal failures with a `supportAlert` (wallet record missing, build or simulate
  failure, XLM or USDC fee cap exceeded, stale-sequence retries exhausted, signing
  rejected, sweep or payout retries exhausted): `src/fx/savings/queue/worker.ts`
  lines 583, 649, 694, 715, 768, 858, 875, 1045, 1129 and 1153.
- Withdrawal failed after provider submission: `blockradar-webhook.ts` lines 1219
  and 1256.

## Related alerts in the same files (not savings or GBP)

`src/runtime/blockradar-webhook.ts` also alerts on offramp crypto-debit webhook
mismatches (lines 944, 952, 997, 1005) and on incentives and Weekend Wager
settlement failures (lines 691, 717, 1061, 1091).
`src/fx/cross-border/payout/complete.ts` lines 41–50 alerts when a cross-border
order loses money.
