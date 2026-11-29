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

jest.mock('@/fx/treasury-recon/http/executeSafeHavenRailPullThenMatch', () => ({
    executeSafeHavenRailStatementPullThenMatch: (...args: unknown[]) => mockExecutePull(...args),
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

import { SafeHavenError } from '@/fx/safehaven/SafeHavenPayoutService';
import {
    requireTreasuryReconAdmin,
    resolveTreasuryReconAdminId,
} from '@/fx/treasury-recon/http/adminAuth';
import { pullSafeHavenRailStatementHandler } from '@/fx/treasury-recon/http/pullSafeHavenHandler';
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
    overrides: Partial<PersistRailStatementResult['batch']> & { id: string; source: string }
): PersistRailStatementResult => ({
    batch: {
        rail: 'safehaven',
        accountId: 'acc_default',
        reconDate: '2026-09-17',
        fromDate: '2026-09-16',
        toDate: '2026-09-17',
        lookbackDays: 1,
        transferType: overrides.source === 'transfers' ? 'Outwards' : null,
        statusFilter: null,
        pulledAt: '2026-09-17T10:00:00.000Z',
        pageCount: 1,
        rowCount: 2,
        rawPages: [{ statusCode: 200, secret: 'do-not-return' }],
        payloadHash: 'hash',
        retainUntil: '2028-09-17T10:00:00.000Z',
        ...overrides,
    },
    upsertedRowCount: 2,
});

const pullResult = {
    reconDate: '2026-09-17',
    fromDate: '2026-09-16',
    toDate: '2026-09-17',
    lookbackDays: 1,
    transfers: batch({ id: 'batch_transfers', source: 'transfers', rowCount: 2 }),
    statement: {
        ...batch({ id: 'batch_statement', source: 'statement', rowCount: 1, transferType: null }),
        upsertedRowCount: 1,
    },
    statementError: null,
    payoutInwards: batch({
        id: 'batch_payout_inwards',
        source: 'transfers',
        rowCount: 1,
        transferType: 'Inwards',
    }),
    payoutInwardsError: null,
    collection: {
        skipped: true,
        skipReason: 'collection_account_id_unset',
        accountRole: 'collection' as const,
        accountNumberLast4: '6023',
        inwards: null,
        inwardsError: null,
        statement: null,
        statementError: null,
    },
    match: {
        status: 'complete' as const,
        reconDate: '2026-09-17',
        rail: 'safehaven' as const,
        persisted: 2,
        hardMatchCount: 1,
        softProposalCount: 0,
        unmatchedProviderCount: 1,
        unmatchedAzzaCount: 0,
        dualRailCount: 0,
        exceptionCandidateCount: 1,
        softAutoClosed: false as const,
        softAutoExplained: false as const,
    },
};

async function invokeAuthenticatedHandler(
    req: ReturnType<typeof createMockRequest>,
    res: ReturnType<typeof createMockResponse>
) {
    const next = createMockNext();
    requireTreasuryReconAdmin(req, res, next);
    if (next.called) {
        await pullSafeHavenRailStatementHandler(req, res);
    }
}

describe('treasury-recon elevated SafeHaven rail-statement pull', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockEnv.FE_API_TOKEN = 'test-fe-api-token';
        mockEnv.PARTNER_ADMIN_TOKEN = 'test-partner-admin-token';
        mockExecutePull.mockResolvedValue(pullResult);
    });

    describe('requireTreasuryReconAdmin', () => {
        it('rejects a missing Authorization header', () => {
            const req = createMockRequest({
                headers: { 'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.jsonBody).toEqual({ error: 'Authorization header is required' });
        });

        it('rejects a non-Bearer Authorization header', () => {
            const req = createMockRequest({
                headers: {
                    authorization: mockEnv.FE_API_TOKEN,
                    'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN,
                },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.jsonBody).toEqual({
                error: 'Invalid authorization header format. Expected: Bearer <token>',
            });
        });

        it('rejects an invalid Bearer token', () => {
            const req = createMockRequest({
                headers: {
                    authorization: 'Bearer wrong-token',
                    'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN,
                },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.jsonBody).toEqual({ error: 'Invalid or expired token' });
        });

        it('rejects a missing x-partner-admin-token', () => {
            const req = createMockRequest({
                headers: { authorization: `Bearer ${mockEnv.FE_API_TOKEN}` },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.jsonBody).toEqual({ error: 'Unauthorized' });
        });

        it('rejects an invalid x-partner-admin-token', () => {
            const req = createMockRequest({
                headers: {
                    authorization: `Bearer ${mockEnv.FE_API_TOKEN}`,
                    'x-partner-admin-token': 'wrong-token',
                },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.jsonBody).toEqual({ error: 'Unauthorized' });
        });

        it('fails closed when FE_API_TOKEN is not configured', () => {
            mockEnv.FE_API_TOKEN = '';
            const req = createMockRequest({
                headers: {
                    authorization: 'Bearer anything',
                    'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN,
                },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
        });

        it('fails closed when PARTNER_ADMIN_TOKEN is not configured', () => {
            mockEnv.PARTNER_ADMIN_TOKEN = '';
            const req = createMockRequest({
                headers: {
                    authorization: `Bearer ${mockEnv.FE_API_TOKEN}`,
                    'x-partner-admin-token': 'anything',
                },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(false);
            expect(res.statusCode).toBe(401);
        });

        it('allows a request with both ops secrets and an admin role', () => {
            const req = createMockRequest({ headers: validAuthHeaders });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(true);
        });

        it('allows elevatedAdmin role', () => {
            const req = createMockRequest({
                headers: { ...validAuthHeaders, 'x-admin-role': 'elevatedAdmin' },
            });
            const res = createMockResponse();
            const next = createMockNext();

            requireTreasuryReconAdmin(req, res, next);

            expect(next.called).toBe(true);
        });

        it.each(['support', 'viewer', 'Support', ''])(
            'rejects Support/Viewer (and missing) role %j with 403',
            (role) => {
                const headers = { ...validAuthHeaders } as Record<string, string>;
                if (role === '') {
                    delete headers['x-admin-role'];
                } else {
                    headers['x-admin-role'] = role;
                }
                const req = createMockRequest({ headers });
                const res = createMockResponse();
                const next = createMockNext();

                requireTreasuryReconAdmin(req, res, next);

                expect(next.called).toBe(false);
                expect(res.statusCode).toBe(403);
                expect(res.jsonBody).toEqual({ error: 'Admin or elevatedAdmin role required' });
            }
        );
    });

    describe('resolveTreasuryReconAdminId', () => {
        it('rejects a missing X-Admin-Id', () => {
            const req = createMockRequest({ headers: {} });
            const res = createMockResponse();

            expect(resolveTreasuryReconAdminId(req, res)).toBeNull();
            expect(res.statusCode).toBe(400);
            expect(res.jsonBody).toEqual({
                error: 'Missing X-Admin-Id header (required to record admin identity on this action)',
            });
        });

        it('trims a present X-Admin-Id', () => {
            const req = createMockRequest({
                headers: { 'x-admin-id': ' ops@example.com ' },
            });
            const res = createMockResponse();

            expect(resolveTreasuryReconAdminId(req, res)).toBe('ops@example.com');
        });
    });

    describe('POST /api/liquidity-tracking/admin/safehaven-rail-statement-pull', () => {
        it('rejects unauthenticated callers before invoking the pull service', async () => {
            const req = createMockRequest({
                headers: {},
                body: { reconDate: '2026-09-17' },
            });
            const res = createMockResponse();

            await invokeAuthenticatedHandler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockExecutePull).not.toHaveBeenCalled();
        });

        it('rejects a missing X-Admin-Id before invoking the pull service', async () => {
            const req = createMockRequest({
                headers: {
                    authorization: `Bearer ${mockEnv.FE_API_TOKEN}`,
                    'x-partner-admin-token': mockEnv.PARTNER_ADMIN_TOKEN,
                    'x-admin-role': 'admin',
                },
                body: { reconDate: '2026-09-17' },
            });
            const res = createMockResponse();

            await invokeAuthenticatedHandler(req, res);

            expect(res.statusCode).toBe(400);
            expect(mockExecutePull).not.toHaveBeenCalled();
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

        it('rejects a non-SafeHaven rail', async () => {
            const req = createMockRequest({
                headers: validAuthHeaders,
                body: { reconDate: '2026-09-17', rail: 'palmpay' },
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
                rail: 'safehaven',
                reconDate: '2026-09-17',
                fromDate: '2026-09-16',
                toDate: '2026-09-17',
                lookbackDays: 1,
                status: 'complete',
                transfers: {
                    batchId: 'batch_transfers',
                    source: 'transfers',
                    pageCount: 1,
                    rowCount: 2,
                    upsertedRowCount: 2,
                    retainUntil: '2028-09-17T10:00:00.000Z',
                    status: 'persisted',
                },
                statement: {
                    batchId: 'batch_statement',
                    source: 'statement',
                    pageCount: 1,
                    rowCount: 1,
                    upsertedRowCount: 1,
                    retainUntil: '2028-09-17T10:00:00.000Z',
                    status: 'persisted',
                },
                statementError: null,
                statementStatus: 'persisted',
                payoutInwards: {
                    batchId: 'batch_payout_inwards',
                    source: 'transfers',
                    pageCount: 1,
                    rowCount: 1,
                    upsertedRowCount: 2,
                    retainUntil: '2028-09-17T10:00:00.000Z',
                    status: 'persisted',
                },
                payoutInwardsError: null,
                collection: {
                    skipped: true,
                    skipReason: 'collection_account_id_unset',
                    accountRole: 'collection',
                    accountNumberLast4: '6023',
                    inwards: null,
                    inwardsError: null,
                    statement: null,
                    statementError: null,
                },
                match: pullResult.match,
            });

            const responseText = JSON.stringify(res.jsonBody);
            expect(responseText).not.toContain('do-not-return');
            expect(responseText).not.toContain('rawPages');
            expect(responseText).not.toContain(mockEnv.FE_API_TOKEN);
            expect(responseText).not.toContain(mockEnv.PARTNER_ADMIN_TOKEN);
        });

        it('accepts reconDate from the query string and defaults the service call when omitted', async () => {
            const queryReq = createMockRequest({
                headers: validAuthHeaders,
                query: { reconDate: '2026-09-16' },
            });
            const queryRes = createMockResponse();
            await invokeAuthenticatedHandler(queryReq, queryRes);
            expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: '2026-09-16' });
            expect(queryRes.statusCode).toBe(200);

            mockExecutePull.mockClear();
            const defaultReq = createMockRequest({ headers: validAuthHeaders, body: {} });
            const defaultRes = createMockResponse();
            await invokeAuthenticatedHandler(defaultReq, defaultRes);
            expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: undefined });
            expect(defaultRes.statusCode).toBe(200);
        });

        it('soft-fails statement while returning persisted transfer counts', async () => {
            mockExecutePull.mockResolvedValue({
                ...pullResult,
                statement: null,
                statementError: 'SafeHaven account statement failed',
            });

            const req = createMockRequest({
                headers: validAuthHeaders,
                body: { reconDate: '2026-09-17' },
            });
            const res = createMockResponse();

            await invokeAuthenticatedHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.jsonBody).toEqual(
                expect.objectContaining({
                    ok: true,
                    surface: 'daily_money_check',
                    rail: 'safehaven',
                    status: 'partial',
                    transfers: expect.objectContaining({
                        batchId: 'batch_transfers',
                        rowCount: 2,
                        upsertedRowCount: 2,
                        retainUntil: '2028-09-17T10:00:00.000Z',
                        status: 'persisted',
                    }),
                    statement: null,
                    statementError: 'SafeHaven account statement failed',
                    statementStatus: 'soft_failed',
                })
            );
        });

        it('does not log secrets when the pull service fails', async () => {
            mockExecutePull.mockRejectedValue(
                new SafeHavenError('token leaked: client-assertion-secret', 'TOKEN_REQUEST_FAILED')
            );

            const req = createMockRequest({
                headers: validAuthHeaders,
                body: { reconDate: '2026-09-17' },
            });
            const res = createMockResponse();

            await invokeAuthenticatedHandler(req, res);

            expect(res.statusCode).toBe(502);
            expect(res.jsonBody).toEqual({ error: 'SAFEHAVEN_PULL_FAILED' });

            const logged = JSON.stringify(mockLoggerError.mock.calls);
            expect(logged).not.toContain('client-assertion-secret');
            expect(logged).not.toContain(mockEnv.FE_API_TOKEN);
            expect(logged).not.toContain(mockEnv.PARTNER_ADMIN_TOKEN);
            expect(mockLoggerError).toHaveBeenCalledWith(
                'SafeHaven rail statement pull failed',
                expect.objectContaining({
                    adminId: 'ops@example.com',
                    rail: 'safehaven',
                    reconDate: '2026-09-17',
                    errorCode: 'TOKEN_REQUEST_FAILED',
                })
            );
        });
    });
});
