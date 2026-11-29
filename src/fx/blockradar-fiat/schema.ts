import { z } from 'zod';

const decimal = z.union([z.string(), z.number()]).transform(String);

export const fiatWithdrawAssetSchema = z.object({
    id: z.string(),
    asset: z.object({ symbol: z.string() }),
});

export const fiatRateSchema = z.object({
    rate: decimal,
    amount: decimal.optional(),
    provider: z.string().nullable().optional(),
    sessionId: z.string(),
    sessionExpiresAt: z.string().nullable().optional(),
});

export const fiatPaymentMethodSchema = z.object({
    id: z.string(),
    paymentMethodType: z.string(),
    fee: decimal.nullable().optional(),
    processingSeconds: z.number().nullable().optional(),
    estimatedArrivalTime: z.number().nullable().optional(),
    minAmount: decimal.nullable().optional(),
    maxAmount: decimal.nullable().optional(),
    supportsPaymentMethodResolution: z.boolean().optional(),
    requirementsRef: z.string().nullable().optional(),
});

export const fiatPaymentMethodsSchema = z.object({
    paymentMethods: z.array(fiatPaymentMethodSchema),
    requirements: z
        .record(z.string(), z.object({ schema: z.record(z.string(), z.unknown()) }))
        .optional(),
});

export const fiatPaymentMethodRequirementsSchema = z.object({
    paymentMethodId: z.string().optional(),
    schema: z.record(z.string(), z.unknown()).optional(),
    metadata: z.unknown().nullable().optional(),
    sessionId: z.string().optional(),
    sessionExpiresAt: z.string().nullable().optional(),
});

// Kept whole: the completed resolution is sent back verbatim as `resolvedPaymentMethod`.
export const fiatResolveSchema = z.object({ status: z.string().optional() }).catchall(z.unknown());

export const fiatQuoteSchema = z.object({
    debitAmount: decimal,
    amountFiat: decimal.optional(),
    deductions: z
        .array(z.object({ amount: decimal.optional() }))
        .nullable()
        .optional(),
    minAmount: decimal.nullable().optional(),
    transactionFee: decimal.nullable().optional(),
    estimatedArrivalTime: z.number().nullable().optional(),
    networkFee: decimal.nullable().optional(),
    networkFeeInUSD: decimal.nullable().optional(),
});

// Bank details live in `beneficiary`/`recipientAddress`; they are not listed, so parsing drops them.
export const fiatTransactionSchema = z.object({
    id: z.string(),
    reference: z.string().nullable().optional(),
    status: z.string(),
    processingStatus: z.string().nullable().optional(),
    processingReason: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    amount: decimal.nullable().optional(),
    currency: z.string().nullable().optional(),
    toCurrency: z.string().nullable().optional(),
    createdAt: z.string().optional(),
});

export const blockradarFiatErrorBodySchema = z
    .object({
        message: z.union([z.string(), z.array(z.string())]).optional(),
        requestId: z.string().optional(),
        code: z.string().optional(),
        details: z.unknown().optional(),
        data: z.unknown().nullable().optional(),
        errors: z.unknown().optional(),
        fields: z.unknown().optional(),
    })
    .passthrough();

const nestedStringCode = (value: unknown): string | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const code = (value as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
};

export const blockradarFiatErrorCode = (body: {
    code?: string;
    details?: unknown;
    data?: unknown;
}): string | undefined =>
    nestedStringCode(body.details) ?? nestedStringCode(body.data) ?? body.code;

export const blockradarFiatErrorDetails = (body: {
    details?: unknown;
    errors?: unknown;
    fields?: unknown;
}): unknown => {
    const nested = {
        ...(body.details !== undefined ? { details: body.details } : {}),
        ...(body.errors !== undefined ? { errors: body.errors } : {}),
        ...(body.fields !== undefined ? { fields: body.fields } : {}),
    };
    const keys = Object.keys(nested);
    if (keys.length === 0) return undefined;
    if (keys.length === 1 && keys[0] === 'details') return nested.details;
    return nested;
};

export type FiatRate = z.infer<typeof fiatRateSchema>;
export type FiatPaymentMethod = z.infer<typeof fiatPaymentMethodSchema>;
export type FiatPaymentMethods = z.infer<typeof fiatPaymentMethodsSchema>;
export type FiatPaymentMethodRequirements = z.infer<typeof fiatPaymentMethodRequirementsSchema>;
export type FiatResolveResult = z.infer<typeof fiatResolveSchema>;
export type FiatQuote = z.infer<typeof fiatQuoteSchema>;
export type FiatTransaction = z.infer<typeof fiatTransactionSchema>;

export type PaymentMethodData = Record<string, unknown>;
