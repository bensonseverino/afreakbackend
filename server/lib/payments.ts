/**
 * Payment attempts, single confirmation path and stock-reservation expiry.
 * `finalizePaidOrder` is the ONE function used by verify, webhook and admin.
 */
import type { AppEnv } from "../env";
import { all, batch, first, run, type BatchStatement } from "./db";
import { ApiError } from "./http";
import { initialize, verify, type PaystackTransaction } from "./paystack";
import { makeReference } from "./reference";
import { touchContent } from "./contentVersion";
import { sendOrderEmail } from "./mail";
import { maskKey, type PaystackConfig } from "./paystackConfig";

export type PaymentRow = {
  id: number;
  order_id: number;
  provider: string;
  mode: string;
  reference: string;
  access_code: string | null;
  authorization_url: string | null;
  amount_cents: number;
  currency: string;
  status: string;
  channel: string | null;
  provider_txn_id: string | null;
  gateway_response: string | null;
  card_brand: string | null;
  card_last4: string | null;
  paid_at: string | null;
  duplicate: number;
  flag_note: string | null;
  raw_json: string | null;
  created_at: string;
  updated_at: string;
};

export type PaymentOrderRow = {
  id: number;
  number: string;
  email: string;
  status: string;
  payment_status: string;
  total_cents: number;
  currency: string;
  payment_provider: string | null;
  payment_reference: string | null;
  payment_amount_cents: number | null;
  payment_currency: string | null;
  paid_at: string | null;
  expires_at: string | null;
  public_token: string | null;
  cancel_reason: string | null;
  created_at?: string;
};

export type FinalizeResult = {
  status: "success" | "pending" | "failed" | "abandoned" | "unknown";
  orderNumber?: string;
  publicToken?: string;
  duplicate?: boolean;
  flag?: string | null;
  source: "verify" | "webhook" | "admin";
};

/** Normalise Paystack's transaction status into our payment status. */
export function mapStatus(raw: string | null | undefined): "success" | "failed" | "abandoned" | "pending" {
  switch (String(raw ?? "").toLowerCase()) {
    case "success":
      return "success";
    case "failed":
    case "reversed":
      return "failed";
    case "abandoned":
      return "abandoned";
    default:
      return "pending";
  }
}

/** Trim sensitive fields from a verified response before storing it. */
export function sanitizeRaw(txn: PaystackTransaction): string {
  const { authorization, metadata, ...rest } = txn;
  const safe = {
    ...rest,
    ...(authorization
      ? {
          authorization: {
            channel: authorization.channel ?? null,
            card_brand: authorization.card_brand ?? null,
            last4: authorization.last4 ?? null,
          },
        }
      : {}),
  };
  return JSON.stringify(safe).slice(0, 16_000);
}

export function paymentSummary(payment: PaymentRow): string | null {
  if (payment.card_brand && payment.card_last4) {
    return `${payment.card_brand} •••• ${payment.card_last4}`;
  }
  if (payment.channel) {
    return payment.channel === "mobile_money" ? "M-PESA" : payment.channel.replace(/_/g, " ");
  }
  return null;
}

export function serializePayment(payment: PaymentRow) {
  return {
    id: payment.id,
    provider: payment.provider,
    mode: payment.mode,
    reference: payment.reference,
    amountCents: payment.amount_cents,
    currency: payment.currency,
    status: payment.status,
    channel: payment.channel,
    providerTxnId: payment.provider_txn_id,
    gatewayResponse: payment.gateway_response,
    cardBrand: payment.card_brand,
    cardLast4: payment.card_last4,
    summary: paymentSummary(payment),
    paidAt: payment.paid_at,
    duplicate: Boolean(payment.duplicate),
    flagNote: payment.flag_note,
    createdAt: payment.created_at,
    updatedAt: payment.updated_at,
  };
}

export function getPaymentByReference(env: AppEnv["Bindings"], reference: string) {
  return first<PaymentRow>(env.DB, "SELECT * FROM payments WHERE reference = ?", [reference]);
}

export function getPaymentOrder(env: AppEnv["Bindings"], orderId: number) {
  return first<PaymentOrderRow>(
    env.DB,
    `SELECT id, number, email, status, payment_status, total_cents, currency,
            payment_provider, payment_reference, payment_amount_cents,
            payment_currency, paid_at, expires_at, public_token, cancel_reason, created_at
       FROM orders WHERE id = ?`,
    [orderId],
  );
}

export function getPaymentOrderByNumber(env: AppEnv["Bindings"], number: string) {
  return first<PaymentOrderRow>(
    env.DB,
    `SELECT id, number, email, status, payment_status, total_cents, currency,
            payment_provider, payment_reference, payment_amount_cents,
            payment_currency, paid_at, expires_at, public_token, cancel_reason, created_at
       FROM orders WHERE number = ?`,
    [number],
  );
}

/** Constant-time token check for public order access. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function recordPaymentEvent(
  env: AppEnv["Bindings"],
  event: {
    eventKey: string;
    event: string;
    reference?: string | null;
    status?: "received" | "processed" | "ignored" | "failed";
    error?: string | null;
  },
): Promise<D1Result> {
  return run(
    env.DB,
    `INSERT INTO payment_events (event_key, event, reference, status, error, received_at, processed_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), CASE WHEN ? = 'received' THEN NULL ELSE datetime('now') END)
     ON CONFLICT(event_key) DO UPDATE SET
       status = excluded.status, error = excluded.error,
       processed_at = CASE WHEN excluded.status = 'received' THEN NULL ELSE datetime('now') END`,
    [
      event.eventKey.slice(0, 200),
      event.event.slice(0, 80),
      event.reference?.slice(0, 100) ?? null,
      event.status ?? "received",
      event.error?.slice(0, 300) ?? null,
      event.status ?? "received",
    ],
  );
}

export async function createPaymentAttempt(
  env: AppEnv["Bindings"],
  input: {
    order: PaymentOrderRow;
    config: PaystackConfig;
    callbackUrl: string;
    mockOutcomeHeader?: string | null;
  },
): Promise<{
  payment: PaymentRow;
  reference: string;
  accessCode: string;
  authorizationUrl: string;
  amountCents: number;
  currency: string;
}> {
  const { order, config, callbackUrl } = input;
  const amountCents = Number(order.total_cents);
  // Currency comes from the order row; only the test-mode override may change it.
  const currency = config.testCurrencyOverride || order.currency || "KES";
  const metadata = {
    order_id: order.id,
    order_number: order.number,
    custom_fields: [{ display_name: "Order", variable_name: "order_number", value: order.number }],
  };

  let reference = "";
  for (let i = 0; i < 5; i += 1) {
    const candidate = makeReference(order.number);
    const exists = await first<{ id: number }>(env.DB, "SELECT id FROM payments WHERE reference = ?", [candidate]);
    if (!exists) {
      reference = candidate;
      break;
    }
  }
  if (!reference) throw new ApiError(502, "PAYSTACK_UNAVAILABLE", "Payment could not be started. Please try again.");

  let session;
  try {
    session = await initialize(
      env,
      {
        email: order.email,
        amountMinor: amountCents,
        currency,
        reference,
        callbackUrl,
        channels: config.channels ?? undefined,
        metadata,
      },
      input.mockOutcomeHeader,
    );
  } catch (error) {
    if (error instanceof ApiError && error.code === "PAYSTACK_CURRENCY_UNSUPPORTED") {
      await recordPaymentEvent(env, {
        eventKey: "diagnostic:currency_unsupported",
        event: "diagnostic.currency_unsupported",
        reference: null,
        status: "failed",
        error: "Store currency is not enabled on the Paystack account",
      }).catch(() => {});
    }
    throw error;
  }

  // Mark earlier initiated attempts of this order abandoned; they can still be
  // confirmed later by verify/webhook using their own reference.
  await run(
    env.DB,
    `UPDATE payments SET status = 'abandoned', updated_at = datetime('now')
      WHERE order_id = ? AND status = 'initiated' AND reference <> ?`,
    [order.id, reference],
  );

  await run(
    env.DB,
    `INSERT INTO payments
       (order_id, provider, mode, reference, access_code, authorization_url, amount_cents, currency, status)
     VALUES (?, 'paystack', ?, ?, ?, ?, ?, ?, 'initiated')`,
    [order.id, config.mode, reference, session.accessCode, session.authorizationUrl, amountCents, currency],
  );

  // Keep legacy order columns in sync for existing admin queries/CSV exports.
  await run(
    env.DB,
    `UPDATE orders
        SET payment_provider = 'paystack', payment_reference = ?,
            payment_amount_cents = ?, payment_currency = ?, updated_at = datetime('now')
      WHERE id = ? AND payment_status = 'unpaid'`,
    [reference, amountCents, currency, order.id],
  );

  const payment = await getPaymentByReference(env, reference);
  if (!payment) throw new ApiError(502, "PAYSTACK_UNAVAILABLE", "Payment could not be started. Please try again.");

  return {
    payment,
    reference,
    accessCode: session.accessCode,
    authorizationUrl: session.authorizationUrl,
    amountCents,
    currency,
  };
}

/**
 * Single confirmation path for verify, webhook and admin.
 * Money values always come from the `payments` row (created from the order).
 */
export async function finalizePaidOrder(
  env: AppEnv["Bindings"],
  reference: string,
  source: "verify" | "webhook" | "admin",
): Promise<FinalizeResult> {
  const payment = await getPaymentByReference(env, reference);
  if (!payment) return { status: "unknown", source };
  const order = await getPaymentOrder(env, payment.order_id);
  const orderNumber = order?.number;

  if (payment.status === "success") {
    return {
      status: "success",
      orderNumber,
      publicToken: order?.public_token ?? undefined,
      duplicate: Boolean(payment.duplicate),
      flag: payment.flag_note,
      source,
    };
  }

  let txn: PaystackTransaction | null;
  try {
    txn = await verify(env, reference);
  } catch (error) {
    console.warn("[payments] verify failed", {
      reference,
      code: error instanceof ApiError ? error.code : "UNKNOWN",
    });
    throw error;
  }

  const mapped = mapStatus(txn?.status);
  const channel = txn?.authorization?.channel ?? txn?.channel ?? null;
  const cardBrand = txn?.authorization?.card_brand ?? null;
  const cardLast4 = txn?.authorization?.last4 ?? null;
  const txnId = txn?.id != null ? String(txn.id) : null;
  const gatewayResponse = txn?.gateway_response ? String(txn.gateway_response).slice(0, 300) : null;
  const paidAt = txn?.paid_at ? String(txn.paid_at) : null;
  const raw = txn ? sanitizeRaw(txn) : null;

  if (mapped !== "success") {
    await run(
      env.DB,
      `UPDATE payments
          SET status = ?, channel = ?, provider_txn_id = ?, gateway_response = ?,
              card_brand = ?, card_last4 = ?, raw_json = ?, updated_at = datetime('now')
        WHERE id = ? AND status <> 'success'`,
      [mapped, channel, txnId, gatewayResponse, cardBrand, cardLast4, raw, payment.id],
    );
    return { status: mapped, orderNumber, source };
  }

  const amountMatches = Number(txn?.amount) === Number(payment.amount_cents);
  const currencyMatches = String(txn?.currency ?? "").toUpperCase() === payment.currency.toUpperCase();
  const referenceMatches = txn?.reference === reference;
  if (!amountMatches || !currencyMatches || !referenceMatches) {
    await run(
      env.DB,
      `UPDATE payments
          SET status = 'failed', flag_note = 'AMOUNT_OR_CURRENCY_MISMATCH',
              channel = ?, provider_txn_id = ?, gateway_response = ?, raw_json = ?,
              updated_at = datetime('now')
        WHERE id = ? AND status <> 'success'`,
      [channel, txnId, gatewayResponse, raw, payment.id],
    );
    console.warn("[payments] amount/currency/reference mismatch", { reference, orderNumber });
    return { status: "failed", orderNumber, flag: "AMOUNT_OR_CURRENCY_MISMATCH", source };
  }

  if (!order) return { status: "failed", orderNumber: undefined, flag: "ORDER_MISSING", source };

  const now = new Date().toISOString();
  const updateOrder = await run(
    env.DB,
    `UPDATE orders
        SET status = 'paid', payment_status = 'paid', paid_at = ?, cancel_reason = NULL,
            expires_at = NULL, payment_provider = 'paystack', payment_reference = ?,
            payment_amount_cents = ?, payment_currency = ?, paystack_transaction_id = ?,
            payment_verified_at = ?, updated_at = datetime('now')
      WHERE id = ? AND payment_status = 'unpaid' AND status = 'pending'`,
    [paidAt || now, reference, payment.amount_cents, payment.currency, txnId, now, order.id],
  );

  if (Number(updateOrder.meta?.changes ?? 0) === 1) {
    await run(
      env.DB,
      `UPDATE payments
          SET status = 'success', channel = ?, provider_txn_id = ?, gateway_response = ?,
              card_brand = ?, card_last4 = ?, paid_at = ?, raw_json = ?,
              updated_at = datetime('now')
        WHERE id = ?`,
      [channel, txnId, gatewayResponse, cardBrand, cardLast4, paidAt || now, raw, payment.id],
    );
    // TODO: email/SMS receipt via notifyOrderPaid()
    void sendOrderEmail(env, {
      number: order.number,
      email: order.email,
      totalCents: Number(order.total_cents),
      currency: order.currency,
    }).catch(() => {});
    void touchContent(env).catch(() => {});
    return {
      status: "success",
      orderNumber: order.number,
      publicToken: order.public_token ?? undefined,
      source,
    };
  }

  // The guarded order update failed: paid by another reference, or cancelled/expired.
  const current = await getPaymentOrder(env, order.id);
  if (current && current.status === "cancelled" && current.cancel_reason === "payment_expired") {
    const restored = await reReserveStock(env, order.id);
    if (restored) {
      const reactivate = await run(
        env.DB,
        `UPDATE orders
            SET status = 'paid', payment_status = 'paid', paid_at = ?, cancel_reason = NULL,
                expires_at = NULL, payment_provider = 'paystack', payment_reference = ?,
                payment_amount_cents = ?, payment_currency = ?, paystack_transaction_id = ?,
                payment_verified_at = ?, updated_at = datetime('now')
          WHERE id = ? AND status = 'cancelled' AND payment_status = 'unpaid'`,
        [paidAt || now, reference, payment.amount_cents, payment.currency, txnId, now, order.id],
      );
      if (Number(reactivate.meta?.changes ?? 0) === 1) {
        await run(
          env.DB,
          `UPDATE payments
              SET status = 'success', channel = ?, provider_txn_id = ?, gateway_response = ?,
                  card_brand = ?, card_last4 = ?, paid_at = ?, raw_json = ?, updated_at = datetime('now')
            WHERE id = ?`,
          [channel, txnId, gatewayResponse, cardBrand, cardLast4, paidAt || now, raw, payment.id],
        );
        void sendOrderEmail(env, {
          number: order.number,
          email: order.email,
          totalCents: Number(order.total_cents),
          currency: order.currency,
        }).catch(() => {});
        void touchContent(env).catch(() => {});
        return {
          status: "success",
          orderNumber: order.number,
          publicToken: order.public_token ?? undefined,
          source,
        };
      }
    }
    await run(
      env.DB,
      `UPDATE payments
          SET status = 'success', duplicate = 1, flag_note = 'PAID_AFTER_CANCEL_NO_STOCK',
              channel = ?, provider_txn_id = ?, gateway_response = ?, paid_at = ?,
              raw_json = ?, updated_at = datetime('now')
        WHERE id = ?`,
      [channel, txnId, gatewayResponse, paidAt || now, raw, payment.id],
    );
    return {
      status: "success",
      orderNumber: order.number,
      duplicate: true,
      flag: "PAID_AFTER_CANCEL_NO_STOCK",
      source,
    };
  }

  // Already paid by another reference: flag for manual refund.
  await run(
    env.DB,
    `UPDATE payments
        SET status = 'success', duplicate = 1, flag_note = 'DUPLICATE_PAYMENT',
            channel = ?, provider_txn_id = ?, gateway_response = ?, paid_at = ?,
            raw_json = ?, updated_at = datetime('now')
      WHERE id = ?`,
    [channel, txnId, gatewayResponse, paidAt || now, raw, payment.id],
  );
  console.warn("[payments] duplicate payment", { reference, orderNumber });
  return {
    status: "success",
    orderNumber: order.number,
    publicToken: current?.public_token ?? undefined,
    duplicate: true,
    flag: "DUPLICATE_PAYMENT",
    source,
  };
}

/** Build guarded stock statements per order item. */
async function stockStatementsForOrder(
  env: AppEnv["Bindings"],
  orderId: number,
  mode: "restore" | "reserve",
): Promise<BatchStatement[]> {
  const items = await all<{ id: number; variant_id: number | null; qty: number }>(
    env.DB,
    "SELECT id, variant_id, qty FROM order_items WHERE order_id = ?",
    [orderId],
  );
  return items
    .filter((i) => i.variant_id != null)
    .map((i) =>
      mode === "restore"
        ? {
            sql: "UPDATE product_variants SET stock = stock + ? WHERE id = ?",
            params: [i.qty, i.variant_id],
          }
        : {
            sql: "UPDATE product_variants SET stock = stock - ? WHERE id = ? AND (track_stock = 0 OR stock >= ?)",
            params: [i.qty, i.variant_id, i.qty],
          },
    );
}

async function reReserveStock(env: AppEnv["Bindings"], orderId: number): Promise<boolean> {
  const statements = await stockStatementsForOrder(env, orderId, "reserve");
  if (!statements.length) return true;
  const results = await batch(env.DB, statements);
  return results.every((r) => Number(r.meta?.changes ?? 0) === 1);
}

/**
 * Cancel unpaid orders past their payment window and restore stock exactly once.
 * Called opportunistically from order creation, admin reads and diagnostics.
 */
export async function releaseExpiredOrders(env: AppEnv["Bindings"], limit = 25): Promise<number> {
  const expired = await all<{ id: number }>(
    env.DB,
    `SELECT id FROM orders
      WHERE status = 'pending' AND payment_status = 'unpaid'
        AND expires_at IS NOT NULL AND expires_at < datetime('now')
      LIMIT ?`,
    [limit],
  );
  let released = 0;
  for (const row of expired) {
    const cancel = await run(
      env.DB,
      `UPDATE orders
          SET status = 'cancelled', cancel_reason = 'payment_expired', updated_at = datetime('now')
        WHERE id = ? AND status = 'pending' AND payment_status = 'unpaid'`,
      [row.id],
    );
    if (Number(cancel.meta?.changes ?? 0) !== 1) continue;
    const statements = await stockStatementsForOrder(env, row.id, "restore");
    statements.push({
      sql: `UPDATE payments SET status = 'abandoned', updated_at = datetime('now')
             WHERE order_id = ? AND status IN ('initiated', 'pending')`,
      params: [row.id],
    });
    await batch(env.DB, statements);
    released += 1;
  }
  if (released) void touchContent(env).catch(() => {});
  return released;
}

/** Cancel an unpaid order from the admin and release its reserved stock once. */
export async function cancelAndReleaseOrder(
  env: AppEnv["Bindings"],
  orderId: number,
  reason = "admin_cancelled",
): Promise<boolean> {
  const cancel = await run(
    env.DB,
    `UPDATE orders
        SET status = 'cancelled', cancel_reason = ?, updated_at = datetime('now')
      WHERE id = ? AND status = 'pending' AND payment_status = 'unpaid'`,
    [reason, orderId],
  );
  if (Number(cancel.meta?.changes ?? 0) !== 1) return false;
  const statements = await stockStatementsForOrder(env, orderId, "restore");
  statements.push({
    sql: `UPDATE payments SET status = 'abandoned', updated_at = datetime('now')
           WHERE order_id = ? AND status IN ('initiated', 'pending')`,
    params: [orderId],
  });
  await batch(env.DB, statements);
  void touchContent(env).catch(() => {});
  return true;
}

/** Admin display helper — never exposes key values. */
export function maskedKeys(env: AppEnv["Bindings"]) {
  return {
    secretKey: maskKey(env.PAYSTACK_SECRET_KEY),
    publicKey: maskKey(env.PAYSTACK_PUBLIC_KEY),
    webhookSigningSecret: maskKey(
      env.PAYSTACK_WEBHOOK_SIGNING_SECRET || env.PAYSTACK_WEBHOOK_SECRET,
    ),
  };
}
