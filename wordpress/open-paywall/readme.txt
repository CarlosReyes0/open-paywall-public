=== Open Paywall ===
Contributors: openpaywall
Tags: paywall, pay per article, monetization, apple pay, usdc
Requires at least: 6.3
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.0.0
License: MIT
License URI: https://opensource.org/licenses/MIT

Sell single articles on your WordPress site. Readers pay once per article by card, Apple Pay, or USDC. No subscription needed.

== Description ==

Open Paywall lets readers buy one article at a time. This plugin puts your Open Paywall articles on your own WordPress site:

* **Verify your site in one paste.** Paste the site tag from Open Paywall into Settings > Open Paywall. No header plugin needed.
* **Open Paywall block.** Add the block to a post and paste your article's link. It shows the free preview and the paywall. Readers who pay read the rest right there.
* **Shortcode** for the classic editor: `[openpaywall article="https://openpaywall.app/articles/your-article"]`

Prices and titles come from Open Paywall, so a price change there shows here within a few minutes.

== Installation ==

1. In WordPress, go to Plugins > Add New > Upload Plugin and upload `openpaywall-wordpress.zip`. Activate it.
2. Settings > Open Paywall: follow step 1 to verify your site.
3. Publish your article on Open Paywall, copy its link (Account > Manage > Copy link), and paste it into an Open Paywall block in your post.

Free WordPress.com sites can't install plugins. Use a self-hosted site or a WordPress.com plan with plugins.

== Frequently Asked Questions ==

= Do I need an Open Paywall account? =

Yes. You publish each article and set its price on https://openpaywall.app. This plugin shows it on your site.

= How do readers pay? =

By card or Apple Pay (articles of $1 or more), or with USDC. They pay once for the article. No subscription.

= Where does the paid part of the article live? =

On Open Paywall. Your WordPress post holds only the free preview, so the paid text never sits in your page.

= Where do I get help? =

Ask in this plugin's support forum on WordPress.org. The plugin's code ships unminified, so you can read every file in the plugin folder.

= Why can't readers pay yet? =

Your site has to be verified first. Paste the site tag in Settings > Open Paywall, then tap Check under Account > Your sites on Open Paywall.

== Screenshots ==

1. The paywall in a post, on a phone.
2. Settings > Open Paywall: verify your site in one paste.
3. The Open Paywall block: paste your article's link.
4. The block shows the article and price while you edit.

== External services ==

This plugin is the WordPress side of Open Paywall (https://openpaywall.app), a service for selling single articles. It needs an Open Paywall account, and it contacts Open Paywall only for posts where you added the Open Paywall block or shortcode:

* **Article details:** when such a post is shown or edited, your site asks `https://openpaywall.app/api/embed/<article>` for the article's title, price, and free preview. It sends only the article's name from its link. Answers are cached for five minutes. No reader or site data is sent.
* **Paywall script:** on those posts, the reader's browser loads the paywall script and stylesheet from openpaywall.app. When a reader taps to pay, checkout runs on Open Paywall. Card and Apple Pay payments are processed by Stripe (https://stripe.com/legal/ssa, https://stripe.com/privacy). USDC payments are transfers on a public blockchain.
* **Site check:** the site tag you paste in Settings > Open Paywall is printed on your pages so Open Paywall can confirm you own the site. Open Paywall reads your home page to find it.

Terms of use: https://openpaywall.app/terms
Privacy policy: https://openpaywall.app/privacy

== Changelog ==

= 1.0.0 =
* First release: site tag, Open Paywall block, and shortcode.
