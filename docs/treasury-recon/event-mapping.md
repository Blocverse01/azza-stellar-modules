# Treasury Recon Event Mapping — SE-TR-6

**Status:** Implementation — feature-flagged dogfood, not official go-live  
**Scope:** Bot event adapters + mutually exclusive buckets (PRD §7.4)

## Overview

This document describes how money-moving events from the bot are mapped to treasury reconciliation buckets. The mapping enforces mutual exclusivity between cash buckets (Lock A bridge) and Pane B P&L buckets to prevent double-count traps.

**Critical lock (PRD §7.1):** Pane B (fee_income + spread_income − transaction_costs) is computed from the same events for management view but **does NOT enter** the cash-basis bridge.

---

## Bucket Definitions

### Cash Buckets (Lock A Bridge)

| Bucket | Description |
|--------|-------------|
| `customer_inflows` | Customer money increasing company treasury (on-ramp deposits credited to float) |
| `customer_outflows` | Customer money decreasing company treasury (withdrawals, fiat payouts, card spends) |
| `treasury_transfers` | Internal moves between venues (net zero at company level when both legs settle) |
| `opex_outflows` | Operating expense cash leaving treasury |
| `other_explained` | Documented adjustments (refunds, chargebacks) with ticket/Receipt Log reference |

### Pane B Buckets (P&L Only — NOT in Bridge)

| Bucket | Description |
|--------|-------------|
| `fee_income` | Explicit platform fee charged to customers and retained |
| `spread_income` | Customer FX rate − approved cost rate (not mid) |
| `transaction_costs` | Rail costs from cost config per venue/product path |

---

## Gross vs Net Mapping Table

| Product Path | Cash Bucket | Cash Treatment | Pane B | Description |
|--------------|-------------|----------------|--------|-------------|
| **On-ramp** | `customer_inflows` | Gross (full deposit credited) | `fee_income`, `spread_income` | Customer pays X, float receives full amount. Fee/spread calculated separately from rate difference. |
| **Fiat Payout (SafeHaven)** | `customer_outflows` | Net (after fee deduction) | `fee_income`, `transaction_costs` | Customer receives net after fee. Fee embedded in crypto debit, NOT additional cash. |
| **Fiat Payout (PalmPay)** | `customer_outflows` | Net (after fee deduction) | `fee_income`, `transaction_costs` | Same as SafeHaven. Cash outflow = NGN disbursed to bank. |
| **Fiat Payout (Other)** | `customer_outflows` | Net (after fee deduction) | `fee_income`, `transaction_costs` | Bell, Honeycoin, YellowCard, etc. — same treatment. |
| **Card Create & Fund** | `customer_outflows` | Gross (wallet debit amount) | `fee_income` | Wallet debited for usdFace + fees. Creation fee and funding fee retained as fee_income. |
| **Card Fund (Top-up)** | `customer_outflows` | Gross (wallet debit amount) | `fee_income` | Same as create & fund. Funding fee (1% USDC/USDT, 0% cNGN) as fee_income. |
| **Card Spend** | `customer_outflows` | No fee | — | Reduces Nuvion card float. No Azza fee on spend (interchange handled by Nuvion). |
| **VAS Airtime** | `customer_outflows` | Net (embedded fee) | `fee_income`, `transaction_costs` | User pays crypto, we pay telco. Cash outflow = airtime amount to telco. |
| **VAS Data** | `customer_outflows` | Net (embedded fee) | `fee_income`, `transaction_costs` | Same as airtime. |
| **VAS Electricity** | `customer_outflows` | Net (embedded fee) | `fee_income`, `transaction_costs` | Same as airtime. |
| **Cross-border Payout** | `customer_outflows` | Net (embedded fee/spread) | `fee_income`, `spread_income`, `transaction_costs` | User sends crypto, recipient gets local fiat. Fee and FX spread embedded in rate. |

---

## Double-Count Trap Bans (PRD §7.4)

| Trap | Example | Why It Fails |
|------|---------|--------------|
| Fee on deposit AND `fee_income` from same event as cash + P&L | On-ramp: ₦10,100 gross cash + ₦100 fee_income as if fee were extra cash | Double-count — fee already in gross or should be split |
| Embedded spread inside flow AND `spread_income` as cash | FX: customer rate includes spread, then add spread_income to cash | Double-count — spread already embedded |
| Metrics Fees Earned into bridge | Using dashboard aggregates in Lock A | Metrics is not SoT |
| Card/VAS miscoded as `spread_income` | Card creation fee → spread_income | Wrong bucket — should be fee_income |
| `fee_income` / `spread_income` / `transaction_costs` in bridge | Pane B line items entering Lock A math | Violates Lock A — Pane B is management only |

### Worked Split Example (PRD §7.4)

If customer pays ₦10,100 and float receives ₦10,000 with ₦100 fee retained:

| Line | Cash (Lock A) | Pane B |
|------|---------------|--------|
| `customer_inflows` | +₦10,000 | — |
| `fee_income` | — | +₦100 |

**Never:** +₦10,100 cash **AND** +₦100 fee as if fee were extra cash.

---

## Implementation Notes

### Idempotent Key Normalization (SE-TR-8)

For dual-rail detection, idempotent keys are normalized by stripping:
- `:dup:` markers
- `_retry` suffixes
- `:retry:` markers
- `_dup` trailing markers

This ensures retry variants of the same economic unit are grouped together.

### Provider Session Extraction

Session IDs are extracted from:
1. `providerAttempts[].providerTransactionId` (explicit)
2. `providerAttempts[].providerResponse.sessionId` (SafeHaven)
3. `providerAttempts[].providerResponse.orderNo` (PalmPay)
4. `providerAttempts[].providerResponse.order_no` (PalmPay snake_case)
5. `providerAttempts[].providerResponse.transferId` (other providers)

The user_a bug stored SafeHaven sessionId only in rawResponse — this extraction covers that case.

---

## Feature Flag

Treasury recon is feature-flagged under `TREASURY_RECON_ENABLED`. This is **dogfood only** — not official go-live. The daily SafeHaven rail statement pull (`docs/treasury-recon/safehaven-rail-daily-pull.md`) is gated on the same flag and stays off until TC flips it.

---

## Related Tickets

- **SE-TR-6:** Bot event adapters + mutually exclusive buckets
- **SE-TR-8:** Dual-rail detector (idempotent_key normalization + ≥2 success sessions)
- **SE-TR-10:** Golden fixtures (double-payout + create-and-fund stuck) — SafeHaven/user_a-class + stuck CAF fixtures implemented
- **SE-TR-RAIL-A2:** PalmPay CSV statement ingest (`docs/treasury-recon/palmpay-rail-csv-ingest.md`)

---

## SE-TR-10: Golden Fixtures

### Double-Payout Detection (Audit Tier A)

**SafeHaven/user_a-class fixture:**
- Index case: 12 Sep 2026 — ₦3,604 (~$2.40) double payment
- One crypto debit, two fiat rows completed, two distinct SafeHaven sessions
- Residual = $0 (both cash outflows "explain" treasury movement)
- **MUST fire `dual_rail_success` even at residual $0** — fail closed contract

**Detection contract:**
- Same durable `idempotent_key` (normalized) OR same base crypto hash
- AND ≥2 distinct provider sessionIds/orderNos in Completed/success
- Fire independent of residual (pattern flag at $0 threshold)

### Stuck Create-and-Fund Detection (Nuvion 503-style)

**Exception type:** `orphan_stuck_create_fund`

**Stuck phases:**
| Phase | Condition | Treasury Impact |
|-------|-----------|-----------------|
| `pre_card` | `wallet_debit_tx_hash` present, `card_id` null, status `pending_debit` | User charged, no card |
| `post_card_pre_allocate` | `card_id` present, status `card_created` | Card frozen, unfunded |
| `post_allocate` | status `pending_allocate` | Float replenished, allocation incomplete |

**Detection contract:**
- `wallet_debit_tx_hash !== null` (treasury impacted)
- AND `status !== 'completed'` (flow incomplete)
- Fire as pattern flag (independent of residual)

**NOT stuck:**
- `status === 'completed'` (successful)
- `wallet_debit_tx_hash === null` (no treasury impact)

---

## References

- PRD: `docs/incentives/product-spec.md` §7 (Bridge math)
- Audit r1: `uploads/audit-review-prd-daily-treasury-recon-2026-09-15_0429.md`
- Audit r3: `uploads/audit-review-prd-daily-treasury-recon-2026-09-15-r3_ac6d.md`
