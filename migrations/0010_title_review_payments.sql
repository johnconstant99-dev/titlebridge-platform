create table if not exists title_review_payments (
  id text primary key,
  user_id text not null references "user"(id),
  title_case_id text not null references title_cases(id),
  amount_cents integer not null check (amount_cents = 3999),
  amount_refunded_cents integer not null default 0
    check (amount_refunded_cents >= 0 and amount_refunded_cents <= amount_cents),
  currency text not null default 'usd' check (currency = 'usd'),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'expired', 'failed', 'partially_refunded', 'refunded')),
  stripe_checkout_session_id text unique,
  checkout_expires_at timestamptz,
  stripe_payment_intent_id text,
  pricing_version text not null default 'title-review-mvp-2026-11-v1',
  accepted_at timestamptz not null default now(),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists title_review_payments_one_open_or_paid_idx
  on title_review_payments (title_case_id)
  where status in ('pending', 'paid');

create index if not exists title_review_payments_owner_idx
  on title_review_payments (user_id, created_at desc);

alter table title_review_payments enable row level security;

drop policy if exists title_review_payments_owner_read on title_review_payments;
create policy title_review_payments_owner_read on title_review_payments
  for select
  using (user_id = current_setting('app.user_id', true));

revoke all on table title_review_payments from titlebridge_app;
grant select on table title_review_payments to titlebridge_app;
