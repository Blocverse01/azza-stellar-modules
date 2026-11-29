import { pgTable, text, timestamp, integer, doublePrecision, boolean, json } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** One entry in a routing policy's provider preference list. */
export interface RoutingPolicyPreference {
    providerId: string;
    /** Additive bonus applied to the provider's computed score (0-100 scale). Use large values (e.g. 10000) to force ordering, small values (e.g. 20) to nudge. */
    scoreBias: number;
    constraints?: {
        /** Only apply this bias when the request amount is ≥ this value (local currency). */
        minAmount?: number;
        /** Only apply this bias when the request amount is ≤ this value (local currency). */
        maxAmount?: number;
    };
}

/**
 * Routing policies allow business rules to be applied to provider selection
 * without code changes.  Each policy matches on optional currency/country
 * filters and applies score biases to steer the weighted-score ordering.
 *
 * Examples:
 *   - "Prefer Redbiller for NGN": { currency: 'NGN', preferences: [{ providerId: 'redbiller', scoreBias: 10000 }] }
 *   - "Reserve SafeHaven for large NGN orders": { currency: 'NGN', preferences: [
 *       { providerId: 'palmpay',   scoreBias: 5000, constraints: { maxAmount: 500000 } },
 *       { providerId: 'safehaven', scoreBias: 100  }
 *     ] }
 */
export const routingPolicies = pgTable("routing_policies", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    name: text().notNull(),
    description: text(),
    /** ISO 4217 currency code to match (e.g. 'NGN'). Null matches any currency. */
    currency: text(),
    /** ISO 3166-1 alpha-2 country code to match (e.g. 'NG'). Null matches any country. */
    country: text(),
    preferences: json().$type<RoutingPolicyPreference[]>().default([]).notNull(),
    active: boolean().default(true).notNull(),
    /** Higher priority policies are applied first when multiple policies match. */
    priority: integer().default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const fiatPayoutTransactions = pgTable("fiat_payout_transactions", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0),
    transactionId: text("transaction_id").default('').notNull(),
    idempotentKey: text("idempotent_key"),
    status: text().default('created').notNull(),
    blockchainNetwork: text("blockchain_network").default('').notNull(),
    tokenAmount: doublePrecision("token_amount").default(0).notNull(),
    usdAmount: doublePrecision("usd_amount").default(0).notNull(),
    localAmount: doublePrecision("local_amount").default(0).notNull(),
    localCurrencySymbol: text("local_currency_symbol").default('').notNull(),
    tokenSymbol: text("token_symbol").default('').notNull(),
    ownerId: text("owner_id").default('').notNull(),
    transactionHash: text("transaction_hash").default('').notNull(),
    destination: json().$type<{ accountName: string; accountNumber?: string; networkName: string; country?: string; accountType?: string; networkId?: string } | Record<string, unknown>>().default({}).notNull(),
    rate: doublePrecision().default(0).notNull(),
    hotWalletAddress: text("hot_wallet_address").default('').notNull(),
    fromWalletAddress: text("from_wallet_address").default('').notNull(),
    tokenAddress: text("token_address").default('').notNull(),
    providerAttempts: json("provider_attempts").$type<Readonly<Array<Record<string, unknown>>>>().default([]).notNull(),
    currentProvider: text("current_provider"),
    routingHistory: json("routing_history").$type<Readonly<Array<Record<string, unknown>>>>().default([]).notNull(),
    financials: json().$type<Record<string, unknown>>().default({}).notNull(),
    totalAttempts: integer("total_attempts").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(3).notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true, mode: 'string' }).defaultNow(),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true, mode: 'string' }).defaultNow(),
    metadata: json().$type<Record<string, unknown>>().default({}).notNull(),
    isAgentTransaction: boolean("is_agent_transaction").default(false).notNull(),
    routingDecision: json("routing_decision").$type<Record<string, unknown> | null>().default({}),
    /** Manual payouts: settler phone that holds the validation claim (atomic, see manual-payout-claim.ts). */
    validatedBy: text("validated_by"),
    validatedAt: timestamp("validated_at", { withTimezone: true, mode: 'string' }),
    /** Manual payouts: settler phone that marked the payout as paid (set once, atomically). */
    paidBy: text("paid_by"),
});

export const ngnBanksOfframpSettlementTransaction = pgTable("ngn_banks_offramp_settlement_transaction", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    country: text().default('').notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
    blockchainNetwork: text("blockchain_network").default('').notNull(),
    fromWalletAddress: text("from_wallet_address").default('').notNull(),
    hotWalletAddress: text("hot_wallet_address").default('').notNull(),
    localAmount: doublePrecision("local_amount").default(0).notNull(),
    ownerId: text("owner_id").default('').notNull(),
    sequenceId: text("sequence_id").default('').notNull(),
    tokenAddress: text("token_address").default('').notNull(),
    tokenSymbol: text("token_symbol").default('').notNull(),
    transactionFeeUsd: doublePrecision("transaction_fee_usd").default(0).notNull(),
    transactionHash: text("transaction_hash").default('').notNull(),
    usdAmount: doublePrecision("usd_amount").default(0).notNull(),
    processingStatus: text("processing_status").default('pending').notNull(),
    destinationAccountName: text("destination_account_name").default('').notNull(),
    destinationNetworkName: text("destination_network_name").default('').notNull(),
    paymentCurrency: text("payment_currency"),
    platformFeePercentage: doublePrecision("platform_fee_percentage").default(0).notNull(),
    localCurrencySymbol: text("local_currency_symbol"),
    conversionRate: doublePrecision("conversion_rate").default(0).notNull(),
    destinationAccountNumber: text("destination_account_number").default('').notNull(),
    sessionId: text("session_id"),
    processorName: text("processor_name"),
    idempotentKey: text("idempotent_key"),
});

export const manualOfframpSettlementTransaction = pgTable("manual_offramp_settlement_transaction", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    blockchainNetwork: text("blockchain_network"),
    conversionRateInt: integer("conversion_rate_int"),
    fromWalletAddress: text("from_wallet_address"),
    hotWalletAddress: text("hot_wallet_address"),
    localAmount: doublePrecision("local_amount"),
    ownerId: text("owner_id"),
    sequenceId: text("sequence_id"),
    tokenAddress: text("token_address"),
    tokenSymbol: text("token_symbol"),
    transactionFeeUsd: doublePrecision("transaction_fee_usd"),
    transactionHash: text("transaction_hash"),
    usdAmount: doublePrecision("usd_amount"),
    processingStatus: text("processing_status"),
    destinationAccountName: text("destination_account_name").default('').notNull(),
    destinationAccountNumber: text("destination_account_number").default('').notNull(),
    destinationNetworkName: text("destination_network_name").default('').notNull(),
    paymentCurrency: text("payment_currency").default('').notNull(),
    platformFeePercentage: doublePrecision("platform_fee_percentage").default(0).notNull(),
    settledBy: text("settled_by"),
    /** Settler phone that holds the validation claim (atomic, see manual-payout-claim.ts). */
    validatedBy: text("validated_by"),
    validatedAt: timestamp("validated_at", { withTimezone: true, mode: 'string' }),
    localCurrencySymbol: text("local_currency_symbol").default('').notNull(),
    country: text().default('').notNull(),
    conversionRate: doublePrecision("conversion_rate").default(0).notNull(),
    idempotentKey: text("idempotent_key"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow(),
    version: integer().default(0),
});

export const offrampAwaitingCryptoDebit = pgTable("offramp_awaiting_crypto_debit", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    assetId: text("asset_id"),
    fromWalletAddress: text("from_wallet_address"),
    hotWalletAddress: text("hot_wallet_address"),
    localAmount: doublePrecision("local_amount"),
    ownerId: text("owner_id"),
    transactionFeeUsd: doublePrecision("transaction_fee_usd"),
    usdAmount: doublePrecision("usd_amount"),
    beneficiaryId: text("beneficiary_id"),
    cryptoTransactionId: text("crypto_transaction_id"),
    cryptoTransactionStatus: text("crypto_transaction_status"),
    platformFeePercentage: doublePrecision("platform_fee_percentage").default(0).notNull(),
    conversionRate: doublePrecision("conversion_rate").default(0).notNull(),
    tokenAmountToDebit: doublePrecision("token_amount_to_debit").default(0).notNull(),
    transactionType: text("transaction_type"),
    ngnVasSettlementId: text("ngn_vas_settlement_id"),
    isAgentTransaction: boolean("is_agent_transaction").default(false).notNull(),
    allowZeroFees: boolean("allow_zero_fees").default(false).notNull(),
    suppressStatusMessages: boolean("suppress_status_messages").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
});

export const ngnVasSettlementTransaction = pgTable("ngn_vas_settlement_transaction", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    ownerId: text("owner_id"),
    localAmount: doublePrecision("local_amount"),
    usdAmount: doublePrecision("usd_amount"),
    serviceCategoryId: text("service_category_id"),
    bundleCode: text("bundle_code"),
    recipientPhoneNumber: text("recipient_phone_number"),
    recipientMeterNumber: text("recipient_meter_number"),
    recipientUtilityToken: text("recipient_utility_token"),
    distributionName: text("distribution_name"),
    processorName: text("processor_name"),
    processingStatus: text("processing_status"),
    paymentCurrency: text("payment_currency"),
    blockchainNetwork: text("blockchain_network"),
    fromWalletAddress: text("from_wallet_address"),
    hotWalletAddress: text("hot_wallet_address"),
    conversionRate: doublePrecision("conversion_rate"),
    platformFeePercentage: doublePrecision("platform_fee_percentage"),
    transactionHash: text("transaction_hash"),
    transactionFeeUsd: doublePrecision("transaction_fee_usd"),
    sequenceId: text("sequence_id"),
    country: text(),
    tokenAddress: text("token_address"),
    tokenSymbol: text("token_symbol"),
    localCurrencySymbol: text("local_currency_symbol"),
    transactionType: text("transaction_type"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
});

export const transactionFeeLogs = pgTable("transaction_fee_logs", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    tokenAmount: doublePrecision("token_amount").default(0).notNull(),
    usdAmount: doublePrecision("usd_amount").default(0).notNull(),
    assetId: text("asset_id").notNull(),
    userId: text("user_id").notNull(),
    status: text().default('logged').notNull(),
    transactionType: text("transaction_type").notNull(),
    collectionTxHash: text("collection_tx_hash"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
});