-- Serialize version publication per plan. Existing subscriptions keep their version.
CREATE OR REPLACE FUNCTION public.publish_saas_plan_version(
  p_plan_id uuid,
  p_version_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  target public.plan_versions;
  published_at timestamptz := statement_timestamp();
BEGIN
  PERFORM id FROM public.plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'plan_not_found' USING ERRCODE = 'PT404';
  END IF;

  SELECT * INTO target FROM public.plan_versions
    WHERE id = p_version_id AND plan_id = p_plan_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'plan_version_not_found' USING ERRCODE = 'PT404';
  END IF;
  IF target.status NOT IN ('draft', 'scheduled', 'active')
      OR target.effective_from > published_at
      OR target.effective_until <= published_at
      OR target.billing_cycle <> 'monthly' THEN
    RAISE EXCEPTION 'plan_version_not_publishable' USING ERRCODE = 'PT409';
  END IF;
  IF target.status = 'active' THEN
    RETURN to_jsonb(target);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.plan_versions WHERE plan_id = p_plan_id AND status = 'active' AND version > target.version
  ) THEN
    RAISE EXCEPTION 'plan_version_not_publishable' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.plan_versions SET status = 'retired',
      effective_until = greatest(published_at, effective_from + interval '1 microsecond')
    WHERE plan_id = p_plan_id AND status = 'active';
  UPDATE public.plan_versions SET status = 'active', effective_until = NULL
    WHERE id = p_version_id RETURNING * INTO target;
  UPDATE public.plans SET is_active = true, billing_cycle = target.billing_cycle,
    price = CASE WHEN target.model = 'free' THEN 0
      ELSE (target.base_fee_cents + coalesce((target.tiers->0->>'monthlyFeeCents')::bigint,0))/100.0 END
  WHERE id = p_plan_id;
  -- Existing legacy entitlements remain the fallback for historical bindings.
  IF NOT EXISTS (SELECT 1 FROM public.plan_entitlements WHERE plan_id = p_plan_id) THEN
    INSERT INTO public.plan_entitlements(plan_id,module_id)
    SELECT p_plan_id, id FROM public.modules WHERE key = ANY(target.module_keys)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN to_jsonb(target);
END;
$$;
REVOKE ALL ON FUNCTION public.publish_saas_plan_version(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_saas_plan_version(uuid, uuid) TO service_role;

ALTER TABLE public.saas_invoices ADD COLUMN IF NOT EXISTS payment_instructions text
  CHECK (payment_instructions IS NULL OR length(btrim(payment_instructions)) BETWEEN 5 AND 1000);

CREATE FUNCTION public.set_saas_plan_availability(p_plan uuid, p_active boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item public.plans;
BEGIN
  PERFORM 1 FROM public.plans WHERE id = p_plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_not_found' USING ERRCODE = 'PT404'; END IF;
  IF p_active AND NOT EXISTS (
    SELECT 1 FROM public.plan_versions WHERE plan_id = p_plan AND status = 'active'
      AND billing_cycle = 'monthly' AND effective_from <= statement_timestamp()
      AND (effective_until IS NULL OR effective_until > statement_timestamp())
  ) THEN RAISE EXCEPTION 'plan_without_live_version' USING ERRCODE = 'PT409'; END IF;
  UPDATE public.plans SET is_active = p_active WHERE id = p_plan RETURNING * INTO item;
  RETURN to_jsonb(item);
END;
$$;

CREATE FUNCTION public.retire_saas_plan_version(p_plan uuid, p_version uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item public.plan_versions;
BEGIN
  PERFORM 1 FROM public.plans WHERE id = p_plan FOR UPDATE;
  SELECT * INTO item FROM public.plan_versions WHERE id = p_version AND plan_id = p_plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_version_not_found' USING ERRCODE = 'PT404'; END IF;
  IF item.status <> 'retired' THEN
    UPDATE public.plan_versions SET status = 'retired',
      effective_until = CASE WHEN effective_from < statement_timestamp() THEN statement_timestamp() END
    WHERE id = p_version RETURNING * INTO item;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.plan_versions WHERE plan_id = p_plan AND status = 'active'
      AND billing_cycle = 'monthly' AND effective_from <= statement_timestamp()
      AND (effective_until IS NULL OR effective_until > statement_timestamp())
  ) THEN UPDATE public.plans SET is_active = false WHERE id = p_plan; END IF;
  RETURN to_jsonb(item);
END;
$$;
REVOKE ALL ON FUNCTION public.set_saas_plan_availability(uuid,boolean), public.retire_saas_plan_version(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_saas_plan_availability(uuid,boolean), public.retire_saas_plan_version(uuid,uuid) TO service_role;

UPDATE public.plans p SET is_active = false WHERE is_active AND NOT EXISTS (
  SELECT 1 FROM public.plan_versions v WHERE v.plan_id = p.id AND v.status = 'active'
    AND v.billing_cycle = 'monthly' AND v.effective_from <= statement_timestamp()
    AND (v.effective_until IS NULL OR v.effective_until > statement_timestamp())
    AND (v.effective_until IS NULL OR v.effective_until > statement_timestamp())
);

CREATE FUNCTION public.change_saas_subscription_lifecycle(
  p_subscription uuid, p_tenant uuid, p_action text, p_trial_days int, p_grace_days int,
  p_actor uuid, p_user uuid, p_role text, p_reason text, p_correlation text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  before_sub public.subscriptions;
  after_sub public.subscriptions;
  terms public.plan_versions;
  new_status text;
  event_kind text;
  trial_days int;
  grace_days int;
  changed_at timestamptz;
  zone text;
BEGIN
  SELECT * INTO before_sub FROM public.subscriptions WHERE id = p_subscription AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND OR length(btrim(coalesce(p_reason,''))) < 5 THEN
    RAISE EXCEPTION 'subscription_lifecycle_invalid' USING ERRCODE = 'PT409';
  END IF;
  changed_at := clock_timestamp();
  SELECT * INTO terms FROM public.plan_versions WHERE id = before_sub.plan_version_id;
  trial_days := coalesce(p_trial_days, terms.trial_days);
  grace_days := coalesce(p_grace_days, terms.grace_days, 7);
  zone := coalesce(terms.eligible_revenue_rule->>'timezone', 'America/Sao_Paulo');
  SELECT target, kind INTO new_status, event_kind FROM (VALUES
    ('start_trial','trialing','trial_started'), ('enter_grace','grace','grace_entered'),
    ('mark_past_due','past_due','past_due'), ('suspend','suspended','suspended'),
    ('reactivate','active','reactivated'), ('cancel','canceled','canceled')
  ) AS lifecycle(action,target,kind) WHERE action = p_action;
  IF new_status IS NULL OR (p_action = 'start_trial' AND coalesce(trial_days,0) NOT BETWEEN 1 AND 365)
      OR grace_days NOT BETWEEN 0 AND 90
      OR (before_sub.status = 'canceled' AND p_action NOT IN ('cancel','reactivate')) THEN
    RAISE EXCEPTION 'subscription_lifecycle_invalid' USING ERRCODE = 'PT409';
  END IF;
  IF before_sub.status = new_status AND p_action IN ('cancel','reactivate','suspend') THEN
    RETURN to_jsonb(before_sub);
  END IF;
  UPDATE public.subscriptions SET status = new_status,
    trial_ends_at = CASE WHEN p_action = 'start_trial' THEN changed_at + make_interval(days => trial_days) ELSE trial_ends_at END,
    grace_ends_at = CASE WHEN p_action IN ('enter_grace','mark_past_due') THEN changed_at + make_interval(days => grace_days)
      WHEN p_action = 'reactivate' THEN NULL ELSE grace_ends_at END,
    suspended_at = CASE WHEN p_action = 'suspend' THEN changed_at
      WHEN p_action IN ('reactivate','start_trial') THEN NULL ELSE suspended_at END,
    canceled_at = CASE WHEN p_action = 'cancel' THEN changed_at WHEN p_action = 'reactivate' THEN NULL ELSE canceled_at END,
    cancel_reason = CASE WHEN p_action = 'cancel' THEN p_reason ELSE cancel_reason END,
    current_period_start = CASE WHEN p_action = 'reactivate' THEN changed_at ELSE current_period_start END,
    current_period_end = CASE WHEN p_action = 'reactivate'
      THEN (date_trunc('month', changed_at AT TIME ZONE zone) + interval '1 month') AT TIME ZONE zone ELSE current_period_end END
  WHERE id = p_subscription RETURNING * INTO after_sub;
  INSERT INTO public.subscription_events(subscription_id,tenant_id,event_type,from_status,to_status,
    from_plan_version_id,to_plan_version_id,actor_type,actor_id,reason,created_at)
  VALUES(p_subscription,p_tenant,event_kind,before_sub.status,after_sub.status,before_sub.plan_version_id,
    after_sub.plan_version_id,'platform_user',p_actor,p_reason,changed_at);
  INSERT INTO public.platform_audit_logs(actor_platform_user_id,actor_user_id,actor_role,action,entity_type,entity_id,
    tenant_id,correlation_id,reason,before_state,after_state)
  VALUES(p_actor,p_user,p_role,'SUBSCRIPTION_'||upper(p_action),'subscriptions',p_subscription::text,p_tenant,
    coalesce(p_correlation,gen_random_uuid()::text),p_reason,to_jsonb(before_sub),to_jsonb(after_sub));
  RETURN to_jsonb(after_sub);
END;
$$;
REVOKE ALL ON FUNCTION public.change_saas_subscription_lifecycle(uuid,uuid,text,int,int,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_saas_subscription_lifecycle(uuid,uuid,text,int,int,uuid,uuid,text,text,text) TO service_role;

-- Review and audit under the same invoice lock used for issuance/revision.
CREATE OR REPLACE FUNCTION public.review_saas_invoice_controlled(
  p_invoice_id uuid,
  p_action text,
  p_reason text,
  p_actor_platform_user_id uuid,
  p_actor_user_id uuid,
  p_actor_role text,
  p_correlation_id text,
  p_evidence text DEFAULT NULL,
  p_received_cents bigint DEFAULT NULL,
  p_payment_instructions text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  invoice public.saas_invoices;
  after_invoice public.saas_invoices;
  next_status text;
  confirmed_at timestamptz := statement_timestamp();
  local_day date;
  invoice_timezone text;
  memo jsonb;
BEGIN
  SELECT * INTO invoice FROM public.saas_invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invoice_not_found' USING ERRCODE = 'PT404';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('saas_billing:' || invoice.tenant_id::text || ':' || invoice.competence));
  SELECT * INTO invoice FROM public.saas_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invoice_not_found' USING ERRCODE = 'PT404';
  END IF;
  IF invoice.is_current IS DISTINCT FROM true OR length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'invoice_review_rejected' USING ERRCODE = 'PT409';
  END IF;

  IF p_action = 'mark_paid' AND (
    length(btrim(coalesce(p_evidence, ''))) < 3 OR invoice.total_cents <= 0
    OR p_received_cents IS DISTINCT FROM invoice.total_cents
  ) THEN
    RAISE EXCEPTION 'manual_payment_amount_or_evidence_mismatch' USING ERRCODE = 'PT409';
  END IF;
  IF p_action = 'close_zero_balance' AND invoice.total_cents <> 0 THEN
    RAISE EXCEPTION 'invoice_has_balance' USING ERRCODE = 'PT409';
  END IF;

  IF invoice.status = 'paid' AND (
      (p_action = 'mark_paid' AND invoice.calculation_memo #>> '{manualPaymentConfirmation,evidenceRef}' = p_evidence)
      OR (p_action = 'close_zero_balance' AND invoice.calculation_memo ->> 'closureType' = 'no_payment_due')
  ) THEN
    RETURN to_jsonb(invoice);
  END IF;

  SELECT timezone INTO invoice_timezone FROM public.saas_revenue_statements WHERE id = invoice.revenue_statement_id;
  local_day := (confirmed_at AT TIME ZONE coalesce(invoice_timezone, 'America/Sao_Paulo'))::date;
  next_status := CASE
    WHEN p_action = 'issue' AND invoice.status = 'draft' THEN 'issued'
    WHEN p_action = 'mark_pending_payment' AND invoice.status = 'issued' THEN 'pending_payment'
    WHEN p_action = 'set_payment_instructions' AND invoice.total_cents > 0
      AND invoice.status IN ('issued', 'pending_payment', 'overdue')
      AND length(btrim(coalesce(p_payment_instructions, ''))) BETWEEN 5 AND 1000
      THEN invoice.status
    WHEN p_action = 'mark_overdue' AND invoice.status IN ('issued', 'pending_payment')
        AND invoice.due_date < local_day AND invoice.total_cents > 0 THEN 'overdue'
    WHEN p_action IN ('mark_paid', 'close_zero_balance') AND invoice.status IN ('issued', 'pending_payment', 'overdue') THEN 'paid'
    WHEN p_action = 'void' AND invoice.status IN ('draft', 'issued', 'pending_payment', 'overdue') THEN 'voided'
  END;
  IF next_status IS NULL THEN
    RAISE EXCEPTION 'invoice_review_rejected' USING ERRCODE = 'PT409';
  END IF;

  memo := coalesce(invoice.calculation_memo, '{}'::jsonb);
  IF p_action = 'mark_paid' THEN
    memo := memo || jsonb_build_object('manualPaymentConfirmation', jsonb_build_object(
      'confirmationType', 'manual_platform_review', 'bankSettlementVerified', false,
      'confirmedAt', confirmed_at, 'confirmedByPlatformUserId', p_actor_platform_user_id,
      'evidenceRef', p_evidence, 'reason', p_reason, 'receivedCents', p_received_cents
    ));
  ELSIF p_action = 'close_zero_balance' THEN
    memo := memo || jsonb_build_object('closureType', 'no_payment_due');
  END IF;

  UPDATE public.saas_invoices
    SET status = next_status,
      issued_at = CASE WHEN next_status = 'issued' THEN coalesce(issued_at, confirmed_at) ELSE issued_at END,
      paid_at = CASE WHEN p_action = 'mark_paid' THEN confirmed_at ELSE paid_at END,
      voided_at = CASE WHEN next_status = 'voided' THEN confirmed_at ELSE voided_at END,
      calculation_memo = memo, notes = p_reason,
      payment_instructions = CASE WHEN p_action = 'set_payment_instructions' THEN btrim(p_payment_instructions) ELSE payment_instructions END
    WHERE id = p_invoice_id RETURNING * INTO after_invoice;

  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type, entity_id,
    tenant_id, correlation_id, reason, before_state, after_state
  ) VALUES (
    p_actor_platform_user_id, p_actor_user_id, p_actor_role, 'SAAS_INVOICE_' || upper(p_action),
    'saas_invoices', p_invoice_id::text, invoice.tenant_id, coalesce(p_correlation_id, gen_random_uuid()::text),
    p_reason, jsonb_build_object('status', invoice.status),
    jsonb_build_object('status', next_status, 'manualEvidenceRef', p_evidence, 'receivedCents', p_received_cents)
  );
  RETURN to_jsonb(after_invoice);
END;
$$;
REVOKE ALL ON FUNCTION public.review_saas_invoice_controlled(uuid, text, text, uuid, uuid, text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_saas_invoice_controlled(uuid, text, text, uuid, uuid, text, text, text, bigint, text) TO service_role;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS scheduled_addon_codes text[],
  ADD COLUMN IF NOT EXISTS scheduled_addons_effective_at timestamptz;

CREATE OR REPLACE FUNCTION public.bind_active_plan_version_on_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  SELECT v.id INTO NEW.plan_version_id
  FROM public.plan_versions v JOIN public.plans p ON p.id = v.plan_id
  WHERE v.plan_id = NEW.plan_id AND p.is_active AND v.status = 'active'
    AND v.billing_cycle = 'monthly' AND v.effective_from <= statement_timestamp()
    AND (NEW.plan_version_id IS NULL OR NEW.plan_version_id = v.id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'subscription_requires_active_plan_version' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.manage_saas_subscription_commercial(
  p_subscription_id uuid, p_tenant_id uuid, p_action text,
  p_version_id uuid, p_addon_codes text[], p_effective_at timestamptz,
  p_actor_platform_user_id uuid, p_actor_user_id uuid, p_actor_role text,
  p_reason text, p_correlation_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  prior public.subscriptions;
  current_sub public.subscriptions;
  target public.plan_versions;
  target_id uuid;
  codes text[];
  active_codes text[];
  prior_addons jsonb;
  apply_plan boolean := false;
  apply_addons boolean := false;
  write_plan boolean := false;
  now_at timestamptz := statement_timestamp();
  event_name text;
BEGIN
  SELECT * INTO prior FROM public.subscriptions WHERE id = p_subscription_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND OR prior.status = 'canceled' OR length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'subscription_commercial_conflict' USING ERRCODE = 'PT409';
  END IF;
  IF p_action NOT IN ('schedule_plan', 'change_plan_now', 'schedule_addons', 'apply_scheduled') THEN
    RAISE EXCEPTION 'subscription_commercial_conflict' USING ERRCODE = 'PT409';
  END IF;
  IF p_action IN ('schedule_plan', 'schedule_addons') AND (p_effective_at IS NULL OR p_effective_at <= now_at) THEN
    RAISE EXCEPTION 'subscription_requires_future_cycle' USING ERRCODE = 'PT409';
  END IF;

  SELECT coalesce(array_agg(a.addon_code ORDER BY a.addon_code), ARRAY[]::text[]),
    coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.addon_code), '[]'::jsonb)
  INTO active_codes, prior_addons FROM public.subscription_addons a
  WHERE a.subscription_id = prior.id AND a.status = 'active';

  IF p_action IN ('schedule_plan', 'change_plan_now') THEN
    target_id := p_version_id;
    write_plan := true;
    apply_plan := p_action = 'change_plan_now';
  ELSIF p_action = 'schedule_addons' THEN
    target_id := prior.plan_version_id;
    IF prior.scheduled_change_effective_at <= p_effective_at THEN
      target_id := prior.scheduled_plan_version_id;
    END IF;
  ELSE
    apply_plan := coalesce(prior.scheduled_change_effective_at <= now_at AND prior.scheduled_plan_version_id IS NOT NULL, false);
    apply_addons := coalesce(prior.scheduled_addons_effective_at <= now_at AND prior.scheduled_addon_codes IS NOT NULL, false);
    IF NOT apply_plan AND NOT apply_addons THEN
      IF prior.scheduled_plan_version_id IS NULL AND prior.scheduled_addon_codes IS NULL THEN
        RETURN to_jsonb(prior);
      END IF;
      RAISE EXCEPTION 'subscription_change_not_due' USING ERRCODE = 'PT409';
    END IF;
    target_id := CASE WHEN apply_plan THEN prior.scheduled_plan_version_id ELSE prior.plan_version_id END;
  END IF;

  SELECT * INTO target FROM public.plan_versions WHERE id = target_id FOR SHARE;
  IF NOT FOUND OR (target_id IS DISTINCT FROM prior.plan_version_id AND
      (target.status <> 'active' OR target.billing_cycle <> 'monthly' OR target.effective_from > now_at OR target.effective_until <= now_at OR
        NOT EXISTS (SELECT 1 FROM public.plans WHERE id = target.plan_id AND is_active))) THEN
    RAISE EXCEPTION 'subscription_requires_active_plan_version' USING ERRCODE = 'PT409';
  END IF;

  codes := CASE WHEN p_action = 'schedule_addons' THEN coalesce(p_addon_codes, ARRAY[]::text[])
    WHEN apply_addons THEN prior.scheduled_addon_codes ELSE active_codes END;
  IF cardinality(codes) > 50 OR EXISTS (
    SELECT 1 FROM unnest(codes) AS choice(code)
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(target.addons) AS item WHERE item->>'code' = choice.code)
  ) THEN
    RAISE EXCEPTION 'subscription_incompatible_addons' USING ERRCODE = 'PT409';
  END IF;
  IF apply_plan AND NOT apply_addons AND EXISTS (
    SELECT 1 FROM public.subscription_addons a
    JOIN LATERAL jsonb_array_elements(target.addons) item ON item->>'code' = a.addon_code
    WHERE a.subscription_id = prior.id AND a.status = 'active'
      AND (a.monthly_fee_cents IS DISTINCT FROM (item->>'monthlyFeeCents')::bigint
        OR a.module_key IS DISTINCT FROM item->>'moduleKey')
  ) THEN
    RAISE EXCEPTION 'subscription_incompatible_addons' USING ERRCODE = 'PT409';
  END IF;

  IF apply_addons THEN
    UPDATE public.subscription_addons SET status = 'canceled', canceled_at = now_at
      WHERE subscription_id = prior.id AND status = 'active' AND NOT (addon_code = ANY(codes));
    INSERT INTO public.subscription_addons (
      subscription_id, tenant_id, addon_code, addon_name, module_key, monthly_fee_cents, status, activated_at, canceled_at
    ) SELECT prior.id, prior.tenant_id, item->>'code', item->>'name', item->>'moduleKey',
        (item->>'monthlyFeeCents')::bigint, 'active', now_at, NULL
      FROM jsonb_array_elements(target.addons) item WHERE item->>'code' = ANY(codes)
    ON CONFLICT (subscription_id, addon_code) DO UPDATE SET
      addon_name = EXCLUDED.addon_name, module_key = EXCLUDED.module_key,
      monthly_fee_cents = EXCLUDED.monthly_fee_cents, status = 'active',
      activated_at = EXCLUDED.activated_at, canceled_at = NULL
    WHERE subscription_addons.status <> 'active'
      OR (subscription_addons.addon_name, subscription_addons.module_key, subscription_addons.monthly_fee_cents)
         IS DISTINCT FROM (EXCLUDED.addon_name, EXCLUDED.module_key, EXCLUDED.monthly_fee_cents);
  END IF;

  UPDATE public.subscriptions SET
    plan_id = CASE WHEN apply_plan THEN target.plan_id ELSE prior.plan_id END,
    plan_version_id = CASE WHEN apply_plan THEN target.id ELSE prior.plan_version_id END,
    scheduled_plan_id = CASE WHEN apply_plan THEN NULL WHEN write_plan THEN target.plan_id ELSE prior.scheduled_plan_id END,
    scheduled_plan_version_id = CASE WHEN apply_plan THEN NULL WHEN write_plan THEN target.id ELSE prior.scheduled_plan_version_id END,
    scheduled_change_effective_at = CASE WHEN apply_plan THEN NULL WHEN write_plan THEN p_effective_at ELSE prior.scheduled_change_effective_at END,
    scheduled_addon_codes = CASE WHEN apply_addons THEN NULL WHEN p_action = 'schedule_addons' THEN codes ELSE prior.scheduled_addon_codes END,
    scheduled_addons_effective_at = CASE WHEN apply_addons THEN NULL WHEN p_action = 'schedule_addons' THEN p_effective_at ELSE prior.scheduled_addons_effective_at END
  WHERE id = prior.id RETURNING * INTO current_sub;

  IF apply_plan OR apply_addons THEN
    event_name := CASE WHEN apply_plan THEN 'plan_version_migrated' ELSE 'addon_added' END;
    INSERT INTO public.subscription_events (
      subscription_id, tenant_id, event_type, from_status, to_status, from_plan_version_id, to_plan_version_id,
      actor_type, actor_id, reason, metadata
    ) VALUES (prior.id, prior.tenant_id, event_name, prior.status, current_sub.status,
      prior.plan_version_id, current_sub.plan_version_id, 'platform_user', p_actor_platform_user_id, p_reason,
      jsonb_build_object('previousAddOns', prior_addons, 'activeAddOnCodes', codes, 'appliedAddOns', apply_addons));
  END IF;

  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type, entity_id, tenant_id, correlation_id, reason,
    before_state, after_state
  ) VALUES (p_actor_platform_user_id, p_actor_user_id, p_actor_role, 'SUBSCRIPTION_' || upper(p_action),
    'subscriptions', prior.id::text, prior.tenant_id, coalesce(p_correlation_id, gen_random_uuid()::text), p_reason,
    jsonb_build_object('planVersionId', prior.plan_version_id, 'activeAddOnCodes', active_codes),
    jsonb_build_object('planVersionId', current_sub.plan_version_id, 'scheduledVersionId', current_sub.scheduled_plan_version_id,
      'scheduledAddOnCodes', current_sub.scheduled_addon_codes, 'activeAddOnCodes', CASE WHEN apply_addons THEN codes ELSE active_codes END));
  RETURN to_jsonb(current_sub);
END;
$$;
REVOKE ALL ON FUNCTION public.manage_saas_subscription_commercial(uuid, uuid, text, uuid, text[], timestamptz, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_saas_subscription_commercial(uuid, uuid, text, uuid, text[], timestamptz, uuid, uuid, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.revise_saas_invoice_from_snapshot(
  p_tenant_id uuid, p_competence text, p_due_date date, p_discount_cents bigint, p_adjustment_cents bigint,
  p_actor_platform_user_id uuid, p_actor_user_id uuid, p_actor_role text, p_reason text, p_correlation_id text,
  p_replace_voided_invoice_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  original public.saas_invoices;
  statement public.saas_revenue_statements;
  detail jsonb;
  operation jsonb;
  result jsonb;
  due_on date;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) < 5 OR p_discount_cents IS NULL OR p_discount_cents < 0
      OR p_adjustment_cents IS NULL THEN
    RAISE EXCEPTION 'revision_requires_reason' USING ERRCODE = 'PT409';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('saas_billing:' || p_tenant_id::text || ':' || p_competence));
  SELECT * INTO original FROM public.saas_invoices
     WHERE tenant_id = p_tenant_id AND competence = p_competence AND is_current = true FOR UPDATE;
  IF NOT FOUND OR original.paid_at IS NOT NULL OR original.status NOT IN ('draft', 'issued', 'pending_payment', 'overdue', 'voided') THEN
    RAISE EXCEPTION 'invoice_revision_not_available' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO statement FROM public.saas_revenue_statements WHERE id = original.revenue_statement_id
    AND tenant_id = p_tenant_id AND competence = p_competence AND plan_version_id = original.plan_version_id;
  IF NOT FOUND OR statement.period_end_exclusive_utc > statement_timestamp() THEN
    RAISE EXCEPTION 'invoice_snapshot_incomplete' USING ERRCODE = 'PT409';
  END IF;
  IF EXISTS (SELECT 1 FROM public.saas_invoice_lines WHERE invoice_id = original.id AND revenue_kind = 'pix_commission') THEN
    RAISE EXCEPTION 'invoice_snapshot_requires_pix_reconciliation' USING ERRCODE = 'PT409';
  END IF;
  due_on := coalesce(p_due_date, original.due_date);
  operation := jsonb_build_object('dueOn', due_on, 'discountCents', p_discount_cents,
    'adjustmentCents', p_adjustment_cents, 'reason', p_reason, 'replaceVoidedInvoiceId', p_replace_voided_invoice_id);
  IF original.status <> 'voided' AND original.calculation_memo->'revisionOperation' = operation THEN
    RETURN jsonb_build_object('ok', true, 'idempotentReplay', true, 'invoiceId', original.id,
      'statementId', original.revenue_statement_id, 'revision', original.revision,
      'invoiceNumber', original.invoice_number, 'totalCents', original.total_cents, 'status', original.status);
  END IF;
  IF (original.status = 'voided' AND p_replace_voided_invoice_id IS DISTINCT FROM original.id)
      OR (original.status <> 'voided' AND p_replace_voided_invoice_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invoice_replacement_requires_current_void' USING ERRCODE = 'PT409';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.saas_invoice_lines WHERE invoice_id = original.id AND line_category <> 'adjustment'
    HAVING coalesce(sum(amount_cents), 0) = original.subtotal_cents
  ) THEN
    RAISE EXCEPTION 'invoice_snapshot_incomplete' USING ERRCODE = 'PT409';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'revenueKind', revenue_kind, 'lineCategory', line_category, 'code', code,
    'description', description, 'quantity', quantity, 'unitAmountCents', unit_amount_cents, 'amountCents', amount_cents
  ) ORDER BY line_category, code), '[]'::jsonb) INTO detail
  FROM public.saas_invoice_lines WHERE invoice_id = original.id AND line_category <> 'adjustment';
  IF p_adjustment_cents <> 0 THEN
    detail := detail || jsonb_build_array(jsonb_build_object(
      'revenueKind','subscription_fee','lineCategory','adjustment','code','manual_adjustment',
      'description','Ajuste administrativo','quantity',1,'unitAmountCents',p_adjustment_cents,'amountCents',p_adjustment_cents
    ));
  END IF;

  result := public.generate_saas_invoice_atomic(
    p_tenant_id, original.subscription_id, original.plan_version_id, p_competence, statement.timezone,
    statement.period_start_utc, statement.period_end_exclusive_utc, statement.rule_snapshot,
    statement.gross_orders_cents, statement.delivery_fee_cents, statement.discounts_cents, statement.refunds_cents,
    statement.fees_cents, statement.eligible_revenue_cents, statement.excluded_revenue_cents,
    statement.included_order_count, statement.excluded_order_count, statement.deduplicated_order_count,
    statement.by_store, statement.by_origin, statement.exclusions_summary, statement.calculation_memo,
    original.calculation_memo || jsonb_build_object('revisionOperation', operation),
    detail, original.subtotal_cents, p_discount_cents, p_adjustment_cents,
    greatest(0, original.subtotal_cents - p_discount_cents + p_adjustment_cents),
    due_on, 'issued', true, p_reason, p_actor_platform_user_id
  );
  INSERT INTO public.platform_audit_logs (
    actor_platform_user_id, actor_user_id, actor_role, action, entity_type, entity_id,
    tenant_id, correlation_id, reason, before_state, after_state
  ) VALUES (p_actor_platform_user_id, p_actor_user_id, p_actor_role, CASE WHEN p_replace_voided_invoice_id IS NULL THEN 'SAAS_INVOICE_RECALCULATED' ELSE 'SAAS_VOIDED_INVOICE_REPLACED' END,
    'saas_invoices', result->>'invoiceId', p_tenant_id, coalesce(p_correlation_id, gen_random_uuid()::text),
    p_reason, jsonb_build_object('invoiceId', original.id, 'revision', original.revision), result);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.revise_saas_invoice_from_snapshot(uuid, text, date, bigint, bigint, uuid, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revise_saas_invoice_from_snapshot(uuid, text, date, bigint, bigint, uuid, uuid, text, text, text, uuid) TO service_role;
