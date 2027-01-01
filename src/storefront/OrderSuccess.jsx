import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { clearPaymentSession, getPublicOrder, KEYS } from "../lib/payments";
import { formatPrice } from "../lib/format";
import { useCart, useStore } from "./context";

/** /checkout/success?order=AF-…&t=<public token> — public order summary. */
export default function OrderSuccess() {
  const [params] = useSearchParams();
  const orderNumber = params.get("order") || "";
  const token = params.get("t") || "";
  const cart = useCart();
  const { currency, locale } = useStore();
  const cleared = useRef(false);

  const order = useQuery({
    queryKey: ["public-order", orderNumber, token],
    queryFn: () => getPublicOrder(orderNumber, token),
    enabled: Boolean(orderNumber && token),
    retry: 1,
  });

  // Clear the cart and checkout session once the order is loaded.
  useEffect(() => {
    if (!order.data || cleared.current) return;
    cleared.current = true;
    cart.clear();
    clearPaymentSession();
    try {
      if (!sessionStorage.getItem(KEYS.purchase)) {
        sessionStorage.setItem(
          KEYS.purchase,
          JSON.stringify({ order: order.data.number, value: order.data.totalCents, currency: order.data.currency }),
        );
        if (typeof window !== "undefined" && typeof window.fbq === "function") {
          window.fbq("track", "Purchase", {
            value: order.data.totalCents / 100,
            currency: order.data.currency,
          });
        }
      }
    } catch {
      /* storage disabled */
    }
  }, [order.data, cart]);

  if (order.isLoading) {
    return (
      <div className="mx-auto max-w-[620px] px-4 py-20 sm:px-6">
        <p className="label text-stone">Loading your order…</p>
      </div>
    );
  }

  if (!order.data) {
    return (
      <div className="mx-auto max-w-[620px] px-4 py-20 sm:px-6">
        <p className="label mb-3 text-stone">Order confirmation</p>
        <h1 className="font-display text-[30px] font-extrabold uppercase tracking-tight">
          Thank you
        </h1>
        <p className="mt-4 text-[14px] leading-relaxed text-graphite">
          Your payment is being confirmed. Please check your email for your receipt and order
          details.
        </p>
        <Link to="/shop" className="label mt-8 inline-block bg-ink px-6 py-4 text-paper hover:bg-graphite">
          Keep shopping
        </Link>
      </div>
    );
  }

  const o = order.data;
  const paid = o.paymentStatus === "paid";

  return (
    <div className="mx-auto max-w-[720px] px-4 py-14 sm:px-6 sm:py-20">
      <p className="label mb-3 text-stone">{paid ? "Payment confirmed" : "Order received"}</p>
      <h1 className="font-display text-[30px] font-extrabold uppercase tracking-tight sm:text-[36px]">
        Thank you
      </h1>
      <p className="mt-4 text-[14px] leading-relaxed text-graphite">
        Order <span className="text-ink">{o.number}</span>{" "}
        {paid ? "is confirmed." : "is awaiting confirmation."} A receipt is on its way to{" "}
        {o.email || "your email"}.
      </p>

      <div className="mt-8 border border-line">
        <div className="border-b border-line px-5 py-3">
          <p className="label text-stone">Items</p>
        </div>
        {(o.items ?? []).map((item) => (
          <div key={item.id} className="flex items-start justify-between gap-4 border-b border-line px-5 py-3 last:border-0">
            <div className="min-w-0">
              <p className="text-[13px] text-graphite">{item.name}</p>
              <p className="text-[12px] text-stone">
                {[item.colorName, item.size].filter(Boolean).join(" · ")} · Qty {item.qty}
              </p>
            </div>
            <span className="whitespace-nowrap text-[13px] tabular-nums">
              {formatPrice(item.unitPriceCents * item.qty, o.currency || currency, locale)}
            </span>
          </div>
        ))}
        <div className="flex justify-between border-t border-line px-5 py-3 text-[15px] font-medium">
          <span>Total</span>
          <span className="tabular-nums">
            {formatPrice(o.totalCents, o.currency || currency, locale)}
          </span>
        </div>
        {o.payment?.summary && (
          <div className="flex justify-between border-t border-line px-5 py-3 text-[13px]">
            <span className="text-graphite">Paid with</span>
            <span>{o.payment.summary}</span>
          </div>
        )}
        {o.payment?.mode === "test" && (
          <div className="border-t border-line px-5 py-2 text-[11px] text-stone">
            TEST MODE — no real money was charged.
          </div>
        )}
      </div>

      <div className="mt-8 flex flex-wrap gap-3">
        <Link to="/shop" className="label inline-block bg-ink px-6 py-4 text-paper hover:bg-graphite">
          Keep shopping
        </Link>
        <a
          href="mailto:hello@afreak.com"
          className="label inline-block border border-line px-6 py-4 hover:border-ink"
        >
          Contact support
        </a>
      </div>
    </div>
  );
}
