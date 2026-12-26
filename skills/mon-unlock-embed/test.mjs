/**
 * Offline checks, no network and no wallet:
 *   cd skills/mon-unlock-embed && npm install && npm test
 */
import assert from "node:assert/strict";
import { buildFinishRegistrationUrl, buildGenerateResult, generateEmbed } from "./embed.ts";

const sample = {
  title: 'Rain "walk"',
  articleId: "rain-walk-test",
  teaser: "walking home <b>in</b> the rain",
  body: "The streets were empty except for one guy with a massive umbrella.",
  author: "Sample Writer",
  price: "1",
  publisher: "0x1111111111111111111111111111111111111111",
};

const embed = generateEmbed(sample);
assert.match(embed, /article-id="rain-walk-test"/);
assert.match(embed, /title="Rain &quot;walk&quot;"/);
assert.ok(!embed.includes("<b>"), "teaser is escaped");
assert.ok(!embed.includes(sample.body), "paid text stays out of the embed");

const result = buildGenerateResult(sample);
assert.match(result.articleIdHash, /^0x[0-9a-f]{64}$/);
assert.equal(result.priceWei, "1000000000000000000");

const url = new URL(buildFinishRegistrationUrl(result.slug, sample.price, sample));
assert.equal(url.searchParams.get("slug"), sample.articleId);
assert.equal(url.searchParams.get("title"), sample.title);
assert.equal(url.searchParams.has("body"), false);

console.log("ok");
