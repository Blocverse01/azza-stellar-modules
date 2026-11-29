import { sql } from 'drizzle-orm';
import {
    check,
    index,
    integer,
    numeric,
    pgSchema,
    text,
    timestamp,
    uniqueIndex,
} from 'drizzle-orm/pg-core';
import { userV2 } from '@/db/schema/user';

export const savingsSchema = pgSchema('savings');

const id = (name = 'id') =>
    text(name)
        .primaryKey()
        .default(sql`gen_random_uuid()::text`);
const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const savingsAccountStatusEnum = savingsSchema.enum('savings_account_status', [
    'provisioning',
    'ready',
    'active',
    'blocked',
]);

export const savingsLedgerStatusEnum = savingsSchema.enum('savings_ledger_status', [
    'awaiting_confirmation',
    'address_preparation_pending',
    'source_debit_pending',
    'source_debited',
    'stellar_credit_pending',
    'stellar_credited',
    'stake_pending',
    'active',
    'cancelled',
    'failed',
]);

export const savingsAttemptStatusEnum = savingsSchema.enum('savings_attempt_status', [
    'created',
    'submitted',
    'reconciling',
    'confirmed',
    'failed',
]);

export const savingsReservationStatusEnum = savingsSchema.enum('savings_reservation_status', [
    'reserved',
    'consumed',
    'released',
]);

export const savingsWithdrawalModeEnum = savingsSchema.enum('savings_withdrawal_mode', [
    'partial',
    'full',
]);

export const savingsWithdrawalStatusEnum = savingsSchema.enum('savings_withdrawal_status', [
    'awaiting_confirmation',
    'liquidity_pending',
    'unstake_pending',
    'fee_collection_pending',
    'stellar_sweep_pending',
    'destination_payout_pending',
    'completed',
    'cancelled',
    'failed',
]);

export const savingsMutationLeaseStatusEnum = savingsSchema.enum(
    'savings_mutation_lease_status',
    ['active', 'released']
);

/** One long-lived Blend position per user/pool. */
export const savingsAccounts = savingsSchema.table(
    'savings_accounts',
    {
        id: id(),
        userId: text('user_id')
            .notNull()
            .references(() => userV2.id, { onDelete: 'restrict' }),
        poolId: text('pool_id').notNull(),
        stellarAddressId: text('stellar_address_id'),
        stellarAddress: text('stellar_address'),
        status: savingsAccountStatusEnum().notNull().default('provisioning'),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_accounts_user_pool_key').on(table.userId, table.poolId),
        uniqueIndex('savings_accounts_stellar_address_id_key')
            .on(table.stellarAddressId)
            .where(sql`${table.stellarAddressId} IS NOT NULL`),
        check(
            'savings_accounts_stellar_address_pair_check',
            sql`(${table.stellarAddressId} IS NULL) = (${table.stellarAddress} IS NULL)`
        ),
    ]
);

/** One row per deposit operation. Blend is the balance of record. */
export const savingsLedger = savingsSchema.table(
    'savings_ledger',
    {
        id: id(),
        accountId: text('account_id')
            .notNull()
            .references(() => savingsAccounts.id, { onDelete: 'restrict' }),
        amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }).notNull(),
        fundingRoute: text('funding_route').notNull().default('inventory'),
        sourceChain: text('source_chain').notNull(),
        sourceAssetId: text('source_asset_id').notNull(),
        sourceTreasuryAddressId: text('source_treasury_address_id'),
        sourceTreasuryAddress: text('source_treasury_address'),
        networkFeeAmount: numeric('network_fee_amount', { precision: 20, scale: 7 }).notNull(),
        networkFeeAssetId: text('network_fee_asset_id').notNull(),
        estimatedBlendFeeXlm: numeric('estimated_blend_fee_xlm', {
            precision: 20,
            scale: 7,
        }).notNull(),
        estimatedFeeUsdc: numeric('estimated_fee_usdc', { precision: 20, scale: 7 }).notNull(),
        maxFeeUsdc: numeric('max_fee_usdc', { precision: 20, scale: 7 }).notNull(),
        chargedFeeUsdc: numeric('charged_fee_usdc', { precision: 20, scale: 7 }),
        feePayerWalletId: text('fee_payer_wallet_id').notNull(),
        feePayerAddress: text('fee_payer_address').notNull(),
        status: savingsLedgerStatusEnum().notNull().default('awaiting_confirmation'),
        confirmationExpiresAt: timestamptz('confirmation_expires_at').notNull(),
        failureReason: text('failure_reason'),
        version: integer().notNull().default(0),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        index('savings_ledger_account_status_idx').on(table.accountId, table.status),
        index('savings_ledger_status_idx').on(table.status),
        uniqueIndex('savings_ledger_one_inflight_per_account_key')
            .on(table.accountId)
            .where(
                sql`${table.status} IN ('awaiting_confirmation', 'address_preparation_pending', 'source_debit_pending', 'source_debited', 'stellar_credit_pending', 'stellar_credited', 'stake_pending')`
            ),
        check(
            'savings_ledger_funding_route_check',
            sql`${table.fundingRoute} IN ('stellar_direct', 'inventory')`
        ),
        check(
            'savings_ledger_funding_route_treasury_check',
            sql`(${table.fundingRoute} = 'stellar_direct' AND ${table.sourceChain} = 'Stellar' AND ${table.sourceTreasuryAddressId} IS NULL AND ${table.sourceTreasuryAddress} IS NULL) OR (${table.fundingRoute} = 'inventory' AND ${table.sourceTreasuryAddressId} IS NOT NULL AND ${table.sourceTreasuryAddress} IS NOT NULL)`
        ),
        check('savings_ledger_amount_positive_check', sql`${table.amountUsdc} > 0`),
        check('savings_ledger_network_fee_nonnegative_check', sql`${table.networkFeeAmount} >= 0`),
        check(
            'savings_ledger_blend_fee_nonnegative_check',
            sql`${table.estimatedBlendFeeXlm} >= 0`
        ),
        check('savings_ledger_fee_usdc_nonnegative_check', sql`${table.estimatedFeeUsdc} >= 0`),
        check('savings_ledger_max_fee_usdc_positive_check', sql`${table.maxFeeUsdc} > 0`),
        check(
            'savings_ledger_charged_fee_usdc_check',
            sql`${table.chargedFeeUsdc} IS NULL OR (${table.chargedFeeUsdc} > 0 AND ${table.chargedFeeUsdc} <= ${table.maxFeeUsdc})`
        ),
        check('savings_ledger_version_nonnegative_check', sql`${table.version} >= 0`),
    ]
);

const attemptColumns = {
    id: id(),
    operationId: text('operation_id')
        .notNull()
        .references(() => savingsLedger.id, { onDelete: 'restrict' }),
    attemptIndex: integer('attempt_index').notNull(),
    status: savingsAttemptStatusEnum().notNull().default('created'),
    reference: text('reference').notNull(),
    providerTransactionId: text('provider_transaction_id'),
    txHash: text('tx_hash'),
    failureReason: text('failure_reason'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at').defaultNow().notNull(),
};

export const savingsSourceDebitAttempts = savingsSchema.table(
    'savings_source_debit_attempts',
    attemptColumns,
    (table) => [
        uniqueIndex('savings_source_debit_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_source_debit_attempt_reference_key').on(table.reference),
        index('savings_source_debit_attempt_status_idx').on(table.status),
        check('savings_source_debit_attempt_index_check', sql`${table.attemptIndex} >= 0`),
    ]
);

export const savingsStellarCreditAttempts = savingsSchema.table(
    'savings_stellar_credit_attempts',
    attemptColumns,
    (table) => [
        uniqueIndex('savings_stellar_credit_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_stellar_credit_attempt_reference_key').on(table.reference),
        index('savings_stellar_credit_attempt_status_idx').on(table.status),
        check('savings_stellar_credit_attempt_index_check', sql`${table.attemptIndex} >= 0`),
    ]
);

export const savingsStakeAttempts = savingsSchema.table(
    'savings_stake_attempts',
    attemptColumns,
    (table) => [
        uniqueIndex('savings_stake_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_stake_attempt_reference_key').on(table.reference),
        index('savings_stake_attempt_status_idx').on(table.status),
        check('savings_stake_attempt_index_check', sql`${table.attemptIndex} >= 0`),
    ]
);

export const savingsWithdrawals = savingsSchema.table(
    'savings_withdrawals',
    {
        id: id(),
        accountId: text('account_id')
            .notNull()
            .references(() => savingsAccounts.id, { onDelete: 'restrict' }),
        mode: savingsWithdrawalModeEnum().notNull(),
        amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }),
        quotedPositionUsdc: numeric('quoted_position_usdc', {
            precision: 20,
            scale: 7,
        }).notNull(),
        estimatedNetworkFeeXlm: numeric('estimated_network_fee_xlm', {
            precision: 20,
            scale: 7,
        }),
        maxNetworkFeeXlm: numeric('max_network_fee_xlm', {
            precision: 20,
            scale: 7,
        }).notNull(),
        estimatedFeeUsdc: numeric('estimated_fee_usdc', { precision: 20, scale: 7 }),
        maxFeeUsdc: numeric('max_fee_usdc', { precision: 20, scale: 7 }).notNull(),
        chargedFeeUsdc: numeric('charged_fee_usdc', { precision: 20, scale: 7 }),
        feePayerWalletId: text('fee_payer_wallet_id').notNull(),
        feePayerAddress: text('fee_payer_address').notNull(),
        destinationChain: text('destination_chain'),
        destinationAddressId: text('destination_address_id'),
        destinationAddress: text('destination_address'),
        stellarTreasuryAddressId: text('stellar_treasury_address_id'),
        stellarTreasuryAddress: text('stellar_treasury_address'),
        payoutTreasuryAddressId: text('payout_treasury_address_id'),
        payoutTreasuryAddress: text('payout_treasury_address'),
        payoutAmountUsdc: numeric('payout_amount_usdc', { precision: 20, scale: 7 }),
        utilizationAtQuote: numeric('utilization_at_quote', {
            precision: 10,
            scale: 9,
        }).notNull(),
        status: savingsWithdrawalStatusEnum().notNull().default('awaiting_confirmation'),
        confirmationExpiresAt: timestamptz('confirmation_expires_at').notNull(),
        liquidityDeadlineAt: timestamptz('liquidity_deadline_at'),
        principalReductionUsdc: numeric('principal_reduction_usdc', {
            precision: 20,
            scale: 7,
        }),
        notificationSentAt: timestamptz('notification_sent_at'),
        failureReason: text('failure_reason'),
        version: integer().notNull().default(0),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        index('savings_withdrawals_account_status_idx').on(table.accountId, table.status),
        index('savings_withdrawals_status_deadline_idx').on(
            table.status,
            table.liquidityDeadlineAt
        ),
        uniqueIndex('savings_withdrawals_one_inflight_per_account_key')
            .on(table.accountId)
            .where(sql`${table.status} NOT IN ('completed', 'cancelled', 'failed')`),
        check(
            'savings_withdrawals_destination_check',
            sql`(${table.destinationChain} IS NULL AND ${table.destinationAddressId} IS NULL AND ${table.destinationAddress} IS NULL AND ${table.stellarTreasuryAddressId} IS NULL AND ${table.stellarTreasuryAddress} IS NULL AND ${table.payoutTreasuryAddressId} IS NULL AND ${table.payoutTreasuryAddress} IS NULL) OR (${table.destinationChain} IN ('Base', 'Solana') AND ${table.destinationAddressId} IS NOT NULL AND ${table.destinationAddress} IS NOT NULL AND ${table.stellarTreasuryAddressId} IS NOT NULL AND ${table.stellarTreasuryAddress} IS NOT NULL AND ${table.payoutTreasuryAddressId} IS NOT NULL AND ${table.payoutTreasuryAddress} IS NOT NULL)`
        ),
        check(
            'savings_withdrawals_mode_amount_check',
            sql`(${table.mode} = 'full' AND ${table.amountUsdc} IS NULL) OR (${table.mode} = 'partial' AND ${table.amountUsdc} > 0)`
        ),
        check(
            'savings_withdrawals_quoted_position_positive_check',
            sql`${table.quotedPositionUsdc} > 0`
        ),
        check(
            'savings_withdrawals_estimated_fee_nonnegative_check',
            sql`${table.estimatedNetworkFeeXlm} IS NULL OR ${table.estimatedNetworkFeeXlm} >= 0`
        ),
        check(
            'savings_withdrawals_max_fee_positive_check',
            sql`${table.maxNetworkFeeXlm} > 0`
        ),
        check(
            'savings_withdrawals_estimated_fee_usdc_check',
            sql`${table.estimatedFeeUsdc} IS NULL OR ${table.estimatedFeeUsdc} >= 0`
        ),
        check('savings_withdrawals_max_fee_usdc_positive_check', sql`${table.maxFeeUsdc} > 0`),
        check(
            'savings_withdrawals_charged_fee_usdc_check',
            sql`${table.chargedFeeUsdc} IS NULL OR (${table.chargedFeeUsdc} > 0 AND ${table.chargedFeeUsdc} <= ${table.maxFeeUsdc})`
        ),
        check(
            'savings_withdrawals_utilization_check',
            sql`${table.utilizationAtQuote} >= 0 AND ${table.utilizationAtQuote} <= 1`
        ),
        check(
            'savings_withdrawals_principal_reduction_check',
            sql`${table.principalReductionUsdc} IS NULL OR ${table.principalReductionUsdc} >= 0`
        ),
        check(
            'savings_withdrawals_payout_amount_check',
            sql`${table.payoutAmountUsdc} IS NULL OR ${table.payoutAmountUsdc} > 0`
        ),
        check('savings_withdrawals_version_nonnegative_check', sql`${table.version} >= 0`),
    ]
);

export const savingsUnstakeAttempts = savingsSchema.table(
    'savings_unstake_attempts',
    {
        id: id(),
        operationId: text('operation_id')
            .notNull()
            .references(() => savingsWithdrawals.id, { onDelete: 'restrict' }),
        attemptIndex: integer('attempt_index').notNull(),
        status: savingsAttemptStatusEnum().notNull().default('created'),
        reference: text('reference').notNull(),
        providerTransactionId: text('provider_transaction_id'),
        txHash: text('tx_hash'),
        failureReason: text('failure_reason'),
        positionBalanceBeforeUsdc: numeric('position_balance_before_usdc', {
            precision: 20,
            scale: 7,
        }).notNull(),
        principalReductionUsdc: numeric('principal_reduction_usdc', {
            precision: 20,
            scale: 7,
        }).notNull(),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_unstake_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_unstake_attempt_reference_key').on(table.reference),
        index('savings_unstake_attempt_status_idx').on(table.status),
        check('savings_unstake_attempt_index_check', sql`${table.attemptIndex} >= 0`),
        check(
            'savings_unstake_attempt_position_positive_check',
            sql`${table.positionBalanceBeforeUsdc} > 0`
        ),
        check(
            'savings_unstake_attempt_principal_reduction_check',
            sql`${table.principalReductionUsdc} >= 0`
        ),
    ]
);

/** USDC recovered after a confirmed Blend withdrawal. */
export const savingsWithdrawalFeeAttempts = savingsSchema.table(
    'savings_withdrawal_fee_attempts',
    {
        id: id(),
        operationId: text('operation_id')
            .notNull()
            .references(() => savingsWithdrawals.id, { onDelete: 'restrict' }),
        attemptIndex: integer('attempt_index').notNull(),
        status: savingsAttemptStatusEnum().notNull().default('created'),
        reference: text('reference').notNull(),
        amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }).notNull(),
        providerTransactionId: text('provider_transaction_id'),
        txHash: text('tx_hash'),
        failureReason: text('failure_reason'),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_withdrawal_fee_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_withdrawal_fee_attempt_reference_key').on(table.reference),
        index('savings_withdrawal_fee_attempt_status_idx').on(table.status),
        check('savings_withdrawal_fee_attempt_index_check', sql`${table.attemptIndex} >= 0`),
        check('savings_withdrawal_fee_attempt_amount_check', sql`${table.amountUsdc} > 0`),
    ]
);

const withdrawalTransferAttemptColumns = {
    id: id(),
    operationId: text('operation_id')
        .notNull()
        .references(() => savingsWithdrawals.id, { onDelete: 'restrict' }),
    attemptIndex: integer('attempt_index').notNull(),
    status: savingsAttemptStatusEnum().notNull().default('created'),
    reference: text('reference').notNull(),
    amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }).notNull(),
    providerTransactionId: text('provider_transaction_id'),
    txHash: text('tx_hash'),
    failureReason: text('failure_reason'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at').defaultNow().notNull(),
};

/** Sponsored Stellar transfer that sweeps withdrawn USDC into inventory. */
export const savingsWithdrawalSweepAttempts = savingsSchema.table(
    'savings_withdrawal_sweep_attempts',
    withdrawalTransferAttemptColumns,
    (table) => [
        uniqueIndex('savings_withdrawal_sweep_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_withdrawal_sweep_attempt_reference_key').on(table.reference),
        index('savings_withdrawal_sweep_attempt_status_idx').on(table.status),
        check('savings_withdrawal_sweep_attempt_index_check', sql`${table.attemptIndex} >= 0`),
        check('savings_withdrawal_sweep_attempt_amount_check', sql`${table.amountUsdc} > 0`),
    ]
);

/** Inventory-backed payout from the selected Base or Solana treasury. */
export const savingsWithdrawalPayoutAttempts = savingsSchema.table(
    'savings_withdrawal_payout_attempts',
    withdrawalTransferAttemptColumns,
    (table) => [
        uniqueIndex('savings_withdrawal_payout_attempt_operation_key').on(
            table.operationId,
            table.attemptIndex
        ),
        uniqueIndex('savings_withdrawal_payout_attempt_reference_key').on(table.reference),
        index('savings_withdrawal_payout_attempt_status_idx').on(table.status),
        check('savings_withdrawal_payout_attempt_index_check', sql`${table.attemptIndex} >= 0`),
        check('savings_withdrawal_payout_attempt_amount_check', sql`${table.amountUsdc} > 0`),
    ]
);

/** Destination-chain inventory held for a confirmed withdrawal. */
export const savingsWithdrawalReservations = savingsSchema.table(
    'savings_withdrawal_reservations',
    {
        id: id(),
        operationId: text('operation_id')
            .notNull()
            .references(() => savingsWithdrawals.id, { onDelete: 'restrict' }),
        destinationChain: text('destination_chain').notNull(),
        treasuryAddressId: text('treasury_address_id').notNull(),
        amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }).notNull(),
        status: savingsReservationStatusEnum().notNull().default('reserved'),
        expiresAt: timestamptz('expires_at').notNull(),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_withdrawal_reservations_operation_key').on(table.operationId),
        index('savings_withdrawal_reservations_status_expiry_idx').on(
            table.status,
            table.expiresAt
        ),
        check(
            'savings_withdrawal_reservations_chain_check',
            sql`${table.destinationChain} IN ('Base', 'Solana')`
        ),
        check(
            'savings_withdrawal_reservations_amount_positive_check',
            sql`${table.amountUsdc} > 0`
        ),
    ]
);

export const savingsMutationLeases = savingsSchema.table(
    'savings_mutation_leases',
    {
        id: id(),
        accountId: text('account_id')
            .notNull()
            .references(() => savingsAccounts.id, { onDelete: 'restrict' }),
        operationType: text('operation_type').notNull(),
        operationId: text('operation_id').notNull(),
        status: savingsMutationLeaseStatusEnum().notNull().default('active'),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_mutation_leases_operation_key').on(
            table.operationType,
            table.operationId
        ),
        uniqueIndex('savings_mutation_leases_one_active_per_account_key')
            .on(table.accountId)
            .where(sql`${table.status} = 'active'`),
        index('savings_mutation_leases_status_idx').on(table.status),
        check(
            'savings_mutation_leases_operation_type_check',
            sql`${table.operationType} IN ('deposit', 'withdrawal')`
        ),
    ]
);

export const savingsTreasuryReservations = savingsSchema.table(
    'savings_treasury_reservations',
    {
        id: id(),
        operationId: text('operation_id')
            .notNull()
            .references(() => savingsLedger.id, { onDelete: 'restrict' }),
        treasuryAddressId: text('treasury_address_id').notNull(),
        amountUsdc: numeric('amount_usdc', { precision: 20, scale: 7 }).notNull(),
        status: savingsReservationStatusEnum().notNull().default('reserved'),
        expiresAt: timestamptz('expires_at').notNull(),
        createdAt: timestamptz('created_at').defaultNow().notNull(),
        updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    },
    (table) => [
        uniqueIndex('savings_treasury_reservations_operation_key').on(table.operationId),
        index('savings_treasury_reservations_status_expiry_idx').on(
            table.status,
            table.expiresAt
        ),
        check('savings_treasury_reservations_amount_positive_check', sql`${table.amountUsdc} > 0`),
    ]
);

export const savingsPoolSnapshot = savingsSchema.table(
    'savings_pool_snapshot',
    {
        id: id(),
        poolId: text('pool_id').notNull(),
        totalSupplyUsdc: numeric('total_supply_usdc', { precision: 24, scale: 7 }).notNull(),
        totalBorrowedUsdc: numeric('total_borrowed_usdc', { precision: 24, scale: 7 }).notNull(),
        utilization: numeric('utilization', { precision: 10, scale: 9 }).notNull(),
        supplyApy: numeric('supply_apy', { precision: 12, scale: 9 }).notNull(),
        capturedAt: timestamptz('captured_at').defaultNow().notNull(),
    },
    (table) => [
        index('savings_pool_snapshot_pool_captured_idx').on(table.poolId, table.capturedAt),
        check('savings_pool_snapshot_supply_nonnegative_check', sql`${table.totalSupplyUsdc} >= 0`),
        check('savings_pool_snapshot_borrowed_nonnegative_check', sql`${table.totalBorrowedUsdc} >= 0`),
        check(
            'savings_pool_snapshot_utilization_check',
            sql`${table.utilization} >= 0 AND ${table.utilization} <= 1`
        ),
    ]
);
