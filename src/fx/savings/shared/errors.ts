import { Data } from 'effect';

/** Typed failure modes for the savings module (R-02) — no thrown strings,
 * no untyped Error. */

/** R-07/R-17 — BLEND_POOL_ID is legitimately unset pre-launch; BlendV2Service
 * must fail closed with this on every call, never crash the process. */
export class BlendPoolNotConfiguredError extends Data.TaggedError('BlendPoolNotConfiguredError')<{
    readonly message: string;
}> {}

/** R-07 — SOROBAN_RPC_URL is legitimately unset pre-launch, same fail-closed
 * discipline as BlendPoolNotConfiguredError. */
export class SorobanRpcNotConfiguredError extends Data.TaggedError('SorobanRpcNotConfiguredError')<{
    readonly message: string;
}> {}

/** Any failure in the submit()-decode-build-simulate-assemble pipeline other
 * than the two config-missing cases above. */
export class BlendTransactionBuildError extends Data.TaggedError('BlendTransactionBuildError')<{
    readonly message: string;
    readonly requestType: 'supply' | 'withdraw';
    readonly cause?: unknown;
}> {}

export class BlendWithdrawalLiquidityError extends Data.TaggedError(
    'BlendWithdrawalLiquidityError'
)<{
    readonly message: string;
    readonly cause?: unknown;
}> {}

/** R-18 — tx_bad_seq. The caller must rebuild from a fresh getAccount() and
 * resign; never resign the same envelope. Carries the original XDR/reference
 * so a future queue-worker caller can rebuild correctly. */
export class StaleSequenceError extends Data.TaggedError('StaleSequenceError')<{
    readonly reference: string;
    readonly transactionXdr: string;
    readonly cause?: unknown;
}> {}

/** The HTTP result is ambiguous. The persisted attempt must move to
 * reconciling and cannot be retried until provider lookup resolves it. */
export class SigningSubmissionUncertainError extends Data.TaggedError(
    'SigningSubmissionUncertainError'
)<{
    readonly reference: string;
    readonly transactionXdr: string;
    readonly cause: unknown;
}> {}

/** Neither of R-18's two named modes — a genuine signing/broadcast failure
 * (or an explicit Blockradar FAILED status). */
export class SigningFailedError extends Data.TaggedError('SigningFailedError')<{
    readonly reference: string;
    readonly transactionXdr: string;
    readonly message: string;
    readonly cause?: unknown;
}> {}

export type SavingsTreasuryShortage = {
    network: 'Base' | 'Solana';
    balanceUsdc: string;
    reservedUsdc: string;
    requiredUsdc: string;
};

/** A guarded savings workflow invariant was not satisfied. */
export class SavingsInvariantError extends Data.TaggedError('SavingsInvariantError')<{
    readonly message: string;
    readonly operationId?: string;
    readonly treasuryShortage?: SavingsTreasuryShortage;
}> {}

export class SavingsUnavailableError extends Data.TaggedError('SavingsUnavailableError')<{
    readonly message: string;
}> {}
