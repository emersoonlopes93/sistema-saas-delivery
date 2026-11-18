-- ============================================================================
-- MVP-10.4 / Fase 2C.3.2: Sessões Distribuídas com Fencing Token, Expiração
--                         Durável, Supersessão A->B->A e Precedência de Confiança
--
-- Correções incorporadas na auditoria externa:
--   1. Fencing token monotônico (`active_attempt_token` + `attempt_count`) em
--      `transition_marketplace_import_session_state`: tentativas antigas que
--      perderam o lease são rejeitadas ao tentar concluir ou falhar.
--   2. Máquina de estados estrita (`completed` terminal; conclusão exige
--      `statement_id` durável + `result_summary`; replay idempotente revalida
--      escopo e `preview_token_hash`).
--   3. Expiração persistida transacionalmente sem rollback por `RAISE EXCEPTION`
--      (retorna `{ expired: true, status: 'expired' }` mantendo o UPDATE).
--   4. `upsert_marketplace_settlement_entry_revision`:
--      - Proíbe `confirmed_payout` (liquidação bancária exclusiva do fluxo #31).
--      - Separa `document_revision` (da fatura) de `entry_revision` (contábil).
--      - Valida `statement_ref`, `source`, `trust_level`, `order_id`/`external_order_id`
--        e compatibilidade componente <-> tipo de documento.
--      - Suporta revisões A -> B -> A preservando histórico completo e mantendo
--        exatamente 1 linha `is_effective = true` por `logical_entry_key`
--        (granular por componente).
--   5. `reconcile_external_order_financials` (preservando assinatura da #31):
--      - Respeita `trust_level` (`user_uploaded_validated_layout` rank 1 <
--        `official_order_api` rank 2 < `official_api` rank 3 < `bank_receipt_verified` rank 4).
--
-- Política de rollback não destrutivo:
--   - Restaurar função `public.reconcile_external_order_financials` da migration #31.
--   - Remover funções `public.transition_marketplace_import_session_state` e
--     `public.upsert_marketplace_settlement_entry_revision`.
--   - Remover índices `marketplace_settlement_entries_effective_logical_uidx`,
--     `marketplace_settlement_entries_stmt_logical_uidx` e
--     `marketplace_settlement_entries_logical_key_idx`.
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
  trust_level text NOT NULL DEFAULT 'user_uploaded_validated_layout' CHECK (
    trust_level IN ('official_api', 'user_uploaded_validated_layout')
  ),
  frozen_payload jsonb NOT NULL,
  preview_summary jsonb NULL,
  result_summary jsonb NULL,
  failure_reason text NULL,
  statement_id uuid NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  active_attempt_token uuid NULL,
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

-- Caso a tabela já exista em ambiente local prévio, garante coluna de fencing
ALTER TABLE public.marketplace_statement_import_sessions
  ADD COLUMN IF NOT EXISTS active_attempt_token uuid NULL;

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
-- 2. RPC atômica de transição de estado de sessão (fencing + expiração durável)
-- ============================================================================

DROP FUNCTION IF EXISTS public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text);

CREATE OR REPLACE FUNCTION public.transition_marketplace_import_session_state(
  p_session_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_preview_token_hash text,
  p_target_status text,
  p_statement_id uuid DEFAULT NULL,
  p_result_summary jsonb DEFAULT NULL,
  p_failure_reason text DEFAULT NULL,
  p_attempt_token uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.marketplace_statement_import_sessions%ROWTYPE;
  v_now timestamptz := now();
  v_recovered_stale boolean := false;
  v_new_attempt_token uuid;
  v_stmt_valid boolean := false;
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

  -- `completed` é terminal para `failed`, `expired` e `completed`;
  -- somente `processing` pode retornar resposta idempotente após validar token.
  IF v_session.import_status = 'completed' THEN
    IF p_target_status = 'processing' THEN
      IF NULLIF(btrim(COALESCE(p_preview_token_hash, '')), '') IS NULL
         OR v_session.preview_token_hash <> p_preview_token_hash THEN
        RAISE EXCEPTION 'invalid_preview_token' USING ERRCODE = '42501';
      END IF;
      RETURN jsonb_build_object(
        'idempotentHit', true,
        'status', 'completed',
        'statementId', v_session.statement_id,
        'resultSummary', v_session.result_summary
      );
    END IF;
    RAISE EXCEPTION 'completed_session_is_terminal' USING ERRCODE = 'P0001';
  END IF;

  IF v_session.import_status = 'expired' THEN
    IF p_target_status = 'expired' THEN
      RETURN jsonb_build_object(
        'idempotentHit', true,
        'expired', true,
        'status', 'expired'
      );
    END IF;
    RAISE EXCEPTION 'import_session_expired' USING ERRCODE = 'P0001';
  END IF;

  -- Expiração durável: persiste status='expired' e retorna sem RAISE EXCEPTION
  -- para que o UPDATE não sofra rollback na transação.
  IF v_session.import_status IN ('previewed', 'failed') AND v_session.expires_at <= v_now THEN
    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'expired',
        processing_lease_expires_at = NULL,
        active_attempt_token = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'expired', true,
      'status', 'expired'
    );
  END IF;

  IF p_target_status = 'processing' THEN
    IF NULLIF(btrim(COALESCE(p_preview_token_hash, '')), '') IS NULL
       OR v_session.preview_token_hash <> p_preview_token_hash THEN
      RAISE EXCEPTION 'invalid_preview_token' USING ERRCODE = '42501';
    END IF;

    IF v_session.import_status = 'processing' THEN
      IF v_session.processing_lease_expires_at IS NOT NULL
         AND v_session.processing_lease_expires_at > v_now THEN
        RAISE EXCEPTION 'import_session_already_processing' USING ERRCODE = '55P03';
      END IF;
      v_recovered_stale := true;
    ELSIF v_session.import_status NOT IN ('previewed', 'failed') THEN
      RAISE EXCEPTION 'invalid_session_state_for_processing' USING ERRCODE = 'P0001';
    END IF;

    v_new_attempt_token := gen_random_uuid();

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'processing',
        attempt_count = attempt_count + 1,
        active_attempt_token = v_new_attempt_token,
        processing_started_at = v_now,
        processing_lease_expires_at = v_now + interval '2 minutes',
        failure_reason = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'expired', false,
      'recoveredFromStaleProcessing', v_recovered_stale,
      'status', 'processing',
      'attemptCount', v_session.attempt_count + 1,
      'attemptToken', v_new_attempt_token,
      'fileSha256', v_session.file_sha256,
      'payloadSha256', v_session.payload_sha256
    );
  ELSIF p_target_status = 'completed' THEN
    IF v_session.import_status <> 'processing' THEN
      RAISE EXCEPTION 'invalid_session_state_for_completion' USING ERRCODE = 'P0001';
    END IF;

    IF p_attempt_token IS NULL
       OR v_session.active_attempt_token IS NULL
       OR v_session.active_attempt_token <> p_attempt_token THEN
      RAISE EXCEPTION 'stale_attempt_fencing_token' USING ERRCODE = '42501';
    END IF;

    IF p_statement_id IS NULL
       OR p_result_summary IS NULL
       OR jsonb_typeof(p_result_summary) <> 'object' THEN
      RAISE EXCEPTION 'durable_statement_and_summary_required' USING ERRCODE = 'P0001';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.marketplace_settlement_statements s
      WHERE s.id = p_statement_id
        AND s.tenant_id = p_tenant_id
        AND s.store_id = p_store_id
        AND s.provider = v_session.provider
        AND (s.file_sha256 IS NULL OR s.file_sha256 = v_session.file_sha256)
    ) INTO v_stmt_valid;

    IF NOT v_stmt_valid THEN
      RAISE EXCEPTION 'statement_not_durable_for_session' USING ERRCODE = 'P0002';
    END IF;

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'completed',
        statement_id = p_statement_id,
        result_summary = p_result_summary,
        processing_lease_expires_at = NULL,
        active_attempt_token = NULL,
        failure_reason = NULL,
        consumed_at = v_now,
        confirmed_at = v_now,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'expired', false,
      'status', 'completed',
      'statementId', p_statement_id,
      'attemptCount', v_session.attempt_count
    );
  ELSIF p_target_status = 'failed' THEN
    IF v_session.import_status <> 'processing' THEN
      RAISE EXCEPTION 'invalid_session_state_for_failure' USING ERRCODE = 'P0001';
    END IF;

    IF p_attempt_token IS NULL
       OR v_session.active_attempt_token IS NULL
       OR v_session.active_attempt_token <> p_attempt_token THEN
      RAISE EXCEPTION 'stale_attempt_fencing_token' USING ERRCODE = '42501';
    END IF;

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'failed',
        statement_id = COALESCE(p_statement_id, statement_id),
        processing_lease_expires_at = NULL,
        active_attempt_token = NULL,
        failure_reason = left(COALESCE(p_failure_reason, 'processing_failed'), 500),
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'expired', false,
      'status', 'failed'
    );
  ELSE
    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'expired',
        processing_lease_expires_at = NULL,
        active_attempt_token = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'expired', true,
      'status', 'expired'
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_marketplace_import_session_state(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, text, uuid)
  TO service_role;

-- ============================================================================
-- 3. Extensões aditivas em statements e entries (proveniência + supersessão A->B->A)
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
  ADD COLUMN IF NOT EXISTS entry_trust_level text NOT NULL DEFAULT 'user_uploaded_validated_layout'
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

-- Substitui índice antigo que impedia revisão legítima A -> B -> A por unicidade por documento:
DROP INDEX IF EXISTS public.marketplace_settlement_entries_logical_fingerprint_uidx;

-- Garante idempotência estrita dentro do mesmo documento/captura
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_settlement_entries_stmt_logical_uidx
  ON public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    provider,
    statement_id,
    logical_entry_key
  )
  WHERE statement_id IS NOT NULL
    AND logical_entry_key IS NOT NULL;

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
-- 4. RPC atômica de inserção incremental / revisão (sem confirmed_payout)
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
  v_order public.orders%ROWTYPE;
  v_existing_same_stmt public.marketplace_settlement_entries%ROWTYPE;
  v_effective_prev public.marketplace_settlement_entries%ROWTYPE;
  v_new_id uuid;
  v_new_entry_rev integer := 1;
  v_new_rank integer;
  v_prev_rank integer;
  v_stmt_rank integer;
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

  -- Liquidação bancária (`confirmed_payout`) é proibida nesta RPC:
  -- deve passar exclusivamente pela verificação de lote `transferred` da migration #31.
  IF p_component_type = 'confirmed_payout' THEN
    RAISE EXCEPTION 'confirmed_payout_forbidden_in_entry_revision_rpc' USING ERRCODE = '42501';
  END IF;

  -- Compatibilidade entre tipo de documento e componente contábil
  IF p_document_type = 'Reembolsos de pedido' AND p_component_type = 'gross_sale' THEN
    RAISE EXCEPTION 'component_incompatible_with_refund_document' USING ERRCODE = 'P0001';
  END IF;
  IF p_document_type = 'Ganhos do pedido' AND p_component_type = 'refund' THEN
    RAISE EXCEPTION 'refund_component_incompatible_with_earnings_document' USING ERRCODE = 'P0001';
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

  IF p_statement_ref IS DISTINCT FROM v_stmt.statement_ref THEN
    RAISE EXCEPTION 'statement_ref_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF p_source IS DISTINCT FROM v_stmt.source THEN
    RAISE EXCEPTION 'statement_source_mismatch' USING ERRCODE = 'P0001';
  END IF;

  v_new_rank := CASE p_entry_trust_level
    WHEN 'bank_receipt_verified' THEN 4
    WHEN 'official_api' THEN 3
    ELSE 1
  END;
  v_stmt_rank := CASE v_stmt.trust_level
    WHEN 'bank_receipt_verified' THEN 4
    WHEN 'official_api' THEN 3
    ELSE 1
  END;

  IF v_new_rank > v_stmt_rank
     OR (v_stmt.reference_origin = 'saas_internal_file_hash' AND p_entry_trust_level <> 'user_uploaded_validated_layout') THEN
    RAISE EXCEPTION 'entry_trust_level_exceeds_statement_trust' USING ERRCODE = '42501';
  END IF;

  IF p_order_id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.orders
    WHERE id = p_order_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND external_provider = p_provider;

    IF NOT FOUND OR v_order.external_order_id IS DISTINCT FROM p_external_order_id THEN
      RAISE EXCEPTION 'order_external_id_mismatch' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('entry_rev:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_logical_entry_key)
  );

  -- 1) Idempotência exata dentro do mesmo documento (statement_id + logical_entry_key)
  SELECT * INTO v_existing_same_stmt
  FROM public.marketplace_settlement_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND statement_id = p_statement_id
    AND logical_entry_key = p_logical_entry_key
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'action', 'skipped_duplicate',
      'entryId', v_existing_same_stmt.id,
      'entryRevision', v_existing_same_stmt.entry_revision,
      'documentRevision', v_existing_same_stmt.document_revision,
      'isEffective', v_existing_same_stmt.is_effective
    );
  END IF;

  -- 2) Verifica revisão atualmente efetiva (suporta sobreposição 100->101 e revisão A->B->A)
  SELECT * INTO v_effective_prev
  FROM public.marketplace_settlement_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND logical_entry_key = p_logical_entry_key
    AND is_effective = true
  FOR UPDATE;

  IF FOUND THEN
    v_prev_rank := CASE v_effective_prev.entry_trust_level
      WHEN 'bank_receipt_verified' THEN 4
      WHEN 'official_api' THEN 3
      ELSE 1
    END;

    -- Upload de planilha (nível 1) jamais sobrescreve API oficial (3) ou comprovante bancário (4)
    IF v_new_rank < v_prev_rank THEN
      RETURN jsonb_build_object(
        'action', 'skipped_trust_precedence',
        'existingEntryId', v_effective_prev.id,
        'existingTrustLevel', v_effective_prev.entry_trust_level
      );
    END IF;

    -- Captura sobreposta com conteúdo idêntico ao efetivo atual -> idempotente sem duplicar
    IF v_effective_prev.content_fingerprint_sha256 = p_content_fingerprint_sha256 THEN
      RETURN jsonb_build_object(
        'action', 'skipped_unchanged_effective',
        'entryId', v_effective_prev.id,
        'entryRevision', v_effective_prev.entry_revision,
        'isEffective', true
      );
    END IF;

    v_new_entry_rev := v_effective_prev.entry_revision + 1;
  END IF;

  v_is_effective := (p_review_status = 'verified');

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
    v_stmt.document_revision,
    p_logical_entry_key,
    p_content_fingerprint_sha256,
    p_document_type,
    p_entry_trust_level,
    v_new_entry_rev,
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
    'entryRevision', v_new_entry_rev,
    'documentRevision', v_stmt.document_revision,
    'isEffective', v_is_effective
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_marketplace_settlement_entry_revision(uuid, uuid, uuid, uuid, text, text, text, text, integer, text, text, text, text, text, text, text, uuid)
  TO service_role;

-- ============================================================================
-- 5. Atualização aditiva de precedência em reconcile_external_order_financials
--    Preserva assinatura, regras da #31 e impede upload de sobrescrever API oficial
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reconcile_external_order_financials(
  p_tenant_id uuid,
  p_store_id uuid,
  p_provider text,
  p_external_order_id text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_ext_order public.integration_external_orders%ROWTYPE;
  v_has_ext_order boolean := false;
  v_now timestamptz := now();

  v_default_source text := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'source', '')), ''), 'unknown');
  v_statement_ref text := NULLIF(btrim(COALESCE(p_payload->>'statementRef', '')), '');
  v_batch_ref text := NULLIF(btrim(COALESCE(p_payload->>'batchRef', '')), '');
  v_doc_revision integer := COALESCE((p_payload->>'documentRevision')::integer, 1);
  v_force_correction boolean := COALESCE((p_payload->>'forceCorrection')::boolean, false);
  v_currency text := upper(COALESCE(NULLIF(btrim(COALESCE(p_payload->>'currency', '')), ''), 'BRL'));
  v_captured_at timestamptz := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'capturedAt', '')), '')::timestamptz, v_now);
  v_settled_at timestamptz := NULLIF(btrim(COALESCE(p_payload->>'settledAt', '')), '')::timestamptz;
  v_competence_at timestamptz;
  v_statement_id uuid := NULL;
  v_batch_id uuid := NULL;
  v_actor_id uuid := NULL;
  v_actor_raw text := NULLIF(btrim(COALESCE(p_payload->>'actorUserId', '')), '');
  v_effective_stmt_ref text;

  v_prov jsonb;
  v_prev_entry jsonb;
  v_applied_count integer := 0;
  v_skipped_count integer := 0;
  v_decisions jsonb := '{}'::jsonb;

  v_stmt_rec public.marketplace_settlement_statements%ROWTYPE;
  v_stmt_loaded boolean := false;
  v_batch_rec public.marketplace_payout_batches%ROWTYPE;
  v_batch_loaded boolean := false;
  v_comp_stmt_id uuid;
  v_comp_batch_id uuid;

  v_platform_commission integer;
  v_platform_logistics integer;
  v_payment_processing_fee integer;
  v_platform_adjustments integer;
  v_merchant_item_discount integer;
  v_platform_item_discount integer;
  v_merchant_delivery_subsidy integer;
  v_platform_delivery_subsidy integer;
  v_store_charged_delivery integer;
  v_service_fee integer;
  v_demonstrated_payout integer;
  v_confirmed_payout integer;
  v_merchant_total_discount integer;
  v_platform_total_discount integer;
  v_next_fin_status text;
  v_next_settled_at timestamptz;
  v_next_batch_ref text;
  v_next_platform_fee integer;
  v_next_platform_net integer;
  v_next_snapshot jsonb;

  v_comp record;
  v_raw_val_text text;
  v_new_val integer;
  v_prev_val integer;
  v_new_source text;
  v_new_rank integer;
  v_new_trust_level text;
  v_new_trust_rank integer;
  v_prev_source text;
  v_prev_rank integer;
  v_prev_trust_level text;
  v_prev_trust_rank integer;
  v_prev_rev integer;
  v_prev_captured timestamptz;
  v_prev_stmt_ref text;
  v_native_field text;
  v_can_apply boolean;
  v_decision text;
  v_reason text;
  v_idem_hash text;
BEGIN
  IF p_tenant_id IS NULL
     OR p_store_id IS NULL
     OR p_provider NOT IN ('99food', 'ifood')
     OR NULLIF(btrim(COALESCE(p_external_order_id, '')), '') IS NULL
     OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'invalid_reconciliation_arguments' USING ERRCODE = 'P0001';
  END IF;

  IF v_default_source NOT IN (
    'official_order_api',
    'official_financial_api',
    'official_statement_import',
    'internally_calculated',
    'unknown'
  ) THEN
    RAISE EXCEPTION 'invalid_financial_source' USING ERRCODE = 'P0001';
  END IF;

  IF v_doc_revision < 1 THEN
    RAISE EXCEPTION 'invalid_document_revision' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RAISE EXCEPTION 'invalid_currency' USING ERRCODE = 'P0001';
  END IF;

  IF v_actor_raw ~ '^[0-9a-fA-F-]{36}$' THEN
    v_actor_id := v_actor_raw::uuid;
  END IF;
  IF NULLIF(btrim(COALESCE(p_payload->>'statementId', '')), '') ~ '^[0-9a-fA-F-]{36}$' THEN
    v_statement_id := (p_payload->>'statementId')::uuid;
  END IF;
  IF NULLIF(btrim(COALESCE(p_payload->>'batchId', '')), '') ~ '^[0-9a-fA-F-]{36}$' THEN
    v_batch_id := (p_payload->>'batchId')::uuid;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('fin_reconcile:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_external_order_id)
  );

  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND external_provider = p_provider
    AND external_order_id = p_external_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_ext_order
  FROM public.integration_external_orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND external_order_id = p_external_order_id
  FOR UPDATE;
  v_has_ext_order := FOUND;

  IF v_statement_id IS NOT NULL THEN
    SELECT * INTO v_stmt_rec
    FROM public.marketplace_settlement_statements
    WHERE id = v_statement_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'statement_not_found_or_provider_mismatch' USING ERRCODE = 'P0002';
    END IF;
    v_stmt_loaded := true;
    IF v_statement_ref IS NOT NULL AND v_statement_ref <> v_stmt_rec.statement_ref THEN
      RAISE EXCEPTION 'statement_ref_mismatch' USING ERRCODE = 'P0001';
    END IF;
    v_statement_ref := v_stmt_rec.statement_ref;
  ELSIF v_statement_ref IS NOT NULL THEN
    SELECT * INTO v_stmt_rec
    FROM public.marketplace_settlement_statements
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider
      AND statement_ref = v_statement_ref
      AND document_revision = v_doc_revision;
    v_stmt_loaded := FOUND;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    SELECT * INTO v_batch_rec
    FROM public.marketplace_payout_batches
    WHERE id = v_batch_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'batch_not_found_or_provider_mismatch' USING ERRCODE = 'P0002';
    END IF;
    v_batch_loaded := true;
    IF v_batch_ref IS NOT NULL AND v_batch_ref <> v_batch_rec.batch_ref THEN
      RAISE EXCEPTION 'batch_ref_mismatch' USING ERRCODE = 'P0001';
    END IF;
    v_batch_ref := v_batch_rec.batch_ref;
  ELSIF v_batch_ref IS NOT NULL THEN
    SELECT * INTO v_batch_rec
    FROM public.marketplace_payout_batches
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider
      AND batch_ref = v_batch_ref;
    v_batch_loaded := FOUND;
  END IF;

  v_competence_at := COALESCE(
    NULLIF(btrim(COALESCE(p_payload->>'competenceAt', '')), '')::timestamptz,
    v_order.created_at
  );

  v_prov := CASE
    WHEN jsonb_typeof(v_order.financial_provenance) = 'object' THEN v_order.financial_provenance
    ELSE '{}'::jsonb
  END;

  v_platform_commission := v_order.platform_commission_cents;
  v_platform_logistics := v_order.platform_logistics_cost_cents;
  v_payment_processing_fee := v_order.payment_processing_fee_cents;
  v_platform_adjustments := v_order.platform_adjustments_cents;
  v_merchant_item_discount := v_order.merchant_item_discount_cents;
  v_platform_item_discount := v_order.platform_item_discount_cents;
  v_merchant_delivery_subsidy := v_order.merchant_delivery_subsidy_cents;
  v_platform_delivery_subsidy := v_order.platform_delivery_subsidy_cents;
  v_store_charged_delivery := v_order.store_charged_delivery_price_cents;
  v_service_fee := v_order.service_fee_cents;
  v_demonstrated_payout := v_order.demonstrated_payout_cents;
  v_confirmed_payout := v_order.confirmed_payout_cents;
  v_merchant_total_discount := v_order.merchant_funded_discount_cents;
  v_platform_total_discount := v_order.platform_funded_discount_cents;
  v_effective_stmt_ref := COALESCE(v_statement_ref, 'order_api:' || p_external_order_id);

  FOR v_comp IN
    SELECT * FROM (VALUES
      ('platform_commission', 'platformCommissionCents', 'commission', false, 2, false, false),
      ('logistics_cost', 'logisticsCostCents', 'logistics_cost', false, 2, false, false),
      ('service_fee', 'serviceFeeCents', 'service_fee', false, 2, false, false),
      ('store_charged_delivery_price', 'storeChargedDeliveryPriceCents', NULL, false, 2, false, false),
      ('merchant_item_discount', 'merchantItemDiscountCents', 'merchant_item_discount', false, 2, false, false),
      ('platform_item_discount', 'platformItemDiscountCents', 'platform_item_discount', false, 1, false, false),
      ('merchant_delivery_subsidy', 'merchantDeliverySubsidyCents', 'merchant_delivery_subsidy', false, 2, false, false),
      ('platform_delivery_subsidy', 'platformDeliverySubsidyCents', 'platform_delivery_subsidy', false, 1, false, false),
      ('payment_processing_fee', 'paymentProcessingFeeCents', 'payment_processing_fee', false, 3, true, false),
      ('platform_adjustments', 'platformAdjustmentsCents', 'adjustment', true, 3, true, false),
      ('demonstrated_payout', 'demonstratedPayoutCents', 'demonstrated_payout', true, 3, true, false),
      ('confirmed_payout', 'confirmedPayoutCents', 'confirmed_payout', true, 3, true, true)
    ) AS t(comp_name, payload_key, entry_type, allow_negative, min_rank, requires_stmt_ref, requires_settlement_evidence)
  LOOP
    IF NOT (p_payload ? v_comp.payload_key) THEN
      CONTINUE;
    END IF;

    v_raw_val_text := NULLIF(btrim(COALESCE(p_payload->>v_comp.payload_key, '')), '');
    IF v_raw_val_text IS NULL THEN
      CONTINUE;
    END IF;

    IF v_raw_val_text !~ '^-?\d+$' THEN
      RAISE EXCEPTION 'invalid_integer_cents_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;
    v_new_val := v_raw_val_text::integer;
    IF NOT v_comp.allow_negative AND v_new_val < 0 THEN
      RAISE EXCEPTION 'negative_cents_not_allowed_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;

    v_new_source := COALESCE(
      NULLIF(btrim(COALESCE(p_payload->'componentSources'->>v_comp.comp_name, '')), ''),
      v_default_source
    );
    IF v_new_source NOT IN (
      'official_order_api',
      'official_financial_api',
      'official_statement_import',
      'internally_calculated',
      'unknown'
    ) THEN
      RAISE EXCEPTION 'invalid_component_source_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;

    v_new_rank := CASE v_new_source
      WHEN 'official_statement_import' THEN 3
      WHEN 'official_financial_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'internally_calculated' THEN 1
      ELSE 0
    END;

    v_new_trust_level := CASE
      WHEN v_stmt_loaded THEN v_stmt_rec.trust_level
      WHEN v_new_source = 'official_financial_api' THEN 'official_api'
      WHEN v_new_source = 'official_order_api' THEN 'official_order_api'
      ELSE 'user_uploaded_validated_layout'
    END;
    v_new_trust_rank := CASE v_new_trust_level
      WHEN 'bank_receipt_verified' THEN 4
      WHEN 'official_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'user_uploaded_validated_layout' THEN 1
      ELSE 0
    END;

    v_native_field := NULLIF(
      btrim(COALESCE(p_payload->'componentNativeFields'->>v_comp.comp_name, '')),
      ''
    );

    v_prev_val := CASE v_comp.comp_name
      WHEN 'platform_commission' THEN v_platform_commission
      WHEN 'logistics_cost' THEN v_platform_logistics
      WHEN 'service_fee' THEN v_service_fee
      WHEN 'store_charged_delivery_price' THEN v_store_charged_delivery
      WHEN 'merchant_item_discount' THEN v_merchant_item_discount
      WHEN 'platform_item_discount' THEN v_platform_item_discount
      WHEN 'merchant_delivery_subsidy' THEN v_merchant_delivery_subsidy
      WHEN 'platform_delivery_subsidy' THEN v_platform_delivery_subsidy
      WHEN 'payment_processing_fee' THEN v_payment_processing_fee
      WHEN 'platform_adjustments' THEN v_platform_adjustments
      WHEN 'demonstrated_payout' THEN v_demonstrated_payout
      WHEN 'confirmed_payout' THEN v_confirmed_payout
      ELSE NULL
    END;

    v_prev_entry := CASE
      WHEN jsonb_typeof(v_prov->v_comp.comp_name) = 'object' THEN v_prov->v_comp.comp_name
      ELSE NULL
    END;

    v_prev_source := NULLIF(btrim(COALESCE(v_prev_entry->>'source', '')), '');
    IF v_prev_source IS NULL AND v_prev_val IS NOT NULL THEN
      IF v_comp.comp_name = 'confirmed_payout' AND COALESCE(v_order.financial_reconciliation_status, '') = 'settled' THEN
        v_prev_source := 'official_statement_import';
      ELSE
        v_prev_source := 'official_order_api';
      END IF;
    END IF;

    v_prev_rank := CASE COALESCE(v_prev_source, 'unknown')
      WHEN 'official_statement_import' THEN 3
      WHEN 'official_financial_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'internally_calculated' THEN 1
      ELSE 0
    END;

    v_prev_trust_level := NULLIF(btrim(COALESCE(v_prev_entry->>'trustLevel', '')), '');
    IF v_prev_trust_level IS NULL AND v_prev_val IS NOT NULL THEN
      v_prev_trust_level := CASE COALESCE(v_prev_source, 'unknown')
        WHEN 'official_financial_api' THEN 'official_api'
        WHEN 'official_statement_import' THEN
          CASE WHEN v_comp.comp_name = 'confirmed_payout' THEN 'bank_receipt_verified' ELSE 'official_api' END
        WHEN 'official_order_api' THEN 'official_order_api'
        ELSE 'user_uploaded_validated_layout'
      END;
    END IF;
    v_prev_trust_rank := CASE COALESCE(v_prev_trust_level, 'unknown')
      WHEN 'bank_receipt_verified' THEN 4
      WHEN 'official_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'user_uploaded_validated_layout' THEN 1
      ELSE 0
    END;

    v_prev_rev := COALESCE((v_prev_entry->>'documentRevision')::integer, 1);
    v_prev_captured := NULLIF(btrim(COALESCE(v_prev_entry->>'capturedAt', '')), '')::timestamptz;
    v_prev_stmt_ref := NULLIF(btrim(COALESCE(v_prev_entry->>'statementRef', '')), '');

    v_can_apply := true;
    v_decision := 'applied';
    v_reason := NULL;
    v_comp_stmt_id := CASE WHEN v_new_rank = 3 AND v_stmt_loaded THEN v_stmt_rec.id ELSE NULL END;
    v_comp_batch_id := CASE WHEN v_comp.requires_settlement_evidence AND v_batch_loaded THEN v_batch_rec.id ELSE NULL END;

    IF v_new_rank = 0 THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := 'unknown_source_cannot_write';
    ELSIF v_new_rank < v_comp.min_rank THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := 'insufficient_source_rank_for_component';
    ELSIF v_comp.requires_stmt_ref AND (
      v_statement_ref IS NULL
      OR NOT v_stmt_loaded
      OR v_stmt_rec.status = 'superseded'
      OR v_stmt_rec.source <> v_new_source
      OR v_stmt_rec.currency <> v_currency
      OR v_stmt_rec.document_revision <> v_doc_revision
    ) THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := CASE
        WHEN v_statement_ref IS NULL OR NOT v_stmt_loaded THEN 'unverified_settlement_statement_document'
        WHEN v_stmt_rec.status = 'superseded' THEN 'superseded_settlement_statement'
        WHEN v_stmt_rec.source <> v_new_source THEN 'statement_source_mismatch'
        WHEN v_stmt_rec.currency <> v_currency THEN 'statement_currency_mismatch'
        ELSE 'statement_revision_mismatch'
      END;
    ELSIF v_stmt_loaded AND v_stmt_rec.trust_level = 'user_uploaded_validated_layout' AND v_comp.requires_settlement_evidence THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := 'user_uploaded_layout_cannot_settle_payout';
    ELSIF v_comp.requires_settlement_evidence AND (
      v_batch_ref IS NULL
      OR NOT v_batch_loaded
      OR v_batch_rec.transfer_status <> 'transferred'
      OR v_batch_rec.transferred_at IS NULL
      OR v_batch_rec.source <> v_new_source
      OR v_batch_rec.currency <> v_currency
      OR (v_batch_rec.statement_id IS NOT NULL AND v_batch_rec.statement_id <> v_stmt_rec.id)
      OR (v_batch_rec.statement_ref IS NOT NULL AND v_batch_rec.statement_ref <> v_stmt_rec.statement_ref)
      OR (v_settled_at IS NOT NULL AND v_settled_at <> v_batch_rec.transferred_at)
    ) THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := CASE
        WHEN v_batch_ref IS NULL OR NOT v_batch_loaded THEN 'unverified_payout_batch'
        WHEN v_batch_rec.transfer_status <> 'transferred' OR v_batch_rec.transferred_at IS NULL THEN 'batch_transfer_not_confirmed'
        WHEN v_batch_rec.source <> v_new_source THEN 'batch_source_mismatch'
        WHEN v_batch_rec.currency <> v_currency THEN 'batch_currency_mismatch'
        WHEN (v_batch_rec.statement_id IS NOT NULL AND v_batch_rec.statement_id <> v_stmt_rec.id)
          OR (v_batch_rec.statement_ref IS NOT NULL AND v_batch_rec.statement_ref <> v_stmt_rec.statement_ref) THEN 'batch_statement_link_mismatch'
        ELSE 'batch_settled_at_mismatch'
      END;
    ELSIF v_prev_val IS NOT NULL AND v_new_trust_rank < v_prev_trust_rank THEN
      v_can_apply := false;
      v_decision := 'skipped_precedence';
      v_reason := 'upload_cannot_override_official_api_or_bank';
    ELSIF v_prev_val IS NOT NULL AND v_new_rank < v_prev_rank THEN
      v_can_apply := false;
      v_decision := 'skipped_precedence';
      v_reason := 'existing_higher_precedence_source';
    ELSIF (v_confirmed_payout IS NOT NULL OR COALESCE(v_order.financial_reconciliation_status, '') = 'settled')
          AND v_new_rank < 3
          AND v_prev_val IS NOT NULL THEN
      v_can_apply := false;
      v_decision := 'skipped_precedence';
      v_reason := 'settled_order_requires_official_financial_document';
    ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 2 AND v_new_rank = 2 THEN
      IF v_prev_val IS NOT DISTINCT FROM v_new_val THEN
        v_can_apply := false;
        v_decision := 'skipped_unchanged';
        v_reason := 'unchanged_component_value';
      ELSIF v_prev_captured IS NOT NULL AND v_captured_at <= v_prev_captured THEN
        v_can_apply := false;
        v_decision := 'skipped_precedence';
        v_reason := 'stale_order_api_payload';
      ELSE
        v_decision := 'corrected_official';
        v_reason := 'newer_official_order_api_snapshot';
      END IF;
    ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 3 AND v_new_rank = 3 THEN
      IF v_prev_val IS NOT DISTINCT FROM v_new_val
         AND v_effective_stmt_ref IS NOT DISTINCT FROM v_prev_stmt_ref THEN
        v_can_apply := false;
        v_decision := 'skipped_unchanged';
        v_reason := 'idempotent_same_document_value';
      ELSIF NOT (
        v_doc_revision > v_prev_rev
        OR (v_doc_revision = v_prev_rev AND v_prev_captured IS NOT NULL AND v_captured_at > v_prev_captured)
        OR (v_force_correction AND v_statement_ref IS DISTINCT FROM v_prev_stmt_ref)
      ) THEN
        v_can_apply := false;
        v_decision := 'skipped_precedence';
        v_reason := 'stale_or_non_superseding_official_document';
      ELSE
        v_decision := 'corrected_official';
        v_reason := 'official_document_revision_or_correction';
      END IF;
    ELSIF v_prev_val IS NOT DISTINCT FROM v_new_val AND v_new_rank <= v_prev_rank THEN
      v_can_apply := false;
      v_decision := 'skipped_unchanged';
      v_reason := 'unchanged_component_value';
    ELSIF v_prev_val IS NOT NULL AND (v_new_rank > v_prev_rank OR v_new_trust_rank > v_prev_trust_rank) THEN
      v_decision := 'corrected_official';
      v_reason := 'upgraded_by_higher_precedence_source';
    END IF;

    IF v_can_apply THEN
      IF v_comp.comp_name = 'platform_commission' THEN v_platform_commission := v_new_val;
      ELSIF v_comp.comp_name = 'logistics_cost' THEN v_platform_logistics := v_new_val;
      ELSIF v_comp.comp_name = 'service_fee' THEN v_service_fee := v_new_val;
      ELSIF v_comp.comp_name = 'store_charged_delivery_price' THEN v_store_charged_delivery := v_new_val;
      ELSIF v_comp.comp_name = 'merchant_item_discount' THEN v_merchant_item_discount := v_new_val;
      ELSIF v_comp.comp_name = 'platform_item_discount' THEN v_platform_item_discount := v_new_val;
      ELSIF v_comp.comp_name = 'merchant_delivery_subsidy' THEN v_merchant_delivery_subsidy := v_new_val;
      ELSIF v_comp.comp_name = 'platform_delivery_subsidy' THEN v_platform_delivery_subsidy := v_new_val;
      ELSIF v_comp.comp_name = 'payment_processing_fee' THEN v_payment_processing_fee := v_new_val;
      ELSIF v_comp.comp_name = 'platform_adjustments' THEN v_platform_adjustments := v_new_val;
      ELSIF v_comp.comp_name = 'demonstrated_payout' THEN v_demonstrated_payout := v_new_val;
      ELSIF v_comp.comp_name = 'confirmed_payout' THEN v_confirmed_payout := v_new_val;
      END IF;

      v_prov := jsonb_set(
        v_prov,
        ARRAY[v_comp.comp_name],
        jsonb_strip_nulls(
          jsonb_build_object(
            'valueCents', v_new_val,
            'source', v_new_source,
            'trustLevel', v_new_trust_level,
            'nativeField', v_native_field,
            'statementId', v_comp_stmt_id,
            'statementRef', v_statement_ref,
            'batchId', v_comp_batch_id,
            'batchRef', v_batch_ref,
            'documentRevision', v_doc_revision,
            'capturedAt', v_captured_at,
            'settledAt', CASE WHEN v_comp.comp_name = 'confirmed_payout' THEN v_batch_rec.transferred_at ELSE v_settled_at END,
            'updatedAt', v_now
          )
        ),
        true
      );

      IF v_comp.entry_type IS NOT NULL AND v_new_source IN ('official_order_api', 'official_financial_api', 'official_statement_import') THEN
        v_idem_hash := encode(
          pg_catalog.sha256(
            convert_to(
              p_tenant_id::text || '|' || p_store_id::text || '|' || p_provider || '|' ||
              p_external_order_id || '|' || v_effective_stmt_ref || '|' ||
              v_doc_revision::text || '|' || v_comp.entry_type || '|' || v_new_val::text,
              'UTF8'
            )
          ),
          'hex'
        );

        INSERT INTO public.marketplace_settlement_entries (
          tenant_id,
          store_id,
          order_id,
          statement_id,
          batch_id,
          provider,
          external_order_id,
          statement_ref,
          batch_ref,
          component_type,
          amount_cents,
          currency,
          source,
          entry_trust_level,
          idempotency_hash,
          document_revision,
          competence_at,
          captured_at,
          settled_at,
          metadata_sanitized,
          created_by_user_id
        ) VALUES (
          p_tenant_id,
          p_store_id,
          v_order.id,
          v_comp_stmt_id,
          v_comp_batch_id,
          p_provider,
          p_external_order_id,
          v_effective_stmt_ref,
          v_batch_ref,
          v_comp.entry_type,
          v_new_val,
          v_currency,
          v_new_source,
          CASE WHEN v_new_trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified') THEN v_new_trust_level ELSE 'official_api' END,
          v_idem_hash,
          v_doc_revision,
          v_competence_at,
          v_captured_at,
          CASE WHEN v_comp.comp_name = 'confirmed_payout' THEN v_batch_rec.transferred_at ELSE v_settled_at END,
          jsonb_strip_nulls(jsonb_build_object('nativeField', v_native_field, 'decision', v_decision)),
          v_actor_id
        )
        ON CONFLICT (tenant_id, store_id, provider, statement_ref, idempotency_hash) DO NOTHING;
      END IF;

      v_applied_count := v_applied_count + 1;
    ELSE
      v_skipped_count := v_skipped_count + 1;
    END IF;

    v_decisions := jsonb_set(v_decisions, ARRAY[v_comp.comp_name], to_jsonb(v_decision), true);

    IF v_decision <> 'skipped_unchanged' THEN
      INSERT INTO public.marketplace_financial_reconciliation_audits (
        tenant_id,
        store_id,
        order_id,
        provider,
        external_order_id,
        component_name,
        previous_value_cents,
        new_value_cents,
        previous_source,
        new_source,
        statement_ref,
        batch_ref,
        decision,
        reason,
        actor_user_id
      ) VALUES (
        p_tenant_id,
        p_store_id,
        v_order.id,
        p_provider,
        p_external_order_id,
        v_comp.comp_name,
        v_prev_val,
        v_new_val,
        v_prev_source,
        v_new_source,
        v_statement_ref,
        v_batch_ref,
        v_decision,
        v_reason,
        v_actor_id
      );
    END IF;
  END LOOP;

  IF v_merchant_item_discount IS NOT NULL AND v_merchant_delivery_subsidy IS NOT NULL THEN
    v_merchant_total_discount := v_merchant_item_discount + v_merchant_delivery_subsidy;
  END IF;
  IF v_platform_item_discount IS NOT NULL AND v_platform_delivery_subsidy IS NOT NULL THEN
    v_platform_total_discount := v_platform_item_discount + v_platform_delivery_subsidy;
  END IF;

  IF (v_decisions->>'confirmed_payout') IN ('applied', 'corrected_official') AND v_confirmed_payout IS NOT NULL THEN
    v_next_settled_at := COALESCE(v_batch_rec.transferred_at, v_order.settled_at, v_now);
    v_next_batch_ref := COALESCE(v_batch_rec.batch_ref, v_order.settlement_batch_ref);
    v_next_fin_status := CASE
      WHEN COALESCE(v_order.external_payment_status, '') = 'refunded' THEN 'refunded'
      ELSE 'settled'
    END;
    v_next_platform_net := v_confirmed_payout;
  ELSIF v_confirmed_payout IS NOT NULL THEN
    v_next_settled_at := v_order.settled_at;
    v_next_batch_ref := v_order.settlement_batch_ref;
    v_next_fin_status := COALESCE(v_order.financial_reconciliation_status, 'settled');
    v_next_platform_net := v_confirmed_payout;
  ELSE
    v_next_settled_at := v_order.settled_at;
    v_next_batch_ref := v_order.settlement_batch_ref;
    v_next_fin_status := COALESCE(v_order.financial_reconciliation_status, 'pending_settlement');
    v_next_platform_net := v_order.platform_net_cents;
  END IF;

  v_next_platform_fee := COALESCE(v_platform_commission, v_order.platform_fee_cents);

  v_next_snapshot := CASE
    WHEN jsonb_typeof(v_order.external_financial_snapshot) = 'object' THEN v_order.external_financial_snapshot
    ELSE '{}'::jsonb
  END;
  IF jsonb_typeof(p_payload->'financialSnapshotPatch') = 'object' THEN
    v_next_snapshot := v_next_snapshot || (p_payload->'financialSnapshotPatch');
  END IF;
  v_next_snapshot := v_next_snapshot || jsonb_strip_nulls(
    jsonb_build_object(
      'platformCommissionCents', v_platform_commission,
      'logisticsCostCents', v_platform_logistics,
      'paymentProcessingFeeCents', v_payment_processing_fee,
      'platformAdjustmentsCents', v_platform_adjustments,
      'demonstratedPayoutCents', v_demonstrated_payout,
      'confirmedPayoutCents', v_confirmed_payout,
      'settlementBatchRef', v_next_batch_ref,
      'settledAt', v_next_settled_at,
      'reconciliationStatus', v_next_fin_status,
      'lastFinancialReconciledAt', v_now
    )
  );

  UPDATE public.orders
  SET platform_commission_cents = v_platform_commission,
      platform_fee_cents = v_next_platform_fee,
      platform_logistics_cost_cents = v_platform_logistics,
      payment_processing_fee_cents = v_payment_processing_fee,
      platform_adjustments_cents = v_platform_adjustments,
      merchant_item_discount_cents = v_merchant_item_discount,
      platform_item_discount_cents = v_platform_item_discount,
      merchant_delivery_subsidy_cents = v_merchant_delivery_subsidy,
      platform_delivery_subsidy_cents = v_platform_delivery_subsidy,
      store_charged_delivery_price_cents = v_store_charged_delivery,
      service_fee_cents = v_service_fee,
      merchant_funded_discount_cents = v_merchant_total_discount,
      platform_funded_discount_cents = v_platform_total_discount,
      demonstrated_payout_cents = v_demonstrated_payout,
      confirmed_payout_cents = v_confirmed_payout,
      platform_net_cents = v_next_platform_net,
      settlement_batch_ref = v_next_batch_ref,
      settled_at = v_next_settled_at,
      financial_reconciliation_status = v_next_fin_status,
      financial_provenance = v_prov,
      external_financial_snapshot = v_next_snapshot,
      updated_at = v_now
  WHERE id = v_order.id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id;

  IF v_has_ext_order THEN
    UPDATE public.integration_external_orders
    SET platform_commission_cents = v_platform_commission,
        platform_fee_cents = COALESCE(v_ext_order.platform_fee_cents, v_platform_commission),
        platform_logistics_cost_cents = v_platform_logistics,
        payment_processing_fee_cents = v_payment_processing_fee,
        platform_adjustments_cents = v_platform_adjustments,
        merchant_item_discount_cents = v_merchant_item_discount,
        platform_item_discount_cents = v_platform_item_discount,
        merchant_delivery_subsidy_cents = v_merchant_delivery_subsidy,
        platform_delivery_subsidy_cents = v_platform_delivery_subsidy,
        store_charged_delivery_price_cents = v_store_charged_delivery,
        service_fee_cents = v_service_fee,
        platform_discount_cents = COALESCE(v_platform_total_discount, v_ext_order.platform_discount_cents),
        demonstrated_payout_cents = v_demonstrated_payout,
        confirmed_payout_cents = v_confirmed_payout,
        net_transfer_cents = v_next_platform_net,
        settlement_batch_ref = v_next_batch_ref,
        settled_at = v_next_settled_at,
        financial_provenance = v_prov,
        financial_snapshot = v_next_snapshot,
        updated_at = v_now
    WHERE id = v_ext_order.id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id;
  END IF;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'externalOrderId', p_external_order_id,
    'provider', p_provider,
    'appliedCount', v_applied_count,
    'skippedCount', v_skipped_count,
    'financialReconciliationStatus', v_next_fin_status,
    'confirmedPayoutCents', v_confirmed_payout,
    'demonstratedPayoutCents', v_demonstrated_payout,
    'decisions', v_decisions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) TO service_role;

COMMIT;
