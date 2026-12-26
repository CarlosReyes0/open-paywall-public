import { test } from "node:test";
import assert from "node:assert/strict";
import {
  expressPaidNote,
  expressPayEligible,
  expressPayHint,
  expressPayPriceCents,
  expressWalletAvailable,
  deviceMayHaveApplePay,
  walletFromHost,
  walletHandoffEligible,
  walletHandoffHint,
  type ExpressPayContext,
} from "./express-pay.js";

const base: ExpressPayContext = {
  pageOrigin: "https://openpaywall.app",
  checkoutOrigin: "https://openpaywall.app",
  framed: false,
  onchain: true,
  price: "1.50",
  paysInUsdc: true,
  stripeKey: "pk_test_123",
};

test("shows on Open Paywall's own page for a $1+ USDC article", () => {
  assert.equal(expressPayEligible(base), true);
  assert.equal(expressPayEligible({ ...base, price: "1" }), true);
});

test("hidden under the card minimum", () => {
  assert.equal(expressPayEligible({ ...base, price: "0.50" }), false);
  assert.equal(expressPayEligible({ ...base, price: "0.99" }), false);
});

test("hidden on a writer's own site, in a frame, or without a key", () => {
  assert.equal(expressPayEligible({ ...base, pageOrigin: "https://writer.example" }), false);
  assert.equal(expressPayEligible({ ...base, pageOrigin: "https://www.openpaywall.app" }), false);
  assert.equal(expressPayEligible({ ...base, framed: true }), false);
  assert.equal(expressPayEligible({ ...base, stripeKey: " " }), false);
  assert.equal(expressPayEligible({ ...base, onchain: false }), false);
  assert.equal(expressPayEligible({ ...base, paysInUsdc: false }), false);
});

test("bad prices and origins never show it", () => {
  assert.equal(expressPayPriceCents("abc"), null);
  assert.equal(expressPayPriceCents("0"), null);
  assert.equal(expressPayPriceCents("1.25"), 125);
  assert.equal(expressPayEligible({ ...base, price: "" }), false);
  assert.equal(expressPayEligible({ ...base, pageOrigin: "javascript:alert(1)" }), false);
  assert.equal(expressPayEligible({ ...base, checkoutOrigin: "" }), false);
});

test("wallet availability and copy", () => {
  assert.equal(expressWalletAvailable(null), false);
  assert.equal(expressWalletAvailable({ applePay: false, googlePay: false }), false);
  assert.equal(expressWalletAvailable({ googlePay: true }), true);
  assert.match(expressPayHint({ applePay: true }), /Face ID/);
  assert.equal(expressPayHint({ applePay: true }, "$1.00"), "$1.00 + tax. One tap with Face ID. No account needed.");
  assert.match(expressPayHint({ googlePay: true }), /^Plus tax\./);
  assert.doesNotMatch(expressPayHint({ googlePay: true }), /Face ID/);
  assert.match(expressPaidNote("a@b.co"), /sign in with a@b\.co/);
  assert.match(expressPaidNote("a@b.co", "me@b.co"), /saved to your library in Account\. Sign in with me@b\.co/);
  assert.equal(expressPaidNote(""), "It's saved on this device.");
});

test("Apple Pay hand-off shows on a writer's site or in a frame, never on Open Paywall's own page", () => {
  assert.equal(walletHandoffEligible(base), false);
  assert.equal(walletHandoffEligible({ ...base, pageOrigin: "https://writer.example" }), true);
  assert.equal(walletHandoffEligible({ ...base, framed: true }), true);
  assert.equal(walletHandoffEligible({ ...base, pageOrigin: "https://www.openpaywall.app" }), true);
});

test("Apple Pay hand-off follows the card minimum and needs a key and a USDC price", () => {
  const site = { ...base, pageOrigin: "https://writer.example" };
  assert.equal(walletHandoffEligible({ ...site, price: "0.99" }), false);
  assert.equal(walletHandoffEligible({ ...site, price: "1" }), true);
  assert.equal(walletHandoffEligible({ ...site, stripeKey: "" }), false);
  assert.equal(walletHandoffEligible({ ...site, onchain: false }), false);
  assert.equal(walletHandoffEligible({ ...site, paysInUsdc: false }), false);
});

test("device Apple Pay check", () => {
  assert.equal(deviceMayHaveApplePay(undefined), false);
  assert.equal(deviceMayHaveApplePay(null), false);
  assert.equal(deviceMayHaveApplePay({}), false);
  assert.equal(deviceMayHaveApplePay({ canMakePayments: () => true }), true);
  assert.equal(deviceMayHaveApplePay({ canMakePayments: () => false }), false);
  // A frame can make Safari throw: let Open Paywall's page decide.
  assert.equal(
    deviceMayHaveApplePay({
      canMakePayments: () => {
        throw new Error("InvalidAccessError");
      },
    }),
    true
  );
});

test("hand-off hint and from-host", () => {
  assert.equal(walletHandoffHint("$1.50"), "$1.50 + tax. Opens Open Paywall to pay with Face ID or Touch ID.");
  assert.equal(walletHandoffHint(""), "Plus tax. Opens Open Paywall to pay with Face ID or Touch ID.");
  assert.equal(walletFromHost("https://fieldnotes.example", "https://openpaywall.app"), "fieldnotes.example");
  assert.equal(walletFromHost("https://openpaywall.app", "https://openpaywall.app"), "");
  assert.equal(walletFromHost("javascript:alert(1)", "https://openpaywall.app"), "");
  assert.equal(walletFromHost("", "https://openpaywall.app"), "");
});
