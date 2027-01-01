import type { Context } from "hono";
import type { Customer } from "./lib/customers";

/**
 * Cloudflare bindings + vars available to every Pages Function.
 * Secrets are set with `wrangler pages secret put`.
 */
export type Env = {
  DB: D1Database;
  MEDIA: R2Bucket;
  SESSION_SECRET: string;
  TURNSTILE_SECRET?: string;
  /** Paystack secrets. Never expose these to the browser. */
  PAYSTACK_SECRET_KEY?: string;
  /** Legacy name kept for deployments that have not yet rotated to PAYSTACK_WEBHOOK_SIGNING_SECRET. */
  PAYSTACK_WEBHOOK_SECRET?: string;
  /** Newer `Paystack-Signature` signing secret (whsec_…), separate for test and live. */
  PAYSTACK_WEBHOOK_SIGNING_SECRET?: string;
  /** Browser-safe public key returned by GET /api/payments/config. */
  PAYSTACK_PUBLIC_KEY?: string;
  SITE_URL: string;
  /** Minutes an unpaid order reserves stock. Defaults to 60. */
  PAYMENT_WINDOW_MINUTES?: string;
  /** Dev-only in-memory Paystack gateway (test mode + localhost only). */
  PAYSTACK_MOCK?: string;
  /** Default outcome for the mock gateway (success|failed|abandoned|pending-then-success|pending). */
  PAYSTACK_MOCK_OUTCOME?: string;
  /** Test-mode currency override without amount conversion (never in live mode). */
  PAYSTACK_TEST_CURRENCY?: string;
  /** Dial code used when a phone number arrives without a country code. */
  DEFAULT_PHONE_COUNTRY?: string;
  CURRENCY: string;
  FREE_SHIPPING_THRESHOLD_CENTS: string;
  FLAT_SHIPPING_CENTS: string;
  EXPRESS_SHIPPING_CENTS?: string;
  /** ExchangeRate-API key; when absent the free open.er-api.com feed is used. */
  EXCHANGE_RATE_API_KEY?: string;
  /** Hours a cached rate stays fresh before a refetch. Defaults to 6. */
  RATES_TTL_HOURS?: string;
  /** "production" | "preview" | "development" — surfaced by /api/health. */
  APP_ENV?: string;
  /** Branch treated as production; any other branch reports as preview (C-1). */
  PRODUCTION_BRANCH?: string;
  /** Optional explicit build id; falls back to the Pages commit sha. */
  APP_BUILD_ID?: string;
  /** Displayed by the admin diagnostics page. */
  MEDIA_BUCKET_NAME?: string;
  /* Injected by Cloudflare Pages at runtime. */
  CF_PAGES_COMMIT_SHA?: string;
  CF_PAGES_BRANCH?: string;
  CF_PAGES_URL?: string;
};

export type AdminRole = "owner" | "editor";

/** The authenticated admin attached to a request by `requireAdmin`. */
export type AdminUser = {
  id: string;
  email: string;
  name: string | null;
  role: AdminRole;
  sessionId: string;
};

export type Variables = {
  admin: AdminUser;
  /** Set by `requireCustomer` / `optionalCustomer` for a valid session cookie. */
  customer?: Customer;
};

export type AppEnv = { Bindings: Env; Variables: Variables };
export type AppContext = Context<AppEnv>;
