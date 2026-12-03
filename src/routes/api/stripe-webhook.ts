import { createFileRoute } from "@tanstack/react-router";
import type Stripe from "stripe";
import { handleApiError, json } from "@/server/http";
import { getStripe } from "@/integrations/stripe/client";
import { stripeConfig } from "@/integrations/stripe/env";
import { upsertSubscriptionFromStripe } from "@/integrations/stripe/subscriptions";

export const Route = createFileRoute("/api/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const config = stripeConfig();
          if (!config.webhookSecret || !config.secretKey) {
            return json({ ok: false, message: "Stripe webhook not configured" }, 503);
          }

          const rawBody = await request.text();
          const signature = request.headers.get("stripe-signature");
          if (!signature) {
            return json({ ok: false, message: "Missing stripe-signature" }, 400);
          }

          const stripe = getStripe();
          let event: Stripe.Event;
          try {
            event = stripe.webhooks.constructEvent(rawBody, signature, config.webhookSecret);
          } catch (err) {
            const message = err instanceof Error ? err.message : "Invalid signature";
            console.error("[stripe-webhook] signature verification failed:", message);
            return json({ ok: false, message }, 400);
          }

          switch (event.type) {
            case "checkout.session.completed": {
              const session = event.data.object as Stripe.Checkout.Session;
              if (session.mode === "subscription" && session.subscription) {
                const subId =
                  typeof session.subscription === "string"
                    ? session.subscription
                    : session.subscription.id;
                const subscription = await stripe.subscriptions.retrieve(subId);
                const userId =
                  session.client_reference_id ||
                  session.metadata?.titlebridge_user_id ||
                  undefined;
                await upsertSubscriptionFromStripe(subscription, userId);
              }
              break;
            }
            case "customer.subscription.created":
            case "customer.subscription.updated":
            case "customer.subscription.deleted": {
              const subscription = event.data.object as Stripe.Subscription;
              await upsertSubscriptionFromStripe(subscription);
              break;
            }
            case "invoice.paid":
            case "invoice.payment_failed": {
              // Optional: extend later for dunning notifications
              break;
            }
            default:
              // Ignore other event types
              break;
          }

          return json({ ok: true, received: event.type });
        } catch (error) {
          return handleApiError("api.stripe-webhook", error);
        }
      },
    },
  },
});
