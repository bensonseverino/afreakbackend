# Paystack payments — testing guide

Production domain: `https://afreakcms.pages.dev` (Cloudflare Pages project `afreakcms`).
Webhook URL (test and live): `https://afreakcms.pages.dev/api/webhooks/paystack`
Callback URL (test and live): `https://afreakcms.pages.dev/checkout/payment`

Never commit key values. Use `.dev.vars` locally and Cloudflare Pages secrets in deployed
environments. See `.dev.vars.example` for variable names.

## 1. Environment plan

| Environment | PAYSTACK_PUBLIC_KEY | PAYSTACK_SECRET_KEY | PAYSTACK_WEBHOOK_SIGNING_SECRET |
|---|---|---|---|
| Local (`.dev.vars`) | `pk_test_…` | `sk_test_…` | test `whsec_…` (optional) |
| Preview | `pk_test_…` | `sk_test_…` | test `whsec_…` |
| Production — stage 1 (now) | `pk_test_…` | `sk_test_…` | test `whsec_…` |
| Production — go-live | `pk_live_…` | `sk_live_…` (entered in Cloudflare) | live `whsec_…` |

The mode guard derives test/live from the secret key prefix and refuses mixed pairs.
`PAYSTACK_MOCK=1` and `PAYSTACK_TEST_CURRENCY` are rejected in live mode and on non-localhost.

The test secret key shared in chat should be rotated in the Paystack dashboard after the
first successful end-to-end test.

## 2. Local setup

1. Copy `.dev.vars.example` to `.dev.vars` and fill in the test keys.
2. `npm run db:migrate:local` (applies additive migrations, including `0017_paystack_v2.sql`).
3. `npm run cf:dev` → `http://localhost:8788`.
4. Optional dev mock: set `PAYSTACK_MOCK=1` in `.dev.vars` (only works when `SITE_URL` is
   localhost). Control outcomes with the `X-Paystack-Mock-Outcome` header or
   `PAYSTACK_MOCK_OUTCOME` (`success`, `failed`, `abandoned`, `pending-then-success`, `pending`).
5. Real webhooks cannot reach localhost. Use the simulator below, or a tunnel
   (`npx cloudflared tunnel --url http://localhost:8788`) with the tunnel URL saved as the
   Paystack **test webhook URL**.

## 3. Test data (Paystack test mode)

Source: https://paystack.com/docs/v2/ke/developer-tools/integration/test-payments

- Successful card: `4084 0840 8408 4081`, CVV `408`, any future expiry.
- Insufficient funds card: `4084 0800 0067 0037`, CVV `787`.
- M-PESA test numbers/PINs: use the values listed under *Local payment channels → M-PESA*
  on the official page above.
- Card OTP (if requested): `123456`.

If the test account does not support KES, set `PAYSTACK_TEST_CURRENCY=NGN` locally/preview
(test mode only). Amounts are not converted; the storefront shows a TEST CURRENCY OVERRIDE
banner. `diagnostics` reports a `PAYSTACK_CURRENCY_UNSUPPORTED` error if KES is refused.

## 4. Automated and scripted checks

- `npm run check:paystack` — webhook signature unit tests (both header schemes, stale
  timestamp, tampered body, rotation).
- `npm run check:secrets` — scans tracked files for real-looking keys.
- `npm run typecheck` and `npm run build`.
- `node scripts/simulate-paystack-webhook.mjs --reference <ref> --amount <minor> --currency KES`
  — signs a `charge.success` payload with `.dev.vars` secrets and POSTs it to the local
  webhook. Flags: `--legacy`, `--tamper`, `--old`, `--duplicate`, `--wrong-amount`,
  `--wrong-currency`.
- `node scripts/paystack-sandbox-check.mjs` — with the real test secret key, initializes a
  small transaction, prints the authorization URL to pay with the test card, then polls
  verify. Proves keys, currency and connectivity end to end.

## 5. Manual test matrix (real test keys)

1. Success card → status page → success page → cart cleared → order PAID in admin with the
   matching Paystack reference.
2. M-PESA test details → approve prompt → order paid.
3. Insufficient funds card → PAYMENT NOT COMPLETED → TRY AGAIN creates a new reference on the
   same order → success.
4. Close the popup mid-payment → order stays saved; TRY AGAIN works; old order expires after
   the payment window and releases stock once.
5. Pay, then close the tab immediately → webhook marks the order paid without the browser.
6. Re-send the same webhook (`--duplicate`) → no change, no second email.
7. Send a tampered (`--tamper`) or stale (`--old`) webhook → 401, nothing processed.
8. Send a wrong amount/currency webhook → payment FAILED with `AMOUNT_OR_CURRENCY_MISMATCH`,
   order stays unpaid, admin shows NEEDS ATTENTION.
9. Open `/api/webhooks/paystack?reference=X&trxref=X` in a browser → 302 to
   `/checkout/payment?reference=X&trxref=X`.
10. Admin Settings → Payments shows masked keys (prefix + last 4), mode badge, webhook URL
    and last webhook; Diagnostics → Payments checks pass.
11. Admin Order detail: VERIFY WITH PAYSTACK, CANCEL & RELEASE STOCK, MARK RESOLVED work.

## 6. Go-live (owner)

1. Activate the Paystack business for live payments and enable KES.
2. Set Production secrets at once: `PAYSTACK_PUBLIC_KEY=pk_live_…`,
   `PAYSTACK_SECRET_KEY=sk_live_…` (enter directly in Cloudflare), live
   `PAYSTACK_WEBHOOK_SIGNING_SECRET`; keep Preview/Local on test keys. Redeploy.
3. Paystack live dashboard: webhook URL `https://afreakcms.pages.dev/api/webhooks/paystack`,
   callback URL `https://afreakcms.pages.dev/checkout/payment`, generate a live signing secret.
4. Confirm the WAF/rate-limit skip rule for `/api/webhooks/paystack`.
5. Make one small real purchase, then refund it from Paystack.
6. Confirm the TEST MODE banner no longer shows and `PAYSTACK_MOCK` /
   `PAYSTACK_TEST_CURRENCY` are unset.

Migrations to apply remotely before deploying: `npx wrangler d1 export afreak-db --remote --output=backup-before-payments.sql`, then `npm run db:migrate:remote`.
