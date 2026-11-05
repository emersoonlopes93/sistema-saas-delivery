-- Policy expressions keep their dependencies on the same function OIDs when
-- PostgreSQL moves them to a schema that is not exposed by the Data API.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;

ALTER FUNCTION public.is_tenant_member(uuid) SET SCHEMA private;
ALTER FUNCTION public.is_tenant_owner_or_admin(uuid) SET SCHEMA private;
ALTER FUNCTION public.is_store_member(uuid) SET SCHEMA private;
ALTER FUNCTION private.is_tenant_member(uuid) SET search_path = '';
ALTER FUNCTION private.is_tenant_owner_or_admin(uuid) SET search_path = '';
REVOKE ALL ON FUNCTION private.is_tenant_member(uuid), private.is_tenant_owner_or_admin(uuid), private.is_store_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_tenant_member(uuid), private.is_tenant_owner_or_admin(uuid), private.is_store_member(uuid) TO authenticated;

-- complete_onboarding intentionally remains public: it verifies auth.uid(),
-- serializes retries and invokes the non-executable internal implementation.
