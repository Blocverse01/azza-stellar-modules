import { z } from 'zod';

export const blockradarBaseApiResponseSchema = z.object({
    statusCode: z.number(),
    message: z.string(),
    data: z.unknown().optional().nullable(),
});

const datesSchema = z.object({
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
});
const blockradarNetworkSchema = z.enum(['testnet', 'mainnet'] as const);
const amlScreeningSchema = z.object({
    message: z.string().optional().nullable(),
    provider: z.string().optional().nullable(),
    status: z.string().optional().nullable(),
});
const BLOCKRADAR_TX_SUCCESS_STATUSES = ['SUCCESS', 'COMPLETED', 'CONFIRMED'] as const;
const BLOCKRADAR_TX_PENDING_STATUSES = [
    'PENDING',
    'PROCESSING',
    'INITIATED',
    'INCOMPLETE',
] as const;
const BLOCKRADAR_TX_FAILED_STATUSES = [
    'FAILED',
    'CANCELLED',
    'CANCELED',
    'EXPIRED',
    'REJECTED',
    'REFUNDED',
] as const;

export type BlockradarTxStatusOutcome = 'success' | 'pending' | 'failed';

export function classifyBlockradarTransactionStatus(raw: string | null | undefined): {
    outcome: BlockradarTxStatusOutcome;
    normalized: string;
    known: boolean;
} {
    const normalized = (raw ?? '').trim().toUpperCase();
    if ((BLOCKRADAR_TX_SUCCESS_STATUSES as readonly string[]).includes(normalized)) {
        return { outcome: 'success', normalized, known: true };
    }
    if ((BLOCKRADAR_TX_FAILED_STATUSES as readonly string[]).includes(normalized)) {
        return { outcome: 'failed', normalized, known: true };
    }
    if ((BLOCKRADAR_TX_PENDING_STATUSES as readonly string[]).includes(normalized)) {
        return { outcome: 'pending', normalized, known: true };
    }
    return { outcome: 'pending', normalized, known: false };
}

const blockradarTransactionStatusSchema = z.enum(['PENDING', 'SUCCESS', 'FAILED'] as const);
const blockradarTransactionTypeSchema = z.enum(['WITHDRAW', 'DEPOSIT', 'SALVAGE', 'SWAP'] as const);

export const blockradarSwapPollRecordSchema = z
    .object({
        id: z.string(),
        status: z.string().optional(),
        confirmed: z.boolean().optional(),
        reference: z.string().nullable().optional(),
        type: z.string().optional(),
        hash: z.string().optional().nullable(),
        assetSweptHash: z.string().optional().nullable(),
    })
    .passthrough();

export const blockradarBlockchainSchema = z
    .object({
        derivationPath: z.string(),
        id: z.string(),
        isActive: z.boolean(),
        isEvmCompatible: z.boolean(),
        logoUrl: z.string().url().optional().nullable(),
        name: z.string(),
        slug: z.string(),
        symbol: z.string(),
        tokenStandard: z.string().optional().nullable(),
    })
    .merge(datesSchema);

const blockradarStellarConfigurationSchema = z.object({
    activated: z.boolean(),
    trustlines: z.array(z.string()).optional(),
    activationTxHash: z.string().nullable().optional(),
});

export const blockradarAddressConfigurationsSchema = z
    .object({
        aml: amlScreeningSchema,
        disableAutoSweep: z.boolean(),
        enableGaslessWithdraw: z.boolean(),
        showPrivateKey: z.boolean(),
        stellar: blockradarStellarConfigurationSchema.optional(),
    })
    .passthrough();

export const blockradarAddressSchema = z
    .object({
        address: z.string(),
        blockchain: blockradarBlockchainSchema.optional(),
        isActive: z.boolean(),
        network: blockradarNetworkSchema,
        id: z.string(),
        name: z.string().nullable(),
        derivationPath: z.string(),
        configurations: blockradarAddressConfigurationsSchema,
        metadata: z.record(z.string(), z.unknown()).nullable(),
    })
    .merge(datesSchema);

// GET /wallets/:walletId returns additional provider-owned fields that are not
// needed by callers here. Keep the required identity and address fields strict
// while allowing Blockradar to add metadata without breaking fee sponsorship.
export const blockradarMasterWalletSchema = z
    .object({
        id: z.string(),
        address: z.string(),
        isActive: z.boolean(),
        network: blockradarNetworkSchema,
        status: z.string(),
    })
    .passthrough();

const blockradarAssetSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        symbol: z.string(),
        decimals: z.number(),
        address: z.string(),
        standard: z.string().optional().nullable(),
        isActive: z.boolean(),
        logoUrl: z.string().url().optional().nullable(),
        network: blockradarNetworkSchema,
        isNative: z.boolean().optional().nullable(),
        blockchain: blockradarBlockchainSchema.optional().nullable(),
    })
    .merge(datesSchema);

export const blockradarAddressBalanceSchema = z.object({
    asset: z.object({
        id: z.string(),
        asset: blockradarAssetSchema,
    }),
    balance: z.string(),
    convertedBalance: z.string(),
});

const blockradarVirtualAccountSchema = z.object({
    id: z.string(),
    type: z.literal('AUTO_FUNDING'),
    label: z.string().nullable(),
    status: z.literal('ACTIVE'),
    bankCode: z.string(),
    bankName: z.string(),
    currency: z.literal('NGN'),
    isActive: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    reference: z.string(),
    accountName: z.string(),
    accountNumber: z.string(),
});

export const blockradarAddressBalancesSchema = z.array(blockradarAddressBalanceSchema);

const commonTransactionFieldsSchema = z.object({
    amlScreening: amlScreeningSchema.optional().nullable(),
    amount: z.string(),
    amountPaid: z.string(),
    asset: blockradarAssetSchema,
    assetSwept: z.boolean().optional().nullable(),
    assetSweptAmount: z.string().optional().nullable(),
    assetSweptAt: z.string().optional().nullable(),
    assetSweptGasFee: z.string().optional().nullable(),
    assetSweptHash: z.string().optional().nullable(),
    assetSweptRecipientAddress: z.string().optional().nullable(),
    assetSweptResponse: z.string().optional().nullable(),
    assetSweptSenderAddress: z.string().optional().nullable(),
    blockHash: z.string().optional().nullable(),
    blockNumber: z.number().optional().nullable(),
    blockchain: blockradarBlockchainSchema,
    chainId: z.number().optional().nullable(),
    confirmations: z.number().optional().nullable(),
    confirmed: z.boolean(),
    currency: z.string().optional().nullable(),
    fee: z.string().optional().nullable(),
    gasFee: z.string().optional().nullable(),
    gasPrice: z.string().optional().nullable(),
    convertedGasFee: z.number().optional().nullable(),
    gasUsed: z.string().optional().nullable(),
    hash: z.string().optional().nullable(),
    id: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional().nullable(),
    network: blockradarNetworkSchema,
    note: z.string().optional().nullable(),
    reason: z.string().optional().nullable(),
    recipientAddress: z.string(),
    senderAddress: z.string(),
    status: blockradarTransactionStatusSchema,
    tokenAddress: z.string().optional().nullable(),
    type: blockradarTransactionTypeSchema,
    reference: z.string().optional().nullable(),
});

export const blockradarTransactionSchema = commonTransactionFieldsSchema
    .omit({
        assetSweptResponse: true,
        tokenAddress: true,
    })
    .extend({
        address: blockradarAddressSchema.optional().nullable(),
    })
    .merge(datesSchema);

/////////////////////////
// Request payloads
/////////////////////////
export const generateAddressRequestBodySchema = z.object({
    disableAutoSweep: z.boolean().optional(),
    enableGaslessWithdraw: z.boolean().optional(),
    name: z.string().optional(),
    showPrivateKey: z.boolean().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});
export const updateAddressRequestBodySchema = z.object({
    disableAutoSweep: z.boolean().optional(),
    enableGaslessWithdraw: z.boolean().optional(),
    isActive: z.boolean(),
    name: z.string().optional(),
    showPrivateKey: z.boolean().optional(),
});
export const withdrawAssetRequestBodySchema = z.object({
    address: z.string(),
    amount: z.string(),
    assetId: z.string(),
    reference: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});

//////////////////////
// Responses
//////////////////////
export const withdrawAssetResponseDataSchema = commonTransactionFieldsSchema
    .extend({
        wallet: z.object({ id: z.string() }),
    })
    .merge(datesSchema);
export const withdrawNetworkFeeResponseDataSchema = z.object({
    networkFee: z.string(),
    nativeBalance: z.string(),
    networkFeeInUSD: z.string(),
});

////////////////////////
// Webhook Payload
////////////////////////
const transactionWebhookDataSchema = z.object({
    id: z.string(),
    reference: z.string(),
    senderAddress: z.string(),
    recipientAddress: z.string(),
    amount: z.string(),
    amountPaid: z.string(),
    network: blockradarNetworkSchema,
    metadata: z.record(z.string(), z.unknown()).nullable(),
    asset: blockradarAssetSchema,
    address: blockradarAddressSchema.optional().nullable(),
    blockchain: blockradarBlockchainSchema.optional().nullable(),
    virtualAccount: blockradarVirtualAccountSchema.optional().nullable(),
    amountUSD: z.string().optional(),
    rateUSD: z.string().optional(),
    hash: z.string(),
    note: z.string().optional().nullable(),
});

const transactionWebhookPayloadSchema = z.discriminatedUnion('event', [
    z.object({ event: z.literal('deposit.success'), data: transactionWebhookDataSchema }),
    z.object({ event: z.literal('withdraw.success'), data: transactionWebhookDataSchema }),
    z.object({ event: z.literal('withdraw.failed'), data: transactionWebhookDataSchema }),
    z.object({ event: z.literal('withdraw.cancelled'), data: transactionWebhookDataSchema }),
    z.object({ event: z.literal('swap.success'), data: transactionWebhookDataSchema }),
    z.object({ event: z.literal('swap.failed'), data: transactionWebhookDataSchema }),
]);

const signedWebhookDataSchema = z
    .object({
        id: z.string(),
        reference: z.string(),
        hash: z.string().nullable().optional(),
        status: blockradarTransactionStatusSchema.optional(),
        signedTransaction: z.string().nullable().optional(),
        metadata: z.record(z.string(), z.unknown()).nullable().optional(),
        network: blockradarNetworkSchema.optional(),
        reason: z.string().nullable().optional(),
    })
    .passthrough();

export const blockradarWebhookPayloadSchema = z.union([
    transactionWebhookPayloadSchema,
    z.discriminatedUnion('event', [
        z.object({ event: z.literal('signed.success'), data: signedWebhookDataSchema }),
        z.object({ event: z.literal('signed.failed'), data: signedWebhookDataSchema }),
    ]),
]);

const autoFundingSchema = z.object({
    senderBankName: z.string(),
    senderAccountName: z.string(),
    senderAccountNumber: z.string(),
});

export const metadataSchema = z.object({
    autoFunding: autoFundingSchema,
});

export const swapGasModeSchema = z.enum(['standard', 'gasless']);
export const swapOrderSchema = z.enum(['FASTEST', 'CHEAPEST', 'RECOMMENDED', 'NO_SLIPPAGE']);

export const swapQuoteRequestBodySchema = z.object({
    fromAssetId: z.string().nonempty(),
    toAssetId: z.string().nonempty(),
    amount: z.string(),
    recipientAddress: z.string().optional(),
    amountSide: z.enum(['source', 'target']).optional(),
    order: swapOrderSchema.optional(),
    gasMode: swapGasModeSchema.optional(),
});

export const swapQuoteResponseDataSchema = z.object({
    amount: z.string(),
    estimatedArrivalTime: z.number(),
    networkFee: z.string(),
    rate: z.string(),
    // On a gasless swap Blockradar takes the network fee from the source token and reports it here.
    executionSummary: z
        .object({ inputTokenFeeAmount: z.union([z.string(), z.number()]).optional().nullable() })
        .passthrough()
        .optional()
        .nullable(),
});

export const executeSwapRequestBodySchema = swapQuoteRequestBodySchema.extend({
    reference: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional().nullable(),
});
export const executeSwapResponseDataSchema = z.object({
    amount: z.string(),
    blockHash: z.string().optional().nullable(),
    blockNumber: z.number().optional().nullable(),
    blockchain: blockradarBlockchainSchema,
    confirmations: z.number().optional().nullable(),
    confirmed: z.boolean(),
    hash: z.string().optional().nullable(),
    id: z.string(),
    status: blockradarTransactionStatusSchema,
    rate: z.string(),
    toAmount: z.string(),
    network: blockradarNetworkSchema,
    type: blockradarTransactionTypeSchema,
});

export const signAndBroadcastRequestBodySchema = z.object({
    transaction: z.string(), // base64-encoded Soroban transaction XDR
    reference: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});
export type SignAndBroadcastRequestBody = z.infer<typeof signAndBroadcastRequestBodySchema>;

// signOnly takes the identical request shape.
export const signOnlyRequestBodySchema = signAndBroadcastRequestBodySchema;
export type SignOnlyRequestBody = z.infer<typeof signOnlyRequestBodySchema>;

// Blockradar returns a larger signed-transaction record. Parse only the fields consumed by
// savings; Zod intentionally discards the remaining provider metadata.
export const blockradarSigningResultSchema = z.object({
    id: z.string(),
    hash: z.string().nullable().optional(),
    status: blockradarTransactionStatusSchema.optional(),
    signedTransaction: z.string().nullable().optional(),
});
export type BlockradarSigningResult = z.infer<typeof blockradarSigningResultSchema>;

// Master-wallet transaction history includes raw-signing records whose amount
// and asset are null. Keep this reconciliation parser separate from ordinary
// deposit/withdraw transaction records, which require monetary fields.
export const blockradarSigningTransactionRecordSchema = z.object({
    id: z.string(),
    reference: z.string().nullable().optional(),
    hash: z.string().nullable().optional(),
    status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'CANCELLED']),
    reason: z.string().nullable().optional(),
    type: z.string(),
});

export const createVirtualAccountDataSchema = z.object({
    addressId: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    userPhoneNumber: z.string(),
});

export const getVirtualAccountDataSchema = z.object({
    userId: z.string(),
});

const customerSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        email: z.string().email(),
        phone: z.string(),
        network: blockradarNetworkSchema,
        status: z.enum(['ACTIVE', 'INACTIVE']),
    })
    .merge(datesSchema);

export const virtualAccountResponseSchema = z
    .object({
        id: z.string(),
        accountName: z.string(),
        accountNumber: z.string(),
        bankCode: z.string(),
        bankName: z.string(),
        currency: z.string(),
        reference: z.string(),
        type: z.enum(['AUTO_FUNDING']),
        status: z.enum(['ACTIVE', 'INACTIVE']),
        isActive: z.boolean(),
        address: blockradarAddressSchema,
        customer: customerSchema,
        wallet: z.object({ id: z.string() }),
    })
    .merge(datesSchema);

//////////////////////
// Types
//////////////////////
export type GenerateAddressRequestBody = z.infer<typeof generateAddressRequestBodySchema>;
export type UpdateAddressRequestBody = z.infer<typeof updateAddressRequestBodySchema>;
export type WithdrawAssetRequestBody = z.infer<typeof withdrawAssetRequestBodySchema>;
export type BlockradarWebhookPayload = z.infer<typeof blockradarWebhookPayloadSchema>;
export type BlockradarAddress = z.infer<typeof blockradarAddressSchema>;
export type BlockradarTransactionType = z.infer<typeof blockradarTransactionTypeSchema>;
export type SwapQuoteRequestBody = z.infer<typeof swapQuoteRequestBodySchema>;
export type SwapQuoteResponseData = z.infer<typeof swapQuoteResponseDataSchema>;
export type ExecuteSwapRequestBody = z.infer<typeof executeSwapRequestBodySchema>;
export type ExecuteSwapResponseData = z.infer<typeof executeSwapResponseDataSchema>;
export type virtualAccountRequestBody = z.infer<typeof createVirtualAccountDataSchema>;
export type virtualAccountResponseData = z.infer<typeof virtualAccountResponseSchema>;
