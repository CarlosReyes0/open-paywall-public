import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { forgetPurchase, MAX_REMEMBERED_BODY_CHARS, recallPurchase, rememberPurchase } from "./reader-memory.js";

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}
const W = "0xABCDEF0000000000000000000000000000000001";

describe("reader memory", () => {
  it("remembers the paying wallet and paid text per article", () => {
    const s = memStore();
    assert.equal(rememberPurchase("test", W, "<p>paid</p>", s), true);
    assert.deepEqual(recallPurchase("test", s), { wallet: W.toLowerCase(), body: "<p>paid</p>" });
    assert.equal(recallPurchase("other", s), null);
  });

  it("keeps the wallet but not a huge body", () => {
    const s = memStore();
    rememberPurchase("big", W, "x".repeat(MAX_REMEMBERED_BODY_CHARS + 1), s);
    assert.deepEqual(recallPurchase("big", s), { wallet: W.toLowerCase(), body: null });
  });

  it("ignores bad wallets, broken data and missing storage", () => {
    const s = memStore();
    assert.equal(rememberPurchase("test", "not-a-wallet", "b", s), false);
    s.setItem("op-owned:test", "{broken");
    assert.equal(recallPurchase("test", s), null);
    assert.equal(rememberPurchase("test", W, "b", null), false);
    assert.equal(recallPurchase("test", null), null);
  });

  it("forgets on request", () => {
    const s = memStore();
    rememberPurchase("test", W, "b", s);
    forgetPurchase("test", s);
    assert.equal(recallPurchase("test", s), null);
  });
});
