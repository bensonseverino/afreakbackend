/** Shared, idempotent payment finalisation for verify endpoint + webhook. */
import type { AppEnv } from "../env";
import { first, run } from "./db";
import type { PaystackTransaction } from "./paystack";
import { sendOrderEmail } from "./mail";

export type OrderPaymentRow = {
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
  paystack_transaction_id: number | null;
  paid_at: string | null;
};

export function findOrderByReference(env: AppEnv["Bindings"], reference: string) {
  return first<OrderPaymentRow>(
    env.DB,
    `SELECT id, number, email, status, payment_status, total_cents, currency,
            payment_provider, payment_reference, payment_amount_cents,
            payment_currency, paystack_transaction_id, paid_at
       FROM orders WHERE payment_reference = ?`,
    [reference],
  );
}

export function findOrderByNumber(env: AppEnv["Bindings"], number: string) {
  return first<OrderPaymentRow>(
    env.DB,
    `SELECT id, number, email, status, payment_status, total_cents, currency,
            payment_provider, payment_reference, payment_amount_cents,
            payment_currency, paystack_transaction_id, paid_at
       FROM orders WHERE number = ?`,
    [number],
  );
}

/** All four trusted checks must pass before an order can become paid. */
export function paymentMatchesOrder(order: OrderPaymentRow, txn: PaystackTransaction): boolean {
  if (!txn || txn.status !== "success") return false;
  if (!order.payment_reference || txn.reference !== order.payment_reference) return false;
  const trustedAmount = order.payment_amount_cents ?? order.total_cents;
  if (Number(txn.amount) !== Number(trustedAmount)) return false;
  const trustedCurrency = order.payment_currency ?? order.currency;
  if (String(txn.currency || "").toUpperCase() !== String(trustedCurrency).toUpperCase()) return false;
  return true;
}

/**
 * Atomically mark a verified order paid. Safe to call repeatedly: an order
 * that is already paid is never mutated or notified twice.
 */
export async function finalizePaidOrder(
  env: AppEnv["Bindings"],
  order: OrderPaymentRow,
  txn: PaystackTransaction,
): Promise<{ paid: boolean; alreadyPaid: boolean; number: string }> {
  if (!paymentMatchesOrder(order, txn)) {
    return { paid: false, alreadyPaid: false, number: order.number };
  }
  if (order.payment_status === "paid") {
    return { paid: true, alreadyPaid: true, number: order.number };
  }

  const now = new Date().toISOString();
  const result = await run(
    env.DB,
    `UPDATE orders
        SET status = 'paid', payment_status = 'paid',
            paystack_transaction_id = ?, payment_verified_at = ?,
            paid_at = ?, updated_at = datetime('now')
      WHERE id = ? AND payment_status <> 'paid'`,
    [txn.id ?? null, now, txn.paid_at || now, order.id],
  );
  const changed = Number(result.meta?.changes ?? 0) > 0;
  if (changed) {
    // Confirmation stub is fire-and-forget; only sent on the first transition.
    void sendOrderEmail(env, {
      number: order.number,
      email: order.email,
      totalCents: order.total_cents,
      currency: order.currency,
    }).catch(() => {});
  }
  return { paid: true, alreadyPaid: !changed, number: order.number };
}
