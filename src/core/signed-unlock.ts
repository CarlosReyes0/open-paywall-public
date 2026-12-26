/**
 * Signed USDC article payment: the reader signs a USDC transfer to the writer
 * (EIP-3009 transferWithAuthorization) and the server sends it and pays gas.
 *
 * Checkout and the server both build the message here, so they always agree on
 * the token, the domain and the nonce. The nonce is fixed per article, so one
 * reader can pay for one article only once: the token refuses a used nonce.
 */
import { encodePacked, keccak256, type Address, type Hex } from "viem";
import { MONAD_USDC_ADDRESS } from "./payment-asset.js";

export const SIGNED_UNLOCK_CHAIN_ID = 143;
/** Name and version of the USDC token's signing domain (read from the token). */
export const USDC_DOMAIN_NAME = "USDC";
export const USDC_DOMAIN_VERSION = "2";
/** How long a reader's signature stays valid. */
export const SIGNED_UNLOCK_TTL_SECONDS = 10 * 60;
/** The server refuses a signature that stays valid longer than this. */
export const SIGNED_UNLOCK_MAX_TTL_SECONDS = 60 * 60;

const NONCE_PREFIX = "Open Paywall unlock v1";
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** Token functions and events the server uses. */
export const USDC_AUTHORIZATION_ABI = [
  {
    name: "transferWithAuthorization",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "authorizationState",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "authorizer", type: "address" },
      { name: "nonce", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "AuthorizationUsed",
    type: "event",
    inputs: [
      { name: "authorizer", type: "address", indexed: true },
      { name: "nonce", type: "bytes32", indexed: true },
    ],
  },
  {
    name: "Transfer",
    type: "event",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;

/** One nonce per article (keccak256 of the slug). Each reader has their own nonces. */
export function signedUnlockNonce(articleIdHash: string): Hex {
  const hash = String(articleIdHash ?? "").trim();
  if (!BYTES32_RE.test(hash)) throw new Error("invalid_article_id");
  return keccak256(encodePacked(["string", "bytes32"], [NONCE_PREFIX, hash as Hex]));
}

export type SignedUnlockInput = {
  reader: string;
  publisher: string;
  value: bigint;
  validBefore: bigint;
  articleIdHash: string;
};

/** The typed data the reader signs. validAfter is always 0. */
export function signedUnlockTypedData(input: SignedUnlockInput) {
  return {
    domain: {
      name: USDC_DOMAIN_NAME,
      version: USDC_DOMAIN_VERSION,
      chainId: SIGNED_UNLOCK_CHAIN_ID,
      verifyingContract: MONAD_USDC_ADDRESS as Address,
    },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization" as const,
    message: {
      from: input.reader as Address,
      to: input.publisher as Address,
      value: input.value,
      validAfter: 0n,
      validBefore: input.validBefore,
      nonce: signedUnlockNonce(input.articleIdHash),
    },
  };
}

/** validBefore for a signature made now (unix seconds). */
export function signedUnlockDeadline(nowMs: number = Date.now()): bigint {
  return BigInt(Math.floor(nowMs / 1000) + SIGNED_UNLOCK_TTL_SECONDS);
}

/** True when validBefore is in the future and not too far out. */
export function signedUnlockDeadlineOk(validBefore: bigint, nowMs: number = Date.now()): boolean {
  const now = BigInt(Math.floor(nowMs / 1000));
  return validBefore > now + 5n && validBefore <= now + BigInt(SIGNED_UNLOCK_MAX_TTL_SECONDS);
}
