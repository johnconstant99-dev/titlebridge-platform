import { useState } from "react";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { createCheckoutFn, getBillingStatusFn } from "@/fn/billing";
import { SessionGate } from "@/components/auth/session-gate";
import { Button } from "@/components/ui/button";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { PageSkeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/pricing")({
  component: PricingPage,
});

function PricingPage() {
  return (
    <SessionGate>
      <PricingContent />
    </SessionGate>
  );
}

function PricingContent() {
  const { snapshot, isPending } = useSessionSnapshot();
  const [loading, setLoading] = useState<"monthly" | "yearly" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (isPending || !snapshot) return <PageSkeleton />;

  if (!snapshot.profile?.onboardingCompleted) {
    return <Navigate to="/onboarding" />;
  }

  async function startCheckout(price: "monthly" | "yearly") {
    setError(null);
    setLoading(price);
    try {
      const result = await createCheckoutFn({ data: { price } });
      if (result?.url) {
        window.location.href = result.url;
        return;
      }
      setError("Could not start checkout. Please try again.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl px-4 py-16">
        <div className="mb-12 text-center">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Choose your TitleBridge plan
          </h1>
          <p className="mt-3 text-muted">
            14-day free trial. Card required. Cancel anytime from your account.
          </p>
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          <PlanCard
            title="Monthly"
            price="$29"
            period="/ month"
            description="Full access to vehicles, documents, and title cases."
            loading={loading === "monthly"}
            disabled={loading !== null}
            onSelect={() => startCheckout("monthly")}
          />
          <PlanCard
            title="Yearly"
            price="$290"
            period="/ year"
            badge="Save ~2 months"
            description="Same full access, billed annually. Best value."
            loading={loading === "yearly"}
            disabled={loading !== null}
            onSelect={() => startCheckout("yearly")}
            highlighted
          />
        </div>

        {error ? (
          <p className="mt-6 text-center text-sm text-red-600" role="alert">
            {error}
          </p>
        ) : null}

        <p className="mt-10 text-center text-sm text-muted">
          Already subscribed?{" "}
          <Link to="/app" className="underline underline-offset-2">
            Go to the app
          </Link>
        </p>
      </div>
    </div>
  );
}

function PlanCard({
  title,
  price,
  period,
  description,
  badge,
  loading,
  disabled,
  onSelect,
  highlighted,
}: {
  title: string;
  price: string;
  period: string;
  description: string;
  badge?: string;
  loading: boolean;
  disabled: boolean;
  onSelect: () => void;
  highlighted?: boolean;
}) {
  return (
    <div
      className={
        highlighted
          ? "relative rounded-2xl border-2 border-primary bg-card p-8 shadow-sm"
          : "rounded-2xl border border-border bg-card p-8"
      }
    >
      {badge ? (
        <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-0.5 text-xs font-medium text-primary-fg">
          {badge}
        </span>
      ) : null}
      <h2 className="text-lg font-medium">{title}</h2>
      <p className="mt-4 flex items-baseline gap-1">
        <span className="text-4xl font-semibold tracking-tight">{price}</span>
        <span className="text-muted">{period}</span>
      </p>
      <p className="mt-3 text-sm text-muted">{description}</p>
      <Button
        className="mt-8 w-full"
        size="lg"
        disabled={disabled}
        onClick={onSelect}
      >
        {loading ? "Redirecting…" : "Start 14-day free trial"}
      </Button>
    </div>
  );
}
