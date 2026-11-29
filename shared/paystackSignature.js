/**
 * Paystack webhook signature verification (runtime-neutral WebCrypto).
 *
 * Current scheme (`Paystack-Signature` header):
 *   t=<unix seconds>,v1=<key id>:<128-char lowercase hex>
 *   HMAC-SHA512 over `${t}.${rawBody}`, keyed with the whole whsec_ secret.
 *   Reject when |now - t| > 300s. Check every v1 (rotation).
 *
 * Legacy scheme (`x-paystack-signature`) is only accepted when the new header
 * is absent; it is HMAC-SHA512 over the raw body keyed with the secret key.
 *
 * Pure module so it can be unit-tested in Node and imported by Workers.
 */

const TOLERANCE_SECONDS = 300;
const HEX_128 = /^[0-9a-f]{128}$/;

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array();
}

async function hmacHex(key, parts) {
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(key),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const chunks = parts.map(toBytes);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const payload = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    payload.set(chunk, offset);
    offset += chunk.length;
  }
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, payload);
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Constant-time comparison of two equal-length hex strings. */
function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * @param {Uint8Array|string|ArrayBuffer} rawBody exact bytes before JSON parsing
 * @param {string} header value of the `Paystack-Signature` header
 * @param {{webhookSecret?: string, now?: number}} options
 * @returns {Promise<{ok: boolean, kid: string|null, reason?: string}>}
 */
export async function verifyPaystackSignature(rawBody, header, options = {}) {
  const secret = options.webhookSecret;
  if (!secret || typeof header !== "string" || !header.trim()) {
    return { ok: false, kid: null, reason: "missing secret or signature" };
  }

  let timestamp = null;
  const entries = [];
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !/^[0-9]+$/.test(value)) {
        return { ok: false, kid: null, reason: "malformed timestamp" };
      }
      timestamp = value;
    } else if (key === "v1") {
      const colon = value.indexOf(":");
      if (colon > 0) entries.push({ kid: value.slice(0, colon), signature: value.slice(colon + 1) });
    }
  }
  if (timestamp === null || entries.length === 0) {
    return { ok: false, kid: null, reason: "malformed header" };
  }

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > TOLERANCE_SECONDS) {
    return { ok: false, kid: null, reason: "stale timestamp" };
  }

  const expected = await hmacHex(secret, [timestamp, ".", rawBody]);
  for (const entry of entries) {
    if (HEX_128.test(entry.signature) && constantTimeEqual(expected, entry.signature)) {
      return { ok: true, kid: entry.kid };
    }
  }
  return { ok: false, kid: null, reason: "signature mismatch" };
}

/**
 * Legacy fallback used only when `Paystack-Signature` is absent.
 * Signed material is the raw body, keyed with the Paystack secret key.
 */
export async function verifyLegacyPaystackSignature(rawBody, header, secret) {
  if (!secret || typeof header !== "string" || !HEX_128.test(header)) {
    return { ok: false, reason: "missing secret or signature" };
  }
  const expected = await hmacHex(secret, [rawBody]);
  return { ok: constantTimeEqual(expected, header) };
}
