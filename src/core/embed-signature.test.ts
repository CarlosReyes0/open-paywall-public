import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import type { PublicClient } from "viem";
import {
  EMBED_SIG_PREFIX,
  EMBED_SIG_PREFIX_OPENPAYWALL,
  MAINNET_UNLOCK_CONTRACT,
  PAYEE_MISMATCH_MESSAGE,
  PAYEE_UNVERIFIED_MESSAGE,
  assertEmbedAuthorized,
  buildEmbedSignMessage,
  fetchExpectedPublisher,
  verifyEmbedSignature,
} from "./embed-signature.js";

const GOLDEN = {
  chainId: 143,
  contract: MAINNET_UNLOCK_CONTRACT,
  articleId: "golden-test-article",
  priceWei: 1_000_000_000_000_000_000n,
  privateKey:
    "0xac0974bec39a17e36ba4a6b4d4aad435cce0e4c9335790421507b8a191e28881" as const,
};

const goldenAccount = privateKeyToAccount(GOLDEN.privateKey);

describe("buildEmbedSignMessage", () => {
  it("uses a stable multiline format with the legacy signing prefix", () => {
    const message = buildEmbedSignMessage(GOLDEN);
    assert.equal(
      message,
      `${EMBED_SIG_PREFIX}\nchain:143\ncontract:${MAINNET_UNLOCK_CONTRACT.toLowerCase()}\narticle:golden-test-article\npriceWei:1000000000000000000`
    );
  });

  it("can build an Open Paywall prefix message without changing the default", () => {
    const message = buildEmbedSignMessage(GOLDEN, EMBED_SIG_PREFIX_OPENPAYWALL);
    assert.match(message, /^Open Paywall v1\n/);
    assert.equal(buildEmbedSignMessage(GOLDEN).startsWith("MON Unlock v1\n"), true);
  });
});

describe("verifyEmbedSignature", () => {
  it("accepts a valid publisher signature", async () => {
    const message = buildEmbedSignMessage(GOLDEN);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: GOLDEN.contract,
      articleId: GOLDEN.articleId,
      priceWei: GOLDEN.priceWei,
      publisher: goldenAccount.address,
    });

    assert.equal(valid, true);
  });

  it("accepts a signature created with the Open Paywall prefix", async () => {
    const message = buildEmbedSignMessage(GOLDEN, EMBED_SIG_PREFIX_OPENPAYWALL);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: GOLDEN.contract,
      articleId: GOLDEN.articleId,
      priceWei: GOLDEN.priceWei,
      publisher: goldenAccount.address,
    });

    assert.equal(valid, true);
  });

  it("rejects a tampered contract", async () => {
    const message = buildEmbedSignMessage(GOLDEN);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: "0x0000000000000000000000000000000000000001",
      articleId: GOLDEN.articleId,
      priceWei: GOLDEN.priceWei,
      publisher: goldenAccount.address,
    });

    assert.equal(valid, false);
  });

  it("rejects a tampered article id", async () => {
    const message = buildEmbedSignMessage(GOLDEN);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: GOLDEN.contract,
      articleId: "other-article",
      priceWei: GOLDEN.priceWei,
      publisher: goldenAccount.address,
    });

    assert.equal(valid, false);
  });

  it("rejects a tampered price", async () => {
    const message = buildEmbedSignMessage(GOLDEN);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: GOLDEN.contract,
      articleId: GOLDEN.articleId,
      priceWei: 2_000_000_000_000_000_000n,
      publisher: goldenAccount.address,
    });

    assert.equal(valid, false);
  });

  it("rejects a signature from the wrong wallet", async () => {
    const message = buildEmbedSignMessage(GOLDEN);
    const signature = await goldenAccount.signMessage({ message });

    const valid = await verifyEmbedSignature({
      signature,
      chainId: GOLDEN.chainId,
      contract: GOLDEN.contract,
      articleId: GOLDEN.articleId,
      priceWei: GOLDEN.priceWei,
      publisher: "0x0000000000000000000000000000000000000002",
    });

    assert.equal(valid, false);
  });
});

describe("assertEmbedAuthorized payee check", () => {
  const writer = goldenAccount.address;
  const other = "0x00000000000000000000000000000000000000b2";
  const chainWith = (publisher: string) =>
    ({ readContract: async () => [GOLDEN.priceWei, publisher, true] }) as unknown as PublicClient;
  const base = {
    embedSig: "",
    articleId: GOLDEN.articleId,
    priceWei: GOLDEN.priceWei,
    contractAddress: MAINNET_UNLOCK_CONTRACT as `0x${string}`,
  };

  it("allows an unsigned unlock when the on-chain payee is the writer on record", async () => {
    await assertEmbedAuthorized({
      ...base,
      publicClient: chainWith(writer),
      expectedPublisher: writer.toLowerCase(),
    });
  });

  it("blocks an unsigned unlock when the on-chain payee is someone else", async () => {
    await assert.rejects(
      assertEmbedAuthorized({ ...base, publicClient: chainWith(other), expectedPublisher: writer }),
      { message: PAYEE_MISMATCH_MESSAGE }
    );
  });

  it("blocks an unsigned unlock when the writer on record is unknown", async () => {
    for (const expectedPublisher of [undefined, null, ""]) {
      await assert.rejects(
        assertEmbedAuthorized({ ...base, publicClient: chainWith(writer), expectedPublisher }),
        { message: PAYEE_UNVERIFIED_MESSAGE }
      );
    }
  });

  it("checks a supplied writer on the signed path too", async () => {
    const embedSig = await goldenAccount.signMessage({
      message: buildEmbedSignMessage({
        chainId: GOLDEN.chainId,
        contract: GOLDEN.contract,
        articleId: GOLDEN.articleId,
        priceWei: GOLDEN.priceWei,
      }),
    });
    await assertEmbedAuthorized({ ...base, embedSig, publicClient: chainWith(writer) });
    await assert.rejects(
      assertEmbedAuthorized({ ...base, embedSig, publicClient: chainWith(writer), expectedPublisher: other }),
      { message: PAYEE_MISMATCH_MESSAGE }
    );
  });
});

describe("fetchExpectedPublisher", () => {
  const respond = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("returns the lowercased writer and calls /api/payee for the article", async () => {
    let url = "";
    const fetchImpl = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ publisher: goldenAccount.address }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.equal(
      await fetchExpectedPublisher(" my post ", "https://openpaywall.app", fetchImpl),
      goldenAccount.address.toLowerCase()
    );
    assert.equal(url, "https://openpaywall.app/api/payee?article_id=my%20post");
  });

  it("returns null on a miss, a bad body, or a network error", async () => {
    assert.equal(await fetchExpectedPublisher("a", "", respond(404, { error: "not_found" })), null);
    assert.equal(await fetchExpectedPublisher("a", "", respond(200, { publisher: "nope" })), null);
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    assert.equal(await fetchExpectedPublisher("a", "", failing), null);
  });
});
