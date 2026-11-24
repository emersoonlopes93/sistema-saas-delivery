-- Migration #43: MVP-10.5 Hardening Integral — 99Food Financial API v3
-- Aditiva sobre #38 (20261122120000_mvp10_5_99food_financial_api.sql):
--   1. Autorização/revogação administrativa privilegiada vinculada a loja, ambiente, app_id e versão do contrato
--      + invalidação automática em troca de identidade/ambiente + auditoria imutável (marketplace_financial_authorizations)
--   2. Ordem estrita de locks (integration_connections -> marketplace_financial_sync_runs -> registros)
--      + revalidação com clock_timestamp() após espera de locks, entitlements, tenant/loja ativos e fencing
--   3. Contadores duráveis por revisão/página idempotente (zero perda ou duplicação em retry/timeout pós-commit)
--   4. Contas bancárias de destino (somente metadados, sem saldo paralelo) + confirmação declarada pelo lojista
--      (idempotente, sem lançamento automático em caixa/DRE/ledger) + divergência pós-confirmação
--   5. Agregação server-side e comparativo API × Planilha XLSX (MVP-10.4) semanticamente equivalente e sem ambiguidades

BEGIN;

-- ============================================================================
-- 1. Evolução aditiva em integration_connections (vinculação + trilha Control Plane)
-- ============================================================================
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_provider_shop_id text NULL,
  ADD COLUMN IF NOT EXISTS financial_authorized_environment text NULL
    CHECK (financial_authorized_environment IS NULL OR financial_authorized_environment IN ('sandbox', 'production')),
  ADD COLUMN IF NOT EXISTS financial_authorized_external_store_id text NULL,
  ADD COLUMN IF NOT EXISTS financial_authorized_app_id text NULL
    CHECK (financial_authorized_app_id IS NULL OR char_length(btrim(financial_authorized_app_id)) <= 120),
  ADD COLUMN IF NOT EXISTS financial_api_authorized_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS financial_api_authorized_by_platform_user_id uuid NULL
    REFERENCES public.platform_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS financial_api_authorization_evidence_ref text NULL
    CHECK (
      financial_api_authorization_evidence_ref IS NULL
      OR char_length(btrim(financial_api_authorization_evidence_ref)) <= 200
    ),
  ADD COLUMN IF NOT EXISTS financial_api_revoked_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS financial_api_revoked_by_platform_user_id uuid NULL
    REFERENCES public.platform_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS financial_api_revocation_reason text NULL
    CHECK (
      financial_api_revocation_reason IS NULL
      OR char_length(btrim(financial_api_revocation_reason)) <= 500
    );

-- ============================================================================
-- 2. Evolução da fila marketplace_financial_sync_runs + snapshots e FKs compostas
-- ============================================================================
DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public'
      AND r.relname = 'marketplace_financial_sync_runs'
      AND c.contype = 'c'
      AND (pg_get_constraintdef(c.oid) LIKE '%dead_letter%' OR c.conname = 'mkt_fin_sync_runs_status_check')
  LOOP
    EXECUTE format('ALTER TABLE public.marketplace_financial_sync_runs DROP CONSTRAINT %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.marketplace_financial_sync_runs
  ADD CONSTRAINT mkt_fin_sync_runs_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter', 'canceled'));

ALTER TABLE public.marketplace_financial_sync_runs
  ADD COLUMN IF NOT EXISTS persisted_page_keys jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS authorized_contract_version text NULL,
  ADD COLUMN IF NOT EXISTS authorized_environment text NULL,
  ADD COLUMN IF NOT EXISTS authorized_app_id text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public' AND r.relname = 'marketplace_financial_bill_entries'
      AND c.conname = 'mkt_fin_bill_entries_tenant_store_id_uidx'
  ) THEN
    ALTER TABLE public.marketplace_financial_bill_entries
      ADD CONSTRAINT mkt_fin_bill_entries_tenant_store_id_uidx UNIQUE (tenant_id, store_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public' AND r.relname = 'marketplace_financial_settlements'
      AND c.conname = 'mkt_fin_settlements_tenant_store_id_uidx'
  ) THEN
    ALTER TABLE public.marketplace_financial_settlements
      ADD CONSTRAINT mkt_fin_settlements_tenant_store_id_uidx UNIQUE (tenant_id, store_id, id);
  END IF;
END $$;

ALTER TABLE public.marketplace_financial_bill_entries
  ADD COLUMN IF NOT EXISTS last_sync_run_id uuid NULL
    REFERENCES public.marketplace_financial_sync_runs(id) ON DELETE SET NULL;

ALTER TABLE public.marketplace_financial_settlements
  ADD COLUMN IF NOT EXISTS last_sync_run_id uuid NULL
    REFERENCES public.marketplace_financial_sync_runs(id) ON DELETE SET NULL;

ALTER TABLE public.marketplace_financial_bill_revisions
  ADD COLUMN IF NOT EXISTS sync_run_id uuid NULL
    REFERENCES public.marketplace_financial_sync_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_snapshot jsonb NULL,
  ADD COLUMN IF NOT EXISTS next_snapshot jsonb NULL;

-- ============================================================================
-- 3. Função genérica de imutabilidade append-only para auditorias
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_mkt_fin_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'marketplace_financial_audit_is_immutable' USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_mkt_fin_immutable_mutation() FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 4. Auditoria imutável de autorizações e revogações financeiras (Control Plane)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.marketplace_financial_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL DEFAULT '99food' CHECK (provider IN ('99food')),
  action text NOT NULL CHECK (action IN ('authorized', 'revoked', 'contract_updated', 'auto_invalidated_identity_change')),
  contract_version text NOT NULL CHECK (char_length(btrim(contract_version)) > 0 AND char_length(btrim(contract_version)) <= 40),
  authorized_environment text NULL CHECK (authorized_environment IS NULL OR authorized_environment IN ('sandbox', 'production')),
  authorized_external_store_id text NULL,
  authorized_app_id text NULL,
  external_evidence_ref text NOT NULL CHECK (char_length(btrim(external_evidence_ref)) >= 3 AND char_length(btrim(external_evidence_ref)) <= 200),
  reason text NOT NULL CHECK (char_length(btrim(reason)) >= 5 AND char_length(btrim(reason)) <= 500),
  actor_platform_user_id uuid NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  actor_auth_user_id uuid NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  correlation_id text NULL,
  previous_state jsonb NULL,
  new_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    action = 'auto_invalidated_identity_change'
    OR (actor_platform_user_id IS NOT NULL AND actor_auth_user_id IS NOT NULL)
  ),
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS mkt_fin_authorizations_conn_idx
  ON public.marketplace_financial_authorizations (connection_id, created_at DESC);

CREATE INDEX IF NOT EXISTS mkt_fin_authorizations_tenant_idx
  ON public.marketplace_financial_authorizations (tenant_id, store_id, created_at DESC);

DROP TRIGGER IF EXISTS trigger_mkt_fin_authorizations_immutable_row ON public.marketplace_financial_authorizations;
CREATE TRIGGER trigger_mkt_fin_authorizations_immutable_row
  BEFORE UPDATE OR DELETE ON public.marketplace_financial_authorizations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

DROP TRIGGER IF EXISTS trigger_mkt_fin_authorizations_immutable_truncate ON public.marketplace_financial_authorizations;
CREATE TRIGGER trigger_mkt_fin_authorizations_immutable_truncate
  BEFORE TRUNCATE ON public.marketplace_financial_authorizations
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

-- ============================================================================
-- 5. Histórico de revisões de settlements (repasses da 99Food)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.marketplace_financial_settlement_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  settlement_id uuid NOT NULL,
  sync_run_id uuid NULL REFERENCES public.marketplace_financial_sync_runs(id) ON DELETE SET NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  previous_withdraw_amount_cents bigint NULL,
  new_withdraw_amount_cents bigint NOT NULL,
  previous_withdraw_date date NULL,
  new_withdraw_date date NOT NULL,
  previous_currency text NULL,
  new_currency text NOT NULL,
  previous_payload_sha256 text NULL,
  new_payload_sha256 text NOT NULL CHECK (char_length(new_payload_sha256) = 64),
  previous_snapshot jsonb NULL,
  next_snapshot jsonb NOT NULL,
  raw_payload_sanitized jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, settlement_id)
    REFERENCES public.marketplace_financial_settlements(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (settlement_id, revision)
);

CREATE INDEX IF NOT EXISTS mkt_fin_settlement_revisions_idx
  ON public.marketplace_financial_settlement_revisions (tenant_id, store_id, settlement_id, revision DESC);

-- ============================================================================
-- 6. Contas bancárias de destino (metadados apenas, sem saldo paralelo) e
--    confirmação declarada pelo lojista (sem efeito automático em Caixa/DRE/Ledger)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.finance_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) >= 2 AND char_length(btrim(name)) <= 120),
  bank_code text NULL CHECK (bank_code IS NULL OR char_length(btrim(bank_code)) <= 20),
  branch_masked text NULL CHECK (branch_masked IS NULL OR char_length(btrim(branch_masked)) <= 20),
  account_masked text NOT NULL CHECK (char_length(btrim(account_masked)) >= 2 AND char_length(btrim(account_masked)) <= 40),
  account_type text NOT NULL DEFAULT 'checking' CHECK (account_type IN ('checking', 'savings', 'payment', 'other')),
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id)
);

COMMENT ON TABLE public.finance_bank_accounts IS
  'Metadados de contas bancárias de destino da loja para referência de conciliação. Não mantém saldo corrente paralelo e não gera lançamentos contábeis/DRE automáticos.';

CREATE UNIQUE INDEX IF NOT EXISTS finance_bank_accounts_store_name_uidx
  ON public.finance_bank_accounts (tenant_id, store_id, lower(btrim(name)));

CREATE OR REPLACE TRIGGER trigger_finance_bank_accounts_updated_at
  BEFORE UPDATE ON public.finance_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.marketplace_financial_settlement_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  settlement_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  confirmed_amount_cents bigint NOT NULL,
  confirmed_date date NOT NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  bank_reference text NOT NULL CHECK (char_length(btrim(bank_reference)) >= 3 AND char_length(btrim(bank_reference)) <= 160),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'post_confirm_divergence')),
  provider_amount_at_confirm_cents bigint NOT NULL,
  provider_date_at_confirm date NOT NULL,
  divergence_details jsonb NULL,
  confirmed_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, settlement_id)
    REFERENCES public.marketplace_financial_settlements(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, bank_account_id)
    REFERENCES public.finance_bank_accounts(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (settlement_id),
  UNIQUE (tenant_id, store_id, idempotency_key)
);

COMMENT ON TABLE public.marketplace_financial_settlement_confirmations IS
  'Confirmação de recebimento declarada pelo lojista com referência de extrato. Não constitui validação bancária automática nem movimenta caixa/DRE/ledger.';

CREATE INDEX IF NOT EXISTS mkt_fin_settlement_confirmations_store_idx
  ON public.marketplace_financial_settlement_confirmations (tenant_id, store_id, confirmed_date DESC);

CREATE OR REPLACE TRIGGER trigger_mkt_fin_settlement_confirmations_updated_at
  BEFORE UPDATE ON public.marketplace_financial_settlement_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.marketplace_financial_settlement_confirmation_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  settlement_id uuid NOT NULL,
  confirmation_id uuid NOT NULL REFERENCES public.marketplace_financial_settlement_confirmations(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('confirmed', 'post_confirm_divergence_detected')),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mkt_fin_settlement_conf_audits_idx
  ON public.marketplace_financial_settlement_confirmation_audits (tenant_id, store_id, settlement_id, created_at DESC);

DROP TRIGGER IF EXISTS trigger_mkt_fin_conf_audits_immutable_row ON public.marketplace_financial_settlement_confirmation_audits;
CREATE TRIGGER trigger_mkt_fin_conf_audits_immutable_row
  BEFORE UPDATE OR DELETE ON public.marketplace_financial_settlement_confirmation_audits
  FOR EACH ROW EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

DROP TRIGGER IF EXISTS trigger_mkt_fin_conf_audits_immutable_truncate ON public.marketplace_financial_settlement_confirmation_audits;
CREATE TRIGGER trigger_mkt_fin_conf_audits_immutable_truncate
  BEFORE TRUNCATE ON public.marketplace_financial_settlement_confirmation_audits
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_mkt_fin_immutable_mutation();

-- ============================================================================
-- 7. RLS e Grants estritos nas novas tabelas
-- ============================================================================
ALTER TABLE public.marketplace_financial_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_settlement_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_settlement_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_settlement_confirmation_audits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.marketplace_financial_authorizations,
  public.marketplace_financial_settlement_revisions,
  public.finance_bank_accounts,
  public.marketplace_financial_settlement_confirmations,
  public.marketplace_financial_settlement_confirmation_audits
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
  public.marketplace_financial_authorizations,
  public.marketplace_financial_settlement_confirmation_audits
TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.marketplace_financial_settlement_revisions,
  public.finance_bank_accounts,
  public.marketplace_financial_settlement_confirmations
TO service_role;

DROP POLICY IF EXISTS mkt_fin_settlement_revisions_tenant_select ON public.marketplace_financial_settlement_revisions;
CREATE POLICY mkt_fin_settlement_revisions_tenant_select
  ON public.marketplace_financial_settlement_revisions
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS finance_bank_accounts_tenant_select ON public.finance_bank_accounts;
CREATE POLICY finance_bank_accounts_tenant_select
  ON public.finance_bank_accounts
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS mkt_fin_settlement_confirmations_tenant_select ON public.marketplace_financial_settlement_confirmations;
CREATE POLICY mkt_fin_settlement_confirmations_tenant_select
  ON public.marketplace_financial_settlement_confirmations
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

-- ============================================================================
-- 8. Helpers Internos de Validação Runtime, Entitlements e Lock Ordering
-- ============================================================================

CREATE OR REPLACE FUNCTION public.assert_99food_financial_entitlements(
  p_tenant_id uuid,
  p_store_id uuid,
  p_now timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status text;
  v_store_status text;
  v_sub public.subscriptions%ROWTYPE;
  v_access text;
  v_modules text[];
  v_has_finance boolean;
  v_has_integrations boolean;
BEGIN
  SELECT status INTO v_tenant_status FROM public.tenants WHERE id = p_tenant_id;
  IF NOT FOUND OR v_tenant_status <> 'active' THEN
    RAISE EXCEPTION 'financial_tenant_or_store_inactive' USING ERRCODE = '42501';
  END IF;

  SELECT status INTO v_store_status
  FROM public.stores
  WHERE tenant_id = p_tenant_id AND id = p_store_id;
  IF NOT FOUND OR v_store_status <> 'active' THEN
    RAISE EXCEPTION 'financial_tenant_or_store_inactive' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE tenant_id = p_tenant_id
    AND status <> 'canceled'
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'financial_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  v_access := CASE v_sub.status
    WHEN 'active' THEN 'full'
    WHEN 'trialing' THEN
      CASE WHEN v_sub.trial_ends_at IS NOT NULL AND p_now > v_sub.trial_ends_at THEN 'restricted' ELSE 'full' END
    WHEN 'past_due' THEN
      CASE WHEN v_sub.grace_ends_at IS NOT NULL AND p_now <= v_sub.grace_ends_at THEN 'grace' ELSE 'restricted' END
    WHEN 'grace' THEN
      CASE WHEN v_sub.grace_ends_at IS NOT NULL AND p_now <= v_sub.grace_ends_at THEN 'grace' ELSE 'restricted' END
    ELSE 'blocked'
  END;

  IF v_access NOT IN ('full', 'grace') THEN
    RAISE EXCEPTION 'financial_entitlement_denied' USING ERRCODE = '42501';
  END IF;

  IF v_sub.plan_version_id IS NOT NULL THEN
    SELECT pv.module_keys INTO v_modules
    FROM public.plan_versions pv
    WHERE pv.id = v_sub.plan_version_id;
  END IF;

  IF v_modules IS NULL OR pg_catalog.cardinality(v_modules) = 0 THEN
    SELECT pg_catalog.array_agg(m.key) INTO v_modules
    FROM public.plan_entitlements pe
    JOIN public.modules m ON m.id = pe.module_id
    WHERE pe.plan_id = v_sub.plan_id AND m.is_active = true;
  END IF;

  v_has_finance := ('finance' = ANY(COALESCE(v_modules, ARRAY[]::text[])))
    OR EXISTS (
      SELECT 1 FROM public.subscription_addons sa
      WHERE sa.subscription_id = v_sub.id AND sa.status = 'active' AND sa.module_key = 'finance'
    );

  v_has_integrations := ('integrations' = ANY(COALESCE(v_modules, ARRAY[]::text[])))
    OR EXISTS (
      SELECT 1 FROM public.subscription_addons sa
      WHERE sa.subscription_id = v_sub.id AND sa.status = 'active' AND sa.module_key = 'integrations'
    );

  IF NOT v_has_finance OR NOT v_has_integrations THEN
    RAISE EXCEPTION 'financial_entitlement_denied' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_99food_financial_entitlements(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_99food_financial_runtime_ready(
  p_tenant_id uuid,
  p_store_id uuid,
  p_conn public.integration_connections,
  p_now timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_conn.id IS NULL OR p_conn.tenant_id <> p_tenant_id OR p_conn.store_id <> p_store_id OR p_conn.provider <> '99food' THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF p_conn.status <> 'connected' OR p_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(p_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  IF p_conn.financial_api_enabled IS DISTINCT FROM true OR p_conn.financial_api_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(p_conn.financial_contract_version), '') IS NULL
     OR NULLIF(btrim(p_conn.financial_authorized_app_id), '') IS NULL
     OR p_conn.financial_authorized_environment IS DISTINCT FROM p_conn.environment
     OR p_conn.financial_authorized_external_store_id IS DISTINCT FROM p_conn.external_store_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(p_tenant_id, p_store_id, p_now);
END;
$$;

REVOKE ALL ON FUNCTION public.assert_99food_financial_runtime_ready(uuid, uuid, public.integration_connections, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- Ordem estrita de lock em TODAS as operações com run ativo:
-- 1) integration_connections (FOR SHARE ou FOR UPDATE)
-- 2) marketplace_financial_sync_runs (FOR SHARE ou FOR UPDATE)
-- 3) clock_timestamp() capturado APÓS locks + validação completa
CREATE OR REPLACE FUNCTION public._lock_99food_run_context(
  p_run_id uuid,
  p_lease_token text,
  p_lock_conn_for_update boolean,
  p_lock_run_for_update boolean,
  OUT o_conn public.integration_connections,
  OUT o_run public.marketplace_financial_sync_runs,
  OUT o_now timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conn_id uuid;
BEGIN
  IF p_run_id IS NULL OR NULLIF(btrim(p_lease_token), '') IS NULL THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT connection_id INTO v_conn_id
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF p_lock_conn_for_update THEN
    SELECT * INTO o_conn
    FROM public.integration_connections
    WHERE id = v_conn_id
    FOR UPDATE;
  ELSE
    SELECT * INTO o_conn
    FROM public.integration_connections
    WHERE id = v_conn_id
    FOR SHARE;
  END IF;

  IF p_lock_run_for_update THEN
    SELECT * INTO o_run
    FROM public.marketplace_financial_sync_runs
    WHERE id = p_run_id
    FOR UPDATE;
  ELSE
    SELECT * INTO o_run
    FROM public.marketplace_financial_sync_runs
    WHERE id = p_run_id
    FOR SHARE;
  END IF;

  o_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF o_run.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  IF o_run.status <> 'processing' OR o_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF o_run.lease_expires_at IS NULL OR o_run.lease_expires_at < o_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_runtime_ready(o_run.tenant_id, o_run.store_id, o_conn, o_now);

  IF (o_run.authorized_contract_version IS NOT NULL AND o_conn.financial_contract_version IS DISTINCT FROM o_run.authorized_contract_version)
     OR (o_run.authorized_environment IS NOT NULL AND o_conn.environment IS DISTINCT FROM o_run.authorized_environment)
     OR (o_run.authorized_app_id IS NOT NULL AND o_conn.financial_authorized_app_id IS DISTINCT FROM o_run.authorized_app_id) THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._lock_99food_run_context(uuid, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 9. Triggers em integration_connections: invalidação automática em drift
-- ============================================================================
CREATE OR REPLACE FUNCTION public.invalidate_99food_financial_auth_on_identity_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  IF OLD.provider = '99food' AND OLD.financial_api_authorized = true AND NEW.financial_api_authorized = true THEN
    IF NEW.environment IS DISTINCT FROM OLD.environment
       OR NEW.external_store_id IS DISTINCT FROM OLD.external_store_id
       OR (OLD.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id)
       OR NEW.enabled IS DISTINCT FROM true
       OR NEW.status <> 'connected' THEN
      NEW.financial_api_authorized := false;
      NEW.financial_api_revoked_at := v_now;
      NEW.financial_api_revocation_reason := 'auto_invalidated_identity_or_environment_change';
      NEW.updated_at := v_now;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.invalidate_99food_financial_auth_on_identity_change()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trigger_invalidate_99food_fin_auth_identity ON public.integration_connections;
CREATE TRIGGER trigger_invalidate_99food_fin_auth_identity
  BEFORE UPDATE ON public.integration_connections
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_99food_financial_auth_on_identity_change();

CREATE OR REPLACE FUNCTION public.cancel_99food_financial_runs_on_deauth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_canceled integer := 0;
BEGIN
  IF OLD.provider = '99food'
     AND OLD.financial_api_authorized = true
     AND NEW.financial_api_authorized = false
     AND COALESCE(NULLIF(current_setting('pedehub.skip_fin_deauth_trigger', true), ''), '0') <> '1' THEN
    WITH canceled AS (
      UPDATE public.marketplace_financial_sync_runs
      SET status = 'canceled',
          lease_token = NULL,
          lease_expires_at = NULL,
          next_retry_at = NULL,
          last_error_code = 'AUTHORIZATION_INVALIDATED',
          last_error_message = COALESCE(NEW.financial_api_revocation_reason, 'Autorização invalidada por alteração de identidade/ambiente.'),
          completed_at = v_now,
          updated_at = v_now
      WHERE connection_id = NEW.id
        AND status IN ('pending', 'failed', 'processing')
      RETURNING id
    )
    SELECT count(*)::integer INTO v_canceled FROM canceled;

    INSERT INTO public.marketplace_financial_authorizations (
      tenant_id, store_id, connection_id, provider, action, contract_version,
      authorized_environment, authorized_external_store_id, authorized_app_id,
      external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
      correlation_id, previous_state, new_state, created_at
    ) VALUES (
      NEW.tenant_id, NEW.store_id, NEW.id, '99food', 'auto_invalidated_identity_change',
      COALESCE(NULLIF(btrim(OLD.financial_contract_version), ''), 'v3'),
      OLD.environment, OLD.external_store_id, OLD.financial_authorized_app_id,
      COALESCE(OLD.financial_api_authorization_evidence_ref, 'identity_change_trigger'),
      COALESCE(NEW.financial_api_revocation_reason, 'Alteração de ambiente/identidade externa da conexão'),
      NULL, NULL, NULL,
      jsonb_build_object(
        'environment', OLD.environment,
        'externalStoreId', OLD.external_store_id,
        'enabled', OLD.enabled,
        'status', OLD.status,
        'financialApiAuthorized', true
      ),
      jsonb_build_object(
        'environment', NEW.environment,
        'externalStoreId', NEW.external_store_id,
        'enabled', NEW.enabled,
        'status', NEW.status,
        'financialApiAuthorized', false,
        'canceledRunsCount', v_canceled
      ),
      v_now
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_99food_financial_runs_on_deauth()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trigger_cancel_99food_fin_runs_on_deauth ON public.integration_connections;
CREATE TRIGGER trigger_cancel_99food_fin_runs_on_deauth
  AFTER UPDATE ON public.integration_connections
  FOR EACH ROW EXECUTE FUNCTION public.cancel_99food_financial_runs_on_deauth();

-- ============================================================================
-- 10. RPCs Administrativas (Control Plane): Autorização e Revogação Imediata
-- ============================================================================
DROP FUNCTION IF EXISTS public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text);

CREATE OR REPLACE FUNCTION public.admin_authorize_99food_financial_connection(
  p_connection_id uuid,
  p_contract_version text,
  p_external_evidence_ref text,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_auth_user_id uuid,
  p_correlation_id text DEFAULT NULL,
  p_provider_shop_id text DEFAULT NULL,
  p_app_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_user public.platform_users%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz;
  v_contract text := NULLIF(btrim(p_contract_version), '');
  v_evidence text := NULLIF(btrim(p_external_evidence_ref), '');
  v_reason text := NULLIF(btrim(p_reason), '');
  v_shop_id text := NULLIF(btrim(p_provider_shop_id), '');
  v_app_id text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF v_contract IS NULL OR char_length(v_contract) > 40 THEN
    RAISE EXCEPTION 'financial_contract_version_required' USING ERRCODE = '22023';
  END IF;
  IF v_evidence IS NULL OR char_length(v_evidence) < 3 OR char_length(v_evidence) > 200 THEN
    RAISE EXCEPTION 'financial_evidence_ref_required' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 5 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'financial_authorization_reason_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_platform_user
  FROM public.platform_users
  WHERE id = p_actor_platform_user_id
    AND user_id = p_actor_auth_user_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_authorization_forbidden' USING ERRCODE = '42501';
  END IF;

  -- Lock em integration_connections ANTES de qualquer operação em sync_runs
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_conn.provider <> '99food' THEN
    RAISE EXCEPTION 'invalid_integration_provider' USING ERRCODE = '22023';
  END IF;
  IF v_conn.status <> 'connected' OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;
  IF NULLIF(btrim(v_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  v_app_id := COALESCE(NULLIF(btrim(p_app_id), ''), NULLIF(btrim(v_conn.client_id), ''));
  IF v_app_id IS NULL THEN
    RAISE EXCEPTION 'financial_app_identity_required' USING ERRCODE = '22023';
  END IF;

  PERFORM public.assert_99food_financial_entitlements(v_conn.tenant_id, v_conn.store_id, v_now);

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_conn.financial_contract_version,
    'financialProviderShopId', v_conn.financial_provider_shop_id,
    'authorizedEnvironment', v_conn.financial_authorized_environment,
    'authorizedExternalStoreId', v_conn.financial_authorized_external_store_id,
    'authorizedAppId', v_conn.financial_authorized_app_id,
    'authorizedAt', v_conn.financial_api_authorized_at,
    'revokedAt', v_conn.financial_api_revoked_at
  );

  UPDATE public.integration_connections
  SET financial_api_authorized = true,
      financial_contract_version = v_contract,
      financial_provider_shop_id = COALESCE(v_shop_id, financial_provider_shop_id),
      financial_authorized_environment = v_conn.environment,
      financial_authorized_external_store_id = v_conn.external_store_id,
      financial_authorized_app_id = v_app_id,
      financial_api_authorized_at = v_now,
      financial_api_authorized_by_platform_user_id = v_platform_user.id,
      financial_api_authorization_evidence_ref = v_evidence,
      financial_api_revoked_at = NULL,
      financial_api_revoked_by_platform_user_id = NULL,
      financial_api_revocation_reason = NULL,
      updated_at = v_now
  WHERE id = v_conn.id;

  v_after := jsonb_build_object(
    'financialApiAuthorized', true,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_contract,
    'financialProviderShopId', COALESCE(v_shop_id, v_conn.financial_provider_shop_id),
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', v_app_id,
    'authorizedAt', v_now,
    'externalEvidenceRef', v_evidence
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'authorized', v_contract,
    v_conn.environment, v_conn.external_store_id, v_app_id,
    v_evidence, v_reason, v_platform_user.id, p_actor_auth_user_id,
    NULLIF(btrim(p_correlation_id), ''), v_before, v_after, v_now
  );

  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role,
    action, entity_type, entity_id, tenant_id, store_id,
    correlation_id, reason, before_state, after_state
  ) VALUES (
    v_platform_user.id, p_actor_auth_user_id, v_platform_user.role,
    '99food_financial.authorize', 'integration_connection', v_conn.id, v_conn.tenant_id, v_conn.store_id,
    COALESCE(NULLIF(btrim(p_correlation_id), ''), gen_random_uuid()::text),
    v_reason, v_before, v_after
  );

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'tenantId', v_conn.tenant_id,
    'storeId', v_conn.store_id,
    'financialApiAuthorized', true,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'contractVersion', v_contract,
    'authorizedEnvironment', v_conn.environment,
    'authorizedExternalStoreId', v_conn.external_store_id,
    'authorizedAppId', v_app_id,
    'authorizedAt', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_revoke_99food_financial_connection(
  p_connection_id uuid,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_auth_user_id uuid,
  p_correlation_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_user public.platform_users%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz;
  v_reason text := NULLIF(btrim(p_reason), '');
  v_canceled_runs integer := 0;
  v_before jsonb;
  v_after jsonb;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) < 5 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'financial_revocation_reason_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_platform_user
  FROM public.platform_users
  WHERE id = p_actor_platform_user_id
    AND user_id = p_actor_auth_user_id
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_revocation_forbidden' USING ERRCODE = '42501';
  END IF;

  -- Ordem global de locks: 1) integration_connections -> 2) marketplace_financial_sync_runs
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_conn.financial_contract_version,
    'authorizedEnvironment', v_conn.financial_authorized_environment,
    'authorizedExternalStoreId', v_conn.financial_authorized_external_store_id,
    'authorizedAppId', v_conn.financial_authorized_app_id,
    'authorizedAt', v_conn.financial_api_authorized_at
  );

  PERFORM set_config('pedehub.skip_fin_deauth_trigger', '1', true);

  UPDATE public.integration_connections
  SET financial_api_authorized = false,
      financial_api_revoked_at = v_now,
      financial_api_revoked_by_platform_user_id = v_platform_user.id,
      financial_api_revocation_reason = v_reason,
      updated_at = v_now
  WHERE id = v_conn.id;

  WITH canceled AS (
    UPDATE public.marketplace_financial_sync_runs
    SET status = 'canceled',
        lease_token = NULL,
        lease_expires_at = NULL,
        next_retry_at = NULL,
        last_error_code = 'AUTHORIZATION_REVOKED',
        last_error_message = left(v_reason, 300),
        completed_at = v_now,
        updated_at = v_now
    WHERE connection_id = v_conn.id
      AND status IN ('pending', 'failed', 'processing')
    RETURNING id
  )
  SELECT count(*)::integer INTO v_canceled_runs FROM canceled;

  v_after := jsonb_build_object(
    'financialApiAuthorized', false,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'revokedAt', v_now,
    'canceledRunsCount', v_canceled_runs
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    authorized_environment, authorized_external_store_id, authorized_app_id,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'revoked',
    COALESCE(NULLIF(btrim(v_conn.financial_contract_version), ''), 'v3'),
    v_conn.financial_authorized_environment, v_conn.financial_authorized_external_store_id, v_conn.financial_authorized_app_id,
    COALESCE(v_conn.financial_api_authorization_evidence_ref, 'revocation_action'),
    v_reason, v_platform_user.id, p_actor_auth_user_id,
    NULLIF(btrim(p_correlation_id), ''), v_before, v_after, v_now
  );

  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role,
    action, entity_type, entity_id, tenant_id, store_id,
    correlation_id, reason, before_state, after_state
  ) VALUES (
    v_platform_user.id, p_actor_auth_user_id, v_platform_user.role,
    '99food_financial.revoke', 'integration_connection', v_conn.id, v_conn.tenant_id, v_conn.store_id,
    COALESCE(NULLIF(btrim(p_correlation_id), ''), gen_random_uuid()::text),
    v_reason, v_before, v_after
  );

  RETURN jsonb_build_object(
    'connectionId', v_conn.id,
    'tenantId', v_conn.tenant_id,
    'storeId', v_conn.store_id,
    'financialApiAuthorized', false,
    'canceledRunsCount', v_canceled_runs,
    'revokedAt', v_now
  );
END;
$$;

-- ============================================================================
-- 11. Hardening completo de TODAS as RPCs do Worker e Upsert Financeiro
--     (Ordem global de lock: integration_connections -> sync_runs -> filhos)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enqueue_99food_financial_sync(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_trigger_source text,
  p_coalescing_key text,
  p_start_date date,
  p_end_date date,
  p_actor_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conn public.integration_connections%ROWTYPE;
  v_existing public.marketplace_financial_sync_runs%ROWTYPE;
  v_inserted public.marketplace_financial_sync_runs%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_start_date IS NULL OR p_end_date IS NULL OR p_start_date > p_end_date THEN
    RAISE EXCEPTION 'invalid_sync_date_range' USING ERRCODE = '22023';
  END IF;

  -- Lock em integration_connections PRIMEIRO (FOR UPDATE evita race entre enqueue e revoke)
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = '99food'
  FOR UPDATE;

  v_now := clock_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_conn.status <> 'connected' OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;
  IF NULLIF(btrim(v_conn.external_store_id), '') IS NULL THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;
  IF v_conn.financial_api_enabled IS DISTINCT FROM true OR v_conn.financial_api_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_required' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.assert_99food_financial_runtime_ready(p_tenant_id, p_store_id, v_conn, v_now);

  SELECT * INTO v_existing
  FROM public.marketplace_financial_sync_runs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
    AND coalescing_key = p_coalescing_key
    AND status IN ('pending', 'processing')
  LIMIT 1
  FOR SHARE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'coalesced', true,
      'runId', v_existing.id,
      'status', v_existing.status
    );
  END IF;

  IF p_trigger_source = 'manual' AND EXISTS (
    SELECT 1
    FROM public.marketplace_financial_sync_runs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND connection_id = p_connection_id
      AND status = 'processing'
  ) THEN
    RAISE EXCEPTION 'financial_sync_in_progress' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.marketplace_financial_sync_runs (
    tenant_id, store_id, connection_id, provider, external_store_id,
    trigger_source, coalescing_key, start_date, end_date,
    authorized_contract_version, authorized_environment, authorized_app_id,
    status, requested_by_user_id, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_connection_id, '99food', v_conn.external_store_id,
    p_trigger_source, p_coalescing_key, p_start_date, p_end_date,
    v_conn.financial_contract_version, v_conn.environment, v_conn.financial_authorized_app_id,
    'pending', p_actor_user_id, v_now, v_now
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'coalesced', false,
    'runId', v_inserted.id,
    'status', v_inserted.status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_99food_financial_sync_run(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 120,
  p_run_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_lease_secs integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
  v_cand record;
  v_conn public.integration_connections%ROWTYPE;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_new_token text;
  v_dlq record;
BEGIN
  -- 1. Move leases expirados que esgotaram max_attempts para dead_letter em ordem segura de locks
  FOR v_dlq IN
    SELECT id, connection_id
    FROM public.marketplace_financial_sync_runs
    WHERE status = 'processing'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now
      AND attempt_count >= max_attempts
    ORDER BY connection_id, created_at ASC
  LOOP
    SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_dlq.connection_id FOR SHARE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT * INTO v_run FROM public.marketplace_financial_sync_runs WHERE id = v_dlq.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_now := clock_timestamp();
    IF v_run.status = 'processing' AND v_run.lease_expires_at IS NOT NULL AND v_run.lease_expires_at < v_now AND v_run.attempt_count >= v_run.max_attempts THEN
      UPDATE public.marketplace_financial_sync_runs
      SET status = 'dead_letter',
          lease_token = NULL,
          lease_expires_at = NULL,
          last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
          last_error_message = COALESCE(last_error_message, 'Execução interrompida após atingir o limite máximo de tentativas.'),
          updated_at = v_now
      WHERE id = v_run.id;
    END IF;
  END LOOP;

  -- 2. Reivindica próximo job respeitando ordem estrita: connection -> sync_run
  FOR v_cand IN
    SELECT r.id, r.connection_id
    FROM public.marketplace_financial_sync_runs r
    JOIN public.integration_connections c
      ON c.id = r.connection_id
     AND c.tenant_id = r.tenant_id
     AND c.store_id = r.store_id
    WHERE c.provider = '99food'
      AND c.status = 'connected'
      AND c.enabled = true
      AND c.financial_api_enabled = true
      AND c.financial_api_authorized = true
      AND NULLIF(btrim(c.external_store_id), '') IS NOT NULL
      AND (p_run_id IS NULL OR r.id = p_run_id)
      AND (
        (r.status IN ('pending', 'failed') AND (r.next_retry_at IS NULL OR r.next_retry_at <= v_now) AND r.attempt_count < r.max_attempts)
        OR (r.status = 'processing' AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at < v_now AND r.attempt_count < r.max_attempts)
      )
    ORDER BY
      CASE r.trigger_source WHEN 'manual' THEN 0 WHEN 'order_activity' THEN 1 ELSE 2 END ASC,
      r.created_at ASC
    LIMIT 20
  LOOP
    -- Lock em integration_connections ANTES de lock em marketplace_financial_sync_runs
    IF p_run_id IS NOT NULL THEN
      SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_cand.connection_id FOR SHARE;
    ELSE
      SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_cand.connection_id FOR SHARE SKIP LOCKED;
    END IF;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT * INTO v_run
    FROM public.marketplace_financial_sync_runs
    WHERE id = v_cand.id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    v_now := clock_timestamp();

    BEGIN
      PERFORM public.assert_99food_financial_runtime_ready(v_run.tenant_id, v_run.store_id, v_conn, v_now);
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF NOT (
      (v_run.status IN ('pending', 'failed') AND (v_run.next_retry_at IS NULL OR v_run.next_retry_at <= v_now) AND v_run.attempt_count < v_run.max_attempts)
      OR (v_run.status = 'processing' AND v_run.lease_expires_at IS NOT NULL AND v_run.lease_expires_at < v_now AND v_run.attempt_count < v_run.max_attempts)
    ) THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.marketplace_financial_sync_runs other
      WHERE other.connection_id = v_run.connection_id
        AND other.id <> v_run.id
        AND other.status = 'processing'
        AND (other.lease_expires_at IS NULL OR other.lease_expires_at >= v_now)
    ) THEN
      CONTINUE;
    END IF;

    v_new_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

    UPDATE public.marketplace_financial_sync_runs
    SET status = 'processing',
        attempt_count = attempt_count + 1,
        worker_id = left(COALESCE(NULLIF(btrim(p_worker_id), ''), 'worker'), 80),
        lease_token = v_new_token,
        lease_expires_at = v_now + make_interval(secs => v_lease_secs),
        next_retry_at = NULL,
        authorized_contract_version = v_conn.financial_contract_version,
        authorized_environment = v_conn.environment,
        authorized_app_id = v_conn.financial_authorized_app_id,
        started_at = COALESCE(started_at, v_now),
        updated_at = v_now
    WHERE id = v_run.id
    RETURNING * INTO v_run;

    RETURN jsonb_build_object(
      'claimed', true,
      'run', jsonb_build_object(
        'id', v_run.id,
        'tenantId', v_run.tenant_id,
        'storeId', v_run.store_id,
        'connectionId', v_run.connection_id,
        'externalStoreId', v_run.external_store_id,
        'triggerSource', v_run.trigger_source,
        'startDate', v_run.start_date,
        'endDate', v_run.end_date,
        'attemptCount', v_run.attempt_count,
        'maxAttempts', v_run.max_attempts,
        'leaseToken', v_run.lease_token,
        'currentWindowIndex', v_run.current_window_index,
        'currentEndpoint', v_run.current_endpoint,
        'currentPageNo', v_run.current_page_no,
        'authorizedContractVersion', v_run.authorized_contract_version,
        'authorizedEnvironment', v_run.authorized_environment,
        'authorizedAppId', v_run.authorized_app_id,
        'billEntriesReceived', v_run.bill_entries_received,
        'billEntriesUpserted', v_run.bill_entries_upserted,
        'settlementsReceived', v_run.settlements_received,
        'settlementsUpserted', v_run.settlements_upserted
      )
    );
  END LOOP;

  RETURN jsonb_build_object('claimed', false);
END;
$$;

-- Verificação pré-requisição HTTP externa: impede chamadas ao provider após revogação, expiração ou drift
CREATE OR REPLACE FUNCTION public.assert_99food_financial_run_active(
  p_run_id uuid,
  p_lease_token text,
  p_expected_environment text DEFAULT NULL,
  p_expected_external_store_id text DEFAULT NULL,
  p_expected_app_id text DEFAULT NULL,
  p_expected_contract_version text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_conn public.integration_connections%ROWTYPE;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
  v_conn := v_ctx.o_conn;
  v_run := v_ctx.o_run;

  IF p_expected_environment IS NOT NULL AND v_conn.environment IS DISTINCT FROM p_expected_environment THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_external_store_id IS NOT NULL AND v_conn.external_store_id IS DISTINCT FROM p_expected_external_store_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_app_id IS NOT NULL AND v_conn.financial_authorized_app_id IS DISTINCT FROM p_expected_app_id THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_contract_version IS NOT NULL AND v_conn.financial_contract_version IS DISTINCT FROM p_expected_contract_version THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'active', true,
    'runId', v_run.id,
    'leaseExpiresAt', v_run.lease_expires_at,
    'checkedAt', v_ctx.o_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.checkpoint_99food_financial_sync_run(
  p_run_id uuid,
  p_lease_token text,
  p_window_index integer,
  p_endpoint text,
  p_page_no integer,
  p_lease_seconds integer DEFAULT 120,
  p_checkpoint_state jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_lease_secs integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
  v_page_key text := COALESCE(
    NULLIF(btrim(p_checkpoint_state->>'pageKey'), ''),
    format('%s:%s:%s', COALESCE(p_endpoint, 'unknown'), GREATEST(0, COALESCE(p_window_index, 0)), GREATEST(1, COALESCE(p_page_no, 1)))
  );
  v_page_received integer;
  v_pages jsonb;
  v_bill_recv integer;
  v_set_recv integer;
  v_bill_ups integer;
  v_set_ups integer;
  v_delta_late integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaLateOrders')::integer, 0));
  v_delta_disc integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaDiscrepancies')::integer, 0));
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, true);
  v_row := v_ctx.o_run;
  v_pages := COALESCE(v_row.persisted_page_keys, '{}'::jsonb);

  IF v_page_key LIKE 'settlements:%' THEN
    v_page_received := GREATEST(0, COALESCE((p_checkpoint_state->>'pageReceivedCount')::integer, (p_checkpoint_state->>'deltaSettlementsReceived')::integer, 0));
  ELSE
    v_page_received := GREATEST(0, COALESCE((p_checkpoint_state->>'pageReceivedCount')::integer, (p_checkpoint_state->>'deltaBillReceived')::integer, 0));
  END IF;

  -- Registro idempotente por chave de página: repetição do mesmo checkpoint não soma duplicado
  IF v_page_received > 0 OR NOT (v_pages ? v_page_key) THEN
    v_pages := jsonb_set(
      v_pages,
      ARRAY[v_page_key],
      to_jsonb(GREATEST(v_page_received, COALESCE((v_pages->>v_page_key)::integer, 0))),
      true
    );
  END IF;

  SELECT
    COALESCE(sum((kv.value)::integer) FILTER (WHERE kv.key LIKE 'bill_detail:%'), 0)::integer,
    COALESCE(sum((kv.value)::integer) FILTER (WHERE kv.key LIKE 'settlements:%'), 0)::integer
  INTO v_bill_recv, v_set_recv
  FROM jsonb_each_text(v_pages) kv;

  -- Contadores duráveis de upsert derivados diretamente das revisões vinculadas ao run
  SELECT count(DISTINCT br.bill_entry_id)::integer
  INTO v_bill_ups
  FROM public.marketplace_financial_bill_revisions br
  WHERE br.sync_run_id = p_run_id;

  SELECT count(DISTINCT sr.settlement_id)::integer
  INTO v_set_ups
  FROM public.marketplace_financial_settlement_revisions sr
  WHERE sr.sync_run_id = p_run_id;

  UPDATE public.marketplace_financial_sync_runs
  SET current_window_index = GREATEST(0, p_window_index),
      current_endpoint = p_endpoint,
      current_page_no = GREATEST(1, p_page_no),
      checkpoint_state = COALESCE(p_checkpoint_state, checkpoint_state),
      persisted_page_keys = v_pages,
      bill_entries_received = GREATEST(v_row.bill_entries_received, v_bill_recv),
      bill_entries_upserted = v_bill_ups,
      settlements_received = GREATEST(v_row.settlements_received, v_set_recv),
      settlements_upserted = v_set_ups,
      late_orders_associated = GREATEST(v_row.late_orders_associated, v_delta_late),
      discrepancies_detected = GREATEST(v_row.discrepancies_detected, v_delta_disc),
      lease_expires_at = v_ctx.o_now + make_interval(secs => v_lease_secs),
      updated_at = v_ctx.o_now
  WHERE id = p_run_id;

  RETURN jsonb_build_object(
    'ok', true,
    'billEntriesReceived', GREATEST(v_row.bill_entries_received, v_bill_recv),
    'billEntriesUpserted', v_bill_ups,
    'settlementsReceived', GREATEST(v_row.settlements_received, v_set_recv),
    'settlementsUpserted', v_set_ups
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_99food_financial_sync_run(
  p_run_id uuid,
  p_lease_token text,
  p_bill_received integer,
  p_bill_upserted integer,
  p_settlements_received integer,
  p_settlements_upserted integer,
  p_discrepancies integer,
  p_late_orders integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_bill_ups integer;
  v_set_ups integer;
  v_bill_recv integer;
  v_set_recv integer;
  v_disc_count integer;
  v_late_orders integer;
BEGIN
  -- Lock global: 1) integration_connections FOR UPDATE -> 2) sync_runs FOR UPDATE
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, true, true);
  v_row := v_ctx.o_run;

  SELECT count(DISTINCT br.bill_entry_id)::integer
  INTO v_bill_ups
  FROM public.marketplace_financial_bill_revisions br
  WHERE br.sync_run_id = p_run_id;

  SELECT count(DISTINCT sr.settlement_id)::integer
  INTO v_set_ups
  FROM public.marketplace_financial_settlement_revisions sr
  WHERE sr.sync_run_id = p_run_id;

  SELECT
    COALESCE(sum((kv.value)::integer) FILTER (WHERE kv.key LIKE 'bill_detail:%'), 0)::integer,
    COALESCE(sum((kv.value)::integer) FILTER (WHERE kv.key LIKE 'settlements:%'), 0)::integer
  INTO v_bill_recv, v_set_recv
  FROM jsonb_each_text(COALESCE(v_row.persisted_page_keys, '{}'::jsonb)) kv;

  SELECT count(*)::integer
  INTO v_disc_count
  FROM public.marketplace_financial_settlements s
  WHERE s.tenant_id = v_row.tenant_id
    AND s.store_id = v_row.store_id
    AND s.connection_id = v_row.connection_id
    AND (s.has_composition_discrepancy = true OR s.provider_status = 'reconciliation_discrepancy');

  v_bill_recv := GREATEST(v_row.bill_entries_received, v_bill_recv, COALESCE(p_bill_received, 0));
  v_set_recv := GREATEST(v_row.settlements_received, v_set_recv, COALESCE(p_settlements_received, 0));
  v_late_orders := GREATEST(v_row.late_orders_associated, COALESCE(p_late_orders, 0));

  UPDATE public.marketplace_financial_sync_runs
  SET status = 'completed',
      lease_token = NULL,
      lease_expires_at = NULL,
      current_endpoint = 'done',
      bill_entries_received = v_bill_recv,
      bill_entries_upserted = v_bill_ups,
      settlements_received = v_set_recv,
      settlements_upserted = v_set_ups,
      discrepancies_detected = GREATEST(v_disc_count, COALESCE(p_discrepancies, 0)),
      late_orders_associated = v_late_orders,
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = v_ctx.o_now,
      updated_at = v_ctx.o_now
  WHERE id = p_run_id
  RETURNING * INTO v_row;

  UPDATE public.integration_connections
  SET financial_last_sync_at = v_ctx.o_now,
      financial_last_success_at = v_ctx.o_now,
      financial_last_error = NULL,
      financial_last_error_at = NULL,
      updated_at = v_ctx.o_now
  WHERE id = v_row.connection_id;

  RETURN jsonb_build_object(
    'ok', true,
    'runId', v_row.id,
    'status', 'completed',
    'billEntriesReceived', v_row.bill_entries_received,
    'billEntriesUpserted', v_row.bill_entries_upserted,
    'settlementsReceived', v_row.settlements_received,
    'settlementsUpserted', v_row.settlements_upserted
  );
END;
$$;

DROP FUNCTION IF EXISTS public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer);

CREATE OR REPLACE FUNCTION public.fail_99food_financial_sync_run(
  p_run_id uuid,
  p_lease_token text,
  p_error_code text,
  p_error_message text,
  p_retryable boolean DEFAULT true,
  p_retry_delay_seconds integer DEFAULT 30,
  p_retry_target_status text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conn_id uuid;
  v_conn public.integration_connections%ROWTYPE;
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_now timestamptz;
  v_will_retry boolean;
  v_next_status text;
  v_next_retry timestamptz := NULL;
BEGIN
  IF p_run_id IS NULL OR NULLIF(btrim(p_lease_token), '') IS NULL THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT connection_id INTO v_conn_id
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Ordem global de locks: 1) integration_connections FOR UPDATE -> 2) sync_runs FOR UPDATE
  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = v_conn_id
  FOR UPDATE;

  SELECT * INTO v_row
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id
  FOR UPDATE;

  v_now := clock_timestamp();

  IF v_row.status = 'canceled' OR v_conn.financial_api_authorized IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  v_will_retry := COALESCE(p_retryable, true) AND (v_row.attempt_count < v_row.max_attempts);
  IF v_will_retry THEN
    v_next_status := CASE
      WHEN p_retry_target_status IN ('pending', 'failed') THEN p_retry_target_status
      ELSE 'failed'
    END;
    v_next_retry := v_now + make_interval(secs => LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 30), 5), 3600));
  ELSE
    v_next_status := 'dead_letter';
  END IF;

  UPDATE public.marketplace_financial_sync_runs
  SET status = v_next_status,
      next_retry_at = v_next_retry,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = left(btrim(COALESCE(p_error_code, 'SYNC_ERROR')), 60),
      last_error_message = left(btrim(COALESCE(p_error_message, 'Falha na sincronização financeira')), 300),
      updated_at = v_now
  WHERE id = v_row.id;

  UPDATE public.integration_connections
  SET financial_last_sync_at = v_now,
      financial_last_error = left(btrim(COALESCE(p_error_message, 'Falha na sincronização financeira')), 300),
      financial_last_error_at = v_now,
      updated_at = v_now
  WHERE id = v_row.connection_id;

  RETURN jsonb_build_object(
    'ok', true,
    'runId', v_row.id,
    'status', v_next_status,
    'retrying', v_will_retry,
    'nextRetryAt', v_next_retry
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_99food_financial_bill_entry(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_external_store_id text,
  p_entry jsonb,
  p_run_id uuid,
  p_lease_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_existing public.marketplace_financial_bill_entries%ROWTYPE;
  v_order_id uuid;
  v_ext_order_id text := NULLIF(btrim(p_entry->>'externalOrderId'), '');
  v_order_type integer := (p_entry->>'orderType')::integer;
  v_business_ts text := NULLIF(btrim(p_entry->>'businessTs'), '');
  v_payload_sha text := p_entry->>'payloadSha256';
  v_currency text := upper(btrim(COALESCE(NULLIF(btrim(p_entry->>'currency'), ''), 'BRL')));
  v_new_id uuid;
  v_now timestamptz;
  v_prev_snap jsonb;
  v_next_snap jsonb;
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
  v_run := v_ctx.o_run;
  v_conn := v_ctx.o_conn;
  v_now := v_ctx.o_now;

  IF v_run.tenant_id <> p_tenant_id OR v_run.store_id <> p_store_id OR v_run.connection_id <> p_connection_id THEN
    RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
  END IF;
  IF p_external_store_id IS DISTINCT FROM v_conn.external_store_id THEN
    RAISE EXCEPTION 'financial_shop_identity_mismatch' USING ERRCODE = '22023';
  END IF;
  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'invalid_financial_currency' USING ERRCODE = '22023';
  END IF;
  IF v_ext_order_id IS NULL OR v_business_ts IS NULL OR v_payload_sha IS NULL OR char_length(v_payload_sha) <> 64 THEN
    RAISE EXCEPTION 'invalid_bill_entry_payload' USING ERRCODE = '22023';
  END IF;

  -- Apenas consulta orders (MVCC, sem adquirir lock na linha de orders)
  SELECT o.id INTO v_order_id
  FROM public.orders o
  WHERE o.tenant_id = p_tenant_id
    AND o.store_id = p_store_id
    AND o.external_provider = '99food'
    AND o.external_order_id = v_ext_order_id
  ORDER BY o.created_at DESC
  LIMIT 1;

  v_next_snap := jsonb_build_object(
    'orderAmountCents', (p_entry->>'orderAmountCents')::bigint,
    'settlementAmountCents', (p_entry->>'settlementAmountCents')::bigint,
    'commissionAmountCents', (p_entry->>'commissionAmountCents')::bigint,
    'shopActivityOutcomeCents', COALESCE((p_entry->>'shopActivityOutcomeCents')::bigint, 0),
    'shopActivitySubsidyCents', COALESCE((p_entry->>'shopActivitySubsidyCents')::bigint, 0),
    'expectSettleDate', NULLIF(p_entry->>'expectSettleDate', '')::date,
    'dayPaymentId', p_entry->>'dayPaymentId',
    'currency', v_currency,
    'mealOriginalAmountCents', NULLIF(p_entry->>'mealOriginalAmountCents', '')::bigint,
    'shopDeliveryAmountCents', NULLIF(p_entry->>'shopDeliveryAmountCents', '')::bigint,
    'shopPreTipsCents', NULLIF(p_entry->>'shopPreTipsCents', '')::bigint,
    'freeDeliveryOutcomeCents', NULLIF(p_entry->>'freeDeliveryOutcomeCents', '')::bigint,
    'freeDeliverySubsidyCents', NULLIF(p_entry->>'freeDeliverySubsidyCents', '')::bigint,
    'commissionBaseAmountCents', NULLIF(p_entry->>'commissionBaseAmountCents', '')::bigint,
    'commissionSubsidyAmountCents', NULLIF(p_entry->>'commissionSubsidyAmountCents', '')::bigint,
    'b2pDeliveryAmountCents', NULLIF(p_entry->>'b2pDeliveryAmountCents', '')::bigint,
    'payCommissionAmountCents', NULLIF(p_entry->>'payCommissionAmountCents', '')::bigint,
    'minValueDifferenceAmountCents', NULLIF(p_entry->>'minValueDifferenceAmountCents', '')::bigint,
    'mealLossDeductAmountCents', NULLIF(p_entry->>'mealLossDeductAmountCents', '')::bigint,
    'vatAmountCents', NULLIF(p_entry->>'vatAmountCents', '')::bigint,
    'merchantAppealAmountCents', NULLIF(p_entry->>'merchantAppealAmountCents', '')::bigint,
    'monthlyServicePriceCents', NULLIF(p_entry->>'monthlyServicePriceCents', '')::bigint,
    'gmvCents', NULLIF(p_entry->>'gmvCents', '')::bigint,
    'monthlyServiceBasePriceCents', NULLIF(p_entry->>'monthlyServiceBasePriceCents', '')::bigint
  );

  SELECT * INTO v_existing
  FROM public.marketplace_financial_bill_entries
  WHERE tenant_id = p_tenant_id
    AND provider = '99food'
    AND connection_id = p_connection_id
    AND external_order_id = v_ext_order_id
    AND order_type = v_order_type
    AND business_ts = v_business_ts
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.marketplace_financial_bill_entries (
      tenant_id, store_id, connection_id, provider, external_store_id, order_id,
      external_order_id, order_type, order_index, delivery_type, business_ts, business_at,
      day_payment_id, expect_settle_date, currency,
      order_amount_cents, settlement_amount_cents, commission_amount_cents,
      meal_original_amount_cents, shop_delivery_amount_cents, shop_pre_tips_cents,
      free_delivery_outcome_cents, free_delivery_subsidy_cents,
      commission_base_amount_cents, commission_subsidy_amount_cents,
      b2p_delivery_amount_cents, pay_commission_amount_cents, min_value_difference_amount_cents,
      shop_activity_outcome_cents, shop_activity_subsidy_cents,
      meal_loss_deduct_amount_cents, vat_amount_cents, merchant_appeal_amount_cents,
      monthly_service_price_cents, gmv_cents, monthly_service_base_price_cents,
      revision, payload_sha256, raw_payload_sanitized, synced_at, last_sync_run_id
    ) VALUES (
      p_tenant_id, p_store_id, p_connection_id, '99food', p_external_store_id, v_order_id,
      v_ext_order_id, v_order_type,
      NULLIF(p_entry->>'orderIndex', ''),
      NULLIF(p_entry->>'deliveryType', '')::integer,
      v_business_ts,
      NULLIF(p_entry->>'businessAt', '')::timestamptz,
      p_entry->>'dayPaymentId',
      NULLIF(p_entry->>'expectSettleDate', '')::date,
      v_currency,
      (p_entry->>'orderAmountCents')::bigint,
      (p_entry->>'settlementAmountCents')::bigint,
      (p_entry->>'commissionAmountCents')::bigint,
      NULLIF(p_entry->>'mealOriginalAmountCents', '')::bigint,
      NULLIF(p_entry->>'shopDeliveryAmountCents', '')::bigint,
      NULLIF(p_entry->>'shopPreTipsCents', '')::bigint,
      NULLIF(p_entry->>'freeDeliveryOutcomeCents', '')::bigint,
      NULLIF(p_entry->>'freeDeliverySubsidyCents', '')::bigint,
      NULLIF(p_entry->>'commissionBaseAmountCents', '')::bigint,
      NULLIF(p_entry->>'commissionSubsidyAmountCents', '')::bigint,
      NULLIF(p_entry->>'b2pDeliveryAmountCents', '')::bigint,
      NULLIF(p_entry->>'payCommissionAmountCents', '')::bigint,
      NULLIF(p_entry->>'minValueDifferenceAmountCents', '')::bigint,
      COALESCE((p_entry->>'shopActivityOutcomeCents')::bigint, 0),
      COALESCE((p_entry->>'shopActivitySubsidyCents')::bigint, 0),
      NULLIF(p_entry->>'mealLossDeductAmountCents', '')::bigint,
      NULLIF(p_entry->>'vatAmountCents', '')::bigint,
      NULLIF(p_entry->>'merchantAppealAmountCents', '')::bigint,
      NULLIF(p_entry->>'monthlyServicePriceCents', '')::bigint,
      NULLIF(p_entry->>'gmvCents', '')::bigint,
      NULLIF(p_entry->>'monthlyServiceBasePriceCents', '')::bigint,
      1, v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb), v_now, p_run_id
    )
    RETURNING id INTO v_new_id;

    INSERT INTO public.marketplace_financial_bill_revisions (
      tenant_id, store_id, bill_entry_id, revision,
      previous_settlement_amount_cents, new_settlement_amount_cents,
      previous_payload_sha256, new_payload_sha256, raw_payload_sanitized,
      sync_run_id, previous_snapshot, next_snapshot, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_new_id, 1,
      NULL, (p_entry->>'settlementAmountCents')::bigint,
      NULL, v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb),
      p_run_id, NULL, v_next_snap, v_now
    );

    RETURN jsonb_build_object('created', true, 'revised', false, 'id', v_new_id, 'orderLinked', v_order_id IS NOT NULL);
  END IF;

  v_prev_snap := jsonb_build_object(
    'orderAmountCents', v_existing.order_amount_cents,
    'settlementAmountCents', v_existing.settlement_amount_cents,
    'commissionAmountCents', v_existing.commission_amount_cents,
    'shopActivityOutcomeCents', v_existing.shop_activity_outcome_cents,
    'shopActivitySubsidyCents', v_existing.shop_activity_subsidy_cents,
    'expectSettleDate', v_existing.expect_settle_date,
    'dayPaymentId', v_existing.day_payment_id,
    'currency', v_existing.currency,
    'mealOriginalAmountCents', v_existing.meal_original_amount_cents,
    'shopDeliveryAmountCents', v_existing.shop_delivery_amount_cents,
    'shopPreTipsCents', v_existing.shop_pre_tips_cents,
    'freeDeliveryOutcomeCents', v_existing.free_delivery_outcome_cents,
    'freeDeliverySubsidyCents', v_existing.free_delivery_subsidy_cents,
    'commissionBaseAmountCents', v_existing.commission_base_amount_cents,
    'commissionSubsidyAmountCents', v_existing.commission_subsidy_amount_cents,
    'b2pDeliveryAmountCents', v_existing.b2p_delivery_amount_cents,
    'payCommissionAmountCents', v_existing.pay_commission_amount_cents,
    'minValueDifferenceAmountCents', v_existing.min_value_difference_amount_cents,
    'mealLossDeductAmountCents', v_existing.meal_loss_deduct_amount_cents,
    'vatAmountCents', v_existing.vat_amount_cents,
    'merchantAppealAmountCents', v_existing.merchant_appeal_amount_cents,
    'monthlyServicePriceCents', v_existing.monthly_service_price_cents,
    'gmvCents', v_existing.gmv_cents,
    'monthlyServiceBasePriceCents', v_existing.monthly_service_base_price_cents
  );

  IF v_existing.payload_sha256 IS DISTINCT FROM v_payload_sha
     OR v_prev_snap IS DISTINCT FROM v_next_snap THEN
    UPDATE public.marketplace_financial_bill_entries
    SET order_id = COALESCE(order_id, v_order_id),
        external_store_id = p_external_store_id,
        order_index = NULLIF(p_entry->>'orderIndex', ''),
        delivery_type = NULLIF(p_entry->>'deliveryType', '')::integer,
        business_at = COALESCE(NULLIF(p_entry->>'businessAt', '')::timestamptz, business_at),
        day_payment_id = p_entry->>'dayPaymentId',
        expect_settle_date = NULLIF(p_entry->>'expectSettleDate', '')::date,
        currency = v_currency,
        order_amount_cents = (p_entry->>'orderAmountCents')::bigint,
        settlement_amount_cents = (p_entry->>'settlementAmountCents')::bigint,
        commission_amount_cents = (p_entry->>'commissionAmountCents')::bigint,
        meal_original_amount_cents = NULLIF(p_entry->>'mealOriginalAmountCents', '')::bigint,
        shop_delivery_amount_cents = NULLIF(p_entry->>'shopDeliveryAmountCents', '')::bigint,
        shop_pre_tips_cents = NULLIF(p_entry->>'shopPreTipsCents', '')::bigint,
        free_delivery_outcome_cents = NULLIF(p_entry->>'freeDeliveryOutcomeCents', '')::bigint,
        free_delivery_subsidy_cents = NULLIF(p_entry->>'freeDeliverySubsidyCents', '')::bigint,
        commission_base_amount_cents = NULLIF(p_entry->>'commissionBaseAmountCents', '')::bigint,
        commission_subsidy_amount_cents = NULLIF(p_entry->>'commissionSubsidyAmountCents', '')::bigint,
        b2p_delivery_amount_cents = NULLIF(p_entry->>'b2pDeliveryAmountCents', '')::bigint,
        pay_commission_amount_cents = NULLIF(p_entry->>'payCommissionAmountCents', '')::bigint,
        min_value_difference_amount_cents = NULLIF(p_entry->>'minValueDifferenceAmountCents', '')::bigint,
        shop_activity_outcome_cents = COALESCE((p_entry->>'shopActivityOutcomeCents')::bigint, 0),
        shop_activity_subsidy_cents = COALESCE((p_entry->>'shopActivitySubsidyCents')::bigint, 0),
        meal_loss_deduct_amount_cents = NULLIF(p_entry->>'mealLossDeductAmountCents', '')::bigint,
        vat_amount_cents = NULLIF(p_entry->>'vatAmountCents', '')::bigint,
        merchant_appeal_amount_cents = NULLIF(p_entry->>'merchantAppealAmountCents', '')::bigint,
        monthly_service_price_cents = NULLIF(p_entry->>'monthlyServicePriceCents', '')::bigint,
        gmv_cents = NULLIF(p_entry->>'gmvCents', '')::bigint,
        monthly_service_base_price_cents = NULLIF(p_entry->>'monthlyServiceBasePriceCents', '')::bigint,
        revision = v_existing.revision + 1,
        payload_sha256 = v_payload_sha,
        raw_payload_sanitized = COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb),
        synced_at = v_now,
        last_sync_run_id = p_run_id,
        updated_at = v_now
    WHERE id = v_existing.id;

    INSERT INTO public.marketplace_financial_bill_revisions (
      tenant_id, store_id, bill_entry_id, revision,
      previous_settlement_amount_cents, new_settlement_amount_cents,
      previous_payload_sha256, new_payload_sha256, raw_payload_sanitized,
      sync_run_id, previous_snapshot, next_snapshot, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_existing.id, v_existing.revision + 1,
      v_existing.settlement_amount_cents, (p_entry->>'settlementAmountCents')::bigint,
      v_existing.payload_sha256, v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb),
      p_run_id, v_prev_snap, v_next_snap, v_now
    );

    RETURN jsonb_build_object('created', false, 'revised', true, 'id', v_existing.id, 'orderLinked', COALESCE(v_existing.order_id, v_order_id) IS NOT NULL);
  ELSIF v_existing.order_id IS NULL AND v_order_id IS NOT NULL THEN
    UPDATE public.marketplace_financial_bill_entries SET order_id = v_order_id, synced_at = v_now, last_sync_run_id = p_run_id, updated_at = v_now WHERE id = v_existing.id;
  ELSE
    UPDATE public.marketplace_financial_bill_entries SET synced_at = v_now, last_sync_run_id = p_run_id WHERE id = v_existing.id;
  END IF;

  RETURN jsonb_build_object('created', false, 'revised', false, 'id', v_existing.id, 'orderLinked', COALESCE(v_existing.order_id, v_order_id) IS NOT NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_99food_financial_settlement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_external_store_id text,
  p_settlement jsonb,
  p_run_id uuid,
  p_lease_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_existing public.marketplace_financial_settlements%ROWTYPE;
  v_confirmation public.marketplace_financial_settlement_confirmations%ROWTYPE;
  v_week_id text := NULLIF(btrim(p_settlement->>'weekPaymentId'), '');
  v_shop_id text := NULLIF(btrim(p_settlement->>'shopId'), '');
  v_withdraw_cents bigint := (p_settlement->>'withdrawAmountCents')::bigint;
  v_withdraw_date date := (p_settlement->>'withdrawDate')::date;
  v_settle_start date := (p_settlement->>'settleStartDate')::date;
  v_settle_end date := (p_settlement->>'settleEndDate')::date;
  v_currency text := upper(btrim(COALESCE(NULLIF(btrim(p_settlement->>'currency'), ''), 'BRL')));
  v_payload_sha text := p_settlement->>'payloadSha256';
  v_day_id text;
  v_settlement_id uuid;
  v_drift boolean;
  v_payload_changed boolean;
  v_now timestamptz;
  v_prev_snap jsonb;
  v_next_snap jsonb;
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
  v_run := v_ctx.o_run;
  v_conn := v_ctx.o_conn;
  v_now := v_ctx.o_now;

  IF v_run.tenant_id <> p_tenant_id OR v_run.store_id <> p_store_id OR v_run.connection_id <> p_connection_id THEN
    RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
  END IF;
  IF p_external_store_id IS DISTINCT FROM v_conn.external_store_id THEN
    RAISE EXCEPTION 'financial_shop_identity_mismatch' USING ERRCODE = '22023';
  END IF;
  IF v_currency <> 'BRL' THEN
    RAISE EXCEPTION 'invalid_financial_currency' USING ERRCODE = '22023';
  END IF;
  IF v_week_id IS NULL OR v_shop_id IS NULL OR v_payload_sha IS NULL OR char_length(v_payload_sha) <> 64 THEN
    RAISE EXCEPTION 'invalid_settlement_payload' USING ERRCODE = '22023';
  END IF;

  v_next_snap := jsonb_build_object(
    'weekPaymentId', v_week_id,
    'shopId', v_shop_id,
    'withdrawAmountCents', v_withdraw_cents,
    'withdrawDate', v_withdraw_date,
    'settleStartDate', v_settle_start,
    'settleEndDate', v_settle_end,
    'currency', v_currency,
    'liabilityParty', COALESCE(p_settlement->>'liabilityParty', '99Food'),
    'payeeCnpj', NULLIF(p_settlement->>'payeeCnpj', ''),
    'payerCnpj', NULLIF(p_settlement->>'payerCnpj', ''),
    'cnpjWithdrawAmountCents', NULLIF(p_settlement->>'cnpjWithdrawAmountCents', '')::bigint,
    'cercAmountCents', NULLIF(p_settlement->>'cercAmountCents', '')::bigint,
    'dayPaymentIds', COALESCE(p_settlement->'dayPaymentIds', '[]'::jsonb)
  );

  SELECT * INTO v_existing
  FROM public.marketplace_financial_settlements
  WHERE tenant_id = p_tenant_id
    AND provider = '99food'
    AND connection_id = p_connection_id
    AND week_payment_id = v_week_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.marketplace_financial_settlements (
      tenant_id, store_id, connection_id, provider, external_store_id,
      week_payment_id, shop_id, withdraw_amount_cents, withdraw_date,
      settle_start_date, settle_end_date, currency, liability_party,
      payee_cnpj, payer_cnpj, cnpj_withdraw_amount_cents, cerc_amount_cents,
      revision, payload_sha256, raw_payload_sanitized, synced_at, last_sync_run_id
    ) VALUES (
      p_tenant_id, p_store_id, p_connection_id, '99food', p_external_store_id,
      v_week_id, v_shop_id, v_withdraw_cents, v_withdraw_date,
      v_settle_start, v_settle_end, v_currency, COALESCE(p_settlement->>'liabilityParty', '99Food'),
      NULLIF(p_settlement->>'payeeCnpj', ''), NULLIF(p_settlement->>'payerCnpj', ''),
      NULLIF(p_settlement->>'cnpjWithdrawAmountCents', '')::bigint,
      NULLIF(p_settlement->>'cercAmountCents', '')::bigint,
      1, v_payload_sha, COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb), v_now, p_run_id
    )
    RETURNING id INTO v_settlement_id;

    FOR v_day_id IN
      SELECT DISTINCT btrim(value)
      FROM jsonb_array_elements_text(COALESCE(p_settlement->'dayPaymentIds', '[]'::jsonb))
      WHERE btrim(value) <> ''
    LOOP
      INSERT INTO public.marketplace_financial_settlement_day_payments (tenant_id, store_id, settlement_id, day_payment_id)
      VALUES (p_tenant_id, p_store_id, v_settlement_id, v_day_id)
      ON CONFLICT DO NOTHING;
    END LOOP;

    INSERT INTO public.marketplace_financial_settlement_revisions (
      tenant_id, store_id, settlement_id, sync_run_id, revision,
      previous_withdraw_amount_cents, new_withdraw_amount_cents,
      previous_withdraw_date, new_withdraw_date,
      previous_currency, new_currency,
      previous_payload_sha256, new_payload_sha256,
      previous_snapshot, next_snapshot, raw_payload_sanitized, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_settlement_id, p_run_id, 1,
      NULL, v_withdraw_cents,
      NULL, v_withdraw_date,
      NULL, v_currency,
      NULL, v_payload_sha,
      NULL, v_next_snap, COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb), v_now
    );

    RETURN jsonb_build_object('created', true, 'updated', false, 'discrepancy', false, 'id', v_settlement_id);
  END IF;

  v_drift :=
    v_existing.withdraw_amount_cents IS DISTINCT FROM v_withdraw_cents
    OR v_existing.withdraw_date IS DISTINCT FROM v_withdraw_date
    OR v_existing.currency IS DISTINCT FROM v_currency
    OR v_existing.shop_id IS DISTINCT FROM v_shop_id;

  v_payload_changed := v_drift OR (v_existing.payload_sha256 IS DISTINCT FROM v_payload_sha);

  IF v_payload_changed THEN
    v_prev_snap := jsonb_build_object(
      'weekPaymentId', v_existing.week_payment_id,
      'shopId', v_existing.shop_id,
      'withdrawAmountCents', v_existing.withdraw_amount_cents,
      'withdrawDate', v_existing.withdraw_date,
      'settleStartDate', v_existing.settle_start_date,
      'settleEndDate', v_existing.settle_end_date,
      'currency', v_existing.currency,
      'liabilityParty', v_existing.liability_party,
      'payeeCnpj', v_existing.payee_cnpj,
      'payerCnpj', v_existing.payer_cnpj,
      'cnpjWithdrawAmountCents', v_existing.cnpj_withdraw_amount_cents,
      'cercAmountCents', v_existing.cerc_amount_cents
    );

    INSERT INTO public.marketplace_financial_settlement_revisions (
      tenant_id, store_id, settlement_id, sync_run_id, revision,
      previous_withdraw_amount_cents, new_withdraw_amount_cents,
      previous_withdraw_date, new_withdraw_date,
      previous_currency, new_currency,
      previous_payload_sha256, new_payload_sha256,
      previous_snapshot, next_snapshot, raw_payload_sanitized, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_existing.id, p_run_id, v_existing.revision + 1,
      v_existing.withdraw_amount_cents, v_withdraw_cents,
      v_existing.withdraw_date, v_withdraw_date,
      v_existing.currency, v_currency,
      v_existing.payload_sha256, v_payload_sha,
      v_prev_snap, v_next_snap, COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb), v_now
    );
  END IF;

  SELECT * INTO v_confirmation
  FROM public.marketplace_financial_settlement_confirmations
  WHERE settlement_id = v_existing.id
  FOR UPDATE;

  IF v_drift THEN
    UPDATE public.marketplace_financial_settlements
    SET provider_status = 'reconciliation_discrepancy',
        revision = revision + 1,
        discrepancy_details = jsonb_build_object(
          'previousWithdrawAmountCents', v_existing.withdraw_amount_cents,
          'incomingWithdrawAmountCents', v_withdraw_cents,
          'previousWithdrawDate', v_existing.withdraw_date,
          'incomingWithdrawDate', v_withdraw_date,
          'previousCurrency', v_existing.currency,
          'incomingCurrency', v_currency,
          'previousShopId', v_existing.shop_id,
          'incomingShopId', v_shop_id,
          'bankConfirmedAt', v_confirmation.confirmed_at,
          'confirmedBankAmountCents', v_confirmation.confirmed_amount_cents,
          'detectedAt', v_now
        ),
        payload_sha256 = v_payload_sha,
        raw_payload_sanitized = COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb),
        synced_at = v_now,
        last_sync_run_id = p_run_id,
        updated_at = v_now
    WHERE id = v_existing.id;

    IF v_confirmation.id IS NOT NULL THEN
      UPDATE public.marketplace_financial_settlement_confirmations
      SET status = 'post_confirm_divergence',
          divergence_details = jsonb_build_object(
            'confirmedAmountCents', v_confirmation.confirmed_amount_cents,
            'confirmedDate', v_confirmation.confirmed_date,
            'providerAmountAtConfirmCents', v_confirmation.provider_amount_at_confirm_cents,
            'incomingProviderWithdrawAmountCents', v_withdraw_cents,
            'incomingProviderWithdrawDate', v_withdraw_date,
            'incomingShopId', v_shop_id,
            'detectedAt', v_now
          ),
          updated_at = v_now
      WHERE id = v_confirmation.id;

      INSERT INTO public.marketplace_financial_settlement_confirmation_audits (
        tenant_id, store_id, settlement_id, confirmation_id, action, actor_user_id, payload_json, created_at
      ) VALUES (
        p_tenant_id, p_store_id, v_existing.id, v_confirmation.id,
        'post_confirm_divergence_detected', NULL,
        jsonb_build_object(
          'syncRunId', p_run_id,
          'confirmedAmountCents', v_confirmation.confirmed_amount_cents,
          'incomingWithdrawAmountCents', v_withdraw_cents,
          'incomingWithdrawDate', v_withdraw_date
        ),
        v_now
      );
    END IF;

    RETURN jsonb_build_object('created', false, 'updated', false, 'discrepancy', true, 'id', v_existing.id);
  END IF;

  IF v_payload_changed THEN
    UPDATE public.marketplace_financial_settlements
    SET settle_start_date = v_settle_start,
        settle_end_date = v_settle_end,
        liability_party = COALESCE(p_settlement->>'liabilityParty', liability_party),
        payee_cnpj = NULLIF(p_settlement->>'payeeCnpj', ''),
        payer_cnpj = NULLIF(p_settlement->>'payerCnpj', ''),
        cnpj_withdraw_amount_cents = NULLIF(p_settlement->>'cnpjWithdrawAmountCents', '')::bigint,
        cerc_amount_cents = NULLIF(p_settlement->>'cercAmountCents', '')::bigint,
        revision = revision + 1,
        payload_sha256 = v_payload_sha,
        raw_payload_sanitized = COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb),
        synced_at = v_now,
        last_sync_run_id = p_run_id,
        updated_at = v_now
    WHERE id = v_existing.id;
  ELSE
    UPDATE public.marketplace_financial_settlements
    SET synced_at = v_now, last_sync_run_id = p_run_id
    WHERE id = v_existing.id;
  END IF;

  FOR v_day_id IN
    SELECT DISTINCT btrim(value)
    FROM jsonb_array_elements_text(COALESCE(p_settlement->'dayPaymentIds', '[]'::jsonb))
    WHERE btrim(value) <> ''
  LOOP
    INSERT INTO public.marketplace_financial_settlement_day_payments (tenant_id, store_id, settlement_id, day_payment_id)
    VALUES (p_tenant_id, p_store_id, v_existing.id, v_day_id)
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN jsonb_build_object('created', false, 'updated', v_payload_changed, 'discrepancy', false, 'id', v_existing.id);
END;
$$;

-- Corrige refresh_99food_settlement_compositions: valida escopo completo (tenant/store/connection) + locks + clock_timestamp()
CREATE OR REPLACE FUNCTION public.refresh_99food_settlement_compositions(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_run_id uuid,
  p_lease_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_set record;
  v_count integer;
  v_sum bigint;
  v_diff bigint;
  v_disc_count integer := 0;
BEGIN
  SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
  v_run := v_ctx.o_run;

  IF v_run.tenant_id <> p_tenant_id OR v_run.store_id <> p_store_id OR v_run.connection_id <> p_connection_id THEN
    RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
  END IF;

  FOR v_set IN
    SELECT id, withdraw_amount_cents
    FROM public.marketplace_financial_settlements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND connection_id = p_connection_id
    FOR UPDATE
  LOOP
    SELECT count(*)::integer, COALESCE(sum(b.settlement_amount_cents), 0)::bigint
      INTO v_count, v_sum
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND b.connection_id = p_connection_id
      AND b.day_payment_id IN (
        SELECT dp.day_payment_id
        FROM public.marketplace_financial_settlement_day_payments dp
        WHERE dp.settlement_id = v_set.id
      );

    v_diff := v_sum - v_set.withdraw_amount_cents;
    IF v_diff <> 0 THEN
      v_disc_count := v_disc_count + 1;
    END IF;

    UPDATE public.marketplace_financial_settlements
    SET linked_bill_entry_count = v_count,
        linked_settlement_amount_cents = v_sum,
        composition_difference_cents = v_diff,
        has_composition_discrepancy = (v_diff <> 0),
        updated_at = v_ctx.o_now
    WHERE id = v_set.id;
  END LOOP;

  RETURN jsonb_build_object('discrepanciesDetected', v_disc_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.associate_99food_financial_bill_orders(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_run_id uuid DEFAULT NULL,
  p_lease_token text DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_updated integer := 0;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_run_id IS NOT NULL THEN
    SELECT * INTO v_ctx FROM public._lock_99food_run_context(p_run_id, p_lease_token, false, false);
    v_run := v_ctx.o_run;
    v_now := v_ctx.o_now;

    IF v_run.tenant_id <> p_tenant_id
       OR v_run.store_id <> p_store_id
       OR (p_connection_id IS NOT NULL AND v_run.connection_id <> p_connection_id) THEN
      RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
    END IF;
  ELSE
    PERFORM public.assert_99food_financial_entitlements(p_tenant_id, p_store_id, v_now);
  END IF;

  -- Apenas leitura MVCC em orders: nunca adquire lock sobre pedidos operacionais
  UPDATE public.marketplace_financial_bill_entries b
  SET order_id = o.id,
      updated_at = v_now
  FROM public.orders o
  WHERE b.tenant_id = p_tenant_id
    AND b.store_id = p_store_id
    AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
    AND b.provider = '99food'
    AND b.order_id IS NULL
    AND o.tenant_id = b.tenant_id
    AND o.store_id = b.store_id
    AND o.external_provider = '99food'
    AND o.external_order_id = b.external_order_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

-- ============================================================================
-- 12. RPC: Confirmação Declarada pelo Lojista de Settlement 99Food
-- ============================================================================

CREATE OR REPLACE FUNCTION public.confirm_99food_settlement_bank_receipt(
  p_tenant_id uuid,
  p_store_id uuid,
  p_settlement_id uuid,
  p_bank_account_id uuid,
  p_confirmed_amount_cents bigint,
  p_confirmed_date date,
  p_bank_reference text,
  p_notes text,
  p_actor_user_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.marketplace_financial_settlement_confirmations%ROWTYPE;
  v_settlement public.marketplace_financial_settlements%ROWTYPE;
  v_account public.finance_bank_accounts%ROWTYPE;
  v_conf_id uuid;
  v_now timestamptz;
  v_ref text := NULLIF(btrim(p_bank_reference), '');
  v_notes text := NULLIF(btrim(p_notes), '');
  v_status text;
  v_div jsonb := NULL;
BEGIN
  IF p_idempotency_key IS NULL OR p_request_hash IS NULL OR char_length(p_request_hash) <> 64 THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = '22023';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'actor_required' USING ERRCODE = '22023';
  END IF;
  IF v_ref IS NULL OR char_length(v_ref) < 3 OR char_length(v_ref) > 160 THEN
    RAISE EXCEPTION 'bank_reference_required' USING ERRCODE = '22023';
  END IF;
  IF p_confirmed_amount_cents IS NULL OR p_confirmed_date IS NULL THEN
    RAISE EXCEPTION 'confirmed_amount_and_date_required' USING ERRCODE = '22023';
  END IF;

  -- Lock no settlement primeiro
  SELECT * INTO v_settlement
  FROM public.marketplace_financial_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_now := clock_timestamp();
  PERFORM public.assert_99food_financial_entitlements(p_tenant_id, p_store_id, v_now);

  -- Revalidação pós-lock da idempotência
  SELECT * INTO v_existing
  FROM public.marketplace_financial_settlement_confirmations
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'confirmationId', v_existing.id,
      'settlementId', v_existing.settlement_id,
      'bankAccountId', v_existing.bank_account_id,
      'confirmedAmountCents', v_existing.confirmed_amount_cents,
      'confirmedDate', v_existing.confirmed_date,
      'status', v_existing.status,
      'confirmedAt', v_existing.confirmed_at
    );
  END IF;

  SELECT * INTO v_account
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_bank_account_id AND active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_account_not_found_or_inactive' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.currency <> 'BRL' THEN
    RAISE EXCEPTION 'invalid_settlement_currency' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.marketplace_financial_settlement_confirmations
    WHERE settlement_id = p_settlement_id
  ) THEN
    RAISE EXCEPTION 'settlement_already_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.provider_status = 'reconciliation_discrepancy' THEN
    RAISE EXCEPTION 'settlement_has_provider_discrepancy' USING ERRCODE = 'P0001';
  END IF;

  IF p_confirmed_amount_cents <> v_settlement.withdraw_amount_cents
     OR p_confirmed_date <> v_settlement.withdraw_date THEN
    v_status := 'post_confirm_divergence';
    v_div := jsonb_build_object(
      'reason', 'confirmed_value_or_date_differs_from_provider',
      'providerWithdrawAmountCents', v_settlement.withdraw_amount_cents,
      'providerWithdrawDate', v_settlement.withdraw_date,
      'confirmedAmountCents', p_confirmed_amount_cents,
      'confirmedDate', p_confirmed_date
    );
  ELSE
    v_status := 'confirmed';
  END IF;

  INSERT INTO public.marketplace_financial_settlement_confirmations (
    tenant_id, store_id, settlement_id, bank_account_id,
    confirmed_amount_cents, confirmed_date, currency, bank_reference, notes,
    status, provider_amount_at_confirm_cents, provider_date_at_confirm, divergence_details,
    confirmed_by_user_id, confirmed_at, idempotency_key, request_hash, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_settlement_id, p_bank_account_id,
    p_confirmed_amount_cents, p_confirmed_date, 'BRL', v_ref, v_notes,
    v_status, v_settlement.withdraw_amount_cents, v_settlement.withdraw_date, v_div,
    p_actor_user_id, v_now, p_idempotency_key, p_request_hash, v_now, v_now
  )
  RETURNING id INTO v_conf_id;

  INSERT INTO public.marketplace_financial_settlement_confirmation_audits (
    tenant_id, store_id, settlement_id, confirmation_id, action, actor_user_id, payload_json, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_settlement_id, v_conf_id,
    'confirmed', p_actor_user_id,
    jsonb_build_object(
      'declarationType', 'merchant_declared_manual_evidence',
      'bankAccountId', p_bank_account_id,
      'bankAccountName', v_account.name,
      'confirmedAmountCents', p_confirmed_amount_cents,
      'confirmedDate', p_confirmed_date,
      'bankReference', v_ref,
      'providerWithdrawAmountCents', v_settlement.withdraw_amount_cents,
      'status', v_status
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'confirmationId', v_conf_id,
    'settlementId', p_settlement_id,
    'bankAccountId', p_bank_account_id,
    'confirmedAmountCents', p_confirmed_amount_cents,
    'confirmedDate', p_confirmed_date,
    'status', v_status,
    'confirmedAt', v_now
  );
END;
$$;

-- ============================================================================
-- 13. Agregação Server-Side Completa
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_99food_financial_reconciliation_summary(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_start_ts timestamptz DEFAULT NULL,
  p_end_ts timestamptz DEFAULT NULL,
  p_order_type integer DEFAULT NULL,
  p_link_status text DEFAULT 'all',
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_discrepancy_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bills record;
  v_settlements record;
BEGIN
  SELECT
    count(*)::integer AS total_bills_count,
    count(*) FILTER (WHERE b.order_id IS NOT NULL)::integer AS linked_order_count,
    count(*) FILTER (WHERE b.order_id IS NULL AND b.order_type <> 5)::integer AS unlinked_order_count,
    count(*) FILTER (WHERE b.order_type = 5)::integer AS non_order_expense_count,
    COALESCE(sum(COALESCE(b.gmv_cents, b.order_amount_cents)) FILTER (WHERE b.order_type = 1), 0)::bigint AS gross_sales_cents,
    COALESCE(sum(b.order_amount_cents), 0)::bigint AS gross_order_amount_cents,
    COALESCE(sum(b.commission_amount_cents), 0)::bigint AS api_commission_cents,
    COALESCE(sum(
      b.shop_activity_outcome_cents
      + b.shop_activity_subsidy_cents
      + COALESCE(b.free_delivery_outcome_cents, 0)
      + COALESCE(b.free_delivery_subsidy_cents, 0)
      + COALESCE(b.commission_subsidy_amount_cents, 0)
    ), 0)::bigint AS discounts_and_subsidies_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE b.order_type IN (2, 3, 4, 8, 9)), 0)::bigint AS refunds_and_adjustments_cents,
    COALESCE(sum(b.settlement_amount_cents), 0)::bigint AS api_settlement_net_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE NOT EXISTS (
      SELECT 1
      FROM public.marketplace_financial_settlement_day_payments dp
      JOIN public.marketplace_financial_settlements s ON s.id = dp.settlement_id
      JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
      WHERE dp.tenant_id = b.tenant_id
        AND dp.store_id = b.store_id
        AND dp.day_payment_id = b.day_payment_id
    )), 0)::bigint AS api_unconfirmed_receivables_cents
  INTO v_bills
  FROM public.marketplace_financial_bill_entries b
  WHERE b.tenant_id = p_tenant_id
    AND b.store_id = p_store_id
    AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
    AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
    AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
    AND (p_order_type IS NULL OR b.order_type = p_order_type)
    AND (
      p_link_status = 'all'
      OR (p_link_status = 'linked' AND b.order_id IS NOT NULL)
      OR (p_link_status = 'unlinked' AND b.order_id IS NULL)
    );

  SELECT
    count(*)::integer AS settlements_total_count,
    COALESCE(sum(s.withdraw_amount_cents), 0)::bigint AS settlements_total_withdraw_cents,
    count(*) FILTER (
      WHERE s.has_composition_discrepancy = true
         OR s.provider_status = 'reconciliation_discrepancy'
         OR sc.status = 'post_confirm_divergence'
    )::integer AS settlements_discrepancy_count,
    count(sc.id)::integer AS confirmed_settlement_count,
    COALESCE(sum(sc.confirmed_amount_cents), 0)::bigint AS confirmed_bank_amount_cents,
    COALESCE(sum(s.withdraw_amount_cents) FILTER (WHERE sc.id IS NULL), 0)::bigint AS pending_confirmation_withdraw_cents
  INTO v_settlements
  FROM public.marketplace_financial_settlements s
  LEFT JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
  WHERE s.tenant_id = p_tenant_id
    AND s.store_id = p_store_id
    AND (p_connection_id IS NULL OR s.connection_id = p_connection_id)
    AND (p_start_date IS NULL OR s.withdraw_date >= p_start_date)
    AND (p_end_date IS NULL OR s.withdraw_date <= p_end_date)
    AND (
      NOT COALESCE(p_discrepancy_only, false)
      OR s.has_composition_discrepancy = true
      OR s.provider_status = 'reconciliation_discrepancy'
      OR sc.status = 'post_confirm_divergence'
    );

  RETURN jsonb_build_object(
    'totalBillsCount', v_bills.total_bills_count,
    'linkedOrderCount', v_bills.linked_order_count,
    'unlinkedOrderCount', v_bills.unlinked_order_count,
    'nonOrderExpenseCount', v_bills.non_order_expense_count,
    'grossSalesCents', v_bills.gross_sales_cents,
    'grossOrderAmountCents', v_bills.gross_order_amount_cents,
    'apiCommissionCents', v_bills.api_commission_cents,
    'discountsAndSubsidiesCents', v_bills.discounts_and_subsidies_cents,
    'refundsAndAdjustmentsCents', v_bills.refunds_and_adjustments_cents,
    'apiReceivablesCents', v_bills.api_unconfirmed_receivables_cents,
    'apiSettlementNetCents', v_bills.api_settlement_net_cents,
    'settlementsTotalCount', v_settlements.settlements_total_count,
    'settlementsTotalWithdrawCents', v_settlements.settlements_total_withdraw_cents,
    'settlementsDiscrepancyCount', v_settlements.settlements_discrepancy_count,
    'confirmedSettlementCount', v_settlements.confirmed_settlement_count,
    'confirmedBankAmountCents', v_settlements.confirmed_bank_amount_cents,
    'pendingConfirmationWithdrawCents', v_settlements.pending_confirmation_withdraw_cents
  );
END;
$$;

-- ============================================================================
-- 14. Comparativo Consolidado API Financeira (MVP-10.5) x Planilha XLSX (MVP-10.4)
--     - Separa vendas, reembolsos, ajustes, taxas e repasses/despesas sem soma cega
--     - Compara componentes equivalentes e normaliza sinais (abs de taxas/custos)
--     - Distingue NULL (informação ausente) de 0 (zero explícito)
--     - Marca 'ambiguous_correlation' em identidades não confiáveis, orderType=5,
--       revisão XLSX pendente ou sobreposição de múltiplos relatórios
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_99food_api_vs_xlsx_comparison(uuid, uuid, timestamptz, timestamptz, date, date, integer, integer);

CREATE OR REPLACE FUNCTION public.get_99food_api_vs_xlsx_comparison(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_start_ts timestamptz DEFAULT NULL,
  p_end_ts timestamptz DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_offset integer := GREATEST(0, COALESCE(p_offset, 0));
  v_summary jsonb;
  v_items jsonb;
  v_incomplete_xlsx boolean := false;
  v_xlsx_statements_count integer := 0;
  v_overlapping_statements boolean := false;
  v_cov_start date;
  v_cov_end date;
BEGIN
  SELECT
    count(*)::integer,
    min(st.period_start),
    max(st.period_end)
  INTO v_xlsx_statements_count, v_cov_start, v_cov_end
  FROM public.marketplace_settlement_statements st
  WHERE st.tenant_id = p_tenant_id
    AND st.store_id = p_store_id
    AND st.provider = '99food'
    AND st.source = 'official_statement_import'
    AND st.trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
    AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
    AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
    AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date);

  IF v_xlsx_statements_count = 0 THEN
    v_incomplete_xlsx := true;
  ELSIF p_start_date IS NOT NULL AND p_end_date IS NOT NULL THEN
    IF v_cov_start IS NULL OR v_cov_end IS NULL OR v_cov_start > p_start_date OR v_cov_end < p_end_date THEN
      v_incomplete_xlsx := true;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.marketplace_settlement_statements s1
    JOIN public.marketplace_settlement_statements s2
      ON s1.tenant_id = s2.tenant_id
     AND s1.store_id = s2.store_id
     AND s1.provider = s2.provider
     AND s1.id < s2.id
    WHERE s1.tenant_id = p_tenant_id
      AND s1.store_id = p_store_id
      AND s1.provider = '99food'
      AND s1.source = 'official_statement_import'
      AND s2.source = 'official_statement_import'
      AND s1.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND s2.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND s1.period_start IS NOT NULL AND s1.period_end IS NOT NULL
      AND s2.period_start IS NOT NULL AND s2.period_end IS NOT NULL
      AND s1.period_start <= s2.period_end
      AND s2.period_start <= s1.period_end
  ) INTO v_overlapping_statements;

  WITH api_raw AS (
    SELECT
      CASE
        WHEN b.external_order_id IS NULL OR btrim(b.external_order_id) = ''
          THEN '__API_MISSING_ID__:' || b.id::text
        ELSE btrim(b.external_order_id)
      END AS match_key,
      (b.external_order_id IS NULL OR btrim(b.external_order_id) = '') AS missing_identity,
      b.*
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
      AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
      AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
  ),
  api_orders AS (
    SELECT
      r.match_key,
      bool_or(r.missing_identity) AS api_missing_identity,
      bool_or(r.order_type = 5) AS api_has_non_order_type5,
      max(r.order_id::text)::uuid AS order_id,
      count(*)::integer AS api_event_count,
      max(r.revision)::integer AS max_api_revision,
      bool_or(r.revision > 1) AS has_api_revision,
      min(r.business_at) AS business_at,
      -- Separação semântica: nunca somar vendas (1), reembolsos (2,3,4), ajustes (8,9) e despesas fora de pedido (5)
      sum(r.order_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_gross_cents,
      sum(abs(r.commission_amount_cents)) FILTER (WHERE r.order_type = 1)::bigint AS api_fees_cents,
      sum(r.commission_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_commission_signed_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_sale_net_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (2, 3, 4))::bigint AS api_refund_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (8, 9))::bigint AS api_adjustment_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (1, 2, 3, 4, 8, 9))::bigint AS api_net_cents
    FROM api_raw r
    GROUP BY r.match_key
  ),
  xlsx_eligible AS (
    SELECT
      CASE
        WHEN e.external_order_id IS NULL OR btrim(e.external_order_id) = ''
          THEN '__XLSX_MISSING_ID__:' || e.id::text
        ELSE btrim(e.external_order_id)
      END AS match_key,
      (e.external_order_id IS NULL OR btrim(e.external_order_id) = '') AS missing_identity,
      e.statement_id,
      e.order_id,
      e.component_type,
      e.amount_cents,
      e.document_revision,
      e.competence_at
    FROM public.marketplace_effective_settlement_entries e
    JOIN public.marketplace_settlement_statements st
      ON st.id = e.statement_id
     AND st.tenant_id = e.tenant_id
     AND st.store_id = e.store_id
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.provider = '99food'
      AND e.source = 'official_statement_import'
      AND e.entry_trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.provider = '99food'
      AND st.source = 'official_statement_import'
      AND st.trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
      AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date)
      AND (
        (e.competence_at IS NOT NULL
          AND (p_start_ts IS NULL OR e.competence_at >= p_start_ts)
          AND (p_end_ts IS NULL OR e.competence_at <= p_end_ts))
        OR (e.competence_at IS NULL AND p_start_date IS NOT NULL AND p_end_date IS NOT NULL
            AND st.period_start IS NOT NULL AND st.period_end IS NOT NULL
            AND st.period_end >= p_start_date AND st.period_start <= p_end_date)
        OR (e.competence_at IS NULL AND p_start_ts IS NULL AND p_end_ts IS NULL)
      )
  ),
  xlsx_ambiguous_raw AS (
    SELECT btrim(raw_e.external_order_id) AS match_key
    FROM public.marketplace_settlement_entries raw_e
    JOIN public.marketplace_settlement_statements st
      ON st.id = raw_e.statement_id
     AND st.tenant_id = raw_e.tenant_id
     AND st.store_id = raw_e.store_id
    WHERE raw_e.tenant_id = p_tenant_id
      AND raw_e.store_id = p_store_id
      AND raw_e.provider = '99food'
      AND raw_e.is_effective = true
      AND raw_e.review_status <> 'verified'
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND raw_e.external_order_id IS NOT NULL
      AND btrim(raw_e.external_order_id) <> ''
    GROUP BY btrim(raw_e.external_order_id)
  ),
  xlsx_component_conflicts AS (
    SELECT xe.match_key
    FROM xlsx_eligible xe
    GROUP BY xe.match_key, xe.component_type
    HAVING count(DISTINCT xe.statement_id) > 1
  ),
  xlsx_orders AS (
    SELECT
      xe.match_key,
      bool_or(xe.missing_identity) AS xlsx_missing_identity,
      (xe.match_key IN (SELECT match_key FROM xlsx_ambiguous_raw)
        OR xe.match_key IN (SELECT match_key FROM xlsx_component_conflicts)) AS xlsx_ambiguous,
      count(DISTINCT xe.statement_id)::integer AS xlsx_statement_count,
      max(xe.order_id::text)::uuid AS order_id,
      count(*)::integer AS xlsx_entry_count,
      max(xe.document_revision)::integer AS max_doc_revision,
      min(xe.competence_at) AS competence_at,
      -- Preserva NULL quando o componente está ausente (não converte ausência em 0)
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'gross_sale')::bigint AS xlsx_gross_cents,
      sum(abs(xe.amount_cents)) FILTER (WHERE xe.component_type IN ('commission', 'service_fee', 'logistics_cost', 'payment_processing_fee'))::bigint AS xlsx_fees_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'confirmed_payout')::bigint AS xlsx_confirmed_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'demonstrated_payout')::bigint AS xlsx_demonstrated_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'refund')::bigint AS xlsx_refund_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'adjustment')::bigint AS xlsx_adjustment_cents
    FROM xlsx_eligible xe
    GROUP BY xe.match_key
  ),
  normalized_pairs AS (
    SELECT
      COALESCE(a.match_key, x.match_key) AS external_order_id,
      COALESCE(a.order_id, x.order_id) AS order_id,
      a.match_key IS NOT NULL AS in_api,
      x.match_key IS NOT NULL AS in_xlsx,
      COALESCE(a.api_event_count, 0) AS api_event_count,
      COALESCE(x.xlsx_entry_count, 0) AS xlsx_entry_count,
      COALESCE(a.has_api_revision, false) AS has_api_revision,
      COALESCE(a.max_api_revision, 0) AS max_api_revision,
      COALESCE(x.max_doc_revision, 0) AS max_doc_revision,
      a.api_gross_cents,
      a.api_fees_cents,
      a.api_commission_signed_cents,
      a.api_refund_cents,
      a.api_adjustment_cents,
      a.api_net_cents,
      x.xlsx_gross_cents,
      x.xlsx_fees_cents,
      x.xlsx_refund_cents,
      x.xlsx_adjustment_cents,
      -- Payout XLSX usa confirmado se disponível, caso contrário demonstrado (nunca soma os dois)
      COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents) AS xlsx_payout_cents,
      CASE
        WHEN x.match_key IS NULL THEN NULL::bigint
        ELSE COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents, 0)
             + COALESCE(x.xlsx_refund_cents, 0)
             + COALESCE(x.xlsx_adjustment_cents, 0)
      END AS xlsx_net_cents,
      COALESCE(a.business_at, x.competence_at) AS event_at,
      COALESCE(a.api_missing_identity, false) AS api_missing_identity,
      COALESCE(x.xlsx_missing_identity, false) AS xlsx_missing_identity,
      COALESCE(a.api_has_non_order_type5, false) AS api_has_non_order_type5,
      COALESCE(x.xlsx_ambiguous, false) AS xlsx_ambiguous,
      COALESCE(x.xlsx_statement_count, 0) AS xlsx_statement_count
    FROM api_orders a
    FULL OUTER JOIN xlsx_orders x ON x.match_key = a.match_key
  ),
  classified AS (
    SELECT
      p.*,
      array_remove(ARRAY[
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL THEN 'xlsx_gross_sale' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NULL THEN 'xlsx_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NULL AND p.xlsx_fees_cents IS NOT NULL THEN 'api_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NOT NULL AND p.xlsx_refund_cents IS NULL THEN 'xlsx_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NULL AND p.xlsx_refund_cents IS NOT NULL THEN 'api_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NOT NULL AND p.xlsx_adjustment_cents IS NULL THEN 'xlsx_adjustment' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NULL AND p.xlsx_adjustment_cents IS NOT NULL THEN 'api_adjustment' END
      ], NULL)::text[] AS missing_components,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity THEN 'missing_external_identity'
        WHEN p.api_has_non_order_type5 THEN 'non_order_type5_event'
        WHEN p.xlsx_ambiguous THEN 'multiple_or_unverified_xlsx_statements'
        ELSE NULL
      END AS ambiguity_reason,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity OR p.api_has_non_order_type5 OR p.xlsx_ambiguous
          THEN 'ambiguous_correlation'
        WHEN p.in_api AND NOT p.in_xlsx THEN 'api_only'
        WHEN NOT p.in_api AND p.in_xlsx THEN 'xlsx_only'
        WHEN (p.api_net_cents IS DISTINCT FROM p.xlsx_net_cents)
          OR (p.api_fees_cents IS DISTINCT FROM p.xlsx_fees_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NOT NULL AND p.api_gross_cents IS DISTINCT FROM p.xlsx_gross_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL)
          OR (p.api_refund_cents IS DISTINCT FROM p.xlsx_refund_cents)
          OR (p.api_adjustment_cents IS DISTINCT FROM p.xlsx_adjustment_cents)
          THEN 'monetary_divergence'
        ELSE 'matched'
      END AS comparison_status,
      (COALESCE(p.api_net_cents, 0) - COALESCE(p.xlsx_net_cents, 0))::bigint AS net_delta_cents,
      CASE
        WHEN p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NOT NULL
          THEN (p.api_fees_cents - p.xlsx_fees_cents)::bigint
        ELSE NULL::bigint
      END AS fees_delta_cents
    FROM normalized_pairs p
  )
  SELECT jsonb_build_object(
    'totalCount', (SELECT count(*)::integer FROM classified),
    'matchedCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'matched'),
    'monetaryDivergenceCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'monetary_divergence'),
    'apiOnlyCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'api_only'),
    'xlsxOnlyCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'xlsx_only'),
    'ambiguousCorrelationCount', (SELECT count(*)::integer FROM classified WHERE comparison_status = 'ambiguous_correlation'),
    'unlinkedOrderCount', (SELECT count(*)::integer FROM classified WHERE order_id IS NULL),
    'revisedApiOrdersCount', (SELECT count(*)::integer FROM classified WHERE has_api_revision),
    'totalApiNetCents', (SELECT COALESCE(sum(api_net_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
    'totalXlsxNetCents', (SELECT COALESCE(sum(xlsx_net_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
    'totalDeltaCents', (SELECT COALESCE(sum(net_delta_cents), 0)::bigint FROM classified WHERE comparison_status <> 'ambiguous_correlation'),
    'xlsxStatementsCount', v_xlsx_statements_count,
    'overlappingXlsxStatements', v_overlapping_statements,
    'incompleteXlsxPeriod', v_incomplete_xlsx
  ) INTO v_summary;

  WITH api_raw AS (
    SELECT
      CASE
        WHEN b.external_order_id IS NULL OR btrim(b.external_order_id) = ''
          THEN '__API_MISSING_ID__:' || b.id::text
        ELSE btrim(b.external_order_id)
      END AS match_key,
      (b.external_order_id IS NULL OR btrim(b.external_order_id) = '') AS missing_identity,
      b.*
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
      AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
      AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
  ),
  api_orders AS (
    SELECT
      r.match_key,
      bool_or(r.missing_identity) AS api_missing_identity,
      bool_or(r.order_type = 5) AS api_has_non_order_type5,
      max(r.order_id::text)::uuid AS order_id,
      count(*)::integer AS api_event_count,
      max(r.revision)::integer AS max_api_revision,
      bool_or(r.revision > 1) AS has_api_revision,
      min(r.business_at) AS business_at,
      sum(r.order_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_gross_cents,
      sum(abs(r.commission_amount_cents)) FILTER (WHERE r.order_type = 1)::bigint AS api_fees_cents,
      sum(r.commission_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_commission_signed_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type = 1)::bigint AS api_sale_net_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (2, 3, 4))::bigint AS api_refund_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (8, 9))::bigint AS api_adjustment_cents,
      sum(r.settlement_amount_cents) FILTER (WHERE r.order_type IN (1, 2, 3, 4, 8, 9))::bigint AS api_net_cents
    FROM api_raw r
    GROUP BY r.match_key
  ),
  xlsx_eligible AS (
    SELECT
      CASE
        WHEN e.external_order_id IS NULL OR btrim(e.external_order_id) = ''
          THEN '__XLSX_MISSING_ID__:' || e.id::text
        ELSE btrim(e.external_order_id)
      END AS match_key,
      (e.external_order_id IS NULL OR btrim(e.external_order_id) = '') AS missing_identity,
      e.statement_id,
      e.order_id,
      e.component_type,
      e.amount_cents,
      e.document_revision,
      e.competence_at
    FROM public.marketplace_effective_settlement_entries e
    JOIN public.marketplace_settlement_statements st
      ON st.id = e.statement_id
     AND st.tenant_id = e.tenant_id
     AND st.store_id = e.store_id
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.provider = '99food'
      AND e.source = 'official_statement_import'
      AND e.entry_trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.provider = '99food'
      AND st.source = 'official_statement_import'
      AND st.trust_level IN ('user_uploaded_validated_layout', 'official_api', 'bank_receipt_verified')
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
      AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date)
      AND (
        (e.competence_at IS NOT NULL
          AND (p_start_ts IS NULL OR e.competence_at >= p_start_ts)
          AND (p_end_ts IS NULL OR e.competence_at <= p_end_ts))
        OR (e.competence_at IS NULL AND p_start_date IS NOT NULL AND p_end_date IS NOT NULL
            AND st.period_start IS NOT NULL AND st.period_end IS NOT NULL
            AND st.period_end >= p_start_date AND st.period_start <= p_end_date)
        OR (e.competence_at IS NULL AND p_start_ts IS NULL AND p_end_ts IS NULL)
      )
  ),
  xlsx_ambiguous_raw AS (
    SELECT btrim(raw_e.external_order_id) AS match_key
    FROM public.marketplace_settlement_entries raw_e
    JOIN public.marketplace_settlement_statements st
      ON st.id = raw_e.statement_id
     AND st.tenant_id = raw_e.tenant_id
     AND st.store_id = raw_e.store_id
    WHERE raw_e.tenant_id = p_tenant_id
      AND raw_e.store_id = p_store_id
      AND raw_e.provider = '99food'
      AND raw_e.is_effective = true
      AND raw_e.review_status <> 'verified'
      AND st.status IN ('imported', 'partially_reconciled', 'reconciled')
      AND raw_e.external_order_id IS NOT NULL
      AND btrim(raw_e.external_order_id) <> ''
    GROUP BY btrim(raw_e.external_order_id)
  ),
  xlsx_component_conflicts AS (
    SELECT xe.match_key
    FROM xlsx_eligible xe
    GROUP BY xe.match_key, xe.component_type
    HAVING count(DISTINCT xe.statement_id) > 1
  ),
  xlsx_orders AS (
    SELECT
      xe.match_key,
      bool_or(xe.missing_identity) AS xlsx_missing_identity,
      (xe.match_key IN (SELECT match_key FROM xlsx_ambiguous_raw)
        OR xe.match_key IN (SELECT match_key FROM xlsx_component_conflicts)) AS xlsx_ambiguous,
      count(DISTINCT xe.statement_id)::integer AS xlsx_statement_count,
      max(xe.order_id::text)::uuid AS order_id,
      count(*)::integer AS xlsx_entry_count,
      max(xe.document_revision)::integer AS max_doc_revision,
      min(xe.competence_at) AS competence_at,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'gross_sale')::bigint AS xlsx_gross_cents,
      sum(abs(xe.amount_cents)) FILTER (WHERE xe.component_type IN ('commission', 'service_fee', 'logistics_cost', 'payment_processing_fee'))::bigint AS xlsx_fees_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'confirmed_payout')::bigint AS xlsx_confirmed_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'demonstrated_payout')::bigint AS xlsx_demonstrated_payout_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'refund')::bigint AS xlsx_refund_cents,
      sum(xe.amount_cents) FILTER (WHERE xe.component_type = 'adjustment')::bigint AS xlsx_adjustment_cents
    FROM xlsx_eligible xe
    GROUP BY xe.match_key
  ),
  normalized_pairs AS (
    SELECT
      COALESCE(a.match_key, x.match_key) AS external_order_id,
      COALESCE(a.order_id, x.order_id) AS order_id,
      a.match_key IS NOT NULL AS in_api,
      x.match_key IS NOT NULL AS in_xlsx,
      COALESCE(a.api_event_count, 0) AS api_event_count,
      COALESCE(x.xlsx_entry_count, 0) AS xlsx_entry_count,
      COALESCE(a.has_api_revision, false) AS has_api_revision,
      COALESCE(a.max_api_revision, 0) AS max_api_revision,
      COALESCE(x.max_doc_revision, 0) AS max_doc_revision,
      a.api_gross_cents,
      a.api_fees_cents,
      a.api_commission_signed_cents,
      a.api_refund_cents,
      a.api_adjustment_cents,
      a.api_net_cents,
      x.xlsx_gross_cents,
      x.xlsx_fees_cents,
      x.xlsx_refund_cents,
      x.xlsx_adjustment_cents,
      COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents) AS xlsx_payout_cents,
      CASE
        WHEN x.match_key IS NULL THEN NULL::bigint
        ELSE COALESCE(x.xlsx_confirmed_payout_cents, x.xlsx_demonstrated_payout_cents, 0)
             + COALESCE(x.xlsx_refund_cents, 0)
             + COALESCE(x.xlsx_adjustment_cents, 0)
      END AS xlsx_net_cents,
      COALESCE(a.business_at, x.competence_at) AS event_at,
      COALESCE(a.api_missing_identity, false) AS api_missing_identity,
      COALESCE(x.xlsx_missing_identity, false) AS xlsx_missing_identity,
      COALESCE(a.api_has_non_order_type5, false) AS api_has_non_order_type5,
      COALESCE(x.xlsx_ambiguous, false) AS xlsx_ambiguous,
      COALESCE(x.xlsx_statement_count, 0) AS xlsx_statement_count
    FROM api_orders a
    FULL OUTER JOIN xlsx_orders x ON x.match_key = a.match_key
  ),
  classified AS (
    SELECT
      p.*,
      array_remove(ARRAY[
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL THEN 'xlsx_gross_sale' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NULL THEN 'xlsx_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_fees_cents IS NULL AND p.xlsx_fees_cents IS NOT NULL THEN 'api_fees' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NOT NULL AND p.xlsx_refund_cents IS NULL THEN 'xlsx_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_refund_cents IS NULL AND p.xlsx_refund_cents IS NOT NULL THEN 'api_refund' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NOT NULL AND p.xlsx_adjustment_cents IS NULL THEN 'xlsx_adjustment' END,
        CASE WHEN p.in_api AND p.in_xlsx AND p.api_adjustment_cents IS NULL AND p.xlsx_adjustment_cents IS NOT NULL THEN 'api_adjustment' END
      ], NULL)::text[] AS missing_components,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity THEN 'missing_external_identity'
        WHEN p.api_has_non_order_type5 THEN 'non_order_type5_event'
        WHEN p.xlsx_ambiguous THEN 'multiple_or_unverified_xlsx_statements'
        ELSE NULL
      END AS ambiguity_reason,
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity OR p.api_has_non_order_type5 OR p.xlsx_ambiguous
          THEN 'ambiguous_correlation'
        WHEN p.in_api AND NOT p.in_xlsx THEN 'api_only'
        WHEN NOT p.in_api AND p.in_xlsx THEN 'xlsx_only'
        WHEN (p.api_net_cents IS DISTINCT FROM p.xlsx_net_cents)
          OR (p.api_fees_cents IS DISTINCT FROM p.xlsx_fees_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NOT NULL AND p.api_gross_cents IS DISTINCT FROM p.xlsx_gross_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS NULL)
          OR (p.api_refund_cents IS DISTINCT FROM p.xlsx_refund_cents)
          OR (p.api_adjustment_cents IS DISTINCT FROM p.xlsx_adjustment_cents)
          THEN 'monetary_divergence'
        ELSE 'matched'
      END AS comparison_status,
      (COALESCE(p.api_net_cents, 0) - COALESCE(p.xlsx_net_cents, 0))::bigint AS net_delta_cents,
      CASE
        WHEN p.api_fees_cents IS NOT NULL AND p.xlsx_fees_cents IS NOT NULL
          THEN (p.api_fees_cents - p.xlsx_fees_cents)::bigint
        ELSE NULL::bigint
      END AS fees_delta_cents
    FROM normalized_pairs p
    ORDER BY
      CASE
        WHEN p.api_missing_identity OR p.xlsx_missing_identity OR p.api_has_non_order_type5 OR p.xlsx_ambiguous THEN 0
        WHEN p.in_api AND p.in_xlsx AND (
          (p.api_net_cents IS DISTINCT FROM p.xlsx_net_cents)
          OR (p.api_fees_cents IS DISTINCT FROM p.xlsx_fees_cents)
          OR (p.api_gross_cents IS NOT NULL AND p.xlsx_gross_cents IS DISTINCT FROM p.xlsx_gross_cents)
          OR (p.api_refund_cents IS DISTINCT FROM p.xlsx_refund_cents)
          OR (p.api_adjustment_cents IS DISTINCT FROM p.xlsx_adjustment_cents)
        ) THEN 1
        WHEN p.in_api AND NOT p.in_xlsx THEN 2
        WHEN NOT p.in_api AND p.in_xlsx THEN 3
        ELSE 4
      END ASC,
      p.event_at DESC NULLS LAST,
      p.external_order_id ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'externalOrderId', c.external_order_id,
    'orderId', c.order_id,
    'comparisonStatus', c.comparison_status,
    'inApi', c.in_api,
    'inXlsx', c.in_xlsx,
    'apiEventCount', c.api_event_count,
    'xlsxEntryCount', c.xlsx_entry_count,
    'hasApiRevision', c.has_api_revision,
    'maxApiRevision', c.max_api_revision,
    'maxDocRevision', c.max_doc_revision,
    'apiGrossCents', c.api_gross_cents,
    'apiFeesCents', c.api_fees_cents,
    'apiCommissionCents', COALESCE(c.api_commission_signed_cents, 0),
    'apiRefundCents', c.api_refund_cents,
    'apiAdjustmentCents', c.api_adjustment_cents,
    'apiNetCents', COALESCE(c.api_net_cents, 0),
    'xlsxGrossCents', c.xlsx_gross_cents,
    'xlsxFeesCents', c.xlsx_fees_cents,
    'xlsxRefundCents', c.xlsx_refund_cents,
    'xlsxAdjustmentCents', c.xlsx_adjustment_cents,
    'xlsxNetCents', COALESCE(c.xlsx_net_cents, 0),
    'netDeltaCents', c.net_delta_cents,
    'feesDeltaCents', c.fees_delta_cents,
    'missingComponents', to_jsonb(c.missing_components),
    'ambiguityReason', c.ambiguity_reason,
    'eventAt', c.event_at
  )), '[]'::jsonb)
  INTO v_items
  FROM classified c;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'items', v_items,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

-- Trigger em orders não pode bloquear nem gerar deadlock com workers financeiros: usa SKIP LOCKED
CREATE OR REPLACE FUNCTION public.link_99food_bill_entry_on_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.external_provider = '99food' AND NEW.external_order_id IS NOT NULL THEN
    UPDATE public.marketplace_financial_bill_entries b
    SET order_id = NEW.id,
        updated_at = clock_timestamp()
    WHERE b.id IN (
      SELECT sub.id
      FROM public.marketplace_financial_bill_entries sub
      WHERE sub.tenant_id = NEW.tenant_id
        AND sub.store_id = NEW.store_id
        AND sub.provider = '99food'
        AND sub.external_order_id = NEW.external_order_id
        AND sub.order_id IS NULL
      ORDER BY sub.id
      FOR UPDATE SKIP LOCKED
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_99food_bill_entry_on_order() FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 15. Privilégios das RPCs (somente service_role)
-- ============================================================================

REVOKE ALL ON FUNCTION
  public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text),
  public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text),
  public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid),
  public.claim_99food_financial_sync_run(text, integer, uuid),
  public.assert_99food_financial_run_active(uuid, text, text, text, text, text),
  public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb),
  public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer),
  public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer, text),
  public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text),
  public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text),
  public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text),
  public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text),
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text, text),
  public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text),
  public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid),
  public.claim_99food_financial_sync_run(text, integer, uuid),
  public.assert_99food_financial_run_active(uuid, text, text, text, text, text),
  public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb),
  public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer),
  public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer, text),
  public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text),
  public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text),
  public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text),
  public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text),
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)
TO service_role;

COMMIT;
