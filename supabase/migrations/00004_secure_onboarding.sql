-- FASE 01: onboarding atômico e restrição de escrita direta por clientes autenticados.
-- Esta migration deve ser aplicada após 00001..00003; não altera migrations históricas.

-- A criação de tenant, vínculos, loja, assinatura e auditoria deve ser indivisível.
CREATE OR REPLACE FUNCTION public.complete_onboarding(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_email TEXT := auth.jwt() ->> 'email';
  v_full_name TEXT := COALESCE(auth.jwt() -> 'user_metadata' ->> 'full_name', split_part(COALESCE(auth.jwt() ->> 'email', ''), '@', 1));
  v_tenant tenants%ROWTYPE;
  v_store stores%ROWTYPE;
  v_owner_role UUID;
  v_starter_plan UUID;
  v_tenant_name TEXT := trim(payload #>> '{tenant,name}');
  v_tenant_slug TEXT := trim(payload #>> '{tenant,slug}');
  v_store_name TEXT := trim(payload #>> '{store,name}');
  v_store_slug TEXT := trim(payload #>> '{store,slug}');
  v_store_phone TEXT := trim(payload #>> '{store,phone}');
BEGIN
  IF v_user_id IS NULL OR v_email IS NULL THEN
    RAISE EXCEPTION 'authenticated user required' USING ERRCODE = '42501';
  END IF;
  IF v_tenant_name IS NULL OR v_tenant_slug !~ '^[a-z0-9-]{2,}$'
    OR v_store_name IS NULL OR v_store_slug !~ '^[a-z0-9-]{2,}$'
    OR v_store_phone IS NULL OR length(v_store_phone) < 8 THEN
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
      RETURN jsonb_build_object('tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'document', v_tenant.document, 'status', v_tenant.status, 'createdAt', v_tenant.created_at, 'updatedAt', v_tenant.updated_at), 'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at), 'role', 'owner');
    END IF;
  END IF;

  INSERT INTO public.profiles (id, email, full_name)
  VALUES (v_user_id, v_email, COALESCE(NULLIF(v_full_name, ''), split_part(v_email, '@', 1)))
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name;
  SELECT id INTO v_owner_role FROM public.roles WHERE code = 'owner';
  SELECT id INTO v_starter_plan FROM public.plans WHERE code = 'starter';
  IF v_owner_role IS NULL OR v_starter_plan IS NULL THEN RAISE EXCEPTION 'platform seed data is missing'; END IF;

  INSERT INTO public.tenants (name, slug, document) VALUES (v_tenant_name, v_tenant_slug, NULLIF(payload #>> '{tenant,document}', '')) RETURNING * INTO v_tenant;
  INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status) VALUES (v_tenant.id, v_user_id, v_owner_role, 'active');
  INSERT INTO public.stores (tenant_id, name, slug, phone, document, address, settings) VALUES (v_tenant.id, v_store_name, v_store_slug, v_store_phone, NULLIF(payload #>> '{store,document}', ''), COALESCE(payload #> '{store,address}', '{}'::jsonb), COALESCE(payload #> '{store,settings}', '{"currency":"BRL","timezone":"America/Sao_Paulo","allowDelivery":true,"allowTakeout":true}'::jsonb)) RETURNING * INTO v_store;
  INSERT INTO public.store_memberships (store_id, user_id, role_id, status) VALUES (v_store.id, v_user_id, v_owner_role, 'active');
  INSERT INTO public.subscriptions (tenant_id, plan_id, status) VALUES (v_tenant.id, v_starter_plan, 'active');
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_values) VALUES (v_tenant.id, v_user_id, 'TENANT_ONBOARDING_COMPLETED', 'tenants', v_tenant.id, jsonb_build_object('tenantName', v_tenant.name, 'storeName', v_store.name));
  RETURN jsonb_build_object('tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'document', v_tenant.document, 'status', v_tenant.status, 'createdAt', v_tenant.created_at, 'updatedAt', v_tenant.updated_at), 'store', jsonb_build_object('id', v_store.id, 'tenantId', v_store.tenant_id, 'name', v_store.name, 'slug', v_store.slug, 'phone', v_store.phone, 'document', v_store.document, 'address', v_store.address, 'settings', v_store.settings, 'status', v_store.status, 'createdAt', v_store.created_at, 'updatedAt', v_store.updated_at), 'role', 'owner');
END;
$$;

REVOKE ALL ON FUNCTION public.complete_onboarding(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_onboarding(JSONB) TO authenticated;

-- Only the RPC above may bootstrap privileged relationships. Existing SELECT policies remain intact.
DROP POLICY IF EXISTS "Usuários autenticados podem criar tenants no onboarding" ON public.tenants;
DROP POLICY IF EXISTS "Owners e Admins do tenant podem cadastrar lojas" ON public.stores;
DROP POLICY IF EXISTS "Owners e Admins do tenant podem gerenciar memberships" ON public.tenant_memberships;
DROP POLICY IF EXISTS "Owners e Admins podem associar usuários a lojas" ON public.store_memberships;
DROP POLICY IF EXISTS "Usuários autenticados podem inserir eventos de auditoria" ON public.audit_logs;
CREATE POLICY "No direct tenant creation" ON public.tenants FOR INSERT WITH CHECK (false);
CREATE POLICY "No direct store creation" ON public.stores FOR INSERT WITH CHECK (false);
CREATE POLICY "No direct tenant membership creation" ON public.tenant_memberships FOR INSERT WITH CHECK (false);
CREATE POLICY "No direct store membership creation" ON public.store_memberships FOR INSERT WITH CHECK (false);
CREATE POLICY "No direct audit insertion" ON public.audit_logs FOR INSERT WITH CHECK (false);
