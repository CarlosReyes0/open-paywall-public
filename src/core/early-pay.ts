/**
 * Head start for the Apple Pay button on an article page.
 *
 * The button needs a card checkout session, which the server takes a moment to
 * make. The page asks for it as it opens, while the rest is still loading, and
 * the widget picks it up once it knows the article is locked for this reader.
 * The session is the same one the widget would ask for: the server sets the
 * price, and nothing is charged until the reader pays.
 */
import { cardAvailableFor, centsForUsdcAtomic } from "./article-price.js";
import { CARD_SIGNIN_STORAGE_KEY } from "./card-signin.js";
import { paidHoldKey } from "./paid-hold.js";
import { ownedKey } from "./reader-memory.js";

/** What a card checkout session is made from. */
export type CardSessionInput = {
  articleId: string;
  title: string;
  embedSig: string;
  contract: string;
  returnUrl: string;
};

export type EarlyPay = { body: string; at: number; response: Promise<Response> };

type EarlyPayWindow = {
  __opEarlyPay?: EarlyPay | null;
  ApplePaySession?: { canMakePayments?: () => boolean };
};

/** An older session may have run out: ask for a new one. */
export const EARLY_PAY_MAX_AGE_MS = 10 * 60 * 1000;

/** Where a card purchase's session token is kept on this device. */
export function fiatSessionKey(articleId: string): string {
  return `mon-fiat-session:${articleId}`;
}

/**
 * Saved on this device when the reader may have paid already, or is signed in
 * as a card buyer (the server then has to know who is asking).
 */
export function earlyPaySkipKeys(articleId: string): string[] {
  return [fiatSessionKey(articleId), paidHoldKey(articleId), ownedKey(articleId), CARD_SIGNIN_STORAGE_KEY];
}

/** The page's own address with Stripe's placeholder for the session. */
export function returnUrlWithSession(raw: string): string {
  const url = new URL(raw);
  url.searchParams.delete("session_id");
  url.searchParams.set("session_id", "{CHECKOUT_SESSION_ID}");
  return url.toString();
}

/** One spelling, so the page's request and the widget's can be compared. */
export function cardSessionBody(input: CardSessionInput): string {
  const { articleId, title, embedSig, contract, returnUrl } = input;
  return JSON.stringify({ articleId, title, embedSig, contract, returnUrl });
}

/**
 * Runs inside the page, copied there as text: use only what is passed in.
 * Only Safari can say up front that it has Apple Pay, so only Safari starts early.
 */
export function startEarlyPay(
  article: Omit<CardSessionInput, "returnUrl">,
  skipKeys: string[],
  returnUrlFor: typeof returnUrlWithSession,
  bodyFor: typeof cardSessionBody
): void {
  try {
    const page = window as unknown as EarlyPayWindow;
    if (window.top !== window.self || !page.ApplePaySession?.canMakePayments?.()) return;
    // Back from a checkout that may have been paid.
    for (const name of new URLSearchParams(location.search).keys()) {
      if (name === "session_id" || name.startsWith("mon_")) return;
    }
    if (skipKeys.some((key) => localStorage.getItem(key))) return;
    const stripe = document.createElement("link");
    stripe.rel = "preconnect";
    stripe.href = "https://js.stripe.com";
    document.head.append(stripe);
    const body = bodyFor({ ...article, returnUrl: returnUrlFor(location.href) });
    const response = fetch("/api/stripe/create-intent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    // The widget may never ask for it (the reader already owns the article).
    response.catch(() => {});
    page.__opEarlyPay = { body, at: Date.now(), response };
  } catch {
    /* the widget asks for the session itself */
  }
}

type EarlyPayListing = {
  slug: string;
  title: string;
  embedSig: string;
  unlockContract: string;
  priceWei: string;
  paymentAsset: string;
  allowALaCarte: boolean;
};

/** The script tag for an article's page, or "" when it can't be paid by card. */
export function earlyPayScript(listing: EarlyPayListing | null | undefined): string {
  if (!listing || listing.paymentAsset !== "usdc" || listing.allowALaCarte === false || !listing.unlockContract) return "";
  if (!cardAvailableFor(centsForUsdcAtomic(listing.priceWei))) return "";
  const articleId = listing.slug;
  const article = { articleId, title: listing.title, embedSig: listing.embedSig, contract: listing.unlockContract };
  // "<" is escaped so a title can't close the script tag.
  const data = [article, earlyPaySkipKeys(articleId)].map((v) => JSON.stringify(v).replace(/</g, "\\u003c"));
  return `<script>(${startEarlyPay})(${data.join(", ")}, ${returnUrlWithSession}, ${cardSessionBody});</script>`;
}

/**
 * The answer to the page's early request, once, if it asked for exactly this
 * session and the reader hasn't paid or signed in since. Otherwise null.
 */
export function takeEarlyPay(body: string, articleId: string): Promise<Response> | null {
  const page = globalThis as unknown as EarlyPayWindow;
  const early = page.__opEarlyPay;
  if (!early || early.body !== body) return null;
  page.__opEarlyPay = null;
  if (Date.now() - early.at > EARLY_PAY_MAX_AGE_MS) return null;
  try {
    if (earlyPaySkipKeys(articleId).some((key) => localStorage.getItem(key))) return null;
  } catch {
    return null;
  }
  return early.response;
}
