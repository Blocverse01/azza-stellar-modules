import { masterWalletApiConfig } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { blockchainsEnabledOnBlockradar } from '@/runtime/blockradar';
import { peekPlatformAddressId } from '@/runtime/platform-wallets';
import type { BlockradarScanTarget } from './types';

export const BLOCKRADAR_ADDRESS_ROLES = ['onramp-payout', 'offramp-hot-wallet'] as const;
export type BlockradarAddressRole = (typeof BLOCKRADAR_ADDRESS_ROLES)[number];

export function buildBlockradarScanTargets(): BlockradarScanTarget[] {
    const targets: BlockradarScanTarget[] = [];
    const seen = new Set<string>();

    const add = (target: BlockradarScanTarget) => {
        const key = `${target.chain}:${target.walletId}:${target.addressId ?? ''}:${target.role}`;
        if (seen.has(key)) return;
        seen.add(key);
        targets.push(target);
    };

    for (const chain of blockchainsEnabledOnBlockradar) {
        const walletId = masterWalletApiConfig[chain]?.masterWalletId?.trim();
        if (!walletId) continue;

        add({
            chain,
            walletId,
            addressId: null,
            role: 'master-wallet',
        });

        for (const role of BLOCKRADAR_ADDRESS_ROLES) {
            const addressId = peekPlatformAddressId(role, chain).trim();
            if (!addressId) continue;
            add({
                chain,
                walletId,
                addressId,
                role,
            });
        }
    }

    return targets;
}
