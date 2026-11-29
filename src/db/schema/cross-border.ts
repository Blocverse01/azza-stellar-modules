import { pgTable, text, timestamp, doublePrecision, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const crossBorderTransaction = pgTable("cross_border_transaction", {
    id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
    senderId: text("sender_id").notNull(),
    senderPhoneNumber: text("sender_phone_number").notNull(),
    recipientPhoneNumber: text("recipient_phone_number"), // GH only (MoMo phone)
    recipientName: text("recipient_name").notNull(),
    recipientCountry: text("recipient_country").notNull(),
    recipientNetworkName: text("recipient_network_name"), // GH only (network name)
    recipientBankAccountNumber: text("recipient_bank_account_number"), // ZA only
    recipientBankCode: text("recipient_bank_code"), // ZA only (YellowCard network ID)
    recipientBankName: text("recipient_bank_name"), // ZA only (readable bank name)
    ngnAmount: doublePrecision("ngn_amount").notNull(),
    recipientAmount: doublePrecision("recipient_amount").notNull(),
    senderCurrency: text("sender_currency").notNull().default('NGN'),
    recipientCurrency: text("recipient_currency").notNull(),
    fxRate: doublePrecision("fx_rate").notNull(),
    usdAmount: doublePrecision("usd_amount"),
    fxRateExpiresAt: timestamp("fx_rate_expires_at", { withTimezone: true, mode: 'string' }).notNull(),
    platformFeePct: doublePrecision("platform_fee_pct").default(0).notNull(),
    // R-42: the real fee computed at quote time (FiatRampService.calculateTransactionFeeUsd,
    // folded into the NGN deposit ask) — persisted here so initiateCrossBorderPayout can thread
    // it into CrossBorderPayoutRequest.fees.transactionFeeUsd instead of hardcoding 0.
    platformFeeUsd: doublePrecision("platform_fee_usd").default(0).notNull(),
    fundingMethod: text("funding_method").notNull(), // 'redbiller_psa' | 'safehaven_vba'
    depositReference: text("deposit_reference"),
    depositBankName: text("deposit_bank_name"),
    depositAccountName: text("deposit_account_name"),
    depositAccountNumber: text("deposit_account_number"),
    fiatPayoutTransactionId: text("fiat_payout_transaction_id"),
    assetId: text("asset_id"),
    status: text("status").notNull(), // 'pending_deposit' | 'processing' | 'complete' | 'failed'
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

/**
 * Refund ledger: at most one refund per cross-border order. The unique index on
 * cross_border_transaction_id is the single-refund guard. Refunds are recorded here as
 * `pending` and paid by ops; the row records which fee policy was applied.
 */
export const crossBorderRefund = pgTable(
    "cross_border_refund",
    {
        id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
        crossBorderTransactionId: text("cross_border_transaction_id").notNull(),
        reason: text("reason").notNull(), // 'payout_failed' | 'provider_error' | 'rate_expired' | 'late_payment' | 'underpaid'
        faultParty: text("fault_party").notNull(), // 'azza' | 'customer'
        feePolicy: text("fee_policy").notNull(), // 'fee_refunded' | 'fee_retained'
        depositNgn: doublePrecision("deposit_ngn").notNull(),
        feeNgn: doublePrecision("fee_ngn").notNull(),
        refundNgn: doublePrecision("refund_ngn").notNull(),
        status: text("status").notNull().default('pending'), // 'pending' | 'completed'
        completedAt: timestamp("completed_at", { withTimezone: true, mode: 'string' }),
        completedBy: text("completed_by"),
        notes: text("notes"),
        createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
    },
    (t) => [uniqueIndex("cross_border_refund_tx_unique").on(t.crossBorderTransactionId)]
);
