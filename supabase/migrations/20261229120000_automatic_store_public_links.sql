-- Automatic short links: reserve the canonical slug in the same transaction as store creation.
-- Existing stores, historical aliases and migration #92 remain untouched.

CREATE OR REPLACE FUNCTION public.allocate_store_public_slug(p_base text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base text;
  v_candidate text;
  v_suffix text;
  v_attempt integer;
BEGIN
  v_base := btrim(regexp_replace(lower(coalesce(p_base, '')), '[^a-z0-9]+', '-', 'g'), '-');
  v_base := rtrim(left(v_base, 40), '-');
  IF char_length(v_base) < 3 OR public.is_reserved_public_slug(v_base) THEN
    v_base := 'loja' || CASE WHEN v_base = '' THEN '' ELSE '-' || v_base END;
  END IF;
  v_base := rtrim(left(v_base, 40), '-');

  FOR v_attempt IN 1..40 LOOP
    v_suffix := CASE WHEN v_attempt = 1 THEN ''
      WHEN v_attempt <= 20 THEN '-' || v_attempt::text
      ELSE '-' || replace(gen_random_uuid()::text, '-', '') END;
    v_candidate := rtrim(left(v_base, 40 - char_length(v_suffix)), '-') || v_suffix;
    IF public.is_reserved_public_slug(v_candidate) THEN CONTINUE; END IF;

    -- Share the exact lock namespace used by claim_store_public_slug.
    -- Try rather than wait: a concurrent reservation can use the next candidate.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('store-public-slug:' || v_candidate, 0)) THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE public_slug = v_candidate)
      AND NOT EXISTS (SELECT 1 FROM public.store_public_slug_history WHERE slug = v_candidate) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;

  -- Roll back the creation instead of allowing a new store without a short link.
  RAISE EXCEPTION 'public_slug_allocation_failed' USING ERRCODE = 'PT409';
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_store_public_slug(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_store_public_slug()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hist_store uuid;
  v_tenant_slug text;
  v_base text;
BEGIN
  IF NEW.public_slug IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      SELECT slug INTO v_tenant_slug FROM public.tenants WHERE id = NEW.tenant_id;
      v_base := coalesce(v_tenant_slug, NEW.slug);
      IF EXISTS (SELECT 1 FROM public.stores WHERE tenant_id = NEW.tenant_id)
        AND NEW.slug <> v_base THEN
        v_base := v_base || '-' || NEW.slug;
      END IF;
      NEW.public_slug := public.allocate_store_public_slug(v_base);
    ELSIF OLD.public_slug IS NOT NULL THEN
      RAISE EXCEPTION 'public_slug_required' USING ERRCODE = '22023';
    ELSE
      -- Legacy rows remain valid; never rewrite them implicitly.
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.public_slug <> lower(btrim(NEW.public_slug)) THEN
    RAISE EXCEPTION 'public_slug_invalid_format' USING ERRCODE = '22023';
  END IF;

  IF public.is_reserved_public_slug(NEW.public_slug) THEN
    RAISE EXCEPTION 'public_slug_reserved' USING ERRCODE = '22023';
  END IF;

  -- Serialize direct writes with claims and automatic allocation.
  PERFORM pg_advisory_xact_lock(hashtextextended('store-public-slug:' || NEW.public_slug, 0));

  SELECT h.store_id
    INTO v_hist_store
    FROM public.store_public_slug_history h
   WHERE h.slug = NEW.public_slug;

  IF v_hist_store IS NOT NULL AND v_hist_store <> NEW.id THEN
    RAISE EXCEPTION 'public_slug_reserved_by_other_store' USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.guard_store_public_slug() FROM PUBLIC, anon, authenticated;

-- Keep the existing authenticated onboarding stack and active-plan logic intact.
-- The private implementation now reserves the desired or generated short link atomically.
CREATE OR REPLACE FUNCTION public.complete_onboarding_unchecked(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_email TEXT := auth.jwt() ->> 'email';
  v_full_name TEXT := COALESCE(auth.jwt() -> 'user_metadata' ->> 'full_name', split_part(COALESCE(auth.jwt() ->> 'email', ''), '@', 1));
  v_tenant public.tenants%ROWTYPE;
  v_store public.stores%ROWTYPE;
  v_owner_role UUID;
  v_starter_plan UUID;
  v_tenant_name TEXT := pg_catalog.btrim(payload #>> '{tenant,name}');
  v_tenant_slug TEXT := pg_catalog.btrim(payload #>> '{tenant,slug}');
  v_store_name TEXT := pg_catalog.btrim(payload #>> '{store,name}');
  v_store_slug TEXT := pg_catalog.btrim(payload #>> '{store,slug}');
  v_store_phone TEXT := pg_catalog.btrim(payload #>> '{store,phone}');
  v_preferred_public_slug TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(payload #>> '{store,publicSlug}')), '');
BEGIN
  IF v_user_id IS NULL OR v_email IS NULL THEN
    RAISE EXCEPTION 'authenticated user required' USING ERRCODE = '42501';
  END IF;
  IF v_tenant_name IS NULL OR v_tenant_slug !~ '^[a-z0-9-]{2,}$'
    OR v_store_name IS NULL OR v_store_slug !~ '^[a-z0-9-]{2,}$'
    OR v_store_phone IS NULL OR pg_catalog.length(v_store_phone) < 8 THEN
    RAISE EXCEPTION 'invalid onboarding payload' USING ERRCODE = '22023';
  END IF;

  -- Retry-safe: a repeated submission returns the organization already created by this user.
  SELECT t.* INTO v_tenant
  FROM public.tenants t JOIN public.tenant_memberships tm ON tm.tenant_id = t.id
  WHERE tm.user_id = v_user_id AND tm.status = 'active' AND t.slug = v_tenant_slug
  LIMIT 1;
  IF FOUND THEN
    SELECT * INTO v_store FROM public.stores WHERE tenant_id = v_tenant.id ORDER BY created_at LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'document', v_tenant.document, 'status', v_tenant.status, 'createdAt', v_tenant.created_at, 'updatedAt', v_tenant.updated_at),
        'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'publicSlug', v_store.public_slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at),
        'role', 'owner'
      );
    END IF;
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  VALUES (v_user_id, v_email, COALESCE(NULLIF(v_full_name, ''), split_part(v_email, '@', 1)))
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name;

  SELECT id INTO v_owner_role FROM public.roles WHERE code = 'owner';
  IF v_owner_role IS NULL THEN
    RAISE EXCEPTION 'platform seed data is missing';
  END IF;

  -- Pick an active plan with a live monthly plan_version:
  -- 1) Prefer 'starter' if it is still active and has a live monthly version (backward compatibility);
  -- 2) Otherwise prefer the latest active public monthly plan (e.g. 'plano_faturamento' in PROD);
  -- 3) Finally fall back to any active plan with a live monthly version.
  SELECT p.id INTO v_starter_plan
  FROM public.plans p
  JOIN public.plan_versions v ON v.plan_id = p.id
  WHERE p.is_active = true
    AND v.status = 'active'
    AND v.billing_cycle = 'monthly'
    AND v.effective_from <= pg_catalog.statement_timestamp()
  ORDER BY
    (p.code = 'starter') DESC,
    v.is_public DESC,
    v.effective_from DESC,
    v.created_at ASC,
    p.id ASC
  LIMIT 1;

  IF v_starter_plan IS NULL THEN
    RAISE EXCEPTION 'onboarding_active_plan_unavailable' USING ERRCODE = 'PT409';
  END IF;

  INSERT INTO public.tenants (name, slug, document) VALUES (v_tenant_name, v_tenant_slug, NULLIF(payload #>> '{tenant,document}', '')) RETURNING * INTO v_tenant;
  INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status) VALUES (v_tenant.id, v_user_id, v_owner_role, 'active');
  INSERT INTO public.stores (tenant_id, name, slug, public_slug, phone, document, address, settings) VALUES (v_tenant.id, v_store_name, v_store_slug, public.allocate_store_public_slug(COALESCE(v_preferred_public_slug, v_tenant_slug)), v_store_phone, NULLIF(payload #>> '{store,document}', ''), COALESCE(payload #> '{store,address}', '{}'::jsonb), COALESCE(payload #> '{store,settings}', '{"currency":"BRL","timezone":"America/Sao_Paulo","allowDelivery":true,"allowTakeout":true}'::jsonb)) RETURNING * INTO v_store;
  INSERT INTO public.store_memberships (store_id, user_id, role_id, status) VALUES (v_store.id, v_user_id, v_owner_role, 'active');
  INSERT INTO public.subscriptions (tenant_id, plan_id, status) VALUES (v_tenant.id, v_starter_plan, 'active');
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_values) VALUES (v_tenant.id, v_user_id, 'TENANT_ONBOARDING_COMPLETED', 'tenants', v_tenant.id, jsonb_build_object('tenantName', v_tenant.name, 'storeName', v_store.name));

  RETURN jsonb_build_object(
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'document', v_tenant.document, 'status', v_tenant.status, 'createdAt', v_tenant.created_at, 'updatedAt', v_tenant.updated_at),
    'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'publicSlug', v_store.public_slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at),
    'role', 'owner'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_onboarding_unchecked(jsonb) FROM PUBLIC, anon, authenticated, service_role;
