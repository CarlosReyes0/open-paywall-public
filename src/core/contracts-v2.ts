/**
 * v2 USDC contracts (contracts/src/v2): PaywallUnlock and PaywallSubscription.
 * The addresses live in publish-auth.ts and stay empty until deploy, so every
 * v2 path here is off until then.
 */
import type { Address } from "viem";
import { MONAD_CHAIN_ID, V2_SUBSCRIPTION_CONTRACT, V2_USDC_UNLOCK_CONTRACT } from "./publish-auth.js";

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

function sameAddress(a: string | null | undefined, b: string): boolean {
  const x = String(a || "").trim().toLowerCase();
  return ADDRESS_RE.test(b) && x === b.toLowerCase();
}

export function isV2UnlockContract(address: string | null | undefined): boolean {
  return sameAddress(address, V2_USDC_UNLOCK_CONTRACT);
}

export function isV2SubscriptionContract(address: string | null | undefined): boolean {
  return sameAddress(address, V2_SUBSCRIPTION_CONTRACT);
}

export const PAYWALL_UNLOCK_V2_ABI = [
  {
    name: "unlock",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "articleId", type: "bytes32" },
      { name: "maxPrice", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "registerFor",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "articleId", type: "bytes32" },
      { name: "publisher", type: "address" },
      { name: "priceUsdc", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "setPrice",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "articleId", type: "bytes32" },
      { name: "priceUsdc", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "setPriceWithSig",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "articleId", type: "bytes32" },
      { name: "priceUsdc", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "nonces",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "publisher", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "getArticle",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "articleId", type: "bytes32" }],
    outputs: [
      { name: "priceWei", type: "uint256" },
      { name: "publisher", type: "address" },
      { name: "active", type: "bool" },
    ],
  },
  {
    name: "hasUnlocked",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "reader", type: "address" },
      { name: "articleId", type: "bytes32" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

export const PAYWALL_SUBSCRIPTION_V2_ABI = [
  {
    name: "setPlan",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "priceUsdc", type: "uint256" }],
    outputs: [],
  },
  {
    name: "subscribe",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "writer", type: "address" },
      { name: "maxPrice", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "renew",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "writer", type: "address" },
      { name: "reader", type: "address" },
    ],
    outputs: [],
  },
  {
    name: "setMaxPrice",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "writer", type: "address" },
      { name: "maxPrice", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "cancel",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "writer", type: "address" }],
    outputs: [],
  },
  {
    name: "hasActiveSubscription",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "reader", type: "address" },
      { name: "writer", type: "address" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    name: "getPlan",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "writer", type: "address" }],
    outputs: [
      { name: "priceUsdc", type: "uint256" },
      { name: "offered", type: "bool" },
    ],
  },
] as const;

/** EIP-712 domain. Name and version must match the contract constructor. */
export function unlockV2Domain(contract: Address, chainId: number = MONAD_CHAIN_ID) {
  return {
    name: "Open Paywall Unlock",
    version: "1",
    chainId,
    verifyingContract: contract,
  } as const;
}

export const REGISTER_TYPES = {
  Register: [
    { name: "articleId", type: "bytes32" },
    { name: "publisher", type: "address" },
    { name: "priceUsdc", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export const SET_PRICE_TYPES = {
  SetPrice: [
    { name: "articleId", type: "bytes32" },
    { name: "priceUsdc", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/** Typed data a publisher signs so the relayer can register their article. */
export function registerTypedData(p: {
  contract: Address;
  articleId: `0x${string}`;
  publisher: Address;
  priceUsdc: bigint;
  nonce: bigint;
  deadline: bigint;
  chainId?: number;
}) {
  return {
    domain: unlockV2Domain(p.contract, p.chainId),
    types: REGISTER_TYPES,
    primaryType: "Register" as const,
    message: {
      articleId: p.articleId,
      publisher: p.publisher,
      priceUsdc: p.priceUsdc,
      nonce: p.nonce,
      deadline: p.deadline,
    },
  };
}

/** Typed data a publisher signs for a gasless price change. */
export function setPriceTypedData(p: {
  contract: Address;
  articleId: `0x${string}`;
  priceUsdc: bigint;
  nonce: bigint;
  deadline: bigint;
  chainId?: number;
}) {
  return {
    domain: unlockV2Domain(p.contract, p.chainId),
    types: SET_PRICE_TYPES,
    primaryType: "SetPrice" as const,
    message: {
      articleId: p.articleId,
      priceUsdc: p.priceUsdc,
      nonce: p.nonce,
      deadline: p.deadline,
    },
  };
}

/** Months of renewals one subscription approval covers. */
export const SUBSCRIPTION_APPROVAL_MONTHS = 12n;

/**
 * USDC approval for a v2 subscription: the reader's monthly cap times 12.
 * Bounded, and renewals can't charge above the cap anyway.
 */
export function subscriptionApprovalAmount(maxPriceUsdc: bigint): bigint {
  if (maxPriceUsdc <= 0n) throw new Error("Monthly price must be above zero.");
  return maxPriceUsdc * SUBSCRIPTION_APPROVAL_MONTHS;
}
