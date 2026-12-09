import { createHmac, timingSafeEqual } from "node:crypto";
import type { IntegrationAdapter, IntegrationEnvironment } from "../types.ts";

export const TITLE_REVIEW_PRICE_CENTS = 3999;

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function stripeConfig() {
  const secretKey = clean(process.env.STRIPE_SECRET_KEY);
  const webhookSecret = clean(process.env.STRIPE_WEBHOOK_SECRET);
  const liveMode = Boolean(secretKey?.startsWith("sk_live_"));
  return {
    configured: Boolean(
      (secretKey?.startsWith("sk_test_") || liveMode) && webhookSecret,
    ),
    secretKey,
    webhookSecret,
    liveMode,
    environment: (liveMode ? "production" : "sandbox") as IntegrationEnvironment,
  };
}

export type StripeCheckoutSession = {
  id: string;
  url: string | null;
  expires_at: number;
  payment_status: string;
  status: string | null;
  mode: string;
  livemode: boolean;
  amount_total: number | null;
  amount_subtotal: number | null;
  currency: string | null;
  payment_intent: string | { id?: string } | null;
  metadata: Record<string, string>;
};

async function stripeRequest<T>(
  path: string,
  input: { method: "GET" } | { method: "POST"; body: URLSearchParams },
  fetcher: typeof fetch,
): Promise<T> {
  const { secretKey } = stripeConfig();
  if (!secretKey || (!secretKey.startsWith("sk_test_") && !secretKey.startsWith("sk_live_"))) {
    throw new Error("Stripe is not configured. Set STRIPE_SECRET_KEY to a test or live secret key.");
  }
  const authorization = `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`;
  let response: Response;
  try {
    response = await fetcher(`https://api.stripe.com/v1${path}`, {
      method: input.method,
      headers: {
        Authorization: authorization,
        ...(input.method === "POST"
          ? { "content-type": "application/x-www-form-urlencoded" }
          : {}),
      },
      ...(input.method === "POST" ? { body: input.body } : {}),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error("Could not reach Stripe. Please try again.");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Stripe returned an invalid response.");
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload &&
      payload.error && typeof payload.error === "object" &&
      "message" in payload.error && typeof payload.error.message === "string"
        ? payload.error.message
        : `Stripe request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

export function createTitleReviewCheckoutSession(
  input: {
    paymentId: string;
    titleCaseId: string;
    caseNumber: string;
    customerEmail: string | null;
    successUrl: string;
    cancelUrl: string;
  },
  fetcher: typeof fetch = fetch,
) {
  const body = new URLSearchParams({
    mode: "payment",
    "payment_method_types[0]": "card",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.paymentId,
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(TITLE_REVIEW_PRICE_CENTS),
    "line_items[0][price_data][product_data][name]": "TitleBridge title and document review",
    "line_items[0][price_data][product_data][description]":
      `Case ${input.caseNumber}: organization and internal review of ownership and title documents. Not a government filing or title issuance.`,
    "line_items[0][quantity]": "1",
    "metadata[payment_id]": input.paymentId,
    "metadata[title_case_id]": input.titleCaseId,
    "metadata[service]": "title_review",
    "payment_intent_data[metadata][payment_id]": input.paymentId,
    "payment_intent_data[metadata][title_case_id]": input.titleCaseId,
    "payment_intent_data[metadata][service]": "title_review",
  });
  if (input.customerEmail) body.set("customer_email", input.customerEmail);
  return stripeRequest<StripeCheckoutSession>(
    "/checkout/sessions",
    { method: "POST", body },
    fetcher,
  );
}

export function retrieveCheckoutSession(
  sessionId: string,
  fetcher: typeof fetch = fetch,
) {
  return stripeRequest<StripeCheckoutSession>(
    `/checkout/sessions/${encodeURIComponent(sessionId)}`,
    { method: "GET" },
    fetcher,
  );
}

export function verifyStripeWebhookSignature(input: {
  rawBody: string;
  signatureHeader: string | null;
  secret?: string;
  now?: number;
  toleranceSeconds?: number;
}): boolean {
  const secret = input.secret ?? stripeConfig().webhookSecret;
  if (!secret || !input.signatureHeader) return false;
  const parts = input.signatureHeader.split(",").map((part) => part.trim());
  const timestampPart = parts.find((part) => part.startsWith("t="))?.slice(2);
  const timestamp = timestampPart ? Number(timestampPart) : Number.NaN;
  if (!Number.isInteger(timestamp)) return false;
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > (input.toleranceSeconds ?? 300)) return false;

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${input.rawBody}`, "utf8")
    .digest();
  const signatures = parts
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3))
    .filter((part) => /^[a-f0-9]{64}$/i.test(part))
    .map((part) => Buffer.from(part, "hex"));
  return signatures.some(
    (signature) =>
      signature.length === expected.length && timingSafeEqual(signature, expected),
  );
}

export const stripeAdapter: IntegrationAdapter<Record<string, unknown>, unknown> = {
  providerType: "payments",
  providerName: "Stripe",
  environment: stripeConfig().environment,
  configured: stripeConfig().configured,
  async execute() {
    if (!stripeConfig().configured) {
      return {
        ok: false,
        code: "PROVIDER_NOT_CONFIGURED",
        message: "Stripe secret and webhook signing keys are required.",
      };
    }
    return {
      ok: false,
      code: "NOT_IMPLEMENTED",
      message: "Use the authenticated title-review checkout flow.",
    };
  },
};
