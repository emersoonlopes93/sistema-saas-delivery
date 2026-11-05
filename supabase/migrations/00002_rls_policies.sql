-- ==============================================================================
-- MIGRATION 00002: ROW LEVEL SECURITY (RLS) POLICIES & HELPER FUNCTIONS
-- ==============================================================================

-- 1. FUNÇÕES AUXILIARES DE VERIFICAÇÃO COM SECURITY DEFINER
-- O uso de SECURITY DEFINER com search_path seguro evita loops infinitos e recursão nas políticas RLS.

-- Verifica se o usuário autenticado é membro ativo de um tenant
CREATE OR REPLACE FUNCTION public.is_tenant_member(target_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.tenant_memberships
        WHERE tenant_id = target_tenant_id
          AND user_id = auth.uid()
          AND status = 'active'
    );
END;
$$;

-- Verifica se o usuário autenticado é owner ou admin de um tenant
CREATE OR REPLACE FUNCTION public.is_tenant_owner_or_admin(target_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.tenant_memberships tm
        JOIN public.roles r ON tm.role_id = r.id
        WHERE tm.tenant_id = target_tenant_id
          AND tm.user_id = auth.uid()
          AND tm.status = 'active'
          AND r.code IN ('owner', 'admin', 'super_admin')
    );
END;
$$;

-- Verifica se o usuário autenticado é membro de uma loja
CREATE OR REPLACE FUNCTION public.is_store_member(target_store_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
DECLARE
    store_tenant_id UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN FALSE;
    END IF;

    -- Primeiro verifica se há associação direta à loja
    IF EXISTS (
        SELECT 1
        FROM public.store_memberships
        WHERE store_id = target_store_id
          AND user_id = auth.uid()
          AND status = 'active'
    ) THEN
        RETURN TRUE;
    END IF;

    -- Se não houver, verifica se o usuário é owner ou admin do tenant dono da loja
    SELECT tenant_id INTO store_tenant_id
    FROM public.stores
    WHERE id = target_store_id;

    IF store_tenant_id IS NOT NULL AND public.is_tenant_owner_or_admin(store_tenant_id) THEN
        RETURN TRUE;
    END IF;

    RETURN FALSE;
END;
$$;

-- 2. HABILITAÇÃO DE RLS EM TODAS AS TABELAS PÚBLICAS
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 3. POLÍTICAS RLS PARA PROFILES
CREATE POLICY "Usuários podem visualizar seu próprio perfil"
ON public.profiles FOR SELECT
USING (auth.uid() = id);

CREATE POLICY "Usuários podem atualizar seu próprio perfil"
ON public.profiles FOR UPDATE
USING (auth.uid() = id);

CREATE POLICY "Usuários podem inserir seu próprio perfil"
ON public.profiles FOR INSERT
WITH CHECK (auth.uid() = id);

-- 4. POLÍTICAS RLS PARA TENANTS
CREATE POLICY "Membros podem visualizar seus próprios tenants"
ON public.tenants FOR SELECT
USING (public.is_tenant_member(id));

CREATE POLICY "Usuários autenticados podem criar tenants no onboarding"
ON public.tenants FOR INSERT
WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "Owners e Admins podem atualizar dados do seu tenant"
ON public.tenants FOR UPDATE
USING (public.is_tenant_owner_or_admin(id));

-- 5. POLÍTICAS RLS PARA STORES
CREATE POLICY "Membros do tenant podem visualizar lojas"
ON public.stores FOR SELECT
USING (public.is_tenant_member(tenant_id));

CREATE POLICY "Owners e Admins do tenant podem cadastrar lojas"
ON public.stores FOR INSERT
WITH CHECK (public.is_tenant_owner_or_admin(tenant_id));

CREATE POLICY "Owners e Admins do tenant podem atualizar lojas"
ON public.stores FOR UPDATE
USING (public.is_tenant_owner_or_admin(tenant_id));

-- 6. POLÍTICAS RLS PARA TENANT_MEMBERSHIPS
CREATE POLICY "Usuários podem visualizar seus próprios memberships ou do tenant que participam"
ON public.tenant_memberships FOR SELECT
USING (user_id = auth.uid() OR public.is_tenant_member(tenant_id));

CREATE POLICY "Owners e Admins do tenant podem gerenciar memberships"
ON public.tenant_memberships FOR INSERT
WITH CHECK (
    -- Permite inserção inicial de onboarding (quando o próprio usuário está se associando como owner)
    (user_id = auth.uid() AND NOT EXISTS (SELECT 1 FROM public.tenant_memberships WHERE tenant_id = tenant_memberships.tenant_id))
    OR public.is_tenant_owner_or_admin(tenant_id)
);

CREATE POLICY "Owners do tenant podem atualizar memberships"
ON public.tenant_memberships FOR UPDATE
USING (public.is_tenant_owner_or_admin(tenant_id));

-- 7. POLÍTICAS RLS PARA STORE_MEMBERSHIPS
CREATE POLICY "Usuários podem visualizar seus próprios memberships de loja"
ON public.store_memberships FOR SELECT
USING (user_id = auth.uid() OR public.is_store_member(store_id));

CREATE POLICY "Owners e Admins podem associar usuários a lojas"
ON public.store_memberships FOR INSERT
WITH CHECK (
    user_id = auth.uid()
    OR EXISTS (
        SELECT 1 FROM public.stores s
        WHERE s.id = store_id AND public.is_tenant_owner_or_admin(s.tenant_id)
    )
);

-- 8. POLÍTICAS RLS PARA TABELAS PÚBLICAS / LEITURA GERAL
CREATE POLICY "Qualquer usuário autenticado pode ler papéis"
ON public.roles FOR SELECT
USING (auth.uid() IS NOT NULL);

CREATE POLICY "Qualquer usuário autenticado pode ler permissões"
ON public.permissions FOR SELECT
USING (auth.uid() IS NOT NULL);

CREATE POLICY "Qualquer usuário autenticado pode ler role_permissions"
ON public.role_permissions FOR SELECT
USING (auth.uid() IS NOT NULL);

CREATE POLICY "Qualquer usuário autenticado pode ler módulos"
ON public.modules FOR SELECT
USING (auth.uid() IS NOT NULL);

CREATE POLICY "Qualquer usuário autenticado pode ler planos"
ON public.plans FOR SELECT
USING (auth.uid() IS NOT NULL);

CREATE POLICY "Qualquer usuário autenticado pode ler plan_entitlements"
ON public.plan_entitlements FOR SELECT
USING (auth.uid() IS NOT NULL);

-- 9. POLÍTICAS RLS PARA SUBSCRIPTIONS
CREATE POLICY "Membros do tenant podem visualizar sua assinatura"
ON public.subscriptions FOR SELECT
USING (public.is_tenant_member(tenant_id));

-- 10. POLÍTICAS RLS PARA AUDIT_LOGS
CREATE POLICY "Owners e Admins podem visualizar auditoria do tenant"
ON public.audit_logs FOR SELECT
USING (tenant_id IS NOT NULL AND public.is_tenant_owner_or_admin(tenant_id));

CREATE POLICY "Usuários autenticados podem inserir eventos de auditoria"
ON public.audit_logs FOR INSERT
WITH CHECK (auth.uid() IS NOT NULL);

