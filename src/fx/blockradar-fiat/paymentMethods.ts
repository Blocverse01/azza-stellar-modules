import type { BlockradarFiatClient, BlockradarFiatCurrency } from './payout';
import type { FiatPaymentMethod } from './schema';
import {
    FALLBACK_PAYMENT_METHOD_SCHEMAS,
    asJsonSchema,
    schemaForPaymentMethod,
    type JsonSchema,
} from './paymentMethodSchema';
import { PAYOUT_ASSET_SYMBOL } from './payout';

export const USD_PAYMENT_METHOD_TYPES = ['BankAch', 'BankFedwire'] as const;
export const CAD_PAYMENT_METHOD_TYPE = 'BankLocal' as const;
export const GBP_PAYMENT_METHOD_TYPE = 'BankLocal' as const;

export type UsdPaymentMethodType = (typeof USD_PAYMENT_METHOD_TYPES)[number];
export type PayoutPaymentMethodType = UsdPaymentMethodType | typeof CAD_PAYMENT_METHOD_TYPE;

export type DiscoveredPaymentMethod = {
    id: string;
    paymentMethodType: PayoutPaymentMethodType;
    fee?: string | null;
    processingSeconds?: number | null;
    estimatedArrivalTime?: number | null;
    minAmount?: number;
    maxAmount?: number;
    schema: JsonSchema;
};

const asMethodType = (value: string): PayoutPaymentMethodType | null => {
    if (value === 'BankAch' || value === 'BankFedwire' || value === 'BankLocal') return value;
    return null;
};

const allowedTypes = (currency: BlockradarFiatCurrency): readonly PayoutPaymentMethodType[] => {
    if (currency === 'USD') return USD_PAYMENT_METHOD_TYPES;
    if (currency === 'GBP') return [GBP_PAYMENT_METHOD_TYPE];
    return [CAD_PAYMENT_METHOD_TYPE];
};

const numeric = (value: string | number | null | undefined): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : undefined;
};

export const methodMeetsAmount = (
    method: Pick<DiscoveredPaymentMethod, 'minAmount' | 'maxAmount'>,
    amount: number | undefined
): boolean => {
    if (amount === undefined) return true;
    if (method.minAmount !== undefined && amount < method.minAmount) return false;
    if (method.maxAmount !== undefined && amount > method.maxAmount) return false;
    return true;
};

export const filterSelectableMethods = (
    methods: DiscoveredPaymentMethod[],
    currency: BlockradarFiatCurrency,
    amount?: number
): DiscoveredPaymentMethod[] => {
    const allowed = new Set(allowedTypes(currency));
    return methods.filter(
        (method) => allowed.has(method.paymentMethodType) && methodMeetsAmount(method, amount)
    );
};

export const methodTitle = (
    type: PayoutPaymentMethodType,
    currency?: BlockradarFiatCurrency
): string => {
    if (type === 'BankAch') return 'ACH';
    if (type === 'BankFedwire') return 'Fedwire';
    return currency === 'GBP' ? 'UK bank' : 'CAD bank';
};

export const arrivalCopy = (
    method: Pick<
        DiscoveredPaymentMethod,
        'paymentMethodType' | 'processingSeconds' | 'estimatedArrivalTime'
    >
): string => {
    const seconds = method.estimatedArrivalTime ?? method.processingSeconds;
    if (seconds == null) {
        return method.paymentMethodType === 'BankFedwire' ? 'same day' : 'about 1 business day';
    }
    if (seconds <= 12 * 3600) return 'same day';
    if (seconds <= 2 * 86400) return 'about 1 business day';
    return `about ${Math.round(seconds / 86400)} business days`;
};

export const feeCopy = (fee: string | number | null | undefined): string | undefined => {
    const amount = numeric(fee);
    if (amount === undefined) return undefined;
    return `fee $${amount.toFixed(amount % 1 === 0 ? 0 : 2)}`;
};

export const methodChoiceLine = (
    method: DiscoveredPaymentMethod,
    currency?: BlockradarFiatCurrency
): string => {
    const fee = feeCopy(method.fee);
    const title = methodTitle(method.paymentMethodType, currency);
    return fee ? `${title}: ${arrivalCopy(method)}, ${fee}` : `${title}: ${arrivalCopy(method)}`;
};

const liveSchemaFor = (
    method: FiatPaymentMethod,
    requirements: Record<string, { schema: Record<string, unknown> }> | undefined
): JsonSchema | undefined => {
    const ref = method.requirementsRef;
    if (ref && requirements?.[ref]?.schema)
        return asJsonSchema(requirements[ref].schema) ?? undefined;
    return undefined;
};

const toDiscovered = (
    method: FiatPaymentMethod,
    schema: JsonSchema
): DiscoveredPaymentMethod | null => {
    const paymentMethodType = asMethodType(method.paymentMethodType);
    if (!paymentMethodType) return null;
    return {
        id: method.id,
        paymentMethodType,
        fee: method.fee,
        processingSeconds: method.processingSeconds,
        estimatedArrivalTime: method.estimatedArrivalTime,
        minAmount: numeric(method.minAmount),
        maxAmount: numeric(method.maxAmount),
        schema,
    };
};

const fallbackFor = (currency: BlockradarFiatCurrency): DiscoveredPaymentMethod[] => {
    if (currency === 'GBP') {
        return [
            {
                id: 'fallback-local-gbp',
                paymentMethodType: 'BankLocal',
                schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp,
            },
        ];
    }
    if (currency === 'CAD') {
        return [
            {
                id: 'fallback-local',
                paymentMethodType: 'BankLocal',
                schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal,
            },
        ];
    }
    return [
        {
            id: 'fallback-ach',
            paymentMethodType: 'BankAch',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch,
        },
    ];
};

type RequirementsClient = Pick<
    BlockradarFiatClient,
    'getAssetId' | 'getRate' | 'getPaymentMethods'
> &
    Partial<Pick<BlockradarFiatClient, 'getPaymentMethodRequirements'>>;

export async function discoverPayoutMethods(
    client: RequirementsClient,
    params: {
        customerId: string;
        currency: BlockradarFiatCurrency;
        probeAmount: string;
        amountSide: 'source' | 'target';
    }
): Promise<DiscoveredPaymentMethod[]> {
    try {
        const assetId = await client.getAssetId(PAYOUT_ASSET_SYMBOL);
        const rate = await client.getRate({
            assetId,
            currency: params.currency,
            amount: params.probeAmount,
            amountSide: params.amountSide,
            customerId: params.customerId,
        });
        const listed = await client.getPaymentMethods(rate.sessionId);
        const discovered: DiscoveredPaymentMethod[] = [];
        for (const method of listed.paymentMethods) {
            const type = asMethodType(method.paymentMethodType);
            if (!type || !allowedTypes(params.currency).includes(type)) continue;
            let live = liveSchemaFor(method, listed.requirements);
            if (!live && client.getPaymentMethodRequirements) {
                const fetched = await client
                    .getPaymentMethodRequirements({
                        sessionId: rate.sessionId,
                        paymentMethod: method.id,
                    })
                    .catch(() => null);
                live = asJsonSchema(fetched?.schema) ?? undefined;
            }
            const row = toDiscovered(method, schemaForPaymentMethod(type, live, params.currency));
            if (row) discovered.push(row);
        }
        if (discovered.length > 0) return discovered;
    } catch {
        // Live discovery is best-effort; the hard-coded fallback keeps today's ACH / local path.
    }
    return fallbackFor(params.currency);
}

export const defaultPaymentMethodType = (
    currency: BlockradarFiatCurrency
): PayoutPaymentMethodType => (currency === 'USD' ? 'BankAch' : 'BankLocal');
