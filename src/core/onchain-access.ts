/**
 * An on-chain unlock grants access to an article only when the contract it was
 * paid on lists the article's own publisher. The same article id can be
 * registered by someone else on another unlock contract (for example a legacy
 * one) and unlocked there cheaply.
 */

/** True when both values are the same wallet. Blank values never match. */
export function samePublisher(a: unknown, b: unknown): boolean {
  const left = String(a ?? "").trim().toLowerCase();
  const right = String(b ?? "").trim().toLowerCase();
  return left.length > 0 && left === right;
}

export function onchainUnlockCounts(input: {
  hasUnlocked: boolean;
  contractPublisher?: string | null;
  articlePublisher?: string | null;
}): boolean {
  if (!input.hasUnlocked) return false;
  return samePublisher(input.articlePublisher, input.contractPublisher);
}
