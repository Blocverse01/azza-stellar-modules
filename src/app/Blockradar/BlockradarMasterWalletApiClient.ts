import { ProxyAgent } from 'undici';
import logger from '@/resources/logger/logtail';
import env from '@/constants/env';

const blockradarProxyAgent = env.EGRESS_PROXY_URL
    ? new ProxyAgent(env.EGRESS_PROXY_URL)
    : undefined;
import type Redis from 'ioredis';
import { BlockradarMasterWalletApiClientError } from '@/app/Blockradar/errors';
import { parseRetryAfterHeader } from '@/app/Blockradar/retry-after';
import {
    blockradarAddressBalanceSchema,
    blockradarAddressBalancesSchema,
    blockradarAddressSchema,
    blockradarMasterWalletSchema,
    blockradarBaseApiResponseSchema,
    blockradarTransactionSchema,
    blockradarSwapPollRecordSchema,
    classifyBlockradarTransactionStatus,
    GenerateAddressRequestBody,
    generateAddressRequestBodySchema,
    UpdateAddressRequestBody,
    updateAddressRequestBodySchema,
    WithdrawAssetRequestBody,
    withdrawAssetRequestBodySchema,
    withdrawAssetResponseDataSchema,
    withdrawNetworkFeeResponseDataSchema,
    type BlockradarTransactionType,
    SwapQuoteRequestBody,
    SwapQuoteResponseData,
    swapQuoteRequestBodySchema,
    swapQuoteResponseDataSchema,
    ExecuteSwapRequestBody,
    ExecuteSwapResponseData,
    executeSwapRequestBodySchema,
    executeSwapResponseDataSchema,
    virtualAccountResponseData,
    createVirtualAccountDataSchema,
    virtualAccountResponseSchema,
    virtualAccountRequestBody,
    getVirtualAccountDataSchema,
    BlockradarSigningResult,
    blockradarSigningResultSchema,
    blockradarSigningTransactionRecordSchema,
    signAndBroadcastRequestBodySchema,
    signOnlyRequestBodySchema,
} from '@/app/Blockradar/schema';
import { CREATED, OK } from '@/constants/status-codes';
import { transactionType } from 'viem';
import { z } from 'zod';
import {
    isCircuitOpen,
    recordFailure,
    recordSuccess,
} from '@/app/Blockradar/BlockradarCircuitBreaker';
import {
    isGetRequest,
    isWithdrawTransportError,
    WITHDRAW_POST_TIMEOUT_MS,
} from '@/app/Blockradar/withdraw-policy';

export type BlockradarMasterWalletApiClientConstructorParams = {
    baseUrl: string;
    apiKey: string;
    masterWalletId: string;
    walletAddress: string;
    debug?: boolean;
    redis?: Redis;
    /**
     * Extra GET 401/429 retries inside fetch. Runtime default 3. Prepare
     * constructs a client with 0 so the prepare pacer owns every attempt.
     */
    getRateLimitRetries?: number;
};

enum MasterWalletApiResources {
    ADDRESS = 'addresses',
    TRANSACTION = 'transactions',
    SWAPS = 'swaps',
    VIRTUAL_ACCOUNTS = 'virtual-accounts',
}

type SwapLookupRecord = z.infer<typeof blockradarSwapPollRecordSchema>;

const pickReferencedTransaction = <
    T extends { reference?: string | null; type?: string; status?: string },
>(
    records: T[],
    reference: string,
    type: string
): T | null => {
    const matches = records.filter(
        (transaction) =>
            transaction.reference === reference &&
            (transaction.type === type || (type === 'SWAP' && transaction.type == null))
    );
    return (
        matches.find(
            (transaction) =>
                classifyBlockradarTransactionStatus(transaction.status).outcome === 'success'
        ) ??
        matches.find(
            (transaction) =>
                classifyBlockradarTransactionStatus(transaction.status).outcome === 'pending'
        ) ??
        matches[0] ??
        null
    );
};

const recordsForSwapLookup = (
    data: unknown,
    url: string,
    response: { statusCode: number }
): SwapLookupRecord[] => {
    const strict = z.array(blockradarTransactionSchema).safeParse(data);
    if (strict.success) return strict.data;

    const items = Array.isArray(data) ? data : [];
    const recovered = items.flatMap((item) => {
        const parsed = blockradarSwapPollRecordSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
    });
    if (recovered.length > 0) {
        void logger.warn('Blockradar swap-by-reference parse fell back to lenient records', {
            error: strict.error.message,
            recovered: recovered.length,
        });
        return recovered;
    }

    throw new BlockradarMasterWalletApiClientError({
        message: strict.error.message,
        requestUrl: url,
        statusCode: response.statusCode,
        rawJsonResponse: response,
    });
};

class BlockradarMasterWalletApiClient {
    private readonly baseUrl: string;
    private readonly apiKey: string;
    private readonly masterWalletId: string;
    private readonly debug: boolean = false;
    private readonly redis?: Redis;
    private readonly getRateLimitRetries: number;

    public readonly walletAddress: string;

    constructor(params: BlockradarMasterWalletApiClientConstructorParams) {
        this.baseUrl = params.baseUrl;
        this.apiKey = params.apiKey;
        this.masterWalletId = params.masterWalletId;
        this.walletAddress = params.walletAddress;
        this.debug = params.debug || false;
        this.redis = params.redis;
        const retries = params.getRateLimitRetries;
        this.getRateLimitRetries =
            retries == null || !Number.isFinite(retries) ? 3 : Math.max(0, Math.floor(retries));
    }

    private cacheKey(method: string, ...parts: string[]): string {
        return `blockradar:${this.masterWalletId}:${method}:${parts.join(':')}`;
    }

    private async withCache<T>(key: string, ttlSeconds: number, fn: () => Promise<T>): Promise<T> {
        if (!this.redis) return fn();
        const cached = await this.redis.get(key);
        if (cached) return JSON.parse(cached) as T;
        const result = await fn();
        await this.redis.setex(key, ttlSeconds, JSON.stringify(result));
        return result;
    }

    private async invalidateCache(...keys: string[]): Promise<void> {
        if (!this.redis || keys.length === 0) return;
        await this.redis.del(...keys);
    }

    public async generateAddress(params: GenerateAddressRequestBody) {
        const bodyPayload = generateAddressRequestBodySchema.parse(params);
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);

        const response = await this.fetch(addressResourceUrl, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: addressResourceUrl,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        const generatedAddressData = blockradarAddressSchema.safeParse(response.data);

        if (!generatedAddressData.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: generatedAddressData.error.message,
                requestUrl: addressResourceUrl,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        return generatedAddressData.data;
    }

    public async getAddress(addressId: string, options: { bypassCache?: boolean } = {}) {
        const key = this.cacheKey('address', addressId);
        const load = async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}/${addressId}`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarAddressSchema.safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            return validatedData.data;
        };
        if (!options.bypassCache) return this.withCache(key, 300, load);
        const result = await load();
        if (this.redis) await this.redis.setex(key, 300, JSON.stringify(result));
        return result;
    }

    public async getMasterWallet(options: { bypassCache?: boolean } = {}) {
        const key = this.cacheKey('master-wallet');
        const load = async () => {
            const url = `${this.baseUrl}/wallets/${this.masterWalletId}`;
            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarMasterWalletSchema.safeParse(response.data);
            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }
            return validatedData.data;
        };

        return options.bypassCache ? load() : this.withCache(key, 300, load);
    }

    public async searchAddressByMetadata(metadata: Record<string, unknown>) {
        const encodedMetadata = encodeURIComponent(JSON.stringify(metadata));
        const key = this.cacheKey('addrMeta', encodedMetadata);
        return this.withCache(key, 120, async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}?metadata=${encodedMetadata}`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = z.array(blockradarAddressSchema).safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const targetAddress = validatedData.data[0];
            return targetAddress ?? null;
        });
    }

    public async getBalances(addressId: string) {
        const key = this.cacheKey('balances', addressId);
        return this.withCache(key, 30, async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}/${addressId}/balances`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarAddressBalancesSchema.safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            return validatedData.data;
        });
    }

    public async getAddressTransactions(
        addressId: string,
        params: { page?: number; pageSize?: number } = {}
    ) {
        const { page = 1, pageSize = 10 } = params;
        const key = this.cacheKey('addrTxs', addressId, String(page), String(pageSize));
        return this.withCache(key, 60, async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}/${addressId}/transactions?page=${page}&pageSize=${pageSize}`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = z.array(blockradarTransactionSchema).safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            return validatedData.data;
        });
    }

    public async getMasterWalletTransactions(params: { page?: number; pageSize?: number } = {}) {
        const { page = 1, pageSize = 10 } = params;
        const key = this.cacheKey('master-wallet-transactions', String(page), String(pageSize));
        return this.withCache(key, 60, async () => {
            const url = `${this.baseUrl}/wallets/${this.masterWalletId}/transactions?page=${page}&pageSize=${pageSize}`;
            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = z
                .array(blockradarSigningTransactionRecordSchema)
                .safeParse(response.data);
            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }
            return validatedData.data;
        });
    }

    public async getBalance(
        addressId: string,
        assetId: string,
        options: { bypassCache?: boolean } = {}
    ) {
        const key = this.cacheKey('balance', addressId, assetId);
        const load = async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}/${addressId}/balance?assetId=${assetId}`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarAddressBalanceSchema.safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            return validatedData.data;
        };
        return options.bypassCache ? load() : this.withCache(key, 30, load);
    }

    public async getMasterWalletBalance(assetId: string, options: { bypassCache?: boolean } = {}) {
        const key = this.cacheKey('master-wallet-balance', assetId);
        const load = async () => {
            const url = `${this.baseUrl}/wallets/${this.masterWalletId}/balance?assetId=${assetId}`;
            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarAddressBalanceSchema.safeParse(response.data);
            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }
            return validatedData.data;
        };

        return options.bypassCache ? load() : this.withCache(key, 30, load);
    }

    public async getTransaction(transactionId: string) {
        const key = this.cacheKey('tx', transactionId);
        return this.withCache(key, 300, async () => {
            const transactionResourceUrl = this.getResourceUrl(
                MasterWalletApiResources.TRANSACTION
            );
            const url = `${transactionResourceUrl}/${transactionId}`;

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = blockradarTransactionSchema.safeParse(response.data);

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            return validatedData.data;
        });
    }

    public async getTransactionByHash(
        transactionHash: string,
        targetTransactionType?: BlockradarTransactionType
    ) {
        const key = this.cacheKey(
            'txHash',
            transactionHash.toLowerCase(),
            targetTransactionType ?? ''
        );

        const processId = `lookup_${transactionHash}_${transactionType ?? ''}`;

        return this.withCache(key, 120, async () => {
            const transactionResourceUrl = this.getResourceUrl(
                MasterWalletApiResources.TRANSACTION
            );
            const url = transactionResourceUrl + `?hash=${transactionHash}`;

            const logParams = {
                transactionHash,
                targetTransactionType,
                transactionResourceUrl,
                url,
            };

            void logger.info('Transaction lookup - params', {
                logParams,
                processId,
            });

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'GET',
            });

            void logger.info('Transaction lookup - API response', {
                response,
                processId,
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const validatedData = z.array(blockradarTransactionSchema).safeParse(response.data);

            void logger.info('Transaction lookup - Validation result', {
                isValidated: validatedData.success,
                processId,
                data: validatedData.data,
                error: validatedData.error,
            });

            if (!validatedData.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: validatedData.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                });
            }

            const targetTransaction = validatedData.data.find(
                (transaction) =>
                    transaction.hash?.toLowerCase() === transactionHash.toLowerCase() &&
                    (targetTransactionType ? transaction.type === targetTransactionType : true)
            );

            void logger.info('Transaction lookup - Target transaction', {
                processId,
                targetTransaction,
            });

            return targetTransaction ?? null;
        });
    }

    public async updateAddress(addressId: string, params: UpdateAddressRequestBody) {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        const url = `${addressResourceUrl}/${addressId}`;

        const bodyPayload = updateAddressRequestBodySchema.parse(params);

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'PATCH',
            body: JSON.stringify(bodyPayload),
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        const updatedAddressData = blockradarAddressSchema.safeParse(response.data);

        if (!updatedAddressData.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: updatedAddressData.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        await this.invalidateCache(this.cacheKey('address', addressId));

        return updatedAddressData.data;
    }

    public async getTransactionByReference(reference: string) {
        const transactionResourceUrl = this.getResourceUrl(MasterWalletApiResources.TRANSACTION);
        const url = `${transactionResourceUrl}?reference=${encodeURIComponent(reference)}`;

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'GET',
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        const validatedData = z.array(blockradarTransactionSchema).safeParse(response.data);

        if (!validatedData.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: validatedData.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        return pickReferencedTransaction(validatedData.data, reference, 'WITHDRAW');
    }

    public async getSwapByReference(reference: string) {
        const transactionResourceUrl = this.getResourceUrl(MasterWalletApiResources.TRANSACTION);
        const url = `${transactionResourceUrl}?reference=${encodeURIComponent(reference)}`;

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'GET',
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
            });
        }

        return pickReferencedTransaction(
            recordsForSwapLookup(response.data, url, response),
            reference,
            'SWAP'
        );
    }

    public async withdraw(addressId: string, params: WithdrawAssetRequestBody) {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        const url = `${addressResourceUrl}/${addressId}/withdraw`;

        const bodyPayload = withdrawAssetRequestBodySchema.parse(params);

        try {
            return await this.postWithdraw(addressId, url, bodyPayload);
        } catch (error) {
            if (isWithdrawTransportError(error) && bodyPayload.reference) {
                const recovered = await this.findExistingWithdrawByReference(bodyPayload.reference);
                if (recovered) {
                    return recovered;
                }
            }
            throw error;
        }
    }

    private async findExistingWithdrawByReference(reference: string) {
        let existing;
        try {
            existing = await this.getTransactionByReference(reference);
        } catch (error) {
            void logger.warn('Blockradar withdraw reference lookup failed', {
                reference,
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
        if (!existing) {
            return null;
        }
        return this.hydrateWithdrawResponse(existing);
    }

    private hydrateWithdrawResponse(
        transaction: z.infer<typeof blockradarTransactionSchema>
    ): z.infer<typeof withdrawAssetResponseDataSchema> {
        const parsed = withdrawAssetResponseDataSchema.safeParse({
            ...transaction,
            wallet: { id: this.masterWalletId },
        });
        if (!parsed.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: parsed.error.message,
                requestUrl: this.getResourceUrl(MasterWalletApiResources.TRANSACTION),
                statusCode: OK,
                rawJsonResponse: transaction,
            });
        }
        return parsed.data;
    }

    private async postWithdraw(
        addressId: string,
        url: string,
        bodyPayload: WithdrawAssetRequestBody
    ) {
        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
            signal: AbortSignal.timeout(WITHDRAW_POST_TIMEOUT_MS),
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = withdrawAssetResponseDataSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const balancesKey = this.cacheKey('balances', addressId);
        const keysToDelete = [balancesKey];
        if (this.redis) {
            const balancePattern = this.cacheKey('balance', addressId, '*');
            const matchedKeys = await this.redis.keys(balancePattern);
            keysToDelete.push(...matchedKeys);
        }
        await this.invalidateCache(...keysToDelete);

        return responseDataValidation.data;
    }

    public async signAndBroadcast(
        addressId: string,
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ): Promise<BlockradarSigningResult> {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        const url = `${addressResourceUrl}/${addressId}/signing/broadcast`;

        const bodyPayload = signAndBroadcastRequestBodySchema.parse({
            transaction: transactionXdr,
            reference,
            metadata,
        });

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        const successCodes = [OK, CREATED];
        if (!successCodes.includes(response.statusCode)) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = blockradarSigningResultSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    public async signMasterAndBroadcast(
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ): Promise<BlockradarSigningResult> {
        const url = `${this.baseUrl}/wallets/${this.masterWalletId}/signing/broadcast`;
        const bodyPayload = signAndBroadcastRequestBodySchema.parse({
            transaction: transactionXdr,
            reference,
            metadata,
        });
        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        if (![OK, CREATED].includes(response.statusCode)) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const validatedData = blockradarSigningResultSchema.safeParse(response.data);
        if (!validatedData.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: validatedData.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }
        return validatedData.data;
    }

    public async signOnly(
        addressId: string,
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ): Promise<BlockradarSigningResult> {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        const url = `${addressResourceUrl}/${addressId}/signing/transaction`;

        const bodyPayload = signOnlyRequestBodySchema.parse({
            transaction: transactionXdr,
            reference,
            metadata,
        });

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        const successCodes = [OK, CREATED];
        if (!successCodes.includes(response.statusCode)) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = blockradarSigningResultSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    public async getWithdrawNetworkFee(
        addressId: string,
        params: Pick<WithdrawAssetRequestBody, 'amount' | 'address' | 'assetId'>
    ) {
        const key = this.cacheKey(
            'network-fee',
            addressId,
            params.assetId,
            params.amount,
            params.address
        );
        return this.withCache(key, 60, async () => {
            const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
            const url = `${addressResourceUrl}/${addressId}/withdraw/network-fee`;

            const bodyPayload = withdrawAssetRequestBodySchema
                .pick({
                    amount: true,
                    assetId: true,
                    address: true,
                })
                .parse(params);

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'POST',
                body: JSON.stringify(bodyPayload),
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                    requestData: bodyPayload,
                });
            }

            const responseDataValidation = withdrawNetworkFeeResponseDataSchema.safeParse(
                response.data
            );

            if (!responseDataValidation.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: responseDataValidation.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                    requestData: bodyPayload,
                });
            }

            return responseDataValidation.data;
        });
    }

    public async getSwapQuote(
        addressId: string,
        params: SwapQuoteRequestBody
    ): Promise<SwapQuoteResponseData> {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        return this.fetchSwapQuote(
            `${addressResourceUrl}/${addressId}/swaps/quote`,
            addressId,
            params
        );
    }

    public async getMasterWalletSwapQuote(
        params: SwapQuoteRequestBody
    ): Promise<SwapQuoteResponseData> {
        const swapsResourceUrl = this.getResourceUrl(MasterWalletApiResources.SWAPS);
        return this.fetchSwapQuote(`${swapsResourceUrl}/quote`, 'master-wallet', params);
    }

    private async fetchSwapQuote(
        url: string,
        cacheScope: string,
        params: SwapQuoteRequestBody
    ): Promise<SwapQuoteResponseData> {
        const key = this.cacheKey(
            'swap-quote',
            cacheScope,
            params.fromAssetId,
            params.toAssetId,
            params.amount,
            params.amountSide ?? 'source',
            params.order ?? 'RECOMMENDED',
            params.gasMode ?? 'standard'
        );
        return this.withCache(key, 30, async () => {
            const bodyPayload = swapQuoteRequestBodySchema.parse(params);

            const response = await this.fetch(url, {
                headers: this.headers,
                method: 'POST',
                body: JSON.stringify(bodyPayload),
            });

            if (response.statusCode !== OK) {
                throw new BlockradarMasterWalletApiClientError({
                    message: response.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                    requestData: bodyPayload,
                });
            }

            const responseDataValidation = swapQuoteResponseDataSchema.safeParse(response.data);

            if (!responseDataValidation.success) {
                throw new BlockradarMasterWalletApiClientError({
                    message: responseDataValidation.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                    requestData: bodyPayload,
                });
            }

            return responseDataValidation.data;
        });
    }

    public async executeAddressSwapTransaction(
        addressId: string,
        params: ExecuteSwapRequestBody
    ): Promise<ExecuteSwapResponseData> {
        const addressResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);
        const url = `${addressResourceUrl}/${addressId}/swaps/execute`;

        const bodyPayload = executeSwapRequestBodySchema.parse(params);

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = executeSwapResponseDataSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    public async executeMasterWalletSwap(
        params: ExecuteSwapRequestBody
    ): Promise<ExecuteSwapResponseData> {
        const swapsResourceUrl = this.getResourceUrl(MasterWalletApiResources.SWAPS);

        const url = `${swapsResourceUrl}/execute`;
        const bodyPayload = executeSwapRequestBodySchema.parse(params);

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify(bodyPayload),
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = executeSwapResponseDataSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    public async createVirtualAccount(
        params: virtualAccountRequestBody
    ): Promise<virtualAccountResponseData> {
        const virtualAccountsResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);

        const address_id = params.addressId;

        const url = `${virtualAccountsResourceUrl}/${address_id}/virtual-accounts`;

        const bodyPayload = createVirtualAccountDataSchema.parse(params);

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'POST',
            body: JSON.stringify({
                firstname: bodyPayload.firstName,
                lastname: bodyPayload.lastName,
                email: bodyPayload.email,
            }),
        });

        const successCodes = [OK, CREATED];
        if (!successCodes.includes(response.statusCode)) {
            await logger.error(`BlockradarMasterWalletApiClientError: ${response.message}`, {
                responseMessage: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });

            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = virtualAccountResponseSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            await logger.error(
                `BlockradarMasterWalletApiClientError: ${responseDataValidation.error.message}`,
                {
                    validationError: responseDataValidation.error.message,
                    requestUrl: url,
                    statusCode: response.statusCode,
                    rawJsonResponse: response,
                    requestData: bodyPayload,
                }
            );

            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    public async getVirtualAccount(params: {
        addressId: string;
    }): Promise<virtualAccountResponseData> {
        const virtualAccountsResourceUrl = this.getResourceUrl(MasterWalletApiResources.ADDRESS);

        const url = `${virtualAccountsResourceUrl}/${params.addressId}/virtual-accounts`;
        const bodyPayload = getVirtualAccountDataSchema.parse(params);

        const response = await this.fetch(url, {
            headers: this.headers,
            method: 'GET',
        });

        if (response.statusCode !== OK) {
            throw new BlockradarMasterWalletApiClientError({
                message: response.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        const responseDataValidation = virtualAccountResponseSchema.safeParse(response.data);

        if (!responseDataValidation.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: responseDataValidation.error.message,
                requestUrl: url,
                statusCode: response.statusCode,
                rawJsonResponse: response,
                requestData: bodyPayload,
            });
        }

        return responseDataValidation.data;
    }

    private getResourceUrl(resource: MasterWalletApiResources) {
        return `${this.baseUrl}/wallets/${this.masterWalletId}/${resource}` as const;
    }

    private get headers() {
        return {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
        };
    }

    private async fetch(
        url: string,
        options: RequestInit,
        attempt = 0
    ): Promise<z.infer<typeof blockradarBaseApiResponseSchema>> {
        if (attempt === 0 && (await isCircuitOpen())) {
            throw new BlockradarMasterWalletApiClientError({
                message: 'Blockradar circuit breaker is open — requests temporarily paused',
                requestUrl: url,
                statusCode: 503,
                rawJsonResponse: {},
                requestData: options.body,
                neverSent: true,
            });
        }

        if (this.debug) {
            console.time(`${options.method} [${url}]`);
        }
        const response = await fetch(url, {
            ...options,
            ...(blockradarProxyAgent ? { dispatcher: blockradarProxyAgent } : {}),
        } as RequestInit);

        let responseData = {};

        try {
            const responseText = await response.text();
            try {
                responseData = JSON.parse(responseText);
            } catch (jsonError) {
                responseData = {
                    message: responseText,
                    statusCode: response.status,
                };
            }
        } catch (error) {
            responseData = {
                message: 'Failed to read response text',
                statusCode: response.status,
            };
        }

        if (this.debug) {
            console.timeEnd(`${options.method} [${url}]`);
        }

        // Blockradar returns 401 when rate-limited (in addition to the standard 429).
        // Never retry a non-GET: withdraw POST is not idempotent, and a 401/429
        // retry re-sends the debit.
        const isRateLimited = response.status === 429 || response.status === 401;
        const retryAfterMs = parseRetryAfterHeader(
            typeof response.headers?.get === 'function' ? response.headers.get('retry-after') : null
        );
        if (isRateLimited) {
            const method = typeof options.method === 'string' ? options.method : undefined;
            if (isGetRequest(method) && attempt < this.getRateLimitRetries) {
                const backoffMs = Math.pow(2, attempt) * 500 + Math.random() * 200;
                await new Promise((resolve) => setTimeout(resolve, backoffMs));
                return this.fetch(url, options, attempt + 1);
            }
            await recordFailure();
            const message =
                responseData &&
                typeof responseData === 'object' &&
                typeof (responseData as { message?: unknown }).message === 'string'
                    ? (responseData as { message: string }).message
                    : `Blockradar rate limited (${response.status})`;
            throw new BlockradarMasterWalletApiClientError({
                message,
                requestUrl: url,
                statusCode: response.status,
                rawJsonResponse: responseData,
                requestData: options.body,
                retryAfterMs: retryAfterMs ?? undefined,
            });
        } else {
            await recordSuccess();
        }

        const validatedData = blockradarBaseApiResponseSchema.safeParse(responseData);

        if (!validatedData.success) {
            throw new BlockradarMasterWalletApiClientError({
                message: validatedData.error.message,
                requestUrl: url,
                statusCode: response.status,
                rawJsonResponse: responseData,
                requestData: options.body,
                retryAfterMs: retryAfterMs ?? undefined,
            });
        }

        return validatedData.data;
    }
}

export default BlockradarMasterWalletApiClient;
