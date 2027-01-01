import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../env";
import { all, batch, first, type BatchStatement } from "../../lib/db";
import { ApiError, ok } from "../../lib/http";
import { parseJson, cleanText } from "../../lib/validate";
import { buildQuote } from "../../lib/checkout";
import { getSettings } from "../../lib/settings";
import { normalizePhoneE164 } from "../../lib/customers";
import { orderNumber } from "../../lib/ids";
import { sendOrderEmail } from "../../lib/mail";
import { setNoStore } from "../../middleware/cache";
import { optionalCustomer } from "../../middleware/customerAuth";
import { rateLimit } from "../../middleware/rateLimit";
import { getPaymentsSettings, paymentWindowMinutes } from "../../lib/paymentsSettings";
import { releaseExpiredOrders, safeEqual, getPaymentOrderByNumber } from "../../lib/payments";

const app = new Hono<AppEnv>();

const addressSchema = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(120),
  postalCode: z.string().trim().min(1).max(30),
  country: z.string().trim().min(1).max(80),
});

const orderSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().max(40).optional(),
  address: addressSchema,
  deliveryMethod: z.string().max(20).optional(),
  promoCode: z.string().trim().max(40).nullable().optional(),
  items: z
    .array(
      z.object({
        variantId: z.coerce.number().int().positive(),
        qty: z.coerce.number().int().min(1).max(50),
        print: z
          .object({
            placement: z.string().max(60).nullable().optional(),
            artworkKey: z.string().max(300).nullable().optional(),
          })
          .nullable()
          .optional(),
      }),
    )
    .min(1)
    .max(50),
  marketingOptIn: z.boolean().optional(),
  notes: z.string().trim().max(2000).optional(),
  /** paymentMethod is optional so existing callers keep working unchanged. */
  paymentMethod: z.string().trim().max(20).optional(),
});

/** Guests order too, so both paths share one limiter. */
const orderLimiter = rateLimit({ scope: "order", limit: 10, windowMs: 10 * 60_000 });

const TOKEN_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
function publicToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => TOKEN_ALPHABET[b % TOKEN_ALPHABET.length]).join("");
}

/** POST /orders — create an order with server-authoritative pricing. */
app.post("/", optionalCustomer, orderLimiter, async (c) => {
  setNoStore(c);
  const env = c.env;
  void releaseExpiredOrders(env, 25).catch(() => {});
  const body = await parseJson(c, orderSchema);

  // A signed-in visitor's order names their account immediately. A guest order is
  // matched back later by email (see `linkGuestOrders`), so the email is the one
  // identifier that has to survive the round trip.
  const customer = c.get("customer");
  const phoneE164 = normalizePhoneE164(customer?.phone ?? body.phone);

  // Idempotency: replay returns the original order (stock is reserved only once).
  const idempotencyKey = c.req.header("Idempotency-Key") || c.req.header("X-Idempotency-Key") || null;
  if (!idempotencyKey) {
    throw ApiError.validation({ idempotencyKey: "Idempotency-Key header is required" });
  }
  if (idempotencyKey.length > 120) throw ApiError.badRequest("Invalid Idempotency-Key");
  const existing = await first<{
    number: string;
    total_cents: number;
    currency: string;
    email: string;
    payment_provider: string | null;
    status: string;
    public_token: string | null;
    expires_at: string | null;
  }>(
    env.DB,
    "SELECT number, total_cents, currency, email, payment_provider, status, public_token, expires_at FROM orders WHERE idempotency_key = ?",
    [idempotencyKey],
  );
  if (existing) {
    return ok(c, {
      number: existing.number,
      totalCents: existing.total_cents,
      currency: existing.currency,
      email: existing.email,
      publicToken: existing.public_token,
      expiresAt: existing.expires_at,
      paymentProvider: existing.payment_provider ?? "store",
      status: existing.status,
    });
  }

  const quote = await buildQuote(env, {
    items: body.items,
    deliveryMethod: body.deliveryMethod,
    promoCode: body.promoCode,
  });

  const hardIssue = quote.issues.find(
    (i) => i.code === "OUT_OF_STOCK" || i.code === "UNAVAILABLE" || i.code === "PRICE_MISSING",
  );
  if (hardIssue) {
    if (hardIssue.code === "PRICE_MISSING") {
      throw new ApiError(409, "PRICE_MISSING", hardIssue.message, {
        details: { lineId: hardIssue.lineId, variantId: hardIssue.variantId },
      });
    }
    throw ApiError.conflict(hardIssue.message, {
      code: "OUT_OF_STOCK",
      details: { lineId: hardIssue.lineId, variantId: hardIssue.variantId, available: hardIssue.available },
    });
  }
  const notCustomizable = quote.issues.find((i) => i.code === "NOT_CUSTOMIZABLE");
  if (notCustomizable) throw ApiError.badRequest(notCustomizable.message);

  const settings = await getSettings(env, ["demo_payment"]);
  const isPaystack = body.paymentMethod === "paystack";
  const demo = !isPaystack && !!(settings.demo_payment as { enabled?: boolean })?.enabled;
  // Gateway orders always start unpaid: only trusted verification can pay them.
  const paymentStatus = demo ? "paid" : "unpaid";
  const status = demo ? "paid" : "pending";
  const paymentProvider = isPaystack ? "paystack" : null;

  const number = orderNumber();
  const currency = quote.currency;
  const token = publicToken();
  const paymentsSettings = await getPaymentsSettings(env);
  const windowMinutes = paymentWindowMinutes(env, paymentsSettings);
  // Only unpaid gateway orders expire and release reserved stock.
  const expiresAt = isPaystack
    ? new Date(Date.now() + windowMinutes * 60_000).toISOString().replace("T", " ").slice(0, 19)
    : null;

  const statements: BatchStatement[] = [];
  const decrementIndexes: number[] = [];

  statements.push({
    sql: `INSERT INTO orders
            (number, email, phone, status, payment_status, delivery_method, promo_code,
             subtotal_cents, discount_cents, shipping_cents, tax_cents, total_cents, currency,
             shipping_address_json, idempotency_key, notes, customer_id, phone_e164,
             payment_provider, public_token, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      number,
      body.email,
      body.phone ? cleanText(body.phone, 40) : null,
      status,
      paymentStatus,
      quote.deliveryMethod,
      quote.promo?.valid ? quote.promo.code : null,
      quote.subtotalCents,
      quote.discountCents,
      quote.shippingCents,
      quote.totalCents,
      currency,
      JSON.stringify({
        line1: body.address.line1,
        line2: body.address.line2 ?? null,
        city: body.address.city,
        postalCode: body.address.postalCode,
        country: body.address.country,
      }),
      idempotencyKey,
      body.notes ? cleanText(body.notes, 2000) : null,
      customer?.id ?? null,
      phoneE164,
      paymentProvider,
      token,
      expiresAt,
    ],
  });

  for (const line of quote.lines) {
    statements.push({
      sql: `INSERT INTO order_items
              (order_id, product_id, variant_id, name, color_name, size, qty, unit_price_cents, print_json, sku, options_json, image_url, image_key)
            VALUES ((SELECT id FROM orders WHERE number = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        number,
        line.productId,
        line.variantId,
        line.name,
        line.colorName,
        line.size,
        line.qty,
        line.unitPriceCents,
        line.print ? JSON.stringify(line.print) : null,
        line.sku,
        JSON.stringify(line.optionValueIds),
        line.image?.url ?? null,
        line.image?.url ? line.image.url.replace(/^\/media\//, "") : null,
      ],
    });
  }

  for (const line of quote.lines) {
    decrementIndexes.push(statements.length);
    statements.push({
      sql: "UPDATE product_variants SET stock = stock - ? WHERE id = ? AND (track_stock = 0 OR stock >= ?)",
      params: [line.qty, line.variantId, line.qty],
    });
  }

  if (quote.promo?.valid) {
    statements.push({
      sql: "UPDATE promo_codes SET uses = uses + 1 WHERE code = ?",
      params: [quote.promo.code],
    });
  }

  const day = new Date().toISOString().slice(0, 10);
  statements.push({
    sql: `INSERT INTO metrics_daily (day, type, product_id, count) VALUES (?, 'order', 0, 1)
          ON CONFLICT(day, type, product_id) DO UPDATE SET count = count + 1`,
    params: [day],
  });

  if (body.marketingOptIn) {
    statements.push({
      sql: `INSERT INTO subscribers (email, source, status) VALUES (?, 'checkout', 'active')
            ON CONFLICT(email) DO UPDATE SET status = 'active'`,
      params: [body.email],
    });
  }

  const results = await batch(env.DB, statements);

  // A guarded decrement that didn't match means stock changed under us.
  const failedIndex = decrementIndexes.find((idx) => (results[idx]?.meta?.changes ?? 0) === 0);
  if (failedIndex != null) {
    const line = quote.lines[decrementIndexes.indexOf(failedIndex)];
    await batch(env.DB, [
      { sql: "DELETE FROM orders WHERE number = ?", params: [number] },
      ...(quote.promo?.valid
        ? [{ sql: "UPDATE promo_codes SET uses = MAX(uses - 1, 0) WHERE code = ?", params: [quote.promo.code] }]
        : []),
    ]);
    throw ApiError.conflict("Item sold out during checkout", {
      code: "OUT_OF_STOCK",
      details: { lineId: line?.lineId ?? 0, variantId: line?.variantId ?? 0, available: line?.stock ?? 0 },
    });
  }

  // Gateway orders are confirmed only after verified payment (webhook/verify).
  if (!isPaystack) {
    c.executionCtx.waitUntil(
      sendOrderEmail(env, { number, email: body.email, totalCents: quote.totalCents, currency }).catch(() => {}),
    );
  }

  return ok(c, {
    number,
    totalCents: quote.totalCents,
    currency,
    email: body.email,
    publicToken: token,
    expiresAt,
    paymentProvider: paymentProvider ?? "store",
    status,
  });
});

/**
 * GET /orders/:number/public?token=
 * Minimal order summary for the confirmation page, guarded by public_token.
 */
app.get("/:number/public", async (c) => {
  setNoStore(c);
  const token = (c.req.query("token") ?? "").trim();
  if (!token) throw ApiError.notFound("Order not found");
  const order = await getPaymentOrderByNumber(c.env, c.req.param("number"));
  if (!order || !order.public_token || !safeEqual(token, order.public_token)) {
    throw ApiError.notFound("Order not found");
  }

  const [items, payments] = await Promise.all([
    all<Record<string, unknown>>(
      c.env.DB,
      `SELECT id, product_id, variant_id, name, color_name, size, qty, unit_price_cents, sku, image_url
         FROM order_items WHERE order_id = ? ORDER BY id`,
      [order.id],
    ),
    all<Record<string, unknown>>(
      c.env.DB,
      `SELECT status, channel, card_brand, card_last4, amount_cents, currency,
              gateway_response, paid_at, mode, reference, duplicate, flag_note
         FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1`,
      [order.id],
    ),
  ]);
  const p = payments[0];
  const summary = p
    ? p.card_brand && p.card_last4
      ? `${p.card_brand} •••• ${p.card_last4}`
      : p.channel === "mobile_money"
        ? "M-PESA"
        : p.channel
          ? String(p.channel).replace(/_/g, " ")
          : null
    : null;

  return ok(c, {
    number: order.number,
    status: order.status,
    paymentStatus: order.payment_status,
    currency: order.currency,
    totalCents: order.total_cents,
    email: order.email,
    createdAt: order.created_at ?? null,
    paidAt: order.paid_at,
    items: items.map((i) => ({
      id: i.id,
      productId: i.product_id,
      variantId: i.variant_id,
      name: i.name,
      colorName: i.color_name,
      size: i.size,
      qty: i.qty,
      unitPriceCents: i.unit_price_cents,
      sku: i.sku,
      imageUrl: i.image_url,
    })),
    payment: p
      ? {
          provider: "paystack",
          mode: p.mode,
          reference: p.reference,
          status: p.status,
          summary,
          amountCents: p.amount_cents,
          currency: p.currency,
          paidAt: p.paid_at,
        }
      : null,
  });
});

export default app;
