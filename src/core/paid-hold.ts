/**
 * A card charge that hasn't opened its article yet. While one is held, no page
 * offers payment for that article. The checkout page and Open Paywall's own
 * article pages share a site, so they share this record: a reader who reloads,
 * goes back or opens a new tab is still held.
 */

/**
 * How long payment is held back. Long enough for a slow unlock to land, short
 * enough that a stale or made-up link can't block a reader for long.
 */
export const PAID_HOLD_MS = 10 * 60 * 1000;

export type PaidHold = {
  sessionId: string;
  /** The writer's Stripe account, or "" for the platform. */
  account: string;
  /** Stripe already said paid, so "not paid" later means it never was this charge. */
  strict?: boolean;
  /** It came in the page's link. */
  fromLink?: boolean;
  /** When the hold started. Passing the charge around must not move it. */
  at: number;
};

export const paidHoldKey = (articleId: string) => `op-paid-pending:${articleId}`;

/** A hold's start time from a link, message or storage, if that hold is still running. */
export function holdStart(raw: unknown): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  const now = Date.now();
  return Number.isFinite(n) && n > 0 && n <= now && n > now - PAID_HOLD_MS ? n : undefined;
}

/** The charge held for this article on this device, or null. */
export function readPaidHold(articleId: string): PaidHold | null {
  if (!articleId || typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(paidHoldKey(articleId));
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed.sessionId !== "string" || !parsed.sessionId.startsWith("cs_")) return null;
    const at = typeof parsed.at === "number" ? holdStart(parsed.at) : undefined;
    if (at === undefined) {
      localStorage.removeItem(paidHoldKey(articleId));
      return null;
    }
    return {
      sessionId: parsed.sessionId,
      account: typeof parsed.account === "string" ? parsed.account : "",
      strict: parsed.strict === true,
      fromLink: parsed.fromLink === true,
      at,
    };
  } catch {
    return null;
  }
}

/** Hold a charge for this article, or let go with null. */
export function writePaidHold(articleId: string, hold: PaidHold | null): void {
  if (!articleId || typeof localStorage === "undefined") return;
  try {
    if (hold) localStorage.setItem(paidHoldKey(articleId), JSON.stringify(hold));
    else localStorage.removeItem(paidHoldKey(articleId));
  } catch {
    /* private mode: the page still knows until it reloads */
  }
}
