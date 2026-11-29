# Blend savings testnet verification

The live harness proves the inventory-backed event chain against Blockradar,
Stellar testnet, Soroban RPC, and a real Blend testnet pool. It is deliberately
excluded from ordinary CI because it moves funded testnet assets.

Prerequisites:

- Run the application with a publicly reachable Blockradar webhook URL, or set
  `SAVINGS_TESTNET_E2E_START_WORKERS=true` and run the webhook server separately.
- Use `WEB3_ENVIRONMENT=testnet`.
- Configure and enable the savings deposit feature flag for a KYC-verified test user.
- Fund that user's supported non-Stellar USDC wallet, the matching source treasury,
  the Stellar savings treasury, and the configured Stellar master wallet with
  enough XLM to sponsor fee-bump envelopes.
- Configure `BLEND_POOL_ID`, `SOROBAN_RPC_URL`, Blockradar credentials, treasury IDs,
  and all savings fee settings. Savings discovers the Stellar master wallet
  identity through Blockradar; no separate fee-payer address ID is configured.

Run:

```bash
RUN_SAVINGS_TESTNET_E2E=I_UNDERSTAND_THIS_MOVES_TESTNET_FUNDS \
SAVINGS_TESTNET_E2E_USER_ID=<verified-test-user-id> \
SAVINGS_TESTNET_E2E_AMOUNT_USDC=1 \
pnpm run test:savings-testnet
```

The test fails unless the selected route is inventory-backed and each of source
debit, Stellar credit, and Blend stake confirms with a transaction hash. On
success it prints an evidence JSON object containing the operation ID, hashes,
and the Blend position before and after the deposit. Attach that output and the
corresponding webhook payloads to the finance/security review packet.
