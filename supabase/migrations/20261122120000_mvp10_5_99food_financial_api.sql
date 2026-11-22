-- ============================================================================
-- Migration 20261122120000: MVP-10.5 Financial API Automática da 99Food
-- Regras:
--   1. Autorização financeira e diagnósticos isolados por conexão (sem misturar
--      com token operacional OAuth da loja).
--   2. Persistência lossless para Bill Data (`marketplace_financial_bill_entries`
--      + revisões imutáveis) e Settlements Data (`marketplace_financial_settlements`
--      + `marketplace_financial_settlement_day_payments`).
--   3. Separação contábil estrita: Financial API nunca preenche
--      `orders.confirmed_payout_cents`, `orders.settled_at`, saldo ou DRE;
--      `bank_confirmed` permanece `false` por constraint.
--   4. Fila durável `marketplace_financial_sync_runs` com coalescing, lease,
--      fencing token, checkpoints por janela/página e dead-letter.
--   5. Associação tardia de pedidos exclusivamente por
--      `(tenant_id, store_id, provider, external_order_id)`.
--   6. RLS estrita + privilégios revogados para PUBLIC/anon/authenticated.
-- ============================================================================

BEGIN;

-- 1. Evolução aditiva em `public.integration_connections` para autorização financeira distinta
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS financial_api_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS financial_api_authorized boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS financial_contract_version text NULL,
  ADD COLUMN IF NOT EXISTS financial_last_sync_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS financial_last_success_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS financial_last_error text NULL,
  ADD COLUMN IF NOT EXISTS financial_last_error_at timestamptz NULL;

-- 2. Eventos financeiros oficiais (Bill Data - getShopBillDetail)
CREATE TABLE IF NOT EXISTS public.marketplace_financial_bill_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL DEFAULT '99food' CHECK (provider IN ('99food')),
  external_store_id text NOT NULL CHECK (char_length(btrim(external_store_id)) > 0),
  order_id uuid NULL,
  external_order_id text NOT NULL CHECK (char_length(btrim(external_order_id)) > 0),
  order_type integer NOT NULL CHECK (order_type IN (1, 2, 3, 4, 5, 8, 9)),
  order_index text NULL,
  delivery_type integer NULL,
  business_ts text NOT NULL CHECK (char_length(btrim(business_ts)) > 0),
  business_at timestamptz NULL,
  day_payment_id text NOT NULL CHECK (char_length(btrim(day_payment_id)) > 0),
  expect_settle_date date NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (char_length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
  order_amount_cents bigint NOT NULL,
  settlement_amount_cents bigint NOT NULL,
  commission_amount_cents bigint NOT NULL,
  meal_original_amount_cents bigint NULL,
  shop_delivery_amount_cents bigint NULL,
  shop_pre_tips_cents bigint NULL,
  free_delivery_outcome_cents bigint NULL,
  free_delivery_subsidy_cents bigint NULL,
  commission_base_amount_cents bigint NULL,
  commission_subsidy_amount_cents bigint NULL,
  b2p_delivery_amount_cents bigint NULL,
  pay_commission_amount_cents bigint NULL,
  min_value_difference_amount_cents bigint NULL,
  shop_activity_outcome_cents bigint NOT NULL DEFAULT 0,
  shop_activity_subsidy_cents bigint NOT NULL DEFAULT 0,
  meal_loss_deduct_amount_cents bigint NULL,
  vat_amount_cents bigint NULL,
  merchant_appeal_amount_cents bigint NULL,
  monthly_service_price_cents bigint NULL,
  gmv_cents bigint NULL,
  monthly_service_base_price_cents bigint NULL,
  source text NOT NULL DEFAULT 'official_financial_api' CHECK (source IN ('official_financial_api')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  payload_sha256 text NOT NULL CHECK (char_length(payload_sha256) = 64),
  raw_payload_sanitized jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, order_id)
    REFERENCES public.orders(tenant_id, store_id, external_provider, id) ON DELETE SET NULL (order_id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, provider, connection_id, external_order_id, order_type, business_ts)
);

CREATE INDEX IF NOT EXISTS mkt_fin_bill_day_payment_idx
  ON public.marketplace_financial_bill_entries (tenant_id, store_id, connection_id, day_payment_id);

CREATE INDEX IF NOT EXISTS mkt_fin_bill_ext_order_idx
  ON public.marketplace_financial_bill_entries (tenant_id, store_id, provider, external_order_id);

CREATE INDEX IF NOT EXISTS mkt_fin_bill_business_at_idx
  ON public.marketplace_financial_bill_entries (tenant_id, store_id, connection_id, business_at DESC NULLS LAST);

CREATE OR REPLACE TRIGGER trigger_mkt_fin_bill_entries_updated_at
  BEFORE UPDATE ON public.marketplace_financial_bill_entries
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3. Histórico imutável de revisões de Bill Data
CREATE TABLE IF NOT EXISTS public.marketplace_financial_bill_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  bill_entry_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  previous_settlement_amount_cents bigint NULL,
  new_settlement_amount_cents bigint NOT NULL,
  previous_payload_sha256 text NULL,
  new_payload_sha256 text NOT NULL CHECK (char_length(new_payload_sha256) = 64),
  raw_payload_sanitized jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, bill_entry_id)
    REFERENCES public.marketplace_financial_bill_entries(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (bill_entry_id, revision)
);

-- 4. Repasses processados pela 99Food (Settlements Data - getShopBillWeek)
--    bank_confirmed permanece sempre false (API não comprova depósito bancário).
CREATE TABLE IF NOT EXISTS public.marketplace_financial_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL DEFAULT '99food' CHECK (provider IN ('99food')),
  external_store_id text NOT NULL CHECK (char_length(btrim(external_store_id)) > 0),
  week_payment_id text NOT NULL CHECK (char_length(btrim(week_payment_id)) > 0),
  shop_id text NOT NULL CHECK (char_length(btrim(shop_id)) > 0),
  withdraw_amount_cents bigint NOT NULL,
  withdraw_date date NOT NULL,
  settle_start_date date NOT NULL,
  settle_end_date date NOT NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (char_length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
  liability_party text NOT NULL,
  payee_cnpj text NULL,
  payer_cnpj text NULL,
  cnpj_withdraw_amount_cents bigint NULL,
  cerc_amount_cents bigint NULL,
  linked_bill_entry_count integer NOT NULL DEFAULT 0 CHECK (linked_bill_entry_count >= 0),
  linked_settlement_amount_cents bigint NOT NULL DEFAULT 0,
  composition_difference_cents bigint NOT NULL DEFAULT 0,
  has_composition_discrepancy boolean NOT NULL DEFAULT false,
  provider_status text NOT NULL DEFAULT 'processed_unconfirmed'
    CHECK (provider_status IN ('processed_unconfirmed', 'reconciliation_discrepancy')),
  discrepancy_details jsonb NULL,
  bank_confirmed boolean NOT NULL DEFAULT false CHECK (bank_confirmed = false),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  payload_sha256 text NOT NULL CHECK (char_length(payload_sha256) = 64),
  raw_payload_sanitized jsonb NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, provider, connection_id, week_payment_id)
);

CREATE INDEX IF NOT EXISTS mkt_fin_settlements_withdraw_idx
  ON public.marketplace_financial_settlements (tenant_id, store_id, connection_id, withdraw_date DESC);

CREATE OR REPLACE TRIGGER trigger_mkt_fin_settlements_updated_at
  BEFORE UPDATE ON public.marketplace_financial_settlements
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. Correlação estruturada weekPaymentId <-> dayPaymentId
CREATE TABLE IF NOT EXISTS public.marketplace_financial_settlement_day_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  settlement_id uuid NOT NULL,
  day_payment_id text NOT NULL CHECK (char_length(btrim(day_payment_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, settlement_id)
    REFERENCES public.marketplace_financial_settlements(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (settlement_id, day_payment_id)
);

CREATE INDEX IF NOT EXISTS mkt_fin_settlement_day_idx
  ON public.marketplace_financial_settlement_day_payments (tenant_id, store_id, day_payment_id);

-- 6. Fila durável de sincronizações financeiras (coalescing, lease, fencing, checkpoint e dead-letter)
CREATE TABLE IF NOT EXISTS public.marketplace_financial_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL DEFAULT '99food' CHECK (provider IN ('99food')),
  external_store_id text NOT NULL,
  trigger_source text NOT NULL CHECK (trigger_source IN ('manual', 'order_activity', 'scheduled')),
  coalescing_key text NOT NULL CHECK (char_length(btrim(coalescing_key)) > 0),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  next_retry_at timestamptz NULL,
  lease_token text NULL,
  lease_expires_at timestamptz NULL,
  worker_id text NULL,
  current_window_index integer NOT NULL DEFAULT 0 CHECK (current_window_index >= 0),
  current_endpoint text NOT NULL DEFAULT 'bill_detail'
    CHECK (current_endpoint IN ('bill_detail', 'settlements', 'refresh_composition', 'done')),
  current_page_no integer NOT NULL DEFAULT 1 CHECK (current_page_no >= 1),
  checkpoint_state jsonb NULL,
  bill_entries_received integer NOT NULL DEFAULT 0,
  bill_entries_upserted integer NOT NULL DEFAULT 0,
  settlements_received integer NOT NULL DEFAULT 0,
  settlements_upserted integer NOT NULL DEFAULT 0,
  discrepancies_detected integer NOT NULL DEFAULT 0,
  late_orders_associated integer NOT NULL DEFAULT 0,
  last_error_code text NULL,
  last_error_message text NULL,
  requested_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at timestamptz NULL,
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS mkt_fin_sync_active_coalesce_uidx
  ON public.marketplace_financial_sync_runs (tenant_id, store_id, connection_id, coalescing_key)
  WHERE status IN ('pending', 'processing');

CREATE UNIQUE INDEX IF NOT EXISTS mkt_fin_sync_single_processing_uidx
  ON public.marketplace_financial_sync_runs (tenant_id, store_id, connection_id)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS mkt_fin_sync_due_idx
  ON public.marketplace_financial_sync_runs (status, next_retry_at, created_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE OR REPLACE TRIGGER trigger_mkt_fin_sync_runs_updated_at
  BEFORE UPDATE ON public.marketplace_financial_sync_runs
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 7. RLS estrita + bloqueio total para PUBLIC/anon/authenticated
ALTER TABLE public.marketplace_financial_bill_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_bill_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_settlement_day_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_sync_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.marketplace_financial_bill_entries,
  public.marketplace_financial_bill_revisions,
  public.marketplace_financial_settlements,
  public.marketplace_financial_settlement_day_payments,
  public.marketplace_financial_sync_runs
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.marketplace_financial_bill_entries,
  public.marketplace_financial_bill_revisions,
  public.marketplace_financial_settlements,
  public.marketplace_financial_settlement_day_payments,
  public.marketplace_financial_sync_runs
TO service_role;

DROP POLICY IF EXISTS mkt_fin_bill_entries_tenant_select ON public.marketplace_financial_bill_entries;
CREATE POLICY mkt_fin_bill_entries_tenant_select
  ON public.marketplace_financial_bill_entries
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS mkt_fin_bill_revisions_tenant_select ON public.marketplace_financial_bill_revisions;
CREATE POLICY mkt_fin_bill_revisions_tenant_select
  ON public.marketplace_financial_bill_revisions
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS mkt_fin_settlements_tenant_select ON public.marketplace_financial_settlements;
CREATE POLICY mkt_fin_settlements_tenant_select
  ON public.marketplace_financial_settlements
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS mkt_fin_settlement_days_tenant_select ON public.marketplace_financial_settlement_day_payments;
CREATE POLICY mkt_fin_settlement_days_tenant_select
  ON public.marketplace_financial_settlement_day_payments
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS mkt_fin_sync_runs_tenant_select ON public.marketplace_financial_sync_runs;
CREATE POLICY mkt_fin_sync_runs_tenant_select
  ON public.marketplace_financial_sync_runs
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

-- 8. RPCs SECURITY DEFINER restritas a service_role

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
  v_now timestamptz := now();
BEGIN
  SELECT *
    INTO v_conn
  FROM public.integration_connections
  WHERE id = p_connection_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = '99food';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'integration_connection_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_conn.status <> 'connected' OR NOT v_conn.enabled THEN
    RAISE EXCEPTION 'authorization_not_ready' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_conn.financial_api_enabled OR NOT v_conn.financial_api_authorized THEN
    RAISE EXCEPTION 'financial_authorization_required' USING ERRCODE = 'P0001';
  END IF;

  IF v_conn.external_store_id IS NULL OR char_length(btrim(v_conn.external_store_id)) = 0 THEN
    RAISE EXCEPTION 'app_shop_id_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.marketplace_financial_sync_runs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
    AND coalescing_key = p_coalescing_key
    AND status IN ('pending', 'processing')
  LIMIT 1;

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
    status, requested_by_user_id, created_at, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_connection_id, '99food', v_conn.external_store_id,
    p_trigger_source, p_coalescing_key, p_start_date, p_end_date,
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
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 600));
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_new_token text;
BEGIN
  -- Move leases expirados que esgotaram max_attempts para dead_letter
  UPDATE public.marketplace_financial_sync_runs
  SET status = 'dead_letter',
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
      last_error_message = COALESCE(last_error_message, 'Execução interrompida após atingir o limite máximo de tentativas.'),
      updated_at = v_now
  WHERE status = 'processing'
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at < v_now
    AND attempt_count >= max_attempts;

  SELECT r.*
    INTO v_row
  FROM public.marketplace_financial_sync_runs r
  JOIN public.integration_connections c
    ON c.id = r.connection_id
   AND c.tenant_id = r.tenant_id
   AND c.store_id = r.store_id
  WHERE c.status = 'connected'
    AND c.enabled = true
    AND c.financial_api_enabled = true
    AND c.financial_api_authorized = true
    AND (p_run_id IS NULL OR r.id = p_run_id)
    AND (
      (r.status = 'pending' AND (r.next_retry_at IS NULL OR r.next_retry_at <= v_now))
      OR (
        r.status = 'processing'
        AND r.lease_expires_at IS NOT NULL
        AND r.lease_expires_at < v_now
        AND r.attempt_count < r.max_attempts
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.marketplace_financial_sync_runs active
      WHERE active.tenant_id = r.tenant_id
        AND active.store_id = r.store_id
        AND active.connection_id = r.connection_id
        AND active.status = 'processing'
        AND active.id <> r.id
        AND (active.lease_expires_at IS NULL OR active.lease_expires_at >= v_now)
    )
  ORDER BY r.created_at ASC
  LIMIT 1
  FOR UPDATE OF r SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false);
  END IF;

  v_new_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  UPDATE public.marketplace_financial_sync_runs
  SET status = 'processing',
      attempt_count = v_row.attempt_count + 1,
      lease_token = v_new_token,
      lease_expires_at = v_now + v_lease,
      worker_id = p_worker_id,
      started_at = COALESCE(v_row.started_at, v_now),
      next_retry_at = NULL,
      updated_at = v_now
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'run', jsonb_build_object(
      'id', v_row.id,
      'tenantId', v_row.tenant_id,
      'storeId', v_row.store_id,
      'connectionId', v_row.connection_id,
      'externalStoreId', v_row.external_store_id,
      'triggerSource', v_row.trigger_source,
      'startDate', v_row.start_date,
      'endDate', v_row.end_date,
      'attemptCount', v_row.attempt_count + 1,
      'maxAttempts', v_row.max_attempts,
      'leaseToken', v_new_token,
      'currentWindowIndex', v_row.current_window_index,
      'currentEndpoint', v_row.current_endpoint,
      'currentPageNo', v_row.current_page_no,
      'checkpointState', v_row.checkpoint_state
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
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 600));
BEGIN
  SELECT * INTO v_row FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.lease_expires_at IS NULL OR v_row.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.marketplace_financial_sync_runs
  SET current_window_index = p_window_index,
      current_endpoint = p_endpoint,
      current_page_no = p_page_no,
      checkpoint_state = COALESCE(p_checkpoint_state, checkpoint_state),
      lease_expires_at = v_now + v_lease,
      updated_at = v_now
  WHERE id = v_row.id;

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
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_row FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.lease_expires_at IS NULL OR v_row.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.marketplace_financial_sync_runs
  SET status = 'completed',
      current_endpoint = 'done',
      lease_token = NULL,
      lease_expires_at = NULL,
      bill_entries_received = bill_entries_received + COALESCE(p_bill_received, 0),
      bill_entries_upserted = bill_entries_upserted + COALESCE(p_bill_upserted, 0),
      settlements_received = settlements_received + COALESCE(p_settlements_received, 0),
      settlements_upserted = settlements_upserted + COALESCE(p_settlements_upserted, 0),
      discrepancies_detected = COALESCE(p_discrepancies, 0),
      late_orders_associated = late_orders_associated + COALESCE(p_late_orders, 0),
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_row.id;

  UPDATE public.integration_connections
  SET financial_last_sync_at = v_now,
      financial_last_success_at = v_now,
      financial_last_error = NULL,
      financial_last_error_at = NULL,
      updated_at = v_now
  WHERE id = v_row.connection_id
    AND tenant_id = v_row.tenant_id
    AND store_id = v_row.store_id;

  RETURN jsonb_build_object('ok', true, 'runId', v_row.id, 'status', 'completed');
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_99food_financial_sync_run(
  p_run_id uuid,
  p_lease_token text,
  p_error_code text,
  p_error_message text,
  p_retryable boolean DEFAULT true,
  p_retry_delay_seconds integer DEFAULT 30
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.marketplace_financial_sync_runs%ROWTYPE;
  v_now timestamptz := now();
  v_will_retry boolean;
  v_next_status text;
  v_next_retry timestamptz := NULL;
BEGIN
  SELECT * INTO v_row FROM public.marketplace_financial_sync_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sync_run_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  v_will_retry := COALESCE(p_retryable, true) AND (v_row.attempt_count < v_row.max_attempts);
  v_next_status := CASE WHEN v_will_retry THEN 'pending' ELSE 'dead_letter' END;
  IF v_will_retry THEN
    v_next_retry := v_now + make_interval(secs => LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 30), 5), 3600));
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
  WHERE id = v_row.connection_id
    AND tenant_id = v_row.tenant_id
    AND store_id = v_row.store_id;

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
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_existing public.marketplace_financial_bill_entries%ROWTYPE;
  v_order_id uuid;
  v_ext_order_id text := p_entry->>'externalOrderId';
  v_order_type integer := (p_entry->>'orderType')::integer;
  v_business_ts text := p_entry->>'businessTs';
  v_payload_sha text := p_entry->>'payloadSha256';
  v_new_id uuid;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_run
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
  FOR UPDATE;

  IF NOT FOUND OR v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.lease_expires_at IS NULL OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;
  -- Associação exclusivamente por (tenant_id, store_id, external_provider='99food', external_order_id)
  SELECT id
    INTO v_order_id
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND external_provider = '99food'
    AND external_order_id = v_ext_order_id
  LIMIT 1;

  SELECT *
    INTO v_existing
  FROM public.marketplace_financial_bill_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = '99food'
    AND connection_id = p_connection_id
    AND external_order_id = v_ext_order_id
    AND order_type = v_order_type
    AND business_ts = v_business_ts
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.marketplace_financial_bill_entries (
      tenant_id, store_id, connection_id, provider, external_store_id,
      order_id, external_order_id, order_type, order_index, delivery_type,
      business_ts, business_at, day_payment_id, expect_settle_date, currency,
      order_amount_cents, settlement_amount_cents, commission_amount_cents,
      meal_original_amount_cents, shop_delivery_amount_cents, shop_pre_tips_cents,
      free_delivery_outcome_cents, free_delivery_subsidy_cents,
      commission_base_amount_cents, commission_subsidy_amount_cents,
      b2p_delivery_amount_cents, pay_commission_amount_cents, min_value_difference_amount_cents,
      shop_activity_outcome_cents, shop_activity_subsidy_cents,
      meal_loss_deduct_amount_cents, vat_amount_cents, merchant_appeal_amount_cents,
      monthly_service_price_cents, gmv_cents, monthly_service_base_price_cents,
      payload_sha256, raw_payload_sanitized, synced_at
    ) VALUES (
      p_tenant_id, p_store_id, p_connection_id, '99food', p_external_store_id,
      v_order_id, v_ext_order_id, v_order_type, NULLIF(p_entry->>'orderIndex', ''),
      (p_entry->>'deliveryType')::integer, v_business_ts,
      (p_entry->>'businessAt')::timestamptz, p_entry->>'dayPaymentId',
      (p_entry->>'expectSettleDate')::date, COALESCE(NULLIF(p_entry->>'currency', ''), 'BRL'),
      (p_entry->>'orderAmountCents')::bigint, (p_entry->>'settlementAmountCents')::bigint,
      (p_entry->>'commissionAmountCents')::bigint,
      (p_entry->>'mealOriginalAmountCents')::bigint, (p_entry->>'shopDeliveryAmountCents')::bigint,
      (p_entry->>'shopPreTipsCents')::bigint, (p_entry->>'freeDeliveryOutcomeCents')::bigint,
      (p_entry->>'freeDeliverySubsidyCents')::bigint, (p_entry->>'commissionBaseAmountCents')::bigint,
      (p_entry->>'commissionSubsidyAmountCents')::bigint, (p_entry->>'b2pDeliveryAmountCents')::bigint,
      (p_entry->>'payCommissionAmountCents')::bigint, (p_entry->>'minValueDifferenceAmountCents')::bigint,
      COALESCE((p_entry->>'shopActivityOutcomeCents')::bigint, 0),
      COALESCE((p_entry->>'shopActivitySubsidyCents')::bigint, 0),
      (p_entry->>'mealLossDeductAmountCents')::bigint, (p_entry->>'vatAmountCents')::bigint,
      (p_entry->>'merchantAppealAmountCents')::bigint, (p_entry->>'monthlyServicePriceCents')::bigint,
      (p_entry->>'gmvCents')::bigint, (p_entry->>'monthlyServiceBasePriceCents')::bigint,
      v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb), v_now
    )
    RETURNING id INTO v_new_id;

    INSERT INTO public.marketplace_financial_bill_revisions (
      tenant_id, store_id, bill_entry_id, revision,
      previous_settlement_amount_cents, new_settlement_amount_cents,
      previous_payload_sha256, new_payload_sha256, raw_payload_sanitized, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_new_id, 1,
      NULL, (p_entry->>'settlementAmountCents')::bigint,
      NULL, v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb), v_now
    );

    RETURN jsonb_build_object('created', true, 'revised', false, 'id', v_new_id, 'orderLinked', v_order_id IS NOT NULL);
  END IF;

  IF v_existing.payload_sha256 IS DISTINCT FROM v_payload_sha THEN
    UPDATE public.marketplace_financial_bill_entries
    SET order_id = COALESCE(v_existing.order_id, v_order_id),
        day_payment_id = p_entry->>'dayPaymentId',
        order_amount_cents = (p_entry->>'orderAmountCents')::bigint,
        settlement_amount_cents = (p_entry->>'settlementAmountCents')::bigint,
        commission_amount_cents = (p_entry->>'commissionAmountCents')::bigint,
        shop_activity_outcome_cents = COALESCE((p_entry->>'shopActivityOutcomeCents')::bigint, 0),
        shop_activity_subsidy_cents = COALESCE((p_entry->>'shopActivitySubsidyCents')::bigint, 0),
        revision = v_existing.revision + 1,
        payload_sha256 = v_payload_sha,
        raw_payload_sanitized = COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb),
        synced_at = v_now,
        updated_at = v_now
    WHERE id = v_existing.id;

    INSERT INTO public.marketplace_financial_bill_revisions (
      tenant_id, store_id, bill_entry_id, revision,
      previous_settlement_amount_cents, new_settlement_amount_cents,
      previous_payload_sha256, new_payload_sha256, raw_payload_sanitized, recorded_at
    ) VALUES (
      p_tenant_id, p_store_id, v_existing.id, v_existing.revision + 1,
      v_existing.settlement_amount_cents, (p_entry->>'settlementAmountCents')::bigint,
      v_existing.payload_sha256, v_payload_sha, COALESCE(p_entry->'rawPayloadSanitized', '{}'::jsonb), v_now
    );

    RETURN jsonb_build_object('created', false, 'revised', true, 'id', v_existing.id, 'orderLinked', COALESCE(v_existing.order_id, v_order_id) IS NOT NULL);
  END IF;

  IF v_existing.order_id IS NULL AND v_order_id IS NOT NULL THEN
    UPDATE public.marketplace_financial_bill_entries
    SET order_id = v_order_id, synced_at = v_now, updated_at = v_now
    WHERE id = v_existing.id;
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
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_existing public.marketplace_financial_settlements%ROWTYPE;
  v_week_id text := p_settlement->>'weekPaymentId';
  v_shop_id text := p_settlement->>'shopId';
  v_withdraw_cents bigint := (p_settlement->>'withdrawAmountCents')::bigint;
  v_withdraw_date date := (p_settlement->>'withdrawDate')::date;
  v_currency text := upper(btrim(COALESCE(p_settlement->>'currency', 'BRL')));
  v_payload_sha text := p_settlement->>'payloadSha256';
  v_day_id text;
  v_settlement_id uuid;
  v_drift boolean;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_run
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
  FOR UPDATE;

  IF NOT FOUND OR v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.lease_expires_at IS NULL OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;
  SELECT *
    INTO v_existing
  FROM public.marketplace_financial_settlements
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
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
      payload_sha256, raw_payload_sanitized, synced_at
    ) VALUES (
      p_tenant_id, p_store_id, p_connection_id, '99food', p_external_store_id,
      v_week_id, v_shop_id, v_withdraw_cents, v_withdraw_date,
      (p_settlement->>'settleStartDate')::date, (p_settlement->>'settleEndDate')::date,
      v_currency, p_settlement->>'liabilityParty',
      NULLIF(p_settlement->>'payeeCnpj', ''), NULLIF(p_settlement->>'payerCnpj', ''),
      (p_settlement->>'cnpjWithdrawAmountCents')::bigint, (p_settlement->>'cercAmountCents')::bigint,
      v_payload_sha, COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb), v_now
    )
    RETURNING id INTO v_settlement_id;

    FOR v_day_id IN SELECT jsonb_array_elements_text(COALESCE(p_settlement->'dayPaymentIds', '[]'::jsonb)) LOOP
      INSERT INTO public.marketplace_financial_settlement_day_payments (
        tenant_id, store_id, settlement_id, day_payment_id
      ) VALUES (
        p_tenant_id, p_store_id, v_settlement_id, v_day_id
      ) ON CONFLICT (settlement_id, day_payment_id) DO NOTHING;
    END LOOP;

    RETURN jsonb_build_object('created', true, 'updated', false, 'discrepancy', false, 'id', v_settlement_id);
  END IF;

  IF v_existing.shop_id IS DISTINCT FROM v_shop_id THEN
    UPDATE public.marketplace_financial_settlements
    SET provider_status = 'reconciliation_discrepancy',
        discrepancy_details = jsonb_build_object('reason', 'SETTLEMENT_SHOP_IDENTITY_CHANGED', 'observedShopId', v_shop_id),
        revision = v_existing.revision + 1,
        payload_sha256 = v_payload_sha,
        raw_payload_sanitized = COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb),
        synced_at = v_now,
        updated_at = v_now
    WHERE id = v_existing.id;
    RETURN jsonb_build_object('created', false, 'updated', false, 'discrepancy', true, 'id', v_existing.id);
  END IF;

  v_drift := (v_existing.withdraw_amount_cents IS DISTINCT FROM v_withdraw_cents
    OR v_existing.withdraw_date IS DISTINCT FROM v_withdraw_date
    OR v_existing.currency IS DISTINCT FROM v_currency);

  UPDATE public.marketplace_financial_settlements
  SET withdraw_amount_cents = v_withdraw_cents,
      withdraw_date = v_withdraw_date,
      settle_start_date = (p_settlement->>'settleStartDate')::date,
      settle_end_date = (p_settlement->>'settleEndDate')::date,
      currency = v_currency,
      liability_party = p_settlement->>'liabilityParty',
      payee_cnpj = NULLIF(p_settlement->>'payeeCnpj', ''),
      payer_cnpj = NULLIF(p_settlement->>'payerCnpj', ''),
      cnpj_withdraw_amount_cents = (p_settlement->>'cnpjWithdrawAmountCents')::bigint,
      cerc_amount_cents = (p_settlement->>'cercAmountCents')::bigint,
      revision = CASE WHEN v_existing.payload_sha256 IS DISTINCT FROM v_payload_sha THEN v_existing.revision + 1 ELSE v_existing.revision END,
      payload_sha256 = v_payload_sha,
      raw_payload_sanitized = COALESCE(p_settlement->'rawPayloadSanitized', '{}'::jsonb),
      synced_at = v_now,
      updated_at = v_now
  WHERE id = v_existing.id;

  DELETE FROM public.marketplace_financial_settlement_day_payments
  WHERE settlement_id = v_existing.id;

  FOR v_day_id IN SELECT jsonb_array_elements_text(COALESCE(p_settlement->'dayPaymentIds', '[]'::jsonb)) LOOP
    INSERT INTO public.marketplace_financial_settlement_day_payments (
      tenant_id, store_id, settlement_id, day_payment_id
    ) VALUES (
      p_tenant_id, p_store_id, v_existing.id, v_day_id
    ) ON CONFLICT (settlement_id, day_payment_id) DO NOTHING;
  END LOOP;

  RETURN jsonb_build_object('created', false, 'updated', v_drift, 'discrepancy', false, 'id', v_existing.id);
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
  v_s RECORD;
  v_count integer;
  v_sum bigint;
  v_diff bigint;
  v_disc_count integer := 0;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_run
  FROM public.marketplace_financial_sync_runs
  WHERE id = p_run_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND connection_id = p_connection_id
  FOR UPDATE;

  IF NOT FOUND OR v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_run.lease_expires_at IS NULL OR v_run.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
  END IF;
  FOR v_s IN
    SELECT id, withdraw_amount_cents
    FROM public.marketplace_financial_settlements
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND connection_id = p_connection_id
      AND provider = '99food'
    FOR UPDATE
  LOOP
    SELECT count(*)::integer, COALESCE(SUM(b.settlement_amount_cents), 0)::bigint
      INTO v_count, v_sum
    FROM public.marketplace_financial_bill_entries b
    JOIN public.marketplace_financial_settlement_day_payments d
      ON d.tenant_id = b.tenant_id
     AND d.store_id = b.store_id
     AND d.settlement_id = v_s.id
     AND d.day_payment_id = b.day_payment_id
    WHERE b.tenant_id = p_tenant_id
      AND b.store_id = p_store_id
      AND b.connection_id = p_connection_id
      AND b.provider = '99food';

    v_diff := v_sum - v_s.withdraw_amount_cents;
    IF v_diff <> 0 THEN
      v_disc_count := v_disc_count + 1;
    END IF;

    UPDATE public.marketplace_financial_settlements
    SET linked_bill_entry_count = v_count,
        linked_settlement_amount_cents = v_sum,
        composition_difference_cents = v_diff,
        has_composition_discrepancy = (v_diff <> 0),
        updated_at = now()
    WHERE id = v_s.id;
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
  v_run public.marketplace_financial_sync_runs%ROWTYPE;
  v_updated integer := 0;
  v_now timestamptz := now();
BEGIN
  IF p_run_id IS NOT NULL THEN
    SELECT * INTO v_run
    FROM public.marketplace_financial_sync_runs
    WHERE id = p_run_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND (p_connection_id IS NULL OR connection_id = p_connection_id)
    FOR UPDATE;

    IF NOT FOUND OR v_run.status <> 'processing' OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
      RAISE EXCEPTION 'sync_run_lease_mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF v_run.lease_expires_at IS NULL OR v_run.lease_expires_at < v_now THEN
      RAISE EXCEPTION 'sync_run_lease_expired' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  UPDATE public.marketplace_financial_bill_entries b
  SET order_id = o.id,
      updated_at = now()
  FROM public.orders o
  WHERE b.tenant_id = p_tenant_id
    AND b.store_id = p_store_id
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

CREATE OR REPLACE FUNCTION public.link_99food_bill_entry_on_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.external_provider = '99food' AND NEW.external_order_id IS NOT NULL THEN
    UPDATE public.marketplace_financial_bill_entries
    SET order_id = NEW.id,
        updated_at = now()
    WHERE tenant_id = NEW.tenant_id
      AND store_id = NEW.store_id
      AND provider = '99food'
      AND external_order_id = NEW.external_order_id
      AND order_id IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_99food_bill_entry_on_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_orders_link_99food_bill_entries ON public.orders;
CREATE TRIGGER trigger_orders_link_99food_bill_entries
  AFTER INSERT OR UPDATE OF external_order_id ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.link_99food_bill_entry_on_order();

REVOKE ALL ON FUNCTION public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_99food_financial_sync(uuid, uuid, uuid, text, text, date, date, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.claim_99food_financial_sync_run(text, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_99food_financial_sync_run(text, integer, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkpoint_99food_financial_sync_run(uuid, text, integer, text, integer, integer, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_99food_financial_sync_run(uuid, text, integer, integer, integer, integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_99food_financial_sync_run(uuid, text, text, text, boolean, integer) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_99food_financial_bill_entry(uuid, uuid, uuid, text, jsonb, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_99food_financial_settlement(uuid, uuid, uuid, text, jsonb, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_99food_settlement_compositions(uuid, uuid, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.associate_99food_financial_bill_orders(uuid, uuid, uuid, uuid, text) TO service_role;

COMMIT;

