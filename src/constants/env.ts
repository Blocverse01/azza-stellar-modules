import { z } from 'zod';

/**
 * Trimmed environment schema for this extract.
 * The monorepo's env.ts declares roughly 300 keys; only the keys the extracted
 * modules read are kept here, with their original validation rules.
 * Values come from process.env. See .env.example for names only.
 */
const envSchema = z.object({
        BLEND_POOL_ID: z.string().trim().optional().default(''),
        BLEND_SAVINGS_EVM_TREASURY_ADDRESS_ID: z.string().trim().optional().default(''),
        BLEND_SAVINGS_MAINNET_ENABLED: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM: z.string().trim().optional().default(''),
        BLEND_SAVINGS_MAX_WITHDRAWAL_FEE_XLM: z.string().trim().optional().default(''),
        BLEND_SAVINGS_SOLANA_TREASURY_ADDRESS_ID: z.string().trim().optional().default(''),
        BLEND_SAVINGS_STELLAR_TREASURY_ADDRESS_ID: z.string().trim().optional().default(''),
        BLEND_SAVINGS_TRON_TREASURY_ADDRESS_ID: z.string().trim().optional().default(''),
        BLOCKRADAR_API_BASE_URL: z.string().trim().url().default('https://api.blockradar.co/v1'),
        BLOCKRADAR_FLOAT_TOPUP_BUFFER_USDC: z.coerce.number().min(0).default(1),
        BLOCKRADAR_FLOAT_TOPUP_POLL_MS: z.coerce.number().positive().default(5_000),
        BLOCKRADAR_FLOAT_TOPUP_TIMEOUT_MS: z.coerce
            .number()
            .positive()
            .default(20 * 60 * 1000),
        BLOCKRADAR_GAS_BLOCK_PAYOUTS: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        BLOCKRADAR_GAS_CRITICAL_ETH: z.coerce.number().positive().default(0.0001),
        BLOCKRADAR_GAS_MASTER_CRITICAL_ETH: z.coerce.number().positive().default(0.0001),
        BLOCKRADAR_GAS_MASTER_WARN_ETH: z.coerce.number().positive().default(0.001),
        BLOCKRADAR_GAS_WARN_ETH: z.coerce.number().positive().default(0.001),
        BLOCKRADAR_MASTER_WALLET_API_KEY: z.string().trim().nonempty(),
        BLOCKRADAR_PAYOUT_ALLOWLIST: z
            .string()
            .default('')
            .transform((val) =>
                val
                    .split(',')
                    .map((s) => s.replace(/\D/g, ''))
                    .filter(Boolean)
            ),
        BLOCKRADAR_PAYOUT_DETAILS_KEY: z
            .string()
            .trim()
            .optional()
            .transform((value) => value || undefined)
            .refine(
                (value) => !value || /^[a-fA-F0-9]{64}$/.test(value),
                'Must be 64 hex characters'
            ),
        BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY: z
            .string()
            .trim()
            .optional()
            .transform((value) => value || undefined)
            .refine(
                (value) => !value || /^[a-fA-F0-9]{64}$/.test(value),
                'Must be 64 hex characters'
            ),
        BRAILS_GHS_PAYOUT_ALLOWLIST: z.string().default(''),
        EGRESS_PROXY_URL: z.string().trim().url().optional(),
        FE_API_TOKEN: z.string().trim().nonempty(),
        GLOBALSTACK_KES_COLLECTIONS: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        GLOBALSTACK_KES_PAYOUTS: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        GLOBALSTACK_PILOT_ALLOWLIST: z.string().default(''),
        /**
         * Flat KES payout fee GlobalStack charges on M-PESA (and KES bank) offramps.
         * Used at quote time because a live GlobalStack quote needs a beneficiary.
         */
        GLOBALSTACK_ZAR_COLLECTIONS: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        /** Comma-separated phone numbers. Empty = nobody. */
        GLOBALSTACK_ZAR_PAYOUTS: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        LOG_TAIL_SOURCE_TOKEN: z.string().trim().nonempty(),
        LOW_LIQUIDITY_AUTO_REQUEUE_BATCH: z.coerce.number().int().positive().default(10),
        LOW_LIQUIDITY_AUTO_REQUEUE_ENABLED: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        LOW_LIQUIDITY_RETRY_QUOTE_TTL_MINUTES: z.coerce.number().int().positive().default(15),
        LOW_LIQUIDITY_RETRY_RATE_TOLERANCE: z.coerce.number().min(0).max(1).default(0.01),
        NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
        NOMBA_OPS_RESOLUTION_PUBLIC_KEY: z.string().trim().default(''),
        NUVION_ACCOUNT_ID: z.string().default(''),
        NUVION_API_KEY: z.string().default(''),
        NUVION_BASE_URL: z.string().default(''),
        NUVION_ENTITY_ID: z.string().default(''),
        NUVION_WEBHOOK_SECRET: z.string().default(''),
        OFFRAMP_HOT_WALLET_EVM_ID: z.string().trim().optional(),
        OPS_ACTION_SIGNING_PUBLIC_KEY: z.string().trim().default(''),
        PALMPAY_MERCHANT_ID: z.string().trim().nonempty(),
        PARTNER_ADMIN_TOKEN: z.string().trim().default(''),
        PARTNER_DASHBOARD_BASE_URL: z.string().trim().default('https://www.useazza.com'),
        POSTGRES_DATABASE_URL: z.string().trim().nonempty(),
        REDIS_URL: z.string().optional().default('redis://localhost:6379'),
        REVENUE_LEDGER_ENABLED: z
            .enum(['true', 'false'])
            .default('false')
            .transform((data) => data === 'true'),
        SAFEHAVEN_STATIC_ACCOUNTS_ALLOWLIST: z
            .string()
            .default('')
            .transform((val) =>
                val
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
            ),
        SERVER_BASE_URL: z.url().trim().nonempty(),
        SOROBAN_RPC_URL: z.string().trim().url().optional().default(''),
        TALK_TO_PAY_ALLOWLIST: z
            .string()
            .default('')
            .transform((val) =>
                val
                    .split(',')
                    .map((s) => s.replace(/\D/g, ''))
                    .filter(Boolean)
            ),
        TECHNICAL_SUPPORT_NUMBERS: z
            .string()
            .default('')
            .transform((val) =>
                val
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
            ),
        TX_DOCTOR_ADMIN_TOKEN: z.string().trim().default(''),
        WA_PHONE_NUMBER_ID: z.string().trim().default(''),
        WEB3_ENVIRONMENT: z.enum(['testnet', 'mainnet']).default('testnet'),
});

const env = envSchema.parse(process.env);

export default env;
