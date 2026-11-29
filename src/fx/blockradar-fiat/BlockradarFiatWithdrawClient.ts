import { ProxyAgent } from 'undici';
import { z } from 'zod';
import env from '@/constants/env';
import { logSync } from '@/resources/logger/logtail';
import { masterWalletApiConfig } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { peekPlatformAddressId } from '@/runtime/platform-wallets';
import {
    isCircuitOpen,
    recordFailure,
    recordSuccess,
} from '@/app/Blockradar/BlockradarCircuitBreaker';
import { BlockradarFiatApiError, REFERENCE_FILTER_IGNORED } from './errors';
import {
    blockradarFiatErrorBodySchema,
    blockradarFiatErrorCode,
    blockradarFiatErrorDetails,
    fiatPaymentMethodsSchema,
    fiatPaymentMethodRequirementsSchema,
    fiatQuoteSchema,
    fiatRateSchema,
    fiatResolveSchema,
    fiatTransactionSchema,
    fiatWithdrawAssetSchema,
    type FiatPaymentMethods,
    type FiatPaymentMethodRequirements,
    type FiatQuote,
    type FiatRate,
    type FiatResolveResult,
    type FiatTransaction,
    type PaymentMethodData,
} from './schema';

type HttpMethod = 'GET' | 'POST';

export type BlockradarFiatWithdrawClientParams = {
    apiOrigin: string;
    walletId: string;
    sourceAddressId?: string;
    apiKey: string;
    proxyUrl?: string;
    timeoutMs?: number;
    retryBaseDelayMs?: number;
};

export type FiatRateRequest = {
    assetId: string;
    currency: string;
    amount: string;
    amountSide: 'source' | 'target';
    customerId: string;
};

export type FiatPaymentRequest = {
    sessionId: string;
    paymentMethod: string;
    paymentMethodData: PaymentMethodData;
    resolvedPaymentMethod?: Record<string, unknown>;
    isGaslessWithdraw?: boolean;
};

const withGaslessWithdraw = <T extends FiatPaymentRequest>(
    params: T
): T & { isGaslessWithdraw: true } => ({
    ...params,
    isGaslessWithdraw: true,
});

export type FiatExecuteRequest = FiatPaymentRequest & {
    reference: string;
    metadata?: Record<string, string>;
};

const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_TRANSIENT_GET_RETRIES = 1;
const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);

// Request and response bodies carry bank details. Errors keep status, method, path, code, requestId,
// and the provider message/details for quote-failure logging (mask before logging).
export class BlockradarFiatWithdrawClient {
    private readonly fiatBase: string;
    private readonly spendBase: string;
    private readonly transactionsBase: string;
    private readonly addressTransactionsBase?: string;
    private readonly apiKey: string;
    private readonly dispatcher?: ProxyAgent;
    private readonly timeoutMs: number;
    private readonly retryBaseDelayMs: number;
    private readonly assetIds = new Map<string, string>();

    constructor(params: BlockradarFiatWithdrawClientParams) {
        const origin = params.apiOrigin.replace(/\/+$/, '');
        this.fiatBase = `${origin}/v2/wallets/${params.walletId}/withdraw/fiat`;
        // Blockradar scopes discovery and resolve to the master wallet; only quote and execute take an address.
        this.spendBase = params.sourceAddressId
            ? `${origin}/v2/wallets/${params.walletId}/addresses/${params.sourceAddressId}/withdraw/fiat`
            : this.fiatBase;
        this.transactionsBase = `${origin}/v1/wallets/${params.walletId}/transactions`;
        this.addressTransactionsBase = params.sourceAddressId
            ? `${origin}/v1/wallets/${params.walletId}/addresses/${params.sourceAddressId}/transactions`
            : undefined;
        this.apiKey = params.apiKey;
        this.dispatcher = params.proxyUrl ? new ProxyAgent(params.proxyUrl) : undefined;
        this.timeoutMs = params.timeoutMs ?? 30_000;
        this.retryBaseDelayMs = params.retryBaseDelayMs ?? 500;
    }

    public async getAssetId(symbol: string): Promise<string> {
        const wanted = symbol.toUpperCase();
        const cached = this.assetIds.get(wanted);
        if (cached) return cached;

        const assets = await this.request(
            'GET',
            `${this.fiatBase}/assets`,
            z.array(fiatWithdrawAssetSchema)
        );
        for (const asset of assets) this.assetIds.set(asset.asset.symbol.toUpperCase(), asset.id);

        const assetId = this.assetIds.get(wanted);
        if (!assetId) {
            throw new BlockradarFiatApiError({
                message: `${wanted} is not available for fiat withdrawal on this wallet`,
                statusCode: 404,
                path: '/assets',
                method: 'GET',
                outcome: 'rejected',
            });
        }
        return assetId;
    }

    public getRate(params: FiatRateRequest): Promise<FiatRate> {
        const query = new URLSearchParams({
            assetId: params.assetId,
            currency: params.currency,
            amount: params.amount,
            amountSide: params.amountSide,
            customerId: params.customerId,
        });
        return this.request('GET', `${this.fiatBase}/rates?${query}`, fiatRateSchema);
    }

    public getPaymentMethods(sessionId: string): Promise<FiatPaymentMethods> {
        const query = new URLSearchParams({ sessionId });
        return this.request(
            'GET',
            `${this.fiatBase}/payment-methods?${query}`,
            fiatPaymentMethodsSchema
        );
    }

    public getPaymentMethodRequirements(params: {
        sessionId: string;
        paymentMethod: string;
    }): Promise<FiatPaymentMethodRequirements> {
        const query = new URLSearchParams({
            sessionId: params.sessionId,
            paymentMethod: params.paymentMethod,
        });
        return this.request(
            'GET',
            `${this.fiatBase}/payment-method-requirements?${query}`,
            fiatPaymentMethodRequirementsSchema
        );
    }

    public resolvePaymentMethod(params: FiatPaymentRequest): Promise<FiatResolveResult> {
        return this.request(
            'POST',
            `${this.fiatBase}/payment-method/resolve`,
            fiatResolveSchema,
            params
        );
    }

    public getQuote(params: FiatPaymentRequest): Promise<FiatQuote> {
        return this.request(
            'POST',
            `${this.spendBase}/quote`,
            fiatQuoteSchema,
            withGaslessWithdraw(params)
        );
    }

    // `reference` makes a retry safe: Blockradar treats it as the payout's identity.
    public execute(params: FiatExecuteRequest): Promise<FiatTransaction> {
        return this.request(
            'POST',
            `${this.spendBase}/execute`,
            fiatTransactionSchema,
            withGaslessWithdraw(params)
        );
    }

    public async getTransaction(transactionId: string): Promise<FiatTransaction> {
        const path = `/${encodeURIComponent(transactionId)}`;
        try {
            return await this.request(
                'GET',
                `${this.transactionsBase}${path}`,
                fiatTransactionSchema
            );
        } catch (error) {
            const notFound = error instanceof BlockradarFiatApiError && error.statusCode === 404;
            if (!notFound || !this.addressTransactionsBase) throw error;
            return this.request(
                'GET',
                `${this.addressTransactionsBase}${path}`,
                fiatTransactionSchema
            );
        }
    }

    // A payout spent from the address must still be found: "not found" lets the reconciler fail it.
    public async findTransactionByReference(reference: string): Promise<FiatTransaction | null> {
        const atWallet = await this.transactionsWithReference(this.transactionsBase, reference);
        if (atWallet || !this.addressTransactionsBase) return atWallet;
        return this.transactionsWithReference(this.addressTransactionsBase, reference);
    }

    private async transactionsWithReference(
        base: string,
        reference: string
    ): Promise<FiatTransaction | null> {
        const query = new URLSearchParams({ reference, limit: '5' });
        const matches = await this.request(
            'GET',
            `${base}?${query}`,
            z.array(fiatTransactionSchema)
        );
        // An unfiltered page would make "not found" a lie and let a paid payout be sent again.
        if (matches.some((transaction) => transaction.reference !== reference)) {
            throw new BlockradarFiatApiError({
                message: 'Blockradar ignored the reference filter',
                statusCode: 200,
                path: '/transactions',
                method: 'GET',
                outcome: 'not_sent',
                code: REFERENCE_FILTER_IGNORED,
            });
        }
        if (matches.length > 1) {
            logSync(
                'error',
                '[PAYOUT_MANUAL_REVIEW] Several Blockradar payouts share one reference',
                {
                    reference,
                    transactionIds: matches.map((transaction) => transaction.id),
                }
            );
        }
        return matches[0] ?? null;
    }

    private async request<T>(
        method: HttpMethod,
        url: string,
        dataSchema: z.ZodType<T>,
        body?: unknown,
        attempt = 0
    ): Promise<T> {
        const path = new URL(url).pathname.replace(/^.*\/(withdraw\/fiat|transactions)/, '/$1');

        if (attempt === 0 && (await isCircuitOpen())) {
            throw new BlockradarFiatApiError({
                message: 'Blockradar circuit breaker is open — requests temporarily paused',
                statusCode: 503,
                path,
                method,
                outcome: 'not_sent',
            });
        }

        let response: Response;
        try {
            response = await fetch(url, {
                method,
                headers: {
                    'x-api-key': this.apiKey,
                    Accept: 'application/json',
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(this.timeoutMs),
                ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
            } as RequestInit);
        } catch (error) {
            if (method === 'GET' && attempt < MAX_TRANSIENT_GET_RETRIES) {
                await new Promise((resolve) => setTimeout(resolve, this.retryBaseDelayMs));
                return this.request(method, url, dataSchema, body, attempt + 1);
            }
            // A POST that timed out may still have been applied on Blockradar's side.
            throw new BlockradarFiatApiError({
                message: `Blockradar request failed: ${error instanceof Error ? error.message : String(error)}`,
                statusCode: 0,
                path,
                method,
                outcome: method === 'POST' ? 'unknown' : 'not_sent',
            });
        }

        // Only GETs are retried: a POST may already have been applied. Rate limits (401/429) retry
        // a few times; 502/503/504 retry once.
        const isRateLimited = response.status === 429 || response.status === 401;
        if (isRateLimited) {
            if (method === 'GET' && attempt < MAX_RATE_LIMIT_RETRIES) {
                const delayMs = Math.pow(2, attempt) * this.retryBaseDelayMs;
                await new Promise((resolve) => setTimeout(resolve, delayMs));
                return this.request(method, url, dataSchema, body, attempt + 1);
            }
            await recordFailure();
        } else if (
            method === 'GET' &&
            attempt < MAX_TRANSIENT_GET_RETRIES &&
            TRANSIENT_HTTP_STATUSES.has(response.status)
        ) {
            await new Promise((resolve) => setTimeout(resolve, this.retryBaseDelayMs));
            return this.request(method, url, dataSchema, body, attempt + 1);
        } else {
            await recordSuccess();
        }

        const json = await response
            .text()
            .then((text) => JSON.parse(text.replace(/[\u0000-\u001f]/g, ' ')))
            .catch(() => undefined);

        if (!response.ok) {
            const parsed = blockradarFiatErrorBodySchema.safeParse(json);
            const errorBody = parsed.success ? parsed.data : {};
            const message = Array.isArray(errorBody.message)
                ? errorBody.message.join('; ')
                : (errorBody.message ?? `Blockradar responded ${response.status}`);
            throw new BlockradarFiatApiError({
                message,
                statusCode: response.status,
                path,
                method,
                outcome:
                    method === 'POST' && (response.status >= 500 || response.status === 408)
                        ? 'unknown'
                        : 'rejected',
                code: blockradarFiatErrorCode(errorBody),
                requestId: errorBody.requestId,
                rayId: response.headers.get('cf-ray') ?? undefined,
                details: blockradarFiatErrorDetails(errorBody),
            });
        }

        const data = dataSchema.safeParse((json as { data?: unknown } | undefined)?.data);
        if (!data.success) {
            throw new BlockradarFiatApiError({
                message: `Unexpected Blockradar response shape: ${data.error.issues
                    .map((issue) => issue.path.join('.') || '(root)')
                    .join(', ')}`,
                statusCode: response.status,
                path,
                method,
                // The request succeeded; only our reading of it failed.
                outcome: method === 'POST' ? 'unknown' : 'rejected',
            });
        }
        return data.data;
    }
}

let defaultClient: BlockradarFiatWithdrawClient | undefined;

export const getBlockradarFiatWithdrawClient = (): BlockradarFiatWithdrawClient => {
    defaultClient ??= new BlockradarFiatWithdrawClient({
        apiOrigin: new URL(env.BLOCKRADAR_API_BASE_URL).origin,
        walletId: masterWalletApiConfig.Base.masterWalletId,
        sourceAddressId: peekPlatformAddressId('offramp-hot-wallet', 'Base') || undefined,
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        proxyUrl: env.EGRESS_PROXY_URL,
    });
    return defaultClient;
};
