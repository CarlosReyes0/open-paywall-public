import {
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  http,
  type Address,
  type Hash,
} from "viem";
import { monadMainnet } from "./chains.js";
import { MONAD_USDC } from "./swap-usdc-to-mon.js";
import type { Eip1193Provider } from "./wallet.js";
import { waitForSuccess } from "./tx-receipt.js";
import {
  isV2SubscriptionContract,
  PAYWALL_SUBSCRIPTION_V2_ABI,
  subscriptionApprovalAmount,
} from "./contracts-v2.js";

export const WRITER_SUBSCRIPTION_ABI = [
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
    inputs: [{ name: "writer", type: "address" }],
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
] as const;

function asContractAddress(value: unknown): Address | "" {
  const addr = typeof value === "string" ? value.trim() : "";
  return /^0x[a-fA-F0-9]{40}$/.test(addr) ? (addr as Address) : "";
}

/**
 * The subscription contract for USDC subscribe. The server's plan API
 * (`subscriptionContract`) wins; the build-time VITE_SUBSCRIPTION_CONTRACT is
 * the fallback. "" means no contract: pay the writer directly.
 */
export function resolveSubscriptionContract(fromPlanApi?: unknown, fromEnv?: unknown): Address | "" {
  const env =
    fromEnv !== undefined
      ? fromEnv
      : typeof import.meta !== "undefined"
        ? (import.meta.env?.VITE_SUBSCRIPTION_CONTRACT as string | undefined)
        : undefined;
  return asContractAddress(fromPlanApi) || asContractAddress(env);
}

/**
 * True when the v2 contract can take this subscription: the writer's plan is
 * set there at the price the reader sees. Otherwise subscribe() would revert
 * and still cost gas, so the caller pays the first month directly instead.
 */
export function v2PlanUsable(plan: { priceUsdc: bigint; offered: boolean } | null, priceUsdc: bigint): boolean {
  return Boolean(plan && plan.offered && priceUsdc > 0n && plan.priceUsdc === priceUsdc);
}

/**
 * Pick the subscription contract for this writer, or "" to pay directly.
 * v1 addresses are returned as before. A v2 address is used only when the
 * writer's on-chain plan matches; a failed read also means pay directly.
 */
export async function subscriptionContractFor(params: {
  contract: Address | "";
  writer: Address;
  priceUsdc: bigint;
  readPlan?: (contract: Address, writer: Address) => Promise<{ priceUsdc: bigint; offered: boolean }>;
}): Promise<Address | ""> {
  const { contract } = params;
  if (!contract) return "";
  if (!isV2SubscriptionContract(contract)) return contract;
  const readPlan =
    params.readPlan ??
    (async (c: Address, w: Address) => {
      const client = createPublicClient({ chain: monadMainnet, transport: http(monadMainnet.rpcUrls.default.http[0]) });
      const [priceUsdc, offered] = (await client.readContract({
        address: c,
        abi: PAYWALL_SUBSCRIPTION_V2_ABI,
        functionName: "getPlan",
        args: [w],
      })) as readonly [bigint, boolean];
      return { priceUsdc, offered };
    });
  try {
    return v2PlanUsable(await readPlan(contract, params.writer), params.priceUsdc) ? contract : "";
  } catch {
    return "";
  }
}

/**
 * Approve USDC and subscribe on-chain. First month is pulled to the writer.
 */
export async function subscribeOnchain(params: {
  provider: Eip1193Provider;
  contract: Address;
  reader: Address;
  writer: Address;
  priceUsdc: bigint;
}): Promise<Hash> {
  const publicClient = createPublicClient({ chain: monadMainnet, transport: custom(params.provider) });
  const walletClient = createWalletClient({ chain: monadMainnet, transport: custom(params.provider) });

  const allowance = (await publicClient.readContract({
    address: MONAD_USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [params.reader, params.contract],
  })) as bigint;

  // Never an open-ended approval: both contracts get 12 months at the price the
  // reader saw. v2 also stores that price as the reader's monthly cap.
  const v2 = isV2SubscriptionContract(params.contract);
  const approveTo = subscriptionApprovalAmount(params.priceUsdc);
  if (allowance < (v2 ? approveTo : params.priceUsdc)) {
    const approveHash = (await walletClient.writeContract({
      account: params.reader,
      address: MONAD_USDC,
      abi: erc20Abi,
      functionName: "approve",
      args: [params.contract, approveTo],
      gas: 100000n,
    })) as Hash;
    await waitForSuccess(publicClient, approveHash);
  }

  const txHash = v2
    ? ((await walletClient.writeContract({
        account: params.reader,
        address: params.contract,
        abi: PAYWALL_SUBSCRIPTION_V2_ABI,
        functionName: "subscribe",
        args: [params.writer, params.priceUsdc],
        gas: 250000n,
      })) as Hash)
    : ((await walletClient.writeContract({
        account: params.reader,
        address: params.contract,
        abi: WRITER_SUBSCRIPTION_ABI,
        functionName: "subscribe",
        args: [params.writer],
        gas: 250000n,
      })) as Hash);
  await waitForSuccess(publicClient, txHash);
  return txHash;
}

/** First-month fallback when the subscription contract is not deployed: send USDC to the writer. */
export async function transferUsdcToWriter(params: {
  provider: Eip1193Provider;
  reader: Address;
  writer: Address;
  priceUsdc: bigint;
}): Promise<Hash> {
  const publicClient = createPublicClient({
    chain: monadMainnet,
    transport: custom(params.provider),
  });
  const walletClient = createWalletClient({ chain: monadMainnet, transport: custom(params.provider) });
  const txHash = (await walletClient.writeContract({
    account: params.reader,
    address: MONAD_USDC,
    abi: erc20Abi,
    functionName: "transfer",
    args: [params.writer, params.priceUsdc],
    gas: 100000n,
  })) as Hash;
  await waitForSuccess(publicClient, txHash);
  return txHash;
}

export async function cancelOnchain(params: {
  provider: Eip1193Provider;
  contract: Address;
  reader: Address;
  writer: Address;
}): Promise<Hash> {
  const publicClient = createPublicClient({ chain: monadMainnet, transport: custom(params.provider) });
  const walletClient = createWalletClient({ chain: monadMainnet, transport: custom(params.provider) });
  const txHash = (await walletClient.writeContract({
    account: params.reader,
    address: params.contract,
    abi: WRITER_SUBSCRIPTION_ABI,
    functionName: "cancel",
    args: [params.writer],
    gas: 120000n,
  })) as Hash;
  await waitForSuccess(publicClient, txHash);
  return txHash;
}

export async function setPlanOnchain(params: {
  provider: Eip1193Provider;
  contract: Address;
  writer: Address;
  priceUsdc: bigint;
}): Promise<Hash> {
  const publicClient = createPublicClient({
    chain: monadMainnet,
    transport: http(monadMainnet.rpcUrls.default.http[0]),
  });
  const walletClient = createWalletClient({ chain: monadMainnet, transport: custom(params.provider) });
  const txHash = (await walletClient.writeContract({
    account: params.writer,
    address: params.contract,
    abi: WRITER_SUBSCRIPTION_ABI,
    functionName: "setPlan",
    args: [params.priceUsdc],
    gas: 120000n,
  })) as Hash;
  await waitForSuccess(publicClient, txHash);
  return txHash;
}
