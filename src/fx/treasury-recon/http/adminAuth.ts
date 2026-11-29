import env from '@/constants/env';
import { FORBIDDEN, UNAUTHORIZED } from '@/constants/status-codes';
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const ALLOWED_ADMIN_ROLES = new Set(['admin', 'elevatedadmin']);

const getBearerToken = (req: Request): string | undefined => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') return undefined;
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    return match?.[1];
};

const getPartnerAdminToken = (req: Request): string | undefined => {
    const header = req.headers['x-partner-admin-token'];
    return typeof header === 'string' && header.length > 0 ? header : undefined;
};

const readAdminRole = (req: Request): string => {
    const header = req.headers['x-admin-role'];
    const value = Array.isArray(header) ? header[0] : header;
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
};

const safelyMatches = (provided: string, expected: string): boolean => {
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    return (
        providedBuffer.length === expectedBuffer.length &&
        timingSafeEqual(providedBuffer, expectedBuffer)
    );
};

export const isTreasuryReconAdminRole = (role: string): boolean => ALLOWED_ADMIN_ROLES.has(role);

/**
 * Elevated Daily money check gate: Bearer FE_API_TOKEN, x-partner-admin-token,
 * and X-Admin-Role of admin or elevatedAdmin. Support/Viewer fail closed.
 */
export const requireTreasuryReconAdmin = (
    req: Request,
    res: Response,
    next: NextFunction
): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
        res.status(UNAUTHORIZED).json({ error: 'Authorization header is required' });
        return;
    }

    const providedToken = getBearerToken(req);
    if (!providedToken) {
        res.status(UNAUTHORIZED).json({
            error: 'Invalid authorization header format. Expected: Bearer <token>',
        });
        return;
    }

    if (!env.FE_API_TOKEN || !safelyMatches(providedToken, env.FE_API_TOKEN)) {
        res.status(UNAUTHORIZED).json({ error: 'Invalid or expired token' });
        return;
    }

    const partnerAdminToken = getPartnerAdminToken(req);
    if (
        !env.PARTNER_ADMIN_TOKEN ||
        !partnerAdminToken ||
        !safelyMatches(partnerAdminToken, env.PARTNER_ADMIN_TOKEN)
    ) {
        res.status(UNAUTHORIZED).json({ error: 'Unauthorized' });
        return;
    }

    if (!isTreasuryReconAdminRole(readAdminRole(req))) {
        res.status(FORBIDDEN).json({ error: 'Admin or elevatedAdmin role required' });
        return;
    }

    next();
};

export const resolveTreasuryReconAdminId = (req: Request, res: Response): string | null => {
    const headerValue = req.headers['x-admin-id'];
    const adminId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (!adminId || typeof adminId !== 'string' || adminId.trim().length === 0) {
        res.status(400).json({
            error: 'Missing X-Admin-Id header (required to record admin identity on this action)',
        });
        return null;
    }
    return adminId.trim();
};
