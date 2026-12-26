/** Shared protocol between the embed widget and the hosted checkout page. */

/** Canonical source sent by checkout — keep stable so older widgets keep working. */
export const CHECKOUT_MESSAGE_SOURCE = "mon-unlock-checkout" as const;

/** Accepted sources when receiving postMessage (legacy + Open Paywall). */
export const CHECKOUT_MESSAGE_SOURCES = [
  CHECKOUT_MESSAGE_SOURCE,
  "openpaywall-checkout",
] as const;

export type CheckoutMessageSource = (typeof CHECKOUT_MESSAGE_SOURCES)[number];

export const DEFAULT_CHECKOUT_ORIGIN = "https://openpaywall.app";

/** Query params written onto the article URL after a successful fiat pay (mobile / same-tab). */
export const FIAT_SESSION_PARAM = "mon_fiat_session";
export const FIAT_ARTICLE_PARAM = "mon_article_id";
/** Wallet that paid on-chain in a same-tab (mobile) checkout. Only a hint: the widget checks the chain. */
export const UNLOCK_WALLET_PARAM = "mon_unlock_wallet";

const WIDGET_SCRIPT_MARKERS = ["/dist/mon-unlock.js", "/dist/openpaywall.js"] as const;

export type CheckoutUnlockedMessage = {
  source: CheckoutMessageSource;
  type: "mon:unlocked";
  articleId: string;
  /** On-chain / Privy path */
  address?: string;
  txHash?: string;
  /** Stripe fiat path — session token proves entitlement in Supabase */
  fiatSession?: string;
  mode?: "onchain" | "fiat";
  /**
   * Paid body loaded by the checkout popup when the paying wallet lives only
   * there (Privy). The article page uses it only after the chain confirms the unlock.
   */
  body?: string;
};

export type CheckoutClosedMessage = {
  source: CheckoutMessageSource;
  type: "mon:checkout-closed";
  articleId: string;
  reason?: string;
  /** Charged but not yet unlocked: the Stripe Checkout session to keep checking. */
  paidSession?: string;
  paidAccount?: string;
  paidWait?: boolean;
  paidAt?: number;
};

/** Return-URL params for a payment that went through but didn't unlock yet. */
export const PAID_SESSION_PARAM = "mon_paid_session";
export const PAID_ACCOUNT_PARAM = "mon_paid_account";
export const PAID_ARTICLE_PARAM = "mon_paid_article";
export const PAID_WAIT_PARAM = "mon_paid_wait";
export const PAID_HELD_PARAM = "mon_paid_held";
/** When the hold started (ms since epoch), so passing it back and forth doesn't extend it. */
export const PAID_AT_PARAM = "mon_paid_at";

function withPaidSession(
  returnUrl: string,
  articleId: string,
  sessionId: string,
  account?: string,
  wait?: boolean,
  at?: number
): string {
  try {
    const url = new URL(returnUrl);
    url.searchParams.set(PAID_SESSION_PARAM, sessionId);
    url.searchParams.set(PAID_ARTICLE_PARAM, articleId);
    if (wait) url.searchParams.set(PAID_WAIT_PARAM, "1");
    else url.searchParams.delete(PAID_WAIT_PARAM);
    if (at) url.searchParams.set(PAID_AT_PARAM, String(at));
    if (account) url.searchParams.set(PAID_ACCOUNT_PARAM, account);
    else url.searchParams.delete(PAID_ACCOUNT_PARAM);
    return url.toString();
  } catch {
    return returnUrl;
  }
}

export type CheckoutMessage = CheckoutUnlockedMessage | CheckoutClosedMessage;

export const CHECKOUT_PAY_CHOICES = ["card", "crypto", "wallet", "bought"] as const;
export type CheckoutPay = (typeof CHECKOUT_PAY_CHOICES)[number];

export type CheckoutParams = {
  articleId: string;
  title: string;
  price: string;
  contract: string;
  embedSig: string;
  parentOrigin: string;
  /** Full article page URL — used to send mobile / same-tab users back after pay. */
  returnUrl?: string;
  /** "usdc" settles USDC to publisher; omit/mon = legacy MON path. */
  paymentAsset?: string;
  /**
   * Which payment the reader picked in the widget: card first, crypto first,
   * or "wallet" for the Apple Pay page opened from a writer's site.
   * "bought" opens the email sign-in for a reader who already paid.
   */
  pay?: CheckoutPay;
  /**
   * Checkout replaced the article in this same tab (mobile, or a blocked popup).
   * Any window.opener then belongs to an earlier page, not this article.
   */
  sameTab?: boolean;
  /**
   * The embed runs in a frame on this origin (a site builder's host).
   * Checkout then finishes on Open Paywall and only tells the frame "paid".
   */
  frameOrigin?: string;
  /** Charged already for this article: checkout opens in its paid state. */
  paidSession?: string;
  paidAccount?: string;
  /** The charge may still be finishing (a Stripe return), so "not paid" is not final. */
  paidWait?: boolean;
  /** Charged in another tab, session not known here: checkout still opens without payment. */
  paidHeld?: boolean;
  paidAt?: number;
};

export const SAME_TAB_PARAM = "tab";
export const FRAME_ORIGIN_PARAM = "frameOrigin";

/**
 * Tells a framed embed that the reader paid for this article. It carries no
 * wallet, session or body: the article opens on Open Paywall instead.
 */
export type CheckoutPaidNotice = {
  source: CheckoutMessageSource;
  type: "mon:paid";
  articleId: string;
};

/**
 * Charged but not unlocked yet. Its own type, so widgets built before it
 * (which treat any "mon:paid" as unlocked) simply ignore it.
 */
export type CheckoutPaidPendingNotice = {
  source: CheckoutMessageSource;
  type: "mon:paid-pending";
  articleId: string;
  paidSession?: string;
  paidAccount?: string;
  paidWait?: boolean;
  /** No session id: this frame's origin wasn't checked. */
  paidPending?: boolean;
  paidAt?: number;
};

export function isCheckoutPaidPendingNotice(data: unknown): data is CheckoutPaidPendingNotice {
  if (!data || typeof data !== "object") return false;
  const msg = data as Partial<CheckoutPaidPendingNotice>;
  return (
    msg.type === "mon:paid-pending" &&
    typeof msg.articleId === "string" &&
    typeof msg.source === "string" &&
    (CHECKOUT_MESSAGE_SOURCES as readonly string[]).includes(msg.source)
  );
}

export function isCheckoutPaidNotice(data: unknown): data is CheckoutPaidNotice {
  if (!data || typeof data !== "object") return false;
  const msg = data as Partial<CheckoutPaidNotice>;
  return (
    msg.type === "mon:paid" &&
    typeof msg.articleId === "string" &&
    typeof msg.source === "string" &&
    (CHECKOUT_MESSAGE_SOURCES as readonly string[]).includes(msg.source)
  );
}

/** sessionStorage key for the paid body checkout hands back to a same-origin article. */
export function paidBodyStorageKey(articleId: string, wallet: string): string {
  return `op-paid-body:${articleId.trim()}:${wallet.trim().toLowerCase()}`;
}

/** Read and remove a paid body checkout left for this article and wallet. */
export function takePaidBodyHandoff(
  articleId: string,
  wallet: string,
  storage: Pick<Storage, "getItem" | "removeItem"> | null = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : null
): string | null {
  if (!storage) return null;
  try {
    const key = paidBodyStorageKey(articleId, wallet);
    const body = storage.getItem(key);
    storage.removeItem(key);
    return body && body.trim() ? body : null;
  } catch {
    return null;
  }
}

export function getCheckoutBaseUrl(): string {
  if (typeof import.meta !== "undefined" && import.meta.env?.VITE_CHECKOUT_ORIGIN) {
    return String(import.meta.env.VITE_CHECKOUT_ORIGIN).replace(/\/$/, "");
  }
  if (typeof window !== "undefined" && window.location?.origin) {
    // When the widget is loaded from our CDN, prefer that origin for checkout.
    try {
      const scripts = Array.from(document.getElementsByTagName("script"));
      const self = scripts.find(
        (s) => s.src && WIDGET_SCRIPT_MARKERS.some((marker) => s.src.includes(marker))
      );
      if (self?.src) {
        return new URL(self.src).origin;
      }
    } catch {
      /* ignore */
    }
  }
  return DEFAULT_CHECKOUT_ORIGIN;
}

export function buildCheckoutUrl(params: CheckoutParams, baseUrl = getCheckoutBaseUrl()): string {
  const url = new URL("/unlock.html", baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  url.searchParams.set("articleId", params.articleId);
  url.searchParams.set("title", params.title);
  url.searchParams.set("price", params.price);
  url.searchParams.set("contract", params.contract);
  if (params.embedSig) url.searchParams.set("embedSig", params.embedSig);
  url.searchParams.set("parentOrigin", params.parentOrigin);
  if (params.paymentAsset) url.searchParams.set("paymentAsset", params.paymentAsset);
  if (params.pay && CHECKOUT_PAY_CHOICES.includes(params.pay)) {
    url.searchParams.set("pay", params.pay);
  }
  if (params.sameTab) url.searchParams.set(SAME_TAB_PARAM, "same");
  if (params.frameOrigin) url.searchParams.set(FRAME_ORIGIN_PARAM, params.frameOrigin);
  if (params.paidSession?.startsWith("cs_")) {
    url.searchParams.set(PAID_SESSION_PARAM, params.paidSession);
    if (params.paidAccount) url.searchParams.set(PAID_ACCOUNT_PARAM, params.paidAccount);
    if (params.paidWait) url.searchParams.set(PAID_WAIT_PARAM, "1");
    if (params.paidAt) url.searchParams.set(PAID_AT_PARAM, String(params.paidAt));
  } else if (params.paidHeld) {
    url.searchParams.set(PAID_HELD_PARAM, "1");
    if (params.paidAt) url.searchParams.set(PAID_AT_PARAM, String(params.paidAt));
  }
  if (params.returnUrl) {
    try {
      const ret = new URL(params.returnUrl);
      if (ret.protocol === "http:" || ret.protocol === "https:") {
        url.searchParams.set("returnUrl", ret.toString());
      }
    } catch {
      /* ignore invalid returnUrl */
    }
  }
  return url.toString();
}

/**
 * Whether checkout hands its result back to Open Paywall's own pages (the
 * embed parent is this same origin). Anywhere else, the reader taps first.
 */
export function returnsToOpenPaywall(parentOrigin: string, pageOrigin: string): boolean {
  try {
    const parent = new URL(parentOrigin);
    const page = new URL(pageOrigin);
    return (parent.protocol === "https:" || parent.protocol === "http:") && parent.origin === page.origin;
  } catch {
    return false;
  }
}

/**
 * URL checkout may navigate to after pay or cancel.
 * Our own origin is always allowed. The embed parent is allowed only when
 * the document referrer is that same parent, so a crafted link cannot pick
 * an unrelated host. Anything else is dropped.
 */
export function checkoutReturnTarget(
  returnUrl: string | null | undefined,
  options: { pageOrigin: string; parentOrigin?: string; referrer?: string }
): string | null {
  const raw = String(returnUrl || "").trim();
  if (!raw || /[\s\\]/.test(raw)) return null;
  let target: URL;
  let page: URL;
  try {
    target = new URL(raw);
    page = new URL(options.pageOrigin);
  } catch {
    return null;
  }
  if (target.username || target.password) return null;
  if (target.protocol !== "http:" && target.protocol !== "https:") return null;
  if (target.origin === page.origin) return target.toString();

  const parentRaw = String(options.parentOrigin || "").trim();
  const referrerRaw = String(options.referrer || "").trim();
  if (!parentRaw || !referrerRaw) return null;
  try {
    const parent = new URL(parentRaw);
    const referrer = new URL(referrerRaw);
    if (parent.protocol !== "http:" && parent.protocol !== "https:") return null;
    if (referrer.protocol !== "http:" && referrer.protocol !== "https:") return null;
    if (target.origin === parent.origin && referrer.origin === parent.origin) {
      return target.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/** Article URL + fiat session so the widget can unlock after a same-tab mobile checkout. */
export function buildArticleReturnUrl(
  returnUrl: string,
  params: { articleId: string; fiatSession?: string; wallet?: string }
): string {
  const url = new URL(returnUrl);
  if (params.fiatSession) url.searchParams.set(FIAT_SESSION_PARAM, params.fiatSession);
  if (params.wallet && /^0x[a-fA-F0-9]{40}$/.test(params.wallet)) {
    url.searchParams.set(UNLOCK_WALLET_PARAM, params.wallet.toLowerCase());
  }
  url.searchParams.set(FIAT_ARTICLE_PARAM, params.articleId);
  return url.toString();
}

/** Wallet hint from a same-tab crypto checkout, or null. */
export function readWalletReturnFromLocation(
  search = typeof window !== "undefined" ? window.location.search : ""
): { articleId: string; wallet: string } | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const wallet = params.get(UNLOCK_WALLET_PARAM)?.trim().toLowerCase() ?? "";
  const articleId = params.get(FIAT_ARTICLE_PARAM)?.trim() ?? "";
  if (!articleId || !/^0x[a-f0-9]{40}$/.test(wallet)) return null;
  return { articleId, wallet };
}

export function readFiatReturnFromLocation(
  search = typeof window !== "undefined" ? window.location.search : ""
): {
  articleId: string;
  fiatSession: string;
} | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const fiatSession = params.get(FIAT_SESSION_PARAM)?.trim() ?? "";
  const articleId = params.get(FIAT_ARTICLE_PARAM)?.trim() ?? "";
  if (!fiatSession || !articleId) return null;
  return { articleId, fiatSession };
}

/** Remove fiat return params from the address bar without reloading. */
export function clearFiatReturnParams(): void {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (
      !url.searchParams.has(FIAT_SESSION_PARAM) &&
      !url.searchParams.has(FIAT_ARTICLE_PARAM) &&
      !url.searchParams.has(UNLOCK_WALLET_PARAM)
    ) {
      return;
    }
    url.searchParams.delete(FIAT_SESSION_PARAM);
    url.searchParams.delete(FIAT_ARTICLE_PARAM);
    url.searchParams.delete(UNLOCK_WALLET_PARAM);
    window.history.replaceState({}, "", url.toString());
  } catch {
    /* ignore */
  }
}

function isAcceptedCheckoutSource(source: unknown): source is CheckoutMessageSource {
  return (
    typeof source === "string" &&
    (CHECKOUT_MESSAGE_SOURCES as readonly string[]).includes(source)
  );
}

export function isCheckoutMessage(data: unknown): data is CheckoutMessage {
  if (!data || typeof data !== "object") return false;
  const msg = data as Partial<CheckoutMessage>;
  if (!isAcceptedCheckoutSource(msg.source)) return false;
  if (msg.type === "mon:unlocked") {
    if (typeof msg.articleId !== "string") return false;
    const hasAddress = typeof msg.address === "string" && msg.address.length > 0;
    const hasFiat = typeof msg.fiatSession === "string" && msg.fiatSession.length > 0;
    if (msg.body !== undefined && (typeof msg.body !== "string" || msg.body.length > 2_000_000)) {
      return false;
    }
    return hasAddress || hasFiat;
  }
  if (msg.type === "mon:checkout-closed") {
    return typeof msg.articleId === "string";
  }
  return false;
}

export function postCheckoutMessage(
  target: Window | null | undefined,
  targetOrigin: string,
  message: CheckoutMessage
): void {
  if (!target || !targetOrigin) return;
  target.postMessage(message, targetOrigin);
}

/** What checkout does when the reader finishes: where to send them, and how. */
export type CheckoutFinishPlan = {
  /** Tell the article tab that opened checkout. */
  notifyOpener: boolean;
  /** Go here right away (same-tab checkout, or the opener is gone). */
  redirectNow: string | null;
  /** Try to close this tab; if the browser ignores that, go here after a moment. */
  closeThenRedirect: string | null;
  /** True when nothing can move the reader on, so the page must say "close this tab". */
  stranded: boolean;
};

/**
 * Decide how checkout finishes. iOS Safari often ignores window.close() on a
 * tab opened by the article, so every close also has a redirect fallback:
 * card, crypto and cancel alike.
 */
export function planCheckoutFinish(input: {
  openerAlive: boolean;
  returnUrl: string | null;
  articleId: string;
  message: CheckoutMessage;
  preferRedirect?: boolean;
}): CheckoutFinishPlan {
  const { openerAlive, returnUrl, articleId, message } = input;
  const unlocked = message.type === "mon:unlocked";
  const fiatSession = unlocked && message.fiatSession ? message.fiatSession : null;
  const wallet = unlocked && !fiatSession && message.address ? message.address : null;
  const paidSession =
    message.type === "mon:checkout-closed" && message.paidSession?.startsWith("cs_") ? message.paidSession : null;

  const target = !returnUrl
    ? null
    : fiatSession
      ? buildArticleReturnUrl(returnUrl, { articleId, fiatSession })
      : wallet
        ? buildArticleReturnUrl(returnUrl, { articleId, wallet })
        : paidSession && message.type === "mon:checkout-closed"
          ? withPaidSession(returnUrl, articleId, paidSession, message.paidAccount, message.paidWait, message.paidAt)
          : returnUrl;

  const redirectNow =
    Boolean(target) &&
    (input.preferRedirect || !openerAlive || message.type === "mon:checkout-closed");
  if (redirectNow) {
    return { notifyOpener: openerAlive, redirectNow: target, closeThenRedirect: null, stranded: false };
  }
  if (openerAlive) {
    return { notifyOpener: true, redirectNow: null, closeThenRedirect: target, stranded: false };
  }
  // No opener and no safe return URL: the reader has to close the tab themselves.
  return { notifyOpener: false, redirectNow: null, closeThenRedirect: null, stranded: true };
}

/** Shown by the page widget when payments can't run on this site. */
export const SITE_NOT_VERIFIED_MESSAGE =
  "Payments for this article only work on the writer's verified site. You can read and buy it on Open Paywall.";

/**
 * May payments for this article run on a page at `pageOrigin`? Pages on
 * Open Paywall itself always may; any other site asks the server, which
 * checks the writer's verified sites. Throws when the server can't answer.
 */
export async function paymentSiteAllowed(input: {
  baseUrl: string;
  /** The article being paid for. Without one, the writer's sites are checked. */
  articleId?: string;
  writer?: string;
  pageOrigin: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (returnsToOpenPaywall(input.pageOrigin, input.baseUrl)) return true;
  const base = input.baseUrl.replace(/\/$/, "");
  const subject = input.articleId
    ? `articleId=${encodeURIComponent(input.articleId)}`
    : `writer=${encodeURIComponent(input.writer || "")}`;
  const url = `${base}/api/checkout/site?${subject}&origin=${encodeURIComponent(input.pageOrigin)}`;
  const res = await (input.fetchImpl ?? fetch)(url, { cache: "no-store" });
  if (!res.ok) throw new Error("site_check_failed");
  const data = (await res.json().catch(() => ({}))) as { allowed?: unknown };
  return data.allowed === true;
}
