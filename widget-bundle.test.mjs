/**
 * Builds the widget and checks that WalletConnect is not part of what loads
 * with the page. It is fetched only when a reader connects a wallet.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "widget-bundle-"));
after(() => fs.rmSync(OUT, { recursive: true, force: true }));

/** Files the browser fetches for `entry` before any code asks for more. */
function filesLoadedWithPage(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const source = fs.readFileSync(path.join(OUT, name), "utf8");
    for (const [, next] of source.matchAll(/(?:from|import)\s*"\.\/([^"]+)"/g)) queue.push(next);
  }
  return [...seen];
}

test("WalletConnect loads on demand, not with the page", () => {
  const built = spawnSync(
    process.execPath,
    [path.join(ROOT, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", OUT, "--logLevel", "error"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(built.status, 0, built.stderr);

  const isWalletConnect = (name) => /relay\.walletconnect/.test(fs.readFileSync(path.join(OUT, name), "utf8"));
  const loaded = filesLoadedWithPage("mon-unlock.js");
  assert.ok(loaded.length > 1, "the widget's own chunks were found");
  assert.deepEqual(loaded.filter(isWalletConnect), []);

  const onDemand = fs.readdirSync(OUT).filter((name) => name.endsWith(".js") && !loaded.includes(name));
  assert.ok(onDemand.some(isWalletConnect), "WalletConnect is still built as its own file");
});
