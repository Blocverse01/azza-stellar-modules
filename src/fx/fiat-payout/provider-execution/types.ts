import { Effect } from 'effect';
import {
    PaymentProcessorId,
    PayoutRequest,
    ProviderExecutionResult,
} from '@/fx/fiat-payout/shared/types';
import {
    ProviderExecutionError,
    ProviderTimeoutError,
    ProviderValidationError,
    ProviderApiError,
    ProviderConfigurationError,
} from './errors';

// Individual provider executor interface
export interface IProviderExecutor {
    readonly providerId: PaymentProcessorId;

    /**
     * Execute a payout request for this specific provider
     * Focus purely on API integration - no infrastructure concerns
     */
    execute(
        transactionId: string,
        request: PayoutRequest
    ): Effect.Effect<
        ProviderExecutionResult,
        ProviderExecutionError | ProviderTimeoutError | ProviderApiError
    >;

    /**
     * Validate provider-specific requirements
     */
    validate(request: PayoutRequest): Effect.Effect<boolean, ProviderValidationError>;

    /**
     * Provider-specific timeout (in milliseconds)
     */
    readonly timeoutMs: number;
}

// Main provider execution service interface
export interface IProviderExecutionService {
    /**
     * Execute a payout request using the specified provider
     * This is a pure execution method - no circuit breakers, metrics, or retries
     * Those concerns are handled by the transaction manager
     */
    executeRequest(
        transactionId: string,
        request: PayoutRequest,
        providerId: PaymentProcessorId
    ): Effect.Effect<
        ProviderExecutionResult,
        | ProviderExecutionError
        | ProviderTimeoutError
        | ProviderValidationError
        | ProviderApiError
        | ProviderConfigurationError
    >;

    /**
     * Validate that a request can be processed by a specific provider
     * Check provider-specific requirements beyond basic capability filtering
     */
    validateRequest(
        request: PayoutRequest,
        providerId: PaymentProcessorId
    ): Effect.Effect<boolean, ProviderValidationError | ProviderConfigurationError>;

    /**
     * Get the supported provider IDs for this execution service
     */
    getSupportedProviders(): PaymentProcessorId[];
}
