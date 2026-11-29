jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { BLOCKRADAR_PAYOUT_ALLOWLIST: [], TECHNICAL_SUPPORT_NUMBERS: ['15555550001'] },
}));

import { describe, expect, it } from '@jest/globals';
import {
    isBlockradarPayoutRolloutAvailable,
    type BlockradarPayoutRolloutConfig,
} from '@/fx/blockradar-fiat/flag';

const config = (
    overrides: Partial<BlockradarPayoutRolloutConfig> = {}
): BlockradarPayoutRolloutConfig => ({
    allowlist: [],
    supportNumbers: ['15555550001'],
    ...overrides,
});

describe('Blockradar payout rollout gate', () => {
    it('lets technical support in while the flag is off and the allowlist is empty', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('+234 800 000 0001', {
                flagEnabled: false,
                config: config(),
            })
        ).toBe(true);
    });

    it('keeps everyone else out when the flag is off and the allowlist is empty', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('15555550100', {
                flagEnabled: false,
                config: config(),
            })
        ).toBe(false);
    });

    it('lets an allowlisted phone in while the flag is off', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('+1 555 555 0100', {
                flagEnabled: false,
                config: config({ allowlist: ['15555550100'] }),
            })
        ).toBe(true);
        expect(
            isBlockradarPayoutRolloutAvailable('15555550101', {
                flagEnabled: false,
                config: config({ allowlist: ['15555550100'] }),
            })
        ).toBe(false);
    });

    it('opens everyone when the flag is on and the allowlist is empty', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('15555550100', {
                flagEnabled: true,
                config: config({ allowlist: [] }),
            })
        ).toBe(true);
    });

    it('keeps a non-allowlisted phone out when the allowlist is set, even if the flag is on', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('15555550100', {
                flagEnabled: true,
                config: config({ allowlist: ['15555550002'] }),
            })
        ).toBe(false);
        expect(
            isBlockradarPayoutRolloutAvailable('15555550002', {
                flagEnabled: true,
                config: config({ allowlist: ['15555550002'] }),
            })
        ).toBe(true);
    });

    it('still lets technical support in when an allowlist is set', () => {
        expect(
            isBlockradarPayoutRolloutAvailable('15555550001', {
                flagEnabled: false,
                config: config({ allowlist: ['15555550100'] }),
            })
        ).toBe(true);
    });
});
