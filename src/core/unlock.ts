import {
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  http,
  keccak256,
  toBytes,
  type Address,
  type Hash,
} from "viem";
import { monadMainnet } from "./chains.js";
import { getCheckoutBaseUrl } from "./checkout-protocol.js";
import {
  assertEmbedAuthorized,
  EmbedSignatureError,
  fetchExpectedPublisher,
  UNKNOWN_CONTRACT_MESSAGE,
} from "./embed-signature.js";

/** Payments go only to Open Paywall's unlock contracts, never an address from the embed alone. */
export function isKnownUnlockContract(address: string): boolean {
  return isAllowedUnlockContract(address, [MAINNET_USDC_UNLOCK_CONTRACT]);
}

/**
 * Unlock call for a USDC contract. v2 takes the most the reader agreed to pay
 * (the price they were shown), so a price raised in between reverts.
 */
export function usdcUnlockCall(contract: string, articleId: `0x${string}`, priceUsdc: bigint) {
  if (isV2UnlockContract(contract)) {
    return {
      abi: PAYWALL_UNLOCK_V2_ABI,
      functionName: "unlock" as const,
      args: [articleId, priceUsdc] as const,
    };
  }
  return {
    abi: [
      {
        name: "unlock",
        type: "function",
        stateMutability: "nonpayable",
        inputs: [{ name: "articleId", type: "bytes32" }],
        outputs: [],
      },
    ] as const,
    functionName: "unlock" as const,
    args: [articleId] as const,
  };
}

function assertKnownUnlockContract(address: string) {
  if (!isKnownUnlockContract(address)) throw new EmbedSignatureError(UNKNOWN_CONTRACT_MESSAGE);
}
import { isAllowedUnlockContract, readContractsForPrimary } from "./publish-auth.js";
import { MAINNET_USDC_UNLOCK_CONTRACT } from "./payment-asset.js";
import { APPROVAL_FAILED_MESSAGE, approvalAmountNeeded } from "./usdc-approval.js";
import { MONAD_USDC } from "./swap-usdc-to-mon.js";
import type { Eip1193Provider } from "./wallet.js";
import type { UnlockRecord } from "./types.js";
import { receiptSucceeded, waitForSuccess } from "./tx-receipt.js";
import { isV2UnlockContract, PAYWALL_UNLOCK_V2_ABI } from "./contracts-v2.js";

function toArticleId(articleId: string): `0x${string}` {
  return keccak256(toBytes(articleId));
}

const HAS_UNLOCKED_ABI = [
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

async function readHasUnlocked(
  read: (contract: Address) => Promise<boolean>,
  contracts: readonly string[]
): Promise<boolean> {
  for (const contract of contracts) {
    try {
      if (await read(contract as Address)) return true;
    } catch {
      /* try the legacy twin before treating the reader as locked */
    }
  }
  return false;
}

/** Public-RPC hasUnlocked check (no wallet provider required). */
export async function checkOnchainAccessViaRpc(params: {
  contractAddress: Address;
  articleId: string;
  wallet: string;
}): Promise<boolean> {
  if (!params.wallet) return false;
  const publicClient = createPublicClient({
    chain: monadMainnet,
    transport: http(monadMainnet.rpcUrls.default.http[0]),
  });
  const articleId = toArticleId(params.articleId);
  return readHasUnlocked(
    (contract) =>
      publicClient.readContract({
        address: contract,
        abi: HAS_UNLOCKED_ABI,
        functionName: "hasUnlocked",
        args: [params.wallet as Address, articleId],
      }) as Promise<boolean>,
    readContractsForPrimary(params.contractAddress)
  );
}

const STORAGE_KEY = "mon-unlock-widget";

export class UnlockStore {
  private cache: UnlockRecord[] = [];

  load(): UnlockRecord[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      this.cache = raw ? (JSON.parse(raw) as UnlockRecord[]) : [];
    } catch {
      this.cache = [];
    }
    return this.cache;
  }

  isUnlocked(articleId: string, wallet: string): boolean {
    this.load();
    const w = wallet.toLowerCase();
    return this.cache.some(
      (u) => u.articleId === articleId && u.wallet.toLowerCase() === w
    );
  }

  record(record: UnlockRecord): void {
    this.load();
    if (
      this.cache.some(
        (u) =>
          u.articleId === record.articleId &&
          u.wallet.toLowerCase() === record.wallet.toLowerCase()
      )
    ) {
      return;
    }
    this.cache.push(record);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.cache));
  }
}

/** MVP: simulated MON payment (no onchain tx yet) */
export class UnlockService {
  private store = new UnlockStore();

  hasAccess(articleId: string, wallet: string | null): boolean {
    if (!wallet) return false;
    return this.store.isUnlocked(articleId, wallet);
  }

  async unlock(articleId: string, wallet: string): Promise<UnlockRecord> {
    await new Promise((r) => setTimeout(r, 600));

    const record: UnlockRecord = {
      articleId,
      wallet,
      unlockedAt: Date.now(),
      mode: "demo",
    };

    this.store.record(record);
    return record;
  }
}

/** Phase 1.2: real MON payment on Monad mainnet via viem */
export class OnchainUnlockService {
  private store = new UnlockStore();
  private contractAddress: Address;
  private chain = monadMainnet;
  private provider: Eip1193Provider | null = null;

  constructor(contractAddress: Address) {
    this.contractAddress = contractAddress;
  }

  setProvider(provider: Eip1193Provider | null) {
    this.provider = provider;
  }

  private getEthProvider(): Eip1193Provider | null {
    return this.provider ?? (globalThis as { ethereum?: Eip1193Provider }).ethereum ?? null;
  }

  hasAccess(articleId: string, wallet: string | null): boolean {
    if (!wallet) return false;
    return this.store.isUnlocked(articleId, wallet);
  }

  /** Phase 1.3: query on-chain truth (source of authority) */
  async checkOnchainAccess(articleId: string, wallet: string | null): Promise<boolean> {
    if (!wallet) return false;

    // Read Monad directly. A wallet's own RPC follows whatever network the
    // wallet is set to (MetaMask is often on Ethereum), and there the Monad
    // contract doesn't exist, so a bought article would read as locked.
    let unlocked = false;
    try {
      unlocked = await checkOnchainAccessViaRpc({
        contractAddress: this.contractAddress,
        articleId,
        wallet,
      });
    } catch {
      unlocked = false;
    }
    const eth = this.getEthProvider();
    if (!unlocked && eth) {
      // Public RPC down or behind: ask the wallet too, but only when it is on Monad.
      try {
        const chainId = (await eth.request({ method: "eth_chainId" })) as string;
        if (Number.parseInt(String(chainId), 16) === this.chain.id) {
          const id = toArticleId(articleId);
          const publicClient = createPublicClient({ chain: this.chain, transport: custom(eth) });
          unlocked = await readHasUnlocked(
            (contract) =>
              publicClient.readContract({
                address: contract,
                abi: HAS_UNLOCKED_ABI,
                functionName: "hasUnlocked",
                args: [wallet as Address, id],
              }) as Promise<boolean>,
            readContractsForPrimary(this.contractAddress)
          );
        }
      } catch {
        /* keep the RPC answer */
      }
    }

    // If on-chain says true, persist to local cache so future loads are instant
    if (unlocked) {
      this.store.record({
        articleId,
        wallet,
        unlockedAt: Date.now(),
        mode: "onchain",
      });
    }

    return unlocked;
  }

  async unlock(
    articleId: string,
    wallet: string,
    priceMon: bigint,
    embedSig?: string
  ): Promise<UnlockRecord> {
    assertKnownUnlockContract(this.contractAddress);
    const eth = this.getEthProvider();
    if (!eth) throw new Error("No wallet connected. Connect your wallet and try again.");

    const publicClient = createPublicClient({ chain: this.chain, transport: custom(eth) });
    const walletClient = createWalletClient({ chain: this.chain, transport: custom(eth) });

    const account = wallet as Address;
    const articleIdBytes = toArticleId(articleId);

    try {
      await assertEmbedAuthorized({
        embedSig,
        articleId,
        priceWei: priceMon,
        contractAddress: this.contractAddress,
        publicClient,
        expectedPublisher: embedSig?.trim()
          ? null
          : await fetchExpectedPublisher(articleId, getCheckoutBaseUrl()),
      });
    } catch (e) {
      if (e instanceof EmbedSignatureError) throw e;
      throw e;
    }

    // Send the unlock transaction (payable).
    // Explicit gas limit avoids "exceeds transaction gas limit" errors on Monad
    // when the contract does an internal .call to forward payment (hard for RPCs to estimate).
    const txHash = (await walletClient.writeContract({
      account,
      address: this.contractAddress,
      abi: [
        {
          name: "unlock",
          type: "function",
          stateMutability: "payable",
          inputs: [{ name: "articleId", type: "bytes32" }],
          outputs: [],
        },
      ],
      functionName: "unlock",
      args: [articleIdBytes],
      value: priceMon,
      gas: 200000n,
    })) as Hash;

    // Wait for confirmation
    await waitForSuccess(publicClient, txHash);

    const record: UnlockRecord = {
      articleId,
      wallet,
      unlockedAt: Date.now(),
      mode: "onchain",
      txHash,
    };

    this.store.record(record);
    return record;
  }

  /** Register an article as the connected publisher (Phase 2 writer dashboard) */
  async registerArticle(articleId: string, wallet: string, priceMon: bigint): Promise<Hash> {
    const eth = this.getEthProvider();
    if (!eth) throw new Error("No wallet connected. Connect your wallet and try again.");

    const walletClient = createWalletClient({ chain: this.chain, transport: custom(eth) });

    const account = wallet as Address;
    const articleIdBytes = toArticleId(articleId);

    const txHash = (await walletClient.writeContract({
      account,
      address: this.contractAddress,
      abi: [
        {
          name: "registerArticle",
          type: "function",
          stateMutability: "nonpayable",
          inputs: [
            { name: "articleId", type: "bytes32" },
            { name: "priceWei", type: "uint256" },
          ],
          outputs: [],
        },
      ],
      functionName: "registerArticle",
      args: [articleIdBytes, priceMon],
    })) as Hash;

    return txHash;
  }

  /**
   * Pay USDC on ArticleUnlockUsdc — publisher receives USDC (no swap to MON).
   * Reader must hold USDC + a tiny MON balance for gas.
   */
  async unlockWithUsdc(
    articleId: string,
    wallet: string,
    priceUsdc: bigint,
    embedSig?: string
  ): Promise<UnlockRecord> {
    assertKnownUnlockContract(this.contractAddress);
    const eth = this.getEthProvider();
    if (!eth) throw new Error("No wallet connected. Connect your wallet and try again.");

    const publicClient = createPublicClient({ chain: this.chain, transport: custom(eth) });
    const walletClient = createWalletClient({ chain: this.chain, transport: custom(eth) });

    const account = wallet as Address;
    const articleIdBytes = toArticleId(articleId);

    try {
      await assertEmbedAuthorized({
        embedSig,
        articleId,
        priceWei: priceUsdc,
        contractAddress: this.contractAddress,
        publicClient,
        expectedPublisher: embedSig?.trim()
          ? null
          : await fetchExpectedPublisher(articleId, getCheckoutBaseUrl()),
      });
    } catch (e) {
      if (e instanceof EmbedSignatureError) throw e;
      throw e;
    }

    const allowance = (await publicClient.readContract({
      address: MONAD_USDC,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, this.contractAddress],
    })) as bigint;

    // Exact amount only: the approval is the reader's maximum price.
    const approveAmount = approvalAmountNeeded(allowance, priceUsdc);
    if (approveAmount != null) {
      const approveHash = (await walletClient.writeContract({
        account,
        address: MONAD_USDC,
        abi: erc20Abi,
        functionName: "approve",
        args: [this.contractAddress, approveAmount],
        gas: 100000n,
      })) as Hash;
      const approved = await publicClient.waitForTransactionReceipt({ hash: approveHash });
      if (!receiptSucceeded(approved.status)) throw new Error(APPROVAL_FAILED_MESSAGE);
    }

    const call = usdcUnlockCall(this.contractAddress, articleIdBytes, priceUsdc);
    const txHash = (await walletClient.writeContract({
      account,
      address: this.contractAddress,
      ...(call as { abi: typeof PAYWALL_UNLOCK_V2_ABI; functionName: "unlock"; args: readonly [`0x${string}`, bigint] }),
      gas: 250000n,
    })) as Hash;

    await waitForSuccess(publicClient, txHash);

    const record: UnlockRecord = {
      articleId,
      wallet,
      unlockedAt: Date.now(),
      mode: "onchain",
      txHash,
    };

    this.store.record(record);
    return record;
  }
}
