-- Native Android transport. No client table access; independent of Web Push flags/queue.
CREATE TABLE IF NOT EXISTS public.native_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL UNIQUE,
  installation_secret_hash text NOT NULL CHECK (installation_secret_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  auth_session_id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL,
  token_ciphertext text NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  active boolean NOT NULL DEFAULT true,
  sound boolean NOT NULL DEFAULT false,
  vibration boolean NOT NULL DEFAULT true,
  categories text[] NOT NULL CHECK (cardinality(categories) BETWEEN 1 AND 6 AND categories <@ ARRAY['order.created','order.canceled','order.ready','courier.arrived_at_store','integration.degraded','integration.recovered']::text[]),
  bound_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS native_push_active_token ON public.native_push_devices(token_hash) WHERE active;
CREATE INDEX IF NOT EXISTS native_push_context ON public.native_push_devices(tenant_id,store_id) WHERE active;
CREATE TABLE IF NOT EXISTS public.native_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.operational_notifications(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.native_push_devices(id) ON DELETE CASCADE,
  generation bigint NOT NULL CHECK (generation > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','skipped','expired','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  lease_token uuid,
  lease_until timestamptz,
  last_code text,
  UNIQUE(notification_id,device_id,generation)
);
CREATE INDEX IF NOT EXISTS native_push_pending ON public.native_push_deliveries(next_attempt_at) WHERE status IN ('pending','processing');
CREATE TABLE IF NOT EXISTS public.native_push_enqueue_state (
  notification_id uuid PRIMARY KEY REFERENCES public.operational_notifications(id) ON DELETE CASCADE,
  completed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.native_push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_push_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_push_enqueue_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_push_devices,public.native_push_deliveries,public.native_push_enqueue_state FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.native_push_devices,public.native_push_deliveries,public.native_push_enqueue_state TO service_role;

CREATE OR REPLACE FUNCTION public.native_push_context_authorized(p_user uuid,p_session uuid,p_tenant uuid,p_store uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT public.is_web_push_session_active(p_user,p_session)
 AND public.is_operational_user_eligible(p_user)
 AND NOT EXISTS(SELECT 1 FROM public.platform_users WHERE user_id=p_user AND status='active')
 AND EXISTS(
  SELECT 1 FROM public.tenant_memberships m
  JOIN public.roles r ON r.id=m.role_id
  JOIN public.tenants t ON t.id=m.tenant_id
  JOIN public.stores s ON s.tenant_id=t.id AND s.id=p_store
  WHERE m.user_id=p_user AND m.tenant_id=p_tenant AND m.status='active' AND t.status='active' AND s.status='active'
  AND r.code IN ('owner','admin','manager','cashier','attendant','kitchen','driver','super_admin')
  AND (r.code IN ('owner','admin') OR EXISTS(SELECT 1 FROM public.store_memberships sm WHERE sm.store_id=p_store AND sm.user_id=p_user AND sm.status='active'))
 );
$$;

CREATE OR REPLACE FUNCTION public.register_native_push_device(
 p_installation uuid,p_secret_hash text,p_expected bigint,p_user uuid,p_session uuid,p_tenant uuid,p_store uuid,
 p_ciphertext text,p_token_hash text,p_categories text[],p_sound boolean,p_vibration boolean
) RETURNS TABLE(id uuid,installation_id uuid,generation bigint,active boolean,sound boolean,vibration boolean,updated_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.native_push_devices;
BEGIN
 -- Global registration lock prevents token/installation swaps from deadlocking across devices.
 PERFORM pg_catalog.pg_advisory_xact_lock(210021);
 IF p_expected IS NULL OR p_expected<0 OR public.native_push_context_authorized(p_user,p_session,p_tenant,p_store) IS NOT TRUE THEN RAISE EXCEPTION 'native_context_forbidden'; END IF;
 SELECT * INTO d FROM public.native_push_devices n WHERE n.installation_id=p_installation FOR UPDATE;
 IF FOUND THEN
  IF d.active AND d.installation_secret_hash=p_secret_hash AND d.generation IN (p_expected,p_expected+1)
   AND d.user_id=p_user AND d.auth_session_id=p_session AND d.tenant_id=p_tenant AND d.store_id=p_store
   AND d.token_hash=p_token_hash AND d.categories=p_categories AND d.sound=p_sound AND d.vibration=p_vibration THEN
   RETURN QUERY SELECT d.id,d.installation_id,d.generation,d.active,d.sound,d.vibration,d.updated_at;
   RETURN;
  END IF;
  IF d.installation_secret_hash<>p_secret_hash OR d.generation<>p_expected THEN RAISE EXCEPTION 'native_generation_conflict'; END IF;
 ELSE
  IF p_expected<>0 THEN RAISE EXCEPTION 'native_generation_conflict'; END IF;
 END IF;
 -- Same FCM token cannot remain bound to another account/installation.
 UPDATE public.native_push_devices n SET active=false,generation=n.generation+1,updated_at=now()
 WHERE n.token_hash=p_token_hash AND n.installation_id<>p_installation AND n.active;
 RETURN QUERY INSERT INTO public.native_push_devices AS n
 (installation_id,installation_secret_hash,user_id,auth_session_id,tenant_id,store_id,token_ciphertext,token_hash,categories,sound,vibration)
 VALUES(p_installation,p_secret_hash,p_user,p_session,p_tenant,p_store,p_ciphertext,p_token_hash,p_categories,p_sound,p_vibration)
 ON CONFLICT ON CONSTRAINT native_push_devices_installation_id_key DO UPDATE SET
 user_id=EXCLUDED.user_id,auth_session_id=EXCLUDED.auth_session_id,tenant_id=EXCLUDED.tenant_id,store_id=EXCLUDED.store_id,
 token_ciphertext=EXCLUDED.token_ciphertext,token_hash=EXCLUDED.token_hash,categories=EXCLUDED.categories,
 sound=EXCLUDED.sound,vibration=EXCLUDED.vibration,active=true,generation=n.generation+1,bound_at=now(),updated_at=now()
 RETURNING n.id,n.installation_id,n.generation,n.active,n.sound,n.vibration,n.updated_at;
END;
$$;

-- Logout recovery uses only a high-entropy installation capability and exact generation.
-- No identity, session, context or commercial data is returned. Replays are idempotent.
CREATE OR REPLACE FUNCTION public.revoke_native_push_capability(p_installation uuid,p_secret_hash text,p_expected bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.native_push_devices;
BEGIN
 SELECT * INTO d FROM public.native_push_devices n WHERE n.installation_id=p_installation FOR UPDATE;
 IF NOT FOUND OR d.installation_secret_hash<>p_secret_hash OR p_expected IS NULL OR p_expected<1 THEN RETURN false; END IF;
 IF NOT d.active AND d.generation=p_expected+1 THEN RETURN true; END IF;
 IF d.generation<>p_expected THEN RETURN false; END IF;
 UPDATE public.native_push_devices SET active=false,generation=generation+1,updated_at=now() WHERE id=d.id;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_native_push_capability(uuid,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_native_push_capability(uuid,text,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_native_push_device(p_user uuid,p_installation uuid,p_secret_hash text,p_expected bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g bigint;
BEGIN
 UPDATE public.native_push_devices n SET active=false,generation=n.generation+1,updated_at=now()
 WHERE n.user_id=p_user AND n.installation_id=p_installation AND n.installation_secret_hash=p_secret_hash
 AND n.generation=p_expected RETURNING n.generation INTO g;
 RETURN g;
END;
$$;

-- No trigger in order transactions: failure cannot block order creation. Each recovery batch
-- commits deliveries and its checkpoint together; rollback leaves the source eligible for recovery.
CREATE OR REPLACE FUNCTION public.enqueue_native_push_batch()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n record; total integer:=0;
BEGIN
 IF NOT pg_catalog.pg_try_advisory_xact_lock(210022) THEN RETURN 0; END IF;
 FOR n IN SELECT o.* FROM public.operational_notifications o
 LEFT JOIN public.native_push_enqueue_state e ON e.notification_id=o.id
 WHERE e.notification_id IS NULL AND o.created_at>now()-interval '15 minutes'
 ORDER BY o.created_at,o.id LIMIT 200
 LOOP
  INSERT INTO public.native_push_deliveries(notification_id,device_id,generation,expires_at)
  SELECT n.id,d.id,d.generation,LEAST(n.created_at+interval '15 minutes',COALESCE(n.expires_at,n.created_at+interval '15 minutes'))
  FROM public.native_push_devices d
  WHERE d.active AND d.tenant_id=n.tenant_id AND d.store_id=n.store_id
  AND d.bound_at<=n.created_at AND n.event_type=ANY(d.categories)
  ON CONFLICT DO NOTHING;
  INSERT INTO public.native_push_enqueue_state(notification_id) VALUES(n.id) ON CONFLICT DO NOTHING;
  total:=total+1;
 END LOOP;
 RETURN total;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_native_push_batch()
RETURNS SETOF public.native_push_deliveries LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 UPDATE public.native_push_deliveries SET status='expired',lease_token=NULL,lease_until=NULL
 WHERE status IN ('pending','processing') AND (expires_at<=now() OR attempts>=5 AND COALESCE(lease_until,next_attempt_at)<=now());
 RETURN QUERY WITH candidates AS (
  SELECT id FROM public.native_push_deliveries WHERE expires_at>now() AND attempts<5
  AND (status='pending' AND next_attempt_at<=now() OR status='processing' AND lease_until<=now())
  ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 5
 ) UPDATE public.native_push_deliveries d SET status='processing',attempts=d.attempts+1,
 lease_token=gen_random_uuid(),lease_until=now()+interval '60 seconds'
 FROM candidates c WHERE d.id=c.id RETURNING d.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.native_push_ready(p_id uuid,p_lease uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT EXISTS(SELECT 1 FROM public.native_push_deliveries q
 JOIN public.native_push_devices d ON d.id=q.device_id AND d.generation=q.generation AND d.active
 JOIN public.operational_notifications n ON n.id=q.notification_id AND n.tenant_id=d.tenant_id AND n.store_id=d.store_id
 WHERE q.id=p_id AND q.lease_token=p_lease AND q.status='processing' AND q.lease_until>now()+interval '7 seconds'
 AND q.expires_at>now() AND (n.expires_at IS NULL OR n.expires_at>now())
 AND public.native_push_context_authorized(d.user_id,d.auth_session_id,d.tenant_id,d.store_id));
$$;

CREATE OR REPLACE FUNCTION public.finish_native_push_delivery(p_id uuid,p_lease uuid,p_status text,p_code text,p_invalid boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE q public.native_push_deliveries;
BEGIN
 IF p_status NOT IN ('sent','skipped','pending','failed') THEN RAISE EXCEPTION 'invalid_status'; END IF;
 SELECT * INTO q FROM public.native_push_deliveries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR q.status<>'processing' OR p_lease IS NULL OR q.lease_token IS DISTINCT FROM p_lease OR q.lease_until IS NULL OR q.lease_until<=now() THEN RETURN false; END IF;
 -- A late completion cannot mutate a newly registered device or report its delivery as sent.
 IF NOT EXISTS(SELECT 1 FROM public.native_push_devices d WHERE d.id=q.device_id AND d.generation=q.generation AND d.active) THEN p_status:='skipped'; p_invalid:=false; END IF;
 UPDATE public.native_push_deliveries SET status=CASE WHEN p_status='pending' AND attempts>=5 THEN 'failed' ELSE p_status END,
 next_attempt_at=now()+pg_catalog.make_interval(secs=>LEAST(300,5*(2^q.attempts)::integer)),
 last_code=left(p_code,64),lease_token=NULL,lease_until=NULL WHERE id=p_id;
 IF p_invalid THEN UPDATE public.native_push_devices SET active=false,generation=generation+1,updated_at=now() WHERE id=q.device_id AND generation=q.generation; END IF;
 RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.native_push_context_authorized(uuid,uuid,uuid,uuid), public.register_native_push_device(uuid,text,bigint,uuid,uuid,uuid,uuid,text,text,text[],boolean,boolean), public.revoke_native_push_device(uuid,uuid,text,bigint), public.enqueue_native_push_batch(),public.claim_native_push_batch(),public.native_push_ready(uuid,uuid),public.finish_native_push_delivery(uuid,uuid,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.native_push_context_authorized(uuid,uuid,uuid,uuid), public.register_native_push_device(uuid,text,bigint,uuid,uuid,uuid,uuid,text,text,text[],boolean,boolean), public.revoke_native_push_device(uuid,uuid,text,bigint), public.enqueue_native_push_batch(),public.claim_native_push_batch(),public.native_push_ready(uuid,uuid),public.finish_native_push_delivery(uuid,uuid,text,text,boolean) TO service_role;

-- Initial manual print returns the existing authoritative job. Retry and intentional reprint remain separate.
CREATE OR REPLACE FUNCTION public.enqueue_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_printer_id uuid,
  p_order_id uuid,
  p_cash_session_id uuid,
  p_destination text,
  p_document_type text,
  p_paper_width text,
  p_trigger_source text,
  p_is_reprint boolean,
  p_reprint_of_job_id uuid,
  p_reprint_sequence integer,
  p_copies integer,
  p_idempotency_key text,
  p_max_attempts integer,
  p_rendered_text text,
  p_escpos_payload_base64 text,
  p_payload_sha256 text,
  p_actor_user_id uuid DEFAULT NULL,
  p_event_details jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.print_jobs%ROWTYPE;
  v_inserted public.print_jobs%ROWTYPE;
  v_printer_active boolean;
  v_now timestamptz := now();
BEGIN
  -- Share this lock across initial web/mobile requests and automatic enqueue.
  IF p_order_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant_id::text || p_store_id::text || p_order_id::text || p_printer_id::text,21));
  END IF;
  SELECT is_active
    INTO v_printer_active
  FROM public.store_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_printer_id;

  IF v_printer_active IS NULL THEN
    RAISE EXCEPTION 'printer_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_printer_active THEN
    RAISE EXCEPTION 'printer_inactive' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (idempotency_key = p_idempotency_key OR (p_trigger_source='manual' AND NOT COALESCE(p_is_reprint,false) AND p_order_id IS NOT NULL AND order_id=p_order_id AND printer_id=p_printer_id AND document_type=p_document_type AND NOT is_reprint))
  ORDER BY created_at ASC LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'jobId', v_existing.id,
      'status', v_existing.status,
      'isReprint', v_existing.is_reprint,
      'reprintSequence', v_existing.reprint_sequence
    );
  END IF;

  INSERT INTO public.print_jobs (
    tenant_id,
    store_id,
    printer_id,
    order_id,
    cash_session_id,
    destination,
    document_type,
    paper_width,
    trigger_source,
    is_reprint,
    reprint_sequence,
    reprint_of_job_id,
    copies,
    idempotency_key,
    status,
    delivery_confirmation,
    max_attempts,
    rendered_text,
    escpos_payload_base64,
    payload_sha256,
    requested_by_user_id,
    created_at,
    updated_at
  ) VALUES (
    p_tenant_id,
    p_store_id,
    p_printer_id,
    p_order_id,
    p_cash_session_id,
    p_destination,
    p_document_type,
    p_paper_width,
    p_trigger_source,
    COALESCE(p_is_reprint, false),
    COALESCE(p_reprint_sequence, 0),
    p_reprint_of_job_id,
    LEAST(GREATEST(COALESCE(p_copies, 1), 1), 5),
    p_idempotency_key,
    'pending',
    'none',
    LEAST(GREATEST(COALESCE(p_max_attempts, 3), 1), 10),
    p_rendered_text,
    p_escpos_payload_base64,
    p_payload_sha256,
    p_actor_user_id,
    v_now,
    v_now
  )
  ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_inserted;

  IF v_inserted.id IS NULL THEN
    SELECT *
      INTO v_existing
    FROM public.print_jobs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND idempotency_key = p_idempotency_key;

    RETURN jsonb_build_object(
      'replayed', true,
      'jobId', v_existing.id,
      'status', v_existing.status,
      'isReprint', v_existing.is_reprint,
      'reprintSequence', v_existing.reprint_sequence
    );
  END IF;

  INSERT INTO public.print_job_events (
    tenant_id,
    store_id,
    job_id,
    printer_id,
    actor_user_id,
    event_type,
    status_before,
    status_after,
    delivery_confirmation,
    details,
    created_at
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_inserted.id,
    p_printer_id,
    p_actor_user_id,
    CASE WHEN COALESCE(p_is_reprint, false) THEN 'reprinted_queued' ELSE 'queued' END,
    NULL,
    'pending',
    'none',
    COALESCE(p_event_details, '{}'::jsonb) || jsonb_build_object(
      'triggerSource', p_trigger_source,
      'documentType', p_document_type,
      'isReprint', COALESCE(p_is_reprint, false),
      'reprintSequence', COALESCE(p_reprint_sequence, 0)
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'jobId', v_inserted.id,
    'status', v_inserted.status,
    'isReprint', v_inserted.is_reprint,
    'reprintSequence', v_inserted.reprint_sequence
  );
END;
$$;
