import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARTICLE_NFT_CHAIN_ID,
  MAX_EDITION_SUPPLY,
  cardUnlockNftCopy,
  clampEditionAmount,
  encodeMintCall,
  explorerTxUrl,
  isNftContractAddress,
  receiptMintable,
} from "./article-nft.js";

const NFT = "0xFe467952918F744606e70876b2af0C083D269f92";
const GATE_MON = "0x31282ceFbC656CA8DbCFf1398906a1AEF81Af167";
const GATE_USDC = "0xa27bb0c25D12DE778bA135162ebAE665593786b2";
const READER = "0x1111111111111111111111111111111111111111";

function fakeRead(unlockedOn: string[], opts: { fail?: boolean } = {}) {
  const calls: string[] = [];
  const read = async (call: { address: string; functionName: string; args?: readonly unknown[] }) => {
    calls.push(`${call.functionName}@${call.address}`);
    if (opts.fail) throw new Error("rpc down");
    if (call.functionName === "unlockMon") return GATE_MON;
    if (call.functionName === "unlockUsdc") return GATE_USDC;
    return unlockedOn.includes(call.address) && call.args?.[0] === READER;
  };
  return { read, calls };
}

describe("receiptMintable", () => {
  it("is true when an unlock contract the NFT checks says the wallet unlocked", async () => {
    const { read, calls } = fakeRead([GATE_USDC]);
    assert.equal(await receiptMintable({ contract: NFT, slug: "post-1", account: READER, read }), true);
    assert.ok(calls.includes(`unlockUsdc@${NFT}`));
  });

  it("is false for a purchase the NFT contract can't see (signed payment or another contract)", async () => {
    const { read } = fakeRead([]);
    assert.equal(await receiptMintable({ contract: NFT, slug: "post-1", account: READER, read }), false);
  });

  it("is unknown (null), not false, when the chain can't be read", async () => {
    const { read } = fakeRead([GATE_USDC], { fail: true });
    assert.equal(await receiptMintable({ contract: NFT, slug: "post-1", account: READER, read }), null);
  });

  it("is false when inputs are missing", async () => {
    const { read } = fakeRead([GATE_USDC]);
    assert.equal(await receiptMintable({ contract: "", slug: "post-1", account: READER, read }), false);
    assert.equal(await receiptMintable({ contract: NFT, slug: "post-1", account: "", read }), false);
  });
});

describe("article-nft helpers", () => {
  it("validates contract addresses", () => {
    assert.equal(isNftContractAddress("0xd66Df017335ae80BcE5d4Ec728421f3a3DAf6f9f"), true);
    assert.equal(isNftContractAddress(""), false);
    assert.equal(isNftContractAddress("0x123"), false);
  });

  it("clamps edition size to a small supply", () => {
    assert.equal(clampEditionAmount(1), 1);
    assert.equal(clampEditionAmount(0), 1);
    assert.equal(clampEditionAmount(99), MAX_EDITION_SUPPLY);
    assert.equal(clampEditionAmount("5"), 5);
  });

  it("encodes mintEdition and mintReceipt without a private key", () => {
    const edition = encodeMintCall({ role: "edition", slug: "july-rain-walk", amount: 1 });
    const receipt = encodeMintCall({ role: "receipt", slug: "july-rain-walk" });
    assert.match(edition, /^0x[a-fA-F0-9]+$/);
    assert.match(receipt, /^0x[a-fA-F0-9]+$/);
    assert.notEqual(edition, receipt);
  });

  it("points explorers at Monad mainnet", () => {
    assert.equal(ARTICLE_NFT_CHAIN_ID, 143);
    assert.match(explorerTxUrl("0xabc"), /monadvision\.com\/tx\/0xabc/);
  });

  it("explains that card unlocks skip the receipt NFT", () => {
    assert.match(cardUnlockNftCopy(), /Apple Pay/);
    assert.match(cardUnlockNftCopy(), /no NFT needed to read/i);
  });
});
