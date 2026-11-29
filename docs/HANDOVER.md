# Handover pack: Azza Stellar integration

Prepared 29 Nov 2026 for the SCF #44 review. This pack indexes the extract and the
docs, and lists configuration by name only. It contains no secrets.

## 1. Read in this order

1. `README.md`: what this extract is and what was changed or stubbed.
2. `docs/ARCHITECTURE.md`: savings and payout flows with diagrams.
3. `docs/ALERTS.md`: alerts and monitors that exist in code, and the gaps.
4. `docs/RUNBOOK-savings.md`: operating the Blend savings pipeline.
5. `docs/RUNBOOK-payouts.md`: operating GBP payouts with the Stellar to Base leg.
6. Original engineering docs: `docs/blend-v2-integration-guide.md`,
   `docs/blend-integration-plan.md`, `docs/azza-savings-user-journey.md`,
   `docs/savings/testnet-e2e.md`, `docs/treasury-recon/*`.

## 2. Module map

| Module | Entry points | Tests |
| --- | --- | --- |
| Savings (Blend v2) | `src/fx/savings/index.ts`, `queue/worker.ts`, `reconciliation/SavingsReconciliationJob.ts` | `__tests__/unit/fx/savings/**`, `tests/savings-sdk`, `tests/savings-testnet`, `tests/savings-db` |
| Stellar signing and fee sponsorship | `src/fx/savings/integrations/StellarSigningService.ts`, `StellarFeeSponsorshipService.ts`, `src/app/Blockradar/BlockradarMasterWalletApiClient.ts` | `__tests__/unit/fx/savings/integrations/**` |
| Stellar wallets and assets | `src/resources/web3/core/tokens.ts`, `src/app/AzzaWalletManager/providers/blockradar/**` | `__tests__/unit/wallet/deposit-readiness.test.ts` |
| Blockradar fiat payouts (GBP via Noah) | `src/fx/blockradar-fiat/**`, `BlockradarFiatExecutor.ts` | `__tests__/unit/fx/blockradar-fiat/**` |
| Nuvion GBP | `src/fx/nuvion/**`, `NuvionExecutor.ts` | `__tests__/unit/fx/nuvion/**` |
| Cross-border sessions | `src/fx/cross-border/**` | `__tests__/unit/fx/cross-border/**` |
| Routing, health, circuit breaker | `src/fx/fiat-payout/provider-router/**` | monorepo |
| Treasury reconciliation | `src/fx/treasury-recon/**` | `__tests__/unit/fx/treasury-recon/**` |
| Webhook handling (Blockradar) | `src/runtime/blockradar-webhook.ts`, `src/app/Blockradar/BlockradarMasterWalletWebhookService.ts` | `__tests__/unit/fx/blockradar-fiat/webhook.test.ts` |

The tests are copied for reading. They depend on monorepo helpers and will not run
in this extract.

## 3. Scheduled jobs and background workers

| Job | Schedule | Code |
| --- | --- | --- |
| Savings stage workers (9 queues) | on demand | `src/fx/savings/queue/worker.ts` line 1170 |
| Savings reconciliation | every 10 min | `SavingsReconciliationJob.ts`; schedule in monorepo `single-instance-workers.ts` lines 550–556 |
| Blockradar fiat reconciler | every 5 min | `BlockradarFiatReconcilerService.ts`; started in monorepo `src/fx/fiat-payout/initialization.ts` lines 58–67 |
| Base offramp gas monitor | every 15 min | `offramp-gas.ts` line 357; schedule in monorepo `single-instance-workers.ts` lines 750–762 |
| Hourly liquidity report | hourly | `src/app/alerts/liquidity.ts` lines 115–124 |
| Partner stranded-payout sweep | every 15 min | `src/app/partner/payout-reconciliation.ts`; schedule in monorepo `single-instance-workers.ts` lines 518–523 |
| SafeHaven rail statement pull | daily 00:15 | `src/fx/treasury-recon/rail-statement/daily-pull-job.ts` |

## 4. Configuration (names only)

All variable names are in `.env.example`. The ones that matter most:

- Stellar and Blend: `WEB3_ENVIRONMENT`, `SOROBAN_RPC_URL`, `BLEND_POOL_ID`,
  `BLEND_SAVINGS_MAINNET_ENABLED`, `BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM`,
  `BLEND_SAVINGS_MAX_WITHDRAWAL_FEE_XLM`, `BLEND_SAVINGS_*_TREASURY_ADDRESS_ID`.
- Blockradar: `BLOCKRADAR_API_BASE_URL`, `BLOCKRADAR_MASTER_WALLET_API_KEY`,
  `BLOCKRADAR_PAYOUT_DETAILS_KEY` (encrypts stored bank details),
  `BLOCKRADAR_PAYOUT_ALLOWLIST`, `BLOCKRADAR_FLOAT_TOPUP_*`, `BLOCKRADAR_GAS_*`,
  `OFFRAMP_HOT_WALLET_EVM_ID`.
- Nuvion: `NUVION_BASE_URL`, `NUVION_API_KEY`, `NUVION_ACCOUNT_ID`,
  `NUVION_ENTITY_ID`, `NUVION_WEBHOOK_SECRET`.
- Ops: `OPS_ACTION_SIGNING_PUBLIC_KEY`, `WA_PHONE_NUMBER_ID`,
  `TECHNICAL_SUPPORT_NUMBERS`, `LOG_TAIL_SOURCE_TOKEN`.
- DB feature flags (rows in the feature flag table; a missing row is off):
  `BLEND_SAVINGS`, `BLEND_SAVINGS_WITHDRAWALS`, `BLOCKRADAR_GBP_PAYOUTS`,
  `BLOCKRADAR_USD_PAYOUTS`, `BLOCKRADAR_CAD_PAYOUTS`, `BLOCKRADAR_OFFRAMP_FLOAT_TOPUP`.
- Platform wallets (Blockradar address ids, set in `src/runtime/platform-wallets.ts`):
  `savings-hot-wallet` per network, `offramp-hot-wallet` per network.

## 5. External dependencies

| Service | Used for |
| --- | --- |
| Blockradar | Custodial wallets, Stellar signing (`signOnly`, master `signAndBroadcast`), swaps, fiat payouts, webhooks |
| Noah (through Blockradar) | GBP, USD and CAD bank delivery |
| Blend v2 (Soroban) | Savings pool; read and submit through `@blend-capital/blend-sdk` and Soroban RPC |
| Nuvion | GBP Faster Payments (separate rail) |
| PostgreSQL, Redis | Ledger, queues (BullMQ), locks and alert cooldowns |
| Better Stack (Logtail) | Log shipping only |

## 6. On-call and escalation

- Ops alerts go to Azza's internal ops WhatsApp line (`sendTechnicalIssueAlert`).
- Engineering owner: Azza engineering (Blocverse01). Business owner: Azza founder.
- Anything that moves money (treasury top-ups, refunds, ops retries, manual payouts)
  needs the business owner's approval.
- Known gaps to close are listed under "Missing from the code" in `docs/ALERTS.md`.

## 7. Change history (original pull requests)

| PR | Title | Merged (WAT date) |
| --- | --- | --- |
| #282 | Blend yield read path | 30 May 2026 |
| #349 | Stellar network support (XLM, USDC, EURC) | 8 Aug 2026 |
| #376 | Key GBP cross-border session by user id, not phone number | 23 Aug 2026 |
| #379 | Blend integration | 15 Sep 2026 |
| #751 | Add GBP UK bank payout corridor (Blockradar) | 20 Nov 2026 |
| #787 | Top up Base USDC float via Blockradar swap | 26 Nov 2026 |
| #788 | Standard gas fallback and refund on float top-up quote failure | 27 Nov 2026 |
| #790 | COMPLETED swap polls and signed Blockradar cashout retry | 27 Nov 2026 |
