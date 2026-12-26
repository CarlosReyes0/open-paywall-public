/**
 * Mounts Stripe's wallet button (Apple Pay / Google Pay) on a locked article.
 * Uses the same card checkout session as the checkout page, then trades the
 * paid session for the article's card session token.
 */
import type { StripeExpressCheckoutElementConfirmEvent } from "@stripe/stripe-js";
import { cardReaderHeaders } from "../core/card-signin.js";
import { cardSessionBody, returnUrlWithSession, takeEarlyPay, type CardSessionInput } from "../core/early-pay.js";
import { EXPRESS_PAY_METHODS, expressWalletAvailable, type ExpressWallets } from "../core/express-pay.js";

export type ExpressPayInput = {
  stripeKey: string;
  /** Open Paywall origin that serves the card API. */
  apiBase: string;
  articleId: string;
  title: string;
  embedSig: string;
  contract: string;
  /** Page to come back to if a wallet ever needs a redirect. */
  returnUrl: string;
  /** Article price in cents, for the device wallet check. */
  amountCents: number;
  /** Called once Stripe knows which wallets this device has. */
  onReady: (wallets: ExpressWallets) => void;
  onBusy: (busy: boolean) => void;
  onPaid: (result: { sessionToken: string; email: string | null }) => void;
  onError: (message: string) => void;
  /** Charged: called before the article token is asked for. */
  onCharged: (paid: ExpressCharge) => void;
  /** Paid, but the article token couldn't be fetched. The button is gone by then. */
  onPaidUnconfirmed: (paid: ExpressCharge) => void;
};

export type ExpressCharge = { sessionId: string; stripeAccount?: string };

export type ExpressPayHandle = { destroy: () => void };

type CreateResult = {
  clientSecret?: string;
  sessionId?: string;
  stripeAccount?: string;
  error?: string;
};

async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ ok: boolean; data: T }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  let data = {} as T;
  try {
    data = (await res.json()) as T;
  } catch {
    /* empty body */
  }
  return { ok: res.ok, data };
}

function validStripeAccount(value: unknown): string | undefined {
  const v = String(value ?? "").trim();
  return /^acct_[A-Za-z0-9]{6,64}$/.test(v) ? v : undefined;
}

/** The session the page asked for as it opened, or null if there is none to use. */
async function earlySession(body: string, articleId: string): Promise<CreateResult | null> {
  try {
    const res = await takeEarlyPay(body, articleId);
    if (!res?.ok) return null;
    const data = (await res.json()) as CreateResult;
    return data.clientSecret && data.sessionId ? data : null;
  } catch {
    return null;
  }
}

/**
 * Trade the paid session for the card session token. Retries for a few
 * seconds: the payment can still be settling, or the network can drop.
 */
export async function confirmWithRetry(
  api: string,
  sessionId: string,
  stripeAccount: string | undefined,
  attempts = 5
): Promise<string | null> {
  return (await confirmPaidStatus(api, sessionId, stripeAccount, attempts)).token;
}

/**
 * Answers that mean this session is not a payment for the article: stop waiting on it.
 * "not_paid" is not one: some ways to pay finish a little after the reader returns.
 */
const NOT_PAID_REASONS = new Set(["wrong_product", "wrong_account", "not_completed"]);

/** Like confirmWithRetry, and also says when the session is not a payment for the article. */
export async function confirmPaidStatus(
  api: string,
  sessionId: string,
  stripeAccount: string | undefined,
  attempts = 5,
  /** Checkout already saw this charge succeed, so "not_paid" means it never was one. */
  strict = false,
  /** The article this charge should open: a session for another article is not this one's payment. */
  expectedArticleId = ""
): Promise<{
  token: string | null;
  notPaid: boolean;
  unpaid: boolean;
  other?: { articleId: string; token: string };
}> {
  let unpaid = false;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await postJson<{ sessionToken?: string; granted?: boolean; reason?: string; articleId?: string }>(
        `${api}/api/stripe/confirm`,
        {
          sessionId,
          ...(stripeAccount ? { stripeAccount } : {}),
        }
      );
      if (res.ok && res.data.sessionToken) {
        if (expectedArticleId && res.data.articleId && res.data.articleId !== expectedArticleId) {
          // Paid, for another article: hand it to that article's widget, and it isn't this one's payment.
          return { token: null, notPaid: true, unpaid: false, other: { articleId: res.data.articleId, token: res.data.sessionToken } };
        }
        return { token: res.data.sessionToken, notPaid: false, unpaid: false };
      }
      const reason = String(res.data.reason);
      if (res.ok && res.data.granted === false && (NOT_PAID_REASONS.has(reason) || (strict && reason === "not_paid"))) {
        return { token: null, notPaid: true, unpaid: false };
      }
      unpaid = res.ok && reason === "not_paid";
      // No such session: not a payment. Another bad request won't change on retry, but says nothing either way.
      const error = !res.ok && res.data ? String((res.data as { error?: string }).error ?? "") : "";
      if (error === "invalid_session") return { token: null, notPaid: true, unpaid: false };
      if (error.startsWith("invalid_")) return { token: null, notPaid: false, unpaid: false };
    } catch {
      unpaid = false;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 600 * (i + 1)));
  }
  return { token: null, notPaid: false, unpaid };
}

/** Why the button did or didn't show, on the element, for checking on a phone. */
function note(container: HTMLElement, reason: string) {
  try {
    container.dataset.express = reason;
    container.dispatchEvent(new CustomEvent("op-express-note", { detail: reason, bubbles: true }));
    console.info(`[open-paywall] one-tap pay: ${reason}`);
  } catch {
    /* ignore */
  }
}

type WalletProbe = {
  paymentRequest: (o: {
    country: string;
    currency: string;
    total: { label: string; amount: number };
  }) => { canMakePayment: () => Promise<{ applePay?: boolean; googlePay?: boolean } | null> };
};

/**
 * Safari answers for Apple Pay itself (ApplePaySession), which is what
 * Stripe's button uses. Other browsers ask Stripe about Google Pay.
 */
async function deviceHasWallet(stripe: WalletProbe, amountCents: number): Promise<boolean> {
  try {
    const aps = (globalThis as { ApplePaySession?: { canMakePayments?: () => boolean } }).ApplePaySession;
    if (aps?.canMakePayments?.()) return true;
  } catch {
    /* not Safari, or Apple Pay blocked here */
  }
  try {
    const can = await stripe
      .paymentRequest({ country: "US", currency: "usd", total: { label: "Open Paywall", amount: amountCents } })
      .canMakePayment();
    return expressWalletAvailable(can);
  } catch {
    return false;
  }
}

/**
 * Mount the wallet button into `container`. Resolves to null (and calls
 * onReady with no wallets) when this device has no Apple Pay or Google Pay,
 * or card checkout can't start for this article.
 */
export async function mountExpressPay(
  container: HTMLElement,
  input: ExpressPayInput
): Promise<ExpressPayHandle | null> {
  const api = input.apiBase.replace(/\/$/, "");
  const { loadStripe } = await import("@stripe/stripe-js/pure");
  const platform = await loadStripe(input.stripeKey).catch(() => null);
  if (!platform) {
    note(container, "stripe-js-failed");
    input.onReady(null);
    return null;
  }
  // Ask the device first, so pages without Apple Pay or Google Pay never make a checkout session.
  if (!(await deviceHasWallet(platform, input.amountCents))) {
    note(container, "no-wallet");
    input.onReady(null);
    return null;
  }

  let created: CreateResult;
  try {
    const body: CardSessionInput = {
      articleId: input.articleId,
      title: input.title,
      embedSig: input.embedSig,
      contract: input.contract,
      returnUrl: returnUrlWithSession(input.returnUrl),
    };
    const early = await earlySession(cardSessionBody(body), input.articleId);
    if (early) {
      created = early;
    } else {
      const res = await postJson<CreateResult>(`${api}/api/stripe/create-intent`, body, cardReaderHeaders());
      if (!res.ok || !res.data.clientSecret || !res.data.sessionId) {
        note(container, `create-failed:${res.data.error ?? "unknown"}`);
        input.onReady(null);
        return null;
      }
      created = res.data;
    }
  } catch {
    note(container, "create-network-error");
    input.onReady(null);
    return null;
  }

  const stripeAccount = validStripeAccount(created.stripeAccount);
  const stripe = stripeAccount
    ? await loadStripe(input.stripeKey, { stripeAccount }).catch(() => null)
    : platform;
  if (!stripe) {
    input.onReady(null);
    return null;
  }

  const checkout = stripe.initCheckoutElementsSdk({ clientSecret: created.clientSecret! });
  const loaded = await checkout.loadActions();
  if (loaded.type !== "success") {
    note(container, `load-actions:${loaded.error?.message ?? "failed"}`);
    input.onReady(null);
    return null;
  }
  const actions = loaded.actions;

  const element = checkout.createExpressCheckoutElement({
    paymentMethods: EXPRESS_PAY_METHODS,
    // Same layout as the checkout page, where Apple Pay is known to show.
    buttonTheme: { applePay: "black" },
    buttonHeight: 50,
    layout: { maxColumns: 1, maxRows: 2, overflow: "auto" },
  } as Parameters<typeof checkout.createExpressCheckoutElement>[0]);

  element.on("loaderror", (event: { error?: { message?: string; type?: string } }) => {
    note(container, `stripe-error:${event?.error?.message || event?.error?.type || "unknown"}`);
    if (!destroyed) input.onReady(null);
  });

  let destroyed = false;
  element.on("ready", ({ availablePaymentMethods }) => {
    if (destroyed) return;
    const wallets = availablePaymentMethods
      ? { applePay: Boolean(availablePaymentMethods.applePay), googlePay: Boolean(availablePaymentMethods.googlePay) }
      : null;
    note(
      container,
      expressWalletAvailable(wallets)
        ? "ready"
        : `stripe-no-wallet:${JSON.stringify(availablePaymentMethods ?? null)}`
    );
    input.onReady(expressWalletAvailable(wallets) ? wallets : null);
  });

  element.on("confirm", (event: StripeExpressCheckoutElementConfirmEvent) => {
    void (async () => {
      input.onBusy(true);
      input.onError("");
      try {
        // Stripe wants the total read before confirming; the sheet shows it.
        const session = actions.getSession();
        void session.total?.total?.amount;
        const result = await actions.confirm({ redirect: "if_required", expressCheckoutConfirmEvent: event });
        if (result.type === "error") {
          const message = result.error.message || "Payment was not completed.";
          event.paymentFailed?.({ reason: "fail", message });
          input.onError(message);
          return;
        }
        const email = result.session?.email ?? actions.getSession().email ?? null;
        const charge = { sessionId: created.sessionId!, stripeAccount };
        input.onCharged(charge);
        const sessionToken = await confirmWithRetry(api, charge.sessionId, stripeAccount);
        if (!sessionToken) {
          // The session is paid: never offer its button again.
          destroyed = true;
          try {
            element.destroy();
          } catch {
            /* already gone */
          }
          input.onPaidUnconfirmed(charge);
          return;
        }
        input.onPaid({ sessionToken, email });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Payment failed.";
        event.paymentFailed?.({ reason: "fail", message });
        input.onError(message);
      } finally {
        input.onBusy(false);
      }
    })();
  });

  element.mount(container);
  return {
    destroy: () => {
      destroyed = true;
      try {
        element.destroy();
      } catch {
        /* already gone */
      }
    },
  };
}
