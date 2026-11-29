import { buildDepositFailureNotification } from '@/fx/savings/shared/deposit-failure';

describe('Azza Savings terminal deposit failures', () => {
    it.each(['stellar-credit', 'stake'] as const)(
        'alerts the user and support after a terminal %s failure',
        (stage) => {
            const failure = buildDepositFailureNotification({
                operationId: 'operation-1',
                userId: 'user-1',
                stage,
                reason: 'provider rejected transaction',
            });

            expect(failure).toEqual(
                expect.objectContaining({
                    operationId: 'operation-1',
                    userId: 'user-1',
                    stage,
                    text: expect.stringMatching(/support attention/i),
                    supportAlert: expect.stringMatching(
                        /operation-1.*failed terminally.*provider rejected transaction/i
                    ),
                })
            );
        }
    );

    it('makes clear that a rejected source debit did not move funds', () => {
        expect(
            buildDepositFailureNotification({
                operationId: 'operation-2',
                userId: 'user-1',
                stage: 'source-debit',
                reason: 'debit rejected',
            }).text
        ).toMatch(/before funds moved/i);
    });
});
