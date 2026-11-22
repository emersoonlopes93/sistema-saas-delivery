-- ============================================================================
-- Migration 20261122180000: MVP-15 Super Admin SaaS, Planos Híbridos, Billing,
--                            RBAC Administrativo, Suporte e Auditoria
-- Regras:
--   1. Control Plane totalmente isolado do Business Plane (sem acesso por tenant)
--   2. Papéis e permissões de plataforma (`platform_users`, `platform:*`)
--      nunca concedidos via `tenant_memberships` ou `super_admin` legado
--   3. Planos versionados (`plan_versions`) sem retroatividade silenciosa
--   4. Demonstrativos de faturamento elegível versionados (`saas_revenue_statements`)
--      e faturas SaaS (`saas_invoices`, `saas_invoice_lines`) idempotentes
--   5. Suporte (chamados, mensagens, anexos privados, grants temporários read-only)
--   6. Auditoria administrativa (`platform_audit_logs`)
--   7. RLS estrita + privilégios revogados para PUBLIC/anon/authenticated
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Equipe Interna da Plataforma (`platform_users`, `platform_user_invitations`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 2 AND 160),
  role text NOT NULL CHECK (
    role IN ('platform_owner', 'saas_admin', 'finance', 'support', 'operations', 'auditor')
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'revoked')),
  mfa_enforced boolean NOT NULL DEFAULT true,
  session_revoked_after timestamptz NULL,
  last_login_at timestamptz NULL,
  created_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_users_role_status
  ON public.platform_users (role, status);

CREATE OR REPLACE TRIGGER trigger_platform_users_updated_at
  BEFORE UPDATE ON public.platform_users
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.platform_user_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 2 AND 160),
  role text NOT NULL CHECK (
    role IN ('platform_owner', 'saas_admin', 'finance', 'support', 'operations', 'auditor')
  ),
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_platform_user_invitations_pending_email
  ON public.platform_user_invitations (lower(email))
  WHERE status = 'pending';

-- ============================================================================
-- 2. Configurações Globais do Control Plane (`platform_settings`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  platform_name text NOT NULL DEFAULT 'PedeHub' CHECK (char_length(btrim(platform_name)) BETWEEN 2 AND 120),
  default_timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  support_sla_hours_urgent integer NOT NULL DEFAULT 2 CHECK (support_sla_hours_urgent BETWEEN 1 AND 168),
  support_sla_hours_high integer NOT NULL DEFAULT 8 CHECK (support_sla_hours_high BETWEEN 1 AND 168),
  support_sla_hours_normal integer NOT NULL DEFAULT 24 CHECK (support_sla_hours_normal BETWEEN 1 AND 336),
  support_sla_hours_low integer NOT NULL DEFAULT 48 CHECK (support_sla_hours_low BETWEEN 1 AND 720),
  default_eligible_revenue_rule jsonb NOT NULL DEFAULT jsonb_build_object(
    'ruleVersion', 1,
    'includedOrigins', jsonb_build_array('storefront', 'pos'),
    'includedStatuses', jsonb_build_array('delivered'),
    'refundPolicy', 'subtract_refunds',
    'subtractRefunds', true,
    'includeDeliveryFee', true,
    'subtractDiscounts', true,
    'includeServiceFee', false,
    'deductPaymentFees', false,
    'calculationMode', 'net_eligible',
    'timezone', 'America/Sao_Paulo'
  ),
  -- Flags de ativação financeira permanecem false por padrão até homologação
  external_billing_enabled boolean NOT NULL DEFAULT false,
  auto_charge_enabled boolean NOT NULL DEFAULT false,
  pix_split_enabled boolean NOT NULL DEFAULT false,
  updated_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (id) VALUES ('default')
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE TRIGGER trigger_platform_settings_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 3. Planos Versionados e Motor Comercial (`plan_versions`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.plan_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.plans(id) ON DELETE RESTRICT,
  plan_code text NOT NULL CHECK (char_length(btrim(plan_code)) BETWEEN 1 AND 60),
  version integer NOT NULL CHECK (version >= 1),
  model text NOT NULL CHECK (model IN ('free', 'fixed', 'revenue_tier_hybrid', 'hybrid_composed')),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  billing_cycle text NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'yearly')),
  base_fee_cents bigint NOT NULL DEFAULT 0 CHECK (base_fee_cents >= 0),
  tiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  usage_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  module_keys text[] NOT NULL DEFAULT ARRAY['core_saas']::text[],
  eligible_revenue_rule jsonb NOT NULL DEFAULT jsonb_build_object(
    'ruleVersion', 1,
    'includedOrigins', jsonb_build_array('storefront', 'pos'),
    'includedStatuses', jsonb_build_array('delivered'),
    'refundPolicy', 'subtract_refunds',
    'subtractRefunds', true,
    'includeDeliveryFee', true,
    'subtractDiscounts', true,
    'includeServiceFee', false,
    'deductPaymentFees', false,
    'calculationMode', 'net_eligible',
    'timezone', 'America/Sao_Paulo'
  ),
  trial_days integer NULL CHECK (trial_days IS NULL OR trial_days BETWEEN 0 AND 365),
  grace_days integer NULL CHECK (grace_days IS NULL OR grace_days BETWEEN 0 AND 90),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'active', 'retired')),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz NULL,
  is_public boolean NOT NULL DEFAULT true,
  created_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  change_reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, version),
  UNIQUE (plan_code, version),
  CHECK (effective_until IS NULL OR effective_until > effective_from)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_plan_versions_single_active_per_plan
  ON public.plan_versions (plan_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_plan_versions_code_status
  ON public.plan_versions (plan_code, status, effective_from DESC);

CREATE OR REPLACE TRIGGER trigger_plan_versions_updated_at
  BEFORE UPDATE ON public.plan_versions
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Backfill retrocompatível dos planos já existentes (`starter`, `pro`, `enterprise`) para v1
INSERT INTO public.plan_versions (
  plan_id,
  plan_code,
  version,
  model,
  currency,
  billing_cycle,
  base_fee_cents,
  tiers,
  addons,
  usage_rules,
  limits,
  module_keys,
  trial_days,
  grace_days,
  status,
  effective_from,
  is_public,
  change_reason
)
SELECT
  p.id,
  p.code,
  1,
  CASE WHEN ROUND(p.price * 100)::bigint = 0 THEN 'free' ELSE 'fixed' END,
  'BRL',
  p.billing_cycle,
  CASE WHEN ROUND(p.price * 100)::bigint = 0 THEN 0 ELSE ROUND(p.price * 100)::bigint END,
  CASE
    WHEN ROUND(p.price * 100)::bigint = 0 THEN '[]'::jsonb
    ELSE jsonb_build_array(
      jsonb_build_object(
        'fromCents', 0,
        'upToCents', NULL,
        'monthlyFeeCents', ROUND(p.price * 100)::bigint
      )
    )
  END,
  '[]'::jsonb,
  '[]'::jsonb,
  '{}'::jsonb,
  COALESCE(
    (
      SELECT array_agg(m.key ORDER BY m.key)
      FROM public.plan_entitlements pe
      JOIN public.modules m ON m.id = pe.module_id
      WHERE pe.plan_id = p.id
    ),
    ARRAY['core_saas']::text[]
  ),
  NULL,
  7,
  CASE WHEN p.is_active THEN 'active' ELSE 'retired' END,
  '2026-01-01T00:00:00Z'::timestamptz,
  p.is_active,
  'Backfill inicial MVP-15 a partir dos planos existentes'
FROM public.plans p
WHERE NOT EXISTS (
  SELECT 1 FROM public.plan_versions pv WHERE pv.plan_id = p.id AND pv.version = 1
);

-- ============================================================================
-- 4. Evolução Aditiva de Assinaturas (`subscriptions`, `subscription_addons`, `subscription_events`)
-- ============================================================================
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.subscriptions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.subscriptions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('trialing', 'active', 'past_due', 'grace', 'suspended', 'canceled'));

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS plan_version_id uuid NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS grace_ends_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS suspended_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS canceled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason text NULL,
  ADD COLUMN IF NOT EXISTS scheduled_plan_id uuid NULL REFERENCES public.plans(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS scheduled_plan_version_id uuid NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS scheduled_change_effective_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS custom_limits jsonb NULL,
  ADD COLUMN IF NOT EXISTS billing_notes text NULL;

-- Backfill `plan_version_id` em assinaturas existentes
UPDATE public.subscriptions s
SET plan_version_id = pv.id
FROM public.plan_versions pv
WHERE s.plan_version_id IS NULL
  AND pv.plan_id = s.plan_id
  AND pv.version = 1;

-- Trigger para vincular automaticamente a versão ativa no onboarding existente
CREATE OR REPLACE FUNCTION public.bind_active_plan_version_on_subscription()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active_version_id uuid;
BEGIN
  IF NEW.plan_version_id IS NULL AND NEW.plan_id IS NOT NULL THEN
    SELECT id INTO v_active_version_id
    FROM public.plan_versions
    WHERE plan_id = NEW.plan_id
      AND status = 'active'
    ORDER BY version DESC
    LIMIT 1;

    IF v_active_version_id IS NULL THEN
      SELECT id INTO v_active_version_id
      FROM public.plan_versions
      WHERE plan_id = NEW.plan_id
      ORDER BY version DESC
      LIMIT 1;
    END IF;

    NEW.plan_version_id := v_active_version_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_subscriptions_bind_plan_version ON public.subscriptions;
CREATE TRIGGER trigger_subscriptions_bind_plan_version
  BEFORE INSERT ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.bind_active_plan_version_on_subscription();

CREATE TABLE IF NOT EXISTS public.subscription_addons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  addon_code text NOT NULL CHECK (char_length(btrim(addon_code)) BETWEEN 1 AND 60),
  addon_name text NOT NULL CHECK (char_length(btrim(addon_name)) BETWEEN 1 AND 120),
  module_key text NULL,
  monthly_fee_cents bigint NOT NULL CHECK (monthly_fee_cents >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'canceled')),
  activated_at timestamptz NOT NULL DEFAULT now(),
  canceled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, addon_code)
);

CREATE INDEX IF NOT EXISTS idx_subscription_addons_tenant_status
  ON public.subscription_addons (tenant_id, status);

CREATE OR REPLACE TRIGGER trigger_subscription_addons_updated_at
  BEFORE UPDATE ON public.subscription_addons
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN (
      'created',
      'trial_started',
      'activated',
      'upgraded',
      'downgrade_scheduled',
      'downgrade_applied',
      'addon_added',
      'addon_removed',
      'grace_entered',
      'past_due',
      'suspended',
      'reactivated',
      'canceled',
      'plan_version_migrated'
    )
  ),
  from_status text NULL,
  to_status text NULL,
  from_plan_version_id uuid NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  to_plan_version_id uuid NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  actor_type text NOT NULL CHECK (actor_type IN ('platform_user', 'tenant_user', 'system')),
  actor_id uuid NULL,
  reason text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscription_events_tenant_created
  ON public.subscription_events (tenant_id, created_at DESC);

-- ============================================================================
-- 5. Demonstrativos de Faturamento Elegível e Faturas SaaS (Control Plane)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.saas_revenue_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  competence text NOT NULL CHECK (competence ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  is_current boolean NOT NULL DEFAULT true,
  supersedes_statement_id uuid NULL REFERENCES public.saas_revenue_statements(id) ON DELETE RESTRICT,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  period_start_utc timestamptz NOT NULL,
  period_end_exclusive_utc timestamptz NOT NULL,
  rule_snapshot jsonb NOT NULL,
  gross_orders_cents bigint NOT NULL DEFAULT 0 CHECK (gross_orders_cents >= 0),
  delivery_fee_cents bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_cents >= 0),
  discounts_cents bigint NOT NULL DEFAULT 0 CHECK (discounts_cents >= 0),
  refunds_cents bigint NOT NULL DEFAULT 0 CHECK (refunds_cents >= 0),
  fees_cents bigint NOT NULL DEFAULT 0 CHECK (fees_cents >= 0),
  eligible_revenue_cents bigint NOT NULL DEFAULT 0 CHECK (eligible_revenue_cents >= 0),
  excluded_revenue_cents bigint NOT NULL DEFAULT 0 CHECK (excluded_revenue_cents >= 0),
  included_order_count integer NOT NULL DEFAULT 0 CHECK (included_order_count >= 0),
  excluded_order_count integer NOT NULL DEFAULT 0 CHECK (excluded_order_count >= 0),
  deduplicated_order_count integer NOT NULL DEFAULT 0 CHECK (deduplicated_order_count >= 0),
  by_store jsonb NOT NULL DEFAULT '{}'::jsonb,
  by_origin jsonb NOT NULL DEFAULT '{}'::jsonb,
  exclusions_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  calculation_memo jsonb NOT NULL,
  created_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, competence, revision),
  CHECK (period_end_exclusive_utc > period_start_utc)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_saas_revenue_statements_current
  ON public.saas_revenue_statements (tenant_id, competence)
  WHERE is_current = true;

CREATE TABLE IF NOT EXISTS public.saas_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES public.subscriptions(id) ON DELETE RESTRICT,
  plan_version_id uuid NOT NULL REFERENCES public.plan_versions(id) ON DELETE RESTRICT,
  revenue_statement_id uuid NOT NULL REFERENCES public.saas_revenue_statements(id) ON DELETE RESTRICT,
  competence text NOT NULL CHECK (competence ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  is_current boolean NOT NULL DEFAULT true,
  supersedes_invoice_id uuid NULL REFERENCES public.saas_invoices(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  subtotal_cents bigint NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents bigint NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  adjustment_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'issued', 'pending_payment', 'paid', 'overdue', 'voided', 'superseded')
  ),
  external_charge_enabled boolean NOT NULL DEFAULT false,
  due_date date NOT NULL,
  issued_at timestamptz NULL,
  paid_at timestamptz NULL,
  voided_at timestamptz NULL,
  calculation_memo jsonb NOT NULL,
  notes text NULL,
  created_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, competence, revision)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_saas_invoices_current
  ON public.saas_invoices (tenant_id, competence)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_saas_invoices_status_competence
  ON public.saas_invoices (competence, status, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_saas_invoices_updated_at
  BEFORE UPDATE ON public.saas_invoices
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.saas_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.saas_invoices(id) ON DELETE CASCADE,
  revenue_kind text NOT NULL CHECK (revenue_kind IN ('subscription_fee', 'addon_fee', 'pix_commission')),
  line_category text NOT NULL CHECK (
    line_category IN ('base_fee', 'tier_fee', 'usage_overage', 'addon_fee', 'pix_commission', 'adjustment')
  ),
  code text NOT NULL,
  description text NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_amount_cents bigint NOT NULL,
  amount_cents bigint NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_saas_invoice_lines_invoice
  ON public.saas_invoice_lines (invoice_id);

-- ============================================================================
-- 6. Central de Suporte (`support_tickets`, `support_ticket_messages`, `support_ticket_attachments`)
-- ============================================================================
CREATE SEQUENCE IF NOT EXISTS public.support_ticket_number_seq START 1000;

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number bigint NOT NULL UNIQUE DEFAULT nextval('public.support_ticket_number_seq'),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NULL,
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  assigned_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  subject text NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 5 AND 160),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 10 AND 4000),
  category text NOT NULL CHECK (category IN ('billing', 'payments', 'integrations', 'orders', 'account', 'other')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting_customer', 'resolved', 'closed')),
  sla_due_at timestamptz NOT NULL,
  first_responded_at timestamptz NULL,
  resolved_at timestamptz NULL,
  closed_at timestamptz NULL,
  reopened_count integer NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant_created
  ON public.support_tickets (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_queue
  ON public.support_tickets (status, priority, sla_due_at ASC);

CREATE OR REPLACE TRIGGER trigger_support_tickets_updated_at
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  author_type text NOT NULL CHECK (author_type IN ('tenant_user', 'platform_user', 'system')),
  author_user_id uuid NULL,
  author_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal_note')),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES public.support_tickets(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket
  ON public.support_ticket_messages (ticket_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.support_ticket_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  message_id uuid NULL REFERENCES public.support_ticket_messages(id) ON DELETE SET NULL,
  uploaded_by_type text NOT NULL CHECK (uploaded_by_type IN ('tenant_user', 'platform_user')),
  uploaded_by_user_id uuid NOT NULL,
  file_name text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (
    content_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain')
  ),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  storage_path text NOT NULL UNIQUE,
  sha256 text NULL CHECK (sha256 IS NULL OR char_length(sha256) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES public.support_tickets(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_attachments_ticket
  ON public.support_ticket_attachments (ticket_id, created_at ASC);

-- Bucket privado de anexos de suporte
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'support-attachments',
  'support-attachments',
  false,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain']
)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 7. Acesso Temporário Excepcional a Tenant (`support_access_grants`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NULL,
  ticket_id uuid NULL,
  requested_by_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  approved_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  rejected_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  scope text NOT NULL DEFAULT 'read_only' CHECK (scope = 'read_only'),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 500),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 240),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'revoked', 'expired')),
  approved_at timestamptz NULL,
  expires_at timestamptz NULL,
  rejected_at timestamptz NULL,
  rejection_reason text NULL,
  revoked_at timestamptz NULL,
  revoked_by_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES public.support_tickets(tenant_id, id) ON DELETE SET NULL,
  CHECK (approved_by_platform_user_id IS NULL OR approved_by_platform_user_id <> requested_by_platform_user_id)
);

CREATE INDEX IF NOT EXISTS idx_support_access_grants_active
  ON public.support_access_grants (requested_by_platform_user_id, tenant_id, status, expires_at);

-- ============================================================================
-- 8. Auditoria do Control Plane (`platform_audit_logs`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  actor_user_id uuid NULL,
  actor_role text NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NULL,
  tenant_id uuid NULL REFERENCES public.tenants(id) ON DELETE SET NULL,
  store_id uuid NULL,
  correlation_id text NOT NULL,
  reason text NULL,
  before_state jsonb NULL,
  after_state jsonb NULL,
  ip_address text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_created
  ON public.platform_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_tenant
  ON public.platform_audit_logs (tenant_id, created_at DESC)
  WHERE tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_correlation
  ON public.platform_audit_logs (correlation_id);

-- ============================================================================
-- 9. RLS & Bloqueio estrito de acesso direto (service_role apenas)
-- ============================================================================
ALTER TABLE public.platform_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_user_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_addons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saas_revenue_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saas_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saas_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.platform_users,
  public.platform_user_invitations,
  public.platform_settings,
  public.plan_versions,
  public.subscription_addons,
  public.subscription_events,
  public.saas_revenue_statements,
  public.saas_invoices,
  public.saas_invoice_lines,
  public.support_tickets,
  public.support_ticket_messages,
  public.support_ticket_attachments,
  public.support_access_grants,
  public.platform_audit_logs
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.platform_users,
  public.platform_user_invitations,
  public.platform_settings,
  public.plan_versions,
  public.subscription_addons,
  public.subscription_events,
  public.saas_revenue_statements,
  public.saas_invoices,
  public.saas_invoice_lines,
  public.support_tickets,
  public.support_ticket_messages,
  public.support_ticket_attachments,
  public.support_access_grants
TO service_role;

-- Auditoria do Control Plane é append-only
GRANT SELECT, INSERT ON public.platform_audit_logs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.support_ticket_number_seq TO service_role;

-- ============================================================================
-- 10. RPCs Atômicas (`SECURITY DEFINER`, `service_role` apenas)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.generate_saas_invoice_atomic(
  p_tenant_id uuid,
  p_subscription_id uuid,
  p_plan_version_id uuid,
  p_competence text,
  p_timezone text,
  p_period_start_utc timestamptz,
  p_period_end_exclusive_utc timestamptz,
  p_rule_snapshot jsonb,
  p_gross_orders_cents bigint,
  p_delivery_fee_cents bigint,
  p_discounts_cents bigint,
  p_refunds_cents bigint,
  p_fees_cents bigint,
  p_eligible_revenue_cents bigint,
  p_excluded_revenue_cents bigint,
  p_included_order_count integer,
  p_excluded_order_count integer,
  p_deduplicated_order_count integer,
  p_by_store jsonb,
  p_by_origin jsonb,
  p_exclusions_summary jsonb,
  p_statement_memo jsonb,
  p_invoice_memo jsonb,
  p_lines jsonb,
  p_subtotal_cents bigint,
  p_discount_cents bigint,
  p_adjustment_cents bigint,
  p_total_cents bigint,
  p_due_date date,
  p_status text DEFAULT 'issued',
  p_recalculate boolean DEFAULT false,
  p_reason text DEFAULT NULL,
  p_actor_platform_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_inv public.saas_invoices%ROWTYPE;
  v_existing_stmt public.saas_revenue_statements%ROWTYPE;
  v_next_rev integer := 1;
  v_stmt_id uuid;
  v_inv_id uuid;
  v_inv_number text;
  v_idempotency_key text;
  v_line jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_subscription_id IS NULL OR p_plan_version_id IS NULL THEN
    RAISE EXCEPTION 'missing_required_identifiers' USING ERRCODE = 'P0001';
  END IF;

  IF p_competence !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid_competence' USING ERRCODE = 'P0001';
  END IF;

  -- Lock transacional por (tenant, competência) garantindo serialização estrita
  PERFORM pg_advisory_xact_lock(hashtext('saas_billing:' || p_tenant_id::text || ':' || p_competence));

  SELECT * INTO v_existing_inv
  FROM public.saas_invoices
  WHERE tenant_id = p_tenant_id
    AND competence = p_competence
    AND is_current = true
  FOR UPDATE;

  IF FOUND THEN
    IF NOT COALESCE(p_recalculate, false) THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotentReplay', true,
        'invoiceId', v_existing_inv.id,
        'statementId', v_existing_inv.revenue_statement_id,
        'revision', v_existing_inv.revision,
        'invoiceNumber', v_existing_inv.invoice_number,
        'totalCents', v_existing_inv.total_cents,
        'status', v_existing_inv.status
      );
    END IF;

    IF v_existing_inv.status = 'paid' THEN
      RAISE EXCEPTION 'cannot_recalculate_paid_invoice' USING ERRCODE = 'PT409';
    END IF;

    v_next_rev := v_existing_inv.revision + 1;

    UPDATE public.saas_invoices
    SET
      is_current = false,
      status = CASE WHEN status IN ('draft', 'issued', 'pending_payment', 'overdue') THEN 'superseded' ELSE status END,
      updated_at = now()
    WHERE id = v_existing_inv.id;

    SELECT * INTO v_existing_stmt
    FROM public.saas_revenue_statements
    WHERE tenant_id = p_tenant_id
      AND competence = p_competence
      AND is_current = true
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.saas_revenue_statements
      SET is_current = false
      WHERE id = v_existing_stmt.id;
    END IF;
  END IF;

  INSERT INTO public.saas_revenue_statements (
    tenant_id,
    competence,
    revision,
    is_current,
    supersedes_statement_id,
    plan_version_id,
    timezone,
    period_start_utc,
    period_end_exclusive_utc,
    rule_snapshot,
    gross_orders_cents,
    delivery_fee_cents,
    discounts_cents,
    refunds_cents,
    fees_cents,
    eligible_revenue_cents,
    excluded_revenue_cents,
    included_order_count,
    excluded_order_count,
    deduplicated_order_count,
    by_store,
    by_origin,
    exclusions_summary,
    calculation_memo,
    created_by_platform_user_id,
    reason
  ) VALUES (
    p_tenant_id,
    p_competence,
    v_next_rev,
    true,
    v_existing_stmt.id,
    p_plan_version_id,
    COALESCE(NULLIF(trim(p_timezone), ''), 'America/Sao_Paulo'),
    p_period_start_utc,
    p_period_end_exclusive_utc,
    p_rule_snapshot,
    p_gross_orders_cents,
    p_delivery_fee_cents,
    p_discounts_cents,
    p_refunds_cents,
    p_fees_cents,
    p_eligible_revenue_cents,
    p_excluded_revenue_cents,
    p_included_order_count,
    p_excluded_order_count,
    p_deduplicated_order_count,
    COALESCE(p_by_store, '{}'::jsonb),
    COALESCE(p_by_origin, '{}'::jsonb),
    COALESCE(p_exclusions_summary, '{}'::jsonb),
    p_statement_memo,
    p_actor_platform_user_id,
    p_reason
  )
  RETURNING id INTO v_stmt_id;

  v_inv_number := 'PEDE-' || replace(p_competence, '-', '') || '-' || upper(substr(replace(p_tenant_id::text, '-', ''), 1, 8)) || '-R' || v_next_rev::text;
  v_idempotency_key := 'saas_inv:' || p_tenant_id::text || ':' || p_competence || ':r' || v_next_rev::text;

  INSERT INTO public.saas_invoices (
    invoice_number,
    tenant_id,
    subscription_id,
    plan_version_id,
    revenue_statement_id,
    competence,
    revision,
    is_current,
    supersedes_invoice_id,
    idempotency_key,
    currency,
    subtotal_cents,
    discount_cents,
    adjustment_cents,
    total_cents,
    status,
    external_charge_enabled,
    due_date,
    issued_at,
    calculation_memo,
    notes,
    created_by_platform_user_id
  ) VALUES (
    v_inv_number,
    p_tenant_id,
    p_subscription_id,
    p_plan_version_id,
    v_stmt_id,
    p_competence,
    v_next_rev,
    true,
    v_existing_inv.id,
    v_idempotency_key,
    'BRL',
    p_subtotal_cents,
    p_discount_cents,
    p_adjustment_cents,
    p_total_cents,
    COALESCE(p_status, 'issued'),
    false,
    p_due_date,
    CASE WHEN COALESCE(p_status, 'issued') <> 'draft' THEN now() ELSE NULL END,
    p_invoice_memo,
    p_reason,
    p_actor_platform_user_id
  )
  RETURNING id INTO v_inv_id;

  IF p_lines IS NOT NULL AND jsonb_typeof(p_lines) = 'array' THEN
    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
      INSERT INTO public.saas_invoice_lines (
        invoice_id,
        revenue_kind,
        line_category,
        code,
        description,
        quantity,
        unit_amount_cents,
        amount_cents,
        metadata
      ) VALUES (
        v_inv_id,
        v_line ->> 'revenueKind',
        v_line ->> 'lineCategory',
        v_line ->> 'code',
        COALESCE(v_line ->> 'description', v_line ->> 'code'),
        COALESCE((v_line ->> 'quantity')::integer, 1),
        (v_line ->> 'unitAmountCents')::bigint,
        (v_line ->> 'amountCents')::bigint,
        COALESCE(v_line -> 'metadata', '{}'::jsonb)
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'invoiceId', v_inv_id,
    'statementId', v_stmt_id,
    'revision', v_next_rev,
    'invoiceNumber', v_inv_number,
    'totalCents', p_total_cents,
    'status', COALESCE(p_status, 'issued')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.generate_saas_invoice_atomic(
  uuid, uuid, uuid, text, text, timestamptz, timestamptz, jsonb,
  bigint, bigint, bigint, bigint, bigint, bigint, bigint,
  integer, integer, integer, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb,
  bigint, bigint, bigint, bigint, date, text, boolean, text, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.generate_saas_invoice_atomic(
  uuid, uuid, uuid, text, text, timestamptz, timestamptz, jsonb,
  bigint, bigint, bigint, bigint, bigint, bigint, bigint,
  integer, integer, integer, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb,
  bigint, bigint, bigint, bigint, date, text, boolean, text, uuid
) TO service_role;

CREATE OR REPLACE FUNCTION public.approve_support_access_grant_atomic(
  p_grant_id uuid,
  p_approver_platform_user_id uuid,
  p_duration_minutes integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_grant public.support_access_grants%ROWTYPE;
  v_approver public.platform_users%ROWTYPE;
  v_duration integer;
  v_now timestamptz := now();
  v_expires timestamptz;
BEGIN
  SELECT * INTO v_approver
  FROM public.platform_users
  WHERE id = p_approver_platform_user_id
    AND status = 'active';

  IF NOT FOUND OR v_approver.role <> 'platform_owner' THEN
    RAISE EXCEPTION 'support_access_approver_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_grant
  FROM public.support_access_grants
  WHERE id = p_grant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_access_grant_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_grant.requested_by_platform_user_id = p_approver_platform_user_id THEN
    RAISE EXCEPTION 'support_access_self_approval_forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_grant.status <> 'pending' THEN
    RAISE EXCEPTION 'support_access_grant_not_pending' USING ERRCODE = 'PT409';
  END IF;

  v_duration := COALESCE(p_duration_minutes, v_grant.duration_minutes);
  IF v_duration < 5 OR v_duration > 240 THEN
    RAISE EXCEPTION 'support_access_duration_invalid' USING ERRCODE = 'P0001';
  END IF;

  v_expires := v_now + (v_duration || ' minutes')::interval;

  UPDATE public.support_access_grants
  SET
    status = 'approved',
    duration_minutes = v_duration,
    approved_by_platform_user_id = p_approver_platform_user_id,
    approved_at = v_now,
    expires_at = v_expires
  WHERE id = v_grant.id;

  RETURN jsonb_build_object(
    'ok', true,
    'grantId', v_grant.id,
    'tenantId', v_grant.tenant_id,
    'storeId', v_grant.store_id,
    'status', 'approved',
    'approvedAt', v_now,
    'expiresAt', v_expires
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_support_access_grant_atomic(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_support_access_grant_atomic(uuid, uuid, integer) TO service_role;

COMMIT;
