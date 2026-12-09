import type { IntegrationAdapter, AdapterResult } from "../types.ts";
import { validateVin } from "../../lib/vin.ts";

export type VinDecodeData = {
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
};

type NhtsaResult = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function decodeVin(
  vin: string,
  fetcher: typeof fetch = fetch,
): Promise<AdapterResult<VinDecodeData>> {
  const validation = validateVin(vin);
  if (!validation.ok) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: validation.message,
    };
  }

  let response: Response;
  try {
    response = await fetcher(
      `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/${encodeURIComponent(validation.normalized)}?format=json`,
      { signal: AbortSignal.timeout(8000) },
    );
  } catch {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      message: "NHTSA vPIC could not be reached. You can still enter vehicle details manually.",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      message: `NHTSA vPIC returned HTTP ${response.status}. You can still enter vehicle details manually.`,
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      message: "NHTSA vPIC returned an invalid response. You can still enter vehicle details manually.",
    };
  }

  const firstResult =
    payload && typeof payload === "object" && "Results" in payload &&
    Array.isArray(payload.Results)
      ? payload.Results[0]
      : undefined;
  if (!firstResult || typeof firstResult !== "object") {
    return {
      ok: false,
      code: "PROVIDER_ERROR",
      message: "NHTSA vPIC returned no decode result. You can still enter vehicle details manually.",
    };
  }

  const result = firstResult as NhtsaResult;
  const rawYear = text(result.ModelYear);
  const year = rawYear && /^\d{4}$/.test(rawYear) ? Number(rawYear) : null;
  return {
    ok: true,
    data: {
      year,
      make: text(result.Make),
      model: text(result.Model),
      trim: text(result.Trim),
    },
  };
}

export const vinAdapter: IntegrationAdapter<Record<string, unknown>, unknown> = {
  providerType: "vin",
  providerName: "NHTSA vPIC",
  environment: "production",
  configured: true,
  execute: (request) =>
    typeof request.vin === "string"
      ? decodeVin(request.vin)
      : Promise.resolve({
          ok: false,
          code: "INVALID_REQUEST",
          message: "A VIN is required for NHTSA vPIC decoding.",
        }),
};
