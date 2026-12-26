/**
 * Packs wordpress/open-paywall into dist/openpaywall-wordpress.zip, the file
 * writers upload under Plugins > Add New > Upload Plugin. Served at
 * https://openpaywall.app/dist/openpaywall-wordpress.zip.
 *
 * Plain zip (deflate), fixed timestamps so the same files give the same zip.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PLUGIN_DIR = path.join(ROOT, "wordpress", "open-paywall");
export const PLUGIN_ZIP = path.join(ROOT, "dist", "openpaywall-wordpress.zip");
/** Folder name inside the zip; WordPress installs the plugin under it. */
export const PLUGIN_SLUG = "open-paywall";

// 2026-01-01 00:00 in DOS time.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** Plugin files, sorted, as [zip path, absolute path]. Skips hidden files. */
export function pluginFiles(dir = PLUGIN_DIR, prefix = PLUGIN_SLUG) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const abs = path.join(dir, name);
    const rel = `${prefix}/${name}`;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) out.push(...pluginFiles(abs, rel));
    else if (stat.isFile()) out.push([rel, abs]);
  }
  return out;
}

/** Zip bytes for [name, Buffer] entries. */
export function zipEntries(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = zlib.crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made by Unix, zip 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

export function buildPluginZip({ dir = PLUGIN_DIR, out = PLUGIN_ZIP } = {}) {
  const entries = pluginFiles(dir).map(([name, abs]) => [name, fs.readFileSync(abs)]);
  const zip = zipEntries(entries);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, zip);
  return { out, files: entries.map(([name]) => name), bytes: zip.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, files, bytes } = buildPluginZip();
  console.log(`[wordpress] ${path.relative(ROOT, out)}: ${files.length} files, ${bytes} bytes`);
}
