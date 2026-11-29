import assert from 'node:assert/strict';
import test from 'node:test';
import Decimal from 'decimal.js';

const LIVE_TEST_ACKNOWLEDGEMENT = 'I_UNDERSTAND_THIS_MOVES_TESTNET_FUNDS';
const enabled = process.env.RUN_SAVINGS_TESTNET_E2E === LIVE_TEST_ACKNOWLEDGEMENT;

const requireVariable = (name: string) => {
    const value = process.env[name]?.trim();
    assert.ok(value, `${name} is required for the live savings testnet test`);
    return value;
};

const waitFor = async <T>(
    read: () => Promise<T>,
    done: (value: T) => boolean,
    timeoutMs = 20 * 60_000
) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await read();
        if (done(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    throw new Error(`Savings testnet flow did not finish within ${timeoutMs}ms`);
};

test(
    'real testnet inventory deposit moves source funds, credits Stellar, and stakes into Blend',
    { skip: !enabled, timeout: 25 * 60_000 },
    async () => {
        assert.equal(
            process.env.WEB3_ENVIRONMENT,
            'testnet',
            'The live verification harness is testnet-only'
        );
        const userId = requireVariable('SAVINGS_TESTNET_E2E_USER_ID');
        const amountUsdc = new Decimal(process.env.SAVINGS_TESTNET_E2E_AMOUNT_USDC ?? '1').toFixed(
            7
        );

        const [{ prepareDeposit, confirmDeposit, createSavingsWorkers }, ledgerModule, poolModule] =
            await Promise.all([
                import('../../src/fx/savings'),
                import('../../src/fx/savings/domain/SavingsLedgerService'),
                import('../../src/fx/savings/domain/PoolPositionService'),
            ]);
        const { savingsLedgerService } = ledgerModule;
        const { poolPositionService } = poolModule;

        const workers =
            process.env.SAVINGS_TESTNET_E2E_START_WORKERS === 'true'
                ? await createSavingsWorkers()
                : [];
        try {
            const quote = await prepareDeposit({ userId, amountUsdc });
            assert.equal(
                quote.fundingRoute,
                'inventory',
                'Use a funded non-Stellar source wallet to prove debit → credit → stake'
            );

            const prepared = await savingsLedgerService.getOperation(quote.operationId);
            assert.ok(prepared, 'Prepared savings operation must be persisted');
            let positionBefore = '0.0000000';
            if (prepared.account.stellarAddress) {
                try {
                    positionBefore = (
                        await poolPositionService.getPosition(prepared.account.stellarAddress)
                    ).currentBalanceUsdc;
                } catch {
                    // A first deposit legitimately has no existing Blend position.
                }
            }

            const confirmation = await confirmDeposit({ userId, operationId: quote.operationId });
            assert.equal(confirmation.status, 'source_debit_pending');

            const completed = await waitFor(
                () => savingsLedgerService.getOperation(quote.operationId),
                (row) => Boolean(row && ['active', 'failed'].includes(row.operation.status))
            );
            assert.ok(completed);
            assert.notEqual(
                completed.operation.status,
                'failed',
                completed.operation.failureReason ?? 'Savings deposit failed'
            );
            assert.equal(completed.operation.status, 'active');
            assert.ok(completed.account.stellarAddress);

            const [sourceDebit, stellarCredit, stake] = await Promise.all([
                savingsLedgerService.getAttempt('source-debit', quote.operationId, 0),
                savingsLedgerService.getAttempt('stellar-credit', quote.operationId, 0),
                savingsLedgerService.getAttempt('stake', quote.operationId, 0),
            ]);
            for (const [stage, attempt] of [
                ['source-debit', sourceDebit],
                ['stellar-credit', stellarCredit],
                ['stake', stake],
            ] as const) {
                assert.equal(attempt?.status, 'confirmed', `${stage} must confirm`);
                assert.ok(attempt?.txHash, `${stage} must expose an on-chain transaction hash`);
            }

            const positionAfter = await poolPositionService.getPosition(
                completed.account.stellarAddress
            );
            assert.ok(
                new Decimal(positionAfter.currentBalanceUsdc).gt(positionBefore),
                'The user’s real Blend position must increase'
            );

            console.log(
                JSON.stringify(
                    {
                        operationId: quote.operationId,
                        userId,
                        amountUsdc,
                        positionBefore,
                        positionAfter: positionAfter.currentBalanceUsdc,
                        transactions: {
                            sourceDebit: sourceDebit!.txHash,
                            stellarCredit: stellarCredit!.txHash,
                            stake: stake!.txHash,
                        },
                    },
                    null,
                    2
                )
            );
        } finally {
            await Promise.all(workers.map((worker) => worker.close()));
        }
    }
);
