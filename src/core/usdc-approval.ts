/**
 * USDC approvals are for the exact amount being spent, never unlimited.
 * A standing allowance above the amount (for example an old unlimited one) is
 * reset to the amount, so a price raised before the transaction lands cannot be
 * pulled. The approval doubles as the reader's maximum price.
 */
export function approvalAmountNeeded(allowance: bigint, amount: bigint): bigint | null {
  if (amount <= 0n) throw new Error("Invalid USDC amount.");
  return allowance === amount ? null : amount;
}

export const APPROVAL_FAILED_MESSAGE = "The USDC approval did not go through. Nothing was charged.";
