# Paystack test-mode integration

Payments are **test mode only**. No live keys are used anywhere. The existing
cart, checkout UI, quote calculation, order system, admin and D1 schema are
reused; no parallel order system was created.

## What is implemented

**Backend (Hono Pages Functions, D1)**
- `POST /api/payments/paystack/initialize` — loads the existing **pending**
  order, uses its server-calculated `total_cents` (KES), generates and stores an
  unpredictable reference, calls Paystack `transaction/initialize`, and returns
  only `{accessCode, reference, orderNumber, amountCents, currency}`.
- `GET /api/payments/paystack/verify/:reference` — calls Paystack
  `transaction/verify`, then requires `status === success`, exact reference,
  exact minor-unit amount and exact currency before marking the order paid.
  Pending/unavailable verification keeps the order unpaid and is safe to retry.
- `GET /api/payments/paystack/status/:orderNumber?email=…` — safe resume check.
- `GET /api/payments/paystack/config` — readiness flag; the storefront only
  shows the Paystack option when a server secret is configured. Never returns a
  secret.
- `POST /api/webhooks/paystack` — verifies the raw body with the current
  timestamped `Paystack-Signature` header (HMAC-SHA512 over `t.rawBody`, 300s
  tolerance, every `v1` checked, constant-time compare). Falls back to the
  legacy `x-paystack-signature` only when the new header is absent. Deduplicates
  via `webhook_events`, then re-verifies `charge.success` before finalisation.
  Idempotent: repeat deliveries never re-notify or re-fulfil.
- `migrations/0015_paystack_payments.sql` — additive payment columns on
  `orders` + unique partial index on `payment_reference` + webhook ledger.
- `POST /api/orders` accepts an optional `paymentMethod`; gateway orders are
  always `pending`/`unpaid` and their confirmation email is sent only after
  verified payment. Existing callers are unaffected.
- Admin order list/detail/CSV expose provider, reference and paid timestamp.

**Frontend**
- Checkout keeps its design, validation, shipping and quote flow. A Paystack
  radio appears only when the backend is ready. `handleSubmit` creates the same
  order, opens InlineJS v2 with the server access code, then calls the verify
  endpoint. Success page is shown **only** after server verification.
- Popup close/cancel leaves the order pending with “Check payment status” /
  “Pay again” controls; the cart is cleared only after a paid result.
- `VITE_PAYSTACK_PUBLIC_KEY` is the browser-safe test public key; no `sk_`/`whsec_`
  value appears in the client bundle.

## Environment variables to configure

Frontend (build time, `VITE_` is public):
- `VITE_PAYSTACK_PUBLIC_KEY=pk_test_...` (already set in `.env.example`,
  `.env.local`, `.env.production`).

Backend (Cloudflare Pages → Settings → Variables and Secrets, per environment):
- `PAYSTACK_SECRET_KEY=sk_test_...`
- `PAYSTACK_WEBHOOK_SECRET=whsec_...`
- `PAYSTACK_PUBLIC_KEY=pk_test_...` (optional)

Local dev uses `.dev.vars` (git-ignored) with placeholders; replace them with
real test values to exercise the flow.

## Deployment / test steps

1. `npm run db:migrate:local`, then `npm run db:migrate:remote` (additive).
2. Set the three backend secrets in Cloudflare for the test/preview environment.
3. Deploy backend (`npm run deploy`) and frontend (`npx wrangler pages deploy dist --project-name afreak`).
4. In the Paystack **test** dashboard, set the webhook URL to
   `https://afreakcms.pages.dev/api/webhooks/paystack` and generate a webhook
   signing secret.
5. Check `GET /api/payments/paystack/config` returns `enabled: true, mode: "test"`.
6. Run the checklist in the brief with Paystack's official test credentials —
   never real card details, never live keys.

## Checks already run

- `npm run typecheck` — pass.
- `npm run build` (backend + frontend) — pass.
- `npm run check:paystack` — 6/6 signature/idempotency-focused tests pass.
- Local endpoints: initialize rejects invalid input (400); webhook with no
  signature is rejected (401); verify with an unknown reference is rejected.

**Blocker:** the actual `sk_test_...` and `whsec_...` values have not been
supplied. Until they are configured, `/config` reports `enabled: false`, the
storefront hides the Paystack option, and payment endpoints fail closed. No
end-to-end test payment has been claimed or performed.
