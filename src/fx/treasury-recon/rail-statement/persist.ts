import { db } from '@/db/drizzle';
import { treasuryRailIngestBatches, treasuryRailStatementRows } from '@/db/schema/treasury-recon';
import { createDatabaseError, DatabaseError } from '@/fx/shared/errors';
import { Effect, Layer } from 'effect';
import { sql } from 'drizzle-orm';
import { retainUntilFrom } from './dates';
import { hashProviderPayload } from './normalize';
import {
    PersistRailStatementInput,
    PersistRailStatementResult,
    RailStatementBatchRecord,
    RailStatementStore,
} from './store';

const toTimestamp = (value: Date): string => value.toISOString();

export const persistRailStatementPull = (
    input: PersistRailStatementInput
): Effect.Effect<PersistRailStatementResult, DatabaseError> =>
    Effect.tryPromise({
        try: async () => {
            const pulledAt = input.pulledAt ?? new Date();
            const batchValues = {
                rail: input.rail,
                source: input.source,
                accountId: input.accountId,
                reconDate: input.reconDate,
                fromDate: input.fromDate,
                toDate: input.toDate,
                lookbackDays: input.lookbackDays,
                transferType: input.transferType,
                statusFilter: input.statusFilter,
                pulledAt: toTimestamp(pulledAt),
                pageCount: input.rawPages.length,
                rowCount: input.rows.length,
                rawPages: input.rawPages,
                payloadHash: hashProviderPayload(input.rawPages),
                retainUntil: toTimestamp(retainUntilFrom(pulledAt)),
            };

            const persisted = await db.transaction(async (tx) => {
                const [batch] = await tx
                    .insert(treasuryRailIngestBatches)
                    .values(batchValues)
                    .returning();

                if (input.rows.length === 0) {
                    return { batch, upsertedRowCount: 0 };
                }

                await tx
                    .insert(treasuryRailStatementRows)
                    .values(
                        input.rows.map((row) => ({
                            firstBatchId: batch.id,
                            lastSeenBatchId: batch.id,
                            rail: row.rail,
                            source: row.source,
                            providerRowId: row.providerRowId,
                            sessionId: row.sessionId,
                            paymentReference: row.paymentReference,
                            transferType: row.transferType,
                            status: row.status,
                            isReversed: row.isReversed,
                            amountNative: row.amountNative,
                            currency: row.currency,
                            feesNative: row.feesNative,
                            debitAccountNumber: row.debitAccountNumber,
                            creditAccountNumber: row.creditAccountNumber,
                            creditAccountName: row.creditAccountName,
                            destinationInstitutionCode: row.destinationInstitutionCode,
                            narration: row.narration,
                            providerOccurredAt: row.providerOccurredAt,
                            rawPayload: row.rawPayload,
                            payloadHash: row.payloadHash,
                            firstSeenAt: toTimestamp(pulledAt),
                            lastSeenAt: toTimestamp(pulledAt),
                        }))
                    )
                    .onConflictDoUpdate({
                        target: [
                            treasuryRailStatementRows.rail,
                            treasuryRailStatementRows.source,
                            treasuryRailStatementRows.providerRowId,
                        ],
                        set: {
                            lastSeenBatchId: batch.id,
                            sessionId: sql`excluded.session_id`,
                            paymentReference: sql`excluded.payment_reference`,
                            transferType: sql`excluded.transfer_type`,
                            status: sql`excluded.status`,
                            isReversed: sql`excluded.is_reversed`,
                            amountNative: sql`excluded.amount_native`,
                            currency: sql`excluded.currency`,
                            feesNative: sql`excluded.fees_native`,
                            debitAccountNumber: sql`excluded.debit_account_number`,
                            creditAccountNumber: sql`excluded.credit_account_number`,
                            creditAccountName: sql`excluded.credit_account_name`,
                            destinationInstitutionCode: sql`excluded.destination_institution_code`,
                            narration: sql`excluded.narration`,
                            providerOccurredAt: sql`excluded.provider_occurred_at`,
                            rawPayload: sql`excluded.raw_payload`,
                            payloadHash: sql`excluded.payload_hash`,
                            lastSeenAt: sql`excluded.last_seen_at`,
                            updatedAt: sql`now()`,
                        },
                    });

                return { batch, upsertedRowCount: input.rows.length };
            });

            return {
                batch: persisted.batch as RailStatementBatchRecord,
                upsertedRowCount: persisted.upsertedRowCount,
            };
        },
        catch: (error) =>
            createDatabaseError(
                'write',
                'treasury_rail_statement_rows',
                error instanceof Error ? error : new Error(String(error))
            ),
    });

export const RailStatementStoreLive = Layer.succeed(RailStatementStore, {
    persistPull: persistRailStatementPull,
});
