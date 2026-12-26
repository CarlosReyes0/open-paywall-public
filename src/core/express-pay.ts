/**
 * One-tap Apple Pay / Google Pay on a locked article.
 *
 * The wallet button sits on the article itself instead of inside checkout.
 * Apple Pay only works on domains registered with Stripe, so the button shows
 * only on Open Paywall's own pages (not inside a writer's site or a frame).
 * It uses the same card checkout, so the card minimum applies.
 */
import { cardAvailableFor } from "./article-price.js";

export type ExpressPayContext = {
  /** Origin of the page showing the article. */
  pageOrigin: string;
  /** Origin of Open Paywall (where checkout runs). */
  checkoutOrigin: string;
  framed: boolean;
  onchain: boolean;
  /** Price in dollars, as the widget shows it. */
  price: string;
  /** The article is priced in USDC (card prices come straight from it). */
  paysInUsdc: boolean;
  /** A Stripe publishable key is built in. */
  stripeKey: string;
};

function originOf(raw: string): string | null {
  try {
    const url = new URL(String(raw || ""));
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Price in whole cents, or null when it isn't a price. */
export function expressPayPriceCents(price: string): number | null {
  const n = Number(String(price ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

/** The article can be paid by card or wallet at all: a key, a USDC price, at least the card minimum. */
function walletPayable(ctx: ExpressPayContext): boolean {
  if (!ctx.stripeKey.trim()) return false;
  if (!ctx.onchain || !ctx.paysInUsdc) return false;
  return cardAvailableFor(expressPayPriceCents(ctx.price));
}

/** The page is Open Paywall's own, not in a frame: Apple Pay can run right here. */
function onOwnPage(ctx: ExpressPayContext): boolean {
  if (ctx.framed) return false;
  const page = originOf(ctx.pageOrigin);
  const home = originOf(ctx.checkoutOrigin);
  return Boolean(page && home && page === home);
}

/** Whether the locked article may show the one-tap wallet button. */
export function expressPayEligible(ctx: ExpressPayContext): boolean {
  return walletPayable(ctx) && onOwnPage(ctx);
}

/**
 * On a writer's site or in a frame, Apple Pay can't run on the page (Apple
 * checks the site's address). The button opens Open Paywall's Apple Pay page
 * instead, where it can. Same card minimum.
 */
export function walletHandoffEligible(ctx: ExpressPayContext): boolean {
  return walletPayable(ctx) && !onOwnPage(ctx);
}

/**
 * The device may have Apple Pay. In a frame Safari can refuse to answer; then
 * the button still shows, and Open Paywall's page checks for real.
 */
export function deviceMayHaveApplePay(aps: { canMakePayments?: () => boolean } | null | undefined): boolean {
  if (!aps || typeof aps.canMakePayments !== "function") return false;
  try {
    return Boolean(aps.canMakePayments());
  } catch {
    return true;
  }
}

/** Line under the button that opens Open Paywall's Apple Pay page. */
export function walletHandoffHint(priceLabel = ""): string {
  const price = priceLabel.trim() ? `${priceLabel.trim()} + tax. ` : "Plus tax. ";
  return `${price}Opens Open Paywall to pay with Face ID or Touch ID.`;
}

/** Host shown as "From …" on the Apple Pay page. Empty for Open Paywall itself or a bad origin. */
export function walletFromHost(parentOrigin: string, checkoutOrigin: string): string {
  const parent = originOf(parentOrigin);
  if (!parent || parent === originOf(checkoutOrigin)) return "";
  return new URL(parent).host;
}

export type ExpressWallets = { applePay?: boolean; googlePay?: boolean } | null | undefined;

/** Wallets the one-tap button offers. Link, Klarna and the rest stay in checkout. */
export const EXPRESS_PAY_METHODS = {
  applePay: "auto",
  googlePay: "auto",
  link: "never",
  paypal: "never",
  amazonPay: "never",
  klarna: "never",
} as const;

/** True when the device offers a wallet the button can show. */
export function expressWalletAvailable(wallets: ExpressWallets): boolean {
  return Boolean(wallets?.applePay || wallets?.googlePay);
}

/** Line under the wallet button. Card and wallet charges add sales tax; USDC doesn't. */
export function expressPayHint(wallets: ExpressWallets, priceLabel = ""): string {
  const price = priceLabel.trim() ? `${priceLabel.trim()} + tax. ` : "Plus tax. ";
  if (wallets?.applePay) return `${price}One tap with Face ID. No account needed.`;
  return `${price}One tap. No account needed.`;
}

/** Note shown once the article opens after a one-tap payment. */
export function expressPaidNote(email: string | null | undefined, signedInAs = ""): string {
  if (signedInAs) return `It's saved to your library in Account. Sign in with ${signedInAs} to read it on any device.`;
  const e = String(email ?? "").trim();
  if (!e) return "It's saved on this device.";
  return `It's saved on this device. To read it on another device, sign in with ${e}.`;
}

/** Paid, but the article token couldn't be fetched: how to get the article back. */
export const EXPRESS_PAID_UNCONFIRMED =
  "Your payment went through, but the article didn't open. Tap Card, then “Get it back” with the email from your payment.";
