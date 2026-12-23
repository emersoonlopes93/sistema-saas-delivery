-- Migration #83: Resolve the active commercial plan dynamically during onboarding instead of
-- hardcoding code='starter'. Preserves compatibility when 'starter' is still active (DEV/tests)
-- and seamlessly binds the active public commercial plan when legacy plans are retired (PROD).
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
        'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at),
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
  INSERT INTO public.stores (tenant_id, name, slug, phone, document, address, settings) VALUES (v_tenant.id, v_store_name, v_store_slug, v_store_phone, NULLIF(payload #>> '{store,document}', ''), COALESCE(payload #> '{store,address}', '{}'::jsonb), COALESCE(payload #> '{store,settings}', '{"currency":"BRL","timezone":"America/Sao_Paulo","allowDelivery":true,"allowTakeout":true}'::jsonb)) RETURNING * INTO v_store;
  INSERT INTO public.store_memberships (store_id, user_id, role_id, status) VALUES (v_store.id, v_user_id, v_owner_role, 'active');
  INSERT INTO public.subscriptions (tenant_id, plan_id, status) VALUES (v_tenant.id, v_starter_plan, 'active');
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_values) VALUES (v_tenant.id, v_user_id, 'TENANT_ONBOARDING_COMPLETED', 'tenants', v_tenant.id, jsonb_build_object('tenantName', v_tenant.name, 'storeName', v_store.name));

  RETURN jsonb_build_object(
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'document', v_tenant.document, 'status', v_tenant.status, 'createdAt', v_tenant.created_at, 'updatedAt', v_tenant.updated_at),
    'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at),
    'role', 'owner'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_onboarding_unchecked(jsonb) FROM PUBLIC, anon, authenticated, service_role;
