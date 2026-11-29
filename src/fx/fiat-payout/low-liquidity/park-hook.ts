import type { RejectedProviderLike } from './park';
import type { QueueSnapshot } from './LowLiquidityRetryService';
import type { PayoutRequest } from '@/fx/fiat-payout/shared/types';

function snapshotFromPayoutRequest(request: PayoutRequest): QueueSnapshot | undefined {
    const wp = request.metadata?.whatsappParams as
        | { userPhoneNumber: string; businessPhoneNumberId: string }
        | undefined;
    if (!wp?.userPhoneNumber || !wp?.businessPhoneNumberId || !request.blockchain?.txHash) {
        return undefined;
    }
    return {
        txHash: request.blockchain.txHash,
        beneficiary: request.beneficiary,
        country: {
            code: request.country.code,
            currencyCode: request.country.currencyCode,
        },
        localAmount: request.amount.local,
        chainName: request.blockchain.chainName,
        tokenName: request.currency.token ?? '',
        userWalletAddress: request.userWalletAddress ?? '',
        hotWalletAddress: request.hotWalletAddress ?? '',
        usdAmount: request.amount.usd,
        tokenAddress: request.blockchain.tokenAddress ?? '',
        userId: request.userId,
        platformFeePercentage: request.fees.platformFeePercentage,
        conversionRate: request.conversionRate,
        transactionFeeUsd: request.fees.transactionFeeUsd,
        tokenAmountDebited: request.amount.token ?? 0,
        isAgentTransaction: request.isAgentTransaction,
        whatsappParams: wp,
        ngnVasSettlementId: request.metadata?.ngnVasSettlementId ?? undefined,
        transactionType: request.metadata?.transactionType ?? undefined,
        allowZeroFees: request.preferences?.allowZeroFees ?? false,
    };
}

export async function tryMarkParkedLowLiquidity(args: {
    transactionId: string;
    rejectedProviders: readonly RejectedProviderLike[] | undefined;
    executionLiquidityFailures?: readonly RejectedProviderLike[];
    currency: string;
    amount: number;
    selectedProviderId: string;
    payoutRequest?: PayoutRequest;
}): Promise<void> {
    if (process.env.JEST_WORKER_ID) return;
    try {
        const { lowLiquidityRetryService } = await import('./integration');
        await lowLiquidityRetryService.markParkedIfLowLiquidity({
            transactionId: args.transactionId,
            rejectedProviders: args.rejectedProviders,
            executionLiquidityFailures: args.executionLiquidityFailures,
            currency: args.currency,
            amount: args.amount,
            selectedProviderId: args.selectedProviderId,
            queueSnapshot: args.payoutRequest
                ? snapshotFromPayoutRequest(args.payoutRequest)
                : undefined,
        });
    } catch (error) {
        console.error('Low-liquidity park tagging failed', error);
    }
}

export async function tryNotifyCompletedIfRetried(args: {
    transactionId: string;
    providerId: string;
}): Promise<void> {
    if (process.env.JEST_WORKER_ID) return;
    try {
        const { lowLiquidityRetryService } = await import('./integration');
        await lowLiquidityRetryService.notifyCompletedIfRetried(args);
    } catch (error) {
        console.error('Low-liquidity completion alert failed', error);
    }
}

export async function tryReleaseRetryLock(args: {
    transactionId: string;
    providerId?: string;
}): Promise<void> {
    if (process.env.JEST_WORKER_ID) return;
    try {
        const { lowLiquidityRetryService } = await import('./integration');
        await lowLiquidityRetryService.releaseRetryLockIfHeld(args);
    } catch (error) {
        console.error('Retry lock release failed', error);
    }
}
