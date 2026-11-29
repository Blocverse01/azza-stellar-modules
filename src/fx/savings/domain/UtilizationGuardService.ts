import Decimal from 'decimal.js';
import { poolPositionService } from '@/fx/savings/domain/PoolPositionService';

export const SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD = '0.8500000';

export class UtilizationGuardService {
    async check() {
        const pool = await poolPositionService.readPool();
        return {
            utilization: pool.utilization,
            delayed: new Decimal(pool.utilization).gte(SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD),
        };
    }
}

export const utilizationGuardService = new UtilizationGuardService();
