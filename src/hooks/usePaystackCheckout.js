import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import {
  clearPaymentSession,
  idempotencyKeyFor,
  initializePayment,
  loadPaystackInline,
  readPendingOrder,
  writePendingOrder,
  writeReference,
} from "../lib/payments";

const ORDER_TIME_KEY = "afreak.pendingOrderTime";

function readOrderTime() {
  try {
    const raw = sessionStorage.getItem(ORDER_TIME_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function isExpired(order) {
  if (!order?.expiresAt) return false;
  const ts = Date.parse(`${String(order.expiresAt).replace(" ", "T")}Z`);
  if (Number.isNaN(ts)) return false;
  return ts < Date.now();
}

/**
 * Checkout payment state machine:
 * idle → creatingOrder → initializing → popupOpen → redirecting|verifying
 *      → success | failed | cancelled | expired
 *
 * The client never marks an order paid. It only navigates to /checkout/payment,
 * which verifies with the server and polls while pending.
 */
export function usePaystackCheckout() {
  const navigate = useNavigate();
  const [state, setState] = useState("idle");
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const pendingRef = useRef(readPendingOrder());
  const orderTimeRef = useRef(readOrderTime());
  const lastPayloadRef = useRef(null);
  const popupRef = useRef(null);

  const setPending = useCallback((order, meta) => {
    pendingRef.current = order;
    orderTimeRef.current = meta;
    if (order) writePendingOrder(order);
  }, []);

  // Restore any previous timestamps map (orderNumber → expiresAt) for windows.
  useEffect(() => {
    if (orderTimeRef.current == null) {
      orderTimeRef.current = {};
      try {
        sessionStorage.setItem(ORDER_TIME_KEY, JSON.stringify(orderTimeRef.current));
      } catch {
        /* ignore */
      }
    }
  }, []);

  const releaseScroll = useCallback(() => {
    try {
      document.body.style.overflow = "";
    } catch {
      /* ignore */
    }
  }, []);

  const openPopup = useCallback(
    async (attempt, fallbackOrder) => {
      setState("popupOpen");
      try {
        document.body.style.overflow = "hidden";
      } catch {
        /* ignore */
      }
      const fail = () => {
        releaseScroll();
        setState("redirecting");
        window.location.assign(attempt.authorizationUrl);
      };
      let PaystackPop;
      try {
        PaystackPop = await loadPaystackInline();
      } catch {
        fail();
        return;
      }
      try {
        const popup = new PaystackPop();
        popupRef.current = popup;
        const handlers = {
          onSuccess: (tx) => {
            releaseScroll();
            setState("verifying");
            const reference = tx?.reference || tx?.trxref || attempt.reference;
            writeReference(reference);
            navigate(`/checkout/payment?reference=${encodeURIComponent(reference)}`);
          },
          onCancel: () => {
            releaseScroll();
            popupRef.current = null;
            setState("cancelled");
            setNotice(
              `Payment not completed. Your order is saved${
                fallbackOrder?.expiresAt ? " for a limited time" : ""
              }.`,
            );
          },
          onError: () => {
            releaseScroll();
            popupRef.current = null;
            fail();
          },
        };
        // resumeTransaction opens the popup for a server-initialized access code.
        if (typeof popup.resumeTransaction === "function") {
          popup.resumeTransaction(attempt.accessCode, handlers);
        } else if (typeof popup.newTransaction === "function") {
          // Fallback for versions without resumeTransaction: rely on redirect.
          fail();
        } else {
          fail();
        }
      } catch {
        fail();
      }
    },
    [navigate, releaseScroll],
  );

  const initialize = useCallback(
    async (order) => {
      setState("initializing");
      setError(null);
      setNotice(null);
      try {
        const attempt = await initializePayment(order.number, order.publicToken);
        writeReference(attempt.reference);
        await openPopup(attempt, order);
      } catch (err) {
        if (err?.code === "ORDER_EXPIRED") {
          setState("expired");
          setNotice("Your order expired. Start again — your bag is still here.");
          clearPaymentSession();
          pendingRef.current = null;
          return;
        }
        if (err?.code === "ORDER_ALREADY_PAID") {
          setState("verifying");
          navigate("/checkout/payment");
          return;
        }
        if (err?.code === "PAYSTACK_CURRENCY_UNSUPPORTED" || err?.code === "PAYMENTS_UNAVAILABLE") {
          setState("failed");
          setError("Payments are temporarily unavailable. Please try again shortly.");
          return;
        }
        setState("failed");
        setError(err?.message || "Could not start payment. Please try again.");
      }
    },
    [navigate, openPopup],
  );

  /**
   * Create the pending order (idempotent per fingerprint) and open the payment
   * popup. `payload` is the POST /api/orders body without `paymentMethod`.
   */
  const pay = useCallback(
    async ({ payload, fingerprint }) => {
      setError(null);
      setNotice(null);
      lastPayloadRef.current = { payload, fingerprint };
      setState("creatingOrder");
      try {
        const key = idempotencyKeyFor(fingerprint);
        const response = await api("/orders", {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: { ...payload, paymentMethod: "paystack" },
        });
        const data = response.data;
        const order = {
          number: data.number,
          publicToken: data.publicToken,
          expiresAt: data.expiresAt,
          email: data.email,
          totalCents: data.totalCents,
          currency: data.currency,
        };
        setPending(order, order.expiresAt);
        await initialize(order);
      } catch (err) {
        if (err?.code === "ORDER_EXPIRED") {
          setState("expired");
          setNotice("Your order expired. Start again — your bag is still here.");
          clearPaymentSession();
          return;
        }
        setState("failed");
        setError(err?.message || "Could not place the order.");
      }
    },
    [initialize, setPending],
  );

  /** Try again on the same pending order (new Paystack reference). */
  const retry = useCallback(async () => {
    const existing = pendingRef.current ?? readPendingOrder();
    if (existing && !isExpired(existing) && existing.publicToken) {
      await initialize(existing);
      return;
    }
    if (existing && isExpired(existing)) {
      setState("expired");
      setNotice("Your order expired. Start again — your bag is still here.");
      clearPaymentSession();
      pendingRef.current = null;
      return;
    }
    const last = lastPayloadRef.current;
    if (last) {
      await pay(last);
      return;
    }
    setState("idle");
  }, [initialize, pay]);

  const reset = useCallback(() => {
    releaseScroll();
    setState("idle");
    setError(null);
    setNotice(null);
  }, [releaseScroll]);

  useEffect(() => () => releaseScroll(), [releaseScroll]);

  const busy = state === "creatingOrder" || state === "initializing" || state === "popupOpen" || state === "verifying" || state === "redirecting";

  return { state, busy, error, notice, pay, retry, reset };
}
