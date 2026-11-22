-- ============================================================================
-- Migration 20261122000000: MVP-14 Impressão Térmica ESC/POS e Agente Local
-- Regras:
--   1. Cadastro de impressoras térmicas (58mm/80mm) por (tenant_id, store_id)
--   2. Autenticação de agentes locais por loja com token SHA-256 (nunca texto puro)
--   3. Fila persistente idempotente com lease/fencing token e SKIP LOCKED
--   4. Distinção explícita entre entrega ao dispositivo (device_handoff) e
--      confirmação física ESC/POS (hardware_confirmed)
--   5. Auditoria completa de reimpressões, alterações e eventos de fila
--   6. RLS estrita + privilégios revogados para PUBLIC/anon/authenticated
-- ============================================================================

BEGIN;

-- 1. Impressoras configuradas por tenant e loja
CREATE TABLE IF NOT EXISTS public.store_printers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  destination text NOT NULL CHECK (destination IN ('kitchen', 'counter', 'cashier', 'dispatch')),
  paper_width text NOT NULL DEFAULT '80mm' CHECK (paper_width IN ('58mm', '80mm')),
  characters_per_line integer NOT NULL DEFAULT 48 CHECK (characters_per_line BETWEEN 24 AND 64),
  connection_type text NOT NULL CHECK (connection_type IN ('tcp_raw', 'windows_spooler', 'simulator')),
  connection_target text NOT NULL CHECK (char_length(btrim(connection_target)) BETWEEN 1 AND 200),
  supports_bidirectional_ack boolean NOT NULL DEFAULT false,
  cut_paper boolean NOT NULL DEFAULT true,
  beep_on_print boolean NOT NULL DEFAULT false,
  copies integer NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 5),
  auto_print_on_order_created boolean NOT NULL DEFAULT false,
  auto_print_on_order_accepted boolean NOT NULL DEFAULT false,
  auto_print_on_order_ready boolean NOT NULL DEFAULT false,
  auto_print_on_pos_order boolean NOT NULL DEFAULT false,
  auto_print_on_cash_close boolean NOT NULL DEFAULT false,
  is_default_for_destination boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  template_header text NULL CHECK (template_header IS NULL OR char_length(template_header) <= 240),
  template_footer text NULL CHECK (template_footer IS NULL OR char_length(template_footer) <= 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, name)
);

CREATE UNIQUE INDEX IF NOT EXISTS store_printers_default_dest_uidx
  ON public.store_printers (tenant_id, store_id, destination)
  WHERE is_default_for_destination = true;

CREATE INDEX IF NOT EXISTS store_printers_store_active_idx
  ON public.store_printers (tenant_id, store_id, destination, is_active);

CREATE OR REPLACE TRIGGER trigger_store_printers_updated_at
  BEFORE UPDATE ON public.store_printers
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2. Agentes locais autenticados por loja
CREATE TABLE IF NOT EXISTS public.print_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  token_prefix text NOT NULL CHECK (char_length(token_prefix) BETWEEN 6 AND 24),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  hostname text NULL,
  platform text NULL,
  agent_version text NULL,
  last_seen_at timestamptz NULL,
  last_heartbeat_metadata jsonb NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id)
);

CREATE INDEX IF NOT EXISTS print_agents_store_status_idx
  ON public.print_agents (tenant_id, store_id, status);

CREATE OR REPLACE TRIGGER trigger_print_agents_updated_at
  BEFORE UPDATE ON public.print_agents
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3. Fila persistente de trabalhos de impressão
CREATE TABLE IF NOT EXISTS public.print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  printer_id uuid NOT NULL,
  order_id uuid NULL,
  cash_session_id uuid NULL,
  destination text NOT NULL CHECK (destination IN ('kitchen', 'counter', 'cashier', 'dispatch')),
  document_type text NOT NULL CHECK (document_type IN ('kitchen_ticket', 'order_summary', 'counter_receipt', 'cash_closure')),
  paper_width text NOT NULL CHECK (paper_width IN ('58mm', '80mm')),
  trigger_source text NOT NULL CHECK (trigger_source IN ('manual', 'auto_order_created', 'auto_order_accepted', 'auto_order_ready', 'auto_pos_order', 'auto_cash_close', 'reprint')),
  is_reprint boolean NOT NULL DEFAULT false,
  reprint_sequence integer NOT NULL DEFAULT 0 CHECK (reprint_sequence >= 0),
  reprint_of_job_id uuid NULL,
  copies integer NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 5),
  idempotency_key text NOT NULL CHECK (char_length(btrim(idempotency_key)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'canceled')),
  delivery_confirmation text NOT NULL DEFAULT 'none' CHECK (delivery_confirmation IN ('none', 'device_handoff', 'hardware_confirmed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  next_retry_at timestamptz NULL,
  lease_token text NULL,
  lease_expires_at timestamptz NULL,
  claimed_by_agent_id uuid NULL,
  rendered_text text NOT NULL,
  escpos_payload_base64 text NOT NULL,
  payload_sha256 text NOT NULL CHECK (char_length(payload_sha256) = 64),
  hardware_status_note text NULL,
  last_error_code text NULL,
  last_error_message text NULL,
  requested_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_at timestamptz NULL,
  canceled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, printer_id)
    REFERENCES public.store_printers(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, order_id)
    REFERENCES public.orders(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, cash_session_id)
    REFERENCES public.cash_sessions(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, claimed_by_agent_id)
    REFERENCES public.print_agents(tenant_id, store_id, id) ON DELETE SET NULL (claimed_by_agent_id),
  FOREIGN KEY (tenant_id, store_id, reprint_of_job_id)
    REFERENCES public.print_jobs(tenant_id, store_id, id) ON DELETE SET NULL (reprint_of_job_id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS print_jobs_claim_idx
  ON public.print_jobs (tenant_id, store_id, status, next_retry_at, created_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS print_jobs_store_created_idx
  ON public.print_jobs (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS print_jobs_order_idx
  ON public.print_jobs (tenant_id, store_id, order_id, created_at DESC)
  WHERE order_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trigger_print_jobs_updated_at
  BEFORE UPDATE ON public.print_jobs
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 4. Auditoria e diagnóstico de impressão
CREATE TABLE IF NOT EXISTS public.print_job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  job_id uuid NULL,
  printer_id uuid NULL,
  agent_id uuid NULL,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  status_before text NULL,
  status_after text NULL,
  delivery_confirmation text NULL,
  details jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, job_id)
    REFERENCES public.print_jobs(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, printer_id)
    REFERENCES public.store_printers(tenant_id, store_id, id) ON DELETE SET NULL (printer_id),
  FOREIGN KEY (tenant_id, store_id, agent_id)
    REFERENCES public.print_agents(tenant_id, store_id, id) ON DELETE SET NULL (agent_id)
);

CREATE INDEX IF NOT EXISTS print_job_events_store_created_idx
  ON public.print_job_events (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS print_job_events_job_idx
  ON public.print_job_events (tenant_id, store_id, job_id, created_at ASC)
  WHERE job_id IS NOT NULL;

-- 5. RLS estrita + bloqueio total de acesso direto anônimo/autenticado via Data API
ALTER TABLE public.store_printers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_job_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.store_printers,
  public.print_agents,
  public.print_jobs,
  public.print_job_events
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.store_printers,
  public.print_agents,
  public.print_jobs,
  public.print_job_events
TO service_role;

DROP POLICY IF EXISTS store_printers_tenant_isolation ON public.store_printers;
CREATE POLICY store_printers_tenant_isolation
  ON public.store_printers
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS print_agents_tenant_isolation ON public.print_agents;
CREATE POLICY print_agents_tenant_isolation
  ON public.print_agents
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS print_jobs_tenant_isolation ON public.print_jobs;
CREATE POLICY print_jobs_tenant_isolation
  ON public.print_jobs
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS print_job_events_tenant_isolation ON public.print_job_events;
CREATE POLICY print_job_events_tenant_isolation
  ON public.print_job_events
  FOR SELECT TO authenticated
  USING (private.is_tenant_member(tenant_id));

-- 6. RPCs SECURITY DEFINER para fila idempotente, concorrência e recuperação
CREATE OR REPLACE FUNCTION public.enqueue_print_job(
  p_tenant_id uuid,
  p_store_id uuid,
  p_printer_id uuid,
  p_order_id uuid,
  p_cash_session_id uuid,
  p_destination text,
  p_document_type text,
  p_paper_width text,
  p_trigger_source text,
  p_is_reprint boolean,
  p_reprint_of_job_id uuid,
  p_reprint_sequence integer,
  p_copies integer,
  p_idempotency_key text,
  p_max_attempts integer,
  p_rendered_text text,
  p_escpos_payload_base64 text,
  p_payload_sha256 text,
  p_actor_user_id uuid DEFAULT NULL,
  p_event_details jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.print_jobs%ROWTYPE;
  v_inserted public.print_jobs%ROWTYPE;
  v_printer_active boolean;
  v_now timestamptz := now();
BEGIN
  SELECT is_active
    INTO v_printer_active
  FROM public.store_printers
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_printer_id;

  IF v_printer_active IS NULL THEN
    RAISE EXCEPTION 'printer_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_printer_active THEN
    RAISE EXCEPTION 'printer_inactive' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
    INTO v_existing
  FROM public.print_jobs
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'jobId', v_existing.id,
      'status', v_existing.status,
      'isReprint', v_existing.is_reprint,
      'reprintSequence', v_existing.reprint_sequence
    );
  END IF;

  INSERT INTO public.print_jobs (
    tenant_id,
    store_id,
    printer_id,
    order_id,
    cash_session_id,
    destination,
    document_type,
    paper_width,
    trigger_source,
    is_reprint,
    reprint_sequence,
    reprint_of_job_id,
    copies,
    idempotency_key,
    status,
    delivery_confirmation,
    max_attempts,
    rendered_text,
    escpos_payload_base64,
    payload_sha256,
    requested_by_user_id,
    created_at,
    updated_at
  ) VALUES (
    p_tenant_id,
    p_store_id,
    p_printer_id,
    p_order_id,
    p_cash_session_id,
    p_destination,
    p_document_type,
    p_paper_width,
    p_trigger_source,
    COALESCE(p_is_reprint, false),
    COALESCE(p_reprint_sequence, 0),
    p_reprint_of_job_id,
    LEAST(GREATEST(COALESCE(p_copies, 1), 1), 5),
    p_idempotency_key,
    'pending',
    'none',
    LEAST(GREATEST(COALESCE(p_max_attempts, 3), 1), 10),
    p_rendered_text,
    p_escpos_payload_base64,
    p_payload_sha256,
    p_actor_user_id,
    v_now,
    v_now
  )
  ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_inserted;

  IF v_inserted.id IS NULL THEN
    SELECT *
      INTO v_existing
    FROM public.print_jobs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND idempotency_key = p_idempotency_key;

    RETURN jsonb_build_object(
      'replayed', true,
      'jobId', v_existing.id,
      'status', v_existing.status,
      'isReprint', v_existing.is_reprint,
      'reprintSequence', v_existing.reprint_sequence
    );
  END IF;

  INSERT INTO public.print_job_events (
    tenant_id,
    store_id,
    job_id,
    printer_id,
    actor_user_id,
    event_type,
    status_before,
    status_after,
    delivery_confirmation,
    details,
    created_at
  ) VALUES (
    p_tenant_id,
    p_store_id,
    v_inserted.id,
    p_printer_id,
    p_actor_user_id,
    CASE WHEN COALESCE(p_is_reprint, false) THEN 'reprinted_queued' ELSE 'queued' END,
    NULL,
    'pending',
    'none',
    COALESCE(p_event_details, '{}'::jsonb) || jsonb_build_object(
      'triggerSource', p_trigger_source,
      'documentType', p_document_type,
      'isReprint', COALESCE(p_is_reprint, false),
      'reprintSequence', COALESCE(p_reprint_sequence, 0)
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'jobId', v_inserted.id,
    'status', v_inserted.status,
    'isReprint', v_inserted.is_reprint,
    'reprintSequence', v_inserted.reprint_sequence
  );
END;
$$;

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
  v_now timestamptz := now();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 20);
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 300));
  v_agent_status text;
  v_row RECORD;
  v_new_token text;
  v_was_stale boolean;
  v_claimed jsonb := '[]'::jsonb;
BEGIN
  SELECT status
    INTO v_agent_status
  FROM public.print_agents
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_agent_id;

  IF v_agent_status IS NULL OR v_agent_status <> 'active' THEN
    RAISE EXCEPTION 'print_agent_unauthorized' USING ERRCODE = 'P0001';
  END IF;

  -- Encerra leases expirados que já esgotaram max_attempts antes de distribuir novos itens
  FOR v_row IN
    SELECT id, printer_id, attempt_count, max_attempts
    FROM public.print_jobs
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND status = 'processing'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now
      AND attempt_count >= max_attempts
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.print_jobs
    SET status = 'failed',
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error_code = COALESCE(last_error_code, 'LEASE_EXPIRED_MAX_ATTEMPTS'),
        last_error_message = COALESCE(last_error_message, 'Agente perdeu conectividade após atingir o limite máximo de tentativas.'),
        updated_at = v_now
    WHERE id = v_row.id;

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
    v_new_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

    UPDATE public.print_jobs
    SET status = 'processing',
        attempt_count = v_row.attempt_count + 1,
        lease_token = v_new_token,
        lease_expires_at = v_now + v_lease,
        claimed_by_agent_id = p_agent_id,
        next_retry_at = NULL,
        updated_at = v_now
    WHERE id = v_row.id;

    INSERT INTO public.print_job_events (
      tenant_id, store_id, job_id, printer_id, agent_id,
      event_type, status_before, status_after, delivery_confirmation, details, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_row.id, v_row.printer_id, p_agent_id,
      CASE WHEN v_was_stale THEN 'recovered_stale_lease' ELSE 'claimed' END,
      v_row.status, 'processing', v_row.delivery_confirmation,
      jsonb_build_object('attemptCount', v_row.attempt_count + 1, 'recoveredStaleLease', v_was_stale),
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
        'attemptCount', v_row.attempt_count + 1,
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
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF p_delivery_confirmation NOT IN ('device_handoff', 'hardware_confirmed') THEN
    RAISE EXCEPTION 'invalid_delivery_confirmation' USING ERRCODE = 'P0001';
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

  UPDATE public.print_jobs
  SET status = 'completed',
      delivery_confirmation = p_delivery_confirmation,
      hardware_status_note = p_hardware_status_note,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = NULL,
      last_error_message = NULL,
      completed_at = v_now,
      updated_at = v_now
  WHERE id = v_job.id;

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
    jsonb_build_object('hardwareStatusNote', p_hardware_status_note),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'jobId', v_job.id,
    'status', 'completed',
    'deliveryConfirmation', p_delivery_confirmation
  );
END;
$$;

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
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := now();
  v_can_retry boolean;
  v_next_status text;
  v_delay integer := LEAST(GREATEST(COALESCE(p_retry_delay_seconds, 15), 5), 3600);
  v_next_retry timestamptz := NULL;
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

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

  v_can_retry := (v_job.attempt_count < v_job.max_attempts);
  v_next_status := CASE WHEN v_can_retry THEN 'pending' ELSE 'failed' END;
  IF v_can_retry THEN
    v_next_retry := v_now + make_interval(secs => v_delay);
  END IF;

  UPDATE public.print_jobs
  SET status = v_next_status,
      next_retry_at = v_next_retry,
      lease_token = NULL,
      lease_expires_at = NULL,
      last_error_code = left(btrim(COALESCE(p_error_code, 'PRINT_ERROR')), 60),
      last_error_message = left(btrim(COALESCE(p_error_message, 'Falha de impressão')), 240),
      updated_at = v_now
  WHERE id = v_job.id;

  INSERT INTO public.print_job_events (
    tenant_id, store_id, job_id, printer_id, agent_id,
    event_type, status_before, status_after, delivery_confirmation, details, created_at
  ) VALUES (
    p_tenant_id, p_store_id, v_job.id, v_job.printer_id, p_agent_id,
    CASE WHEN v_can_retry THEN 'retry_scheduled' ELSE 'failed' END,
    'processing', v_next_status, v_job.delivery_confirmation,
    jsonb_build_object(
      'errorCode', left(btrim(COALESCE(p_error_code, 'PRINT_ERROR')), 60),
      'errorMessage', left(btrim(COALESCE(p_error_message, 'Falha de impressão')), 240),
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
    'retrying', v_can_retry,
    'nextRetryAt', v_next_retry
  );
END;
$$;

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

  IF v_job.status IN ('completed', 'canceled') THEN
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
  v_job public.print_jobs%ROWTYPE;
  v_now timestamptz := now();
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 300));
  v_expires_at timestamptz := v_now + v_lease;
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

  IF v_job.status <> 'processing'
     OR v_job.claimed_by_agent_id IS DISTINCT FROM p_agent_id
     OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'print_job_lease_mismatch' USING ERRCODE = 'P0001';
  END IF;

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

REVOKE ALL ON FUNCTION public.renew_print_job_lease(
  uuid, uuid, uuid, uuid, text, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_print_job_lease(
  uuid, uuid, uuid, uuid, text, integer
) TO service_role;

REVOKE ALL ON FUNCTION public.enqueue_print_job(
  uuid, uuid, uuid, uuid, uuid, text, text, text, text, boolean, uuid, integer, integer, text, integer, text, text, text, uuid, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_print_job(
  uuid, uuid, uuid, uuid, uuid, text, text, text, text, boolean, uuid, integer, integer, text, integer, text, text, text, uuid, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.claim_print_jobs(
  uuid, uuid, uuid, integer, integer, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_print_jobs(
  uuid, uuid, uuid, integer, integer, text
) TO service_role;

REVOKE ALL ON FUNCTION public.complete_print_job(
  uuid, uuid, uuid, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_print_job(
  uuid, uuid, uuid, uuid, text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.fail_print_job(
  uuid, uuid, uuid, uuid, text, text, text, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_print_job(
  uuid, uuid, uuid, uuid, text, text, text, integer
) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_print_job(
  uuid, uuid, uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_print_job(
  uuid, uuid, uuid, uuid, text
) TO service_role;

COMMIT;
