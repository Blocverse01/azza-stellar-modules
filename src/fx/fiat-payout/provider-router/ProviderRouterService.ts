import {
    BENEFICIARY_LOCKED_QUOTE_KEY,
    BENEFICIARY_PAYMENT_METHOD_DATA_KEY,
    isBlockradarPayoutProvider,
} from '@/fx/blockradar-fiat/provider';
import { nombaSandboxTestRequested, nombaSandboxTestReady } from '@/fx/nomba/config';
import { mobileProviderIsMPESA } from '@/fx/fiat-payout/provider-execution/executors/PaydExecutor';
import {
    CircuitBreakerState,
    PerformanceMetrics,
} from '@/fx/fiat-payout/provider-management/schema';
import { PaymentProcessorId, PayoutRequest } from '@/fx/fiat-payout/shared/types';
import { Effect } from 'effect';
import { CircuitBreakerService } from './CircuitBreakerService';
import { RoutingPolicyService } from './RoutingPolicyService';
import {
    BUSINESS_RULE_CONSTANTS,
    DEFAULT_MANUAL_PROVIDER_CONFIG,
    DEFAULT_MANUAL_ZAR_PROVIDER_CONFIG,
    DEFAULT_MANUAL_KES_PROVIDER_CONFIG,
    DEFAULT_MANUAL_GHS_PROVIDER_CONFIG,
    DEFAULT_MANUAL_RWF_PROVIDER_CONFIG,
    DEFAULT_MANUAL_XOF_PROVIDER_CONFIG,
    DEFAULT_MANUAL_GBP_PROVIDER_CONFIG,
    PROVIDER_ROUTING_CONSTANTS,
    BRAILS_GHS_PREFERRED_SCORE_BIAS,
    YELLOWCARD_ZAR_SUPPORTED_NETWORK_IDS,
    DEFAULT_MANUAL_UGX_PROVIDER_CONFIG,
} from './constants';

import { BusinessRuleViolationError, NoCapableProvidersError } from './errors';
import {
    isBrailsGhsPayoutUserAllowed,
    isBrailsGhsSupportedNetwork,
} from '@/fx/brails/ghs-networks';
import { isWholeBrailsGhsCedis } from '@/fx/brails/units';
import { isGlobalStackPilotPhone } from '@/fx/globalstack/allowlist';
import { getGlobalStackConfig } from '@/fx/globalstack/config';
import {
    evaluateGlobalStackKesRequest,
    globalStackKesEligibilityFromPayoutRequest,
} from '@/fx/globalstack/kes-eligibility';
import { isGlobalStackPayoutProvider } from '@/fx/globalstack/payload';
import { preferGlobalStackPrimary } from './globalstack-preference';
import { calculateTransactionFee } from '@/fx/fiat-payout/shared/fee-calculator';
import {
    EnrichedProviderConfig,
    IProviderRouterService,
    ProviderConfig,
    ProviderHealthStatus,
    ProviderScore,
    RouteSelection,
} from './types';

export class ProviderRouterService extends Effect.Service<ProviderRouterService>()(
    'fx/ProviderRouterService',
    {
        effect: Effect.gen(function* () {
            const circuitBreakerService = yield* CircuitBreakerService;
            const routingPolicyService = yield* RoutingPolicyService;

            const validateBusinessRules: IProviderRouterService['validateBusinessRules'] = (
                request,
                provider
            ) =>
                Effect.gen(function* ValidateBusinessRules() {
                    // Business Rule: Bell and PalmPay are mutually exclusive
                    if (provider.id === PaymentProcessorId.BELL) {
                        // Check if request has PalmPay-specific identifiers
                        if (
                            request.beneficiary.bankCode ===
                            BUSINESS_RULE_CONSTANTS.PALMPAY_SEERBIT_ID
                        ) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'Bell provider cannot process PalmPay transactions',
                                    rule: 'bell_palmpay_exclusion',
                                    providerId: provider.id,
                                    violation: 'Request contains PalmPay-specific bank code',
                                    context: { bankCode: request.beneficiary.bankCode },
                                })
                            );
                        }
                    }

                    // Business Rule: Mobile money providers require mobile money account type
                    const mobileMoneyProviders = [
                        PaymentProcessorId.HONEYCOIN_GHS,
                        PaymentProcessorId.HONEYCOIN_RWF,
                        PaymentProcessorId.HONEYCOIN_XOF,
                        PaymentProcessorId.PAYD_KES,
                        PaymentProcessorId.HONEYCOIN_UGX,
                        PaymentProcessorId.BRAILS_KES,
                        PaymentProcessorId.BRAILS_UGX,
                        PaymentProcessorId.BRAILS_RWF,
                        PaymentProcessorId.BRAILS_GHS,
                    ];
                    if (
                        mobileMoneyProviders.includes(provider.id) &&
                        request.beneficiary.type !== 'mobile_money'
                    ) {
                        return yield* Effect.fail(
                            new BusinessRuleViolationError({
                                message: 'Mobile money provider requires mobile_money account type',
                                rule: 'mobile_money_account_type_required',
                                providerId: provider.id,
                                violation: `Account type ${request.beneficiary.type} not supported`,
                                context: { accountType: request.beneficiary.type },
                            })
                        );
                    }

                    if (
                        provider.id === PaymentProcessorId.PAYD_KES &&
                        request.beneficiary.type === 'mobile_money'
                    ) {
                        // ensure payouts routed to Payd are to MPESA
                        if (!mobileProviderIsMPESA(request.beneficiary.mobileProviderName ?? '')) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: `${provider.id} only pays out to MPESA`,
                                    rule: 'mpesa_only_provider',
                                    providerId: provider.id,
                                    violation: `Mobile provider ${request.beneficiary.mobileProviderName} not supported`,
                                    context: {
                                        mobileProvider: request.beneficiary.mobileProviderName,
                                    },
                                })
                            );
                        }
                    }

                    // Business Rule: YellowCard ZAR only supports a fixed set of banks.
                    // The executor reads networkId from beneficiary metadata (not bankCode, which is
                    // "not_available" for all ZAR banks). Unsupported banks fall back to MANUAL_ZAR.
                    if (provider.id === PaymentProcessorId.YELLOWCARD_ZAR) {
                        const kycIncomplete =
                            !request.sender.name?.trim() ||
                            !request.sender.idNumber ||
                            request.sender.kycStatus !== 'verified';

                        if (kycIncomplete) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'YellowCard ZAR requires verified KYC details',
                                    rule: 'yellowcard_zar_kyc_required',
                                    providerId: provider.id,
                                    violation: 'Sender KYC details are incomplete or unverified',
                                    context: {
                                        hasName: !!request.sender.name?.trim(),
                                        hasIdNumber: !!request.sender.idNumber,
                                        kycStatus: request.sender.kycStatus,
                                    },
                                })
                            );
                        }

                        const networkId =
                            (request.beneficiary.metadata?.['networkId'] as string | undefined) ??
                            '';
                        if (!YELLOWCARD_ZAR_SUPPORTED_NETWORK_IDS.has(networkId)) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'YellowCard ZAR does not support this bank',
                                    rule: 'yellowcard_zar_supported_banks',
                                    providerId: provider.id,
                                    violation: `Bank with networkId '${networkId}' is not in the YellowCard ZAR supported bank list`,
                                    context: { networkId },
                                })
                            );
                        }
                    }

                    if (provider.id === PaymentProcessorId.GLOBALSTACK_KES) {
                        const eligibility = evaluateGlobalStackKesRequest(
                            globalStackKesEligibilityFromPayoutRequest(request)
                        );
                        if (!eligibility.ok) {
                            if (eligibility.reason === 'not_pilot') {
                                return yield* Effect.fail(
                                    new BusinessRuleViolationError({
                                        message: 'GlobalStack payouts are allowlisted',
                                        rule: 'globalstack_pilot_allowlist',
                                        providerId: provider.id,
                                        violation:
                                            'Sender phone is not on GLOBALSTACK_PILOT_ALLOWLIST',
                                        context: { phone: request.sender.phone },
                                    })
                                );
                            }
                            if (eligibility.reason === 'paybill_till') {
                                return yield* Effect.fail(
                                    new BusinessRuleViolationError({
                                        message: 'GlobalStack does not support KES Paybill or Till',
                                        rule: 'globalstack_paybill_till_unsupported',
                                        providerId: provider.id,
                                        violation: 'KES Paybill/Till stays on HoneyCoin',
                                        context: {
                                            kesDestination: request.beneficiary.kesDestination,
                                        },
                                    })
                                );
                            }
                            if (eligibility.reason === 'not_mpesa') {
                                return yield* Effect.fail(
                                    new BusinessRuleViolationError({
                                        message:
                                            'GlobalStack Kenya mobile money supports MPesa only',
                                        rule: 'globalstack_mpesa_only',
                                        providerId: provider.id,
                                        violation: `Mobile provider ${request.beneficiary.mobileProviderName} not supported`,
                                        context: {
                                            mobileProvider: request.beneficiary.mobileProviderName,
                                        },
                                    })
                                );
                            }
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'GlobalStack cannot pay this KES destination',
                                    rule: 'globalstack_kes_ineligible',
                                    providerId: provider.id,
                                    violation: eligibility.reason,
                                    context: {
                                        currency: request.currency.local,
                                        accountType: request.beneficiary.type,
                                    },
                                })
                            );
                        }
                    }

                    if (provider.id === PaymentProcessorId.GLOBALSTACK_ZAR) {
                        if (
                            !isGlobalStackPilotPhone(
                                request.sender.phone,
                                getGlobalStackConfig().pilotAllowlist
                            )
                        ) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'GlobalStack payouts are allowlisted',
                                    rule: 'globalstack_pilot_allowlist',
                                    providerId: provider.id,
                                    violation: 'Sender phone is not on GLOBALSTACK_PILOT_ALLOWLIST',
                                    context: { phone: request.sender.phone },
                                })
                            );
                        }
                        if (request.beneficiary.type !== 'bank') {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'GlobalStack ZAR supports bank payouts only',
                                    rule: 'globalstack_zar_bank_only',
                                    providerId: provider.id,
                                    violation: `Account type ${request.beneficiary.type} not supported`,
                                    context: { accountType: request.beneficiary.type },
                                })
                            );
                        }
                    }

                    // Brails GHS: allowlist + mapped GH network. Flag already gates
                    // availability; these rules keep HoneyCoin GHS as the route otherwise.
                    if (provider.id === PaymentProcessorId.BRAILS_GHS) {
                        if (!isBrailsGhsPayoutUserAllowed(request.userId)) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'Brails GHS payouts are allowlisted',
                                    rule: 'brails_ghs_allowlist',
                                    providerId: provider.id,
                                    violation: `User ${request.userId} is not on BRAILS_GHS_PAYOUT_ALLOWLIST`,
                                    context: { userId: request.userId },
                                })
                            );
                        }
                        if (!isBrailsGhsSupportedNetwork(request.beneficiary.mobileProviderName)) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'Brails GHS does not support this mobile network',
                                    rule: 'brails_ghs_supported_network',
                                    providerId: provider.id,
                                    violation: `Mobile provider ${request.beneficiary.mobileProviderName} is not in the Brails GH network map`,
                                    context: {
                                        mobileProvider: request.beneficiary.mobileProviderName,
                                    },
                                })
                            );
                        }
                        if (!isWholeBrailsGhsCedis(request.amount.local)) {
                            return yield* Effect.fail(
                                new BusinessRuleViolationError({
                                    message: 'Brails GHS payouts require a whole-cedi amount',
                                    rule: 'brails_ghs_whole_cedis',
                                    providerId: provider.id,
                                    violation: `${request.amount.local} GHS is not a whole cedi`,
                                    context: { localAmount: request.amount.local },
                                })
                            );
                        }
                    }

                    const hasBlockradarQuote = Boolean(
                        request.beneficiary.metadata?.[BENEFICIARY_LOCKED_QUOTE_KEY] ||
                        request.beneficiary.metadata?.[BENEFICIARY_PAYMENT_METHOD_DATA_KEY]
                    );
                    if (isBlockradarPayoutProvider(provider.id) && !hasBlockradarQuote) {
                        return yield* Effect.fail(
                            new BusinessRuleViolationError({
                                message: 'Blockradar payouts require a locked quote',
                                rule: 'blockradar_locked_quote_required',
                                providerId: provider.id,
                                violation:
                                    'Beneficiary is missing sealed Blockradar payment-method metadata',
                                context: { userId: request.userId },
                            })
                        );
                    }
                    if (!isBlockradarPayoutProvider(provider.id) && hasBlockradarQuote) {
                        return yield* Effect.fail(
                            new BusinessRuleViolationError({
                                message: 'This payout is reserved for Blockradar',
                                rule: 'blockradar_quote_reserved',
                                providerId: provider.id,
                                violation:
                                    'A locked Blockradar quote cannot be paid by another provider',
                                context: { userId: request.userId },
                            })
                        );
                    }

                    return true;
                });

            const calculateOverallHealthScore = (
                basicHealthy: boolean,
                performanceMetrics: PerformanceMetrics,
                circuitBreakerState: CircuitBreakerState
            ): number => {
                let score = 0;

                // Basic health check
                score += basicHealthy ? PROVIDER_ROUTING_CONSTANTS.BASIC_HEALTH_WEIGHT : 0;

                // Success rate
                score +=
                    performanceMetrics.successRate * PROVIDER_ROUTING_CONSTANTS.SUCCESS_RATE_WEIGHT;

                // Circuit breaker state
                if (circuitBreakerState.state === 'closed')
                    score += PROVIDER_ROUTING_CONSTANTS.CIRCUIT_BREAKER_WEIGHT;
                else if (circuitBreakerState.state === 'half_open')
                    score += PROVIDER_ROUTING_CONSTANTS.CIRCUIT_BREAKER_WEIGHT / 2;
                // open = 0 points

                return Math.min(100, Math.round(score));
            };

            const assessProviderHealth: IProviderRouterService['assessProviderHealth'] = (
                enrichedProvider
            ) =>
                Effect.gen(function* () {
                    // Call provider's basic health check if available
                    let basicHealthy = true;
                    if (enrichedProvider.healthCheck) {
                        const healthCheckResult = yield* Effect.either(
                            enrichedProvider.healthCheck()
                        );
                        basicHealthy =
                            healthCheckResult._tag === 'Right' && healthCheckResult.right;
                    }

                    const performanceMetrics = enrichedProvider.performanceMetrics;
                    const circuitBreakerState = enrichedProvider.circuitBreakerState;

                    // Calculate health score from multiple factors
                    const healthScore = calculateOverallHealthScore(
                        basicHealthy,
                        performanceMetrics,
                        circuitBreakerState
                    );

                    // Determine overall health status
                    const isHealthy =
                        basicHealthy &&
                        circuitBreakerState.state === 'closed' &&
                        performanceMetrics.successRate >=
                            PROVIDER_ROUTING_CONSTANTS.MIN_SUCCESS_RATE;

                    const reasonsUnhealthy: string[] = [];
                    if (!basicHealthy) reasonsUnhealthy.push('Provider health check failed');
                    if (circuitBreakerState.state === 'open')
                        reasonsUnhealthy.push('Circuit breaker is open');
                    if (circuitBreakerState.state === 'half_open')
                        reasonsUnhealthy.push('Circuit breaker is recovering');
                    if (
                        performanceMetrics.successRate < PROVIDER_ROUTING_CONSTANTS.MIN_SUCCESS_RATE
                    )
                        reasonsUnhealthy.push(
                            `Success rate too low: ${Math.round(performanceMetrics.successRate * 100)}%`
                        );
                    if (
                        performanceMetrics.consecutiveFailures >
                        PROVIDER_ROUTING_CONSTANTS.MAX_CONSECUTIVE_FAILURES
                    )
                        reasonsUnhealthy.push(
                            `Too many consecutive failures: ${performanceMetrics.consecutiveFailures}`
                        );

                    return {
                        id: enrichedProvider.id,
                        isHealthy,
                        healthScore,
                        metrics: {
                            balance: enrichedProvider.balanceInfo?.balance,
                            consecutiveFailures: performanceMetrics.consecutiveFailures,
                            lastSuccessAt: performanceMetrics.lastSuccessAt ?? undefined,
                            avgResponseTime: performanceMetrics.avgResponseTime,
                            circuitBreakerState: circuitBreakerState.state,
                        },
                        reasonsUnhealthy,
                    };
                });

            const calculateCostScore = (
                provider: ProviderConfig,
                request: PayoutRequest
            ): number => {
                // Calculate transaction fee using shared utility
                const transactionFee = calculateTransactionFee(
                    request.amount.local,
                    provider.costs.transactionFee
                );

                const totalCost = transactionFee + (provider.costs.processingFee || 0);

                // Lower cost = higher score (inverse relationship)
                return Math.max(
                    0,
                    Math.round(
                        ((PROVIDER_ROUTING_CONSTANTS.MAX_COST_THRESHOLD - totalCost) /
                            PROVIDER_ROUTING_CONSTANTS.MAX_COST_THRESHOLD) *
                            100
                    )
                );
            };

            const calculateSpeedScore = (provider: ProviderConfig): number => {
                // Faster processing = higher score (inverse relationship)
                // Both MAX_PROCESSING_TIME and estimatedProcessingTime are in seconds
                return Math.max(
                    0,
                    Math.round(
                        ((PROVIDER_ROUTING_CONSTANTS.MAX_PROCESSING_TIME -
                            provider.sla.estimatedProcessingTime) /
                            PROVIDER_ROUTING_CONSTANTS.MAX_PROCESSING_TIME) *
                            100
                    )
                );
            };

            const calculateReliabilityScore = (healthStatus: ProviderHealthStatus): number => {
                if (
                    healthStatus.metrics.consecutiveFailures >
                    PROVIDER_ROUTING_CONSTANTS.MAX_CONSECUTIVE_FAILURES
                )
                    return 0;
                if (
                    healthStatus.metrics.consecutiveFailures >
                    PROVIDER_ROUTING_CONSTANTS.HIGH_CONSECUTIVE_FAILURES
                )
                    return 50;
                return 100;
            };

            const calculateCapacityScore = (healthStatus: ProviderHealthStatus): number => {
                // 1. Response time (lower is better for capacity)
                // 2. Consecutive failures (more failures = less capacity)

                let score = 100;

                // Penalize based on response time
                if (healthStatus.metrics.avgResponseTime) {
                    const responseTimePenalty = Math.min(
                        30,
                        healthStatus.metrics.avgResponseTime / 1000
                    ); // Max 30 points penalty
                    score -= responseTimePenalty;
                }

                // Penalize based on consecutive failures (indicates capacity issues)
                const failurePenalty = Math.min(40, healthStatus.metrics.consecutiveFailures * 10);
                score -= failurePenalty;

                return Math.max(0, Math.round(score));
            };

            const generateScoreReasoning = (
                breakdown: ProviderScore['breakdown'],
                totalScore: number
            ): string[] => {
                const reasoning: string[] = [];

                if (breakdown.healthScore >= PROVIDER_ROUTING_CONSTANTS.EXCELLENT_THRESHOLD)
                    reasoning.push('Excellent health status');
                else if (breakdown.healthScore < PROVIDER_ROUTING_CONSTANTS.POOR_THRESHOLD)
                    reasoning.push('Poor health status');

                if (breakdown.costScore >= PROVIDER_ROUTING_CONSTANTS.HIGH_SCORE_THRESHOLD)
                    reasoning.push('Low cost provider');
                else if (breakdown.costScore < PROVIDER_ROUTING_CONSTANTS.LOW_SCORE_THRESHOLD)
                    reasoning.push('High cost provider');

                if (breakdown.speedScore >= PROVIDER_ROUTING_CONSTANTS.HIGH_SCORE_THRESHOLD)
                    reasoning.push('Fast processing time');
                else if (breakdown.speedScore < PROVIDER_ROUTING_CONSTANTS.LOW_SCORE_THRESHOLD)
                    reasoning.push('Slow processing time');

                if (breakdown.capacityScore >= PROVIDER_ROUTING_CONSTANTS.HIGH_SCORE_THRESHOLD)
                    reasoning.push('High throughput capacity');
                else if (breakdown.capacityScore < PROVIDER_ROUTING_CONSTANTS.LOW_SCORE_THRESHOLD)
                    reasoning.push('Limited throughput capacity');

                reasoning.push(`Overall score: ${totalScore}/100`);

                return reasoning;
            };

            const buildRouteSelection = (
                transactionAmount: number,
                primaryProvider: ProviderScore,
                fallbackProviders: ProviderScore[],
                strategy: 'optimal' | 'forced' | 'fallback_only',
                rejectionReasons: Record<string, string[]> = {},
                currency?: string
            ): RouteSelection => {
                const manualProviderId =
                    currency === 'ZAR'
                        ? PaymentProcessorId.MANUAL_ZAR
                        : currency === 'KES'
                          ? PaymentProcessorId.MANUAL_KES
                          : currency === 'GHS'
                            ? PaymentProcessorId.MANUAL_GHS
                            : currency === 'UGX'
                              ? PaymentProcessorId.MANUAL_UGX
                              : currency === 'RWF'
                                ? PaymentProcessorId.MANUAL_RWF
                                : currency === 'XOF'
                                  ? PaymentProcessorId.MANUAL_XOF
                                  : currency === 'GBP'
                                    ? PaymentProcessorId.MANUAL_GBP
                                    : PaymentProcessorId.MANUAL;
                const defaultManualConfig =
                    currency === 'ZAR'
                        ? DEFAULT_MANUAL_ZAR_PROVIDER_CONFIG
                        : currency === 'KES'
                          ? DEFAULT_MANUAL_KES_PROVIDER_CONFIG
                          : currency === 'GHS'
                            ? DEFAULT_MANUAL_GHS_PROVIDER_CONFIG
                            : currency === 'UGX'
                              ? DEFAULT_MANUAL_UGX_PROVIDER_CONFIG
                              : currency === 'RWF'
                                ? DEFAULT_MANUAL_RWF_PROVIDER_CONFIG
                                : currency === 'XOF'
                                  ? DEFAULT_MANUAL_XOF_PROVIDER_CONFIG
                                  : currency === 'GBP'
                                    ? DEFAULT_MANUAL_GBP_PROVIDER_CONFIG
                                    : DEFAULT_MANUAL_PROVIDER_CONFIG;

                // Ensure the appropriate manual processor is the final fallback
                const manualProvider = fallbackProviders.find(
                    (fp) => fp.provider.id === manualProviderId
                );

                const finalFallback = manualProvider || {
                    provider: defaultManualConfig,
                    score: 1, // Lowest score but guaranteed
                    breakdown: {
                        healthScore: 100,
                        costScore: 100,
                        speedScore: 0,
                        reliabilityScore: 100,
                        capacityScore: 100,
                    },
                    reasoning: ['Manual processing - guaranteed completion'],
                };

                // Calculate estimated cost using shared utility
                const estimatedTransactionFee = calculateTransactionFee(
                    transactionAmount,
                    primaryProvider.provider.costs.transactionFee
                );
                const totalEstimatedCostLCY =
                    estimatedTransactionFee + (primaryProvider.provider.costs.processingFee || 0);

                const totalEstimatedTime = primaryProvider.provider.sla.estimatedProcessingTime;

                const confidence = Math.min(
                    PROVIDER_ROUTING_CONSTANTS.MAX_CONFIDENCE,
                    primaryProvider.score
                );

                const warnings: string[] = [];
                if (primaryProvider.score < PROVIDER_ROUTING_CONSTANTS.LOW_RELIABILITY_THRESHOLD)
                    warnings.push('Primary provider has lower reliability');
                if (fallbackProviders.length < PROVIDER_ROUTING_CONSTANTS.MIN_FALLBACK_PROVIDERS)
                    warnings.push('Limited fallback options available');

                const rejectedProviders = Object.entries(rejectionReasons).map(
                    ([providerId, reasons]) => ({ providerId, reasons })
                );

                return {
                    primaryProvider,
                    fallbackProviders: fallbackProviders.filter((fp) => fp !== manualProvider),
                    finalFallback,
                    routingStrategy: strategy,
                    executionParams: {
                        maxAttempts: PROVIDER_ROUTING_CONSTANTS.MAX_ATTEMPTS,
                        timeoutBetweenAttempts: PROVIDER_ROUTING_CONSTANTS.TIMEOUT_BETWEEN_ATTEMPTS,
                        totalMaxDuration: PROVIDER_ROUTING_CONSTANTS.TOTAL_MAX_DURATION,
                    },
                    totalEstimatedTime,
                    totalEstimatedCostLCY,
                    confidence,
                    warnings,
                    rejectedProviders,
                };
            };

            /** Internal helper that returns both capable providers and per-provider rejection reasons. */
            const filterCapableProvidersInternal = (
                request: Parameters<IProviderRouterService['filterCapableProviders']>[0],
                providers: EnrichedProviderConfig[]
            ) =>
                Effect.gen(function* () {
                    const rejectionReasons: Record<string, string[]> = {};
                    const capableProviders: EnrichedProviderConfig[] = [];

                    for (const enrichedProvider of providers) {
                        const reasons: string[] = [];

                        if (
                            request.currency.local === 'NGN' &&
                            nombaSandboxTestRequested() &&
                            (!nombaSandboxTestReady() ||
                                enrichedProvider.id !== PaymentProcessorId.NOMBA)
                        ) {
                            rejectionReasons[enrichedProvider.id] = [
                                'Nomba sandbox test mode excludes this provider',
                            ];
                            continue;
                        }

                        // Check country support
                        if (!enrichedProvider.supportedCountries.includes(request.country.code)) {
                            reasons.push(`Country ${request.country.code} not supported`);
                        }

                        // Check currency support
                        if (
                            !enrichedProvider.supportedCurrencies.includes(request.currency.local)
                        ) {
                            reasons.push(`Currency ${request.currency.local} not supported`);
                        }

                        // Check account type support
                        if (!enrichedProvider.accountTypes.includes(request.beneficiary.type)) {
                            reasons.push(`Account type ${request.beneficiary.type} not supported`);
                        }

                        // Check circuit breaker state
                        if (
                            !circuitBreakerService.shouldAllowRequest(
                                enrichedProvider.circuitBreakerState
                            )
                        ) {
                            if (enrichedProvider.circuitBreakerState.state === 'open') {
                                const retryTime = enrichedProvider.circuitBreakerState.nextRetryAt;
                                const retryMsg = retryTime
                                    ? ` (retry at ${retryTime.toISOString()})`
                                    : '';
                                reasons.push(`Circuit breaker is open${retryMsg}`);
                            }
                        }

                        // Check amount limits
                        if (request.amount.local > enrichedProvider.limits.maxAmount) {
                            reasons.push(
                                `Amount ${request.amount.local} exceeds max limit ${enrichedProvider.limits.maxAmount}`
                            );
                        }

                        if (
                            enrichedProvider.limits.minAmount &&
                            request.amount.local < enrichedProvider.limits.minAmount
                        ) {
                            reasons.push(
                                `Amount ${request.amount.local} below min limit ${enrichedProvider.limits.minAmount}`
                            );
                        }

                        // Check USD-denominated minimum (rate-independent)
                        if (
                            enrichedProvider.limits.minAmountUsd &&
                            request.amount.usd < enrichedProvider.limits.minAmountUsd
                        ) {
                            reasons.push(
                                `USD amount $${request.amount.usd} below min USD limit $${enrichedProvider.limits.minAmountUsd}`
                            );
                        }

                        // Check available balance (hard requirement).
                        // Nomba with an unknown balance is treated as 0 so a failed fetch cannot select it.
                        const availableBalance =
                            enrichedProvider.balanceInfo?.balance ??
                            (enrichedProvider.id === PaymentProcessorId.NOMBA ? 0 : undefined);
                        if (availableBalance !== undefined) {
                            const requiredAmount = isGlobalStackPayoutProvider(enrichedProvider.id)
                                ? request.amount.usd
                                : request.amount.local;
                            if (availableBalance < requiredAmount) {
                                reasons.push(
                                    `Insufficient balance: ${availableBalance} < ${requiredAmount}`
                                );
                            }
                        }

                        // Validate business rules
                        const businessRulesResult = yield* Effect.either(
                            validateBusinessRules(request, enrichedProvider)
                        );
                        if (businessRulesResult._tag === 'Left') {
                            reasons.push(
                                `Business rule violation: ${businessRulesResult.left.violation}`
                            );
                        }

                        if (reasons.length === 0) {
                            capableProviders.push(enrichedProvider);
                        } else {
                            rejectionReasons[enrichedProvider.id] = reasons;
                        }
                    }

                    if (capableProviders.length === 0) {
                        yield* Effect.logInfo('Rejection reasons', { rejectionReasons });
                        return yield* Effect.fail(
                            new NoCapableProvidersError({
                                message: 'No providers capable of handling this request',
                                requestedCountry: request.country.code,
                                requestedCurrency: request.currency.local,
                                requestedAccountType: request.beneficiary.type,
                                requestedAmount: request.amount.local,
                                availableProviders: providers.map((p) => p.id),
                                rejectionReasons,
                            })
                        );
                    }

                    return { capableProviders, rejectionReasons };
                });

            const filterCapableProviders: IProviderRouterService['filterCapableProviders'] = (
                request,
                providers
            ) =>
                Effect.map(
                    filterCapableProvidersInternal(request, providers),
                    ({ capableProviders }) => capableProviders
                );

            const scoreProviders: IProviderRouterService['scoreProviders'] = (
                capableProviders,
                request
            ) =>
                Effect.gen(function* () {
                    const scoredProviders: ProviderScore[] = [];

                    for (const provider of capableProviders) {
                        const healthStatus = yield* assessProviderHealth(provider);

                        // Calculate individual scores (0-100)
                        const healthScore = healthStatus.healthScore;
                        const costScore = calculateCostScore(provider, request);
                        const speedScore = calculateSpeedScore(provider);
                        const reliabilityScore = calculateReliabilityScore(healthStatus);
                        const capacityScore = calculateCapacityScore(healthStatus);

                        // Weighted overall score
                        const score = Math.round(
                            healthScore * PROVIDER_ROUTING_CONSTANTS.HEALTH_WEIGHT +
                                costScore * PROVIDER_ROUTING_CONSTANTS.COST_WEIGHT +
                                speedScore * PROVIDER_ROUTING_CONSTANTS.SPEED_WEIGHT +
                                reliabilityScore * PROVIDER_ROUTING_CONSTANTS.RELIABILITY_WEIGHT +
                                capacityScore * PROVIDER_ROUTING_CONSTANTS.CAPACITY_WEIGHT
                        );

                        const reasoning = generateScoreReasoning(
                            { healthScore, costScore, speedScore, reliabilityScore, capacityScore },
                            score
                        );

                        scoredProviders.push({
                            provider,
                            score,
                            breakdown: {
                                healthScore,
                                costScore,
                                speedScore,
                                reliabilityScore,
                                capacityScore,
                            },
                            reasoning,
                        });
                    }

                    // Sort by score descending
                    return scoredProviders.sort((a, b) => b.score - a.score);
                });

            const selectOptimalRoute: IProviderRouterService['selectOptimalRoute'] = (
                request,
                availableProviders
            ) =>
                Effect.gen(function* () {
                    // Filter capable providers (with rejection reasons for persistence)
                    const { capableProviders, rejectionReasons } =
                        yield* filterCapableProvidersInternal(request, availableProviders);

                    // Score providers, then apply routing policy biases
                    const rawScored = yield* scoreProviders(capableProviders, request);
                    const scoredProviders = yield* routingPolicyService.applyPolicies(
                        rawScored,
                        request
                    );

                    // In-code bias rather than a routing_policies row: Brails GHS is
                    // preferred whenever it is capable (flag + allowlist + network +
                    // limits). A DB policy would be extra ops state and would not
                    // apply in tests; ops can still turn the corridor off via the
                    // flag or allowlist.
                    if (request.currency.local === 'GHS') {
                        const brailsGhs = scoredProviders.find(
                            (sp) => sp.provider.id === PaymentProcessorId.BRAILS_GHS
                        );
                        if (brailsGhs) {
                            brailsGhs.score += BRAILS_GHS_PREFERRED_SCORE_BIAS;
                            brailsGhs.reasoning = [
                                ...brailsGhs.reasoning,
                                'Preferred GHS route when Brails GH is enabled',
                            ];
                            scoredProviders.sort((a, b) => b.score - a.score);
                        }
                    }

                    const preferred = preferGlobalStackPrimary(scoredProviders, request);
                    if (preferred[0]?.provider.id !== scoredProviders[0]?.provider.id) {
                        scoredProviders.splice(0, scoredProviders.length, ...preferred);
                    }

                    yield* Effect.logInfo('Provider scores', scoredProviders);

                    // Handle forced provider selection
                    if (request.preferences?.providerId) {
                        const forcedProvider = scoredProviders.find(
                            (sp) => sp.provider.id === request.preferences!.providerId
                        );

                        if (forcedProvider) {
                            return buildRouteSelection(
                                request.amount.local,
                                forcedProvider,
                                scoredProviders.filter((sp) => sp !== forcedProvider),
                                'forced',
                                rejectionReasons,
                                request.currency.local
                            );
                        }
                    }

                    // Select optimal route
                    const [primaryProvider, ...fallbackProviders] = scoredProviders;

                    return buildRouteSelection(
                        request.amount.local,
                        primaryProvider,
                        fallbackProviders,
                        'optimal',
                        rejectionReasons,
                        request.currency.local
                    );
                });

            const providerRouterService: IProviderRouterService = {
                validateBusinessRules,
                filterCapableProviders,
                assessProviderHealth,
                scoreProviders,
                selectOptimalRoute,
            };

            return providerRouterService;
        }),
        dependencies: [RoutingPolicyService.Default],
    }
) {}
