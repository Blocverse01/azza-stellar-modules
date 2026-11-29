import { pgTable, text, timestamp, integer, boolean, json, foreignKey, varchar, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { userV2 } from "./user";

export const userBlockradarWallet = pgTable("user_blockradar_wallet", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer(),
    addressId: text("address_id").default('').notNull(),
    address: text().default('').notNull(),
    blockchainNetwork: text("blockchain_network").default('').notNull(),
    userId: text("user_id"),
    // Wallet activation tracking
    isActive: boolean("is_active").default(true).notNull(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true, mode: 'string' }),
    deactivationReason: text("deactivation_reason"),
    lastWalletRequestAt: timestamp("last_wallet_request_at", { withTimezone: true, mode: 'string' }),
    lastTransactionAt: timestamp("last_transaction_at", { withTimezone: true, mode: 'string' }),
}, (table) => [
    foreignKey({
        columns: [table.userId],
        foreignColumns: [userV2.id],
        name: "user_blockradar_wallet_user_id_fkey",
    }),
    unique("user_blockradar_wallet_user_id_network_key").on(table.userId, table.blockchainNetwork),
]);

export const walletActivationLog = pgTable("wallet_activation_log", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    walletId: text("wallet_id").notNull(),
    userId: text("user_id").notNull(),
    action: text().notNull(), // 'deactivate' or 'reactivate'
    reason: text(),
    blockchainNetwork: text("blockchain_network").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const wallets = pgTable("wallets", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    userId: varchar("user_id", { length: 255 }).default('').notNull(),
    walletType: varchar("wallet_type", { length: 255 }).default('').notNull(),
    balanceSignature: text("balance_signature").default('').notNull(),
    keyVersion: integer("key_version").default(1).notNull(),
    lastUpdated: timestamp("last_updated", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    status: varchar({ length: 255 }).default('active').notNull(),
    lastTransactionId: varchar("last_transaction_id", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
});

export const walletTransactions = pgTable("wallet_transactions", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    walletId: varchar("wallet_id", { length: 255 }),
    operationType: varchar("operation_type", { length: 255 }),
    sourceSystem: varchar("source_system", { length: 255 }),
    authorizationData: json("authorization_data").$type<{ signature: string; algorithm: string; keyVersion: number; timestamp: number } | null>(),
    requestId: varchar("request_id", { length: 255 }),
    userId: varchar("user_id", { length: 255 }),
    metadata: json().$type<Record<string, unknown> | null>(),
    timestamp: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }),
    externalTransactionId: varchar("external_transaction_id", { length: 255 }),
    relatedWalletId: varchar("related_wallet_id", { length: 255 }),
    reason: text(),
    tags: json().$type<string[]>().default([]).notNull(),
    amount: varchar({ length: 255 }),
    balanceAfterSignature: text("balance_after_signature"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    version: integer().default(0).notNull(),
});

export const hotWalletAddresses = pgTable("hot_wallet_addresses", {
    address: text().notNull(),
    networkType: text("network_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow(),
    version: integer().default(0),
}, (table) => [
    unique("hot_wallet_addresses_network_type_key").on(table.networkType),
]);