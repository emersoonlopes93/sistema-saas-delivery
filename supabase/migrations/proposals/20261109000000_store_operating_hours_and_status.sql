-- ============================================================================
-- PROPOSTA DE MIGRATION (NÃO APLICADA — PENDENTE DE AUTORIZAÇÃO DO PROPRIETÁRIO)
-- Fase 03C.3: Horários de Funcionamento, Exceções de Calendário, Status Operacional e Branding
-- Status: PROPOSAL / PENDING GATE — NÃO EXECUTAR AUTOMATICAMENTE
-- ============================================================================
-- SUPERSEDIDA NO MVP-12 (NÃO EXECUTAR): a auditoria identificou que esta versão
-- não suportava múltiplas pausas, abertura manual, políticas por modalidade,
-- fencing/versionamento das edições, nem autoridade transacional no INSERT do
-- pedido. A implementação revisada está em:
--   supabase/migrations/20261117213853_store_operating_hours_and_status.sql
-- Este arquivo permanece somente como registro histórico da proposta original.
--
-- Revisão pós-auditoria independente contemplando:
-- 1. Consistência relacional estrita entre (tenant_id, store_id) via FK composta em public.stores.
-- 2. Suporte a dias fechados sem horários artificiais (open_time/close_time NULL quando is_closed = true).
-- 3. Impedimento de coexistência entre marcador de dia fechado (is_closed = true) e turnos abertos
--    (is_closed = false) para o mesmo (store_id, day_of_week) ou (store_id, exception_date).
-- 4. Suporte a turnos que atravessam a meia-noite (spans_next_day = true, ex.: 18:00 às 02:00).
-- 5. Prevenção de intervalos sobrepostos na mesma loja via btree_gist:
--    - Intra-semana (domingo a sábado) via weekly_minute_range;
--    - Virada de semana (sábado atravessando meia-noite para domingo vs turnos de domingo)
--      via wrapped_weekly_minute_range (domingo projetado em +10080 minutos).
-- 6. Tabela dedicada para exceções de calendário e feriados (public.store_operating_exceptions).
-- 7. Compatibilidade retroativa e backfill automático para lojas existentes + trigger de provisionamento.
-- 8. Postura de segurança fail-closed (RLS habilitada + REVOKE para anon/authenticated + GRANT service_role).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Garante índice único composto em public.stores(tenant_id, id) caso ainda não exista,
-- permitindo chaves estrangeiras compostas que impedem divergência entre tenant_id e store_id.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'uq_stores_tenant_id_id'
      AND conrelid = 'public.stores'::regclass
  ) THEN
    ALTER TABLE public.stores
      ADD CONSTRAINT uq_stores_tenant_id_id UNIQUE (tenant_id, id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Tabela de Horários Regulares de Funcionamento por Unidade
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_operating_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  store_id UUID NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  is_closed BOOLEAN NOT NULL DEFAULT false,
  -- Quando is_closed = true, open_time e close_time DEVEM ser NULL (sem horários artificiais).
  -- Quando is_closed = false, ambos são obrigatórios.
  open_time TIME NULL,
  close_time TIME NULL,
  -- Indica que close_time pertence ao dia civil seguinte (ex.: abre às 18:00 e fecha às 02:00).
  spans_next_day BOOLEAN NOT NULL DEFAULT false,
  pause_start_time TIME NULL,
  pause_end_time TIME NULL,
  -- Intervalo em minutos desde domingo 00:00 (0..11520) para detecção de sobreposição intra-semana
  weekly_minute_range int4range GENERATED ALWAYS AS (
    CASE
      WHEN is_closed OR open_time IS NULL OR close_time IS NULL THEN NULL
      ELSE int4range(
        (day_of_week * 1440) + (EXTRACT(HOUR FROM open_time)::int * 60 + EXTRACT(MINUTE FROM open_time)::int),
        (day_of_week * 1440)
          + CASE WHEN spans_next_day THEN 1440 ELSE 0 END
          + (EXTRACT(HOUR FROM close_time)::int * 60 + EXTRACT(MINUTE FROM close_time)::int),
        '[)'
      )
    END
  ) STORED,
  -- Intervalo com domingo (day_of_week = 0) projetado em +10080 minutos para detectar sobreposição
  -- entre turnos de sábado que terminam na madrugada de domingo (ex.: sáb 22:00–dom 02:00 -> [9960, 10200))
  -- e turnos iniciados no próprio domingo (ex.: dom 01:00–06:00 -> [10140, 10440)).
  wrapped_weekly_minute_range int4range GENERATED ALWAYS AS (
    CASE
      WHEN is_closed OR open_time IS NULL OR close_time IS NULL THEN NULL
      ELSE int4range(
        ((CASE WHEN day_of_week = 0 THEN 7 ELSE day_of_week END) * 1440)
          + (EXTRACT(HOUR FROM open_time)::int * 60 + EXTRACT(MINUTE FROM open_time)::int),
        ((CASE WHEN day_of_week = 0 THEN 7 ELSE day_of_week END) * 1440)
          + CASE WHEN spans_next_day THEN 1440 ELSE 0 END
          + (EXTRACT(HOUR FROM close_time)::int * 60 + EXTRACT(MINUTE FROM close_time)::int),
        '[)'
      )
    END
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT fk_store_operating_hours_store_tenant
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores (tenant_id, id)
    ON DELETE CASCADE,

  -- Coerência entre dia fechado e campos de horário
  CONSTRAINT chk_operating_hours_closed_nulls CHECK (
    (
      is_closed = true
      AND open_time IS NULL
      AND close_time IS NULL
      AND pause_start_time IS NULL
      AND pause_end_time IS NULL
      AND spans_next_day = false
    )
    OR (
      is_closed = false
      AND open_time IS NOT NULL
      AND close_time IS NOT NULL
      AND (
        (spans_next_day = false AND open_time < close_time)
        OR (spans_next_day = true AND close_time <= open_time)
      )
    )
  ),

  -- Pausa intrajornada válida (aplicável a turnos diurnos que não cruzam meia-noite)
  CONSTRAINT chk_operating_hours_pause CHECK (
    (pause_start_time IS NULL AND pause_end_time IS NULL)
    OR (
      is_closed = false
      AND spans_next_day = false
      AND pause_start_time IS NOT NULL
      AND pause_end_time IS NOT NULL
      AND pause_start_time < pause_end_time
      AND pause_start_time > open_time
      AND pause_end_time < close_time
    )
  ),

  -- Impede coexistência de marcador de dia fechado (is_closed = true) e turnos abertos (is_closed = false)
  -- no mesmo (store_id, day_of_week)
  CONSTRAINT excl_store_operating_hours_closed_vs_open
    EXCLUDE USING gist (
      store_id WITH =,
      day_of_week WITH =,
      (CASE WHEN is_closed THEN 1 ELSE 0 END) WITH <>
    ),

  -- Impede intervalos de atendimento sobrepostos na semana (domingo a sábado)
  CONSTRAINT excl_store_operating_hours_no_overlap
    EXCLUDE USING gist (
      store_id WITH =,
      weekly_minute_range WITH &&
    )
    WHERE (is_closed = false),

  -- Impede sobreposição na virada de sábado para domingo (sábado spans_next_day vs domingo)
  CONSTRAINT excl_store_operating_hours_no_sunday_wrap_overlap
    EXCLUDE USING gist (
      store_id WITH =,
      wrapped_weekly_minute_range WITH &&
    )
    WHERE (is_closed = false)
);

-- Garante no máximo um marcador de "dia fechado" por dia da semana
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_operating_hours_closed_day
  ON public.store_operating_hours (store_id, day_of_week)
  WHERE (is_closed = true);

CREATE INDEX IF NOT EXISTS idx_store_operating_hours_lookup
  ON public.store_operating_hours (tenant_id, store_id, day_of_week);

CREATE OR REPLACE TRIGGER trigger_store_operating_hours_updated_at
BEFORE UPDATE ON public.store_operating_hours
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_operating_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_operating_hours FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_operating_hours TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Tabela de Exceções de Calendário (Feriados, Datas Comemorativas e Plantões)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_operating_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  store_id UUID NOT NULL,
  exception_date DATE NOT NULL,
  is_closed BOOLEAN NOT NULL DEFAULT false,
  open_time TIME NULL,
  close_time TIME NULL,
  spans_next_day BOOLEAN NOT NULL DEFAULT false,
  description TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT fk_store_operating_exceptions_store_tenant
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores (tenant_id, id)
    ON DELETE CASCADE,

  CONSTRAINT chk_operating_exceptions_closed_nulls CHECK (
    (
      is_closed = true
      AND open_time IS NULL
      AND close_time IS NULL
      AND spans_next_day = false
    )
    OR (
      is_closed = false
      AND open_time IS NOT NULL
      AND close_time IS NOT NULL
      AND (
        (spans_next_day = false AND open_time < close_time)
        OR (spans_next_day = true AND close_time <= open_time)
      )
    )
  ),

  -- Impede coexistência de marcador de data fechada (is_closed = true) e turnos abertos (is_closed = false)
  -- na mesma data para a mesma loja
  CONSTRAINT excl_store_operating_exceptions_closed_vs_open
    EXCLUDE USING gist (
      store_id WITH =,
      exception_date WITH =,
      (CASE WHEN is_closed THEN 1 ELSE 0 END) WITH <>
    ),

  CONSTRAINT uq_store_exception_date_shift UNIQUE (store_id, exception_date, open_time)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_store_operating_exceptions_closed_date
  ON public.store_operating_exceptions (store_id, exception_date)
  WHERE (is_closed = true);

CREATE INDEX IF NOT EXISTS idx_store_operating_exceptions_lookup
  ON public.store_operating_exceptions (tenant_id, store_id, exception_date);

CREATE OR REPLACE TRIGGER trigger_store_operating_exceptions_updated_at
BEFORE UPDATE ON public.store_operating_exceptions
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_operating_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_operating_exceptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_operating_exceptions TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Tabela de Status Operacional Dinâmico (Pausas e Fechamento Emergencial)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_operating_status (
  store_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  -- Quando schedule_enforced = false (default para compatibilidade retroativa),
  -- lojas sem grade cadastrada operam abertas desde que não estejam pausadas/fechadas manualmente.
  schedule_enforced BOOLEAN NOT NULL DEFAULT false,
  is_paused BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT NULL,
  pause_until TIMESTAMPTZ NULL,
  manual_override_closed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,

  CONSTRAINT fk_store_operating_status_store_tenant
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores (tenant_id, id)
    ON DELETE CASCADE,

  CONSTRAINT chk_store_operating_status_pause CHECK (
    (is_paused = true)
    OR (is_paused = false AND pause_reason IS NULL AND pause_until IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_store_operating_status_tenant
  ON public.store_operating_status (tenant_id);

CREATE OR REPLACE TRIGGER trigger_store_operating_status_updated_at
BEFORE UPDATE ON public.store_operating_status
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.store_operating_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_operating_status FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.store_operating_status TO service_role;

-- Backfill idempotente para lojas já existentes e trigger para novas lojas
INSERT INTO public.store_operating_status (store_id, tenant_id)
SELECT id, tenant_id FROM public.stores
ON CONFLICT (store_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.provision_store_operating_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.store_operating_status (store_id, tenant_id)
  VALUES (NEW.id, NEW.tenant_id)
  ON CONFLICT (store_id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_store_operating_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS provision_store_operating_status_after_insert ON public.stores;
CREATE TRIGGER provision_store_operating_status_after_insert
AFTER INSERT ON public.stores
FOR EACH ROW EXECUTE FUNCTION public.provision_store_operating_status();

-- ----------------------------------------------------------------------------
-- 4. Storage Bucket para Identidade Visual e Branding (Proposta Controlada)
-- ----------------------------------------------------------------------------
-- Modelo proposto: bucket privado ou de leitura controlada, com escrita EXCLUSIVA via
-- service_role na API NestJS (validação de MIME/magic-bytes, prefixo {tenant_id}/{store_id}/,
-- e enfileiramento de substituição na tabela de limpeza de objetos).
--
-- INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
-- VALUES (
--   'merchant-branding',
--   'merchant-branding',
--   false,
--   2097152, -- 2 MiB
--   ARRAY['image/png', 'image/jpeg', 'image/webp']
-- )
-- ON CONFLICT (id) DO NOTHING;
