import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../env";
import { ApiError, ok } from "../../lib/http";
import { parseJson } from "../../lib/validate";
import { rateLimit } from "../../middleware/rateLimit";
import { setNoStore } from "../../middleware/cache";
import { run } from "../../lib/db";
import {
  initializeTransaction,
  newPaymentReference,
  verifyTransaction,
  type PaystackTransaction,
} from "../../lib/paystack";
import { findOrderByNumber, findOrderByReference, finalizePaidOrder } from "../../lib/orderPayment";

const app = new Hono<AppEnv>();

const REFERENCE = /^AFREAK-[0-9A-F]{32}$/;
const initLimiter = rateLimit({ scope: "paystack_init", limit: 8, windowMs: 10 * 60_000 });
const verifyLimiter = rateLimit({ scope: "paystack_verify", limit: 20, windowMs: 10 * 60_000 });

/**
 * GET /api/payments/paystack/config — safe readiness flag for the checkout UI.
 * Never returns a secret. TEST mode is fixed until live mode is explicitly enabled.
 */
app.get("/paystack/config", (c) => {
  setNoStore(c);
  return ok(c, {
    enabled: Boolean(c.env.PAYSTACK_SECRET_KEY && !c.env.PAYSTACK_SECRET_KEY.includes("REPLACE")),
    mode: "test",
    publicKey: c.env.PAYSTACK_PUBLIC_KEY ?? null,
  });
});

const initializeSchema = z.object({
  orderNumber: z.string().trim().min(5).max(30),
  email: z.string().trim().toLowerCase().email().max(200),
});

/**
 * POST /api/payments/paystack/initialize
 * Reuses the existing pending order; the amount comes only from its stored,
 * server-calculated totals. Generates and stores a fresh reference first.
 */
app.post("/paystack/initialize", initLimiter, async (c) => {
  setNoStore(c);
  const body = await parseJson(c, initializeSchema);
  const order = await findOrderByNumber(c.env, body.orderNumber);
  if (!order || order.email.toLowerCase() !== body.email) {
    throw ApiError.notFound("Order not found");
  }
  if (order.payment_status === "paid") {
    throw ApiError.conflict("This order is already paid");
  }
  if (order.payment_provider !== "paystack") {
    throw ApiError.badRequest("This order was not created for Paystack");
  }

  const reference = newPaymentReference();
  const amountCents = Number(order.total_cents);
  const currency = String(order.currency || "KES").toUpperCase();

  await run(
    c.env.DB,
    `UPDATE orders
        SET payment_provider = 'paystack', payment_reference = ?,
            payment_amount_cents = ?, payment_currency = ?,
            payment_status = 'unpaid', status = 'pending', updated_at = datetime('now')
      WHERE id = ? AND payment_status <> 'paid'`,
    [reference, amountCents, currency, order.id],
  );

  const site = (c.env.SITE_URL || "https://afreak.pages.dev").replace(/\/$/, "");
  const callbackUrl = `${site}/checkout/success?paystack=verify&reference=${encodeURIComponent(reference)}`;
  const session = await initializeTransaction(c.env, {
    email: order.email,
    amountCents,
    currency,
    reference,
    callbackUrl,
    orderNumber: order.number,
    orderId: order.id,
  });

  return ok(c, {
    accessCode: session.access_code,
    reference: session.reference,
    orderNumber: order.number,
    amountCents,
    currency,
  });
});

/**
 * GET /api/payments/paystack/verify/:reference
 * Server-side verification is the only proof of payment. A popup callback is
 * never enough. Safe to retry while the transaction is still pending.
 */
app.get("/paystack/verify/:reference", verifyLimiter, async (c) => {
  setNoStore(c);
  const reference = c.req.param("reference");
  if (!REFERENCE.test(reference)) throw ApiError.badRequest("Invalid payment reference");

  const order = await findOrderByReference(c.env, reference);
  if (!order) throw ApiError.notFound("Payment not found");
  if (order.payment_status === "paid") {
    return ok(c, { status: "paid", orderNumber: order.number, reference });
  }

  let transaction: PaystackTransaction | null;
  try {
    transaction = await verifyTransaction(c.env, reference);
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) throw error;
    // Provider unavailable: keep the order pending so the shopper can retry.
    return ok(c, { status: "pending", orderNumber: order.number, reference });
  }

  if (!transaction || transaction.status !== "success") {
    return ok(c, { status: transaction?.status === "failed" ? "failed" : "pending", orderNumber: order.number, reference });
  }

  const result = await finalizePaidOrder(c.env, order, transaction);
  if (!result.paid) {
    // A verified-looking response with the wrong amount/currency/reference is
    // never trusted; keep the order unpaid and report a failure.
    console.warn("[paystack] verification mismatch", { orderNumber: order.number });
    return ok(c, { status: "failed", orderNumber: order.number, reference });
  }
  return ok(c, { status: "paid", orderNumber: order.number, reference });
});

/** GET /api/payments/paystack/status/:orderNumber?email=… — safe resume check. */
app.get("/paystack/status/:orderNumber", verifyLimiter, async (c) => {
  setNoStore(c);
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  if (!email) throw ApiError.badRequest("Email is required");
  const order = await findOrderByNumber(c.env, c.req.param("orderNumber"));
  if (!order || order.email.toLowerCase() !== email) throw ApiError.notFound("Order not found");
  return ok(c, {
    status: order.payment_status === "paid" ? "paid" : "pending",
    orderNumber: order.number,
    reference: order.payment_reference,
    provider: order.payment_provider,
  });
});

export default app;
