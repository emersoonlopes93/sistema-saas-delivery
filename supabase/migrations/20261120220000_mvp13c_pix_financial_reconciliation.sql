-- ============================================================================
-- PEDEHUB — MVP-13C: Conciliação Financeira Pix (LOCAL ONLY — NÃO APLICADA REMOTAMENTE)
-- Reutiliza payment_charges e platform_commission_entries do MVP-13B,
-- adicionando trilha idempotente de evidências de liquidação e RPC atômica
-- reconcile_online_pix_settlement.
-- ============================================================================

BEGIN;

-- 1. Campos de conciliação e liquidação em payment_charges
ALTER TABLE public.payment_charges
  ADD COLUMN IF NOT EXISTS settled_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS settled_platform_commission_cents integer NULL,
  ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'pending_settlement',
  ADD COLUMN IF NOT EXISTS reconciliation_divergence_cents integer NULL,
  ADD COLUMN IF NOT EXISTS last_settlement_evidence_hash text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payment_charges_settled_platform_commission_chk'
  ) THEN
    ALTER TABLE public.payment_charges
      ADD CONSTRAINT payment_charges_settled_platform_commission_chk
      CHECK (
        settled_platform_commission_cents IS NULL
        OR (settled_platform_commission_cents >= 0 AND settled_platform_commission_cents <= gross_cents)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payment_charges_reconciliation_status_chk'
  ) THEN
    ALTER TABLE public.payment_charges
      ADD CONSTRAINT payment_charges_reconciliation_status_chk
      CHECK (
        reconciliation_status IN (
          'pending_settlement',
          'reconciled',
          'divergent',
          'refunded',
          'partially_refunded'
        )
      );
  END IF;
END $$;

-- 2. Trilha auditável e idempotente de conciliações de liquidação
CREATE TABLE IF NOT EXISTS public.payment_settlement_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  provider_charge_id text NOT NULL CHECK (char_length(trim(provider_charge_id)) > 0),
  settlement_reference text NOT NULL CHECK (char_length(trim(settlement_reference)) > 0),
  evidence_source text NOT NULL CHECK (
    evidence_source IN (
      'provider_api_fee_details',
      'provider_settlement_report',
      'sandbox_synthetic_fixture'
    )
  ),
  evidence_hash text NOT NULL CHECK (char_length(evidence_hash) = 64),
  gross_cents integer NOT NULL CHECK (gross_cents > 0 AND gross_cents <= 100000000),
  gateway_fee_cents integer NULL CHECK (
    gateway_fee_cents IS NULL OR (gateway_fee_cents >= 0 AND gateway_fee_cents <= gross_cents)
  ),
  settled_platform_commission_cents integer NULL CHECK (
    settled_platform_commission_cents IS NULL
    OR (settled_platform_commission_cents >= 0 AND settled_platform_commission_cents <= gross_cents)
  ),
  settled_merchant_net_cents integer NULL CHECK (
    settled_merchant_net_cents IS NULL
    OR (settled_merchant_net_cents >= 0 AND settled_merchant_net_cents <= gross_cents)
  ),
  estimated_merchant_net_cents integer NOT NULL CHECK (
    estimated_merchant_net_cents >= 0 AND estimated_merchant_net_cents <= gross_cents
  ),
  net_divergence_cents integer NULL,
  refunded_cents integer NOT NULL DEFAULT 0 CHECK (
    refunded_cents >= 0 AND refunded_cents <= gross_cents
  ),
  reconciliation_status text NOT NULL CHECK (
    reconciliation_status IN (
      'pending_settlement',
      'reconciled',
      'divergent',
      'refunded',
      'partially_refunded'
    )
  ),
  settled_at timestamptz NULL,
  raw_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id)
    REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, charge_id)
    REFERENCES public.payment_charges(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, provider_code, settlement_reference)
);

CREATE INDEX IF NOT EXISTS idx_payment_settlement_reconciliations_charge
  ON public.payment_settlement_reconciliations (tenant_id, store_id, charge_id, created_at DESC);

ALTER TABLE public.payment_settlement_reconciliations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payment_settlement_reconciliations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_settlement_reconciliations TO service_role;

-- 3. RPC atômica: reconcile_online_pix_settlement
-- Concilia evidência financeira autoritativa sem inventar tarifas desconhecidas
-- nem presumir liquidação a partir de pagamento apenas confirmado.
CREATE OR REPLACE FUNCTION public.reconcile_online_pix_settlement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_provider_code text,
  p_provider_charge_id text,
  p_settlement_reference text,
  p_evidence_source text,
  p_evidence_hash text,
  p_gross_cents integer,
  p_gateway_fee_cents integer DEFAULT NULL,
  p_settled_platform_commission_cents integer DEFAULT NULL,
  p_settled_merchant_net_cents integer DEFAULT NULL,
  p_settled_at timestamptz DEFAULT NULL,
  p_raw_evidence jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_charge public.payment_charges%ROWTYPE;
  v_existing public.payment_settlement_reconciliations%ROWTYPE;
  v_divergence_cents integer := NULL;
  v_effective_gateway_fee integer;
  v_effective_settled_comm integer;
  v_effective_settled_net integer;
  v_effective_settled_at timestamptz;
  v_next_status text;
  v_reconciliation_id uuid;
  v_gateway_fee_entry_id uuid := NULL;
  v_settled_comm_entry_id uuid := NULL;
  v_posted_gateway_fee_net integer := 0;
  v_posted_settled_net integer := 0;
  v_delta integer := 0;
BEGIN
  IF p_tenant_id IS NULL
     OR p_store_id IS NULL
     OR p_charge_id IS NULL
     OR NULLIF(trim(p_provider_code), '') IS NULL
     OR NULLIF(trim(p_provider_charge_id), '') IS NULL
     OR NULLIF(trim(p_settlement_reference), '') IS NULL
     OR NULLIF(trim(p_evidence_hash), '') IS NULL THEN
    RAISE EXCEPTION 'missing_required_reconciliation_identifiers' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(p_evidence_hash) <> 64 THEN
    RAISE EXCEPTION 'invalid_evidence_hash' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_tenant_id::text || ':' || p_charge_id::text, 0)
  );

  SELECT * INTO v_charge
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_charge_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_charge.provider_code <> p_provider_code
     OR v_charge.provider_charge_id IS DISTINCT FROM p_provider_charge_id THEN
    RAISE EXCEPTION 'settlement_provider_identity_mismatch' USING ERRCODE = 'PT409';
  END IF;

  IF p_gross_cents IS NULL OR p_gross_cents <> v_charge.gross_cents THEN
    RAISE EXCEPTION 'settlement_gross_mismatch' USING ERRCODE = 'PT409';
  END IF;

  IF v_charge.status NOT IN ('confirmed', 'partially_refunded', 'refunded') THEN
    RAISE EXCEPTION 'cannot_reconcile_unconfirmed_charge' USING ERRCODE = 'PT409';
  END IF;

  -- Idempotência estrita por (tenant_id, provider_code, settlement_reference)
  SELECT * INTO v_existing
  FROM public.payment_settlement_reconciliations
  WHERE tenant_id = p_tenant_id
    AND provider_code = p_provider_code
    AND settlement_reference = p_settlement_reference;

  IF FOUND THEN
    IF v_existing.evidence_hash = p_evidence_hash
       AND v_existing.charge_id = p_charge_id THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotentReplay', true,
        'reconciliationId', v_existing.id,
        'chargeId', v_charge.id,
        'reconciliationStatus', v_existing.reconciliation_status,
        'netDivergenceCents', v_existing.net_divergence_cents
      );
    END IF;
    RAISE EXCEPTION 'conflicting_settlement_evidence' USING ERRCODE = 'PT409';
  END IF;

  -- Proteção contra evidência fora de ordem ou conflitante para o mesmo instante de liquidação
  IF v_charge.settled_at IS NOT NULL AND p_settled_at IS NOT NULL THEN
    IF p_settled_at < v_charge.settled_at THEN
      RAISE EXCEPTION 'stale_out_of_order_settlement' USING ERRCODE = 'PT409';
    END IF;
    IF p_settled_at = v_charge.settled_at
       AND v_charge.settled_merchant_net_cents IS NOT NULL
       AND p_settled_merchant_net_cents IS NOT NULL
       AND p_settled_merchant_net_cents <> v_charge.settled_merchant_net_cents THEN
      RAISE EXCEPTION 'conflicting_settlement_evidence' USING ERRCODE = 'PT409';
    END IF;
  END IF;

  -- Preserva valores já liquidados caso chegue evidência posterior incompleta (NULL)
  v_effective_gateway_fee := COALESCE(p_gateway_fee_cents, v_charge.gateway_fee_cents);
  v_effective_settled_comm := COALESCE(
    p_settled_platform_commission_cents,
    v_charge.settled_platform_commission_cents
  );
  v_effective_settled_net := COALESCE(
    p_settled_merchant_net_cents,
    v_charge.settled_merchant_net_cents
  );
  v_effective_settled_at := COALESCE(p_settled_at, v_charge.settled_at);

  IF v_effective_settled_net IS NOT NULL THEN
    v_divergence_cents := v_effective_settled_net - v_charge.merchant_net_cents;
  END IF;

  IF v_charge.status = 'refunded' THEN
    v_next_status := 'refunded';
  ELSIF v_charge.status = 'partially_refunded' THEN
    v_next_status := 'partially_refunded';
  ELSIF v_effective_settled_net IS NULL THEN
    v_next_status := 'pending_settlement';
  ELSIF v_divergence_cents <> 0 THEN
    v_next_status := 'divergent';
  ELSE
    v_next_status := 'reconciled';
  END IF;

  INSERT INTO public.payment_settlement_reconciliations (
    tenant_id,
    store_id,
    order_id,
    charge_id,
    provider_code,
    provider_charge_id,
    settlement_reference,
    evidence_source,
    evidence_hash,
    gross_cents,
    gateway_fee_cents,
    settled_platform_commission_cents,
    settled_merchant_net_cents,
    estimated_merchant_net_cents,
    net_divergence_cents,
    refunded_cents,
    reconciliation_status,
    settled_at,
    raw_evidence
  )
  VALUES (
    p_tenant_id,
    p_store_id,
    v_charge.order_id,
    v_charge.id,
    p_provider_code,
    p_provider_charge_id,
    p_settlement_reference,
    p_evidence_source,
    p_evidence_hash,
    p_gross_cents,
    p_gateway_fee_cents,
    p_settled_platform_commission_cents,
    p_settled_merchant_net_cents,
    v_charge.merchant_net_cents,
    v_divergence_cents,
    v_charge.refunded_cents,
    v_next_status,
    p_settled_at,
    COALESCE(p_raw_evidence, '{}'::jsonb)
  )
  RETURNING id INTO v_reconciliation_id;

  UPDATE public.payment_charges
  SET
    gateway_fee_cents = v_effective_gateway_fee,
    settled_platform_commission_cents = v_effective_settled_comm,
    settled_merchant_net_cents = v_effective_settled_net,
    settled_at = v_effective_settled_at,
    reconciliation_status = v_next_status,
    reconciliation_divergence_cents = v_divergence_cents,
    last_settlement_evidence_hash = p_evidence_hash,
    updated_at = now()
  WHERE id = v_charge.id;

  -- Deduplicação econômica no ledger para tarifa efetiva do gateway:
  -- só lança a diferença caso haja ajuste legítimo entre referências distintas.
  IF p_gateway_fee_cents IS NOT NULL THEN
    SELECT
      COALESCE(SUM(CASE WHEN entry_type = 'gateway_fee' THEN amount_cents ELSE 0 END), 0)
      - COALESCE(SUM(CASE WHEN entry_type = 'credit_due' AND idempotency_key LIKE 'reconcile:' || v_charge.id::text || ':gateway_fee_adj:%' THEN amount_cents ELSE 0 END), 0)
    INTO v_posted_gateway_fee_net
    FROM public.platform_commission_entries
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND charge_id = v_charge.id;

    v_delta := p_gateway_fee_cents - v_posted_gateway_fee_net;
    IF v_delta > 0 THEN
      INSERT INTO public.platform_commission_entries (
        tenant_id, store_id, order_id, charge_id, provider_code,
        entry_type, amount_cents, currency, idempotency_key, commission_snapshot, notes
      )
      VALUES (
        p_tenant_id, p_store_id, v_charge.order_id, v_charge.id, v_charge.provider_code,
        'gateway_fee', v_delta, v_charge.currency,
        'reconcile:' || v_charge.id::text || ':gateway_fee:' || p_settlement_reference,
        v_charge.commission_snapshot,
        'Tarifa efetiva de gateway conciliada (' || p_evidence_source || ')'
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_gateway_fee_entry_id;
    ELSIF v_delta < 0 THEN
      INSERT INTO public.platform_commission_entries (
        tenant_id, store_id, order_id, charge_id, provider_code,
        entry_type, amount_cents, currency, idempotency_key, commission_snapshot, notes
      )
      VALUES (
        p_tenant_id, p_store_id, v_charge.order_id, v_charge.id, v_charge.provider_code,
        'credit_due', ABS(v_delta), v_charge.currency,
        'reconcile:' || v_charge.id::text || ':gateway_fee_adj:' || p_settlement_reference,
        v_charge.commission_snapshot,
        'Ajuste redutor de tarifa de gateway (' || p_evidence_source || ')'
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_gateway_fee_entry_id;
    END IF;
  END IF;

  -- Deduplicação econômica no ledger para comissão efetivamente liquidada:
  -- exclui reversões de estorno ('commission:...:reversed:...' / refund_online_pix_charge)
  -- considerando somente lançamentos de conciliação/ajuste ('reconcile:<charge_id>:settled:%' e ':settled_adj:%').
  IF p_settled_platform_commission_cents IS NOT NULL THEN
    SELECT
      COALESCE(
        SUM(
          CASE
            WHEN entry_type = 'settled'
                 AND idempotency_key LIKE 'reconcile:' || v_charge.id::text || ':settled:%'
              THEN amount_cents
            ELSE 0
          END
        ),
        0
      )
      - COALESCE(
        SUM(
          CASE
            WHEN entry_type = 'reversed'
                 AND idempotency_key LIKE 'reconcile:' || v_charge.id::text || ':settled_adj:%'
              THEN amount_cents
            ELSE 0
          END
        ),
        0
      )
    INTO v_posted_settled_net
    FROM public.platform_commission_entries
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND charge_id = v_charge.id;

    v_delta := p_settled_platform_commission_cents - v_posted_settled_net;
    IF v_delta > 0 THEN
      INSERT INTO public.platform_commission_entries (
        tenant_id, store_id, order_id, charge_id, provider_code,
        entry_type, amount_cents, currency, idempotency_key, commission_snapshot, notes
      )
      VALUES (
        p_tenant_id, p_store_id, v_charge.order_id, v_charge.id, v_charge.provider_code,
        'settled', v_delta, v_charge.currency,
        'reconcile:' || v_charge.id::text || ':settled:' || p_settlement_reference,
        v_charge.commission_snapshot,
        'Comissão da plataforma liquidada (' || p_evidence_source || ')'
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_settled_comm_entry_id;
    ELSIF v_delta < 0 THEN
      INSERT INTO public.platform_commission_entries (
        tenant_id, store_id, order_id, charge_id, provider_code,
        entry_type, amount_cents, currency, idempotency_key, commission_snapshot, notes
      )
      VALUES (
        p_tenant_id, p_store_id, v_charge.order_id, v_charge.id, v_charge.provider_code,
        'reversed', ABS(v_delta), v_charge.currency,
        'reconcile:' || v_charge.id::text || ':settled_adj:' || p_settlement_reference,
        v_charge.commission_snapshot,
        'Ajuste/reversão de comissão liquidada (' || p_evidence_source || ')'
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id INTO v_settled_comm_entry_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'reconciliationId', v_reconciliation_id,
    'chargeId', v_charge.id,
    'reconciliationStatus', v_next_status,
    'grossCents', p_gross_cents,
    'gatewayFeeCents', p_gateway_fee_cents,
    'settledPlatformCommissionCents', p_settled_platform_commission_cents,
    'estimatedMerchantNetCents', v_charge.merchant_net_cents,
    'settledMerchantNetCents', p_settled_merchant_net_cents,
    'netDivergenceCents', v_divergence_cents,
    'refundedCents', v_charge.refunded_cents,
    'gatewayFeeEntryId', v_gateway_fee_entry_id,
    'settledCommissionEntryId', v_settled_comm_entry_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_online_pix_settlement(
  uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamptz, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reconcile_online_pix_settlement(
  uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamptz, jsonb
) TO service_role;

-- ============================================================================
-- 4. Ingestão auditável de relatórios de liquidação (Release / Account Money)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_settlement_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  provider_account_id uuid NULL,
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  receiving_account_id text NULL,
  report_type text NOT NULL CHECK (
    report_type IN ('release_report', 'account_money_report', 'sandbox_synthetic_fixture')
  ),
  external_report_id text NOT NULL CHECK (char_length(trim(external_report_id)) > 0),
  report_checksum text NOT NULL CHECK (char_length(report_checksum) = 64),
  period_start timestamptz NULL,
  period_end timestamptz NULL,
  source_origin text NOT NULL CHECK (
    source_origin IN ('provider_api_async_task', 'manual_upload_fixture', 'sandbox_synthetic_fixture')
  ),
  status text NOT NULL DEFAULT 'processing' CHECK (
    status IN ('processing', 'completed', 'partially_quarantined', 'quarantined', 'failed')
  ),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  reconciled_rows integer NOT NULL DEFAULT 0 CHECK (reconciled_rows >= 0),
  quarantined_rows integer NOT NULL DEFAULT 0 CHECK (quarantined_rows >= 0),
  duplicate_rows integer NOT NULL DEFAULT 0 CHECK (duplicate_rows >= 0),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id)
    REFERENCES public.payment_provider_accounts(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, provider_code, external_report_id)
);

CREATE TABLE IF NOT EXISTS public.payment_settlement_report_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  line_key text NOT NULL CHECK (char_length(trim(line_key)) > 0),
  line_hash text NOT NULL CHECK (char_length(line_hash) = 64),
  provider_charge_id text NULL,
  external_reference text NULL,
  record_type text NOT NULL CHECK (char_length(trim(record_type)) > 0),
  charge_id uuid NULL,
  gross_cents integer NULL CHECK (gross_cents IS NULL OR (gross_cents >= 0 AND gross_cents <= 100000000)),
  gateway_fee_cents integer NULL CHECK (gateway_fee_cents IS NULL OR (gateway_fee_cents >= 0 AND gateway_fee_cents <= 100000000)),
  settled_platform_commission_cents integer NULL CHECK (
    settled_platform_commission_cents IS NULL OR (settled_platform_commission_cents >= 0 AND settled_platform_commission_cents <= 100000000)
  ),
  settled_merchant_net_cents integer NULL CHECK (
    settled_merchant_net_cents IS NULL OR (settled_merchant_net_cents >= 0 AND settled_merchant_net_cents <= 100000000)
  ),
  refunded_cents integer NULL CHECK (refunded_cents IS NULL OR (refunded_cents >= 0 AND refunded_cents <= 100000000)),
  settled_at timestamptz NULL,
  processing_status text NOT NULL DEFAULT 'pending' CHECK (
    processing_status IN (
      'pending',
      'reconciled',
      'ignored_duplicate',
      'conflicting_duplicate',
      'quarantined',
      'skipped_non_charge',
      'failed'
    )
  ),
  quarantine_reason text NULL,
  raw_line jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NULL,
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES public.payment_settlement_reports(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, charge_id)
    REFERENCES public.payment_charges(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, provider_code, line_key)
);

CREATE INDEX IF NOT EXISTS idx_payment_settlement_report_lines_report
  ON public.payment_settlement_report_lines (report_id, processing_status);

ALTER TABLE public.payment_settlement_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_settlement_report_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.payment_settlement_reports,
  public.payment_settlement_report_lines
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.payment_settlement_reports,
  public.payment_settlement_report_lines
TO service_role;

-- 5. RPCs de ingestão em lote idempotente e recuperável
CREATE OR REPLACE FUNCTION public.begin_pix_settlement_report_ingestion(
  p_tenant_id uuid,
  p_store_id uuid,
  p_provider_code text,
  p_external_report_id text,
  p_report_checksum text,
  p_report_type text,
  p_source_origin text,
  p_receiving_account_id text DEFAULT NULL,
  p_provider_account_id uuid DEFAULT NULL,
  p_period_start timestamptz DEFAULT NULL,
  p_period_end timestamptz DEFAULT NULL,
  p_total_rows integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.payment_settlement_reports%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL
     OR NULLIF(trim(p_provider_code), '') IS NULL
     OR NULLIF(trim(p_external_report_id), '') IS NULL
     OR char_length(COALESCE(p_report_checksum, '')) <> 64 THEN
    RAISE EXCEPTION 'invalid_report_ingestion_parameters' USING ERRCODE = 'P0001';
  END IF;

  IF p_source_origin = 'provider_api_async_task' THEN
    IF p_provider_account_id IS NULL THEN
      RAISE EXCEPTION 'provider_account_required_for_verified_report' USING ERRCODE = 'P0001';
    END IF;
    PERFORM 1
    FROM public.payment_provider_accounts ppa
    WHERE ppa.id = p_provider_account_id
      AND ppa.tenant_id = p_tenant_id
      AND ppa.provider_code = p_provider_code
      AND (ppa.store_id IS NULL OR ppa.store_id = p_store_id)
      AND ppa.auth_status = 'authorized'
      AND (
        p_receiving_account_id IS NULL
        OR ppa.external_account_id IS NULL
        OR ppa.external_account_id = p_receiving_account_id
      );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_or_unauthorized_provider_account' USING ERRCODE = 'PT403';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider_code || ':' || p_external_report_id, 0)
  );

  SELECT * INTO v_existing
  FROM public.payment_settlement_reports
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider_code = p_provider_code
    AND external_report_id = p_external_report_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.report_checksum <> p_report_checksum THEN
      RAISE EXCEPTION 'conflicting_report_checksum' USING ERRCODE = 'PT409';
    END IF;
    IF v_existing.status IN ('completed', 'partially_quarantined', 'quarantined') THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotentReplay', true,
        'reportId', v_existing.id,
        'status', v_existing.status
      );
    END IF;
    UPDATE public.payment_settlement_reports
    SET status = 'processing', last_error = NULL, updated_at = now()
    WHERE id = v_existing.id;
    RETURN jsonb_build_object(
      'ok', true,
      'idempotentReplay', false,
      'resumedAfterFailure', true,
      'reportId', v_existing.id
    );
  END IF;

  INSERT INTO public.payment_settlement_reports (
    tenant_id, store_id, provider_account_id, provider_code, receiving_account_id,
    report_type, external_report_id, report_checksum, period_start, period_end,
    source_origin, status, total_rows
  )
  VALUES (
    p_tenant_id, p_store_id, p_provider_account_id, p_provider_code, p_receiving_account_id,
    p_report_type, p_external_report_id, p_report_checksum, p_period_start, p_period_end,
    p_source_origin, 'processing', GREATEST(COALESCE(p_total_rows, 0), 0)
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'resumedAfterFailure', false,
    'reportId', v_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.ingest_pix_settlement_report_line(
  p_report_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_provider_code text,
  p_line_key text,
  p_line_hash text,
  p_record_type text,
  p_provider_charge_id text DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_gross_cents integer DEFAULT NULL,
  p_gateway_fee_cents integer DEFAULT NULL,
  p_settled_platform_commission_cents integer DEFAULT NULL,
  p_settled_merchant_net_cents integer DEFAULT NULL,
  p_refunded_cents integer DEFAULT NULL,
  p_settled_at timestamptz DEFAULT NULL,
  p_raw_line jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_report public.payment_settlement_reports%ROWTYPE;
  v_existing public.payment_settlement_report_lines%ROWTYPE;
  v_charge public.payment_charges%ROWTYPE;
  v_rec_res jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider_code || ':' || p_line_key, 0)
  );

  SELECT * INTO v_report
  FROM public.payment_settlement_reports
  WHERE id = p_report_id AND tenant_id = p_tenant_id AND store_id = p_store_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_report_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_report.provider_code <> p_provider_code THEN
    RAISE EXCEPTION 'settlement_report_provider_mismatch' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_existing
  FROM public.payment_settlement_report_lines
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider_code = p_provider_code
    AND line_key = p_line_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.line_hash = p_line_hash
       AND v_existing.processing_status IN ('reconciled', 'quarantined', 'skipped_non_charge') THEN
      RETURN jsonb_build_object('ok', true, 'status', 'ignored_duplicate', 'lineId', v_existing.id);
    END IF;
    IF v_existing.line_hash <> p_line_hash THEN
      UPDATE public.payment_settlement_report_lines
      SET processing_status = 'conflicting_duplicate',
          quarantine_reason = 'conflicting_line_payload',
          processed_at = now()
      WHERE id = v_existing.id;
      RETURN jsonb_build_object('ok', true, 'status', 'conflicting_duplicate', 'lineId', v_existing.id);
    END IF;
  END IF;

  -- Linhas de saldo/total sem cobrança individual
  IF p_record_type IN ('initial_available_balance', 'available_balance', 'total') THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, processing_status, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, 'skipped_non_charge', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'skipped_non_charge', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'skipped_non_charge');
  END IF;

  -- Correlação estrita dentro de (tenant_id, store_id, provider_code)
  IF NULLIF(trim(p_provider_charge_id), '') IS NULL THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, 'quarantined', 'missing_provider_charge_id', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'missing_provider_charge_id', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'missing_provider_charge_id');
  END IF;

  SELECT * INTO v_charge
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider_code = p_provider_code
    AND provider_charge_id = p_provider_charge_id;

  IF NOT FOUND THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, gross_cents, gateway_fee_cents,
      settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, settled_at,
      processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, p_gross_cents, p_gateway_fee_cents,
      p_settled_platform_commission_cents, p_settled_merchant_net_cents, p_refunded_cents, p_settled_at,
      'quarantined', 'unmatched_charge_in_store', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'unmatched_charge_in_store', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'unmatched_charge_in_store');
  END IF;

  -- Verifica vínculo da conta recebedora e external_reference quando informados
  IF (v_report.receiving_account_id IS NOT NULL AND v_charge.receiving_account_id IS DISTINCT FROM v_report.receiving_account_id)
     OR (NULLIF(trim(p_external_reference), '') IS NOT NULL AND v_charge.order_id::text <> trim(p_external_reference)) THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, charge_id, processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, v_charge.id, 'quarantined', 'ambiguous_account_or_order_reference', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'ambiguous_account_or_order_reference', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'ambiguous_account_or_order_reference');
  END IF;

  -- Upload manual sem verificação do provedor nunca altera liquidação definitiva/comissão/tarifa
  IF v_report.source_origin = 'manual_upload_fixture' THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, charge_id, gross_cents,
      gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, settled_at,
      processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, v_charge.id, p_gross_cents,
      p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents, p_refunded_cents, p_settled_at,
      'quarantined', 'unverified_manual_import', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'unverified_manual_import', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'unverified_manual_import');
  END IF;

  -- Apenas linhas de liberação/pagamento com valor bruto explícito podem liquidar cobrança
  IF p_record_type NOT IN ('release', 'payment') THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, charge_id, gross_cents,
      gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, settled_at,
      processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, v_charge.id, p_gross_cents,
      p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents, p_refunded_cents, p_settled_at,
      'quarantined', 'unsupported_record_type', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'unsupported_record_type', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'unsupported_record_type');
  END IF;

  IF p_gross_cents IS NULL THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, charge_id,
      processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, v_charge.id,
      'quarantined', 'missing_gross_amount', COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = 'missing_gross_amount', processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', 'missing_gross_amount');
  END IF;

  BEGIN
    v_rec_res := public.reconcile_online_pix_settlement(
      p_tenant_id,
      p_store_id,
      v_charge.id,
      p_provider_code,
      p_provider_charge_id,
      'report:' || v_report.external_report_id || ':' || p_line_key,
      CASE WHEN v_report.report_type = 'sandbox_synthetic_fixture' THEN 'sandbox_synthetic_fixture' ELSE 'provider_settlement_report' END,
      p_line_hash,
      p_gross_cents,
      p_gateway_fee_cents,
      p_settled_platform_commission_cents,
      p_settled_merchant_net_cents,
      p_settled_at,
      COALESCE(p_raw_line, '{}'::jsonb)
    );
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.payment_settlement_report_lines (
      report_id, tenant_id, store_id, provider_code, line_key, line_hash,
      record_type, provider_charge_id, external_reference, charge_id, gross_cents,
      gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, settled_at,
      processing_status, quarantine_reason, raw_line, processed_at
    )
    VALUES (
      p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
      p_record_type, p_provider_charge_id, p_external_reference, v_charge.id, p_gross_cents,
      p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents, p_refunded_cents, p_settled_at,
      'quarantined', left(SQLERRM, 200), COALESCE(p_raw_line, '{}'::jsonb), now()
    )
    ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
    SET processing_status = 'quarantined', quarantine_reason = left(SQLERRM, 200), processed_at = now();
    RETURN jsonb_build_object('ok', true, 'status', 'quarantined', 'reason', SQLERRM);
  END;

  INSERT INTO public.payment_settlement_report_lines (
    report_id, tenant_id, store_id, provider_code, line_key, line_hash,
    record_type, provider_charge_id, external_reference, charge_id, gross_cents,
    gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, settled_at,
    processing_status, raw_line, processed_at
  )
  VALUES (
    p_report_id, p_tenant_id, p_store_id, p_provider_code, p_line_key, p_line_hash,
    p_record_type, p_provider_charge_id, p_external_reference, v_charge.id, COALESCE(p_gross_cents, v_charge.gross_cents),
    p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents, p_refunded_cents, p_settled_at,
    'reconciled', COALESCE(p_raw_line, '{}'::jsonb), now()
  )
  ON CONFLICT (tenant_id, store_id, provider_code, line_key) DO UPDATE
  SET processing_status = 'reconciled', quarantine_reason = NULL, processed_at = now();

  RETURN jsonb_build_object('ok', true, 'status', 'reconciled', 'reconciliation', v_rec_res);
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_pix_settlement_report(
  p_report_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_failed_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reconciled integer;
  v_quarantined integer;
  v_duplicates integer;
  v_total integer;
  v_status text;
BEGIN
  SELECT
    count(*) FILTER (WHERE processing_status = 'reconciled'),
    count(*) FILTER (WHERE processing_status IN ('quarantined', 'conflicting_duplicate')),
    count(*) FILTER (WHERE processing_status = 'ignored_duplicate'),
    count(*)
  INTO v_reconciled, v_quarantined, v_duplicates, v_total
  FROM public.payment_settlement_report_lines
  WHERE report_id = p_report_id AND tenant_id = p_tenant_id AND store_id = p_store_id;

  IF p_failed_reason IS NOT NULL THEN
    v_status := 'failed';
  ELSIF v_quarantined > 0 AND v_reconciled > 0 THEN
    v_status := 'partially_quarantined';
  ELSIF v_quarantined > 0 AND v_reconciled = 0 THEN
    v_status := 'quarantined';
  ELSE
    v_status := 'completed';
  END IF;

  UPDATE public.payment_settlement_reports
  SET
    status = v_status,
    total_rows = GREATEST(total_rows, v_total),
    reconciled_rows = v_reconciled,
    quarantined_rows = v_quarantined,
    duplicate_rows = v_duplicates,
    last_error = p_failed_reason,
    completed_at = CASE WHEN v_status <> 'failed' THEN now() ELSE NULL END,
    updated_at = now()
  WHERE id = p_report_id AND tenant_id = p_tenant_id AND store_id = p_store_id;

  RETURN jsonb_build_object(
    'ok', true,
    'reportId', p_report_id,
    'status', v_status,
    'totalRows', v_total,
    'reconciledRows', v_reconciled,
    'quarantinedRows', v_quarantined,
    'duplicateRows', v_duplicates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.begin_pix_settlement_report_ingestion(
  uuid, uuid, text, text, text, text, text, text, uuid, timestamptz, timestamptz, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_pix_settlement_report_ingestion(
  uuid, uuid, text, text, text, text, text, text, uuid, timestamptz, timestamptz, integer
) TO service_role;

REVOKE ALL ON FUNCTION public.ingest_pix_settlement_report_line(
  uuid, uuid, uuid, text, text, text, text, text, text, integer, integer, integer, integer, integer, timestamptz, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_pix_settlement_report_line(
  uuid, uuid, uuid, text, text, text, text, text, text, integer, integer, integer, integer, integer, timestamptz, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_pix_settlement_report(
  uuid, uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_pix_settlement_report(
  uuid, uuid, uuid, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.get_store_pix_reconciliation_summary(
  p_tenant_id uuid,
  p_store_id uuid,
  p_status_filter text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'totalMatchingCharges', count(*)::integer,
    'pendingCount', count(*) FILTER (WHERE reconciliation_status = 'pending_settlement')::integer,
    'reconciledCount', count(*) FILTER (WHERE reconciliation_status = 'reconciled')::integer,
    'divergentCount', count(*) FILTER (WHERE reconciliation_status = 'divergent')::integer,
    'refundedCount', count(*) FILTER (WHERE reconciliation_status IN ('refunded', 'partially_refunded'))::integer,
    'totalGrossCents', COALESCE(SUM(gross_cents), 0)::bigint,
    'totalCommissionCents', COALESCE(SUM(commission_cents), 0)::bigint,
    'totalGatewayFeeCents', COALESCE(SUM(gateway_fee_cents), 0)::bigint,
    'totalEstimatedNetCents', COALESCE(SUM(merchant_net_cents), 0)::bigint,
    'totalSettledNetCents', COALESCE(SUM(settled_merchant_net_cents), 0)::bigint,
    'totalRefundedCents', COALESCE(SUM(refunded_cents), 0)::bigint,
    'totalDivergenceCents', COALESCE(SUM(reconciliation_divergence_cents), 0)::bigint
  )
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (
      p_status_filter IS NULL
      OR p_status_filter = ''
      OR p_status_filter = 'all'
      OR reconciliation_status = p_status_filter
    );
$$;

REVOKE ALL ON FUNCTION public.get_store_pix_reconciliation_summary(
  uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_pix_reconciliation_summary(
  uuid, uuid, text
) TO service_role;

COMMIT;
