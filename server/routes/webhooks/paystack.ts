import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { run } from "../../lib/db";
import { verifyTransaction, type PaystackTransaction } from "../../lib/paystack";
import { finalizePaidOrder, findOrderByReference } from "../../lib/orderPayment";
import { verifyPaystackSignature, verifyLegacyPaystackSignature } from "../../../shared/paystackSignature.js";

const app = new Hono<AppEnv>();
const MAX_BYTES = 64 * 1024;

function unauthorized() {
  return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid signature" } }), {
    status: 401,
    headers: { "Content-Type": "application/json" },
  });
}

async function fingerprint(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * POST /api/webhooks/paystack
 * Signature is checked against the RAW bytes before any JSON parsing.
 * `charge.success` is the only event that can finalise an order, and only
 * after a server-side verify call confirms amount/currency/reference.
 */
app.post("/paystack", async (c) => {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_BYTES) return unauthorized();

  const raw = new Uint8Array(await c.req.raw.arrayBuffer());
  if (raw.byteLength > MAX_BYTES) return unauthorized();

  const currentHeader = c.req.header("Paystack-Signature");
  let verified = false;
  if (currentHeader) {
    const result = await verifyPaystackSignature(raw, currentHeader, {
      webhookSecret: c.env.PAYSTACK_WEBHOOK_SECRET,
    });
    verified = result.ok;
  } else {
    verified = (await verifyLegacyPaystackSignature(raw, c.req.header("x-paystack-signature"), c.env.PAYSTACK_SECRET_KEY)).ok;
  }
  if (!verified) return unauthorized();

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return new Response(null, { status: 400 });
  }

  const eventId = String(event.id ?? (await fingerprint(raw))).slice(0, 200);
  const eventType = String(event.event ?? "unknown").slice(0, 80);
  const data = (event.data ?? {}) as Record<string, unknown>;
  const reference = String(data.reference ?? "").slice(0, 100);

  // Idempotent ledger: a replayed delivery must not finalise twice.
  const inserted = await run(
    c.env.DB,
    `INSERT OR IGNORE INTO webhook_events (id, provider, type, subject_id, received_at, result)
     VALUES (?, 'paystack', ?, ?, datetime('now'), 'received')`,
    [eventId, eventType, reference || null],
  );
  if (Number(inserted.meta?.changes ?? 0) === 0) {
    return c.json({ received: true, duplicate: true });
  }

  try {
    if (eventType === "charge.success" && reference) {
      const order = await findOrderByReference(c.env, reference);
      if (order && order.payment_status !== "paid") {
        // High assurance: re-verify from Paystack before changing the order.
        let transaction: PaystackTransaction | null = null;
        try {
          transaction = await verifyTransaction(c.env, reference);
        } catch {
          // Temporary provider failure: let Paystack retry this delivery.
          await run(c.env.DB, "UPDATE webhook_events SET result = ? WHERE id = ?", ["retry", eventId]);
          return new Response(null, { status: 500 });
        }
        if (transaction) {
          const result = await finalizePaidOrder(c.env, order, transaction);
          await run(c.env.DB, "UPDATE webhook_events SET result = ? WHERE id = ?", [
            result.paid ? (result.alreadyPaid ? "duplicate" : "paid") : "mismatch",
            eventId,
          ]);
        }
      }
    }
    return c.json({ received: true });
  } catch {
    await run(c.env.DB, "UPDATE webhook_events SET result = ? WHERE id = ?", ["error", eventId]);
    return new Response(null, { status: 500 });
  }
});

export default app;
