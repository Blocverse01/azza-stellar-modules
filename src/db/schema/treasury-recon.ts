import { sql } from 'drizzle-orm';
import {
    boolean,
    doublePrecision,
    index,
    integer,
    jsonb,
    pgTable,
    text,
    timestamp,
    uniqueIndex,
} from 'drizzle-orm/pg-core';

/** Retention floor is ≥24 months (Finance-locked); no prune job yet. */
export const treasuryRailIngestBatches = pgTable(
    'treasury_rail_ingest_batches',
    {
        id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
        rail: text().notNull(),
        source: text().notNull(),
        accountId: text('account_id'),
        reconDate: text('recon_date').notNull(),
        fromDate: text('from_date').notNull(),
        toDate: text('to_date').notNull(),
        lookbackDays: integer('lookback_days').notNull(),
        transferType: text('transfer_type'),
        statusFilter: text('status_filter'),
        pulledAt: timestamp('pulled_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        pageCount: integer('page_count').notNull(),
        rowCount: integer('row_count').notNull(),
        rawPages: jsonb('raw_pages').$type<unknown[]>().notNull(),
        payloadHash: text('payload_hash').notNull(),
        retainUntil: timestamp('retain_until', { withTimezone: true, mode: 'string' }).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
    },
    (table) => [
        index('treasury_rail_batches_rail_recon_idx').on(table.rail, table.reconDate),
        index('treasury_rail_batches_retain_until_idx').on(table.retainUntil),
    ]
);

/**
 * Normalized provider rows. Unique on (rail, source, provider_row_id) so re-pulls
 * update last-seen without duplicating the investigation identity.
 */
export const treasuryRailStatementRows = pgTable(
    'treasury_rail_statement_rows',
    {
        id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
        firstBatchId: text('first_batch_id').notNull(),
        lastSeenBatchId: text('last_seen_batch_id').notNull(),
        rail: text().notNull(),
        source: text().notNull(),
        providerRowId: text('provider_row_id').notNull(),
        sessionId: text('session_id'),
        paymentReference: text('payment_reference'),
        transferType: text('transfer_type'),
        status: text(),
        isReversed: boolean('is_reversed'),
        amountNative: doublePrecision('amount_native').notNull(),
        currency: text().notNull(),
        feesNative: doublePrecision('fees_native'),
        debitAccountNumber: text('debit_account_number'),
        creditAccountNumber: text('credit_account_number'),
        creditAccountName: text('credit_account_name'),
        destinationInstitutionCode: text('destination_institution_code'),
        narration: text(),
        providerOccurredAt: timestamp('provider_occurred_at', {
            withTimezone: true,
            mode: 'string',
        }),
        rawPayload: jsonb('raw_payload').$type<Record<string, unknown>>().notNull(),
        payloadHash: text('payload_hash').notNull(),
        firstSeenAt: timestamp('first_seen_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
    },
    (table) => [
        uniqueIndex('treasury_rail_rows_provider_uidx').on(
            table.rail,
            table.source,
            table.providerRowId
        ),
        index('treasury_rail_rows_session_idx').on(table.rail, table.sessionId),
        index('treasury_rail_rows_payment_ref_idx').on(table.rail, table.paymentReference),
        index('treasury_rail_rows_occurred_idx').on(table.rail, table.providerOccurredAt),
        index('treasury_rail_rows_last_batch_idx').on(table.lastSeenBatchId),
    ]
);

/**
 * SE-TR-RAIL-3 match artifacts. Soft rows stay `proposed` until Ops accepts.
 * Retention ≥24 months (same lock as raw pulls).
 */
export const treasuryRailMatchArtifacts = pgTable(
    'treasury_rail_match_artifacts',
    {
        id: text().default(sql`gen_random_uuid()::text`).primaryKey().notNull(),
        reconDate: text('recon_date').notNull(),
        rail: text().notNull(),
        kind: text().notNull(),
        matchKey: text('match_key').notNull(),
        providerRowId: text('provider_row_id'),
        azzaTransactionId: text('azza_transaction_id'),
        keyUsed: text('key_used'),
        status: text().notNull(),
        exceptionType: text('exception_type'),
        amountNative: doublePrecision('amount_native').notNull(),
        currency: text().notNull(),
        payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
        retainUntil: timestamp('retain_until', { withTimezone: true, mode: 'string' }).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
        updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
            .defaultNow()
            .notNull(),
    },
    (table) => [
        uniqueIndex('treasury_rail_match_uidx').on(
            table.reconDate,
            table.rail,
            table.kind,
            table.matchKey
        ),
        index('treasury_rail_match_recon_idx').on(table.reconDate, table.rail),
        index('treasury_rail_match_status_idx').on(table.status),
        index('treasury_rail_match_retain_idx').on(table.retainUntil),
    ]
);
