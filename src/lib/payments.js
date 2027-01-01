/**
 * Storefront payment helpers: config, public order summary, verification and
 * sessionStorage state. Never handles secret keys — the browser only receives
 * the Paystack access code and authorization URL.
 */
import { api } from "./api";

export const KEYS = {
  idem: "afreak.idem",
  pendingOrder: "afreak.pendingOrder",
  reference: "afreak.reference",
  purchase: "afreak.purchaseFired",
};

const INLINE_SCRIPT = "https://js.paystack.co/v2/inline.js";

function readJson(key) {
  if (typeof sessionStorage === "undefined") return null;
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage disabled */
  }
}

function removeKey(key) {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* storage disabled */
  }
}

export function randomKey(prefix = "idem") {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function" &&
    typeof isSecureContext !== "undefined" &&
    isSecureContext
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${Date.now()}-${hex}`;
}

/**
 * One Idempotency-Key per checkout attempt. The key is tied to a fingerprint of
 * the cart + contact email so editing the cart starts a fresh order.
 */
export function idempotencyKeyFor(fingerprint) {
  const stored = readJson(KEYS.idem);
  if (stored && stored.fingerprint === fingerprint && stored.key) return stored.key;
  const key = randomKey();
  writeJson(KEYS.idem, { key, fingerprint });
  return key;
}

export function clearPaymentSession() {
  removeKey(KEYS.pendingOrder);
  removeKey(KEYS.reference);
  removeKey(KEYS.idem);
}

export function readPendingOrder() {
  const value = readJson(KEYS.pendingOrder);
  if (!value || !value.number) return null;
  return value;
}

export function writePendingOrder(order) {
  writeJson(KEYS.pendingOrder, order);
}

export function writeReference(reference) {
  writeJson(KEYS.reference, reference);
}

export function readReference() {
  const value = readJson(KEYS.reference);
  return typeof value === "string" ? value : null;
}

export function getPaymentConfig() {
  return api("/payments/config").then((r) => r.data);
}

export async function initializePayment(orderNumber, token) {
  const r = await api("/payments/paystack/initialize", {
    method: "POST",
    body: { orderNumber, token },
  });
  return r.data;
}

export async function verifyPayment(reference) {
  const r = await api("/payments/paystack/verify", {
    method: "POST",
    body: { reference },
  });
  return r.data;
}

export async function getPublicOrder(orderNumber, token) {
  const r = await api(
    `/orders/${encodeURIComponent(orderNumber)}/public?token=${encodeURIComponent(token)}`,
  );
  return r.data;
}

/** Load the Paystack InlineJS v2 CDN script once. Resolves to `window.PaystackPop`. */
export function loadPaystackInline() {
  if (typeof window === "undefined") return Promise.reject(new Error("No browser"));
  if (window.PaystackPop) return Promise.resolve(window.PaystackPop);
  if (window.__afreakPaystackPromise) return window.__afreakPaystackPromise;
  window.__afreakPaystackPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${INLINE_SCRIPT}"]`);
    const onLoad = () => {
      if (window.PaystackPop) resolve(window.PaystackPop);
      else reject(new Error("Paystack script did not expose PaystackPop"));
    };
    if (existing) {
      existing.addEventListener("load", onLoad, { once: true });
      existing.addEventListener("error", () => reject(new Error("Paystack script failed")), {
        once: true,
      });
      return;
    }
    const script = document.createElement("script");
    script.src = INLINE_SCRIPT;
    script.async = true;
    script.onload = onLoad;
    script.onerror = () => {
      window.__afreakPaystackPromise = null;
      reject(new Error("Paystack script failed"));
    };
    document.head.appendChild(script);
  });
  return window.__afreakPaystackPromise;
}

export function acceptedMethodsText(channels) {
  if (!channels || !channels.length) return "M-PESA · Cards";
  const labels = channels.map((c) => {
    if (c === "mobile_money") return "M-PESA";
    if (c === "card") return "Cards";
    if (c === "bank_transfer") return "Bank transfer";
    if (c === "bank") return "Bank";
    if (c === "apple_pay") return "Apple Pay";
    if (c === "google_pay") return "Google Pay";
    return c.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
  });
  return [...new Set(labels)].join(" · ");
}
