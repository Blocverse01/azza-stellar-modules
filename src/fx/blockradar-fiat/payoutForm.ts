import { z } from 'zod';
import { bareSubdivisionCode, type BlockradarFiatCurrency } from './payout';
import {
    assertMatchesSchema,
    pruneToSchema,
    schemaForPaymentMethod,
    type JsonSchema,
} from './paymentMethodSchema';
import { defaultPaymentMethodType, type PayoutPaymentMethodType } from './paymentMethods';

type Option = { id: string; title: string };

const US_STATES: Array<[string, string]> = [
    ['AL', 'Alabama'],
    ['AK', 'Alaska'],
    ['AZ', 'Arizona'],
    ['AR', 'Arkansas'],
    ['CA', 'California'],
    ['CO', 'Colorado'],
    ['CT', 'Connecticut'],
    ['DE', 'Delaware'],
    ['DC', 'District of Columbia'],
    ['FL', 'Florida'],
    ['GA', 'Georgia'],
    ['HI', 'Hawaii'],
    ['ID', 'Idaho'],
    ['IL', 'Illinois'],
    ['IN', 'Indiana'],
    ['IA', 'Iowa'],
    ['KS', 'Kansas'],
    ['KY', 'Kentucky'],
    ['LA', 'Louisiana'],
    ['ME', 'Maine'],
    ['MD', 'Maryland'],
    ['MA', 'Massachusetts'],
    ['MI', 'Michigan'],
    ['MN', 'Minnesota'],
    ['MS', 'Mississippi'],
    ['MO', 'Missouri'],
    ['MT', 'Montana'],
    ['NE', 'Nebraska'],
    ['NV', 'Nevada'],
    ['NH', 'New Hampshire'],
    ['NJ', 'New Jersey'],
    ['NM', 'New Mexico'],
    ['NY', 'New York'],
    ['NC', 'North Carolina'],
    ['ND', 'North Dakota'],
    ['OH', 'Ohio'],
    ['OK', 'Oklahoma'],
    ['OR', 'Oregon'],
    ['PA', 'Pennsylvania'],
    ['RI', 'Rhode Island'],
    ['SC', 'South Carolina'],
    ['SD', 'South Dakota'],
    ['TN', 'Tennessee'],
    ['TX', 'Texas'],
    ['UT', 'Utah'],
    ['VT', 'Vermont'],
    ['VA', 'Virginia'],
    ['WA', 'Washington'],
    ['WV', 'West Virginia'],
    ['WI', 'Wisconsin'],
    ['WY', 'Wyoming'],
];

const CA_PROVINCES: Array<[string, string]> = [
    ['AB', 'Alberta'],
    ['BC', 'British Columbia'],
    ['MB', 'Manitoba'],
    ['NB', 'New Brunswick'],
    ['NL', 'Newfoundland and Labrador'],
    ['NS', 'Nova Scotia'],
    ['NT', 'Northwest Territories'],
    ['NU', 'Nunavut'],
    ['ON', 'Ontario'],
    ['PE', 'Prince Edward Island'],
    ['QC', 'Quebec'],
    ['SK', 'Saskatchewan'],
    ['YT', 'Yukon'],
];

type AddressCurrency = Exclude<BlockradarFiatCurrency, 'GBP'>;

// ISO 3166-2 dropdown ids; the request body strips the country prefix (see `bareSubdivisionCode`).
export const REGION_OPTIONS: Record<AddressCurrency, Option[]> = {
    USD: US_STATES.map(([code, name]) => ({ id: `US-${code}`, title: name })),
    CAD: CA_PROVINCES.map(([code, name]) => ({ id: `CA-${code}`, title: name })),
};

// Values are Blockradar's own PaymentPurpose constants (the CAD schema's enum; USD accepts free text).
export const PAYMENT_PURPOSE_OPTIONS: Option[] = [
    { id: 'Personal Remittance', title: 'Personal remittance' },
    { id: 'Family Maintenance', title: 'Family support' },
    { id: 'Transfer to own account', title: 'Transfer to my own account' },
    { id: 'Payment for Services', title: 'Payment for services' },
    { id: 'Vendor / Contractor Payouts', title: 'Vendor or contractor payout' },
    { id: 'Salary', title: 'Salary' },
    { id: 'Education-related student expenses', title: 'Education expenses' },
    { id: 'Medical Treatment', title: 'Medical treatment' },
    { id: 'Payment of Property Rental', title: 'Rent' },
    { id: 'Payments for imported goods', title: 'Payment for goods' },
];

export const ACCOUNT_TYPE_OPTIONS: Option[] = [
    { id: 'Checking', title: 'Checking' },
    { id: 'Savings', title: 'Savings' },
];

const ids = (options: Option[]) => options.map((option) => option.id) as [string, ...string[]];

// ABA routing numbers carry a 3-7-1 weighted checksum; a typo almost always fails it.
export const isValidRoutingNumber = (value: string): boolean => {
    if (!/^\d{9}$/.test(value)) return false;
    const digits = value.split('').map(Number);
    const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
    return digits.reduce((sum, digit, index) => sum + digit * weights[index], 0) % 10 === 0;
};

const text = (min: number, max: number) =>
    z
        .string()
        .trim()
        .min(min, min === 1 ? 'Required' : `At least ${min} characters`)
        .max(max, `At most ${max} characters`);

const usBankCore = {
    routing_number: z
        .string()
        .trim()
        .refine(isValidRoutingNumber, 'Enter a valid 9-digit routing number'),
    account_number: z
        .string()
        .trim()
        .regex(/^\d{4,17}$/, 'Enter 4–17 digits'),
    account_type: z.enum(ids(ACCOUNT_TYPE_OPTIONS), { error: 'Pick an account type' }),
};

const caBankCore = {
    institution_number: z
        .string()
        .trim()
        .regex(/^\d{3}$/, 'Enter the 3-digit institution number'),
    transit_number: z
        .string()
        .trim()
        .regex(/^\d{5}$/, 'Enter the 5-digit transit number'),
    account_number: z
        .string()
        .trim()
        .regex(/^\d{5,20}$/, 'Enter 5–20 digits'),
    bank_name: z
        .string()
        .trim()
        .max(100, 'At most 100 characters')
        .optional()
        .transform((value) => value || undefined),
};

// ACH limits the combined individual name to 22 characters; Business Name is the same cap.
export const usBankSchema = z
    .object({
        first_name: text(1, 21),
        last_name: text(1, 21),
        ...usBankCore,
    })
    .refine((bank) => bank.first_name.length + bank.last_name.length <= 22, {
        path: ['last_name'],
        message: 'First and last name together must be 22 characters or fewer',
    });

export const usBusinessBankSchema = z.object({
    business_name: text(1, 22),
    ...usBankCore,
});

export const caBankSchema = z.object({
    first_name: text(2, 50),
    last_name: text(2, 50),
    ...caBankCore,
});

export const caBusinessBankSchema = z.object({
    business_name: text(2, 50),
    ...caBankCore,
});

const ukName = (label: string) =>
    text(2, 50).refine((value) => !value.includes('&'), `${label} cannot include &`);

const gbBankCore = {
    sort_code: z
        .string()
        .trim()
        .transform((value) => value.replace(/\D/g, ''))
        .refine((value) => /^\d{6}$/.test(value), 'Enter the 6-digit sort code'),
    account_number: z
        .string()
        .trim()
        .regex(/^\d{5,20}$/, 'Enter 5–20 digits'),
    bank_name: text(1, 100),
    payment_purpose: z.enum(ids(PAYMENT_PURPOSE_OPTIONS), { error: 'Pick a reason' }),
};

export const gbBankSchema = z.object({
    first_name: ukName('First name'),
    last_name: ukName('Last name'),
    ...gbBankCore,
});

export const gbBusinessBankSchema = z.object({
    business_name: ukName('Business name'),
    ...gbBankCore,
});

const POSTAL_CODE: Record<AddressCurrency, { pattern: RegExp; message: string }> = {
    USD: { pattern: /^\d{5}(-\d{4})?$/, message: 'Enter a 5-digit ZIP code' },
    CAD: {
        pattern: /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/,
        message: 'Enter a postal code like K1A 0B1',
    },
};

export const addressSchema = (currency: AddressCurrency) =>
    z.object({
        address: text(3, 70),
        city: text(1, 35),
        state: z.enum(ids(REGION_OPTIONS[currency]), { error: 'Pick a state or province' }),
        post_code: z
            .string()
            .trim()
            .regex(POSTAL_CODE[currency].pattern, POSTAL_CODE[currency].message),
        payment_purpose: z.enum(ids(PAYMENT_PURPOSE_OPTIONS), { error: 'Pick a reason' }),
    });

export type AccountHolderType = 'Individual' | 'Business';
export type UsBank = z.infer<typeof usBankSchema> | z.infer<typeof usBusinessBankSchema>;
export type CaBank = z.infer<typeof caBankSchema> | z.infer<typeof caBusinessBankSchema>;
export type GbBank = z.infer<typeof gbBankSchema> | z.infer<typeof gbBusinessBankSchema>;
export type PayoutBank = UsBank | CaBank | GbBank;
export type PayoutAddress = z.infer<ReturnType<typeof addressSchema>>;

export const isGbBank = (bank: PayoutBank): bank is GbBank => 'sort_code' in bank;

export const bankSchemaFor = (currency: BlockradarFiatCurrency, holder: AccountHolderType) => {
    if (currency === 'USD') return holder === 'Business' ? usBusinessBankSchema : usBankSchema;
    if (currency === 'GBP') return holder === 'Business' ? gbBusinessBankSchema : gbBankSchema;
    return holder === 'Business' ? caBusinessBankSchema : caBankSchema;
};

export const formErrors = (error: z.ZodError): Record<string, string> => {
    const errors: Record<string, string> = {};
    for (const issue of error.issues) {
        const field = issue.path[0];
        if (typeof field === 'string' && !errors[field]) errors[field] = issue.message;
    }
    return errors;
};

const normalizedCanadianPostalCode = (value: string) => {
    const compact = value.replace(/[\s-]/g, '').toUpperCase();
    return `${compact.slice(0, 3)} ${compact.slice(3)}`;
};

export const accountHolderName = (bank: PayoutBank) => {
    if ('business_name' in bank && bank.business_name) return bank.business_name;
    if ('first_name' in bank) return `${bank.first_name} ${bank.last_name}`.trim();
    return '';
};

export type PaymentMethodDataInput =
    | {
          currency: 'USD';
          bank: UsBank;
          address: PayoutAddress;
          paymentMethodType?: PayoutPaymentMethodType;
          accountHolderType?: AccountHolderType;
          schema?: JsonSchema;
      }
    | {
          currency: 'CAD';
          bank: CaBank;
          address: PayoutAddress;
          paymentMethodType?: PayoutPaymentMethodType;
          accountHolderType?: AccountHolderType;
          schema?: JsonSchema;
      }
    | {
          currency: 'GBP';
          bank: GbBank;
          address?: undefined;
          paymentMethodType?: PayoutPaymentMethodType;
          accountHolderType?: AccountHolderType;
          schema?: JsonSchema;
      };

const holderPayload = (payout: PaymentMethodDataInput) => {
    if (payout.accountHolderType === 'Business') {
        return {
            AccountHolderType: 'Business' as const,
            Name: 'business_name' in payout.bank ? payout.bank.business_name : '',
        };
    }
    return {
        AccountHolderType: 'Individual' as const,
        Name: {
            FirstName: 'first_name' in payout.bank ? payout.bank.first_name : '',
            LastName: 'last_name' in payout.bank ? payout.bank.last_name : '',
        },
    };
};

const canonicalPaymentMethodData = (payout: PaymentMethodDataInput) => {
    const holder = holderPayload(payout);
    if (payout.currency === 'USD') {
        return {
            AccountHolderName: holder,
            AccountHolderAddress: {
                Address: payout.address.address,
                City: payout.address.city,
                Country: 'US',
                State: bareSubdivisionCode(payout.address.state),
                PostalCode: payout.address.post_code,
            },
            BankDetails: {
                AccountNumber: payout.bank.account_number,
                BankCode: payout.bank.routing_number,
                AccountType: payout.bank.account_type,
            },
            PaymentPurpose: payout.address.payment_purpose,
        };
    }
    if (payout.currency === 'GBP') {
        return {
            AccountHolderName: holder,
            BankDetails: {
                AccountNumber: payout.bank.account_number,
                SortCode: payout.bank.sort_code,
                BankName: payout.bank.bank_name,
            },
            PaymentPurpose: payout.bank.payment_purpose,
        };
    }
    return {
        AccountHolderName: holder,
        AccountHolderAddress: {
            Address: payout.address.address,
            City: payout.address.city,
            Country: 'CA',
            State: bareSubdivisionCode(payout.address.state),
            PostalCode: normalizedCanadianPostalCode(payout.address.post_code),
        },
        BankDetails: {
            AccountNumber: payout.bank.account_number,
            BankCode: payout.bank.institution_number,
            BranchCode: payout.bank.transit_number,
            ...(payout.bank.bank_name ? { BankName: payout.bank.bank_name } : {}),
        },
        PaymentPurpose: payout.address.payment_purpose,
    };
};

export const buildPaymentMethodData = (payout: PaymentMethodDataInput) => {
    const type = payout.paymentMethodType ?? defaultPaymentMethodType(payout.currency);
    const schema = schemaForPaymentMethod(type, payout.schema, payout.currency);
    const data = pruneToSchema(canonicalPaymentMethodData(payout), schema);
    assertMatchesSchema(data, schema);
    return data as Record<string, unknown>;
};

export const maskAccountNumber = (accountNumber: string) => `•••• ${accountNumber.slice(-4)}`;
