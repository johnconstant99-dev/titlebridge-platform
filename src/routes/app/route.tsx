import { createFileRoute, Navigate, Outlet } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SessionGate } from "@/components/auth/session-gate";
import { AppShell } from "@/components/layout/app-shell";
import { PageSkeleton } from "@/components/ui/skeleton";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";
import { requireActiveSubscriptionFn } from "@/fn/billing";

export const Route = createFileRoute("/app")({ component: AppLayout });

function AppLayout() {
  return (
    <SessionGate>
      <AppGate />
    </SessionGate>
  );
}

function AppGate() {
  const { snapshot, isPending } = useSessionSnapshot();
  const [billing, setBilling] = useState<{ active: boolean } | null>(null);
  const [billingError, setBillingError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    requireActiveSubscriptionFn()
      .then((result) => {
        if (!cancelled) setBilling(result);
      })
      .catch(() => {
        // If Stripe is not configured yet, allow access so development continues.
        if (!cancelled) {
          setBilling({ active: true });
          setBillingError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (isPending || !snapshot || billing === null) return <PageSkeleton />;
  if (!snapshot.profile?.onboardingCompleted) {
    return <Navigate to="/onboarding" />;
  }
  // When billing is configured and user has no active sub/trial → pricing
  if (!billing.active && !billingError) {
    return <Navigate to="/pricing" />;
  }
  return (
    <AppShell snapshot={snapshot}>
      <Outlet />
    </AppShell>
  );
}
