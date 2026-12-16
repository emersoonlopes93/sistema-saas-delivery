-- ============================================================================
-- Migration 20261216120000: MVP-14B Impressão Bluetooth ESC/POS no Gestor Android
-- Regras:
--   1. Adiciona transporte bluetooth_classic com validação estrita de MAC
--   2. Separa agent_type e allowed_transports autoritativos de metadados informativos
--   3. Cria associação explícita e autorizada print_agent_printers com exclusividade
--      por impressora e por endereço MAC Bluetooth físico na unidade
--   4. Cria tokens curtos de pareamento único (print_agent_pairing_tokens) com
--      troca atômica via RPC exchange_android_agent_pairing
--   5. Estende print_jobs + print_job_attempts mantendo attempt_count monotônico
--      (F01), lease/fencing estrito em renew/complete/fail (F04), lock ordering
--      consistente (F03), autorização multi-loja (F02) e reconciliação/resolução
--      auditada (F07)
--   6. Preserva assinaturas das 6 RPCs auditadas por 20261208213223_mvp21a_printing_rpc_acl.sql
-- ============================================================================

BEGIN;

-- 1. store_printers: suportar bluetooth_classic com MAC normalizado
ALTER TABLE public.store_printers
  DROP CONSTRAINT IF EXISTS store_printers_connection_type_check;

ALTER TABLE public.store_printers
  ADD CONSTRAINT store_printers_connection_type_check
  CHECK (connection_type IN ('tcp_raw', 'windows_spooler', 'simulator', 'bluetooth_classic'));

ALTER TABLE public.store_printers
  DROP CONSTRAINT IF EXISTS store_printers_bluetooth_mac_check;

ALTER TABLE public.store_printers
  ADD CONSTRAINT store_printers_bluetooth_mac_check
  CHECK (
    connection_type <> 'bluetooth_classic'
    OR (
      connection_target ~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$'
      AND connection_target NOT IN ('00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF')
    )
  );

-- 2. print_agents: tipo autoritativo e capacidades imutáveis pelo cliente
ALTER TABLE public.print_agents
  ADD COLUMN IF NOT EXISTS agent_type text NOT NULL DEFAULT 'windows_desktop',
  ADD COLUMN IF NOT EXISTS allowed_transports text[] NOT NULL DEFAULT ARRAY['tcp_raw', 'windows_spooler', 'simulator']::text[],
  ADD COLUMN IF NOT EXISTS owner_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS device_installation_id text NULL;

ALTER TABLE public.print_agents
  DROP CONSTRAINT IF EXISTS print_agents_agent_type_check;

ALTER TABLE public.print_agents
  ADD CONSTRAINT print_agents_agent_type_check
  CHECK (agent_type IN ('windows_desktop', 'android_mobile'));

ALTER TABLE public.print_agents
  DROP CONSTRAINT IF EXISTS print_agents_allowed_transports_check;

ALTER TABLE public.print_agents
  ADD CONSTRAINT print_agents_allowed_transports_check
  CHECK (
    allowed_transports <@ ARRAY['tcp_raw', 'windows_spooler', 'simulator', 'bluetooth_classic']::text[]
    AND cardinality(allowed_transports) >= 1
    AND (
      (agent_type = 'windows_desktop' AND allowed_transports <@ ARRAY['tcp_raw', 'windows_spooler', 'simulator']::text[])
      OR (agent_type = 'android_mobile' AND allowed_transports = ARRAY['bluetooth_classic']::text[])
    )
  );

-- 3. Associação explícita entre agente e impressora (exclusividade por printer_id e por MAC físico na loja)
CREATE TABLE IF NOT EXISTS public.print_agent_printers (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  printer_id uuid NOT NULL,
  bluetooth_mac text NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, printer_id),
  UNIQUE (printer_id),
  FOREIGN KEY (tenant_id, store_id, agent_id)
    REFERENCES public.print_agents(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, printer_id)
    REFERENCES public.store_printers(tenant_id, store_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS print_agent_printers_bt_mac_uidx
  ON public.print_agent_printers (tenant_id, store_id, bluetooth_mac)
  WHERE bluetooth_mac IS NOT NULL;

CREATE INDEX IF NOT EXISTS print_agent_printers_store_agent_idx
  ON public.print_agent_printers (tenant_id, store_id, agent_id);

CREATE OR REPLACE FUNCTION public._sync_print_agent_printer_bt_mac()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent_type text;
  v_other_exists boolean := false;
BEGIN
  SELECT pa.agent_type INTO v_agent_type
  FROM public.print_agents pa
  WHERE pa.tenant_id = NEW.tenant_id
    AND pa.store_id = NEW.store_id
    AND pa.id = NEW.agent_id;

  IF v_agent_type = 'android_mobile' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.print_agent_printers pap
      WHERE pap.tenant_id = NEW.tenant_id
        AND pap.store_id = NEW.store_id
        AND pap.agent_id = NEW.agent_id
        AND pap.printer_id <> NEW.printer_id
    ) INTO v_other_exists;

    IF v_other_exists THEN
      RAISE EXCEPTION 'android_agent_single_printer_only' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT CASE WHEN sp.connection_type = 'bluetooth_classic' THEN upper(sp.connection_target) ELSE NULL END
    INTO NEW.bluetooth_mac
  FROM public.store_printers sp
  WHERE sp.tenant_id = NEW.tenant_id
    AND sp.store_id = NEW.store_id
    AND sp.id = NEW.printer_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_sync_print_agent_printer_bt_mac ON public.print_agent_printers;
CREATE TRIGGER trigger_sync_print_agent_printer_bt_mac
  BEFORE INSERT OR UPDATE ON public.print_agent_printers
  FOR EACH ROW EXECUTE FUNCTION public._sync_print_agent_printer_bt_mac();

-- 4. Códigos temporários de pareamento único para Gestor Android
CREATE TABLE IF NOT EXISTS public.print_agent_pairing_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_name text NOT NULL CHECK (char_length(btrim(agent_name)) BETWEEN 2 AND 80),
  device_installation_id text NULL,
  printer_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  code_hash text NOT NULL UNIQUE CHECK (char_length(code_hash) = 64),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  created_agent_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS print_agent_pairing_tokens_lookup_idx
  ON public.print_agent_pairing_tokens (tenant_id, store_id, expires_at DESC);

-- 5. Extensão auditável de print_jobs e print_job_attempts (F01: max_attempts até 100 para retries seguros sem resetar attempt_count)
ALTER TABLE public.print_jobs
  DROP CONSTRAINT IF EXISTS print_jobs_max_attempts_check;

ALTER TABLE public.print_jobs
  ADD CONSTRAINT print_jobs_max_attempts_check
  CHECK (max_attempts BETWEEN 1 AND 100);

ALTER TABLE public.print_jobs
  ADD COLUMN IF NOT EXISTS attempt_phase text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS is_indeterminate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS indeterminate_reason text NULL,
  ADD COLUMN IF NOT EXISTS indeterminate_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS dispatch_authorized_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS dispatch_authorized_attempt integer NULL,
  ADD COLUMN IF NOT EXISTS claimed_connection_type text NULL,
  ADD COLUMN IF NOT EXISTS claimed_connection_target text NULL,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS resolved_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolution_action text NULL,
  ADD COLUMN IF NOT EXISTS resolution_note text NULL;

ALTER TABLE public.print_jobs
  DROP CONSTRAINT IF EXISTS print_jobs_attempt_phase_check;

ALTER TABLE public.print_jobs
  ADD CONSTRAINT print_jobs_attempt_phase_check
  CHECK (attempt_phase IN ('none', 'claimed', 'dispatch_authorized', 'completed', 'failed_before_dispatch', 'indeterminate'));

ALTER TABLE public.print_jobs
  DROP CONSTRAINT IF EXISTS print_jobs_resolution_action_check;

ALTER TABLE public.print_jobs
  ADD CONSTRAINT print_jobs_resolution_action_check
  CHECK (resolution_action IS NULL OR resolution_action IN ('confirmed_printed', 'marked_failed'));

ALTER TABLE public.print_jobs
  DROP CONSTRAINT IF EXISTS print_jobs_indeterminate_state_check;

ALTER TABLE public.print_jobs
  ADD CONSTRAINT print_jobs_indeterminate_state_check
  CHECK (NOT is_indeterminate OR (status = 'failed' AND attempt_phase = 'indeterminate'));

CREATE TABLE IF NOT EXISTS public.print_job_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  job_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  printer_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  lease_token text NOT NULL,
  connection_type text NOT NULL,
  connection_target text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('claimed', 'dispatch_authorized', 'completed', 'failed_before_dispatch', 'indeterminate', 'resolved_failed')),
  dispatch_authorized_at timestamptz NULL,
  completed_at timestamptz NULL,
  delivery_confirmation text NULL,
  error_code text NULL,
  error_message text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, attempt_number),
  FOREIGN KEY (tenant_id, store_id, job_id)
    REFERENCES public.print_jobs(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, agent_id)
    REFERENCES public.print_agents(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, printer_id)
    REFERENCES public.store_printers(tenant_id, store_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS print_job_attempts_lookup_idx
  ON public.print_job_attempts (tenant_id, store_id, job_id, attempt_number DESC);

-- 6. RLS e ACL restritiva nas novas tabelas
ALTER TABLE public.print_agent_printers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_agent_pairing_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_job_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.print_agent_printers,
  public.print_agent_pairing_tokens,
  public.print_job_attempts
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.print_agent_printers,
  public.print_agent_pairing_tokens,
  public.print_job_attempts
TO service_role;

DROP POLICY IF EXISTS print_agent_printers_tenant_isolation ON public.print_agent_printers;
CREATE POLICY print_agent_printers_tenant_isolation
  ON public.print_agent_printers
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS print_job_attempts_tenant_isolation ON public.print_job_attempts;
CREATE POLICY print_job_attempts_tenant_isolation
  ON public.print_job_attempts
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

-- 7. Helper interno de autorização multi-loja, RBAC e entitlement para agentes Android (F02/R05)
CREATE OR REPLACE FUNCTION public._verify_android_agent_access(
  p_tenant_id uuid,
  p_store_id uuid,
  p_user_id uuid,
  p_required_permission text DEFAULT 'printing:print'
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_role_code text;
  v_store_active boolean;
  v_store_ok boolean;
  v_perm_ok boolean := false;
  v_sub RECORD;
  v_entitlement_ok boolean := false;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT (s.status = 'active')
    INTO v_store_active
  FROM public.stores s
  JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.tenant_id = p_tenant_id
    AND s.id = p_store_id
    AND t.status = 'active';

  IF COALESCE(v_store_active, false) IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT r.code
    INTO v_role_code
  FROM public.tenant_memberships tm
  JOIN public.roles r ON r.id = tm.role_id
  WHERE tm.tenant_id = p_tenant_id
    AND tm.user_id = p_user_id
    AND tm.status = 'active'
  LIMIT 1;

  IF v_role_code IS NULL THEN
    RETURN false;
  END IF;

  IF p_required_permission = 'printing:print' THEN
    v_perm_ok := v_role_code IN ('owner', 'admin', 'manager', 'cashier', 'attendant', 'kitchen');
  ELSIF p_required_permission = 'printing:manage' THEN
    v_perm_ok := v_role_code IN ('owner', 'admin', 'manager');
  ELSE
    v_perm_ok := false;
  END IF;

  IF NOT v_perm_ok THEN
    RETURN false;
  END IF;

  IF v_role_code NOT IN ('owner', 'admin') THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.store_memberships sm
      WHERE sm.store_id = p_store_id
        AND sm.user_id = p_user_id
        AND sm.status = 'active'
    ) INTO v_store_ok;

    IF COALESCE(v_store_ok, false) IS NOT TRUE THEN
      RETURN false;
    END IF;
  END IF;

  -- Validação oficial de entitlement do módulo 'orders' (espelhando EntitlementsService)
  SELECT s.id, s.status, s.trial_ends_at, s.grace_ends_at, s.plan_id, s.plan_version_id
    INTO v_sub
  FROM public.subscriptions s
  WHERE s.tenant_id = p_tenant_id
    AND s.status <> 'canceled'
  ORDER BY s.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_sub.status = 'active' THEN
    NULL;
  ELSIF v_sub.status = 'trialing' THEN
    IF v_sub.trial_ends_at IS NOT NULL AND v_now > v_sub.trial_ends_at THEN
      RETURN false;
    END IF;
  ELSIF v_sub.status IN ('past_due', 'grace') THEN
    IF v_sub.grace_ends_at IS NULL OR v_now > v_sub.grace_ends_at THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  -- Regra oficial EntitlementsService: quando plan_versions.module_keys é não vazia, prevalece sem fallback legado.
  DECLARE
    v_version_keys text[] := NULL;
  BEGIN
    IF v_sub.plan_version_id IS NOT NULL THEN
      SELECT pv.module_keys
        INTO v_version_keys
      FROM public.plan_versions pv
      WHERE pv.id = v_sub.plan_version_id;
    END IF;

    IF v_version_keys IS NOT NULL AND cardinality(v_version_keys) > 0 THEN
      v_entitlement_ok := ('orders' = ANY(v_version_keys));
    ELSIF v_sub.plan_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.plan_entitlements pe
        JOIN public.modules m ON m.id = pe.module_id
        WHERE pe.plan_id = v_sub.plan_id
          AND m.key = 'orders'
      ) INTO v_entitlement_ok;
    END IF;
  END;

  IF NOT v_entitlement_ok THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.subscription_addons sa
      WHERE sa.subscription_id = v_sub.id
        AND sa.status = 'active'
        AND sa.module_key = 'orders'
    ) INTO v_entitlement_ok;
  END IF;

  RETURN COALESCE(v_entitlement_ok, false);
END;
$$;

-- 8. Evolução da RPC claim_print_jobs (mantendo assinatura exata e lock order print_agents -> store_printers -> print_jobs)
CREATE OR REPLACE FUNCTION public.claim_print_jobs(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_limit integer DEFAULT 1,
  p_lease_seconds integer DEFAULT 60,
  p_destination text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 20);
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 300));
  v_agent public.print_agents%ROWTYPE;
  v_row RECORD;
  v_new_token text;
  v_was_stale boolean;
  v_next_attempt integer;
  v_claimed jsonb := '[]'::jsonb;
BEGIN
  -- R01: Adquire FOR UPDATE desde o início (evita deadlock por promoção de FOR SHARE -> UPDATE)
  SELECT *
    INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR UPDATE;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.agent_type = 'android_mobile' THEN
    IF NOT public._verify_android_agent_access(p_tenant_id, p_store_id, v_agent.owner_user_id, 'printing:print') THEN
      RAISE EXCEPTION 'print_agent_membership_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Leases expirados após autorização de envio viram resultado indeterminado (nunca reenfileiram!)
  FOR v_row IN
    SELECT id, printer_id, attempt_count, claimed_by_agent_id
    FROM public.print_jobs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND status = 'processing'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now
      AND (attempt_phase = 'dispatch_authorized' OR dispatch_authorized_attempt = attempt_count)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.print_jobs
    SET status = 'failed',
        attempt_phase = 'indeterminate',
        is_indeterminate = true,
        indeterminate_reason = 'LEASE_EXPIRED_AFTER_DISPATCH_AUTH',
        indeterminate_at = v_now,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error_code = 'INDETERMINATE_LEASE_EXPIRED',
        last_error_message = 'Conexão perdida após autorização de envio. Verifique a impressora antes de reimprimir.',
        updated_at = v_now
    WHERE id = v_row.id;

    UPDATE public.print_job_attempts
    SET phase = 'indeterminate',
        error_code = 'INDETERMINATE_LEASE_EXPIRED',
        error_message = 'Lease expirou após autorização de envio',
        updated_at = v_now
    WHERE job_id = v_row.id
      AND attempt_number = v_row.attempt_count;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, agent_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_row.id, v_row.printer_id, v_row.claimed_by_agent_id,
      'indeterminate_stale_lease', 'processing', 'failed', 'none',
      jsonb_build_object('attemptCount', v_row.attempt_count, 'reason', 'LEASE_EXPIRED_AFTER_DISPATCH_AUTH'),
      v_now
    );
  END LOOP;

  -- Encerra leases expirados anteriores ao envio que esgotaram max_attempts
  FOR v_row IN
    SELECT id, printer_id, attempt_count, max_attempts
    FROM public.print_jobs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND status = 'processing'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now
      AND attempt_phase <> 'dispatch_authorized'
      AND (dispatch_authorized_attempt IS NULL OR dispatch_authorized_attempt <> attempt_count)
      AND attempt_count >= max_attempts
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.print_jobs
    SET status = 'failed',
        attempt_phase = 'failed_before_dispatch',
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
        last_error_message = COALESCE(last_error_message, 'Agente perdeu conectividade após atingir o limite máximo de tentativas.'),
        updated_at = v_now
    WHERE id = v_row.id;

    UPDATE public.print_job_attempts
    SET phase = 'failed_before_dispatch',
        error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
        updated_at = v_now
    WHERE job_id = v_row.id
      AND attempt_number = v_row.attempt_count;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, agent_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_row.id, v_row.printer_id, p_agent_id,
      'failed_stale_lease', 'processing', 'failed', 'none',
      jsonb_build_object('attemptCount', v_row.attempt_count, 'maxAttempts', v_row.max_attempts),
      v_now
    );
  END LOOP;

  IF v_agent.agent_type = 'android_mobile' THEN
    v_limit := 1;
  END IF;

  FOR v_row IN
    SELECT
      pj.*,
      sp.name AS printer_name,
      sp.connection_type,
      sp.connection_target,
      sp.supports_bidirectional_ack,
      sp.cut_paper,
      sp.beep_on_print
    FROM public.print_jobs pj
    JOIN public.store_printers sp
      ON sp.tenant_id = pj.tenant_id
     AND sp.store_id = pj.store_id
     AND sp.id = pj.printer_id
    WHERE pj.tenant_id = p_tenant_id
      AND pj.store_id = p_store_id
      AND sp.is_active = true
      AND sp.connection_type = ANY(v_agent.allowed_transports)
      AND (
        v_agent.agent_type <> 'android_mobile'
        OR EXISTS (
          SELECT 1
          FROM public.print_agent_printers pap
          WHERE pap.tenant_id = pj.tenant_id
            AND pap.store_id = pj.store_id
            AND pap.agent_id = p_agent_id
            AND pap.printer_id = pj.printer_id
        )
      )
      AND pj.is_indeterminate = false
      AND pj.attempt_phase <> 'dispatch_authorized'
      AND pj.dispatch_authorized_attempt IS NULL
      AND (p_destination IS NULL OR pj.destination = p_destination)
      AND (
        (pj.status = 'pending' AND (pj.next_retry_at IS NULL OR pj.next_retry_at <= v_now))
        OR (
          pj.status = 'processing'
          AND pj.lease_expires_at IS NOT NULL
          AND pj.lease_expires_at < v_now
          AND pj.attempt_count < pj.max_attempts
        )
      )
    ORDER BY pj.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF pj SKIP LOCKED
  LOOP
    v_was_stale := (v_row.status = 'processing');
    v_next_attempt := v_row.attempt_count + 1;
    v_new_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

    UPDATE public.print_jobs
    SET status = 'processing',
        attempt_count = v_next_attempt,
        attempt_phase = 'claimed',
        dispatch_authorized_at = NULL,
        dispatch_authorized_attempt = NULL,
        claimed_connection_type = v_row.connection_type,
        claimed_connection_target = v_row.connection_target,
        lease_token = v_new_token,
        lease_expires_at = v_now + v_lease,
        claimed_by_agent_id = p_agent_id,
        next_retry_at = NULL,
        updated_at = v_now
    WHERE id = v_row.id;

    INSERT INTO public.print_job_attempts (
      tenant_id, store_id, job_id, agent_id, printer_id,
      attempt_number, lease_token, connection_type, connection_target, phase, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, v_row.id, p_agent_id, v_row.printer_id,
      v_next_attempt, v_new_token, v_row.connection_type, v_row.connection_target, 'claimed', v_now, v_now
    );

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, agent_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_row.id, v_row.printer_id, p_agent_id,
      CASE WHEN v_was_stale THEN 'recovered_stale_lease' ELSE 'claimed' END,
      v_row.status, 'processing', v_row.delivery_confirmation,
      jsonb_build_object(
        'attemptCount', v_next_attempt,
        'recoveredStaleLease', v_was_stale,
        'connectionType', v_row.connection_type
      ),
      v_now
    );

    v_claimed := v_claimed || jsonb_build_array(
      jsonb_build_object(
        'id', v_row.id,
        'printerId', v_row.printer_id,
        'printerName', v_row.printer_name,
        'connectionType', v_row.connection_type,
        'connectionTarget', v_row.connection_target,
        'supportsBidirectionalAck', v_row.supports_bidirectional_ack,
        'cutPaper', v_row.cut_paper,
        'beepOnPrint', v_row.beep_on_print,
        'destination', v_row.destination,
        'documentType', v_row.document_type,
        'paperWidth', v_row.paper_width,
        'copies', v_row.copies,
        'isReprint', v_row.is_reprint,
        'reprintSequence', v_row.reprint_sequence,
        'attemptCount', v_next_attempt,
        'attemptNumber', v_next_attempt,
        'maxAttempts', v_row.max_attempts,
        'leaseToken', v_new_token,
        'leaseExpiresAt', v_now + v_lease,
        'escposPayloadBase64', v_row.escpos_payload_base64,
        'renderedText', v_row.rendered_text,
        'payloadSha256', v_row.payload_sha256
      )
    );
  END LOOP;

  UPDATE public.print_agents
  SET last_seen_at = v_now,
      updated_at = v_now
  WHERE id = p_agent_id;

  RETURN jsonb_build_object('jobs', v_claimed);
END;
$$;

-- 9. Autorização durável antes do primeiro byte (lock order: print_agents -> store_printers -> print_jobs)
CREATE OR REPLACE FUNCTION public.authorize_print_job_dispatch(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_attempt_number integer,
  p_printer_id uuid DEFAULT NULL,
  p_payload_sha256 text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_agent public.print_agents%ROWTYPE;
  v_printer public.store_printers%ROWTYPE;
  v_job public.print_jobs%ROWTYPE;
  v_target_printer_id uuid := p_printer_id;
  v_has_assoc boolean := true;
BEGIN
  -- Resolve printer_id antes de adquirir locks para preservar estritamente a ordem print_agents -> store_printers -> print_jobs
  IF v_target_printer_id IS NULL THEN
    SELECT pj.printer_id INTO v_target_printer_id
    FROM public.print_jobs pj
    WHERE pj.tenant_id = p_tenant_id
      AND pj.store_id = p_store_id
      AND pj.id = p_job_id;
  END IF;

  -- 1) Lock print_agents
  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR SHARE;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  -- 2) Lock store_printers (sempre antes de print_jobs)
  IF v_target_printer_id IS NOT NULL THEN
    SELECT * INTO v_printer
    FROM public.store_printers
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = v_target_printer_id
    FOR SHARE;
  END IF;

  -- 3) Lock print_jobs
  SELECT * INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_target_printer_id IS DISTINCT FROM v_job.printer_id THEN
    RAISE EXCEPTION 'print_job_printer_mismatch' USING ERRCODE = 'P0001';
  END IF;

  -- Revalida autorização efetiva após aquisição de todos os locks (R05: impede uso de estado anterior à espera de lock)
  IF v_agent.agent_type = 'android_mobile' THEN
    IF NOT public._verify_android_agent_access(p_tenant_id, p_store_id, v_agent.owner_user_id, 'printing:print') THEN
      RAISE EXCEPTION 'print_agent_membership_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.attempt_count IS DISTINCT FROM p_attempt_number
     OR v_job.is_indeterminate = true THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < clock_timestamp() THEN
    RAISE EXCEPTION 'print_job_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  IF p_printer_id IS NOT NULL AND p_printer_id IS DISTINCT FROM v_job.printer_id THEN
    RAISE EXCEPTION 'print_job_printer_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF p_payload_sha256 IS NOT NULL AND p_payload_sha256 IS DISTINCT FROM v_job.payload_sha256 THEN
    RAISE EXCEPTION 'print_job_payload_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_printer.id IS NULL OR NOT v_printer.is_active THEN
    RAISE EXCEPTION 'printer_inactive' USING ERRCODE = 'P0001';
  END IF;

  IF NOT (v_printer.connection_type = ANY(v_agent.allowed_transports)) THEN
    RAISE EXCEPTION 'printer_transport_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.claimed_connection_type IS DISTINCT FROM v_printer.connection_type
     OR v_job.claimed_connection_target IS DISTINCT FROM v_printer.connection_target THEN
    RAISE EXCEPTION 'printer_configuration_changed' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.agent_type = 'android_mobile' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.print_agent_printers pap
      WHERE pap.tenant_id = p_tenant_id
        AND pap.store_id = p_store_id
        AND pap.agent_id = p_agent_id
        AND pap.printer_id = v_job.printer_id
    ) INTO v_has_assoc;

    IF NOT v_has_assoc THEN
      RAISE EXCEPTION 'printer_association_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_job.attempt_phase = 'dispatch_authorized'
     AND v_job.dispatch_authorized_attempt = p_attempt_number THEN
    RETURN jsonb_build_object(
      'ok', true,
      'alreadyAuthorized', true,
      'jobId', v_job.id,
      'attemptNumber', p_attempt_number,
      'dispatchAuthorizedAt', v_job.dispatch_authorized_at
    );
  END IF;

  UPDATE public.print_jobs
  SET attempt_phase = 'dispatch_authorized',
      dispatch_authorized_at = v_now,
      dispatch_authorized_attempt = p_attempt_number,
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_job_attempts
  SET phase = 'dispatch_authorized',
      dispatch_authorized_at = v_now,
      updated_at = v_now
  WHERE job_id = v_job.id
    AND attempt_number = p_attempt_number;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, agent_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
    'dispatch_authorized', 'processing', 'processing', v_job.delivery_confirmation,
    jsonb_build_object('attemptNumber', p_attempt_number, 'connectionType', v_printer.connection_type),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'alreadyAuthorized', false,
    'jobId', v_job.id,
    'attemptNumber', p_attempt_number,
    'dispatchAuthorizedAt', v_now
  );
END;
$$;

-- 10. renew_print_job_lease (F04: rejeita lease expirado e agente revogado, preservando assinatura)
CREATE OR REPLACE FUNCTION public.renew_print_job_lease(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_lease_seconds integer DEFAULT 60
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent public.print_agents%ROWTYPE;
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 300));
  v_expires_at timestamptz := v_now + v_lease;
BEGIN
  -- R01: FOR UPDATE desde o início (evita deadlock por promoção de FOR SHARE -> UPDATE)
  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR UPDATE;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.agent_type = 'android_mobile' THEN
    IF NOT public._verify_android_agent_access(p_tenant_id, p_store_id, v_agent.owner_user_id, 'printing:print') THEN
      RAISE EXCEPTION 'print_agent_membership_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT *
    INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.is_indeterminate = true THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < clock_timestamp() THEN
    RAISE EXCEPTION 'print_job_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  v_now := clock_timestamp();
  v_expires_at := v_now + v_lease;

  UPDATE public.print_jobs
  SET lease_expires_at = v_expires_at,
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_agents
  SET last_seen_at = v_now,
      updated_at = v_now
  WHERE id = p_agent_id;

  RETURN jsonb_build_object(
    'ok', true,
    'jobId', v_job.id,
    'leaseExpiresAt', v_expires_at
  );
END;
$$;

-- 11. complete_print_job (F04/F07: valida agente ativo, validade temporal e bloqueia hardware_confirmed falso no Bluetooth)
CREATE OR REPLACE FUNCTION public.complete_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_delivery_confirmation text,
  p_hardware_status_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent public.print_agents%ROWTYPE;
  v_job public.print_jobs%ROWTYPE;
  v_attempt public.print_job_attempts%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF p_delivery_confirmation NOT IN ('device_handoff', 'hardware_confirmed') THEN
    RAISE EXCEPTION 'invalid_delivery_confirmation' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
    INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Replay idempotente para a mesma tentativa já concluída
  IF v_job.status = 'completed' THEN
    SELECT * INTO v_attempt
    FROM public.print_job_attempts
    WHERE job_id = v_job.id
      AND agent_id = p_agent_id
      AND lease_token = p_lease_token
      AND attempt_number = v_job.attempt_count;

    IF FOUND THEN
      IF v_job.delivery_confirmation IS DISTINCT FROM p_delivery_confirmation THEN
        RAISE EXCEPTION 'print_job_completion_conflict' USING ERRCODE = 'P0001';
      END IF;
      RETURN jsonb_build_object(
        'ok', true,
        'replayed', true,
        'jobId', v_job.id,
        'status', 'completed',
        'deliveryConfirmation', v_job.delivery_confirmation
      );
    END IF;
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.agent_type = 'android_mobile' THEN
    IF NOT public._verify_android_agent_access(p_tenant_id, p_store_id, v_agent.owner_user_id, 'printing:print') THEN
      RAISE EXCEPTION 'print_agent_membership_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < clock_timestamp() THEN
    RAISE EXCEPTION 'print_job_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.claimed_connection_type = 'bluetooth_classic' THEN
    IF v_job.attempt_phase <> 'dispatch_authorized' THEN
      RAISE EXCEPTION 'print_job_dispatch_not_authorized' USING ERRCODE = 'P0001';
    END IF;
    IF p_delivery_confirmation = 'hardware_confirmed' THEN
      RAISE EXCEPTION 'invalid_delivery_confirmation' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.print_jobs
  SET status = 'completed',
      attempt_phase = 'completed',
      is_indeterminate = false,
      delivery_confirmation = p_delivery_confirmation,
      hardware_status_note = p_hardware_status_note,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_job_attempts
  SET phase = 'completed',
      completed_at = v_now,
      delivery_confirmation = p_delivery_confirmation,
      updated_at = v_now
  WHERE job_id = v_job.id
    AND attempt_number = v_job.attempt_count;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, agent_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
    CASE
      WHEN p_delivery_confirmation = 'hardware_confirmed' THEN 'completed_hardware_confirmed'
      ELSE 'completed_device_handoff'
    END,
    'processing', 'completed', p_delivery_confirmation,
    jsonb_build_object('hardwareStatusNote', p_hardware_status_note, 'attemptNumber', v_job.attempt_count),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'replayed', false,
    'jobId', v_job.id,
    'status', 'completed',
    'deliveryConfirmation', p_delivery_confirmation
  );
END;
$$;

-- 12. fail_print_job (F04: valida agente e lease válido; protege resultado indeterminado após autorização de envio)
CREATE OR REPLACE FUNCTION public.fail_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_lease_token text,
  p_error_code text,
  p_error_message text,
  p_retry_delay_seconds integer DEFAULT 15
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent public.print_agents%ROWTYPE;
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := now();
  v_can_retry boolean;
  v_next_status text;
  v_delay integer := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 15), 5), 3600);
  v_next_retry timestamptz := NULL;
  v_err_code text := left(btrim(COALESCE(p_error_code, 'PRINT_ERROR')), 60);
  v_err_msg text := left(btrim(COALESCE(p_error_message, 'Falha de impressão')), 240);
BEGIN
  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR SHARE;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
    INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  -- Se o lease já expirou antes de dispatch_authorized, rejeita falha ordinária tardia
  IF (v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < clock_timestamp())
     AND v_job.attempt_phase <> 'dispatch_authorized'
     AND (v_job.dispatch_authorized_attempt IS NULL OR v_job.dispatch_authorized_attempt <> v_job.attempt_count) THEN
    RAISE EXCEPTION 'print_job_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  -- Após autorização de envio, falha resulta em estado indeterminado (sem retry automático)
  IF v_job.attempt_phase = 'dispatch_authorized'
     OR v_job.dispatch_authorized_attempt = v_job.attempt_count THEN
    UPDATE public.print_jobs
    SET status = 'failed',
        attempt_phase = 'indeterminate',
        is_indeterminate = true,
        indeterminate_reason = v_err_code,
        indeterminate_at = v_now,
        next_retry_at = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error_code = v_err_code,
        last_error_message = v_err_msg,
        updated_at = v_now
    WHERE id = v_job.id;

    UPDATE public.print_job_attempts
    SET phase = 'indeterminate',
        error_code = v_err_code,
        error_message = v_err_msg,
        updated_at = v_now
    WHERE job_id = v_job.id
      AND attempt_number = v_job.attempt_count;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, agent_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
      'indeterminate_after_dispatch_auth', 'processing', 'failed', v_job.delivery_confirmation,
      jsonb_build_object('errorCode', v_err_code, 'errorMessage', v_err_msg, 'attemptNumber', v_job.attempt_count),
      v_now
    );

    RETURN jsonb_build_object(
      'ok', true,
      'jobId', v_job.id,
      'status', 'failed',
      'isIndeterminate', true,
      'retrying', false,
      'nextRetryAt', NULL
    );
  END IF;

  v_can_retry := (v_job.attempt_count < v_job.max_attempts);
  v_next_status := CASE WHEN v_can_retry THEN 'pending' ELSE 'failed' END;
  IF v_can_retry THEN
    v_next_retry := v_now + make_interval(secs => v_delay);
  END IF;

  UPDATE public.print_jobs
  SET status = v_next_status,
      attempt_phase = 'failed_before_dispatch',
      next_retry_at = v_next_retry,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = v_err_code,
      last_error_message = v_err_msg,
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_job_attempts
  SET phase = 'failed_before_dispatch',
      error_code = v_err_code,
      error_message = v_err_msg,
      updated_at = v_now
  WHERE job_id = v_job.id
    AND attempt_number = v_job.attempt_count;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, agent_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
    CASE WHEN v_can_retry THEN 'retry_scheduled' ELSE 'failed' END,
    'processing', v_next_status, v_job.delivery_confirmation,
    jsonb_build_object(
      'errorCode', v_err_code,
      'errorMessage', v_err_msg,
      'attemptCount', v_job.attempt_count,
      'maxAttempts', v_job.max_attempts,
      'nextRetryAt', v_next_retry
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'jobId', v_job.id,
    'status', v_next_status,
    'isIndeterminate', false,
    'retrying', v_can_retry,
    'nextRetryAt', v_next_retry
  );
END;
$$;

-- 13. Reconciliação de confirmação após envio (F07: exige leaseToken, bloqueia sobrescrita de resolução humana)
CREATE OR REPLACE FUNCTION public.reconcile_print_job_completion(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_job_id uuid,
  p_attempt_number integer,
  p_lease_token text,
  p_delivery_confirmation text,
  p_hardware_status_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_agent public.print_agents%ROWTYPE;
  v_job public.print_jobs%ROWTYPE;
  v_attempt public.print_job_attempts%ROWTYPE;
BEGIN
  IF p_delivery_confirmation NOT IN ('device_handoff', 'hardware_confirmed') THEN
    RAISE EXCEPTION 'invalid_delivery_confirmation' USING ERRCODE = 'P0001';
  END IF;

  IF p_lease_token IS NULL OR char_length(btrim(p_lease_token)) < 8 THEN
    RAISE EXCEPTION 'print_job_reconciliation_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR SHARE;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  IF v_agent.agent_type = 'android_mobile' THEN
    IF NOT public._verify_android_agent_access(p_tenant_id, p_store_id, v_agent.owner_user_id, 'printing:print') THEN
      RAISE EXCEPTION 'print_agent_membership_revoked' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.attempt_count IS DISTINCT FROM p_attempt_number THEN
    RAISE EXCEPTION 'print_job_attempt_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.claimed_connection_type = 'bluetooth_classic' AND p_delivery_confirmation = 'hardware_confirmed' THEN
    RAISE EXCEPTION 'invalid_delivery_confirmation' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_attempt
  FROM public.print_job_attempts
  WHERE job_id = v_job.id
    AND attempt_number = p_attempt_number
    AND agent_id = p_agent_id
    AND lease_token = p_lease_token;

  IF NOT FOUND OR v_attempt.phase NOT IN ('dispatch_authorized', 'indeterminate', 'completed', 'resolved_failed') THEN
    RAISE EXCEPTION 'print_job_reconciliation_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  -- Impede reconciliação tardia de sobrescrever resolução humana já consolidada
  IF v_job.resolved_at IS NOT NULL AND v_job.resolved_by_user_id IS NOT NULL THEN
    IF v_job.status = 'completed' AND v_job.delivery_confirmation = p_delivery_confirmation THEN
      RETURN jsonb_build_object(
        'ok', true,
        'replayed', true,
        'jobId', v_job.id,
        'status', 'completed',
        'deliveryConfirmation', v_job.delivery_confirmation
      );
    END IF;
    RAISE EXCEPTION 'print_job_already_resolved' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.status = 'completed' THEN
    IF v_job.delivery_confirmation IS DISTINCT FROM p_delivery_confirmation THEN
      RAISE EXCEPTION 'print_job_completion_conflict' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'replayed', true,
      'jobId', v_job.id,
      'status', 'completed',
      'deliveryConfirmation', v_job.delivery_confirmation
    );
  END IF;

  IF NOT (v_job.status = 'processing' OR (v_job.status = 'failed' AND v_job.is_indeterminate = true)) THEN
    RAISE EXCEPTION 'print_job_not_reconcilable' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.print_jobs
  SET status = 'completed',
      attempt_phase = 'completed',
      is_indeterminate = false,
      delivery_confirmation = p_delivery_confirmation,
      hardware_status_note = COALESCE(p_hardware_status_note, hardware_status_note),
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = COALESCE(completed_at, v_now),
      resolved_at = v_now,
      resolution_action = 'confirmed_printed',
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_job_attempts
  SET phase = 'completed',
      completed_at = COALESCE(completed_at, v_now),
      delivery_confirmation = p_delivery_confirmation,
      updated_at = v_now
  WHERE id = v_attempt.id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, agent_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
    'reconciled_completed', v_job.status, 'completed', p_delivery_confirmation,
    jsonb_build_object('attemptNumber', p_attempt_number, 'hardwareStatusNote', p_hardware_status_note),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'replayed', false,
    'jobId', v_job.id,
    'status', 'completed',
    'deliveryConfirmation', p_delivery_confirmation
  );
END;
$$;

-- 14. Resolução operacional explícita de resultado indeterminado (F07)
CREATE OR REPLACE FUNCTION public.resolve_indeterminate_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_job_id uuid,
  p_actor_user_id uuid,
  p_resolution text,
  p_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_job public.print_jobs%ROWTYPE;
BEGIN
  IF p_resolution NOT IN ('confirmed_printed', 'marked_failed') THEN
    RAISE EXCEPTION 'invalid_resolution_action' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotente se já resolvido com a mesma ação; conflito se ação divergente
  IF v_job.resolved_at IS NOT NULL THEN
    IF v_job.resolution_action = p_resolution THEN
      RETURN jsonb_build_object(
        'ok', true,
        'replayed', true,
        'jobId', v_job.id,
        'status', v_job.status,
        'resolution', v_job.resolution_action
      );
    END IF;
    RAISE EXCEPTION 'print_job_already_resolved' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_job.is_indeterminate OR v_job.status <> 'failed' THEN
    RAISE EXCEPTION 'print_job_not_indeterminate' USING ERRCODE = 'P0001';
  END IF;

  IF p_resolution = 'confirmed_printed' THEN
    UPDATE public.print_jobs
    SET status = 'completed',
        attempt_phase = 'completed',
        is_indeterminate = false,
        delivery_confirmation = CASE
          WHEN delivery_confirmation = 'none' THEN 'device_handoff'
          ELSE delivery_confirmation
        END,
        hardware_status_note = COALESCE(hardware_status_note, 'Confirmado manualmente pelo operador'),
        completed_at = COALESCE(completed_at, v_now),
        resolved_at = v_now,
        resolved_by_user_id = p_actor_user_id,
        resolution_action = 'confirmed_printed',
        resolution_note = left(btrim(p_note), 240),
        updated_at = v_now
    WHERE id = v_job.id;

    UPDATE public.print_job_attempts
    SET phase = 'completed',
        completed_at = COALESCE(completed_at, v_now),
        delivery_confirmation = COALESCE(delivery_confirmation, 'device_handoff'),
        updated_at = v_now
    WHERE job_id = v_job.id
      AND attempt_number = v_job.attempt_count;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, actor_user_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_actor_user_id,
      'resolved_confirmed_printed', 'failed', 'completed', 'device_handoff',
      jsonb_build_object('note', p_note, 'humanResolution', true),
      v_now
    );

    RETURN jsonb_build_object('ok', true, 'replayed', false, 'jobId', v_job.id, 'status', 'completed', 'resolution', 'confirmed_printed');
  END IF;

  UPDATE public.print_jobs
  SET resolved_at = v_now,
      resolved_by_user_id = p_actor_user_id,
      resolution_action = 'marked_failed',
      resolution_note = left(btrim(p_note), 240),
      updated_at = v_now
  WHERE id = v_job.id;

  UPDATE public.print_job_attempts
  SET phase = 'resolved_failed',
      error_code = COALESCE(error_code, 'HUMAN_MARKED_FAILED'),
      error_message = left(btrim(p_note), 240),
      updated_at = v_now
  WHERE job_id = v_job.id
    AND attempt_number = v_job.attempt_count;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, actor_user_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_actor_user_id,
    'resolved_marked_failed', 'failed', 'failed', v_job.delivery_confirmation,
    jsonb_build_object('note', p_note, 'humanResolution', true),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'replayed', false, 'jobId', v_job.id, 'status', 'failed', 'resolution', 'marked_failed');
END;
$$;

-- 15. Retry seguro atômico (F01: nunca reseta attempt_count; amplia max_attempts mantendo histórico monotônico)
CREATE OR REPLACE FUNCTION public.retry_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_job_id uuid,
  p_actor_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_job public.print_jobs%ROWTYPE;
  v_next_max integer;
BEGIN
  SELECT * INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.is_indeterminate
     OR v_job.attempt_phase = 'indeterminate'
     OR v_job.dispatch_authorized_attempt IS NOT NULL
     OR v_job.resolution_action IS NOT NULL THEN
    RAISE EXCEPTION 'print_job_indeterminate_retry_blocked' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.status <> 'failed' THEN
    RAISE EXCEPTION 'print_job_not_failed' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.attempt_count >= 100 THEN
    RAISE EXCEPTION 'print_job_max_retries_reached' USING ERRCODE = 'P0001';
  END IF;

  v_next_max := LEAST(100, GREATEST(v_job.max_attempts, v_job.attempt_count + 3));

  UPDATE public.print_jobs
  SET status = 'pending',
      attempt_phase = 'none',
      max_attempts = v_next_max,
      next_retry_at = NULL,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = NULL,
      last_error_message = NULL,
      updated_at = v_now
  WHERE id = v_job.id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, actor_user_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_actor_user_id,
    'manual_retry_requested', 'failed', 'pending', v_job.delivery_confirmation,
    jsonb_build_object('previousAttemptCount', v_job.attempt_count, 'nextMaxAttempts', v_next_max),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'jobId', v_job.id, 'status', 'pending', 'attemptCount', v_job.attempt_count, 'maxAttempts', v_next_max);
END;
$$;

-- 16. cancel_print_job: protege contra cancelamento após dispatch_authorized
CREATE OR REPLACE FUNCTION public.cancel_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_job_id uuid,
  p_actor_user_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT *
    INTO v_job
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_job_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_job.status IN ('completed', 'canceled')
     OR v_job.attempt_phase = 'dispatch_authorized'
     OR v_job.dispatch_authorized_attempt IS NOT NULL
     OR v_job.is_indeterminate = true THEN
    RAISE EXCEPTION 'print_job_not_cancelable' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.print_jobs
  SET status = 'canceled',
      lease_token = NULL,
      lease_expires_at = NULL,
      canceled_at = v_now,
      updated_at = v_now
  WHERE id = v_job.id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, actor_user_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_actor_user_id,
    'canceled', v_job.status, 'canceled', v_job.delivery_confirmation,
    jsonb_build_object('reason', p_reason),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'jobId', v_job.id,
    'status', 'canceled'
  );
END;
$$;

-- 17. Associação transacional atômica e exclusividade física (F03: lock order print_agents -> store_printers -> print_jobs)
CREATE OR REPLACE FUNCTION public.set_print_agent_printers(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_actor_user_id uuid,
  p_printer_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_agent public.print_agents%ROWTYPE;
  v_unique_ids uuid[];
  v_affected_macs text[];
  v_affected_printer_ids uuid[];
  v_found_count integer;
  v_incompatible_id uuid;
  v_inflight_id uuid;
  v_printer RECORD;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT u), '{}'::uuid[])
    INTO v_unique_ids
  FROM unnest(COALESCE(p_printer_ids, '{}'::uuid[])) AS u;

  -- 1) Lock print_agents da unidade em ordem determinística (preserva lock order print_agents -> store_printers -> print_jobs)
  PERFORM id
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id;

  IF NOT FOUND OR v_agent.status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- R06: cada agente Android pode possuir no máximo 1 impressora associada, sincronizada com o serviço nativo
  IF v_agent.agent_type = 'android_mobile' AND cardinality(v_unique_ids) > 1 THEN
    RAISE EXCEPTION 'android_agent_single_printer_only' USING ERRCODE = 'P0001';
  END IF;

  -- Identifica todos os MACs físicos Bluetooth das impressoras alvo e todas as impressoras afetadas (mesmo MAC ou associação atual do agente)
  SELECT COALESCE(array_agg(DISTINCT upper(sp.connection_target)), '{}'::text[])
    INTO v_affected_macs
  FROM public.store_printers sp
  WHERE sp.tenant_id = p_tenant_id
    AND sp.store_id = p_store_id
    AND sp.id = ANY(v_unique_ids)
    AND sp.connection_type = 'bluetooth_classic';

  SELECT COALESCE(array_agg(DISTINCT sp.id), '{}'::uuid[])
    INTO v_affected_printer_ids
  FROM public.store_printers sp
  WHERE sp.tenant_id = p_tenant_id
    AND sp.store_id = p_store_id
    AND (
      sp.id = ANY(v_unique_ids)
      OR (sp.connection_type = 'bluetooth_classic' AND upper(sp.connection_target) = ANY(v_affected_macs))
      OR sp.id IN (
        SELECT pap.printer_id
        FROM public.print_agent_printers pap
        WHERE pap.tenant_id = p_tenant_id
          AND pap.store_id = p_store_id
          AND pap.agent_id = p_agent_id
      )
    );

  -- 2) Lock todas as store_printers afetadas (alvo, mesmo MAC e associação anterior) em ordem determinística
  IF cardinality(v_affected_printer_ids) > 0 THEN
    PERFORM id
    FROM public.store_printers
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = ANY(v_affected_printer_ids)
    ORDER BY id
    FOR UPDATE;
  END IF;

  IF cardinality(v_unique_ids) > 0 THEN
    SELECT count(*) INTO v_found_count
    FROM public.store_printers
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = ANY(v_unique_ids);

    IF v_found_count <> cardinality(v_unique_ids) THEN
      RAISE EXCEPTION 'printer_not_found' USING ERRCODE = 'P0002';
    END IF;

    SELECT id INTO v_incompatible_id
    FROM public.store_printers
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = ANY(v_unique_ids)
      AND NOT (connection_type = ANY(v_agent.allowed_transports))
    LIMIT 1;

    IF v_incompatible_id IS NOT NULL THEN
      RAISE EXCEPTION 'printer_transport_incompatible' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 3) Impede transferência/desassociação enquanto houver envio físico autorizado em qualquer impressora afetada (inclusive outro printer_id com mesmo MAC)
  SELECT pj.id INTO v_inflight_id
  FROM public.print_jobs pj
  WHERE pj.tenant_id = p_tenant_id
    AND pj.store_id = p_store_id
    AND pj.status = 'processing'
    AND pj.attempt_phase = 'dispatch_authorized'
    AND (
      pj.printer_id = ANY(v_affected_printer_ids)
      OR pj.claimed_by_agent_id = p_agent_id
    )
  LIMIT 1
  FOR SHARE;

  IF v_inflight_id IS NOT NULL THEN
    RAISE EXCEPTION 'printer_dispatch_in_flight' USING ERRCODE = 'P0001';
  END IF;

  -- Remove associações antigas do próprio agente e transferências das impressoras/MACs alvo
  DELETE FROM public.print_agent_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (
      agent_id = p_agent_id
      OR printer_id = ANY(v_unique_ids)
      OR (cardinality(v_affected_macs) > 0 AND bluetooth_mac = ANY(v_affected_macs))
    );

  IF cardinality(v_unique_ids) > 0 THEN
    FOR v_printer IN
      SELECT id, connection_type, connection_target
      FROM public.store_printers
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND id = ANY(v_unique_ids)
    LOOP
      INSERT INTO public.print_agent_printers (
        tenant_id, store_id, agent_id, printer_id, bluetooth_mac, created_by_user_id, created_at
      ) VALUES (
        p_tenant_id,
        p_store_id,
        p_agent_id,
        v_printer.id,
        CASE WHEN v_printer.connection_type = 'bluetooth_classic' THEN upper(v_printer.connection_target) ELSE NULL END,
        p_actor_user_id,
        v_now
      );
    END LOOP;
  END IF;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, agent_id, actor_user_id,
    event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_agent_id, p_actor_user_id,
    'agent_printers_updated',
    jsonb_build_object('printerIds', v_unique_ids),
    v_now
  );

  RETURN jsonb_build_object('agentId', p_agent_id, 'printerIds', v_unique_ids);
END;
$$;

-- 18. Revogação atômica de agente (F03: preserva resultado indeterminado)
CREATE OR REPLACE FUNCTION public.revoke_print_agent(
  p_tenant_id uuid,
  p_store_id uuid,
  p_agent_id uuid,
  p_actor_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_agent public.print_agents%ROWTYPE;
BEGIN
  SELECT * INTO v_agent
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'print_agent_not_found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.print_agents
  SET status = 'revoked',
      revoked_at = COALESCE(revoked_at, v_now),
      updated_at = v_now
  WHERE id = p_agent_id;

  DELETE FROM public.print_agent_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND agent_id = p_agent_id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, agent_id, actor_user_id,
    event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_agent_id, p_actor_user_id,
    'agent_revoked',
    jsonb_build_object('name', v_agent.name),
    v_now
  );

  RETURN jsonb_build_object(
    'id', v_agent.id,
    'status', 'revoked',
    'revokedAt', COALESCE(v_agent.revoked_at, v_now)
  );
END;
$$;

-- 19. Troca atômica de pareamento Android (F06: consumo único + criação + associação em uma transação)
CREATE OR REPLACE FUNCTION public.exchange_android_agent_pairing(
  p_code_hash text,
  p_device_installation_id text,
  p_token_hash text,
  p_token_prefix text,
  p_platform text DEFAULT 'android',
  p_agent_version text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_tok public.print_agent_pairing_tokens%ROWTYPE;
  v_agent_id uuid;
  v_agent public.print_agents%ROWTYPE;
BEGIN
  SELECT * INTO v_tok
  FROM public.print_agent_pairing_tokens
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND OR v_tok.consumed_at IS NOT NULL OR v_tok.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'pairing_token_invalid_or_expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_tok.device_installation_id IS NOT NULL
     AND p_device_installation_id IS DISTINCT FROM v_tok.device_installation_id THEN
    RAISE EXCEPTION 'pairing_installation_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF NOT public._verify_android_agent_access(v_tok.tenant_id, v_tok.store_id, v_tok.user_id, 'printing:manage') THEN
    RAISE EXCEPTION 'pairing_operator_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.print_agent_pairing_tokens
  SET consumed_at = v_now
  WHERE id = v_tok.id;

  INSERT INTO public.print_agents (
    tenant_id, store_id, name, token_hash, token_prefix, status,
    agent_type, allowed_transports, owner_user_id, device_installation_id,
    platform, agent_version, created_by_user_id, created_at, updated_at
  ) VALUES (
    v_tok.tenant_id, v_tok.store_id, v_tok.agent_name, p_token_hash, p_token_prefix, 'active',
    'android_mobile', ARRAY['bluetooth_classic']::text[], v_tok.user_id, p_device_installation_id,
    COALESCE(p_platform, 'android'), p_agent_version, v_tok.user_id, v_now, v_now
  )
  RETURNING * INTO v_agent;

  v_agent_id := v_agent.id;

  UPDATE public.print_agent_pairing_tokens
  SET created_agent_id = v_agent_id
  WHERE id = v_tok.id;

  IF cardinality(v_tok.printer_ids) > 0 THEN
    PERFORM public.set_print_agent_printers(
      v_tok.tenant_id,
      v_tok.store_id,
      v_agent_id,
      v_tok.user_id,
      v_tok.printer_ids
    );
  END IF;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, agent_id, actor_user_id,
    event_type, details, created_at
  ) VALUES (
    v_tok.tenant_id, v_tok.store_id, v_agent_id, v_tok.user_id,
    'android_agent_paired',
    jsonb_build_object('tokenPrefix', p_token_prefix, 'printerCount', cardinality(v_tok.printer_ids)),
    v_now
  );

  RETURN jsonb_build_object(
    'agentId', v_agent.id,
    'tenantId', v_agent.tenant_id,
    'storeId', v_agent.store_id,
    'userId', v_tok.user_id,
    'name', v_agent.name,
    'tokenPrefix', v_agent.token_prefix,
    'printerIds', v_tok.printer_ids,
    'createdAt', v_agent.created_at
  );
END;
$$;

-- 20. Reconfiguração transacional atômica de impressora (R02: lock order print_agents -> store_printers -> print_jobs)
CREATE OR REPLACE FUNCTION public.update_store_printer(
  p_tenant_id uuid,
  p_store_id uuid,
  p_printer_id uuid,
  p_actor_user_id uuid,
  p_name text,
  p_destination text,
  p_paper_width text,
  p_characters_per_line integer,
  p_connection_type text,
  p_connection_target text,
  p_supports_bidirectional_ack boolean,
  p_cut_paper boolean,
  p_beep_on_print boolean,
  p_copies integer,
  p_auto_order_created boolean,
  p_auto_order_accepted boolean,
  p_auto_order_ready boolean,
  p_auto_pos_order boolean,
  p_auto_cash_close boolean,
  p_is_default_for_destination boolean,
  p_is_active boolean,
  p_template_header text,
  p_template_footer text
) RETURNS public.store_printers
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_existing public.store_printers%ROWTYPE;
  v_updated public.store_printers%ROWTYPE;
  v_transport_changed boolean;
  v_inflight_id uuid;
  v_conflict_mac boolean;
BEGIN
  -- 1) Lock print_agents potencialmente afetados em ordem determinística
  PERFORM 1
  FROM public.print_agents pa
  WHERE pa.tenant_id = p_tenant_id
    AND pa.store_id = p_store_id
    AND pa.id IN (
      SELECT pap.agent_id
      FROM public.print_agent_printers pap
      WHERE pap.tenant_id = p_tenant_id
        AND pap.store_id = p_store_id
        AND pap.printer_id = p_printer_id
    )
  ORDER BY pa.id
  FOR UPDATE;

  -- 2) Lock store_printers
  SELECT * INTO v_existing
  FROM public.store_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_printer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'printer_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_transport_changed := (
    v_existing.connection_type IS DISTINCT FROM p_connection_type
    OR v_existing.connection_target IS DISTINCT FROM p_connection_target
    OR (v_existing.is_active = true AND p_is_active = false)
  );

  -- 3) Lock print_jobs: bloqueia alteração de transporte/MAC ou desativação enquanto houver dispatch_authorized ativo
  IF v_transport_changed THEN
    SELECT pj.id INTO v_inflight_id
    FROM public.print_jobs pj
    WHERE pj.tenant_id = p_tenant_id
      AND pj.store_id = p_store_id
      AND pj.printer_id = p_printer_id
      AND pj.status = 'processing'
      AND pj.attempt_phase = 'dispatch_authorized'
    LIMIT 1
    FOR SHARE;

    IF v_inflight_id IS NOT NULL THEN
      RAISE EXCEPTION 'printer_dispatch_in_flight' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Se mudou para um MAC Bluetooth já associado a outro agente/impressora na loja, bloqueia colisão silenciosa
  IF p_connection_type = 'bluetooth_classic'
     AND (v_existing.connection_type <> 'bluetooth_classic' OR upper(v_existing.connection_target) <> upper(p_connection_target)) THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.print_agent_printers pap
      WHERE pap.tenant_id = p_tenant_id
        AND pap.store_id = p_store_id
        AND pap.bluetooth_mac = upper(p_connection_target)
        AND pap.printer_id <> p_printer_id
    ) INTO v_conflict_mac;

    IF v_conflict_mac THEN
      RAISE EXCEPTION 'printer_mac_already_assigned' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_is_default_for_destination THEN
    UPDATE public.store_printers
    SET is_default_for_destination = false,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND destination = p_destination
      AND id <> p_printer_id
      AND is_default_for_destination = true;
  END IF;

  UPDATE public.store_printers
  SET name = p_name,
      destination = p_destination,
      paper_width = p_paper_width,
      characters_per_line = p_characters_per_line,
      connection_type = p_connection_type,
      connection_target = p_connection_target,
      supports_bidirectional_ack = p_supports_bidirectional_ack,
      cut_paper = p_cut_paper,
      beep_on_print = p_beep_on_print,
      copies = p_copies,
      auto_print_on_order_created = p_auto_order_created,
      auto_print_on_order_accepted = p_auto_order_accepted,
      auto_print_on_order_ready = p_auto_order_ready,
      auto_print_on_pos_order = p_auto_pos_order,
      auto_print_on_cash_close = p_auto_cash_close,
      is_default_for_destination = p_is_default_for_destination,
      is_active = p_is_active,
      template_header = p_template_header,
      template_footer = p_template_footer,
      updated_at = v_now
  WHERE id = p_printer_id
  RETURNING * INTO v_updated;

  -- Se deixou de ser bluetooth_classic ou mudou de MAC, limpa/sincroniza associação
  IF v_existing.connection_type IS DISTINCT FROM p_connection_type
     OR v_existing.connection_target IS DISTINCT FROM p_connection_target THEN
    IF p_connection_type <> 'bluetooth_classic' THEN
      DELETE FROM public.print_agent_printers
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND printer_id = p_printer_id;
    ELSE
      UPDATE public.print_agent_printers
      SET bluetooth_mac = upper(p_connection_target)
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND printer_id = p_printer_id;
    END IF;
  END IF;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, printer_id, actor_user_id,
    event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_printer_id, p_actor_user_id,
    'printer_updated',
    jsonb_build_object(
      'name', p_name,
      'destination', p_destination,
      'paperWidth', p_paper_width,
      'isActive', p_is_active,
      'connectionType', p_connection_type
    ),
    v_now
  );

  RETURN v_updated;
END;
$$;

-- 21. Exclusão ou desativação lógica atômica de store_printers (R02: mesma proteção transacional de update_store_printer)
CREATE OR REPLACE FUNCTION public.delete_or_deactivate_store_printer(
  p_tenant_id uuid,
  p_store_id uuid,
  p_printer_id uuid,
  p_actor_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_existing public.store_printers%ROWTYPE;
  v_inflight_id uuid;
  v_has_history boolean := false;
BEGIN
  -- 1) Lock print_agents associados para preservar lock order print_agents -> store_printers -> print_jobs
  PERFORM pa.id
  FROM public.print_agents pa
  WHERE pa.tenant_id = p_tenant_id
    AND pa.store_id = p_store_id
  ORDER BY pa.id
  FOR UPDATE;

  -- 2) Lock store_printers alvo
  SELECT * INTO v_existing
  FROM public.store_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_printer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'printer_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- 3) Bloqueia exclusão/desativação se houver envio físico autorizado em andamento na impressora
  SELECT pj.id INTO v_inflight_id
  FROM public.print_jobs pj
  WHERE pj.tenant_id = p_tenant_id
    AND pj.store_id = p_store_id
    AND pj.printer_id = p_printer_id
    AND pj.status = 'processing'
    AND pj.attempt_phase = 'dispatch_authorized'
  LIMIT 1
  FOR SHARE;

  IF v_inflight_id IS NOT NULL THEN
    RAISE EXCEPTION 'printer_dispatch_in_flight' USING ERRCODE = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.print_jobs pj
    WHERE pj.tenant_id = p_tenant_id
      AND pj.store_id = p_store_id
      AND pj.printer_id = p_printer_id
  ) INTO v_has_history;

  DELETE FROM public.print_agent_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND printer_id = p_printer_id;

  IF v_has_history THEN
    UPDATE public.store_printers
    SET is_active = false,
        is_default_for_destination = false,
        updated_at = v_now
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = p_printer_id;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, printer_id, actor_user_id,
      event_type, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, p_printer_id, p_actor_user_id,
      'printer_deactivated',
      jsonb_build_object('name', v_existing.name, 'reason', 'preserved_print_history'),
      v_now
    );

    RETURN jsonb_build_object('ok', true, 'mode', 'deactivated');
  END IF;

  DELETE FROM public.store_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_printer_id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, actor_user_id,
    event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_actor_user_id,
    'printer_deleted',
    jsonb_build_object('printerId', p_printer_id, 'name', v_existing.name),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'mode', 'deleted');
END;
$$;

-- 22. ACL explícita para todas as novas funções
REVOKE ALL ON FUNCTION public.delete_or_deactivate_store_printer(
  uuid, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_or_deactivate_store_printer(
  uuid, uuid, uuid, uuid
) TO service_role;
REVOKE ALL ON FUNCTION public._sync_print_agent_printer_bt_mac()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public._verify_android_agent_access(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._verify_android_agent_access(uuid, uuid, uuid, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.update_store_printer(
  uuid, uuid, uuid, uuid, text, text, text, integer, text, text,
  boolean, boolean, boolean, integer, boolean, boolean, boolean, boolean, boolean, boolean, boolean, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_store_printer(
  uuid, uuid, uuid, uuid, text, text, text, integer, text, text,
  boolean, boolean, boolean, integer, boolean, boolean, boolean, boolean, boolean, boolean, boolean, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.authorize_print_job_dispatch(
  uuid, uuid, uuid, uuid, text, integer, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_print_job_dispatch(
  uuid, uuid, uuid, uuid, text, integer, uuid, text
) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_print_job_completion(
  uuid, uuid, uuid, uuid, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_print_job_completion(
  uuid, uuid, uuid, uuid, integer, text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_indeterminate_print_job(
  uuid, uuid, uuid, uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_indeterminate_print_job(
  uuid, uuid, uuid, uuid, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.retry_print_job(
  uuid, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_print_job(
  uuid, uuid, uuid, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.set_print_agent_printers(
  uuid, uuid, uuid, uuid, uuid[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_print_agent_printers(
  uuid, uuid, uuid, uuid, uuid[]
) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_print_agent(
  uuid, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_print_agent(
  uuid, uuid, uuid, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.exchange_android_agent_pairing(
  text, text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_android_agent_pairing(
  text, text, text, text, text, text
) TO service_role;

COMMIT;
