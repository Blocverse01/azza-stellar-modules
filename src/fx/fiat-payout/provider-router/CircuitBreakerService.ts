import { Effect } from 'effect';
import { CircuitBreakerOperations } from './types';
import type { CircuitBreakerState } from '@/fx/fiat-payout/provider-management/schema';
import { CIRCUIT_BREAKER_CONSTANTS } from './constants';
import {
    recordCircuitBreakerStateChange,
    circuitBreakerBlockedCounter,
} from '@/fx/fiat-payout/shared/metrics';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { Metric } from 'effect';

export class CircuitBreakerService extends Effect.Service<CircuitBreakerService>()(
    'fx/CircuitBreakerService',
    {
        effect: Effect.gen(function* () {
            const calculateRetryTime = (
                failureCount: number,
                baseRetryDelay = CIRCUIT_BREAKER_CONSTANTS.BASE_RETRY_DELAY
            ): Date => {
                // Exponential backoff with configurable multiplier
                const delayMs = Math.min(
                    baseRetryDelay *
                        Math.pow(CIRCUIT_BREAKER_CONSTANTS.BACKOFF_MULTIPLIER, failureCount - 1),
                    CIRCUIT_BREAKER_CONSTANTS.MAX_RETRY_DELAY
                );
                return new Date(Date.now() + delayMs);
            };

            const shouldAllowRequest = (circuitBreakerState: CircuitBreakerState): boolean => {
                switch (circuitBreakerState.state) {
                    case 'closed':
                        return true;
                    case 'open':
                        // Check if retry time has passed
                        if (!circuitBreakerState.nextRetryAt) return false;
                        return Date.now() >= circuitBreakerState.nextRetryAt.getTime();
                    case 'half_open':
                        return true; // Allow limited requests in half-open state
                    default:
                        return false;
                }
            };

            const evaluateTransition = (
                currentState: CircuitBreakerState,
                isSuccess: boolean,
                failureThreshold = CIRCUIT_BREAKER_CONSTANTS.DEFAULT_FAILURE_THRESHOLD,
                successThreshold = CIRCUIT_BREAKER_CONSTANTS.DEFAULT_SUCCESS_THRESHOLD
            ): CircuitBreakerState => {
                const now = new Date();

                switch (currentState.state) {
                    case 'closed':
                        if (isSuccess) {
                            return {
                                ...currentState,
                                successCount: currentState.successCount + 1,
                                failureCount: 0,
                            };
                        } else {
                            const newFailureCount = currentState.failureCount + 1;
                            if (newFailureCount >= failureThreshold) {
                                return {
                                    state: 'open',
                                    failureCount: newFailureCount,
                                    successCount: 0,
                                    lastFailureAt: now,
                                    nextRetryAt: calculateRetryTime(newFailureCount),
                                    lastStateChangeAt: now,
                                };
                            }
                            return {
                                ...currentState,
                                failureCount: newFailureCount,
                                lastFailureAt: now,
                            };
                        }

                    case 'open':
                        if (shouldAllowRequest(currentState)) {
                            return {
                                ...currentState,
                                state: 'half_open',
                                lastStateChangeAt: now,
                            };
                        }
                        return currentState;

                    case 'half_open':
                        if (isSuccess) {
                            const newSuccessCount = currentState.successCount + 1;
                            if (newSuccessCount >= successThreshold) {
                                return {
                                    state: 'closed',
                                    failureCount: 0,
                                    successCount: 0,
                                    lastStateChangeAt: now,
                                };
                            }
                            return {
                                ...currentState,
                                successCount: newSuccessCount,
                            };
                        } else {
                            const newFailureCount = currentState.failureCount + 1;
                            return {
                                state: 'open',
                                failureCount: newFailureCount,
                                successCount: 0,
                                lastFailureAt: now,
                                nextRetryAt: calculateRetryTime(newFailureCount),
                                lastStateChangeAt: now,
                            };
                        }

                    default:
                        return currentState;
                }
            };

            /**
             * Helper to record circuit breaker state change metrics
             * Call this whenever evaluateTransition results in a state change
             */
            const recordStateChange = (
                providerId: PaymentProcessorId,
                fromState: CircuitBreakerState['state'],
                toState: CircuitBreakerState['state']
            ) => {
                if (fromState !== toState) {
                    // Fire and forget metrics recording
                    Effect.runFork(recordCircuitBreakerStateChange(providerId, fromState, toState));
                }
            };

            /**
             * Helper to record blocked request metric
             */
            const recordBlockedRequest = (providerId: PaymentProcessorId) => {
                Effect.runFork(
                    Effect.gen(function* () {
                        const taggedCounter = circuitBreakerBlockedCounter.pipe(
                            Metric.tagged('provider_id', providerId)
                        );

                        yield* taggedCounter(Effect.succeed(1));
                    })
                );
            };

            const circuitBreakerOperations: CircuitBreakerOperations = {
                shouldAllowRequest,
                evaluateTransition,
                calculateRetryTime,
                // Export helpers for metrics recording
                recordStateChange,
                recordBlockedRequest,
            };

            return circuitBreakerOperations;
        }),
        dependencies: [],
    }
) {}
