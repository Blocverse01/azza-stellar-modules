# Runbook: Azza Savings on Blend v2

For engineers on call for the savings pipeline. Every step is based on the code in
this repository. Where a step needs a tool that lives outside this repo (Bull Board,
the database, the Blockradar dashboard), it says so.

Golden rules, taken from the code's own design:

- Never resubmit a Stellar transaction by hand while an attempt is `submitted` or
  `reconciling`. The reconciliation job resolves it by its immutable reference
  first (`SavingsReconciliationJob.ts` lines 156–445). Resubmitting could stake or
  withdraw twice.
- The user's Stellar address should stay **deactivated** on Blockradar between
  operations. The workers and the reconciliation job enforce this
  (`ensureWalletDeactivated`, `worker.ts` line 124; reconciliation lines 664–780).
- Moving treasury funds is a money move. Get the owner's approval first.

## Configuration checklist

| Item | Where it is read |
| --- | --- |
| `BLEND_POOL_ID`, `SOROBAN_RPC_URL` | `PoolPositionService.ts` line 22, `BlendV2Service.ts` line 90 |
| `BLEND_SAVINGS_MAINNET_ENABLED` (mainnet gate) | `domain/savings-network-policy.ts` |
| Feature flags `BLEND_SAVINGS`, `BLEND_SAVINGS_WITHDRAWALS` (DB flags) | `src/app/FeatureFlag/feature-flag-schema.ts` lines 78–79 |
| `BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM`, `BLEND_SAVINGS_MAX_WITHDRAWAL_FEE_XLM` | `index.ts` lines 114–125, `worker.ts` lines 481–489 |
| `savings-hot-wallet` platform address on Stellar and on each source or destination chain | `src/runtime/platform-wallets.ts`, `index.ts` lines 158–176 and 272–300 |
| Stellar master fee payer with XLM | `SavingsFeeService.ts` lines 90–110 |

If the Stellar `savings-hot-wallet` platform address is not configured, savings
requests are refused with "Stellar savings treasury is not configured"
(`index.ts` line 512). Configure it before enabling the flags in an environment.

## Scenario 1: "Azza Savings treasury low funds" alert

Source: `src/app/alerts/savings.ts`. Sent when a withdrawal confirmation finds the
destination treasury cannot cover it.

1. Read the alert: network, treasury balance, reserved, required and shortfall.
2. The user's withdrawal was **not** confirmed and their funds stay in Blend (the
   alert says so). No user funds are at risk.
3. Top up USDC in the `savings-hot-wallet` on the named network by at least the
   shortfall (needs owner approval: it is a money move).
4. Ask the user to request the withdrawal again. Further alerts for that network are
   suppressed for 15 minutes.

## Scenario 2: A deposit is stuck

Look up the operation in `savings.savings_ledger` and its attempt rows in
`savings.savings_source_debit_attempts`, `savings.savings_stellar_credit_attempts`
and `savings.savings_stake_attempts` (`src/db/schema/savings.ts`).

| Status | Meaning | What happens automatically | What to do |
| --- | --- | --- | --- |
| `source_debit_pending` / attempt `submitted` | Waiting for Blockradar to confirm the source debit | Webhook or reconciliation | Wait one reconciliation cycle (10 min). Check the attempt reference in Blockradar. |
| `source_debited`, no Stellar credit | Appears in `sourceWithoutCredit` | Readiness rechecks every 30 s (`queue/integration.ts` line 16) | Check the user's Stellar address exists and the Stellar `savings-hot-wallet` has USDC. |
| `stellar_credited`, no stake | Appears in `creditWithoutStake` | Stake retries; stale sequence rebuilds up to 4 more times | If the stake attempt failed terminally, the user is told and ops gets a `supportAlert`. USDC is on the user's Stellar address. |
| Attempt `created` for more than 15 min | Lost queue job | Re-queued by reconciliation (from line 446) | None. |
| Attempt `reconciling` | Signing outcome unknown | Reconciliation looks up the reference on Blockradar | Do not resubmit. |

Terminal deposit failures send the user a message and ops a `supportAlert`
(`src/fx/savings/shared/deposit-failure.ts`).

## Scenario 3: A withdrawal is stuck

| Status | Meaning | Automatic handling | Action |
| --- | --- | --- | --- |
| `liquidity_pending` | Pool utilization at or above 85%, or Blend refused for liquidity | Rechecked every 5 min; expires after 60 min (`queue/liquidity-timeout.ts`) | Check pool utilization (`PoolPositionService.readPool`). Tell the user it is delayed by pool liquidity. |
| `unstake_pending` | Blend withdraw built or submitted | Reconciliation resolves submitted or ambiguous attempts | Do not resubmit. Fee cap breaches fail the withdrawal with a `supportAlert`. |
| `fee_collection_pending` | Collecting the USDC fee on Stellar | Reconciliation retries unresolved fee attempts (lines 275–330) | Check the user's Stellar USDC balance. |
| `stellar_sweep_pending` | Moving USDC from user's Stellar address to the Stellar treasury | Reconciliation (lines 333–390) | If retries are exhausted ops gets a `supportAlert`; funds are still on the user's Stellar address. |
| `destination_payout_pending` | Treasury paying the user on Base or Solana | Reconciliation (lines 393–445) | If retries are exhausted ops gets a `supportAlert`; check the destination treasury balance. |

## Scenario 4: Reconciliation exceptions

The reconciliation job returns, but does not alert on, `missingPositions` and
`strandedUserStellarUsdc`. Check the latest `savings.reconciliation` job result in
Bull Board (monorepo dashboard) at least daily until an alert is added.

- `missingPositions`: an active savings account whose Stellar address shows no Blend
  position. Ambiguous RPC reads are never counted (lines 829–835). Compare with the
  ledger and the address's on-chain history before acting.
- `strandedUserStellarUsdc`: USDC sitting on a user's Stellar address after a credit.
  Usually a stake that has not landed or a sweep that failed. Check the related
  operation or withdrawal.

## Scenario 5: Fee payer short of XLM

New quotes fail with a savings-unavailable error when the fee payer cannot cover
the fee cap (`SavingsFeeService.ts` line 100; `index.ts` line 522 for the Stellar
treasury). There is no alert. Top up XLM on the Stellar master fee payer (owner
approval needed).

## Useful entry points

- Public API of the module: `src/fx/savings/index.ts` (`prepareDeposit`,
  `confirmDeposit`, `prepareWithdrawal`, `confirmWithdrawal`, `getBalance`,
  `handleProviderEvent`, `runSavingsReconciliation`).
- Testnet end-to-end harness: `docs/savings/testnet-e2e.md`,
  `tests/savings-testnet/deposit.e2e.test.ts`.
- DB constraint tests: `tests/savings-db/withdrawal-constraints.sql`.
