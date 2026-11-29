import type {
    CircuitBreakerState,
    PerformanceMetrics,
} from '@/fx/fiat-payout/provider-management/schema';
import { PaymentProcessorId, PayoutRequest } from '@/fx/fiat-payout/shared/types';
import { Effect } from 'effect';
import { CountryCode } from 'libphonenumber-js';
import {
    BusinessRuleViolationError,
    NoCapableProvidersError,
    ProviderHealthCheckError,
    ProviderRoutingError,
} from './errors';

export interface ProviderConfig {
    id: PaymentProcessorId;
    name: string;
    supportedCountries: CountryCode[];
    supportedCurrencies: string[];
    accountTypes: ('bank' | 'mobile_money' | 'qr_code')[];
    limits: {
        maxAmount: number;
        minAmount?: number;
        /** USD-denominated minimum. Checked against request.amount.usd so the
         *  threshold stays accurate regardless of exchange-rate movements. */
        minAmountUsd?: number;
    };
    capabilities: {
        balanceCheck?: boolean;
        realTimeStatus?: boolean;
        batchProcessing?: boolean;
    };
    costs: {
        transactionFee:
            | number // flat fee
            | {
                  // Simple percentage with optional min/max caps
                  percentage: number; // e.g., 0.015 for 1.5%
                  minimumFee?: number; // minimum fee cap
                  maximumFee?: number; // maximum fee cap
              }
            | {
                  // Tiered/bracketed fees
                  type: 'tiered';
                  tiers: Array<{
                      minAmount: number; // inclusive
                      maxAmount: number; // inclusive
                      fee:
                          | number // flat fee for this tier
                          | { percentage: number; minimumFee?: number; maximumFee?: number }; // percentage for this tier
                  }>;
              };
        processingFee?: number;
    };
    sla: {
        estimatedProcessingTime: number; // in seconds
    };
    healthCheck?: () => Effect.Effect<boolean, ProviderHealthCheckError>;
    balanceCheck?: () => Effect.Effect<number, ProviderHealthCheckError>;
}

export interface ProviderBalance {
    balance: number;
    currency: string;
}

export interface EnrichedProviderConfig extends ProviderConfig {
    performanceMetrics: PerformanceMetrics;
    circuitBreakerState: CircuitBreakerState;
    balanceInfo?: ProviderBalance;
}

export interface ProviderHealthStatus {
    id: PaymentProcessorId;
    isHealthy: boolean;
    healthScore: number; // 0-100
    metrics: {
        balance?: number;
        consecutiveFailures: number;
        lastSuccessAt?: Date;
        avgResponseTime: number;
        circuitBreakerState: 'closed' | 'open' | 'half_open';
    };
    reasonsUnhealthy: string[];
}

export interface ProviderScore {
    provider: ProviderConfig;
    score: number; // 0-100 overall score
    breakdown: {
        healthScore: number; // From health status
        costScore: number; // Lower cost = higher score
        speedScore: number; // Faster processing = higher score
        reliabilityScore: number; // Based on success rate
        capacityScore: number; // Available balance vs request amount
    };
    reasoning: string[]; // Human-readable scoring explanations
}

export interface RejectedProvider {
    providerId: string;
    reasons: string[];
}

export interface RouteSelection {
    primaryProvider: ProviderScore;
    fallbackProviders: ProviderScore[];
    finalFallback: ProviderScore; // Always manual/guaranteed processor
    routingStrategy: 'optimal' | 'forced' | 'fallback_only';
    executionParams: {
        maxAttempts: number;
        timeoutBetweenAttempts: number; // in ms
        totalMaxDuration: number; // in ms
    };
    totalEstimatedTime: number; // in minutes
    totalEstimatedCostLCY: number; // in local currency
    confidence: number; // 0-100 confidence in route success
    warnings: string[]; // Potential issues with selected route
    rejectedProviders: RejectedProvider[]; // Providers filtered out at routing time with reasons
}

export interface CircuitBreakerOperations {
    shouldAllowRequest(state: CircuitBreakerState): boolean;
    evaluateTransition(
        currentState: CircuitBreakerState,
        isSuccess: boolean,
        failureThreshold?: number,
        successThreshold?: number
    ): CircuitBreakerState;
    calculateRetryTime(failureCount: number, baseRetryDelay?: number): Date;
    recordStateChange(
        providerId: PaymentProcessorId,
        fromState: CircuitBreakerState['state'],
        toState: CircuitBreakerState['state']
    ): void;
    recordBlockedRequest(providerId: PaymentProcessorId): void;
}

export type IProviderRouterService = {
    validateBusinessRules(
        request: PayoutRequest,
        provider: EnrichedProviderConfig
    ): Effect.Effect<boolean, BusinessRuleViolationError>;
    filterCapableProviders(
        request: PayoutRequest,
        providers: EnrichedProviderConfig[]
    ): Effect.Effect<EnrichedProviderConfig[], NoCapableProvidersError | ProviderRoutingError>;
    assessProviderHealth(
        provider: EnrichedProviderConfig
    ): Effect.Effect<ProviderHealthStatus, ProviderHealthCheckError>;
    scoreProviders(
        capableProviders: EnrichedProviderConfig[],
        request: PayoutRequest
    ): Effect.Effect<ProviderScore[], ProviderRoutingError | ProviderHealthCheckError>;
    selectOptimalRoute(
        request: PayoutRequest,
        availableProviders: EnrichedProviderConfig[]
    ): Effect.Effect<
        RouteSelection,
        NoCapableProvidersError | ProviderRoutingError | ProviderHealthCheckError
    >;
};
