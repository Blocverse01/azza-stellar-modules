import { BAD_REQUEST } from '@/constants/status-codes';
import { BlockradarError } from '@/fx/blockradar/BlockradarStatementService';
import { DatabaseError } from '@/fx/shared/errors';
import { assertLagosDate } from '@/fx/treasury-recon/rail-statement/dates';
import { BLOCKRADAR_RAIL } from '@/fx/treasury-recon/rail-statement/normalize';
import type {
    BlockradarRailPullResult,
    PersistRailStatementResult,
} from '@/fx/treasury-recon/rail-statement';
import logger from '@/resources/logger/logtail';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { resolveTreasuryReconAdminId } from './adminAuth';
import { executeBlockradarRailStatementPull } from './executeBlockradarRailPull';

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
    rail: z.literal(BLOCKRADAR_RAIL).optional(),
});

const readRequestField = (req: Request, field: 'reconDate' | 'rail'): unknown => {
    if (req.body && typeof req.body === 'object' && field in req.body) {
        return (req.body as Record<string, unknown>)[field];
    }
    const queryValue = req.query?.[field];
    return Array.isArray(queryValue) ? queryValue[0] : queryValue;
};

const toBatchCounts = (result: PersistRailStatementResult) => ({
    batchId: result.batch.id,
    source: result.batch.source,
    pageCount: result.batch.pageCount,
    rowCount: result.batch.rowCount,
    upsertedRowCount: result.upsertedRowCount,
    retainUntil: result.batch.retainUntil,
    status: 'persisted' as const,
});

const toResponseBody = (result: BlockradarRailPullResult) => ({
    ok: true,
    surface: 'daily_money_check' as const,
    rail: BLOCKRADAR_RAIL,
    reconDate: result.reconDate,
    fromDate: result.fromDate,
    toDate: result.toDate,
    lookbackDays: result.lookbackDays,
    status: 'complete' as const,
    listedWalletCount: result.listedWalletCount,
    scannedWallets: result.scannedWallets,
    transactions: toBatchCounts(result.transactions),
});

export async function pullBlockradarRailStatementHandler(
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
        const result = await executeBlockradarRailStatementPull({
            reconDate: validation.data.reconDate,
        });

        logger.info('Blockradar rail statement pull completed', {
            adminId,
            rail: BLOCKRADAR_RAIL,
            reconDate: result.reconDate,
            listedWalletCount: result.listedWalletCount,
            scannedWalletCount: result.scannedWallets.length,
            transactionBatchId: result.transactions.batch.id,
            transactionPageCount: result.transactions.batch.pageCount,
            transactionRowCount: result.transactions.batch.rowCount,
            transactionUpsertedRowCount: result.transactions.upsertedRowCount,
        });

        res.status(200).json(toResponseBody(result));
    } catch (error) {
        if (error instanceof BlockradarError && error.code === 'INVALID_RECON_DATE') {
            res.status(BAD_REQUEST).json({ error: error.message });
            return;
        }

        logger.error('Blockradar rail statement pull failed', {
            adminId,
            rail: BLOCKRADAR_RAIL,
            reconDate: validation.data.reconDate ?? null,
            errorCode:
                error instanceof BlockradarError
                    ? (error.code ?? 'BLOCKRADAR_ERROR')
                    : error instanceof DatabaseError
                      ? error._tag
                      : 'PULL_FAILED',
        });

        if (error instanceof BlockradarError) {
            res.status(BAD_GATEWAY).json({
                error:
                    error.code === 'AUTH_FAILED'
                        ? 'BLOCKRADAR_AUTH_FAILED'
                        : 'BLOCKRADAR_PULL_FAILED',
            });
            return;
        }

        res.status(500).json({ error: 'RAIL_STATEMENT_PULL_FAILED' });
    }
}
