#!/usr/bin/env node
/**
 * Simulate a signed Paystack webhook against a local/dev server.
 *
 *   node scripts/simulate-paystack-webhook.mjs --reference AFR-AF-123456-XXXX \
 *        [--amount 450000] [--currency KES] [--url http://localhost:8788/api/webhooks/paystack]
 *        [--legacy] [--tamper] [--old] [--duplicate] [--wrong-amount] [--wrong-currency]
 *
 * Secrets are read from .dev.vars (PAYSTACK_WEBHOOK_SIGNING_SECRET for the new
 * header, PAYSTACK_SECRET_KEY for --legacy). Values are never printed.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function loadDevVars() {
  const vars = {};
  try {
    const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const i = trimmed.indexOf("=");
      const key = trimmed.slice(0, i).trim();
      const value = trimmed.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      vars[key] = value;
    }
  } catch {
    /* no .dev.vars */
  }
  return vars;
}

const args = parseArgs(process.argv.slice(2));
const reference = args.reference || args._[0];
if (!reference) {
  console.error("Usage: node scripts/simulate-paystack-webhook.mjs --reference <ref> [options]");
  process.exit(1);
}

const vars = { ...loadDevVars(), ...process.env };
const url = args.url || "http://localhost:8788/api/webhooks/paystack";
const amount = Number(args.amount ?? 450000);
const currency = args.currency || "KES";
const now = Math.floor(Date.now() / 1000);

const payload = {
  event: "charge.success",
  data: {
    id: Number(args.id ?? Math.floor(Date.now() / 1000)),
    reference,
    status: "success",
    amount: args["wrong-amount"] ? amount + 100 : amount,
    currency: args["wrong-currency"] ? "USD" : currency,
    channel: "card",
    gateway_response: "Approved",
    paid_at: new Date().toISOString(),
    authorization: { channel: "card", card_brand: "visa", last4: "4081" },
  },
};

let body = JSON.stringify(payload);
const headers = { "Content-Type": "application/json" };

if (args.legacy) {
  const secret = vars.PAYSTACK_SECRET_KEY;
  if (!secret) {
    console.error("PAYSTACK_SECRET_KEY missing in .dev.vars/.env");
    process.exit(1);
  }
  const sig = createHmac("sha512", secret).update(body).digest("hex");
  headers["x-paystack-signature"] = args.tamper ? sig.replace(/^./, (c) => (c === "a" ? "b" : "a")) : sig;
} else {
  const secret = vars.PAYSTACK_WEBHOOK_SIGNING_SECRET || vars.PAYSTACK_WEBHOOK_SECRET;
  if (!secret) {
    console.error("PAYSTACK_WEBHOOK_SIGNING_SECRET missing in .dev.vars/.env");
    process.exit(1);
  }
  const timestamp = args.old ? now - 600 : now;
  let sig = createHmac("sha512", secret).update(`${timestamp}.${body}`).digest("hex");
  if (args.tamper) sig = sig.replace(/^./, (c) => (c === "a" ? "b" : "a"));
  headers["Paystack-Signature"] = `t=${timestamp},v1=whk_sim:${sig}`;
  if (args.tamper) body = `${body} `; // tamper the body after signing
}

async function send(label) {
  const res = await fetch(url, { method: "POST", headers, body });
  const text = await res.text().catch(() => "");
  console.log(`${label}: HTTP ${res.status} ${text.slice(0, 120)}`);
  return res.status;
}

const status = await send("webhook");
if (args.duplicate) {
  await new Promise((r) => setTimeout(r, 500));
  await send("duplicate");
}
process.exit(status >= 400 && !args.tamper && !args.old ? 1 : 0);
