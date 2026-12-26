/**
 * Reader side of the signed USDC payment: the reader signs, the server sends
 * it and pays the network fee (POST /api/relay/unlock). Used by checkout (an
 * email or linked wallet) and by the embed (a browser wallet such as MetaMask).
 *
 * `apiBase` is the Open Paywall origin. Checkout runs on that origin and
 * leaves it empty; the embed runs on a writer's site and passes it.
 */
import { createPublicClient, http, keccak256, toBytes, type Address, type Hex } from "viem";
import { monadMainnet } from "./chains.js";
import { signedUnlockDeadline, signedUnlockTypedData } from "./signed-unlock.js";
import { SITE_NOT_VERIFIED_MESSAGE } from "./checkout-protocol.js";

const GET_ARTICLE_ABI = [
  {
    name: "getArticle",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "articleId", type: "bytes32" }],
    outputs: [
      { name: "priceWei", type: "uint256" },
      { name: "publisher", type: "address" },
      { name: "active", type: "bool" },
    ],
  },
] as const;

export type SignTypedData = (data: ReturnType<typeof signedUnlockTypedData>) => Promise<Hex>;

export type SignedPayResult =
  | { ok: true; txHash?: string; already?: boolean }
  | { ok: false; message: string; fallback?: boolean };

/** Reader-facing text for a server error code. */
export function signedPayErrorMessage(code: string): string {
  switch (code) {
    case "payment_refused":
      return "The payment didn't go through. Check your USDC balance and try again.";
    case "price_changed":
      return "The price just changed. Reload the page to see the new price.";
    case "payment_pending":
      return "Your payment is still going through. Wait a moment, then tap Pay again.";
    case "lookup_unavailable":
      return "We couldn't check your payment just now. Try again in a moment.";
    case "already_paid":
      return "This payment is still being recorded. Wait a moment, then tap Pay again.";
    case "signature_expired":
      return "The signature expired. Tap Pay to sign again.";
    case "subscribe_only":
      return "This article is for subscribers only.";
    case "rate_limited":
      return "Too many tries. Wait a few minutes and try again.";
    case "article_inactive":
      return "This article isn't for sale right now.";
    case "site_not_verified":
      return SITE_NOT_VERIFIED_MESSAGE;
    case "not_confirmed":
      return "We couldn't confirm your payment yet. Wait a moment, then tap Pay again. You won't be charged twice.";
    default:
      return "Payment failed. Try again in a moment.";
  }
}

/** Where the relay lives, and whether to send cookies (same origin only). */
export function relayUnlockEndpoint(apiBase = ""): { url: string; credentials: RequestCredentials } {
  const base = String(apiBase || "").trim().replace(/\/+$/, "");
  return {
    url: `${base}/api/relay/unlock`,
    credentials: base ? "omit" : "same-origin",
  };
}

/** True when this reader already bought the article with a signed payment. */
export async function signedUnlockRecorded(
  articleId: string,
  reader: string,
  apiBase = "",
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<boolean> {
  try {
    const q = new URLSearchParams({ articleId, reader });
    const { url, credentials } = relayUnlockEndpoint(apiBase);
    const res = await fetchImpl(`${url}?${q.toString()}`, { credentials });
    if (!res.ok) return false;
    const data = (await res.json()) as { unlocked?: boolean };
    return data.unlocked === true;
  } catch {
    return false;
  }
}

/** How long to wait for the server before checking whether the payment went through. */
export const SIGNED_PAY_POST_TIMEOUT_MS = 30_000;
/** Extra tries with the same signed request (or its transaction hash). */
const SIGNED_PAY_RETRIES = 3;

/**
 * Codes where the server could not finish but the payment may still go
 * through. The caller checks for a record and tries the same request again.
 */
const UNSURE_CODES = new Set(["payment_pending", "lookup_unavailable", "send_failed", "record_failed", "unlock_failed"]);

/** The only codes where nothing was sent and another payment way is safe. */
export function signedPayCanFallBack(code: string): boolean {
  return code === "relayer_not_configured" || code === "relayer_underfunded";
}

type PostReply = { status: number; data: { ok?: boolean; already?: boolean; txHash?: string; error?: string } };

/** POST the request. null when there was no answer (network error or timeout). */
async function post(
  body: Record<string, string>,
  apiBase: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<PostReply | null> {
  const { url, credentials } = relayUnlockEndpoint(apiBase);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const request = (async (): Promise<PostReply | null> => {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      let data: PostReply["data"] = {};
      try {
        data = (await res.json()) as PostReply["data"];
      } catch {
        data = {};
      }
      return { status: res.status, data: data && typeof data === "object" ? data : {} };
    } catch {
      return null;
    }
  })();
  try {
    return await Promise.race([request, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sign the article price to its writer and hand it to the server.
 * `expectedPrice` is what checkout showed; a different price on chain stops here.
 */
export async function paySignedUnlock(input: {
  articleId: string;
  reader: string;
  contract: Address;
  expectedPrice: bigint;
  signTypedData: SignTypedData;
  /** Open Paywall origin when paying from another site; empty in checkout. */
  apiBase?: string;
  /** Tests only. */
  fetchImpl?: typeof fetch;
  /** Tests only. */
  readArticle?: (contract: Address, articleIdHash: Hex) => Promise<readonly [bigint, Address, boolean]>;
  /** Tests only. */
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: how long to wait for each POST. */
  timeoutMs?: number;
}): Promise<SignedPayResult> {
  const apiBase = input.apiBase ?? "";
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const articleIdHash = keccak256(toBytes(input.articleId));
  const readArticle =
    input.readArticle ??
    ((contract: Address, id: Hex) =>
      createPublicClient({
        chain: monadMainnet,
        transport: http(monadMainnet.rpcUrls.default.http[0]),
      }).readContract({
        address: contract,
        abi: GET_ARTICLE_ABI,
        functionName: "getArticle",
        args: [id],
      }));
  const [price, publisher, active] = await readArticle(input.contract, articleIdHash);
  if (!active) return { ok: false, message: signedPayErrorMessage("article_inactive") };
  if (price !== input.expectedPrice) {
    return { ok: false, message: signedPayErrorMessage("price_changed") };
  }

  const validBefore = signedUnlockDeadline();
  const typed = signedUnlockTypedData({
    reader: input.reader,
    publisher,
    value: price,
    validBefore,
    articleIdHash,
  });
  const signature = await input.signTypedData(typed);

  // One signature per tap. If the server doesn't answer, or can't say whether
  // the payment went through, never pay a second way: check for a record and
  // try the same signed request again. The article nonce lets it pay once.
  let body: Record<string, string> = {
    articleId: input.articleId,
    reader: input.reader,
    value: price.toString(),
    validBefore: validBefore.toString(),
    signature,
  };
  const timeoutMs = input.timeoutMs ?? SIGNED_PAY_POST_TIMEOUT_MS;
  const recorded = () =>
    signedUnlockRecorded(input.articleId, input.reader, apiBase, fetchImpl);
  let txHash: string | undefined;
  let lastCode = "";
  for (let i = 0; ; i++) {
    const reply = await post(body, apiBase, fetchImpl, timeoutMs);
    if (reply && reply.status === 200 && reply.data.ok) {
      return { ok: true, txHash: reply.data.txHash || txHash, already: reply.data.already };
    }
    const code = reply ? String(reply.data.error || "") : "";
    if (reply && signedPayCanFallBack(code)) {
      return { ok: false, message: signedPayErrorMessage(code), fallback: true };
    }
    if (reply?.data.txHash && !txHash) {
      // Sent but not recorded yet: from now on ask the server to check that
      // transaction, never to send again.
      txHash = reply.data.txHash;
      body = { articleId: input.articleId, reader: input.reader, txHash };
    }
    const unsure = !reply || UNSURE_CODES.has(code) || (reply.status >= 500 && !code) || Boolean(txHash);
    if (!unsure) {
      // A clear refusal. After an earlier unsure try, the payment may still
      // have gone through, so check before saying it failed.
      if (i > 0 && (await recorded())) return { ok: true, txHash, already: true };
      return { ok: false, message: signedPayErrorMessage(code) };
    }
    lastCode = code;
    if (i >= SIGNED_PAY_RETRIES) break;
    await sleep(2000 * (i + 1));
    if (await recorded()) return { ok: true, txHash };
  }
  if (await recorded()) return { ok: true, txHash };
  return {
    ok: false,
    message: signedPayErrorMessage(lastCode === "payment_pending" ? lastCode : "not_confirmed"),
  };
}
