import { Schema } from 'effect';
import { Effect } from 'effect';
import { ParseError } from 'effect/ParseResult';

// Base schemas for circuit breaker states
export const CircuitBreakerStateSchema = Schema.Literal('closed', 'open', 'half_open');

// Provider Metrics schemas
export const PerformanceMetricsSchema = Schema.Struct({
    consecutiveFailures: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    successRate: Schema.Number.pipe(Schema.between(0, 1)),
    avgResponseTime: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    lastSuccessAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    totalTransactionsInWindow: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    timeWindowMinutes: Schema.Number.pipe(Schema.int(), Schema.greaterThan(0)),
});

export const CircuitBreakerStateSchemaStruct = Schema.Struct({
    state: CircuitBreakerStateSchema,
    lastFailureAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    nextRetryAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    failureCount: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    successCount: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    lastStateChangeAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
});

export const ProviderIdSchema = Schema.String.pipe(
    Schema.minLength(1, { message: () => 'Provider ID must be a non-empty string' })
);

// Database record schemas (for validation of database responses)
export const ProviderMetricsRecordSchema = Schema.Struct({
    providerId: ProviderIdSchema,
    consecutiveFailures: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    successRate: Schema.Number.pipe(Schema.between(0, 1)),
    avgResponseTime: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    lastSuccessAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    totalTransactionsInWindow: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    timeWindowMinutes: Schema.Number.pipe(Schema.int(), Schema.greaterThan(0)),
    updatedAt: Schema.DateFromSelf,
    createdAt: Schema.DateFromSelf,
});

export const CircuitBreakerRecordSchema = Schema.Struct({
    providerId: ProviderIdSchema,
    state: CircuitBreakerStateSchema,
    lastFailureAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    nextRetryAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    failureCount: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    successCount: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
    lastStateChangeAt: Schema.optionalWith(Schema.DateFromSelf, { nullable: true }),
    updatedAt: Schema.DateFromSelf,
    createdAt: Schema.DateFromSelf,
});

// Input validation schemas
export const UpdateProviderMetricsInputSchema = Schema.Struct({
    providerId: ProviderIdSchema,
    metrics: PerformanceMetricsSchema,
});

export const UpdateCircuitBreakerStateInputSchema = Schema.Struct({
    providerId: ProviderIdSchema,
    state: CircuitBreakerStateSchemaStruct,
});

// Validation functions
export const validateProviderId = (providerId: unknown): Effect.Effect<string, ParseError> =>
    Schema.decodeUnknown(ProviderIdSchema)(providerId);

export const validatePerformanceMetrics = (
    metrics: unknown
): Effect.Effect<typeof PerformanceMetricsSchema.Type, ParseError> =>
    Schema.decodeUnknown(PerformanceMetricsSchema)(metrics);

export const validateCircuitBreakerState = (
    state: unknown
): Effect.Effect<typeof CircuitBreakerStateSchemaStruct.Type, ParseError> =>
    Schema.decodeUnknown(CircuitBreakerStateSchemaStruct)(state);

export const validateProviderMetricsRecord = (
    record: unknown
): Effect.Effect<typeof ProviderMetricsRecordSchema.Type, ParseError> =>
    Schema.decodeUnknown(ProviderMetricsRecordSchema)(record);

export const validateCircuitBreakerRecord = (
    record: unknown
): Effect.Effect<typeof CircuitBreakerRecordSchema.Type, ParseError> =>
    Schema.decodeUnknown(CircuitBreakerRecordSchema)(record);

// Type exports for use in the service
export type PerformanceMetrics = typeof PerformanceMetricsSchema.Type;
export type PerformanceMetricsEncoded = typeof PerformanceMetricsSchema.Encoded;
export type CircuitBreakerState = typeof CircuitBreakerStateSchemaStruct.Type;
export type CircuitBreakerStateEncoded = typeof CircuitBreakerStateSchemaStruct.Encoded;
export type ProviderMetricsRecord = typeof ProviderMetricsRecordSchema.Type;
export type CircuitBreakerRecord = typeof CircuitBreakerRecordSchema.Type;
