import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  SIGNED_UNLOCK_TTL_SECONDS,
  signedUnlockDeadline,
  signedUnlockDeadlineOk,
  signedUnlockNonce,
  signedUnlockTypedData,
} from "./signed-unlock.js";
import { MONAD_USDC_ADDRESS } from "./payment-asset.js";

const READER = privateKeyToAccount(`0x${"11".repeat(32)}`);
const WRITER = "0x2222222222222222222222222222222222222222";
const HASH_A = keccak256(toBytes("article-a"));
const HASH_B = keccak256(toBytes("article-b"));

test("nonce is fixed per article and differs between articles", () => {
  assert.equal(signedUnlockNonce(HASH_A), signedUnlockNonce(HASH_A));
  assert.notEqual(signedUnlockNonce(HASH_A), signedUnlockNonce(HASH_B));
  assert.match(signedUnlockNonce(HASH_A), /^0x[0-9a-f]{64}$/);
});

test("nonce rejects anything but a 32-byte id", () => {
  assert.throws(() => signedUnlockNonce("article-a"), /invalid_article_id/);
  assert.throws(() => signedUnlockNonce(""), /invalid_article_id/);
});

test("typed data targets USDC on chain 143 and recovers to the reader", async () => {
  const typed = signedUnlockTypedData({
    reader: READER.address,
    publisher: WRITER,
    value: 500_000n,
    validBefore: 2_000_000_000n,
    articleIdHash: HASH_A,
  });
  assert.equal(typed.domain.verifyingContract, MONAD_USDC_ADDRESS);
  assert.equal(typed.domain.chainId, 143);
  assert.equal(typed.domain.name, "USDC");
  assert.equal(typed.domain.version, "2");
  assert.equal(typed.message.validAfter, 0n);
  assert.equal(typed.message.nonce, signedUnlockNonce(HASH_A));
  const signature = await READER.signTypedData(typed);
  const signer = await recoverTypedDataAddress({ ...typed, signature });
  assert.equal(signer, READER.address);
});

test("deadline is ten minutes out and checked on both sides", () => {
  const now = 1_700_000_000_000;
  const d = signedUnlockDeadline(now);
  assert.equal(d, BigInt(now / 1000 + SIGNED_UNLOCK_TTL_SECONDS));
  assert.equal(signedUnlockDeadlineOk(d, now), true);
  assert.equal(signedUnlockDeadlineOk(BigInt(now / 1000), now), false);
  assert.equal(signedUnlockDeadlineOk(BigInt(now / 1000 + 2 * 3600), now), false);
});
