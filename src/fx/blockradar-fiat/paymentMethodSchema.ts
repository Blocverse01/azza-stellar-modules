import type { BlockradarFiatCurrency } from './payout';

export type JsonSchema = {
    type?: string;
    properties?: Record<string, JsonSchema>;
    required?: string[];
    additionalProperties?: boolean;
    enum?: unknown[];
    const?: unknown;
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    oneOf?: JsonSchema[];
};

const individualName: JsonSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['FirstName', 'LastName'],
    properties: {
        FirstName: { type: 'string', minLength: 1 },
        LastName: { type: 'string', minLength: 1 },
    },
};

// Live BankAch / BankFedwire / BankLocal (Noah prod schemas): Business Name is a string, not FirstName/LastName.
const businessName: JsonSchema = { type: 'string', minLength: 1 };

const holderBranch = (type: 'Individual' | 'Business', name: JsonSchema): JsonSchema => ({
    type: 'object',
    additionalProperties: false,
    required: ['AccountHolderType', 'Name'],
    properties: {
        AccountHolderType: { type: 'string', const: type },
        Name: name,
    },
});

const holderName = (types: readonly string[]): JsonSchema => {
    const branches = [
        ...(types.includes('Individual') ? [holderBranch('Individual', individualName)] : []),
        ...(types.includes('Business') ? [holderBranch('Business', businessName)] : []),
    ];
    if (branches.length === 1) return branches[0];
    return { oneOf: branches };
};

const address = (country: 'US' | 'CA'): JsonSchema => ({
    type: 'object',
    additionalProperties: false,
    required: ['Address', 'City', 'Country', 'State', 'PostalCode'],
    properties: {
        Address: { type: 'string', minLength: 1 },
        City: { type: 'string', minLength: 1 },
        Country: { type: 'string', enum: [country] },
        State: { type: 'string', minLength: 1 },
        PostalCode: { type: 'string', minLength: 1 },
    },
});

const paymentPurpose: JsonSchema = { type: 'string', minLength: 1 };

// Captured from Noah prod BankAch / BankFedwire / BankLocal form schemas (Blockradar's rails).
// Used when the live requirements endpoint is unreachable. Tests fail if the mapper drifts.
export const FALLBACK_PAYMENT_METHOD_SCHEMAS = {
    BankAch: {
        type: 'object',
        additionalProperties: false,
        required: ['AccountHolderName', 'AccountHolderAddress', 'BankDetails', 'PaymentPurpose'],
        properties: {
            AccountHolderName: holderName(['Individual', 'Business']),
            AccountHolderAddress: address('US'),
            BankDetails: {
                type: 'object',
                additionalProperties: false,
                required: ['AccountNumber', 'BankCode', 'AccountType'],
                properties: {
                    AccountNumber: { type: 'string', minLength: 1 },
                    BankCode: { type: 'string', minLength: 1 },
                    AccountType: { type: 'string', enum: ['Checking', 'Savings'] },
                },
            },
            PaymentPurpose: paymentPurpose,
        },
    },
    BankFedwire: {
        type: 'object',
        additionalProperties: false,
        required: ['AccountHolderName', 'AccountHolderAddress', 'BankDetails', 'PaymentPurpose'],
        properties: {
            AccountHolderName: holderName(['Individual', 'Business']),
            AccountHolderAddress: address('US'),
            BankDetails: {
                type: 'object',
                additionalProperties: false,
                required: ['AccountNumber', 'BankCode'],
                properties: {
                    AccountNumber: { type: 'string', minLength: 1 },
                    BankCode: { type: 'string', minLength: 1 },
                    AccountType: { type: 'string', enum: ['Checking', 'Savings'] },
                },
            },
            PaymentPurpose: paymentPurpose,
        },
    },
    BankLocal: {
        type: 'object',
        additionalProperties: false,
        required: ['AccountHolderName', 'AccountHolderAddress', 'BankDetails', 'PaymentPurpose'],
        properties: {
            AccountHolderName: holderName(['Individual', 'Business']),
            AccountHolderAddress: address('CA'),
            BankDetails: {
                type: 'object',
                additionalProperties: false,
                required: ['AccountNumber', 'BankCode', 'BranchCode'],
                properties: {
                    AccountNumber: { type: 'string', minLength: 1 },
                    BankCode: { type: 'string', minLength: 1 },
                    BranchCode: { type: 'string', minLength: 1 },
                    BankName: { type: 'string', minLength: 1 },
                },
            },
            PaymentPurpose: paymentPurpose,
        },
    },
    BankLocalGbp: {
        type: 'object',
        additionalProperties: false,
        required: ['AccountHolderName', 'BankDetails', 'PaymentPurpose'],
        properties: {
            AccountHolderName: {
                oneOf: [
                    holderBranch('Individual', {
                        type: 'object',
                        additionalProperties: false,
                        required: ['FirstName', 'LastName'],
                        properties: {
                            FirstName: {
                                type: 'string',
                                minLength: 2,
                                maxLength: 50,
                                pattern: '^[^&]+$',
                            },
                            LastName: {
                                type: 'string',
                                minLength: 2,
                                maxLength: 50,
                                pattern: '^[^&]+$',
                            },
                        },
                    }),
                    holderBranch('Business', {
                        type: 'string',
                        minLength: 2,
                        maxLength: 50,
                        pattern: '^[^&]+$',
                    }),
                ],
            },
            BankDetails: {
                type: 'object',
                additionalProperties: false,
                required: ['AccountNumber', 'SortCode', 'BankName'],
                properties: {
                    AccountNumber: { type: 'string', pattern: '^[0-9]{5,20}$' },
                    SortCode: { type: 'string', pattern: '^[0-9]{6}$' },
                    BankName: { type: 'string', minLength: 1 },
                },
            },
            PaymentPurpose: paymentPurpose,
        },
    },
} as const satisfies Record<string, JsonSchema>;

export type FallbackPaymentMethodType = keyof typeof FALLBACK_PAYMENT_METHOD_SCHEMAS;

export const asJsonSchema = (value: unknown): JsonSchema | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as JsonSchema;
};

const fallbackSchemaFor = (type: string, currency?: BlockradarFiatCurrency): JsonSchema => {
    if (type === 'BankLocal' && currency === 'GBP') {
        return FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp;
    }
    return (
        FALLBACK_PAYMENT_METHOD_SCHEMAS[type as FallbackPaymentMethodType] ??
        FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch
    );
};

export const schemaForPaymentMethod = (
    type: string,
    live?: unknown,
    currency?: BlockradarFiatCurrency
): JsonSchema => asJsonSchema(live) ?? fallbackSchemaFor(type, currency);

const holderTypeFromBranch = (schema: JsonSchema | undefined): string[] => {
    const field = schema?.properties?.AccountHolderType;
    if (typeof field?.const === 'string') return [field.const];
    if (Array.isArray(field?.enum))
        return field.enum.filter((value): value is string => typeof value === 'string');
    return [];
};

export const accountHolderTypesFromSchema = (schema: JsonSchema): string[] => {
    const holder = schema.properties?.AccountHolderName;
    if (!holder) return ['Individual'];
    const direct = holderTypeFromBranch(holder);
    if (direct.length > 0) return direct;
    if (holder.oneOf) {
        const types = holder.oneOf.flatMap((branch) => holderTypeFromBranch(branch));
        if (types.length > 0) return [...new Set(types)];
    }
    return ['Individual'];
};

export const schemaAllowsBusiness = (schema: JsonSchema): boolean =>
    accountHolderTypesFromSchema(schema).includes('Business');

const effectiveSchema = (schema: JsonSchema, value: unknown): JsonSchema => {
    if (!schema.oneOf || schema.oneOf.length === 0) return schema;
    const match = schema.oneOf.find((branch) => validateAgainstSchema(value, branch).length === 0);
    return match ?? schema.oneOf[0];
};

export const pruneToSchema = (value: unknown, schema: JsonSchema): unknown => {
    const active = effectiveSchema(schema, value);
    if (!active.properties || value === null || typeof value !== 'object' || Array.isArray(value)) {
        return value;
    }
    const obj = value as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(active.properties)) {
        if (obj[key] === undefined) continue;
        next[key] = pruneToSchema(obj[key], property);
    }
    // Live Noah schemas put Name on allOf/if/then, not properties. Keep undeclared keys unless forbidden.
    if (active.additionalProperties !== false) {
        for (const [key, nested] of Object.entries(obj)) {
            if (key in (active.properties ?? {}) || key in next) continue;
            next[key] = nested;
        }
    }
    return next;
};

export const validateAgainstSchema = (value: unknown, schema: JsonSchema, path = ''): string[] => {
    const label = path || 'value';
    if (schema.oneOf && schema.oneOf.length > 0) {
        const match = schema.oneOf.some(
            (branch) => validateAgainstSchema(value, branch, path).length === 0
        );
        return match ? [] : [`${label} did not match a required shape`];
    }
    if (schema.const !== undefined && value !== schema.const) {
        return [`${label} must be ${String(schema.const)}`];
    }
    if (schema.enum && !schema.enum.includes(value as never)) {
        return [`${label} is not an allowed value`];
    }
    if (schema.type === 'string') {
        if (typeof value !== 'string') return [`${label} must be a string`];
        if (schema.minLength !== undefined && value.length < schema.minLength) {
            return [`${label} is too short`];
        }
        if (schema.maxLength !== undefined && value.length > schema.maxLength) {
            return [`${label} is too long`];
        }
        if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
            return [`${label} is not the right format`];
        }
        return [];
    }
    if (schema.type === 'object' || schema.properties) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return [`${label} must be an object`];
        }
        const obj = value as Record<string, unknown>;
        const errors: string[] = [];
        for (const key of schema.required ?? []) {
            const field = obj[key];
            if (field === undefined || field === null || field === '') {
                errors.push(`${path ? `${path}.` : ''}${key} is required`);
            }
        }
        if (schema.additionalProperties === false) {
            const allowed = new Set(Object.keys(schema.properties ?? {}));
            for (const key of Object.keys(obj)) {
                if (!allowed.has(key))
                    errors.push(`${path ? `${path}.` : ''}${key} is not allowed`);
            }
        }
        for (const [key, property] of Object.entries(schema.properties ?? {})) {
            if (obj[key] === undefined) continue;
            errors.push(
                ...validateAgainstSchema(obj[key], property, path ? `${path}.${key}` : key)
            );
        }
        return errors;
    }
    return [];
};

export class PaymentMethodDataError extends Error {
    constructor(public readonly issues: string[]) {
        super(issues[0] ?? 'Bank details do not match the payout form');
        this.name = 'PaymentMethodDataError';
    }
}

export const assertMatchesSchema = (data: unknown, schema: JsonSchema): void => {
    const issues = validateAgainstSchema(data, schema);
    if (issues.length > 0) throw new PaymentMethodDataError(issues);
};
