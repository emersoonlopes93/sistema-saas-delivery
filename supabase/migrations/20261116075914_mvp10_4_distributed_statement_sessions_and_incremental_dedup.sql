-- ============================================================================
-- MVP-10.4 / Fase 2C.3.1: Sessões Distribuídas de Importação, Lease Recovery,
--                         Supersessão Efetiva e Precedência de Confiança
--
-- Objetivos:
--   1. Persistir sessões compartilhadas (`marketplace_statement_import_sessions`)
--      compatíveis com múltiplas instâncias e reinício da API, armazenando
--      apenas `preview_token_hash` (SHA-256), nunca token em texto puro.
--   2. Garantir transição atômica de estados (`created`, `validated`, `previewed`,
--      `processing`, `completed`, `failed`, `expired`) com lease temporizado
--      (`processing_lease_expires_at`) para recuperação segura após queda de
--      processo, sem marcar `consumed_at` antes de resultado durável.
--   3. Diferenciar explicitamente referência emitida pela plataforma vs.
--      referência técnica interna do SaaS (`reference_origin`) e nível de
--      confiança (`trust_level` / `entry_trust_level`), impedindo promoção de
--      XLSX enviado pelo usuário para `official_api` ou `bank_receipt_verified`.
--   4. Garantir modelo explícito de versão efetiva/supersessão
--      (`is_effective`, `superseded_by_entry_id`, `entry_revision`, `review_status`)
--      para que revisões financeiras substituam contabilmente a versão anterior
--      sem dupla contabilização e preservando o histórico completo.
--
-- Política de rollback não destrutivo:
--   - Remover funções `public.transition_marketplace_import_session_state` e
--     `public.upsert_marketplace_settlement_entry_revision`.
--   - Remover índices `marketplace_settlement_entries_effective_logical_uidx`,
--     `marketplace_settlement_entries_logical_fingerprint_uidx` e
--     `marketplace_settlement_entries_logical_key_idx`.
--   - Manter colunas aditivas/tabela de sessões ou removê-las somente após
--     drenagem completa caso não haja dados dependentes.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Tabela distribuída de sessões de importação de extratos
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.marketplace_statement_import_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  adapter_kind text NOT NULL CHECK (
    adapter_kind IN ('99food_xlsx', '99food_csv', 'canonical_statement_v1')
  ),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  file_sha256 text NOT NULL CHECK (char_length(file_sha256) = 64),
  payload_sha256 text NOT NULL CHECK (char_length(payload_sha256) = 64),
  preview_token_hash text NOT NULL CHECK (char_length(preview_token_hash) = 64),
  import_status text NOT NULL DEFAULT 'previewed' CHECK (
    import_status IN (
      'created',
      'validated',
      'previewed',
      'processing',
      'completed',
      'failed',
      'expired'
    )
  ),
  internal_statement_ref text NOT NULL CHECK (char_length(btrim(internal_statement_ref)) > 0),
  reference_origin text NOT NULL DEFAULT 'saas_internal_file_hash' CHECK (
    reference_origin IN ('platform_issued', 'saas_internal_file_hash')
  ),
  -- Sessões de upload nunca podem se autoclassificar como `bank_receipt_verified`
  trust_level text NOT NULL DEFAULT 'user_uploaded_validated_layout' CHECK (
    trust_level IN ('official_api', 'user_uploaded_validated_layout')
  ),
  frozen_payload jsonb NOT NULL,
  preview_summary jsonb NULL,
  result_summary jsonb NULL,
  failure_reason text NULL,
  statement_id uuid NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  processing_started_at timestamptz NULL,
  processing_lease_expires_at timestamptz NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  confirmed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    reference_origin <> 'saas_internal_file_hash'
    OR trust_level = 'user_uploaded_validated_layout'
  ),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, statement_id)
    REFERENCES public.marketplace_settlement_statements(tenant_id, store_id, provider, id)
    ON DELETE SET NULL (statement_id)
);

CREATE INDEX IF NOT EXISTS marketplace_stmt_import_sessions_lookup_idx
  ON public.marketplace_statement_import_sessions (tenant_id, store_id, provider, file_sha256, created_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_stmt_import_sessions_status_exp_idx
  ON public.marketplace_statement_import_sessions (import_status, expires_at);

CREATE OR REPLACE TRIGGER trigger_marketplace_statement_import_sessions_updated_at
  BEFORE UPDATE ON public.marketplace_statement_import_sessions
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.marketplace_statement_import_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_statement_import_sessions
  FROM PUBLIC, anon, authenticated, service_role;

GRANT ALL ON TABLE public.marketplace_statement_import_sessions
  TO service_role;

-- ============================================================================
-- 2. RPC atômica de transição de estado de sessão (multi-instância + lease)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.transition_marketplace_import_session_state(
  p_session_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_preview_token_hash text,
  p_target_status text,
  p_statement_id uuid DEFAULT NULL,
  p_result_summary jsonb DEFAULT NULL,
  p_failure_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.marketplace_statement_import_sessions%ROWTYPE;
  v_now timestamptz := now();
  v_recovered_stale boolean := false;
BEGIN
  IF p_session_id IS NULL
     OR p_tenant_id IS NULL
     OR p_store_id IS NULL
     OR p_actor_user_id IS NULL
     OR p_target_status NOT IN ('processing', 'completed', 'failed', 'expired') THEN
    RAISE EXCEPTION 'invalid_session_transition_arguments' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_session
  FROM public.marketplace_statement_import_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'import_session_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_session.tenant_id <> p_tenant_id
     OR v_session.store_id <> p_store_id
     OR v_session.actor_user_id <> p_actor_user_id THEN
    RAISE EXCEPTION 'import_session_scope_forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_session.import_status = 'completed' AND p_target_status = 'processing' THEN
    RETURN jsonb_build_object(
      'idempotentHit', true,
      'status', 'completed',
      'statementId', v_session.statement_id,
      'resultSummary', v_session.result_summary
    );
  END IF;

  IF v_session.import_status = 'expired' AND p_target_status <> 'expired' THEN
    RAISE EXCEPTION 'import_session_expired' USING ERRCODE = 'P0001';
  END IF;

  IF p_target_status <> 'expired'
     AND v_session.import_status IN ('previewed', 'failed')
     AND v_session.expires_at <= v_now THEN
    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'expired',
        updated_at = v_now
    WHERE id = v_session.id;

    RAISE EXCEPTION 'import_session_expired' USING ERRCODE = 'P0001';
  END IF;

  IF p_target_status = 'processing' THEN
    IF NULLIF(btrim(COALESCE(p_preview_token_hash, '')), '') IS NULL
       OR v_session.preview_token_hash <> p_preview_token_hash THEN
      RAISE EXCEPTION 'invalid_preview_token' USING ERRCODE = '42501';
    END IF;

    IF v_session.import_status = 'processing' THEN
      -- Se o lease ainda estiver ativo, bloqueia execução concorrente;
      -- se o lease expirou (ex.: queda do processo), permite recuperação atômica segura.
      IF v_session.processing_lease_expires_at IS NOT NULL
         AND v_session.processing_lease_expires_at > v_now THEN
        RAISE EXCEPTION 'import_session_already_processing' USING ERRCODE = '55P03';
      END IF;
      v_recovered_stale := true;
    ELSIF v_session.import_status NOT IN ('previewed', 'failed') THEN
      RAISE EXCEPTION 'invalid_session_state_for_processing' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'processing',
        attempt_count = attempt_count + 1,
        processing_started_at = v_now,
        processing_lease_expires_at = v_now + interval '2 minutes',
        failure_reason = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'recoveredFromStaleProcessing', v_recovered_stale,
      'status', 'processing',
      'attemptCount', v_session.attempt_count + 1,
      'fileSha256', v_session.file_sha256,
      'payloadSha256', v_session.payload_sha256
    );
  ELSIF p_target_status = 'completed' THEN
    IF v_session.import_status <> 'processing' THEN
      RAISE EXCEPTION 'invalid_session_state_for_completion' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'completed',
        statement_id = COALESCE(p_statement_id, statement_id),
        result_summary = COALESCE(p_result_summary, result_summary),
        processing_lease_expires_at = NULL,
        failure_reason = NULL,
        consumed_at = v_now,
        confirmed_at = v_now,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'status', 'completed',
      'statementId', COALESCE(p_statement_id, v_session.statement_id)
    );
  ELSIF p_target_status = 'failed' THEN
    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'failed',
        statement_id = COALESCE(p_statement_id, statement_id),
        processing_lease_expires_at = NULL,
        failure_reason = left(COALESCE(p_failure_reason, 'processing_failed'), 500),
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'status', 'failed'
    );
  ELSE
    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'expired',
        processing_lease_expires_at = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'status', 'expired'
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text)
  TO service_role;

-- ============================================================================
-- 3. Extensões aditivas em statements, batches e entries (proveniência + supersessão)
-- ============================================================================

ALTER TABLE public.marketplace_settlement_statements
  ADD COLUMN IF NOT EXISTS reference_origin text NOT NULL DEFAULT 'platform_issued'
    CHECK (reference_origin IN ('platform_issued', 'saas_internal_file_hash')),
  ADD COLUMN IF NOT EXISTS trust_level text NOT NULL DEFAULT 'official_api'
    CHECK (trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified')),
  ADD COLUMN IF NOT EXISTS previous_statement_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_stmt_internal_hash_trust_chk'
      AND conrelid = 'public.marketplace_settlement_statements'::regclass
  ) THEN
    ALTER TABLE public.marketplace_settlement_statements
      ADD CONSTRAINT marketplace_stmt_internal_hash_trust_chk
      CHECK (
        reference_origin <> 'saas_internal_file_hash'
        OR trust_level = 'user_uploaded_validated_layout'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_stmt_previous_statement_fk'
      AND conrelid = 'public.marketplace_settlement_statements'::regclass
  ) THEN
    ALTER TABLE public.marketplace_settlement_statements
      ADD CONSTRAINT marketplace_stmt_previous_statement_fk
      FOREIGN KEY (tenant_id, store_id, provider, previous_statement_id)
      REFERENCES public.marketplace_settlement_statements(tenant_id, store_id, provider, id)
      ON DELETE SET NULL (previous_statement_id);
  END IF;
END $$;

ALTER TABLE public.marketplace_settlement_entries
  ADD COLUMN IF NOT EXISTS logical_entry_key text NULL,
  ADD COLUMN IF NOT EXISTS content_fingerprint_sha256 text NULL
    CHECK (content_fingerprint_sha256 IS NULL OR char_length(content_fingerprint_sha256) = 64),
  ADD COLUMN IF NOT EXISTS document_type text NULL,
  ADD COLUMN IF NOT EXISTS entry_trust_level text NOT NULL DEFAULT 'official_api'
    CHECK (entry_trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified')),
  ADD COLUMN IF NOT EXISTS entry_revision integer NOT NULL DEFAULT 1 CHECK (entry_revision >= 1),
  ADD COLUMN IF NOT EXISTS is_effective boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS superseded_by_entry_id uuid NULL,
  ADD COLUMN IF NOT EXISTS superseded_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'verified'
    CHECK (review_status IN ('verified', 'ambiguous_review_required', 'rejected'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_entries_tenant_store_provider_id_uniq'
      AND conrelid = 'public.marketplace_settlement_entries'::regclass
  ) THEN
    ALTER TABLE public.marketplace_settlement_entries
      ADD CONSTRAINT marketplace_entries_tenant_store_provider_id_uniq
      UNIQUE (tenant_id, store_id, provider, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_entries_superseded_by_fk'
      AND conrelid = 'public.marketplace_settlement_entries'::regclass
  ) THEN
    ALTER TABLE public.marketplace_settlement_entries
      ADD CONSTRAINT marketplace_entries_superseded_by_fk
      FOREIGN KEY (tenant_id, store_id, provider, superseded_by_entry_id)
      REFERENCES public.marketplace_settlement_entries(tenant_id, store_id, provider, id)
      ON DELETE SET NULL (superseded_by_entry_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_entries_ambiguous_not_effective_chk'
      AND conrelid = 'public.marketplace_settlement_entries'::regclass
  ) THEN
    ALTER TABLE public.marketplace_settlement_entries
      ADD CONSTRAINT marketplace_entries_ambiguous_not_effective_chk
      CHECK (review_status = 'verified' OR is_effective = false);
  END IF;
END $$;

-- Garante idempotência exata entre capturas sobrepostas (mesma chave lógica + mesmo conteúdo)
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_settlement_entries_logical_fingerprint_uidx
  ON public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    provider,
    logical_entry_key,
    content_fingerprint_sha256
  )
  WHERE logical_entry_key IS NOT NULL
    AND content_fingerprint_sha256 IS NOT NULL;

-- Garante que no máximo UMA revisão esteja contabilmente efetiva por chave lógica
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_settlement_entries_effective_logical_uidx
  ON public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    provider,
    logical_entry_key
  )
  WHERE logical_entry_key IS NOT NULL
    AND is_effective = true;

CREATE INDEX IF NOT EXISTS marketplace_settlement_entries_logical_key_idx
  ON public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    provider,
    logical_entry_key,
    created_at DESC
  )
  WHERE logical_entry_key IS NOT NULL;

-- ============================================================================
-- 4. RPC atômica de inserção incremental / revisão com supersessão e precedência
-- ============================================================================

CREATE OR REPLACE FUNCTION public.upsert_marketplace_settlement_entry_revision(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_statement_id uuid,
  p_provider text,
  p_external_order_id text,
  p_statement_ref text,
  p_component_type text,
  p_amount_cents integer,
  p_source text,
  p_idempotency_hash text,
  p_logical_entry_key text,
  p_content_fingerprint_sha256 text,
  p_document_type text DEFAULT NULL,
  p_entry_trust_level text DEFAULT 'user_uploaded_validated_layout',
  p_review_status text DEFAULT 'verified',
  p_actor_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_stmt public.marketplace_settlement_statements%ROWTYPE;
  v_existing_exact public.marketplace_settlement_entries%ROWTYPE;
  v_effective_prev public.marketplace_settlement_entries%ROWTYPE;
  v_new_id uuid;
  v_new_rev integer := 1;
  v_new_rank integer;
  v_prev_rank integer;
  v_is_effective boolean;
BEGIN
  IF p_tenant_id IS NULL
     OR p_store_id IS NULL
     OR p_statement_id IS NULL
     OR p_provider NOT IN ('99food', 'ifood')
     OR NULLIF(btrim(COALESCE(p_logical_entry_key, '')), '') IS NULL
     OR char_length(COALESCE(p_content_fingerprint_sha256, '')) <> 64
     OR p_entry_trust_level NOT IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified')
     OR p_review_status NOT IN ('verified', 'ambiguous_review_required', 'rejected') THEN
    RAISE EXCEPTION 'invalid_settlement_entry_revision_arguments' USING ERRCODE = 'P0001';
  END IF;

  -- Impede que confirmação de planilha crie entrada bancária verificada ou confirmed_payout sem lote bancário
  IF p_component_type = 'confirmed_payout' AND p_entry_trust_level <> 'bank_receipt_verified' THEN
    RAISE EXCEPTION 'confirmed_payout_requires_bank_receipt_verified' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_stmt
  FROM public.marketplace_settlement_statements
  WHERE id = p_statement_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'statement_not_found_for_entry' USING ERRCODE = 'P0002';
  END IF;

  -- Impede falsificação de confiança superior à da fatura vinculada
  IF v_stmt.reference_origin = 'saas_internal_file_hash'
     AND p_entry_trust_level <> 'user_uploaded_validated_layout' THEN
    RAISE EXCEPTION 'entry_trust_level_exceeds_statement_trust' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('entry_rev:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_logical_entry_key)
  );

  SELECT * INTO v_existing_exact
  FROM public.marketplace_settlement_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND logical_entry_key = p_logical_entry_key
    AND content_fingerprint_sha256 = p_content_fingerprint_sha256
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'action', 'skipped_duplicate',
      'entryId', v_existing_exact.id,
      'entryRevision', v_existing_exact.entry_revision,
      'isEffective', v_existing_exact.is_effective
    );
  END IF;

  SELECT * INTO v_effective_prev
  FROM public.marketplace_settlement_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND logical_entry_key = p_logical_entry_key
    AND is_effective = true
  FOR UPDATE;

  IF FOUND THEN
    v_new_rank := CASE p_entry_trust_level
      WHEN 'bank_receipt_verified' THEN 3
      WHEN 'official_api' THEN 2
      ELSE 1
    END;
    v_prev_rank := CASE v_effective_prev.entry_trust_level
      WHEN 'bank_receipt_verified' THEN 3
      WHEN 'official_api' THEN 2
      ELSE 1
    END;

    -- Upload de planilha (nível 1) jamais sobrescreve API oficial (2) ou comprovante bancário (3)
    IF v_new_rank < v_prev_rank THEN
      RETURN jsonb_build_object(
        'action', 'skipped_trust_precedence',
        'existingEntryId', v_effective_prev.id,
        'existingTrustLevel', v_effective_prev.entry_trust_level
      );
    END IF;

    v_new_rev := v_effective_prev.entry_revision + 1;
  END IF;

  v_is_effective := (p_review_status = 'verified');

  -- Desativa versão anterior antes de inserir a nova efetiva para respeitar índice único parcial
  IF FOUND AND v_is_effective THEN
    UPDATE public.marketplace_settlement_entries
    SET is_effective = false,
        superseded_at = v_now
    WHERE id = v_effective_prev.id;
  END IF;

  INSERT INTO public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    order_id,
    statement_id,
    provider,
    external_order_id,
    statement_ref,
    component_type,
    amount_cents,
    source,
    idempotency_hash,
    document_revision,
    logical_entry_key,
    content_fingerprint_sha256,
    document_type,
    entry_trust_level,
    entry_revision,
    is_effective,
    review_status,
    created_by_user_id
  ) VALUES (
    p_tenant_id,
    p_store_id,
    p_order_id,
    p_statement_id,
    p_provider,
    p_external_order_id,
    p_statement_ref,
    p_component_type,
    p_amount_cents,
    p_source,
    p_idempotency_hash,
    v_new_rev,
    p_logical_entry_key,
    p_content_fingerprint_sha256,
    p_document_type,
    p_entry_trust_level,
    v_new_rev,
    v_is_effective,
    p_review_status,
    p_actor_user_id
  )
  RETURNING id INTO v_new_id;

  IF v_effective_prev.id IS NOT NULL AND v_is_effective THEN
    UPDATE public.marketplace_settlement_entries
    SET superseded_by_entry_id = v_new_id
    WHERE id = v_effective_prev.id;
  END IF;

  RETURN jsonb_build_object(
    'action', CASE WHEN v_effective_prev.id IS NOT NULL THEN 'superseded_revision' ELSE 'inserted' END,
    'entryId', v_new_id,
    'supersededEntryId', v_effective_prev.id,
    'entryRevision', v_new_rev,
    'isEffective', v_is_effective
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid)
  TO service_role;

COMMIT;
