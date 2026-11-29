import { computeDepositReady } from '@/app/AzzaWalletManager/providers/blockradar/deposit-readiness';
import { blockradarAddressSchema, type BlockradarAddress } from '@/app/Blockradar/schema';

const baseConfigurations: BlockradarAddress['configurations'] = {
    aml: { status: 'success', message: null, provider: null },
    disableAutoSweep: true,
    enableGaslessWithdraw: true,
    showPrivateKey: false,
};

describe('computeDepositReady', () => {
    it('is true for a non-Stellar network regardless of stellar config', () => {
        expect(computeDepositReady('Base', baseConfigurations)).toBe(true);
        expect(computeDepositReady('Solana', baseConfigurations)).toBe(true);
        expect(computeDepositReady('Tron', baseConfigurations)).toBe(true);
    });

    it('is true for an activated Stellar address', () => {
        expect(
            computeDepositReady('Stellar', { ...baseConfigurations, stellar: { activated: true } })
        ).toBe(true);
    });

    it('is false for a Stellar address that is not yet activated', () => {
        expect(
            computeDepositReady('Stellar', { ...baseConfigurations, stellar: { activated: false } })
        ).toBe(false);
    });

    it('is false (fail-safe) for a Stellar address with no stellar config', () => {
        expect(computeDepositReady('Stellar', baseConfigurations)).toBe(false);
    });
});

// Guards against the Zod-strips-unknown-keys regression: if configurations.stellar
// were dropped during parsing, the gate would wrongly treat every address as ready.
describe('blockradarAddressSchema retains configurations.stellar', () => {
    const stellarAddressBody = {
        id: '00000000-0000-4000-8000-000000000001',
        address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        name: null,
        isActive: true,
        network: 'testnet',
        derivationPath: "m/44'/148'/170'",
        metadata: { userId: '00000000-0000-4000-8000-000000000002' },
        configurations: {
            aml: {
                status: 'success',
                message: 'Address is not sanctioned',
                provider: 'ofac, fbi, tether, circle',
            },
            stellar: {
                activated: true,
                trustlines: [
                    'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
                    'EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',
                ],
                activationTxHash:
                    '39d364b154a5a0cd5f1e80b16625d900cd6741698f564318419b95a96fda2bec',
            },
            showPrivateKey: false,
            disableAutoSweep: true,
            enableGaslessWithdraw: true,
        },
        createdAt: '2026-08-03T13:04:35.616Z',
        updatedAt: '2026-08-05T11:08:33.211Z',
    };

    it('parses and preserves the stellar activation flag', () => {
        const parsed = blockradarAddressSchema.parse(stellarAddressBody);
        expect(parsed.configurations.stellar?.activated).toBe(true);
        expect(computeDepositReady('Stellar', parsed.configurations)).toBe(true);
    });
});
