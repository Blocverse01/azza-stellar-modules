jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        BLOCKRADAR_PAYOUT_DETAILS_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        WA_PHONE_NUMBER_ID: 'wa-phone',
        OPS_ACTION_SIGNING_PUBLIC_KEY: '',
    },
}));
jest.mock('@/cache/redis', () => ({
    __esModule: true,
    default: { set: jest.fn(), del: jest.fn() },
}));
jest.mock('@/db/drizzle', () => ({ db: {} }));
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: jest.fn(),
}));
jest.mock('@/fx/blockradar-fiat/admin-retry', () => ({
    BLOCKRADAR_CASHOUT_RETRY_ACTION: 'blockradar-cashout-retry',
    BLOCKRADAR_CASHOUT_RETRY_ROUTE: '/blockradar-cashouts/:transactionId/retry',
    BLOCKRADAR_CASHOUT_RETRY_PUBLIC_PATH: '/api/ops/blockradar-cashouts/:transactionId/retry',
    retryBlockradarCashout: jest.fn(),
}));

import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, jest } from '@jest/globals';
import { canonicalOpsActionMessage, type OpsActionAssertion } from '@/fx/ops-signing/ed25519';
import { inMemoryOpsActionNonceStore } from '@/fx/fiat-payout/ops-actions/nonce';
import {
    BLOCKRADAR_CASHOUT_RETRY_ACTION,
    BLOCKRADAR_CASHOUT_RETRY_PUBLIC_PATH,
    BLOCKRADAR_CASHOUT_RETRY_ROUTE,
    createBlockradarCashoutRetryHandler,
} from '@/fx/blockradar-fiat/admin-retry-http';
import { createMockRequest, createMockResponse } from '../../../helpers/incentives-http-mock';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signBody = (assertion: OpsActionAssertion) =>
    sign(null, Buffer.from(canonicalOpsActionMessage(assertion)), privateKey).toString('base64');

const TX_ID = 'azza-p-v3-00000000-0000-4000-8000-000000000003';

const assertion = (overrides: Partial<OpsActionAssertion> = {}): OpsActionAssertion => ({
    action: BLOCKRADAR_CASHOUT_RETRY_ACTION,
    provider: 'blockradar_gbp',
    txId: TX_ID,
    targetStatus: null,
    actorId: 'admin-1',
    timestamp: new Date().toISOString(),
    nonce: `nonce-${Date.now()}-${Math.random()}`.replace('.', '').padEnd(20, 'x').slice(0, 20),
    ...overrides,
});

describe('Blockradar cashout retry HTTP', () => {
    it('exposes the Ops PR #183 path', () => {
        expect(BLOCKRADAR_CASHOUT_RETRY_ROUTE).toBe('/blockradar-cashouts/:transactionId/retry');
        expect(BLOCKRADAR_CASHOUT_RETRY_PUBLIC_PATH).toBe(
            '/api/ops/blockradar-cashouts/:transactionId/retry'
        );
        expect(BLOCKRADAR_CASHOUT_RETRY_ACTION).toBe('blockradar-cashout-retry');
    });

    it('rejects a missing signature with the same ops-action codes', async () => {
        const body = assertion();
        const res = createMockResponse();
        await createBlockradarCashoutRetryHandler({
            nonceStore: inMemoryOpsActionNonceStore(),
            publicKey: () => publicPem,
        })(
            createMockRequest({
                params: { transactionId: TX_ID },
                body,
                headers: { 'x-admin-id': 'admin-1', 'x-ops-action-signature': '' },
            }),
            res
        );
        expect(res.statusCode).toBe(401);
        expect(res.jsonBody).toMatchObject({ ok: false, code: 'unsigned' });
    });

    it('rejects actorId that does not match X-Admin-Id', async () => {
        const body = assertion();
        const res = createMockResponse();
        await createBlockradarCashoutRetryHandler({
            nonceStore: inMemoryOpsActionNonceStore(),
            publicKey: () => publicPem,
        })(
            createMockRequest({
                params: { transactionId: TX_ID },
                body,
                headers: { 'x-admin-id': 'someone-else', 'x-ops-action-signature': signBody(body) },
            }),
            res
        );
        expect(res.statusCode).toBe(403);
        expect(res.jsonBody).toMatchObject({ ok: false, code: 'actor_mismatch' });
    });

    it('returns the result union as JSON after a valid ops-action signature', async () => {
        const retry = jest.fn(async (_transactionId: string) => ({
            result: 'paid' as const,
            message: 'Blockradar payout submitted.',
            payoutReference: `azza-brf-${TX_ID}`,
        }));
        const body = { ...assertion(), transactionId: TX_ID };
        const res = createMockResponse();
        await createBlockradarCashoutRetryHandler({
            retry,
            nonceStore: inMemoryOpsActionNonceStore(),
            publicKey: () => publicPem,
        })(
            createMockRequest({
                params: { transactionId: TX_ID },
                body,
                headers: { 'x-admin-id': 'admin-1', 'x-ops-action-signature': signBody(body) },
            }),
            res
        );
        expect(retry).toHaveBeenCalledWith(TX_ID);
        expect(res.statusCode).toBe(200);
        expect(res.jsonBody).toEqual({
            result: 'paid',
            message: 'Blockradar payout submitted.',
            payoutReference: `azza-brf-${TX_ID}`,
        });
    });
});
