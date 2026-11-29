import type { Request, Response } from 'express';
import { OK, UNAUTHORIZED } from '@/constants/status-codes';

export default class SavingsHistoryController {
    // Both callers must authenticate their server before entering this handler.
    public static async read(req: Request, res: Response) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        try {
            const { resolveSavingsHistoryToken } =
                await import('@/app/WhatsAppBot/savings/history-link');
            const authorization = await resolveSavingsHistoryToken(req.body?.token);
            if (!authorization)
                return res
                    .status(UNAUTHORIZED)
                    .json({ error: 'This history link is invalid or expired.' });
            const { userId, expiresAt } = authorization;
            const { getSavingsActivity, getSavingsApy } =
                await import('@/fx/savings/domain/SavingsDiscoveryService');
            const { getBalance } = await import('@/fx/savings');
            // History remains readable even if the live pool RPC is unavailable.
            const [activity, balance, apy] = await Promise.all([
                getSavingsActivity(userId),
                getBalance({ userId }).catch(() => null),
                getSavingsApy().catch(() => null),
            ]);
            return res
                .status(OK)
                .json({ activity, balance, apy, expiresAt, updatedAt: new Date().toISOString() });
        } catch {
            return res.status(503).json({ error: 'Savings history is temporarily unavailable.' });
        }
    }
}
