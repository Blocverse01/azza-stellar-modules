/**
 * Cross-border payouts are linked 1:1 to a fiat payout row. A retry must reuse
 * that row; a duplicate worker must not create a second one.
 */
export type InitiateCrossBorderPayoutGate = 'proceed_new' | 'proceed_reuse' | 'skip';

export function crossBorderTransactionIdFromMetadata(metadata: unknown): string | undefined {
    if (!metadata || typeof metadata !== 'object') return undefined;
    const id = (metadata as { crossBorderTransactionId?: unknown }).crossBorderTransactionId;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
}

export function gateInitiateCrossBorderPayout(input: {
    cbStatus: string;
    linkedPayoutId: string | null | undefined;
    linkedPayoutStatus: string | null;
}): InitiateCrossBorderPayoutGate {
    if (input.cbStatus !== 'processing') return 'skip';
    if (!input.linkedPayoutId) return 'proceed_new';
    if (input.linkedPayoutStatus === 'failed') return 'proceed_reuse';
    return 'skip';
}
