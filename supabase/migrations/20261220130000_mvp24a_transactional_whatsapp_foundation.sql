-- MVP-24A candidate. Migration alone performs no provider provisioning or sends.
CREATE TABLE public.store_whatsapp_preferences (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  events text[] NOT NULL DEFAULT ARRAY['received','accepted','ready_for_pickup','dispatched','delivered','canceled'],
  activated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id,id) ON DELETE CASCADE,
  CHECK (events <@ ARRAY['received','accepted','preparing','ready_for_pickup','dispatched','delivered','canceled','payment_confirmed']::text[]),
  CHECK (array_position(events, NULL) IS NULL AND cardinality(events) <= 8)
);
CREATE TABLE public.order_whatsapp_consents (
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  phone text NOT NULL CHECK (phone ~ '^55[1-9][0-9](9[0-9]{8}|[2-5][0-9]{7})$'),
  policy_version text NOT NULL CHECK (policy_version = 'order-updates-v1'),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id,order_id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES public.orders(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE public.order_whatsapp_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN ('received','accepted','preparing','ready_for_pickup','dispatched','delivered','canceled','payment_confirmed')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','accepted','failed','uncertain','suppressed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,order_id,event),
  FOREIGN KEY (tenant_id,order_id) REFERENCES public.order_whatsapp_consents(tenant_id,order_id) ON DELETE CASCADE
);
CREATE INDEX order_whatsapp_outbox_pending_idx ON public.order_whatsapp_outbox(created_at) WHERE state = 'pending';
ALTER TABLE public.store_whatsapp_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_whatsapp_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_whatsapp_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_whatsapp_preferences, public.order_whatsapp_consents, public.order_whatsapp_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.store_whatsapp_preferences, public.order_whatsapp_consents, public.order_whatsapp_outbox TO service_role;

CREATE FUNCTION public.whatsapp_enqueue_event(p_tenant_id uuid,p_order_id uuid,p_event text)
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO public.order_whatsapp_outbox(tenant_id,order_id,event)
  SELECT c.tenant_id,c.order_id,p_event
  FROM public.order_whatsapp_consents c
  JOIN public.orders o ON o.tenant_id=c.tenant_id AND o.id=c.order_id
  JOIN public.store_whatsapp_preferences s ON s.tenant_id=o.tenant_id AND s.store_id=o.store_id
  WHERE c.tenant_id=p_tenant_id AND c.order_id=p_order_id AND c.revoked_at IS NULL
    AND o.source='storefront' AND s.enabled AND c.granted_at>=s.activated_at AND p_event=ANY(s.events)
  ON CONFLICT (tenant_id,order_id,event) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_enqueue_event(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_enqueue_event(uuid,uuid,text) TO service_role;

-- Keep original order creation logic unchanged. Consent is captured for a new order
-- only, within the transaction, and never re-enabled through idempotent replays.
ALTER FUNCTION public.create_public_order(uuid,uuid,uuid,text,jsonb) RENAME TO create_public_order_before_whatsapp;
REVOKE ALL ON FUNCTION public.create_public_order_before_whatsapp(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.create_public_order(p_tenant_id uuid,p_store_id uuid,p_idempotency_key uuid,p_request_hash text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  phone_number text;
BEGIN
  result := public.create_public_order_before_whatsapp(p_tenant_id,p_store_id,p_idempotency_key,p_request_hash,p_payload - 'whatsappConsent');
  IF result->>'replayed' = 'false' AND p_payload->>'whatsappConsent' = 'order-updates-v1' THEN
    BEGIN
      SELECT CASE WHEN length(o.customer_phone) IN (10,11) THEN '55'||o.customer_phone ELSE o.customer_phone END
        INTO phone_number FROM public.orders o
        JOIN public.store_whatsapp_preferences s ON s.tenant_id=o.tenant_id AND s.store_id=o.store_id AND s.enabled
        WHERE o.tenant_id=p_tenant_id AND o.store_id=p_store_id AND o.id=(result->>'id')::uuid AND o.source='storefront';
      IF phone_number ~ '^55[1-9][0-9](9[0-9]{8}|[2-5][0-9]{7})$' THEN
        INSERT INTO public.order_whatsapp_consents(tenant_id,order_id,phone,policy_version)
        VALUES(p_tenant_id,(result->>'id')::uuid,phone_number,'order-updates-v1');
        PERFORM public.whatsapp_enqueue_event(p_tenant_id,(result->>'id')::uuid,'received');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Optional communication must never roll back a valid order.
      -- Abort the entire consent/outbox subtransaction, fail closed.
      NULL;
    END;
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.create_public_order(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_order(uuid,uuid,uuid,text,jsonb) TO service_role;

CREATE FUNCTION public.whatsapp_order_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE event_name text;
BEGIN
  IF NEW.source <> 'storefront' THEN RETURN NEW; END IF;
  IF NEW.operational_status IS DISTINCT FROM OLD.operational_status THEN
    event_name := CASE NEW.operational_status
      WHEN 'accepted' THEN 'accepted' WHEN 'preparing' THEN 'preparing'
      WHEN 'ready' THEN CASE WHEN NEW.fulfillment_type='pickup' THEN 'ready_for_pickup' END
      WHEN 'dispatched' THEN CASE WHEN NEW.fulfillment_type='delivery' THEN 'dispatched' END
      WHEN 'delivered' THEN 'delivered' WHEN 'canceled' THEN 'canceled' END;
    UPDATE public.order_whatsapp_outbox SET state='suppressed'
      WHERE tenant_id=NEW.tenant_id AND order_id=NEW.id AND state='pending'
        AND (event <> 'payment_confirmed' OR NEW.operational_status='canceled');
    IF event_name IS NOT NULL THEN
      PERFORM public.whatsapp_enqueue_event(NEW.tenant_id,NEW.id,event_name);
    END IF;
  END IF;
  IF NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
    IF NEW.payment_status='paid' AND NEW.operational_status <> 'canceled' THEN
      PERFORM public.whatsapp_enqueue_event(NEW.tenant_id,NEW.id,'payment_confirmed');
    ELSE
      UPDATE public.order_whatsapp_outbox SET state='suppressed' WHERE tenant_id=NEW.tenant_id AND order_id=NEW.id AND state='pending' AND event='payment_confirmed';
    END IF;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN RETURN NEW; -- WhatsApp is optional; never interrupt order handling.
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_order_transition() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER whatsapp_order_transition AFTER UPDATE OF operational_status,payment_status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.whatsapp_order_transition();

CREATE FUNCTION public.whatsapp_revoke_order_consent(p_public_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t uuid; o uuid;
BEGIN
  SELECT tenant_id,id INTO t,o FROM public.orders WHERE public_token=p_public_token AND source='storefront';
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.order_whatsapp_consents SET revoked_at=coalesce(revoked_at,now()) WHERE tenant_id=t AND order_id=o;
  UPDATE public.order_whatsapp_outbox SET state='suppressed' WHERE tenant_id=t AND order_id=o AND state='pending';
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_revoke_order_consent(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_revoke_order_consent(uuid) TO service_role;

CREATE FUNCTION public.whatsapp_store_history(p_tenant_id uuid,p_store_id uuid)
RETURNS TABLE(id uuid,event text,state text,created_at timestamptz,order_number integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.id,w.event,w.state,w.created_at,o.order_number
  FROM public.order_whatsapp_outbox w
  JOIN public.orders o ON o.tenant_id=w.tenant_id AND o.id=w.order_id
  WHERE w.tenant_id=p_tenant_id AND o.store_id=p_store_id
  ORDER BY w.created_at DESC,w.id DESC LIMIT 30;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_store_history(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_store_history(uuid,uuid) TO service_role;

CREATE FUNCTION public.whatsapp_order_consent_active(p_public_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.orders o JOIN public.order_whatsapp_consents c
      ON c.tenant_id=o.tenant_id AND c.order_id=o.id
    WHERE o.public_token=p_public_token AND o.source='storefront' AND c.revoked_at IS NULL
  );
$$;
REVOKE ALL ON FUNCTION public.whatsapp_order_consent_active(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_order_consent_active(uuid) TO service_role;

-- Isolated provider connection per tenant/store. This is still an unapplied
-- candidate; no remote provisioning is performed by the migration.
CREATE TABLE public.store_whatsapp_connections (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  instance_id uuid NOT NULL UNIQUE,
  token_enc text NOT NULL CHECK (length(token_enc) BETWEEN 40 AND 2048),
  provision_state text NOT NULL DEFAULT 'reserved' CHECK (provision_state IN ('reserved','ready','uncertain')),
  operation_lease uuid,
  lease_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,store_id),
  FOREIGN KEY (tenant_id,store_id) REFERENCES public.stores(tenant_id,id) ON DELETE RESTRICT,
  CHECK ((operation_lease IS NULL) = (lease_until IS NULL))
);
ALTER TABLE public.store_whatsapp_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_whatsapp_connections FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.store_whatsapp_connections TO service_role;

CREATE FUNCTION public.whatsapp_claim_connection(
  p_tenant_id uuid,p_store_id uuid,p_operation text,
  p_instance_id uuid,p_token_enc text,p_lease uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  r public.store_whatsapp_connections%ROWTYPE;
  inserted integer := 0;
BEGIN
  IF p_operation NOT IN ('connect','qr','logout') OR p_lease IS NULL THEN
    RAISE EXCEPTION 'invalid whatsapp operation';
  END IF;
  IF p_operation='connect' THEN
    INSERT INTO public.store_whatsapp_connections(tenant_id,store_id,instance_id,token_enc)
    SELECT p_tenant_id,p_store_id,p_instance_id,p_token_enc
    FROM public.stores s WHERE s.tenant_id=p_tenant_id AND s.id=p_store_id AND s.status='active'
    ON CONFLICT (tenant_id,store_id) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
  END IF;
  SELECT c.* INTO r FROM public.store_whatsapp_connections c
  JOIN public.stores s ON s.tenant_id=c.tenant_id AND s.id=c.store_id
  WHERE c.tenant_id=p_tenant_id AND c.store_id=p_store_id AND s.status='active'
  FOR UPDATE OF c;
  IF NOT FOUND OR (r.lease_until IS NOT NULL AND r.lease_until > clock_timestamp()) THEN
    RETURN NULL;
  END IF;
  IF p_operation <> 'connect' AND r.provision_state <> 'ready' THEN RETURN NULL; END IF;
  UPDATE public.store_whatsapp_connections
  SET operation_lease=p_lease,lease_until=clock_timestamp()+interval '90 seconds',updated_at=clock_timestamp()
  WHERE tenant_id=p_tenant_id AND store_id=p_store_id;
  IF p_operation='logout' THEN
    UPDATE public.store_whatsapp_preferences SET enabled=false,activated_at=NULL,updated_at=clock_timestamp()
      WHERE tenant_id=p_tenant_id AND store_id=p_store_id;
    UPDATE public.order_whatsapp_outbox w SET state='suppressed'
      FROM public.orders o WHERE o.tenant_id=w.tenant_id AND o.id=w.order_id
      AND o.tenant_id=p_tenant_id AND o.store_id=p_store_id AND w.state='pending';
  END IF;
  RETURN jsonb_build_object('instance_id',r.instance_id,'token_enc',r.token_enc,
    'provision_state',r.provision_state,'should_create',inserted=1);
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_claim_connection(uuid,uuid,text,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_claim_connection(uuid,uuid,text,uuid,text,uuid) TO service_role;

CREATE FUNCTION public.whatsapp_finish_connection(
  p_tenant_id uuid,p_store_id uuid,p_lease uuid,p_provision_state text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE n integer;
BEGIN
  IF p_provision_state NOT IN ('ready','uncertain') THEN RAISE EXCEPTION 'invalid whatsapp state'; END IF;
  UPDATE public.store_whatsapp_connections
  SET provision_state=p_provision_state,operation_lease=NULL,lease_until=NULL,updated_at=clock_timestamp()
  WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND operation_lease=p_lease
    AND lease_until>clock_timestamp();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n=1;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_finish_connection(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_finish_connection(uuid,uuid,uuid,text) TO service_role;

-- Dispatch is at-most-one application attempt, not guaranteed provider delivery.
ALTER TABLE public.order_whatsapp_outbox
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN provider_message_id text,
  ADD COLUMN finished_at timestamptz,
  ADD CONSTRAINT whatsapp_dispatch_lease_check CHECK (
    (state='sending') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)
    AND ((lease_token IS NULL) = (lease_until IS NULL))),
  ADD CONSTRAINT whatsapp_provider_id_check CHECK (
    (state='accepted') = (provider_message_id IS NOT NULL)
    AND (provider_message_id IS NULL OR provider_message_id ~ '^[A-Za-z0-9_-]{1,160}$'));
CREATE INDEX whatsapp_expired_dispatch_idx ON public.order_whatsapp_outbox(lease_until) WHERE state='sending';

CREATE FUNCTION public.whatsapp_set_preferences(p_tenant_id uuid,p_store_id uuid,p_enabled boolean,p_events text[])
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE c public.store_whatsapp_connections%ROWTYPE;
BEGIN
  -- Serialize activation and logout against the same connection row.
  SELECT * INTO c FROM public.store_whatsapp_connections
    WHERE tenant_id=p_tenant_id AND store_id=p_store_id FOR UPDATE;
  IF p_enabled AND (NOT FOUND OR c.provision_state<>'ready' OR c.operation_lease IS NOT NULL) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id=p_tenant_id AND id=p_store_id AND status='active') THEN RETURN false; END IF;
  INSERT INTO public.store_whatsapp_preferences AS prefs(tenant_id,store_id,enabled,events,activated_at)
    VALUES(p_tenant_id,p_store_id,p_enabled,p_events,CASE WHEN p_enabled THEN clock_timestamp() END)
    ON CONFLICT(tenant_id,store_id) DO UPDATE SET enabled=excluded.enabled,events=excluded.events,
      activated_at=CASE WHEN excluded.enabled AND prefs.enabled THEN prefs.activated_at ELSE excluded.activated_at END,
      updated_at=clock_timestamp();
  UPDATE public.order_whatsapp_outbox w SET state='suppressed'
    FROM public.orders o WHERE o.tenant_id=w.tenant_id AND o.id=w.order_id
    AND o.tenant_id=p_tenant_id AND o.store_id=p_store_id AND w.state='pending'
    AND (NOT p_enabled OR NOT(w.event=ANY(p_events)));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_set_preferences(uuid,uuid,boolean,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_set_preferences(uuid,uuid,boolean,text[]) TO service_role;

CREATE VIEW public.whatsapp_dispatch_eligible WITH (security_invoker=true) AS
 SELECT w.id,w.tenant_id,o.store_id,w.event,w.state,w.created_at,w.lease_token,w.lease_until,
   c.phone,o.order_number,o.public_token,s.name AS store_name,x.instance_id,x.token_enc
 FROM public.order_whatsapp_outbox w
 JOIN public.orders o ON o.tenant_id=w.tenant_id AND o.id=w.order_id
 JOIN public.order_whatsapp_consents c ON c.tenant_id=w.tenant_id AND c.order_id=w.order_id
 JOIN public.store_whatsapp_preferences p ON p.tenant_id=o.tenant_id AND p.store_id=o.store_id
 JOIN public.store_whatsapp_connections x ON x.tenant_id=o.tenant_id AND x.store_id=o.store_id
 JOIN public.stores s ON s.tenant_id=o.tenant_id AND s.id=o.store_id
 JOIN public.tenants t ON t.id=o.tenant_id
 WHERE w.state IN ('pending','sending') AND w.created_at>clock_timestamp()-interval '15 minutes'
 AND o.source='storefront' AND s.status='active' AND t.status='active'
 AND c.revoked_at IS NULL AND c.phone=CASE WHEN length(o.customer_phone) IN (10,11) THEN '55'||o.customer_phone ELSE o.customer_phone END
 AND p.enabled AND c.granted_at>=p.activated_at AND w.event=ANY(p.events)
 AND x.provision_state='ready' AND x.operation_lease IS NULL
 AND (CASE WHEN w.event='payment_confirmed' THEN o.payment_status='paid' AND o.operational_status<>'canceled'
 ELSE w.event=CASE o.operational_status
   WHEN 'pending' THEN 'received' WHEN 'accepted' THEN 'accepted' WHEN 'preparing' THEN 'preparing'
   WHEN 'ready' THEN CASE WHEN o.fulfillment_type='pickup' THEN 'ready_for_pickup' END
   WHEN 'dispatched' THEN CASE WHEN o.fulfillment_type='delivery' THEN 'dispatched' END
   WHEN 'delivered' THEN 'delivered' WHEN 'canceled' THEN 'canceled' END END);
REVOKE ALL ON public.whatsapp_dispatch_eligible FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.whatsapp_dispatch_eligible TO service_role;

CREATE FUNCTION public.whatsapp_claim_next(p_store_ids uuid[],p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE claimed uuid; payload jsonb;
BEGIN
  IF p_lease IS NULL OR coalesce(cardinality(p_store_ids),0)=0 THEN RETURN NULL; END IF;
  -- Expired in-flight work is ambiguous, never reclaimed for sending.
  WITH expired AS (
    SELECT w.id FROM public.order_whatsapp_outbox w JOIN public.orders o ON o.tenant_id=w.tenant_id AND o.id=w.order_id
      WHERE o.store_id=ANY(p_store_ids) AND w.state='sending' AND w.lease_until<=clock_timestamp()
      ORDER BY w.lease_until LIMIT 100 FOR UPDATE OF w SKIP LOCKED
  )
  UPDATE public.order_whatsapp_outbox w SET state='uncertain',lease_token=NULL,lease_until=NULL,finished_at=clock_timestamp()
    FROM expired e WHERE w.id=e.id;
  WITH expired AS (
    SELECT w.id FROM public.order_whatsapp_outbox w JOIN public.orders o ON o.tenant_id=w.tenant_id AND o.id=w.order_id
      WHERE o.store_id=ANY(p_store_ids) AND w.state='pending' AND w.created_at<=clock_timestamp()-interval '15 minutes'
      ORDER BY w.created_at LIMIT 100 FOR UPDATE OF w SKIP LOCKED
  )
  UPDATE public.order_whatsapp_outbox w SET state='suppressed',finished_at=clock_timestamp() FROM expired e WHERE w.id=e.id;
  SELECT w.id INTO claimed FROM public.order_whatsapp_outbox w JOIN public.whatsapp_dispatch_eligible v ON v.id=w.id
    WHERE w.state='pending' AND v.store_id=ANY(p_store_ids)
    ORDER BY w.created_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.order_whatsapp_outbox SET state='sending',lease_token=p_lease,lease_until=clock_timestamp()+interval '90 seconds' WHERE id=claimed;
  SELECT to_jsonb(v) INTO payload FROM public.whatsapp_dispatch_eligible v WHERE v.id=claimed AND v.lease_token=p_lease;
  IF payload IS NULL THEN
    UPDATE public.order_whatsapp_outbox SET state='suppressed',lease_token=NULL,lease_until=NULL,finished_at=clock_timestamp() WHERE id=claimed;
  END IF;
  RETURN payload;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_claim_next(uuid[],uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_claim_next(uuid[],uuid) TO service_role;

CREATE FUNCTION public.whatsapp_dispatch_allowed(p_id uuid,p_lease uuid,p_store_id uuid,p_instance_id uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.whatsapp_dispatch_eligible v WHERE v.id=p_id AND v.lease_token=p_lease
   AND v.store_id=p_store_id AND v.instance_id=p_instance_id AND v.state='sending'
   AND v.lease_until>clock_timestamp());
$$;
REVOKE ALL ON FUNCTION public.whatsapp_dispatch_allowed(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_dispatch_allowed(uuid,uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.whatsapp_finish_message(p_id uuid,p_lease uuid,p_state text,p_provider_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 IF p_state NOT IN ('accepted','failed','uncertain','suppressed') THEN RAISE EXCEPTION 'invalid whatsapp result'; END IF;
 UPDATE public.order_whatsapp_outbox SET state=p_state,provider_message_id=p_provider_id,lease_token=NULL,lease_until=NULL,finished_at=clock_timestamp()
   WHERE id=p_id AND state='sending' AND lease_token=p_lease AND lease_until>clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n=1;
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_finish_message(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_finish_message(uuid,uuid,text,text) TO service_role;
