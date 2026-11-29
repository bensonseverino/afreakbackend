/** Server-only Paystack API helpers. Never expose the secret key. */
import type { AppEnv } from "../env";
import { ApiError } from "./http";

const API = "https://api.paystack.co";

export type PaystackTransaction = {
  id: number;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  channel?: string | null;
  paid_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

type PaystackResponse<T> = { status: boolean; message?: string; data: T };

function secret(env: AppEnv["Bindings"]): string {
  const value = env.PAYSTACK_SECRET_KEY;
  // Placeholder values from .env.example must never enable a payment attempt.
  if (!value || value.includes("REPLACE")) {
    throw new ApiError(503, "INTERNAL", "Payments are temporarily unavailable");
  }
  return value;
}

async function request<T>(env: AppEnv["Bindings"], path: string, init: RequestInit = {}): Promise<PaystackResponse<T>> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${secret(env)}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(503, "INTERNAL", "Payments are temporarily unavailable");
  }
  let body: PaystackResponse<T> | null = null;
  try {
    body = (await response.json()) as PaystackResponse<T>;
  } catch {
    body = null;
  }
  if (!response.ok || !body?.status) {
    // Log only non-sensitive diagnostics; never the secret or raw response.
    console.warn("[paystack] api error", { path, status: response.status, message: body?.message });
    throw new ApiError(502, "INTERNAL", "Payment provider is unavailable. Please try again.");
  }
  return body;
}

/** Fresh, unpredictable reference. Stored against the order before initialize. */
export function newPaymentReference(): string {
  const random = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(random).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `AFREAK-${hex.toUpperCase()}`;
}

export async function initializeTransaction(
  env: AppEnv["Bindings"],
  input: { email: string; amountCents: number; currency: string; reference: string; callbackUrl: string; orderNumber: string; orderId: number },
) {
  const body = await request<{ access_code: string; authorization_url: string; reference: string }>(
    env,
    "/transaction/initialize",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        amount: input.amountCents,
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: { orderNumber: input.orderNumber, orderId: input.orderId },
      }),
    },
  );
  if (!body.data?.access_code) {
    throw new ApiError(502, "INTERNAL", "Payment could not be started. Please try again.");
  }
  return body.data;
}

export async function verifyTransaction(env: AppEnv["Bindings"], reference: string): Promise<PaystackTransaction | null> {
  const body = await request<PaystackTransaction>(env, `/transaction/verify/${encodeURIComponent(reference)}`);
  return body.data ?? null;
}
