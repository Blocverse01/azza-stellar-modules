import Decimal from 'decimal.js';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { CountryCode } from 'libphonenumber-js/types';
import { Effect } from 'effect';
import redis from '@/cache/redis';
import { db } from '@/db/drizzle';
import { cryptoPayoutV2 } from '@/db/schema/crypto';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { logSync } from '@/resources/logger/logtail';
import { PaymentProcessorId, type PayoutRequest } from '@/fx/fiat-payout/shared/types';
import { isInsufficientPayoutBalanceError } from './errors';
import { alertBlockradarCashoutRetry } from './float-alerts';
import { readBaseOfframpUsdcBalance } from './float-topup';
import {
    BENEFICIARY_LOCKED_QUOTE_KEY,
    BENEFICIARY_PAYMENT_METHOD_DATA_KEY,
    BENEFICIARY_PAYMENT_METHOD_TYPE_KEY,
    blockradarPaymentMethodDataSchema,
    corridorFor,
    isBlockradarPayoutProvider,
    lockedQuoteFromPrepared,
    preparePayout,
    referenceForPayout,
    type BlockradarFiatCurrency,
} from './payout';
import { getBlockradarFiatWithdrawClient } from './BlockradarFiatWithdrawClient';
import { openPaymentMethodData, sealPaymentMethodData } from './sealedDetails';
import {
    getBlockradarCustomerId,
    getOnboardingCase,
} from '@/app/Blockradar/customers/customerStore';
import { KYC_FEATURE, KYC_PROVIDER } from '@/app/Blockradar/customers/kycService';

export const BLOCKRADAR_CASHOUT_RETRY_ACTION = 'blockradar-cashout-retry' as const;
export const BLOCKRADAR_CASHOUT_RETRY_ROUTE = '/blockradar-cashouts/:transactionId/retry' as const;
export const BLOCKRADAR_CASHOUT_RETRY_PUBLIC_PATH =
    '/api/ops/blockradar-cashouts/:transactionId/retry' as const;

export type BlockradarCashoutRetryResult = {
    result: 'paid' | 'already_exists' | 'insufficient_float' | 'not_eligible';
    message: string;
    payoutReference?: string;
};

const LOCK_TTL_SECONDS = 120;
const lockKey = (transactionId: string) => `blockradar-cashout-retry:${transactionId}`;

const normalizeStatus = (status: string): string =>
    status
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');

const BLOCKED_STATUSES = new Set(['complete', 'completed', 'refunded', 'failed_refunded']);

export const isBlockedCashoutRetryStatus = (status: string): boolean => {
    const normalized = normalizeStatus(status);
    return BLOCKED_STATUSES.has(normalized) || normalized.includes('refund');
};

type FloatTopUpMeta = {
    status?: string;
    swapId?: string;
};

type BlockradarFiatMeta = {
    floatTopUp?: FloatTopUpMeta;
    blockradarTransactionId?: string;
    debitAmount?: string;
    rate?: string;
    paymentMethodType?: string;
    executeAttemptedAt?: string;
};

export type CashoutRetryRow = {
    id?: string;
    transactionId: string;
    status: string;
    currentProvider: string | null;
    localCurrencySymbol: string;
    localAmount: number;
    usdAmount: number;
    tokenAmount: number;
    tokenSymbol: string;
    ownerId: string;
    rate: number;
    destination: Record<string, unknown>;
    metadata: Record<string, unknown>;
    providerAttempts: readonly Record<string, unknown>[];
    idempotentKey: string | null;
    fromWalletAddress: string;
    hotWalletAddress: string;
    blockchainNetwork: string;
    tokenAddress: string;
    transactionHash: string;
    isAgentTransaction: boolean;
    routingDecision?: { primaryProviderId?: string } | null;
};

export type CashoutRetryQuote = {
    sessionId: string;
    paymentMethod: string;
    debitAmount?: string;
    rate?: string;
    sessionExpiresAt?: string | null;
    resolvedPaymentMethod?: Record<string, unknown>;
};

export type BlockradarCashoutRetryDeps = {
    acquireLock: (transactionId: string) => Promise<boolean>;
    releaseLock: (transactionId: string) => Promise<void>;
    getTransaction: (transactionId: string) => Promise<CashoutRetryRow | null>;
    refundQueued: (row: CashoutRetryRow) => Promise<boolean>;
    findPayoutByReference: (reference: string) => Promise<{ id: string } | null>;
    readBaseUsdc: () => Promise<string>;
    resolvePaymentMethodData: (row: CashoutRetryRow) => Record<string, unknown> | null;
    getCustomerId: (userId: string) => Promise<string | null>;
    isKycApproved: (userId: string) => Promise<boolean>;
    prepareQuote: (params: {
        customerId: string;
        currency: BlockradarFiatCurrency;
        amount: string;
        paymentMethodData: Record<string, unknown>;
        paymentMethodType?: string;
    }) => Promise<CashoutRetryQuote | { kind: 'insufficient_float' } | { kind: 'not_eligible' }>;
    execute: (
        transactionId: string,
        request: PayoutRequest,
        providerId: PaymentProcessorId
    ) => Promise<{
        status: string;
        providerTransactionId?: string;
        merchantReference?: string;
        error?: { code?: string; message?: string };
    }>;
    recordSubmitted: (params: {
        transactionId: string;
        providerId: PaymentProcessorId;
        providerTransactionId?: string;
        merchantReference?: string;
    }) => Promise<void>;
    sendAlert: (params: {
        transactionId: string;
        result: BlockradarCashoutRetryResult['result'];
        message: string;
        payoutReference?: string;
    }) => Promise<void>;
};

const splitName = (accountName: string): { firstName: string; lastName: string } => {
    const parts = accountName.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return { firstName: '', lastName: '' };
    if (parts.length === 1) return { firstName: parts[0], lastName: '' };
    return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
};

const blockradarFiatMeta = (row: CashoutRetryRow): BlockradarFiatMeta =>
    (row.metadata.blockradarFiat as BlockradarFiatMeta | undefined) ?? {};

const localPayoutId = (row: CashoutRetryRow): string | undefined => {
    const fromMeta = blockradarFiatMeta(row).blockradarTransactionId;
    if (fromMeta) return fromMeta;
    const fromAttempt = row.providerAttempts.find(
        (attempt) =>
            typeof attempt.providerTransactionId === 'string' && attempt.providerTransactionId
    );
    return typeof fromAttempt?.providerTransactionId === 'string'
        ? fromAttempt.providerTransactionId
        : undefined;
};

const debitAmountOf = (row: CashoutRetryRow): string => {
    const stored = blockradarFiatMeta(row).debitAmount;
    if (stored && Number(stored) > 0) return stored;
    return String(row.usdAmount);
};

export const paymentMethodDataFromRow = (row: CashoutRetryRow): Record<string, unknown> | null => {
    const sealed = row.metadata.blockradarPaymentMethodData;
    const opened = openPaymentMethodData(sealed, row.ownerId);
    const parsed = blockradarPaymentMethodDataSchema.safeParse(opened);
    if (parsed.success) return parsed.data;

    const destination = row.destination;
    const currency = (row.localCurrencySymbol ?? '').toUpperCase();
    const accountName = String(destination.accountName ?? '');
    const accountNumber = String(destination.accountNumber ?? '');
    const bankCode = String(destination.networkId ?? '');
    const bankName = String(destination.networkName ?? '');
    if (!accountName || !accountNumber) return null;
    const names = splitName(accountName);
    if (currency === 'GBP') {
        if (!bankCode) return null;
        return {
            AccountHolderName: {
                AccountHolderType: 'Individual',
                Name: { FirstName: names.firstName, LastName: names.lastName },
            },
            BankDetails: {
                AccountNumber: accountNumber,
                SortCode: bankCode,
                ...(bankName ? { BankName: bankName } : {}),
            },
            PaymentPurpose: 'Personal remittance',
        };
    }
    return null;
};

const isBlockradarCashout = (row: CashoutRetryRow): boolean => {
    if (isBlockradarPayoutProvider(row.currentProvider)) return true;
    if (isBlockradarPayoutProvider(row.routingDecision?.primaryProviderId)) return true;
    return row.providerAttempts.some((attempt) =>
        isBlockradarPayoutProvider(String(attempt.providerId ?? ''))
    );
};

const providerIdFor = (row: CashoutRetryRow): PaymentProcessorId | null => {
    if (isBlockradarPayoutProvider(row.currentProvider)) return row.currentProvider;
    return corridorFor(row.localCurrencySymbol)?.providerId ?? null;
};

const requestFromRow = (
    row: CashoutRetryRow,
    paymentMethodData: Record<string, unknown>,
    quote: CashoutRetryQuote,
    paymentMethodType: string
): PayoutRequest => {
    const destination = row.destination;
    const corridor = corridorFor(row.localCurrencySymbol);
    const accountName = String(destination.accountName ?? '');
    const wp = row.metadata.whatsappParams as Record<string, unknown> | undefined;
    return {
        idempotentKey: row.idempotentKey || row.transactionId,
        userId: row.ownerId,
        amount: {
            local: row.localAmount,
            usd: row.usdAmount,
            token: row.tokenAmount,
        },
        beneficiary: {
            type: 'bank',
            accountName,
            accountNumber: String(destination.accountNumber ?? ''),
            bankName: String(destination.networkName ?? ''),
            bankCode: String(destination.networkId ?? ''),
            metadata: {
                [BENEFICIARY_PAYMENT_METHOD_DATA_KEY]: sealPaymentMethodData(
                    paymentMethodData,
                    row.ownerId
                ),
                [BENEFICIARY_PAYMENT_METHOD_TYPE_KEY]: paymentMethodType,
                [BENEFICIARY_LOCKED_QUOTE_KEY]: {
                    sessionId: quote.sessionId,
                    sessionExpiresAt: quote.sessionExpiresAt,
                    paymentMethod: quote.paymentMethod,
                    resolvedPaymentMethod: quote.resolvedPaymentMethod,
                    debitAmount: quote.debitAmount,
                    rate: quote.rate,
                },
            },
        },
        country: {
            code: String(destination.country ?? corridor?.country ?? 'GB') as CountryCode,
            currencyCode: row.localCurrencySymbol,
        },
        currency: {
            local: row.localCurrencySymbol,
            token: row.tokenSymbol,
        },
        sender: {
            name: accountName || 'Azza',
            phone: String(wp?.userPhoneNumber ?? ''),
        },
        fees: {
            transactionFeeUsd: 0,
            platformFeePercentage: 0,
            blockchainNetworkFeeUsd: 0,
            blockchainNetworkFeeNative: 0,
        },
        conversionRate: row.rate,
        userWalletAddress: row.fromWalletAddress,
        hotWalletAddress: row.hotWalletAddress,
        blockchain: {
            chainName: row.blockchainNetwork,
            tokenAddress: row.tokenAddress,
            txHash: row.transactionHash,
        },
        isAgentTransaction: row.isAgentTransaction,
        metadata: row.metadata,
        preferences: {
            urgency: 'standard',
            providerId: providerIdFor(row) ?? PaymentProcessorId.BLOCKRADAR_GBP,
            allowZeroFees: true,
        },
    };
};

const outcome = (
    result: BlockradarCashoutRetryResult,
    transactionId: string,
    sendAlert: BlockradarCashoutRetryDeps['sendAlert']
): Promise<BlockradarCashoutRetryResult> => {
    logSync('info', 'Blockradar cashout admin retry', {
        transactionId,
        result: result.result,
        payoutReference: result.payoutReference,
    });
    return sendAlert({
        transactionId,
        result: result.result,
        message: result.message,
        payoutReference: result.payoutReference,
    })
        .catch((error) => {
            logSync('error', 'Blockradar cashout admin retry alert failed', {
                transactionId,
                error: error instanceof Error ? error.message : String(error),
            });
        })
        .then(() => result);
};

export async function retryBlockradarCashoutWith(
    transactionId: string,
    deps: BlockradarCashoutRetryDeps
): Promise<BlockradarCashoutRetryResult> {
    const finish = (result: BlockradarCashoutRetryResult) =>
        outcome(result, transactionId, deps.sendAlert);
    const locked = await deps.acquireLock(transactionId);
    if (!locked) {
        return finish({
            result: 'not_eligible',
            message: 'A retry is already in progress for this cashout.',
        });
    }
    try {
        const row = await deps.getTransaction(transactionId);
        if (!row) {
            return finish({ result: 'not_eligible', message: 'Payout not found.' });
        }
        if (!isBlockradarCashout(row)) {
            return finish({
                result: 'not_eligible',
                message: 'This payout is not a Blockradar cashout.',
            });
        }
        if (isBlockedCashoutRetryStatus(row.status)) {
            return finish({
                result: 'not_eligible',
                message: `Payout status ${row.status} is not eligible for retry.`,
            });
        }
        if (await deps.refundQueued(row)) {
            return finish({
                result: 'not_eligible',
                message: 'A refund is already queued or completed for this cashout.',
            });
        }
        const floatStatus = blockradarFiatMeta(row).floatTopUp?.status;
        if (floatStatus === 'pending') {
            return finish({
                result: 'not_eligible',
                message: 'Float top-up is still in progress.',
            });
        }
        if (floatStatus === 'failed') {
            return finish({
                result: 'not_eligible',
                message: 'Float top-up failed; this cashout is not eligible for payout retry.',
            });
        }

        const reference = referenceForPayout(row.transactionId);
        const existing = await deps.findPayoutByReference(reference);
        if (existing) {
            const providerId = providerIdFor(row);
            if (providerId && !localPayoutId(row)) {
                try {
                    await deps.recordSubmitted({
                        transactionId: row.transactionId,
                        providerId,
                        providerTransactionId: existing.id,
                        merchantReference: reference,
                    });
                } catch (error) {
                    logSync('error', 'Blockradar cashout retry could not mark existing payout', {
                        transactionId,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            }
            return finish({
                result: 'already_exists',
                message: 'Blockradar already has a payout for this reference.',
                payoutReference: reference,
            });
        }
        if (localPayoutId(row)) {
            return finish({
                result: 'not_eligible',
                message:
                    'A local payout id is recorded but Blockradar has no payout. Verify before retrying.',
            });
        }

        const debit = debitAmountOf(row);
        let baseUsdc: string;
        try {
            baseUsdc = await deps.readBaseUsdc();
        } catch (error) {
            logSync('error', 'Blockradar cashout retry could not read Base USDC', {
                transactionId,
                error: error instanceof Error ? error.message : String(error),
            });
            return finish({
                result: 'not_eligible',
                message: 'Could not read the Base offramp USDC balance.',
            });
        }
        if (new Decimal(baseUsdc).lt(debit)) {
            return finish({
                result: 'insufficient_float',
                message: `Base offramp USDC ${baseUsdc} does not cover payout ${debit}.`,
            });
        }

        const paymentMethodData = deps.resolvePaymentMethodData(row);
        if (!paymentMethodData) {
            return finish({
                result: 'not_eligible',
                message: 'Bank details are not available for retry.',
            });
        }

        const corridor = corridorFor(row.localCurrencySymbol);
        const providerId = providerIdFor(row);
        if (!corridor || !providerId) {
            return finish({
                result: 'not_eligible',
                message: 'Unsupported Blockradar cashout currency.',
            });
        }

        const [customerId, kycApproved] = await Promise.all([
            deps.getCustomerId(row.ownerId),
            deps.isKycApproved(row.ownerId),
        ]);
        if (!customerId || !kycApproved) {
            return finish({
                result: 'not_eligible',
                message: 'The user has no approved Blockradar KYC.',
            });
        }

        const paymentMethodType =
            blockradarFiatMeta(row).paymentMethodType ?? corridor.paymentMethodType;
        const quote = await deps.prepareQuote({
            customerId,
            currency: corridor.currency,
            amount: debit,
            paymentMethodData,
            paymentMethodType,
        });
        if ('kind' in quote) {
            return finish({
                result: quote.kind,
                message:
                    quote.kind === 'insufficient_float'
                        ? 'Blockradar refused the quote for insufficient float.'
                        : 'Could not refresh the Blockradar payout quote.',
            });
        }

        const request = requestFromRow(row, paymentMethodData, quote, paymentMethodType);
        let executed: Awaited<ReturnType<BlockradarCashoutRetryDeps['execute']>>;
        try {
            executed = await deps.execute(row.transactionId, request, providerId);
        } catch (error) {
            const afterError = await deps.findPayoutByReference(reference).catch(() => null);
            if (afterError) {
                await deps.recordSubmitted({
                    transactionId: row.transactionId,
                    providerId,
                    providerTransactionId: afterError.id,
                    merchantReference: reference,
                });
                return finish({
                    result: 'already_exists',
                    message: 'Blockradar already has a payout for this reference.',
                    payoutReference: reference,
                });
            }
            if (isInsufficientPayoutBalanceError(error)) {
                return finish({
                    result: 'insufficient_float',
                    message: 'Blockradar refused the payout for insufficient float.',
                });
            }
            return finish({
                result: 'not_eligible',
                message: error instanceof Error ? error.message : 'Payout execute failed.',
            });
        }

        if (executed.status === 'rejected' || executed.status === 'failed') {
            const code = executed.error?.code ?? '';
            if (/insufficient/i.test(`${code} ${executed.error?.message ?? ''}`)) {
                return finish({
                    result: 'insufficient_float',
                    message: executed.error?.message ?? 'Insufficient float for this payout.',
                });
            }
            return finish({
                result: 'not_eligible',
                message: executed.error?.message ?? 'Blockradar rejected the payout.',
            });
        }

        await deps.recordSubmitted({
            transactionId: row.transactionId,
            providerId,
            providerTransactionId: executed.providerTransactionId,
            merchantReference: executed.merchantReference ?? reference,
        });
        return finish({
            result: 'paid',
            message: 'Blockradar payout submitted.',
            payoutReference: executed.merchantReference ?? reference,
        });
    } finally {
        await deps.releaseLock(transactionId).catch(() => undefined);
    }
}

const redisLock: Pick<BlockradarCashoutRetryDeps, 'acquireLock' | 'releaseLock'> = {
    async acquireLock(transactionId) {
        return (
            (await redis.set(lockKey(transactionId), '1', 'EX', LOCK_TTL_SECONDS, 'NX')) === 'OK'
        );
    },
    async releaseLock(transactionId) {
        await redis.del(lockKey(transactionId));
    },
};

const rowFromDrizzle = (record: typeof fiatPayoutTransactions.$inferSelect): CashoutRetryRow => ({
    id: record.id,
    transactionId: record.transactionId,
    status: record.status,
    currentProvider: record.currentProvider,
    localCurrencySymbol: record.localCurrencySymbol,
    localAmount: record.localAmount,
    usdAmount: record.usdAmount,
    tokenAmount: record.tokenAmount,
    tokenSymbol: record.tokenSymbol,
    ownerId: record.ownerId,
    rate: record.rate,
    destination: (record.destination ?? {}) as Record<string, unknown>,
    metadata: (record.metadata ?? {}) as Record<string, unknown>,
    providerAttempts: (record.providerAttempts ?? []) as Record<string, unknown>[],
    idempotentKey: record.idempotentKey,
    fromWalletAddress: record.fromWalletAddress,
    hotWalletAddress: record.hotWalletAddress,
    blockchainNetwork: record.blockchainNetwork,
    tokenAddress: record.tokenAddress,
    transactionHash: record.transactionHash,
    isAgentTransaction: record.isAgentTransaction ?? false,
    routingDecision: record.routingDecision as { primaryProviderId?: string } | null,
});

async function productionExecute(
    transactionId: string,
    request: PayoutRequest,
    providerId: PaymentProcessorId
) {
    const { ProviderExecutionService } =
        await import('@/fx/fiat-payout/provider-execution/ProviderExecutionService');
    const { ProviderExecutionServiceLayer } =
        await import('@/fx/fiat-payout/provider-execution/integration');
    const { ManagedRuntime } = await import('effect');
    const runtime = ManagedRuntime.make(ProviderExecutionServiceLayer);
    try {
        return await runtime.runPromise(
            Effect.gen(function* () {
                const execution = yield* ProviderExecutionService;
                return yield* execution.executeRequest(transactionId, request, providerId);
            })
        );
    } finally {
        await runtime.dispose();
    }
}

async function productionRecordSubmitted(params: {
    transactionId: string;
    providerId: PaymentProcessorId;
    providerTransactionId?: string;
    merchantReference?: string;
}) {
    const { offrampPayoutTransactionManagerRuntime } = await import('@/fx/fiat-payout/integration');
    const { FiatPayoutTransactionStorageService } =
        await import('@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService');
    const now = new Date();
    await offrampPayoutTransactionManagerRuntime.runPromise(
        Effect.gen(function* () {
            const storage = yield* FiatPayoutTransactionStorageService;
            yield* storage.addProviderAttempt(params.transactionId, {
                providerId: params.providerId,
                merchantReference: params.merchantReference,
                providerTransactionId: params.providerTransactionId,
                attemptedAt: now,
                submittedAt: now,
                status: 'processing',
                confirmationMethod: 'webhook',
                responseTimeMs: 0,
            });
            yield* storage.updateTransaction(params.transactionId, {
                status: 'processing',
                currentProvider: params.providerId,
            });
        })
    );
}

const productionDeps = (): BlockradarCashoutRetryDeps => {
    const client = getBlockradarFiatWithdrawClient();
    return {
        ...redisLock,
        async getTransaction(transactionId) {
            const [record] = await db
                .select()
                .from(fiatPayoutTransactions)
                .where(
                    or(
                        eq(fiatPayoutTransactions.id, transactionId),
                        eq(fiatPayoutTransactions.transactionId, transactionId)
                    )
                )
                .limit(1);
            return record ? rowFromDrizzle(record) : null;
        },
        async refundQueued(row) {
            if (row.metadata.blockradarRefundQueued === true) return true;
            const triggers = [
                row.idempotentKey?.trim(),
                row.transactionHash?.trim(),
                row.transactionId?.trim(),
            ].filter((value): value is string => Boolean(value));
            if (triggers.length === 0) return false;
            const [refund] = await db
                .select({ id: cryptoPayoutV2.id })
                .from(cryptoPayoutV2)
                .where(inArray(cryptoPayoutV2.triggerTransactionId, triggers))
                .limit(1);
            if (refund) return true;
            const idempotentKey = row.idempotentKey?.trim();
            if (!idempotentKey) return false;
            const [sibling] = await db
                .select({ id: fiatPayoutTransactions.id })
                .from(fiatPayoutTransactions)
                .where(
                    and(
                        eq(fiatPayoutTransactions.idempotentKey, idempotentKey),
                        eq(fiatPayoutTransactions.status, 'complete'),
                        sql`${fiatPayoutTransactions.transactionId} <> ${row.transactionId}`
                    )
                )
                .limit(1);
            return Boolean(sibling);
        },
        findPayoutByReference: (reference) => client.findTransactionByReference(reference),
        readBaseUsdc: readBaseOfframpUsdcBalance,
        resolvePaymentMethodData: paymentMethodDataFromRow,
        getCustomerId: getBlockradarCustomerId,
        isKycApproved: async (userId) =>
            (await getOnboardingCase(userId, KYC_PROVIDER, KYC_FEATURE))?.status === 'approved',
        async prepareQuote(params) {
            try {
                const prepared = await preparePayout(client, {
                    customerId: params.customerId,
                    currency: params.currency,
                    amount: params.amount,
                    amountSide: 'source',
                    paymentMethodData: params.paymentMethodData,
                    paymentMethodType: params.paymentMethodType,
                });
                if (prepared.kind !== 'ready') return { kind: 'not_eligible' };
                return lockedQuoteFromPrepared(prepared);
            } catch (error) {
                if (isInsufficientPayoutBalanceError(error)) return { kind: 'insufficient_float' };
                logSync('error', 'Blockradar cashout retry quote failed', {
                    error: error instanceof Error ? error.message : String(error),
                });
                return { kind: 'not_eligible' };
            }
        },
        execute: productionExecute,
        recordSubmitted: productionRecordSubmitted,
        sendAlert: alertBlockradarCashoutRetry,
    };
};

export async function retryBlockradarCashout(
    transactionId: string
): Promise<BlockradarCashoutRetryResult> {
    return retryBlockradarCashoutWith(transactionId, productionDeps());
}
