export type DepositFailureStage = 'source-debit' | 'stellar-credit' | 'stake';

export const buildDepositFailureNotification = (input: {
    operationId: string;
    userId: string;
    stage: DepositFailureStage;
    reason: string;
}) => ({
    operationId: input.operationId,
    userId: input.userId,
    stage: input.stage,
    text:
        input.stage === 'source-debit'
            ? 'Your Azza Savings deposit failed before funds moved. Please request a new deposit.'
            : 'Your Azza Savings deposit needs support attention. Your funds remain recorded, and the support team has been alerted.',
    supportAlert: `Azza Savings deposit ${input.operationId} failed terminally during ${input.stage}: ${input.reason}`,
});
