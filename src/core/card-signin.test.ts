import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountCardSignin,
  CARD_PURCHASE_PATH,
  CARD_SIGNIN_HEADER,
  clearCardReader,
  loadCardReader,
  requestSigninCode,
  saveCardReader,
  signedInCardToken,
  signedInPurchase,
  verifySigninCode,
} from "./card-signin.js";

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

function fakeFetch(status: number, body: unknown, seen: unknown[] = []) {
  return async (url: string, init: { body: string; headers: Record<string, string> }) => {
    seen.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

describe("card sign-in", () => {
  it("remembers and forgets the signed-in reader", () => {
    const s = memStore();
    assert.equal(loadCardReader(s), null);
    saveCardReader({ email: "r@b.co", token: "t" }, s);
    assert.deepEqual(loadCardReader(s), { email: "r@b.co", token: "t" });
    clearCardReader(s);
    assert.equal(loadCardReader(s), null);
    s.setItem("op-card-reader", "{bad json");
    assert.equal(loadCardReader(s), null);
  });

  it("asks for a code and signs in with it", async () => {
    assert.equal((await requestSigninCode("r@b.co", fakeFetch(202, { requestId: "rid_1234567890abcdef" }))).ok, true);
    assert.equal((await requestSigninCode("nope", fakeFetch(202, {}))).ok, false);
    const out = await verifySigninCode({ email: "r@b.co", code: "123456", requestId: "rid_1234567890abcdef" }, fakeFetch(200, { token: "t", email: "r@b.co" }));
    assert.deepEqual(out, { ok: true, reader: { email: "r@b.co", token: "t" } });
    const bad = await verifySigninCode({ email: "r@b.co", code: "123456", requestId: "rid_1234567890abcdef" }, fakeFetch(400, { error: "invalid_code" }));
    assert.equal(bad.ok, false);
  });

  it("checks this article with the sign-in token in a header", async () => {
    const seen: unknown[] = [];
    const owned = await signedInPurchase({ articleId: "a1", token: "t" }, fakeFetch(200, { owned: true, sessionToken: "tok" }, seen));
    assert.deepEqual(owned, { state: "owned", sessionToken: "tok" });
    assert.deepEqual(seen[0], {
      url: CARD_PURCHASE_PATH,
      body: { articleId: "a1" },
      headers: { "Content-Type": "application/json", [CARD_SIGNIN_HEADER]: "t" },
    });
    assert.deepEqual(await signedInPurchase({ articleId: "a1", token: "t" }, fakeFetch(200, { owned: false })), { state: "not_owned" });
    assert.deepEqual(await signedInPurchase({ articleId: "a1", token: "t" }, fakeFetch(401, {})), { state: "signed_out" });
    assert.deepEqual(await signedInPurchase({ articleId: "a1", token: "t" }, fakeFetch(503, {})), { state: "error" });
  });

  it("gives a signed-in reader's article token only when they own it", async () => {
    const s = memStore();
    const seen: unknown[] = [];
    const owned = fakeFetch(200, { owned: true, sessionToken: "tok" }, seen);
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: owned }), null);
    assert.equal(seen.length, 0, "signed out: nothing is asked");
    saveCardReader({ email: "r@b.co", token: "t" }, s);
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: owned }), "tok");
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: fakeFetch(200, { owned: false }) }), null);
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: fakeFetch(500, {}) }), null);
    assert.ok(loadCardReader(s), "a server error keeps the sign-in");
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: fakeFetch(401, {}) }), null);
    assert.equal(loadCardReader(s), null, "an expired sign-in is forgotten");
  });

  it("doesn't hold the article up when the check is slow", async () => {
    const s = memStore();
    saveCardReader({ email: "r@b.co", token: "t" }, s);
    const never = () => new Promise<never>(() => {});
    assert.equal(await signedInCardToken("a1", { store: s, fetchImpl: never, timeoutMs: 5 }), null);
    assert.ok(loadCardReader(s));
  });

  it("signs in with the account, or not at all", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const reader = { email: "r@b.co", token: "t" };
    assert.deepEqual(await accountCardSignin("id-token", fakeFetch(200, { ok: true, ...reader }, seen)), reader);
    assert.equal(seen[0].headers["privy-id-token"], "id-token");
    assert.equal(await accountCardSignin("id-token", fakeFetch(401, { error: "signed_out" })), null);
    assert.equal(await accountCardSignin("", fakeFetch(200, reader)), null, "no account token");
  });
});
