jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        WA_PHONE_NUMBER_ID: 'wa-phone-id',
        BLOCKRADAR_GAS_WARN_ETH: 0.001,
        BLOCKRADAR_GAS_CRITICAL_ETH: 0.0001,
        BLOCKRADAR_GAS_BLOCK_PAYOUTS: false,
    },
}));

const logSync = jest.fn();
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: (...args: unknown[]) => logSync(...args),
}));

jest.mock('@/cache/redis', () => ({
    __esModule: true,
    default: { get: jest.fn(), set: jest.fn() },
}));

jest.mock('@/app/support/whatsapp', () => ({
    sendTechnicalIssueAlert: jest.fn(),
}));

jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/assets', () => ({
    getBlockradarAssetId: jest.fn(() => 'eth-base-asset'),
}));

jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients', () => ({
    getMasterWalletClient: jest.fn(),
    masterWalletApiConfig: {
        Base: { walletAddress: '0x00000000000000000000000000000000a22a0001' },
    },
}));

jest.mock('@/runtime/platform-wallets', () => ({
    peekPlatformAddressId: jest.fn(() => 'offramp-addr-id'),
}));

import { describe, expect, it, jest } from '@jest/globals';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import {
    checkOfframpGasBeforeExecute,
    classifyGasLevel,
    classifyOfframpGasSnapshot,
    decideGasAlert,
    formatGasAlertMessage,
    GAS_UNAVAILABLE_USER_MESSAGE,
    readBaseMasterWalletNativeEth,
    readOfframpHotWalletNativeEth,
    runOfframpGasMonitor,
    type OfframpGasDeps,
    type OfframpGasSnapshot,
} from '@/fx/blockradar-fiat/offramp-gas';

const CHILD_ADDRESS = '0x00000000000000000000000000000000a22a0002';
const MASTER_ADDRESS = '0x00000000000000000000000000000000a22a0001';
const HOUR = 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

const snapshot = (masterEth: string, childEth: string | null = '0.01'): OfframpGasSnapshot => ({
    master: {
        role: 'master',
        address: MASTER_ADDRESS,
        chain: 'Base',
        balanceEth: masterEth,
    },
    child:
        childEth == null
            ? null
            : {
                  role: 'child',
                  address: CHILD_ADDRESS,
                  chain: 'Base',
                  balanceEth: childEth,
              },
});

const thresholds = {
    warnEth: '0.001',
    criticalEth: '0.0001',
    masterWarnEth: '0.001',
    masterCriticalEth: '0.0001',
    blockPayouts: false,
    cooldownMs: HOUR,
};

const makeDeps = (
    overrides: Partial<OfframpGasDeps> & {
        masterEth?: string;
        childEth?: string | null;
        lastLevel?: 'ok' | 'warn' | 'critical' | null;
        lastSentAtMs?: number | null;
        readError?: Error;
    } = {}
): OfframpGasDeps & { sendAlert: jest.Mock; setState: jest.Mock } => {
    const sendAlert = jest.fn(async () => undefined);
    const setState = jest.fn(async () => undefined);
    return {
        readBalance: overrides.readError
            ? async () => {
                  throw overrides.readError;
              }
            : (overrides.readBalance ??
              (async () => snapshot(overrides.masterEth ?? '0.01', overrides.childEth ?? '0.01'))),
        getState: overrides.getState
            ? overrides.getState
            : async () =>
                  overrides.lastLevel
                      ? {
                            level: overrides.lastLevel,
                            sentAtMs: overrides.lastSentAtMs ?? NOW - 10 * 60 * 1000,
                        }
                      : null,
        setState,
        sendAlert,
        nowMs: overrides.nowMs ?? (() => NOW),
        thresholds: overrides.thresholds ?? thresholds,
    };
};

describe('classifyGasLevel', () => {
    it('is ok at and above the warn threshold', () => {
        expect(classifyGasLevel('0.001')).toBe('ok');
        expect(classifyGasLevel('0.05')).toBe('ok');
    });

    it('is warn below 0.001 ETH and at or above 0.0001 ETH', () => {
        expect(classifyGasLevel('0.000999')).toBe('warn');
        expect(classifyGasLevel('0.0001')).toBe('warn');
    });

    it('is critical below 0.0001 ETH', () => {
        expect(classifyGasLevel('0.0000999')).toBe('critical');
        expect(classifyGasLevel('0.00000035')).toBe('critical');
        expect(classifyGasLevel('0')).toBe('critical');
    });
});

describe('classifyOfframpGasSnapshot', () => {
    it('uses master as the primary level', () => {
        expect(classifyOfframpGasSnapshot(snapshot('0.00005', '0.01'), thresholds)).toEqual({
            master: 'critical',
            child: 'ok',
            level: 'critical',
        });
        expect(classifyOfframpGasSnapshot(snapshot('0.0005', '0.01'), thresholds)).toEqual({
            master: 'warn',
            child: 'ok',
            level: 'warn',
        });
    });

    it('treats a dry child as a secondary warn when master is healthy', () => {
        expect(classifyOfframpGasSnapshot(snapshot('0.05', '0.00000035'), thresholds)).toEqual({
            master: 'ok',
            child: 'critical',
            level: 'warn',
        });
    });
});

describe('decideGasAlert', () => {
    it('sends warn once, then throttles for an hour', () => {
        expect(
            decideGasAlert({
                level: 'warn',
                lastLevel: null,
                lastSentAtMs: null,
                nowMs: NOW,
            })
        ).toEqual({ send: true, kind: 'warn' });

        expect(
            decideGasAlert({
                level: 'warn',
                lastLevel: 'warn',
                lastSentAtMs: NOW - 10 * 60 * 1000,
                nowMs: NOW,
            })
        ).toEqual({ send: false });

        expect(
            decideGasAlert({
                level: 'warn',
                lastLevel: 'warn',
                lastSentAtMs: NOW - HOUR,
                nowMs: NOW,
            })
        ).toEqual({ send: true, kind: 'warn' });
    });

    it('re-alerts immediately when the level drops to critical', () => {
        expect(
            decideGasAlert({
                level: 'critical',
                lastLevel: 'warn',
                lastSentAtMs: NOW - 5 * 60 * 1000,
                nowMs: NOW,
            })
        ).toEqual({ send: true, kind: 'critical' });
    });

    it('throttles a repeat critical alert for an hour', () => {
        expect(
            decideGasAlert({
                level: 'critical',
                lastLevel: 'critical',
                lastSentAtMs: NOW - 10 * 60 * 1000,
                nowMs: NOW,
            })
        ).toEqual({ send: false });
    });

    it('sends a recovery note after a top-up, and not again while healthy', () => {
        expect(
            decideGasAlert({
                level: 'ok',
                lastLevel: 'critical',
                lastSentAtMs: NOW - 5 * 60 * 1000,
                nowMs: NOW,
            })
        ).toEqual({ send: true, kind: 'recovery' });

        expect(
            decideGasAlert({
                level: 'ok',
                lastLevel: 'ok',
                lastSentAtMs: NOW - 5 * 60 * 1000,
                nowMs: NOW,
            })
        ).toEqual({ send: false });
    });
});

describe('readOfframpHotWalletNativeEth', () => {
    it('reads native ETH from the Blockradar child address on Base', async () => {
        const getBalance = jest.fn(async (..._args: unknown[]) => ({ balance: '0.00000035' }));
        const getAddress = jest.fn(async (..._args: unknown[]) => ({ address: CHILD_ADDRESS }));
        (getMasterWalletClient as jest.Mock).mockReturnValue({ getBalance, getAddress });

        await expect(readOfframpHotWalletNativeEth()).resolves.toEqual({
            role: 'child',
            address: CHILD_ADDRESS,
            chain: 'Base',
            balanceEth: '0.00000035',
        });
        expect(getBalance).toHaveBeenCalledWith('offramp-addr-id', 'eth-base-asset', {
            bypassCache: true,
        });
    });
});

describe('readBaseMasterWalletNativeEth', () => {
    it('reads native ETH from the Blockradar Base master wallet', async () => {
        const getMasterWalletBalance = jest.fn(async (..._args: unknown[]) => ({
            balance: '0.002',
        }));
        const getMasterWallet = jest.fn(async (..._args: unknown[]) => ({
            address: MASTER_ADDRESS,
        }));
        (getMasterWalletClient as jest.Mock).mockReturnValue({
            getMasterWalletBalance,
            getMasterWallet,
        });

        await expect(readBaseMasterWalletNativeEth()).resolves.toEqual({
            role: 'master',
            address: MASTER_ADDRESS,
            chain: 'Base',
            balanceEth: '0.002',
        });
        expect(getMasterWalletBalance).toHaveBeenCalledWith('eth-base-asset', {
            bypassCache: true,
        });
    });
});

describe('formatGasAlertMessage', () => {
    it('puts the Base master wallet first and the child as a secondary signal', () => {
        const message = formatGasAlertMessage({
            kind: 'critical',
            snapshot: snapshot('0.00000035', '0.0000001'),
            masterThresholdEth: '0.0001',
            childThresholdEth: '0.0001',
        });
        expect(message).toContain('Blockradar offramp gas critical');
        expect(message).toContain(`Primary: Base master wallet ${MASTER_ADDRESS}`);
        expect(message).toContain('Chain: Base');
        expect(message).toContain('Current ETH balance: 0.00000035');
        expect(message).toContain('Threshold: 0.0001 ETH');
        expect(message).toContain(`Secondary: offramp child ${CHILD_ADDRESS} has 0.0000001 ETH`);
        expect(message).toContain('Top up ETH on Base');
    });
});

describe('checkOfframpGasBeforeExecute', () => {
    it('alerts on master critical and still proceeds when the block flag is off', async () => {
        const deps = makeDeps({ masterEth: '0.00000035', childEth: '0.01' });
        const result = await checkOfframpGasBeforeExecute(deps);
        expect(result).toMatchObject({ block: false, masterLevel: 'critical', level: 'critical' });
        expect(deps.sendAlert).toHaveBeenCalledTimes(1);
        expect(String(deps.sendAlert.mock.calls[0][0])).toContain('Primary: Base master wallet');
        expect(deps.setState).toHaveBeenCalledWith({ level: 'critical', sentAtMs: NOW });
    });

    it('refuses before execute when the block flag is on and master ETH is critical', async () => {
        const deps = makeDeps({
            masterEth: '0.00005',
            thresholds: { ...thresholds, blockPayouts: true },
        });
        const result = await checkOfframpGasBeforeExecute(deps);
        expect(result).toEqual({
            block: true,
            level: 'critical',
            masterLevel: 'critical',
            userMessage: GAS_UNAVAILABLE_USER_MESSAGE,
        });
        expect(deps.sendAlert).toHaveBeenCalledTimes(1);
    });

    it('does not block when only the child is dry and master is healthy', async () => {
        const deps = makeDeps({
            masterEth: '0.05',
            childEth: '0.00000035',
            thresholds: { ...thresholds, blockPayouts: true },
        });
        const result = await checkOfframpGasBeforeExecute(deps);
        expect(result).toMatchObject({ block: false, masterLevel: 'ok', level: 'warn' });
        expect(deps.sendAlert).not.toHaveBeenCalled();
    });

    it('logs and continues when the master balance read fails, even if the block flag is on', async () => {
        const deps = makeDeps({
            readError: new Error('blockradar down'),
            thresholds: { ...thresholds, blockPayouts: true },
        });
        const result = await checkOfframpGasBeforeExecute(deps);
        expect(result).toEqual({ block: false, level: 'unknown' });
        expect(deps.sendAlert).not.toHaveBeenCalled();
        expect(logSync).toHaveBeenCalledWith(
            'error',
            'Offramp gas balance read failed; continuing payout',
            expect.objectContaining({ error: 'blockradar down' })
        );
    });
});

describe('runOfframpGasMonitor', () => {
    it('sends a warn alert when master is below the warn threshold', async () => {
        const deps = makeDeps({ masterEth: '0.0005' });
        const result = await runOfframpGasMonitor(deps);
        expect(result).toMatchObject({
            level: 'warn',
            masterLevel: 'warn',
            alerted: true,
            balanceEth: '0.0005',
        });
        expect(String(deps.sendAlert.mock.calls[0][0])).toContain('Blockradar offramp gas low');
        expect(String(deps.sendAlert.mock.calls[0][0])).toContain('Primary: Base master wallet');
    });

    it('sends a secondary warn when only the child is low', async () => {
        const deps = makeDeps({ masterEth: '0.05', childEth: '0.0005' });
        const result = await runOfframpGasMonitor(deps);
        expect(result).toMatchObject({ level: 'warn', masterLevel: 'ok', alerted: true });
        expect(String(deps.sendAlert.mock.calls[0][0])).toContain('Secondary: offramp child');
    });

    it('sends a recovery note after a top-up', async () => {
        const deps = makeDeps({
            masterEth: '0.02',
            lastLevel: 'critical',
            lastSentAtMs: NOW - 20 * 60 * 1000,
        });
        const result = await runOfframpGasMonitor(deps);
        expect(result.alerted).toBe(true);
        expect(String(deps.sendAlert.mock.calls[0][0])).toContain(
            'Blockradar offramp gas recovered'
        );
    });
});
