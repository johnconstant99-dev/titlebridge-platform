import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { getServiceSql } from "@/lib/db";
import { getStripe } from "./client";
import { stripeConfig } from "./env";

const ACTIVE_STATUSES = new Set(["trialing", "active"]);

export type SubscriptionRow = {
  id: string;
  user_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string;
  stripe_price_id: string;
  status: string;
  cancel_at_period_end: boolean;
  current_period_start: string | null;
  current_period_end: string | null;
  trial_start: string | null;
  trial_end: string | null;
  canceled_at: string | null;
};

export function isSubscriptionActive(status: string | null | undefined): boolean {
  return Boolean(status && ACTIVE_STATUSES.has(status));
}

export async function getSubscriptionForUser(userId: string): Promise<SubscriptionRow | null> {
  const sql = await getServiceSql();
  const rows = await sql<SubscriptionRow>`
    select * from subscriptions
    where user_id = ${userId}
    order by
      case when status in ('trialing', 'active') then 0 else 1 end,
      updated_at desc
    limit 1
  `;
  return rows[0] ?? null;
}

export async function userHasActiveSubscription(userId: string): Promise<boolean> {
  const sub = await getSubscriptionForUser(userId);
  return isSubscriptionActive(sub?.status);
}

export async function ensureStripeCustomer(params: {
  userId: string;
  email?: string | null;
  name?: string | null;
}): Promise<string> {
  const sql = await getServiceSql();
  const existing = await sql<{ stripe_customer_id: string }>`
    select stripe_customer_id from stripe_customers where user_id = ${params.userId} limit 1
  `;
  if (existing[0]?.stripe_customer_id) {
    return existing[0].stripe_customer_id;
  }

  const stripe = getStripe();
  const customer = await stripe.customers.create({
    email: params.email ?? undefined,
    name: params.name ?? undefined,
    metadata: { titlebridge_user_id: params.userId },
  });

  const id = randomUUID();
  await sql`
    insert into stripe_customers (id, user_id, stripe_customer_id, email)
    values (${id}, ${params.userId}, ${customer.id}, ${params.email ?? null})
    on conflict (user_id) do update set
      stripe_customer_id = excluded.stripe_customer_id,
      email = coalesce(excluded.email, stripe_customers.email),
      updated_at = now()
  `;

  return customer.id;
}

export async function upsertSubscriptionFromStripe(
  subscription: Stripe.Subscription,
  userIdFallback?: string,
): Promise<void> {
  const sql = await getServiceSql();
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;

  let userId = userIdFallback;
  if (!userId) {
    const mapped = await sql<{ user_id: string }>`
      select user_id from stripe_customers where stripe_customer_id = ${customerId} limit 1
    `;
    userId = mapped[0]?.user_id;
  }
  if (!userId) {
    // Try metadata on the subscription itself
    userId = subscription.metadata?.titlebridge_user_id;
  }
  if (!userId) {
    console.warn("[stripe] upsertSubscription: no user_id for", subscription.id);
    return;
  }

  const primaryItem = subscription.items.data[0];
  const priceId = primaryItem?.price?.id ?? "unknown";
  const periodStart = primaryItem?.current_period_start
    ? new Date(primaryItem.current_period_start * 1000).toISOString()
    : null;
  const periodEnd = primaryItem?.current_period_end
    ? new Date(primaryItem.current_period_end * 1000).toISOString()
    : null;
  const trialStart = subscription.trial_start
    ? new Date(subscription.trial_start * 1000).toISOString()
    : null;
  const trialEnd = subscription.trial_end
    ? new Date(subscription.trial_end * 1000).toISOString()
    : null;
  const canceledAt = subscription.canceled_at
    ? new Date(subscription.canceled_at * 1000).toISOString()
    : null;

  const id = randomUUID();
  await sql`
    insert into subscriptions (
      id, user_id, stripe_customer_id, stripe_subscription_id, stripe_price_id,
      status, cancel_at_period_end, current_period_start, current_period_end,
      trial_start, trial_end, canceled_at
    ) values (
      ${id}, ${userId}, ${customerId}, ${subscription.id}, ${priceId},
      ${subscription.status}, ${subscription.cancel_at_period_end},
      ${periodStart}, ${periodEnd}, ${trialStart}, ${trialEnd}, ${canceledAt}
    )
    on conflict (stripe_subscription_id) do update set
      status = excluded.status,
      cancel_at_period_end = excluded.cancel_at_period_end,
      current_period_start = excluded.current_period_start,
      current_period_end = excluded.current_period_end,
      trial_start = excluded.trial_start,
      trial_end = excluded.trial_end,
      canceled_at = excluded.canceled_at,
      stripe_price_id = excluded.stripe_price_id,
      updated_at = now()
  `;
}

export async function createCheckoutSession(params: {
  userId: string;
  email?: string | null;
  name?: string | null;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ url: string }> {
  const config = stripeConfig();
  if (!config.configured) {
    throw new Error("Stripe is not configured");
  }

  const customerId = await ensureStripeCustomer({
    userId: params.userId,
    email: params.email,
    name: params.name,
  });

  const stripe = getStripe();
  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    mode: "subscription",
    customer: customerId,
    line_items: [{ price: params.priceId, quantity: 1 }],
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    client_reference_id: params.userId,
    subscription_data: {
      metadata: { titlebridge_user_id: params.userId },
      ...(config.trialDays > 0 ? { trial_period_days: config.trialDays } : {}),
    },
    metadata: { titlebridge_user_id: params.userId },
    allow_promotion_codes: true,
  };

  const session = await stripe.checkout.sessions.create(sessionParams);
  if (!session.url) {
    throw new Error("Stripe Checkout session did not return a URL");
  }
  return { url: session.url };
}

export async function createCustomerPortalSession(params: {
  userId: string;
  returnUrl: string;
}): Promise<{ url: string }> {
  const sql = await getServiceSql();
  const rows = await sql<{ stripe_customer_id: string }>`
    select stripe_customer_id from stripe_customers where user_id = ${params.userId} limit 1
  `;
  const customerId = rows[0]?.stripe_customer_id;
  if (!customerId) {
    throw new Error("No Stripe customer found for this user");
  }

  const stripe = getStripe();
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: params.returnUrl,
  });
  return { url: session.url };
}
