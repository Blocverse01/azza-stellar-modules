import {
    crossBorderTransactionIdFromMetadata,
    gateInitiateCrossBorderPayout,
} from '@/fx/cross-border/payout/payout-gate';

describe('crossBorderTransactionIdFromMetadata', () => {
    it('reads a non-empty crossBorderTransactionId', () => {
        expect(crossBorderTransactionIdFromMetadata({ crossBorderTransactionId: 'cb-1' })).toBe(
            'cb-1'
        );
    });

    it('ignores missing or empty ids', () => {
        expect(crossBorderTransactionIdFromMetadata({})).toBeUndefined();
        expect(
            crossBorderTransactionIdFromMetadata({ crossBorderTransactionId: '' })
        ).toBeUndefined();
        expect(crossBorderTransactionIdFromMetadata(null)).toBeUndefined();
    });
});

describe('gateInitiateCrossBorderPayout', () => {
    it('allows the first payout when the CB row is processing and unlinked', () => {
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'processing',
                linkedPayoutId: null,
                linkedPayoutStatus: null,
            })
        ).toBe('proceed_new');
    });

    it('reuses the linked row when that payout is failed (retry)', () => {
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'processing',
                linkedPayoutId: 'azza-p-v3-1',
                linkedPayoutStatus: 'failed',
            })
        ).toBe('proceed_reuse');
    });

    it('skips duplicate triggers while the linked payout is still live or already done', () => {
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'processing',
                linkedPayoutId: 'azza-p-v3-1',
                linkedPayoutStatus: 'pending',
            })
        ).toBe('skip');
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'processing',
                linkedPayoutId: 'azza-p-v3-1',
                linkedPayoutStatus: 'processing',
            })
        ).toBe('skip');
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'processing',
                linkedPayoutId: 'azza-p-v3-1',
                linkedPayoutStatus: 'complete',
            })
        ).toBe('skip');
        expect(
            gateInitiateCrossBorderPayout({
                cbStatus: 'complete',
                linkedPayoutId: null,
                linkedPayoutStatus: null,
            })
        ).toBe('skip');
    });
});
