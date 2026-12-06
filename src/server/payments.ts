import { getServiceSql, getSql } from "@/lib/db";
import { AppError } from "@/lib/errors";
import {
  createTitleReviewCheckoutSession,
  retrieveCheckoutSession,
  stripeConfig,
  TITLE_REVIEW_PRICE_CENTS,
  type StripeCheckoutSession,
} from "@/integrations/stripe";
import { newId } from "./ids";
import type { Actor } from "./actor";
import { assertTitleCaseReadyForSubmission } from "./titles";

type PaymentRecord = {
  id: string;
  status: string;
  amount_cents: number;
  amount_refunded_cents: number;
  currency: string;
  stripe_checkout_session_id: string | null;
  checkout_expires_at: string | null;
  case_number: string;
};

function publicOrigin(request: Request): string {
  const configuredUrl = process.env.BETTER_AUTH_URL?.trim();
  if (configuredUrl) {
    const url = new URL(configuredUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost") {
      throw new AppError("BETTER_AUTH_URL must use HTTPS for Stripe checkout", { status: 500 });
    }
    return url.origin;
  }

  const requestUrl = new URL(request.url);
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ??
    request.headers.get("host") ??
    requestUrl.host;
  const protocol =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
    requestUrl.protocol.replace(":", "");
  const url = new URL(`${protocol}://${host}`);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new AppError("Stripe checkout requires a trusted HTTPS app origin", { status: 500 });
  }

  const knownHost =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]" ||
    url.hostname === "app.titlebridge.org" ||
    url.hostname === "titlebridge.org" ||
    url.hostname === "www.titlebridge.org" ||
    /\.grok-sandbox\.com$/i.test(url.hostname) ||
    /^[a-z0-9-]+\.v0\.build$/i.test(url.hostname) ||
    /^sb-[a-z0-9-]+\.vercel\.run$/i.test(url.hostname) ||
    [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]
      .filter(Boolean)
      .some((value) => url.hostname === value || url.hostname === `www.${value}`);
  if (!knownHost) {
    throw new AppError("Stripe checkout origin is not an approved TitleBridge host", { status: 400 });
  }
  return url.origin;
}

function verifyExpectedSession(
  session: StripeCheckoutSession,
  payment: { id: string; titleCaseId: string },
): void {
  if (
    session.livemode !== stripeConfig().liveMode ||
    session.mode !== "payment" ||
    session.amount_total !== TITLE_REVIEW_PRICE_CENTS ||
    session.currency?.toLowerCase() !== "usd" ||
    session.metadata.payment_id !== payment.id ||
    session.metadata.title_case_id !== payment.titleCaseId
  ) {
    throw new AppError("Stripe checkout details did not match this title review", {
      status: 400,
      code: "STRIPE_CHECKOUT_MISMATCH",
    });
  }
}

function paymentIntentId(value: StripeCheckoutSession["payment_intent"]): string | null {
  if (typeof value === "string") return value;
  return value && typeof value.id === "string" ? value.id : null;
}

async function findOwnedPayment(actor: Actor, titleCaseId: string) {
  const sql = await getSql();
  const rows = await sql.query<PaymentRecord>(
    `select p.id, p.status, p.amount_cents, p.amount_refunded_cents, p.currency,
            p.stripe_checkout_session_id, p.checkout_expires_at, c.case_number
     from title_review_payments p
     join title_cases t on t.id = p.title_case_id
     join cases c on c.id = t.case_id
     where p.title_case_id = $1 and p.user_id = $2
     order by p.created_at desc limit 1`,
    [titleCaseId, actor.userId],
  );
  return rows[0] ?? null;
}

export async function createTitleReviewCheckout(
  actor: Actor,
  titleCaseId: string,
  request: Request,
) {
  if (!stripeConfig().configured) {
    throw new AppError(
      "Stripe is not ready. Configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.",
      { status: 503, code: "STRIPE_NOT_CONFIGURED" },
    );
  }
  const current = await assertTitleCaseReadyForSubmission(actor, titleCaseId);
  const existing = await findOwnedPayment(actor, titleCaseId);
  if (existing?.status === "paid") {
    throw new AppError("Payment is already complete. Submit this case for internal review.", {
      status: 409,
      code: "TITLE_REVIEW_ALREADY_PAID",
    });
  }

  const service = await getServiceSql();
  if (existing?.status === "pending") {
    const expiresAt = existing.checkout_expires_at
      ? new Date(existing.checkout_expires_at).getTime()
      : 0;
    if (existing.stripe_checkout_session_id && expiresAt > Date.now()) {
      const session = await retrieveCheckoutSession(existing.stripe_checkout_session_id);
      verifyExpectedSession(session, { id: existing.id, titleCaseId });
      if (session.status === "open" && session.url) {
        return { checkoutUrl: session.url, reused: true };
      }
    }
    await service.query(
      `update title_review_payments set status = 'expired', updated_at = now()
       where id = $1 and status = 'pending'`,
      [existing.id],
    );
  }

  const paymentId = newId("pay");
  const inserted = await service.query<{ id: string }>(
    `insert into title_review_payments (id, user_id, title_case_id, amount_cents, currency, accepted_at)
     values ($1,$2,$3,$4,'usd',now())
     on conflict (title_case_id) where status in ('pending', 'paid') do nothing
     returning id`,
    [paymentId, actor.userId, titleCaseId, TITLE_REVIEW_PRICE_CENTS],
  );
  if (!inserted[0]) {
    throw new AppError("A checkout is already being prepared. Please try again shortly.", {
      status: 409,
      code: "TITLE_REVIEW_CHECKOUT_IN_PROGRESS",
    });
  }

  const origin = publicOrigin(request);
  const casePath = `/app/title-cases/${encodeURIComponent(titleCaseId)}`;
  const successUrl = new URL(casePath, origin);
  successUrl.searchParams.set("checkout", "success");
  successUrl.searchParams.set("session_id", "{CHECKOUT_SESSION_ID}");
  const cancelUrl = new URL(casePath, origin);
  cancelUrl.searchParams.set("checkout", "cancelled");

  try {
    const session = await createTitleReviewCheckoutSession({
      paymentId,
      titleCaseId,
      caseNumber: current.titleCase.caseNumber,
      customerEmail: actor.email,
      successUrl: successUrl.toString(),
      cancelUrl: cancelUrl.toString(),
    });
    if (
      !session.id ||
      !session.url ||
      session.livemode !== stripeConfig().liveMode ||
      session.mode !== "payment" ||
      session.amount_total !== TITLE_REVIEW_PRICE_CENTS ||
      session.currency?.toLowerCase() !== "usd"
    ) {
      throw new AppError("Stripe returned an unexpected test checkout session", { status: 502 });
    }
    await service.query(
      `update title_review_payments
       set stripe_checkout_session_id = $2,
           checkout_expires_at = to_timestamp($3),
           updated_at = now()
       where id = $1 and status = 'pending'`,
      [paymentId, session.id, session.expires_at],
    );
    return { checkoutUrl: session.url, reused: false };
  } catch (error) {
    await service.query(
      `update title_review_payments set status = 'failed', updated_at = now()
       where id = $1 and status = 'pending'`,
      [paymentId],
    );
    throw error;
  }
}

export async function getTitleReviewPayment(
  actor: Actor,
  titleCaseId: string,
  checkoutSessionId?: string,
) {
  let payment = await findOwnedPayment(actor, titleCaseId);
  if (!payment) {
    return { configured: stripeConfig().configured, payment: null };
  }

  if (
    checkoutSessionId &&
    payment.status === "pending" &&
    payment.stripe_checkout_session_id === checkoutSessionId
  ) {
    const session = await retrieveCheckoutSession(checkoutSessionId);
    verifyExpectedSession(session, { id: payment.id, titleCaseId });
    await syncSessionStatus(session, payment.id, titleCaseId);
    payment = await findOwnedPayment(actor, titleCaseId);
  }
  return {
    configured: stripeConfig().configured,
    payment: payment
      ? {
          status: payment.status,
          amountCents: payment.amount_cents,
          amountRefundedCents: payment.amount_refunded_cents,
          currency: payment.currency,
        }
      : null,
  };
}

async function syncSessionStatus(
  session: StripeCheckoutSession,
  paymentId: string,
  titleCaseId: string,
) {
  const service = await getServiceSql();
  if (session.status === "expired") {
    await service.query(
      `update title_review_payments set status = 'expired', updated_at = now()
       where id = $1 and title_case_id = $2 and stripe_checkout_session_id = $3
         and status = 'pending'`,
      [paymentId, titleCaseId, session.id],
    );
    return;
  }
  if (session.status === "complete" && session.payment_status === "paid") {
    await service.query(
      `update title_review_payments
       set status = 'paid', stripe_payment_intent_id = $3, paid_at = now(), updated_at = now()
       where id = $1 and title_case_id = $2 and stripe_checkout_session_id = $4
         and status = 'pending'`,
      [paymentId, titleCaseId, paymentIntentId(session.payment_intent), session.id],
    );
  }
}

export async function processStripeWebhookEvent(event: unknown) {
  if (!event || typeof event !== "object" || !("type" in event) || !("data" in event)) {
    throw new AppError("Invalid Stripe event", { status: 400 });
  }
  const stripeEvent = event as {
    type: unknown;
    livemode?: unknown;
    data: { object?: unknown };
  };
  if (
    typeof stripeEvent.livemode !== "boolean" ||
    stripeEvent.livemode !== stripeConfig().liveMode
  ) {
    throw new AppError("Stripe event mode did not match the configured key", { status: 400 });
  }
  const type = typeof stripeEvent.type === "string" ? stripeEvent.type : "";
  const object = stripeEvent.data.object;
  const service = await getServiceSql();

  if (
    type === "checkout.session.completed" ||
    type === "checkout.session.async_payment_succeeded"
  ) {
    if (!object || typeof object !== "object" || !("id" in object) || !("metadata" in object)) {
      throw new AppError("Invalid Stripe checkout event", { status: 400 });
    }
    const session = object as StripeCheckoutSession;
    const paymentId = session.metadata?.payment_id;
    const titleCaseId = session.metadata?.title_case_id;
    if (!paymentId || !titleCaseId) {
      throw new AppError("Stripe checkout event is missing payment metadata", { status: 400 });
    }
    verifyExpectedSession(session, { id: paymentId, titleCaseId });
    await syncSessionStatus(session, paymentId, titleCaseId);
    return { received: true };
  }

  if (type === "checkout.session.expired") {
    if (!object || typeof object !== "object" || !("metadata" in object)) {
      throw new AppError("Invalid Stripe checkout event", { status: 400 });
    }
    const session = object as StripeCheckoutSession;
    const paymentId = session.metadata?.payment_id;
    const titleCaseId = session.metadata?.title_case_id;
    if (!paymentId || !titleCaseId) return { received: true, ignored: true };
    await service.query(
      `update title_review_payments set status = 'expired', updated_at = now()
       where id = $1 and title_case_id = $2 and stripe_checkout_session_id = $3
         and status = 'pending'`,
      [paymentId, titleCaseId, session.id],
    );
    return { received: true };
  }

  if (type === "charge.refunded" && object && typeof object === "object") {
    const charge = object as {
      payment_intent?: unknown;
      amount?: unknown;
      amount_refunded?: unknown;
    };
    const paymentIntent =
      typeof charge.payment_intent === "string"
        ? charge.payment_intent
        : charge.payment_intent &&
            typeof charge.payment_intent === "object" &&
            "id" in charge.payment_intent &&
            typeof charge.payment_intent.id === "string"
          ? charge.payment_intent.id
          : null;
    const amount =
      typeof charge.amount === "number" && Number.isInteger(charge.amount)
        ? charge.amount
        : null;
    const refunded =
      typeof charge.amount_refunded === "number" && Number.isInteger(charge.amount_refunded)
        ? charge.amount_refunded
        : null;
    if (paymentIntent && amount === TITLE_REVIEW_PRICE_CENTS && refunded != null) {
      await service.query(
        `update title_review_payments
         set amount_refunded_cents = $2,
             status = case when $2 >= amount_cents then 'refunded' else 'partially_refunded' end,
             updated_at = now()
         where stripe_payment_intent_id = $1 and status in ('paid', 'partially_refunded')`,
        [paymentIntent, refunded],
      );
    }
    return { received: true };
  }

  return { received: true, ignored: true };
}
