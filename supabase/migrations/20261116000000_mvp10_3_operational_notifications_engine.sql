-- ============================================================================
-- Migration 20261116000000: MVP-10.3 Motor de Alertas Operacionais e Notificações
-- Regras:
--   1. Persistência durável e idempotente para notificações operacionais multi-canal
--   2. Separação entre estado operacional da loja (`active` | `acknowledged` | `resolved`)
--      e leitura individual por usuário (`operational_notification_reads`)
--   3. Preferências persistidas por (tenant_id, store_id, user_id)
--   4. Rastreamento persistente de degradação/recuperação em `integration_connections`
--   5. Trigger transacional AFTER INSERT OR UPDATE na tabela `public.orders`
--      (atomicidade estrita: falha na persistência de operational_notifications
--      reverte a transação do pedido, impedindo divergência silenciosa entre
--      estado operacional do pedido e motor de alertas).
-- IMPORTANTE: Validar localmente antes de qualquer promoção para o Supabase DEV.
-- ============================================================================

BEGIN;

-- 1. Evolução aditiva em `public.integration_connections` para controle persistente de saúde/degradação
ALTER TABLE public.integration_connections
  ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0
    CHECK (consecutive_failures >= 0),
  ADD COLUMN IF NOT EXISTS degraded_since timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_recovered_at timestamptz NULL;

-- 2. Tabela principal de notificações operacionais persistidas por tenant e loja
CREATE TABLE IF NOT EXISTS public.operational_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'order.created',
      'order.canceled',
      'order.ready',
      'courier.arrived_at_store',
      'integration.degraded',
      'integration.recovered'
    )
  ),
  origin text NOT NULL CHECK (
    origin IN ('storefront', 'pos', '99food', 'ifood', 'system')
  ),
  priority text NOT NULL DEFAULT 'high' CHECK (
    priority IN ('critical', 'high', 'medium', 'low')
  ),
  order_id uuid NULL,
  order_number integer NULL,
  connection_id uuid NULL,
  provider text NULL,
  title text NOT NULL,
  message text NOT NULL,
  target_path text NOT NULL,
  idempotency_key text NOT NULL,
  dedupe_scope_key text NULL,
  operational_state text NOT NULL DEFAULT 'active' CHECK (
    operational_state IN ('active', 'acknowledged', 'resolved')
  ),
  requires_acknowledgment boolean NOT NULL DEFAULT false,
  acknowledged_at timestamptz NULL,
  acknowledged_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  resolved_at timestamptz NULL,
  resolved_reason text NULL,
  metadata_sanitized jsonb NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, order_id)
    REFERENCES public.orders(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, connection_id)
    REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS operational_notifications_store_created_idx
  ON public.operational_notifications (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS operational_notifications_store_state_idx
  ON public.operational_notifications (tenant_id, store_id, operational_state, created_at DESC);

CREATE INDEX IF NOT EXISTS operational_notifications_order_idx
  ON public.operational_notifications (tenant_id, store_id, order_id)
  WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS operational_notifications_expires_idx
  ON public.operational_notifications (expires_at)
  WHERE expires_at IS NOT NULL;

CREATE OR REPLACE TRIGGER trigger_operational_notifications_updated_at
  BEFORE UPDATE ON public.operational_notifications
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3. Estado individual de leitura por usuário (desacoplado do reconhecimento operacional da loja)
CREATE TABLE IF NOT EXISTS public.operational_notification_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, notification_id)
    REFERENCES public.operational_notifications(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (notification_id, user_id)
);

CREATE INDEX IF NOT EXISTS operational_notification_reads_user_idx
  ON public.operational_notification_reads (tenant_id, store_id, user_id, read_at DESC);

-- 4. Preferências de alertas operacionais por usuário, tenant e loja
CREATE TABLE IF NOT EXISTS public.user_operational_alert_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, user_id)
);

CREATE OR REPLACE TRIGGER trigger_user_operational_alert_preferences_updated_at
  BEFORE UPDATE ON public.user_operational_alert_preferences
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. RLS + isolamento estrito (acesso exclusivamente via backend autenticado com service_role)
ALTER TABLE public.operational_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_operational_alert_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.operational_notifications,
  public.operational_notification_reads,
  public.user_operational_alert_preferences
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.operational_notifications,
  public.operational_notification_reads,
  public.user_operational_alert_preferences
TO service_role;

-- 6. Trigger transacional em `public.orders` para emitir e auto-resolver notificações operacionais
CREATE OR REPLACE FUNCTION public.sync_order_operational_notifications()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_origin text;
  v_origin_label text;
  v_now timestamptz := now();
  v_is_pending boolean;
  v_fulfillment_label text;
BEGIN
  v_origin := CASE
    WHEN COALESCE(NEW.source, '') IN ('storefront', 'pos', '99food', 'ifood') THEN NEW.source
    ELSE 'system'
  END;

  v_origin_label := CASE v_origin
    WHEN '99food' THEN '99Food'
    WHEN 'ifood' THEN 'iFood'
    WHEN 'pos' THEN 'PDV'
    WHEN 'storefront' THEN 'Loja online'
    ELSE 'Sistema'
  END;

  v_fulfillment_label := CASE
    WHEN NEW.fulfillment_type = 'pickup' THEN 'Retirada no balcão'
    ELSE 'Entrega'
  END;

  IF TG_OP = 'INSERT' THEN
    v_is_pending := (NEW.operational_status = 'pending');

    INSERT INTO public.operational_notifications (
      tenant_id,
      store_id,
      event_type,
      origin,
      priority,
      order_id,
      order_number,
      provider,
      title,
      message,
      target_path,
      idempotency_key,
      dedupe_scope_key,
      operational_state,
      requires_acknowledgment,
      resolved_at,
      resolved_reason,
      metadata_sanitized,
      occurred_at,
      expires_at
    ) VALUES (
      NEW.tenant_id,
      NEW.store_id,
      'order.created',
      v_origin,
      'high',
      NEW.id,
      NEW.order_number,
      NEW.external_provider,
      'Novo pedido #' || NEW.order_number::text,
      v_origin_label || ' · ' || v_fulfillment_label,
      '/orders?orderId=' || NEW.id::text,
      'order.created:' || NEW.id::text,
      'order:' || NEW.id::text || ':order.created',
      CASE WHEN v_is_pending THEN 'active' ELSE 'resolved' END,
      v_is_pending,
      CASE WHEN v_is_pending THEN NULL ELSE v_now END,
      CASE WHEN v_is_pending THEN NULL ELSE 'initial_status_' || NEW.operational_status END,
      jsonb_build_object(
        'fulfillmentType', NEW.fulfillment_type,
        'operationalStatus', NEW.operational_status,
        'externalDisplayId', NEW.external_display_id,
        'deliveryOwnership', NEW.delivery_ownership,
        'hasUnmappedItems', COALESCE(NEW.has_unmapped_items, false)
      ),
      COALESCE(NEW.created_at, v_now),
      v_now + interval '7 days'
    )
    ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.operational_status IS DISTINCT FROM NEW.operational_status THEN
    -- Quando o pedido sai de pending, a pendência de novo pedido é resolvida automaticamente
    IF OLD.operational_status = 'pending' AND NEW.operational_status <> 'pending' THEN
      UPDATE public.operational_notifications
      SET operational_state = 'resolved',
          resolved_at = COALESCE(resolved_at, v_now),
          resolved_reason = COALESCE(resolved_reason, 'status_' || NEW.operational_status),
          updated_at = v_now
      WHERE tenant_id = NEW.tenant_id
        AND store_id = NEW.store_id
        AND order_id = NEW.id
        AND event_type = 'order.created'
        AND operational_state <> 'resolved';
    END IF;

    IF NEW.operational_status = 'ready' THEN
      INSERT INTO public.operational_notifications (
        tenant_id,
        store_id,
        event_type,
        origin,
        priority,
        order_id,
        order_number,
        provider,
        title,
        message,
        target_path,
        idempotency_key,
        dedupe_scope_key,
        operational_state,
        requires_acknowledgment,
        metadata_sanitized,
        occurred_at,
        expires_at
      ) VALUES (
        NEW.tenant_id,
        NEW.store_id,
        'order.ready',
        v_origin,
        'medium',
        NEW.id,
        NEW.order_number,
        NEW.external_provider,
        'Pedido #' || NEW.order_number::text || ' pronto',
        v_origin_label || ' · ' || CASE WHEN NEW.fulfillment_type = 'pickup' THEN 'Pronto para retirada' ELSE 'Pronto para despacho' END,
        '/orders?orderId=' || NEW.id::text,
        'order.ready:' || NEW.id::text,
        'order:' || NEW.id::text || ':order.ready',
        'active',
        false,
        jsonb_build_object(
          'fulfillmentType', NEW.fulfillment_type,
          'deliveryOwnership', NEW.delivery_ownership,
          'assignedDriverId', NEW.assigned_driver_id
        ),
        v_now,
        v_now + interval '7 days'
      )
      ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;

    IF NEW.operational_status IN ('dispatched', 'delivered', 'canceled') THEN
      UPDATE public.operational_notifications
      SET operational_state = 'resolved',
          resolved_at = COALESCE(resolved_at, v_now),
          resolved_reason = COALESCE(resolved_reason, 'order_' || NEW.operational_status),
          updated_at = v_now
      WHERE tenant_id = NEW.tenant_id
        AND store_id = NEW.store_id
        AND order_id = NEW.id
        AND event_type IN ('order.created', 'order.ready', 'courier.arrived_at_store')
        AND operational_state <> 'resolved';
    END IF;

    IF NEW.operational_status = 'canceled' THEN
      INSERT INTO public.operational_notifications (
        tenant_id,
        store_id,
        event_type,
        origin,
        priority,
        order_id,
        order_number,
        provider,
        title,
        message,
        target_path,
        idempotency_key,
        dedupe_scope_key,
        operational_state,
        requires_acknowledgment,
        metadata_sanitized,
        occurred_at,
        expires_at
      ) VALUES (
        NEW.tenant_id,
        NEW.store_id,
        'order.canceled',
        v_origin,
        'high',
        NEW.id,
        NEW.order_number,
        NEW.external_provider,
        'Pedido #' || NEW.order_number::text || ' cancelado',
        v_origin_label || ' · Confira detalhes do cancelamento',
        '/orders?orderId=' || NEW.id::text,
        'order.canceled:' || NEW.id::text,
        'order:' || NEW.id::text || ':order.canceled',
        'active',
        true,
        jsonb_build_object(
          'fulfillmentType', NEW.fulfillment_type,
          'previousStatus', OLD.operational_status
        ),
        v_now,
        v_now + interval '7 days'
      )
      ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_order_operational_notifications() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_orders_sync_operational_notifications ON public.orders;
CREATE TRIGGER trigger_orders_sync_operational_notifications
  AFTER INSERT OR UPDATE OF operational_status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_order_operational_notifications();

COMMIT;
