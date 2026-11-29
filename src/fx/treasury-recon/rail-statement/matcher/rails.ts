import { isSuccessStatus } from '@/fx/treasury-recon/dual-rail';
import { FIAT_RAIL_T_PLUS_N } from './keys';
import { RAIL_IDS, type RailAdapter, type RailId } from './types';

function asSuccessStatus(status: string | null): boolean {
    return !!status && isSuccessStatus(status);
}

function fiatAdapter(rail: RailId, venueId: string): RailAdapter {
    return {
        rail,
        venueId,
        tPlusNDays: FIAT_RAIL_T_PLUS_N,
        isSuccessStatus: asSuccessStatus,
    };
}

export const RAIL_ADAPTERS: Record<RailId, RailAdapter> = {
    safehaven: fiatAdapter('safehaven', 'safehaven'),
    palmpay: fiatAdapter('palmpay', 'palmpay'),
    honeycoin: fiatAdapter('honeycoin', 'honeycoin_kes'),
    nuvion: fiatAdapter('nuvion', 'nuvion_gbp'),
    brails: fiatAdapter('brails', 'brails_kes'),
    blockradar: {
        rail: 'blockradar',
        venueId: 'blockradar',
        tPlusNDays: 0,
        isSuccessStatus: asSuccessStatus,
    },
};

export function getRailAdapter(rail: string): RailAdapter {
    if ((RAIL_IDS as readonly string[]).includes(rail)) {
        return RAIL_ADAPTERS[rail as RailId];
    }
    return {
        rail: 'safehaven',
        venueId: rail,
        tPlusNDays: FIAT_RAIL_T_PLUS_N,
        isSuccessStatus: asSuccessStatus,
    };
}

export function isKnownRail(rail: string): rail is RailId {
    return (RAIL_IDS as readonly string[]).includes(rail);
}
