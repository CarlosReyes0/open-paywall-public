import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CARD_RESTORE_PATH,
  CARD_RESTORE_SENT_COPY,
  CARD_RESTORE_VERIFY_PATH,
  cardEmailLooksValid,
  cleanRestoreCode,
  requestCardRestoreCode,
  verifyCardRestoreCode,
} from "./card-restore.js";

function fakeFetch(status: number, body: unknown, seen: unknown[] = []) {
  return async (url: string, init: { body: string }) => {
    seen.push({ url, body: JSON.parse(init.body) });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

describe("card restore", () => {
  it("checks the email loosely and cleans the code", () => {
    assert.equal(cardEmailLooksValid(" reader@example.com "), true);
    assert.equal(cardEmailLooksValid("reader@example"), false);
    assert.equal(cleanRestoreCode(" 12-34 567"), "123456");
  });

  it("asks for a code with the trimmed email, same copy for any 202", async () => {
    const seen: unknown[] = [];
    const out = await requestCardRestoreCode(
      { articleId: "gas-fees", email: " r@b.co " },
      fakeFetch(202, { status: "check_inbox", requestId: "rid_1234567890abcdef" }, seen)
    );
    assert.deepEqual(out, { ok: true, message: CARD_RESTORE_SENT_COPY, requestId: "rid_1234567890abcdef" });
    assert.deepEqual(seen, [{ url: CARD_RESTORE_PATH, body: { articleId: "gas-fees", email: "r@b.co" } }]);
  });

  it("does not call the server for a bad email or short code", async () => {
    const seen: unknown[] = [];
    assert.equal((await requestCardRestoreCode({ articleId: "a", email: "nope" }, fakeFetch(202, {}, seen))).ok, false);
    assert.equal(
      (await verifyCardRestoreCode({ articleId: "a", email: "r@b.co", code: "123", requestId: "r" }, fakeFetch(200, {}, seen))).ok,
      false
    );
    assert.equal(seen.length, 0);
  });

  it("a right code returns the card session token", async () => {
    const seen: unknown[] = [];
    const out = await verifyCardRestoreCode(
      { articleId: "gas-fees", email: "r@b.co", code: "123 456", requestId: "rid_1234567890abcdef" },
      fakeFetch(200, { ok: true, sessionToken: "tok" }, seen)
    );
    assert.deepEqual(out, { ok: true, sessionToken: "tok" });
    assert.deepEqual(seen, [
      { url: CARD_RESTORE_VERIFY_PATH, body: { articleId: "gas-fees", email: "r@b.co", code: "123456", requestId: "rid_1234567890abcdef" } },
    ]);
  });

  it("explains a wrong code, a rate limit and a network failure", async () => {
    const wrong = await verifyCardRestoreCode(
      { articleId: "a", email: "r@b.co", code: "000000", requestId: "rid_1234567890abcdef" },
      fakeFetch(400, { error: "invalid_code" })
    );
    assert.equal(wrong.ok, false);
    assert.match(!wrong.ok ? wrong.message : "", /didn't work/);
    const limited = await requestCardRestoreCode({ articleId: "a", email: "r@b.co" }, fakeFetch(429, { error: "rate_limited" }));
    assert.match(limited.message, /tomorrow/);
    const down = await requestCardRestoreCode({ articleId: "a", email: "r@b.co" }, async () => {
      throw new Error("offline");
    });
    assert.equal(down.ok, false);
  });
});
