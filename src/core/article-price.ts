/**
 * Per-article USD price for Write, publish, and listing edits.
 * Any price from $0.01 to $1,000.00. Crypto (USDC or MON on Monad) works at any
 * price. Card checkout is offered only from CARD_MIN_PRICE_CENTS, so a card
 * reader always pays the listed price.
 * The card figure estimates 2.9% + $0.30 and the platform fee so a writer can
 * pick a price. The payout deducts Stripe's real fee, not this estimate.
 */

export const MIN_ARTICLE_PRICE_CENTS = 1;
/** Card checkout is offered from $1. Below that, readers pay with crypto. */
export const CARD_MIN_PRICE_CENTS = 100;
/** Platform fee on card sales: 10%, at least $0.10. USDC sales have none. */
export const PLATFORM_FEE_BPS = 1000;
export const PLATFORM_FEE_MIN_CENTS = 10;
export const MAX_ARTICLE_PRICE_CENTS = 100_000;
/** USDC base units in one cent (6 decimals). $0.01 → 10_000. */
export const USDC_ATOMIC_PER_CENT = 10_000n;
/** $1,000.00 in USDC base units. $1,000.00 itself is allowed. */
export const MAX_USDC_ATOMIC = BigInt(MAX_ARTICLE_PRICE_CENTS) * USDC_ATOMIC_PER_CENT;
export const PRICE_ABOVE_MAXIMUM_MESSAGE = "Maximum is $1,000.00.";

/** "$1" when the card minimum is a whole dollar, otherwise "$1.50". */
export function cardMinimumLabel(): string {
  const cents = CARD_MIN_PRICE_CENTS;
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  if (frac === 0) return `$${whole}`;
  return `$${whole}.${String(frac).padStart(2, "0")}`;
}

export const CARD_MINIMUM_MESSAGE = `Card checkout starts at ${cardMinimumLabel()}. Pay with crypto instead.`;
export const CARD_CHECKOUT_FROM_COPY = `Card checkout is available on articles from ${cardMinimumLabel()}. Pay with crypto below.`;
export const DEFAULT_ARTICLE_PRICE_CENTS = 100;
/** Soft confirm when a typed price is above this. $25.00 itself does not confirm. */
export const HIGH_PRICE_CONFIRM_CENTS = 2500;
export const ARTICLE_PRICE_PRESETS_CENTS = [50, 100, 200, 500] as const;
export const LAST_PUBLISHED_PRICE_KEY = "openpaywall-last-article-price-cents";

const PRESET_LABELS: Record<(typeof ARTICLE_PRICE_PRESETS_CENTS)[number], string> = {
  50: "$0.50",
  100: "$1",
  200: "$2",
  500: "$5",
};

export function presetLabel(cents: number): string {
  return PRESET_LABELS[cents as (typeof ARTICLE_PRICE_PRESETS_CENTS)[number]] || formatUsdFromCents(cents);
}

export function formatUsdFromCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}$${whole}.${frac}`;
}

/** Whole dollars or up to two decimal places. "$1.50" and "0.5" are fine. */
export function parseUsdToCents(raw: string): number | null {
  const trimmed = String(raw ?? "")
    .trim()
    .replace(/^\$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

/** Stored price_cents inside the article range, or null. */
export function storedPriceCents(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(n) || n < MIN_ARTICLE_PRICE_CENTS || n > MAX_ARTICLE_PRICE_CENTS) return null;
  return n;
}

/**
 * True when a USD string is above $1,000.00.
 * Extra digits past cents count as over the cap ($1,000.001 is over).
 */
export function usdPriceAboveCap(raw: unknown): boolean {
  const cents = parseUsdToCents(String(raw ?? ""));
  if (cents != null) return cents > MAX_ARTICLE_PRICE_CENTS;
  const trimmed = String(raw ?? "")
    .trim()
    .replace(/^\$/, "");
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return false;
  const [whole, frac = ""] = trimmed.split(".");
  const head = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  const extra = frac.length > 2 && /[1-9]/.test(frac.slice(2));
  const loose = head + (extra ? 1 : 0);
  return Number.isSafeInteger(loose) && loose > MAX_ARTICLE_PRICE_CENTS;
}

export type ArticlePriceError = "invalid_price" | "price_below_minimum" | "price_above_maximum";

export function articlePriceErrorMessage(error: ArticlePriceError): string {
  if (error === "price_above_maximum") return PRICE_ABOVE_MAXIMUM_MESSAGE;
  if (error === "price_below_minimum") return "Minimum is $0.01.";
  return "Enter a USD amount.";
}

export function parseArticlePriceCents(
  value: unknown
): { ok: true; cents: number } | { ok: false; error: ArticlePriceError } {
  let cents: number;
  if (typeof value === "number") {
    cents = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    cents = Number(value.trim());
  } else {
    return { ok: false, error: "invalid_price" };
  }
  if (!Number.isSafeInteger(cents)) return { ok: false, error: "invalid_price" };
  if (cents < MIN_ARTICLE_PRICE_CENTS) return { ok: false, error: "price_below_minimum" };
  if (cents > MAX_ARTICLE_PRICE_CENTS) return { ok: false, error: "price_above_maximum" };
  return { ok: true, cents };
}

/** True when a USDC amount (6 decimals) is above $1,000.00. $1,000.00 itself is allowed. */
export function usdcAtomicAboveCap(value: unknown): boolean {
  try {
    const atomic = typeof value === "bigint" ? value : BigInt(String(value ?? "").trim());
    return atomic > MAX_USDC_ATOMIC;
  } catch {
    return false;
  }
}

/** USDC base units (6 decimals). $0.50 → 500_000n. */
export function usdcAtomicForCents(cents: number): bigint {
  return BigInt(cents) * USDC_ATOMIC_PER_CENT;
}

/** USDC base units as dollars with at least two decimals: 100_000 → "0.10". */
export function usdcAmountText(value: unknown): string {
  const atomic = typeof value === "bigint" ? value : BigInt(String(value ?? "").trim());
  const frac = (atomic % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${atomic / 1_000_000n}.${frac}`;
}

/** "0.1" → "0.10". Longer amounts and anything that isn't a plain number stay as written. */
export function usdAmountText(raw: string): string {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(raw.trim());
  return match ? `${match[1]}.${(match[2] || "").padEnd(2, "0")}` : raw;
}

/**
 * Whole cents for a USDC amount (6 decimals), rounded up so a reader never
 * sees less than the on-chain price. Null when it is not an article price.
 */
export function centsForUsdcAtomic(value: unknown): number | null {
  let atomic: bigint;
  try {
    atomic = typeof value === "bigint" ? value : BigInt(String(value ?? "").trim());
  } catch {
    return null;
  }
  if (atomic <= 0n || atomic > MAX_USDC_ATOMIC) return null;
  return Number((atomic + USDC_ATOMIC_PER_CENT - 1n) / USDC_ATOMIC_PER_CENT);
}

export function platformFeeCents(priceCents: number): number {
  return Math.max(PLATFORM_FEE_MIN_CENTS, Math.round((priceCents * PLATFORM_FEE_BPS) / 10_000));
}

export function cardAvailableFor(priceCents: number | null | undefined): boolean {
  return typeof priceCents === "number" && Number.isFinite(priceCents) && priceCents >= CARD_MIN_PRICE_CENTS;
}

/** Writer's estimated card net: price minus ~2.9% + $0.30 minus the platform fee. */
export function cardNetCents(priceCents: number): number {
  return Math.round(priceCents - priceCents * 0.029 - 30 - platformFeeCents(priceCents));
}

export function priceNetLine(priceCents: number): string {
  const usdc = `USDC: you get ${formatUsdFromCents(priceCents)}`;
  if (!cardAvailableFor(priceCents)) {
    return `${usdc} · Card checkout starts at ${cardMinimumLabel()}, so readers pay with crypto`;
  }
  return `${usdc} · Card: ~${formatUsdFromCents(cardNetCents(priceCents))} after Stripe's fee and the 10% platform fee`;
}

export function needsHighPriceConfirm(cents: number): boolean {
  return cents > HIGH_PRICE_CONFIRM_CENTS;
}

export function readLastPublishedPriceCents(storage: Pick<Storage, "getItem"> | null | undefined): number {
  try {
    const parsed = parseArticlePriceCents(storage?.getItem(LAST_PUBLISHED_PRICE_KEY) ?? "");
    if (parsed.ok) return parsed.cents;
  } catch {
    /* private mode */
  }
  return DEFAULT_ARTICLE_PRICE_CENTS;
}

export function writeLastPublishedPriceCents(
  storage: Pick<Storage, "setItem"> | null | undefined,
  cents: number
): void {
  const parsed = parseArticlePriceCents(cents);
  if (!parsed.ok) return;
  try {
    storage?.setItem(LAST_PUBLISHED_PRICE_KEY, String(parsed.cents));
  } catch {
    /* ignore quota / private mode */
  }
}
