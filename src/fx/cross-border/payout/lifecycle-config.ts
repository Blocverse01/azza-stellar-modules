import { TransactionLifecycleConfig } from '@/fx/fiat-payout/lifecycle/TransactionLifecycleService';
import { Layer } from 'effect';
import { addPartnerRewardJobToQueue } from '@/app/partner/queue-utils';
import { completeCrossBorderPayout, failCrossBorderPayout } from './complete';

const noop = async () => {};

/**
 * Cross-border runtime config. TransactionLifecycleService also derives the same
 * skip-generic + these hooks from metadata.crossBorderTransactionId, so Brails/Payd
 * confirmations on the offramp runtime still complete the order.
 */
export const CrossBorderTransactionLifecycleConfigLive = Layer.succeed(TransactionLifecycleConfig, {
    skipDefaultNotifications: true,
    receiptGenerator: {
        generateOfframpReceipt: async () => new Uint8Array(0),
    },
    cashbackUtils: {
        addCashbackJobToQueue: noop,
        isCashBackEnabledChain: () => false,
        searchSupportedBlockchain: () => undefined,
        assetLookup: () => [],
    },
    partnerRewardUtils: {
        addPartnerRewardJobToQueue,
    },
    onTransactionComplete: completeCrossBorderPayout,
    onTransactionFailed: failCrossBorderPayout,
});

export { completeCrossBorderPayout, failCrossBorderPayout };
