import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildListingAuthMessage,
  buildPublishAuthMessage,
  issuedAtIsFresh,
  PUBLISH_SIGNATURE_MAX_AGE_MS,
} from "./publish-auth.js";

const base = {
  slug: "s",
  publisher: "0x00000000000000000000000000000000000000aa",
  articleIdHash: "0xabc",
  priceWei: "1",
};

test("issuedAt is signed when given, and old messages stay the same", async () => {
  const plain = await buildPublishAuthMessage(base);
  assert.doesNotMatch(plain, /issuedAt/);
  const at = "2026-11-18T06:00:00.000Z";
  const stamped = await buildPublishAuthMessage({ ...base, issuedAt: at });
  assert.equal(stamped, `${plain}\nissuedAt:${at}`);
  const listing = buildListingAuthMessage({ slug: "s", publisher: base.publisher, issuedAt: at });
  assert.match(listing, /\nissuedAt:2026-11-18T06:00:00.000Z$/);
});

test("issuedAt must be recent", () => {
  const now = Date.parse("2026-11-18T06:00:00.000Z");
  assert.equal(issuedAtIsFresh("2026-11-18T05:59:00.000Z", now), true);
  assert.equal(issuedAtIsFresh(new Date(now - PUBLISH_SIGNATURE_MAX_AGE_MS - 1000).toISOString(), now), false);
  assert.equal(issuedAtIsFresh("2026-11-18T06:10:00.000Z", now), false);
  assert.equal(issuedAtIsFresh("", now), false);
  assert.equal(issuedAtIsFresh(undefined, now), false);
  assert.equal(issuedAtIsFresh("not a date", now), false);
});
