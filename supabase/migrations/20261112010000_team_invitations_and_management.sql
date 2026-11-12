-- ==============================================================================
-- P3A: GESTAO DE EQUIPE, CONVITES POR LOJA E PROTECAO DE ULTIMO PROPRIETARIO
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.team_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (email = pg_catalog.lower(pg_catalog.btrim(email)) AND pg_catalog.length(email) >= 3),
    role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
    store_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
    token_hash TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
    invited_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    accepted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_team_invitations_pending_email
    ON public.team_invitations (tenant_id, pg_catalog.lower(email))
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_team_invitations_tenant_created
    ON public.team_invitations (tenant_id, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_team_invitations_updated_at
    BEFORE UPDATE ON public.team_invitations
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.team_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_invitations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.team_invitations TO service_role;

CREATE OR REPLACE FUNCTION public.accept_team_invitation(
    p_token_hash TEXT,
    p_user_id UUID,
    p_user_email TEXT,
    p_user_full_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_inv public.team_invitations%ROWTYPE;
    v_role public.roles%ROWTYPE;
    v_valid_store_ids UUID[];
    v_store_id UUID;
    v_clean_email TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_user_email, '')));
    v_fallback_name TEXT := pg_catalog.split_part(v_clean_email, '@', 1);
    v_resolved_name TEXT := COALESCE(NULLIF(pg_catalog.btrim(p_user_full_name), ''), NULLIF(v_fallback_name, ''), 'Colaborador');
BEGIN
    IF p_token_hash IS NULL OR pg_catalog.length(p_token_hash) < 32 OR p_user_id IS NULL OR v_clean_email = '' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'invalid_input');
    END IF;

    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE token_hash = p_token_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'not_found');
    END IF;

    IF v_inv.status = 'revoked' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'revoked');
    END IF;

    IF v_inv.status = 'accepted' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'already_used');
    END IF;

    IF v_inv.status = 'expired' OR v_inv.expires_at <= now() THEN
        IF v_inv.status = 'pending' THEN
            UPDATE public.team_invitations
            SET status = 'expired'
            WHERE id = v_inv.id;
        END IF;
        RETURN jsonb_build_object('accepted', false, 'reason', 'expired');
    END IF;

    IF pg_catalog.lower(v_inv.email) <> v_clean_email THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'email_mismatch');
    END IF;

    SELECT * INTO v_role FROM public.roles WHERE id = v_inv.role_id;
    IF NOT FOUND OR v_role.code = 'super_admin' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'invalid_role');
    END IF;

    SELECT COALESCE(array_agg(s.id), '{}'::uuid[])
    INTO v_valid_store_ids
    FROM public.stores AS s
    WHERE s.tenant_id = v_inv.tenant_id
      AND s.status = 'active'
      AND s.id = ANY(COALESCE(v_inv.store_ids, '{}'::uuid[]));

    IF v_role.code NOT IN ('owner', 'admin') AND pg_catalog.cardinality(v_valid_store_ids) = 0 THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'stores_required');
    END IF;

    INSERT INTO public.profiles (id, email, full_name)
    VALUES (p_user_id, v_clean_email, v_resolved_name)
    ON CONFLICT (id) DO UPDATE
        SET email = EXCLUDED.email,
            full_name = COALESCE(NULLIF(pg_catalog.btrim(public.profiles.full_name), ''), EXCLUDED.full_name);

    UPDATE public.team_invitations
    SET status = 'accepted',
        accepted_by = p_user_id,
        accepted_at = now()
    WHERE id = v_inv.id;

    INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status)
    VALUES (v_inv.tenant_id, p_user_id, v_inv.role_id, 'active')
    ON CONFLICT (tenant_id, user_id) DO UPDATE
        SET role_id = EXCLUDED.role_id,
            status = 'active';

    UPDATE public.store_memberships AS sm
    SET status = 'revoked'
    FROM public.stores AS s
    WHERE sm.store_id = s.id
      AND s.tenant_id = v_inv.tenant_id
      AND sm.user_id = p_user_id
      AND NOT (sm.store_id = ANY(v_valid_store_ids));

    FOREACH v_store_id IN ARRAY v_valid_store_ids LOOP
        INSERT INTO public.store_memberships (store_id, user_id, role_id, status)
        VALUES (v_store_id, p_user_id, v_inv.role_id, 'active')
        ON CONFLICT (store_id, user_id) DO UPDATE
            SET role_id = EXCLUDED.role_id,
                status = 'active';
    END LOOP;

    RETURN jsonb_build_object(
        'accepted', true,
        'invitationId', v_inv.id,
        'tenantId', v_inv.tenant_id,
        'roleCode', v_role.code,
        'storeIds', to_jsonb(v_valid_store_ids)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.update_team_member_access(
    p_tenant_id UUID,
    p_actor_user_id UUID,
    p_actor_role_code TEXT,
    p_target_user_id UUID,
    p_new_role_code TEXT,
    p_store_ids UUID[],
    p_new_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_target public.tenant_memberships%ROWTYPE;
    v_current_role_code TEXT;
    v_new_role public.roles%ROWTYPE;
    v_remaining_owners INTEGER := 0;
    v_requested_ids UUID[] := COALESCE(p_store_ids, '{}'::uuid[]);
    v_unique_requested_count INTEGER := 0;
    v_valid_store_ids UUID[] := '{}'::uuid[];
    v_store_id UUID;
BEGIN
    IF p_new_role_code IS NULL OR p_new_role_code = 'super_admin' THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'invalid_role');
    END IF;
    IF p_new_status NOT IN ('active', 'revoked') THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'invalid_status');
    END IF;

    -- Serialize concurrent role/status edits within the tenant to protect last-owner invariants.
    PERFORM id
    FROM public.tenant_memberships
    WHERE tenant_id = p_tenant_id
    ORDER BY id
    FOR UPDATE;

    SELECT tm.*
    INTO v_target
    FROM public.tenant_memberships AS tm
    WHERE tm.tenant_id = p_tenant_id
      AND tm.user_id = p_target_user_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'not_found');
    END IF;

    SELECT r.code INTO v_current_role_code
    FROM public.roles AS r
    WHERE r.id = v_target.role_id;

    SELECT * INTO v_new_role
    FROM public.roles AS r
    WHERE r.code = p_new_role_code;

    IF NOT FOUND OR v_new_role.code = 'super_admin' THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'invalid_role');
    END IF;

    IF (v_current_role_code = 'owner' OR v_new_role.code = 'owner') AND p_actor_role_code <> 'owner' THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'forbidden_owner');
    END IF;

    IF v_target.status = 'active'
       AND v_current_role_code = 'owner'
       AND (p_new_status = 'revoked' OR v_new_role.code <> 'owner') THEN
        SELECT COUNT(*)
        INTO v_remaining_owners
        FROM public.tenant_memberships AS tm
        JOIN public.roles AS r ON r.id = tm.role_id
        WHERE tm.tenant_id = p_tenant_id
          AND tm.status = 'active'
          AND r.code = 'owner'
          AND tm.user_id <> p_target_user_id;

        IF v_remaining_owners < 1 THEN
            RETURN jsonb_build_object('updated', false, 'reason', 'last_owner');
        END IF;
    END IF;

    SELECT COALESCE(array_agg(DISTINCT id), '{}'::uuid[])
    INTO v_requested_ids
    FROM unnest(v_requested_ids) AS id;

    v_unique_requested_count := COALESCE(pg_catalog.cardinality(v_requested_ids), 0);

    SELECT COALESCE(array_agg(s.id), '{}'::uuid[])
    INTO v_valid_store_ids
    FROM public.stores AS s
    WHERE s.tenant_id = p_tenant_id
      AND s.status = 'active'
      AND s.id = ANY(v_requested_ids);

    IF p_new_status = 'active' AND pg_catalog.cardinality(v_valid_store_ids) <> v_unique_requested_count THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'invalid_store');
    END IF;

    IF p_new_status = 'active'
       AND v_new_role.code NOT IN ('owner', 'admin')
       AND pg_catalog.cardinality(v_valid_store_ids) = 0 THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'stores_required');
    END IF;

    UPDATE public.tenant_memberships
    SET role_id = v_new_role.id,
        status = p_new_status
    WHERE id = v_target.id;

    IF p_new_status = 'revoked' THEN
        UPDATE public.store_memberships AS sm
        SET status = 'revoked'
        FROM public.stores AS s
        WHERE sm.store_id = s.id
          AND s.tenant_id = p_tenant_id
          AND sm.user_id = p_target_user_id;
    ELSE
        UPDATE public.store_memberships AS sm
        SET status = 'revoked'
        FROM public.stores AS s
        WHERE sm.store_id = s.id
          AND s.tenant_id = p_tenant_id
          AND sm.user_id = p_target_user_id
          AND NOT (sm.store_id = ANY(v_valid_store_ids));

        FOREACH v_store_id IN ARRAY v_valid_store_ids LOOP
            INSERT INTO public.store_memberships (store_id, user_id, role_id, status)
            VALUES (v_store_id, p_target_user_id, v_new_role.id, 'active')
            ON CONFLICT (store_id, user_id) DO UPDATE
                SET role_id = EXCLUDED.role_id,
                    status = 'active';
        END LOOP;
    END IF;

    RETURN jsonb_build_object(
        'updated', true,
        'membershipId', v_target.id,
        'userId', p_target_user_id,
        'previousRoleCode', v_current_role_code,
        'previousStatus', v_target.status,
        'roleCode', v_new_role.code,
        'status', p_new_status,
        'storeIds', CASE WHEN p_new_status = 'revoked' THEN '[]'::jsonb ELSE to_jsonb(v_valid_store_ids) END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_team_member_access(UUID, UUID, TEXT, UUID, TEXT, UUID[], TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_team_member_access(UUID, UUID, TEXT, UUID, TEXT, UUID[], TEXT) TO service_role;
