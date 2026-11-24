-- Migration #43: MVP-10.5 Hardening Integral — 99Food Financial API v3
-- Aditiva sobre #38 (20261122120000_mvp10_5_99food_financial_api.sql):
--   1. Autorização/revogação administrativa privilegiada + auditoria imutável (marketplace_financial_authorizations)
--   2. Contas bancárias de destino + confirmação bancária manual idempotente (marketplace_financial_settlement_confirmations)
--   3. Histórico de revisões de repasses (marketplace_financial_settlement_revisions) e snapshots completos em revisões de bills
--   4. Correção da upsert_99food_financial_bill_entry para atualizar todos os 22 campos financeiros em revisões
--   5. Persistência incremental de contadores no checkpoint e cancelamento imediato na revogação
--   6. Agregação server-side completa e comparativo unificado API Financeira x Planilha XLSX (MVP-10.4)

BEGIN;

-- 1. Evolução aditiva em integration_connections (trilha de autorização/revogação e shop_id do provedor)
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_provider_shop_id text NULL,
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

-- 2. Permitir status 'canceled' na fila marketplace_financial_sync_runs + rastreio de run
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
      AND pg_get_constraintdef(c.oid) LIKE '%dead_letter%'
  LOOP
    EXECUTE format('ALTER TABLE public.marketplace_financial_sync_runs DROP CONSTRAINT %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.marketplace_financial_sync_runs
  ADD CONSTRAINT mkt_fin_sync_runs_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter', 'canceled'));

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

-- 3. Função genérica de imutabilidade append-only para auditorias desta fase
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

-- 4. Auditoria imutável de autorizações e revogações financeiras (Control Plane -> Conexão)
CREATE TABLE IF NOT EXISTS public.marketplace_financial_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL DEFAULT '99food' CHECK (provider IN ('99food')),
  action text NOT NULL CHECK (action IN ('authorized', 'revoked', 'contract_updated')),
  contract_version text NOT NULL CHECK (char_length(btrim(contract_version)) > 0 AND char_length(btrim(contract_version)) <= 40),
  external_evidence_ref text NOT NULL CHECK (char_length(btrim(external_evidence_ref)) >= 3 AND char_length(btrim(external_evidence_ref)) <= 200),
  reason text NOT NULL CHECK (char_length(btrim(reason)) >= 5 AND char_length(btrim(reason)) <= 500),
  actor_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  actor_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  correlation_id text NULL,
  previous_state jsonb NULL,
  new_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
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

-- 5. Histórico de revisões de settlements (repasses da 99Food)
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

-- 6. Contas bancárias de destino configuráveis por loja/tenant e confirmação bancária manual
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

-- 7. RLS e Grants estritos nas novas tabelas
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

-- Políticas explícitas somente leitura para usuários autenticados do próprio tenant (compatível com padrão do repositório)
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
-- 8. RPCs Administrativas (Control Plane): Autorização e Revogação Imediata
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_authorize_99food_financial_connection(
  p_connection_id uuid,
  p_contract_version text,
  p_external_evidence_ref text,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_auth_user_id uuid,
  p_correlation_id text DEFAULT NULL,
  p_provider_shop_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_user public.platform_users%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_contract text := NULLIF(btrim(p_contract_version), '');
  v_evidence text := NULLIF(btrim(p_external_evidence_ref), '');
  v_reason text := NULLIF(btrim(p_reason), '');
  v_shop_id text := NULLIF(btrim(p_provider_shop_id), '');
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
    AND status = 'active';

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_authorization_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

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

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_conn.financial_contract_version,
    'financialProviderShopId', v_conn.financial_provider_shop_id,
    'authorizedAt', v_conn.financial_api_authorized_at,
    'revokedAt', v_conn.financial_api_revoked_at
  );

  UPDATE public.integration_connections
  SET financial_api_authorized = true,
      financial_contract_version = v_contract,
      financial_provider_shop_id = COALESCE(v_shop_id, financial_provider_shop_id),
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
    'authorizedAt', v_now,
    'externalEvidenceRef', v_evidence
  );

  INSERT INTO public.marketplace_financial_authorizations (
    tenant_id, store_id, connection_id, provider, action, contract_version,
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'authorized', v_contract,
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
  v_now timestamptz := clock_timestamp();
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
    AND status = 'active';

  IF NOT FOUND OR v_platform_user.role NOT IN ('platform_owner', 'saas_admin', 'finance') THEN
    RAISE EXCEPTION 'platform_financial_revocation_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_before := jsonb_build_object(
    'financialApiAuthorized', v_conn.financial_api_authorized,
    'financialApiEnabled', v_conn.financial_api_enabled,
    'financialContractVersion', v_conn.financial_contract_version,
    'authorizedAt', v_conn.financial_api_authorized_at
  );

  -- Revogação imediata da autorização financeira sem alterar status operacional de pedidos
  UPDATE public.integration_connections
  SET financial_api_authorized = false,
      financial_api_revoked_at = v_now,
      financial_api_revoked_by_platform_user_id = v_platform_user.id,
      financial_api_revocation_reason = v_reason,
      updated_at = v_now
  WHERE id = v_conn.id;

  -- Cancela imediatamente quaisquer execuções pendentes, em retry ou em andamento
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
    external_evidence_ref, reason, actor_platform_user_id, actor_auth_user_id,
    correlation_id, previous_state, new_state, created_at
  ) VALUES (
    v_conn.tenant_id, v_conn.store_id, v_conn.id, '99food', 'revoked',
    COALESCE(NULLIF(btrim(v_conn.financial_contract_version), ''), 'v3'),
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
-- 9. Hardening das RPCs do Worker e Upsert Financeiro (#38 corrigido em #43)
-- ============================================================================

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
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_new_token text;
BEGIN
  SELECT r.* INTO v_run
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
      r.status = 'pending'
      OR (r.status = 'failed' AND r.attempt_count < r.max_attempts AND COALESCE(r.next_retry_at, v_now) <= v_now)
      OR (r.status = 'processing' AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at < v_now AND r.attempt_count < r.max_attempts)
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.marketplace_financial_sync_runs other
      WHERE other.connection_id = r.connection_id
        AND other.id <> r.id
        AND other.status = 'processing'
        AND other.lease_expires_at IS NOT NULL
        AND other.lease_expires_at >= v_now
    )
  ORDER BY
    CASE r.trigger_source WHEN 'manual' THEN 0 WHEN 'order_activity' THEN 1 ELSE 2 END ASC,
    r.created_at ASC
  FOR UPDATE OF r SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false);
  END IF;

  v_new_token := gen_random_uuid()::text;

  UPDATE public.marketplace_financial_sync_runs
  SET status = 'processing',
      attempt_count = attempt_count + 1,
      worker_id = left(COALESCE(NULLIF(btrim(p_worker_id), ''), 'worker'), 80),
      lease_token = v_new_token,
      lease_expires_at = v_now + make_interval(secs => v_lease_secs),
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
      'billEntriesReceived', v_run.bill_entries_received,
      'billEntriesUpserted', v_run.bill_entries_upserted,
      'settlementsReceived', v_run.settlements_received,
      'settlementsUpserted', v_run.settlements_upserted
    )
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
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_lease_secs integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
  v_delta_bill_recv integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaBillReceived')::integer, 0));
  v_delta_bill_ups integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaBillUpserted')::integer, 0));
  v_delta_set_recv integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaSettlementsReceived')::integer, 0));
  v_delta_set_ups integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaSettlementsUpserted')::integer, 0));
  v_delta_late integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaLateOrders')::integer, 0));
  v_delta_disc integer := GREATEST(0, COALESCE((p_checkpoint_state->>'deltaDiscrepancies')::integer, 0));
BEGIN
  SELECT * INTO v_row FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.lease_expires_at IS NULL OR v_row.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_row.connection_id;
  IF NOT FOUND OR v_conn.financial_api_authorized IS DISTINCT FROM true OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.marketplace_financial_sync_runs
  SET current_window_index = GREATEST(0, p_window_index),
      current_endpoint = p_endpoint,
      current_page_no = GREATEST(1, p_page_no),
      checkpoint_state = COALESCE(p_checkpoint_state, checkpoint_state),
      bill_entries_received = bill_entries_received + v_delta_bill_recv,
      bill_entries_upserted = bill_entries_upserted + v_delta_bill_ups,
      settlements_received = settlements_received + v_delta_set_recv,
      settlements_upserted = settlements_upserted + v_delta_set_ups,
      late_orders_associated = late_orders_associated + v_delta_late,
      discrepancies_detected = discrepancies_detected + v_delta_disc,
      lease_expires_at = v_now + make_interval(secs => v_lease_secs),
      updated_at = v_now
  WHERE id = p_run_id;

  RETURN jsonb_build_object('ok', true);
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
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_conn public.integration_connections%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v_row FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.lease_expires_at IS NULL OR v_row.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_conn FROM public.integration_connections WHERE id = v_row.connection_id;
  IF NOT FOUND OR v_conn.financial_api_authorized IS DISTINCT FROM true OR v_conn.enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.marketplace_financial_sync_runs
  SET status = 'completed',
      lease_token = NULL,
      lease_expires_at = NULL,
      current_endpoint = 'done',
      bill_entries_received = bill_entries_received + COALESCE(p_bill_received, 0),
      bill_entries_upserted = bill_entries_upserted + COALESCE(p_bill_upserted, 0),
      settlements_received = settlements_received + COALESCE(p_settlements_received, 0),
      settlements_upserted = settlements_upserted + COALESCE(p_settlements_upserted, 0),
      discrepancies_detected = discrepancies_detected + COALESCE(p_discrepancies, 0),
      late_orders_associated = late_orders_associated + COALESCE(p_late_orders, 0),
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = p_run_id
  RETURNING * INTO v_row;

  UPDATE public.integration_connections
  SET financial_last_sync_at = v_now,
      financial_last_success_at = v_now,
      financial_last_error = NULL,
      financial_last_error_at = NULL,
      updated_at = v_now
  WHERE id = v_row.connection_id;

  RETURN jsonb_build_object('ok', true, 'runId', v_row.id, 'status', 'completed');
END;
$$;

-- Corrige atualização completa (todos os 22 campos financeiros + snapshots estruturados)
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
  v_now timestamptz := clock_timestamp();
  v_prev_snap jsonb;
  v_next_snap jsonb;
BEGIN
  IF p_run_id IS NULL OR p_lease_token IS NULL THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_run FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_run.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.tenant_id <> p_tenant_id OR v_run.store_id <> p_store_id OR v_run.connection_id <> p_connection_id THEN
    RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn FROM public.integration_connections WHERE id = p_connection_id FOR SHARE;
  IF NOT FOUND OR v_conn.financial_api_authorized IS DISTINCT FROM true OR v_conn.enabled IS DISTINCT FROM true OR v_conn.status <> 'connected' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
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

    -- Atualiza integralmente TODOS os 22 campos + metadados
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

-- Histórico de revisões em settlements + detecção de divergência pós-confirmação bancária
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
  v_now timestamptz := clock_timestamp();
  v_prev_snap jsonb;
  v_next_snap jsonb;
BEGIN
  IF p_run_id IS NULL OR p_lease_token IS NULL THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_run FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_run.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.tenant_id <> p_tenant_id OR v_run.store_id <> p_store_id OR v_run.connection_id <> p_connection_id THEN
    RAISE EXCEPTION 'sync_run_scope_mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn FROM public.integration_connections WHERE id = p_connection_id FOR SHARE;
  IF NOT FOUND OR v_conn.financial_api_authorized IS DISTINCT FROM true OR v_conn.enabled IS DISTINCT FROM true OR v_conn.status <> 'connected' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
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

    -- Se já houve confirmação bancária manual, sinaliza divergência pós-confirmação SEM apagar nem sobrescrever o recibo confirmado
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
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_set record;
  v_count integer;
  v_sum bigint;
  v_diff bigint;
  v_disc_count integer := 0;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_run_id IS NULL OR p_lease_token IS NULL THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_run FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_run.status = 'canceled' THEN
    RAISE EXCEPTION 'financial_authorization_revoked' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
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
        updated_at = v_now
    WHERE id = v_set.id;
  END LOOP;

  RETURN jsonb_build_object('discrepanciesDetected', v_disc_count);
END;
$$;

-- ============================================================================
-- 10. RPC: Confirmação Bancária Manual Canônica de Settlement 99Food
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
  v_now timestamptz := clock_timestamp();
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

  -- 1. Idempotência pré-lock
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

  -- 2. Lock no repasse e validação de conta bancária explícita do mesmo tenant/loja
  SELECT * INTO v_settlement
  FROM public.marketplace_financial_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_account
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_bank_account_id AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_account_not_found_or_inactive' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.currency <> 'BRL' THEN
    RAISE EXCEPTION 'invalid_settlement_currency' USING ERRCODE = '22023';
  END IF;

  -- 3. Revalidação pós-lock da idempotência ou confirmação prévia duplicada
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
-- 11. Agregação Server-Side Completa (sem truncamento por página 50 ou limite 100)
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
-- 12. Comparativo Consolidado API Financeira (MVP-10.5) x Planilha XLSX (MVP-10.4)
--     Sem deduplicação automática silenciosa de ambiguidades.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_99food_api_vs_xlsx_comparison(
  p_tenant_id uuid,
  p_store_id uuid,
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
BEGIN
  SELECT count(*)::integer INTO v_xlsx_statements_count
  FROM public.marketplace_settlement_statements st
  WHERE st.tenant_id = p_tenant_id
    AND st.store_id = p_store_id
    AND st.provider = '99food'
    AND st.source = 'official_statement_import'
    AND st.status <> 'superseded'
    AND (p_start_date IS NULL OR st.period_end IS NULL OR st.period_end >= p_start_date)
    AND (p_end_date IS NULL OR st.period_start IS NULL OR st.period_start <= p_end_date);

  IF v_xlsx_statements_count = 0 THEN
    v_incomplete_xlsx := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.marketplace_settlement_statements st
      WHERE st.tenant_id = p_tenant_id
        AND st.store_id = p_store_id
        AND st.provider = '99food'
        AND st.source = 'official_statement_import'
        AND st.status <> 'superseded'
        AND (
          (p_start_date IS NOT NULL AND st.period_start IS NOT NULL AND st.period_start > p_start_date)
          OR (p_end_date IS NOT NULL AND st.period_end IS NOT NULL AND st.period_end < p_end_date)
        )
    ) INTO v_incomplete_xlsx;
  END IF;

  WITH api_orders AS (
    SELECT
      b.external_order_id,
      max(b.order_id::text)::uuid AS order_id,
      count(*)::integer AS api_event_count,
      max(b.revision)::integer AS max_api_revision,
      bool_or(b.revision > 1) AS has_api_revision,
      min(b.business_at) AS business_at,
      COALESCE(sum(b.order_amount_cents), 0)::bigint AS api_gross_cents,
      COALESCE(sum(b.commission_amount_cents), 0)::bigint AS api_commission_cents,
      COALESCE(sum(b.settlement_amount_cents), 0)::bigint AS api_net_cents
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
      AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
    GROUP BY b.external_order_id
  ),
  xlsx_orders AS (
    SELECT
      e.external_order_id,
      max(e.order_id::text)::uuid AS order_id,
      count(*)::integer AS xlsx_entry_count,
      max(e.document_revision)::integer AS max_doc_revision,
      min(e.competence_at) AS competence_at,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type = 'gross_sale'), 0)::bigint AS xlsx_gross_cents,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type IN ('commission', 'service_fee', 'logistics_cost', 'payment_processing_fee')), 0)::bigint AS xlsx_fees_cents,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type IN ('confirmed_payout', 'demonstrated_payout')), 0)::bigint AS xlsx_net_cents
    FROM public.marketplace_effective_settlement_entries e
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.provider = '99food'
      AND (p_start_ts IS NULL OR e.competence_at IS NULL OR e.competence_at >= p_start_ts)
      AND (p_end_ts IS NULL OR e.competence_at IS NULL OR e.competence_at <= p_end_ts)
    GROUP BY e.external_order_id
  ),
  combined AS (
    SELECT
      COALESCE(a.external_order_id, x.external_order_id) AS external_order_id,
      COALESCE(a.order_id, x.order_id) AS order_id,
      a.external_order_id IS NOT NULL AS in_api,
      x.external_order_id IS NOT NULL AS in_xlsx,
      COALESCE(a.api_event_count, 0) AS api_event_count,
      COALESCE(x.xlsx_entry_count, 0) AS xlsx_entry_count,
      COALESCE(a.has_api_revision, false) AS has_api_revision,
      COALESCE(a.max_api_revision, 0) AS max_api_revision,
      COALESCE(x.max_doc_revision, 0) AS max_doc_revision,
      COALESCE(a.api_gross_cents, 0) AS api_gross_cents,
      COALESCE(a.api_commission_cents, 0) AS api_commission_cents,
      COALESCE(a.api_net_cents, 0) AS api_net_cents,
      COALESCE(x.xlsx_gross_cents, 0) AS xlsx_gross_cents,
      COALESCE(x.xlsx_fees_cents, 0) AS xlsx_fees_cents,
      COALESCE(x.xlsx_net_cents, 0) AS xlsx_net_cents,
      (COALESCE(a.api_net_cents, 0) - COALESCE(x.xlsx_net_cents, 0)) AS net_delta_cents,
      COALESCE(a.business_at, x.competence_at) AS event_at,
      CASE
        WHEN a.external_order_id IS NOT NULL AND x.external_order_id IS NULL THEN 'api_only'
        WHEN a.external_order_id IS NULL AND x.external_order_id IS NOT NULL THEN 'xlsx_only'
        WHEN COALESCE(a.api_net_cents, 0) <> COALESCE(x.xlsx_net_cents, 0)
          OR COALESCE(a.api_gross_cents, 0) <> COALESCE(x.xlsx_gross_cents, 0) THEN 'monetary_divergence'
        ELSE 'matched'
      END AS comparison_status
    FROM api_orders a
    FULL OUTER JOIN xlsx_orders x ON x.external_order_id = a.external_order_id
  )
  SELECT jsonb_build_object(
    'totalCount', (SELECT count(*)::integer FROM combined),
    'matchedCount', (SELECT count(*)::integer FROM combined WHERE comparison_status = 'matched'),
    'monetaryDivergenceCount', (SELECT count(*)::integer FROM combined WHERE comparison_status = 'monetary_divergence'),
    'apiOnlyCount', (SELECT count(*)::integer FROM combined WHERE comparison_status = 'api_only'),
    'xlsxOnlyCount', (SELECT count(*)::integer FROM combined WHERE comparison_status = 'xlsx_only'),
    'unlinkedOrderCount', (SELECT count(*)::integer FROM combined WHERE order_id IS NULL),
    'revisedApiOrdersCount', (SELECT count(*)::integer FROM combined WHERE has_api_revision),
    'totalApiNetCents', (SELECT COALESCE(sum(api_net_cents), 0)::bigint FROM combined),
    'totalXlsxNetCents', (SELECT COALESCE(sum(xlsx_net_cents), 0)::bigint FROM combined),
    'totalDeltaCents', (SELECT COALESCE(sum(net_delta_cents), 0)::bigint FROM combined),
    'xlsxStatementsCount', v_xlsx_statements_count,
    'incompleteXlsxPeriod', v_incomplete_xlsx
  ) INTO v_summary;

  WITH api_orders AS (
    SELECT
      b.external_order_id,
      max(b.order_id::text)::uuid AS order_id,
      count(*)::integer AS api_event_count,
      max(b.revision)::integer AS max_api_revision,
      bool_or(b.revision > 1) AS has_api_revision,
      min(b.business_at) AS business_at,
      COALESCE(sum(b.order_amount_cents), 0)::bigint AS api_gross_cents,
      COALESCE(sum(b.commission_amount_cents), 0)::bigint AS api_commission_cents,
      COALESCE(sum(b.settlement_amount_cents), 0)::bigint AS api_net_cents
    FROM public.marketplace_financial_bill_entries b
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
      AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
    GROUP BY b.external_order_id
  ),
  xlsx_orders AS (
    SELECT
      e.external_order_id,
      max(e.order_id::text)::uuid AS order_id,
      count(*)::integer AS xlsx_entry_count,
      max(e.document_revision)::integer AS max_doc_revision,
      min(e.competence_at) AS competence_at,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type = 'gross_sale'), 0)::bigint AS xlsx_gross_cents,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type IN ('commission', 'service_fee', 'logistics_cost', 'payment_processing_fee')), 0)::bigint AS xlsx_fees_cents,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.component_type IN ('confirmed_payout', 'demonstrated_payout')), 0)::bigint AS xlsx_net_cents
    FROM public.marketplace_effective_settlement_entries e
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.provider = '99food'
      AND (p_start_ts IS NULL OR e.competence_at IS NULL OR e.competence_at >= p_start_ts)
      AND (p_end_ts IS NULL OR e.competence_at IS NULL OR e.competence_at <= p_end_ts)
    GROUP BY e.external_order_id
  ),
  combined AS (
    SELECT
      COALESCE(a.external_order_id, x.external_order_id) AS external_order_id,
      COALESCE(a.order_id, x.order_id) AS order_id,
      a.external_order_id IS NOT NULL AS in_api,
      x.external_order_id IS NOT NULL AS in_xlsx,
      COALESCE(a.api_event_count, 0) AS api_event_count,
      COALESCE(x.xlsx_entry_count, 0) AS xlsx_entry_count,
      COALESCE(a.has_api_revision, false) AS has_api_revision,
      COALESCE(a.max_api_revision, 0) AS max_api_revision,
      COALESCE(x.max_doc_revision, 0) AS max_doc_revision,
      COALESCE(a.api_gross_cents, 0) AS api_gross_cents,
      COALESCE(a.api_commission_cents, 0) AS api_commission_cents,
      COALESCE(a.api_net_cents, 0) AS api_net_cents,
      COALESCE(x.xlsx_gross_cents, 0) AS xlsx_gross_cents,
      COALESCE(x.xlsx_fees_cents, 0) AS xlsx_fees_cents,
      COALESCE(x.xlsx_net_cents, 0) AS xlsx_net_cents,
      (COALESCE(a.api_net_cents, 0) - COALESCE(x.xlsx_net_cents, 0)) AS net_delta_cents,
      COALESCE(a.business_at, x.competence_at) AS event_at,
      CASE
        WHEN a.external_order_id IS NOT NULL AND x.external_order_id IS NULL THEN 'api_only'
        WHEN a.external_order_id IS NULL AND x.external_order_id IS NOT NULL THEN 'xlsx_only'
        WHEN COALESCE(a.api_net_cents, 0) <> COALESCE(x.xlsx_net_cents, 0)
          OR COALESCE(a.api_gross_cents, 0) <> COALESCE(x.xlsx_gross_cents, 0) THEN 'monetary_divergence'
        ELSE 'matched'
      END AS comparison_status
    FROM api_orders a
    FULL OUTER JOIN xlsx_orders x ON x.external_order_id = a.external_order_id
    ORDER BY
      CASE
        WHEN a.external_order_id IS NOT NULL AND x.external_order_id IS NOT NULL
         AND (COALESCE(a.api_net_cents, 0) <> COALESCE(x.xlsx_net_cents, 0) OR COALESCE(a.api_gross_cents, 0) <> COALESCE(x.xlsx_gross_cents, 0)) THEN 0
        WHEN a.external_order_id IS NOT NULL AND x.external_order_id IS NULL THEN 1
        WHEN a.external_order_id IS NULL AND x.external_order_id IS NOT NULL THEN 2
        ELSE 3
      END ASC,
      COALESCE(a.business_at, x.competence_at) DESC NULLS LAST,
      COALESCE(a.external_order_id, x.external_order_id) ASC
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
    'apiCommissionCents', c.api_commission_cents,
    'apiNetCents', c.api_net_cents,
    'xlsxGrossCents', c.xlsx_gross_cents,
    'xlsxFeesCents', c.xlsx_fees_cents,
    'xlsxNetCents', c.xlsx_net_cents,
    'netDeltaCents', c.net_delta_cents,
    'eventAt', c.event_at
  )), '[]'::jsonb)
  INTO v_items
  FROM combined c;

  RETURN jsonb_build_object(
    'summary', v_summary,
    'items', v_items,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

-- ============================================================================
-- 13. Privilégios das novas RPCs (somente service_role)
-- ============================================================================

REVOKE ALL ON FUNCTION
  public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text),
  public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text),
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.admin_authorize_99food_financial_connection(uuid, text, text, text, uuid, uuid, text, text),
  public.admin_revoke_99food_financial_connection(uuid, text, uuid, uuid, text),
  public.confirm_99food_settlement_bank_receipt(uuid, uuid, uuid, uuid, bigint, date, text, text, uuid, uuid, text),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean),
  public.get_99food_api_vs_xlsx_comparison(uuid, uuid, timestamptz, timestamptz, date, date, integer, integer)
TO service_role;

COMMIT;
