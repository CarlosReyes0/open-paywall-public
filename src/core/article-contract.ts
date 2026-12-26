/**
 * Which unlock contract an article is paid on.
 * The recorded articles.unlock_contract when it is an address, otherwise the
 * default for the payment asset. No package imports: edge functions bundle this.
 */
import { MON_UNLOCK_CONTRACT, USDC_UNLOCK_CONTRACT, V2_USDC_UNLOCK_CONTRACT } from "./publish-auth.ts";
import { samePublisher } from "./onchain-access.ts";

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

/** True for a 0x-prefixed 20-byte hex address (any letter case). */
export function isUnlockContractAddress(value: unknown): boolean {
  return ADDRESS_RE.test(String(value ?? "").trim());
}

export type AssetContractDefaults = {
  usdc?: string | null;
  mon?: string | null;
};

function addressOr(value: string | null | undefined, fallback: string): string {
  const raw = String(value ?? "").trim();
  return ADDRESS_RE.test(raw) ? raw : fallback;
}

/** Default contract when an article has no recorded unlock_contract. */
export function defaultUnlockContractForAsset(
  paymentAsset: string | null | undefined,
  defaults?: AssetContractDefaults
): string {
  const asset = String(paymentAsset ?? "").trim().toLowerCase();
  if (asset === "usdc" || asset === "usd" || asset === "stable") {
    return addressOr(defaults?.usdc, USDC_UNLOCK_CONTRACT);
  }
  return addressOr(defaults?.mon, MON_UNLOCK_CONTRACT);
}

/**
 * Recorded unlock_contract when it is an address. Otherwise the default for
 * the asset. The recorded text is returned unchanged apart from surrounding
 * space, so checksum case is kept.
 */
export function articleUnlockContract(input: {
  unlockContract?: string | null;
  paymentAsset?: string | null;
  defaults?: AssetContractDefaults;
}): string {
  const recorded = String(input.unlockContract ?? "").trim();
  if (ADDRESS_RE.test(recorded)) return recorded;
  return defaultUnlockContractForAsset(input.paymentAsset, input.defaults);
}

/**
 * The unlock_contract to record when the chain shows an article registered on
 * `contract`: the v2 USDC contract or the current v1 USDC or MON contract,
 * lowercased. Any other address (legacy contracts) returns "" so the stored
 * value is kept.
 */
export function unlockContractForRegistration(contract: unknown): string {
  const c = String(contract ?? "").trim().toLowerCase();
  if (!ADDRESS_RE.test(c)) return "";
  const known = [V2_USDC_UNLOCK_CONTRACT, USDC_UNLOCK_CONTRACT, MON_UNLOCK_CONTRACT]
    .map((a) => String(a || "").trim().toLowerCase())
    .filter((a) => ADDRESS_RE.test(a));
  return known.includes(c) ? c : "";
}

/**
 * True when an event came from the contract the article is paid on: its
 * recorded unlock_contract, otherwise the default for its asset.
 */
export function eventOnArticleContract(input: {
  eventContract: unknown;
  unlockContract?: string | null;
  paymentAsset?: string | null;
  defaults?: AssetContractDefaults;
}): boolean {
  const event = String(input.eventContract ?? "").trim().toLowerCase();
  if (!ADDRESS_RE.test(event)) return false;
  return event === articleUnlockContract(input).toLowerCase();
}

/**
 * True when a registration event on `eventContract` must check the chain
 * before it changes a row that records `storedContract`: the row records a
 * different contract and the event is not on v2.
 */
export function registrationNeedsStoredCheck(input: {
  eventContract: unknown;
  storedContract?: string | null;
}): boolean {
  const next = unlockContractForRegistration(input.eventContract);
  const stored = String(input.storedContract ?? "").trim().toLowerCase();
  if (!next || !ADDRESS_RE.test(stored) || stored === next) return false;
  return next !== String(V2_USDC_UNLOCK_CONTRACT || "").trim().toLowerCase();
}

/**
 * Whether a registration event from the same publisher may update a row.
 * Scan order across contracts is not chain order, so an event on another
 * contract is ignored while the row's recorded contract still lists the
 * article, active, for the row's publisher. A v2 event always applies.
 * An event on a contract we do not record (legacy) applies only when it is
 * the article's own contract.
 * `unlockContract` is the value to write, or "" to leave the column as is.
 */
export function registrationContractDecision(input: {
  eventContract: unknown;
  storedContract?: string | null;
  rowPublisher?: string | null;
  rowPaymentAsset?: string | null;
  defaults?: AssetContractDefaults;
  storedOnchain?: { publisher?: string | null; active?: boolean } | null;
}): { apply: true; unlockContract: string } | { apply: false } {
  const next = unlockContractForRegistration(input.eventContract);
  if (!next) {
    const own = eventOnArticleContract({
      eventContract: input.eventContract,
      unlockContract: input.storedContract,
      paymentAsset: input.rowPaymentAsset,
      defaults: input.defaults,
    });
    return own ? { apply: true, unlockContract: "" } : { apply: false };
  }
  if (!registrationNeedsStoredCheck(input)) return { apply: true, unlockContract: next };
  const live = input.storedOnchain;
  if (live && live.active && samePublisher(live.publisher, input.rowPublisher)) return { apply: false };
  return { apply: true, unlockContract: next };
}
