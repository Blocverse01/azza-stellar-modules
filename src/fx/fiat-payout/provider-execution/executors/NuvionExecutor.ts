import { Effect } from 'effect';
import {
    PaymentProcessorId,
    PayoutRequest,
    ProviderExecutionResult,
} from '@/fx/fiat-payout/shared/types';
import { ProviderConfig } from '@/fx/fiat-payout/provider-router/types';
import { ProviderRegistryService } from '@/fx/fiat-payout/provider-registry/ProviderRegistryService';
import {
    calculateTransactionFee,
    convertFeesFromLocalToUsd,
} from '@/fx/fiat-payout/shared/fee-calculator';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import { NuvionPayoutService } from '@/fx/nuvion/NuvionPayoutService';
import { NuvionConfig, NuvionError, NuvionTransactionMetadata } from '@/fx/nuvion/types';
import { DatabaseError } from '@/fx/shared/errors';
import { ParseError } from 'effect/ParseResult';
import { IProviderExecutor } from '../types';
import {
    ProviderApiError,
    ProviderExecutionError,
    ProviderTimeoutError,
    ProviderValidationError,
} from '../errors';

const NUVION_EXECUTOR_TIMEOUT_MS = 150_000;

const FX_RECONCILIATION_TOLERANCE = 0.005;

const extractId = (data: unknown, keys: string[]): string | undefined => {
    if (!data || typeof data !== 'object') return undefined;
    const record = data as Record<string, unknown>;
    for (const key of keys) {
        const value = record[key];
        if (typeof value === 'string' && value.length > 0) return value;
        if (typeof value === 'number') return String(value);
    }
    return undefined;
};

const isTimeoutError = (error: NuvionError): boolean => {
    const ctx = error.context as any;
    if (ctx?.cause?.name === 'HeadersTimeoutError') return true;
    if (ctx?.cause?.code === 'UND_ERR_HEADERS_TIMEOUT') return true;
    if (ctx?.code === 'UND_ERR_HEADERS_TIMEOUT') return true;
    if (ctx?.name === 'HeadersTimeoutError') return true;
    const msg = error.message.toLowerCase();
    if (msg.includes('timeout') || msg.includes('timed out')) return true;
    if (error.code && /timeout/i.test(error.code)) return true;
    return false;
};

const isInsufficientFundsError = (error: NuvionError): boolean => {
    if (error.code && /insufficient[_\s]*funds/i.test(error.code)) return true;
    if (/insufficient\s*funds/i.test(error.message)) return true;
    const ctx = error.context as Record<string, unknown> | undefined;
    const body = ctx?.body as Record<string, unknown> | undefined;
    if (body?.message && /insufficient\s*funds/i.test(String(body.message))) return true;
    return false;
};

const handleNuvionError = (
    error: NuvionError,
    request: PayoutRequest,
    operation: string
): Effect.Effect<ProviderExecutionResult, ProviderApiError | ProviderTimeoutError> =>
    Effect.gen(function* () {
        if (isTimeoutError(error)) {
            yield* Effect.logWarning('Nuvion timeout detected', {
                message: error.message,
                operation,
                context: error.context,
            });
            return yield* Effect.fail(
                new ProviderTimeoutError({
                    message: `Nuvion request timed out during ${operation}: ${error.message}`,
                    providerId: PaymentProcessorId.NUVION_GBP,
                    timeoutMs: NUVION_EXECUTOR_TIMEOUT_MS,
                    operation: 'response',
                })
            );
        }

        const isRetryable = NuvionError.isRetryable(error.code);
        const insufficientFunds = isInsufficientFundsError(error);
        const isRejection = NuvionError.isRejection(error.code) || insufficientFunds;

        if (isRejection) {
            const errorCode = insufficientFunds
                ? 'error_transfer_insufficient_funds'
                : error.code || 'NUVION_REJECTED';
            return {
                status: 'rejected',
                providerId: PaymentProcessorId.NUVION_GBP,
                responseTimeMs: 0,
                expectedConfirmationMethod: 'manual',
                error: {
                    code: errorCode,
                    message: error.message,
                    retryable: isRetryable,
                },
            } satisfies ProviderExecutionResult;
        }

        return yield* Effect.fail(
            new ProviderApiError({
                message: `Nuvion API error during ${operation}: ${error.message}`,
                providerId: PaymentProcessorId.NUVION_GBP,
                apiErrorCode: error.code || 'UNKNOWN',
                operation,
                isRetryable,
                rawResponse: error.context,
                context: {
                    request: {
                        amount: request.amount,
                        beneficiary: request.beneficiary.type,
                    },
                },
            })
        );
    });

const toStorageError = (
    error: DatabaseError | ParseError,
    operation: string,
    transactionId: string
): ProviderExecutionError =>
    new ProviderExecutionError({
        message: `Nuvion executor storage operation "${operation}" failed for transaction ${transactionId}`,
        providerId: PaymentProcessorId.NUVION_GBP,
        code: 'STORAGE_ERROR',
        operation,
        isRetryable: true,
        context: { transactionId, error: String(error) },
    });

export class NuvionExecutor extends Effect.Service<NuvionExecutor>()('fx/NuvionExecutor', {
    effect: Effect.gen(function* () {
        const nuvionService = yield* NuvionPayoutService;
        const providerRegistry = yield* ProviderRegistryService;
        const nuvionConfig = yield* NuvionConfig;
        const transactionStorage = yield* FiatPayoutTransactionStorageService;

        const validate = (
            request: PayoutRequest
        ): Effect.Effect<boolean, ProviderValidationError> =>
            Effect.gen(function* ValidateNuvionPayoutRequest() {
                const errors: string[] = [];

                if (request.currency.local !== 'GBP') {
                    return yield* Effect.fail(
                        new ProviderValidationError({
                            message: `Nuvion GBP executor only supports GBP, received: ${request.currency.local}`,
                            providerId: PaymentProcessorId.NUVION_GBP,
                            validationErrors: [`Unsupported currency: ${request.currency.local}`],
                            requestContext: {
                                country: request.country,
                                currency: request.currency,
                                amount: request.amount,
                                beneficiaryType: request.beneficiary.type,
                            },
                        })
                    );
                }

                const providerConfig = yield* providerRegistry.getProvider(
                    PaymentProcessorId.NUVION_GBP
                );

                if (
                    providerConfig &&
                    !providerConfig.supportedCountries.includes(request.country.code)
                ) {
                    errors.push(`Nuvion does not support country: ${request.country.code}`);
                }

                // GBP FPS = bank transfer only
                if (request.beneficiary.type !== 'bank') {
                    errors.push(`Nuvion GBP only supports bank transfers`);
                }

                // Validate required bank account fields
                if (!request.beneficiary.accountNumber?.trim()) {
                    errors.push('Account number is required for GBP bank transfer');
                }
                if (!request.beneficiary.accountName?.trim()) {
                    errors.push('Account holder name is required for GBP bank transfer');
                }
                // sort_code is the UK routing number — stored in bankCode on the PayoutRequest
                if (!request.beneficiary.bankCode?.trim()) {
                    errors.push('Sort code (bankCode) is required for GBP FPS transfer');
                }

                if (providerConfig) {
                    if (request.amount.local > providerConfig.limits.maxAmount) {
                        errors.push(
                            `Amount exceeds Nuvion GBP limit of £${providerConfig.limits.maxAmount.toLocaleString()}`
                        );
                    }
                    if (request.amount.local < (providerConfig.limits.minAmount || 0)) {
                        errors.push(`Minimum amount is $${providerConfig.limits.minAmount || 0}`);
                    }
                }

                if (errors.length > 0) {
                    return yield* Effect.fail(
                        new ProviderValidationError({
                            message: `Nuvion GBP validation failed: ${errors.join(', ')}`,
                            providerId: PaymentProcessorId.NUVION_GBP,
                            validationErrors: errors,
                            requestContext: {
                                country: request.country,
                                currency: request.currency,
                                amount: request.amount,
                                beneficiaryType: request.beneficiary.type,
                            },
                        })
                    );
                }

                return true;
            });

        const execute = (
            transactionId: string,
            request: PayoutRequest
        ): Effect.Effect<
            ProviderExecutionResult,
            ProviderExecutionError | ProviderApiError | ProviderTimeoutError
        > =>
            Effect.gen(function* ExecuteNuvionPayout() {
                const providerConfig = yield* providerRegistry.getProvider(
                    PaymentProcessorId.NUVION_GBP
                );

                if (!providerConfig) {
                    return yield* Effect.fail(
                        new ProviderExecutionError({
                            message: 'Nuvion GBP provider configuration not found',
                            providerId: PaymentProcessorId.NUVION_GBP,
                            code: 'CONFIG_NOT_FOUND',
                            operation: 'get_config',
                            isRetryable: false,
                            context: {},
                        })
                    );
                }

                const transaction = yield* transactionStorage
                    .getTransactionById(transactionId)
                    .pipe(
                        Effect.mapError((error) =>
                            toStorageError(error, 'load_transaction', transactionId)
                        )
                    );

                if (!transaction) {
                    return yield* Effect.fail(
                        new ProviderExecutionError({
                            message: `Nuvion executor could not find transaction ${transactionId} to resume`,
                            providerId: PaymentProcessorId.NUVION_GBP,
                            code: 'TRANSACTION_NOT_FOUND',
                            operation: 'load_transaction',
                            isRetryable: false,
                            context: { transactionId },
                        })
                    );
                }

                const existingMetadata = (transaction.metadata ?? {}) as Record<string, unknown>;
                let nuvionMeta: NuvionTransactionMetadata = {
                    ...(existingMetadata.nuvion as NuvionTransactionMetadata | undefined),
                };

                // Persists resume-state immediately after each step succeeds, so a
                // crash/timeout mid-chain can resume on retry instead of recreating
                // counterparties/payment-details/quotes (and, for transfers, so the
                // guard below can prevent a second real-money transfer).
                const persistNuvionMeta = (patch: Partial<NuvionTransactionMetadata>) =>
                    Effect.gen(function* () {
                        nuvionMeta = { ...nuvionMeta, ...patch };
                        yield* transactionStorage
                            .updateTransaction(transactionId, {
                                metadata: { ...existingMetadata, nuvion: nuvionMeta },
                            })
                            .pipe(
                                Effect.mapError((error) =>
                                    toStorageError(error, 'persist_nuvion_metadata', transactionId)
                                )
                            );
                    });

                // ── Guard first: never re-initiate a transfer that already happened ──
                //A retry after a false-failure (e.g. our client timed out but Nuvion had already accepted
                // the transfer) must short-circuit here rather than calling initiateTransfer
                // again.
                if (nuvionMeta.transferId) {
                    yield* Effect.logInfo(
                        'Nuvion transfer already initiated for this transaction — reusing persisted result instead of calling initiateTransfer again',
                        { transactionId, transferId: nuvionMeta.transferId }
                    );
                    return yield* mapNuvionResponse(
                        request,
                        providerConfig,
                        nuvionMeta.providerTransactionId ?? nuvionMeta.transferId
                    );
                }

                const nameParts = (request.beneficiary.accountName ?? '').trim().split(/\s+/);
                const firstName = nameParts[0] ?? 'Unknown';
                const lastName = nameParts.slice(1).join(' ') || firstName;

                // Create counterparty
                let counterpartyId = nuvionMeta.counterpartyId;
                if (!counterpartyId) {
                    const counterpartyPayload = {
                        type: 'individual' as const,
                        entity_id: nuvionConfig.entityId,
                        nickname: `${firstName} ${lastName} - GBP`,
                        profile: {
                            first_name: firstName,
                            last_name: lastName,
                            relationship: 'customer',
                            email: request.sender.email?.trim() || 'ops@example.com',
                            address: {
                                line1: request.sender.address?.trim() || '1 Azza Way',
                                state_or_province: 'London',
                                city: 'London',
                                postal_code: 'W1T 3JL',
                                country: 'GB',
                            },
                        },
                    };

                    yield* Effect.logInfo('Nuvion create_counterparty payload', {
                        payload: counterpartyPayload,
                        transactionId,
                    });

                    const counterpartyResult = yield* Effect.either(
                        nuvionService.createCounterparty(
                            counterpartyPayload,
                            `${transactionId}:counterparty`
                        )
                    );

                    if (counterpartyResult._tag === 'Left') {
                        yield* Effect.logError('Nuvion create_counterparty failed', {
                            error: JSON.stringify(counterpartyResult.left),
                            transactionId,
                        });
                        return yield* handleNuvionError(
                            counterpartyResult.left,
                            request,
                            'create_counterparty'
                        );
                    }

                    counterpartyId = extractId(counterpartyResult.right.data, ['id']);
                    if (!counterpartyId) {
                        return yield* Effect.fail(
                            new ProviderApiError({
                                message: 'Nuvion counterparty created but no id returned',
                                providerId: PaymentProcessorId.NUVION_GBP,
                                apiErrorCode: 'MISSING_COUNTERPARTY_ID',
                                operation: 'create_counterparty',
                                isRetryable: false,
                                rawResponse: counterpartyResult.right,
                                context: { transactionId },
                            })
                        );
                    }

                    yield* persistNuvionMeta({ counterpartyId });
                } else {
                    yield* Effect.logInfo('Reusing persisted Nuvion counterpartyId', {
                        transactionId,
                        counterpartyId,
                    });
                }

                // Add payment details (GBP bank account)
                let paymentDetailId = nuvionMeta.paymentDetailId;
                if (!paymentDetailId) {
                    const paymentDetailPayload = {
                        payment_method: 'bank-transfer' as const,
                        currency: 'GBP',
                        country: 'GB',
                        account_holder_name: request.beneficiary.accountName ?? '',
                        entity_id: nuvionConfig.entityId,
                        counterparty_id: counterpartyId,
                        sort_code: request.beneficiary.bankCode ?? undefined,
                        account_number: request.beneficiary.accountNumber ?? undefined,
                        bank_name: request.beneficiary.bankName ?? undefined,
                    };

                    yield* Effect.logInfo('Nuvion add_payment_details payload', {
                        payload: paymentDetailPayload,
                        transactionId,
                    });

                    const paymentDetailResult = yield* Effect.either(
                        nuvionService.addPaymentDetails(
                            paymentDetailPayload,
                            `${transactionId}:payment-detail`
                        )
                    );

                    if (paymentDetailResult._tag === 'Left') {
                        yield* Effect.logError('Nuvion add_payment_details failed', {
                            error: JSON.stringify(paymentDetailResult.left),
                            transactionId,
                        });
                        return yield* handleNuvionError(
                            paymentDetailResult.left,
                            request,
                            'add_payment_details'
                        );
                    }

                    paymentDetailId = extractId(paymentDetailResult.right.data, ['id']);
                    if (!paymentDetailId) {
                        return yield* Effect.fail(
                            new ProviderApiError({
                                message: 'Nuvion payment detail created but no id returned',
                                providerId: PaymentProcessorId.NUVION_GBP,
                                apiErrorCode: 'MISSING_PAYMENT_DETAIL_ID',
                                operation: 'add_payment_details',
                                isRetryable: false,
                                rawResponse: paymentDetailResult.right,
                                context: { transactionId },
                            })
                        );
                    }

                    yield* persistNuvionMeta({ paymentDetailId });
                } else {
                    yield* Effect.logInfo('Reusing persisted Nuvion paymentDetailId', {
                        transactionId,
                        paymentDetailId,
                    });
                }

                // amount.usd is the USD equivalent; USC is 1:1 with USDC so we
                // convert USD → USC minor units (Nuvion expects whole numbers).
                const uscAmount = Math.floor(request.amount.usd * 100); // cents

                // Get FX quote — reuse the persisted one unless it has expired
                let fxQuoteId = nuvionMeta.fxQuoteId;
                let fxQuoteAmountTo = nuvionMeta.fxQuoteAmountTo;
                const persistedQuoteExpired =
                    !!fxQuoteId &&
                    !!nuvionMeta.fxQuoteExpiresAt &&
                    new Date(nuvionMeta.fxQuoteExpiresAt).getTime() <= Date.now();

                if (persistedQuoteExpired) {
                    yield* Effect.logWarning('Persisted Nuvion FX quote has expired — refetching', {
                        transactionId,
                        fxQuoteId,
                        fxQuoteExpiresAt: nuvionMeta.fxQuoteExpiresAt,
                    });
                    fxQuoteId = undefined;
                    fxQuoteAmountTo = undefined;
                }

                if (!fxQuoteId) {
                    const fxQuotePayload = {
                        from_currency: 'USC' as const,
                        to_currency: 'GBP',
                        amount_from: uscAmount,
                        account_id: nuvionConfig.accountId,
                        counterparty_id: counterpartyId,
                        payment_detail_id: paymentDetailId,
                    };

                    yield* Effect.logInfo('Nuvion get_fx_quote payload', {
                        payload: fxQuotePayload,
                        transactionId,
                        usdAmount: request.amount.usd,
                        uscAmount,
                    });

                    const fxQuoteResult = yield* Effect.either(
                        nuvionService.getFxQuote(fxQuotePayload, `${transactionId}:fx-quote`)
                    );

                    if (fxQuoteResult._tag === 'Left') {
                        yield* Effect.logError('Nuvion get_fx_quote failed', {
                            error: JSON.stringify(fxQuoteResult.left),
                            transactionId,
                        });
                        return yield* handleNuvionError(
                            fxQuoteResult.left,
                            request,
                            'get_fx_quote'
                        );
                    }

                    fxQuoteId = extractId(fxQuoteResult.right.data, ['id']);
                    if (!fxQuoteId) {
                        return yield* Effect.fail(
                            new ProviderApiError({
                                message: 'Nuvion FX quote created but no id returned',
                                providerId: PaymentProcessorId.NUVION_GBP,
                                apiErrorCode: 'MISSING_FX_QUOTE_ID',
                                operation: 'get_fx_quote',
                                isRetryable: false,
                                rawResponse: fxQuoteResult.right,
                                context: { transactionId },
                            })
                        );
                    }

                    const rate = fxQuoteResult.right.data?.rate;
                    fxQuoteAmountTo =
                        typeof rate === 'number' ? request.amount.usd * rate : undefined;

                    yield* persistNuvionMeta({
                        fxQuoteId,
                        fxQuoteExpiresAt: fxQuoteResult.right.data?.quote?.expires_at,
                        fxQuoteAmountTo,
                    });
                } else {
                    yield* Effect.logInfo('Reusing persisted Nuvion fxQuoteId', {
                        transactionId,
                        fxQuoteId,
                    });
                }

                if (typeof fxQuoteAmountTo !== 'number') {
                    return yield* Effect.fail(
                        new ProviderApiError({
                            message:
                                'Nuvion FX quote has no amount_to — cannot reconcile before transfer',
                            providerId: PaymentProcessorId.NUVION_GBP,
                            apiErrorCode: 'FX_QUOTE_MISSING_AMOUNT',
                            operation: 'get_fx_quote',
                            isRetryable: false,
                            context: { transactionId, fxQuoteId },
                        })
                    );
                }

                // Initiate transfer
                const transferPayload = {
                    account_id: nuvionConfig.accountId,
                    payment_detail_id: paymentDetailId,
                    amount: uscAmount,
                    currency: 'USC' as const,
                    narration: request.narration?.trim() || 'Azza GBP payout',
                    payment_type: 'bank-transfer' as const,
                    unique_reference: transactionId,
                    counterparty_id: counterpartyId,
                    fx_quote_id: fxQuoteId,
                };

                yield* Effect.logInfo('Nuvion initiate_transfer payload', {
                    payload: transferPayload,
                    transactionId,
                });

                const transferResult = yield* Effect.either(
                    nuvionService.initiateTransfer(transferPayload, `${transactionId}:transfer`)
                );

                if (transferResult._tag === 'Left') {
                    yield* Effect.logError('Nuvion initiate_transfer failed', {
                        error: JSON.stringify(transferResult.left),
                        transactionId,
                    });
                    return yield* handleNuvionError(
                        transferResult.left,
                        request,
                        'initiate_transfer'
                    );
                }

                const providerTransactionId = extractId(transferResult.right.data, ['id']);

                if (!providerTransactionId) {
                    return yield* Effect.fail(
                        new ProviderApiError({
                            message: 'Nuvion transfer initiated but no id or reference returned',
                            providerId: PaymentProcessorId.NUVION_GBP,
                            apiErrorCode: 'MISSING_TRANSFER_ID',
                            operation: 'initiate_transfer',
                            isRetryable: true,
                            rawResponse: transferResult.right,
                            context: { transactionId },
                        })
                    );
                }

                yield* persistNuvionMeta({
                    transferId: providerTransactionId,
                    providerTransactionId,
                });

                // ── Map to standard ProviderExecutionResult ───────────────────
                return yield* mapNuvionResponse(request, providerConfig, providerTransactionId);
            });

        const mapNuvionResponse = (
            request: PayoutRequest,
            providerConfig: ProviderConfig,
            providerTransactionId: string
        ): Effect.Effect<ProviderExecutionResult, ProviderExecutionError> =>
            Effect.gen(function* () {
                const transactionFeeLocal = calculateTransactionFee(
                    request.amount.local,
                    providerConfig.costs.transactionFee
                );
                const processingFeeLocal = providerConfig.costs.processingFee || 0;
                const totalCostLocal = transactionFeeLocal + processingFeeLocal;

                const { transactionFeeUsd, processingFeeUsd, totalCostUsd } =
                    convertFeesFromLocalToUsd(
                        {
                            processingFeeLocal,
                            calculatedTransactionFeeLocal: transactionFeeLocal,
                        },
                        request.conversionRate
                    );

                yield* Effect.logDebug('Nuvion cost calculation completed', {
                    currency: request.currency.local,
                    transactionFeeLocal,
                    processingFeeLocal,
                    totalCostLocal,
                    conversionRate: request.conversionRate,
                    totalCostUsd,
                });

                return {
                    status: 'submitted',
                    providerId: PaymentProcessorId.NUVION_GBP,
                    providerTransactionId,
                    responseTimeMs: 0,
                    expectedConfirmationMethod: 'webhook',
                    estimatedProcessingTimeMs: providerConfig.sla.estimatedProcessingTime * 1000,
                    costs: {
                        transactionFeeUsd,
                        processingFeeUsd,
                        totalCostUsd,
                        feeStructure: {
                            conversionRateUsed: request.conversionRate,
                            baseFeeLCY: totalCostLocal,
                            percentageFee:
                                typeof providerConfig.costs.transactionFee !== 'number' &&
                                'percentage' in providerConfig.costs.transactionFee
                                    ? providerConfig.costs.transactionFee.percentage
                                    : undefined,
                        },
                    },
                };
            });

        const executor: IProviderExecutor = {
            providerId: PaymentProcessorId.NUVION_GBP,
            timeoutMs: NUVION_EXECUTOR_TIMEOUT_MS,
            validate,
            execute,
        };

        return executor;
    }),
    dependencies: [],
}) {}
