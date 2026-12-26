/**
 * Small rules for when the widget may show an article as unlocked.
 * Kept here, apart from the Lit component, so they can be tested.
 */

export type Entitlement = {
  /** The server confirmed this card / Apple Pay session for this article. */
  fiatEntitled: boolean;
  /** Lowercase wallet the server last confirmed (purchase or subscription), or null. */
  serverEntitledFor: string | null;
  /** The chain confirmed an unlock for `chainReturnFor` (or for a page with no wallet). */
  chainReturnVerified?: boolean;
  /** Lowercase wallet that chain confirmation belongs to. */
  chainReturnFor?: string | null;
  /**
   * This device bought the article and the chain confirmed it. It stays
   * unlocked here whichever wallet is connected: the paid text is already
   * stored on this device.
   */
  deviceOwned?: boolean;
};

export function normalizeWallet(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

/**
 * After an on-chain check, should the article stay unlocked?
 * A card purchase or a subscription stays for the wallet it belongs to.
 * A chain confirmation stays for that wallet, or when the page has no wallet yet.
 */
export function unlockedAfterOnchainCheck(
  onchain: boolean,
  wallet: string | null | undefined,
  ent: Entitlement
): boolean {
  if (onchain) return true;
  if (ent.fiatEntitled) return true;
  if (ent.deviceOwned) return true;
  const w = normalizeWallet(wallet);
  if (ent.chainReturnVerified) {
    const verified = normalizeWallet(ent.chainReturnFor);
    if (!w || (verified && verified === w)) return true;
  }
  return Boolean(w && ent.serverEntitledFor && ent.serverEntitledFor === w);
}

export type AccountUnlockState = {
  unlocked: boolean;
  body: string | null;
  chainReturnFor: string | null;
  serverEntitledFor: string | null;
  fiatEntitled: boolean;
  txHash: string | null;
  /** See Entitlement.deviceOwned. */
  deviceOwned?: boolean;
};

/**
 * Access follows the connected address. A card unlock stays, and so does a
 * purchase this device made. Any other crypto unlock stays only when the new
 * address is the one that paid.
 */
export function stateAfterAccountSwitch(
  previous: string | null | undefined,
  next: string | null | undefined,
  state: AccountUnlockState
): AccountUnlockState {
  const prev = normalizeWallet(previous);
  const now = normalizeWallet(next);
  if (prev === now) return state;
  const chain = now && normalizeWallet(state.chainReturnFor) === now ? now : null;
  const server = now && normalizeWallet(state.serverEntitledFor) === now ? now : null;
  const deviceOwned = Boolean(state.deviceOwned);
  const keep = state.fiatEntitled || deviceOwned || Boolean(chain) || Boolean(server);
  return {
    fiatEntitled: state.fiatEntitled,
    deviceOwned,
    chainReturnFor: chain,
    serverEntitledFor: server,
    unlocked: keep,
    body: keep ? state.body : null,
    txHash: keep ? state.txHash : null,
  };
}

/** A purchase remembered on this device applies when no other wallet is connected. */
export function rememberedPurchaseApplies(
  savedWallet: string | null | undefined,
  connectedWallet: string | null | undefined
): boolean {
  const saved = normalizeWallet(savedWallet);
  if (!/^0x[a-f0-9]{40}$/.test(saved)) return false;
  const connected = normalizeWallet(connectedWallet);
  if (!connected) return true;
  return connected === saved;
}

/** Bind a paid read to the connected address so another address's cookie is not that read. */
export function withConnectedReader(
  params: URLSearchParams,
  reader: string | null | undefined
): URLSearchParams {
  const address = normalizeWallet(reader);
  if (/^0x[a-f0-9]{40}$/.test(address)) params.set("reader", address);
  return params;
}

/** Result of asking the server about a card session: yes, no, or no answer. */
export type FiatCheck = "allowed" | "denied" | "unreachable";

/**
 * Ask /api/access whether a card session unlocks the article. Retries a "no" a
 * few times, since the payment webhook can land a moment after checkout closes.
 */
export async function checkFiatSession(
  opts: {
    baseUrl: string;
    articleId: string;
    fiatSession: string;
    maxAttempts?: number;
  },
  deps: {
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<FiatCheck> {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const params = new URLSearchParams({
    article_id: opts.articleId,
    fiat_session: opts.fiatSession,
  });
  const url = `${opts.baseUrl}/api/access?${params.toString()}`;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 4);
  let answered = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await doFetch(url);
      if (res.ok) {
        answered = true;
        const data = (await res.json()) as { allowed?: boolean };
        if (data.allowed === true) return "allowed";
      } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        // Too many requests is not an answer about this payment.
        answered = true;
      }
    } catch {
      /* network error: try again */
    }
    if (attempt < maxAttempts - 1) await sleep(Math.floor(300 * Math.pow(1.5, attempt)));
  }
  return answered ? "denied" : "unreachable";
}

/** Confirm errors that can never succeed on retry, so a saved payment hash is dropped. */
const FINAL_SUBSCRIPTION_REJECTIONS = new Set([
  "tx_not_successful",
  "not_a_subscription_payment",
  "insufficient_payment",
  "invalid_tx_hash",
  "tx_hash_mismatch",
  "wrong_chain",
]);

export function isFinalSubscriptionRejection(error: unknown): boolean {
  return typeof error === "string" && FINAL_SUBSCRIPTION_REJECTIONS.has(error);
}
