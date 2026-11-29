import crypto from 'node:crypto';

// Business-level events (customer onboarding, fiat payouts) carry no usable wallet, so they are
// verified over the raw body with the business master key.
export const verifyBlockradarWebhookSignature = (
    rawBody: string,
    signatureHeader: string,
    masterApiKey: string
): boolean => {
    const expected = Buffer.from(
        crypto.createHmac('sha512', masterApiKey).update(rawBody).digest('hex')
    );
    const provided = Buffer.from(signatureHeader.trim().toLowerCase());
    return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
};
