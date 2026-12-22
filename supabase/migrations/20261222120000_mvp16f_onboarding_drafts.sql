-- Private drafts, removed after successful onboarding or account deletion. Access is mediated by the API and the authenticated identity.
CREATE TABLE public.merchant_onboarding_drafts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object' AND octet_length(draft::text) <= 4096),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_merchant_onboarding_drafts_updated_at ON public.merchant_onboarding_drafts (updated_at);
ALTER TABLE public.merchant_onboarding_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_onboarding_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.merchant_onboarding_drafts TO service_role;

-- The existing RPC remains available to older clients. This wrapper configures only a
-- newly-created store, in the same transaction, never modifying an existing store on retry.
ALTER FUNCTION public.complete_onboarding(jsonb) RENAME TO complete_onboarding_before_setup;
REVOKE ALL ON FUNCTION public.complete_onboarding_before_setup(jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.complete_onboarding(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  uid uuid := auth.uid();
  cfg jsonb := payload->'setup';
  result jsonb;
  tid uuid;
  sid uuid;
  existed boolean;
  delivery boolean;
  pickup boolean;
  cash boolean;
  card boolean;
  pix boolean;
  opening time;
  closing time;
  fee integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'authenticated user required' USING ERRCODE='42501'; END IF;
  IF cfg IS NOT NULL AND (
    public.is_operational_user_eligible(uid) IS NOT TRUE
    OR NOT EXISTS (
      SELECT 1
      FROM auth.users u
      WHERE u.id = uid
        AND NULLIF(pg_catalog.to_jsonb(u)->>'email_confirmed_at', '')::timestamptz IS NOT NULL
        AND NULLIF(pg_catalog.to_jsonb(u)->>'deleted_at', '') IS NULL
        AND (
          NULLIF(pg_catalog.to_jsonb(u)->>'banned_until', '') IS NULL
          OR (pg_catalog.to_jsonb(u)->>'banned_until')::timestamptz <= pg_catalog.clock_timestamp()
        )
    )
  ) THEN
    RAISE EXCEPTION 'onboarding not eligible' USING ERRCODE='42501';
  END IF;
  IF cfg IS NULL THEN
    result := public.complete_onboarding_before_setup(payload);
    DELETE FROM public.merchant_onboarding_drafts WHERE user_id=uid;
    RETURN result;
  END IF;
  IF jsonb_typeof(cfg) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid setup' USING ERRCODE='22023'; END IF;
  delivery := (cfg->>'delivery')::boolean;
  pickup := (cfg->>'pickup')::boolean;
  cash := (cfg->>'cash')::boolean;
  card := (cfg->>'card')::boolean;
  pix := (cfg->>'pix')::boolean;
  opening := (cfg->>'opening')::time;
  closing := (cfg->>'closing')::time;
  IF delivery IS NULL OR pickup IS NULL OR cash IS NULL OR card IS NULL OR pix IS NULL
    OR NOT (delivery OR pickup) OR NOT (cash OR card OR pix)
    OR opening IS NULL OR closing IS NULL OR opening = closing
    OR jsonb_typeof(cfg->'days') IS DISTINCT FROM 'array'
    OR jsonb_array_length(cfg->'days') NOT BETWEEN 1 AND 7
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(cfg->'days') d WHERE d IS NULL OR d !~ '^[0-6]$')
  THEN RAISE EXCEPTION 'invalid setup' USING ERRCODE='22023'; END IF;
  IF delivery THEN
    fee := (cfg->>'feeCents')::integer;
    IF fee IS NULL OR fee NOT BETWEEN 0 AND 100000000
      OR coalesce(length(btrim(cfg->>'neighborhood')),0) NOT BETWEEN 2 AND 100
    THEN RAISE EXCEPTION 'invalid delivery setup' USING ERRCODE='22023'; END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || uid::text, 0));
  SELECT EXISTS (SELECT 1 FROM public.tenant_memberships WHERE user_id=uid AND status='active') INTO existed;
  IF existed AND NOT EXISTS (SELECT 1 FROM public.tenant_memberships m JOIN public.tenants t ON t.id=m.tenant_id
    WHERE m.user_id=uid AND m.status='active' AND t.slug=pg_catalog.btrim(payload#>>'{tenant,slug}'))
  THEN RAISE EXCEPTION 'onboarding already completed' USING ERRCODE='42501'; END IF;
  result := public.complete_onboarding_before_setup(payload - 'setup');
  IF NOT existed THEN
    tid := (result#>>'{tenant,id}')::uuid;
    sid := (result#>>'{store,id}')::uuid;
    UPDATE public.store_order_settings SET delivery_enabled=delivery,pickup_enabled=pickup,
      cash_enabled=cash,card_enabled=card,pix_enabled=pix WHERE tenant_id=tid AND store_id=sid;
    UPDATE public.stores SET settings=coalesce(settings,'{}'::jsonb) ||
      jsonb_build_object('allowDelivery',delivery,'allowTakeout',pickup)
      WHERE tenant_id=tid AND id=sid;
    INSERT INTO public.store_operating_hours(tenant_id,store_id,day_of_week,open_time,close_time,spans_next_day)
      SELECT DISTINCT tid,sid,d::smallint,opening,closing,closing<opening FROM jsonb_array_elements_text(cfg->'days') d;
    UPDATE public.store_operating_status SET schedule_enforced=true WHERE tenant_id=tid AND store_id=sid;
    result := jsonb_set(result,'{store,settings}',(SELECT settings FROM public.stores WHERE id=sid AND tenant_id=tid));
    IF delivery THEN
      INSERT INTO public.delivery_zones(tenant_id,store_id,name,fee_cents) VALUES(tid,sid,btrim(cfg->>'neighborhood'),fee);
      INSERT INTO public.delivery_area_modes(tenant_id,store_id,mode) VALUES(tid,sid,'LEGACY')
        ON CONFLICT (store_id) DO UPDATE SET mode='LEGACY' WHERE public.delivery_area_modes.tenant_id=tid;
    END IF;
  END IF;
  DELETE FROM public.merchant_onboarding_drafts WHERE user_id=uid;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_onboarding(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO authenticated, service_role;

-- Recent merchant signups only; unconfirmed addresses are never exposed. GoTrue-managed
-- columns on auth.users are read via to_jsonb(u) fail-closed so the function works across
-- both bare Postgres bootstrap images and full Self-Hosted GoTrue schemas.
CREATE FUNCTION public.list_merchant_signup_leads(p_offset integer DEFAULT 0)
RETURNS TABLE(id uuid, created_at timestamptz, stage text, email text, business_name text, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.id, u.created_at,
    CASE WHEN NULLIF(uj.j->>'email_confirmed_at', '')::timestamptz IS NULL THEN 'awaiting_confirmation'
         WHEN d.user_id IS NOT NULL THEN 'onboarding_started' ELSE 'awaiting_setup' END,
    CASE WHEN NULLIF(uj.j->>'email_confirmed_at', '')::timestamptz IS NOT NULL
          AND (uj.j->'raw_user_meta_data'->>'merchant_contact_opt_in') = 'true'
         THEN u.email::text ELSE NULL END,
    left(d.draft->>'tenantName', 120), d.updated_at
  FROM auth.users u
  CROSS JOIN LATERAL (SELECT pg_catalog.to_jsonb(u) AS j) uj
  LEFT JOIN public.merchant_onboarding_drafts d ON d.user_id = u.id
  WHERE (uj.j->'raw_user_meta_data'->>'signup_source') = 'merchant-web'
    AND u.created_at >= now() - interval '30 days'
    AND NULLIF(uj.j->>'deleted_at', '') IS NULL
    AND (
      NULLIF(uj.j->>'banned_until', '') IS NULL
      OR (uj.j->>'banned_until')::timestamptz <= pg_catalog.clock_timestamp()
    )
    AND NOT EXISTS (SELECT 1 FROM public.tenant_memberships m WHERE m.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.identity_classifications i WHERE i.auth_user_id = u.id AND i.identity_kind <> 'operational')
    AND NOT EXISTS (SELECT 1 FROM public.platform_users p WHERE p.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.consumer_accounts c WHERE c.auth_user_id = u.id)
  ORDER BY u.created_at DESC, u.id LIMIT 21 OFFSET greatest(0, coalesce(p_offset, 0));
$$;
REVOKE ALL ON FUNCTION public.list_merchant_signup_leads(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_merchant_signup_leads(integer) TO service_role;

-- Serialize with the onboarding transaction. Compare revisions to avoid a stale device
-- silently overwriting a newer draft (including a previously empty draft).
CREATE FUNCTION public.save_merchant_onboarding_draft(p_user_id uuid,p_draft jsonb,p_expected timestamptz)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous_at timestamptz; saved_at timestamptz;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_user_id::text,0));
  IF public.is_operational_user_eligible(p_user_id) IS NOT TRUE
    OR EXISTS(SELECT 1 FROM public.platform_users WHERE user_id=p_user_id AND status<>'revoked')
    OR EXISTS(SELECT 1 FROM public.tenant_memberships WHERE user_id=p_user_id AND status='active')
    OR EXISTS(SELECT 1 FROM public.store_memberships WHERE user_id=p_user_id AND status='active')
  THEN RAISE EXCEPTION 'onboarding draft unavailable' USING ERRCODE='42501'; END IF;
  SELECT updated_at INTO previous_at FROM public.merchant_onboarding_drafts WHERE user_id=p_user_id;
  IF previous_at IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'draft conflict' USING ERRCODE='40001'; END IF;
  saved_at := greatest(clock_timestamp(),coalesce(previous_at + interval '1 microsecond',clock_timestamp()));
  INSERT INTO public.merchant_onboarding_drafts(user_id,draft,updated_at) VALUES(p_user_id,p_draft,saved_at)
    ON CONFLICT (user_id) DO UPDATE SET draft=excluded.draft,updated_at=excluded.updated_at;
  RETURN saved_at;
END;
$$;
REVOKE ALL ON FUNCTION public.save_merchant_onboarding_draft(uuid,jsonb,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_merchant_onboarding_draft(uuid,jsonb,timestamptz) TO service_role;
