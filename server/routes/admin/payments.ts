import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { all, count, first, run } from "../../lib/db";
import { ok } from "../../lib/http";
import { setNoStore } from "../../middleware/cache";
import { inspectPaystackConfig, maskKey } from "../../lib/paystackConfig";
import { maskedKeys, releaseExpiredOrders } from "../../lib/payments";
import { ping } from "../../lib/paystack";

const app = new Hono<AppEnv>();

/**
 * GET /api/admin/payments/health — payment configuration and webhook health.
 * Never returns full credential values; keys are masked (prefix + last 4).
 */
app.get("/health", async (c) => {
  setNoStore(c);
  const env = c.env;
  const released = await releaseExpiredOrders(env, 25);
  const config = inspectPaystackConfig(env);

  const [lastWebhook, currencyError, flagged, unreleased, paymentCount] = await Promise.all([
    first<{ event: string; status: string; reference: string | null; received_at: string; error: string | null }>(
      env.DB,
      `SELECT event, status, reference, received_at, error
         FROM payment_events WHERE event NOT LIKE 'diagnostic.%'
        ORDER BY received_at DESC LIMIT 1`,
    ),
    first<{ event: string; status: string; error: string | null }>(
      env.DB,
      "SELECT event, status, error FROM payment_events WHERE event_key = 'diagnostic:currency_unsupported'",
    ),
    count(
      env.DB,
      "SELECT COUNT(*) AS n FROM payments WHERE duplicate = 1 OR flag_note IS NOT NULL",
    ),
    count(
      env.DB,
      `SELECT COUNT(*) AS n FROM orders
        WHERE status = 'pending' AND payment_status = 'unpaid'
          AND expires_at IS NOT NULL AND expires_at < datetime('now')`,
    ),
    count(env.DB, "SELECT COUNT(*) AS n FROM payments"),
  ]);

  const checks: Array<{ key: string; label: string; ok: boolean; detail: string }> = [
    {
      key: "keys",
      label: "Key pair present and same mode",
      ok: config.ready,
      detail: config.reason
        ? config.reason
        : `mode=${config.mode}, secret=${maskKey(env.PAYSTACK_SECRET_KEY)}, public=${maskKey(env.PAYSTACK_PUBLIC_KEY)}`,
    },
    {
      key: "signingSecret",
      label: "Webhook signing secret configured",
      ok: config.hasWebhookSigningSecret,
      detail: config.hasWebhookSigningSecret
        ? `whsec=${maskKey(env.PAYSTACK_WEBHOOK_SIGNING_SECRET || env.PAYSTACK_WEBHOOK_SECRET)}`
        : "Missing: webhooks will fall back to the deprecated secret-key header",
    },
    {
      key: "siteUrl",
      label: "SITE_URL matches deployed domain",
      ok: config.siteUrl === "https://afreakcms.pages.dev" || config.mock,
      detail: config.siteUrl || "unset",
    },
    {
      key: "expiredOrders",
      label: "Expired unpaid orders released",
      ok: unreleased === 0,
      detail: unreleased ? `${unreleased} expired order(s) still unreleased` : "none outstanding",
    },
    {
      key: "currency",
      label: "Store currency accepted by Paystack",
      ok: !currencyError,
      detail: currencyError
        ? `Last PAYSTACK_CURRENCY_UNSUPPORTED: enable ${config.currency} on the Paystack account`
        : config.testCurrencyOverride
          ? `Test currency override active (${config.testCurrencyOverride}) — amounts unchanged`
          : config.currency,
    },
  ];

  let pingResult: { ok: boolean; errorCode?: string } = { ok: false, errorCode: "NOT_RUN" };
  if (config.ready) pingResult = await ping(env);

  return ok(c, {
    ready: config.ready,
    mode: config.mode,
    currency: config.currency,
    testCurrencyOverride: config.testCurrencyOverride,
    channels: config.channels,
    mock: config.mock,
    masked: maskedKeys(env),
    webhookUrl: `${config.siteUrl.replace(/\/$/, "")}/api/webhooks/paystack`,
    callbackUrl: `${config.siteUrl.replace(/\/$/, "")}/checkout/payment`,
    ping: pingResult,
    checks,
    lastWebhook: lastWebhook
      ? {
          event: lastWebhook.event,
          status: lastWebhook.status,
          reference: lastWebhook.reference,
          receivedAt: lastWebhook.received_at,
          error: lastWebhook.error,
        }
      : null,
    flaggedCount: flagged,
    paymentCount,
    releasedNow: released,
  });
});

/** POST /api/admin/payments/:reference/resolve — clear a payment flag after review. */
app.post("/:reference/resolve", async (c) => {
  setNoStore(c);
  const reference = c.req.param("reference");
  const result = await run(
    c.env.DB,
    "UPDATE payments SET flag_note = NULL, duplicate = 0, updated_at = datetime('now') WHERE reference = ?",
    [reference],
  );
  return ok(c, { updated: Number(result.meta?.changes ?? 0) > 0 });
});

/** Last N payment events for admin inspection. */
app.get("/events", async (c) => {
  setNoStore(c);
  const rows = await all<Record<string, unknown>>(
    c.env.DB,
    `SELECT event_key, event, reference, status, error, received_at, processed_at
       FROM payment_events ORDER BY received_at DESC LIMIT 30`,
  );
  return ok(c, rows);
});

export default app;
