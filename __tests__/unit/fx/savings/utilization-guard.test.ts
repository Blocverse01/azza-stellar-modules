const readPoolMock = jest.fn();

jest.mock('@/fx/savings/domain/PoolPositionService', () => ({
    poolPositionService: { readPool: readPoolMock },
}));

import {
    SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD,
    utilizationGuardService,
} from '@/fx/savings/domain/UtilizationGuardService';

describe('Blend savings withdrawal utilization guard', () => {
    beforeEach(() => jest.clearAllMocks());

    it('proceeds below the threshold', async () => {
        readPoolMock.mockResolvedValue({ utilization: '0.8499999' });
        await expect(utilizationGuardService.check()).resolves.toEqual({
            utilization: '0.8499999',
            delayed: false,
        });
    });

    it('delays at the threshold', async () => {
        readPoolMock.mockResolvedValue({ utilization: SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD });
        await expect(utilizationGuardService.check()).resolves.toEqual({
            utilization: SAVINGS_WITHDRAWAL_UTILIZATION_THRESHOLD,
            delayed: true,
        });
    });
});
