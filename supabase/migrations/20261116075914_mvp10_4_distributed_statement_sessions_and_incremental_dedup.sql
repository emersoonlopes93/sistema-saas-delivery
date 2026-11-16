-- ============================================================================
-- MVP-10.4 / Fase 2C.3: Sessões Distribuídas de Importação e Deduplicação Incremental
--
-- Objetivos:
--   1. Persistir sessões compartilhadas (`marketplace_statement_import_sessions`)
--      compatíveis com múltiplas instâncias e reinício da API, sem armazenar
--      tokens em texto puro (apenas `preview_token_hash` SHA-256).
--   2. Garantir transição atômica de estados (`created`, `validated`, `previewed`,
--      `processing`, `completed`, `failed`, `expired`) sem marcar consumo
--      definitivo antes de resultado durável.
--   3. Diferenciar explicitamente referência emitida pela plataforma vs.
--      referência técnica interna do SaaS (`reference_origin`) e nível de
--      confiança (`trust_level`), sem enfraquecer as regras da migration #31.
--   4. Suportar deduplicação incremental entre arquivos sobrepostos e detecção
--      de revisões financeiras via `(logical_entry_key, content_fingerprint_sha256)`.
--
-- Política de rollback não destrutivo:
--   - Remover função `public.transition_marketplace_import_session_state`.
--   - Remover índices `marketplace_settlement_entries_logical_fingerprint_uidx`
--     e `marketplace_settlement_entries_logical_key_idx`.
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
  trust_level text NOT NULL DEFAULT 'user_uploaded_validated_layout' CHECK (
    trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified')
  ),
  frozen_payload jsonb NOT NULL,
  preview_summary jsonb NULL,
  result_summary jsonb NULL,
  failure_reason text NULL,
  statement_id uuid NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  confirmed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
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
-- 2. RPC atômica de transição de estado de sessão (multi-instância segura)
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

  IF p_target_status <> 'expired' AND v_session.import_status IN ('previewed', 'failed') AND v_session.expires_at <= v_now THEN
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
      RAISE EXCEPTION 'import_session_already_processing' USING ERRCODE = '55P03';
    END IF;

    IF v_session.import_status NOT IN ('previewed', 'failed') THEN
      RAISE EXCEPTION 'invalid_session_state_for_processing' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.marketplace_statement_import_sessions
    SET import_status = 'processing',
        failure_reason = NULL,
        updated_at = v_now
    WHERE id = v_session.id;

    RETURN jsonb_build_object(
      'idempotentHit', false,
      'status', 'processing',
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
-- 3. Extensões aditivas em statements e entries (proveniência + dedup incremental)
-- ============================================================================

ALTER TABLE public.marketplace_settlement_statements
  ADD COLUMN IF NOT EXISTS reference_origin text NOT NULL DEFAULT 'platform_issued'
    CHECK (reference_origin IN ('platform_issued', 'saas_internal_file_hash')),
  ADD COLUMN IF NOT EXISTS trust_level text NOT NULL DEFAULT 'official_api'
    CHECK (trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified'));

ALTER TABLE public.marketplace_settlement_entries
  ADD COLUMN IF NOT EXISTS logical_entry_key text NULL,
  ADD COLUMN IF NOT EXISTS content_fingerprint_sha256 text NULL
    CHECK (content_fingerprint_sha256 IS NULL OR char_length(content_fingerprint_sha256) = 64),
  ADD COLUMN IF NOT EXISTS document_type text NULL,
  ADD COLUMN IF NOT EXISTS entry_trust_level text NOT NULL DEFAULT 'official_api'
    CHECK (entry_trust_level IN ('official_api', 'user_uploaded_validated_layout', 'bank_receipt_verified'));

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

CREATE INDEX IF NOT EXISTS marketplace_settlement_entries_logical_key_idx
  ON public.marketplace_settlement_entries (
    tenant_id,
    store_id,
    provider,
    logical_entry_key,
    created_at DESC
  )
  WHERE logical_entry_key IS NOT NULL;

COMMIT;
