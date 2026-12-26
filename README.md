# Open Paywall

Sell single articles from your own site. Readers pay once per article, by card, Apple Pay or USDC. No subscription needed.

This repo holds the parts of [openpaywall.app](https://openpaywall.app) that run outside its server.

| Folder | What it is |
|--------|------------|
| [`wordpress/open-paywall`](./wordpress/open-paywall) | WordPress plugin: a block and a shortcode |
| [`src`](./src) | The widget: the `<open-paywall>` tag writers paste into a page |
| [`contracts`](./contracts) | Smart contracts for USDC and MON payments |
| [`skills/mon-unlock-embed`](./skills/mon-unlock-embed) | OpenClaw plugin: publish an article from chat |

The server, database and checkout page are not here. The widget and both plugins talk to openpaywall.app, so you need an account there to sell articles. Some code comments mention server files that aren't in this repo.

You'll see the older name `mon-unlock` in places. It still works, so existing pages don't break.

## Build and test

Needs Node 22.18 or newer.

```bash
npm install
npm run build   # widget and WordPress zip, in dist/
npm test
php wordpress/tests/embed-test.php
```

Contracts: see [contracts/README.md](./contracts/README.md). Agent plugin: see [its README](./skills/mon-unlock-embed/README.md).

## Keys in this repo

The Supabase key and WalletConnect project ID in the code are public ones that every visitor's browser already receives. The private keys in tests are the well-known Foundry test keys. Never send money to them.

## License

[MIT](./LICENSE)
