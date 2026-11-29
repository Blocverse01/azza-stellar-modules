# Runbook: GBP payouts with a Stellar leg

Covers Blockradar fiat payouts (GBP, also USD and CAD) over Noah's rails, including
the Stellar to Base float top-up, and notes on the Nuvion GBP rail. Every step is
based on code in this repository.

Golden rules, taken from the code:

- **Never pay twice.** The executor and the ops retry both look up the payout by its
  reference (`azza-brf-<transactionId>`) and by any stored Blockradar id before
  creating anything (`BlockradarFiatExecutor.ts` lines 240–275; `admin-retry.ts`).
  Do not create a payout by hand in the Blockradar dashboard for an order that has a
  reference, because the code cannot see payouts made outside it.
- **"Can't check" is not "not paid".** An unknown outcome is never refunded
  automatically. A payout is failed and refunded only on clear evidence
  (`BlockradarFiatReconcilerService.ts` lines 22–24 and 285–309).
- Refunds, retries and treasury top-ups move money. Get the owner's approval first.

## Identifiers

| Thing | Format | Code |
| --- | --- | --- |
| Payout reference | `azza-brf-<transactionId>` | `src/fx/blockradar-fiat/payout.ts` lines 18–24 |
| Float top-up swap reference | `azza-brf-float-<transactionId>` | `src/fx/blockradar-fiat/float-topup.ts` line 139 |
| Float top-up state | `metadata.blockradarFiat.floatTopUp` (`status` pending/confirmed/failed, `swapId`, `amount`, `baseUsdcAtStart`) | `float-topup.ts` lines 93–103 |
| Blockradar payout id | `metadata.blockradarFiat.blockradarTransactionId` | `BlockradarFiatExecutor.ts` |

## Configuration checklist

| Item | Where |
| --- | --- |
| DB flags `BLOCKRADAR_GBP_PAYOUTS` (and USD, CAD), `BLOCKRADAR_OFFRAMP_FLOAT_TOPUP` | `src/app/FeatureFlag/feature-flag-schema.ts` lines 81–88 |
| `BLOCKRADAR_PAYOUT_ALLOWLIST`: if non-empty, only listed phones (plus support numbers) can use the corridor | `src/fx/blockradar-fiat/flag.ts` lines 37–50 |
| `offramp-hot-wallet` platform address on Base and on Stellar | `src/runtime/platform-wallets.ts`; `float-topup.ts` lines 174–185 |
| `BLOCKRADAR_FLOAT_TOPUP_BUFFER_USDC` / `_TIMEOUT_MS` / `_POLL_MS` | `float-topup.ts` lines 142–154 |
| `BLOCKRADAR_GAS_*`, `BLOCKRADAR_GAS_BLOCK_PAYOUTS` | `offramp-gas.ts` lines 64–83 |
| `OPS_ACTION_SIGNING_PUBLIC_KEY` for signed ops retries | `src/fx/ops-signing/ed25519.ts` |
| Float top-up from Stellar runs on mainnet only | `float-topup.ts` line 180 |

## Scenario 1: "Blockradar payout float low"

The Base USDC float in the `offramp-hot-wallet` could not cover a quote or payout.

1. If the user's funds are on Stellar or another supported chain and
   `BLOCKRADAR_OFFRAMP_FLOAT_TOPUP` is on, the float top-up should cover it
   automatically. This alert after a top-up means the swap landed less than needed or
   the float was drained meanwhile.
2. Top up USDC on Base in the offramp hot wallet (owner approval needed).
3. The order was refused before a payout was created, so no double-pay risk. If the
   order is still open, use Scenario 4.

## Scenario 2: "Blockradar offramp float top-up failed"

| Reason | Meaning | Outcome |
| --- | --- | --- |
| `swap_quote_failed` | Blockradar would not quote the swap (gasless, then standard) | Payout failed, refund queued |
| `source_insufficient` | The source-chain `offramp-hot-wallet` (for example Stellar) does not hold the full swap amount | Payout failed, refund queued |
| `swap_rejected` | Swap execute rejected before processing | Payout failed, refund queued |
| `swap_failed` | Blockradar reports the swap failed | Payout failed, refund queued |
| `swap_timeout` | Swap or Base credit not seen within the timeout (20 min default) | Payout failed, refund queued |
| `unsupported_source` | No hot wallet or asset id for the source chain | Payout failed, refund queued |
| `uncertain: …` | The execute call errored and the swap may still settle | **No refund, no re-swap.** Treated as unknown outcome (Scenario 3) |

For refundable failures the executor returns a non-retryable
`BLOCKRADAR_FLOAT_TOPUP_FAILED` error (`BlockradarFiatExecutor.ts` lines 393–407),
and the payout manager (monorepo) fails the payout so the refund path runs.

Check after a `swap_timeout`: look up the swap by its reference in Blockradar. If it
did settle late, the USDC is now on Base and the source wallet is short by the same
amount; record it for treasury reconciliation.

## Scenario 3: Unknown outcome (payout or swap)

Signs: payout stuck in `pending` or `verifying`; logs "Blockradar reconcile lookup
failed"; a float top-up `uncertain` alert.

1. Do nothing for at least one reconciler cycle. `BlockradarFiatReconcilerService.sweep`
   runs every 5 minutes (monorepo `src/fx/fiat-payout/initialization.ts` lines 58–67).
2. It settles from Blockradar's own record: `complete` or `failed` once Blockradar
   shows the payout; if Blockradar has never shown it, it fails (and refunds) only
   after 30 minutes and at least 3 not-found observations.
3. If rate limits keep it from reading (logged with `rateLimited`), wait; the
   Blockradar API breaker opens for 30 s after 5 failures in 60 s.
4. For an `uncertain` swap: check the swap reference in Blockradar. If it succeeded
   and Base has the funds, use Scenario 4 to pay. If it failed, the order can be
   failed and refunded, with owner approval.

## Scenario 4: Retry a stuck cashout (ops-signed)

Route: `POST /api/ops/blockradar-cashouts/:transactionId/retry`
(`admin-retry.ts` lines 34–37). The request must carry an Ed25519 signature
(`x-ops-action-signature`) and admin id (`x-admin-id`) over a canonical JSON
assertion with action `blockradar-cashout-retry`, a timestamp no older than 60 s and
a single-use nonce (`src/fx/ops-signing/ed25519.ts`, `admin-retry-http.ts`).

What the retry does (`retryBlockradarCashoutWith`, from line 324):

- Takes a 120 s lock per transaction.
- Refuses if the payout is complete or refunded, a refund is already queued, the
  float top-up is still pending, or the float top-up failed.
- Returns `already_exists` if Blockradar already has a payout for the reference.
- Returns `insufficient_float` if Base USDC is below the debit amount.
- Otherwise re-quotes and executes, and reports `paid`.
- Each result is posted to ops ("Blockradar cashout admin retry").

## Scenario 5: Refunds

- A Blockradar payout that ends `failed` queues one `offramp-fiat-payout-refund`
  job (`confirmation.ts` lines 80–96). The `blockradarRefundQueued` marker stops a
  second refund.
- The refund job sends the user's USDC back from the hot wallet; it is monorepo only
  (`src/app/crypto-payouts-v2`).
- The user gets `blockradarFailureCopy` ("Your balance is being refunded",
  `confirmation.ts` lines 68–78).
- To confirm a refund for a specific order: check `blockradarRefundQueued` in the
  payout metadata, then the crypto payout job and the on-chain refund transaction.

## Scenario 6: Gas alerts (Base)

- "warn": top up ETH on the Base master wallet soon.
- "critical": top up now. If `BLOCKRADAR_GAS_BLOCK_PAYOUTS=true`, new payouts are
  refused with "Our payout partner is temporarily unavailable" until it recovers.
- A "recovery" message is sent when the level returns to ok.

## Scenario 7: Payout parked for low liquidity

Ops sees "Payout parked: low liquidity". The low-liquidity service holds the payout
and can re-queue it when the hourly liquidity report sees the provider recovered
(`src/app/alerts/liquidity.ts` line 163, `LowLiquidityRetryService.ts`). Follow the
"retried", "blocked" or "completed" alerts that follow.

## Nuvion GBP

`NuvionExecutor` requires a GBP bank beneficiary with account number, holder name
and sort code, within the provider's limit (`NuvionExecutor.ts` lines 150–215).
Failures come back as provider validation or API errors through the same payout
manager. The Nuvion client is configured from `NUVION_*` variables, including
`NUVION_WEBHOOK_SECRET` (`src/fx/nuvion/integration.ts` line 12).

## Evidence for a single payout

To show one payout end to end, collect:

1. The user's crypto debit to the `offramp-hot-wallet` (Stellar transaction hash;
   `offrampAwaitingCryptoDebit.cryptoTransactionStatus = SUCCESS`).
2. The float top-up swap: `floatTopUp.swapId` and the source-chain transaction; the
   Base credit to the hot wallet.
3. The Blockradar payout id and its final status.
4. The fiat payout transaction row with provider attempts.
5. Logs: "Blockradar float top-up …" and "Blockradar payout already exists" lines
   in Better Stack (retention is short; export promptly).
