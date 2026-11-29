const mockEnv = {
    FE_API_TOKEN: 'test-fe-api-token',
    PARTNER_ADMIN_TOKEN: 'test-partner-admin-token',
};

const mockExecutePull = jest.fn();
const mockLoggerInfo = jest.fn();
const mockLoggerError = jest.fn();

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: mockEnv,
}));

jest.mock('@/fx/treasury-recon/http/executeBlockradarRailPull', () => ({
    executeBlockradarRailStatementPull: (...args: unknown[]) => mockExecutePull(...args),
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

import { BlockradarError } from '@/fx/blockradar/BlockradarStatementService';
import { requireTreasuryReconAdmin } from '@/fx/treasury-recon/http/adminAuth';
import { pullBlockradarRailStatementHandler } from '@/fx/treasury-recon/http/pullBlockradarHandler';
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

const batch = (
    overrides: Partial<PersistRailStatementResult['batch']> = {}
): PersistRailStatementResult => ({
    batch: {
        id: 'batch_br',
        rail: 'blockradar',
        source: 'transactions',
        accountId: null,
        reconDate: '2026-09-17',
        fromDate: '2026-09-16',
        toDate: '2026-09-17',
        lookbackDays: 1,
        transferType: null,
        statusFilter: null,
        pulledAt: '2026-09-17T10:00:00.000Z',
        pageCount: 3,
        rowCount: 4,
        rawPages: [{ statusCode: 200, secret: 'do-not-return' }],
        payloadHash: 'hash',
        retainUntil: '2028-09-17T10:00:00.000Z',
        ...overrides,
    },
    upsertedRowCount: 4,
});

const pullResult = {
    reconDate: '2026-09-17',
    fromDate: '2026-09-16',
    toDate: '2026-09-17',
    lookbackDays: 1,
    listedWalletCount: 2,
    scannedWallets: [
        {
            chain: 'Base',
            walletId: 'wallet-base',
            addressId: 'onramp-addr',
            role: 'onramp-payout',
            pageCount: 1,
            rowCount: 2,
        },
    ],
    transactions: batch(),
};

async function invokeAuthenticatedHandler(
    req: ReturnType<typeof createMockRequest>,
    res: ReturnType<typeof createMockResponse>
) {
    const next = createMockNext();
    requireTreasuryReconAdmin(req, res, next);
    if (next.called) {
        await pullBlockradarRailStatementHandler(req, res);
    }
}

describe('treasury-recon elevated Blockradar rail-statement pull', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockEnv.FE_API_TOKEN = 'test-fe-api-token';
        mockEnv.PARTNER_ADMIN_TOKEN = 'test-partner-admin-token';
        mockExecutePull.mockResolvedValue(pullResult);
    });

    it('rejects Support/Viewer before invoking the pull service', async () => {
        const req = createMockRequest({
            headers: { ...validAuthHeaders, 'x-admin-role': 'support' },
            body: { reconDate: '2026-09-17' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(403);
        expect(mockExecutePull).not.toHaveBeenCalled();
    });

    it('rejects an invalid reconDate', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '17/09/2026' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({
            error: 'reconDate must be a Lagos YYYY-MM-DD date',
        });
        expect(mockExecutePull).not.toHaveBeenCalled();
    });

    it('rejects a non-Blockradar rail', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17', rail: 'safehaven' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(400);
        expect(mockExecutePull).not.toHaveBeenCalled();
    });

    it('pulls the requested Lagos day and returns batch counts without raw pages', async () => {
        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: '2026-09-17' });
        expect(res.statusCode).toBe(200);
        expect(res.jsonBody).toEqual({
            ok: true,
            surface: 'daily_money_check',
            rail: 'blockradar',
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
            status: 'complete',
            listedWalletCount: 2,
            scannedWallets: pullResult.scannedWallets,
            transactions: {
                batchId: 'batch_br',
                source: 'transactions',
                pageCount: 3,
                rowCount: 4,
                upsertedRowCount: 4,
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

    it('does not log provider error text when the pull service fails', async () => {
        mockExecutePull.mockRejectedValue(
            new BlockradarError({
                message: 'token leaked: blockradar-secret',
                code: 'AUTH_FAILED',
            })
        );

        const req = createMockRequest({
            headers: validAuthHeaders,
            body: { reconDate: '2026-09-17' },
        });
        const res = createMockResponse();

        await invokeAuthenticatedHandler(req, res);

        expect(res.statusCode).toBe(502);
        expect(res.jsonBody).toEqual({ error: 'BLOCKRADAR_AUTH_FAILED' });

        const logged = JSON.stringify(mockLoggerError.mock.calls);
        expect(logged).not.toContain('blockradar-secret');
        expect(logged).not.toContain(mockEnv.FE_API_TOKEN);
        expect(logged).not.toContain(mockEnv.PARTNER_ADMIN_TOKEN);
        expect(mockLoggerError).toHaveBeenCalledWith(
            'Blockradar rail statement pull failed',
            expect.objectContaining({
                adminId: 'ops@example.com',
                rail: 'blockradar',
                reconDate: '2026-09-17',
                errorCode: 'AUTH_FAILED',
            })
        );
    });
});
