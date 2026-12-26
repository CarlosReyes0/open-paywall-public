/**
 * Embeds that run inside another site's iframe (site builders such as Wix
 * put pasted HTML in a sandboxed frame on their own host). There, checkout
 * opens in a new tab, names the page that shows the frame as its site, and
 * finishes on the hosted article page.
 */

/** True when this page is shown inside a frame. */
export function isFramed(win: { self: unknown; top: unknown } | null = typeof window !== "undefined" ? window : null): boolean {
  if (!win) return false;
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

function webOrigin(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim();
  if (!text || text === "null") return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Origin of the page that shows this frame. Chrome and Safari list every
 * ancestor (the last one is the top page); elsewhere the referrer of the
 * frame is the page that loaded it. Null when neither says.
 */
export function framedParentOrigin(input: {
  ancestorOrigins?: ArrayLike<string> | null;
  referrer?: string | null;
  selfOrigin: string;
}): string | null {
  const ancestors = input.ancestorOrigins;
  if (ancestors && ancestors.length > 0) {
    return webOrigin(ancestors[ancestors.length - 1]);
  }
  const fromReferrer = webOrigin(input.referrer);
  if (!fromReferrer || fromReferrer === webOrigin(input.selfOrigin)) return null;
  return fromReferrer;
}

/**
 * Marks a link to the article page that came from an embed. The page then
 * also opens an article that isn't listed in the feed (embed-only articles).
 */
export const FROM_EMBED_PARAM = "via";
export const FROM_EMBED_VALUE = "embed";

/** On the article page, opens the subscribe choices (a framed embed's Subscribe link). */
export const SUBSCRIBE_PARAM = "subscribe";
/** On that same page, "ok" after the reader finished subscribing by card. */
export const SUBSCRIBED_PARAM = "sub";

/** The article's own page on Open Paywall, where checkout always works. */
export function hostedArticleUrl(baseUrl: string, articleId: string): string {
  const base = baseUrl.replace(/\/$/, "");
  return `${base}/articles/${encodeURIComponent(articleId)}?${FROM_EMBED_PARAM}=${FROM_EMBED_VALUE}`;
}

/**
 * Value checkout gets for the frame's origin. A frame sandboxed without
 * allow-same-origin has no origin ("null"); checkout still knows it was
 * framed but sends that frame nothing.
 */
export function frameOriginParam(selfOrigin: string): string {
  return webOrigin(selfOrigin) ?? "null";
}

/**
 * Checkout opened from a framed embed: the tab that opened it is the frame,
 * so the referrer may be the frame's own host rather than the site. Either
 * is accepted; anything else is not, unless the frame has no origin.
 */
export function framedReferrerOk(input: {
  referrer: string | null | undefined;
  frameOrigin: string;
  parentOrigin: string;
}): boolean {
  const ref = webOrigin(input.referrer);
  if (!ref) return true;
  // A frame with no origin of its own can't be named; it gets nothing back.
  if (!webOrigin(input.frameOrigin)) return true;
  return ref === webOrigin(input.frameOrigin) || ref === webOrigin(input.parentOrigin);
}
