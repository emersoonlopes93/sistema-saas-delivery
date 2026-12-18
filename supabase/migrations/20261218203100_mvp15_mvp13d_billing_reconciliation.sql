BEGIN;

CREATE TABLE public.saas_billing_reconciliation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  competence text NOT NULL CHECK (competence ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked','retry','waived','issued')),
  cause text NOT NULL,
  evidence_ref text,
  decision_reason text,
  historical_snapshot jsonb,
  invoice_id uuid REFERENCES public.saas_invoices(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, competence)
);

CREATE TABLE public.saas_refund_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  source_invoice_id uuid NOT NULL REFERENCES public.saas_invoices(id) ON DELETE RESTRICT,
  refund_event_id uuid NOT NULL UNIQUE REFERENCES public.payment_events(id) ON DELETE RESTRICT,
  credit_cents bigint NOT NULL CHECK (credit_cents > 0),
  available_from text NOT NULL CHECK (available_from ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  applied_competence text,
  evidence_ref text NOT NULL,
  reason text NOT NULL,
  approved_by uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX saas_refund_credits_tenant_cycle_idx ON public.saas_refund_credits(tenant_id, available_from, created_at, id);
CREATE INDEX saas_refund_credits_invoice_idx ON public.saas_refund_credits(source_invoice_id);
CREATE INDEX saas_reconciliation_queue_idx ON public.saas_billing_reconciliation(status, updated_at DESC, id);
ALTER TABLE public.saas_billing_reconciliation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saas_refund_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.saas_billing_reconciliation, public.saas_refund_credits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.saas_billing_reconciliation, public.saas_refund_credits TO service_role;

CREATE FUNCTION public.saas_reconcile_competence(
  p_tenant uuid, p_competence text, p_action text, p_reason text, p_evidence text,
  p_snapshot jsonb, p_actor uuid, p_user uuid, p_role text, p_correlation text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item public.saas_billing_reconciliation;
  previous_status text;
  target_status text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('saas_billing:' || p_tenant::text || ':' || p_competence));
  SELECT * INTO item FROM public.saas_billing_reconciliation
    WHERE tenant_id = p_tenant AND competence = p_competence FOR UPDATE;
  previous_status := item.status;
  IF EXISTS (SELECT 1 FROM public.saas_invoices WHERE tenant_id = p_tenant AND competence = p_competence AND is_current) THEN
    RAISE EXCEPTION 'reconciliation_already_issued' USING ERRCODE = 'PT409';
  END IF;
  IF p_action = 'block' THEN
    IF previous_status IN ('waived','issued') OR (previous_status = 'blocked' AND item.cause = p_reason) THEN
      RETURN to_jsonb(item);
    END IF;
    INSERT INTO public.saas_billing_reconciliation(tenant_id, competence, cause)
      VALUES (p_tenant, p_competence, p_reason)
      ON CONFLICT (tenant_id, competence) DO UPDATE SET
        cause = excluded.cause, status = 'blocked', historical_snapshot = NULL, updated_at = now()
      RETURNING * INTO item;
  ELSE
    IF p_action NOT IN ('retry','waive','attest') OR previous_status IS NULL OR previous_status IN ('waived','issued') OR
       length(btrim(coalesce(p_reason,''))) < 5 OR length(btrim(coalesce(p_evidence,''))) < 3 THEN
      RAISE EXCEPTION 'reconciliation_invalid_transition' USING ERRCODE = 'PT409';
    END IF;
    IF p_action = 'attest' AND (
      jsonb_typeof(p_snapshot) IS DISTINCT FROM 'object'
      OR NOT EXISTS (
        SELECT 1 FROM public.subscriptions s JOIN public.plan_versions v ON v.id = (p_snapshot->>'planVersionId')::uuid
        WHERE s.id = (p_snapshot->>'subscriptionId')::uuid AND s.tenant_id = p_tenant
          AND (s.plan_version_id = v.id OR EXISTS (
            SELECT 1 FROM public.subscription_events e WHERE e.subscription_id = s.id AND e.tenant_id = p_tenant
              AND (e.from_plan_version_id = v.id OR e.to_plan_version_id = v.id)
          ))
      )
    ) THEN
      RAISE EXCEPTION 'historical_binding_not_verified' USING ERRCODE = 'PT409';
    END IF;
    target_status := CASE WHEN p_action = 'waive' THEN 'waived' ELSE 'retry' END;
    UPDATE public.saas_billing_reconciliation SET status = target_status, evidence_ref = p_evidence,
      decision_reason = p_reason, historical_snapshot = CASE WHEN p_action = 'attest' THEN p_snapshot ELSE NULL END,
      updated_at = now() WHERE id = item.id RETURNING * INTO item;
  END IF;
  INSERT INTO public.platform_audit_logs(actor_platform_user_id, actor_user_id, actor_role, action, entity_type, entity_id,
    tenant_id, correlation_id, reason, before_state, after_state)
    VALUES (p_actor,p_user,p_role,'SAAS_RECONCILIATION_'||upper(p_action),'saas_billing_reconciliation',item.id::text,
      p_tenant,coalesce(p_correlation,gen_random_uuid()::text),p_reason,
      jsonb_build_object('status',previous_status),to_jsonb(item));
  RETURN to_jsonb(item);
END;
$$;

CREATE FUNCTION public.saas_approve_refund_credit(
  p_invoice uuid, p_event uuid, p_amount bigint, p_evidence text, p_reason text,
  p_actor uuid, p_user uuid, p_role text, p_correlation text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  source public.saas_invoices;
  statement public.saas_revenue_statements;
  refund public.payment_events;
  item public.saas_refund_credits;
  sale_time timestamptz;
BEGIN
  SELECT * INTO source FROM public.saas_invoices WHERE id = p_invoice AND status = 'paid'
    AND is_current AND paid_at IS NOT NULL AND total_cents > 0;
  IF NOT FOUND THEN RAISE EXCEPTION 'credit_requires_paid_invoice' USING ERRCODE = 'PT409'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('saas_credit:' || source.tenant_id, 0));
  SELECT * INTO item FROM public.saas_refund_credits WHERE refund_event_id = p_event;
  IF FOUND THEN
    IF item.source_invoice_id = p_invoice AND item.credit_cents = p_amount THEN RETURN to_jsonb(item); END IF;
    RAISE EXCEPTION 'refund_already_credited' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO statement FROM public.saas_revenue_statements WHERE id = source.revenue_statement_id
    AND tenant_id = source.tenant_id AND competence = source.competence;
  SELECT * INTO refund FROM public.payment_events WHERE id = p_event AND tenant_id = source.tenant_id
    AND action = 'refund' AND amount_cents > 0 AND created_at >= statement.period_end_exclusive_utc
    AND created_at <= statement_timestamp();
  IF NOT FOUND OR statement.id IS NULL THEN RAISE EXCEPTION 'refund_event_not_eligible' USING ERRCODE = 'PT409'; END IF;

  IF statement.rule_snapshot->>'competenceEvent' = 'payment_confirmed' THEN
    SELECT min(candidate.at) INTO sale_time FROM (
      SELECT created_at AS at FROM public.payment_events WHERE tenant_id = source.tenant_id
        AND order_id = refund.order_id AND action = 'confirm'
      UNION ALL
      SELECT confirmed_at FROM public.payment_charges WHERE tenant_id = source.tenant_id AND order_id = refund.order_id
    ) candidate;
  ELSE
    SELECT created_at INTO sale_time FROM public.orders WHERE tenant_id = source.tenant_id AND id = refund.order_id;
  END IF;
  IF sale_time IS NULL OR sale_time < statement.period_start_utc OR sale_time >= statement.period_end_exclusive_utc THEN
    RAISE EXCEPTION 'refund_outside_source_competence' USING ERRCODE = 'PT409';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > source.total_cents -
      coalesce((SELECT sum(credit_cents) FROM public.saas_refund_credits WHERE source_invoice_id = source.id),0)
      OR length(btrim(coalesce(p_reason,''))) < 5 OR length(btrim(coalesce(p_evidence,''))) < 3 THEN
    RAISE EXCEPTION 'credit_amount_or_evidence_invalid' USING ERRCODE = 'PT409';
  END IF;
  INSERT INTO public.saas_refund_credits(tenant_id,source_invoice_id,refund_event_id,credit_cents,available_from,
    evidence_ref,reason,approved_by)
  VALUES (source.tenant_id,source.id,refund.id,p_amount,
    greatest(to_char(to_date(source.competence,'YYYY-MM') + interval '1 month','YYYY-MM'),
      to_char(refund.created_at AT TIME ZONE statement.timezone,'YYYY-MM')),
    p_evidence,p_reason,p_actor) RETURNING * INTO item;

  INSERT INTO public.platform_audit_logs(actor_platform_user_id,actor_user_id,actor_role,action,entity_type,entity_id,
    tenant_id,correlation_id,reason,after_state)
    VALUES (p_actor,p_user,p_role,'SAAS_REFUND_CREDIT_APPROVED','saas_refund_credits',item.id::text,source.tenant_id,
      coalesce(p_correlation,gen_random_uuid()::text),p_reason,to_jsonb(item));
  RETURN to_jsonb(item);
END;
$$;

CREATE FUNCTION public.saas_allocate_invoice_credits()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  credit public.saas_refund_credits;
  assigned bigint;
  available bigint := NEW.total_cents;
  case_status text;
  attested_snapshot jsonb;
  current_subscription_stamp timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('saas_credit:' || NEW.tenant_id, 0));
  SELECT status, historical_snapshot INTO case_status, attested_snapshot FROM public.saas_billing_reconciliation
    WHERE tenant_id = NEW.tenant_id AND competence = NEW.competence;
  IF NEW.revision = 1 AND attested_snapshot IS DISTINCT FROM NEW.calculation_memo->'historicalSnapshot' THEN
    RAISE EXCEPTION 'historical_decision_changed' USING ERRCODE = 'PT409';
  END IF;
  IF NEW.revision = 1 AND NEW.calculation_memo ? 'observedSubscriptionUpdatedAt' THEN
    SELECT updated_at INTO current_subscription_stamp FROM public.subscriptions
      WHERE id = NEW.subscription_id AND tenant_id = NEW.tenant_id FOR SHARE;
    IF current_subscription_stamp IS DISTINCT FROM (NEW.calculation_memo->>'observedSubscriptionUpdatedAt')::timestamptz THEN
      RAISE EXCEPTION 'billing_subscription_changed' USING ERRCODE = 'PT409';
    END IF;
  END IF;
  IF case_status IN ('blocked','waived') THEN
    RAISE EXCEPTION 'competence_reconciliation_blocks_issuance' USING ERRCODE = 'PT409';
  END IF;
  SELECT coalesce(sum(credit_cents),0) INTO assigned FROM public.saas_refund_credits
    WHERE tenant_id = NEW.tenant_id AND applied_competence = NEW.competence;
  IF assigned > available THEN RAISE EXCEPTION 'invoice_revision_credit_balance' USING ERRCODE = 'PT409'; END IF;
  available := available - assigned;

  FOR credit IN SELECT * FROM public.saas_refund_credits WHERE tenant_id = NEW.tenant_id
    AND applied_competence IS NULL AND available_from <= NEW.competence ORDER BY available_from, created_at, id
  LOOP
    EXIT WHEN credit.credit_cents > available;
    UPDATE public.saas_refund_credits SET applied_competence = NEW.competence WHERE id = credit.id;
    assigned := assigned + credit.credit_cents;
    available := available - credit.credit_cents;
  END LOOP;
  NEW.total_cents := available;
  NEW.adjustment_cents := NEW.adjustment_cents - assigned;
  NEW.calculation_memo := NEW.calculation_memo || jsonb_build_object('refundCreditCents',assigned);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.saas_record_invoice_credit_lines()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE case_id uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'voided' AND OLD.status <> 'voided' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('saas_credit:' || NEW.tenant_id, 0));
      UPDATE public.saas_refund_credits SET applied_competence = NULL
        WHERE tenant_id = NEW.tenant_id AND applied_competence = NEW.competence;
    END IF;
    RETURN NEW;
  END IF;

  INSERT INTO public.saas_invoice_lines(invoice_id,revenue_kind,line_category,code,description,unit_amount_cents,amount_cents,metadata)
    SELECT NEW.id,'subscription_fee','adjustment','refund_credit','Crédito de estorno de competência paga',
      -credit_cents,-credit_cents,jsonb_build_object('creditId',id,'sourceInvoiceId',source_invoice_id)
    FROM public.saas_refund_credits WHERE tenant_id = NEW.tenant_id AND applied_competence = NEW.competence;

  UPDATE public.saas_billing_reconciliation SET status = 'issued', invoice_id = NEW.id, updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND competence = NEW.competence AND status = 'retry' RETURNING id INTO case_id;
  IF case_id IS NOT NULL THEN
    INSERT INTO public.platform_audit_logs(actor_platform_user_id,action,entity_type,entity_id,tenant_id,correlation_id,after_state)
      VALUES (NEW.created_by_platform_user_id,'SAAS_RECONCILIATION_ISSUED','saas_billing_reconciliation',case_id::text,
        NEW.tenant_id,gen_random_uuid()::text,jsonb_build_object('invoiceId',NEW.id,'competence',NEW.competence));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER saas_allocate_invoice_credits BEFORE INSERT ON public.saas_invoices
  FOR EACH ROW EXECUTE FUNCTION public.saas_allocate_invoice_credits();
CREATE TRIGGER saas_record_invoice_credit_lines AFTER INSERT OR UPDATE OF status ON public.saas_invoices
  FOR EACH ROW EXECUTE FUNCTION public.saas_record_invoice_credit_lines();

REVOKE ALL ON FUNCTION public.saas_reconcile_competence(uuid,text,text,text,text,jsonb,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.saas_approve_refund_credit(uuid,uuid,bigint,text,text,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.saas_allocate_invoice_credits(), public.saas_record_invoice_credit_lines() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saas_reconcile_competence(uuid,text,text,text,text,jsonb,uuid,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.saas_approve_refund_credit(uuid,uuid,bigint,text,text,uuid,uuid,text,text) TO service_role;

COMMIT;
