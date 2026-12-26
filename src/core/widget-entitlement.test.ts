import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkFiatSession,
  rememberedPurchaseApplies,
  stateAfterAccountSwitch,
  unlockedAfterOnchainCheck,
  withConnectedReader,
} from "./widget-entitlement.js";

const W = "0x00000000000000000000000000000000000000aa";
const none = { fiatEntitled: false, serverEntitledFor: null };

test("an on-chain no keeps a card or subscription unlock", () => {
  assert.equal(unlockedAfterOnchainCheck(false, W, none), false);
  assert.equal(unlockedAfterOnchainCheck(true, W, none), true);
  assert.equal(unlockedAfterOnchainCheck(false, W, { ...none, fiatEntitled: true }), true);
  assert.equal(unlockedAfterOnchainCheck(false, null, { ...none, fiatEntitled: true }), true);
  assert.equal(
    unlockedAfterOnchainCheck(false, W.toUpperCase().replace("0X", "0x"), { ...none, serverEntitledFor: W }),
    true
  );
});

test("a server unlock for one wallet does not carry to another", () => {
  const other = "0x00000000000000000000000000000000000000bb";
  assert.equal(unlockedAfterOnchainCheck(false, other, { ...none, serverEntitledFor: W }), false);
  assert.equal(unlockedAfterOnchainCheck(false, null, { ...none, serverEntitledFor: W }), false);
});

test("a chain confirmation stays with the wallet that paid", () => {
  const other = "0x00000000000000000000000000000000000000bb";
  const confirmed = { ...none, chainReturnVerified: true, chainReturnFor: W };
  assert.equal(unlockedAfterOnchainCheck(false, W, confirmed), true);
  assert.equal(unlockedAfterOnchainCheck(false, other, confirmed), false);
  assert.equal(unlockedAfterOnchainCheck(false, null, { ...none, chainReturnVerified: true }), true);
  assert.equal(unlockedAfterOnchainCheck(false, other, { ...none, chainReturnVerified: true }), false);
});

test("switching accounts re-locks a crypto unlock and keeps a card unlock", () => {
  const other = "0x00000000000000000000000000000000000000bb";
  const paid = {
    unlocked: true,
    body: "<p>paid</p>",
    chainReturnFor: W,
    serverEntitledFor: W,
    fiatEntitled: false,
    txHash: "0xabc",
  };
  const locked = stateAfterAccountSwitch(W, other, paid);
  assert.equal(locked.unlocked, false);
  assert.equal(locked.body, null);
  assert.equal(locked.chainReturnFor, null);
  assert.equal(locked.serverEntitledFor, null);
  assert.equal(locked.txHash, null);

  const back = stateAfterAccountSwitch(other, W, { ...paid, unlocked: false, body: null });
  assert.equal(back.unlocked, true);
  assert.equal(back.chainReturnFor, W);
  assert.equal(back.serverEntitledFor, W);
  assert.equal(stateAfterAccountSwitch(other, W, locked).unlocked, false);

  const card = stateAfterAccountSwitch(W, other, { ...paid, fiatEntitled: true, chainReturnFor: null, serverEntitledFor: null });
  assert.equal(card.unlocked, true);
  assert.equal(card.body, "<p>paid</p>");
  assert.equal(card.fiatEntitled, true);
});

test("a purchase made on this device stays unlocked when another wallet connects", () => {
  const other = "0x00000000000000000000000000000000000000bb";
  const paid = {
    unlocked: true,
    body: "<p>paid</p>",
    chainReturnFor: W,
    serverEntitledFor: null,
    fiatEntitled: false,
    txHash: null,
    deviceOwned: true,
  };
  // Page loads with no wallet, then the extension's other account appears.
  const kept = stateAfterAccountSwitch(null, other, paid);
  assert.equal(kept.unlocked, true);
  assert.equal(kept.body, "<p>paid</p>");
  assert.equal(kept.deviceOwned, true);
  // A server "locked" answer for the other wallet does not hide it.
  assert.equal(unlockedAfterOnchainCheck(false, other, { ...none, deviceOwned: true }), true);
  // Without device ownership the old rule holds.
  assert.equal(stateAfterAccountSwitch(null, other, { ...paid, deviceOwned: false }).unlocked, false);
});

test("a same-tab return link is not shown for a different connected wallet", () => {
  const other = "0x00000000000000000000000000000000000000bb";
  assert.equal(rememberedPurchaseApplies(W, null), true);
  assert.equal(rememberedPurchaseApplies(W, W), true);
  assert.equal(rememberedPurchaseApplies(W, other), false);
  assert.equal(rememberedPurchaseApplies("not-a-wallet", null), false);
});

test("a paid read names the connected reader", () => {
  const params = new URLSearchParams({ article_id: "a-1" });
  withConnectedReader(params, W.toUpperCase());
  assert.equal(params.get("reader"), W);
  const plain = new URLSearchParams({ article_id: "a-1" });
  withConnectedReader(plain, "");
  assert.equal(plain.has("reader"), false);
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noSleep = async () => {};

test("a card session counts only when the server says allowed", async () => {
  const urls: string[] = [];
  const ok = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a-1", fiatSession: "fs_1" },
    {
      fetch: (async (u: string) => {
        urls.push(u);
        return json(200, { allowed: true });
      }) as unknown as typeof fetch,
      sleep: noSleep,
    }
  );
  assert.equal(ok, "allowed");
  assert.match(urls[0], /\/api\/access\?article_id=a-1&fiat_session=fs_1$/);

  let calls = 0;
  const denied = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a-1", fiatSession: "made-up", maxAttempts: 3 },
    {
      fetch: (async () => {
        calls += 1;
        return json(200, { allowed: false, reason: "locked" });
      }) as unknown as typeof fetch,
      sleep: noSleep,
    }
  );
  assert.equal(denied, "denied");
  assert.equal(calls, 3);
});

test("retries until the payment lands, and reports an unreachable server", async () => {
  let n = 0;
  const late = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a", fiatSession: "fs" },
    {
      fetch: (async () => json(200, { allowed: ++n >= 2 })) as unknown as typeof fetch,
      sleep: noSleep,
    }
  );
  assert.equal(late, "allowed");

  const down = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a", fiatSession: "fs", maxAttempts: 2 },
    {
      fetch: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
      sleep: noSleep,
    }
  );
  assert.equal(down, "unreachable");

  const err = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a", fiatSession: "fs", maxAttempts: 2 },
    { fetch: (async () => json(500, {})) as unknown as typeof fetch, sleep: noSleep }
  );
  assert.equal(err, "unreachable");

  const limited = await checkFiatSession(
    { baseUrl: "https://x.test", articleId: "a", fiatSession: "fs", maxAttempts: 2 },
    { fetch: (async () => json(429, {})) as unknown as typeof fetch, sleep: noSleep }
  );
  assert.equal(limited, "unreachable");
});

test("only final confirm errors drop a saved subscription payment", async () => {
  const { isFinalSubscriptionRejection } = await import("./widget-entitlement.js");
  for (const e of ["tx_not_successful", "insufficient_payment", "not_a_subscription_payment"]) {
    assert.equal(isFinalSubscriptionRejection(e), true, e);
  }
  for (const e of ["tx_not_found", "rpc_failed", "reader_session_required", "confirm_failed", undefined]) {
    assert.equal(isFinalSubscriptionRejection(e), false, String(e));
  }
});
