import assert from "node:assert/strict";
import { test } from "node:test";
import { decideListingChange, normalizeStoredPaymentAsset } from "./publish-auth.js";

test("a publisher cannot move a hidden article out of hidden", () => {
  for (const requested of [true, false]) {
    assert.deepEqual(
      decideListingChange({ requested, existingListingStatus: "hidden", registered: true, admin: false }),
      { ok: false, error: "article_hidden" }
    );
  }
  assert.deepEqual(
    decideListingChange({ requested: true, existingListingStatus: "hidden", registered: true, admin: true }),
    { ok: true, status: "listed" }
  );
});

test("only a registered article can be listed by its publisher", () => {
  assert.deepEqual(
    decideListingChange({ requested: true, existingListingStatus: "unlisted", registered: false, admin: false }),
    { ok: false, error: "not_registered" }
  );
  assert.deepEqual(
    decideListingChange({ requested: true, existingListingStatus: "unlisted", registered: true, admin: false }),
    { ok: true, status: "listed" }
  );
  assert.deepEqual(
    decideListingChange({ requested: false, existingListingStatus: "listed", registered: false, admin: false }),
    { ok: true, status: "unlisted" }
  );
});

test("no listing flag leaves the status alone, even when hidden", () => {
  assert.deepEqual(
    decideListingChange({ requested: undefined, existingListingStatus: "hidden", registered: false, admin: false }),
    { ok: true, status: null }
  );
});

test("usd and stable are stored as usdc", () => {
  assert.equal(normalizeStoredPaymentAsset("usd"), "usdc");
  assert.equal(normalizeStoredPaymentAsset("STABLE"), "usdc");
  assert.equal(normalizeStoredPaymentAsset("usdc"), "usdc");
  assert.equal(normalizeStoredPaymentAsset("mon"), "mon");
  assert.equal(normalizeStoredPaymentAsset(undefined), null);
  assert.equal(normalizeStoredPaymentAsset("eth"), null);
});
