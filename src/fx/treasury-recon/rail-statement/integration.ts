import { Layer } from 'effect';
import { buildBlockradarScanTargets } from '@/fx/blockradar/scan-targets';
import { BlockradarStatementServiceLive } from '@/fx/blockradar/integration';
import { HoneyCoinConfigLive, HoneyCoinPayoutServiceLive } from '@/fx/honeycoin/integration';
import { SafeHavenConfigLive, SafeHavenPayoutServiceLive } from '@/fx/safehaven/integration';
import {
    BlockradarRailStatementPullService,
    BlockradarScanTargets,
} from './BlockradarRailStatementPullService';
import { HoneyCoinRailStatementPullService } from './HoneyCoinRailStatementPullService';
import { PalmPayRailStatementIngestService } from './PalmPayRailStatementIngestService';
import { SafeHavenRailStatementPullService } from './SafeHavenRailStatementPullService';
import { RailStatementStoreLive } from './persist';

export const SafeHavenRailStatementPullServiceLive = SafeHavenRailStatementPullService.Default.pipe(
    Layer.provide(SafeHavenPayoutServiceLive),
    Layer.provide(SafeHavenConfigLive),
    Layer.provide(RailStatementStoreLive)
);

export const HoneyCoinRailStatementPullServiceLive = HoneyCoinRailStatementPullService.Default.pipe(
    Layer.provide(HoneyCoinPayoutServiceLive),
    Layer.provide(HoneyCoinConfigLive),
    Layer.provide(RailStatementStoreLive)
);

export const PalmPayRailStatementIngestServiceLive = PalmPayRailStatementIngestService.Default.pipe(
    Layer.provide(RailStatementStoreLive)
);

export const BlockradarScanTargetsLive = Layer.succeed(
    BlockradarScanTargets,
    buildBlockradarScanTargets()
);

export const BlockradarRailStatementPullServiceLive =
    BlockradarRailStatementPullService.Default.pipe(
        Layer.provide(BlockradarStatementServiceLive),
        Layer.provide(BlockradarScanTargetsLive),
        Layer.provide(RailStatementStoreLive)
    );
