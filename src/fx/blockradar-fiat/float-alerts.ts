import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import redis from '@/cache/redis';
import env from '@/constants/env';
import { logSync } from '@/resources/logger/logtail';
import type { BlockradarFiatCurrency } from './payout';

const FLOAT_LOW_ALERT_COOLDOWN_SECONDS = 30 * 60;
const floatLowAlertKey = () =>
    `blockradar-payout:float-low-alert:${env.NODE_ENV}:${env.WA_PHONE_NUMBER_ID}`;

export const maskPhoneLast4 = (phone: string | null | undefined): string => {
    const digits = (phone ?? '').replace(/\D/g, '');
    if (digits.length <= 4) return '****';
    return `****${digits.slice(-4)}`;
};

export async function alertPayoutFloatLow(currency: BlockradarFiatCurrency, amountUsd: number) {
    const key = floatLowAlertKey();
    try {
        const first =
            (await redis.set(key, '1', 'EX', FLOAT_LOW_ALERT_COOLDOWN_SECONDS, 'NX')) === 'OK';
        if (!first) return;
    } catch (error) {
        logSync('error', 'Blockradar payout float alert lock failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return;
    }
    try {
        await sendTechnicalIssueAlert(
            [
                '*Blockradar payout float low*',
                `A ${currency} bank payout quote for ${amountUsd.toFixed(2)} USDC was refused for insufficient balance.`,
                'Top up USDC on Base in the offramp hot wallet.',
            ].join('\n'),
            env.WA_PHONE_NUMBER_ID
        );
    } catch (error) {
        await redis.del(key).catch(() => undefined);
        logSync('error', 'Blockradar payout float alert failed', {
            error: error instanceof Error ? error.message : String(error),
        });
    }
}

export async function alertFloatTopUpInProgress(params: {
    transactionId: string;
    swapId?: string;
    reference: string;
    amount: string;
    sourceNetwork: string;
    sourceAsset: string;
    phone?: string | null;
    gasMode?: 'gasless' | 'standard';
}) {
    await sendTechnicalIssueAlert(
        [
            '*Blockradar offramp float top-up*',
            'Swap in progress to fill offramp order.',
            `Order: ${params.transactionId}`,
            `Swap: ${params.swapId ?? params.reference}`,
            `Swapped: ${params.amount} ${params.sourceAsset} on ${params.sourceNetwork} → USDC Base`,
            ...(params.gasMode ? [`Gas mode: ${params.gasMode}`] : []),
            `User: ${maskPhoneLast4(params.phone)}`,
        ].join('\n'),
        env.WA_PHONE_NUMBER_ID
    );
}

export async function alertFloatTopUpFailed(params: {
    transactionId: string;
    reference: string;
    reason: string;
    amount: string;
    sourceNetwork: string;
    sourceAsset: string;
    phone?: string | null;
    gasMode?: 'gasless' | 'standard';
    swapId?: string;
    rawStatus?: string;
}) {
    await sendTechnicalIssueAlert(
        [
            '*Blockradar offramp float top-up failed*',
            `Reason: ${params.reason}`,
            ...(params.gasMode ? [`Gas mode: ${params.gasMode}`] : []),
            `Order: ${params.transactionId}`,
            ...(params.swapId ? [`Swap: ${params.swapId}`] : []),
            ...(params.rawStatus ? [`Swap status: ${params.rawStatus}`] : []),
            `Swap reference: ${params.reference}`,
            `Swapped: ${params.amount} ${params.sourceAsset} on ${params.sourceNetwork} → USDC Base`,
            `User: ${maskPhoneLast4(params.phone)}`,
            'No Blockradar payout was created. User refund has been queued.',
        ].join('\n'),
        env.WA_PHONE_NUMBER_ID
    );
}

export async function alertBlockradarCashoutRetry(params: {
    transactionId: string;
    result: 'paid' | 'already_exists' | 'insufficient_float' | 'not_eligible';
    message: string;
    payoutReference?: string;
}) {
    await sendTechnicalIssueAlert(
        [
            '*Blockradar cashout admin retry*',
            `Result: ${params.result}`,
            `Order: ${params.transactionId}`,
            ...(params.payoutReference ? [`Payout reference: ${params.payoutReference}`] : []),
            params.message,
        ].join('\n'),
        env.WA_PHONE_NUMBER_ID
    );
}
