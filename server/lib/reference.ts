/** Unique Paystack transaction references (allowed charset: alphanumerics, -, ., =). */
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export const PAYSTACK_REFERENCE_RE = /^[A-Za-z0-9\- .=]{1,64}$/;

function randomBase36(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** `AFR-<ORDERNUMBER>-<10 random base36>`, uppercased; e.g. AFR-AF-123456-K3P9X2M7QZ */
export function makeReference(orderNumber: string): string {
  const clean = orderNumber.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 32);
  return `AFR-${clean}-${randomBase36(10).toUpperCase()}`;
}
