import Stripe from "stripe";
import { stripeConfig } from "./env";

let stripeInstance: Stripe | null = null;

export function getStripe(): Stripe {
  const config = stripeConfig();
  if (!config.secretKey) {
    throw new Error("STRIPE_SECRET_KEY is not configured");
  }
  if (!stripeInstance) {
    stripeInstance = new Stripe(config.secretKey, {
      // Let the installed stripe package pick a compatible default API version.
      // Explicit pinning can break when the SDK version does not ship that version yet.
      typescript: true,
    });
  }
  return stripeInstance;
}

export function isStripeConfigured(): boolean {
  return stripeConfig().configured;
}
