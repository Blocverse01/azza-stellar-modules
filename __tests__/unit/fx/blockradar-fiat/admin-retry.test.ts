jest.mock('@/cache/redis', () => ({
    __esModule: true,
    default: { set: jest.fn(), del: jest.fn() },
}));
jest.mock('@/db/drizzle', () => ({ db: {} }));
jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        WA_PHONE_NUMBER_ID: 'wa-phone',
        BLOCKRADAR_PAYOUT_DETAILS_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        TX_DOCTOR_ADMIN_TOKEN: 'ops-token',
    },
}));
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: jest.fn(),
}));
jest.mock('@/fx/blockradar-fiat/float-alerts', () => ({
    alertBlockradarCashoutRetry: jest.fn(async () => undefined),
}));
jest.mock('@/fx/blockradar-fiat/float-topup', () => ({
    readBaseOfframpUsdcBalance: jest.fn(async () => '1000'),
}));
jest.mock('@/fx/blockradar-fiat/BlockradarFiatWithdrawClient', () => ({
    getBlockradarFiatWithdrawClient: jest.fn(),
}));
jest.mock('@/app/Blockradar/customers/customerStore', () => ({
    getBlockradarCustomerId: jest.fn(),
    getOnboardingCase: jest.fn(),
}));
jest.mock('@/app/Blockradar/customers/kycService', () => ({
    KYC_PROVIDER: 'noah',
    KYC_FEATURE: 'offramp',
}));
jest.mock('@/fx/fiat-payout/provider-execution/ProviderExecutionService', () => ({
    ProviderExecutionService: {},
}));
jest.mock('@/fx/fiat-payout/provider-execution/integration', () => ({
    ProviderExecutionServiceLayer: {},
}));
jest.mock('@/fx/fiat-payout/integration', () => ({
    offrampPayoutTransactionManagerRuntime: { runPromise: jest.fn() },
}));
jest.mock('@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService', () => ({
    FiatPayoutTransactionStorageService: {},
}));

import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import {
    paymentMethodDataFromRow,
    retryBlockradarCashoutWith,
    type BlockradarCashoutRetryDeps,
    type CashoutRetryRow,
} from '@/fx/blockradar-fiat/admin-retry';

const TX_ID = 'azza-p-v3-00000000-0000-4000-8000-000000000003';
const REFERENCE = `azza-brf-${TX_ID}`;

const gbpPaymentMethod = {
    AccountHolderName: {
        AccountHolderType: 'Individual',
        Name: { FirstName: 'Ada', LastName: 'Obi' },
    },
    BankDetails: { AccountNumber: '12345678', SortCode: '123456', BankName: 'Example Bank' },
    PaymentPurpose: 'Personal remittance',
};

const row = (overrides: Partial<CashoutRetryRow> = {}): CashoutRetryRow => ({
    transactionId: TX_ID,
    status: 'pending',
    currentProvider: PaymentProcessorId.BLOCKRADAR_GBP,
    localCurrencySymbol: 'GBP',
    localAmount: 300,
    usdAmount: 399.75,
    tokenAmount: 399.75,
    tokenSymbol: 'USDC',
    ownerId: 'user-1',
    rate: 0.75,
    destination: {
        accountName: 'Ada Obi',
        accountNumber: '12345678',
        networkName: 'Example Bank',
        networkId: '123456',
        country: 'GB',
        accountType: 'bank',
    },
    metadata: {
        blockradarFiat: {
            debitAmount: '399.75',
            floatTopUp: { status: 'confirmed', swapId: 'swap-1' },
        },
        whatsappParams: { userPhoneNumber: '15555550001' },
    },
    providerAttempts: [],
    idempotentKey: 'idem-1',
    fromWalletAddress: 'GSOURCE',
    hotWalletAddress: '0xhot',
    blockchainNetwork: 'Stellar',
    tokenAddress: 'usdc',
    transactionHash: '0xabc',
    isAgentTransaction: false,
    routingDecision: { primaryProviderId: PaymentProcessorId.BLOCKRADAR_GBP },
    ...overrides,
});

const quote = {
    sessionId: 'session-1',
    paymentMethod: 'method-local',
    debitAmount: '399.75',
    rate: '0.75',
};

function deps(overrides: Partial<BlockradarCashoutRetryDeps> = {}): BlockradarCashoutRetryDeps {
    return {
        acquireLock: jest.fn(async () => true),
        releaseLock: jest.fn(async () => undefined),
        getTransaction: jest.fn(async () => row()),
        refundQueued: jest.fn(async () => false),
        findPayoutByReference: jest.fn(async () => null),
        readBaseUsdc: jest.fn(async () => '1000'),
        resolvePaymentMethodData: jest.fn(() => gbpPaymentMethod),
        getCustomerId: jest.fn(async () => 'cust-1'),
        isKycApproved: jest.fn(async () => true),
        prepareQuote: jest.fn(async () => quote),
        execute: jest.fn(async () => ({
            status: 'submitted',
            providerTransactionId: 'br-payout-1',
            merchantReference: REFERENCE,
        })),
        recordSubmitted: jest.fn(async () => undefined),
        sendAlert: jest.fn(async () => undefined),
        ...overrides,
    };
}

describe('paymentMethodDataFromRow', () => {
    it('rebuilds GBP bank details from the stored destination', () => {
        expect(paymentMethodDataFromRow(row({ metadata: {} }))).toEqual(gbpPaymentMethod);
    });
});

describe('retryBlockradarCashoutWith', () => {
    let lockHeld = false;

    beforeEach(() => {
        lockHeld = false;
    });

    it('submits the payout once with the same idempotent reference', async () => {
        const injected = deps();
        const result = await retryBlockradarCashoutWith(TX_ID, injected);

        expect(result).toEqual({
            result: 'paid',
            message: 'Blockradar payout submitted.',
            payoutReference: REFERENCE,
        });
        expect(injected.execute).toHaveBeenCalledWith(
            TX_ID,
            expect.objectContaining({
                beneficiary: expect.objectContaining({
                    metadata: expect.objectContaining({
                        blockradarLockedQuote: expect.objectContaining({ sessionId: 'session-1' }),
                    }),
                }),
            }),
            PaymentProcessorId.BLOCKRADAR_GBP
        );
        expect(injected.recordSubmitted).toHaveBeenCalledWith(
            expect.objectContaining({
                transactionId: TX_ID,
                providerTransactionId: 'br-payout-1',
            })
        );
        expect(injected.sendAlert).toHaveBeenCalledWith(
            expect.objectContaining({ result: 'paid', payoutReference: REFERENCE })
        );
        expect(injected.releaseLock).toHaveBeenCalledWith(TX_ID);
    });

    it('does not start a second swap when float top-up is already confirmed', async () => {
        const injected = deps();
        await retryBlockradarCashoutWith(TX_ID, injected);
        expect(injected.execute).toHaveBeenCalledTimes(1);
        expect(injected.readBaseUsdc).toHaveBeenCalled();
    });

    it('returns already_exists when Blockradar already has the payout', async () => {
        const injected = deps({
            findPayoutByReference: jest.fn(async () => ({ id: 'br-existing' })),
        });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('already_exists');
        expect(result.payoutReference).toBe(REFERENCE);
        expect(injected.execute).not.toHaveBeenCalled();
        expect(injected.recordSubmitted).toHaveBeenCalledWith(
            expect.objectContaining({
                transactionId: TX_ID,
                providerTransactionId: 'br-existing',
            })
        );
    });

    it('returns insufficient_float when Base USDC does not cover the payout', async () => {
        const injected = deps({ readBaseUsdc: jest.fn(async () => '10') });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('insufficient_float');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when the payout is not a Blockradar cashout', async () => {
        const injected = deps({
            getTransaction: jest.fn(async () =>
                row({
                    currentProvider: PaymentProcessorId.NUVION_GBP,
                    routingDecision: { primaryProviderId: PaymentProcessorId.NUVION_GBP },
                    providerAttempts: [],
                })
            ),
        });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when the cashout is already complete', async () => {
        const injected = deps({
            getTransaction: jest.fn(async () => row({ status: 'complete' })),
        });
        expect((await retryBlockradarCashoutWith(TX_ID, injected)).result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when a refund is already queued', async () => {
        const injected = deps({ refundQueued: jest.fn(async () => true) });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('not_eligible');
        expect(result.message).toMatch(/queued or completed/i);
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when the cashout is already refunded', async () => {
        const injected = deps({
            getTransaction: jest.fn(async () => row({ status: 'failed_refunded' })),
        });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
        expect(injected.refundQueued).not.toHaveBeenCalled();
    });

    it('returns not_eligible when float top-up is still pending', async () => {
        const injected = deps({
            getTransaction: jest.fn(async () =>
                row({
                    metadata: {
                        blockradarFiat: {
                            floatTopUp: { status: 'pending' },
                            debitAmount: '399.75',
                        },
                    },
                })
            ),
        });
        expect((await retryBlockradarCashoutWith(TX_ID, injected)).result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when a local payout id exists without a Blockradar payout', async () => {
        const injected = deps({
            getTransaction: jest.fn(async () =>
                row({
                    metadata: {
                        blockradarFiat: {
                            debitAmount: '399.75',
                            floatTopUp: { status: 'confirmed' },
                            blockradarTransactionId: 'local-only',
                        },
                    },
                })
            ),
        });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when bank details cannot be rebuilt', async () => {
        const injected = deps({
            resolvePaymentMethodData: jest.fn(() => null),
        });
        expect((await retryBlockradarCashoutWith(TX_ID, injected)).result).toBe('not_eligible');
        expect(injected.execute).not.toHaveBeenCalled();
    });

    it('returns not_eligible when a retry lock is already held', async () => {
        const injected = deps({ acquireLock: jest.fn(async () => false) });
        const result = await retryBlockradarCashoutWith(TX_ID, injected);
        expect(result.result).toBe('not_eligible');
        expect(result.message).toMatch(/already in progress/i);
        expect(injected.execute).not.toHaveBeenCalled();
        expect(injected.releaseLock).not.toHaveBeenCalled();
    });

    it('serializes double-clicks so only one execute runs', async () => {
        const injected = deps({
            acquireLock: jest.fn(async () => {
                if (lockHeld) return false;
                lockHeld = true;
                return true;
            }),
            releaseLock: jest.fn(async () => {
                lockHeld = false;
            }),
            execute: jest.fn(async () => {
                await Promise.resolve();
                return {
                    status: 'submitted',
                    providerTransactionId: 'br-payout-1',
                    merchantReference: REFERENCE,
                };
            }),
        });
        const [first, second] = await Promise.all([
            retryBlockradarCashoutWith(TX_ID, injected),
            retryBlockradarCashoutWith(TX_ID, injected),
        ]);
        const results = [first.result, second.result].sort();
        expect(results).toEqual(['not_eligible', 'paid']);
        expect(injected.execute).toHaveBeenCalledTimes(1);
    });
});
