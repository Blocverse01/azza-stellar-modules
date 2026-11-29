import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { Effect } from 'effect';
import { DatabaseError } from '@/fx/shared/errors';
import { IdempotencyViolationError } from '@/fx/fiat-payout/transaction-manager/errors';
import { ParseError } from 'effect/ParseResult';
import {
    CreateFiatPayoutTransactionInput,
    FiatPayoutTransaction,
    TransactionCosts,
    TransactionStatus,
    UpdateFiatPayoutTransactionInput,
} from './schema';

// Re-export types from schema
export type {
    FiatPayoutTransaction,
    CreateFiatPayoutTransactionInput,
    UpdateFiatPayoutTransactionInput,
    TransactionCosts,
    ProviderAttempt,
    RoutingHistory,
    Destination,
    TransactionStatus,
} from './schema';

export interface UpdateTransactionOptions {
    /** Only update if the current status is one of these. */
    expectedStatuses?: readonly TransactionStatus[];
    /** Only update if validated_by equals this phone (manual payout claim). */
    expectedValidatedBy?: string;
}

export interface TransactionFilters {
    // Core filters
    status?: TransactionStatus | TransactionStatus[];
    ownerId?: string;
    ownerIds?: string[];

    // Provider-specific filters
    currentProvider?: PaymentProcessorId;
    hasAttemptedProvider?: PaymentProcessorId;
    excludeProvider?: PaymentProcessorId;

    // Date range filters
    createdAfter?: Date;
    createdBefore?: Date;
    updatedAfter?: Date;
    updatedBefore?: Date;

    // Amount filters
    minAmount?: number;
    maxAmount?: number;
    amountCurrency?: 'usd' | 'local';

    // Geographic filters
    country?: string;
    countries?: string[];

    // Retry and failure filters
    minAttempts?: number;
    maxAttempts?: number;
    hasFailedAttempts?: boolean;
    isRetryable?: boolean;

    // Blockchain filters
    blockchainNetwork?: string;
    transactionHash?: string;
    tokenSymbol?: string;

    // Idempotency
    idempotentKey?: string;

    // Pagination
    limit?: number;
    offset?: number;
}

export interface TransactionQueryResult {
    transactions: FiatPayoutTransaction[];
    hasMore: boolean;
    nextOffset?: number;
}

export type TransactionStats = {
    totalCount: number;
    totalVolume: { usd: number };
    successRate: number;
    averageProcessingTime: number;
    providerBreakdown: Record<
        PaymentProcessorId,
        {
            count: number;
            volume: { usd: number; local: number };
            successRate: number;
            averageCostUsd: number;
            totalCostUsd: number;
        }
    >;
};

export type IFiatPayoutTransactionStorageService = {
    // Core CRUD operations
    createTransaction(
        transaction: CreateFiatPayoutTransactionInput
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError | IdempotencyViolationError>;

    /**
     * Update a transaction. When `options.expectedStatuses` / `options.expectedValidatedBy`
     * are given the UPDATE is conditional (compare-and-set): if the row's current status or
     * validation claim doesn't match, nothing is written and the effect fails.
     */
    updateTransaction(
        transactionId: string,
        updates: UpdateFiatPayoutTransactionInput,
        options?: UpdateTransactionOptions
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError>;

    getTransactionById(
        transactionId: string
    ): Effect.Effect<FiatPayoutTransaction | null, DatabaseError | ParseError>;

    getTransactionByIdempotentKey(
        idempotentKey: string
    ): Effect.Effect<FiatPayoutTransaction[], DatabaseError | ParseError>;

    deleteTransaction(transactionId: string): Effect.Effect<boolean, DatabaseError>;

    // Batch operations
    getTransactionsByIds(
        transactionIds: string[]
    ): Effect.Effect<FiatPayoutTransaction[], DatabaseError | ParseError>;

    // Query operations
    queryTransactions(
        filters: TransactionFilters
    ): Effect.Effect<TransactionQueryResult, DatabaseError | ParseError>;

    getTransactionsByStatus(
        status: TransactionStatus,
        limit?: number
    ): Effect.Effect<FiatPayoutTransaction[], DatabaseError | ParseError>;

    getRetryableTransactions(
        beforeDate?: Date,
        limit?: number
    ): Effect.Effect<FiatPayoutTransaction[], DatabaseError | ParseError>;

    getTransactionsByProvider(
        providerId: PaymentProcessorId,
        filters?: Omit<TransactionFilters, 'currentProvider'>
    ): Effect.Effect<TransactionQueryResult, DatabaseError | ParseError>;

    // Provider attempt tracking
    addProviderAttempt(
        transactionId: string,
        attempt: FiatPayoutTransaction['providerAttempts'][0]
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError>;

    updateProviderAttempt(
        transactionId: string,
        providerId: PaymentProcessorId,
        attemptedAt: Date,
        updates: Partial<FiatPayoutTransaction['providerAttempts'][0]>,
        financials?: FiatPayoutTransaction['financials']
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError>;

    // Routing history tracking
    addRoutingHistory(
        transactionId: string,
        routingEntry: FiatPayoutTransaction['routingHistory'][0]
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError>;

    // Analytics and reporting methods
    getTransactionStats(filters?: {
        providerId?: PaymentProcessorId;
        dateFrom?: Date;
        dateTo?: Date;
        status?: TransactionStatus;
    }): Effect.Effect<TransactionStats, DatabaseError | ParseError>;

    getFailureAnalysis(
        providerId?: PaymentProcessorId,
        dateFrom?: Date,
        dateTo?: Date
    ): Effect.Effect<
        {
            totalFailures: number;
            errorBreakdown: Record<string, number>;
            failuresByHour: Record<string, number>;
            averageRetryCount: number;
        },
        DatabaseError | ParseError
    >;

    // Cost analytics methods
    getCostAnalysis(filters?: {
        providerId?: PaymentProcessorId;
        dateFrom?: Date;
        dateTo?: Date;
        status?: TransactionStatus;
    }): Effect.Effect<
        {
            totalCosts: {
                blockchainFeesUsd: number;
                providerFeesUsd: number;
                totalCostUsd: number;
            };
            averageCosts: {
                avgBlockchainFeeUsd: number;
                avgProviderFeeUsd: number;
                avgTotalCostUsd: number;
            };
            profitability: {
                totalRevenueUsd: number;
                totalProfitUsd: number;
                profitMarginPercentage: number;
                costToRevenueRatio: number;
            };
            providerCostComparison: Record<
                PaymentProcessorId,
                {
                    averageCostUsd: number;
                    transactionCount: number;
                    costEfficiencyScore: number; // Lower cost = higher score
                }
            >;
        },
        DatabaseError | ParseError
    >;

    updateTransactionCosts(
        transactionId: string,
        costs: Partial<TransactionCosts>
    ): Effect.Effect<FiatPayoutTransaction, DatabaseError | ParseError>;
};
