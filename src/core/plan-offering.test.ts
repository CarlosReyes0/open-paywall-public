import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPlanAuthMessage } from "./publish-auth.js";

test("the client plan message matches the server's for on and off", () => {
  const base = {
    publisher: "0x" + "a".repeat(40),
    monthlyPriceCents: 500,
    allowALaCarte: true,
    issuedAt: "2026-11-19T00:00:00.000Z",
  };
  const plain = [
    "Open Paywall plan v1",
    `publisher:${base.publisher}`,
    "monthlyPriceCents:500",
    "allowALaCarte:true",
    "issuedAt:2026-11-19T00:00:00.000Z",
  ].join("\n");
  assert.equal(buildPlanAuthMessage(base), plain);
  assert.equal(buildPlanAuthMessage({ ...base, offering: true }), plain);
  assert.equal(buildPlanAuthMessage({ ...base, offering: false }), `${plain}\noffering:false`);
});
