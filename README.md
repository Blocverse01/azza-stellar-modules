# Azza Stellar modules (extract)

This repository is a read-only extract of the Stellar-related code from Azza's
private monorepo (`Azza-whatsapp-bot`). It was prepared for the Stellar Community
Fund (SCF #44) reviewers so they can read the code behind the integration without
access to the full product codebase.

It is **not** a runnable service. Files keep their original paths so references
in the docs and the original pull requests still line up, but the rest of the
monorepo (WhatsApp bot, other payout rails, shared runtime) is not here.

- Source: `Blocverse01/Azza-whatsapp-bot`, `main` at commit `feaeabac0ed8` (29 Nov 2026).
- History: this repository starts with a fresh git history. No commits from the
  monorepo were copied.
- Secrets: no `.env` files, keys or wallet secrets are included. Environment
  variable names are listed in `.env.example` with empty values.

## What is in here

| Area | Paths | Original PRs |
| --- | --- | --- |
| Stellar wallets (XLM, USDC, EURC on Blockradar) | `src/resources/web3/core/*`, `src/app/AzzaWalletManager/providers/blockradar/**`, `src/runtime/platform-wallets.ts`, `src/runtime/blockradar.ts`, `src/app/WalletAssetManagement/config.ts` | #349 |
| Blend v2 savings on Stellar | `src/fx/savings/**`, `src/db/schema/savings.ts`, `src/app/alerts/savings.ts`, `src/app/WhatsAppBot/savings/**`, `src/runtime/blockradar-webhook.ts`, `drizzle/0058`–`0068`, `tests/savings-*`, `__tests__/unit/fx/savings/**` | #282 (read path), #379 (full integration) |
| Blockradar master-wallet client (signing, swaps, webhooks) | `src/app/Blockradar/**` | #379 and later |
| GBP offramp through Blockradar (Noah rail), incl. Stellar to Base float top-up | `src/fx/blockradar-fiat/**`, `src/fx/fiat-payout/provider-execution/executors/BlockradarFiatExecutor.ts`, `drizzle/0124`–`0126` | #751, #787, #788, #790 |
| GBP payouts through Nuvion | `src/fx/nuvion/**`, `src/fx/fiat-payout/provider-execution/executors/NuvionExecutor.ts` | – |
| Cross-border session keying | `src/fx/cross-border/**` | #376 |
| Provider routing, health score, circuit breaker, low-liquidity parking | `src/fx/fiat-payout/provider-router/*`, `src/fx/fiat-payout/low-liquidity/**`, `src/app/alerts/liquidity*.ts` | – |
| Treasury reconciliation | `src/fx/treasury-recon/**`, `drizzle/0069`–`0070`, `docs/treasury-recon/**` | – |
| Handover docs | `docs/ARCHITECTURE.md`, `docs/RUNBOOK-savings.md`, `docs/RUNBOOK-payouts.md`, `docs/ALERTS.md`, `docs/HANDOVER.md` | written for this extract |

Existing engineering docs from the monorepo are kept as they were:
`docs/blend-v2-integration-guide.md`, `docs/blend-integration-plan.md`,
`docs/azza-savings-user-journey.md`, `docs/savings/testnet-e2e.md`, `docs/treasury-recon/*`.

Start with `docs/HANDOVER.md`.

## What was changed from the original files

- **Stubs.** Modules the extract imports but does not include are replaced by
  stub files at their original paths. Each stub declares only the names that are
  imported, typed `any`, with a header saying it is a stub. `STUBS.md` lists them.
- **`src/constants/env.ts`** is trimmed to the variables these modules read,
  keeping their original validation rules.
- **Identifiers scrubbed.** Blockradar wallet and asset IDs, hot-wallet
  addresses, bank account numbers and names in test fixtures, a contact email
  and one real transaction ID were replaced with placeholders. The code logic is
  unchanged. Token contract and issuer addresses (USDC, EURC and so on) are
  public and were kept.
- `drizzle/meta/*` snapshots are not included (they are generated files of
  about 12k lines each).

## Security scanning

The tree and history were scanned with gitleaks and trufflehog before the first
push. `.gitleaks.toml` allowlists two test files that use obvious dummy values
(a `0123…`/`fedc…` hex test key and test idempotency keys); see the comments in
that file.
