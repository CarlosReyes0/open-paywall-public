import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { onchainUnlockCounts, samePublisher } from "./onchain-access.js";

const WRITER = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000b2";

describe("samePublisher", () => {
  it("matches the same wallet ignoring case and surrounding space", () => {
    assert.equal(samePublisher(WRITER, WRITER.toUpperCase()), true);
    assert.equal(samePublisher(`  ${WRITER}  `, WRITER), true);
    assert.equal(samePublisher(WRITER, OTHER), false);
    assert.equal(samePublisher("", WRITER), false);
    assert.equal(samePublisher(null, null), false);
    assert.equal(samePublisher("  ", "  "), false);
  });
});

describe("onchainUnlockCounts", () => {
  it("counts an unlock on a contract where the article's writer is the publisher", () => {
    assert.equal(
      onchainUnlockCounts({ hasUnlocked: true, contractPublisher: WRITER.toUpperCase().replace("0X", "0x"), articlePublisher: WRITER }),
      true
    );
  });

  it("ignores an unlock on a contract where someone else registered the same id", () => {
    assert.equal(onchainUnlockCounts({ hasUnlocked: true, contractPublisher: OTHER, articlePublisher: WRITER }), false);
  });

  it("ignores it when either publisher is unknown, and when there is no unlock", () => {
    assert.equal(onchainUnlockCounts({ hasUnlocked: true, contractPublisher: WRITER, articlePublisher: null }), false);
    assert.equal(onchainUnlockCounts({ hasUnlocked: true, contractPublisher: "", articlePublisher: WRITER }), false);
    assert.equal(onchainUnlockCounts({ hasUnlocked: false, contractPublisher: WRITER, articlePublisher: WRITER }), false);
  });
});
