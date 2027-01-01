/** Server-only Paystack API client + dev-only mock gateway. Never expose secrets. */
import type { AppEnv } from "../env";
import { ApiError } from "./http";
import { inspectPaystackConfig, isLocalSiteUrl, isPlaceholder } from "./paystackConfig";
import { makeReference } from "./reference";

const API = "https://api.paystack.co";
const TIMEOUT_MS = 15_000;

export type PaystackTransaction = {
  id: number;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  channel?: string | null;
  gateway_response?: string | null;
  paid_at?: string | null;
  authorization?: {
    channel?: string | null;
    card_brand?: string | null;
    last4?: string | null;
    [key: string]: unknown;
  } | null;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
};

export type InitializeInput = {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  channels?: string[];
  metadata?: Record<string, unknown>;
};

export type InitializeResult = {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
};

type PaystackResponse<T> = { status: boolean; message?: string; data: T };

export function paystackError(status: number, message?: string): ApiError {
  const text = String(message ?? "");
  if (status === 401 || /invalid key|authorization/i.test(text)) {
    return new ApiError(502, "PAYSTACK_AUTH", "Payments are temporarily unavailable");
  }
  if (/currency|not supported|unsupported/i.test(text)) {
    return new ApiError(502, "PAYSTACK_CURRENCY_UNSUPPORTED", "Payments are temporarily unavailable");
  }
  if (status === 400 || /reference|amount|email/i.test(text)) {
    return new ApiError(502, "PAYSTACK_INVALID", "Payments are temporarily unavailable");
  }
  return new ApiError(502, "PAYSTACK_UNAVAILABLE", "Payment provider is unavailable. Please try again.");
}

function getSecret(env: AppEnv["Bindings"]): string {
  const value = env.PAYSTACK_SECRET_KEY?.trim() ?? "";
  if (!value || isPlaceholder(value)) {
    throw new ApiError(503, "PAYMENTS_UNAVAILABLE", "Payments are temporarily unavailable");
  }
  return value;
}

/** Only allowed when PAYSTACK_MOCK=1, mode=test and SITE_URL is localhost. */
export function mockEnabled(env: AppEnv["Bindings"]): boolean {
  return inspectPaystackConfig(env).mock;
}

/* ---------------------------------------------------------------- dev mock */

export type MockOutcome = "success" | "failed" | "abandoned" | "pending-then-success" | "pending";

type MockTxn = {
  email: string;
  amount: number;
  currency: string;
  reference: string;
  outcome: MockOutcome;
  verifyCalls: number;
  id: number;
  authorizationUrl: string;
  accessCode: string;
};

// In-memory per isolate; sufficient for local dev and automated tests.
const mockTransactions = new Map<string, MockTxn>();
let mockId = 1;

function resolveMockOutcome(env: AppEnv["Bindings"], header: string | null): MockOutcome {
  const value = header || env.PAYSTACK_MOCK_OUTCOME || "success";
  const allowed: MockOutcome[] = ["success", "failed", "abandoned", "pending-then-success", "pending"];
  return allowed.includes(value as MockOutcome) ? (value as MockOutcome) : "success";
}

function mockInitialize(env: AppEnv["Bindings"], input: InitializeInput, header: string | null): InitializeResult {
  const id = mockId++;
  const accessCode = `mock_access_${input.reference}`;
  const authorizationUrl = `https://checkout.paystack.com/mock/${encodeURIComponent(accessCode)}`;
  mockTransactions.set(input.reference, {
    email: input.email,
    amount: input.amountMinor,
    currency: input.currency,
    reference: input.reference,
    outcome: resolveMockOutcome(env, header),
    verifyCalls: 0,
    id,
    authorizationUrl,
    accessCode,
  });
  return { authorizationUrl, accessCode, reference: input.reference };
}

function mockVerify(reference: string): PaystackTransaction | null {
  const txn = mockTransactions.get(reference);
  if (!txn) return null;
  txn.verifyCalls += 1;
  let status: string = txn.outcome;
  if (txn.outcome === "pending-then-success") {
    status = txn.verifyCalls === 1 ? "ongoing" : "success";
  }
  return {
    id: txn.id,
    reference: txn.reference,
    status,
    amount: txn.amount,
    currency: txn.currency,
    channel: "card",
    gateway_response: status === "success" ? "Approved" : "Mock outcome",
    paid_at: status === "success" ? new Date().toISOString() : null,
    authorization: { channel: "card", card_brand: "visa", last4: "4081" },
  };
}

/* ------------------------------------------------------------- real gateway */

async function request<T>(
  env: AppEnv["Bindings"],
  path: string,
  init: RequestInit = {},
): Promise<PaystackResponse<T>> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${getSecret(env)}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "PAYSTACK_UNAVAILABLE", "Payment provider is unavailable. Please try again.");
  }
  let body: PaystackResponse<T> | null = null;
  try {
    body = (await response.json()) as PaystackResponse<T>;
  } catch {
    body = null;
  }
  if (!response.ok || !body?.status) {
    // Log only non-sensitive diagnostics; never the secret or raw response body.
    console.warn("[paystack] api error", { path, status: response.status, message: body?.message });
    throw paystackError(response.status, body?.message);
  }
  return body;
}

/** Public client API (spec 5.2). */
export async function initialize(
  env: AppEnv["Bindings"],
  input: InitializeInput,
  mockOutcomeHeader?: string | null,
): Promise<InitializeResult> {
  if (mockEnabled(env)) return mockInitialize(env, input, mockOutcomeHeader ?? null);

  const body = await request<{ access_code: string; authorization_url: string; reference: string }>(
    env,
    "/transaction/initialize",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callbackUrl,
        ...(input.channels?.length ? { channels: input.channels } : {}),
        metadata: input.metadata,
      }),
    },
  );
  if (!body.data?.access_code) {
    throw new ApiError(502, "PAYSTACK_UNAVAILABLE", "Payment could not be started. Please try again.");
  }
  return {
    authorizationUrl: body.data.authorization_url,
    accessCode: body.data.access_code,
    reference: body.data.reference,
  };
}

export async function verify(env: AppEnv["Bindings"], reference: string): Promise<PaystackTransaction | null> {
  if (mockEnabled(env)) return mockVerify(reference);
  const body = await request<PaystackTransaction>(env, `/transaction/verify/${encodeURIComponent(reference)}`);
  return body.data ?? null;
}

/** Diagnostic ping: GET /transaction?perPage=1 (200 = key valid). */
export async function ping(env: AppEnv["Bindings"]): Promise<{ ok: boolean; errorCode?: string }> {
  try {
    await request<unknown[]>(env, "/transaction?perPage=1");
    return { ok: true };
  } catch (error) {
    return { ok: false, errorCode: error instanceof ApiError ? error.code : "PAYSTACK_UNAVAILABLE" };
  }
}

/* ------------------------------------------------- legacy wrapper exports */

export function newPaymentReference(orderNumber = "AFREAK"): string {
  return makeReference(orderNumber);
}

export async function initializeTransaction(
  env: AppEnv["Bindings"],
  input: {
    email: string;
    amountCents: number;
    currency: string;
    reference: string;
    callbackUrl: string;
    orderNumber: string;
    orderId: number;
  },
) {
  const result = await initialize(env, {
    email: input.email,
    amountMinor: input.amountCents,
    currency: input.currency,
    reference: input.reference,
    callbackUrl: input.callbackUrl,
    metadata: { order_id: input.orderId, order_number: input.orderNumber },
  });
  return { access_code: result.accessCode, authorization_url: result.authorizationUrl, reference: result.reference };
}

export async function verifyTransaction(env: AppEnv["Bindings"], reference: string) {
  return verify(env, reference);
}

export function isLocalhostEnv(env: AppEnv["Bindings"]): boolean {
  return isLocalSiteUrl(env.SITE_URL);
}
