const mockEnv = {
    FE_API_TOKEN: 'test-fe-api-token',
    PARTNER_ADMIN_TOKEN: 'test-partner-admin-token',
};

const mockExecuteIngest = jest.fn();
const mockLoggerInfo = jest.fn();
const mockLoggerError = jest.fn();

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: mockEnv,
}));

jest.mock('@/fx/treasury-recon/http/executePalmPayRailIngest', () => ({
    executePalmPayRailStatementIngest: (...args: unknown[]) => mockExecuteIngest(...args),
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: {
        info: (...args: unknown[]) => mockLoggerInfo(...args),
        warn: jest.fn(),
        error: (...args: unknown[]) => mockLoggerError(...args),
        debug: jest.fn(),
    },
}));

import { requireTreasuryReconAdmin } from '@/fx/treasury-recon/http/adminAuth';
import { ingestPalmPayRailStatementHandler } from '@/fx/treasury-recon/http/ingestPalmPayHandler';
import { PalmPayStatementError } from '@/fx/treasury-recon/rail-statement/parsePalmPayCsv';
import type { PersistRailStatementResult } from '@/fx/treasury-recon/rail-statement';
import {
    createMockNext,
    createMockRequest,
    createMockResponse,
} from '../../../../helpers/incentives-http-mock';

const validAuthHeaders = {
    authorization: `Bearer ${mockEnv.FE_API_TOKEN}`,
    'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN,
    'x-admin-id': 'ops@example.com',
    'x-admin-role': 'admin',
};

const csvText = 'Order ID,Order No,Amount,Status\nidem-1,PP1,25000,Success\n';

const batch = (
    overrides: Partial<PersistRailStatementResult['batch']> = {}
): PersistRailStatementResult => ({
    batch: {
        id: 'batch_pp',
        rail: 'palmpay',
        source: 'statement',
        accountId: null,
        reconDate: '2026-09-17',
        fromDate: '2026-09-16',
        toDate: '2026-09-17',
        lookbackDays: 1,
        transferType: 'Outwards',
        statusFilter: null,
        pulledAt: '2026-09-17T10:00:00.000Z',
        pageCount: 1,
        rowCount: 2,
        rawPages: [{ kind: 'csv', secret: 'do-not-return' }],
        payloadHash: 'hash',
        retainUntil: '2028-09-17T10:00:00.000Z',
        ...overrides,
    },
    upsertedRowCount: 2,
});

const ingestResult = {
    reconDate: '2026-09-17',
    fromDate: '2026-09-16',
    toDate: '2026-09-17',
    lookbackDays: 1,
    recognizedFields: ['orderId', 'orderNo', 'amount', 'status'],
    statement: batch(),
};

async function invokeAuthenticatedHandler(
    req: ReturnType<typeof createMockRequest>,
    res: ReturnType<typeof createMockResponse>
) {
    const next = createMockNext();
    requireTreasuryReconAdmin(req, res, next);
    if (next.called) {
        await ingestPalmPayRailStatementHandler(req, res);
    }
}

describe('treasury-recon elevated PalmPay rail-statement ingest', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockEnv.FE_API_TOKEN = 'test-fe-api-token';
        mockEnv.PARTNER_ADMIN_TOKEN = 'test-partner-admin-token';
        mockExecuteIngest.mockResolvedValue(ingestResult);
    });

    it('rejects Support/Viewer before invoking ingest', async () => {
        const req = createMockRequest({
            headers: { ...validAuthHeaders, 'x-admin-role': 'support' },
            body: { reconDate: '2026-09-17', csvText },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(403);
        expect(mockExecuteIngest).not.toHaveBeenCalled();
    });

    it('rejects a missing csvText', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({ error: 'csvText is required' });
        expect(mockExecuteIngest).not.toHaveBeenCalled();
    });

    it('rejects an invalid reconDate', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '17/09/2026', csvText },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({
            error: 'reconDate must be a Lagos YYYY-MM-DD date',
        });
        expect(mockExecuteIngest).not.toHaveBeenCalled();
    });

    it('rejects a non-PalmPay rail', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17', csvText, rail: 'safehaven' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(mockExecuteIngest).not.toHaveBeenCalled();
    });

    it('ingests the requested Lagos day and returns batch counts without raw pages', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17', csvText },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(mockExecuteIngest).toHaveBeenCalledWith({
            reconDate: '2026-09-17',
            csvText,
        });
        expect(res.statusCode).toBe(200);
        expect(res.jsonBody).toEqual({
            ok: true,
            surface: 'daily_money_check',
            rail: 'palmpay',
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
            status: 'complete',
            recognizedFields: ['orderId', 'orderNo', 'amount', 'status'],
            statement: {
                batchId: 'batch_pp',
                source: 'statement',
                pageCount: 1,
                rowCount: 2,
                upsertedRowCount: 2,
                retainUntil: '2028-09-17T10:00:00.000Z',
                status: 'persisted',
            },
        });

        const responseText = JSON.stringify(res.jsonBody);
        expect(responseText).not.toContain('do-not-return');
        expect(responseText).not.toContain('rawPages');
        expect(responseText).not.toContain(mockEnv.FE_API_TOKEN);
        expect(responseText).not.toContain(mockEnv.PARTNER_ADMIN_TOKEN);
    });

    it('accepts csv as an alias for csvText', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17', csv: csvText },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(mockExecuteIngest).toHaveBeenCalledWith({
            reconDate: '2026-09-17',
            csvText,
        });
        expect(res.statusCode).toBe(200);
    });

    it('does not log CSV text when ingest fails', async () => {
        mockExecuteIngest.mockRejectedValue(
            new PalmPayStatementError({
                message: 'CSV headers must include an identity column',
                code: 'CSV_HEADERS_UNRECOGNIZED',
            })
        );

        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17', csvText: 'secret-account-999' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({
            error: 'CSV headers must include an identity column',
        });

        const logged = JSON.stringify(mockLoggerError.mock.calls);
        expect(logged).not.toContain('secret-account-999');
        expect(logged).not.toContain(mockEnv.FE_API_TOKEN);
        expect(logged).not.toContain(mockEnv.PARTNER_ADMIN_TOKEN);
        expect(mockLoggerError).toHaveBeenCalledWith(
            'PalmPay rail statement ingest failed',
            expect.objectContaining({
                adminId: 'ops@example.com',
                rail: 'palmpay',
                reconDate: '2026-09-17',
                errorCode: 'CSV_HEADERS_UNRECOGNIZED',
            })
        );
    });
});
