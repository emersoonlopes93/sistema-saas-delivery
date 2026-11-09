-- ==============================================================================
-- PROPOSTA DE MIGRATION — FASE 03C.3 (PENDING MIGRATION GATE)
-- STATUS: PROPOSTA ARQUITETURAL / NÃO APLICADA NO BANCO REMOTO SEM AUTORIZAÇÃO
-- Data de Criação: 2026-11-09
-- ==============================================================================

-- 1. Tabela de Horários Semanais Estruturados por Loja
CREATE TABLE IF NOT EXISTS public.store_operating_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6), -- 0=Domingo, 1=Segunda, ..., 6=Sábado
  open_time TIME NOT NULL,
  close_time TIME NOT NULL,
  pause_start_time TIME NULL,
  pause_end_time TIME NULL,
  is_closed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_operating_hours_shift CHECK (open_time < close_time),
  CONSTRAINT chk_pause_shift CHECK (
    (pause_start_time IS NULL AND pause_end_time IS NULL) OR
    (pause_start_time IS NOT NULL AND pause_end_time IS NOT NULL AND pause_start_time < pause_end_time AND pause_start_time >= open_time AND pause_end_time <= close_time)
  ),
  CONSTRAINT uq_store_operating_hours_day_shift UNIQUE (store_id, day_of_week, open_time)
);

CREATE INDEX IF NOT EXISTS idx_store_operating_hours_lookup
  ON public.store_operating_hours (tenant_id, store_id, day_of_week);

-- Habilitar RLS
ALTER TABLE public.store_operating_hours ENABLE ROW LEVEL SECURITY;

-- 2. Tabela de Status Operacional Dinâmico (Pausas e Fechamento Emergencial)
CREATE TABLE IF NOT EXISTS public.store_operating_status (
  store_id UUID PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  is_paused BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT NULL,
  pause_until TIMESTAMPTZ NULL,
  manual_override_closed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_store_operating_status_tenant
  ON public.store_operating_status (tenant_id);

-- Habilitar RLS
ALTER TABLE public.store_operating_status ENABLE ROW LEVEL SECURITY;

-- 3. Storage Bucket para Identidade Visual e Branding Corporativo
-- INSERT INTO storage.buckets (id, name, public)
-- VALUES ('merchant-branding', 'merchant-branding', true)
-- ON CONFLICT (id) DO NOTHING;
