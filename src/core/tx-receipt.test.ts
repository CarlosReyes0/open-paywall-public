import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TX_REVERTED_MESSAGE,
  cardCheckoutPaid,
  readerToWriterTransfer,
  signedTransferAmount,
  signedTransferPaid,
  receiptSucceeded,
  settlementSucceeded,
  verificationSucceeded,
  waitForSuccess,
} from "./tx-receipt.js";

const H = "0x1234" as `0x${string}`;
const client = (status: string) => ({
  waitForTransactionReceipt: async () => ({ status, blockNumber: 1n }),
});

test("a successful receipt is returned", async () => {
  const r = await waitForSuccess(client("success"), H);
  assert.equal(r.status, "success");
});

test("a receipt succeeds for viem and for a raw status, and not for a revert", () => {
  assert.equal(receiptSucceeded("success"), true);
  assert.equal(receiptSucceeded(1), true);
  assert.equal(receiptSucceeded("0x1"), true);
  assert.equal(receiptSucceeded("0x01"), true);
  assert.equal(receiptSucceeded("0x0"), false);
  assert.equal(receiptSucceeded("reverted"), false);
  assert.equal(receiptSucceeded(0), false);
  assert.equal(receiptSucceeded(undefined), false);
});

test("x402 settlement and a card checkout need an explicit success", () => {
  assert.equal(settlementSucceeded({ success: true, transaction: "0xabc" } as never), true);
  assert.equal(settlementSucceeded({ ok: true }), true);
  assert.equal(settlementSucceeded({ success: false, ok: true, transaction: "0xabc" } as never), false);
  assert.equal(settlementSucceeded({ transaction: "0xabc" } as never), false);
  assert.equal(settlementSucceeded(null), false);
  assert.equal(cardCheckoutPaid("paid"), true);
  assert.equal(cardCheckoutPaid("unpaid"), false);
  assert.equal(cardCheckoutPaid("Paid"), false);
});

test("a transfer counts only from the reader to the writer", () => {
  const reader = "0x00000000000000000000000000000000000000aa";
  const writer = "0x00000000000000000000000000000000000000bb";
  assert.equal(readerToWriterTransfer({ from: reader, to: writer, value: 5n, reader, writer }), 5n);
  assert.equal(
    readerToWriterTransfer({ from: reader.toUpperCase(), to: ` ${writer} `, value: "5", reader, writer }),
    5n
  );
  assert.equal(readerToWriterTransfer({ from: writer, to: reader, value: 5n, reader, writer }), 0n);
  assert.equal(readerToWriterTransfer({ from: reader, to: writer, value: 0n, reader, writer }), 0n);
  assert.equal(readerToWriterTransfer({ from: reader, to: "", value: 5n, reader, writer: "" }), 0n);
  assert.equal(readerToWriterTransfer({ from: reader, to: "", value: 5n, reader, writer: undefined }), 0n);
});

test("a reverted transaction throws instead of counting as paid", async () => {
  await assert.rejects(waitForSuccess(client("reverted"), H), { message: TX_REVERTED_MESSAGE });
  await assert.rejects(waitForSuccess(client("reverted"), H, "custom"), { message: "custom" });
});

test("x402 verify counts only an explicit valid result", () => {
  assert.equal(verificationSucceeded({ isValid: true }), true);
  assert.equal(verificationSucceeded({ valid: true }), true);
  assert.equal(verificationSucceeded({ success: true }), true);
  assert.equal(verificationSucceeded({ isValid: false, success: true }), false);
  assert.equal(verificationSucceeded({ valid: false, isValid: true }), false);
  assert.equal(verificationSucceeded({}), false);
  assert.equal(verificationSucceeded(null), false);
});

const SIGNED = {
  token: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
  reader: "0x1111111111111111111111111111111111111111",
  writer: "0x2222222222222222222222222222222222222222",
  nonce: `0x${"ab".repeat(32)}`,
};

function signedInput(overrides: Record<string, unknown> = {}) {
  return {
    status: "success",
    ...SIGNED,
    price: 500_000n,
    transfers: [{ address: SIGNED.token, from: SIGNED.reader, to: SIGNED.writer, value: 500_000n }],
    authorizations: [{ address: SIGNED.token, authorizer: SIGNED.reader, nonce: SIGNED.nonce }],
    ...overrides,
  };
}

test("signedTransferPaid: success with the nonce and the full price", () => {
  assert.equal(signedTransferPaid(signedInput()), true);
});

test("signedTransferPaid: reverted, short, wrong nonce, wrong token or wrong writer is not paid", () => {
  assert.equal(signedTransferPaid(signedInput({ status: "reverted" })), false);
  assert.equal(signedTransferPaid(signedInput({ price: 600_000n })), false);
  assert.equal(
    signedTransferPaid(
      signedInput({ authorizations: [{ address: SIGNED.token, authorizer: SIGNED.reader, nonce: `0x${"cd".repeat(32)}` }] })
    ),
    false
  );
  assert.equal(
    signedTransferPaid(
      signedInput({
        transfers: [{ address: "0x3333333333333333333333333333333333333333", from: SIGNED.reader, to: SIGNED.writer, value: 500_000n }],
      })
    ),
    false
  );
  assert.equal(signedTransferPaid(signedInput({ writer: "0x4444444444444444444444444444444444444444" })), false);
  assert.equal(signedTransferPaid(signedInput({ authorizations: [] })), false);
});

test("signedTransferAmount: the amount that moved, or 0 without the nonce", () => {
  assert.equal(signedTransferAmount(signedInput()), 500_000n);
  assert.equal(signedTransferAmount(signedInput({ authorizations: [] })), 0n);
  assert.equal(signedTransferAmount(signedInput({ status: "0x0" })), 0n);
});
