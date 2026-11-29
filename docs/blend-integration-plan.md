# Blend v2 Yield Integration — Plan

Defines the custody model, data model, and loss-handling approach for integrating Blend v2 yield into Azza, and maps the work onto the actual codebase.

Blend background: [docs.blend.capital/users/general-faq](https://docs.blend.capital/users/general-faq). Key facts that shape the design below:
- Blend pools are isolated per-pool lending markets on Soroban (Stellar's smart contract layer) — non-custodial, immutable, no admin key.
- Yield comes from a reactive interest rate model driven by pool utilization (supply vs. borrow demand). Rate is not fixed and not directly controlled by Azza.
- Risk is categorized as smart-contract risk (audited), oracle risk (price feed failure), and asset risk (bad debt beyond the pool's backstop reserve becomes lender loss).
- Interaction is via direct Soroban contract calls (`PoolContract.submit()` with `RequestType.SupplyCollateral` / `WithdrawCollateral`) through Stellar RPC — there is no REST API layer to integrate against.

## 1. Current state

Not greenfield for Stellar — it's already wired into the wallet stack:
- `@stellar/stellar-sdk` is already a dependency (`package.json`).
- `Stellar` is a member of `AllSupportedBlockchains` (`src/resources/web3/core/blockchains.ts`).
- `blockradarStellarConfigurationSchema` exists (`src/app/Blockradar/schema.ts`), tracking activation status and trustlines per address.
- Stellar master-wallet config exists for testnet/mainnet in `src/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients.ts` — addresses are currently placeholders ("Not provided by Blockradar yet").
- `src/app/AzzaWalletManager/providers/blockradar/deposit-readiness.ts` already has a Stellar-specific readiness guard.
- `src/app/WalletManagement/WalletActivationService.ts` already supports deactivating/reactivating a Blockradar address to reduce monitoring cost — built for a different reason (dormant-wallet cleanup) but directly reused below.

Greenfield — nothing exists yet:
- No Soroban contract invocation anywhere in `src/`.
- No `@blend-capital/blend-sdk` dependency.
- No savings/yield domain module (`src/fx/` currently has: `palmpay, cross-border, manteca, hyper-fx, yellowcard, incentives, qr-payments, redbiller, safehaven, azza-name, shared, liquidity-provider, fiat-payout, honeycoin, feature-flag, payd, wallet, bell, messaging, brails` — no `savings`).
- No Nuvion integration at all (env vars, provider stub, nothing). Unrelated payout-provider work — nothing in this plan depends on it.

Practical implication: Stellar network plumbing is largely already done at the wallet-provider layer. The real work is the Soroban/Blend contract layer on top of the existing Stellar wallet, not network setup.

## 2. Custody model: per-user on-chain positions on Stellar

Each user gets their own Blockradar-provisioned Stellar address. Blend sees a real individual position per user, not one Azza-controlled aggregate. Two reasons beyond solving the wallet-UX problem: yield and loss-handling become Blend's problem, not Azza's (below), and genuine per-user on-chain activity has separate value to the Azza–Stellar/SCF relationship that a single quiet treasury account wouldn't provide.

**Save $50 flow — one coherent sequence, event-driven, not synchronous.** Each stage is triggered by the previous stage's webhook rather than one request holding the whole thing open. Exact reference scheme, webhook wiring, jobId scoping, and attempt-table shape are in the integration guide — this is the shape and the reasoning, not the mechanics.

1. Provision a Stellar address for the user if they don't have one, and debit their source-chain balance — both start together, not sequentially.
2. Once the debit confirms, check the Stellar address is actually usable before doing anything else — reuses an existing readiness check, not a new one.
3. **Ready** → deactivate the address, then credit it from the hot wallet. Deactivation has to happen right here, not at provisioning — an address that's still active when the credit lands triggers Blockradar's normal deposit notification, telling the user about a Stellar USDC deposit they never asked about. The same user Stellar address is used whether it was newly provisioned or already existed.
4. **Not ready** → wait and recheck. Blockradar's own trustline activation (reserve funding + USDC trustline) isn't instant, and there's no webhook for it — this step polls rather than reacts to an event.
5. Once credited, stake from the user's own address, not the hot wallet — deliberately two separate transactions, not one wrapped fund-and-stake call. Whether Blend would attribute the resulting position to the user's address or to a wrapping contract depends on Soroban's sub-invocation auth model — not worth the risk for the one call it would save.
6. The address stays deactivated indefinitely after this. Reactivation only happens if the user genuinely needs their Stellar address for something else — passive yield/reconciliation monitoring never triggers it.

Retries at every stage need to be safe to repeat and to leave an audit trail — the integration guide covers exactly how (per-attempt job scoping, one DB record per attempt rather than a status column that overwrites).

**Yield and loss-handling:**
- Yield distribution isn't off-chain arithmetic — Blend accrues natively to each user's own position. No service needs to compute a pro-rata share and credit it.
- Loss socialization isn't a policy Azza has to decide — Blend's own accounting applies bad debt proportionally per position, same as it would for a self-custody user.
- Custody stays with Blockradar for every user's Stellar address, same as every other chain Azza integrates.

**What it costs:**
- `PoolPositionService` now reads N individual addresses instead of one aggregate position — confirm the Blend SDK/Soroban RPC access pattern supports this at whatever scale matters without a query per user on every check.
- How long Blockradar's own trustline activation actually takes isn't known yet — that sets the real delay interval for step 5's recheck loop.
- `UtilizationGuardService` (§5) still applies unchanged — pool utilization affects withdrawal liquidity the same way regardless of who holds the position.

## 3. Proposed module: `src/fx/savings`

Follow the existing `src/fx/fiat-payout` / `src/fx/incentives` conventions: Effect.js `Effect.Service` pattern, Drizzle-only (no Xata — this module is new, so it should never touch the client being migrated away from), single ledger writer.

```
src/fx/savings/
  domain/
    SavingsLedgerService.ts             # sole writer of the savings-request ledger. Tracks the state
                                         # machine (collected_awaiting_stake -> staking -> active | failed)
                                         # and which Stellar address/pool position belongs to which user.
                                         # Not the balance of record — the user's own Blend position is.
    SavingsWalletProvisioningService.ts # provisions a per-user Stellar address (§2 step 1); checks
                                         # trustline readiness and deactivates the same stored address
                                         # before the Stellar credit/stake (§2 steps 3-5)
    TreasuryFloatService.ts             # checks Stellar-side hot wallet USDC balance before paying out to
                                         # a user's address, alerts admin on shortfall (§2 step 6)
    PoolPositionService.ts              # reads each user's own Blend position, plus pool-level
                                         # utilization/rates
    YieldAccrualService.ts              # reads/caches each user's on-chain yield for fast balance-check
                                         # reads — Blend accrues it natively, this doesn't compute or
                                         # credit a share
    UtilizationGuardService.ts          # blocks/queues withdrawals when pool utilization exceeds threshold
  integrations/
    BlendV2Service.ts             # PoolContract.submit() wrapper: deposit / withdraw / position query
    StellarSigningService.ts      # Blockradar signing wrapper (see §4 — resolved)
  reconciliation/
    SavingsReconciliationJob.ts   # per user: confirms a Stellar-credit with no matching confirmed stake
                                   # attempt (stranded funds), confirms recorded principal matches the
                                   # position's on-chain supplied principal (not total balance — yield
                                   # accrues on-chain only), flags ledger rows marked active with no
                                   # matching position, and attempts stuck unresolved past a timeout
  schema/                          # Drizzle tables: savings_ledger, savings_pool_snapshot,
                                   # savings_withdrawal_attempts, savings_stake_attempts
```

Touchpoints outside the module (same boundary discipline as the incentives module, `CLAUDE.md` §R-06):
- `src/app/ai/intent-processor/processors/` — new `save-to-savings.ts`, `savings-balance.ts`, `withdraw-from-savings.ts` processors, following the existing `pay.ts` / `wallet-balance.ts` pattern (see the integration guide for the exact registration path — it isn't `agent.schema.ts`).
- `src/constants/strings.ts` — new reference-prefix constants for the withdrawal and Stellar-credit stages (exact names in the integration guide).
- `src/runtime/blockradar-webhook.ts` — two new prefix-dispatch branches: withdrawal-success enqueues the Stellar-credit job, Stellar-credit-success enqueues the staking job.
- The existing user-balance debit path (same one `pay`/offramp flows use, e.g. `src/app/WhatsAppBot/WhatsAppFlows/WhatsAppBotOffRampFlowService.ts`) — step 2 of the save flow debits the user's source-chain asset through this, not a new path.
- `src/app/AzzaWalletManager/providers/blockradar/...` and `src/app/WalletManagement/WalletActivationService.ts` — wherever per-user Stellar addresses and their activation state are resolved; `savings` reads/calls into these, doesn't reimplement them.
- `src/fx/feature-flag` — gate the whole module behind a flag from day one, same rollout discipline as any new money-movement path; use the existing feature-flag module rather than inventing a new mechanism.

## 4. Signing staking transactions

Every user's Stellar address is Blockradar-custodied — Azza never holds the private key, same as every other chain. Staking on Blend means signing a Soroban contract call from that address, so it wasn't clear going in whether Blockradar's API could actually sign an arbitrary Soroban transaction, or whether Azza would need its own dedicated signing key outside Blockradar just for this.

Resolved: Blockradar's Signing API does sign arbitrary Stellar Soroban transactions, including custom contract calls like Blend's. No dedicated signer needed. `BlockradarMasterWalletApiClient.ts` needs a new `signing` resource added to use it — small, mechanical. Exact API calls and failure handling (stale sequence, broadcast timeout) are in the integration guide.

## 5. Utilization guard — concrete definition

Blend pool utilization (borrowed / supplied) determines both yield rate and withdrawal liquidity. Define a guard, not just a flag:
- Poll pool utilization on each withdrawal request (and periodically for a dashboard/alert).
- Below threshold (e.g., 85%): withdraw proceeds normally.
- Above threshold: either queue the withdrawal (retry with backoff, notify user via WhatsApp) or reject with a clear message — do not let it fail silently or leave the ledger in an ambiguous state. The ledger debit must only be written after the on-chain withdrawal actually confirms (same append-only, single-writer discipline as incentives).

## 6. Engineering task breakdown

Build order, not a schedule — each row depends on the ones above it being in place.

| Task | Owner lane |
|---|---|
| Add `signing` resource to `BlockradarMasterWalletApiClient.ts` (§4); fund + trustline the Stellar hot wallet on mainnet; time Blockradar's Stellar activation delay (§7) | platform-engineer |
| `BlendV2Service.ts` deposit/withdraw/position against mainnet with small real funds, reversible; per-attempt-scoped idempotency keys on every submit; webhook prefix-dispatch wiring for the withdrawal → credit → stake chain (§2) | domain-engineer + platform-engineer |
| `SavingsLedgerService.ts`, `SavingsWalletProvisioningService.ts`, attempt tables, `YieldAccrualService.ts`, `SavingsReconciliationJob.ts`, `UtilizationGuardService.ts` per §5 | domain-engineer + platform-engineer |
| `save-to-savings.ts` / `savings-balance.ts` / `withdraw-from-savings.ts` intent processors, gated on existing KYC check, gated on `feature-flag` | api-engineer |
| Beta group real small-value cycles, failure injection (forced withdrawal during high utilization, forced reconciliation drift, forced retry at each of the three chained stages), independent kill switch via feature-flag | qa-engineer + finance-security-reviewer |

A `finance-security-reviewer` pass is warranted before the WhatsApp entry points ship, given this touches a new ledger and real fund custody — same bar as the incentives module gets per `CLAUDE.md`.

## 7. Open questions to resolve before or during the build

1. Confirm target Blend pool (asset — presumably USDC — and pool ID) on Stellar mainnet, and get its current utilization/rate history to sanity-check expected yield before committing to a "Save $50" UX promise.
2. Time Blockradar's actual Stellar activation delay end to end (§2).
3. Confirm the Blend SDK/Soroban RPC access pattern for reading many individual addresses' positions efficiently (§2).
