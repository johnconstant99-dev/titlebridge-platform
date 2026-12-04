import type { IntegrationAdapter, IntegrationEnvironment, ProviderType } from "./types.ts";
import { createPlaceholderAdapter } from "./adapter.ts";
import { identityAdapter } from "./identity/index.ts";
import { vinAdapter } from "./vin/index.ts";
import { stripeAdapter, stripeConfig } from "./stripe/index.ts";
import { plaidConfig } from "./plaid/env.ts";

const TYPES: { type: ProviderType; name: string }[] = [
  { type: "identity", name: "Identity verification" },
  { type: "vin", name: "VIN decode" },
  { type: "vehicle_history", name: "Vehicle history" },
  { type: "nmvtis", name: "NMVTIS" },
  { type: "elt", name: "Electronic lien and title" },
  { type: "evr", name: "Electronic vehicle registration" },
  { type: "ert", name: "Electronic registration and title" },
  { type: "state_dmv", name: "State motor-vehicle system" },
  { type: "payments", name: "Payments" },
  { type: "esignature", name: "Electronic signature" },
  { type: "storage", name: "Secure object storage" },
];

const ENVIRONMENTS: IntegrationEnvironment[] = ["sandbox", "staging", "production"];

export function listAdapters(): IntegrationAdapter[] {
  return TYPES.flatMap((item) => {
    if (item.type === "identity") return [identityAdapter()];
    if (item.type === "vin") return [vinAdapter];
    if (item.type === "payments" && stripeConfig().configured) return [stripeAdapter];
    return ENVIRONMENTS.map((environment) =>
      createPlaceholderAdapter(item.type, `${item.name} (${environment})`, environment),
    );
  });
}

export function catalogEntries() {
  const plaid = plaidConfig();
  const stripe = stripeConfig();
  return TYPES.map((item) => {
    if (item.type === "vin") {
      return {
        providerType: item.type,
        providerName: vinAdapter.providerName,
        environments: [vinAdapter.environment],
        status: "configured" as const,
        message:
          "NHTSA vPIC provides manufacturer decode data only; it does not verify ownership, title, or vehicle history.",
      };
    }
    if (item.type === "payments" && stripe.configured) {
      return {
        providerType: item.type,
        providerName: "Stripe",
        environments: [stripe.environment] as IntegrationEnvironment[],
        status: "configured" as const,
        message: `Stripe ${stripe.liveMode ? "live mode" : "test mode"} is configured for the fixed $39.99 title/document review checkout.`,
      };
    }
    if (item.type === "identity" && plaid.configured) {
      return {
        providerType: item.type,
        providerName: "Plaid Identity Verification",
        environments: [plaid.env],
        status: "configured" as const,
        message: `Plaid ${plaid.env} is configured. Government title filing is still not live.`,
      };
    }
    return {
      providerType: item.type,
      providerName: item.name,
      environments: ENVIRONMENTS,
      status: "not_configured" as const,
      message: "Provider not configured",
    };
  });
}
