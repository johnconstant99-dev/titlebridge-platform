-- Stripe customers and subscriptions for recurring TitleBridge billing.
-- Links Better Auth users to Stripe Customer + Subscription objects.

create table if not exists stripe_customers (
  id text primary key,
  user_id text not null unique,
  stripe_customer_id text not null unique,
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists stripe_customers_user_id_idx on stripe_customers (user_id);
create index if not exists stripe_customers_stripe_id_idx on stripe_customers (stripe_customer_id);

create table if not exists subscriptions (
  id text primary key,
  user_id text not null,
  stripe_customer_id text not null,
  stripe_subscription_id text not null unique,
  stripe_price_id text not null,
  status text not null
    check (status in (
      'trialing', 'active', 'past_due', 'canceled', 'unpaid',
      'incomplete', 'incomplete_expired', 'paused'
    )),
  cancel_at_period_end boolean not null default false,
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_start timestamptz,
  trial_end timestamptz,
  canceled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_user_id_idx on subscriptions (user_id);
create index if not exists subscriptions_status_idx on subscriptions (status);
create index if not exists subscriptions_stripe_sub_idx on subscriptions (stripe_subscription_id);

-- RLS: users can only see their own billing rows.
alter table stripe_customers enable row level security;
alter table subscriptions enable row level security;

drop policy if exists stripe_customers_own on stripe_customers;
create policy stripe_customers_own on stripe_customers
  using (user_id = current_setting('app.user_id', true))
  with check (user_id = current_setting('app.user_id', true));

drop policy if exists stripe_customers_staff on stripe_customers;
create policy stripe_customers_staff on stripe_customers
  for select
  using (current_setting('app.role', true) in ('ADMIN', 'SUPER_ADMIN', 'COMPLIANCE'));

drop policy if exists subscriptions_own on subscriptions;
create policy subscriptions_own on subscriptions
  using (user_id = current_setting('app.user_id', true))
  with check (user_id = current_setting('app.user_id', true));

drop policy if exists subscriptions_staff on subscriptions;
create policy subscriptions_staff on subscriptions
  for select
  using (current_setting('app.role', true) in ('ADMIN', 'SUPER_ADMIN', 'COMPLIANCE'));
