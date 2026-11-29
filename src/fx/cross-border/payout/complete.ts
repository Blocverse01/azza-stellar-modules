import { generateCrossBorderReceipt } from '@/app/receipts/generators';
import env from '@/constants/env';
import { db } from '@/db/drizzle';
import { crossBorderTransaction } from '@/db/schema/cross-border';
import type { FiatPayoutTransaction } from '@/fx/fiat-payout/storage/types';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import { prettifyNumber } from '@/resources/utils/currency';
import logger from '@/resources/logger/logtail';
import { and, eq, ne } from 'drizzle-orm';
import { Buffer } from 'node:buffer';
import { queues } from '@/background-processing/queues';
import type { ActivityEvent } from '@/fx/incentives/contracts/activity-event';
import { calculateAgentRewardSplit } from '@/app/User/P2pAgent/queue-utils';
import type { CountryCode } from 'libphonenumber-js';
import { emitReferralConversionCandidate } from '@/app/referral-scheme/incentives-referral-conversion';
import { emitFeatureUsed } from '@/resources/utils/feature-instrumentation';
import { tryAssignEarnTicketAfterReceipt, wwEarnTxId } from '@/fx/megapot-ww';

async function checkCrossBorderMargin(
    tx: FiatPayoutTransaction,
    cbTx: typeof crossBorderTransaction.$inferSelect
): Promise<void> {
    const { computeCrossBorderMargin, latestProviderSettlement } =
        await import('@/app/CrossBorder/margin');
    const settlement = latestProviderSettlement(tx);
    const margin = computeCrossBorderMargin({ ...cbTx, settlement });
    if (!margin) {
        await logger.info('CrossBorder margin: settlement unavailable', {
            crossBorderTransactionId: cbTx.id,
            settlement,
        });
        return;
    }
    await logger.info('CrossBorder margin', {
        crossBorderTransactionId: cbTx.id,
        ...margin,
        settlement,
    });
    if (margin.marginUsd >= 0) return;
    const { sendTechnicalIssueAlert } = await import('@/app/support/whatsapp');
    await sendTechnicalIssueAlert(
        [
            '🔻 Cross-border order lost money',
            `Order: ${cbTx.id}`,
            `Payout: ${cbTx.recipientCurrency} ${prettifyNumber(cbTx.recipientAmount)} (NGN ${prettifyNumber(cbTx.ngnAmount)})`,
            `Customer paid: $${margin.revenueUsd} · Debited: ${settlement?.debitedAmount} ${settlement?.debitedCurrency} ($${margin.costUsd})`,
            `Fee: ${settlement?.fee ?? '-'} · Effective rate: ${settlement?.effectiveRate ?? settlement?.rate ?? '-'}`,
            `Margin: $${margin.marginUsd} (${margin.marginPct}%)`,
        ].join('\n'),
        env.WA_PHONE_NUMBER_ID
    );
}

async function sendCrossBorderFallbackText(
    cbTx: typeof crossBorderTransaction.$inferSelect
): Promise<void> {
    await WhatsAppBotService.sendWhatsappMessage(
        env.WA_PHONE_NUMBER_ID,
        MessageGenerators.generateTextMessage(
            cbTx.senderPhoneNumber,
            `✅ Transfer complete!\n\n${cbTx.recipientCurrency} ${prettifyNumber(cbTx.recipientAmount)} has been sent to *${cbTx.recipientName}* (${
                cbTx.recipientNetworkName === 'Paybill'
                    ? `Paybill ${cbTx.recipientPhoneNumber}, Account ${cbTx.recipientBankAccountNumber}`
                    : cbTx.recipientNetworkName === 'Till'
                      ? `Till ${cbTx.recipientPhoneNumber}`
                      : cbTx.recipientPhoneNumber
            }).\n\nThank you for using Azza 💙`
        )
    );
}

/**
 * Incentives touchpoint §9.3 (cross_border_payment) — structurally separate from the
 * shared eventDrivenOfframp pipeline's §9.2 emitter (TransactionLifecycleService.ts),
 * which explicitly skips transactions carrying metadata.crossBorderTransactionId to
 * avoid double-emitting for this flow. Never throws — logged and swallowed.
 *
 * feeUsd comes from tx.financials.platformRevenue.platformFeeUsd, which — after the
 * R-42 fix in src/app/CrossBorder/cross-border.ts — is now the real fee computed at
 * quote time (initiateCrossBorderTransfer) and threaded through
 * initiateCrossBorderPayout's CrossBorderPayoutRequest.fees.transactionFeeUsd,
 * instead of the previously-hardcoded 0.
 */
async function emitCrossBorderPaymentActivityEvent(
    tx: FiatPayoutTransaction,
    crossBorderTransactionId: string
): Promise<void> {
    try {
        let feeUsd = tx.financials?.platformRevenue?.platformFeeUsd || 0;
        const meta: NonNullable<ActivityEvent['meta']> = {};

        if (tx.isAgentTransaction) {
            // D9/R-41: only set the agent meta AFTER netting succeeds. On failure we must
            // not fail open onto the raw gross fee under an agent-attributed event (that
            // would let Layer-2 revenue-linked campaigns award off an inflated figure) —
            // instead fall through with feeUsd left at the raw fee but WITHOUT agent meta,
            // so this event reads as an ordinary (non-agent) transaction and Layer-2
            // agent-revenue-linked awarding cannot apply to it.
            try {
                const { azzaNetFeeUsd } = await calculateAgentRewardSplit({
                    transactionFeeUsd: feeUsd,
                    transactionAmount: tx.usdAmount,
                    type: 'offramp',
                    countryCode: tx.destination.country as CountryCode,
                    localCurrencySymbol: tx.localCurrencySymbol,
                });
                feeUsd = azzaNetFeeUsd;
                meta.isAgentTransaction = true;
                meta.agentId = tx.ownerId;
            } catch (error) {
                await logger.error(
                    'Failed to net agent reward for cross_border_payment incentives event — emitting WITHOUT agent attribution so Layer-2 revenue-linked awarding cannot apply to the unnetted raw fee (D9/R-41)',
                    { crossBorderTransactionId, error }
                );
            }
        }

        const event: ActivityEvent = {
            userId: tx.ownerId,
            type: 'cross_border_payment',
            amountUsd: tx.usdAmount,
            feeUsd: Math.max(0, feeUsd),
            refId: crossBorderTransactionId,
            occurredAt: new Date().toISOString(),
            dedupeKey: `crossborder:${crossBorderTransactionId}`,
            meta: Object.keys(meta).length > 0 ? meta : undefined,
        };

        await queues.incentivesActivityEvents.add('cross_border_payment', event);

        await emitFeatureUsed(tx.ownerId, 'cross_border_payment');

        await emitReferralConversionCandidate({
            refereeId: tx.ownerId,
            category: 'first_completed_payment',
            refId: crossBorderTransactionId,
            occurredAt: event.occurredAt,
            amountUsd: tx.usdAmount,
        });
    } catch (error) {
        await logger.error('Failed to emit cross_border_payment incentives activity event', {
            crossBorderTransactionId,
            error,
        });
    }
}

export async function completeCrossBorderPayout(tx: FiatPayoutTransaction): Promise<void> {
    const crossBorderTransactionId = tx.metadata?.crossBorderTransactionId as string | undefined;
    if (!crossBorderTransactionId) return;

    const [cbTx] = await db
        .select()
        .from(crossBorderTransaction)
        .where(eq(crossBorderTransaction.id, crossBorderTransactionId))
        .limit(1);

    if (!cbTx) {
        await logger.warn('CrossBorder lifecycle hook: CB transaction not found', {
            crossBorderTransactionId,
            fiatPayoutTransactionId: tx.transactionId,
        });
        return;
    }

    const [won] = await db
        .update(crossBorderTransaction)
        .set({ status: 'complete', updatedAt: new Date().toISOString() })
        .where(
            and(
                eq(crossBorderTransaction.id, crossBorderTransactionId),
                ne(crossBorderTransaction.status, 'complete')
            )
        )
        .returning({ id: crossBorderTransaction.id });
    if (!won) return;

    await checkCrossBorderMargin(tx, cbTx).catch((error) =>
        logger.warn('CrossBorder: margin check failed', { crossBorderTransactionId, error })
    );

    await emitCrossBorderPaymentActivityEvent(tx, crossBorderTransactionId);

    try {
        const receiptBuffer = await generateCrossBorderReceipt(cbTx);
        const uploadedMedia = await WhatsAppBotService.uploadImageToWhatsapp(
            env.WA_PHONE_NUMBER_ID,
            new File([Buffer.from(receiptBuffer)], `receipt-${cbTx.id}.png`, {
                type: 'image/png',
            })
        );
        if (uploadedMedia) {
            try {
                await WhatsAppBotService.sendMediaMessage(
                    {
                        userPhoneNumber: cbTx.senderPhoneNumber,
                        businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                    },
                    {
                        media: uploadedMedia,
                        caption: `✅ Transfer complete! ${cbTx.recipientCurrency} ${prettifyNumber(cbTx.recipientAmount)} has been sent to *${cbTx.recipientName}*.`,
                        type: 'image',
                    }
                );
            } catch (error) {
                await logger.warn('WW receipt send failed', {
                    rail: 'cross_border',
                    errorCode: error instanceof Error ? error.name : 'unknown',
                });
                await sendCrossBorderFallbackText(cbTx);
            }
        } else {
            await sendCrossBorderFallbackText(cbTx);
        }
    } catch (err) {
        await logger.warn('CrossBorder: failed to generate or send receipt', {
            crossBorderTransactionId: cbTx.id,
            err,
        });
        await sendCrossBorderFallbackText(cbTx);
    }

    await tryAssignEarnTicketAfterReceipt({
        userId: tx.ownerId,
        txId: wwEarnTxId('cross_border', crossBorderTransactionId),
        kind: 'cross_border',
        usdAmount: Number(tx.usdAmount),
        occurredAt: new Date(),
    });
}

export async function failCrossBorderPayout(tx: FiatPayoutTransaction): Promise<void> {
    const crossBorderTransactionId = tx.metadata?.crossBorderTransactionId as string | undefined;
    if (!crossBorderTransactionId) return;

    const [cbTx] = await db
        .select()
        .from(crossBorderTransaction)
        .where(eq(crossBorderTransaction.id, crossBorderTransactionId))
        .limit(1);

    if (!cbTx) {
        await logger.warn('CrossBorder lifecycle hook: CB transaction not found on failure', {
            crossBorderTransactionId,
            fiatPayoutTransactionId: tx.transactionId,
        });
        return;
    }

    const [won] = await db
        .update(crossBorderTransaction)
        .set({ status: 'failed', updatedAt: new Date().toISOString() })
        .where(
            and(
                eq(crossBorderTransaction.id, crossBorderTransactionId),
                ne(crossBorderTransaction.status, 'failed'),
                ne(crossBorderTransaction.status, 'complete')
            )
        )
        .returning({ id: crossBorderTransaction.id });
    if (!won) return;

    try {
        const { recordCrossBorderRefund } = await import('@/app/CrossBorder/refunds');
        await recordCrossBorderRefund(cbTx, 'payout_failed');
    } catch (error) {
        await logger.error('CrossBorder: failed to record refund', {
            crossBorderTransactionId,
            error,
        });
    }

    await WhatsAppBotService.sendWhatsappMessage(
        env.WA_PHONE_NUMBER_ID,
        MessageGenerators.generateTextMessage(
            cbTx.senderPhoneNumber,
            `❌ Your transfer of ${cbTx.recipientCurrency} ${prettifyNumber(cbTx.recipientAmount)} to ${cbTx.recipientName} failed.\n\nPlease contact support using /support for assistance.`
        )
    );
}
