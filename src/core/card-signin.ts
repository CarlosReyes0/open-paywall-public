/**
 * Optional sign-in for card readers, kept on this device (checkout's own site).
 * Signed in, any article this email bought by card opens without a new code,
 * and new card purchases are saved to this email. No wallet is involved.
 */
import { cardEmailLooksValid, cardRestoreErrorCopy, cleanRestoreCode } from "./card-restore.js";

export const CARD_SIGNIN_PATH = "/api/card/signin";
export const CARD_SIGNIN_VERIFY_PATH = "/api/card/signin/verify";
export const CARD_SIGNIN_ACCOUNT_PATH = "/api/card/signin/account";
export const CARD_PURCHASE_PATH = "/api/card/purchase";
export const CARD_LIBRARY_PATH = "/api/card/library";
export const CARD_SIGNIN_HEADER = "x-card-reader";
export const CARD_SIGNIN_STORAGE_KEY = "op-card-reader";

export const CARD_SIGNIN_SENT_COPY =
  "We sent a 6-digit code to your email. It expires in 15 minutes.";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStore(): Store | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export type CardReader = { email: string; token: string };

export function loadCardReader(store: Store | null = defaultStore()): CardReader | null {
  if (!store) return null;
  try {
    const raw = store.getItem(CARD_SIGNIN_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<CardReader>;
    if (typeof data.email !== "string" || typeof data.token !== "string" || !data.token) return null;
    return { email: data.email, token: data.token };
  } catch {
    return null;
  }
}

export function saveCardReader(reader: CardReader, store: Store | null = defaultStore()): void {
  try {
    store?.setItem(CARD_SIGNIN_STORAGE_KEY, JSON.stringify(reader));
  } catch {
    /* private mode: signed in for this visit only */
  }
}

export function clearCardReader(store: Store | null = defaultStore()): void {
  try {
    store?.removeItem(CARD_SIGNIN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

async function post(
  fetchImpl: FetchLike,
  path: string,
  body: Record<string, string>,
  headers: Record<string, string> = {}
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  let data: Record<string, unknown> = {};
  try {
    const parsed = await res.json();
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    data = {};
  }
  return { ok: res.ok, status: res.status, data };
}

const errorOf = (d: Record<string, unknown>) => (typeof d.error === "string" ? d.error : undefined);

export async function requestSigninCode(
  email: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ ok: true; message: string; requestId: string } | { ok: false; message: string }> {
  const e = email.trim();
  if (!cardEmailLooksValid(e)) return { ok: false, message: cardRestoreErrorCopy("invalid_email") };
  try {
    const { ok, data } = await post(fetchImpl, CARD_SIGNIN_PATH, { email: e });
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    return ok && requestId
      ? { ok: true, message: CARD_SIGNIN_SENT_COPY, requestId }
      : { ok: false, message: cardRestoreErrorCopy(errorOf(data)) };
  } catch {
    return { ok: false, message: cardRestoreErrorCopy(undefined) };
  }
}

export async function verifySigninCode(
  input: { email: string; code: string; requestId: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ ok: true; reader: CardReader } | { ok: false; message: string }> {
  const code = cleanRestoreCode(input.code);
  if (code.length !== 6) return { ok: false, message: cardRestoreErrorCopy("invalid_code") };
  try {
    const { ok, data } = await post(fetchImpl, CARD_SIGNIN_VERIFY_PATH, {
      email: input.email.trim(),
      code,
      requestId: input.requestId,
    });
    const token = typeof data.token === "string" ? data.token : "";
    const email = typeof data.email === "string" ? data.email : input.email.trim();
    if (ok && token) return { ok: true, reader: { email, token } };
    return { ok: false, message: cardRestoreErrorCopy(errorOf(data)) };
  } catch {
    return { ok: false, message: cardRestoreErrorCopy(undefined) };
  }
}

/**
 * Signed in on Account: its identity token signs this device in for card
 * purchases too, with no code. Null when that isn't possible.
 */
export async function accountCardSignin(
  identityToken: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<CardReader | null> {
  if (!identityToken) return null;
  try {
    const { ok, data } = await post(fetchImpl, CARD_SIGNIN_ACCOUNT_PATH, {}, { "privy-id-token": identityToken });
    return ok && typeof data.email === "string" && typeof data.token === "string" && data.token
      ? { email: data.email, token: data.token }
      : null;
  } catch {
    return null;
  }
}

export type LibraryArticle = {
  slug: string;
  title: string;
  author: string;
  boughtAt: string;
  /** Null when the article can't be opened any more. */
  href: string | null;
};

/** What the signed-in email bought by card. "signed_out" means forget the sign-in. */
export async function cardLibrary(
  token: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ state: "ok"; articles: LibraryArticle[] } | { state: "signed_out" | "error" }> {
  try {
    const { ok, status, data } = await post(fetchImpl, CARD_LIBRARY_PATH, {}, { [CARD_SIGNIN_HEADER]: token });
    if (status === 401) return { state: "signed_out" };
    if (!ok || !Array.isArray(data.articles)) return { state: "error" };
    return { state: "ok", articles: data.articles as LibraryArticle[] };
  } catch {
    return { state: "error" };
  }
}

/** Sent when card checkout starts, so the purchase is saved to the signed-in email. */
export function cardReaderHeaders(store: Store | null = defaultStore()): Record<string, string> {
  const reader = loadCardReader(store);
  return reader ? { [CARD_SIGNIN_HEADER]: reader.token } : {};
}

/** How long an article waits for the signed-in check before offering payment. */
export const SIGNED_IN_CHECK_MS = 5000;

/**
 * The card session token when the reader signed in on this device bought this
 * article, else null. Only for Open Paywall's own pages: the sign-in is kept
 * there. Never waits longer than `timeoutMs`, and a late answer is dropped.
 */
export async function signedInCardToken(
  articleId: string,
  opts: { store?: Store | null; fetchImpl?: FetchLike; timeoutMs?: number } = {}
): Promise<string | null> {
  const store = opts.store === undefined ? defaultStore() : opts.store;
  const reader = loadCardReader(store);
  if (!reader || !articleId) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), opts.timeoutMs ?? SIGNED_IN_CHECK_MS);
  });
  const result = await Promise.race([
    signedInPurchase({ articleId, token: reader.token }, opts.fetchImpl),
    late,
  ]);
  clearTimeout(timer);
  // An expired sign-in is forgotten, unless the reader signed in again meanwhile.
  if (result?.state === "signed_out" && loadCardReader(store)?.token === reader.token) clearCardReader(store);
  return result?.state === "owned" ? result.sessionToken : null;
}

/**
 * "owned" with the card session token, "not_owned", "signed_out" (token expired
 * or invalid: forget it), or "error" (try again later; keep the sign-in).
 */
export async function signedInPurchase(
  input: { articleId: string; token: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ state: "owned"; sessionToken: string } | { state: "not_owned" | "signed_out" | "error" }> {
  try {
    const { ok, status, data } = await post(
      fetchImpl,
      CARD_PURCHASE_PATH,
      { articleId: input.articleId },
      { [CARD_SIGNIN_HEADER]: input.token }
    );
    if (status === 401) return { state: "signed_out" };
    if (!ok) return { state: "error" };
    if (data.owned === true && typeof data.sessionToken === "string" && data.sessionToken) {
      return { state: "owned", sessionToken: data.sessionToken };
    }
    return { state: "not_owned" };
  } catch {
    return { state: "error" };
  }
}
