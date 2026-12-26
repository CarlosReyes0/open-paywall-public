import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_ARTICLE_PRICE_CENTS,
  MAX_ARTICLE_PRICE_CENTS,
  MIN_ARTICLE_PRICE_CENTS,
  cardAvailableFor,
  cardNetCents,
  platformFeeCents,
  formatUsdFromCents,
  usdAmountText,
  usdcAmountText,
  needsHighPriceConfirm,
  parseArticlePriceCents,
  parseUsdToCents,
  priceNetLine,
  readLastPublishedPriceCents,
  CARD_CHECKOUT_FROM_COPY,
  CARD_MINIMUM_MESSAGE,
  MAX_USDC_ATOMIC,
  cardMinimumLabel,
  storedPriceCents,
  usdPriceAboveCap,
  usdcAtomicAboveCap,
  centsForUsdcAtomic,
  usdcAtomicForCents,
  writeLastPublishedPriceCents,
} from "./article-price.js";

describe("article price", () => {
  it("allows any price from $0.01; only zero is below the minimum", () => {
    assert.equal(MIN_ARTICLE_PRICE_CENTS, 1);
    assert.deepEqual(parseArticlePriceCents(1), { ok: true, cents: 1 });
    assert.deepEqual(parseArticlePriceCents(49), { ok: true, cents: 49 });
    assert.deepEqual(parseArticlePriceCents("49"), { ok: true, cents: 49 });
    assert.deepEqual(parseArticlePriceCents(0), { ok: false, error: "price_below_minimum" });
    assert.deepEqual(parseArticlePriceCents("0.50"), { ok: false, error: "invalid_price" });
    assert.deepEqual(parseArticlePriceCents(50.5), { ok: false, error: "invalid_price" });
    assert.deepEqual(parseArticlePriceCents(50), { ok: true, cents: 50 });
    assert.equal(MAX_ARTICLE_PRICE_CENTS, 100_000);
    assert.deepEqual(parseArticlePriceCents(100_000), { ok: true, cents: 100_000 });
    assert.deepEqual(parseArticlePriceCents("100000"), { ok: true, cents: 100_000 });
    assert.deepEqual(parseArticlePriceCents(100_001), { ok: false, error: "price_above_maximum" });
    assert.deepEqual(parseArticlePriceCents("100001"), { ok: false, error: "price_above_maximum" });
    assert.equal(MAX_USDC_ATOMIC, 1_000_000_000n);
    assert.equal(usdcAtomicAboveCap(1_000_000_000n), false);
    assert.equal(usdcAtomicAboveCap("1000000000"), false);
    assert.equal(usdcAtomicAboveCap(1_000_010_000n), true);
    assert.equal(usdcAtomicAboveCap("1000010000"), true);
    assert.equal(usdcAtomicAboveCap(null), false);
    assert.equal(storedPriceCents(100_000), 100_000);
    assert.equal(storedPriceCents("50"), 50);
    assert.equal(storedPriceCents(0), null);
    assert.equal(storedPriceCents(100_001), null);
    assert.equal(storedPriceCents(""), null);
    assert.equal(usdPriceAboveCap("1000"), false);
    assert.equal(usdPriceAboveCap("1000.00"), false);
    assert.equal(usdPriceAboveCap("$1000.01"), true);
    assert.equal(usdPriceAboveCap("1000.001"), true);
    assert.equal(usdPriceAboveCap("999.999"), false);
    assert.equal(usdPriceAboveCap("nope"), false);
    assert.equal(cardMinimumLabel(), "$1");
    assert.equal(CARD_MINIMUM_MESSAGE, "Card checkout starts at $1. Pay with crypto instead.");
    assert.equal(
      CARD_CHECKOUT_FROM_COPY,
      "Card checkout is available on articles from $1. Pay with crypto below."
    );
  });

  it("parses a USD field into cents", () => {
    assert.equal(parseUsdToCents("0.50"), 50);
    assert.equal(parseUsdToCents("$0.5"), 50);
    assert.equal(parseUsdToCents("1"), 100);
    assert.equal(parseUsdToCents("25"), 2500);
    assert.equal(parseUsdToCents("25.01"), 2501);
    assert.equal(parseUsdToCents("0.499"), null);
    assert.equal(parseUsdToCents("-1"), null);
    assert.equal(parseUsdToCents(""), null);
  });

  it("estimates card net after Stripe and the platform fee, and keeps USDC at the price", () => {
    // $1: 100 - 2.9 - 30 - 10 = 57.1 -> 57
    assert.equal(cardNetCents(100), 57);
    // $5: 500 - 14.5 - 30 - 50 = 405.5 -> 406
    assert.equal(cardNetCents(500), 406);
    assert.equal(platformFeeCents(50), 10);
    assert.equal(platformFeeCents(100), 10);
    assert.equal(platformFeeCents(250), 25);
    assert.equal(cardAvailableFor(99), false);
    assert.equal(cardAvailableFor(100), true);
    assert.equal(
      priceNetLine(100),
      "USDC: you get $1.00 · Card: ~$0.57 after Stripe's fee and the 10% platform fee"
    );
    assert.equal(priceNetLine(50), "USDC: you get $0.50 · Card checkout starts at $1, so readers pay with crypto");
    assert.equal(formatUsdFromCents(100), "$1.00");
    assert.equal(usdcAtomicForCents(50), 500_000n);
    assert.equal(usdcAtomicForCents(250), 2_500_000n);
  });

  it("turns a USDC amount into cents, rounding up", () => {
    assert.equal(centsForUsdcAtomic(250_000n), 25);
    assert.equal(centsForUsdcAtomic("10000"), 1);
    assert.equal(centsForUsdcAtomic("10001"), 2);
    assert.equal(centsForUsdcAtomic(1_000_000_000n), 100_000);
    assert.equal(centsForUsdcAtomic(1_000_000_001n), null);
    assert.equal(centsForUsdcAtomic("0"), null);
    assert.equal(centsForUsdcAtomic(""), null);
    assert.equal(centsForUsdcAtomic("abc"), null);
  });

  it("asks before a price above $25 and not at $25", () => {
    assert.equal(needsHighPriceConfirm(2500), false);
    assert.equal(needsHighPriceConfirm(2501), true);
  });

  it("defaults to the last published price, else $1", () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        saved.set(key, value);
      },
    };
    assert.equal(readLastPublishedPriceCents(storage), DEFAULT_ARTICLE_PRICE_CENTS);
    writeLastPublishedPriceCents(storage, 200);
    assert.equal(readLastPublishedPriceCents(storage), 200);
    writeLastPublishedPriceCents(storage, 0);
    assert.equal(readLastPublishedPriceCents(storage), 200);
    assert.equal(DEFAULT_ARTICLE_PRICE_CENTS, 100);
  });

  it("shows USDC amounts with at least two decimals", () => {
    assert.equal(usdcAmountText(100_000n), "0.10");
    assert.equal(usdcAmountText("5000000"), "5.00");
    assert.equal(usdcAmountText(1_255_000n), "1.255");
    assert.equal(usdAmountText("0.1"), "0.10");
    assert.equal(usdAmountText("5"), "5.00");
    assert.equal(usdAmountText("1.255"), "1.255");
    assert.equal(usdAmountText("free"), "free");
  });
});
