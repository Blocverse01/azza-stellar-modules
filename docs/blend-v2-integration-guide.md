# BlendV2 Integration Guide

Companion to `docs/blend-integration-plan.md` (decisions and rationale live there). This is the how-to: what to install, what to call, in what order, and what the user sees.

---

## Part 1: SDK integration

### Prerequisites

| Item | Source |
|---|---|
| `BLEND_POOL_ID` | Not yet confirmed — open question in the plan doc (§7). Get from Blend's mainnet pool registry for the target USDC pool. |
| Pool version | V2. The SDK has separate classes per version (`PoolContractV1`/`PoolContractV2`, `PoolV1`/`PoolV2`); code below uses the V2 ones throughout. |
| `USDC_CONTRACT_ID` | Stellar Asset Contract address for USDC on mainnet — confirm alongside the pool ID. |
| Soroban RPC endpoint | A mainnet Soroban RPC provider (needed for `simulateTransaction`/`getAccount`, not for signing — Blockradar handles signing separately). |
| Treasury Stellar account | Already provisioned via Blockradar — `src/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients.ts` (mainnet Stellar entry). Needs the trustline + funding action from the plan doc's next-actions list. |
| `walletId` | Blockradar wallet ID for the treasury account, same config as above. |
| Blockradar `x-api-key` | Existing env config used elsewhere in `BlockradarMasterWalletApiClient.ts`. |

### Packages

```bash
pnpm add @blend-capital/blend-sdk
```

`@stellar/stellar-sdk` is already a dependency — no action needed.

### Step 1 — Add the Blockradar `signing` resource

`BlockradarMasterWalletApiClient.ts` doesn't have this yet. Add it following the client's existing per-resource pattern (same shape as its address/transaction resources):

```ts
class BlockradarSigningResource {
  constructor(private walletId: string, private apiKey: string) {}

  async signAndBroadcast(transactionXdr: string, reference: string) {
    return fetch(`https://api.blockradar.co/v1/wallets/${this.walletId}/signing/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': this.apiKey },
      body: JSON.stringify({ transaction: transactionXdr, reference }),
    }).then(r => r.json());
  }

  async signOnly(transactionXdr: string, reference: string) {
    return fetch(`https://api.blockradar.co/v1/wallets/${this.walletId}/signing/transaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': this.apiKey },
      body: JSON.stringify({ transaction: transactionXdr, reference }),
    }).then(r => r.json());
  }
}
```

This is the one piece with no prior art in this repo to copy from — everything after this step wraps it.

### Step 2 — Build a Blend operation

Typechecked against the installed package (`@blend-capital/blend-sdk` v3.3.0) — the code below compiles clean with `tsc --strict`, not just eyeballed against the `.d.ts` files:

- `PoolContract` is abstract — it can't be instantiated directly. `PoolContractV2` is the concrete class for a V2 pool.
- `submit()` returns a base64-encoded XDR **string**, not an `Operation`. It needs decoding before it can be passed to `.addOperation()` — done in Step 3 below, not here.

`RequestType.SupplyCollateral` and `RequestType.WithdrawCollateral` are both confirmed real enum members. `amount` is typed `i128`, which the SDK aliases to `bigint` — a plain `number` won't type-check:

```ts
import { PoolContractV2, RequestType } from '@blend-capital/blend-sdk';

const pool = new PoolContractV2(BLEND_POOL_ID);

const submitResultXdr = pool.submit({
  from: treasuryAddress,
  spender: treasuryAddress,
  to: treasuryAddress,
  requests: [{
    request_type: RequestType.SupplyCollateral, // or WithdrawCollateral
    address: USDC_CONTRACT_ID,
    amount: BigInt(Math.round(amount * 1e7)), // USDC on Stellar uses 7 decimals, and the field is bigint
  }],
});
```

### Step 3 — Decode the operation, build, simulate, assemble

`submit()`'s string result needs decoding into a real `Operation` before it can be added to a transaction — this is the piece Step 2's earlier draft skipped. The build/simulate/assemble sequence after that is required for every Soroban transaction, not specific to Blend — an unassembled transaction fails on submission.

```ts
import { TransactionBuilder, rpc, BASE_FEE, xdr } from '@stellar/stellar-sdk';

const op = xdr.Operation.fromXDR(submitResultXdr, 'base64');

const server = new rpc.Server(SOROBAN_RPC_URL);
const account = await server.getAccount(treasuryAddress);

const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
  .addOperation(op)
  .setTimeout(30)
  .build();

const simulation = await server.simulateTransaction(tx);
const assembled = rpc.assembleTransaction(tx, simulation).build();
```

### Step 4 — Sign and submit via Blockradar

The treasury key lives in Blockradar custody — never build a local signer. Use the resource from Step 1:

```ts
const result = await blockradarSigning.signAndBroadcast(
  assembled.toXDR(),
  `blend-${direction}-${claimId}-${attemptIndex}` // per-attempt reference, not per-claim — see plan doc §4 idempotency note
);
```

Handle two failure modes explicitly:
- **Stale sequence** (`tx_bad_seq`): rebuild from Step 3 with a fresh `getAccount()` call, resign. Never retry the same envelope.
- **Broadcast timeout** ("submitted but not yet confirmed"): look up the returned tx hash to reconcile. Never rebuild and resubmit blind — that risks a double stake/withdraw.

### Step 5 — Read pool position and utilization

Typechecked against the same installed package as Step 2. `PoolV2` (extends the abstract `Pool`) loads pool state and exposes `loadOracle()` and `loadUser()` as instance methods — no need to separately track the oracle's contract address. `network` is `{ rpc: string; passphrase: string }`, the SDK's own `Network` type:

```ts
import { PoolV2, PoolEstimate } from '@blend-capital/blend-sdk';

const pool = await PoolV2.load(network, BLEND_POOL_ID);
const poolOracle = await pool.loadOracle();

// PoolEstimate.build() computes aggregate floating-point figures for display —
// totalSupply, totalBorrowed, avgBorrowApy. Utilization is totalBorrowed / totalSupply.
const estimate = PoolEstimate.build(pool.reserves, poolOracle);

const userPosition = await pool.loadUser(userStellarAddress);
```

This backs `PoolPositionService.ts` and `UtilizationGuardService.ts` from the plan doc — `loadUser()` per user's own Stellar address for their individual position, `PoolEstimate.build()` for the pool-wide utilization the guard checks against.

### Event-driven deposit sequence (plan doc §2)

Three separate transactions, chained by webhook — not one request holding the whole sequence open. Each stage tags its own reference, following the existing prefix-dispatch pattern already in `runtime/blockradar-webhook.ts` (`src/constants/strings.ts` already has `WITHDRAWAL_REFERENCE_PREFIX = 'withdrawal'`, `CRYPTO_PAYOUT_REFERENCE_PREFIX = 'azza-pay'` — same convention, new prefixes):

```ts
// src/constants/strings.ts
export const SAVINGS_WITHDRAW_REFERENCE_PREFIX = 'savings-withdraw-';
export const SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX = 'savings-stellar-credit-';
```

**Stage 1 — source-chain withdrawal.** Debit the user's balance (e.g. USDC on Base), tagged with the savings request ID:

```ts
await azzaWalletManager.withdrawAsset({
  // ...
  reference: `${SAVINGS_WITHDRAW_REFERENCE_PREFIX}${savingsRequestId}`,
});
```

**Webhook 1 → check readiness, deactivate, enqueue stage 2 (or delay).** In `blockradar-webhook.ts`'s `withdrawal.success` branch, a new prefix check next to the existing ones. Unlike every other branch in this file, this one isn't pure dispatch — it has to confirm the Stellar address is actually usable first, using the existing readiness check (`computeDepositReady`, `deposit-readiness.ts`) rather than a new one:

```ts
if (reference.startsWith(SAVINGS_WITHDRAW_REFERENCE_PREFIX)) {
  const savingsRequestId = reference.split(SAVINGS_WITHDRAW_REFERENCE_PREFIX)[1];
  const { addressId, network } = await getSavingsStellarAddress(savingsRequestId);
  const blockradarAddress = await walletClient.getAddress(addressId);

  if (computeDepositReady(network, blockradarAddress.configurations)) {
    await masterWalletClient.updateAddress(addressId, { isActive: false });
    await addSavingsStellarCreditJobToQueue(savingsRequestId);
  } else {
    // Not pushed — Blockradar has no "trustline activated" webhook to key off.
    // Same delayed re-enqueue pattern as addOnRampRequestToQueue in queue-helpers.ts.
    await queues.savingsWithdrawalCheck.add(
      `savings-withdrawal-check-${savingsRequestId}`,
      { savingsRequestId },
      { delay: STELLAR_ACTIVATION_RECHECK_DELAY_MS }
    );
  }
}
```

Deactivation happens here, not at provisioning — right before the credit that would otherwise trigger Blockradar's normal deposit notification. `STELLAR_ACTIVATION_RECHECK_DELAY_MS` is a placeholder until the plan doc's next-actions item (time Blockradar's actual activation delay) has a real number.

**Stage 2 — Stellar credit.** The queued job pays out from the hot wallet to the user's (now-deactivated) Stellar address, tagged with its own reference. Insufficient hot-wallet balance → `TreasuryFloatService` alerts admin, request stays retryable, no retry until manually topped up:

```ts
await blockradarStellarPayout({
  // ...
  reference: `${SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX}${savingsRequestId}`,
});
```

**Webhook 2 → enqueue stage 3.** Same dispatch pattern, different prefix, in the same handler:

```ts
if (reference.startsWith(SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX)) {
  const savingsRequestId = reference.split(SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX)[1];
  await addSavingsStakeJobToQueue(savingsRequestId);
}
```

**Stage 3 — stake.** The queued job runs the SDK sequence above (build op → simulate/assemble → sign+broadcast) from the user's Stellar address. `SavingsLedgerService` claims the request (status transition to `staking`) after assembly, right before broadcast — a failed simulate/assemble should never claim a request it didn't attempt. On `signed.success`, mark the ledger row `active`. On failure, revert the claim so the request is retryable, and let the same attempt-scoped jobId (below) make the retry safe.

**jobId scoping is per attempt, not per request.** Every `addXJobToQueue` call above needs `savings-stake-${savingsRequestId}-${attemptIndex}`, not a bare `-${savingsRequestId}` — same lesson the incentives payout work already paid for. A jobId that's already terminal silently no-ops on re-add in BullMQ instead of re-queuing; a bare per-request ID means a retry after failure never actually retries.

### DB: attempt tracking

One row per attempt, not a status column that gets overwritten on retry — same shape for both legs:

```ts
// src/fx/savings/schema/attempts.ts
const attemptColumns = {
  id: uuidPk(),
  savingsRequestId: text('savings_request_id').notNull(),
  attemptIndex: integer('attempt_index').notNull(),
  status: text().notNull(), // 'submitted' | 'confirmed' | 'failed'
  reference: text().notNull(),
  txHash: text('tx_hash'),
  failureReason: text('failure_reason'),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
  updatedAt: timestamptz('updated_at').defaultNow().notNull(),
};

export const savingsWithdrawalAttempts = pgTable('savings_withdrawal_attempts', attemptColumns);
export const savingsStakeAttempts = pgTable('savings_stake_attempts', attemptColumns);
```

`SavingsLedgerService`'s summary status (`collected_awaiting_stake -> staking -> active | failed`) is the current state. These two tables are the retry history behind it — what actually happened on each of the (possibly several) attempts to get there.

---

## Part 2: User-facing integration

### Intent wiring

`agent.schema.ts`'s per-intent Zod param schemas (`walletBalanceParamsSchema` and siblings) are dead code — zero references anywhere outside the file itself. Only `BotParams` and `baseWalletToolSchema` are actually used, and only by the one tool built on the newer Vercel AI SDK pattern (`tools/general-information/`). PAY, TRANSFER_CRYPTO, QUERY_WALLET_BALANCE, and every other deterministic financial intent — the pattern this integration follows — don't go through that file at all. They go through a different registration path entirely:

Naming note: `SAVE` collides in spirit with the existing `SAVE_CONTACT` intent (`processors/save-contact.ts`) — use `SAVE_TO_SAVINGS`/`WITHDRAW_FROM_SAVINGS` to keep LLM intent classification unambiguous.

**1. `src/app/ai/lib/classify-action.ts`** — add the intent name to the `actions` array, and its natural-language trigger description to `actionDescriptions`. This is what the LLM classifier actually reads to route a message to this intent:

```ts
const actions = [
  // ...existing entries
  'SAVE_TO_SAVINGS',
  'SAVINGS_BALANCE',
  'WITHDRAW_FROM_SAVINGS',
] as const;

const actionDescriptions: Record<ActionClass, string> = {
  // ...existing entries
  SAVE_TO_SAVINGS: 'Move funds into Azza savings to earn yield. Triggered by "save $50", "put 50 dollars in savings".',
  SAVINGS_BALANCE: 'Check savings balance and accrued yield. Triggered by "how much have I saved", "savings balance".',
  WITHDRAW_FROM_SAVINGS: 'Withdraw funds out of savings, all or part. Triggered by "withdraw my savings", "take out $20 from savings".',
};
```

**2. `src/app/ai/conversation/collection-schemas.ts`** — declare what Layer 1 must collect before the intent fires. `SAVE_TO_SAVINGS` needs an amount; `SAVINGS_BALANCE` needs nothing; `WITHDRAW_FROM_SAVINGS`'s amount is optional (omitted = full withdrawal), so it belongs in `singleTurnIntents`, not `requiredFields` — a required field can't express "optional":

```ts
export const requiredFields: Partial<Record<ResolvableIntent, string[]>> = {
  // ...existing entries
  SAVE_TO_SAVINGS: ['amount'],
};

export const singleTurnIntents = new Set<ResolvableIntent>([
  // ...existing entries
  'SAVINGS_BALANCE',
  'WITHDRAW_FROM_SAVINGS',
]);
```

**3. `src/app/ai/shared/types.ts`** — register the resolved arg shape in `IntentArgsMap`:

```ts
export type IntentArgsMap = {
  // ...existing entries
  SAVE_TO_SAVINGS: { amount: number };
  SAVINGS_BALANCE: Record<string, never>;
  WITHDRAW_FROM_SAVINGS: Partial<{ amount: number }>;
};
```

**4. `src/app/WhatsAppBot/text/classifiedActionSchema.ts`** — the actual Zod schema the extractor validates against (`actionArgumentsSchema`, keyed by intent — this is what `PAY: UnifiedPayPromptArgsSchema` registers today). Fields are nullable, matching every other entry — the extractor returns `null` for anything not yet mentioned, which is how multi-turn collection knows what's still missing:

```ts
export const actionArgumentsSchema = {
  // ...existing entries
  SAVE_TO_SAVINGS: z.object({
    amount: z.number().positive().nullable().describe('The USD amount to move into savings. Null if not yet mentioned.'),
  }),
  SAVINGS_BALANCE: z.object({}),
  WITHDRAW_FROM_SAVINGS: z.object({
    amount: z.number().positive().nullable().describe('The USD amount to withdraw. Null if the user wants a full withdrawal.'),
  }),
};
```

**5. `src/app/ai/intent-processor/processors/save-to-savings.ts`** — same shape as `processWalletBalance`:

```ts
import { AnyIntentPayload } from '@/app/ai/shared/types';
import { toErrorResult, toProcessingResult } from '../adapter';
import { handleSaveToSavingsPrompt } from '@/fx/savings/whatsapp-handlers'; // new, mirrors actionHandlers.ts's PromptHandlerResponse shape

export const processSaveToSavings = async (payload: AnyIntentPayload) => {
  const args = payload.args as Record<string, unknown>;
  try {
    const result = await handleSaveToSavingsPrompt(payload, { amount: args.amount as number });
    return toProcessingResult('SAVE_TO_SAVINGS', result);
  } catch (error) {
    return toErrorResult('SAVE_TO_SAVINGS', error);
  }
};
```

`handleSaveToSavingsPrompt` is new — it doesn't exist yet, unlike `handleBalanceQueryPrompt` which `wallet-balance.ts` calls into. It's the seam between this processor and `SavingsLedgerService`/`BlendV2Service` from Part 1, and must return the same `PromptHandlerResponse` shape (`{ response, resetSession }`) every other handler returns, so `toProcessingResult` needs no changes.

**6. `src/app/ai/intent-processor/IntentProcessor.ts`** — add the import and a case, same as every other intent:

```ts
import { processSaveToSavings } from './processors/save-to-savings';
// ...
case 'SAVE_TO_SAVINGS':
    return processSaveToSavings(
        payload as Extract<AnyIntentPayload, { intent: 'SAVE_TO_SAVINGS' }>
    );
```

Repeat 1–6 for `SAVINGS_BALANCE` and `WITHDRAW_FROM_SAVINGS`. Gate all three behind `src/fx/feature-flag` and the existing KYC check, same as other financial intents.

### Flow: "Save $50"

1. User sends a message the agent resolves to `SAVE_TO_SAVINGS`, amount `50`.
2. Feature flag check, KYC check.
3. Confirm the user's source balance covers $50 (existing balance-check pattern, same as `pay.ts`).
4. Send a confirmation message: amount, source asset/chain being debited, current APY if available from `PoolPositionService` — same as every other money-moving intent, the user confirms before anything is debited.
5. On confirmation, debit the source balance through the existing debit path (same one `pay`/offramp flows use).
6. Run the event-driven deposit sequence (Part 1, "Event-driven deposit sequence") — withdrawal, then Stellar credit, then stake, each triggered by the previous stage's webhook.
7. Success — WhatsApp message confirming the amount is now saved and earning.
8. Hot-wallet float shortfall at the Stellar-credit stage — per the plan doc's default, this stays silent to the user until it resolves; no message sent during the retry window.

### Flow: "How much have I saved" / balance check

1. `SAVINGS_BALANCE` intent, no args.
2. `savings-balance.ts` reads the user's ledger balance plus accrued yield to date from `SavingsLedgerService`/`YieldAccrualService`.
3. Response: principal, accrued yield, current balance, current APY.

### Flow: "Withdraw my savings" / "Withdraw $20"

1. `WITHDRAW_FROM_SAVINGS` intent, optional amount (full withdrawal if omitted).
2. Prompt the user to choose Base or Solana. The destination is the user's
   Azza-managed wallet on that chain; a raw external address is never accepted.
3. Confirm the on-chain position covers the requested amount and reserve matching
   USDC in the selected destination-chain savings treasury.
4. `UtilizationGuardService` check (plan doc §5):
   - Below threshold — proceed immediately.
   - Above threshold — queue with backoff, tell the user their withdrawal is processing rather than instant (this case *should* be surfaced, unlike the deposit-side float retry — the user is actively waiting on funds here, not passively saving).
5. Run the event-driven withdrawal sequence: Blend unstake to the user's existing
   Blockradar-managed Stellar address → sponsored Stellar USDC sweep into the
   Stellar savings treasury → inventory-backed payout from the selected Base or
   Solana savings treasury to the user's Azza-managed wallet. Each confirmed
   provider event enqueues the next stage and every retry gets a new attempt row.
6. Azza sponsors the native-chain gas and deducts the user-authorized USDC fee
   from the destination payout. The mutation lease and inventory reservation stay
   held through ambiguous submissions and are released/consumed only at a safe
   terminal state.
7. Success — WhatsApp confirmation with the net USDC amount and destination chain.

### Open items

- **Withdrawal production evidence.** Before enabling withdrawals, complete partial
  and full test cycles for both Base and Solana, including webhook loss, ambiguous
  provider responses, exhausted retries, and inventory reconciliation. The rollout
  also requires funded Stellar/Base/Solana savings treasuries and finance/security
  approval.
