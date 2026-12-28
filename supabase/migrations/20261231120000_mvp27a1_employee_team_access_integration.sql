-- Migration 20261231120000: MVP-27A.1 Integração de Funcionários e Equipe e Acessos
-- 100% aditiva e compatível com dados existentes.
-- Preserva separação entre employees (cadastro administrativo), auth.users (identidade)
-- e tenant_memberships (acesso/RBAC).
-- Não vincula registros automaticamente por nome, telefone ou e-mail.
-- Não exclui, funde nem modifica registros comerciais existentes.
--
-- Ordem canônica global de locks (prevenção de deadlocks):
--   1. advisory('identity:' || user_id)            [apenas accept_team_invitation]
--   2. tenant_memberships (ORDER BY id FOR UPDATE) [quando alterar/revogar acesso do tenant]
--   3. team_invitations (FOR UPDATE)
--   4. employees (FOR UPDATE)
--   5. advisory('emp_user_link:...') / advisory('emp_inv_link:...')

BEGIN;

-- ============================================================================
-- 1. Auditoria preventiva de duplicidades antes de introduzir unicidade
-- ============================================================================
DO $$
DECLARE
  v_dup_count integer := 0;
BEGIN
  SELECT COUNT(*) INTO v_dup_count
  FROM (
    SELECT tenant_id, linked_user_id
    FROM public.employees
    WHERE linked_user_id IS NOT NULL
    GROUP BY tenant_id, linked_user_id
    HAVING COUNT(*) > 1
  ) dup;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION
      'mvp27a1_duplicate_employee_linked_user_detected: existem % pares (tenant_id, linked_user_id) duplicados em public.employees. Resolva manualmente antes de aplicar a migration.',
      v_dup_count
      USING ERRCODE = '23505';
  END IF;
END $$;

-- ============================================================================
-- 2. Coluna aditiva para vínculo explícito com convite pendente
-- ============================================================================
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS linked_invitation_id uuid NULL REFERENCES public.team_invitations(id) ON DELETE SET NULL;

DROP INDEX IF EXISTS public.employees_linked_user_idx;

CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_linked_user_uidx
  ON public.employees (tenant_id, linked_user_id)
  WHERE linked_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_linked_invitation_uidx
  ON public.employees (tenant_id, linked_invitation_id)
  WHERE linked_invitation_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.employee_audit_logs'::regclass
      AND conname = 'employee_audit_logs_entity_type_check'
  ) THEN
    ALTER TABLE public.employee_audit_logs DROP CONSTRAINT employee_audit_logs_entity_type_check;
  END IF;

  ALTER TABLE public.employee_audit_logs
    ADD CONSTRAINT employee_audit_logs_entity_type_check
    CHECK (
      entity_type IN ('employee', 'employee_access', 'compensation_rule', 'entry', 'advance', 'settlement', 'settlement_payment')
    );
END $$;

-- ============================================================================
-- 3. Trigger de integridade multi-tenant e isolamento de identidade
-- ============================================================================
CREATE OR REPLACE FUNCTION public.employees_access_integrity_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv_tenant_id uuid;
  v_identity_kind text;
BEGIN
  IF NEW.linked_invitation_id IS NOT NULL THEN
    SELECT ti.tenant_id INTO v_inv_tenant_id
    FROM public.team_invitations ti
    WHERE ti.id = NEW.linked_invitation_id;

    IF NOT FOUND OR v_inv_tenant_id IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION 'employee_invitation_tenant_mismatch' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.linked_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.linked_user_id IS DISTINCT FROM OLD.linked_user_id) THEN
    SELECT ic.identity_kind INTO v_identity_kind
    FROM public.identity_classifications ic
    WHERE ic.auth_user_id = NEW.linked_user_id;

    IF v_identity_kind = 'consumer'
       OR EXISTS (SELECT 1 FROM public.consumer_accounts ca WHERE ca.auth_user_id = NEW.linked_user_id) THEN
      RAISE EXCEPTION 'linked_user_identity_isolated' USING ERRCODE = 'P0001';
    END IF;

    IF v_identity_kind = 'platform'
       OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = NEW.linked_user_id AND pu.status <> 'revoked') THEN
      RAISE EXCEPTION 'linked_user_identity_isolated' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS employees_access_integrity_guard_trg ON public.employees;
CREATE TRIGGER employees_access_integrity_guard_trg
  BEFORE INSERT OR UPDATE OF tenant_id, linked_user_id, linked_invitation_id
  ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.employees_access_integrity_guard();

REVOKE ALL ON FUNCTION public.employees_access_integrity_guard() FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 4. Atualização segura de create_employee_atomic (mesma assinatura)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_employee_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_full_name text,
  p_role_title text,
  p_employment_type text,
  p_phone text,
  p_email text,
  p_cpf_last4 text,
  p_hired_at date,
  p_linked_user_id uuid,
  p_store_ids uuid[],
  p_primary_store_id uuid,
  p_notes text,
  p_initial_rule jsonb,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_store_ids uuid[];
  v_valid_store_count integer;
  v_primary_store_id uuid;
  v_employee public.employees%ROWTYPE;
  v_rule_row public.employee_compensation_rules%ROWTYPE;
  v_rule_json jsonb := NULL;
BEGIN
  SELECT array_agg(DISTINCT x) INTO v_store_ids FROM unnest(COALESCE(p_store_ids, ARRAY[]::uuid[])) AS x;
  IF v_store_ids IS NULL OR array_length(v_store_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'employee_stores_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*) INTO v_valid_store_count
  FROM public.stores
  WHERE tenant_id = p_tenant_id AND id = ANY(v_store_ids);

  IF v_valid_store_count <> array_length(v_store_ids, 1) THEN
    RAISE EXCEPTION 'invalid_employee_stores' USING ERRCODE = 'P0001';
  END IF;

  IF p_linked_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('emp_user_link:' || p_tenant_id::text || ':' || p_linked_user_id::text, 0)
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.tenant_memberships
      WHERE tenant_id = p_tenant_id AND user_id = p_linked_user_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'linked_user_not_tenant_member' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.employees
      WHERE tenant_id = p_tenant_id AND linked_user_id = p_linked_user_id
    ) THEN
      RAISE EXCEPTION 'employee_linked_user_already_assigned' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_primary_store_id := CASE
    WHEN p_primary_store_id IS NOT NULL AND p_primary_store_id = ANY(v_store_ids) THEN p_primary_store_id
    ELSE v_store_ids[1]
  END;

  INSERT INTO public.employees (
    tenant_id, full_name, role_title, employment_type, status,
    phone, email, cpf_last4, hired_at, linked_user_id, notes, created_by_user_id
  ) VALUES (
    p_tenant_id, trim(p_full_name), trim(p_role_title), p_employment_type, 'active',
    NULLIF(trim(p_phone), ''), NULLIF(trim(p_email), ''), NULLIF(trim(p_cpf_last4), ''),
    p_hired_at, p_linked_user_id, NULLIF(trim(p_notes), ''), p_actor_id
  ) RETURNING * INTO v_employee;

  INSERT INTO public.employee_stores (tenant_id, employee_id, store_id, is_primary, active)
  SELECT p_tenant_id, v_employee.id, sid, (sid = v_primary_store_id), true
  FROM unnest(v_store_ids) AS sid;

  IF p_initial_rule IS NOT NULL THEN
    INSERT INTO public.employee_compensation_rules (
      tenant_id, employee_id, store_id, rule_type, amount_cents, rate_bps,
      valid_from, active, notes, created_by_user_id
    ) VALUES (
      p_tenant_id, v_employee.id, NULL,
      p_initial_rule->>'ruleType',
      COALESCE((p_initial_rule->>'amountCents')::integer, 0),
      COALESCE((p_initial_rule->>'rateBps')::integer, 0),
      (p_initial_rule->>'validFrom')::date,
      true,
      NULLIF(trim(p_initial_rule->>'notes'), ''),
      p_actor_id
    ) RETURNING * INTO v_rule_row;
    v_rule_json := to_jsonb(v_rule_row);
  END IF;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'employee', v_employee.id, 'create', p_actor_id,
    jsonb_build_object(
      'full_name', v_employee.full_name,
      'role_title', v_employee.role_title,
      'employment_type', v_employee.employment_type,
      'store_ids', v_store_ids,
      'linked_user_id', p_linked_user_id
    )
  );

  RETURN jsonb_build_object(
    'employee', to_jsonb(v_employee),
    'store_ids', v_store_ids,
    'primary_store_id', v_primary_store_id,
    'initial_rule', v_rule_json
  );
END;
$$;

-- ============================================================================
-- 5. Atualização segura de update_employee_atomic (mesma assinatura)
--    Não descarta silenciosamente convite pendente ao vincular outro usuário.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_employee_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_patch jsonb,
  p_store_ids uuid[],
  p_primary_store_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
  v_store_ids uuid[];
  v_valid_store_count integer;
  v_primary_store_id uuid;
  v_linked_user_id uuid;
  v_changing_link boolean := false;
  v_pending_inv_id uuid;
BEGIN
  -- Lê referência de convite sem lock para manter ordem team_invitations -> employees
  SELECT linked_invitation_id INTO v_pending_inv_id
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id;

  IF p_patch ? 'linkedUserId' AND v_pending_inv_id IS NOT NULL THEN
    PERFORM 1 FROM public.team_invitations
    WHERE tenant_id = p_tenant_id AND id = v_pending_inv_id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  IF p_patch ? 'linkedUserId' THEN
    v_linked_user_id := NULLIF(p_patch->>'linkedUserId', '')::uuid;
    v_changing_link := (v_linked_user_id IS DISTINCT FROM v_employee.linked_user_id);

    IF v_changing_link AND v_linked_user_id IS NOT NULL THEN
      -- Não descarta silenciosamente convite pendente ainda válido nem aceito com conflito
      IF v_employee.linked_invitation_id IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.team_invitations
          WHERE tenant_id = p_tenant_id
            AND id = v_employee.linked_invitation_id
            AND status = 'pending'
            AND expires_at > pg_catalog.now()
        ) THEN
          RAISE EXCEPTION 'employee_has_pending_invitation' USING ERRCODE = 'P0001';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.team_invitations
          WHERE tenant_id = p_tenant_id
            AND id = v_employee.linked_invitation_id
            AND status = 'accepted'
        ) THEN
          RAISE EXCEPTION 'employee_has_accepted_invitation' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('emp_user_link:' || p_tenant_id::text || ':' || v_linked_user_id::text, 0)
      );

      IF NOT EXISTS (
        SELECT 1 FROM public.tenant_memberships
        WHERE tenant_id = p_tenant_id AND user_id = v_linked_user_id AND status = 'active'
      ) THEN
        RAISE EXCEPTION 'linked_user_not_tenant_member' USING ERRCODE = 'P0001';
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.employees
        WHERE tenant_id = p_tenant_id
          AND linked_user_id = v_linked_user_id
          AND id <> p_employee_id
      ) THEN
        RAISE EXCEPTION 'employee_linked_user_already_assigned' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF p_store_ids IS NOT NULL THEN
    SELECT array_agg(DISTINCT x) INTO v_store_ids FROM unnest(p_store_ids) AS x;
    IF v_store_ids IS NULL OR array_length(v_store_ids, 1) IS NULL THEN
      RAISE EXCEPTION 'employee_stores_required' USING ERRCODE = 'P0001';
    END IF;
    SELECT COUNT(*) INTO v_valid_store_count
    FROM public.stores
    WHERE tenant_id = p_tenant_id AND id = ANY(v_store_ids);
    IF v_valid_store_count <> array_length(v_store_ids, 1) THEN
      RAISE EXCEPTION 'invalid_employee_stores' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.employees
  SET
    full_name = CASE WHEN p_patch ? 'fullName' THEN trim(p_patch->>'fullName') ELSE full_name END,
    role_title = CASE WHEN p_patch ? 'roleTitle' THEN trim(p_patch->>'roleTitle') ELSE role_title END,
    employment_type = CASE WHEN p_patch ? 'employmentType' THEN p_patch->>'employmentType' ELSE employment_type END,
    status = CASE WHEN p_patch ? 'status' THEN p_patch->>'status' ELSE status END,
    phone = CASE WHEN p_patch ? 'phone' THEN NULLIF(trim(p_patch->>'phone'), '') ELSE phone END,
    email = CASE WHEN p_patch ? 'email' THEN NULLIF(trim(p_patch->>'email'), '') ELSE email END,
    cpf_last4 = CASE WHEN p_patch ? 'cpfLast4' THEN NULLIF(trim(p_patch->>'cpfLast4'), '') ELSE cpf_last4 END,
    hired_at = CASE WHEN p_patch ? 'hiredAt' THEN (p_patch->>'hiredAt')::date ELSE hired_at END,
    terminated_at = CASE WHEN p_patch ? 'terminatedAt' THEN NULLIF(p_patch->>'terminatedAt', '')::date ELSE terminated_at END,
    linked_user_id = CASE WHEN p_patch ? 'linkedUserId' THEN v_linked_user_id ELSE linked_user_id END,
    linked_invitation_id = CASE
      WHEN v_changing_link AND v_linked_user_id IS NOT NULL THEN NULL
      ELSE linked_invitation_id
    END,
    notes = CASE WHEN p_patch ? 'notes' THEN NULLIF(trim(p_patch->>'notes'), '') ELSE notes END
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  RETURNING * INTO v_employee;

  IF p_store_ids IS NOT NULL THEN
    v_primary_store_id := CASE
      WHEN p_primary_store_id IS NOT NULL AND p_primary_store_id = ANY(v_store_ids) THEN p_primary_store_id
      ELSE v_store_ids[1]
    END;

    UPDATE public.employee_stores
    SET active = false, is_primary = false
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id;

    INSERT INTO public.employee_stores (tenant_id, employee_id, store_id, is_primary, active)
    SELECT p_tenant_id, p_employee_id, sid, (sid = v_primary_store_id), true
    FROM unnest(v_store_ids) AS sid
    ON CONFLICT (tenant_id, employee_id, store_id)
    DO UPDATE SET active = true, is_primary = EXCLUDED.is_primary;
  END IF;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'employee', p_employee_id, 'update', p_actor_id,
    jsonb_build_object('patch', p_patch, 'store_ids', v_store_ids)
  );

  RETURN jsonb_build_object('ok', true, 'id', p_employee_id, 'status', v_employee.status);
END;
$$;

-- ============================================================================
-- 6. RPC atômica e idempotente para vínculo/desvínculo de acesso
--    Ordem canônica: team_invitations -> employees -> advisory lock
--    Não sobrescreve silenciosamente convite pendente ainda válido.
--    Em unlink_invitation com p_target_id informado, só desvincula se bater.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.link_employee_access_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_mode text,
  p_target_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
  v_inv public.team_invitations%ROWTYPE;
  v_existing_inv_id uuid;
  v_existing_inv public.team_invitations%ROWTYPE;
  v_prev_user_id uuid;
  v_prev_invitation_id uuid;
  v_lock_inv_ids uuid[];
  v_lid uuid;
BEGIN
  IF p_mode NOT IN ('user', 'invitation', 'unlink_user', 'unlink_invitation') THEN
    RAISE EXCEPTION 'invalid_access_link_mode' USING ERRCODE = 'P0001';
  END IF;

  -- Pré-leitura sem lock apenas para descobrir linked_invitation_id e ordenar locks
  SELECT linked_invitation_id INTO v_existing_inv_id
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Trava team_invitations em ordem determinística (id ASC) ANTES de employees
  v_lock_inv_ids := ARRAY[]::uuid[];
  IF p_mode = 'invitation' AND p_target_id IS NOT NULL THEN
    v_lock_inv_ids := array_append(v_lock_inv_ids, p_target_id);
  END IF;
  IF v_existing_inv_id IS NOT NULL AND NOT (v_existing_inv_id = ANY(v_lock_inv_ids)) THEN
    v_lock_inv_ids := array_append(v_lock_inv_ids, v_existing_inv_id);
  END IF;

  IF array_length(v_lock_inv_ids, 1) IS NOT NULL THEN
    FOR v_lid IN
      SELECT id FROM public.team_invitations
      WHERE tenant_id = p_tenant_id AND id = ANY(v_lock_inv_ids)
      ORDER BY id
      FOR UPDATE
    LOOP
      NULL;
    END LOOP;
  END IF;

  -- Agora trava employees
  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_store_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  v_prev_user_id := v_employee.linked_user_id;
  v_prev_invitation_id := v_employee.linked_invitation_id;

  IF p_mode = 'user' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'linked_user_required' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('emp_user_link:' || p_tenant_id::text || ':' || p_target_id::text, 0)
    );

    IF v_employee.linked_user_id = p_target_id THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'employee_id', p_employee_id, 'linked_user_id', p_target_id);
    END IF;

    IF v_employee.linked_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'employee_already_linked_to_user' USING ERRCODE = 'P0001';
    END IF;

    -- Não descarta silenciosamente convite ainda pendente e válido
    IF v_employee.linked_invitation_id IS NOT NULL THEN
      SELECT * INTO v_existing_inv
      FROM public.team_invitations
      WHERE tenant_id = p_tenant_id AND id = v_employee.linked_invitation_id;
      IF FOUND AND v_existing_inv.status = 'pending' AND v_existing_inv.expires_at > pg_catalog.now() THEN
        RAISE EXCEPTION 'employee_has_pending_invitation' USING ERRCODE = 'P0001';
      END IF;
      IF FOUND AND v_existing_inv.status = 'accepted' THEN
        RAISE EXCEPTION 'employee_has_accepted_invitation' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.tenant_memberships
      WHERE tenant_id = p_tenant_id AND user_id = p_target_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'linked_user_not_tenant_member' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.employees
      WHERE tenant_id = p_tenant_id AND linked_user_id = p_target_id AND id <> p_employee_id
    ) THEN
      RAISE EXCEPTION 'employee_linked_user_already_assigned' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.employees
    SET linked_user_id = p_target_id,
        linked_invitation_id = NULL
    WHERE tenant_id = p_tenant_id AND id = p_employee_id;

    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'employee_access', p_employee_id, 'link_user', p_actor_id,
      jsonb_build_object(
        'previous_user_id', v_prev_user_id,
        'linked_user_id', p_target_id,
        'cleared_invitation_id', v_prev_invitation_id
      )
    );

    RETURN jsonb_build_object('ok', true, 'replayed', false, 'employee_id', p_employee_id, 'linked_user_id', p_target_id);
  END IF;

  IF p_mode = 'invitation' THEN
    IF p_target_id IS NULL THEN
      RAISE EXCEPTION 'linked_invitation_required' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('emp_inv_link:' || p_tenant_id::text || ':' || p_target_id::text, 0)
    );

    IF v_employee.linked_invitation_id = p_target_id THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'employee_id', p_employee_id, 'linked_invitation_id', p_target_id);
    END IF;

    IF v_employee.linked_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'employee_already_linked_to_user' USING ERRCODE = 'P0001';
    END IF;

    -- Não sobrescreve silenciosamente outro convite ainda pendente ou aceito
    IF v_employee.linked_invitation_id IS NOT NULL THEN
      SELECT * INTO v_existing_inv
      FROM public.team_invitations
      WHERE tenant_id = p_tenant_id AND id = v_employee.linked_invitation_id;
      IF FOUND AND v_existing_inv.status = 'pending' AND v_existing_inv.expires_at > pg_catalog.now() THEN
        RAISE EXCEPTION 'employee_has_pending_invitation' USING ERRCODE = 'P0001';
      END IF;
      IF FOUND AND v_existing_inv.status = 'accepted' THEN
        RAISE EXCEPTION 'employee_has_accepted_invitation' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE tenant_id = p_tenant_id AND id = p_target_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'invitation_not_found' USING ERRCODE = 'P0001';
    END IF;

    IF v_inv.status <> 'pending' OR v_inv.expires_at <= pg_catalog.now() THEN
      RAISE EXCEPTION 'invitation_not_pending' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.employees
      WHERE tenant_id = p_tenant_id AND linked_invitation_id = p_target_id AND id <> p_employee_id
    ) THEN
      RAISE EXCEPTION 'employee_linked_invitation_already_assigned' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.employees
    SET linked_invitation_id = p_target_id
    WHERE tenant_id = p_tenant_id AND id = p_employee_id;

    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'employee_access', p_employee_id, 'link_invitation', p_actor_id,
      jsonb_build_object(
        'previous_invitation_id', v_prev_invitation_id,
        'linked_invitation_id', p_target_id
      )
    );

    RETURN jsonb_build_object('ok', true, 'replayed', false, 'employee_id', p_employee_id, 'linked_invitation_id', p_target_id);
  END IF;

  IF p_mode = 'unlink_user' THEN
    IF v_employee.linked_user_id IS NULL THEN
      RETURN jsonb_build_object('ok', true, 'replayed', true, 'employee_id', p_employee_id);
    END IF;

    UPDATE public.employees
    SET linked_user_id = NULL
    WHERE tenant_id = p_tenant_id AND id = p_employee_id;

    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'employee_access', p_employee_id, 'unlink_user', p_actor_id,
      jsonb_build_object('previous_user_id', v_prev_user_id)
    );

    RETURN jsonb_build_object('ok', true, 'replayed', false, 'employee_id', p_employee_id);
  END IF;

  -- unlink_invitation (condicional quando p_target_id é informado)
  IF v_employee.linked_invitation_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'employee_id', p_employee_id);
  END IF;
  IF p_target_id IS NOT NULL AND v_employee.linked_invitation_id IS DISTINCT FROM p_target_id THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'skipped_mismatch', true, 'employee_id', p_employee_id);
  END IF;

  UPDATE public.employees
  SET linked_invitation_id = NULL
  WHERE tenant_id = p_tenant_id AND id = p_employee_id;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'employee_access', p_employee_id, 'unlink_invitation', p_actor_id,
    jsonb_build_object('previous_invitation_id', v_prev_invitation_id)
  );

  RETURN jsonb_build_object('ok', true, 'replayed', false, 'employee_id', p_employee_id);
END;
$$;

-- ============================================================================
-- 7. RPC atômica para revogação de acesso (previne corrida com aceite)
--    Ordem canônica: tenant_memberships -> team_invitations -> employees
-- ============================================================================
CREATE OR REPLACE FUNCTION public.revoke_employee_access_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_actor_id uuid,
  p_actor_role_code text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_snap_user_id uuid;
  v_snap_inv_id uuid;
  v_employee public.employees%ROWTYPE;
  v_inv public.team_invitations%ROWTYPE;
  v_target_user_id uuid;
  v_target_role_code text;
  v_target_status text;
  v_upd_result jsonb;
  v_access_revoked boolean := false;
  v_invitation_canceled boolean := false;
  v_invitation_expired boolean := false;
BEGIN
  IF p_actor_role_code IS NULL OR p_actor_role_code NOT IN ('owner', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'forbidden_manage_access' USING ERRCODE = 'P0001';
  END IF;

  -- Pré-leitura sem lock
  SELECT linked_user_id, linked_invitation_id
  INTO v_snap_user_id, v_snap_inv_id
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Lock tenant_memberships (mesma ordem de update_team_member_access)
  IF v_snap_user_id IS NOT NULL OR v_snap_inv_id IS NOT NULL THEN
    PERFORM id FROM public.tenant_memberships
    WHERE tenant_id = p_tenant_id
    ORDER BY id
    FOR UPDATE;
  END IF;

  -- 2. Lock team_invitations
  IF v_snap_inv_id IS NOT NULL THEN
    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE tenant_id = p_tenant_id AND id = v_snap_inv_id
    FOR UPDATE;
  END IF;

  -- 3. Lock employees
  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_store_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  -- Detecta corrida caso linked_user_id ou linked_invitation_id tenha mudado entre pré-leitura e lock
  IF (v_employee.linked_user_id IS DISTINCT FROM v_snap_user_id)
     OR (v_employee.linked_invitation_id IS DISTINCT FROM v_snap_inv_id) THEN
    IF v_employee.linked_user_id IS DISTINCT FROM v_snap_user_id
       AND v_snap_user_id IS NULL
       AND v_snap_inv_id IS NULL THEN
      RAISE EXCEPTION 'concurrent_access_change' USING ERRCODE = '40001';
    END IF;
    IF v_employee.linked_invitation_id IS NOT NULL
       AND v_employee.linked_invitation_id IS DISTINCT FROM v_snap_inv_id THEN
      RAISE EXCEPTION 'concurrent_access_change' USING ERRCODE = '40001';
    END IF;
  END IF;

  v_target_user_id := v_employee.linked_user_id;

  -- Trata convite vinculado (nunca sobrescreve convite recém-aceito!)
  IF v_employee.linked_invitation_id IS NOT NULL AND v_inv.id IS NOT NULL THEN
    IF v_inv.status = 'pending' AND v_inv.expires_at > pg_catalog.now() THEN
      -- Checa permissão para cancelar convite de owner
      SELECT r.code INTO v_target_role_code FROM public.roles r WHERE r.id = v_inv.role_id;
      IF p_actor_role_code <> 'owner' AND v_target_role_code = 'owner' THEN
        RAISE EXCEPTION 'forbidden_owner' USING ERRCODE = 'P0001';
      END IF;
      UPDATE public.team_invitations
      SET status = 'revoked', revoked_at = pg_catalog.now()
      WHERE id = v_inv.id AND status = 'pending';
      v_invitation_canceled := true;
      UPDATE public.employees SET linked_invitation_id = NULL WHERE id = p_employee_id;
    ELSIF v_inv.status = 'pending' AND v_inv.expires_at <= pg_catalog.now() THEN
      UPDATE public.team_invitations
      SET status = 'expired'
      WHERE id = v_inv.id AND status = 'pending';
      v_invitation_expired := true;
      UPDATE public.employees SET linked_invitation_id = NULL WHERE id = p_employee_id;
    ELSIF v_inv.status = 'accepted' AND v_inv.accepted_by IS NOT NULL THEN
      -- Convite acabou de ser aceito: revoga o acesso real do accepted_by sem sobrescrever status 'accepted'!
      IF v_target_user_id IS NULL THEN
        v_target_user_id := v_inv.accepted_by;
      END IF;
    ELSE
      UPDATE public.employees SET linked_invitation_id = NULL WHERE id = p_employee_id;
    END IF;
  END IF;

  IF v_target_user_id IS NOT NULL THEN
    SELECT r.code, tm.status
    INTO v_target_role_code, v_target_status
    FROM public.tenant_memberships tm
    JOIN public.roles r ON r.id = tm.role_id
    WHERE tm.tenant_id = p_tenant_id AND tm.user_id = v_target_user_id;

    IF FOUND AND v_target_status = 'active' THEN
      v_upd_result := public.update_team_member_access(
        p_tenant_id,
        p_actor_id,
        p_actor_role_code,
        v_target_user_id,
        CASE WHEN v_target_role_code = 'super_admin' THEN 'admin' ELSE v_target_role_code END,
        ARRAY[]::uuid[],
        'revoked'
      );

      IF NOT COALESCE((v_upd_result->>'updated')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_upd_result->>'reason', 'access_revoke_failed') USING ERRCODE = 'P0001';
      END IF;

      v_access_revoked := true;
    END IF;
  END IF;

  IF v_access_revoked OR v_invitation_canceled OR v_invitation_expired THEN
    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'employee_access', p_employee_id, 'revoke_access', p_actor_id,
      jsonb_build_object(
        'target_user_id', v_target_user_id,
        'access_revoked', v_access_revoked,
        'invitation_canceled', v_invitation_canceled,
        'invitation_expired', v_invitation_expired
      )
    );
  END IF;

  IF v_access_revoked THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_values, new_values
    ) VALUES (
      p_tenant_id, p_actor_id, 'TEAM_MEMBER_REVOKED', 'tenant_memberships',
      (v_upd_result->>'membershipId')::uuid,
      jsonb_build_object('roleCode', v_upd_result->>'previousRoleCode', 'status', v_upd_result->>'previousStatus'),
      jsonb_build_object('roleCode', v_upd_result->>'roleCode', 'status', 'revoked', 'storeCount', 0, 'source', 'employee_access_revoke')
    );
  END IF;

  IF v_invitation_canceled AND v_inv.id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_values, new_values
    ) VALUES (
      p_tenant_id, p_actor_id, 'TEAM_INVITATION_REVOKED', 'team_invitations',
      v_inv.id,
      jsonb_build_object('status', 'pending'),
      jsonb_build_object('status', 'revoked', 'source', 'employee_access_revoke')
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', CASE WHEN v_access_revoked OR (v_target_user_id IS NOT NULL AND v_target_status = 'revoked') THEN 'blocked' ELSE 'none' END,
    'accessRevoked', v_access_revoked,
    'invitationCanceled', v_invitation_canceled,
    'invitationExpired', v_invitation_expired,
    'replayed', NOT (v_access_revoked OR v_invitation_canceled OR v_invitation_expired)
  );
END;
$$;

-- ============================================================================
-- 8. RPC atômica e idempotente para desligamento completo (P0):
--    Executa validação, revogação/cancelamento (reutilizando update_team_member_access
--    e proteção do último proprietário) e desligamento em UMA ÚNICA TRANSAÇÃO.
--    Idempotente: não duplica notes nem logs em chamadas repetidas.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.offboard_employee_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_terminated_at date,
  p_notes text,
  p_revoke_access boolean,
  p_actor_id uuid,
  p_actor_role_code text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_snap_user_id uuid;
  v_snap_inv_id uuid;
  v_snap_hired_at date;
  v_employee public.employees%ROWTYPE;
  v_inv public.team_invitations%ROWTYPE;
  v_clean_notes text := NULLIF(trim(p_notes), '');
  v_target_user_id uuid;
  v_target_role_code text;
  v_target_status text;
  v_upd_result jsonb;
  v_access_revoked boolean := false;
  v_invitation_canceled boolean := false;
  v_invitation_expired boolean := false;
  v_was_already_inactive boolean := false;
  v_state_changed boolean := false;
BEGIN
  IF p_terminated_at IS NULL THEN
    RAISE EXCEPTION 'terminated_at_required' USING ERRCODE = 'P0001';
  END IF;

  -- Pré-leitura sem lock para validar antes de qualquer mutação e ordenar locks
  SELECT linked_user_id, linked_invitation_id, hired_at
  INTO v_snap_user_id, v_snap_inv_id, v_snap_hired_at
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_store_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  IF p_terminated_at < v_snap_hired_at THEN
    RAISE EXCEPTION 'terminated_before_hired' USING ERRCODE = 'P0001';
  END IF;

  -- 1. Lock tenant_memberships se houver revogação solicitada
  IF p_revoke_access AND (v_snap_user_id IS NOT NULL OR v_snap_inv_id IS NOT NULL) THEN
    IF p_actor_role_code IS NULL OR p_actor_role_code NOT IN ('owner', 'admin', 'super_admin') THEN
      RAISE EXCEPTION 'forbidden_manage_access' USING ERRCODE = 'P0001';
    END IF;
    PERFORM id FROM public.tenant_memberships
    WHERE tenant_id = p_tenant_id
    ORDER BY id
    FOR UPDATE;
  END IF;

  -- 2. Lock team_invitations
  IF p_revoke_access AND v_snap_inv_id IS NOT NULL THEN
    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE tenant_id = p_tenant_id AND id = v_snap_inv_id
    FOR UPDATE;
  END IF;

  -- 3. Lock employees
  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_terminated_at < v_employee.hired_at THEN
    RAISE EXCEPTION 'terminated_before_hired' USING ERRCODE = 'P0001';
  END IF;

  -- Proteção contra alteração concorrente de vínculo durante pré-leitura
  IF p_revoke_access AND (
    (v_employee.linked_user_id IS DISTINCT FROM v_snap_user_id AND v_snap_user_id IS NULL AND v_snap_inv_id IS NULL)
    OR (v_employee.linked_invitation_id IS NOT NULL AND v_employee.linked_invitation_id IS DISTINCT FROM v_snap_inv_id)
  ) THEN
    RAISE EXCEPTION 'concurrent_access_change' USING ERRCODE = '40001';
  END IF;

  v_was_already_inactive := (v_employee.status = 'inactive');

  -- Executa revogação/cancelamento DENTRO da mesma transação
  IF p_revoke_access THEN
    v_target_user_id := v_employee.linked_user_id;

    IF v_employee.linked_invitation_id IS NOT NULL AND v_inv.id IS NOT NULL THEN
      IF v_inv.status = 'pending' AND v_inv.expires_at > pg_catalog.now() THEN
        SELECT r.code INTO v_target_role_code FROM public.roles r WHERE r.id = v_inv.role_id;
        IF p_actor_role_code <> 'owner' AND v_target_role_code = 'owner' THEN
          RAISE EXCEPTION 'forbidden_owner' USING ERRCODE = 'P0001';
        END IF;
        UPDATE public.team_invitations
        SET status = 'revoked', revoked_at = pg_catalog.now()
        WHERE id = v_inv.id AND status = 'pending';
        v_invitation_canceled := true;
      ELSIF v_inv.status = 'pending' AND v_inv.expires_at <= pg_catalog.now() THEN
        UPDATE public.team_invitations
        SET status = 'expired'
        WHERE id = v_inv.id AND status = 'pending';
        v_invitation_expired := true;
      ELSIF v_inv.status = 'accepted' AND v_inv.accepted_by IS NOT NULL THEN
        -- Nunca sobrescreve convite aceito; revoga o acesso do accepted_by!
        IF v_target_user_id IS NULL THEN
          v_target_user_id := v_inv.accepted_by;
        END IF;
      END IF;
    END IF;

    IF v_target_user_id IS NOT NULL THEN
      SELECT r.code, tm.status
      INTO v_target_role_code, v_target_status
      FROM public.tenant_memberships tm
      JOIN public.roles r ON r.id = tm.role_id
      WHERE tm.tenant_id = p_tenant_id AND tm.user_id = v_target_user_id;

      IF FOUND AND v_target_status = 'active' THEN
        v_upd_result := public.update_team_member_access(
          p_tenant_id,
          p_actor_id,
          p_actor_role_code,
          v_target_user_id,
          CASE WHEN v_target_role_code = 'super_admin' THEN 'admin' ELSE v_target_role_code END,
          ARRAY[]::uuid[],
          'revoked'
        );

        IF NOT COALESCE((v_upd_result->>'updated')::boolean, false) THEN
          RAISE EXCEPTION '%', COALESCE(v_upd_result->>'reason', 'access_revoke_failed') USING ERRCODE = 'P0001';
        END IF;

        v_access_revoked := true;
      END IF;
    END IF;
  END IF;

  -- Idempotência real: se já desligado na mesma data e nada mudou no acesso, não duplica notes nem logs
  IF v_was_already_inactive
     AND v_employee.terminated_at = p_terminated_at
     AND NOT v_access_revoked
     AND NOT v_invitation_canceled
     AND NOT v_invitation_expired THEN
    RETURN jsonb_build_object(
      'ok', true,
      'replayed', true,
      'employee_id', p_employee_id,
      'status', v_employee.status,
      'terminated_at', v_employee.terminated_at,
      'accessRevoked', false,
      'invitationCanceled', false
    );
  END IF;

  v_state_changed := NOT v_was_already_inactive
    OR v_employee.terminated_at IS DISTINCT FROM p_terminated_at
    OR v_access_revoked
    OR v_invitation_canceled
    OR v_invitation_expired;

  UPDATE public.employees
  SET status = 'inactive',
      terminated_at = p_terminated_at,
      linked_invitation_id = CASE
        WHEN (v_invitation_canceled OR v_invitation_expired) THEN NULL
        ELSE linked_invitation_id
      END,
      notes = CASE
        WHEN v_clean_notes IS NULL THEN notes
        WHEN v_was_already_inactive THEN notes
        WHEN notes IS NULL OR trim(notes) = '' THEN v_clean_notes
        WHEN pg_catalog.strpos(notes, v_clean_notes) > 0 THEN notes
        ELSE pg_catalog.left(notes || E'\nDesligamento: ' || v_clean_notes, 1000)
      END
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  RETURNING * INTO v_employee;

  IF v_state_changed THEN
    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'employee', p_employee_id, 'offboard', p_actor_id,
      jsonb_build_object(
        'terminated_at', p_terminated_at,
        'access_revoked', v_access_revoked,
        'invitation_canceled', v_invitation_canceled,
        'invitation_expired', v_invitation_expired,
        'has_notes', (v_clean_notes IS NOT NULL)
      )
    );
  END IF;

  IF v_access_revoked THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_values, new_values
    ) VALUES (
      p_tenant_id, p_actor_id, 'TEAM_MEMBER_REVOKED', 'tenant_memberships',
      (v_upd_result->>'membershipId')::uuid,
      jsonb_build_object('roleCode', v_upd_result->>'previousRoleCode', 'status', v_upd_result->>'previousStatus'),
      jsonb_build_object('roleCode', v_upd_result->>'roleCode', 'status', 'revoked', 'storeCount', 0, 'source', 'employee_offboard')
    );
  END IF;

  IF v_invitation_canceled AND v_inv.id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_values, new_values
    ) VALUES (
      p_tenant_id, p_actor_id, 'TEAM_INVITATION_REVOKED', 'team_invitations',
      v_inv.id,
      jsonb_build_object('status', 'pending'),
      jsonb_build_object('status', 'revoked', 'source', 'employee_offboard')
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'replayed', false,
    'employee_id', p_employee_id,
    'status', v_employee.status,
    'terminated_at', v_employee.terminated_at,
    'accessRevoked', v_access_revoked,
    'invitationCanceled', v_invitation_canceled
  );
END;
$$;

-- ============================================================================
-- 9. Listagem e paginação server-side com filtro accessStatus (P1)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_employee_ids_filtered(
  p_tenant_id uuid,
  p_store_id uuid,
  p_status text,
  p_employment_type text,
  p_access_status text,
  p_search text,
  p_limit integer,
  p_offset integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_safe_search text := NULLIF(trim(regexp_replace(COALESCE(p_search, ''), '[%_,]', '', 'g')), '');
  v_total bigint := 0;
  v_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  WITH base AS (
    SELECT
      e.id,
      e.full_name,
      CASE
        WHEN e.linked_user_id IS NOT NULL THEN
          CASE tm.status
            WHEN 'active' THEN 'active'
            WHEN 'revoked' THEN 'blocked'
            ELSE 'none'
          END
        WHEN e.linked_invitation_id IS NOT NULL THEN
          CASE
            WHEN ti.status = 'pending' AND ti.expires_at > pg_catalog.now() THEN 'invite_pending'
            WHEN ti.status = 'accepted' THEN
              CASE tm_acc.status
                WHEN 'active' THEN 'active'
                WHEN 'revoked' THEN 'blocked'
                ELSE 'none'
              END
            ELSE 'none'
          END
        ELSE 'none'
      END AS effective_access_status
    FROM public.employees e
    JOIN public.employee_stores es
      ON es.tenant_id = e.tenant_id
     AND es.employee_id = e.id
     AND es.store_id = p_store_id
     AND es.active = true
    LEFT JOIN public.tenant_memberships tm
      ON tm.tenant_id = e.tenant_id
     AND tm.user_id = e.linked_user_id
    LEFT JOIN public.team_invitations ti
      ON ti.tenant_id = e.tenant_id
     AND ti.id = e.linked_invitation_id
    LEFT JOIN public.tenant_memberships tm_acc
      ON tm_acc.tenant_id = e.tenant_id
     AND ti.status = 'accepted'
     AND tm_acc.user_id = ti.accepted_by
    WHERE e.tenant_id = p_tenant_id
      AND (p_status = 'all' OR e.status = p_status)
      AND (p_employment_type = 'all' OR e.employment_type = p_employment_type)
      AND (
        v_safe_search IS NULL
        OR e.full_name ILIKE '%' || v_safe_search || '%'
        OR e.role_title ILIKE '%' || v_safe_search || '%'
      )
  ),
  filtered AS (
    SELECT id, full_name
    FROM base
    WHERE p_access_status = 'all' OR effective_access_status = p_access_status
  ),
  counted AS (
    SELECT COUNT(*) AS total FROM filtered
  ),
  paged AS (
    SELECT id
    FROM filtered
    ORDER BY full_name ASC, id ASC
    LIMIT GREATEST(1, LEAST(200, COALESCE(p_limit, 100)))
    OFFSET GREATEST(0, COALESCE(p_offset, 0))
  )
  SELECT
    (SELECT total FROM counted),
    COALESCE((SELECT array_agg(id) FROM paged), ARRAY[]::uuid[])
  INTO v_total, v_ids;

  RETURN jsonb_build_object(
    'total', v_total,
    'ids', pg_catalog.to_jsonb(v_ids)
  );
END;
$$;

-- ============================================================================
-- 10. Atualização aditiva de accept_team_invitation:
--     Ordem canônica: advisory('identity') -> tenant_memberships (ORDER BY id)
--                     -> team_invitations -> employees -> advisory('emp_user_link')
--     Elimina deadlock inclusive quando o destinatário já possui membership
--     existente (ex.: usuário previamente revogado).
--     Preserva integralmente proteção MVP-16D e promove SOMENTE vínculo explícito.
--     Em caso de conflito de vínculo, mantém linked_invitation_id para sinalizar conflito
--     (nunca exibe "Sem acesso" quando houve concessão efetiva!).
-- ============================================================================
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
    v_snap_tenant_id UUID;
    v_inv public.team_invitations%ROWTYPE;
    v_role public.roles%ROWTYPE;
    v_valid_store_ids UUID[];
    v_store_id UUID;
    v_clean_email TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_user_email, '')));
    v_fallback_name TEXT := pg_catalog.split_part(v_clean_email, '@', 1);
    v_resolved_name TEXT := COALESCE(NULLIF(pg_catalog.btrim(p_user_full_name), ''), NULLIF(v_fallback_name, ''), 'Colaborador');
    v_existing_kind TEXT;
    v_emp public.employees%ROWTYPE;
    v_linked_employee_id UUID := NULL;
    v_link_conflict BOOLEAN := FALSE;
BEGIN
    IF p_token_hash IS NULL OR pg_catalog.length(p_token_hash) < 32 OR p_user_id IS NULL OR v_clean_email = '' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'invalid_input');
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity:' || p_user_id::text, 0));

    SELECT ic.identity_kind INTO v_existing_kind
    FROM public.identity_classifications ic
    WHERE ic.auth_user_id = p_user_id;

    IF v_existing_kind = 'consumer' OR EXISTS (SELECT 1 FROM public.consumer_accounts ca WHERE ca.auth_user_id = p_user_id) THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'consumer_identity_isolated');
    END IF;

    IF v_existing_kind = 'platform' OR EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_user_id AND pu.status <> 'revoked') THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'platform_identity_isolated');
    END IF;

    -- Pré-leitura sem lock apenas para descobrir tenant_id e adquirir locks na ordem canônica global:
    -- tenant_memberships (ORDER BY id) -> team_invitations -> employees.
    SELECT tenant_id INTO v_snap_tenant_id
    FROM public.team_invitations
    WHERE token_hash = p_token_hash;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'not_found');
    END IF;

    -- 1. Lock tenant_memberships (mesma ordem de update_team_member_access, revoke e offboard)
    PERFORM id
    FROM public.tenant_memberships
    WHERE tenant_id = v_snap_tenant_id
    ORDER BY id
    FOR UPDATE;

    -- 2. Lock team_invitations
    SELECT * INTO v_inv
    FROM public.team_invitations
    WHERE token_hash = p_token_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'not_found');
    END IF;

    IF v_inv.tenant_id IS DISTINCT FROM v_snap_tenant_id THEN
        RAISE EXCEPTION 'concurrent_access_change' USING ERRCODE = '40001';
    END IF;

    IF v_inv.status = 'revoked' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'revoked');
    END IF;

    IF v_inv.status = 'accepted' THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'already_used');
    END IF;

    IF v_inv.status = 'expired' OR v_inv.expires_at <= pg_catalog.now() THEN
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

    SELECT COALESCE(pg_catalog.array_agg(s.id), '{}'::uuid[])
    INTO v_valid_store_ids
    FROM public.stores AS s
    WHERE s.tenant_id = v_inv.tenant_id
      AND s.status = 'active'
      AND s.id = ANY(COALESCE(v_inv.store_ids, '{}'::uuid[]));

    IF v_role.code NOT IN ('owner', 'admin') AND pg_catalog.cardinality(v_valid_store_ids) = 0 THEN
        RETURN jsonb_build_object('accepted', false, 'reason', 'stores_required');
    END IF;

    INSERT INTO public.identity_classifications (auth_user_id, identity_kind, status)
    VALUES (p_user_id, 'operational', 'active')
    ON CONFLICT (auth_user_id) DO NOTHING;

    INSERT INTO public.profiles (id, email, full_name)
    VALUES (p_user_id, v_clean_email, v_resolved_name)
    ON CONFLICT (id) DO UPDATE
        SET email = EXCLUDED.email,
            full_name = COALESCE(NULLIF(pg_catalog.btrim(public.profiles.full_name), ''), EXCLUDED.full_name);

    UPDATE public.team_invitations
    SET status = 'accepted',
        accepted_by = p_user_id,
        accepted_at = pg_catalog.now()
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

    -- Promoção exclusiva de vínculo explícito por linked_invitation_id
    SELECT * INTO v_emp
    FROM public.employees
    WHERE tenant_id = v_inv.tenant_id
      AND linked_invitation_id = v_inv.id
    FOR UPDATE;

    IF FOUND THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('emp_user_link:' || v_inv.tenant_id::text || ':' || p_user_id::text, 0)
        );

        IF v_emp.linked_user_id IS NULL AND NOT EXISTS (
            SELECT 1 FROM public.employees
            WHERE tenant_id = v_inv.tenant_id
              AND linked_user_id = p_user_id
              AND id <> v_emp.id
        ) THEN
            UPDATE public.employees
            SET linked_user_id = p_user_id,
                linked_invitation_id = NULL
            WHERE id = v_emp.id;

            v_linked_employee_id := v_emp.id;

            INSERT INTO public.employee_audit_logs (
                tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
            ) VALUES (
                v_inv.tenant_id, NULL, 'employee_access', v_emp.id, 'access_invitation_accepted', p_user_id,
                jsonb_build_object(
                    'invitation_id', v_inv.id,
                    'linked_user_id', p_user_id,
                    'role_code', v_role.code
                )
            );
        ELSE
            -- Mantém linked_invitation_id para que a UI/API reflitam o acesso real (accepted_by)
            -- e sinalizem explicitamente o conflito para revisão humana.
            v_link_conflict := TRUE;

            INSERT INTO public.employee_audit_logs (
                tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
            ) VALUES (
                v_inv.tenant_id, NULL, 'employee_access', v_emp.id, 'access_invitation_link_conflict', p_user_id,
                jsonb_build_object(
                    'invitation_id', v_inv.id,
                    'existing_linked_user_id', v_emp.linked_user_id,
                    'attempted_user_id', p_user_id
                )
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'accepted', true,
        'invitationId', v_inv.id,
        'tenantId', v_inv.tenant_id,
        'roleCode', v_role.code,
        'storeIds', pg_catalog.to_jsonb(v_valid_store_ids),
        'linkedEmployeeId', v_linked_employee_id,
        'linkConflict', v_link_conflict
    );
END;
$$;

-- ============================================================================
-- 11. ACL restrito exclusivamente a service_role
-- ============================================================================
REVOKE ALL ON FUNCTION public.create_employee_atomic(uuid, uuid, text, text, text, text, text, text, date, uuid, uuid[], uuid, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_employee_atomic(uuid, uuid, text, text, text, text, text, text, date, uuid, uuid[], uuid, text, jsonb, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.update_employee_atomic(uuid, uuid, uuid, jsonb, uuid[], uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_employee_atomic(uuid, uuid, uuid, jsonb, uuid[], uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.link_employee_access_atomic(uuid, uuid, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_employee_access_atomic(uuid, uuid, uuid, text, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_employee_access_atomic(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_employee_access_atomic(uuid, uuid, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.offboard_employee_atomic(uuid, uuid, uuid, date, text, boolean, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.offboard_employee_atomic(uuid, uuid, uuid, date, text, boolean, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.list_employee_ids_filtered(uuid, uuid, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_employee_ids_filtered(uuid, uuid, text, text, text, text, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_team_invitation(TEXT, UUID, TEXT, TEXT) TO service_role;

COMMIT;
