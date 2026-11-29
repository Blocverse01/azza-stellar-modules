import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { Data } from 'effect';

export class ProviderConfigurationError extends Data.TaggedError('ProviderConfigurationError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly configField?: string;
    readonly cause?: unknown;
}> {}

export class ProviderUnavailableError extends Data.TaggedError('ProviderUnavailableError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly reason:
        | 'disabled'
        | 'health_check_failed'
        | 'circuit_breaker_open'
        | 'insufficient_balance';
    readonly healthScore?: number;
    readonly cause?: unknown;
}> {}

export class ProviderHealthCheckError extends Data.TaggedError('ProviderHealthCheckError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly operation: 'balance_check' | 'connectivity_test' | 'api_status';
    readonly responseTime?: number;
    readonly cause?: unknown;
}> {}

export class NoCapableProvidersError extends Data.TaggedError('NoCapableProvidersError')<{
    readonly message: string;
    readonly requestedCountry: string;
    readonly requestedCurrency: string;
    readonly requestedAccountType: 'bank' | 'mobile_money' | 'qr_code';
    readonly requestedAmount: number;
    readonly availableProviders: PaymentProcessorId[];
    readonly rejectionReasons: Record<PaymentProcessorId, string[]>;
}> {}

export class ProviderRoutingError extends Data.TaggedError('ProviderRoutingError')<{
    readonly message: string;
    readonly operation: 'get_providers' | 'filter_providers' | 'assess_health' | 'route_request';
    readonly context: Record<string, unknown>;
    readonly cause?: unknown;
}> {}

export class InsufficientProviderBalanceError extends Data.TaggedError(
    'InsufficientProviderBalanceError'
)<{
    readonly providerId: PaymentProcessorId;
    readonly availableBalance: number;
    readonly requestedAmount: number;
    readonly currency: string;
}> {}

export class ProviderCircuitBreakerError extends Data.TaggedError('ProviderCircuitBreakerError')<{
    readonly providerId: PaymentProcessorId;
    readonly state: 'open' | 'half_open';
    readonly consecutiveFailures: number;
    readonly lastFailureAt: Date;
    readonly nextRetryAt?: Date;
}> {}

export class BusinessRuleViolationError extends Data.TaggedError('BusinessRuleViolationError')<{
    readonly message: string;
    readonly rule: string;
    readonly providerId: PaymentProcessorId;
    readonly violation: string;
    readonly context?: Record<string, unknown>;
}> {}
