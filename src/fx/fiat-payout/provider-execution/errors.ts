import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { Data } from 'effect';

export class ProviderExecutionError extends Data.TaggedError('ProviderExecutionError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly code: string;
    readonly operation: string;
    readonly isRetryable: boolean;
    readonly originalError?: Error;
    readonly providerResponse?: unknown;
    readonly context?: Record<string, unknown>;
}> {}

export class ProviderTimeoutError extends Data.TaggedError('ProviderTimeoutError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly timeoutMs: number;
    readonly operation: 'request' | 'response' | 'total';
}> {}

export class ProviderValidationError extends Data.TaggedError('ProviderValidationError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly validationErrors: string[];
    readonly failedField?: string;
    readonly requestContext?: Record<string, unknown>;
}> {}

export class ProviderApiError extends Data.TaggedError('ProviderApiError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly httpStatus?: number;
    readonly apiErrorCode?: string;
    readonly rawResponse?: unknown;
    readonly isRetryable: boolean;
    readonly operation?: string;
    readonly context?: Record<string, unknown>;
}> {}

export class ProviderConfigurationError extends Data.TaggedError('ProviderConfigurationError')<{
    readonly message: string;
    readonly providerId: PaymentProcessorId;
    readonly configField: string;
    readonly expectedValue?: unknown;
    readonly actualValue?: unknown;
}> {}