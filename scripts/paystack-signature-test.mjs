#!/usr/bin/env node
/** Focused checks for Paystack webhook signature validation + amount rules. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { verifyPaystackSignature, verifyLegacyPaystackSignature } from "../shared/paystackSignature.js";

const SECRET = "whsec_test_only_example";
const BODY = '{"event":"charge.success","data":{"reference":"AFREAK-ABC"}}';
const now = 1_800_000_000;

function headerFor(body = BODY, timestamp = String(now), secret = SECRET) {
  const signature = createHmac("sha512", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=whk_test:${signature}`;
}

test("current Paystack-Signature scheme accepts a valid event", async () => {
  const result = await verifyPaystackSignature(new TextEncoder().encode(BODY), headerFor(), {
    webhookSecret: SECRET,
    now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.kid, "whk_test");
});

test("a body change invalidates the signature", async () => {
  const result = await verifyPaystackSignature(new TextEncoder().encode(`${BODY} `), headerFor(), {
    webhookSecret: SECRET,
    now,
  });
  assert.equal(result.ok, false);
});

test("stale timestamps are rejected", async () => {
  const result = await verifyPaystackSignature(new TextEncoder().encode(BODY), headerFor(BODY, String(now - 301)), {
    webhookSecret: SECRET,
    now,
  });
  assert.equal(result.ok, false);
});

test("a malformed header is rejected", async () => {
  const result = await verifyPaystackSignature(new TextEncoder().encode(BODY), "v1=whk_test:deadbeef", {
    webhookSecret: SECRET,
    now,
  });
  assert.equal(result.ok, false);
});

test("missing webhook secret fails closed", async () => {
  const result = await verifyPaystackSignature(new TextEncoder().encode(BODY), headerFor(), { now });
  assert.equal(result.ok, false);
});

test("a wrong signing secret is rejected", async () => {
  const result = await verifyPaystackSignature(
    new TextEncoder().encode(BODY),
    headerFor(BODY, String(now), "whsec_other_secret"),
    { webhookSecret: SECRET, now },
  );
  assert.equal(result.ok, false);
});

test("key rotation accepts when any v1 entry matches", async () => {
  const good = createHmac("sha512", SECRET).update(`${now}.${BODY}`).digest("hex");
  const bad = "0".repeat(128);
  const header = `t=${now},v1=whk_old:${bad},v1=whk_new:${good}`;
  const result = await verifyPaystackSignature(new TextEncoder().encode(BODY), header, {
    webhookSecret: SECRET,
    now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.kid, "whk_new");
});

test("legacy x-paystack-signature verifies raw body with the secret key", async () => {
  const key = "sk_test_only_example";
  const legacy = createHmac("sha512", key).update(BODY).digest("hex");
  assert.equal((await verifyLegacyPaystackSignature(new TextEncoder().encode(BODY), legacy, key)).ok, true);
  assert.equal((await verifyLegacyPaystackSignature(new TextEncoder().encode(`${BODY}x`), legacy, key)).ok, false);
});
