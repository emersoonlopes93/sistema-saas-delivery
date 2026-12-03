-- Migration #55: MVP-16D.1 — Atomic CAS RPC for store_branding assets & PWA variants
-- Preserves set_store_branding_asset_atomic (7 args) for zero-downtime compatibility
-- with currently published API (main@f6ddb6f) while adding atomic CAS predicates
-- inside the advisory xact lock + FOR UPDATE transaction.

CREATE OR REPLACE FUNCTION public.set_store_branding_asset_cas(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_slot text,
  p_object_path text DEFAULT NULL,
  p_app_icon_mime text DEFAULT NULL,
  p_pwa_paths jsonb DEFAULT NULL,
  p_check_updated_at boolean DEFAULT false,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_check_logo_path boolean DEFAULT false,
  p_expected_logo_path text DEFAULT NULL,
  p_check_app_icon_path boolean DEFAULT false,
  p_expected_app_icon_path text DEFAULT NULL,
  p_pwa_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_before public.store_branding%ROWTYPE;
  v_after public.store_branding%ROWTYPE;
  v_has_before boolean := false;
  v_old_paths text[] := ARRAY[]::text[];
  v_new_refs text[] := ARRAY[]::text[];
  v_obsolete_paths text[] := ARRAY[]::text[];
  v_p text;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_slot NOT IN ('logo', 'cover', 'app_icon', 'share_image') THEN
    RAISE EXCEPTION 'invalid_branding_asset_slot' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('store_branding:' || p_tenant_id::text || ':' || p_store_id::text, 0)
  );

  SELECT * INTO v_before
  FROM public.store_branding
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  v_has_before := FOUND;

  IF p_check_updated_at THEN
    IF (CASE WHEN v_has_before THEN v_before.updated_at ELSE NULL END) IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'branding_version_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_check_logo_path THEN
    IF (CASE WHEN v_has_before THEN v_before.logo_path ELSE NULL END) IS DISTINCT FROM p_expected_logo_path THEN
      RAISE EXCEPTION 'branding_logo_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_check_app_icon_path THEN
    IF (CASE WHEN v_has_before THEN v_before.app_icon_path ELSE NULL END) IS DISTINCT FROM p_expected_app_icon_path THEN
      RAISE EXCEPTION 'branding_app_icon_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_has_before THEN
    v_old_paths := ARRAY[
      v_before.logo_path,
      v_before.cover_path,
      v_before.app_icon_path,
      v_before.share_image_path,
      v_before.pwa_icon_192_path,
      v_before.pwa_icon_512_path,
      v_before.pwa_icon_maskable_path,
      v_before.pwa_icon_apple_path
    ];
  END IF;

  IF p_pwa_only THEN
    IF NOT v_has_before THEN
      RAISE EXCEPTION 'branding_version_conflict' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.store_branding
    SET
      pwa_icon_192_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'192', '') ELSE public.store_branding.pwa_icon_192_path END,
      pwa_icon_512_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'512', '') ELSE public.store_branding.pwa_icon_512_path END,
      pwa_icon_maskable_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'maskable', '') ELSE public.store_branding.pwa_icon_maskable_path END,
      pwa_icon_apple_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'apple', '') ELSE public.store_branding.pwa_icon_apple_path END,
      updated_by_user_id = p_actor_user_id,
      updated_at = pg_catalog.now()
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    RETURNING * INTO v_after;
  ELSE
    INSERT INTO public.store_branding (
      tenant_id,
      store_id,
      logo_path,
      cover_path,
      app_icon_path,
      app_icon_mime,
      share_image_path,
      pwa_icon_192_path,
      pwa_icon_512_path,
      pwa_icon_maskable_path,
      pwa_icon_apple_path,
      updated_by_user_id
    ) VALUES (
      p_tenant_id,
      p_store_id,
      CASE WHEN p_slot = 'logo' THEN p_object_path ELSE NULL END,
      CASE WHEN p_slot = 'cover' THEN p_object_path ELSE NULL END,
      CASE WHEN p_slot = 'app_icon' THEN p_object_path ELSE NULL END,
      CASE WHEN p_slot = 'app_icon' THEN p_app_icon_mime ELSE NULL END,
      CASE WHEN p_slot = 'share_image' THEN p_object_path ELSE NULL END,
      CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'192', '') ELSE NULL END,
      CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'512', '') ELSE NULL END,
      CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'maskable', '') ELSE NULL END,
      CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'apple', '') ELSE NULL END,
      p_actor_user_id
    )
    ON CONFLICT (tenant_id, store_id) DO UPDATE SET
      logo_path = CASE WHEN p_slot = 'logo' THEN p_object_path ELSE public.store_branding.logo_path END,
      cover_path = CASE WHEN p_slot = 'cover' THEN p_object_path ELSE public.store_branding.cover_path END,
      app_icon_path = CASE WHEN p_slot = 'app_icon' THEN p_object_path ELSE public.store_branding.app_icon_path END,
      app_icon_mime = CASE WHEN p_slot = 'app_icon' THEN p_app_icon_mime ELSE public.store_branding.app_icon_mime END,
      share_image_path = CASE WHEN p_slot = 'share_image' THEN p_object_path ELSE public.store_branding.share_image_path END,
      pwa_icon_192_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'192', '') ELSE public.store_branding.pwa_icon_192_path END,
      pwa_icon_512_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'512', '') ELSE public.store_branding.pwa_icon_512_path END,
      pwa_icon_maskable_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'maskable', '') ELSE public.store_branding.pwa_icon_maskable_path END,
      pwa_icon_apple_path = CASE WHEN p_pwa_paths IS NOT NULL THEN NULLIF(p_pwa_paths->>'apple', '') ELSE public.store_branding.pwa_icon_apple_path END,
      updated_by_user_id = p_actor_user_id,
      updated_at = pg_catalog.now()
    RETURNING * INTO v_after;
  END IF;

  v_new_refs := pg_catalog.array_remove(ARRAY[
    v_after.logo_path,
    v_after.cover_path,
    v_after.app_icon_path,
    v_after.share_image_path,
    v_after.pwa_icon_192_path,
    v_after.pwa_icon_512_path,
    v_after.pwa_icon_maskable_path,
    v_after.pwa_icon_apple_path
  ], NULL);

  FOREACH v_p IN ARRAY v_new_refs LOOP
    IF v_p IS NOT NULL AND v_p <> '' THEN
      UPDATE public.store_branding_cleanup
      SET state = 'completed', last_error = NULL, updated_at = pg_catalog.now()
      WHERE object_path = v_p;
    END IF;
  END LOOP;

  FOREACH v_p IN ARRAY v_old_paths LOOP
    IF v_p IS NOT NULL AND v_p <> '' AND NOT (v_p = ANY(v_new_refs)) THEN
      v_obsolete_paths := pg_catalog.array_append(v_obsolete_paths, v_p);
      INSERT INTO public.store_branding_cleanup (tenant_id, store_id, object_path, state, attempts, next_attempt_at, last_error)
      VALUES (p_tenant_id, p_store_id, v_p, 'pending', 0, pg_catalog.now(), NULL)
      ON CONFLICT (object_path) DO UPDATE SET
        state = 'pending',
        next_attempt_at = pg_catalog.now(),
        last_error = NULL,
        updated_at = pg_catalog.now();
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'updatedAt', v_after.updated_at,
    'logoPath', v_after.logo_path,
    'appIconPath', v_after.app_icon_path,
    'obsoletePaths', pg_catalog.to_jsonb(v_obsolete_paths)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_store_branding_asset_cas(uuid, uuid, uuid, text, text, text, jsonb, boolean, timestamptz, boolean, text, boolean, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_store_branding_asset_cas(uuid, uuid, uuid, text, text, text, jsonb, boolean, timestamptz, boolean, text, boolean, text, boolean) TO service_role;
