import { SavingsUnavailableError } from '@/fx/savings/shared/errors';

interface SavingsNetworkPolicyInput {
    readonly environment: 'testnet' | 'mainnet';
    readonly mainnetEnabled: boolean;
}

export const assertSavingsNetworkEnabled = ({
    environment,
    mainnetEnabled,
}: SavingsNetworkPolicyInput): void => {
    if (environment === 'mainnet' && !mainnetEnabled) {
        throw new SavingsUnavailableError({
            message: 'Blend savings mainnet activation is not enabled',
        });
    }
};
