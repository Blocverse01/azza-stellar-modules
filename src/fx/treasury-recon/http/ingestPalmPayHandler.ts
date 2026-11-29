import { BAD_REQUEST } from '@/constants/status-codes';
import { DatabaseError } from '@/fx/shared/errors';
import { assertLagosDate } from '@/fx/treasury-recon/rail-statement/dates';
import { PALMPAY_RAIL } from '@/fx/treasury-recon/rail-statement/normalize';
import { PalmPayStatementError } from '@/fx/treasury-recon/rail-statement/parsePalmPayCsv';
import type {
    PalmPayRailIngestResult,
    PersistRailStatementResult,
} from '@/fx/treasury-recon/rail-statement';
import logger from '@/resources/logger/logtail';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { resolveTreasuryReconAdminId } from './adminAuth';
import { executePalmPayRailStatementIngest } from './executePalmPayRailIngest';

const LAGOS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CSV_CHARS = 8 * 1024 * 1024;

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

const ingestRequestSchema = z.object({
    csvText: z
        .string({ error: 'csvText is required' })
        .min(1, 'csvText is required')
        .max(MAX_CSV_CHARS, 'csvText exceeds 8MB'),
    reconDate: reconDateSchema.optional(),
    rail: z.literal(PALMPAY_RAIL).optional(),
});

const readBodyField = (req: Request, field: string): unknown => {
    if (req.body && typeof req.body === 'object' && field in req.body) {
        return (req.body as Record<string, unknown>)[field];
    }
    return undefined;
};

const readCsvText = (req: Request): unknown =>
    readBodyField(req, 'csvText') ?? readBodyField(req, 'csv');

const readRequestField = (req: Request, field: 'reconDate' | 'rail'): unknown => {
    const fromBody = readBodyField(req, field);
    if (fromBody !== undefined) return fromBody;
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

const toResponseBody = (result: PalmPayRailIngestResult) => ({
    ok: true,
    surface: 'daily_money_check' as const,
    rail: PALMPAY_RAIL,
    reconDate: result.reconDate,
    fromDate: result.fromDate,
    toDate: result.toDate,
    lookbackDays: result.lookbackDays,
    status: 'complete' as const,
    recognizedFields: result.recognizedFields,
    statement: toBatchCounts(result.statement),
});

export async function ingestPalmPayRailStatementHandler(
    req: Request,
    res: Response
): Promise<void> {
    const adminId = resolveTreasuryReconAdminId(req, res);
    if (!adminId) return;

    const validation = ingestRequestSchema.safeParse({
        csvText: readCsvText(req),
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
        const result = await executePalmPayRailStatementIngest({
            csvText: validation.data.csvText,
            reconDate: validation.data.reconDate,
        });

        logger.info('PalmPay rail statement ingest completed', {
            adminId,
            rail: PALMPAY_RAIL,
            reconDate: result.reconDate,
            statementBatchId: result.statement.batch.id,
            statementPageCount: result.statement.batch.pageCount,
            statementRowCount: result.statement.batch.rowCount,
            statementUpsertedRowCount: result.statement.upsertedRowCount,
            recognizedFieldCount: result.recognizedFields.length,
        });

        res.status(200).json(toResponseBody(result));
    } catch (error) {
        if (error instanceof PalmPayStatementError && error.code === 'INVALID_RECON_DATE') {
            res.status(BAD_REQUEST).json({ error: error.message });
            return;
        }

        if (error instanceof PalmPayStatementError) {
            res.status(BAD_REQUEST).json({ error: error.message });
            logger.error('PalmPay rail statement ingest failed', {
                adminId,
                rail: PALMPAY_RAIL,
                reconDate: validation.data.reconDate ?? null,
                errorCode: error.code,
            });
            return;
        }

        logger.error('PalmPay rail statement ingest failed', {
            adminId,
            rail: PALMPAY_RAIL,
            reconDate: validation.data.reconDate ?? null,
            errorCode: error instanceof DatabaseError ? error._tag : 'INGEST_FAILED',
        });

        res.status(500).json({ error: 'RAIL_STATEMENT_INGEST_FAILED' });
    }
}
