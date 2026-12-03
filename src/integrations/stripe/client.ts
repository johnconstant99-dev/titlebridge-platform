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
      apiVersion: "2025-11-17.clover",
      typescript: true,
    });
  }
  return stripeInstance;
}

export function isStripeConfigured(): boolean {
  return stripeConfig().configured;
}
