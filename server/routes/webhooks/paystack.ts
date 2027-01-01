import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { run } from "../../lib/db";
import { finalizePaidOrder, recordPaymentEvent } from "../../lib/payments";
import { verifyPaystackWebhook } from "../../lib/paystackSig";

const app = new Hono<AppEnv>();
const MAX_BYTES = 64 * 1024;

function unauthorized() {
  return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid signature" } }), {
    status: 401,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Defensive redirect (spec 0A): a browser GET reaching the webhook URL (e.g.
 * an old dashboard callback setting) must never be processed as a webhook.
 */
app.get("/paystack", (c) => {
  const query = c.req.raw.url.split("?")[1] ?? "";
  const location = `/checkout/payment${query ? `?${query}` : ""}`;
  return c.redirect(location, 302);
});

/**
 * POST /api/webhooks/paystack
 * Signature is checked against RAW bytes before any JSON parsing. Returns 200
 * fast and processes inside waitUntil; duplicate deliveries are idempotent.
 */
app.post("/paystack", async (c) => {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_BYTES) return unauthorized();

  const raw = new Uint8Array(await c.req.raw.arrayBuffer());
  if (raw.byteLength > MAX_BYTES) return unauthorized();

  const verified = await verifyPaystackWebhook(raw, c.req.raw.headers, c.env);
  if (!verified) {
    console.warn("[webhooks/paystack] invalid_signature");
    return unauthorized();
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return new Response(null, { status: 400 });
  }

  const data = (payload.data && typeof payload.data === "object"
    ? (payload.data as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const event = String(payload.event ?? "unknown").slice(0, 80);
  const reference = String(data.reference ?? "").slice(0, 100);
  const txnId = data.id != null ? String(data.id) : "";
  const eventKey = `${event}:${txnId || reference || "no-id"}`;

  c.executionCtx.waitUntil(
    processEvent(c.env, { eventKey, event, reference, data }).catch((error) => {
      console.error("[webhooks/paystack] processing failed", {
        event,
        reference,
        code: error instanceof Error ? error.name : "UNKNOWN",
      });
    }),
  );

  return c.json({ received: true }, 200);
});

/** HEAD/PUT/DELETE/etc. → 405; GET is handled above. */
app.all("/paystack", (c) => c.json({ error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } }, 405));

async function processEvent(
  env: AppEnv["Bindings"],
  input: { eventKey: string; event: string; reference: string; data: Record<string, unknown> },
) {
  const { eventKey, event, reference, data } = input;
  const inserted = await run(
    env.DB,
    `INSERT OR IGNORE INTO payment_events (event_key, event, reference, status, received_at)
     VALUES (?, ?, ?, 'received', datetime('now'))`,
    [eventKey, event, reference || null],
  );
  if (Number(inserted.meta?.changes ?? 0) === 0) return; // duplicate delivery

  try {
    if (event === "charge.success" && reference) {
      const result = await finalizePaidOrder(env, reference, "webhook");
      await recordPaymentEvent(env, {
        eventKey,
        event,
        reference,
        status: result.status === "unknown" ? "ignored" : "processed",
      });
      return;
    }

    // Refund/dispute events update payment state for admin visibility (phase 2 handles full refunds).
    if (
      event.startsWith("refund.") ||
      event.startsWith("charge.dispute.")
    ) {
      const refundStatus =
        event === "refund.processed" || event === "refund.successful"
          ? "refunded"
          : event === "refund.failed"
            ? "failed"
            : null;
      if (refundStatus && reference) {
        await run(
          env.DB,
          `UPDATE payments SET status = ?, flag_note = ?, updated_at = datetime('now')
            WHERE reference = ?`,
          [refundStatus === "refunded" ? "refunded" : "success", event, reference],
        );
        if (refundStatus === "refunded") {
          await run(
            env.DB,
            `UPDATE orders SET payment_status = 'refunded', status = 'refunded', updated_at = datetime('now')
              WHERE payment_reference = ?`,
            [reference],
          );
        }
      }
      await recordPaymentEvent(env, { eventKey, event, reference, status: "processed" });
      return;
    }

    await recordPaymentEvent(env, { eventKey, event, reference, status: "ignored" });
  } catch (error) {
    await recordPaymentEvent(env, {
      eventKey,
      event,
      reference,
      status: "failed",
      error: error instanceof Error ? error.message : "processing error",
    });
  }
}

export default app;
