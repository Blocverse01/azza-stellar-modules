const selectLimit = jest.fn();
const updateReturning = jest.fn();
const sendMedia = jest.fn();
const sendText = jest.fn();
const uploadImage = jest.fn();
const generateReceipt = jest.fn();
const assignEarn = jest.fn();
const emitActivity = jest.fn();

jest.mock('@/db/drizzle', () => {
    const chain: Record<string, unknown> = {};
    chain.select = jest.fn(() => chain);
    chain.from = jest.fn(() => chain);
    chain.where = jest.fn(() => chain);
    chain.limit = (...args: unknown[]) => selectLimit(...args);
    chain.update = jest.fn(() => chain);
    chain.set = jest.fn(() => chain);
    chain.returning = (...args: unknown[]) => updateReturning(...args);
    return { db: chain };
});
jest.mock('@/app/receipts/generators', () => ({
    generateCrossBorderReceipt: (...args: unknown[]) => generateReceipt(...args),
}));
jest.mock('@/app/WhatsAppBot/WhatsAppBotService', () => ({
    __esModule: true,
    default: {
        uploadImageToWhatsapp: (...args: unknown[]) => uploadImage(...args),
        sendMediaMessage: (...args: unknown[]) => sendMedia(...args),
        sendWhatsappMessage: (...args: unknown[]) => sendText(...args),
    },
}));
jest.mock('@/app/WhatsAppBot/MessageGenerators', () => ({
    __esModule: true,
    default: {
        generateTextMessage: (phone: string, text: string) => ({ phone, text }),
    },
}));
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/background-processing/queues', () => ({
    queues: { incentivesActivityEvents: { add: (...args: unknown[]) => emitActivity(...args) } },
}));
jest.mock('@/app/User/P2pAgent/queue-utils', () => ({
    calculateAgentRewardSplit: jest.fn(),
}));
jest.mock('@/app/partner/queue-utils', () => ({
    addPartnerRewardJobToQueue: jest.fn(),
}));
jest.mock('@/app/referral-scheme/incentives-referral-conversion', () => ({
    emitReferralConversionCandidate: jest.fn(),
}));
jest.mock('@/resources/utils/feature-instrumentation', () => ({
    emitFeatureUsed: jest.fn(),
}));
jest.mock('@/fx/megapot-ww', () => ({
    tryAssignEarnTicketAfterReceipt: (...args: unknown[]) => assignEarn(...args),
    wwEarnTxId: () => 'ww-cb',
}));
jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { WA_PHONE_NUMBER_ID: 'wa-1' },
}));
jest.mock('@/resources/utils/currency', () => ({
    prettifyNumber: (n: number) => String(n),
}));
jest.mock('@/app/support/whatsapp', () => ({ sendTechnicalIssueAlert: jest.fn() }));
jest.mock('@/app/CrossBorder/margin', () => ({
    computeCrossBorderMargin: jest.fn(() => null),
    latestProviderSettlement: jest.fn(() => null),
}));
jest.mock('@/app/CrossBorder/refunds', () => ({
    recordCrossBorderRefund: jest.fn(async () => undefined),
}));

import {
    completeCrossBorderPayout,
    failCrossBorderPayout,
} from '@/fx/cross-border/payout/complete';
import type { FiatPayoutTransaction } from '@/fx/fiat-payout/storage/types';

const cbTx = {
    id: 'cb-1',
    senderPhoneNumber: '234801',
    recipientCurrency: 'KES',
    recipientAmount: 1000,
    recipientName: 'Ada',
    recipientNetworkName: 'M-Pesa',
    recipientPhoneNumber: '254700',
    recipientBankAccountNumber: null,
};

const payout = {
    transactionId: 'azza-p-v3-1',
    ownerId: 'user-1',
    usdAmount: 10,
    isAgentTransaction: false,
    financials: { platformRevenue: { platformFeeUsd: 0.1 } },
    metadata: { crossBorderTransactionId: 'cb-1' },
} as unknown as FiatPayoutTransaction;

describe('completeCrossBorderPayout', () => {
    beforeEach(() => {
        selectLimit.mockReset();
        updateReturning.mockReset();
        sendMedia.mockReset();
        sendText.mockReset();
        uploadImage.mockReset();
        generateReceipt.mockReset();
        assignEarn.mockReset();
        emitActivity.mockReset();
        generateReceipt.mockResolvedValue(Buffer.from('png'));
        uploadImage.mockResolvedValue({ id: 'media-1' });
        sendMedia.mockResolvedValue(undefined);
        assignEarn.mockResolvedValue(undefined);
        emitActivity.mockResolvedValue(undefined);
    });

    it('marks the CB tx complete and notifies the sender once', async () => {
        selectLimit.mockResolvedValue([cbTx]);
        updateReturning.mockResolvedValueOnce([{ id: 'cb-1' }]).mockResolvedValueOnce([]);

        await completeCrossBorderPayout(payout);
        await completeCrossBorderPayout(payout);

        expect(updateReturning).toHaveBeenCalledTimes(2);
        expect(sendMedia).toHaveBeenCalledTimes(1);
        expect(sendMedia.mock.calls[0][0]).toMatchObject({
            userPhoneNumber: '234801',
            businessPhoneNumberId: 'wa-1',
        });
        expect(sendText).not.toHaveBeenCalled();
    });

    it('does not notify when the CB tx is already complete', async () => {
        selectLimit.mockResolvedValue([cbTx]);
        updateReturning.mockResolvedValue([]);

        await completeCrossBorderPayout(payout);

        expect(sendMedia).not.toHaveBeenCalled();
        expect(sendText).not.toHaveBeenCalled();
        expect(generateReceipt).not.toHaveBeenCalled();
    });
});

describe('failCrossBorderPayout', () => {
    beforeEach(() => {
        selectLimit.mockReset();
        updateReturning.mockReset();
        sendMedia.mockReset();
        sendText.mockReset();
    });

    it('sends the cross-border failure message once', async () => {
        selectLimit.mockResolvedValue([cbTx]);
        updateReturning.mockResolvedValueOnce([{ id: 'cb-1' }]).mockResolvedValueOnce([]);

        await failCrossBorderPayout(payout);
        await failCrossBorderPayout(payout);

        expect(updateReturning).toHaveBeenCalledTimes(2);
        expect(sendText).toHaveBeenCalledTimes(1);
        expect(sendText.mock.calls[0][1]).toEqual(
            expect.objectContaining({
                text: expect.stringContaining('failed'),
            })
        );
        expect(sendMedia).not.toHaveBeenCalled();
    });
});
