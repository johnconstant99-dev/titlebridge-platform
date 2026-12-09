import { createPlaceholderAdapter } from "../adapter";
import { isStripeConfigured } from "../stripe/client";
import {
  createCheckoutSession,
  createCustomerPortalSession,
  getSubscriptionForUser,
  userHasActiveSubscription,
} from "../stripe/subscriptions";
import { stripeConfig } from "../stripe/env";

export const paymentsAdapter = (() => {
  const configured = isStripeConfigured();
  return {
    providerType: "payments" as const,
    providerName: configured ? "Stripe Billing" : "Payments",
    environment: "production" as const,
    configured,
    async execute() {
      if (!configured) {
        return {
          ok: false as const,
          code: "PROVIDER_NOT_CONFIGURED" as const,
          message: "Provider not configured: Stripe",
        };
      }
      return { ok: true as const, data: { provider: "stripe" } };
    },
  };
})();

export {
  createCheckoutSession,
  createCustomerPortalSession,
  getSubscriptionForUser,
  userHasActiveSubscription,
  isStripeConfigured,
  stripeConfig,
};

/** @deprecated Use createCheckoutSession */
export async function createPayment() {
  return paymentsAdapter.execute();
}
