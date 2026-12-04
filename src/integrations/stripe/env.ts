function clean(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/^['"]|['"]$/g, "").trim();
  return trimmed.length ? trimmed : undefined;
}

export type StripeConfig = {
  secretKey: string | undefined;
  webhookSecret: string | undefined;
  priceIdMonthly: string | undefined;
  priceIdYearly: string | undefined;
  trialDays: number;
  configured: boolean;
  publishableKey: string | undefined;
};

export function stripeConfig(): StripeConfig {
  const secretKey = clean(process.env.STRIPE_SECRET_KEY);
  const webhookSecret = clean(process.env.STRIPE_WEBHOOK_SECRET);
  const priceIdMonthly = clean(process.env.STRIPE_PRICE_ID_MONTHLY);
  const priceIdYearly = clean(process.env.STRIPE_PRICE_ID_YEARLY);
  const publishableKey = clean(process.env.STRIPE_PUBLISHABLE_KEY);
  const trialRaw = clean(process.env.STRIPE_TRIAL_DAYS);
  const trialDays = trialRaw ? Math.max(0, Number.parseInt(trialRaw, 10) || 14) : 14;

  return {
    secretKey,
    webhookSecret,
    priceIdMonthly,
    priceIdYearly,
    trialDays,
    publishableKey,
    configured: Boolean(secretKey && (priceIdMonthly || priceIdYearly)),
  };
}
