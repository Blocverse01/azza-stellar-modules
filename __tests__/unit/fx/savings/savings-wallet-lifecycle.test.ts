import { prepareSavingsWallet } from '@/fx/savings/domain/savings-wallet-lifecycle';

const SAVINGS_REASON = 'blend-savings-committed';

const actions = () => ({
    setRemoteActive: jest.fn().mockResolvedValue(undefined),
    persistActive: jest.fn().mockResolvedValue(undefined),
    persistDeactivated: jest.fn().mockResolvedValue(undefined),
});

describe('savings wallet lifecycle', () => {
    it('deactivates the remote address before persisting the ready state', async () => {
        const lifecycleActions = actions();

        const result = await prepareSavingsWallet(
            {
                localIsActive: true,
                localDeactivationReason: null,
                remoteIsActive: true,
                depositReady: true,
            },
            lifecycleActions,
            SAVINGS_REASON
        );

        expect(result).toBe('ready');
        expect(lifecycleActions.setRemoteActive).toHaveBeenCalledWith(false);
        expect(lifecycleActions.persistDeactivated).toHaveBeenCalledTimes(1);
        expect(lifecycleActions.setRemoteActive.mock.invocationCallOrder[0]).toBeLessThan(
            lifecycleActions.persistDeactivated.mock.invocationCallOrder[0]
        );
        expect(lifecycleActions.persistActive).not.toHaveBeenCalled();
    });

    it('leaves a ready savings-deactivated address unchanged', async () => {
        const lifecycleActions = actions();

        const result = await prepareSavingsWallet(
            {
                localIsActive: false,
                localDeactivationReason: SAVINGS_REASON,
                remoteIsActive: false,
                depositReady: true,
            },
            lifecycleActions,
            SAVINGS_REASON
        );

        expect(result).toBe('ready');
        expect(lifecycleActions.setRemoteActive).not.toHaveBeenCalled();
        expect(lifecycleActions.persistDeactivated).not.toHaveBeenCalled();
    });

    it('records the savings reason for an address already deactivated for another reason', async () => {
        const lifecycleActions = actions();

        const result = await prepareSavingsWallet(
            {
                localIsActive: false,
                localDeactivationReason: 'dormant-wallet-cleanup',
                remoteIsActive: false,
                depositReady: true,
            },
            lifecycleActions,
            SAVINGS_REASON
        );

        expect(result).toBe('ready');
        expect(lifecycleActions.setRemoteActive).not.toHaveBeenCalled();
        expect(lifecycleActions.persistDeactivated).toHaveBeenCalledTimes(1);
    });

    it('temporarily activates a not-ready address before scheduling a recheck', async () => {
        const lifecycleActions = actions();

        const result = await prepareSavingsWallet(
            {
                localIsActive: false,
                localDeactivationReason: SAVINGS_REASON,
                remoteIsActive: false,
                depositReady: false,
            },
            lifecycleActions,
            SAVINGS_REASON
        );

        expect(result).toBe('recheck');
        expect(lifecycleActions.setRemoteActive).toHaveBeenCalledWith(true);
        expect(lifecycleActions.persistActive).toHaveBeenCalledTimes(1);
        expect(lifecycleActions.setRemoteActive.mock.invocationCallOrder[0]).toBeLessThan(
            lifecycleActions.persistActive.mock.invocationCallOrder[0]
        );
        expect(lifecycleActions.persistDeactivated).not.toHaveBeenCalled();
    });

    it('keeps a not-ready active address active while readiness is pending', async () => {
        const lifecycleActions = actions();

        const result = await prepareSavingsWallet(
            {
                localIsActive: true,
                localDeactivationReason: null,
                remoteIsActive: true,
                depositReady: false,
            },
            lifecycleActions,
            SAVINGS_REASON
        );

        expect(result).toBe('recheck');
        expect(lifecycleActions.setRemoteActive).not.toHaveBeenCalled();
        expect(lifecycleActions.persistActive).not.toHaveBeenCalled();
    });
});
