-- MVP-15B.3-B - DESIGN PROPOSAL ONLY. NOT IN ACTIVE MIGRATIONS.
-- To activate, generate a numbered migration through the project's Supabase CLI,
-- test on disposable PostgreSQL 17, review role grants and explicitly authorize DEV.
-- No catalog write, session token, handoff or privilege elevation is implemented.
BEGIN;

CREATE TABLE public.support_assistance_edit_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  requested_by_platform_user_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT,
  client_request_id uuid NOT NULL,
  ticket_id uuid NULL REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  impact_scope text NOT NULL DEFAULT 'tenant_shared_catalog'
    CHECK (impact_scope = 'tenant_shared_catalog'),
  requested_actions text[] NOT NULL CHECK (cardinality(requested_actions) BETWEEN 1 AND 12),
  requested_duration_minutes integer NOT NULL CHECK (requested_duration_minutes BETWEEN 5 AND 30),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 500),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','revoked','expired')),
  approved_actions text[] NULL CHECK (approved_actions IS NULL OR cardinality(approved_actions) BETWEEN 1 AND 12),
  approved_duration_minutes integer NULL CHECK (approved_duration_minutes IS NULL OR approved_duration_minutes BETWEEN 5 AND 30),
  approved_by_tenant_user_id uuid NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  tenant_shared_catalog_impact_acknowledged boolean NOT NULL DEFAULT false,
  decision_reason text NULL,
  approved_at timestamptz NULL,
  decision_at timestamptz NULL,
  expires_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT assisted_edit_store_fk FOREIGN KEY(tenant_id,store_id)
    REFERENCES public.stores(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT assisted_edit_client_idempotent UNIQUE (requested_by_platform_user_id, client_request_id),
  CHECK (approved_actions IS NULL OR approved_actions <@ requested_actions),
  CHECK (approved_duration_minutes IS NULL OR approved_duration_minutes <= requested_duration_minutes),
  CHECK (
    status <> 'approved' OR (
      approved_at IS NOT NULL AND approved_by_tenant_user_id IS NOT NULL
      AND approved_actions IS NOT NULL AND approved_duration_minutes IS NOT NULL
      AND tenant_shared_catalog_impact_acknowledged AND expires_at IS NOT NULL
      AND expires_at <= approved_at + interval '30 minutes'
      AND expires_at > approved_at
    )
  ),
  CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);
CREATE INDEX assisted_edit_tenant_idx
 ON public.support_assistance_edit_requests(tenant_id,created_at DESC);
CREATE INDEX assisted_edit_platform_idx
 ON public.support_assistance_edit_requests(requested_by_platform_user_id,created_at DESC);
ALTER TABLE public.support_assistance_edit_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_assistance_edit_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.support_assistance_edit_requests TO service_role;

-- RPC is the ONLY writer: role grants on tables deliberately omit INSERT/UPDATE.
-- RPC functions execute as owner with explicit grants, are searched in empty path,
-- and recheck actors and tenant/role at the DB boundary.
CREATE FUNCTION public.request_assisted_catalog_edit_atomic(
  p_actor_platform_user_id uuid,p_tenant_id uuid,p_store_id uuid,p_ticket_id uuid,
  p_reason text,p_actions text[],p_duration_minutes integer,p_client_request_id uuid,
  p_correlation_id text
)
RETURNS TABLE(request_id uuid,request_state text,request_created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor public.platform_users%ROWTYPE;
  v_row public.support_assistance_edit_requests%ROWTYPE;
  v_allowed constant text[] := ARRAY[
    'catalog.category.create','catalog.category.update','catalog.product.create',
    'catalog.product.update','catalog.variant.create','catalog.variant.update',
    'catalog.modifier_group.create','catalog.modifier_group.update',
    'catalog.modifier_option.create','catalog.modifier_option.update',
    'catalog.image.upload','catalog.image.remove'
  ]::text[];
  v_new boolean := false;
BEGIN
  IF p_actor_platform_user_id IS NULL OR p_tenant_id IS NULL OR p_store_id IS NULL
    OR p_client_request_id IS NULL OR p_reason IS NULL
    OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 500
    OR p_duration_minutes NOT BETWEEN 5 AND 30
    OR p_actions IS NULL OR cardinality(p_actions) NOT BETWEEN 1 AND 12
    OR NOT p_actions <@ v_allowed
    OR (SELECT count(DISTINCT v) FROM unnest(p_actions) v) <> cardinality(p_actions)
    OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
  THEN RAISE EXCEPTION 'assisted_catalog_request_invalid' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_actor FROM public.platform_users
    WHERE id=p_actor_platform_user_id AND status='active' AND role='platform_owner';
  IF NOT FOUND THEN RAISE EXCEPTION 'platform_actor_denied' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=p_tenant_id AND status='active') OR
     NOT EXISTS(SELECT 1 FROM public.stores
       WHERE tenant_id=p_tenant_id AND id=p_store_id AND status='active')
  THEN RAISE EXCEPTION 'assisted_catalog_target_invalid' USING ERRCODE='42501'; END IF;
  IF p_ticket_id IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM public.support_tickets
     WHERE id=p_ticket_id AND tenant_id=p_tenant_id AND (store_id IS NULL OR store_id=p_store_id)
  ) THEN RAISE EXCEPTION 'ticket_not_in_scope' USING ERRCODE='42501'; END IF;

  INSERT INTO public.support_assistance_edit_requests(
    tenant_id,store_id,requested_by_platform_user_id,client_request_id,ticket_id,
    requested_actions,requested_duration_minutes,reason
  ) VALUES(
    p_tenant_id,p_store_id,p_actor_platform_user_id,p_client_request_id,p_ticket_id,
    p_actions,p_duration_minutes,btrim(p_reason)
  ) ON CONFLICT (requested_by_platform_user_id,client_request_id) DO NOTHING
  RETURNING * INTO v_row;
  v_new := FOUND;
  IF NOT v_new THEN
    SELECT * INTO v_row FROM public.support_assistance_edit_requests
      WHERE requested_by_platform_user_id=p_actor_platform_user_id
      AND client_request_id=p_client_request_id;
    IF NOT FOUND OR v_row.tenant_id IS DISTINCT FROM p_tenant_id
      OR v_row.store_id IS DISTINCT FROM p_store_id
      OR v_row.ticket_id IS DISTINCT FROM p_ticket_id
      OR v_row.requested_actions IS DISTINCT FROM p_actions
      OR v_row.requested_duration_minutes IS DISTINCT FROM p_duration_minutes
      OR v_row.reason IS DISTINCT FROM btrim(p_reason)
    THEN RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505'; END IF;
  ELSE
    INSERT INTO public.platform_audit_logs(
      actor_platform_user_id,actor_user_id,actor_role,action,entity_type,
      entity_id,tenant_id,store_id,correlation_id,reason,after_state
    ) VALUES(
      v_actor.id,v_actor.user_id,v_actor.role,'ASSISTED_CATALOG_EDIT_REQUESTED',
      'support_assistance_edit_requests',v_row.id::text,p_tenant_id,p_store_id,
      p_correlation_id,v_row.reason,
      jsonb_build_object('actions',p_actions,'durationMinutes',p_duration_minutes,
        'impactScope','tenant_shared_catalog')
    );
  END IF;
  RETURN QUERY SELECT v_row.id,v_row.status,v_row.created_at;
END;
$$;

CREATE FUNCTION public.decide_assisted_catalog_edit_atomic(
 p_request_id uuid,p_tenant_id uuid,p_actor_user_id uuid,p_decision text,
 p_approved_actions text[],p_duration_minutes integer,p_acknowledged boolean,
 p_reason text,p_correlation_id text
)
RETURNS TABLE(request_id uuid,request_state text,decision_timestamp timestamptz,grant_expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
 v_row public.support_assistance_edit_requests%ROWTYPE;
 v_role text;
 v_now timestamptz := clock_timestamp();
BEGIN
 IF p_request_id IS NULL OR p_tenant_id IS NULL OR p_actor_user_id IS NULL
   OR p_decision NOT IN ('approve','reject') OR p_decision IS NULL
   OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
 THEN RAISE EXCEPTION 'invalid_assisted_edit_decision' USING ERRCODE='22023'; END IF;

 SELECT * INTO v_row FROM public.support_assistance_edit_requests
 WHERE id=p_request_id AND tenant_id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR v_row.status <> 'pending' OR
   v_row.created_at < v_now - interval '24 hours'
 THEN RAISE EXCEPTION 'assisted_edit_request_unavailable' USING ERRCODE='42501'; END IF;

 SELECT r.code INTO v_role FROM public.tenant_memberships tm
 JOIN public.roles r ON r.id=tm.role_id
 WHERE tm.user_id=p_actor_user_id AND tm.tenant_id=p_tenant_id AND tm.status='active'
 AND r.code IN ('owner','admin');
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.tenants
    WHERE id=p_tenant_id AND status='active') OR NOT EXISTS(
      SELECT 1 FROM public.stores WHERE tenant_id=p_tenant_id
      AND id=v_row.store_id AND status='active')
 THEN RAISE EXCEPTION 'tenant_approver_denied' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.platform_users
            WHERE id=v_row.requested_by_platform_user_id AND user_id=p_actor_user_id)
 THEN RAISE EXCEPTION 'platform_self_approval_denied' USING ERRCODE='42501'; END IF;
 IF p_decision='approve' THEN
   IF p_acknowledged IS DISTINCT FROM true
     OR p_approved_actions IS NULL OR cardinality(p_approved_actions) < 1
     OR NOT p_approved_actions <@ v_row.requested_actions
     OR (SELECT count(DISTINCT v) FROM unnest(p_approved_actions) v) <> cardinality(p_approved_actions)
     OR p_duration_minutes NOT BETWEEN 5 AND v_row.requested_duration_minutes
   THEN RAISE EXCEPTION 'approval_scope_invalid' USING ERRCODE='22023'; END IF;
   UPDATE public.support_assistance_edit_requests
    SET status='approved',approved_actions=p_approved_actions,
      approved_duration_minutes=p_duration_minutes,
      approved_by_tenant_user_id=p_actor_user_id,
      tenant_shared_catalog_impact_acknowledged=true,
      approved_at=v_now,decision_at=v_now,
      expires_at=v_now+make_interval(mins=>p_duration_minutes),updated_at=v_now
    WHERE id=p_request_id RETURNING * INTO v_row;
 ELSE
   IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 500
     OR p_approved_actions IS NOT NULL OR p_duration_minutes IS NOT NULL
     OR p_acknowledged IS NOT NULL
   THEN RAISE EXCEPTION 'rejection_invalid' USING ERRCODE='22023'; END IF;
   UPDATE public.support_assistance_edit_requests
     SET status='rejected',approved_by_tenant_user_id=p_actor_user_id,
       decision_reason=btrim(p_reason),decision_at=v_now,updated_at=v_now
     WHERE id=p_request_id RETURNING * INTO v_row;
 END IF;

 INSERT INTO public.platform_audit_logs(
   actor_platform_user_id,actor_user_id,actor_role,action,entity_type,
   entity_id,tenant_id,store_id,correlation_id,reason,after_state
 ) VALUES(
   v_row.requested_by_platform_user_id,p_actor_user_id,v_role,
   CASE WHEN p_decision='approve' THEN 'ASSISTED_CATALOG_EDIT_APPROVED'
        ELSE 'ASSISTED_CATALOG_EDIT_REJECTED' END,
   'support_assistance_edit_requests',v_row.id::text,v_row.tenant_id,v_row.store_id,
   p_correlation_id,coalesce(v_row.decision_reason,'Consentimento explícito do lojista'),
   jsonb_build_object('actions',v_row.approved_actions,'durationMinutes',
     v_row.approved_duration_minutes,'impactAcknowledged',v_row.tenant_shared_catalog_impact_acknowledged)
 );
 RETURN QUERY SELECT v_row.id,v_row.status,v_row.decision_at,v_row.expires_at;
END;
$$;

CREATE FUNCTION public.revoke_assisted_catalog_edit_atomic(
 p_request_id uuid,p_tenant_id uuid,p_actor_user_id uuid,p_reason text,p_correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
 v_row public.support_assistance_edit_requests%ROWTYPE;
 v_role text;
 v_now timestamptz := clock_timestamp();
BEGIN
 IF p_request_id IS NULL OR p_tenant_id IS NULL OR p_actor_user_id IS NULL
    OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 500
    OR p_correlation_id IS NULL OR char_length(btrim(p_correlation_id)) NOT BETWEEN 1 AND 120
 THEN RAISE EXCEPTION 'invalid_revocation' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_row FROM public.support_assistance_edit_requests
   WHERE id=p_request_id AND tenant_id=p_tenant_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found' USING ERRCODE='42501'; END IF;
 SELECT r.code INTO v_role FROM public.tenant_memberships tm
   JOIN public.roles r ON r.id=tm.role_id
   WHERE tm.user_id=p_actor_user_id AND tm.tenant_id=p_tenant_id
     AND tm.status='active' AND r.code IN ('owner','admin');
 IF NOT FOUND THEN RAISE EXCEPTION 'revocation_denied' USING ERRCODE='42501'; END IF;
 IF v_row.status='revoked' THEN RETURN true; END IF;
 IF v_row.status NOT IN ('pending','approved') THEN
    RAISE EXCEPTION 'request_not_revocable' USING ERRCODE='42501'; END IF;
 UPDATE public.support_assistance_edit_requests
   SET status='revoked',revoked_at=v_now,updated_at=v_now,decision_reason=btrim(p_reason)
   WHERE id=p_request_id;
 INSERT INTO public.platform_audit_logs(
   actor_platform_user_id,actor_user_id,actor_role,action,entity_type,
   entity_id,tenant_id,store_id,correlation_id,reason,after_state
 ) VALUES(
   v_row.requested_by_platform_user_id,p_actor_user_id,v_role,
   'ASSISTED_CATALOG_EDIT_REVOKED','support_assistance_edit_requests',
   v_row.id::text,v_row.tenant_id,v_row.store_id,p_correlation_id,btrim(p_reason),
   jsonb_build_object('previousStatus',v_row.status,'status','revoked')
 );
 RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.request_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,uuid,text,text[],integer,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.decide_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,text,text[],integer,boolean,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.revoke_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,uuid,text,text[],integer,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,text,text[],integer,boolean,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_assisted_catalog_edit_atomic(
  uuid,uuid,uuid,text,text) TO service_role;

-- No session minting or catalog write exists in this migration.
COMMIT;
