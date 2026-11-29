import env from '@/constants/env';
import { TECHNICAL_SUPPORT_NUMBERS } from '@/config/support';
import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';

export type BlockradarPayoutCorridor = 'USD' | 'CAD' | 'GBP';

const FLAGS: Record<BlockradarPayoutCorridor, FeatureFlagKey> = {
    USD: FeatureFlagKey.BLOCKRADAR_USD_PAYOUTS,
    CAD: FeatureFlagKey.BLOCKRADAR_CAD_PAYOUTS,
    GBP: FeatureFlagKey.BLOCKRADAR_GBP_PAYOUTS,
};

export type BlockradarPayoutRolloutConfig = {
    allowlist: readonly string[];
    supportNumbers: readonly string[];
};

export function normalizePhoneDigits(phone: string | null | undefined): string {
    return (phone ?? '').replace(/\D/g, '');
}

export function loadBlockradarPayoutRolloutConfig(
    source: {
        BLOCKRADAR_PAYOUT_ALLOWLIST?: readonly string[];
        TECHNICAL_SUPPORT_NUMBERS?: readonly string[];
    } = env
): BlockradarPayoutRolloutConfig {
    return {
        allowlist: source.BLOCKRADAR_PAYOUT_ALLOWLIST ?? [],
        supportNumbers: source.TECHNICAL_SUPPORT_NUMBERS ?? TECHNICAL_SUPPORT_NUMBERS ?? [],
    };
}

const listed = (digits: string, values: readonly string[]) =>
    digits.length > 0 && values.some((value) => normalizePhoneDigits(value) === digits);

/**
 * Same shape as Talk to Pay: allowlisted phones are in even while the DB flag is off.
 * Technical support numbers are always in. Everyone else is in only when the flag is on
 * and the allowlist is empty.
 */
export function isBlockradarPayoutRolloutAvailable(
    phone: string | null | undefined,
    params: { flagEnabled: boolean; config?: BlockradarPayoutRolloutConfig }
): boolean {
    const config = params.config ?? loadBlockradarPayoutRolloutConfig();
    const digits = normalizePhoneDigits(phone);
    if (listed(digits, config.supportNumbers) || listed(digits, config.allowlist)) return true;
    return params.flagEnabled && config.allowlist.length === 0;
}

export async function isBlockradarPayoutRolloutAvailableFor(
    phone: string | null | undefined,
    currency: BlockradarPayoutCorridor,
    config: BlockradarPayoutRolloutConfig = loadBlockradarPayoutRolloutConfig()
): Promise<boolean> {
    const { default: FeatureFlagService } = await import('@/app/FeatureFlag/FeatureFlagService');
    const flagEnabled = await FeatureFlagService.isFeatureEnabled(FLAGS[currency]).catch(
        () => false
    );
    return isBlockradarPayoutRolloutAvailable(phone, { flagEnabled, config });
}

export async function isBlockradarKycAvailable(
    phone: string | null | undefined,
    config: BlockradarPayoutRolloutConfig = loadBlockradarPayoutRolloutConfig()
): Promise<boolean> {
    for (const currency of ['USD', 'CAD', 'GBP'] as const) {
        if (await isBlockradarPayoutRolloutAvailableFor(phone, currency, config)) return true;
    }
    return false;
}
