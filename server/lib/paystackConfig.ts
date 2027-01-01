/** Mode guard and mask helpers for Paystack credentials. Never log full keys. */
import type { Env } from "../env";

export type PaystackMode = "test" | "live";

export type PaystackConfig = {
  provider: "paystack";
  mode: PaystackMode;
  publicKey: string | null;
  currency: string;
  testCurrencyOverride: string | null;
  channels: string[] | null;
  ready: boolean;
  reason?: string;
  mock: boolean;
  masked: {
    secretKey: string | null;
    publicKey: string | null;
    webhookSigningSecret: string | null;
  };
  hasWebhookSigningSecret: boolean;
  siteUrl: string;
};

const SECRET_RE = /^sk_(test|live)_[A-Za-z0-9]{10,}$/;
const PUBLIC_RE = /^pk_(test|live)_[A-Za-z0-9]{10,}$/;

/** e.g. `pk_test_…ab12` — prefix plus last 4 characters, never the value. */
export function maskKey(value: string | undefined | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length < 12) return null;
  const prefix = trimmed.startsWith("whsec_")
    ? "whsec_"
    : trimmed.slice(0, trimmed.startsWith("pk_") || trimmed.startsWith("sk_") ? 8 : 0);
  return `${prefix}…${trimmed.slice(-4)}`;
}

export function isPlaceholder(value: string | undefined | null): boolean {
  return !value || value.includes("REPLACE") || /x{6,}/.test(value);
}

export function isLocalSiteUrl(siteUrl: string | undefined): boolean {
  try {
    const host = new URL(siteUrl ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

/** Derive mode from the secret key prefix; reject mixed test/live keys. */
export function inspectPaystackConfig(
  env: Env,
  opts: { currency?: string; channels?: string[] } = {},
): PaystackConfig {
  const secret = env.PAYSTACK_SECRET_KEY?.trim() ?? "";
  const publicKey = env.PAYSTACK_PUBLIC_KEY?.trim() ?? "";
  const webhookSecret =
    env.PAYSTACK_WEBHOOK_SIGNING_SECRET?.trim() || env.PAYSTACK_WEBHOOK_SECRET?.trim() || "";
  const mode: PaystackMode = secret.startsWith("sk_live_") ? "live" : "test";
  const siteUrl = env.SITE_URL || "";

  const base: PaystackConfig = {
    provider: "paystack",
    mode,
    publicKey: publicKey || null,
    currency: "KES",
    testCurrencyOverride: null,
    channels: opts.channels?.length ? opts.channels : null,
    ready: false,
    mock: false,
    hasWebhookSigningSecret: Boolean(webhookSecret && !isPlaceholder(webhookSecret)),
    masked: {
      secretKey: isPlaceholder(secret) ? null : maskKey(secret),
      publicKey: isPlaceholder(publicKey) ? null : maskKey(publicKey),
      webhookSigningSecret: isPlaceholder(webhookSecret) ? null : maskKey(webhookSecret),
    },
    siteUrl,
  };

  let reason: string | undefined;
  if (!secret || isPlaceholder(secret) || !SECRET_RE.test(secret)) {
    reason = "PAYSTACK_SECRET_KEY is missing or malformed";
  } else if (!publicKey || isPlaceholder(publicKey) || !PUBLIC_RE.test(publicKey)) {
    reason = "PAYSTACK_PUBLIC_KEY is missing or malformed";
  } else if (!publicKey.startsWith(mode === "live" ? "pk_live_" : "pk_test_")) {
    // Mode guard: a test secret must never be paired with a live public key.
    reason = "PAYSTACK_PUBLIC_KEY and PAYSTACK_SECRET_KEY mode mismatch";
  } else if (!siteUrl) {
    reason = "SITE_URL is not configured";
  }

  if (reason) return { ...base, reason };

  const mock = env.PAYSTACK_MOCK === "1" && mode === "test" && isLocalSiteUrl(siteUrl);
  if (env.PAYSTACK_MOCK === "1" && !mock) {
    return { ...base, reason: "PAYSTACK_MOCK is only allowed in test mode on localhost" };
  }

  const testCurrencyOverride =
    mode === "test" && env.PAYSTACK_TEST_CURRENCY
      ? env.PAYSTACK_TEST_CURRENCY.trim().toUpperCase()
      : null;
  if (env.PAYSTACK_TEST_CURRENCY && mode === "live") {
    return { ...base, reason: "PAYSTACK_TEST_CURRENCY is not allowed in live mode" };
  }

  return {
    ...base,
    currency: opts.currency?.toUpperCase() || "KES",
    testCurrencyOverride,
    channels: opts.channels?.length ? opts.channels : null,
    ready: true,
    mock,
  };
}
