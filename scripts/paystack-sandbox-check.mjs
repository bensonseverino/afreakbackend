#!/usr/bin/env node
/**
 * Real test-key sandbox check: initialize a small transaction, print the
 * authorization URL for a human to pay with a Paystack test card, then poll
 * verify until the transaction reaches a final state.
 *
 * Requires PAYSTACK_SECRET_KEY (test) and PAYSTACK_PUBLIC_KEY in .dev.vars or
 * the environment. Never prints key values.
 *
 *   node scripts/paystack-sandbox-check.mjs [--email you@example.com] [--amount 100] [--currency KES]
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

function loadDevVars() {
  const vars = {};
  try {
    const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const i = trimmed.indexOf("=");
      vars[trimmed.slice(0, i).trim()] = trimmed.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* none */
  }
  return vars;
}

const vars = { ...loadDevVars(), ...process.env };
const secret = vars.PAYSTACK_SECRET_KEY || "";
const publicKey = vars.PAYSTACK_PUBLIC_KEY || "";
if (!secret.startsWith("sk_test_")) {
  console.error("Refusing: PAYSTACK_SECRET_KEY must be a test key (sk_test_…).");
  process.exit(1);
}
if (publicKey && !publicKey.startsWith("pk_test_")) {
  console.error("Key modes differ: PAYSTACK_PUBLIC_KEY is not a test key.");
  process.exit(1);
}

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, arg, i, arr) => {
    if (arg.startsWith("--")) acc.push([arg.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : true]);
    return acc;
  }, []),
);
const email = args.email || "test@example.com";
const amount = Number(args.amount ?? 100);
const currency = args.currency || vars.PAYSTACK_TEST_CURRENCY || "KES";
const reference = `AFR-SANDBOX-${randomBytes(5).toString("hex").toUpperCase()}`;

const api = "https://api.paystack.co";
async function call(path, init = {}) {
  const res = await fetch(`${api}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.status) {
    throw new Error(`Paystack ${path} failed (HTTP ${res.status}): ${json?.message || "unknown"}`);
  }
  return json.data;
}

try {
  const init = await call("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      amount,
      currency,
      reference,
      callback_url: `${(vars.SITE_URL || "https://afreakcms.pages.dev").replace(/\/$/, "")}/checkout/payment`,
      metadata: { source: "sandbox-check" },
    }),
  });
  console.log(`Reference: ${init.reference}`);
  console.log(`Amount: ${amount} ${currency} (minor units)`);
  console.log(`Open and pay with a test card (4084 0840 8408 4081, CVV 408, any future expiry):`);
  console.log(init.authorization_url);
  console.log("Polling verify for up to 5 minutes…");

  const started = Date.now();
  while (Date.now() - started < 5 * 60_000) {
    await new Promise((r) => setTimeout(r, 5000));
    const txn = await call(`/transaction/verify/${encodeURIComponent(reference)}`);
    console.log(`status=${txn.status} gateway=${txn.gateway_response || "—"}`);
    if (["success", "failed", "abandoned", "reversed"].includes(txn.status)) {
      console.log(
        txn.status === "success"
          ? "Sandbox check passed: keys, currency and connectivity work."
          : `Sandbox check ended with status ${txn.status}.`,
      );
      process.exit(txn.status === "success" ? 0 : 2);
    }
  }
  console.error("Timed out waiting for payment.");
  process.exit(3);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
