import { createFileRoute } from "@tanstack/react-router";
import { stripeConfig, verifyStripeWebhookSignature } from "@/integrations/stripe";
import { handleApiError, json } from "@/server/http";
import { processStripeWebhookEvent } from "@/server/payments";

export const Route = createFileRoute("/api/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const config = stripeConfig();
          if (!config.webhookSecret) {
            return json({ error: "Stripe webhook is not configured" }, 503);
          }
          const rawBody = await request.text();
          if (
            !verifyStripeWebhookSignature({
              rawBody,
              signatureHeader: request.headers.get("stripe-signature"),
            })
          ) {
            return json({ error: "Invalid Stripe signature" }, 401);
          }
          let event: unknown;
          try {
            event = JSON.parse(rawBody);
          } catch {
            return json({ error: "Invalid JSON payload" }, 400);
          }
          return json(await processStripeWebhookEvent(event));
        } catch (error) {
          return handleApiError("api.stripe-webhook", error);
        }
      },
    },
  },
});
