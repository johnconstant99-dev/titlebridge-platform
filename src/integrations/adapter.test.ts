import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlaceholderAdapter } from "./adapter.ts";
import { listAdapters } from "./registry.ts";
import { decodeVin } from "./vin/index.ts";
import { createHmac } from "node:crypto";
import {
  createTitleReviewCheckoutSession,
  stripeConfig,
  TITLE_REVIEW_PRICE_CENTS,
  verifyStripeWebhookSignature,
} from "./stripe/index.ts";

describe("integration adapters", () => {
  it("returns Provider not configured instead of fabricated data", async () => {
    const adapter = createPlaceholderAdapter("nmvtis", "NMVTIS placeholder");
    const result = await adapter.execute({});
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /Provider not configured/);
    }
  });

  it("registers sandbox, staging, and production placeholders", () => {
    const adapters = listAdapters();
    const types = new Set(adapters.map((a) => a.providerType));
    assert.ok(types.has("identity"));
    assert.ok(types.has("vin"));
    assert.ok(types.has("nmvtis"));
    assert.ok(types.has("elt"));
    assert.ok(types.has("evr"));
    const envs = new Set(adapters.map((a) => a.environment));
    assert.ok(envs.has("sandbox"));
    assert.ok(envs.has("staging"));
    assert.ok(envs.has("production"));
    assert.equal(adapters.find((a) => a.providerType === "vin")?.configured, true);
    assert.ok(adapters.filter((a) => a.providerType !== "vin").every((a) => !a.configured));
  });

  it("decodes manufacturer fields from the NHTSA vPIC response", async () => {
    const result = await decodeVin("1HGCM82633A004352", async () =>
      new Response(
        JSON.stringify({
          Results: [{ ModelYear: "2003", Make: "HONDA", Model: "Accord", Trim: "EX" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    assert.deepEqual(result, {
      ok: true,
      data: { year: 2003, make: "HONDA", model: "Accord", trim: "EX" },
    });
  });

  it("does not call NHTSA for an invalid VIN", async () => {
    let called = false;
    const result = await decodeVin("invalid", async () => {
      called = true;
      return new Response("{}");
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "INVALID_REQUEST");
  });

  it("creates a fixed-price Stripe test checkout without trusting client amounts", async () => {
    const previousKey = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = "sk_test_unit_test";
    try {
      let requestBody: URLSearchParams | undefined;
      const session = await createTitleReviewCheckoutSession(
        {
          paymentId: "pay_test",
          titleCaseId: "title_test",
          caseNumber: "TB-000001",
          customerEmail: "customer@example.test",
          successUrl: "https://app.titlebridge.org/success",
          cancelUrl: "https://app.titlebridge.org/cancel",
        },
        async (_url, init) => {
          requestBody = init?.body as URLSearchParams;
          return new Response(
            JSON.stringify({
              id: "cs_test_checkout",
              url: "https://checkout.stripe.test/session",
              expires_at: 1_800_000_000,
              payment_status: "unpaid",
              status: "open",
              mode: "payment",
              livemode: false,
              amount_total: TITLE_REVIEW_PRICE_CENTS,
              amount_subtotal: TITLE_REVIEW_PRICE_CENTS,
              currency: "usd",
              payment_intent: null,
              metadata: { payment_id: "pay_test", title_case_id: "title_test" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      );
      assert.equal(session.livemode, false);
      assert.equal(requestBody?.get("line_items[0][price_data][unit_amount]"), "3999");
      assert.equal(requestBody?.get("line_items[0][price_data][currency]"), "usd");
      assert.equal(requestBody?.get("metadata[payment_id]"), "pay_test");
    } finally {
      if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = previousKey;
    }
  });

  it("supports fixed-price Stripe live checkout configuration", async () => {
    const previousKey = process.env.STRIPE_SECRET_KEY;
    const previousWebhook = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_SECRET_KEY = "sk_live_unit_test";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_live_unit_test";
    try {
      const config = stripeConfig();
      assert.equal(config.configured, true);
      assert.equal(config.liveMode, true);
      assert.equal(config.environment, "production");

      const session = await createTitleReviewCheckoutSession(
        {
          paymentId: "pay_live",
          titleCaseId: "title_live",
          caseNumber: "TB-2026-0001",
          customerEmail: "owner@example.com",
          successUrl: "https://titlebridge.org/app/title-cases/title_live?checkout=success",
          cancelUrl: "https://titlebridge.org/app/title-cases/title_live?checkout=cancelled",
        },
        async (input, init) => {
          assert.match(String(input), /^https:\/\/api\.stripe\.com\/v1\/checkout\/sessions$/);
          assert.match(
            String(init?.headers && (init.headers as Record<string, string>).Authorization),
            /^Basic /,
          );
          return new Response(
            JSON.stringify({
              id: "cs_live",
              url: "https://checkout.stripe.com/c/pay/live",
              expires_at: 1_900_000_000,
              payment_status: "unpaid",
              status: "open",
              mode: "payment",
              livemode: true,
              amount_total: 3999,
              amount_subtotal: 3999,
              currency: "usd",
              payment_intent: null,
              metadata: { payment_id: "pay_live", title_case_id: "title_live" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      );
      assert.equal(session.livemode, true);
    } finally {
      if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = previousKey;
      if (previousWebhook === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = previousWebhook;
    }
  });

  it("verifies Stripe signatures and rejects stale or tampered payloads", () => {
    const secret = "whsec_unit_test";
    const rawBody = '{"type":"checkout.session.completed"}';
    const timestamp = 1_800_000_000;
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}.${rawBody}`)
      .digest("hex");
    const header = `t=${timestamp},v1=${signature}`;

    assert.equal(
      verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret,
        now: timestamp,
      }),
      true,
    );
    assert.equal(
      verifyStripeWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: header,
        secret,
        now: timestamp,
      }),
      false,
    );
    assert.equal(
      verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: header,
        secret,
        now: timestamp + 301,
      }),
      false,
    );
  });
});
