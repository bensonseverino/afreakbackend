import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api } from "../lib/api";
import { formatPrice, formatDateTime, formatDate } from "../lib/format";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  PageHeader,
  Select,
  Spinner,
  StatusDot,
  TextArea,
  TextInput,
  useToast,
} from "../components/ui";

const STATUSES = ["pending", "paid", "in_production", "shipped", "delivered", "cancelled", "refunded"];

function paymentBadge(o) {
  if (o.paymentStatus === "refunded") return { label: "REFUNDED", tone: "graphite" };
  if (o.paymentStatus === "paid") return { label: "PAID", tone: "ok" };
  if (o.cancelReason === "payment_expired" || o.status === "cancelled") {
    return { label: "EXPIRED", tone: "stone" };
  }
  const latest = o.payments?.[0];
  if (latest?.status === "failed") return { label: "FAILED", tone: "danger" };
  return { label: "UNPAID", tone: "warn" };
}

export default function OrderDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ status: "", trackingNumber: "", notes: "" });
  const [confirmCancel, setConfirmCancel] = useState(false);

  const order = useQuery({
    queryKey: ["admin-order", id],
    queryFn: () => api(`/admin/orders/${id}`).then((r) => r.data),
  });

  useEffect(() => {
    if (order.data) {
      setForm({
        status: order.data.status,
        trackingNumber: order.data.trackingNumber ?? "",
        notes: order.data.notes ?? "",
      });
    }
  }, [order.data]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin-order", id] });
    qc.invalidateQueries({ queryKey: ["admin-orders"] });
  };

  const save = useMutation({
    mutationFn: (body) => api(`/admin/orders/${id}`, { method: "PATCH", body }),
    onSuccess: () => {
      toast.push("Order updated");
      refresh();
    },
    onError: (e) => toast.push(e.message, "danger"),
  });

  const verifyNow = useMutation({
    mutationFn: () => api(`/admin/orders/${id}/verify-now`, { method: "POST" }).then((r) => r.data),
    onSuccess: (result) => {
      toast.push(
        result.status === "success"
          ? result.duplicate
            ? `Paid, but flagged: ${result.flag || "DUPLICATE"}`
            : "Payment verified — order is paid"
          : `Paystack status: ${result.status}`,
        result.flag ? "danger" : "ink",
      );
      refresh();
    },
    onError: (e) => toast.push(e.message, "danger"),
  });

  const cancelRelease = useMutation({
    mutationFn: () => api(`/admin/orders/${id}/cancel-release`, { method: "POST" }),
    onSuccess: () => {
      toast.push("Order cancelled and stock released");
      setConfirmCancel(false);
      refresh();
    },
    onError: (e) => {
      toast.push(e.message, "danger");
      setConfirmCancel(false);
    },
  });

  const resolveFlag = useMutation({
    mutationFn: (reference) =>
      api(`/admin/payments/${encodeURIComponent(reference)}/resolve`, { method: "POST" }),
    onSuccess: () => {
      toast.push("Flag marked resolved");
      refresh();
    },
    onError: (e) => toast.push(e.message, "danger"),
  });

  if (order.isLoading) return <Spinner />;
  if (!order.data) return null;
  const o = order.data;
  const payments = o.payments ?? [];
  const badge = paymentBadge(o);
  const needsAttention = payments.some((p) => p.duplicate || p.flagNote);
  const canCancel = o.status === "pending" && o.paymentStatus === "unpaid";

  return (
    <div>
      <PageHeader title={`Order ${o.number}`}>
        <Link to="/admin/orders" className="label text-stone hover:text-ink">
          ← All orders
        </Link>
        <Button onClick={() => save.mutate(form)} disabled={save.isPending}>
          Save changes
        </Button>
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div>
          {payments.length > 0 && (
            <Card className="mb-4">
              <div className="flex items-center justify-between border-b border-line px-5 py-3">
                <p className="label text-stone">Payment</p>
                <Badge tone={badge.tone}>{badge.label}</Badge>
                {needsAttention && <Badge tone="danger">NEEDS ATTENTION</Badge>}
              </div>
              {payments.map((p) => (
                <div key={p.id} className="border-b border-line px-5 py-4 last:border-0">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <StatusDot
                      tone={p.status === "success" ? "ok" : p.status === "failed" ? "danger" : "warn"}
                    />
                    <span className="font-medium">{p.status}</span>
                    <span className="text-stone">· {p.mode === "live" ? "LIVE" : "TEST"}</span>
                    {p.channel && <span className="text-stone">· {p.channel}</span>}
                    {p.summary && <span className="text-graphite">· {p.summary}</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-stone">
                    <span className="break-all font-mono">{p.reference}</span>
                    <button
                      type="button"
                      className="label text-ink underline"
                      onClick={() => {
                        navigator.clipboard?.writeText(p.reference).then(
                          () => toast.push("Reference copied"),
                          () => toast.push("Copy failed", "danger"),
                        );
                      }}
                    >
                      Copy
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-stone">
                    <span>Amount: {formatPrice(p.amountCents, p.currency)}</span>
                    {p.paidAt && <span>Paid: {formatDate(p.paidAt)}</span>}
                    {p.createdAt && <span>Started: {formatDateTime(p.createdAt)}</span>}
                  </div>
                  {p.gatewayResponse && (
                    <p className="mt-1 text-[12px] text-graphite">Gateway: {p.gatewayResponse}</p>
                  )}
                  {p.flagNote && (
                    <p className="mt-1 text-[12px] text-danger">
                      Flag: {p.flagNote}
                      {p.duplicate ? " (duplicate payment — refund in Paystack)" : ""}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-3">
                    {p.providerTxnId && (
                      <a
                        className="label text-ink underline"
                        href={`https://dashboard.paystack.com/#/transactions/${p.providerTxnId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        OPEN IN PAYSTACK
                      </a>
                    )}
                    {(p.duplicate || p.flagNote) && (
                      <button
                        type="button"
                        className="label text-ink underline"
                        onClick={() => resolveFlag.mutate(p.reference)}
                        disabled={resolveFlag.isPending}
                      >
                        MARK RESOLVED
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </Card>
          )}

          <Card className="mb-4">
            <div className="border-b border-line px-5 py-3">
              <p className="label text-stone">Items</p>
            </div>
            {o.items.map((it) => (
              <div key={it.id} className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 last:border-0">
                <div>
                  <p className="text-[14px] text-graphite">{it.name}</p>
                  <p className="text-[12px] text-stone">
                    {it.colorName} · {it.size} · ×{it.qty}
                  </p>
                  {it.print && (
                    <div className="mt-2 border border-line bg-mist p-2 text-[12px]">
                      <p className="label text-stone">Custom print</p>
                      <p className="text-graphite">Placement: {it.print.placement || "—"}</p>
                      {it.print.artworkKey && (
                        <a
                          className="label mt-1 inline-block text-ink underline"
                          href={`/api/admin/artwork/${String(it.print.artworkKey).replace(/^artwork\//, "")}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Download artwork
                        </a>
                      )}
                    </div>
                  )}
                </div>
                <span className="whitespace-nowrap text-[13px]">
                  {formatPrice(it.unitPriceCents * it.qty, o.currency)}
                </span>
              </div>
            ))}
          </Card>

          <Card className="p-5">
            <p className="label mb-3 text-stone">Totals</p>
            {[
              ["Subtotal", o.subtotalCents],
              ["Discount", -o.discountCents],
              ["Shipping", o.shippingCents],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between border-b border-line py-2 text-[13px]">
                <span className="text-graphite">{label}</span>
                <span>{formatPrice(value, o.currency)}</span>
              </div>
            ))}
            <div className="flex justify-between py-3 font-medium">
              <span>Total</span>
              <span>{formatPrice(o.totalCents, o.currency)}</span>
            </div>
            {o.promoCode && <p className="text-[12px] text-stone">Promo: {o.promoCode}</p>}
          </Card>
        </div>

        <div>
          <Card className="mb-4 p-5">
            <p className="label mb-3 text-stone">Payment actions</p>
            <div className="flex flex-col gap-2">
              <Button
                variant="outline"
                onClick={() => verifyNow.mutate()}
                disabled={verifyNow.isPending || payments.length === 0}
              >
                {verifyNow.isPending ? "Verifying…" : "VERIFY WITH PAYSTACK"}
              </Button>
              {canCancel && (
                <Button variant="danger" onClick={() => setConfirmCancel(true)} disabled={cancelRelease.isPending}>
                  CANCEL &amp; RELEASE STOCK
                </Button>
              )}
            </div>
            {o.expiresAt && o.status === "pending" && o.paymentStatus === "unpaid" && (
              <p className="mt-3 text-[12px] text-stone">
                Payment due by {formatDateTime(o.expiresAt)}
              </p>
            )}
            {o.cancelReason && (
              <p className="mt-2 text-[12px] text-stone">Cancel reason: {o.cancelReason}</p>
            )}
          </Card>

          <Card className="mb-4 p-5">
            <p className="label mb-3 text-stone">Manage</p>
            <Field label="Status" className="mb-3">
              <Select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.replace("_", " ")}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tracking number" className="mb-3">
              <TextInput
                value={form.trackingNumber}
                onChange={(e) => setForm((f) => ({ ...f, trackingNumber: e.target.value }))}
              />
            </Field>
            <Field label="Internal notes">
              <TextArea
                rows={3}
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </Field>
            <div className="mt-3 flex items-center gap-2 text-[12px] text-stone">
              <StatusDot tone={o.paymentStatus === "paid" ? "ok" : "warn"} />
              Payment: {o.paymentStatus}
              {o.paymentProvider ? ` · ${o.paymentProvider}` : ""}
              <button
                className="label text-ink underline"
                onClick={() => save.mutate({ paymentStatus: o.paymentStatus === "paid" ? "unpaid" : "paid" })}
              >
                Toggle
              </button>
            </div>
            {o.paymentReference && (
              <p className="mt-1 break-all font-mono text-[11px] text-stone">
                Ref: {o.paymentReference}
                {o.paidAt ? ` · paid ${formatDate(o.paidAt)}` : " · awaiting verification"}
              </p>
            )}
          </Card>

          <Card className="p-5">
            <p className="label mb-3 text-stone">Customer</p>
            <p className="text-[13px] text-graphite">{o.email}</p>
            {o.phone && <p className="text-[13px] text-stone">{o.phone}</p>}
            <div className="mt-3 text-[13px] text-graphite">
              <p>{o.address?.line1}</p>
              {o.address?.line2 && <p>{o.address.line2}</p>}
              <p>
                {o.address?.postalCode} {o.address?.city}
              </p>
              <p>{o.address?.country}</p>
            </div>
            <p className="mt-3 text-[12px] text-stone">Placed {formatDateTime(o.createdAt)}</p>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel order"
        message="Cancel this unpaid order and release its reserved stock? This cannot be undone."
        confirmLabel="Cancel & release"
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => cancelRelease.mutate()}
      />
    </div>
  );
}
