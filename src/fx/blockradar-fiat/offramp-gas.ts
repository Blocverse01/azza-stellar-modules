import Decimal from 'decimal.js';
import { getBlockradarAssetId } from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import {
    getMasterWalletClient,
    masterWalletApiConfig,
} from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import redis from '@/cache/redis';
import env from '@/constants/env';
import { logSync } from '@/resources/logger/logtail';
import { peekPlatformAddressId } from '@/runtime/platform-wallets';

export type GasLevel = 'ok' | 'warn' | 'critical';
export type GasAlertKind = 'warn' | 'critical' | 'recovery';
export type OfframpGasWalletRole = 'master' | 'child';

export type OfframpGasWallet = {
    role: OfframpGasWalletRole;
    address: string;
    chain: 'Base';
    balanceEth: string;
};

export type OfframpGasSnapshot = {
    master: OfframpGasWallet;
    child: OfframpGasWallet | null;
};

export type GasAlertState = {
    level: GasLevel;
    sentAtMs: number;
};

export type OfframpGasThresholds = {
    warnEth: string;
    criticalEth: string;
    masterWarnEth: string;
    masterCriticalEth: string;
    blockPayouts: boolean;
    cooldownMs: number;
};

export type OfframpGasDeps = {
    readBalance: () => Promise<OfframpGasSnapshot>;
    getState: () => Promise<GasAlertState | null>;
    setState: (state: GasAlertState) => Promise<void>;
    sendAlert: (message: string) => Promise<void>;
    nowMs: () => number;
    thresholds: OfframpGasThresholds;
};

export const DEFAULT_WARN_ETH = '0.001';
export const DEFAULT_CRITICAL_ETH = '0.0001';
export const DEFAULT_ALERT_COOLDOWN_MS = 60 * 60 * 1000;
export const GAS_UNAVAILABLE_USER_MESSAGE =
    'Our payout partner is temporarily unavailable. Please try again in a few minutes.';

const ALERT_STATE_KEY = 'blockradar-offramp-gas:alert-state';
const ALERT_STATE_TTL_SECS = 7 * 24 * 60 * 60;
const CHAIN = 'Base' as const;

const formatEth = (value: string): string => new Decimal(value).toFixed();

export function loadOfframpGasThresholds(
    source: {
        BLOCKRADAR_GAS_WARN_ETH?: number;
        BLOCKRADAR_GAS_CRITICAL_ETH?: number;
        BLOCKRADAR_GAS_MASTER_WARN_ETH?: number;
        BLOCKRADAR_GAS_MASTER_CRITICAL_ETH?: number;
        BLOCKRADAR_GAS_BLOCK_PAYOUTS?: boolean;
    } = env
): OfframpGasThresholds {
    const warnEth = String(source.BLOCKRADAR_GAS_WARN_ETH ?? DEFAULT_WARN_ETH);
    const criticalEth = String(source.BLOCKRADAR_GAS_CRITICAL_ETH ?? DEFAULT_CRITICAL_ETH);
    return {
        warnEth,
        criticalEth,
        masterWarnEth: String(source.BLOCKRADAR_GAS_MASTER_WARN_ETH ?? warnEth),
        masterCriticalEth: String(source.BLOCKRADAR_GAS_MASTER_CRITICAL_ETH ?? criticalEth),
        blockPayouts: source.BLOCKRADAR_GAS_BLOCK_PAYOUTS === true,
        cooldownMs: DEFAULT_ALERT_COOLDOWN_MS,
    };
}

export function classifyGasLevel(
    balanceEth: string,
    warnEth: string = DEFAULT_WARN_ETH,
    criticalEth: string = DEFAULT_CRITICAL_ETH
): GasLevel {
    const balance = new Decimal(balanceEth);
    if (!balance.isFinite() || balance.lt(0)) {
        throw new Error(`Invalid ETH balance: ${balanceEth}`);
    }
    if (balance.lt(criticalEth)) return 'critical';
    if (balance.lt(warnEth)) return 'warn';
    return 'ok';
}

export function classifyOfframpGasSnapshot(
    snapshot: OfframpGasSnapshot,
    thresholds: Pick<
        OfframpGasThresholds,
        'warnEth' | 'criticalEth' | 'masterWarnEth' | 'masterCriticalEth'
    >
): { master: GasLevel; child: GasLevel | 'unknown'; level: GasLevel } {
    const master = classifyGasLevel(
        snapshot.master.balanceEth,
        thresholds.masterWarnEth,
        thresholds.masterCriticalEth
    );
    const child = snapshot.child
        ? classifyGasLevel(snapshot.child.balanceEth, thresholds.warnEth, thresholds.criticalEth)
        : ('unknown' as const);
    const level: GasLevel =
        master === 'critical'
            ? 'critical'
            : master === 'warn' || child === 'warn' || child === 'critical'
              ? 'warn'
              : 'ok';
    return { master, child, level };
}

export function decideGasAlert(input: {
    level: GasLevel;
    lastLevel: GasLevel | null;
    lastSentAtMs: number | null;
    nowMs: number;
    cooldownMs?: number;
}): { send: false } | { send: true; kind: GasAlertKind } {
    const cooldownMs = input.cooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;
    const cooledDown = input.lastSentAtMs == null || input.nowMs - input.lastSentAtMs >= cooldownMs;

    if (input.level === 'ok') {
        if (input.lastLevel === 'warn' || input.lastLevel === 'critical') {
            return { send: true, kind: 'recovery' };
        }
        return { send: false };
    }
    if (input.level === 'critical') {
        if (input.lastLevel !== 'critical' || cooledDown) {
            return { send: true, kind: 'critical' };
        }
        return { send: false };
    }
    if (input.lastLevel === 'critical') return { send: false };
    if (input.lastLevel !== 'warn' || cooledDown) {
        return { send: true, kind: 'warn' };
    }
    return { send: false };
}

export function formatGasAlertMessage(input: {
    kind: GasAlertKind;
    snapshot: OfframpGasSnapshot;
    masterThresholdEth: string;
    childThresholdEth: string;
}): string {
    const masterBalance = formatEth(input.snapshot.master.balanceEth);
    if (input.kind === 'recovery') {
        const lines = [
            'Blockradar offramp gas recovered',
            `Primary: Base master wallet ${input.snapshot.master.address}`,
            `Chain: ${input.snapshot.master.chain}`,
            `Current ETH balance: ${masterBalance}`,
        ];
        if (input.snapshot.child) {
            lines.push(
                `Secondary: offramp child ${input.snapshot.child.address} has ${formatEth(input.snapshot.child.balanceEth)} ETH`
            );
        }
        return lines.join('\n');
    }
    const headline =
        input.kind === 'critical'
            ? 'Blockradar offramp gas critical'
            : 'Blockradar offramp gas low';
    const lines = [
        headline,
        `Primary: Base master wallet ${input.snapshot.master.address}`,
        `Chain: ${input.snapshot.master.chain}`,
        `Current ETH balance: ${masterBalance}`,
        `Threshold: ${formatEth(input.masterThresholdEth)} ETH`,
    ];
    if (input.snapshot.child) {
        lines.push(
            `Secondary: offramp child ${input.snapshot.child.address} has ${formatEth(input.snapshot.child.balanceEth)} ETH (threshold ${formatEth(input.childThresholdEth)} ETH)`
        );
    }
    lines.push('Top up ETH on Base');
    return lines.join('\n');
}

export async function readOfframpHotWalletNativeEth(): Promise<OfframpGasWallet> {
    const addressId = peekPlatformAddressId('offramp-hot-wallet', 'Base').trim();
    if (!addressId) {
        throw new Error('Offramp hot wallet address id is not configured for Base');
    }
    const client = getMasterWalletClient('Base');
    const assetId = getBlockradarAssetId('eth-base');
    const [balance, address] = await Promise.all([
        client.getBalance(addressId, assetId, { bypassCache: true }),
        client.getAddress(addressId),
    ]);
    return {
        role: 'child',
        address: address.address,
        chain: CHAIN,
        balanceEth: balance.balance,
    };
}

export async function readBaseMasterWalletNativeEth(): Promise<OfframpGasWallet> {
    const client = getMasterWalletClient('Base');
    const assetId = getBlockradarAssetId('eth-base');
    const [balance, wallet] = await Promise.all([
        client.getMasterWalletBalance(assetId, { bypassCache: true }),
        client.getMasterWallet({ bypassCache: true }),
    ]);
    return {
        role: 'master',
        address: wallet.address || masterWalletApiConfig.Base.walletAddress,
        chain: CHAIN,
        balanceEth: balance.balance,
    };
}

export async function readOfframpGasBalances(): Promise<OfframpGasSnapshot> {
    const master = await readBaseMasterWalletNativeEth();
    try {
        const child = await readOfframpHotWalletNativeEth();
        return { master, child };
    } catch (error) {
        logSync('error', 'Offramp child gas balance read failed; continuing with master', {
            error: error instanceof Error ? error.message : String(error),
        });
        return { master, child: null };
    }
}

const parseAlertState = (raw: string | null): GasAlertState | null => {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<GasAlertState>;
        if (
            (parsed.level === 'ok' || parsed.level === 'warn' || parsed.level === 'critical') &&
            typeof parsed.sentAtMs === 'number'
        ) {
            return { level: parsed.level, sentAtMs: parsed.sentAtMs };
        }
    } catch {
        return null;
    }
    return null;
};

const productionDeps = (): OfframpGasDeps => {
    const thresholds = loadOfframpGasThresholds();
    return {
        readBalance: readOfframpGasBalances,
        getState: async () => parseAlertState(await redis.get(ALERT_STATE_KEY)),
        setState: async (state) => {
            await redis.set(ALERT_STATE_KEY, JSON.stringify(state), 'EX', ALERT_STATE_TTL_SECS);
        },
        sendAlert: async (message) => {
            await sendTechnicalIssueAlert(message, env.WA_PHONE_NUMBER_ID);
        },
        nowMs: () => Date.now(),
        thresholds,
    };
};

const resolveDeps = (overrides?: Partial<OfframpGasDeps>): OfframpGasDeps => {
    const base = productionDeps();
    return {
        ...base,
        ...overrides,
        thresholds: overrides?.thresholds ?? base.thresholds,
    };
};

const maybeAlert = async (
    deps: OfframpGasDeps,
    snapshot: OfframpGasSnapshot,
    level: GasLevel
): Promise<boolean> => {
    const last = await deps.getState();
    const nowMs = deps.nowMs();
    const decision = decideGasAlert({
        level,
        lastLevel: last?.level ?? null,
        lastSentAtMs: last?.sentAtMs ?? null,
        nowMs,
        cooldownMs: deps.thresholds.cooldownMs,
    });
    if (!decision.send) return false;

    const message = formatGasAlertMessage({
        kind: decision.kind,
        snapshot,
        masterThresholdEth:
            decision.kind === 'critical'
                ? deps.thresholds.masterCriticalEth
                : deps.thresholds.masterWarnEth,
        childThresholdEth:
            decision.kind === 'critical' ? deps.thresholds.criticalEth : deps.thresholds.warnEth,
    });
    await deps.sendAlert(message);
    await deps.setState({ level, sentAtMs: nowMs });
    return true;
};

export type OfframpGasPayoutGuard = {
    block: boolean;
    level: GasLevel | 'unknown';
    masterLevel?: GasLevel;
    userMessage?: string;
};

/**
 * Gasless USDC withdrawals are paid by the Base master wallet. A failed master
 * balance read must not block payouts.
 */
export async function checkOfframpGasBeforeExecute(
    overrides?: Partial<OfframpGasDeps>
): Promise<OfframpGasPayoutGuard> {
    const deps = resolveDeps(overrides);
    try {
        const snapshot = await deps.readBalance();
        const classified = classifyOfframpGasSnapshot(snapshot, deps.thresholds);
        if (classified.master !== 'critical') {
            return { block: false, level: classified.level, masterLevel: classified.master };
        }
        try {
            await maybeAlert(deps, snapshot, classified.level);
        } catch (error) {
            logSync('error', 'Offramp gas critical alert failed', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
        if (!deps.thresholds.blockPayouts) {
            return { block: false, level: classified.level, masterLevel: classified.master };
        }
        return {
            block: true,
            level: classified.level,
            masterLevel: classified.master,
            userMessage: GAS_UNAVAILABLE_USER_MESSAGE,
        };
    } catch (error) {
        logSync('error', 'Offramp gas balance read failed; continuing payout', {
            error: error instanceof Error ? error.message : String(error),
        });
        return { block: false, level: 'unknown' };
    }
}

export async function runOfframpGasMonitor(overrides?: Partial<OfframpGasDeps>): Promise<{
    level: GasLevel | 'unknown';
    masterLevel?: GasLevel;
    alerted: boolean;
    balanceEth?: string;
}> {
    const deps = resolveDeps(overrides);
    try {
        const snapshot = await deps.readBalance();
        const classified = classifyOfframpGasSnapshot(snapshot, deps.thresholds);
        const alerted = await maybeAlert(deps, snapshot, classified.level);
        return {
            level: classified.level,
            masterLevel: classified.master,
            alerted,
            balanceEth: snapshot.master.balanceEth,
        };
    } catch (error) {
        logSync('error', 'Offramp gas monitor balance read failed', {
            error: error instanceof Error ? error.message : String(error),
        });
        return { level: 'unknown', alerted: false };
    }
}
