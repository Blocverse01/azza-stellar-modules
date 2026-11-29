# Architecture: Azza on Stellar

This document describes how the code in this extract moves money on and around
Stellar. Every statement points at the file that implements it. Paths are relative
to the repository root. "Monorepo only" marks code that runs in production but is
not part of this extract (it is stubbed here).

## 1. Building blocks

| Component | What it does | Code |
| --- | --- | --- |
| Blockradar master wallets | Custodial wallets per chain. Azza holds one master wallet per network and derives one address per user. All on-chain sends, swaps and Stellar signing go through Blockradar's API. | `src/app/Blockradar/BlockradarMasterWalletApiClient.ts`, `src/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients.ts` |
| Stellar assets | XLM, USDC and EURC on Stellar, with issuer addresses. | `src/resources/web3/core/tokens.ts`, `src/app/AzzaWalletManager/providers/blockradar/resources/assets.ts` |
| Platform wallets | Named Azza-owned addresses per network: `offramp-hot-wallet`, `onramp-payout`, `savings-hot-wallet` and others. IDs are placeholders in this extract. | `src/runtime/platform-wallets.ts` |
| Blend v2 pool | The Blend lending pool that savings deposits go into, selected by `BLEND_POOL_ID`. Reads go through Soroban RPC (`SOROBAN_RPC_URL`). | `src/fx/savings/integrations/BlendV2Service.ts`, `src/fx/savings/domain/PoolPositionService.ts` |
| Savings ledger | Postgres tables for savings accounts, operations, withdrawals, per-stage attempts and mutation leases. | `src/db/schema/savings.ts`, `src/fx/savings/domain/SavingsLedgerService.ts`, `drizzle/0058`–`0068` |
| Job queues | BullMQ queues, one per savings stage, plus scheduled reconciliation and monitors. | `src/fx/savings/queue/worker.ts`, `src/fx/savings/queue/integration.ts` |
| Fiat payout pipeline | Generic payout transaction manager with provider executors, routing, verification and webhooks. Only the Blockradar and Nuvion executors and the router are in this extract. | `src/fx/fiat-payout/**` |
| Ops alerts | `sendTechnicalIssueAlert` posts a message to Azza's internal ops WhatsApp line. | `src/app/support/whatsapp.ts` (monorepo only, stubbed) |

## 2. Savings on Blend v2

### Custody model

Each user gets their own Blend position, held by their own Blockradar-managed
Stellar address. Azza does not pool user funds into one Blend position. The user's
Stellar address signs the Blend `submit` call; an Azza-owned Stellar master wallet
pays the network fee by wrapping the signed transaction in a fee-bump envelope.

- Inner signature by the user's address (Blockradar `signOnly`), outer fee-bump by
  the master fee payer (`signMasterAndBroadcast`): `src/fx/savings/queue/worker.ts`
  lines 133–179 (`submitSponsored`), `src/fx/savings/integrations/StellarSigningService.ts`,
  `src/fx/savings/integrations/StellarFeeSponsorshipService.ts`.
- Fee caps in XLM (`BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM`, `BLEND_SAVINGS_MAX_WITHDRAWAL_FEE_XLM`)
  are checked before submission: `worker.ts` lines 481–489 and 166–168.
- The user's Stellar address is kept deactivated on Blockradar between operations
  (`ensureWalletDeactivated`, `worker.ts` line 124), and reactivated only
  during the readiness step.

### Funding routes

`findSource` in `src/fx/savings/index.ts` (from line 207) looks for a USDC balance
that covers the deposit plus fee on any supported network:

- **`stellar_direct`**: the user already holds USDC on Stellar. Only the USDC fee
  is debited (to the fee payer), and the user's own USDC is staked.
- **`inventory`**: the user's USDC is on another chain (for example Base). The
  principal plus fee is debited to Azza's `savings-hot-wallet` on that chain, and
  Azza's `savings-hot-wallet` on Stellar sends the same USDC amount to the user's
  Stellar address from its own inventory. The user's Stellar address then stakes.

### Deposit flow

```mermaid
sequenceDiagram
    autonumber
    participant U as User (WhatsApp)
    participant API as savings/index.ts
    participant Q as Savings queues (worker.ts)
    participant BR as Blockradar
    participant HW as savings-hot-wallet (Stellar)
    participant SA as User Stellar address
    participant BL as Blend v2 pool (Soroban)

    U->>API: prepareDeposit (amount)
    API->>API: findSource: pick route, quote fee, check XLM fee payer, KYC, flags
    U->>API: confirmDeposit (within 10 min)
    API->>Q: enqueue source-debit
    Q->>BR: withdraw from user source address (principal+fee or fee only)
    BR-->>Q: status / webhook (blockradar-webhook.ts)
    Q->>Q: readiness: provision or activate user Stellar address
    alt inventory route
        Q->>HW: stellar-credit: send USDC to user Stellar address
        HW-->>SA: USDC
    end
    Q->>BL: stake: build Blend submit (supply collateral)
    Q->>BR: signOnly (user address), fee-bump, signMasterAndBroadcast
    BR-->>BL: transaction on Stellar
    BR-->>Q: signed.success / signed.failed webhook
    Q-->>U: "USDC is now earning yield"
```

Stage code, all in `src/fx/savings/queue/worker.ts`:

| Stage | Function | Line |
| --- | --- | --- |
| source-debit | `processSourceDebit` | 195 |
| readiness | `processReadiness` | 267 |
| stellar-credit | `processStellarCredit` | 372 |
| stake | `processStake` | 445 |

Deposit operation statuses (`savings_ledger_status`, `src/db/schema/savings.ts`
lines 29–40) are `awaiting_confirmation`, `address_preparation_pending`,
`source_debit_pending`, `source_debited`, `stellar_credit_pending`,
`stellar_credited`, `stake_pending`, `active`, `cancelled` and `failed`. Withdrawal
statuses (lines 62–72) are `awaiting_confirmation`, `liquidity_pending`,
`unstake_pending`, `fee_collection_pending`, `stellar_sweep_pending`,
`destination_payout_pending`, `completed`, `cancelled` and `failed`. Transitions are
guarded in `SavingsLedgerService.transition`. Stale-sequence errors rebuild the
stake transaction up to 4 more times (`worker.ts` lines 515–530); an ambiguous
signing outcome is left for reconciliation instead of being resubmitted.

### Withdrawal flow

Withdrawals pay out to the user's Azza wallet on Base or Solana
(`SavingsWithdrawalDestinationChain`, `src/fx/savings/shared/types.ts` line 19).

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant API as savings/index.ts
    participant Q as Savings queues
    participant BL as Blend v2 pool
    participant SA as User Stellar address
    participant ST as savings-hot-wallet (Stellar)
    participant DT as savings-hot-wallet (Base/Solana)

    U->>API: prepareWithdrawal (full or partial, destination chain)
    API->>BL: read position + utilization
    API->>API: quote fees, check fee caps and treasury config
    U->>API: confirmWithdrawal
    API->>API: reserve destination USDC inventory (alert if short)
    API->>Q: withdrawal-liquidity
    loop while utilization >= 85% (recheck every 5 min, up to 60 min)
        Q->>BL: utilizationGuardService.check()
    end
    Q->>BL: unstake: Blend withdraw from user position (sponsored fee)
    Q->>SA: withdrawal-fee: collect USDC fee on Stellar
    Q->>ST: withdrawal-sweep: user Stellar USDC to Stellar savings treasury
    Q->>DT: withdrawal-payout: treasury pays user's Azza wallet on Base/Solana
    Q-->>U: "USDC was paid to your Azza wallet"
```

| Stage | Function in `worker.ts` | Line |
| --- | --- | --- |
| withdrawal-liquidity | `processWithdrawalLiquidity` | 543 |
| unstake | `processUnstake` | 617 |
| withdrawal-fee | `processWithdrawalFee` | 882 |
| withdrawal-sweep | `processWithdrawalSweep` | 955 |
| withdrawal-payout | `processWithdrawalPayout` | 1051 |

Guards:

- **Utilization guard**: `SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD = 0.85`
  (`src/fx/savings/domain/UtilizationGuardService.ts` line 4). At or above it the
  withdrawal waits and rechecks every 5 minutes
  (`SAVINGS_WITHDRAWAL_LIQUIDITY_RECHECK_DELAY_MS`, `queue/integration.ts` line 17).
  The wait is bounded by `WITHDRAWAL_LIQUIDITY_TTL_MS` = 60 minutes
  (`index.ts` line 56); after that the withdrawal is expired
  (`queue/liquidity-timeout.ts`). The guard only applies to withdrawals; deposits
  do not check utilization.
- **Treasury shortage**: if the destination `savings-hot-wallet` cannot cover the
  payout, confirmation fails and an ops alert is sent (`index.ts` lines 827–835,
  `src/app/alerts/savings.ts`).
- **Fee caps**: XLM and USDC fee caps are checked at quote and again before signing.

### Savings reconciliation

`runSavingsReconciliation` (`src/fx/savings/reconciliation/SavingsReconciliationJob.ts`
line 28) runs every 10 minutes (monorepo only:
`src/background-processing/single-instance-workers.ts` lines 551–553). It:

- resolves submitted stake and unstake attempts against Soroban RPC (lines 47–150);
- resolves ambiguous Blockradar submissions by their immutable reference before any
  retry (lines 156–445);
- re-queues attempts stuck in `created` for more than 15 minutes (from line 446);
- lists `sourceWithoutCredit`, `creditWithoutStake`, expired reservations and expired
  liquidity withdrawals (lines 587–655);
- reconciles Blockradar address activation state (lines 664–780);
- checks each active account for a missing Blend position and for USDC left on the
  user's Stellar address (`missingPositions`, `strandedUserStellarUsdc`, lines 782–836);
- returns treasury accounting totals (`sourceCollectedUsdc`,
  `stellarInventoryConsumedUsdc`, lines 948–951).

The result is returned as the BullMQ job result. The worker sends user
notifications for recovered stakes and withdrawals, but it does **not** send an ops
alert for the exception lists (see `ALERTS.md`).

## 3. GBP payout with a Stellar settlement leg (Blockradar, Noah rail)

Azza offers GBP, USD and CAD bank payouts through Blockradar's fiat API, which pays
out over Noah's rails (`src/fx/blockradar-fiat/payout.ts` lines 26–45;
GBP uses payment method `BankLocal`, provider id `blockradar_gbp`). Blockradar pays
the bank from USDC on Base held in Azza's `offramp-hot-wallet`. When the user's USDC
is on Stellar, Azza first swaps that USDC from Stellar to Base through Blockradar's
swap engine. This is the "float top-up".

```mermaid
flowchart LR
    A[User USDC on Stellar<br/>Blockradar user address] -- "1. crypto debit<br/>(withdraw, reason OFFRAMP)" --> B[Azza offramp-hot-wallet<br/>Stellar]
    B -- "2. float top-up swap<br/>Blockradar swap engine" --> C[Azza offramp-hot-wallet<br/>Base USDC]
    C -- "3. Blockradar fiat payout<br/>(Noah rail)" --> D[UK bank account<br/>Faster Payments]
    D -. "4. webhook + verification<br/>+ 5-min reconciler" .-> E[(fiat_payout_transaction)]
```

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant WH as blockradar-webhook.ts
    participant TM as Payout manager (monorepo)
    participant EX as BlockradarFiatExecutor
    participant FT as float-topup.ts
    participant BR as Blockradar
    participant N as Noah (via Blockradar)

    U->>BR: withdraw USDC (Stellar) to offramp-hot-wallet
    BR-->>WH: withdraw.success (reason OFFRAMP)
    WH->>TM: atomic claim, then processOfframpRequestInBackground
    TM->>EX: execute(transactionId)
    EX->>BR: findTransactionByReference(azza-brf-...) (never pay twice)
    EX->>EX: KYC check, Base gas guard
    EX->>FT: ensureOfframpFloatForPayout
    FT->>BR: read Base USDC, quote swap (gasless, else standard)
    FT->>BR: execute swap, reference azza-brf-float-<txId>
    FT->>BR: poll swap + Base balance (5 s, up to 20 min)
    FT-->>EX: confirmed / failed (refund) / uncertain (no refund)
    EX->>BR: re-quote, then execute payout (reference azza-brf-<txId>)
    BR->>N: GBP payout
    BR-->>TM: fiat payout webhook, re-read from API
    TM-->>U: receipt or failure + refund
```

Code references:

- Crypto debit success handling, including the atomic claim that blocks webhook
  redelivery: `src/runtime/blockradar-webhook.ts` lines 546–645.
- Executor: `src/fx/fiat-payout/provider-execution/executors/BlockradarFiatExecutor.ts`
  (`execute` from line 212). It looks up an existing payout by reference and by any
  known Blockradar id before doing anything, so a retry or crash never creates a
  second payout (comments at lines 240–260).
- Float top-up: `src/fx/blockradar-fiat/float-topup.ts`, `ensureOfframpFloatForPayout`
  from line 497. Source networks are listed at lines 47–59 and include Stellar
  (mainnet only, line 180). Defaults: buffer 1 USDC, timeout 20 minutes, poll 5 s
  (lines 33–35). Feature flag `BLOCKRADAR_OFFRAMP_FLOAT_TOPUP` (line 30).
- Outcomes: `confirmed` or `not_needed` lets the payout run; `failed` with
  `refundable: true` fails the payout so the user is refunded; `uncertain` (the swap
  execute call errored and the swap may still settle) is passed on as an unknown
  outcome with no refund and no re-swap (executor lines 393–413).
- Gas guard: `checkOfframpGasBeforeExecute` in `src/fx/blockradar-fiat/offramp-gas.ts`
  (line 323). The Base master wallet pays gas for gasless USDC sends. Payouts are
  blocked only if `BLOCKRADAR_GAS_BLOCK_PAYOUTS` is true and the master is critical.
- Confirmation: webhooks are signature-checked, then the status is re-read from the
  Blockradar API (`src/fx/blockradar-fiat/webhook.ts`, `confirmation.ts` lines 131–156).
  Only the transaction `status` is treated as terminal (`payout.ts` lines 52–68).
- Refund: `enqueueBlockradarPayoutRefund` queues an `offramp-fiat-payout-refund` job
  once (`confirmation.ts` lines 80–96). The refund job itself is monorepo only
  (`src/app/crypto-payouts-v2`).
- Reconciler: `BlockradarFiatReconcilerService.sweep` runs every 5 minutes (monorepo
  only: `src/fx/fiat-payout/initialization.ts` lines 58–67). A payout that Blockradar
  has never shown is failed (and refunded) only after 30 minutes and at least 3
  not-found observations (`BlockradarFiatReconcilerService.ts` lines 22–24, 285–309).
- Ops retry: a signed ops action can retry a stuck cashout without double paying
  (`src/fx/blockradar-fiat/admin-retry.ts`, `admin-retry-http.ts`, signature check in
  `src/fx/ops-signing/ed25519.ts`).

## 4. GBP payouts through Nuvion

`NuvionExecutor` pays GBP by Faster Payments using sort code and account number
(`src/fx/fiat-payout/provider-execution/executors/NuvionExecutor.ts`, validation
from line 150). It creates a counterparty and payment detail, then a transfer,
through `src/fx/nuvion/NuvionPayoutService.ts`. This rail is funded from Azza's
Nuvion balance, not from Stellar directly.

## 5. Provider routing and health

- `ProviderRouterService` scores each eligible provider on health (40%), cost (25%),
  speed (20%), reliability (10%) and capacity (5%)
  (`src/fx/fiat-payout/provider-router/constants.ts` lines 5–11). A provider is marked
  unhealthy below a 50% success rate or above 5 consecutive failures (lines 19–20;
  `ProviderRouterService.ts` lines 377–416).
- `CircuitBreakerService` opens after 5 failures, needs 3 successes to close, and
  backs off from 1 minute up to 30 minutes (`constants.ts` lines 183–189).
- `BlockradarCircuitBreaker` is a separate Redis breaker for Blockradar API rate
  limits: 5 failures within 60 s opens it for 30 s
  (`src/app/Blockradar/BlockradarCircuitBreaker.ts`).

## 6. Treasury reconciliation

`src/fx/treasury-recon` is a daily reconciliation module (its header says it is
feature-flagged and in dogfood). It pulls provider statements (SafeHaven daily at
00:15, HoneyCoin, PalmPay CSV, and Blockradar wallet and address transactions for
the `master-wallet`, `onramp-payout` and `offramp-hot-wallet` roles on every
Blockradar-enabled chain, which includes Stellar: `src/fx/blockradar/scan-targets.ts`).
It then matches statement rows against Azza payouts
(`rail-statement/matcher/RailStatementMatchService.ts`) and detects double payouts
(`dual-rail/DualRailDetector.ts`) and stuck card create-and-fund rows
(`stuck-caf/StuckCreateAndFundDetector.ts`). Results are stored as match artifacts
for the ops console; this module does not send alerts itself.

## 7. What is outside this extract

The WhatsApp conversation layer, the generic payout transaction manager, the refund
job, user and KYC services, queue wiring and scheduling all live in the monorepo
and appear here only as stubs. See `STUBS.md`.
