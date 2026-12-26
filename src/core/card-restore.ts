/**
 * Card buyers on another device: email a code to the address on the receipt,
 * then trade the code for the card unlock. Asking for a code answers the same
 * way whether or not that email bought the article.
 */

export const CARD_RESTORE_PATH = "/api/stripe/restore";
export const CARD_RESTORE_VERIFY_PATH = "/api/stripe/restore/verify";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Loose check before we send; the server does the strict one. */
export function cardEmailLooksValid(value: string): boolean {
  const v = value.trim();
  return v.length <= 254 && EMAIL_RE.test(v);
}

export function cleanRestoreCode(value: string): string {
  return value.replace(/\D+/g, "").slice(0, 6);
}

export const CARD_RESTORE_SENT_COPY =
  "If that email bought this article with a card, we sent it a 6-digit code. It expires in 15 minutes.";

export function cardRestoreErrorCopy(code: string | undefined): string {
  switch (code) {
    case "invalid_email":
      return "Enter the email from your receipt.";
    case "invalid_code":
      return "That code didn't work. Check the latest email, or send a new code.";
    case "rate_limited":
      return "Too many tries today. Try again tomorrow.";
    case "email_not_configured":
    case "rate_limit_unavailable":
      return "We can't send codes right now. Try again later.";
    default:
      return "Something went wrong. Try again.";
  }
}

type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

async function post(
  fetchImpl: FetchLike,
  path: string,
  body: Record<string, string>
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data: Record<string, unknown> = {};
  try {
    const parsed = await res.json();
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    data = {};
  }
  return { ok: res.ok, data };
}

function errorOf(data: Record<string, unknown>): string | undefined {
  return typeof data.error === "string" ? data.error : undefined;
}

/** Step 1: on success, `requestId` goes with the code in step 2. */
export async function requestCardRestoreCode(
  input: { articleId: string; email: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ ok: true; message: string; requestId: string } | { ok: false; message: string }> {
  const email = input.email.trim();
  if (!cardEmailLooksValid(email)) return { ok: false, message: cardRestoreErrorCopy("invalid_email") };
  try {
    const { ok, data } = await post(fetchImpl, CARD_RESTORE_PATH, { articleId: input.articleId, email });
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    return ok && requestId
      ? { ok: true, message: CARD_RESTORE_SENT_COPY, requestId }
      : { ok: false, message: cardRestoreErrorCopy(errorOf(data)) };
  } catch {
    return { ok: false, message: cardRestoreErrorCopy(undefined) };
  }
}

/** Step 2: the card session token on success. */
export async function verifyCardRestoreCode(
  input: { articleId: string; email: string; code: string; requestId: string },
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ ok: true; sessionToken: string } | { ok: false; message: string }> {
  const code = cleanRestoreCode(input.code);
  if (code.length !== 6) return { ok: false, message: cardRestoreErrorCopy("invalid_code") };
  try {
    const { ok, data } = await post(fetchImpl, CARD_RESTORE_VERIFY_PATH, {
      articleId: input.articleId,
      email: input.email.trim(),
      code,
      requestId: input.requestId,
    });
    const token = typeof data.sessionToken === "string" ? data.sessionToken : "";
    if (ok && token) return { ok: true, sessionToken: token };
    return { ok: false, message: cardRestoreErrorCopy(errorOf(data)) };
  } catch {
    return { ok: false, message: cardRestoreErrorCopy(undefined) };
  }
}
