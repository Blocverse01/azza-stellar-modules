/** Translate internal payout inventory failures at the messaging boundary. */
export const savingsUserMessage = (message: string): string => {
    const shortage = message.match(
        /^Insufficient unreserved (Base|Solana) USDC treasury inventory$/
    );
    if (shortage) {
        return `Withdrawals to ${shortage[1]} are temporarily unavailable. Your funds remain in Azza Savings. Please try again later.`;
    }
    return message;
};
