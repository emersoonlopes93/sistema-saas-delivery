-- Harden the historical bootstrap RPC without rewriting previously versioned SQL.
-- Keep its implementation inaccessible to API roles; expose only the guarded wrapper.
ALTER FUNCTION public.complete_onboarding(jsonb) RENAME TO complete_onboarding_unchecked;
REVOKE ALL ON FUNCTION public.complete_onboarding_unchecked(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.complete_onboarding(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := auth.uid();
  requested_slug text := pg_catalog.btrim(payload #>> '{tenant,slug}');
  existing_role text;
BEGIN
  IF caller_id IS NULL OR auth.jwt() ->> 'email' IS NULL THEN
    RAISE EXCEPTION 'authenticated user required' USING ERRCODE = '42501';
  END IF;
  IF requested_slug IS NULL OR requested_slug !~ '^[a-z0-9-]{2,}$' THEN
    RAISE EXCEPTION 'invalid onboarding payload' USING ERRCODE = '22023';
  END IF;

  -- A transaction-level lock serializes retries for the same user and slug.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(caller_id::text || ':' || requested_slug, 0));
  SELECT r.code INTO existing_role
  FROM public.tenants AS t
  JOIN public.tenant_memberships AS tm ON tm.tenant_id = t.id
  JOIN public.roles AS r ON r.id = tm.role_id
  WHERE t.slug = requested_slug AND tm.user_id = caller_id AND tm.status = 'active';
  IF existing_role IS NOT NULL AND existing_role <> 'owner' THEN
    RAISE EXCEPTION 'tenant already exists' USING ERRCODE = '23505';
  END IF;
  RETURN public.complete_onboarding_unchecked(payload);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_onboarding(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_onboarding(jsonb) TO authenticated;

-- Prevent direct role/status edits until a separate authorized membership workflow exists.
DROP POLICY IF EXISTS "Owners do tenant podem atualizar memberships" ON public.tenant_memberships;

-- A store membership is effective only while the tenant membership is active.
CREATE OR REPLACE FUNCTION public.is_store_member(target_store_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.stores AS s
    JOIN public.tenants AS t ON t.id = s.tenant_id AND t.status = 'active'
    JOIN public.tenant_memberships AS tm ON tm.tenant_id = t.id
      AND tm.user_id = auth.uid() AND tm.status = 'active'
    JOIN public.roles AS r ON r.id = tm.role_id
    WHERE s.id = target_store_id AND s.status = 'active'
      AND (r.code IN ('owner', 'admin') OR EXISTS (
        SELECT 1 FROM public.store_memberships AS sm
        WHERE sm.store_id = s.id AND sm.user_id = auth.uid() AND sm.status = 'active'
      ))
  );
$$;
REVOKE ALL ON FUNCTION public.is_store_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_store_member(uuid) TO authenticated;
DROP POLICY IF EXISTS "Membros do tenant podem visualizar lojas" ON public.stores;
CREATE POLICY "Membros autorizados podem visualizar lojas" ON public.stores
FOR SELECT TO authenticated USING (public.is_store_member(id));

REVOKE ALL ON FUNCTION public.is_tenant_member(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_tenant_owner_or_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_tenant_member(uuid), public.is_tenant_owner_or_admin(uuid) TO authenticated;
