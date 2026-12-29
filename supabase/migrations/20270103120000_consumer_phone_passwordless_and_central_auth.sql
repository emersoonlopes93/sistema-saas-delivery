-- ============================================================================
-- Frente B (Evolução MVP-16D): autenticação do consumidor por celular (WhatsApp)
--
-- Migration aditiva (#97). Princípios:
--   * O OTP é gerado, expirado e consumido exclusivamente pelo GoTrue (Supabase Auth).
--   * Cada envio de OTP exige uma AUTORIZAÇÃO persistida, curta e atômica, criada pelo
--     servidor para (loja, telefone, finalidade, identidade). O hook do GoTrue só envia
--     quando consegue consumir essa autorização; acesso direto ao Auth público é negado.
--   * O telefone VERIFICADO é um atributo separado do telefone de contato e só pode ser
--     escrito pelas RPCs deste arquivo (trigger de proteção), a partir de identidade
--     confirmada no GoTrue.
--   * Nenhuma conta ou pedido histórico é unido por coincidência de telefone/e-mail/nome.
-- ============================================================================

-- 1. Normalização canônica de celular brasileiro (E.164 sem "+": 55 + DDD + 9 + 8 dígitos)
CREATE OR REPLACE FUNCTION public.normalize_br_mobile(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN d ~ '^[1-9][0-9]9[0-9]{8}$' THEN '55' || d
    WHEN d ~ '^55[1-9][0-9]9[0-9]{8}$' THEN d
    ELSE NULL
  END
  FROM (SELECT pg_catalog.regexp_replace(COALESCE(p_raw, ''), '[^0-9]', '', 'g') AS d) AS s;
$$;

REVOKE ALL ON FUNCTION public.normalize_br_mobile(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_br_mobile(text) TO service_role;

-- 2. Contas de consumidor podem existir sem e-mail e sem nome (identificadas por celular verificado)
ALTER TABLE public.consumer_accounts ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.consumer_accounts ALTER COLUMN full_name DROP NOT NULL;

DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.consumer_accounts'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%full_name%'
  LOOP
    EXECUTE format('ALTER TABLE public.consumer_accounts DROP CONSTRAINT %I', v_conname);
  END LOOP;
END $$;

ALTER TABLE public.consumer_accounts
  ADD CONSTRAINT consumer_accounts_full_name_check
  CHECK (full_name IS NULL OR pg_catalog.char_length(pg_catalog.btrim(full_name)) BETWEEN 2 AND 160);

-- 3. Telefone verificado: coluna própria, canônica, protegida contra escrita genérica
ALTER TABLE public.consumer_accounts ADD COLUMN IF NOT EXISTS verified_phone text NULL;
ALTER TABLE public.consumer_accounts ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz NULL;

-- Nenhum fluxo anterior verificava celular por OTP: marcações legadas não têm prova de titularidade.
UPDATE public.consumer_accounts
SET phone_verified = false
WHERE phone_verified = true;

ALTER TABLE public.consumer_accounts
  ADD CONSTRAINT consumer_accounts_verified_phone_format
  CHECK (verified_phone IS NULL OR verified_phone ~ '^55[1-9][0-9]9[0-9]{8}$');

ALTER TABLE public.consumer_accounts
  ADD CONSTRAINT consumer_accounts_verified_phone_consistency
  CHECK (
    (phone_verified AND verified_phone IS NOT NULL AND phone_verified_at IS NOT NULL)
    OR (NOT phone_verified AND verified_phone IS NULL AND phone_verified_at IS NULL)
  );

-- No máximo uma conta ativa por celular verificado (contas removidas/anonimizadas liberam o número)
CREATE UNIQUE INDEX IF NOT EXISTS consumer_accounts_verified_phone_unique_idx
  ON public.consumer_accounts (verified_phone)
  WHERE verified_phone IS NOT NULL AND status = 'active' AND anonymized_at IS NULL;

-- Somente as RPCs desta migration (que habilitam o GUC local) podem criar/alterar verificação.
-- Revogar a verificação (phone_verified = false) é sempre permitido e limpa os campos derivados.
CREATE OR REPLACE FUNCTION public.consumer_accounts_phone_verification_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_allowed boolean := COALESCE(pg_catalog.current_setting('app.consumer_phone_verification', true), '') = 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.phone_verified OR NEW.verified_phone IS NOT NULL OR NEW.phone_verified_at IS NOT NULL) AND NOT v_allowed THEN
      RAISE EXCEPTION 'phone_verification_forbidden' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT NEW.phone_verified THEN
    NEW.verified_phone := NULL;
    NEW.phone_verified_at := NULL;
    RETURN NEW;
  END IF;

  IF (
    NEW.phone_verified IS DISTINCT FROM OLD.phone_verified
    OR NEW.verified_phone IS DISTINCT FROM OLD.verified_phone
    OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
    OR NEW.phone IS DISTINCT FROM NEW.verified_phone
  ) AND NOT v_allowed THEN
    RAISE EXCEPTION 'phone_verification_forbidden' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_consumer_accounts_phone_verification_guard ON public.consumer_accounts;
CREATE TRIGGER trigger_consumer_accounts_phone_verification_guard
  BEFORE INSERT OR UPDATE ON public.consumer_accounts
  FOR EACH ROW EXECUTE FUNCTION public.consumer_accounts_phone_verification_guard();

-- 4. Autorizações curtas e persistidas de envio/verificação de OTP (uma por solicitação)
CREATE TABLE IF NOT EXISTS public.consumer_phone_otp_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose text NOT NULL CHECK (purpose IN ('login', 'link')),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  phone text NOT NULL CHECK (phone ~ '^55[1-9][0-9]9[0-9]{8}$'),
  auth_user_id uuid NULL,
  consumer_account_id uuid NULL,
  privacy_accepted boolean NOT NULL DEFAULT false,
  ip_hash text NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'dispatching', 'sent', 'failed', 'uncertain', 'consumed', 'locked', 'expired')),
  hook_webhook_id text NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  dispatched_at timestamptz NULL,
  consumed_at timestamptz NULL,
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '10 minutes'),
  CONSTRAINT consumer_phone_otp_link_requires_identity
    CHECK (purpose <> 'link' OR (auth_user_id IS NOT NULL AND consumer_account_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS consumer_phone_otp_auth_phone_idx
  ON public.consumer_phone_otp_authorizations (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS consumer_phone_otp_auth_ip_idx
  ON public.consumer_phone_otp_authorizations (ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS consumer_phone_otp_auth_store_idx
  ON public.consumer_phone_otp_authorizations (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS consumer_phone_otp_auth_created_idx
  ON public.consumer_phone_otp_authorizations (created_at DESC);

ALTER TABLE public.consumer_phone_otp_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_phone_otp_authorizations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_phone_otp_authorizations TO service_role;

-- Anti-replay do webhook assinado do GoTrue (Standard Webhooks `webhook-id`)
CREATE TABLE IF NOT EXISTS public.consumer_otp_hook_webhooks (
  webhook_id text PRIMARY KEY CHECK (pg_catalog.char_length(webhook_id) BETWEEN 1 AND 200),
  received_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS consumer_otp_hook_webhooks_received_idx
  ON public.consumer_otp_hook_webhooks (received_at);

ALTER TABLE public.consumer_otp_hook_webhooks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_otp_hook_webhooks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_otp_hook_webhooks TO service_role;

-- 5. Configuração substituível do canal central (por ambiente; sem segredos em claro, sem allowlist)
CREATE TABLE IF NOT EXISTS public.platform_central_auth_whatsapp_config (
  environment text PRIMARY KEY CHECK (environment IN ('dev', 'production')),
  enabled boolean NOT NULL DEFAULT false,
  provider text NOT NULL DEFAULT 'disabled' CHECK (provider IN ('disabled', 'evolution_go')),
  routing_mode text NOT NULL DEFAULT 'automatic' CHECK (routing_mode IN ('automatic', 'store_only', 'central_only')),
  sender_phone text NULL,
  sender_label text NULL CHECK (sender_label IS NULL OR pg_catalog.char_length(sender_label) BETWEEN 1 AND 40),
  provider_base_url text NULL,
  instance_id text NULL,
  credentials_enc text NULL,
  identity_verified_at timestamptz NULL,
  identity_verified_by text NULL,
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT platform_central_auth_whatsapp_enabled_identity_chk CHECK (
    NOT enabled OR (
      provider = 'evolution_go'
      AND NULLIF(pg_catalog.btrim(instance_id), '') IS NOT NULL
      AND public.normalize_br_mobile(sender_phone) IS NOT NULL
      AND identity_verified_at IS NOT NULL
    )
  )
);

-- Contadores atômicos de rate limit por escopo (auditoria/observabilidade + serialização consistente)
CREATE TABLE IF NOT EXISTS public.consumer_phone_otp_rate_counters (
  scope_key text NOT NULL,
  window_start timestamptz NOT NULL,
  hit_count integer NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  PRIMARY KEY (scope_key, window_start)
);

ALTER TABLE public.consumer_phone_otp_rate_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.consumer_phone_otp_rate_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.consumer_phone_otp_rate_counters TO service_role;

CREATE OR REPLACE TRIGGER trigger_platform_central_auth_whatsapp_config_updated_at
  BEFORE UPDATE ON public.platform_central_auth_whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.platform_central_auth_whatsapp_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_central_auth_whatsapp_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.platform_central_auth_whatsapp_config TO service_role;

-- 5b. Barreira de conflito operacional/plataforma por telefone ou auth_user_id
CREATE OR REPLACE FUNCTION public.is_phone_or_user_operational_conflict(
  p_phone text,
  p_auth_user_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone text := public.normalize_br_mobile(p_phone);
  v_conflict boolean := false;
BEGIN
  IF p_auth_user_id IS NOT NULL THEN
    SELECT (
      EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked')
      OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = p_auth_user_id)
      OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = p_auth_user_id)
      OR EXISTS (
        SELECT 1 FROM public.identity_classifications ic
        WHERE ic.auth_user_id = p_auth_user_id AND (ic.identity_kind <> 'consumer' OR ic.status <> 'active')
      )
    ) INTO v_conflict;
    IF v_conflict THEN
      RETURN true;
    END IF;
  END IF;

  IF v_phone IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM auth.users u
      WHERE (public.normalize_br_mobile(u.phone) = v_phone OR public.normalize_br_mobile(u.phone_change) = v_phone)
        AND (
          EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = u.id AND pu.status <> 'revoked')
          OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = u.id)
          OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = u.id)
          OR EXISTS (
            SELECT 1 FROM public.identity_classifications ic
            WHERE ic.auth_user_id = u.id AND (ic.identity_kind <> 'consumer' OR ic.status <> 'active')
          )
        )
    ) INTO v_conflict;
    IF v_conflict THEN
      RETURN true;
    END IF;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.is_phone_or_user_operational_conflict(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_phone_or_user_operational_conflict(text, uuid) TO service_role;

-- 6. Criar autorização (rate limit durável e atômico por número/IP/loja/global + cooldown + limites configuráveis)
DROP FUNCTION IF EXISTS public.create_consumer_phone_otp_authorization(text, uuid, text, text, uuid, uuid, boolean);
CREATE OR REPLACE FUNCTION public.create_consumer_phone_otp_authorization(
  p_purpose text,
  p_store_id uuid,
  p_phone text,
  p_ip_hash text,
  p_auth_user_id uuid,
  p_consumer_account_id uuid,
  p_privacy_accepted boolean,
  p_limits jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone text := public.normalize_br_mobile(p_phone);
  v_last timestamptz;
  v_id uuid;
  v_now timestamptz := pg_catalog.now();
  v_cooldown_sec integer := GREATEST(1, LEAST(3600, COALESCE((p_limits->>'cooldownSeconds')::integer, 60)));
  v_phone_limit integer := GREATEST(1, LEAST(1000, COALESCE((p_limits->>'phone15m')::integer, 5)));
  v_ip_limit integer := GREATEST(1, LEAST(5000, COALESCE((p_limits->>'ip15m')::integer, 20)));
  v_store_limit integer := GREATEST(1, LEAST(50000, COALESCE((p_limits->>'store1h')::integer, 300)));
  v_global_limit integer := GREATEST(1, LEAST(500000, COALESCE((p_limits->>'global1h')::integer, 2000)));
  v_bucket_15m timestamptz := pg_catalog.to_timestamp(pg_catalog.floor(EXTRACT(EPOCH FROM v_now) / 900) * 900);
  v_bucket_1h timestamptz := pg_catalog.date_trunc('hour', v_now);
BEGIN
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_phone');
  END IF;
  IF p_purpose NOT IN ('login', 'link') OR p_store_id IS NULL OR COALESCE(p_ip_hash, '') = '' THEN
    RETURN jsonb_build_object('outcome', 'invalid_request');
  END IF;
  IF p_purpose = 'link' AND (p_auth_user_id IS NULL OR p_consumer_account_id IS NULL) THEN
    RETURN jsonb_build_object('outcome', 'invalid_request');
  END IF;

  IF public.is_phone_or_user_operational_conflict(v_phone, p_auth_user_id) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  -- Higieniza artefatos antigos de forma limitada (sem varredura completa)
  DELETE FROM public.consumer_phone_otp_authorizations
  WHERE id IN (
    SELECT id FROM public.consumer_phone_otp_authorizations
    WHERE created_at < v_now - interval '7 days'
    LIMIT 50
  );
  DELETE FROM public.consumer_otp_hook_webhooks
  WHERE webhook_id IN (
    SELECT webhook_id FROM public.consumer_otp_hook_webhooks
    WHERE received_at < v_now - interval '2 days'
    LIMIT 50
  );
  DELETE FROM public.consumer_phone_otp_rate_counters
  WHERE (scope_key, window_start) IN (
    SELECT scope_key, window_start FROM public.consumer_phone_otp_rate_counters
    WHERE window_start < v_now - interval '2 days'
    LIMIT 50
  );

  -- Ordem estrita e consistente de locks para serializar TODOS os escopos sem deadlock:
  -- global -> store -> ip -> phone
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('otp_rl:global'));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('otp_rl:store:' || p_store_id::text));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('otp_rl:ip:' || p_ip_hash));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('otp_rl:phone:' || v_phone));

  SELECT MAX(created_at) INTO v_last
  FROM public.consumer_phone_otp_authorizations
  WHERE phone = v_phone;
  IF v_last IS NOT NULL AND v_last > v_now - pg_catalog.make_interval(secs => v_cooldown_sec) THEN
    RETURN jsonb_build_object(
      'outcome', 'cooldown',
      'retryAfterSeconds', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_last + pg_catalog.make_interval(secs => v_cooldown_sec) - v_now)))::int)
    );
  END IF;

  IF (SELECT COUNT(*) FROM public.consumer_phone_otp_authorizations
      WHERE phone = v_phone AND created_at > v_now - interval '15 minutes') >= v_phone_limit
     OR (SELECT COUNT(*) FROM public.consumer_phone_otp_authorizations
      WHERE ip_hash = p_ip_hash AND created_at > v_now - interval '15 minutes') >= v_ip_limit
     OR (SELECT COUNT(*) FROM public.consumer_phone_otp_authorizations
      WHERE store_id = p_store_id AND created_at > v_now - interval '1 hour') >= v_store_limit
     OR (SELECT COUNT(*) FROM public.consumer_phone_otp_authorizations
      WHERE created_at > v_now - interval '1 hour') >= v_global_limit THEN
    RETURN jsonb_build_object('outcome', 'rate_limited');
  END IF;

  -- Um novo pedido invalida solicitações anteriores ainda utilizáveis para o mesmo número
  UPDATE public.consumer_phone_otp_authorizations
  SET state = 'expired'
  WHERE phone = v_phone AND state IN ('pending', 'dispatching', 'sent');

  INSERT INTO public.consumer_phone_otp_authorizations (
    purpose, store_id, phone, auth_user_id, consumer_account_id, privacy_accepted, ip_hash
  ) VALUES (
    p_purpose, p_store_id, v_phone, p_auth_user_id, p_consumer_account_id,
    COALESCE(p_privacy_accepted, false), p_ip_hash
  ) RETURNING id INTO v_id;

  -- Contadores atômicos por escopo (mesma transação protegida pela ordem global->store->ip->phone)
  INSERT INTO public.consumer_phone_otp_rate_counters (scope_key, window_start, hit_count)
  VALUES
    ('global', v_bucket_1h, 1),
    ('store:' || p_store_id::text, v_bucket_1h, 1),
    ('ip:' || p_ip_hash, v_bucket_15m, 1),
    ('phone:' || v_phone, v_bucket_15m, 1)
  ON CONFLICT (scope_key, window_start) DO UPDATE
    SET hit_count = public.consumer_phone_otp_rate_counters.hit_count + 1;

  RETURN jsonb_build_object('outcome', 'created', 'id', v_id, 'retryAfterSeconds', v_cooldown_sec);
END;
$$;

REVOKE ALL ON FUNCTION public.create_consumer_phone_otp_authorization(text, uuid, text, text, uuid, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_consumer_phone_otp_authorization(text, uuid, text, text, uuid, uuid, boolean, jsonb) TO service_role;

-- 7. Hook do GoTrue: consome (atomicamente) a autorização antes de qualquer envio
-- No GoTrue v2.189.0:
--   login:        user.phone = "55...", user.new_phone ausente, sms.phone = "55..."
--   phone_change: user.phone = "" (ou antigo), user.new_phone = "55...", sms.phone = "55..."
DROP FUNCTION IF EXISTS public.claim_consumer_phone_otp_dispatch(text, text, uuid);
DROP FUNCTION IF EXISTS public.claim_consumer_phone_otp_dispatch(text, text, text, uuid);
CREATE OR REPLACE FUNCTION public.claim_consumer_phone_otp_dispatch(
  p_webhook_id text,
  p_user_phone text,
  p_user_new_phone text,
  p_sms_phone text,
  p_gotrue_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_change boolean := NULLIF(pg_catalog.btrim(COALESCE(p_user_new_phone, '')), '') IS NOT NULL;
  v_target_raw text := CASE WHEN v_is_change THEN p_user_new_phone ELSE p_user_phone END;
  v_phone text := public.normalize_br_mobile(v_target_raw);
  v_sms_phone text := CASE WHEN NULLIF(pg_catalog.btrim(COALESCE(p_sms_phone, '')), '') IS NOT NULL
                           THEN public.normalize_br_mobile(p_sms_phone)
                           ELSE v_phone END;
  v_expected_purpose text := CASE WHEN v_is_change THEN 'link' ELSE 'login' END;
  v_inserted integer;
  v_auth public.consumer_phone_otp_authorizations%ROWTYPE;
BEGIN
  IF COALESCE(p_webhook_id, '') = '' OR p_gotrue_user_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_request');
  END IF;

  INSERT INTO public.consumer_otp_hook_webhooks (webhook_id)
  VALUES (p_webhook_id)
  ON CONFLICT (webhook_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN jsonb_build_object('outcome', 'replay');
  END IF;

  IF v_phone IS NULL OR v_sms_phone IS NULL OR v_sms_phone <> v_phone THEN
    RETURN jsonb_build_object('outcome', 'unauthorized');
  END IF;

  IF public.is_phone_or_user_operational_conflict(v_phone, p_gotrue_user_id) THEN
    UPDATE public.consumer_phone_otp_authorizations
    SET state = 'failed'
    WHERE phone = v_phone AND state = 'pending';
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  SELECT * INTO v_auth
  FROM public.consumer_phone_otp_authorizations a
  WHERE a.phone = v_phone
    AND a.state = 'pending'
    AND a.expires_at > pg_catalog.now()
    AND a.purpose = v_expected_purpose
    AND (a.purpose = 'login' OR a.auth_user_id = p_gotrue_user_id)
  ORDER BY a.created_at DESC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'unauthorized');
  END IF;

  UPDATE public.consumer_phone_otp_authorizations
  SET state = 'dispatching', hook_webhook_id = p_webhook_id, dispatched_at = pg_catalog.now()
  WHERE id = v_auth.id;

  RETURN jsonb_build_object(
    'outcome', 'authorized',
    'id', v_auth.id,
    'storeId', v_auth.store_id,
    'purpose', v_auth.purpose,
    'phone', v_phone
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_consumer_phone_otp_dispatch(text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_consumer_phone_otp_dispatch(text, text, text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.finish_consumer_phone_otp_dispatch(p_id uuid, p_state text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF p_state NOT IN ('sent', 'failed', 'uncertain') THEN
    RETURN false;
  END IF;
  UPDATE public.consumer_phone_otp_authorizations
  SET state = p_state
  WHERE id = p_id AND state IN ('dispatching', 'pending');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_consumer_phone_otp_dispatch(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_consumer_phone_otp_dispatch(uuid, text) TO service_role;

-- 8. Verificação: conta a tentativa de forma atômica e só libera para autorizações realmente enviadas
CREATE OR REPLACE FUNCTION public.begin_consumer_phone_otp_verification(
  p_phone text,
  p_store_id uuid,
  p_purpose text,
  p_auth_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone text := public.normalize_br_mobile(p_phone);
  v_auth public.consumer_phone_otp_authorizations%ROWTYPE;
BEGIN
  IF v_phone IS NULL OR p_store_id IS NULL OR p_purpose NOT IN ('login', 'link') THEN
    RETURN jsonb_build_object('outcome', 'unauthorized');
  END IF;

  SELECT * INTO v_auth
  FROM public.consumer_phone_otp_authorizations a
  WHERE a.phone = v_phone
    AND a.store_id = p_store_id
    AND a.purpose = p_purpose
    AND a.state = 'sent'
    AND (p_purpose = 'login' OR a.auth_user_id = p_auth_user_id)
  ORDER BY a.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'unauthorized');
  END IF;
  IF v_auth.expires_at <= pg_catalog.now() THEN
    UPDATE public.consumer_phone_otp_authorizations SET state = 'expired' WHERE id = v_auth.id;
    RETURN jsonb_build_object('outcome', 'expired');
  END IF;
  IF v_auth.attempts >= 5 THEN
    UPDATE public.consumer_phone_otp_authorizations SET state = 'locked' WHERE id = v_auth.id;
    RETURN jsonb_build_object('outcome', 'locked');
  END IF;

  UPDATE public.consumer_phone_otp_authorizations
  SET attempts = attempts + 1
  WHERE id = v_auth.id;

  RETURN jsonb_build_object('outcome', 'ok', 'id', v_auth.id, 'privacyAccepted', v_auth.privacy_accepted);
END;
$$;

REVOKE ALL ON FUNCTION public.begin_consumer_phone_otp_verification(text, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_consumer_phone_otp_verification(text, uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fail_consumer_phone_otp_authorization(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.consumer_phone_otp_authorizations
  SET state = 'failed'
  WHERE id = p_id AND state IN ('pending', 'dispatching');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.fail_consumer_phone_otp_authorization(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_consumer_phone_otp_authorization(uuid) TO service_role;

-- 9. Criação/sincronização da conta após OTP confirmado no GoTrue (consome a autorização)
CREATE OR REPLACE FUNCTION public.register_or_sync_phone_consumer_atomic(
  p_auth_user_id uuid,
  p_phone text,
  p_full_name text,
  p_authorization_id uuid,
  p_marketing_opt_in boolean,
  p_whatsapp_opt_in boolean,
  p_push_opt_in boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone text := public.normalize_br_mobile(p_phone);
  v_full_name text := NULLIF(pg_catalog.btrim(COALESCE(p_full_name, '')), '');
  v_auth public.consumer_phone_otp_authorizations%ROWTYPE;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_owner uuid;
  v_gotrue_phone text;
  v_gotrue_confirmed timestamptz;
  v_rows integer;
BEGIN
  IF p_auth_user_id IS NULL OR v_phone IS NULL OR p_authorization_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_request');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('consumer_phone:' || v_phone));

  -- Barreira estrita contra identidades operacionais ou da plataforma
  IF EXISTS (SELECT 1 FROM public.platform_users pu WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked')
     OR EXISTS (SELECT 1 FROM public.tenant_memberships tm WHERE tm.user_id = p_auth_user_id)
     OR EXISTS (SELECT 1 FROM public.store_memberships sm WHERE sm.user_id = p_auth_user_id)
     OR EXISTS (
       SELECT 1 FROM public.identity_classifications ic
       WHERE ic.auth_user_id = p_auth_user_id AND (ic.identity_kind <> 'consumer' OR ic.status <> 'active')
     ) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  -- O número precisa estar confirmado no próprio GoTrue para esta identidade
  SELECT u.phone, u.phone_confirmed_at INTO v_gotrue_phone, v_gotrue_confirmed
  FROM auth.users u WHERE u.id = p_auth_user_id;
  IF NOT FOUND OR v_gotrue_confirmed IS NULL OR public.normalize_br_mobile(v_gotrue_phone) IS DISTINCT FROM v_phone THEN
    RETURN jsonb_build_object('outcome', 'identity_mismatch');
  END IF;

  SELECT * INTO v_auth
  FROM public.consumer_phone_otp_authorizations
  WHERE id = p_authorization_id AND purpose = 'login' AND phone = v_phone AND state = 'sent'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'replay');
  END IF;
  IF v_auth.expires_at <= pg_catalog.now() THEN
    UPDATE public.consumer_phone_otp_authorizations SET state = 'expired' WHERE id = v_auth.id;
    RETURN jsonb_build_object('outcome', 'expired');
  END IF;

  PERFORM pg_catalog.set_config('app.consumer_phone_verification', 'on', true);

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE auth_user_id = p_auth_user_id AND status = 'active' AND anonymized_at IS NULL
  FOR UPDATE;

  SELECT id INTO v_owner
  FROM public.consumer_accounts
  WHERE verified_phone = v_phone AND status = 'active' AND anonymized_at IS NULL
    AND (v_consumer.id IS NULL OR id <> v_consumer.id)
  LIMIT 1;
  IF v_owner IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'phone_conflict');
  END IF;

  IF v_consumer.id IS NOT NULL THEN
    UPDATE public.consumer_accounts
    SET verified_phone = v_phone,
        phone_verified = true,
        phone_verified_at = pg_catalog.now(),
        phone = v_phone,
        full_name = COALESCE(full_name, v_full_name),
        privacy_accepted_at = CASE WHEN v_auth.privacy_accepted THEN COALESCE(privacy_accepted_at, pg_catalog.now()) ELSE privacy_accepted_at END
    WHERE id = v_consumer.id
    RETURNING * INTO v_consumer;
    v_rows := 0;
  ELSE
    INSERT INTO public.consumer_accounts (
      auth_user_id, full_name, email, phone, phone_verified, verified_phone, phone_verified_at,
      email_verified, marketing_opt_in, whatsapp_opt_in, push_opt_in, privacy_accepted_at, status
    ) VALUES (
      p_auth_user_id, v_full_name, NULL, v_phone, true, v_phone, pg_catalog.now(),
      false, COALESCE(p_marketing_opt_in, false), COALESCE(p_whatsapp_opt_in, false), COALESCE(p_push_opt_in, false),
      CASE WHEN v_auth.privacy_accepted THEN pg_catalog.now() ELSE NULL END, 'active'
    ) RETURNING * INTO v_consumer;

    INSERT INTO public.identity_classifications (auth_user_id, identity_kind, consumer_account_id, status)
    VALUES (p_auth_user_id, 'consumer', v_consumer.id, 'active')
    ON CONFLICT (auth_user_id) DO UPDATE
      SET identity_kind = 'consumer', consumer_account_id = EXCLUDED.consumer_account_id,
          status = 'active', updated_at = pg_catalog.now();
    v_rows := 1;
  END IF;

  UPDATE public.consumer_phone_otp_authorizations
  SET state = 'consumed', consumed_at = pg_catalog.now()
  WHERE id = v_auth.id AND state = 'sent';

  RETURN jsonb_build_object(
    'outcome', CASE WHEN v_rows = 1 THEN 'created' ELSE 'existing' END,
    'consumer', to_jsonb(v_consumer)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_sync_phone_consumer_atomic(uuid, text, text, uuid, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_or_sync_phone_consumer_atomic(uuid, text, text, uuid, boolean, boolean, boolean) TO service_role;

-- 10. Vínculo de celular a uma conta existente (e-mail/senha) após OTP phone_change confirmado
CREATE OR REPLACE FUNCTION public.link_verified_phone_to_consumer_atomic(
  p_consumer_account_id uuid,
  p_auth_user_id uuid,
  p_phone text,
  p_authorization_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone text := public.normalize_br_mobile(p_phone);
  v_auth public.consumer_phone_otp_authorizations%ROWTYPE;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_owner uuid;
  v_gotrue_phone text;
  v_gotrue_confirmed timestamptz;
BEGIN
  IF v_phone IS NULL OR p_consumer_account_id IS NULL OR p_auth_user_id IS NULL OR p_authorization_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_request');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('consumer_phone:' || v_phone));

  SELECT u.phone, u.phone_confirmed_at INTO v_gotrue_phone, v_gotrue_confirmed
  FROM auth.users u WHERE u.id = p_auth_user_id;
  IF NOT FOUND OR v_gotrue_confirmed IS NULL OR public.normalize_br_mobile(v_gotrue_phone) IS DISTINCT FROM v_phone THEN
    RETURN jsonb_build_object('outcome', 'identity_mismatch');
  END IF;

  SELECT * INTO v_auth
  FROM public.consumer_phone_otp_authorizations
  WHERE id = p_authorization_id AND purpose = 'link' AND phone = v_phone AND state = 'sent'
    AND auth_user_id = p_auth_user_id AND consumer_account_id = p_consumer_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'replay');
  END IF;
  IF v_auth.expires_at <= pg_catalog.now() THEN
    UPDATE public.consumer_phone_otp_authorizations SET state = 'expired' WHERE id = v_auth.id;
    RETURN jsonb_build_object('outcome', 'expired');
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id AND auth_user_id = p_auth_user_id
    AND status = 'active' AND anonymized_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT id INTO v_owner
  FROM public.consumer_accounts
  WHERE verified_phone = v_phone AND status = 'active' AND anonymized_at IS NULL AND id <> v_consumer.id
  LIMIT 1;
  IF v_owner IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'phone_conflict');
  END IF;

  PERFORM pg_catalog.set_config('app.consumer_phone_verification', 'on', true);

  UPDATE public.consumer_accounts
  SET verified_phone = v_phone,
      phone_verified = true,
      phone_verified_at = pg_catalog.now(),
      phone = v_phone
  WHERE id = v_consumer.id
  RETURNING * INTO v_consumer;

  UPDATE public.consumer_phone_otp_authorizations
  SET state = 'consumed', consumed_at = pg_catalog.now()
  WHERE id = v_auth.id AND state = 'sent';

  RETURN jsonb_build_object('outcome', 'linked', 'consumer', to_jsonb(v_consumer));
END;
$$;

REVOKE ALL ON FUNCTION public.link_verified_phone_to_consumer_atomic(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_verified_phone_to_consumer_atomic(uuid, uuid, text, uuid) TO service_role;

-- 11. Vínculo do pedido ATUAL por celular verificado (nunca por coincidência de contato/e-mail/nome).
--     A RPC legada claim_guest_order_atomic permanece intacta (compatibilidade e proteção existentes).
CREATE OR REPLACE FUNCTION public.claim_guest_order_verified_phone_atomic(
  p_consumer_account_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_public_token uuid,
  p_order_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_order public.orders%ROWTYPE;
BEGIN
  IF p_consumer_account_id IS NULL OR p_tenant_id IS NULL OR p_store_id IS NULL
     OR p_public_token IS NULL OR p_order_id IS NULL THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id AND status = 'active' AND anonymized_at IS NULL;
  IF NOT FOUND OR NOT v_consumer.phone_verified OR v_consumer.verified_phone IS NULL THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND public_token = p_public_token
    AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF public.normalize_br_mobile(v_order.customer_phone) IS DISTINCT FROM v_consumer.verified_phone THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.consumer_account_id IS NOT NULL THEN
    IF v_order.consumer_account_id = p_consumer_account_id THEN
      RETURN jsonb_build_object('claimed', true, 'alreadyLinked', true, 'orderId', v_order.id, 'orderNumber', v_order.order_number);
    END IF;
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.orders
  SET consumer_account_id = p_consumer_account_id,
      claimed_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object('claimed', true, 'alreadyLinked', false, 'orderId', v_order.id, 'orderNumber', v_order.order_number);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_guest_order_verified_phone_atomic(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_guest_order_verified_phone_atomic(uuid, uuid, uuid, uuid, uuid) TO service_role;
