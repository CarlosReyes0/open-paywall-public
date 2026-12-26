/**
 * Remember an article the reader bought, on this device.
 *
 * A reader who pays with an email wallet (Privy) has that wallet only inside
 * checkout, so the article page can't sign for the paid text on a later visit.
 * After the chain confirms the purchase, the page keeps the paying wallet and
 * the paid text here. On the next visit it shows the text again only after the
 * chain confirms that wallet still owns the article. Nothing here grants
 * access by itself: a reader can only ever see text they stored themselves.
 */

export const OWNED_KEY_PREFIX = "op-owned:";
/** Skip caching very large articles; the reader can restore them through checkout. */
export const MAX_REMEMBERED_BODY_CHARS = 1_000_000;

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStore(): Store | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function ownedKey(articleId: string): string {
  return `${OWNED_KEY_PREFIX}${articleId.trim()}`;
}

export function rememberPurchase(
  articleId: string,
  wallet: string,
  body: string | null,
  storage: Store | null = defaultStore()
): boolean {
  if (!storage || !articleId.trim() || !ADDRESS_RE.test(wallet.trim())) return false;
  const text = body && body.length <= MAX_REMEMBERED_BODY_CHARS ? body : null;
  try {
    storage.setItem(
      ownedKey(articleId),
      JSON.stringify({ w: wallet.trim().toLowerCase(), b: text, t: Date.now() })
    );
    return true;
  } catch {
    return false;
  }
}

export function recallPurchase(
  articleId: string,
  storage: Store | null = defaultStore()
): { wallet: string; body: string | null } | null {
  if (!storage || !articleId.trim()) return null;
  try {
    const raw = storage.getItem(ownedKey(articleId));
    if (!raw) return null;
    const data = JSON.parse(raw) as { w?: unknown; b?: unknown };
    const wallet = typeof data.w === "string" ? data.w : "";
    if (!ADDRESS_RE.test(wallet)) return null;
    const body = typeof data.b === "string" && data.b.trim() ? data.b : null;
    return { wallet, body };
  } catch {
    return null;
  }
}

export function forgetPurchase(articleId: string, storage: Store | null = defaultStore()): void {
  try {
    storage?.removeItem(ownedKey(articleId));
  } catch {
    /* ignore */
  }
}
