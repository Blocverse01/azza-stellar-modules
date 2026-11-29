import { db } from '@/db/drizzle';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { treasuryRailMatchArtifacts, treasuryRailStatementRows } from '@/db/schema/treasury-recon';
import { extractProviderSessionId } from '@/fx/treasury-recon/dual-rail';
import { createDatabaseError, DatabaseError } from '@/fx/shared/errors';
import { Effect } from 'effect';
import { and, eq, gte, lte, or, sql } from 'drizzle-orm';
import { assertLagosDate, retainUntilFrom } from '../dates';
import { addLagosCalendarDays, normalizeMatchToken } from './keys';
import { matchRailStatements } from './match';
import { selectDailyMoneyCheckProviderRows } from './payout-scope';
import type {
    AzzaPayoutRow,
    ExceptionCandidate,
    MatchLink,
    MatchRunResult,
    ProviderStatementRow,
} from './types';

export interface RailMatchRequest {
    reconDate: string;
    rail?: string;
    lookbackDays?: number;
}

function destinationOf(value: unknown): { accountNumber: string | null; bankCode: string | null } {
    const dest = (value ?? {}) as Record<string, unknown>;
    return {
        accountNumber: normalizeMatchToken(
            typeof dest.accountNumber === 'string' ? dest.accountNumber : null
        ),
        bankCode: normalizeMatchToken(
            typeof dest.networkId === 'string'
                ? dest.networkId
                : typeof dest.seerbitId === 'string'
                  ? dest.seerbitId
                  : null
        ),
    };
}

function sessionIdsFromAttempts(attempts: ReadonlyArray<Record<string, unknown>>): string[] {
    const ids = new Set<string>();
    for (const attempt of attempts) {
        const extracted = extractProviderSessionId({
            providerId: String(attempt.providerId ?? 'unknown'),
            providerTransactionId:
                typeof attempt.providerTransactionId === 'string'
                    ? attempt.providerTransactionId
                    : undefined,
            providerResponse: attempt.providerResponse,
        });
        const token = normalizeMatchToken(extracted);
        if (token) ids.add(token);
    }
    return Array.from(ids);
}

function artifactRow(
    reconDate: string,
    kind: string,
    rail: string,
    matchKey: string,
    extras: {
        providerRowId?: string | null;
        azzaTransactionId?: string | null;
        keyUsed?: string | null;
        status: string;
        exceptionType?: string | null;
        amountNative: number;
        currency: string;
        payload: Record<string, unknown>;
    }
) {
    return {
        reconDate,
        rail,
        kind,
        matchKey,
        providerRowId: extras.providerRowId ?? null,
        azzaTransactionId: extras.azzaTransactionId ?? null,
        keyUsed: extras.keyUsed ?? null,
        status: extras.status,
        exceptionType: extras.exceptionType ?? null,
        amountNative: extras.amountNative,
        currency: extras.currency,
        payload: extras.payload,
        retainUntil: retainUntilFrom(new Date()).toISOString(),
    };
}

function toArtifacts(result: MatchRunResult) {
    return [
        ...result.hardMatches.map((link: MatchLink) =>
            artifactRow(
                result.reconDate,
                'hard',
                link.rail,
                `hard:${link.providerRowId}:${link.azzaTransactionId}`,
                {
                    providerRowId: link.providerRowId,
                    azzaTransactionId: link.azzaTransactionId,
                    keyUsed: link.keyUsed,
                    status: 'linked',
                    amountNative: link.amountNative,
                    currency: link.currency,
                    payload: { ...link },
                }
            )
        ),
        ...result.softProposals.map((link: MatchLink) =>
            artifactRow(
                result.reconDate,
                'soft',
                link.rail,
                `soft:${link.providerRowId}:${link.azzaTransactionId}`,
                {
                    providerRowId: link.providerRowId,
                    azzaTransactionId: link.azzaTransactionId,
                    keyUsed: link.keyUsed,
                    status: 'proposed',
                    amountNative: link.amountNative,
                    currency: link.currency,
                    payload: { ...link, autoClosed: false },
                }
            )
        ),
        ...result.dualRail.map((item: ExceptionCandidate) =>
            artifactRow(result.reconDate, 'dual_rail', item.rail, item.matchKey, {
                azzaTransactionId: item.linkedEventIds[0] ?? null,
                status: 'open_exception',
                exceptionType: item.type,
                amountNative: Number(item.amountNative) || 0,
                currency: item.asset,
                payload: item.metadata,
            })
        ),
        ...result.unmatchedProvider.map((item: ExceptionCandidate) =>
            artifactRow(result.reconDate, 'unmatched_provider', item.rail, item.matchKey, {
                providerRowId: String(item.metadata.providerRowId ?? ''),
                status: 'open_exception',
                exceptionType: item.type,
                amountNative: Number(item.amountNative) || 0,
                currency: item.asset,
                payload: item.metadata,
            })
        ),
        ...result.unmatchedAzza.map((item: ExceptionCandidate) =>
            artifactRow(result.reconDate, 'unmatched_azza', item.rail, item.matchKey, {
                azzaTransactionId: item.linkedEventIds[0] ?? null,
                status: 'open_exception',
                exceptionType: item.type,
                amountNative: Number(item.amountNative) || 0,
                currency: item.asset,
                payload: item.metadata,
            })
        ),
    ];
}

export class RailStatementMatchService extends Effect.Service<RailStatementMatchService>()(
    'fx/treasury-recon/RailStatementMatchService',
    {
        effect: Effect.gen(function* () {
            const matchForLagosDay = (
                request: RailMatchRequest
            ): Effect.Effect<MatchRunResult & { persisted: number }, DatabaseError> =>
                Effect.tryPromise({
                    try: async () => {
                        const reconDate = assertLagosDate(request.reconDate);
                        const lookbackDays = request.lookbackDays ?? 1;
                        const fromDate = addLagosCalendarDays(reconDate, -lookbackDays);
                        const fromIso = `${fromDate}T00:00:00+01:00`;
                        const toIso = `${reconDate}T23:59:59+01:00`;

                        const providerConditions = [
                            gte(treasuryRailStatementRows.providerOccurredAt, fromIso),
                            lte(treasuryRailStatementRows.providerOccurredAt, toIso),
                        ];
                        if (request.rail) {
                            providerConditions.push(
                                eq(treasuryRailStatementRows.rail, request.rail)
                            );
                        }

                        const providerRows = (await db
                            .select()
                            .from(treasuryRailStatementRows)
                            .where(and(...providerConditions))) as Array<
                            typeof treasuryRailStatementRows.$inferSelect
                        >;

                        const azzaConditions = [
                            gte(fiatPayoutTransactions.createdAt, fromIso),
                            lte(fiatPayoutTransactions.createdAt, toIso),
                        ];
                        if (request.rail) {
                            azzaConditions.push(
                                or(
                                    eq(fiatPayoutTransactions.currentProvider, request.rail),
                                    sql`${fiatPayoutTransactions.currentProvider} ilike ${`%${request.rail}%`}`
                                )!
                            );
                        }

                        const azzaRows = await db
                            .select()
                            .from(fiatPayoutTransactions)
                            .where(and(...azzaConditions));

                        const providers: ProviderStatementRow[] = selectDailyMoneyCheckProviderRows(
                            providerRows.map((row) => ({
                                id: row.id,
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
                                debitAccountNumber: row.debitAccountNumber,
                                creditAccountNumber: row.creditAccountNumber,
                                destinationInstitutionCode: row.destinationInstitutionCode,
                                providerOccurredAt: row.providerOccurredAt,
                            }))
                        );

                        const payouts: AzzaPayoutRow[] = azzaRows.map((row) => {
                            const dest = destinationOf(row.destination);
                            return {
                                transactionId: row.transactionId || row.id,
                                idempotentKey: row.idempotentKey,
                                status: row.status,
                                localAmount: row.localAmount,
                                localCurrencySymbol: row.localCurrencySymbol,
                                usdAmount: row.usdAmount,
                                destinationAccountNumber: dest.accountNumber,
                                destinationBankCode: dest.bankCode,
                                createdAt: row.createdAt,
                                providerTransactionIds: sessionIdsFromAttempts(
                                    (row.providerAttempts ?? []) as Array<Record<string, unknown>>
                                ),
                            };
                        });

                        const result = matchRailStatements({
                            reconDate,
                            providerRows: providers,
                            azzaPayouts: payouts,
                        });

                        const artifacts = toArtifacts(result);
                        if (artifacts.length > 0) {
                            await db
                                .insert(treasuryRailMatchArtifacts)
                                .values(artifacts)
                                .onConflictDoUpdate({
                                    target: [
                                        treasuryRailMatchArtifacts.reconDate,
                                        treasuryRailMatchArtifacts.rail,
                                        treasuryRailMatchArtifacts.kind,
                                        treasuryRailMatchArtifacts.matchKey,
                                    ],
                                    set: {
                                        status: sql`excluded.status`,
                                        keyUsed: sql`excluded.key_used`,
                                        providerRowId: sql`excluded.provider_row_id`,
                                        azzaTransactionId: sql`excluded.azza_transaction_id`,
                                        exceptionType: sql`excluded.exception_type`,
                                        amountNative: sql`excluded.amount_native`,
                                        currency: sql`excluded.currency`,
                                        payload: sql`excluded.payload`,
                                        updatedAt: sql`now()`,
                                    },
                                });
                        }

                        return { ...result, persisted: artifacts.length };
                    },
                    catch: (error) =>
                        createDatabaseError(
                            'write',
                            'treasury_rail_match_artifacts',
                            error instanceof Error ? error : new Error(String(error))
                        ),
                });

            return { matchForLagosDay };
        }),
        dependencies: [],
    }
) {}
