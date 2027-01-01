import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  initializePayment,
  readPendingOrder,
  readReference,
  verifyPayment,
  writeReference,
} from "../lib/payments";

const POLL_STEPS_MS = [2000, 3000, 5000, 8000, 10000, 10000, 10000, 10000, 10000, 10000];
const MAX_WAIT_MS = 120_000;

const BTN =
  "label inline-flex items-center justify-center border border-ink bg-ink px-6 py-4 text-paper hover:bg-graphite disabled:cursor-not-allowed disabled:bg-line disabled:text-stone";

/**
 * /checkout/payment — server verification and status page.
 * Polls with backoff while pending, for up to 2 minutes.
 */
export default function CheckoutPayment() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const reference = params.get("reference") || params.get("trxref") || readReference() || "";
  const [view, setView] = useState("verifying");
  const [orderNumber, setOrderNumber] = useState(null);
  const [expired, setExpired] = useState(false);
  const startedAt = useRef(0);
  const timer = useRef(null);
  const cancelled = useRef(false);
  const running = useRef(false);
  const attemptRef = useRef(0);
  const checkRef = useRef(null);

  const scheduleNext = useCallback(() => {
    const elapsed = Date.now() - startedAt.current;
    if (elapsed >= MAX_WAIT_MS) {
      setView("pending-timeout");
      return;
    }
    const delay = POLL_STEPS_MS[Math.min(attemptRef.current, POLL_STEPS_MS.length - 1)];
    attemptRef.current += 1;
    timer.current = setTimeout(() => {
      if (!cancelled.current) checkRef.current?.();
    }, delay);
  }, []);

  const check = useCallback(async () => {
    if (running.current) return;
    if (!reference) {
      setView("unknown");
      return;
    }
    running.current = true;
    try {
      const data = await verifyPayment(reference);
      if (cancelled.current) return;
      if (data.status === "success" && data.orderNumber && data.publicToken) {
        setOrderNumber(data.orderNumber);
        setView("success");
        navigate(
          `/checkout/success?order=${encodeURIComponent(data.orderNumber)}&t=${encodeURIComponent(data.publicToken)}`,
          { replace: true },
        );
        return;
      }
      if (data.status === "failed") {
        setView("failed");
        return;
      }
      if (data.status === "abandoned") {
        setView("abandoned");
        return;
      }
      if (data.status === "success") {
        // Paid but no token (should not happen): show success state without navigation.
        setOrderNumber(data.orderNumber);
        setView("success");
        return;
      }
      if (data.orderNumber) setOrderNumber(data.orderNumber);
      setView("pending");
      scheduleNext();
    } catch (err) {
      if (cancelled.current) return;
      if (err?.code === "ORDER_EXPIRED") {
        setExpired(true);
        setView("failed");
        return;
      }
      // Transient errors keep the waiting state until the timeout.
      setView("pending");
      scheduleNext();
    } finally {
      running.current = false;
    }
  }, [reference, navigate, scheduleNext]);

  useEffect(() => {
    checkRef.current = check;
    cancelled.current = false;
    startedAt.current = Date.now();
    attemptRef.current = 0;
    // Kick off the first verification after mount.
    const kickoff = setTimeout(() => {
      if (!cancelled.current) checkRef.current?.();
    }, 0);
    return () => {
      cancelled.current = true;
      clearTimeout(kickoff);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [check]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && !cancelled.current) {
        if (timer.current) clearTimeout(timer.current);
        check();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [check]);

  const checkAgain = () => {
    setView("verifying");
    startedAt.current = Date.now();
    attemptRef.current = 0;
    if (timer.current) clearTimeout(timer.current);
    check();
  };

  const tryAgain = async () => {
    const pending = readPendingOrder();
    if (!pending || !pending.publicToken) {
      navigate("/checkout");
      return;
    }
    setView("verifying");
    try {
      const attempt = await initializePayment(pending.number, pending.publicToken);
      writeReference(attempt.reference);
      if (attempt.accessCode) {
        const { loadPaystackInline } = await import("../lib/payments");
        try {
          const PaystackPop = await loadPaystackInline();
          const popup = new PaystackPop();
          popup.resumeTransaction(attempt.accessCode, {
            onSuccess: (tx) => {
              const ref = tx?.reference || tx?.trxref || attempt.reference;
              writeReference(ref);
              window.location.assign(`/checkout/payment?reference=${encodeURIComponent(ref)}`);
            },
            onCancel: () => setView("abandoned"),
            onError: () => window.location.assign(attempt.authorizationUrl),
          });
          return;
        } catch {
          /* fall through to redirect */
        }
      }
      window.location.assign(attempt.authorizationUrl);
    } catch (err) {
      if (err?.code === "ORDER_EXPIRED") {
        setExpired(true);
        setView("failed");
        return;
      }
      setView("failed");
    }
  };

  const startAgain = () => {
    navigate("/checkout");
  };

  return (
    <div className="mx-auto max-w-[620px] px-4 py-16 sm:px-6 sm:py-24">
      <div aria-live="polite">
        {view === "verifying" && (
          <div className="text-center">
            <span className="mx-auto mb-6 block h-6 w-6 animate-spin rounded-full border-2 border-line border-t-ink" />
            <p className="label mb-3 text-stone">Confirming your payment…</p>
            <h1 className="font-display text-[28px] font-extrabold uppercase tracking-tight">
              Please wait
            </h1>
            <p className="mt-4 text-[14px] leading-relaxed text-graphite">
              Please don&apos;t close this page. If you&apos;re paying with M-PESA, approve the
              prompt on your phone.
            </p>
          </div>
        )}

        {view === "pending" && (
          <div className="text-center">
            <span className="mx-auto mb-6 block h-6 w-6 animate-spin rounded-full border-2 border-line border-t-ink" />
            <p className="label mb-3 text-stone">Confirming your payment…</p>
            <p className="text-[14px] leading-relaxed text-graphite">
              Waiting for Paystack to confirm. If you&apos;re paying with M-PESA, approve the prompt
              on your phone.
            </p>
          </div>
        )}

        {view === "pending-timeout" && (
          <div>
            <p className="label mb-3 text-stone">Still waiting for confirmation</p>
            <h1 className="font-display text-[28px] font-extrabold uppercase tracking-tight">
              Payment not confirmed yet
            </h1>
            <p className="mt-4 text-[14px] leading-relaxed text-graphite">
              If money was deducted, your order will update automatically — you can also contact
              support with order {orderNumber ?? readPendingOrder()?.number ?? "—"}.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button type="button" className={BTN} onClick={checkAgain}>
                CHECK AGAIN
              </button>
              <Link to="/shop" className="label inline-flex items-center border border-line px-6 py-4 hover:border-ink">
                KEEP SHOPPING
              </Link>
            </div>
          </div>
        )}

        {(view === "failed" || view === "abandoned") && (
          <div>
            <p className="label mb-3 text-stone">Payment not completed</p>
            <h1 className="font-display text-[28px] font-extrabold uppercase tracking-tight">
              {expired ? "Your order expired" : "Payment not completed"}
            </h1>
            <p className="mt-4 text-[14px] leading-relaxed text-graphite">
              {expired
                ? "The payment window for this order has closed. Your bag is still saved — start again to place a new order."
                : "No money was taken. Your order is saved so you can try again."}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              {expired ? (
                <button type="button" className={BTN} onClick={startAgain}>
                  START AGAIN
                </button>
              ) : (
                <button type="button" className={BTN} onClick={tryAgain}>
                  TRY AGAIN
                </button>
              )}
              <Link to="/shop" className="label inline-flex items-center border border-line px-6 py-4 hover:border-ink">
                BACK TO CART
              </Link>
              <a
                href="mailto:hello@afreak.com"
                className="label inline-flex items-center border border-line px-6 py-4 hover:border-ink"
              >
                CONTACT SUPPORT
              </a>
            </div>
          </div>
        )}

        {view === "unknown" && (
          <div>
            <p className="label mb-3 text-stone">Payment status unknown</p>
            <h1 className="font-display text-[28px] font-extrabold uppercase tracking-tight">
              We couldn&apos;t find this payment
            </h1>
            <p className="mt-4 text-[14px] leading-relaxed text-graphite">
              Return to your bag and try again, or contact support if you were charged.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link to="/checkout" className={BTN}>
                BACK TO CHECKOUT
              </Link>
              <Link to="/shop" className="label inline-flex items-center border border-line px-6 py-4 hover:border-ink">
                CONTINUE SHOPPING
              </Link>
            </div>
          </div>
        )}

        {view === "success" && (
          <div className="text-center">
            <p className="label mb-3 text-stone">Payment confirmed</p>
            <h1 className="font-display text-[28px] font-extrabold uppercase tracking-tight">
              Thank you
            </h1>
          </div>
        )}
      </div>
    </div>
  );
}
