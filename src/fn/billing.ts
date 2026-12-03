import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getServiceSql } from "@/lib/db";
import {
  createCheckoutSession,
  createCustomerPortalSession,
  getSubscriptionForUser,
  isSubscriptionActive,
  userHasActiveSubscription,
} from "@/integrations/stripe/subscriptions";
import { stripeConfig, isStripeConfigured } from "@/integrations/stripe/client";
import { stripeConfig as getConfig } from "@/integrations/stripe/env";

async function getUserEmailAndName(userId: string) {
  const sql = await getServiceSql();
  // Prefer profile name; fall back to auth user email if available via profiles only
  const profiles = await sql<{ first_name: string; last_name: string }>`
    select first_name, last_name from profiles where user_id = ${userId} limit 1
  `;
  const profile = profiles[0];
  const name = profile
    ? `${profile.first_name ?? ""} ${profile.last_name ?? ""}`.trim() || null
    : null;
  return { email: null as string | null, name };
}

export const getBillingStatusFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const config = getConfig();
    const sub = await getSubscriptionForUser(context.userId);
    return {
      configured: isStripeConfigured(),
      hasActiveSubscription: isSubscriptionActive(sub?.status),
      subscription: sub
        ? {
            status: sub.status,
            cancelAtPeriodEnd: sub.cancel_at_period_end,
            currentPeriodEnd: sub.current_period_end,
            trialEnd: sub.trial_end,
            priceId: sub.stripe_price_id,
          }
        : null,
      prices: {
        monthly: config.priceIdMonthly ?? null,
        yearly: config.priceIdYearly ?? null,
        trialDays: config.trialDays,
      },
    };
  });

export const createCheckoutFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((data: unknown) => {
    const body = data as { price?: "monthly" | "yearly"; successPath?: string; cancelPath?: string };
    return {
      price: body?.price === "yearly" ? "yearly" : "monthly",
      successPath: typeof body?.successPath === "string" ? body.successPath : "/app?billing=success",
      cancelPath: typeof body?.cancelPath === "string" ? body.cancelPath : "/pricing",
    };
  })
  .handler(async ({ context, data }) => {
    const config = getConfig();
    if (!config.configured) {
      throw new Error("Billing is not configured yet");
    }

    const priceId =
      data.price === "yearly" ? config.priceIdYearly : config.priceIdMonthly;
    if (!priceId) {
      throw new Error(`Price for ${data.price} is not configured`);
    }

    // Origin for success/cancel URLs
    const origin =
      process.env.BETTER_AUTH_URL?.replace(/\/$/, "") ||
      process.env.VITE_APP_URL?.replace(/\/$/, "") ||
      "https://app.titlebridge.org";

    const { email, name } = await getUserEmailAndName(context.userId);

    return createCheckoutSession({
      userId: context.userId,
      email,
      name,
      priceId,
      successUrl: `${origin}${data.successPath}`,
      cancelUrl: `${origin}${data.cancelPath}`,
    });
  });

export const createPortalFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const origin =
      process.env.BETTER_AUTH_URL?.replace(/\/$/, "") ||
      process.env.VITE_APP_URL?.replace(/\/$/, "") ||
      "https://app.titlebridge.org";

    return createCustomerPortalSession({
      userId: context.userId,
      returnUrl: `${origin}/app/profile`,
    });
  });

export const requireActiveSubscriptionFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const active = await userHasActiveSubscription(context.userId);
    return { active };
  });
