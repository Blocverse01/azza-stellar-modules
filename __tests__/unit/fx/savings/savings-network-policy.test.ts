import { assertSavingsNetworkEnabled } from '@/fx/savings/domain/savings-network-policy';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';

describe('savings network policy', () => {
    it('fails closed on mainnet unless the production gate is enabled', () => {
        expect(() =>
            assertSavingsNetworkEnabled({ environment: 'mainnet', mainnetEnabled: false })
        ).toThrow(SavingsUnavailableError);
    });

    it('allows an explicitly enabled mainnet deployment', () => {
        expect(() =>
            assertSavingsNetworkEnabled({ environment: 'mainnet', mainnetEnabled: true })
        ).not.toThrow();
    });

    it('keeps testnet available without enabling the production gate', () => {
        expect(() =>
            assertSavingsNetworkEnabled({ environment: 'testnet', mainnetEnabled: false })
        ).not.toThrow();
    });
});
