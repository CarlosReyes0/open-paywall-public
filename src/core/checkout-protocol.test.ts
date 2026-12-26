import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CHECKOUT_MESSAGE_SOURCE,
  PAID_SESSION_PARAM,
  PAID_ACCOUNT_PARAM,
  PAID_ARTICLE_PARAM,
  buildCheckoutUrl,
  buildArticleReturnUrl,
  checkoutReturnTarget,
  returnsToOpenPaywall,
  paymentSiteAllowed,
  planCheckoutFinish,
  paidBodyStorageKey,
  takePaidBodyHandoff,
  SAME_TAB_PARAM,
  readFiatReturnFromLocation,
  isCheckoutMessage,
  FIAT_SESSION_PARAM,
  FIAT_ARTICLE_PARAM,
} from "./checkout-protocol.js";

describe("buildCheckoutUrl", () => {
  it("includes required query params", () => {
    const url = buildCheckoutUrl(
      {
        articleId: "demo-post",
        title: "Hello",
        price: "1.5",
        contract: "0x31282ceFbC656CA8DbCFf1398906a1AEF81Af167",
        embedSig: "0xabc",
        parentOrigin: "https://publisher.example",
        returnUrl: "https://publisher.example/post?x=1",
      },
      "https://cdn.example"
    );
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://cdn.example");
    assert.equal(parsed.pathname, "/unlock.html");
    assert.equal(parsed.searchParams.get("articleId"), "demo-post");
    assert.equal(parsed.searchParams.get("price"), "1.5");
    assert.equal(parsed.searchParams.get("parentOrigin"), "https://publisher.example");
    assert.equal(parsed.searchParams.get("embedSig"), "0xabc");
    assert.equal(parsed.searchParams.get("returnUrl"), "https://publisher.example/post?x=1");
  });
});

describe("isCheckoutMessage", () => {
  it("accepts unlocked messages", () => {
    assert.equal(
      isCheckoutMessage({
        source: CHECKOUT_MESSAGE_SOURCE,
        type: "mon:unlocked",
        articleId: "a",
        address: "0x1",
      }),
      true
    );
  });

  it("accepts fiat unlocked messages", () => {
    assert.equal(
      isCheckoutMessage({
        source: CHECKOUT_MESSAGE_SOURCE,
        type: "mon:unlocked",
        articleId: "a",
        fiatSession: "session-uuid",
        mode: "fiat",
      }),
      true
    );
  });

  it("accepts openpaywall-checkout source (dual-support)", () => {
    assert.equal(
      isCheckoutMessage({
        source: "openpaywall-checkout",
        type: "mon:unlocked",
        articleId: "a",
        address: "0x1",
      }),
      true
    );
  });

  it("rejects foreign messages", () => {
    assert.equal(isCheckoutMessage({ type: "mon:unlocked" }), false);
  });
});

describe("checkoutReturnTarget", () => {
  it("allows this site without a referrer", () => {
    assert.equal(
      checkoutReturnTarget("https://openpaywall.app/articles/july-9?x=1", {
        pageOrigin: "https://openpaywall.app",
        parentOrigin: "https://evil.example",
      }),
      "https://openpaywall.app/articles/july-9?x=1"
    );
  });

  it("allows the embed parent only when the referrer is that parent", () => {
    assert.equal(
      checkoutReturnTarget("https://publisher.example/post?x=1", {
        pageOrigin: "https://openpaywall.app",
        parentOrigin: "https://publisher.example",
        referrer: "https://publisher.example/post?x=1",
      }),
      "https://publisher.example/post?x=1"
    );
    assert.equal(
      checkoutReturnTarget("https://publisher.example/post", {
        pageOrigin: "https://openpaywall.app",
        parentOrigin: "https://publisher.example",
      }),
      null
    );
    assert.equal(
      checkoutReturnTarget("https://evil.example/phish", {
        pageOrigin: "https://openpaywall.app",
        parentOrigin: "https://publisher.example",
        referrer: "https://publisher.example/post",
      }),
      null
    );
    assert.equal(
      checkoutReturnTarget("https://evil.example/phish", {
        pageOrigin: "https://openpaywall.app",
        parentOrigin: "https://evil.example",
        referrer: "https://mail.example/inbox",
      }),
      null
    );
  });

  it("rejects javascript and credentialed URLs", () => {
    assert.equal(
      checkoutReturnTarget("javascript:alert(1)", { pageOrigin: "https://openpaywall.app" }),
      null
    );
    assert.equal(
      checkoutReturnTarget("https://user:pass@openpaywall.app/account", {
        pageOrigin: "https://openpaywall.app",
      }),
      null
    );
  });
});

describe("fiat return URL helpers", () => {
  it("embeds session on the article URL", () => {
    const url = buildArticleReturnUrl("https://publisher.example/post?x=1", {
      articleId: "july-9",
      fiatSession: "sess-1",
    });
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get(FIAT_SESSION_PARAM), "sess-1");
    assert.equal(parsed.searchParams.get(FIAT_ARTICLE_PARAM), "july-9");
    assert.equal(parsed.searchParams.get("x"), "1");
  });

  it("reads fiat return params", () => {
    const got = readFiatReturnFromLocation(
      `?${FIAT_SESSION_PARAM}=abc&${FIAT_ARTICLE_PARAM}=july-9`
    );
    assert.deepEqual(got, { articleId: "july-9", fiatSession: "abc" });
  });
});


describe("same-tab crypto return", () => {
  it("round-trips the paying wallet and clears nothing else", async () => {
    const { buildArticleReturnUrl, readWalletReturnFromLocation, readFiatReturnFromLocation } =
      await import("./checkout-protocol.js");
    const wallet = "0xABCDEFabcdef0123456789012345678901234567";
    const url = new URL(
      buildArticleReturnUrl("https://blog.example/post?x=1#top", { articleId: "a-1", wallet })
    );
    assert.equal(url.searchParams.get("x"), "1");
    assert.equal(url.hash, "#top");
    assert.deepEqual(readWalletReturnFromLocation(url.search), {
      articleId: "a-1",
      wallet: wallet.toLowerCase(),
    });
    // A wallet return is not a card session.
    assert.equal(readFiatReturnFromLocation(url.search), null);
  });

  it("ignores a malformed wallet", async () => {
    const { buildArticleReturnUrl, readWalletReturnFromLocation } = await import("./checkout-protocol.js");
    const url = new URL(buildArticleReturnUrl("https://blog.example/", { articleId: "a-1", wallet: "0x123" }));
    assert.equal(url.searchParams.has("mon_unlock_wallet"), false);
    assert.equal(readWalletReturnFromLocation("?mon_article_id=a&mon_unlock_wallet=nope"), null);
  });
});

describe("chain-verified return keeps the unlock", () => {
  it("an on-chain no does not re-lock a verified return", async () => {
    const { unlockedAfterOnchainCheck } = await import("./widget-entitlement.js");
    assert.equal(
      unlockedAfterOnchainCheck(false, null, { fiatEntitled: false, serverEntitledFor: null, chainReturnVerified: true }),
      true
    );
  });
});

describe("planCheckoutFinish", () => {
  const RETURN = "https://openpaywall.app/a/test";
  const unlocked = {
    source: CHECKOUT_MESSAGE_SOURCE,
    type: "mon:unlocked",
    articleId: "test",
    address: "0xabcdef0000000000000000000000000000000001",
    mode: "onchain",
  } as const;

  it("a crypto unlock in a tab the article opened closes, then falls back to the article", () => {
    const plan = planCheckoutFinish({ openerAlive: true, returnUrl: RETURN, articleId: "test", message: unlocked });
    assert.equal(plan.notifyOpener, true);
    assert.equal(plan.redirectNow, null);
    assert.ok(plan.closeThenRedirect?.startsWith(RETURN));
    assert.match(plan.closeThenRedirect ?? "", /0xabcdef0000000000000000000000000000000001/);
  });

  it("same-tab checkout goes straight back with the paying wallet", () => {
    const plan = planCheckoutFinish({ openerAlive: false, returnUrl: RETURN, articleId: "test", message: unlocked });
    assert.match(plan.redirectNow ?? "", /0xabcdef0000000000000000000000000000000001/);
    assert.equal(plan.stranded, false);
  });

  it("a card unlock carries the session, not a wallet", () => {
    const plan = planCheckoutFinish({
      openerAlive: true,
      returnUrl: RETURN,
      articleId: "test",
      message: { ...unlocked, address: undefined, fiatSession: "sess_1", mode: "fiat" } as never,
    });
    assert.match(plan.closeThenRedirect ?? "", /sess_1/);
  });

  it("with no safe return URL and no opener, the reader is told to close the tab", () => {
    const plan = planCheckoutFinish({ openerAlive: false, returnUrl: null, articleId: "test", message: unlocked });
    assert.equal(plan.stranded, true);
    assert.equal(plan.redirectNow, null);
  });
});

describe("same-tab checkout", () => {
  it("buildCheckoutUrl marks a same-tab checkout", () => {
    const url = new URL(
      buildCheckoutUrl(
        {
          articleId: "a",
          title: "t",
          price: "0.01",
          contract: "0xa27bb0c25D12DE778bA135162ebAE665593786b2",
          embedSig: "",
          parentOrigin: "https://openpaywall.app",
          sameTab: true,
        },
        "https://openpaywall.app"
      )
    );
    assert.equal(url.searchParams.get(SAME_TAB_PARAM), "same");
  });

  it("the paid body handoff is read once, for the same article and wallet", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => void store.delete(k),
    };
    store.set(paidBodyStorageKey("a", "0xABC"), "<p>paid</p>");
    assert.equal(takePaidBodyHandoff("a", "0xdef", storage), null);
    assert.equal(takePaidBodyHandoff("a", "0xabc", storage), "<p>paid</p>");
    assert.equal(takePaidBodyHandoff("a", "0xabc", storage), null);
  });
});

describe("returnsToOpenPaywall", () => {
  it("is true only when the embed parent is this same origin", () => {
    const page = "https://openpaywall.app";
    assert.equal(returnsToOpenPaywall("https://openpaywall.app", page), true);
    assert.equal(returnsToOpenPaywall("https://openpaywall.app/", page), true);
    assert.equal(returnsToOpenPaywall("https://writer.example", page), false);
    assert.equal(returnsToOpenPaywall("https://openpaywall.app.example", page), false);
    assert.equal(returnsToOpenPaywall("http://openpaywall.app", page), false);
    assert.equal(returnsToOpenPaywall("javascript:alert(1)", page), false);
    assert.equal(returnsToOpenPaywall("", page), false);
  });
});

describe("paymentSiteAllowed", () => {
  it("allows Open Paywall pages without asking and asks the server for any other site", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ allowed: url.includes(encodeURIComponent("https://mine.example.com")) }), { status: 200 });
    }) as unknown as typeof fetch;
    const base = "https://openpaywall.app";
    assert.equal(await paymentSiteAllowed({ baseUrl: base, articleId: "a", pageOrigin: base, fetchImpl }), true);
    assert.equal(seen.length, 0);
    assert.equal(await paymentSiteAllowed({ baseUrl: base, articleId: "a b", pageOrigin: "https://mine.example.com", fetchImpl }), true);
    assert.equal(seen[0], "https://openpaywall.app/api/checkout/site?articleId=a%20b&origin=https%3A%2F%2Fmine.example.com");
    assert.equal(await paymentSiteAllowed({ baseUrl: base, articleId: "a", pageOrigin: "https://other.example", fetchImpl }), false);
  });

  it("throws when the server can't answer", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    await assert.rejects(
      paymentSiteAllowed({ baseUrl: "https://openpaywall.app", articleId: "a", pageOrigin: "https://x.example", fetchImpl }),
      /site_check_failed/
    );
  });
});

describe("paymentSiteAllowed without an article", () => {
  it("asks about the writer's sites", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ allowed: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const writer = "0x1111111111111111111111111111111111111111";
    assert.equal(
      await paymentSiteAllowed({ baseUrl: "https://openpaywall.app", writer, pageOrigin: "https://mine.example.com", fetchImpl }),
      true
    );
    assert.equal(seen[0], `https://openpaywall.app/api/checkout/site?writer=${writer}&origin=https%3A%2F%2Fmine.example.com`);
  });
});

describe("buildCheckoutUrl pay choice", () => {
  const params = {
    articleId: "a1",
    title: "T",
    price: "1.50",
    contract: "0x0000000000000000000000000000000000000001",
    embedSig: "",
    parentOrigin: "https://writer.example",
  };
  it("keeps card, crypto and the Apple Pay page", () => {
    for (const pay of ["card", "crypto", "wallet"] as const) {
      assert.equal(new URL(buildCheckoutUrl({ ...params, pay }, "https://openpaywall.app")).searchParams.get("pay"), pay);
    }
  });
  it("drops anything else", () => {
    const url = buildCheckoutUrl({ ...params, pay: "other" as never }, "https://openpaywall.app");
    assert.equal(new URL(url).searchParams.get("pay"), null);
  });
});

describe("planCheckoutFinish after a charge that didn't unlock", () => {
  it("sends the paid Stripe session back to the article", () => {
    const plan = planCheckoutFinish({
      openerAlive: false,
      returnUrl: "https://writer.example/post?x=1",
      articleId: "a1",
      message: {
        source: CHECKOUT_MESSAGE_SOURCE,
        type: "mon:checkout-closed",
        articleId: "a1",
        reason: "paid_unconfirmed",
        paidSession: "cs_test_123",
        paidAccount: "acct_123456",
      },
      preferRedirect: true,
    });
    const target = new URL(String(plan.redirectNow));
    assert.equal(target.searchParams.get(PAID_SESSION_PARAM), "cs_test_123");
    assert.equal(target.searchParams.get(PAID_ACCOUNT_PARAM), "acct_123456");
    assert.equal(target.searchParams.get(PAID_ARTICLE_PARAM), "a1");
    assert.equal(target.searchParams.get("x"), "1");
  });

  it("leaves a plain cancel's return URL alone", () => {
    const plan = planCheckoutFinish({
      openerAlive: false,
      returnUrl: "https://writer.example/post",
      articleId: "a1",
      message: { source: CHECKOUT_MESSAGE_SOURCE, type: "mon:checkout-closed", articleId: "a1", reason: "cancelled" },
    });
    assert.equal(plan.redirectNow, "https://writer.example/post");
  });
});
