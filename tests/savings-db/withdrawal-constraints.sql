\set ON_ERROR_STOP on

BEGIN;

INSERT INTO public.user_v2 (id, primary_whatsapp_phone_number)
VALUES ('savings-withdrawal-schema-user', '');

INSERT INTO savings.savings_accounts (
    id,
    user_id,
    pool_id,
    stellar_address_id,
    stellar_address,
    status
) VALUES (
    'savings-withdrawal-schema-account',
    'savings-withdrawal-schema-user',
    'test-pool',
    'test-address-id',
    'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    'active'
);

INSERT INTO savings.savings_withdrawals (
    id,
    account_id,
    mode,
    amount_usdc,
    quoted_position_usdc,
    max_network_fee_xlm,
    estimated_fee_usdc,
    max_fee_usdc,
    fee_payer_wallet_id,
    fee_payer_address,
    utilization_at_quote,
    confirmation_expires_at
) VALUES (
    'withdrawal-1',
    'savings-withdrawal-schema-account',
    'partial',
    1.0000000,
    10.0000000,
    0.1000000,
    0.0200000,
    0.0220000,
    'fee-payer-id',
    'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    0.500000000,
    NOW() + INTERVAL '10 minutes'
);

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_withdrawals
        SET status = 'completed'
        WHERE id = 'withdrawal-1';
        RAISE EXCEPTION 'expected illegal withdrawal transition to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

UPDATE savings.savings_withdrawals
SET status = 'liquidity_pending', liquidity_deadline_at = NOW() + INTERVAL '1 hour'
WHERE id = 'withdrawal-1';

INSERT INTO savings.savings_mutation_leases (
    account_id,
    operation_type,
    operation_id
) VALUES (
    'savings-withdrawal-schema-account',
    'withdrawal',
    'withdrawal-1'
);

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_mutation_leases
        SET status = 'released'
        WHERE operation_type = 'withdrawal' AND operation_id = 'withdrawal-1';
        RAISE EXCEPTION 'expected nonterminal lease release to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

INSERT INTO savings.savings_ledger (
    id,
    account_id,
    amount_usdc,
    funding_route,
    source_chain,
    source_asset_id,
    network_fee_amount,
    network_fee_asset_id,
    estimated_blend_fee_xlm,
    estimated_fee_usdc,
    max_fee_usdc,
    fee_payer_wallet_id,
    fee_payer_address,
    confirmation_expires_at
) VALUES (
    'deposit-1',
    'savings-withdrawal-schema-account',
    1.0000000,
    'stellar_direct',
    'Stellar',
    'usdc',
    0.0100000,
    'xlm',
    0.0100000,
    0.0100000,
    0.0110000,
    'fee-payer-id',
    'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    NOW() + INTERVAL '10 minutes'
);

DO $$
BEGIN
    BEGIN
        INSERT INTO savings.savings_mutation_leases (
            account_id,
            operation_type,
            operation_id
        ) VALUES (
            'savings-withdrawal-schema-account',
            'deposit',
            'deposit-1'
        );
        RAISE EXCEPTION 'expected deposit-withdrawal lease race to fail';
    EXCEPTION WHEN unique_violation THEN
        NULL;
    END;
END;
$$;

DO $$
BEGIN
    BEGIN
        INSERT INTO savings.savings_mutation_leases (
            account_id,
            operation_type,
            operation_id
        ) VALUES (
            'savings-withdrawal-schema-account',
            'withdrawal',
            'missing-withdrawal'
        );
        RAISE EXCEPTION 'expected mismatched lease target to fail';
    EXCEPTION WHEN foreign_key_violation THEN
        NULL;
    END;
END;
$$;

UPDATE savings.savings_withdrawals
SET status = 'unstake_pending'
WHERE id = 'withdrawal-1';

INSERT INTO savings.savings_unstake_attempts (
    id,
    operation_id,
    attempt_index,
    reference,
    position_balance_before_usdc,
    principal_reduction_usdc
) VALUES (
    'unstake-attempt-1',
    'withdrawal-1',
    0,
    'savings-unstake-withdrawal-1-0',
    10.0000000,
    1.0000000
);

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_unstake_attempts
        SET status = 'confirmed'
        WHERE id = 'unstake-attempt-1';
        RAISE EXCEPTION 'expected created-to-confirmed attempt transition to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_unstake_attempts
        SET reference = 'changed-reference'
        WHERE id = 'unstake-attempt-1';
        RAISE EXCEPTION 'expected immutable attempt reference update to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

UPDATE savings.savings_unstake_attempts
SET status = 'failed', failure_reason = 'deterministic contract failure'
WHERE id = 'unstake-attempt-1';

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_withdrawals
        SET status = 'liquidity_pending'
        WHERE id = 'withdrawal-1';
        RAISE EXCEPTION 'expected non-liquidity recovery transition to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

DO $$
BEGIN
    BEGIN
        DELETE FROM savings.savings_unstake_attempts
        WHERE id = 'unstake-attempt-1';
        RAISE EXCEPTION 'expected append-only attempt deletion to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

UPDATE savings.savings_withdrawals
SET status = 'failed', failure_reason = 'test terminal failure'
WHERE id = 'withdrawal-1';

UPDATE savings.savings_mutation_leases
SET status = 'released'
WHERE operation_type = 'withdrawal' AND operation_id = 'withdrawal-1';

INSERT INTO savings.savings_withdrawals (
    id, account_id, mode, amount_usdc, quoted_position_usdc,
    max_network_fee_xlm, estimated_fee_usdc, max_fee_usdc,
    fee_payer_wallet_id, fee_payer_address, utilization_at_quote,
    confirmation_expires_at
) VALUES (
    'withdrawal-fee-flow', 'savings-withdrawal-schema-account', 'partial', 1.0000000,
    10.0000000, 0.1000000, 0.0200000, 0.0220000,
    'fee-payer-id', 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    0.500000000, NOW() + INTERVAL '10 minutes'
);

UPDATE savings.savings_withdrawals
SET status = 'liquidity_pending', liquidity_deadline_at = NOW() + INTERVAL '1 hour'
WHERE id = 'withdrawal-fee-flow';

INSERT INTO savings.savings_mutation_leases (account_id, operation_type, operation_id)
VALUES ('savings-withdrawal-schema-account', 'withdrawal', 'withdrawal-fee-flow');

UPDATE savings.savings_withdrawals SET status = 'unstake_pending'
WHERE id = 'withdrawal-fee-flow';

UPDATE savings.savings_withdrawals SET charged_fee_usdc = 0.0200000
WHERE id = 'withdrawal-fee-flow';

INSERT INTO savings.savings_unstake_attempts (
    id, operation_id, attempt_index, reference,
    position_balance_before_usdc, principal_reduction_usdc
) VALUES (
    'unstake-attempt-fee-flow', 'withdrawal-fee-flow', 0,
    'savings-unstake-withdrawal-fee-flow-0', 10.0000000, 1.0000000
);

UPDATE savings.savings_unstake_attempts SET status = 'submitted'
WHERE id = 'unstake-attempt-fee-flow';
UPDATE savings.savings_unstake_attempts SET status = 'confirmed'
WHERE id = 'unstake-attempt-fee-flow';
UPDATE savings.savings_withdrawals SET status = 'fee_collection_pending'
WHERE id = 'withdrawal-fee-flow';

INSERT INTO savings.savings_withdrawal_fee_attempts (
    id, operation_id, attempt_index, reference, amount_usdc
) VALUES (
    'withdrawal-fee-attempt-1', 'withdrawal-fee-flow', 0,
    'savings-withdrawal-fee-withdrawal-fee-flow-0', 0.0200000
);

DO $$
BEGIN
    BEGIN
        UPDATE savings.savings_withdrawals
        SET charged_fee_usdc = 0.0190000
        WHERE id = 'withdrawal-fee-flow';
        RAISE EXCEPTION 'expected charged fee mutation to fail';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
END;
$$;

UPDATE savings.savings_withdrawal_fee_attempts SET status = 'submitted'
WHERE id = 'withdrawal-fee-attempt-1';
UPDATE savings.savings_withdrawal_fee_attempts SET status = 'confirmed'
WHERE id = 'withdrawal-fee-attempt-1';
UPDATE savings.savings_withdrawals
SET status = 'completed', principal_reduction_usdc = 1.0000000
WHERE id = 'withdrawal-fee-flow';
UPDATE savings.savings_mutation_leases SET status = 'released'
WHERE operation_type = 'withdrawal' AND operation_id = 'withdrawal-fee-flow';

-- A terminal provider failure after the source debit must be representable in
-- the ledger; otherwise monitoring sees a permanently pending operation.
INSERT INTO savings.savings_accounts (id, user_id, pool_id, status)
VALUES
    ('savings-credit-failure-account', 'savings-withdrawal-schema-user', 'credit-failure-pool', 'ready'),
    ('savings-stake-failure-account', 'savings-withdrawal-schema-user', 'stake-failure-pool', 'ready');

INSERT INTO savings.savings_ledger (
    id, account_id, amount_usdc, funding_route, source_chain, source_asset_id,
    source_treasury_address_id, source_treasury_address,
    network_fee_amount, network_fee_asset_id, estimated_blend_fee_xlm,
    estimated_fee_usdc, max_fee_usdc, fee_payer_wallet_id,
    fee_payer_address, confirmation_expires_at
) VALUES
    (
        'deposit-credit-failure', 'savings-credit-failure-account', 1.0000000,
        'inventory', 'Base', 'usdc', 'base-treasury-id',
        '0x0000000000000000000000000000000000000001',
        0.0010000, 'native:Base', 0.0100000,
        0.0100000, 0.0110000, 'fee-payer-id',
        'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        NOW() + INTERVAL '10 minutes'
    ),
    (
        'deposit-stake-failure', 'savings-stake-failure-account', 1.0000000,
        'stellar_direct', 'Stellar', 'usdc', NULL, NULL,
        0.0010000, 'native:Stellar', 0.0100000,
        0.0100000, 0.0110000, 'fee-payer-id',
        'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        NOW() + INTERVAL '10 minutes'
    );

INSERT INTO savings.savings_mutation_leases (account_id, operation_type, operation_id)
VALUES
    ('savings-credit-failure-account', 'deposit', 'deposit-credit-failure'),
    ('savings-stake-failure-account', 'deposit', 'deposit-stake-failure');

UPDATE savings.savings_ledger SET status = 'source_debit_pending'
WHERE id IN ('deposit-credit-failure', 'deposit-stake-failure');
UPDATE savings.savings_ledger SET status = 'source_debited'
WHERE id = 'deposit-credit-failure';
UPDATE savings.savings_ledger SET status = 'stellar_credit_pending'
WHERE id = 'deposit-credit-failure';
UPDATE savings.savings_ledger SET status = 'failed', failure_reason = 'credit rejected'
WHERE id = 'deposit-credit-failure';

UPDATE savings.savings_ledger SET status = 'address_preparation_pending'
WHERE id = 'deposit-stake-failure';
UPDATE savings.savings_ledger SET status = 'stake_pending'
WHERE id = 'deposit-stake-failure';
UPDATE savings.savings_ledger SET status = 'failed', failure_reason = 'stake rejected'
WHERE id = 'deposit-stake-failure';

UPDATE savings.savings_mutation_leases
SET status = 'released'
WHERE operation_type = 'deposit'
  AND operation_id IN ('deposit-credit-failure', 'deposit-stake-failure')
  AND status = 'active';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM savings.savings_ledger
        WHERE id IN ('deposit-credit-failure', 'deposit-stake-failure')
          AND status <> 'failed'
    ) THEN
        RAISE EXCEPTION 'expected terminal deposit failures to be ledger-visible';
    END IF;
    IF EXISTS (
        SELECT 1 FROM savings.savings_mutation_leases
        WHERE operation_type = 'deposit'
          AND operation_id IN ('deposit-credit-failure', 'deposit-stake-failure')
          AND status <> 'released'
    ) THEN
        RAISE EXCEPTION 'expected terminal deposit failure leases to be released';
    END IF;
END;
$$;

-- Inventory-backed cross-chain withdrawals remain nonterminal through the
-- sponsored Stellar sweep and complete only after the destination payout.
INSERT INTO savings.savings_accounts (id, user_id, pool_id, status)
VALUES ('cross-chain-withdrawal-account', 'savings-withdrawal-schema-user', 'cross-chain-pool', 'active');

INSERT INTO savings.savings_withdrawals (
    id, account_id, mode, amount_usdc, quoted_position_usdc,
    estimated_network_fee_xlm, max_network_fee_xlm,
    estimated_fee_usdc, max_fee_usdc, fee_payer_wallet_id, fee_payer_address,
    destination_chain, destination_address_id, destination_address,
    stellar_treasury_address_id, stellar_treasury_address,
    payout_treasury_address_id, payout_treasury_address,
    utilization_at_quote, confirmation_expires_at
) VALUES (
    'cross-chain-withdrawal', 'cross-chain-withdrawal-account', 'partial',
    5.0000000, 10.0000000, 0.0100000, 0.0200000,
    0.1000000, 0.1100000, 'fee-payer-id',
    'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    'Base', 'base-user-address-id',
    '0x0000000000000000000000000000000000000002',
    'stellar-treasury-id',
    'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    'base-treasury-id',
    '0x0000000000000000000000000000000000000001',
    0.500000000, NOW() + INTERVAL '10 minutes'
);

INSERT INTO savings.savings_mutation_leases (account_id, operation_type, operation_id)
VALUES ('cross-chain-withdrawal-account', 'withdrawal', 'cross-chain-withdrawal');
INSERT INTO savings.savings_withdrawal_reservations (
    operation_id, destination_chain, treasury_address_id, amount_usdc, expires_at
) VALUES (
    'cross-chain-withdrawal', 'Base', 'base-treasury-id', 5.0000000,
    NOW() + INTERVAL '2 hours'
);

UPDATE savings.savings_withdrawals SET status = 'liquidity_pending'
WHERE id = 'cross-chain-withdrawal';
UPDATE savings.savings_withdrawals SET status = 'unstake_pending'
WHERE id = 'cross-chain-withdrawal';
UPDATE savings.savings_withdrawals SET charged_fee_usdc = 0.1000000
WHERE id = 'cross-chain-withdrawal';
INSERT INTO savings.savings_unstake_attempts (
    id, operation_id, attempt_index, reference,
    position_balance_before_usdc, principal_reduction_usdc
) VALUES (
    'cross-chain-unstake-attempt', 'cross-chain-withdrawal', 0,
    'savings-unstake-cross-chain-withdrawal-0', 10.0000000, 2.5000000
);
UPDATE savings.savings_unstake_attempts SET status = 'submitted'
WHERE id = 'cross-chain-unstake-attempt';
UPDATE savings.savings_unstake_attempts SET status = 'confirmed'
WHERE id = 'cross-chain-unstake-attempt';
UPDATE savings.savings_withdrawals
SET status = 'stellar_sweep_pending', principal_reduction_usdc = 2.5000000,
    payout_amount_usdc = 4.9000000
WHERE id = 'cross-chain-withdrawal';

INSERT INTO savings.savings_withdrawal_sweep_attempts (
    id, operation_id, attempt_index, reference, amount_usdc
) VALUES (
    'cross-chain-sweep-attempt', 'cross-chain-withdrawal', 0,
    'savings-withdrawal-sweep-cross-chain-withdrawal-0', 5.0000000
);
UPDATE savings.savings_withdrawal_sweep_attempts SET status = 'submitted'
WHERE id = 'cross-chain-sweep-attempt';
UPDATE savings.savings_withdrawal_sweep_attempts SET status = 'confirmed'
WHERE id = 'cross-chain-sweep-attempt';
UPDATE savings.savings_withdrawals SET status = 'destination_payout_pending'
WHERE id = 'cross-chain-withdrawal';

INSERT INTO savings.savings_withdrawal_payout_attempts (
    id, operation_id, attempt_index, reference, amount_usdc
) VALUES (
    'cross-chain-payout-attempt', 'cross-chain-withdrawal', 0,
    'savings-withdrawal-payout-cross-chain-withdrawal-0', 4.9000000
);
UPDATE savings.savings_withdrawal_payout_attempts SET status = 'submitted'
WHERE id = 'cross-chain-payout-attempt';
UPDATE savings.savings_withdrawal_payout_attempts SET status = 'confirmed'
WHERE id = 'cross-chain-payout-attempt';
UPDATE savings.savings_withdrawals SET status = 'completed'
WHERE id = 'cross-chain-withdrawal';
UPDATE savings.savings_withdrawal_reservations SET status = 'consumed'
WHERE operation_id = 'cross-chain-withdrawal';
UPDATE savings.savings_mutation_leases SET status = 'released'
WHERE operation_type = 'withdrawal' AND operation_id = 'cross-chain-withdrawal';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM savings.savings_withdrawals
        WHERE id = 'cross-chain-withdrawal'
          AND status = 'completed'
          AND destination_chain = 'Base'
          AND payout_amount_usdc = 4.9000000
    ) THEN
        RAISE EXCEPTION 'expected cross-chain withdrawal to complete after payout';
    END IF;
    IF EXISTS (
        SELECT 1 FROM savings.savings_withdrawal_reservations
        WHERE operation_id = 'cross-chain-withdrawal' AND status <> 'consumed'
    ) THEN
        RAISE EXCEPTION 'expected destination inventory reservation to be consumed';
    END IF;
END;
$$;

ROLLBACK;

SELECT 'savings withdrawal constraints verified' AS result;
