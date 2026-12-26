# Open Paywall contracts

Solidity contracts for paying for one article (or a subscription) on Monad. Tested with [Foundry](https://book.getfoundry.sh/getting-started/installation).

| Contract | What it does |
|----------|--------------|
| `src/v2/PaywallUnlock.sol` | Pay for one article in USDC. Used for new articles. |
| `src/v2/PaywallSubscription.sol` | Monthly subscriptions in USDC. |
| `src/ArticleUnlock.sol` | Pay for one article in MON. |
| `src/ArticleUnlockUsdc.sol` | First USDC version, kept for older articles. |
| `src/WriterSubscription.sol` | First subscription version. |
| `src/ArticleNFT.sol` | Optional article editions and reader receipts. They don't control access. |

Addresses for the first-version contracts and the NFT contract are in `deployments/`. All contract addresses the widget uses, v2 included, are in `../src/core/publish-auth.ts`.

An article's ID is `keccak256(bytes(slug))`. IDs are global: the first wallet to register one owns it. The reader's payment goes to the writer.

These contracts have unit, fuzz and invariant tests. Review them yourself before you deploy a copy that handles real money.

## Test

```bash
cd contracts
git clone --depth 1 --branch v1.16.2 https://github.com/foundry-rs/forge-std lib/forge-std
forge test
```

## Deploy your own

Scripts are in `script/`. Each one lists the settings it reads at the top. Keep keys in your environment or a Foundry keystore, never in a file you commit.
