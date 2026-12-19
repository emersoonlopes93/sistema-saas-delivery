-- Separate platform SaaS checkout from merchant/order payment accounts.
CREATE TABLE public.saas_invoice_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.saas_invoices(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  receiver_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  provider_order_id text UNIQUE,
  checkout_url text,
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','open','paid','closed','review')),
  provider_status text,
  provider_detail text,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX saas_invoice_checkout_active ON public.saas_invoice_checkouts(invoice_id)
  WHERE state IN ('reserved','open','review','paid');
ALTER TABLE public.saas_invoice_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.saas_invoice_checkouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.saas_invoice_checkouts TO service_role;

-- Reserve before any network request; the UUID is reused as the provider idempotency key.
CREATE FUNCTION public.reserve_saas_invoice_checkout(p_invoice uuid, p_tenant uuid, p_user uuid, p_receiver text, p_environment text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE inv public.saas_invoices; attempt public.saas_invoice_checkouts;
BEGIN
  SELECT * INTO inv FROM public.saas_invoices WHERE id=p_invoice AND tenant_id=p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invoice_not_found' USING ERRCODE='PT404'; END IF;
  IF NOT inv.is_current OR inv.status NOT IN ('issued','pending_payment','overdue') OR inv.total_cents <= 0
    THEN RAISE EXCEPTION 'invoice_not_payable' USING ERRCODE='PT409'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_settings WHERE id='default' AND external_billing_enabled)
    THEN RAISE EXCEPTION 'external_billing_disabled' USING ERRCODE='PT409'; END IF;
  SELECT * INTO attempt FROM public.saas_invoice_checkouts WHERE invoice_id=p_invoice AND state IN ('reserved','open','review','paid');
  IF FOUND THEN
    IF attempt.receiver_id <> p_receiver OR attempt.environment <> p_environment OR attempt.state IN ('review','paid')
      THEN RAISE EXCEPTION 'checkout_requires_review' USING ERRCODE='PT409'; END IF;
    RETURN to_jsonb(attempt);
  END IF;
  INSERT INTO public.saas_invoice_checkouts(invoice_id,tenant_id,amount_cents,receiver_id,environment,created_by_user_id)
    VALUES(p_invoice,p_tenant,inv.total_cents,p_receiver,p_environment,p_user) RETURNING * INTO attempt;
  RETURN to_jsonb(attempt);
END $$;

-- Keep an open/uncertain provider order bound to its original revision. No manual
-- payment, void or revision while it might still collect funds.
CREATE FUNCTION public.guard_saas_checkout_invoice() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('paid','voided','superseded')
      OR NEW.is_current IS DISTINCT FROM OLD.is_current OR NEW.total_cents IS DISTINCT FROM OLD.total_cents)
    AND EXISTS (SELECT 1 FROM public.saas_invoice_checkouts WHERE invoice_id=OLD.id AND state IN ('reserved','open','review'))
    THEN RAISE EXCEPTION 'external_checkout_open' USING ERRCODE='PT409'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER saas_checkout_invoice_guard BEFORE UPDATE ON public.saas_invoices
FOR EACH ROW EXECUTE FUNCTION public.guard_saas_checkout_invoice();

-- All observations are made by the API after authenticated GET at Mercado Pago.
-- No body/redirect/webhook assertion is sufficient to settle the invoice.
CREATE FUNCTION public.observe_saas_invoice_checkout(
  p_attempt uuid, p_order text, p_receiver text, p_environment text, p_currency text,
  p_amount bigint, p_paid bigint, p_status text, p_detail text, p_url text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a public.saas_invoice_checkouts; inv public.saas_invoices; next_state text;
BEGIN
  SELECT * INTO a FROM public.saas_invoice_checkouts WHERE id=p_attempt;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkout_not_found' USING ERRCODE='PT404'; END IF;
  SELECT * INTO inv FROM public.saas_invoices WHERE id=a.invoice_id FOR UPDATE;
  SELECT * INTO a FROM public.saas_invoice_checkouts WHERE id=p_attempt FOR UPDATE;
  IF a.provider_order_id IS NOT NULL AND a.provider_order_id <> p_order THEN
    RAISE EXCEPTION 'checkout_order_mismatch' USING ERRCODE='PT409';
  END IF;
  IF p_receiver IS DISTINCT FROM a.receiver_id OR p_environment IS DISTINCT FROM a.environment
     OR p_currency IS DISTINCT FROM 'BRL' OR p_amount IS DISTINCT FROM a.amount_cents THEN
    RAISE EXCEPTION 'checkout_identity_mismatch' USING ERRCODE='PT409';
  END IF;
  IF a.state='paid' THEN
    -- Preserve the original settlement. Subsequent refund/chargeback requires operator review.
    IF (p_status IN ('refunded','charged_back','cancelled','canceled') OR (p_status='processed' AND p_detail <> 'accredited'))
       AND (a.provider_status IS DISTINCT FROM p_status OR a.provider_detail IS DISTINCT FROM p_detail) THEN
      INSERT INTO public.platform_audit_logs(action,entity_type,entity_id,tenant_id,correlation_id,after_state)
        VALUES('SAAS_CHECKOUT_POST_SETTLEMENT_REVIEW','saas_invoice_checkouts',a.id::text,a.tenant_id,a.id::text,
          jsonb_build_object('providerOrderId',p_order,'status',p_status));
      UPDATE public.saas_invoice_checkouts SET provider_status=p_status,provider_detail=p_detail,updated_at=now() WHERE id=a.id;
    END IF;
    RETURN jsonb_build_object('state','paid');
  END IF;
  IF p_status='processed' AND p_detail='accredited' THEN
    next_state := CASE WHEN p_paid=a.amount_cents AND inv.total_cents=a.amount_cents AND inv.is_current
      AND inv.status IN ('issued','pending_payment','overdue') AND a.state IN ('reserved','open')
      THEN 'paid' ELSE 'review' END;
  ELSIF p_status IN ('expired','canceled','failed') AND p_paid=0 THEN
    next_state := CASE WHEN a.state='review' THEN 'review' ELSE 'closed' END;
  ELSIF a.state IN ('closed','review') THEN
    RETURN jsonb_build_object('state',a.state);
  ELSE
    next_state := CASE WHEN p_status IN ('created','processing','action_required') THEN 'open' ELSE 'review' END;
  END IF;
  -- A late payment on a closed attempt must not conflict with another active attempt.
  IF a.state='closed' AND next_state='review' THEN
    IF a.provider_status IS NOT DISTINCT FROM p_status AND a.provider_detail IS NOT DISTINCT FROM p_detail THEN
      RETURN jsonb_build_object('state','closed');
    END IF;
    INSERT INTO public.platform_audit_logs(action,entity_type,entity_id,tenant_id,correlation_id,after_state)
      VALUES('SAAS_CHECKOUT_LATE_PAYMENT_REVIEW','saas_invoice_checkouts',a.id::text,a.tenant_id,a.id::text,
      jsonb_build_object('providerOrderId',p_order,'status',p_status,'receivedCents',p_paid));
    UPDATE public.saas_invoice_checkouts SET provider_status=p_status,provider_detail=p_detail,updated_at=now() WHERE id=a.id;
    RETURN jsonb_build_object('state','closed');
  END IF;
  UPDATE public.saas_invoice_checkouts SET provider_order_id=p_order,checkout_url=coalesce(p_url,checkout_url),
    state=next_state,provider_status=p_status,provider_detail=p_detail,updated_at=now() WHERE id=a.id;
  IF next_state='paid' THEN
    UPDATE public.saas_invoices SET status='paid',paid_at=now(),
      calculation_memo=calculation_memo || jsonb_build_object('externalPaymentConfirmation',jsonb_build_object(
        'provider','mercado_pago','orderId',p_order,'receivedCents',p_paid,'confirmedAt',now(),'bankSettlementVerified',false))
      WHERE id=inv.id;
  END IF;
  IF next_state IS DISTINCT FROM a.state THEN
    INSERT INTO public.platform_audit_logs(action,entity_type,entity_id,tenant_id,correlation_id,after_state)
      VALUES('SAAS_CHECKOUT_' || upper(next_state),'saas_invoice_checkouts',a.id::text,a.tenant_id,a.id::text,
        jsonb_build_object('invoiceId',inv.id,'providerOrderId',p_order,'receivedCents',p_paid,'status',p_status));
  END IF;
  RETURN jsonb_build_object('state',next_state);
END $$;

CREATE FUNCTION public.set_saas_checkout_enabled(p_enabled boolean,p_actor uuid,p_user uuid,p_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE public.platform_settings SET external_billing_enabled=p_enabled,updated_by_platform_user_id=p_actor WHERE id='default';
  INSERT INTO public.platform_audit_logs(actor_platform_user_id,actor_user_id,actor_role,action,entity_type,entity_id,correlation_id,after_state)
    VALUES(p_actor,p_user,p_role,'SAAS_CHECKOUT_CONFIG_UPDATED','platform_settings','default',gen_random_uuid()::text,
      jsonb_build_object('enabled',p_enabled));
END $$;
REVOKE ALL ON FUNCTION public.reserve_saas_invoice_checkout(uuid,uuid,uuid,text,text),
 public.observe_saas_invoice_checkout(uuid,text,text,text,text,bigint,bigint,text,text,text),
 public.set_saas_checkout_enabled(boolean,uuid,uuid,text), public.guard_saas_checkout_invoice() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_saas_invoice_checkout(uuid,uuid,uuid,text,text),
 public.observe_saas_invoice_checkout(uuid,text,text,text,text,bigint,bigint,text,text,text),
 public.set_saas_checkout_enabled(boolean,uuid,uuid,text) TO service_role;
