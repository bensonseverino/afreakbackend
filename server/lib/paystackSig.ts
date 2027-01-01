/**
 * Webhook signature policy (spec 5.8):
 * - Paystack-Signature present AND PAYSTACK_WEBHOOK_SIGNING_SECRET set → verify only that header.
 * - Otherwise, X-Paystack-Signature present → HMAC-SHA512 raw body keyed with the secret key.
 * - Otherwise → reject.
 */
import type { Env } from "../env";
import { isPlaceholder } from "./paystackConfig";
import { verifyLegacyPaystackSignature, verifyPaystackSignature } from "../../shared/paystackSignature.js";

export async function verifyPaystackWebhook(
  raw: ArrayBuffer | Uint8Array,
  headers: Headers,
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const body = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const newHeader = headers.get("paystack-signature");
  const signingSecret = env.PAYSTACK_WEBHOOK_SIGNING_SECRET?.trim();
  const secretKey = env.PAYSTACK_SECRET_KEY?.trim();

  if (newHeader && signingSecret && !isPlaceholder(signingSecret)) {
    const result = await verifyPaystackSignature(body, newHeader, { webhookSecret: signingSecret, now });
    return result.ok;
  }

  const legacy = headers.get("x-paystack-signature");
  if (!legacy || !secretKey || isPlaceholder(secretKey)) return false;
  const result = await verifyLegacyPaystackSignature(body, legacy, secretKey);
  return result.ok;
}
