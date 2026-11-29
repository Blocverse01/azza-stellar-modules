import { UnifiedFiatPayoutIdempotencyService } from '@/fx/fiat-payout/idempotency/services/UnifiedFiatPayoutIdempotencyService';
import { StatusPollingService } from '@/fx/fiat-payout/provider-confirmation/StatusPollingService';
import { ProviderExecutionService } from '@/fx/fiat-payout/provider-execution/ProviderExecutionService';
import { ProviderRegistryService } from '@/fx/fiat-payout/provider-registry/ProviderRegistryService';
import { ProviderRouterService } from '@/fx/fiat-payout/provider-router/ProviderRouterService';
import {
    PaymentProcessorId,
    PayoutRequest,
    ProviderExecutionResult,
} from '@/fx/fiat-payout/shared/types';
import { evaluateBrailsToHoneycoinFallback } from '@/fx/brails/ghs-fallback';
import { isDefiniteProviderFailure } from '@/fx/brails/fallback';
import { isHoneycoinInsufficientBalance } from '@/fx/fiat-payout/transaction-manager/honeycoin-kes-fallback';
import { isBrailsInsufficientBalance } from '@/fx/fiat-payout/transaction-manager/brails-kes-fallback';
import { getManualProviderIdForCurrency } from '@/fx/fiat-payout/provider-execution/executors/ManualExecutor';
import {
    buildExecutionLiquidityFailures,
    isManualProviderId,
} from '@/fx/fiat-payout/low-liquidity/park';
import { tryMarkParkedLowLiquidity } from '@/fx/fiat-payout/low-liquidity/park-hook';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import { YellowCardPayoutService } from '@/fx/yellowcard/YellowCardPayoutService';
import { YellowCardMetadataKeys } from '@/fx/fiat-payout/provider-execution/executors/YellowCardExecutor';
import { db } from '@/db/drizzle';
import { crossBorderTransaction } from '@/db/schema/cross-border';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import {
    IdempotencyViolationError,
    NoProvidersAvailableError,
    PayoutProcessingError,
} from '@/fx/fiat-payout/transaction-manager/errors';
import type { CrossBorderPayoutRequest } from './types';

// YellowCard channel types that map to bank transfers
const YC_BANK_CHANNEL_TYPES = new Set(['bank', 'eft', 'p2p']);
const YC_RECOMMENDED_PAYOUT_CHANNEL_IDS = {
    ZAR: '00000000-0000-4000-8000-000000000119',
};

export class CrossBorderPayoutTransactionManager extends Effect.Service<CrossBorderPayoutTransactionManager>()(
    'fx/CrossBorderPayoutTransactionManager',
    {
        effect: Effect.gen(function* () {
            const providerRouter = yield* ProviderRouterService;
            const payoutStorage = yield* FiatPayoutTransactionStorageService;
            const providerRegistry = yield* ProviderRegistryService;
            const providerExecution = yield* ProviderExecutionService;
            const statusPolling = yield* StatusPollingService;
            const idempotencyChecker = yield* UnifiedFiatPayoutIdempotencyService;
            const yellowCardService = yield* YellowCardPayoutService;

            const validateRequest = (
                request: CrossBorderPayoutRequest
            ): Effect.Effect<void, PayoutProcessingError> => {
                const errors: string[] = [];

                if (!request.idempotentKey) errors.push('idempotentKey is required');
                if (!request.userId) errors.push('userId is required');
                if (!request.crossBorderTransactionId)
                    errors.push('crossBorderTransactionId is required');
                if (!request.amount?.local || request.amount.local <= 0)
                    errors.push('Valid local amount is required');
                if (
                    request.beneficiary?.type === 'mobile_money' &&
                    !request.beneficiary.mobileNumber
                )
                    errors.push('Beneficiary mobileNumber is required');
                if (request.beneficiary?.type === 'bank' && !request.beneficiary.accountNumber)
                    errors.push('Beneficiary accountNumber is required');
                if (!request.country?.code) errors.push('Country code is required');

                if (errors.length > 0) {
                    return Effect.fail(
                        new PayoutProcessingError({
                            message: 'CrossBorder payout validation failed: ' + errors.join(', '),
                            code: 'CB_VALIDATION_FAILED',
                            recoverable: false,
                            context: { validationErrors: errors },
                        })
                    );
                }

                return Effect.void;
            };

            const processPayoutRequest = (request: CrossBorderPayoutRequest) =>
                Effect.gen(function* () {
                    yield* validateRequest(request);

                    const idempotencyResult = yield* idempotencyChecker.performIdempotencyCheck(
                        request.idempotentKey
                    );

                    if (
                        idempotencyResult.status !== 'failed_retriable' &&
                        idempotencyResult.status !== 'safe_to_proceed'
                    ) {
                        return yield* Effect.fail(
                            new IdempotencyViolationError({
                                existingTransactionId:
                                    idempotencyResult.transactionCopies[0].sequenceId,
                                message: `Idempotency check failed: ${idempotencyResult.status}`,
                                recoverable: false,
                            })
                        );
                    }

                    const existingFailedTransactionId =
                        request.reusePayoutTransactionId ??
                        (idempotencyResult.status === 'failed_retriable'
                            ? idempotencyResult.transactionCopies.find(
                                  (tx) => tx.status === 'failed'
                              )?.sequenceId
                            : undefined);

                    const availableProviders =
                        yield* providerRegistry.getAvailableEnrichedProviders({
                            maintenanceMode: false,
                            countryCode: request.country.code,
                        });

                    yield* Effect.logInfo('Available Providers', {
                        providers: availableProviders.map((provider) => provider.id),
                        transactionRef: request.idempotentKey,
                    });

                    if (availableProviders.length === 0) {
                        return yield* Effect.fail(
                            new NoProvidersAvailableError({
                                message: 'No providers available for cross-border payout',
                                requestDetails: {
                                    country: request.country,
                                    currency: request.currency,
                                    beneficiary: { type: request.beneficiary.type },
                                    amount: request.amount,
                                },
                                rejectionReasons: {},
                                recoverable: false,
                            })
                        );
                    }

                    // For ZAR bank transfers, resolve YellowCard channelId and networkId
                    // and pre-populate beneficiary metadata so validation passes.
                    let ycMetadata: Record<string, string> | undefined;
                    if (request.beneficiary.type === 'bank' && request.currency.local === 'ZAR') {
                        const [channels, networks] = yield* Effect.all([
                            yellowCardService.getChannels(request.country.code),
                            yellowCardService.getNetworks(request.country.code),
                        ]).pipe(
                            Effect.mapError(
                                (err) =>
                                    new PayoutProcessingError({
                                        message: `Failed to resolve YellowCard identifiers: ${err.message}`,
                                        code: 'YC_IDENTIFIER_RESOLUTION_FAILED',
                                        recoverable: false,
                                        context: { country: request.country.code },
                                    })
                            )
                        );

                        const recommendedChannelId =
                            YC_RECOMMENDED_PAYOUT_CHANNEL_IDS[
                                request.currency
                                    .local as keyof typeof YC_RECOMMENDED_PAYOUT_CHANNEL_IDS
                            ];

                        const bankChannel =
                            (recommendedChannelId
                                ? channels.find(
                                      (ch) =>
                                          ch.id === recommendedChannelId &&
                                          ch.status === 'active' &&
                                          ch.apiStatus === 'active'
                                  )
                                : undefined) ??
                            channels.find(
                                (ch) =>
                                    YC_BANK_CHANNEL_TYPES.has(ch.channelType.toLowerCase()) &&
                                    ch.status === 'active' &&
                                    ch.apiStatus === 'active' &&
                                    (ch.rampType === 'off-ramp' || ch.rampType === 'withdraw')
                            );

                        // Extract bankCode before callbacks to preserve TypeScript narrowing
                        const bankCode =
                            request.beneficiary.type === 'bank'
                                ? request.beneficiary.bankCode
                                : undefined;

                        yield* Effect.logInfo(
                            'YellowCard ZAR channel/network lookup ' +
                                JSON.stringify({
                                    bankCode,
                                    bankChannelFound: !!bankChannel,
                                    availableChannels: channels.map((ch) => ({
                                        id: ch.id,
                                        channelType: ch.channelType,
                                        rampType: ch.rampType,
                                        status: ch.status,
                                        apiStatus: ch.apiStatus,
                                    })),
                                })
                        );

                        if (bankChannel && bankCode) {
                            const network = networks.find(
                                (net) =>
                                    (net.seerbitId === bankCode ||
                                        net.code === bankCode ||
                                        net.id === bankCode) &&
                                    net.status === 'active' &&
                                    net.channelIds.includes(bankChannel.id)
                            );

                            yield* Effect.logInfo('YellowCard ZAR network lookup', {
                                bankCode,
                                networkFound: !!network,
                                networkId: network?.id,
                                networkName: network?.name,
                                candidateNetworks: networks
                                    .filter(
                                        (net) =>
                                            net.seerbitId === bankCode ||
                                            net.code === bankCode ||
                                            net.id === bankCode
                                    )
                                    .map((net) => ({
                                        id: net.id,
                                        code: net.code,
                                        seerbitId: net.seerbitId,
                                        status: net.status,
                                        channelIds: net.channelIds,
                                    })),
                            });

                            if (network) {
                                ycMetadata = {
                                    [YellowCardMetadataKeys.CHANNEL_ID]: bankChannel.id,
                                    [YellowCardMetadataKeys.NETWORK_ID]: network.id,
                                };
                                yield* Effect.logInfo('YellowCard ZAR identifiers resolved', {
                                    channelId: bankChannel.id,
                                    channelType: bankChannel.channelType,
                                    networkId: network.id,
                                    networkName: network.name,
                                    bankCode,
                                });
                            }
                        }

                        if (!ycMetadata) {
                            return yield* Effect.fail(
                                new PayoutProcessingError({
                                    message: `Failed to resolve YellowCard channelId/networkId for ZAR bank transfer (bankCode: ${bankCode})`,
                                    code: 'YC_ZAR_IDENTIFIER_NOT_FOUND',
                                    recoverable: false,
                                    context: { bankCode, country: request.country.code },
                                })
                            );
                        }
                    }

                    // Build a PayoutRequest compatible shape for the router
                    const payoutRequest: PayoutRequest = {
                        idempotentKey: request.idempotentKey,
                        amount: {
                            local: request.amount.local,
                            usd: request.amount.usd,
                            token: 0,
                        },
                        currency: {
                            local: request.currency.local,
                            token: '',
                        },
                        beneficiary:
                            request.beneficiary.type === 'mobile_money'
                                ? {
                                      type: 'mobile_money',
                                      firstName: request.beneficiary.firstName,
                                      lastName: request.beneficiary.lastName,
                                      mobileNumber: request.beneficiary.mobileNumber,
                                      mobileProviderName: request.beneficiary.mobileProviderName,
                                      accountName: request.beneficiary.accountName,
                                      kesDestination: request.beneficiary.kesDestination,
                                      businessNumber: request.beneficiary.businessNumber,
                                      accountReference: request.beneficiary.accountReference,
                                      tillNumber: request.beneficiary.tillNumber,
                                  }
                                : {
                                      type: 'bank',
                                      accountName: request.beneficiary.accountName,
                                      accountNumber: request.beneficiary.accountNumber,
                                      bankName: request.beneficiary.bankName,
                                      bankCode: request.beneficiary.bankCode,
                                      metadata: ycMetadata,
                                  },
                        sender: request.sender,
                        country: request.country,
                        userId: request.userId,
                        conversionRate: request.conversionRate,
                        fees: {
                            transactionFeeUsd: request.fees.transactionFeeUsd,
                            platformFeePercentage: request.fees.platformFeePercentage,
                            blockchainNetworkFeeUsd: 0,
                            blockchainNetworkFeeNative: 0,
                        },
                        preferences: {
                            urgency: 'standard',
                            allowZeroFees: true,
                            providerId: (() => {
                                if (
                                    request.beneficiary.type === 'bank' &&
                                    request.currency.local === 'ZAR'
                                ) {
                                    return PaymentProcessorId.YELLOWCARD_ZAR;
                                }
                            })(),
                        },
                        isAgentTransaction: request.isAgentTransaction,
                        metadata: { crossBorderTransactionId: request.crossBorderTransactionId },
                    };

                    const routeSelection = yield* providerRouter.selectOptimalRoute(
                        payoutRequest,
                        availableProviders
                    );

                    const routingDecision = {
                        primaryProviderId: routeSelection.primaryProvider.provider.id,
                        fallbackProviderIds: routeSelection.fallbackProviders.map(
                            (f) => f.provider.id
                        ),
                        routingStrategy: routeSelection.routingStrategy,
                        attemptConfig: {
                            maxAttempts: routeSelection.executionParams.maxAttempts,
                            delayBetweenAttempts:
                                routeSelection.executionParams.timeoutBetweenAttempts,
                        },
                        warnings: routeSelection.warnings,
                        confidence: routeSelection.confidence,
                        rejectedProviders: routeSelection.rejectedProviders,
                    };

                    // First payout inserts a row (no on-chain debit). Retry reuses that failed row.
                    let transactionRecord;
                    if (existingFailedTransactionId) {
                        transactionRecord = yield* payoutStorage.updateTransaction(
                            existingFailedTransactionId,
                            {
                                status: 'pending',
                                routingDecision,
                                currentProvider: null,
                            },
                            { expectedStatuses: ['failed'] }
                        );
                    } else {
                        transactionRecord = yield* payoutStorage.createTransaction({
                            idempotentKey: request.idempotentKey,
                            blockchainNetwork: '',
                            tokenAmount: 0,
                            usdAmount: request.amount.usd,
                            localAmount: request.amount.local,
                            localCurrencySymbol: request.currency.local,
                            tokenSymbol: '',
                            ownerId: request.userId,
                            transactionHash: '',
                            destination:
                                request.beneficiary.type === 'mobile_money'
                                    ? request.beneficiary.kesDestination === 'paybill'
                                        ? {
                                              accountName:
                                                  request.beneficiary.accountName ||
                                                  `${request.beneficiary.firstName} ${request.beneficiary.lastName}`.trim(),
                                              accountNumber: `${request.beneficiary.businessNumber}/${request.beneficiary.accountReference}`,
                                              networkName: 'Paybill',
                                              networkId: '',
                                              country: request.country.code,
                                              accountType: 'phone' as const,
                                          }
                                        : request.beneficiary.kesDestination === 'till'
                                          ? {
                                                accountName:
                                                    request.beneficiary.accountName ||
                                                    `${request.beneficiary.firstName} ${request.beneficiary.lastName}`.trim(),
                                                accountNumber: request.beneficiary.tillNumber,
                                                networkName: 'Till',
                                                networkId: '',
                                                country: request.country.code,
                                                accountType: 'phone' as const,
                                            }
                                          : {
                                                accountName:
                                                    `${request.beneficiary.firstName} ${request.beneficiary.lastName}`.trim(),
                                                accountNumber: request.beneficiary.mobileNumber,
                                                networkName: request.beneficiary.mobileProviderName,
                                                networkId: '',
                                                country: request.country.code,
                                                accountType: 'phone' as const,
                                            }
                                    : {
                                          accountName: request.beneficiary.accountName,
                                          accountNumber: request.beneficiary.accountNumber,
                                          networkName: request.beneficiary.bankName,
                                          networkId: request.beneficiary.bankCode,
                                          country: request.country.code,
                                          accountType: 'bank' as const,
                                      },
                            rate: request.conversionRate,
                            hotWalletAddress: '',
                            fromWalletAddress: '',
                            tokenAddress: '',
                            maxAttempts: routeSelection.executionParams.maxAttempts,
                            financials: {
                                costs: {
                                    blockchain: { gasFeesNative: 0, gasFeesUsd: 0 },
                                    provider: {
                                        transactionFeeUsd: 0,
                                        processingFeeUsd: 0,
                                        totalProviderCostUsd: 0,
                                    },
                                },
                                platformRevenue: {
                                    platformFeeUsd: request.fees.transactionFeeUsd,
                                    platformFeePercentage: request.fees.platformFeePercentage,
                                },
                                totals: {
                                    totalCostUsd: 0,
                                    totalRevenueUsd: 0,
                                    profitMarginUsd: 0,
                                    costToRevenueRatio: 0,
                                },
                            },
                            metadata: {
                                crossBorderTransactionId: request.crossBorderTransactionId,
                            },
                            isAgentTransaction: request.isAgentTransaction,
                            routingDecision,
                        });
                    }

                    // Link the fiat payout record back to the cross-border transaction
                    yield* Effect.tryPromise({
                        try: () =>
                            db
                                .update(crossBorderTransaction)
                                .set({
                                    fiatPayoutTransactionId: transactionRecord.transactionId,
                                    status: 'processing',
                                    updatedAt: new Date().toISOString(),
                                })
                                .where(
                                    eq(crossBorderTransaction.id, request.crossBorderTransactionId)
                                ),
                        catch: (error) =>
                            new PayoutProcessingError({
                                message: `Failed to link fiat payout to cross-border transaction: ${error}`,
                                code: 'CB_LINK_FAILED',
                                recoverable: false,
                            }),
                    });

                    // Record routing decision in history
                    yield* payoutStorage.addRoutingHistory(transactionRecord.transactionId, {
                        selectedAt: new Date(),
                        providerId: routeSelection.primaryProvider.provider.id,
                        routingReason:
                            routeSelection.routingStrategy === 'forced'
                                ? 'forced'
                                : routeSelection.routingStrategy === 'fallback_only'
                                  ? 'fallback'
                                  : 'optimal',
                        score: routeSelection.primaryProvider.score,
                        estimatedCostUsd:
                            routeSelection.totalEstimatedCostLCY && request.conversionRate > 0
                                ? routeSelection.totalEstimatedCostLCY / request.conversionRate
                                : undefined,
                    });

                    const recordExecution = (
                        providerId: PaymentProcessorId,
                        result: ProviderExecutionResult,
                        attemptedAt: Date
                    ) =>
                        result.status === 'submitted'
                            ? payoutStorage.addProviderAttempt(transactionRecord.transactionId, {
                                  providerId,
                                  attemptedAt,
                                  status: 'processing',
                                  providerTransactionId: result.providerTransactionId,
                                  responseTimeMs: result.responseTimeMs,
                                  submittedAt: new Date(),
                                  confirmationMethod: result.expectedConfirmationMethod,
                                  costs: {
                                      providerProcessingFeeUsd: result.costs?.processingFeeUsd ?? 0,
                                      providerTransactionFeeUsd:
                                          result.costs?.transactionFeeUsd ?? 0,
                                      estimatedAt: new Date(),
                                      feeStructure: result.costs?.feeStructure,
                                  },
                              })
                            : payoutStorage.addProviderAttempt(transactionRecord.transactionId, {
                                  providerId,
                                  attemptedAt,
                                  status: 'failed',
                                  providerTransactionId: result.providerTransactionId,
                                  responseTimeMs: result.responseTimeMs,
                                  errorCode: result.error?.code,
                                  errorMessage: result.error?.message,
                                  providerResponse: result.error?.rawResponse,
                                  submittedAt: attemptedAt,
                              });

                    const runExecute = (id: PaymentProcessorId) =>
                        providerExecution.executeRequest(
                            transactionRecord.transactionId,
                            payoutRequest,
                            id
                        );

                    const primaryProviderId = routeSelection.primaryProvider.provider.id;
                    const attemptedProviders: PaymentProcessorId[] = [];
                    let paidByProvider = primaryProviderId;
                    let executionResult: ProviderExecutionResult;

                    if (payoutRequest.currency.local === 'GHS') {
                        const primaryAttemptedAt = new Date();
                        const primaryEither = yield* Effect.either(runExecute(primaryProviderId));
                        if (primaryEither._tag === 'Left') {
                            if (primaryEither.left._tag === 'ProviderTimeoutError') {
                                yield* payoutStorage.addProviderAttempt(
                                    transactionRecord.transactionId,
                                    {
                                        providerId: primaryProviderId,
                                        attemptedAt: primaryAttemptedAt,
                                        status: 'uncertain',
                                        errorMessage: 'Request timed out - verification scheduled',
                                        responseTimeMs: 0,
                                        requiresVerification: true,
                                        submittedAt: primaryAttemptedAt,
                                    }
                                );
                                yield* payoutStorage.updateTransaction(
                                    transactionRecord.transactionId,
                                    {
                                        status: 'verifying',
                                        currentProvider: primaryProviderId,
                                    }
                                );
                                return {
                                    transactionId: transactionRecord.transactionId,
                                    providerId: primaryProviderId,
                                    status: 'failed' as const,
                                };
                            }
                            return yield* Effect.fail(primaryEither.left);
                        }
                        executionResult = primaryEither.right;
                        attemptedProviders.push(primaryProviderId);
                        yield* recordExecution(
                            primaryProviderId,
                            executionResult,
                            primaryAttemptedAt
                        );

                        let honeyCoinUnresolved = false;
                        if (executionResult.status !== 'submitted') {
                            const honeyDecision = evaluateBrailsToHoneycoinFallback({
                                primaryProviderId,
                                currency: payoutRequest.currency.local,
                                primaryResult: executionResult,
                                alreadyAttemptedHoneyCoin: attemptedProviders.includes(
                                    PaymentProcessorId.HONEYCOIN_GHS
                                ),
                            });
                            if (honeyDecision.ok) {
                                const honeyAttemptedAt = new Date();
                                const honeyEither = yield* Effect.either(
                                    runExecute(honeyDecision.honeyCoinProviderId)
                                );
                                if (honeyEither._tag === 'Left') {
                                    if (honeyEither.left._tag === 'ProviderTimeoutError') {
                                        honeyCoinUnresolved = true;
                                        yield* payoutStorage.addProviderAttempt(
                                            transactionRecord.transactionId,
                                            {
                                                providerId: honeyDecision.honeyCoinProviderId,
                                                attemptedAt: honeyAttemptedAt,
                                                status: 'uncertain',
                                                errorMessage:
                                                    'Request timed out - verification scheduled',
                                                responseTimeMs: 0,
                                                requiresVerification: true,
                                                submittedAt: honeyAttemptedAt,
                                            }
                                        );
                                    } else {
                                        return yield* Effect.fail(honeyEither.left);
                                    }
                                } else {
                                    const honeyResult = honeyEither.right;
                                    attemptedProviders.push(honeyDecision.honeyCoinProviderId);
                                    yield* recordExecution(
                                        honeyDecision.honeyCoinProviderId,
                                        honeyResult,
                                        honeyAttemptedAt
                                    );
                                    if (honeyResult.status === 'submitted') {
                                        executionResult = honeyResult;
                                        paidByProvider = honeyDecision.honeyCoinProviderId;
                                    } else if (
                                        honeyResult.providerTransactionId ||
                                        !isDefiniteProviderFailure(honeyResult)
                                    ) {
                                        honeyCoinUnresolved = true;
                                        executionResult = honeyResult;
                                        paidByProvider = honeyDecision.honeyCoinProviderId;
                                    } else {
                                        executionResult = honeyResult;
                                    }
                                }
                            }

                            const manualId = getManualProviderIdForCurrency('GHS');
                            const shouldPark =
                                !honeyCoinUnresolved &&
                                manualId != null &&
                                (isHoneycoinInsufficientBalance({
                                    primaryProviderId,
                                    currency: 'GHS',
                                    status: primaryEither.right.status,
                                    errorCode: primaryEither.right.error?.code,
                                    providerTransactionId:
                                        primaryEither.right.providerTransactionId,
                                }) ||
                                    isBrailsInsufficientBalance({
                                        primaryProviderId,
                                        currency: 'GHS',
                                        status: primaryEither.right.status,
                                        errorCode: primaryEither.right.error?.code,
                                        errorMessage: primaryEither.right.error?.message,
                                        providerTransactionId:
                                            primaryEither.right.providerTransactionId,
                                    }));
                            if (shouldPark && manualId) {
                                const manualAttemptedAt = new Date();
                                const manualEither = yield* Effect.either(runExecute(manualId));
                                if (manualEither._tag === 'Right') {
                                    attemptedProviders.push(manualId);
                                    yield* recordExecution(
                                        manualId,
                                        manualEither.right,
                                        manualAttemptedAt
                                    );
                                    if (manualEither.right.status === 'submitted') {
                                        executionResult = manualEither.right;
                                        paidByProvider = manualId;
                                        yield* Effect.promise(() =>
                                            tryMarkParkedLowLiquidity({
                                                transactionId: transactionRecord.transactionId,
                                                rejectedProviders: routeSelection.rejectedProviders,
                                                executionLiquidityFailures:
                                                    buildExecutionLiquidityFailures({
                                                        lastProviderId: manualId,
                                                        attemptedProviders,
                                                        localAmount: payoutRequest.amount.local,
                                                    }),
                                                currency: 'GHS',
                                                amount: payoutRequest.amount.local,
                                                selectedProviderId: manualId,
                                                payoutRequest,
                                            })
                                        );
                                    }
                                }
                            }
                        }

                        if (honeyCoinUnresolved) {
                            yield* payoutStorage.updateTransaction(
                                transactionRecord.transactionId,
                                {
                                    currentProvider: paidByProvider,
                                    status: 'verifying',
                                }
                            );
                            return {
                                transactionId: transactionRecord.transactionId,
                                providerId: paidByProvider,
                                status: 'failed' as const,
                            };
                        }
                    } else {
                        executionResult = yield* runExecute(primaryProviderId);
                        attemptedProviders.push(primaryProviderId);
                        yield* recordExecution(primaryProviderId, executionResult, new Date());
                    }

                    yield* payoutStorage.updateTransaction(transactionRecord.transactionId, {
                        currentProvider: paidByProvider,
                        ...(isManualProviderId(paidByProvider) &&
                        executionResult.status === 'submitted'
                            ? { status: 'pending' }
                            : {}),
                    });

                    if (executionResult.expectedConfirmationMethod === 'poll') {
                        yield* statusPolling.startPolling(transactionRecord.transactionId);
                    }

                    return {
                        transactionId: transactionRecord.transactionId,
                        providerId: paidByProvider,
                        status: executionResult.status,
                    };
                });

            return { processPayoutRequest };
        }),
        dependencies: [],
    }
) {}
