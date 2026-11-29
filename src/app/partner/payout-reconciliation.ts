import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import env from '@/constants/env';
import logger from '@/resources/logger/logtail';
import PartnerService from './PartnerService';

/**
 * How long a withdrawal may sit in 'processing' before it is treated as stranded.
 * Comfortably longer than a healthy payout, which resolves in seconds.
 */
export const STALE_PROCESSING_THRESHOLD_MS = 15 * 60 * 1000;

/**
 * Alerts on withdrawals stranded mid-payout. Deliberately does NOT resolve them:
 * Blockradar exposes no lookup by reference, so whether the transfer actually
 * landed cannot be determined here. Auto-failing would risk paying twice and
 * auto-completing would risk never paying at all — a human checks the reference
 * and calls the admin resolve endpoint.
 */
export const sweepStrandedPartnerPayouts = async (): Promise<{ stranded: number }> => {
    const rows = await PartnerService.getStaleProcessingWithdrawals(STALE_PROCESSING_THRESHOLD_MS);

    if (rows.length === 0) {
        return { stranded: 0 };
    }

    const details = rows
        .map(({ withdrawal, partnerDisplayName }) =>
            [
                `• *${partnerDisplayName}* — $${withdrawal.amountUsd}`,
                `  request: ${withdrawal.id}`,
                `  reference: ${withdrawal.payoutReference ?? 'none recorded'}`,
                `  recipient: ${withdrawal.payoutWalletAddress ?? 'none recorded'}`,
                `  stuck since: ${withdrawal.updatedAt}`,
            ].join('\n')
        )
        .join('\n\n');

    await logger.error('Partner payouts stranded in processing', {
        count: rows.length,
        requestIds: rows.map(({ withdrawal }) => withdrawal.id),
    });

    await sendTechnicalIssueAlert(
        `*Partner payouts stuck in processing*\n\n_${rows.length} withdrawal(s) were claimed for payout but never resolved. Check each reference on Blockradar, then resolve it as paid or failed — the partner is blocked from new withdrawals until you do._\n\n${details}`,
        env.WA_PHONE_NUMBER_ID
    );

    return { stranded: rows.length };
};
