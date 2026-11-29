# Azza Savings: USDC journey

## Conversation

- `SAVINGS` opens onboarding with current APY and annual earnings examples for 50, 100, 1,000 and 10,000 USDC.
- `SAVE 250 USDC`, or an amount entered during the active savings conversation, shows a one-year estimate. No wallet balance, deposit reservation or PIN is required for an estimate.
- Estimates assume the current APY remains unchanged and exclude fees. The percentage is the pool's current USDC APY, not an amount-specific rate. Estimates expire after ten minutes.
- `YES` or Continue prepares the funded deposit quote using existing balance, KYC, network, fee and treasury checks. Insufficient funds preserve the estimate.
- The quote displays source network, amount saved, `Fees: up to … USDC`, and maximum total wallet debit. Fees are added to the principal. Existing gas reimbursement is unchanged; the copy does not promise free sponsored gas.
- Confirm opens the existing secure transaction PIN Flow. The PIN never needs to be sent in chat. Five incorrect savings PIN attempts lock further attempts for fifteen minutes.
- Server-side authorization binds the user and immutable deposit operation to an opaque token, with a lifetime no longer than the quote's remaining validity. Ownership, expiry and idempotency are rechecked by the deposit service after PIN validation.
- Cancellation invalidates the underlying quote, including previously opened PIN forms. A pending quote must be cancelled before changing its amount.
- Successful PIN approval reports processing. Existing settlement notifications announce successful savings only when the backend marks the stake confirmed.

## Discovery and help

- `SAVINGS RATE` and `SAVINGS APY` display the current rate.
- `SAVINGS BALANCE` displays principal, current value and yield/loss.
- `SAVINGS HISTORY` (or HISTORY in an active savings conversation) sends a short `/s` URL to the private Azza Web savings page. The page shows the current balance, principal, yield/loss, APY and latest ten deposit/withdrawal records for the token owner and configured pool, with deposit/withdrawal filters. It is activity history, not historical APY or a performance chart.
- How it works explains Blend, variable returns, possible losses, liquidity-dependent withdrawals, fees, supported commands and USDC-only funding. It preserves the current estimate/quote.
- USDT and other token conversions are not included. Existing inventory-backed USDC routes remain available when configured and funded.

## Deployment verification

No database migration is required. Savings history is hosted in the sibling `new-azza-landing-page` repository at `https://www.useazza.com/savings`. Savings reuses the bot's existing `PARTNER_DASHBOARD_BASE_URL`, which defaults to `https://www.useazza.com`; no new environment variable is required. Keep `WEB_APP_BASE_URL` for the separate web-chat fallback. The website reuses the partner dashboard's server-only `BACKEND_API_URL` and `FE_API_TOKEN`; the bot must have the matching `FE_API_TOKEN`. Its `/api/savings/history` proxy calls the bot's POST `/api/savings/history`, which validates server credentials and resolves the private token to the owner. Deploy both repositories before requesting fresh links. `/s#token` redirects to `/savings` with the fragment preserved. Redis stores only a hash of the token with its owner, pool and expiry. The 192-bit token permits read-only history access for 15 minutes, with no login or transaction permissions. Forwarded links grant the same read access until expiry. Missing/expired links prompt a fresh SAVINGS HISTORY request, and history API responses use `Cache-Control: no-store`. The existing Azza Web history routes remain temporarily compatible with previously issued links. This reuses the existing transaction-confirmation WhatsApp Flow. Validate the deployed Flow accepts and returns transaction details containing `transactionType: SAVINGS_DEPOSIT`, `userId` and `authorizationToken`, just as it passes existing transaction details. The remotely published Flow definition is not stored in this repository and was not modified by this change.

Use a test account to check onboarding before PIN setup, amount changes, USDT rejection, current rate, empty history, insufficient funds, Help preserving the quote, cancellation, expired quotes, incorrect PINs and replayed confirmation. Confirm only an intended test deposit; automated tests do not send funds or WhatsApp messages.

Branded flyers and a historical APY webpage are not part of this implementation. The reported production stake/webhook discrepancy is a separate settlement issue; verify its transaction hash before retrying that existing deposit.

## Local history page

For local development, run the main website in `../new-azza-landing-page` and set the bot's `PARTNER_DASHBOARD_BASE_URL=http://localhost:3000` (or its chosen port). Restart the bot after changing configuration and request a fresh History link. A localhost link works only on the development computer.

The page does not cache personal history or balances. A missing live pool response leaves the recorded activity readable and labels live values unavailable. Empty history, expired-link, loading, error and retry states are implemented. `node --test tools/azza-web/tests/savings.test.cjs` checks the compiled gateway’s token forwarding and rejection of browser-supplied user IDs (run the web build first).


Savings withdrawal treasury shortages on Base/Solana send an alert to the existing `TECHNICAL_SUPPORT_NUMBERS` via `WA_PHONE_NUMBER_ID`. The alert includes balance, existing reservations, required USDC, shortfall, and withdrawal ID. Redis limits successful alerts to one per network/pool/environment every 15 minutes; failed delivery releases the cooldown for the next attempt. Alerts are triggered by rejected confirmation attempts, not a periodic balance monitor. User messaging remains the temporary-unavailability notice.
