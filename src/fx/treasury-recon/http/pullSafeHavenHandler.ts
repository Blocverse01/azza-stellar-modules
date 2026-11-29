import { BAD_REQUEST } from '@/constants/status-codes';
import { DatabaseError } from '@/fx/shared/errors';
import { SafeHavenError } from '@/fx/safehaven/SafeHavenPayoutService';
import { assertLagosDate } from '@/fx/treasury-recon/rail-statement/dates';
import { SAFEHAVEN_RAIL } from '@/fx/treasury-recon/rail-statement/normalize';
import type { PersistRailStatementResult } from '@/fx/treasury-recon/rail-statement';
import logger from '@/resources/logger/logtail';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { resolveTreasuryReconAdminId } from './adminAuth';
import {
    executeSafeHavenRailStatementPullThenMatch,
    type SafeHavenRailPullThenMatchResult,
} from './executeSafeHavenRailPullThenMatch';

const BAD_GATEWAY = 502;
const LAGOS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const reconDateSchema = z
    .string()
    .regex(LAGOS_DATE_RE, 'reconDate must be a Lagos YYYY-MM-DD date')
    .refine((value) => {
        try {
            assertLagosDate(value);
            return true;
        } catch {
            return false;
        }
    }, 'reconDate must be a Lagos YYYY-MM-DD date');

const pullRequestSchema = z.object({
    reconDate: reconDateSchema.optional(),
    rail: z.literal(SAFEHAVEN_RAIL).optional(),
});

const readRequestField = (req: Request, field: 'reconDate' | 'rail'): unknown => {
    if (req.body && typeof req.body === 'object' && field in req.body) {
        return (req.body as Record<string, unknown>)[field];
    }
    const queryValue = req.query?.[field];
    return Array.isArray(queryValue) ? queryValue[0] : queryValue;
};

const toBatchCounts = (result: PersistRailStatementResult | null) => {
    if (!result) return null;
    return {
        batchId: result.batch.id,
        source: result.batch.source,
        pageCount: result.batch.pageCount,
        rowCount: result.batch.rowCount,
        upsertedRowCount: result.upsertedRowCount,
        retainUntil: result.batch.retainUntil,
        status: 'persisted' as const,
    };
};

const toCollectionBody = (result: SafeHavenRailPullThenMatchResult['collection']) => ({
    skipped: result.skipped,
    skipReason: result.skipReason,
    accountRole: result.accountRole,
    accountNumberLast4: result.accountNumberLast4,
    inwards: toBatchCounts(result.inwards),
    inwardsError: result.inwardsError,
    statement: toBatchCounts(result.statement),
    statementError: result.statementError,
});

const toResponseBody = (result: SafeHavenRailPullThenMatchResult) => {
    const statementSoftFailed = result.statementError !== null;
    const extraSoftFailed =
        result.payoutInwardsError !== null ||
        result.collection.inwardsError !== null ||
        result.collection.statementError !== null;
    return {
        ok: true,
        surface: 'daily_money_check' as const,
        rail: SAFEHAVEN_RAIL,
        reconDate: result.reconDate,
        fromDate: result.fromDate,
        toDate: result.toDate,
        lookbackDays: result.lookbackDays,
        status:
            statementSoftFailed || extraSoftFailed ? ('partial' as const) : ('complete' as const),
        transfers: toBatchCounts(result.transfers),
        statement: toBatchCounts(result.statement),
        statementError: result.statementError,
        statementStatus: statementSoftFailed ? ('soft_failed' as const) : ('persisted' as const),
        payoutInwards: toBatchCounts(result.payoutInwards),
        payoutInwardsError: result.payoutInwardsError,
        collection: toCollectionBody(result.collection),
        match: result.match,
    };
};

export async function pullSafeHavenRailStatementHandler(
    req: Request,
    res: Response
): Promise<void> {
    const adminId = resolveTreasuryReconAdminId(req, res);
    if (!adminId) return;

    const validation = pullRequestSchema.safeParse({
        reconDate: readRequestField(req, 'reconDate'),
        rail: readRequestField(req, 'rail'),
    });
    if (!validation.success) {
        const issues = validation.error.issues ?? [];
        res.status(BAD_REQUEST).json({
            error: issues[0]?.message ?? 'Invalid request',
        });
        return;
    }

    try {
        const result = await executeSafeHavenRailStatementPullThenMatch({
            reconDate: validation.data.reconDate,
        });

        logger.info('SafeHaven rail statement pull completed', {
            adminId,
            rail: SAFEHAVEN_RAIL,
            reconDate: result.reconDate,
            transferBatchId: result.transfers.batch.id,
            transferPageCount: result.transfers.batch.pageCount,
            transferRowCount: result.transfers.batch.rowCount,
            transferUpsertedRowCount: result.transfers.upsertedRowCount,
            statementBatchId: result.statement?.batch.id ?? null,
            statementPageCount: result.statement?.batch.pageCount ?? null,
            statementRowCount: result.statement?.batch.rowCount ?? null,
            statementUpsertedRowCount: result.statement?.upsertedRowCount ?? null,
            statementFailed: result.statementError !== null,
            matchStatus: result.match.status,
            matchPersisted: result.match.persisted,
            hardMatchCount: result.match.hardMatchCount,
            softProposalCount: result.match.softProposalCount,
            exceptionCandidateCount: result.match.exceptionCandidateCount,
            softAutoClosed: false,
            softAutoExplained: false,
        });

        res.status(200).json(toResponseBody(result));
    } catch (error) {
        if (error instanceof SafeHavenError && error.code === 'INVALID_RECON_DATE') {
            res.status(BAD_REQUEST).json({ error: error.message });
            return;
        }

        logger.error('SafeHaven rail statement pull failed', {
            adminId,
            rail: SAFEHAVEN_RAIL,
            reconDate: validation.data.reconDate ?? null,
            errorCode:
                error instanceof SafeHavenError
                    ? (error.code ?? 'SAFEHAVEN_ERROR')
                    : error instanceof DatabaseError
                      ? error._tag
                      : 'PULL_FAILED',
        });

        if (error instanceof SafeHavenError) {
            res.status(BAD_GATEWAY).json({ error: 'SAFEHAVEN_PULL_FAILED' });
            return;
        }

        res.status(500).json({ error: 'RAIL_STATEMENT_PULL_FAILED' });
    }
}
