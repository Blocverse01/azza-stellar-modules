const results: unknown[][] = [];
const insertMock = jest.fn();
const tx = {
    select: jest.fn(() => {
        const rows = results.shift();
        const query: any = {
            from: () => query,
            innerJoin: () => query,
            where: () => query,
            for: () => query,
            limit: async () => rows,
            then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve),
        };
        return query;
    }),
    execute: jest.fn(),
    insert: insertMock,
};
jest.mock('@/db/drizzle', () => ({ db: { transaction: async (fn: any) => fn(tx) } }));
import { savingsLedgerService } from '@/fx/savings/domain/SavingsLedgerService';
import { SavingsInvariantError } from '@/fx/savings/shared/errors';
it.each(['Base', 'Solana'])(
    'captures %s shortage details before reserving or mutating funds',
    async (network) => {
        jest.clearAllMocks();
        results.length = 0;
        results.push(
            [
                {
                    account: { id: 'account', userId: 'user' },
                    withdrawal: {
                        id: 'withdrawal',
                        status: 'awaiting_confirmation',
                        confirmationExpiresAt: '2099-01-01',
                        destinationChain: network,
                        payoutTreasuryAddressId: 'treasury',
                    },
                },
            ],
            [],
            [{ total: '8' }]
        );
        const error = await savingsLedgerService
            .confirmWithdrawal({
                withdrawalId: 'withdrawal',
                userId: 'user',
                liquidityDeadlineAt: '2099-01-01',
                reservationAmountUsdc: '5',
                getAvailableDestinationUsdc: async () => '10.1',
            })
            .catch((error) => error);
        expect(error).toBeInstanceOf(SavingsInvariantError);
        expect(error.treasuryShortage).toEqual({
            network,
            balanceUsdc: '10.1',
            reservedUsdc: '8',
            requiredUsdc: '5',
        });
        expect(insertMock).not.toHaveBeenCalled();
    }
);
