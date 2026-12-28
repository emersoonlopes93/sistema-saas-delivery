-- ============================================================================
-- Frente B (Evolução MVP-16D): Autenticação de Consumidor por Celular (Passwordless)
-- + WhatsApp Central do PedeHub + Vínculo Seguro de Pedido Atual
-- ============================================================================

-- 1. Permitir contas de consumidor sem e-mail (identificadas por celular verificado)
ALTER TABLE public.consumer_accounts
  ALTER COLUMN email DROP NOT NULL,
  ALTER COLUMN full_name DROP NOT NULL;

-- Remover restrição antiga de CHECK em full_name se impedir NULL e recriar permitindo NULL
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  WHERE c.conrelid = 'public.consumer_accounts'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%full_name%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.consumer_accounts DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE public.consumer_accounts
  ADD CONSTRAINT consumer_accounts_full_name_check
  CHECK (full_name IS NULL OR pg_catalog.char_length(pg_catalog.btrim(full_name)) BETWEEN 2 AND 160);

-- Garantir no máximo 1 conta ativa por telefone verificado (sem bloquear contas legadas não verificadas)
CREATE UNIQUE INDEX IF NOT EXISTS consumer_accounts_verified_phone_unique_idx
  ON public.consumer_accounts (phone)
  WHERE phone IS NOT NULL
    AND phone_verified = true
    AND status = 'active'
    AND anonymized_at IS NULL;

-- 2. Configuração centralizada do WhatsApp de Autenticação do PedeHub (independente das lojas)
CREATE TABLE IF NOT EXISTS public.platform_central_auth_whatsapp_config (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  enabled boolean NOT NULL DEFAULT false,
  provider text NOT NULL DEFAULT 'disabled' CHECK (provider IN ('disabled', 'evolution_go', 'meta_cloud')),
  sender_phone text NULL,
  sender_label text NULL,
  provider_base_url text NULL,
  instance_id text NULL,
  credentials_enc text NULL,
  pilot_store_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE OR REPLACE TRIGGER trigger_platform_central_auth_whatsapp_config_updated_at
  BEFORE UPDATE ON public.platform_central_auth_whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.platform_central_auth_whatsapp_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_central_auth_whatsapp_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.platform_central_auth_whatsapp_config TO service_role;

-- 3. Atualizar claim_guest_order_atomic para aceitar consumidor com phone_verified OR email_verified
CREATE OR REPLACE FUNCTION public.claim_guest_order_atomic(
  p_consumer_account_id uuid,
  p_tenant_id uuid,
  p_store_id uuid,
  p_public_token uuid,
  p_confirm_phone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumer public.consumer_accounts%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_phone_digits text;
  v_order_phone_digits text;
BEGIN
  IF p_consumer_account_id IS NULL OR p_tenant_id IS NULL OR p_store_id IS NULL OR p_public_token IS NULL THEN
    RAISE EXCEPTION 'invalid_claim_context' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id
    AND status = 'active'
    AND anonymized_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
  END IF;

  IF NOT (v_consumer.email_verified OR v_consumer.phone_verified) THEN
    RAISE EXCEPTION 'consumer_verification_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE public_token = p_public_token
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.consumer_account_id IS NOT NULL THEN
    IF v_order.consumer_account_id = p_consumer_account_id THEN
      RETURN jsonb_build_object('claimed', true, 'alreadyLinked', true, 'orderId', v_order.id, 'orderNumber', v_order.order_number);
    END IF;
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_confirm_phone, ''), '\D', '', 'g');
  v_order_phone_digits := pg_catalog.regexp_replace(COALESCE(v_order.customer_phone, ''), '\D', '', 'g');

  IF v_phone_digits ~ '^55[0-9]{10,11}$' THEN
    v_phone_digits := pg_catalog.substr(v_phone_digits, 3);
  END IF;
  IF v_order_phone_digits ~ '^55[0-9]{10,11}$' THEN
    v_order_phone_digits := pg_catalog.substr(v_order_phone_digits, 3);
  END IF;

  IF v_phone_digits = '' OR v_order_phone_digits = '' OR v_phone_digits <> v_order_phone_digits THEN
    RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
  END IF;

  IF v_consumer.phone_verified AND v_consumer.phone IS NOT NULL THEN
    IF (CASE WHEN v_consumer.phone ~ '^55[0-9]{10,11}$' THEN pg_catalog.substr(v_consumer.phone, 3) ELSE v_consumer.phone END) <> v_phone_digits THEN
      RAISE EXCEPTION 'order_claim_rejected' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.orders
  SET consumer_account_id = p_consumer_account_id,
      claimed_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'alreadyLinked', false,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_guest_order_atomic(uuid, uuid, uuid, uuid, text) TO service_role;

-- 4. RPC atômica para criar ou sincronizar conta de consumidor autenticado via OTP por celular
CREATE OR REPLACE FUNCTION public.register_or_sync_phone_consumer_atomic(
  p_auth_user_id uuid,
  p_phone text,
  p_full_name text DEFAULT NULL,
  p_marketing_opt_in boolean DEFAULT false,
  p_whatsapp_opt_in boolean DEFAULT false,
  p_push_opt_in boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone_digits text;
  v_full_name text;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_existing_phone_owner uuid;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_auth_user' USING ERRCODE = 'P0001';
  END IF;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  IF v_phone_digits !~ '^[0-9]{10,13}$' THEN
    RAISE EXCEPTION 'invalid_phone' USING ERRCODE = 'P0001';
  END IF;

  v_full_name := NULLIF(pg_catalog.btrim(COALESCE(p_full_name, '')), '');

  -- Barreira estrita contra identidades operacionais ou da plataforma
  IF EXISTS (
    SELECT 1 FROM public.platform_users pu
    WHERE pu.user_id = p_auth_user_id AND pu.status <> 'revoked'
  ) OR EXISTS (
    SELECT 1 FROM public.tenant_memberships tm
    WHERE tm.user_id = p_auth_user_id
  ) OR EXISTS (
    SELECT 1 FROM public.store_memberships sm
    WHERE sm.user_id = p_auth_user_id
  ) OR EXISTS (
    SELECT 1 FROM public.identity_classifications ic
    WHERE ic.auth_user_id = p_auth_user_id
      AND (ic.identity_kind <> 'consumer' OR ic.status <> 'active')
  ) THEN
    RETURN jsonb_build_object('outcome', 'conflict_operational');
  END IF;

  -- Serializar por telefone normalizado para evitar corrida de criação simultânea
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('consumer_phone:' || v_phone_digits));

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE auth_user_id = p_auth_user_id
    AND status = 'active'
    AND anonymized_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    SELECT id INTO v_existing_phone_owner
    FROM public.consumer_accounts
    WHERE phone = v_phone_digits
      AND phone_verified = true
      AND status = 'active'
      AND anonymized_at IS NULL
      AND id <> v_consumer.id
    LIMIT 1;

    IF v_existing_phone_owner IS NOT NULL THEN
      RETURN jsonb_build_object('outcome', 'phone_conflict');
    END IF;

    UPDATE public.consumer_accounts
    SET phone = v_phone_digits,
        phone_verified = true,
        full_name = COALESCE(v_full_name, full_name),
        privacy_accepted_at = COALESCE(privacy_accepted_at, pg_catalog.now()),
        updated_at = pg_catalog.now()
    WHERE id = v_consumer.id
    RETURNING * INTO v_consumer;

    RETURN jsonb_build_object('outcome', 'existing', 'consumer', to_jsonb(v_consumer));
  END IF;

  SELECT id INTO v_existing_phone_owner
  FROM public.consumer_accounts
  WHERE phone = v_phone_digits
    AND phone_verified = true
    AND status = 'active'
    AND anonymized_at IS NULL
  LIMIT 1;

  IF v_existing_phone_owner IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'phone_conflict');
  END IF;

  INSERT INTO public.consumer_accounts (
    auth_user_id,
    full_name,
    email,
    phone,
    phone_verified,
    email_verified,
    marketing_opt_in,
    whatsapp_opt_in,
    push_opt_in,
    privacy_accepted_at,
    status
  ) VALUES (
    p_auth_user_id,
    v_full_name,
    NULL,
    v_phone_digits,
    true,
    false,
    COALESCE(p_marketing_opt_in, false),
    COALESCE(p_whatsapp_opt_in, false),
    COALESCE(p_push_opt_in, false),
    pg_catalog.now(),
    'active'
  )
  RETURNING * INTO v_consumer;

  INSERT INTO public.identity_classifications (
    auth_user_id,
    identity_kind,
    consumer_account_id,
    status
  ) VALUES (
    p_auth_user_id,
    'consumer',
    v_consumer.id,
    'active'
  )
  ON CONFLICT (auth_user_id) DO UPDATE
    SET identity_kind = 'consumer',
        consumer_account_id = EXCLUDED.consumer_account_id,
        status = 'active',
        updated_at = pg_catalog.now();

  RETURN jsonb_build_object('outcome', 'created', 'consumer', to_jsonb(v_consumer));
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_sync_phone_consumer_atomic(uuid, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_or_sync_phone_consumer_atomic(uuid, text, text, boolean, boolean, boolean) TO service_role;

-- 5. RPC atômica para associar celular verificado a conta existente (e-mail + senha)
CREATE OR REPLACE FUNCTION public.link_verified_phone_to_consumer_atomic(
  p_consumer_account_id uuid,
  p_auth_user_id uuid,
  p_phone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_phone_digits text;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_existing_owner uuid;
BEGIN
  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
  IF v_phone_digits !~ '^[0-9]{10,13}$' THEN
    RAISE EXCEPTION 'invalid_phone' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('consumer_phone:' || v_phone_digits));

  SELECT * INTO v_consumer
  FROM public.consumer_accounts
  WHERE id = p_consumer_account_id
    AND auth_user_id = p_auth_user_id
    AND status = 'active'
    AND anonymized_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT id INTO v_existing_owner
  FROM public.consumer_accounts
  WHERE phone = v_phone_digits
    AND phone_verified = true
    AND status = 'active'
    AND anonymized_at IS NULL
    AND id <> v_consumer.id
  LIMIT 1;

  IF v_existing_owner IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'phone_conflict');
  END IF;

  UPDATE public.consumer_accounts
  SET phone = v_phone_digits,
      phone_verified = true,
      updated_at = pg_catalog.now()
  WHERE id = v_consumer.id
  RETURNING * INTO v_consumer;

  RETURN jsonb_build_object('outcome', 'linked', 'consumer', to_jsonb(v_consumer));
END;
$$;

REVOKE ALL ON FUNCTION public.link_verified_phone_to_consumer_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_verified_phone_to_consumer_atomic(uuid, uuid, text) TO service_role;
