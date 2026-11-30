BEGIN;
ALTER TABLE public.payment_charges ADD COLUMN merchant_gateway_fee_cents integer CHECK(merchant_gateway_fee_cents>=0),
 ADD COLUMN allocated_platform_commission_cents integer CHECK(allocated_platform_commission_cents>=0),
 ADD COLUMN financial_observed_at timestamptz;
CREATE TABLE public.payment_release_report_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL, store_id uuid NOT NULL,
 provider_account_id uuid NOT NULL REFERENCES public.payment_provider_accounts(id),
 receiving_account_id text NOT NULL,
 period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','submitting','unknown','processing','ready','completed','failed')),
 provider_task_id text, file_name text, report_id uuid REFERENCES public.payment_settlement_reports(id) ON DELETE RESTRICT,
 attempts integer NOT NULL DEFAULT 0, lease_token uuid, lease_until timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(period_end>period_start AND period_end<=period_start+interval '31 days'),
 FOREIGN KEY(tenant_id,store_id) REFERENCES public.stores(tenant_id,id),
 FOREIGN KEY(tenant_id,provider_account_id) REFERENCES public.payment_provider_accounts(tenant_id,id),
 UNIQUE(tenant_id,store_id,provider_account_id,period_start,period_end)
);
ALTER TABLE public.payment_release_report_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_release_report_jobs FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.payment_release_report_jobs TO service_role;
CREATE INDEX ON public.payment_release_report_jobs(next_attempt_at) WHERE status NOT IN ('completed','failed');
CREATE TABLE public.payment_release_report_job_events(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job_id uuid NOT NULL REFERENCES public.payment_release_report_jobs(id),
 tenant_id uuid NOT NULL,store_id uuid NOT NULL,status text NOT NULL,attempt integer NOT NULL,error_code text,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.payment_release_report_job_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_release_report_job_events FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.payment_release_report_job_events TO service_role;
CREATE FUNCTION public.audit_release_report_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 INSERT INTO public.payment_release_report_job_events(job_id,tenant_id,store_id,status,attempt,error_code)
 VALUES(NEW.id,NEW.tenant_id,NEW.store_id,NEW.status,NEW.attempts,NEW.last_error);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_release_report_job() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER release_report_history AFTER INSERT OR UPDATE ON public.payment_release_report_jobs FOR EACH ROW EXECUTE FUNCTION public.audit_release_report_job();

CREATE FUNCTION public.claim_release_report_job(p_id uuid,p_tenant uuid,p_store uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.payment_release_report_jobs%ROWTYPE; peer public.payment_release_report_jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.payment_release_report_jobs WHERE id=p_id AND tenant_id=p_tenant AND store_id=p_store FOR UPDATE;
 IF NOT FOUND OR j.status IN ('completed','failed') OR j.next_attempt_at>clock_timestamp()
 OR j.lease_until>clock_timestamp() THEN RETURN NULL; END IF;
 IF j.status='queued' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(j.receiving_account_id||j.period_start::text||j.period_end::text,0));
  SELECT x.* INTO peer FROM public.payment_release_report_jobs x
  JOIN public.payment_provider_accounts xa ON xa.id=x.provider_account_id
  JOIN public.payment_provider_accounts ja ON ja.id=j.provider_account_id
  WHERE x.receiving_account_id=j.receiving_account_id AND x.period_start=j.period_start AND x.period_end=j.period_end AND xa.environment=ja.environment
  ORDER BY x.created_at,x.id LIMIT 1;
  IF peer.id<>j.id THEN
   UPDATE public.payment_release_report_jobs SET status=CASE WHEN peer.provider_task_id IS NOT NULL THEN 'processing' WHEN peer.status IN ('unknown','failed') THEN 'unknown' ELSE 'queued' END,
   provider_task_id=peer.provider_task_id,next_attempt_at=clock_timestamp()+interval '15 seconds' WHERE id=j.id;
   RETURN NULL;
  END IF;
 END IF;
 IF j.status='submitting' AND j.provider_task_id IS NULL THEN
  UPDATE public.payment_release_report_jobs SET status='unknown',last_error='creation_outcome_unknown',lease_token=NULL,lease_until=NULL WHERE id=j.id;
  RETURN NULL;
 END IF;
 UPDATE public.payment_release_report_jobs SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
 RETURN to_jsonb(j);
END $$;
REVOKE ALL ON FUNCTION public.claim_release_report_job(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_release_report_job(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.finish_release_report_job(p_id uuid,p_token uuid,p_status text,p_task text DEFAULT NULL,p_file text DEFAULT NULL,p_error text DEFAULT NULL,p_report uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.payment_release_report_jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.payment_release_report_jobs WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'stale_report_lease'; END IF;
 UPDATE public.payment_release_report_jobs SET status=p_status,provider_task_id=COALESCE(p_task,provider_task_id),file_name=COALESCE(p_file,file_name),report_id=COALESCE(p_report,report_id),last_error=p_error,
 lease_token=CASE WHEN p_status='submitting' THEN lease_token ELSE NULL END,
 lease_until=CASE WHEN p_status='submitting' THEN lease_until ELSE NULL END,
 next_attempt_at=clock_timestamp()+make_interval(secs=>LEAST(3600,15*(2^LEAST(attempts,8))::integer)),updated_at=clock_timestamp()
 WHERE id=p_id RETURNING * INTO j;
 RETURN to_jsonb(j);
END $$;
REVOKE ALL ON FUNCTION public.finish_release_report_job(uuid,uuid,text,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_release_report_job(uuid,uuid,text,text,text,text,uuid) TO service_role;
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
  IF v_charge.financial_observed_at IS NOT NULL AND NULLIF(p_raw_evidence->>'date_last_updated','')::timestamptz < v_charge.financial_observed_at THEN
    RAISE EXCEPTION 'stale_out_of_order_settlement' USING ERRCODE='PT409';
  END IF;
  IF v_charge.settled_at IS NOT NULL AND p_settled_at IS NOT NULL THEN
    IF p_settled_at < v_charge.settled_at THEN
      RAISE EXCEPTION 'stale_out_of_order_settlement' USING ERRCODE = 'PT409';
    END IF;
    IF p_settled_at = v_charge.settled_at
       AND v_charge.settled_merchant_net_cents IS NOT NULL
       AND p_settled_merchant_net_cents IS NOT NULL
       AND p_settled_merchant_net_cents <> v_charge.settled_merchant_net_cents
       AND NOT COALESCE(NULLIF(p_raw_evidence->>'date_last_updated','')::timestamptz > COALESCE(v_charge.financial_observed_at,v_charge.settled_at),false) THEN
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
    IF COALESCE((p_raw_evidence->>'merchantGatewayFeeCents')::integer,v_charge.merchant_gateway_fee_cents) IS NOT NULL THEN
      v_divergence_cents := v_effective_settled_net - (v_charge.merchant_net_cents - COALESCE((p_raw_evidence->>'merchantGatewayFeeCents')::integer,v_charge.merchant_gateway_fee_cents));
    ELSE
      v_divergence_cents := NULL;
    END IF;
  END IF;

  IF v_charge.status = 'refunded' THEN
    v_next_status := 'refunded';
  ELSIF v_charge.status = 'partially_refunded' THEN
    v_next_status := 'partially_refunded';
  ELSIF v_effective_settled_net IS NULL OR v_divergence_cents IS NULL THEN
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
    merchant_gateway_fee_cents=COALESCE((p_raw_evidence->>'merchantGatewayFeeCents')::integer,merchant_gateway_fee_cents),
    allocated_platform_commission_cents=COALESCE((p_raw_evidence->>'allocatedPlatformCommissionCents')::integer,(p_raw_evidence->>'application_fee')::numeric*100,allocated_platform_commission_cents),
    financial_observed_at=COALESCE(NULLIF(p_raw_evidence->>'date_last_updated','')::timestamptz,financial_observed_at),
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
    v_rec_res := public.reconcile_online_pix_settlement_with_outbox(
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

CREATE FUNCTION public.ingest_pix_settlement_report_line_leased(p_job uuid,p_token uuid,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.payment_release_report_jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.payment_release_report_jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=clock_timestamp()
 OR j.tenant_id<>(p_args->>'p_tenant_id')::uuid OR j.store_id<>(p_args->>'p_store_id')::uuid THEN RAISE EXCEPTION 'stale_report_lease'; END IF;
 RETURN public.ingest_pix_settlement_report_line(
 (p_args->>'p_report_id')::uuid,j.tenant_id,j.store_id,p_args->>'p_provider_code',p_args->>'p_line_key',p_args->>'p_line_hash',p_args->>'p_record_type',
 p_args->>'p_provider_charge_id',p_args->>'p_external_reference',(p_args->>'p_gross_cents')::integer,(p_args->>'p_gateway_fee_cents')::integer,
 NULL,(p_args->>'p_settled_merchant_net_cents')::integer,(p_args->>'p_refunded_cents')::integer,(p_args->>'p_settled_at')::timestamptz,p_args->'p_raw_line');
END $$;
REVOKE ALL ON FUNCTION public.ingest_pix_settlement_report_line_leased(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_pix_settlement_report_line_leased(uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.refund_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_reason text,
  p_idempotency_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_original_cash_session_id uuid := NULL;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_cash_session_id uuid := NULL;
  v_event_id uuid;
  v_clean_reason text := NULLIF(trim(p_reason), '');
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_current_balance integer := 0;
BEGIN
  IF EXISTS(SELECT 1 FROM public.payment_charges WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND order_id=p_order_id) THEN
    RAISE EXCEPTION 'online_payment_requires_gateway_refund' USING ERRCODE='PT409';
  END IF;
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'refund_reason_required' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Idempotência por chave
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id
         OR v_existing_event.action <> 'refund'
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  -- 2. Lock FOR UPDATE no pedido e no registro de pagamento
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS(SELECT 1 FROM public.payment_charges WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND order_id=p_order_id) THEN
    RAISE EXCEPTION 'online_payment_requires_gateway_refund' USING ERRCODE='PT409';
  END IF;

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.payment_records (
      tenant_id, order_id, method, status, amount_cents, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_order_id, v_order.payment_method, v_order.payment_status, v_order.total_cents, now(), now()
    )
    RETURNING * INTO v_payrec;
  END IF;

  -- Revalidação de idempotência pós-lock (para concorrência com mesma chave)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id
         OR v_existing_event.action <> 'refund'
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  -- 3. Validação de status: somente pedidos pagos podem ser estornados
  IF v_order.payment_status = 'refunded' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_already_refunded';
  ELSIF v_order.payment_status <> 'paid' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cannot_refund_unpaid_order';
  END IF;

  -- 4. Tratamento seguro para estorno de dinheiro físico
  IF v_order.payment_method = 'cash' THEN
    -- Obter a sessão de caixa onde o pagamento foi originalmente confirmado
    SELECT cash_session_id INTO v_original_cash_session_id
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

    -- Devolução física em dinheiro EXIGE sessão de caixa aberta no momento
    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'cash_session_required_for_cash_refund' USING ERRCODE = 'P0001';
    END IF;

    -- Validar se a gaveta da sessão aberta tem saldo suficiente para a devolução
    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'confirm' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'refund' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'supply';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'bleed';

    v_current_balance := v_cash_session.opening_balance_cents + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;

    IF v_order.total_cents > v_current_balance THEN
      RAISE EXCEPTION 'insufficient_cash_balance_for_refund' USING ERRCODE = 'P0001';
    END IF;

    v_cash_session_id := v_cash_session.id;
  END IF;

  -- 5. Atualização atômica
  UPDATE public.orders
  SET payment_status = 'refunded', updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_records
  SET status = 'refunded', updated_at = now()
  WHERE id = v_payrec.id;

  BEGIN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents, performed_by_user_id,
      reason, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_cash_session_id,
      'refund', v_order.payment_method, v_order.total_cents, 0, p_actor_id,
      v_clean_reason, p_idempotency_key, now()
    ) RETURNING id INTO v_event_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id OR v_existing_event.action <> 'refund' THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_refund_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'paymentStatus', 'refunded',
    'method', v_order.payment_method,
    'amountCents', v_order.total_cents,
    'cashSessionId', v_cash_session_id,
    'originalCashSessionId', v_original_cash_session_id,
    'eventId', v_event_id,
    'replayed', false
  );
END;
$$;
CREATE OR REPLACE FUNCTION public.reconcile_online_pix_settlement_with_outbox(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_provider_code text,
  p_provider_charge_id text,
  p_settlement_reference text,
  p_evidence_source text,
  p_evidence_hash text,
  p_gross_cents integer,
  p_gateway_fee_cents integer,
  p_settled_platform_commission_cents integer,
  p_settled_merchant_net_cents integer,
  p_settled_at timestamptz,
  p_raw_evidence jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
  v_now timestamptz := clock_timestamp();
  v_charge public.payment_charges%ROWTYPE;
BEGIN
  IF p_evidence_source='provider_settlement_report' THEN
    p_settled_platform_commission_cents:=NULL;
    p_raw_evidence:=COALESCE(p_raw_evidence,'{}'::jsonb)||jsonb_build_object('merchantGatewayFeeCents',p_gateway_fee_cents);
  END IF;
  v_res := public.reconcile_online_pix_settlement(
    p_tenant_id, p_store_id, p_charge_id, p_provider_code, p_provider_charge_id,
    p_settlement_reference, p_evidence_source, p_evidence_hash, p_gross_cents,
    p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents,
    p_settled_at, p_raw_evidence
  );

  SELECT * INTO v_charge FROM public.payment_charges WHERE id = p_charge_id AND tenant_id = p_tenant_id;

  IF p_settled_merchant_net_cents IS NOT NULL AND p_settled_at IS NOT NULL AND v_charge.reconciliation_status IN ('reconciled','partially_refunded','refunded') THEN
    INSERT INTO public.payment_financial_sync_tasks (
      tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, p_charge_id,
      'pix_release:' || p_charge_id::text || ':net:' || p_settled_merchant_net_cents::text,
      'released',
      jsonb_build_object(
        'chargeId', p_charge_id,
        'orderId', v_charge.order_id,
        'providerCode', p_provider_code,
        'settlementReference', p_settlement_reference,
        'evidenceHash', p_evidence_hash,
        'grossCents', p_gross_cents,
        'gatewayFeeCents', p_gateway_fee_cents,
        'settledPlatformCommissionCents', p_settled_platform_commission_cents,
        'initialCommissionCents', v_charge.commission_cents,
        'settledMerchantNetCents', p_settled_merchant_net_cents,
        'settledAt', p_settled_at
      ),
      'pending', v_now, v_now
    )
    ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
  END IF;

  RETURN v_res;
END;
$$;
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
    'settledKnownCount',count(*) FILTER (WHERE settled_merchant_net_cents IS NOT NULL)::int,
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
CREATE OR REPLACE FUNCTION public.get_store_pix_reconciliation_summary_filtered(
  p_tenant_id uuid,
  p_store_id uuid,
  p_status_filter text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_search text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH filtered AS (
    SELECT *
    FROM public.payment_charges
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND (p_status_filter IS NULL OR p_status_filter = 'all' OR reconciliation_status = p_status_filter)
      AND (p_from IS NULL OR created_at >= p_from)
      AND (p_to IS NULL OR created_at < p_to)
      AND (
        NULLIF(btrim(COALESCE(p_search, '')), '') IS NULL
        OR provider_charge_id ILIKE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
        OR id::text = btrim(p_search)
        OR order_id::text = btrim(p_search)
      )
  )
  SELECT jsonb_build_object(
    'totalMatchingCharges', count(*)::int,
    'pendingCount', count(*) FILTER (WHERE reconciliation_status = 'pending_settlement')::int,
    'confirmedCount', count(*) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded'))::int,
    'expiredCount', count(*) FILTER (WHERE status = 'expired')::int,
    'reconciledCount', count(*) FILTER (WHERE reconciliation_status = 'reconciled')::int,
    'divergentCount', count(*) FILTER (WHERE reconciliation_status = 'divergent')::int,
    'refundedCount', count(*) FILTER (WHERE reconciliation_status IN ('refunded', 'partially_refunded'))::int,
    'gatewayFeeKnownCount', count(*) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded') AND gateway_fee_cents IS NOT NULL)::int,
    'totalGrossCents', COALESCE(sum(gross_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'unpaidGrossCents', COALESCE(sum(gross_cents) FILTER (WHERE status NOT IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalCommissionCents', COALESCE(sum(commission_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'settledKnownCount',count(*) FILTER (WHERE settled_merchant_net_cents IS NOT NULL)::int,
    'totalGatewayFeeCents', COALESCE(sum(gateway_fee_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalEstimatedNetCents', COALESCE(sum(merchant_net_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalSettledNetCents', COALESCE(sum(settled_merchant_net_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalRefundedCents', COALESCE(sum(refunded_cents), 0)::bigint,
    'totalDivergenceCents', COALESCE(sum(reconciliation_divergence_cents), 0)::bigint
  )
  FROM filtered;
$$;
CREATE FUNCTION public.enqueue_pix_economic_outbox(p_row jsonb,p_target integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.payment_charges%ROWTYPE; prior bigint; delta integer; body jsonb; domain text:=p_row->>'originDomain'; kind text; entries jsonb; src uuid; dst uuid; economic_key text; economic_id uuid;
BEGIN
 IF domain NOT IN ('pix_charge_fee','pix_charge_release') OR p_target<0 THEN RAISE EXCEPTION 'invalid_economic_outbox'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=split_part(p_row->>'originEntityId',':',1)::uuid
 AND tenant_id=(p_row->>'tenantId')::uuid AND store_id=(p_row->>'storeId')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'payment_charge_not_found'; END IF;
 IF (domain='pix_charge_fee' AND c.merchant_gateway_fee_cents IS NOT NULL AND p_target<>c.merchant_gateway_fee_cents)
 OR (domain='pix_charge_release' AND c.settled_merchant_net_cents IS NOT NULL AND p_target<>c.settled_merchant_net_cents) THEN RAISE EXCEPTION 'stale_economic_snapshot'; END IF;
 economic_key:=(p_row->>'semanticKey')||':evidence:'||COALESCE(c.last_settlement_evidence_hash,'initial');economic_id:=md5(economic_key)::uuid;
 p_row:=p_row||jsonb_build_object('semanticKey',economic_key,'idempotencyKey',economic_id);
 IF EXISTS(SELECT 1 FROM public.finance_ledger_outbox WHERE tenant_id=c.tenant_id AND store_id=c.store_id AND semantic_key=p_row->>'semanticKey') THEN RETURN '{"replayed":true}'::jsonb; END IF;
 SELECT COALESCE(sum((payload_json->>'p_amount_cents')::integer *
 CASE WHEN domain='pix_charge_fee' THEN CASE WHEN entry_kind='expense_payment' THEN 1 ELSE -1 END
 ELSE CASE WHEN (payload_json->>'p_from_account_id')::uuid=c.wallet_account_id THEN -1 ELSE 1 END END),0)
 INTO prior FROM public.finance_ledger_outbox WHERE tenant_id=c.tenant_id AND store_id=c.store_id AND origin_domain=domain
 AND split_part(origin_entity_id,':',1)=c.id::text;
 delta:=p_target-prior;
 IF delta=0 THEN RETURN '{"noChange":true}'::jsonb; END IF;
 IF c.receivable_account_id IS NULL THEN RAISE EXCEPTION 'historical_receivable_missing'; END IF;
 IF domain='pix_charge_fee' THEN
  kind:=CASE WHEN delta>0 THEN 'expense_payment' ELSE 'manual_adjustment' END;
  src:=CASE WHEN delta>0 THEN c.receivable_account_id ELSE NULL END;
  dst:=CASE WHEN delta<0 THEN c.receivable_account_id ELSE NULL END;
  entries:=jsonb_build_array(
    jsonb_build_object('nominalCode','EXPENSE_OPERATIONAL','entrySide',CASE WHEN delta>0 THEN 'debit' ELSE 'credit' END,'amountCents',abs(delta),'balanceBucket','projected','isRevenueImpact',false,'isExpenseImpact',true),
    jsonb_build_object('accountId',c.receivable_account_id,'entrySide',CASE WHEN delta>0 THEN 'credit' ELSE 'debit' END,'amountCents',abs(delta),'balanceBucket','projected','isRevenueImpact',false,'isExpenseImpact',false));
 ELSE
  IF c.wallet_account_id IS NULL THEN RAISE EXCEPTION 'historical_wallet_missing'; END IF;
  kind:='settlement_liquidation';src:=CASE WHEN delta>0 THEN c.receivable_account_id ELSE c.wallet_account_id END;dst:=CASE WHEN delta>0 THEN c.wallet_account_id ELSE c.receivable_account_id END;
  entries:=jsonb_build_array(
    jsonb_build_object('accountId',src,'entrySide','credit','amountCents',abs(delta),'balanceBucket',CASE WHEN delta>0 THEN 'projected' ELSE 'available' END,'isRevenueImpact',false,'isExpenseImpact',false),
    jsonb_build_object('accountId',dst,'entrySide','debit','amountCents',abs(delta),'balanceBucket',CASE WHEN delta>0 THEN 'available' ELSE 'projected' END,'isRevenueImpact',false,'isExpenseImpact',false));
 END IF;
 -- The full source reference stays in reconciliation evidence. Ledger origins and
 -- references have a 160-character contract, including for long report filenames.
 body:=(p_row->'payload')||jsonb_build_object('p_origin_entity_id',c.id::text||':'||md5(economic_key),'p_reference',c.id::text||':'||md5(economic_key),'p_amount_cents',abs(delta),'p_entries',entries,'p_entry_kind',kind,'p_from_account_id',src,'p_to_account_id',dst,'p_semantic_key',economic_key,'p_idempotency_key',economic_id,'p_request_hash',md5(economic_key)||md5(economic_key));
 INSERT INTO public.finance_ledger_outbox(tenant_id,store_id,semantic_key,idempotency_key,entry_kind,origin_domain,origin_entity_id,status,payload_json)
 VALUES(c.tenant_id,c.store_id,p_row->>'semanticKey',(p_row->>'idempotencyKey')::uuid,kind,domain,body->>'p_origin_entity_id','pending',body)
 ON CONFLICT(tenant_id,store_id,semantic_key) DO NOTHING;
 RETURN jsonb_build_object('deltaCents',delta);
END $$;
REVOKE ALL ON FUNCTION public.enqueue_pix_economic_outbox(jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_pix_economic_outbox(jsonb,integer) TO service_role;
CREATE FUNCTION public.sync_online_pix_refunds(p_tenant uuid,p_store uuid,p_charge uuid,p_refunds jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.payment_charges%ROWTYPE; r jsonb;
BEGIN
 SELECT * INTO c FROM public.payment_charges WHERE id=p_charge AND tenant_id=p_tenant AND store_id=p_store FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'payment_charge_not_found'; END IF;
 PERFORM public.reconcile_online_pix_refunds(p_tenant,p_charge,p_refunds);
 FOR r IN SELECT value FROM jsonb_array_elements(p_refunds) LOOP
  IF r->>'status'='approved' THEN
   INSERT INTO public.payment_financial_sync_tasks(tenant_id,store_id,charge_id,semantic_key,event_kind,payload_json)
   VALUES(p_tenant,p_store,p_charge,'pix_refund:'||p_charge::text||':'||(r->>'id'),'refunded',
    jsonb_build_object('chargeId',p_charge,'providerCode',c.provider_code,'providerRefundId',r->>'id','refundDeltaCents',(r->>'amountCents')::integer,'refundedAt',clock_timestamp()))
   ON CONFLICT(tenant_id,store_id,semantic_key) DO NOTHING;
  END IF;
 END LOOP;
 RETURN '{"ok":true}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.sync_online_pix_refunds(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sync_online_pix_refunds(uuid,uuid,uuid,jsonb) TO service_role;
CREATE FUNCTION public.renew_release_report_job(p_job uuid,p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.payment_release_report_jobs SET lease_until=clock_timestamp()+interval '5 minutes'
 WHERE id=p_job AND lease_token=p_token AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'stale_report_lease'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.renew_release_report_job(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.renew_release_report_job(uuid,uuid) TO service_role;
COMMIT;
