export type SavingsWalletLifecycleState = {
    localIsActive: boolean;
    localDeactivationReason: string | null;
    remoteIsActive: boolean;
    depositReady: boolean;
};

export type SavingsWalletLifecycleActions = {
    setRemoteActive: (isActive: boolean) => Promise<void>;
    persistActive: () => Promise<void>;
    persistDeactivated: () => Promise<void>;
};

export const prepareSavingsWallet = async (
    state: SavingsWalletLifecycleState,
    actions: SavingsWalletLifecycleActions,
    savingsDeactivationReason: string
): Promise<'ready' | 'recheck'> => {
    if (!state.depositReady) {
        if (!state.remoteIsActive) await actions.setRemoteActive(true);
        if (!state.localIsActive || state.localDeactivationReason !== null) {
            await actions.persistActive();
        }
        return 'recheck';
    }

    if (state.remoteIsActive) await actions.setRemoteActive(false);
    if (state.localIsActive || state.localDeactivationReason !== savingsDeactivationReason) {
        await actions.persistDeactivated();
    }
    return 'ready';
};
