import assert from "node:assert/strict";
import { test } from "node:test";
import { frameOriginParam, framedParentOrigin, framedReferrerOk, hostedArticleUrl, isFramed } from "./embed-frame.js";
import { buildCheckoutUrl, isCheckoutPaidNotice } from "./checkout-protocol.js";

test("a page is framed only when it is not the top window", () => {
  const top = {};
  assert.equal(isFramed({ self: top, top }), false);
  assert.equal(isFramed({ self: {}, top }), true);
  assert.equal(isFramed(null), false);
});

test("the top ancestor is the site that shows the frame", () => {
  assert.equal(
    framedParentOrigin({
      ancestorOrigins: ["https://middle.example", "https://writer.example"],
      referrer: "https://other.example/page",
      selfOrigin: "https://frame.example",
    }),
    "https://writer.example"
  );
});

test("without ancestors the frame's referrer names the site", () => {
  assert.equal(
    framedParentOrigin({ referrer: "https://writer.example/post?x=1", selfOrigin: "https://frame.example" }),
    "https://writer.example"
  );
});

test("no usable parent when nothing names one", () => {
  assert.equal(framedParentOrigin({ referrer: "", selfOrigin: "https://frame.example" }), null);
  assert.equal(framedParentOrigin({ referrer: "https://frame.example/a", selfOrigin: "https://frame.example" }), null);
  assert.equal(framedParentOrigin({ ancestorOrigins: ["null"], selfOrigin: "https://frame.example" }), null);
  assert.equal(framedParentOrigin({ referrer: "javascript:alert(1)", selfOrigin: "https://frame.example" }), null);
});

test("hosted article url", () => {
  assert.equal(hostedArticleUrl("https://openpaywall.app/", "my post"), "https://openpaywall.app/articles/my%20post?via=embed");
});

test("checkout from a frame accepts the frame or the site as referrer, nothing else", () => {
  const input = { frameOrigin: "https://frame.example", parentOrigin: "https://writer.example" };
  assert.equal(framedReferrerOk({ ...input, referrer: "https://frame.example/x" }), true);
  assert.equal(framedReferrerOk({ ...input, referrer: "https://writer.example/" }), true);
  assert.equal(framedReferrerOk({ ...input, referrer: "" }), true);
  assert.equal(framedReferrerOk({ ...input, referrer: "https://evil.example/" }), false);
});

test("a frame with no origin is named null, never a bad url", () => {
  assert.equal(frameOriginParam("https://frame.example"), "https://frame.example");
  assert.equal(frameOriginParam("null"), "null");
});

test("checkout from a frame with no origin accepts any referrer", () => {
  assert.equal(
    framedReferrerOk({ referrer: "https://frame.example/x", frameOrigin: "", parentOrigin: "https://writer.example" }),
    true
  );
});

test("checkout url carries the frame origin", () => {
  const url = new URL(
    buildCheckoutUrl(
      {
        articleId: "a",
        title: "t",
        price: "1",
        contract: "0x1",
        embedSig: "s",
        parentOrigin: "https://writer.example",
        frameOrigin: "https://frame.example",
      },
      "https://openpaywall.app"
    )
  );
  assert.equal(url.searchParams.get("frameOrigin"), "https://frame.example");
  assert.equal(url.searchParams.get("parentOrigin"), "https://writer.example");
});

test("paid notice is recognized only in its plain shape", () => {
  assert.equal(isCheckoutPaidNotice({ source: "mon-unlock-checkout", type: "mon:paid", articleId: "a" }), true);
  assert.equal(isCheckoutPaidNotice({ source: "x", type: "mon:paid", articleId: "a" }), false);
  assert.equal(isCheckoutPaidNotice({ source: "mon-unlock-checkout", type: "mon:paid" }), false);
  assert.equal(isCheckoutPaidNotice(null), false);
});
