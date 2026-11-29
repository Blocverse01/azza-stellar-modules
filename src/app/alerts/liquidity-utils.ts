export type ProviderPriority = 'hot' | 'warm' | 'cold';

export interface ProviderThreshold {
    ngnThreshold?: number;
    usdThreshold?: number;
    kesThreshold?: number;
    ghsThreshold?: number;
    ugxThreshold?: number;
    rwfThreshold?: number;
    xofThreshold?: number;
    usdtThreshold?: number;
    usdcThreshold?: number;
    priority: ProviderPriority;
}

export const checkProviderLowLiquidity = (
    balance: unknown,
    threshold: ProviderThreshold
): boolean => {
    const currencyBalances =
        typeof balance === 'object' && balance !== null
            ? (balance as Record<string, unknown>)
            : null;

    if (threshold.ngnThreshold && typeof balance === 'number' && balance < threshold.ngnThreshold) {
        return true;
    }

    const balanceFields: Array<[keyof ProviderThreshold, string]> = [
        ['ngnThreshold', 'ngnBalance'],
        ['usdThreshold', 'usdBalance'],
        ['kesThreshold', 'balance'],
        ['ghsThreshold', 'ghsBalance'],
        ['ugxThreshold', 'ugxBalance'],
        ['rwfThreshold', 'rwfBalance'],
        ['xofThreshold', 'xofBalance'],
        ['usdtThreshold', 'usdtBalance'],
        ['usdcThreshold', 'usdcBalance'],
    ];

    return balanceFields.some(([thresholdKey, balanceKey]) => {
        const configuredThreshold = threshold[thresholdKey];
        const currentBalance = currencyBalances?.[balanceKey];
        return (
            typeof configuredThreshold === 'number' &&
            typeof currentBalance === 'number' &&
            currentBalance < configuredThreshold
        );
    });
};
