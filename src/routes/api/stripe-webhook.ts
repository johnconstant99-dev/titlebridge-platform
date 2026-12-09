import { createFileRoute } from "@tanstack/react-router";
import { stripeConfig, verifyStripeWebhookSignature } from "@/integrations/stripe";
import { getStripe } from "@/integrations/stripe/client";
import { upsertSubscriptionFromStripe } from "@/integrations/stripe/subscriptions";
import { handleApiError, json } from "@/server/http";
import { processStripeWebhookEvent } from "@/server/payments";
import type Stripe from "stripe";

export const Route = createFileRoute("/api/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const config = stripeConfig();
          if (!config.configured || !config.webhookSecret) {
            return json({ error: "Stripe webhook is not configured" }, 503);
          }
          const rawBody = await request.text();
          const signature = request.headers.get("stripe-signature");
          if (!signature) {
            return json({ error: "Missing stripe-signature" }, 400);
          }
          if (
            !verifyStripeWebhookSignature({
              rawBody,
              signatureHeader: signature,
              secret: config.webhookSecret,
            })
          ) {
            return json({ error: "Invalid Stripe signature" }, 401);
          }
          let event: Stripe.Event;
          try {
            event = JSON.parse(rawBody) as Stripe.Event;
          } catch {
            return json({ error: "Invalid JSON payload" }, 400);
          }
          if (event.livemode !== config.liveMode) {
            return json({ error: "Stripe event mode did not match the configured key" }, 400);
          }

          if (event.type === "checkout.session.completed") {
            const session = event.data.object as Stripe.Checkout.Session;
            if (session.mode === "subscription" && session.subscription) {
              const stripe = getStripe();
              const subscriptionId =
                typeof session.subscription === "string"
                  ? session.subscription
                  : session.subscription.id;
              const subscription = await stripe.subscriptions.retrieve(subscriptionId);
              const userId =
                session.client_reference_id ||
                session.metadata?.titlebridge_user_id ||
                undefined;
              await upsertSubscriptionFromStripe(subscription, userId);
            } else {
              await processStripeWebhookEvent(event);
            }
          } else if (
            event.type === "customer.subscription.created" ||
            event.type === "customer.subscription.updated" ||
            event.type === "customer.subscription.deleted"
          ) {
            await upsertSubscriptionFromStripe(event.data.object as Stripe.Subscription);
          } else {
            await processStripeWebhookEvent(event);
          }

          return json({ ok: true, received: event.type });
        } catch (error) {
          return handleApiError("api.stripe-webhook", error);
        }
      },
    },
  },
});
