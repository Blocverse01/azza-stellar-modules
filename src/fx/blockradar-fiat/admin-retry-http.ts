import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import env from '@/constants/env';
import { BAD_REQUEST, FORBIDDEN, UNAUTHORIZED } from '@/constants/status-codes';
import { logSync } from '@/resources/logger/logtail';
import {
    OPS_ACTION_ADMIN_ID_HEADER,
    OPS_ACTION_SIGNATURE_HEADER,
    opsActionSigningPublicKey,
    verifyOpsActionAssertion,
    type OpsActionAssertion,
} from '@/fx/ops-signing/ed25519';
import {
    redisOpsActionNonceStore,
    type OpsActionNonceStore,
} from '@/fx/fiat-payout/ops-actions/nonce';
import {
    BLOCKRADAR_CASHOUT_RETRY_ACTION,
    retryBlockradarCashout,
    type BlockradarCashoutRetryResult,
} from './admin-retry';

export {
    BLOCKRADAR_CASHOUT_RETRY_ACTION,
    BLOCKRADAR_CASHOUT_RETRY_PUBLIC_PATH,
    BLOCKRADAR_CASHOUT_RETRY_ROUTE,
} from './admin-retry';

const assertionSchema = z.object({
    action: z.literal(BLOCKRADAR_CASHOUT_RETRY_ACTION),
    provider: z.string().trim().min(1).nullable(),
    txId: z.string().trim().min(1),
    targetStatus: z.string().trim().min(1).nullable(),
    actorId: z.string().trim().min(1),
    timestamp: z.string().datetime(),
    nonce: z.string().trim().min(16).max(128),
    transactionId: z.string().trim().min(1).optional(),
});

const AUTH_STATUS: Record<string, number> = {
    bad_request: BAD_REQUEST,
    unsigned: UNAUTHORIZED,
    invalid_signature: FORBIDDEN,
    stale_signature: FORBIDDEN,
    actor_mismatch: FORBIDDEN,
    replay: 409,
    signing_unavailable: 503,
};

function readHeader(req: Request, name: string): string {
    const header = req.headers[name];
    const value = Array.isArray(header) ? header[0] : header;
    return typeof value === 'string' ? value.trim() : '';
}

export const createBlockradarCashoutRetryHandler = (opts?: {
    retry?: (transactionId: string) => Promise<BlockradarCashoutRetryResult>;
    nonceStore?: OpsActionNonceStore;
    publicKey?: () => string;
    now?: () => number;
}) => {
    const retry = opts?.retry ?? retryBlockradarCashout;
    const nonceStore = opts?.nonceStore ?? redisOpsActionNonceStore;
    return async (req: Request, res: Response) => {
        const pathId = String(req.params.transactionId ?? '').trim();
        const parsed = assertionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(BAD_REQUEST).json({
                ok: false,
                code: 'bad_request',
                message: parsed.error.issues[0]?.message ?? 'Invalid ops action',
            });
        }
        if (!pathId || parsed.data.txId !== pathId) {
            return res.status(BAD_REQUEST).json({
                ok: false,
                code: 'bad_request',
                message: 'Signed txId must match the path transactionId',
            });
        }
        if (parsed.data.transactionId && parsed.data.transactionId !== parsed.data.txId) {
            return res.status(BAD_REQUEST).json({
                ok: false,
                code: 'bad_request',
                message: 'transactionId must match signed txId',
            });
        }

        const adminId = readHeader(req, OPS_ACTION_ADMIN_ID_HEADER);
        if (!adminId) {
            return res.status(BAD_REQUEST).json({
                ok: false,
                code: 'bad_request',
                message:
                    'Missing X-Admin-Id header (required to record admin identity on this action)',
            });
        }
        if (parsed.data.actorId !== adminId) {
            return res.status(FORBIDDEN).json({
                ok: false,
                code: 'actor_mismatch',
                message: 'Signed actorId must match X-Admin-Id',
            });
        }

        const assertion: OpsActionAssertion = {
            action: parsed.data.action,
            provider: parsed.data.provider,
            txId: parsed.data.txId,
            targetStatus: parsed.data.targetStatus,
            actorId: parsed.data.actorId,
            timestamp: parsed.data.timestamp,
            nonce: parsed.data.nonce,
        };
        const verified = verifyOpsActionAssertion(
            assertion,
            readHeader(req, OPS_ACTION_SIGNATURE_HEADER),
            (opts?.publicKey ?? opsActionSigningPublicKey)(),
            opts?.now?.() ?? Date.now()
        );
        if (!verified.ok) {
            const status = AUTH_STATUS[verified.reason] ?? FORBIDDEN;
            return res.status(status).json({
                ok: false,
                code: verified.reason,
                message:
                    verified.reason === 'signing_unavailable'
                        ? 'Ops action signing is not configured'
                        : 'Fresh signed Ops action required',
            });
        }

        const nonceResult = await nonceStore.consume(parsed.data.nonce);
        if (nonceResult === 'reused') {
            return res.status(409).json({
                ok: false,
                code: 'replay',
                message: 'This ops action nonce was already used',
            });
        }

        try {
            const body = await retry(parsed.data.txId);
            return res.status(200).json(body);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logSync('error', 'Blockradar cashout admin retry failed', {
                transactionId: parsed.data.txId,
                error: message,
            });
            return res.status(500).json({
                result: 'not_eligible',
                message,
            } satisfies BlockradarCashoutRetryResult);
        }
    };
};

const blockradarCashoutRetryRouter = express.Router();
blockradarCashoutRetryRouter.post(
    '/:transactionId/retry',
    createBlockradarCashoutRetryHandler({
        publicKey: () => env.OPS_ACTION_SIGNING_PUBLIC_KEY || env.NOMBA_OPS_RESOLUTION_PUBLIC_KEY,
    })
);

export default blockradarCashoutRetryRouter;
