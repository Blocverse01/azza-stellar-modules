import { Effect } from 'effect';
import {
    PaymentProcessorId,
    PayoutRequest,
    ProviderExecutionResult,
} from '@/fx/fiat-payout/shared/types';
import { ProviderRegistryService } from '@/fx/fiat-payout/provider-registry/ProviderRegistryService';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import {
    BlockradarFiatApiError,
    isCustomerEligibilityError,
    isFiatSessionError,
    isInsufficientPayoutBalanceError,
} from '@/fx/blockradar-fiat/errors';
import { alertPayoutFloatLow } from '@/fx/blockradar-fiat/float-alerts';
import {
    canExecutePayout,
    canRefundAfterFloatTopUp,
    ensureOfframpFloatForPayout,
    FLOAT_TOPUP_FAILURE_CODE,
    floatTopUpExecutorTimeoutMs,
    parseSourceNetwork,
    type FloatTopUpMetadata,
} from '@/fx/blockradar-fiat/float-topup';
import {
    BENEFICIARY_LOCKED_QUOTE_KEY,
    BENEFICIARY_PAYMENT_METHOD_DATA_KEY,
    BENEFICIARY_PAYMENT_METHOD_TYPE_KEY,
    BlockradarFiatDeps,
    blockradarPaymentMethodDataSchema,
    corridorFor,
    lockedQuoteFromPrepared,
    lockedQuoteSchema,
    PAYOUT_ASSET_SYMBOL,
    mapBlockradarFiatStatus,
    preparePayout,
    referenceForPayout,
    withBareAddressState,
    type BlockradarFiatCurrency,
    type LockedBlockradarQuote,
} from '@/fx/blockradar-fiat/payout';
import {
    checkOfframpGasBeforeExecute,
    GAS_UNAVAILABLE_USER_MESSAGE,
} from '@/fx/blockradar-fiat/offramp-gas';
import { openPaymentMethodData } from '@/fx/blockradar-fiat/sealedDetails';
import type { FiatTransaction } from '@/fx/blockradar-fiat/schema';
import { IProviderExecutor } from '../types';
import {
    ProviderApiError,
    ProviderExecutionError,
    ProviderTimeoutError,
    ProviderValidationError,
} from '../errors';

const EXECUTE_TIMEOUT_MS = 30_000;

export type BlockradarFiatMetadata = {
    reference: string;
    executeAttemptedAt?: string;
    paymentMethodType: string;
    debitAmount: string;
    rate: string;
    blockradarTransactionId?: string;
    floatTopUp?: FloatTopUpMetadata;
};

const rejected = (
    providerId: PaymentProcessorId,
    code: string,
    message: string
): ProviderExecutionResult => ({
    status: 'rejected',
    providerId,
    responseTimeMs: 0,
    expectedConfirmationMethod: 'manual',
    error: { code, message, retryable: false },
});

const submitted = (
    providerId: PaymentProcessorId,
    reference: string,
    transaction: Pick<FiatTransaction, 'id'>,
    estimatedProcessingTimeMs: number,
    settlement?: { debitAmount: string; rate: string }
): ProviderExecutionResult => ({
    status: 'submitted',
    providerId,
    merchantReference: reference,
    providerTransactionId: transaction.id,
    responseTimeMs: 0,
    expectedConfirmationMethod: 'webhook',
    estimatedProcessingTimeMs,
    ...(settlement && {
        providerSettlement: {
            debitSource: 'blockradar_base_offramp_hot_wallet',
            debitedAmount: Number(settlement.debitAmount),
            debitedCurrency: PAYOUT_ASSET_SYMBOL,
            rate: Number(settlement.rate),
            providerTransactionId: transaction.id,
        },
    }),
});

const readPaymentMethodData = (request: PayoutRequest) => {
    let opened: unknown;
    try {
        opened = openPaymentMethodData(
            request.beneficiary.metadata?.[BENEFICIARY_PAYMENT_METHOD_DATA_KEY],
            request.userId
        );
    } catch {
        opened = undefined;
    }
    return blockradarPaymentMethodDataSchema.safeParse(opened);
};

const readLockedQuote = (request: PayoutRequest) =>
    lockedQuoteSchema.safeParse(request.beneficiary.metadata?.[BENEFICIARY_LOCKED_QUOTE_KEY]);

// Only errors that prove Blockradar never created the payout may fail it; everything else is verified.
const executeNotCreated = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError &&
    (error.outcome === 'not_sent' ||
        isFiatSessionError(error) ||
        isInsufficientPayoutBalanceError(error));

const errorSummary = (error: unknown) =>
    error instanceof BlockradarFiatApiError
        ? `HTTP ${error.statusCode}${error.code ? `, ${error.code}` : ''}${error.requestId ? `, request ${error.requestId}` : ''}`
        : error instanceof Error
          ? error.name
          : 'unknown error';

const unknownOutcome = (providerId: PaymentProcessorId, reference: string, error: unknown) =>
    new ProviderTimeoutError({
        message: `Blockradar payout outcome unknown for ${reference} (${errorSummary(error)})`,
        providerId,
        timeoutMs: EXECUTE_TIMEOUT_MS,
        operation: 'response',
    });

// Everything before execute is side-effect free, so its errors can fail the payout and refund the user.
const beforeExecuteError =
    (providerId: PaymentProcessorId, operation: string) => (error: unknown) =>
        error instanceof BlockradarFiatApiError
            ? new ProviderApiError({
                  // Blockradar's message can echo submitted bank details, so only status, code and request id are kept.
                  message: `Blockradar ${operation} failed (HTTP ${error.statusCode}${error.code ? `, ${error.code}` : ''}${error.requestId ? `, request ${error.requestId}` : ''})`,
                  providerId,
                  httpStatus: error.statusCode,
                  apiErrorCode: error.code ?? `BLOCKRADAR_${operation.toUpperCase()}_FAILED`,
                  isRetryable: false,
                  operation,
                  context: { requestId: error.requestId },
              })
            : new ProviderExecutionError({
                  message: `Blockradar ${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
                  providerId,
                  code: `BLOCKRADAR_${operation.toUpperCase()}_FAILED`,
                  operation,
                  isRetryable: false,
              });

export class BlockradarFiatExecutor extends Effect.Service<BlockradarFiatExecutor>()(
    'fx/BlockradarFiatExecutor',
    {
        effect: Effect.gen(function* () {
            const { client, getCustomerId, isKycApproved } = yield* BlockradarFiatDeps;
            const providerRegistry = yield* ProviderRegistryService;
            const storage = yield* FiatPayoutTransactionStorageService;

            const validate: IProviderExecutor['validate'] = (request) =>
                Effect.gen(function* () {
                    const corridor = corridorFor(request.currency.local);
                    const providerId = corridor?.providerId ?? PaymentProcessorId.BLOCKRADAR_USD;
                    const errors: string[] = [];

                    if (!corridor) errors.push(`Unsupported currency: ${request.currency.local}`);
                    if (request.beneficiary.type !== 'bank')
                        errors.push('Only bank payouts are supported');
                    const paymentMethodData = readPaymentMethodData(request);
                    if (!paymentMethodData.success) errors.push('Bank details are incomplete');

                    const config = corridor
                        ? yield* providerRegistry.getProvider(corridor.providerId)
                        : undefined;
                    if (config && request.amount.local > config.limits.maxAmount) {
                        errors.push(`Amount exceeds the ${config.limits.maxAmount} limit`);
                    }
                    if (config && request.amount.local < (config.limits.minAmount ?? 0)) {
                        errors.push(`Minimum amount is ${config.limits.minAmount}`);
                    }

                    if (errors.length > 0) {
                        return yield* Effect.fail(
                            new ProviderValidationError({
                                message: `Blockradar payout validation failed: ${errors.join(', ')}`,
                                providerId,
                                validationErrors: errors,
                                requestContext: {
                                    country: request.country,
                                    currency: request.currency,
                                    amount: request.amount,
                                },
                            })
                        );
                    }
                    return true;
                });

            const execute: IProviderExecutor['execute'] = (transactionId, request: PayoutRequest) =>
                Effect.gen(function* ExecuteBlockradarFiatPayout() {
                    const corridor = corridorFor(request.currency.local);
                    if (!corridor) {
                        return rejected(
                            PaymentProcessorId.BLOCKRADAR_USD,
                            'BLOCKRADAR_UNSUPPORTED_CURRENCY',
                            `Blockradar does not pay out ${request.currency.local}`
                        );
                    }
                    const { providerId } = corridor;
                    const storedType =
                        request.beneficiary.metadata?.[BENEFICIARY_PAYMENT_METHOD_TYPE_KEY];
                    const paymentMethodType =
                        typeof storedType === 'string' && storedType
                            ? storedType
                            : corridor.paymentMethodType;
                    const reference = referenceForPayout(transactionId);
                    const config = yield* providerRegistry.getProvider(providerId);
                    const etaMs = (config?.sla.estimatedProcessingTime ?? 86_400) * 1000;

                    const transaction = yield* storage
                        .getTransactionById(transactionId)
                        .pipe(Effect.mapError(beforeExecuteError(providerId, 'load_transaction')));
                    const earlierAttempt = !!(
                        transaction?.metadata?.blockradarFiat as BlockradarFiatMetadata | undefined
                    )?.executeAttemptedAt;

                    // A crash, lost response or re-run after verification must find the earlier payout, never send a second one.
                    const lookup = yield* Effect.either(
                        Effect.tryPromise({
                            try: () => client.findTransactionByReference(reference),
                            catch: (error) => error,
                        })
                    );
                    if (lookup._tag === 'Left') {
                        // After an earlier execute, "can't check" is not "not paid": failing here could refund a paid payout.
                        return yield* Effect.fail(
                            earlierAttempt
                                ? unknownOutcome(providerId, reference, lookup.left)
                                : beforeExecuteError(providerId, 'lookup')(lookup.left)
                        );
                    }
                    // A Blockradar id from an earlier execute is proof the payout exists, even if the reference
                    // lookup misses it; never execute again in that case.
                    const knownId =
                        (
                            transaction?.metadata?.blockradarFiat as
                                | BlockradarFiatMetadata
                                | undefined
                        )?.blockradarTransactionId ??
                        transaction?.providerAttempts.find(
                            (attempt) =>
                                attempt.providerId === providerId && attempt.providerTransactionId
                        )?.providerTransactionId;
                    let existing = lookup.right;
                    if (!existing && knownId) {
                        const byId = yield* Effect.either(
                            Effect.tryPromise({
                                try: () => client.getTransaction(knownId),
                                catch: (error) => error,
                            })
                        );
                        if (byId._tag === 'Left') {
                            return yield* Effect.fail(
                                unknownOutcome(providerId, reference, byId.left)
                            );
                        }
                        existing = byId.right;
                    }
                    if (existing) {
                        const status = mapBlockradarFiatStatus(existing);
                        yield* Effect.logInfo('Blockradar payout already exists', {
                            transactionId,
                            blockradarTransactionId: existing.id,
                            status,
                        });
                        if (status === 'failed') {
                            return {
                                ...rejected(
                                    providerId,
                                    'BLOCKRADAR_PAYOUT_FAILED',
                                    'Blockradar reports the payout failed'
                                ),
                                status: 'failed',
                                providerTransactionId: existing.id,
                            };
                        }
                        const result = submitted(providerId, reference, existing, etaMs);
                        return status === 'complete'
                            ? { ...result, expectedConfirmationMethod: 'immediate' }
                            : result;
                    }

                    const paymentMethodData = readPaymentMethodData(request);
                    if (!paymentMethodData.success) {
                        return rejected(
                            providerId,
                            'BLOCKRADAR_BANK_DETAILS_MISSING',
                            'Bank details are incomplete'
                        );
                    }

                    const lockedQuote = readLockedQuote(request);
                    if (!lockedQuote.success) {
                        return rejected(
                            providerId,
                            'BLOCKRADAR_QUOTE_MISSING',
                            'The reviewed quote is missing'
                        );
                    }

                    const [customerId, kycApproved] = yield* Effect.tryPromise({
                        try: () =>
                            Promise.all([
                                getCustomerId(request.userId),
                                isKycApproved(request.userId),
                            ]),
                        catch: beforeExecuteError(providerId, 'kyc_lookup'),
                    });
                    if (!customerId || !kycApproved) {
                        return rejected(
                            providerId,
                            'BLOCKRADAR_KYC_NOT_APPROVED',
                            'The user has no approved Blockradar KYC'
                        );
                    }

                    const gasGuard = yield* Effect.promise(() => checkOfframpGasBeforeExecute());
                    if (gasGuard.block) {
                        return rejected(
                            providerId,
                            'BLOCKRADAR_GAS_TOO_LOW',
                            gasGuard.userMessage ?? GAS_UNAVAILABLE_USER_MESSAGE
                        );
                    }

                    const sourceNetwork = parseSourceNetwork(request.blockchain?.chainName);
                    const sourceAsset = (
                        request.currency.token ?? PAYOUT_ASSET_SYMBOL
                    ).toUpperCase();
                    const priorFiat = transaction?.metadata?.blockradarFiat as
                        | BlockradarFiatMetadata
                        | undefined;
                    const floatOutcome = yield* Effect.tryPromise({
                        try: () =>
                            ensureOfframpFloatForPayout({
                                transactionId,
                                sourceNetwork: sourceNetwork ?? 'Base',
                                sourceAsset,
                                debitAmount:
                                    lockedQuote.data.debitAmount ?? String(request.amount.usd),
                                phone: request.sender.phone,
                                existing: priorFiat?.floatTopUp,
                                persist: async (floatTopUp) => {
                                    const latest = await Effect.runPromise(
                                        storage.getTransactionById(transactionId)
                                    );
                                    await Effect.runPromise(
                                        storage.updateTransaction(transactionId, {
                                            metadata: {
                                                ...(latest?.metadata ??
                                                    transaction?.metadata ??
                                                    {}),
                                                blockradarFiat: {
                                                    reference,
                                                    paymentMethodType,
                                                    debitAmount: lockedQuote.data.debitAmount ?? '',
                                                    rate: lockedQuote.data.rate ?? '',
                                                    ...((latest?.metadata?.blockradarFiat as
                                                        | BlockradarFiatMetadata
                                                        | undefined) ?? {}),
                                                    floatTopUp,
                                                },
                                            },
                                        })
                                    );
                                },
                            }),
                        catch: beforeExecuteError(providerId, 'float_topup'),
                    });
                    if (!canExecutePayout(floatOutcome)) {
                        // A failed/timed-out swap never created a Blockradar payout, so refund.
                        // An uncertain swap execute may still settle — do not refund or re-swap.
                        if (canRefundAfterFloatTopUp(floatOutcome)) {
                            return yield* Effect.fail(
                                new ProviderApiError({
                                    message: `Blockradar float top-up ${floatOutcome.kind}: ${floatOutcome.reason}`,
                                    providerId,
                                    apiErrorCode: FLOAT_TOPUP_FAILURE_CODE,
                                    isRetryable: false,
                                    operation: 'float_topup',
                                    context: { reference: floatOutcome.reference },
                                })
                            );
                        }
                        return yield* Effect.fail(
                            unknownOutcome(
                                providerId,
                                floatOutcome.reference,
                                new Error(floatOutcome.reason)
                            )
                        );
                    }

                    let quoteToExecute: LockedBlockradarQuote = lockedQuote.data;
                    if (floatOutcome.kind === 'confirmed') {
                        const refreshed = yield* Effect.tryPromise({
                            try: () =>
                                preparePayout(client, {
                                    customerId,
                                    currency: request.currency.local as BlockradarFiatCurrency,
                                    amount: (
                                        quoteToExecute.debitAmount ?? String(request.amount.usd)
                                    ).toString(),
                                    amountSide: 'source',
                                    paymentMethodData: withBareAddressState(paymentMethodData.data),
                                    paymentMethodType,
                                }),
                            catch: beforeExecuteError(providerId, 'requote'),
                        });
                        if (refreshed.kind !== 'ready') {
                            return rejected(
                                providerId,
                                'BLOCKRADAR_QUOTE_MISSING',
                                'The reviewed quote could not be refreshed after the float top-up'
                            );
                        }
                        quoteToExecute = lockedQuoteFromPrepared(refreshed);
                    }

                    const latestForMarker = yield* storage
                        .getTransactionById(transactionId)
                        .pipe(Effect.catchAll(() => Effect.succeed(transaction)));
                    const priorAfterFloat = latestForMarker?.metadata?.blockradarFiat as
                        | BlockradarFiatMetadata
                        | undefined;
                    const metadata: BlockradarFiatMetadata = {
                        reference,
                        executeAttemptedAt: new Date().toISOString(),
                        paymentMethodType,
                        debitAmount: quoteToExecute.debitAmount ?? '',
                        rate: quoteToExecute.rate ?? '',
                        floatTopUp: priorAfterFloat?.floatTopUp ?? priorFiat?.floatTopUp,
                    };
                    yield* storage
                        .updateTransaction(transactionId, {
                            metadata: {
                                ...(latestForMarker?.metadata ?? transaction?.metadata ?? {}),
                                blockradarFiat: metadata,
                            },
                        })
                        .pipe(Effect.mapError(beforeExecuteError(providerId, 'persist_marker')));

                    const executed = yield* Effect.either(
                        Effect.tryPromise({
                            try: () =>
                                client.execute({
                                    sessionId: quoteToExecute.sessionId,
                                    paymentMethod: quoteToExecute.paymentMethod,
                                    paymentMethodData: withBareAddressState(paymentMethodData.data),
                                    ...(quoteToExecute.resolvedPaymentMethod
                                        ? {
                                              resolvedPaymentMethod:
                                                  quoteToExecute.resolvedPaymentMethod,
                                          }
                                        : {}),
                                    reference,
                                    metadata: { transactionId },
                                }),
                            catch: (error) => error,
                        })
                    );

                    if (executed._tag === 'Left') {
                        const error = executed.left;
                        // An unknown outcome wins over any code in the body: the payout may still exist.
                        if (
                            !(error instanceof BlockradarFiatApiError) ||
                            error.outcome === 'unknown'
                        ) {
                            return yield* Effect.fail(unknownOutcome(providerId, reference, error));
                        }
                        if (isInsufficientPayoutBalanceError(error)) {
                            void alertPayoutFloatLow(
                                request.currency.local as BlockradarFiatCurrency,
                                Number(quoteToExecute.debitAmount ?? request.amount.usd)
                            );
                            return yield* Effect.fail(
                                beforeExecuteError(providerId, 'execute')(error)
                            );
                        }
                        if (isCustomerEligibilityError(error)) {
                            return rejected(
                                providerId,
                                (error as BlockradarFiatApiError).code ??
                                    'BLOCKRADAR_CUSTOMER_INELIGIBLE',
                                `Blockradar refused the customer (${(error as BlockradarFiatApiError).code})`
                            );
                        }
                        if (executeNotCreated(error)) {
                            return yield* Effect.fail(
                                beforeExecuteError(providerId, 'execute')(error)
                            );
                        }
                        // Any other refusal (a 409 "reference exists", a 4xx after partial processing) may hide a
                        // created payout, so verification looks it up by reference before anything else happens.
                        return yield* Effect.fail(unknownOutcome(providerId, reference, error));
                    }

                    const latest = yield* storage
                        .getTransactionById(transactionId)
                        .pipe(Effect.catchAll(() => Effect.succeed(transaction)));
                    yield* storage
                        .updateTransaction(transactionId, {
                            metadata: {
                                ...(latest?.metadata ?? {}),
                                blockradarFiat: {
                                    ...metadata,
                                    blockradarTransactionId: executed.right.id,
                                },
                            },
                        })
                        .pipe(
                            Effect.catchAll((error) =>
                                Effect.logError('Failed to record Blockradar transaction id', {
                                    transactionId,
                                    error: String(error),
                                })
                            )
                        );

                    return submitted(providerId, reference, executed.right, etaMs, {
                        debitAmount: quoteToExecute.debitAmount ?? '0',
                        rate: quoteToExecute.rate ?? '0',
                    });
                });

            const executor: IProviderExecutor = {
                providerId: PaymentProcessorId.BLOCKRADAR_USD,
                // Swap wait (when flagged on) plus execute; on expiry the manager verifies by reference.
                timeoutMs: floatTopUpExecutorTimeoutMs(),
                validate,
                execute,
            };
            return executor;
        }),
    }
) {}
