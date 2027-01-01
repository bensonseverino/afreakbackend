import { Hono } from "hono";
import { z } from "zod";
import type { AppContext, AppEnv } from "../../env";
import { ApiError, ok } from "../../lib/http";
import { parseJson } from "../../lib/validate";
import { enforceRateLimit, rateLimit } from "../../middleware/rateLimit";
import { setNoStore } from "../../middleware/cache";
import { getSettings } from "../../lib/settings";
import { inspectPaystackConfig } from "../../lib/paystackConfig";
import { getPaymentsSettings, serializePaymentsSettings } from "../../lib/paymentsSettings";
import {
  createPaymentAttempt,
  finalizePaidOrder,
  getPaymentOrderByNumber,
  safeEqual,
} from "../../lib/payments";
import { PAYSTACK_REFERENCE_RE } from "../../lib/reference";
import { releaseExpiredOrders } from "../../lib/payments";

const app = new Hono<AppEnv>();

const initLimiter = rateLimit({ scope: "paystack_init", limit: 10, windowMs: 10 * 60_000 });
const verifyLimiter = rateLimit({ scope: "paystack_verify", limit: 30, windowMs: 5 * 60_000 });

/** Public config: mode, charge currency, enabled channels and readiness — no secrets. */
async function paymentConfig(c: AppContext) {
  setNoStore(c);
  const settings = await getSettings(c.env, ["currency", "store", "payments"]);
  const payments = serializePaymentsSettings(settings.payments);
  const currency =
    (typeof (settings.currency as { code?: string } | undefined)?.code === "string"
      ? (settings.currency as { code: string }).code
      : (settings.store as { currency?: string } | undefined)?.currency) || "KES";
  const config = inspectPaystackConfig(c.env, {
    currency,
    channels: payments.channels,
  });
  // Public response never includes masked secrets or internal reasons with key values.
  return ok(c, {
    provider: config.provider,
    mode: config.mode,
    publicKey: config.publicKey,
    currency: config.currency,
    testCurrencyOverride: config.testCurrencyOverride,
    channels: config.channels,
    ready: config.ready,
    ...(config.ready
      ? {}
      : {
          reason: config.mode === "live" ? "Payments are temporarily unavailable" : "Payments are not configured yet",
        }),
    mock: config.mock,
  });
}

app.get("/config", paymentConfig);
// Backwards-compatible alias for the earlier test-mode integration.
app.get("/paystack/config", async (c) => {
  const response = await paymentConfig(c);
  const body = (await response.json()) as { data: Record<string, unknown> };
  return ok(c, { ...body.data, enabled: body.data.ready === true });
});

const initializeSchema = z.object({
  orderNumber: z.string().trim().min(4).max(40),
  /** Public token is the primary guard; legacy `email` is accepted for old clients. */
  token: z.string().trim().min(16).max(64).optional(),
  email: z.string().trim().toLowerCase().email().max(200).optional(),
});

/**
 * POST /api/payments/paystack/initialize
 * Amount and currency come only from the order row; never from the request.
 */
app.post("/paystack/initialize", initLimiter, async (c) => {
  setNoStore(c);
  const env = c.env;
  const config = inspectPaystackConfig(env);
  if (!config.ready) throw new ApiError(503, "PAYMENTS_UNAVAILABLE", "Payments are temporarily unavailable");

  const body = await parseJson(c, initializeSchema);
  const order = await getPaymentOrderByNumber(env, body.orderNumber);
  if (!order) throw ApiError.notFound("Order not found");

  const authorized = body.token
    ? Boolean(order.public_token && safeEqual(body.token, order.public_token))
    : Boolean(body.email && order.email.toLowerCase() === body.email);
  if (!authorized) throw ApiError.notFound("Order not found");

  // Per-order rate limit in addition to the per-IP limit.
  enforceRateLimit(`paystack_init_order:${order.id}`, 5, 10 * 60_000);

  if (order.payment_status === "paid" || order.status === "paid") {
    throw new ApiError(409, "ORDER_ALREADY_PAID", "This order is already paid");
  }
  if (order.status !== "pending") {
    throw new ApiError(409, "ORDER_EXPIRED", "This order is no longer active");
  }
  if (order.expires_at && order.expires_at < new Date().toISOString().replace("T", " ").slice(0, 19)) {
    void releaseExpiredOrders(env, 25).catch(() => {});
    throw new ApiError(410, "ORDER_EXPIRED", "This order has expired");
  }

  const paymentsSettings = await getPaymentsSettings(env);
  const site = (env.SITE_URL || "https://afreakcms.pages.dev").replace(/\/$/, "");
  const callbackUrl = `${site}/checkout/payment`;

  let attempt;
  try {
    attempt = await createPaymentAttempt(env, {
      order,
      config: { ...config, channels: paymentsSettings.channels.length ? paymentsSettings.channels : null },
      callbackUrl,
      mockOutcomeHeader: c.req.header("X-Paystack-Mock-Outcome"),
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "PAYSTACK_AUTH") {
      console.error("[payments] Paystack authentication failed", { mode: config.mode });
    }
    throw error;
  }

  return ok(c, {
    reference: attempt.reference,
    accessCode: attempt.accessCode,
    authorizationUrl: attempt.authorizationUrl,
    amountCents: attempt.amountCents,
    currency: attempt.currency,
    expiresAt: order.expires_at,
    orderNumber: order.number,
    testCurrencyOverride: config.testCurrencyOverride,
  });
});

const verifySchema = z.object({ reference: z.string().trim().min(6).max(100) });

/** Shared handler for POST /verify and the legacy GET /verify/:reference. */
async function handleVerify(c: AppContext, reference: string) {
  setNoStore(c);
  if (!PAYSTACK_REFERENCE_RE.test(reference)) throw ApiError.badRequest("Invalid payment reference");
  try {
    const result = await finalizePaidOrder(c.env, reference, "verify");
    if (result.status === "unknown") throw ApiError.notFound("Payment not found");
    return ok(c, {
      status: result.status,
      orderNumber: result.orderNumber ?? null,
      ...(result.status === "success" && result.publicToken
        ? { publicToken: result.publicToken }
        : {}),
      ...(result.duplicate ? { duplicate: true } : {}),
      ...(result.flag ? { flag: result.flag } : {}),
    });
  } catch (error) {
    // Provider unavailable during polling is a transient pending state for the buyer.
    if (error instanceof ApiError && (error.code === "PAYSTACK_UNAVAILABLE" || error.code === "PAYMENTS_UNAVAILABLE")) {
      return ok(c, { status: "pending" });
    }
    throw error;
  }
}

app.post("/paystack/verify", verifyLimiter, async (c) => {
  const body = await parseJson(c, verifySchema);
  return handleVerify(c, body.reference);
});

app.get("/paystack/verify/:reference", verifyLimiter, (c) => handleVerify(c, c.req.param("reference")));

/** Legacy resume check used by the older storefront checkout. */
app.get("/paystack/status/:orderNumber", verifyLimiter, async (c) => {
  setNoStore(c);
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  if (!email) throw ApiError.badRequest("Email is required");
  const order = await getPaymentOrderByNumber(c.env, c.req.param("orderNumber"));
  if (!order || order.email.toLowerCase() !== email) throw ApiError.notFound("Order not found");
  return ok(c, {
    status: order.payment_status === "paid" ? "paid" : "pending",
    orderNumber: order.number,
    reference: order.payment_reference,
    provider: order.payment_provider,
  });
});

export default app;
