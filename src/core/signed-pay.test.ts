import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverTypedDataAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { paySignedUnlock, relayUnlockEndpoint, signedPayCanFallBack, signedPayErrorMessage, signedUnlockRecorded } from "./signed-pay.js";
import { SITE_NOT_VERIFIED_MESSAGE } from "./checkout-protocol.js";

const READER = privateKeyToAccount(`0x${"11".repeat(32)}`);
const WRITER = "0x2222222222222222222222222222222222222222" as Address;
const CONTRACT = "0x3333333333333333333333333333333333333333" as Address;
const BASE = "https://openpaywall.example";

type Call = { url: string; init?: RequestInit };

function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

/**
 * POSTs answer from `posts` in order; an entry of "hang" never answers until
 * the request is aborted, "throw" is a network error. GETs (the purchase
 * lookup) answer from `recorded`.
 */
function relayFetch(posts: Array<{ status: number; body: unknown } | "hang" | "throw">, recorded: boolean[] = []) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (init?.method !== "POST") {
      return new Response(JSON.stringify({ unlocked: recorded.shift() ?? false }), { status: 200 });
    }
    const next = posts.shift() ?? "hang";
    if (next === "throw") throw new TypeError("Failed to fetch");
    if (next === "hang") {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
  const posted = () => calls.filter((c) => c.init?.method === "POST");
  return { calls, impl, posted };
}

const pay = (impl: typeof fetch, sign: () => void = () => {}) =>
  paySignedUnlock({
    articleId: "post-1",
    reader: READER.address,
    contract: CONTRACT,
    expectedPrice: 1_000_000n,
    apiBase: BASE,
    fetchImpl: impl,
    readArticle: onChain(1_000_000n),
    sleep: async () => {},
    timeoutMs: 20,
    signTypedData: (typed) => {
      sign();
      return READER.signTypedData(typed);
    },
  });

const onChain = (price: bigint, active = true) => async () =>
  [price, WRITER, active] as const;

test("relay endpoint: same origin in checkout, the Open Paywall origin from an embed", () => {
  assert.deepEqual(relayUnlockEndpoint(), { url: "/api/relay/unlock", credentials: "same-origin" });
  assert.deepEqual(relayUnlockEndpoint(`${BASE}/`), {
    url: `${BASE}/api/relay/unlock`,
    credentials: "omit",
  });
});

test("an embed payment signs the on-chain price to the writer and posts to the Open Paywall origin", async () => {
  const { calls, impl } = fakeFetch([{ status: 200, body: { ok: true, txHash: "0xabc" } }]);
  const signed: Array<Parameters<Parameters<typeof paySignedUnlock>[0]["signTypedData"]>[0]> = [];
  const result = await paySignedUnlock({
    articleId: "post-1",
    reader: READER.address,
    contract: CONTRACT,
    expectedPrice: 1_500_000n,
    apiBase: BASE,
    fetchImpl: impl,
    readArticle: onChain(1_500_000n),
    signTypedData: async (typed) => {
      signed.push(typed);
      return READER.signTypedData(typed);
    },
  });
  assert.deepEqual(result, { ok: true, txHash: "0xabc", already: undefined });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/relay/unlock`);
  assert.equal(calls[0].init?.credentials, "omit");
  const body = JSON.parse(String(calls[0].init?.body));
  assert.equal(body.value, "1500000");
  assert.equal(signed.length, 1);
  const typed = signed[0];
  assert.equal(typed.message.to, WRITER);
  assert.equal(typed.message.value, 1_500_000n);
  const signer = await recoverTypedDataAddress({ ...typed, signature: body.signature });
  assert.equal(signer, READER.address);
});

test("a price that differs from the one shown stops before the reader signs", async () => {
  const { calls, impl } = fakeFetch([]);
  let asked = false;
  const result = await paySignedUnlock({
    articleId: "post-1",
    reader: READER.address,
    contract: CONTRACT,
    expectedPrice: 1_000_000n,
    apiBase: BASE,
    fetchImpl: impl,
    readArticle: onChain(2_000_000n),
    signTypedData: async () => {
      asked = true;
      return "0x";
    },
  });
  assert.equal(result.ok, false);
  assert.equal(asked, false);
  assert.equal(calls.length, 0);
});

test("a server that can't send asks the caller to fall back", async () => {
  const { impl } = fakeFetch([{ status: 503, body: { error: "relayer_underfunded" } }]);
  const result = await paySignedUnlock({
    articleId: "post-1",
    reader: READER.address,
    contract: CONTRACT,
    expectedPrice: 1_000_000n,
    apiBase: BASE,
    fetchImpl: impl,
    readArticle: onChain(1_000_000n),
    signTypedData: (typed) => READER.signTypedData(typed),
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.fallback, true);
});

test("a refused payment does not fall back to another payment", async () => {
  const { impl } = fakeFetch([{ status: 402, body: { error: "payment_refused" } }]);
  const result = await paySignedUnlock({
    articleId: "post-1",
    reader: READER.address,
    contract: CONTRACT,
    expectedPrice: 1_000_000n,
    apiBase: BASE,
    fetchImpl: impl,
    readArticle: onChain(1_000_000n),
    signTypedData: (typed) => READER.signTypedData(typed),
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.fallback, undefined);
});

test("a sent but unrecorded payment is retried by its hash, never signed again", async () => {
  const { posted, impl } = relayFetch([
    { status: 409, body: { error: "payment_pending", txHash: "0xfeed" } },
    { status: 200, body: { ok: true } },
  ]);
  let signatures = 0;
  const result = await pay(impl, () => (signatures += 1));
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.txHash, "0xfeed");
  assert.equal(signatures, 1);
  assert.equal(JSON.parse(String(posted()[1].init?.body)).txHash, "0xfeed");
});

test("a timed-out POST never falls back: a recorded purchase counts as paid", async () => {
  const { posted, impl } = relayFetch(["hang"], [true]);
  let signatures = 0;
  const result = await pay(impl, () => (signatures += 1));
  assert.equal(result.ok, true);
  assert.equal(signatures, 1);
  assert.equal(posted().length, 1);
});

test("a timed-out POST is retried with the same signed request", async () => {
  const { posted, impl } = relayFetch(["hang", { status: 200, body: { ok: true, txHash: "0xbeef" } }], [false]);
  let signatures = 0;
  const result = await pay(impl, () => (signatures += 1));
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.txHash, "0xbeef");
  assert.equal(signatures, 1);
  assert.equal(posted().length, 2);
  assert.equal(posted()[0].init?.body, posted()[1].init?.body);
});

test("POSTs that keep timing out end with try again, not another payment", async () => {
  const { posted, impl } = relayFetch(["hang", "hang", "hang", "hang"]);
  const result = await pay(impl);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.fallback, undefined);
  assert.match(result.ok === false ? result.message : "", /tap Pay again/);
  assert.equal(posted().length, 4);
});

test("a network error or an unclear server error never falls back", async () => {
  for (const first of ["throw", { status: 502, body: {} }, { status: 502, body: { error: "send_failed" } }] as const) {
    const { impl } = relayFetch([first, "throw", "throw", "throw"]);
    const result = await pay(impl);
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.fallback, undefined);
  }
});

test("payment pending, then recorded: ok without paying again", async () => {
  const { posted, impl } = relayFetch([{ status: 409, body: { error: "payment_pending" } }], [true]);
  const result = await pay(impl);
  assert.equal(result.ok, true);
  assert.equal(posted().length, 1);
});

test("signed purchase lookup reads the Open Paywall origin and treats errors as not bought", async () => {
  const yes = fakeFetch([{ status: 200, body: { unlocked: true } }]);
  assert.equal(await signedUnlockRecorded("post-1", READER.address, BASE, yes.impl), true);
  assert.ok(yes.calls[0].url.startsWith(`${BASE}/api/relay/unlock?`));
  assert.equal(yes.calls[0].init?.credentials, "omit");

  const down = fakeFetch([{ status: 503, body: {} }]);
  assert.equal(await signedUnlockRecorded("post-1", READER.address, BASE, down.impl), false);
});

test("an unverified site is a clear refusal, never a fallback to paying directly", () => {
  assert.equal(signedPayErrorMessage("site_not_verified"), SITE_NOT_VERIFIED_MESSAGE);
  assert.equal(signedPayCanFallBack("site_not_verified"), false);
});
