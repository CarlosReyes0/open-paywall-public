/** Shown when a transaction is mined but reverted. */
export const TX_REVERTED_MESSAGE = "The transaction failed on-chain. Only gas was used. Try again.";

/** Shown when a writer's own registration transaction reverts. */
export const REGISTER_REVERTED_MESSAGE =
  "Registration failed on Monad. Only the network fee was used. Try again.";

/**
 * A mined transaction succeeded.
 * viem reports "success". A raw receipt reports 1, "0x1", or "0x01".
 */
export function receiptSucceeded(status: unknown): boolean {
  if (status === 1) return true;
  const text = String(status ?? "").trim().toLowerCase();
  return text === "0x1" || text === "0x01" || text === "success";
}

/**
 * x402 settle payload. A transaction hash beside success:false is not a payment.
 * `ok: true` counts only when success is not false.
 */
export function settlementSucceeded(
  body: { success?: unknown; ok?: unknown } | null | undefined
): boolean {
  if (!body || typeof body !== "object") return false;
  if (body.success === false) return false;
  return body.success === true || body.ok === true;
}

/**
 * x402 verify payload. Valid only when the facilitator says so and nothing in
 * the body says it is invalid (isValid:false, valid:false or success:false).
 */
export function verificationSucceeded(
  body: { isValid?: unknown; valid?: unknown; success?: unknown } | null | undefined
): boolean {
  if (!body || typeof body !== "object") return false;
  if (body.isValid === false || body.valid === false || body.success === false) return false;
  return body.isValid === true || body.valid === true || body.success === true;
}

/** Card Checkout is paid only when Stripe says payment_status is "paid". */
export function cardCheckoutPaid(paymentStatus: unknown): boolean {
  return paymentStatus === "paid";
}

/**
 * Value of one decoded ERC-20 Transfer from the reader to the writer.
 * Any other pair, a missing reader or writer, or a value that is not a
 * positive amount, is 0.
 */
export function readerToWriterTransfer(input: {
  from?: unknown;
  to?: unknown;
  value?: unknown;
  reader?: unknown;
  writer?: unknown;
}): bigint {
  const from = String(input.from ?? "").trim().toLowerCase();
  const to = String(input.to ?? "").trim().toLowerCase();
  const reader = String(input.reader ?? "").trim().toLowerCase();
  const writer = String(input.writer ?? "").trim().toLowerCase();
  if (!from || !reader || from !== reader || !to || !writer || to !== writer) return 0n;
  try {
    const value = typeof input.value === "bigint" ? input.value : BigInt(String(input.value ?? "").trim());
    return value > 0n ? value : 0n;
  } catch {
    return 0n;
  }
}

/**
 * Wait for a transaction and require that it succeeded. A mined but reverted
 * transaction has a receipt too, so the receipt alone is not proof of success.
 */
export async function waitForSuccess<T extends { status: string }>(
  client: { waitForTransactionReceipt(args: { hash: `0x${string}` }): Promise<T> },
  hash: `0x${string}`,
  message: string = TX_REVERTED_MESSAGE
): Promise<T> {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (!receiptSucceeded(receipt?.status)) throw new Error(message);
  return receipt;
}

/**
 * Amount a signed USDC article payment moved to the writer: the transaction
 * succeeded, the token marked this reader's article nonce as used, and this
 * is the total the token moved from the reader to the writer. 0 otherwise.
 * Logs from any other contract are ignored.
 */
export function signedTransferAmount(input: {
  status: unknown;
  token: string;
  reader: string;
  writer: string;
  nonce: string;
  transfers: { address?: unknown; from?: unknown; to?: unknown; value?: unknown }[];
  authorizations: { address?: unknown; authorizer?: unknown; nonce?: unknown }[];
}): bigint {
  if (!receiptSucceeded(input.status)) return 0n;
  const token = String(input.token ?? "").trim().toLowerCase();
  const reader = String(input.reader ?? "").trim().toLowerCase();
  const nonce = String(input.nonce ?? "").trim().toLowerCase();
  if (!token || !reader || !nonce) return 0n;
  const fromToken = (log: { address?: unknown }) =>
    String(log.address ?? "").trim().toLowerCase() === token;
  const nonceUsed = input.authorizations.some(
    (log) =>
      fromToken(log) &&
      String(log.authorizer ?? "").trim().toLowerCase() === reader &&
      String(log.nonce ?? "").trim().toLowerCase() === nonce
  );
  if (!nonceUsed) return 0n;
  let paid = 0n;
  for (const log of input.transfers) {
    if (!fromToken(log)) continue;
    paid += readerToWriterTransfer({ ...log, reader, writer: input.writer });
  }
  return paid;
}

/** A signed USDC article payment moved at least `price` to the writer. */
export function signedTransferPaid(
  input: Parameters<typeof signedTransferAmount>[0] & { price: bigint }
): boolean {
  if (input.price <= 0n) return false;
  return signedTransferAmount(input) >= input.price;
}
