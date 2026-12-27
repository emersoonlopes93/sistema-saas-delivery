-- Migration 20261227120000: MVP-27A Gestão de Funcionários
-- 100% aditiva. Não altera planos nem tenants ativos.
-- RLS habilitado e privilégios revogados de PUBLIC, anon e authenticated em todas as tabelas e RPCs.
-- Integração transacional com finance_payables sem dupla contagem no Fluxo de Caixa nem no DRE.

BEGIN;

-- ============================================================================
-- 1. Categoria padrão de adiantamentos (non_operating: sai do caixa, não duplica DRE)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.ensure_default_finance_categories(
  p_tenant_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.finance_categories (tenant_id, code, name, kind, dre_group, active, is_system)
  VALUES
    (p_tenant_id, 'rent', 'Aluguel', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'energy', 'Energia', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'water', 'Água', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'internet', 'Internet', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'salaries', 'Salários', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'employee_advances', 'Adiantamentos a Funcionários', 'expense', 'non_operating', true, true),
    (p_tenant_id, 'services', 'Serviços', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'marketing', 'Marketing', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'fees', 'Taxas', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'maintenance', 'Manutenção', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'inventory_purchase', 'Compra de Insumos / Estoque', 'expense', 'inventory_purchase', true, true),
    (p_tenant_id, 'other_expenses', 'Outras despesas', 'expense', 'operating_expense', true, true),
    (p_tenant_id, 'other_revenue', 'Outras receitas', 'revenue', 'other_revenue', true, true)
  ON CONFLICT (tenant_id, code) WHERE code IS NOT NULL DO NOTHING;
END;
$$;

-- ============================================================================
-- 2. Tabelas principais
-- ============================================================================

-- 2.1 Cadastro administrativo independente de login/auth
CREATE TABLE IF NOT EXISTS public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2 AND char_length(trim(full_name)) <= 140),
  role_title text NOT NULL CHECK (char_length(trim(role_title)) >= 2 AND char_length(trim(role_title)) <= 100),
  employment_type text NOT NULL DEFAULT 'monthly' CHECK (
    employment_type IN ('monthly', 'daily', 'hourly', 'commission', 'mixed')
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'on_leave')),
  phone text NULL CHECK (phone IS NULL OR char_length(phone) <= 30),
  email text NULL CHECK (email IS NULL OR char_length(email) <= 160),
  cpf_last4 text NULL CHECK (cpf_last4 IS NULL OR cpf_last4 ~ '^\d{4}$'),
  hired_at date NOT NULL,
  terminated_at date NULL,
  linked_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (terminated_at IS NULL OR terminated_at >= hired_at),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS employees_tenant_status_idx
  ON public.employees (tenant_id, status, full_name);

CREATE INDEX IF NOT EXISTS employees_linked_user_idx
  ON public.employees (tenant_id, linked_user_id)
  WHERE linked_user_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trigger_employees_updated_at
  BEFORE UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2.2 Vínculo funcionário <-> lojas (multi-loja)
CREATE TABLE IF NOT EXISTS public.employee_stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  store_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES public.employees(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, employee_id, store_id)
);

CREATE INDEX IF NOT EXISTS employee_stores_store_active_idx
  ON public.employee_stores (tenant_id, store_id, active);

-- 2.3 Regras remuneratórias versionadas por vigência
CREATE TABLE IF NOT EXISTS public.employee_compensation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  store_id uuid NULL,
  rule_type text NOT NULL CHECK (
    rule_type IN ('monthly_salary', 'daily_rate', 'hourly_rate', 'commission_pct', 'fixed_bonus')
  ),
  amount_cents integer NOT NULL DEFAULT 0 CHECK (amount_cents >= 0 AND amount_cents <= 1000000000),
  rate_bps integer NOT NULL DEFAULT 0 CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  valid_from date NOT NULL,
  valid_to date NULL,
  active boolean NOT NULL DEFAULT true,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES public.employees(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE SET NULL,
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK (
    (rule_type = 'commission_pct' AND rate_bps > 0)
    OR (rule_type <> 'commission_pct' AND amount_cents > 0)
  ),
  UNIQUE (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS employee_comp_rules_emp_valid_idx
  ON public.employee_compensation_rules (tenant_id, employee_id, active, valid_from DESC);

-- 2.4 Fechamentos / Acertos (definido antes de entries/advances para FK direta)
CREATE TABLE IF NOT EXISTS public.employee_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  period_type text NOT NULL CHECK (period_type IN ('daily', 'weekly', 'biweekly', 'monthly')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  competence_date date NOT NULL,
  due_date date NOT NULL,
  gross_earnings_cents integer NOT NULL CHECK (gross_earnings_cents >= 0 AND gross_earnings_cents <= 1000000000),
  deductions_cents integer NOT NULL DEFAULT 0 CHECK (deductions_cents >= 0 AND deductions_cents <= 1000000000),
  applied_advances_cents integer NOT NULL DEFAULT 0 CHECK (applied_advances_cents >= 0 AND applied_advances_cents <= 1000000000),
  net_payable_cents integer NOT NULL CHECK (net_payable_cents >= 0 AND net_payable_cents <= 1000000000),
  paid_amount_cents integer NOT NULL DEFAULT 0 CHECK (paid_amount_cents >= 0 AND paid_amount_cents <= net_payable_cents),
  status text NOT NULL DEFAULT 'approved' CHECK (
    status IN ('draft', 'approved', 'partially_paid', 'paid', 'canceled')
  ),
  payable_id uuid NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  approved_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz NULL,
  canceled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES public.employees(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS employee_settlements_idempotency_uidx
  ON public.employee_settlements (tenant_id, store_id, idempotency_key);

CREATE INDEX IF NOT EXISTS employee_settlements_store_status_idx
  ON public.employee_settlements (tenant_id, store_id, status, due_date);

CREATE INDEX IF NOT EXISTS employee_settlements_emp_comp_idx
  ON public.employee_settlements (tenant_id, employee_id, competence_date DESC);

CREATE OR REPLACE TRIGGER trigger_employee_settlements_updated_at
  BEFORE UPDATE ON public.employee_settlements
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2.5 Lançamentos individuais (diárias, salários, comissões, bônus, reembolsos, benefícios, ajustes, descontos)
CREATE TABLE IF NOT EXISTS public.employee_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (
    entry_type IN ('daily_work', 'hourly_work', 'monthly_salary', 'commission', 'bonus', 'reimbursement', 'benefit', 'adjustment', 'deduction')
  ),
  direction text NOT NULL DEFAULT 'credit' CHECK (direction IN ('credit', 'debit')),
  competence_date date NOT NULL,
  reference_start date NULL,
  reference_end date NULL,
  quantity numeric(10,3) NOT NULL DEFAULT 1 CHECK (quantity > 0 AND quantity <= 1000),
  unit_amount_cents integer NOT NULL CHECK (unit_amount_cents > 0 AND unit_amount_cents <= 1000000000),
  total_amount_cents integer NOT NULL CHECK (total_amount_cents > 0 AND total_amount_cents <= 1000000000),
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('draft', 'approved', 'settled', 'canceled')),
  settlement_id uuid NULL,
  reversal_of_entry_id uuid NULL,
  description text NOT NULL CHECK (char_length(trim(description)) >= 2 AND char_length(trim(description)) <= 300),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reference_start IS NULL OR reference_end IS NULL OR reference_end >= reference_start),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES public.employees(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, settlement_id) REFERENCES public.employee_settlements(tenant_id, store_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, reversal_of_entry_id) REFERENCES public.employee_entries(tenant_id, id) ON DELETE SET NULL,
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS employee_entries_idempotency_uidx
  ON public.employee_entries (tenant_id, store_id, idempotency_key);

-- Previne diária duplicada ativa para o mesmo funcionário, loja e data de competência
CREATE UNIQUE INDEX IF NOT EXISTS employee_entries_unique_daily_uidx
  ON public.employee_entries (tenant_id, store_id, employee_id, competence_date)
  WHERE entry_type = 'daily_work' AND direction = 'credit' AND status <> 'canceled';

-- Previne salário mensal duplicado ativo para o mesmo funcionário, loja e mês de competência
CREATE UNIQUE INDEX IF NOT EXISTS employee_entries_unique_monthly_uidx
  ON public.employee_entries (
    tenant_id,
    store_id,
    employee_id,
    (EXTRACT(YEAR FROM competence_date)::int),
    (EXTRACT(MONTH FROM competence_date)::int)
  )
  WHERE entry_type = 'monthly_salary' AND direction = 'credit' AND status <> 'canceled';

CREATE INDEX IF NOT EXISTS employee_entries_emp_status_idx
  ON public.employee_entries (tenant_id, store_id, employee_id, status, competence_date DESC);

CREATE OR REPLACE TRIGGER trigger_employee_entries_updated_at
  BEFORE UPDATE ON public.employee_entries
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2.6 Vales / Adiantamentos tipificados
CREATE TABLE IF NOT EXISTS public.employee_advances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  advance_type text NOT NULL DEFAULT 'advance' CHECK (
    advance_type IN ('advance', 'benefit_advance', 'reimbursement_advance')
  ),
  deductible boolean NOT NULL DEFAULT true,
  amount_cents integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 1000000000),
  applied_amount_cents integer NOT NULL DEFAULT 0 CHECK (applied_amount_cents >= 0 AND applied_amount_cents <= amount_cents),
  competence_date date NOT NULL,
  due_date date NOT NULL,
  payment_method text NULL CHECK (payment_method IS NULL OR payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'other')),
  status text NOT NULL DEFAULT 'pending_payment' CHECK (
    status IN ('pending_payment', 'paid', 'partially_applied', 'applied', 'canceled')
  ),
  payable_id uuid NULL,
  description text NOT NULL CHECK (char_length(trim(description)) >= 2 AND char_length(trim(description)) <= 300),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  authorized_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 500),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES public.employees(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS employee_advances_idempotency_uidx
  ON public.employee_advances (tenant_id, store_id, idempotency_key);

CREATE INDEX IF NOT EXISTS employee_advances_emp_status_idx
  ON public.employee_advances (tenant_id, store_id, employee_id, status);

CREATE OR REPLACE TRIGGER trigger_employee_advances_updated_at
  BEFORE UPDATE ON public.employee_advances
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 2.7 Vínculo auditável acerto <-> vale abatido (impede reaproveitamento)
CREATE TABLE IF NOT EXISTS public.employee_settlement_advances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  settlement_id uuid NOT NULL,
  advance_id uuid NOT NULL,
  applied_amount_cents integer NOT NULL CHECK (applied_amount_cents > 0 AND applied_amount_cents <= 1000000000),
  authorized_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, settlement_id) REFERENCES public.employee_settlements(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, advance_id) REFERENCES public.employee_advances(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, settlement_id, advance_id)
);

-- 2.8 Auditoria imutável de funcionários
CREATE TABLE IF NOT EXISTS public.employee_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NULL,
  entity_type text NOT NULL CHECK (
    entity_type IN ('employee', 'compensation_rule', 'entry', 'advance', 'settlement', 'settlement_payment')
  ),
  entity_id uuid NOT NULL,
  action text NOT NULL,
  actor_user_id uuid NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS employee_audit_logs_entity_idx
  ON public.employee_audit_logs (tenant_id, entity_type, entity_id, created_at DESC);

-- ============================================================================
-- 3. Extensão aditiva em finance_payables (mesmo padrão MVP-18D)
-- ============================================================================
ALTER TABLE public.finance_payables
  ADD COLUMN IF NOT EXISTS employee_settlement_id uuid NULL,
  ADD COLUMN IF NOT EXISTS employee_advance_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.finance_payables'::regclass
      AND conname = 'finance_payables_employee_settlement_fk'
  ) THEN
    ALTER TABLE public.finance_payables
      ADD CONSTRAINT finance_payables_employee_settlement_fk
      FOREIGN KEY (tenant_id, store_id, employee_settlement_id)
      REFERENCES public.employee_settlements(tenant_id, store_id, id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.finance_payables'::regclass
      AND conname = 'finance_payables_employee_advance_fk'
  ) THEN
    ALTER TABLE public.finance_payables
      ADD CONSTRAINT finance_payables_employee_advance_fk
      FOREIGN KEY (tenant_id, store_id, employee_advance_id)
      REFERENCES public.employee_advances(tenant_id, store_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS finance_payables_employee_settlement_uidx
  ON public.finance_payables (tenant_id, store_id, employee_settlement_id)
  WHERE employee_settlement_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS finance_payables_employee_advance_uidx
  ON public.finance_payables (tenant_id, store_id, employee_advance_id)
  WHERE employee_advance_id IS NOT NULL;

-- Impede alteração indevida de títulos vinculados a funcionário fora das RPCs controladas
CREATE OR REPLACE FUNCTION public.finance_payables_employee_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('app.employee_internal', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.employee_settlement_id IS NOT NULL THEN
    IF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.category_id IS DISTINCT FROM OLD.category_id
       OR NEW.store_id IS DISTINCT FROM OLD.store_id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.employee_settlement_id IS DISTINCT FROM OLD.employee_settlement_id
       OR NEW.competence_date IS DISTINCT FROM OLD.competence_date
       OR NEW.status = 'canceled' THEN
      RAISE EXCEPTION 'payable_linked_to_employee_settlement_immutable' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.employee_settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'payable_employee_settlement_link_internal_only' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.employee_advance_id IS NOT NULL THEN
    IF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.category_id IS DISTINCT FROM OLD.category_id
       OR NEW.store_id IS DISTINCT FROM OLD.store_id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.employee_advance_id IS DISTINCT FROM OLD.employee_advance_id
       OR NEW.competence_date IS DISTINCT FROM OLD.competence_date
       OR NEW.status = 'canceled' THEN
      RAISE EXCEPTION 'payable_linked_to_employee_advance_immutable' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.employee_advance_id IS NOT NULL THEN
    RAISE EXCEPTION 'payable_employee_advance_link_internal_only' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS finance_payables_employee_guard_trg ON public.finance_payables;
CREATE TRIGGER finance_payables_employee_guard_trg
  BEFORE UPDATE ON public.finance_payables
  FOR EACH ROW EXECUTE FUNCTION public.finance_payables_employee_guard();

-- Sincroniza baixa feita diretamente em Contas a Pagar com employee_settlements / employee_advances
CREATE OR REPLACE FUNCTION public.sync_employee_payable_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prev_internal text := pg_catalog.current_setting('app.employee_internal', true);
BEGIN
  IF NEW.employee_settlement_id IS NOT NULL
     AND (NEW.paid_amount_cents IS DISTINCT FROM OLD.paid_amount_cents OR NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);
    UPDATE public.employee_settlements
    SET paid_amount_cents = LEAST(net_payable_cents, NEW.paid_amount_cents),
        status = CASE
          WHEN NEW.status = 'paid' THEN 'paid'
          WHEN NEW.paid_amount_cents > 0 THEN 'partially_paid'
          ELSE status
        END
    WHERE tenant_id = NEW.tenant_id
      AND store_id = NEW.store_id
      AND id = NEW.employee_settlement_id
      AND status <> 'canceled';
    PERFORM pg_catalog.set_config('app.employee_internal', COALESCE(v_prev_internal, ''), true);
  END IF;

  IF NEW.employee_advance_id IS NOT NULL
     AND NEW.status = 'paid'
     AND OLD.status <> 'paid' THEN
    PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);
    UPDATE public.employee_advances
    SET status = CASE
      WHEN applied_amount_cents >= amount_cents THEN 'applied'
      WHEN applied_amount_cents > 0 THEN 'partially_applied'
      ELSE 'paid'
    END
    WHERE tenant_id = NEW.tenant_id
      AND store_id = NEW.store_id
      AND id = NEW.employee_advance_id
      AND status = 'pending_payment';
    PERFORM pg_catalog.set_config('app.employee_internal', COALESCE(v_prev_internal, ''), true);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_employee_payable_status_trg ON public.finance_payables;
CREATE TRIGGER sync_employee_payable_status_trg
  AFTER UPDATE ON public.finance_payables
  FOR EACH ROW EXECUTE FUNCTION public.sync_employee_payable_status();

-- ============================================================================
-- 4. RLS e Grants restritivos (sem exposição a anon/authenticated/PUBLIC)
-- ============================================================================
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_compensation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_settlement_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.employees,
  public.employee_stores,
  public.employee_compensation_rules,
  public.employee_settlements,
  public.employee_entries,
  public.employee_advances,
  public.employee_settlement_advances,
  public.employee_audit_logs
FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. RPCs transacionais atômicas
-- ============================================================================

-- 5.1 Cadastro e atualização atômicos de funcionários
CREATE OR REPLACE FUNCTION public.create_employee_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_full_name text,
  p_role_title text,
  p_employment_type text,
  p_phone text,
  p_email text,
  p_cpf_last4 text,
  p_hired_at date,
  p_linked_user_id uuid,
  p_store_ids uuid[],
  p_primary_store_id uuid,
  p_notes text,
  p_initial_rule jsonb,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_store_ids uuid[];
  v_valid_store_count integer;
  v_primary_store_id uuid;
  v_employee public.employees%ROWTYPE;
  v_rule_row public.employee_compensation_rules%ROWTYPE;
  v_rule_json jsonb := NULL;
BEGIN
  SELECT array_agg(DISTINCT x) INTO v_store_ids FROM unnest(COALESCE(p_store_ids, ARRAY[]::uuid[])) AS x;
  IF v_store_ids IS NULL OR array_length(v_store_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'employee_stores_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*) INTO v_valid_store_count
  FROM public.stores
  WHERE tenant_id = p_tenant_id AND id = ANY(v_store_ids);

  IF v_valid_store_count <> array_length(v_store_ids, 1) THEN
    RAISE EXCEPTION 'invalid_employee_stores' USING ERRCODE = 'P0001';
  END IF;

  IF p_linked_user_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.tenant_memberships
      WHERE tenant_id = p_tenant_id AND user_id = p_linked_user_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'linked_user_not_tenant_member' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_primary_store_id := CASE
    WHEN p_primary_store_id IS NOT NULL AND p_primary_store_id = ANY(v_store_ids) THEN p_primary_store_id
    ELSE v_store_ids[1]
  END;

  INSERT INTO public.employees (
    tenant_id, full_name, role_title, employment_type, status,
    phone, email, cpf_last4, hired_at, linked_user_id, notes, created_by_user_id
  ) VALUES (
    p_tenant_id, trim(p_full_name), trim(p_role_title), p_employment_type, 'active',
    NULLIF(trim(p_phone), ''), NULLIF(trim(p_email), ''), NULLIF(trim(p_cpf_last4), ''),
    p_hired_at, p_linked_user_id, NULLIF(trim(p_notes), ''), p_actor_id
  ) RETURNING * INTO v_employee;

  INSERT INTO public.employee_stores (tenant_id, employee_id, store_id, is_primary, active)
  SELECT p_tenant_id, v_employee.id, sid, (sid = v_primary_store_id), true
  FROM unnest(v_store_ids) AS sid;

  IF p_initial_rule IS NOT NULL THEN
    INSERT INTO public.employee_compensation_rules (
      tenant_id, employee_id, store_id, rule_type, amount_cents, rate_bps,
      valid_from, active, notes, created_by_user_id
    ) VALUES (
      p_tenant_id, v_employee.id, NULL,
      p_initial_rule->>'ruleType',
      COALESCE((p_initial_rule->>'amountCents')::integer, 0),
      COALESCE((p_initial_rule->>'rateBps')::integer, 0),
      (p_initial_rule->>'validFrom')::date,
      true,
      NULLIF(trim(p_initial_rule->>'notes'), ''),
      p_actor_id
    ) RETURNING * INTO v_rule_row;
    v_rule_json := to_jsonb(v_rule_row);
  END IF;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'employee', v_employee.id, 'create', p_actor_id,
    jsonb_build_object(
      'full_name', v_employee.full_name,
      'role_title', v_employee.role_title,
      'employment_type', v_employee.employment_type,
      'store_ids', v_store_ids,
      'linked_user_id', p_linked_user_id
    )
  );

  RETURN jsonb_build_object(
    'employee', to_jsonb(v_employee),
    'store_ids', v_store_ids,
    'primary_store_id', v_primary_store_id,
    'initial_rule', v_rule_json
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_employee_atomic(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_patch jsonb,
  p_store_ids uuid[],
  p_primary_store_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
  v_store_ids uuid[];
  v_valid_store_count integer;
  v_primary_store_id uuid;
  v_linked_user_id uuid;
BEGIN
  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  -- Valida usuário vinculado antes de qualquer mutação
  IF p_patch ? 'linkedUserId' THEN
    v_linked_user_id := NULLIF(p_patch->>'linkedUserId', '')::uuid;
    IF v_linked_user_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.tenant_memberships
      WHERE tenant_id = p_tenant_id AND user_id = v_linked_user_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'linked_user_not_tenant_member' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Valida lojas antes de qualquer mutação
  IF p_store_ids IS NOT NULL THEN
    SELECT array_agg(DISTINCT x) INTO v_store_ids FROM unnest(p_store_ids) AS x;
    IF v_store_ids IS NULL OR array_length(v_store_ids, 1) IS NULL THEN
      RAISE EXCEPTION 'employee_stores_required' USING ERRCODE = 'P0001';
    END IF;
    SELECT COUNT(*) INTO v_valid_store_count
    FROM public.stores
    WHERE tenant_id = p_tenant_id AND id = ANY(v_store_ids);
    IF v_valid_store_count <> array_length(v_store_ids, 1) THEN
      RAISE EXCEPTION 'invalid_employee_stores' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.employees
  SET
    full_name = CASE WHEN p_patch ? 'fullName' THEN trim(p_patch->>'fullName') ELSE full_name END,
    role_title = CASE WHEN p_patch ? 'roleTitle' THEN trim(p_patch->>'roleTitle') ELSE role_title END,
    employment_type = CASE WHEN p_patch ? 'employmentType' THEN p_patch->>'employmentType' ELSE employment_type END,
    status = CASE WHEN p_patch ? 'status' THEN p_patch->>'status' ELSE status END,
    phone = CASE WHEN p_patch ? 'phone' THEN NULLIF(trim(p_patch->>'phone'), '') ELSE phone END,
    email = CASE WHEN p_patch ? 'email' THEN NULLIF(trim(p_patch->>'email'), '') ELSE email END,
    cpf_last4 = CASE WHEN p_patch ? 'cpfLast4' THEN NULLIF(trim(p_patch->>'cpfLast4'), '') ELSE cpf_last4 END,
    hired_at = CASE WHEN p_patch ? 'hiredAt' THEN (p_patch->>'hiredAt')::date ELSE hired_at END,
    terminated_at = CASE WHEN p_patch ? 'terminatedAt' THEN NULLIF(p_patch->>'terminatedAt', '')::date ELSE terminated_at END,
    linked_user_id = CASE WHEN p_patch ? 'linkedUserId' THEN NULLIF(p_patch->>'linkedUserId', '')::uuid ELSE linked_user_id END,
    notes = CASE WHEN p_patch ? 'notes' THEN NULLIF(trim(p_patch->>'notes'), '') ELSE notes END
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  RETURNING * INTO v_employee;

  IF p_store_ids IS NOT NULL THEN
    v_primary_store_id := CASE
      WHEN p_primary_store_id IS NOT NULL AND p_primary_store_id = ANY(v_store_ids) THEN p_primary_store_id
      ELSE v_store_ids[1]
    END;

    UPDATE public.employee_stores
    SET active = false, is_primary = false
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id;

    INSERT INTO public.employee_stores (tenant_id, employee_id, store_id, is_primary, active)
    SELECT p_tenant_id, p_employee_id, sid, (sid = v_primary_store_id), true
    FROM unnest(v_store_ids) AS sid
    ON CONFLICT (tenant_id, employee_id, store_id)
    DO UPDATE SET active = true, is_primary = EXCLUDED.is_primary;
  END IF;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'employee', p_employee_id, 'update', p_actor_id,
    jsonb_build_object('patch', p_patch, 'store_ids', v_store_ids)
  );

  RETURN jsonb_build_object('ok', true, 'id', p_employee_id, 'status', v_employee.status);
END;
$$;

-- 5.2 Cancelar lançamento individual atomicamente (evita corrida cancelamento x acerto)
CREATE OR REPLACE FUNCTION public.cancel_employee_entry(
  p_tenant_id uuid,
  p_store_id uuid,
  p_entry_id uuid,
  p_reason text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_entry public.employee_entries%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
BEGIN
  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'cancel_reason_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_entry
  FROM public.employee_entries
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_entry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'entry_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_entry.status = 'settled' OR v_entry.settlement_id IS NOT NULL THEN
    RAISE EXCEPTION 'cannot_cancel_settled_entry' USING ERRCODE = 'P0001';
  END IF;

  IF v_entry.status = 'canceled' THEN
    RETURN jsonb_build_object('ok', true, 'id', p_entry_id, 'status', 'canceled', 'replayed', true);
  END IF;

  UPDATE public.employee_entries
  SET status = 'canceled',
      canceled_by_user_id = p_actor_id,
      canceled_at = now(),
      cancel_reason = v_clean_reason
  WHERE id = p_entry_id;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'entry', p_entry_id, 'cancel', p_actor_id,
    jsonb_build_object('reason', v_clean_reason)
  );

  RETURN jsonb_build_object('ok', true, 'id', p_entry_id, 'status', 'canceled', 'replayed', false);
END;
$$;

-- 5.3 Criar vale + obrigação em finance_payables (categoria non_operating)
CREATE OR REPLACE FUNCTION public.create_employee_advance_payable(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_advance_type text,
  p_amount_cents integer,
  p_competence_date date,
  p_due_date date,
  p_payment_method text,
  p_description text,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_deductible boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.employee_advances%ROWTYPE;
  v_employee public.employees%ROWTYPE;
  v_cat_id uuid;
  v_advance_id uuid;
  v_payable_id uuid;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'invalid_advance_amount' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.employee_advances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'advance_id', v_existing.id,
      'payable_id', v_existing.payable_id,
      'status', v_existing.status
    );
  END IF;

  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id AND active = true
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  PERFORM public.ensure_default_finance_categories(p_tenant_id);

  SELECT id INTO v_cat_id
  FROM public.finance_categories
  WHERE tenant_id = p_tenant_id
    AND code = CASE WHEN COALESCE(p_deductible, true) THEN 'employee_advances' ELSE 'salaries' END
  LIMIT 1;

  IF v_cat_id IS NULL THEN
    RAISE EXCEPTION 'finance_category_missing' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.employee_advances (
    tenant_id, store_id, employee_id, advance_type, deductible, amount_cents,
    competence_date, due_date, payment_method, status, description, notes,
    authorized_by_user_id, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_employee_id, p_advance_type, COALESCE(p_deductible, true), p_amount_cents,
    p_competence_date, p_due_date, p_payment_method, 'pending_payment', trim(p_description), NULLIF(trim(p_notes), ''),
    p_actor_id, p_idempotency_key, p_request_hash
  ) RETURNING id INTO v_advance_id;

  PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);

  INSERT INTO public.finance_payables (
    tenant_id, store_id, category_id, supplier_name, description,
    amount_cents, competence_date, due_date, payment_method, status,
    document_ref, notes, created_by_user_id, employee_advance_id
  ) VALUES (
    p_tenant_id, p_store_id, v_cat_id, v_employee.full_name,
    'Adiantamento: ' || trim(p_description),
    p_amount_cents, p_competence_date, p_due_date, p_payment_method, 'open',
    'EMP-ADV-' || left(v_advance_id::text, 8),
    NULLIF(trim(p_notes), ''), p_actor_id, v_advance_id
  ) RETURNING id INTO v_payable_id;

  UPDATE public.employee_advances
  SET payable_id = v_payable_id
  WHERE id = v_advance_id;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'advance', v_advance_id, 'create', p_actor_id,
    jsonb_build_object(
      'employee_id', p_employee_id,
      'advance_type', p_advance_type,
      'amount_cents', p_amount_cents,
      'payable_id', v_payable_id
    )
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'advance_id', v_advance_id,
    'payable_id', v_payable_id,
    'status', 'pending_payment'
  );
END;
$$;

-- 5.4 Cancelar vale pendente ainda não pago (ordem de locks: payable -> advance)
CREATE OR REPLACE FUNCTION public.cancel_employee_advance(
  p_tenant_id uuid,
  p_store_id uuid,
  p_advance_id uuid,
  p_reason text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payable_id uuid;
  v_adv public.employee_advances%ROWTYPE;
  v_payable public.finance_payables%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
BEGIN
  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'cancel_reason_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT payable_id INTO v_payable_id
  FROM public.employee_advances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_advance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'advance_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Lock consistente: finance_payables antes de employee_advances
  IF v_payable_id IS NOT NULL THEN
    SELECT * INTO v_payable
    FROM public.finance_payables
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_payable_id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_adv
  FROM public.employee_advances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_advance_id
  FOR UPDATE;

  IF v_adv.status = 'canceled' THEN
    RETURN jsonb_build_object('ok', true, 'advance_id', p_advance_id, 'status', 'canceled', 'replayed', true);
  END IF;

  IF v_adv.applied_amount_cents > 0 THEN
    RAISE EXCEPTION 'cannot_cancel_applied_advance' USING ERRCODE = 'P0001';
  END IF;

  IF v_payable_id IS NOT NULL AND v_payable.paid_amount_cents > 0 THEN
    RAISE EXCEPTION 'cannot_cancel_paid_advance' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);

  IF v_payable_id IS NOT NULL THEN
    UPDATE public.finance_payables
    SET status = 'canceled',
        canceled_by_user_id = p_actor_id,
        canceled_at = now(),
        cancel_reason = v_clean_reason
    WHERE id = v_payable_id;
  END IF;

  UPDATE public.employee_advances
  SET status = 'canceled',
      canceled_by_user_id = p_actor_id,
      canceled_at = now(),
      cancel_reason = v_clean_reason
  WHERE id = p_advance_id;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'advance', p_advance_id, 'cancel', p_actor_id,
    jsonb_build_object('reason', v_clean_reason, 'payable_id', v_payable_id)
  );

  RETURN jsonb_build_object('ok', true, 'advance_id', p_advance_id, 'status', 'canceled', 'replayed', false);
END;
$$;

-- 5.5 Aprovar fechamento/acerto atomicamente (bloqueia itens e vales, sem dupla contagem)
CREATE OR REPLACE FUNCTION public.approve_employee_settlement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_employee_id uuid,
  p_period_type text,
  p_period_start date,
  p_period_end date,
  p_competence_date date,
  p_due_date date,
  p_entry_ids uuid[],
  p_advance_offsets jsonb,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.employee_settlements%ROWTYPE;
  v_employee public.employees%ROWTYPE;
  v_entry_count integer;
  v_expected_count integer;
  v_gross_cents integer := 0;
  v_deductions_cents integer := 0;
  v_applied_advances_cents integer := 0;
  v_net_payable_cents integer := 0;
  v_settlement_id uuid;
  v_payable_id uuid := NULL;
  v_cat_id uuid;
  v_status text;
  v_offset record;
  v_adv public.employee_advances%ROWTYPE;
  v_offset_amount integer;
  v_available integer;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_entry_ids IS NULL OR array_length(p_entry_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'settlement_entries_required' USING ERRCODE = 'P0001';
  END IF;

  -- Idempotência pré-lock
  SELECT * INTO v_existing
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'payable_id', v_existing.payable_id,
      'gross_earnings_cents', v_existing.gross_earnings_cents,
      'deductions_cents', v_existing.deductions_cents,
      'applied_advances_cents', v_existing.applied_advances_cents,
      'net_payable_cents', v_existing.net_payable_cents,
      'status', v_existing.status
    );
  END IF;

  -- Lock no funcionário para serializar fechamentos concorrentes da mesma pessoa
  SELECT * INTO v_employee
  FROM public.employees
  WHERE tenant_id = p_tenant_id AND id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'employee_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Verifica se o funcionário já teve vínculo com a loja (permite fechar histórico após inativação)
  IF NOT EXISTS (
    SELECT 1 FROM public.employee_stores
    WHERE tenant_id = p_tenant_id AND employee_id = p_employee_id AND store_id = p_store_id
  ) THEN
    RAISE EXCEPTION 'employee_not_in_store' USING ERRCODE = 'P0001';
  END IF;

  -- Revalida idempotência após lock
  SELECT * INTO v_existing
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'settlement_id', v_existing.id,
      'payable_id', v_existing.payable_id,
      'gross_earnings_cents', v_existing.gross_earnings_cents,
      'deductions_cents', v_existing.deductions_cents,
      'applied_advances_cents', v_existing.applied_advances_cents,
      'net_payable_cents', v_existing.net_payable_cents,
      'status', v_existing.status
    );
  END IF;

  -- Impede sobreposição de período para o mesmo funcionário, loja e periodicidade
  IF EXISTS (
    SELECT 1 FROM public.employee_settlements
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND employee_id = p_employee_id
      AND period_type = p_period_type
      AND status <> 'canceled'
      AND daterange(period_start, period_end, '[]') && daterange(p_period_start, p_period_end, '[]')
  ) THEN
    RAISE EXCEPTION 'settlement_period_overlaps_existing' USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(DISTINCT x) INTO v_expected_count FROM unnest(p_entry_ids) AS x;

  -- Trava os lançamentos selecionados
  PERFORM 1
  FROM public.employee_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND employee_id = p_employee_id
    AND id = ANY(p_entry_ids)
  FOR UPDATE;

  SELECT
    COUNT(*),
    COALESCE(SUM(CASE WHEN direction = 'credit' THEN total_amount_cents ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN direction = 'debit' THEN total_amount_cents ELSE 0 END), 0)
  INTO v_entry_count, v_gross_cents, v_deductions_cents
  FROM public.employee_entries
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND employee_id = p_employee_id
    AND id = ANY(p_entry_ids)
    AND status = 'approved'
    AND settlement_id IS NULL;

  IF v_entry_count <> v_expected_count THEN
    RAISE EXCEPTION 'settlement_entry_unavailable_or_already_settled' USING ERRCODE = 'P0001';
  END IF;

  -- Valida que todos os lançamentos selecionados pertencem ao período do fechamento
  IF EXISTS (
    SELECT 1 FROM public.employee_entries
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND employee_id = p_employee_id
      AND id = ANY(p_entry_ids)
      AND (competence_date < p_period_start OR competence_date > p_period_end)
  ) THEN
    RAISE EXCEPTION 'settlement_entry_outside_period' USING ERRCODE = 'P0001';
  END IF;

  -- Valida e soma os abatimentos de vales sob lock
  IF p_advance_offsets IS NOT NULL AND jsonb_array_length(p_advance_offsets) > 0 THEN
    FOR v_offset IN
      SELECT
        (elem->>'advanceId')::uuid AS advance_id,
        SUM((elem->>'amountCents')::integer)::integer AS amount_cents
      FROM jsonb_array_elements(p_advance_offsets) AS elem
      GROUP BY (elem->>'advanceId')::uuid
    LOOP
      v_offset_amount := v_offset.amount_cents;
      IF v_offset_amount IS NULL OR v_offset_amount <= 0 THEN
        RAISE EXCEPTION 'invalid_advance_offset' USING ERRCODE = 'P0001';
      END IF;

      SELECT * INTO v_adv
      FROM public.employee_advances
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND employee_id = p_employee_id
        AND id = v_offset.advance_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'advance_not_found' USING ERRCODE = 'P0001';
      END IF;

      IF v_adv.status NOT IN ('paid', 'partially_applied') THEN
        RAISE EXCEPTION 'advance_not_eligible_for_offset' USING ERRCODE = 'P0001';
      END IF;

      IF NOT v_adv.deductible THEN
        RAISE EXCEPTION 'advance_not_deductible' USING ERRCODE = 'P0001';
      END IF;

      v_available := v_adv.amount_cents - v_adv.applied_amount_cents;
      IF v_offset_amount > v_available THEN
        RAISE EXCEPTION 'advance_offset_exceeds_available_balance' USING ERRCODE = 'P0001';
      END IF;

      v_applied_advances_cents := v_applied_advances_cents + v_offset_amount;
    END LOOP;
  END IF;

  v_net_payable_cents := v_gross_cents - v_deductions_cents - v_applied_advances_cents;
  IF v_net_payable_cents < 0 THEN
    RAISE EXCEPTION 'settlement_net_amount_negative' USING ERRCODE = 'P0001';
  END IF;

  v_status := CASE WHEN v_net_payable_cents = 0 THEN 'paid' ELSE 'approved' END;

  INSERT INTO public.employee_settlements (
    tenant_id, store_id, employee_id, period_type, period_start, period_end,
    competence_date, due_date, gross_earnings_cents, deductions_cents,
    applied_advances_cents, net_payable_cents, paid_amount_cents, status,
    notes, approved_by_user_id, approved_at, idempotency_key, request_hash
  ) VALUES (
    p_tenant_id, p_store_id, p_employee_id, p_period_type, p_period_start, p_period_end,
    p_competence_date, p_due_date, v_gross_cents, v_deductions_cents,
    v_applied_advances_cents, v_net_payable_cents, 0, v_status,
    NULLIF(trim(p_notes), ''), p_actor_id, now(), p_idempotency_key, p_request_hash
  ) RETURNING id INTO v_settlement_id;

  -- Congela lançamentos
  UPDATE public.employee_entries
  SET status = 'settled', settlement_id = v_settlement_id
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND employee_id = p_employee_id
    AND id = ANY(p_entry_ids);

  -- Aplica abatimento dos vales com trilha auditável
  IF p_advance_offsets IS NOT NULL AND jsonb_array_length(p_advance_offsets) > 0 THEN
    FOR v_offset IN
      SELECT
        (elem->>'advanceId')::uuid AS advance_id,
        SUM((elem->>'amountCents')::integer)::integer AS amount_cents
      FROM jsonb_array_elements(p_advance_offsets) AS elem
      GROUP BY (elem->>'advanceId')::uuid
    LOOP
      INSERT INTO public.employee_settlement_advances (
        tenant_id, store_id, settlement_id, advance_id, applied_amount_cents, authorized_by_user_id
      ) VALUES (
        p_tenant_id, p_store_id, v_settlement_id, v_offset.advance_id, v_offset.amount_cents, p_actor_id
      );

      UPDATE public.employee_advances
      SET applied_amount_cents = applied_amount_cents + v_offset.amount_cents,
          status = CASE
            WHEN (applied_amount_cents + v_offset.amount_cents) >= amount_cents THEN 'applied'
            ELSE 'partially_applied'
          END
      WHERE id = v_offset.advance_id;
    END LOOP;
  END IF;

  -- Cria título em Contas a Pagar apenas para o saldo líquido a desembolsar (> 0)
  IF v_net_payable_cents > 0 THEN
    PERFORM public.ensure_default_finance_categories(p_tenant_id);

    SELECT id INTO v_cat_id
    FROM public.finance_categories
    WHERE tenant_id = p_tenant_id AND code = 'salaries'
    LIMIT 1;

    IF v_cat_id IS NULL THEN
      RAISE EXCEPTION 'finance_category_missing' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);

    INSERT INTO public.finance_payables (
      tenant_id, store_id, category_id, supplier_name, description,
      amount_cents, competence_date, due_date, status,
      document_ref, notes, created_by_user_id, employee_settlement_id
    ) VALUES (
      p_tenant_id, p_store_id, v_cat_id, v_employee.full_name,
      'Acerto (' || p_period_type || ') ' || p_period_start::text || ' a ' || p_period_end::text,
      v_net_payable_cents, p_competence_date, p_due_date, 'open',
      'EMP-SET-' || left(v_settlement_id::text, 8),
      NULLIF(trim(p_notes), ''), p_actor_id, v_settlement_id
    ) RETURNING id INTO v_payable_id;

    UPDATE public.employee_settlements
    SET payable_id = v_payable_id
    WHERE id = v_settlement_id;
  END IF;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'settlement', v_settlement_id, 'approve', p_actor_id,
    jsonb_build_object(
      'employee_id', p_employee_id,
      'gross_earnings_cents', v_gross_cents,
      'deductions_cents', v_deductions_cents,
      'applied_advances_cents', v_applied_advances_cents,
      'net_payable_cents', v_net_payable_cents,
      'payable_id', v_payable_id
    )
  );

  RETURN jsonb_build_object(
    'replayed', false,
    'settlement_id', v_settlement_id,
    'payable_id', v_payable_id,
    'gross_earnings_cents', v_gross_cents,
    'deductions_cents', v_deductions_cents,
    'applied_advances_cents', v_applied_advances_cents,
    'net_payable_cents', v_net_payable_cents,
    'status', v_status
  );
END;
$$;

-- 5.3 Registrar pagamento integral/parcial de acerto (reusa settle_finance_payable)
CREATE OR REPLACE FUNCTION public.record_employee_settlement_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_settlement_id uuid,
  p_amount_cents integer,
  p_payment_method text,
  p_settled_at timestamptz,
  p_proof_reference text,
  p_notes text,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payable_id uuid;
  v_settlement public.employee_settlements%ROWTYPE;
  v_res jsonb;
BEGIN
  -- Leitura leve sem lock para obter o payable_id e manter ordem única de locks (payable -> settlement)
  SELECT payable_id INTO v_payable_id
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_payable_id IS NOT NULL THEN
    PERFORM 1
    FROM public.finance_payables
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_payable_id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_settlement
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id
  FOR UPDATE;

  IF v_settlement.status = 'canceled' THEN
    RAISE EXCEPTION 'settlement_canceled' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.payable_id IS NULL THEN
    RAISE EXCEPTION 'settlement_has_no_payable_balance' USING ERRCODE = 'P0001';
  END IF;

  v_res := public.settle_finance_payable(
    p_tenant_id,
    p_store_id,
    v_settlement.payable_id,
    p_amount_cents,
    p_payment_method,
    p_settled_at,
    p_proof_reference,
    p_notes,
    p_actor_id,
    p_idempotency_key,
    p_request_hash
  );

  IF NOT COALESCE((v_res->>'replayed')::boolean, false) THEN
    INSERT INTO public.employee_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'settlement_payment', p_settlement_id, 'pay', p_actor_id,
      jsonb_build_object(
        'settlement_id', v_settlement.id,
        'payable_id', v_settlement.payable_id,
        'amount_cents', p_amount_cents,
        'payment_method', p_payment_method,
        'new_status', v_res->>'status',
        'paid_amount_cents', (v_res->>'paid_amount_cents')::integer
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'replayed', COALESCE((v_res->>'replayed')::boolean, false),
    'settlement_id', v_settlement.id,
    'payable_id', v_settlement.payable_id,
    'settlement_payment_id', v_res->>'settlement_id',
    'paid_amount_cents', (v_res->>'paid_amount_cents')::integer,
    'status', v_res->>'status'
  );
END;
$$;

-- 5.4 Cancelar acerto ainda sem pagamento (reverte itens e devolve saldo aos vales)
CREATE OR REPLACE FUNCTION public.cancel_employee_settlement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_settlement_id uuid,
  p_reason text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payable_id uuid;
  v_settlement public.employee_settlements%ROWTYPE;
  v_clean_reason text := NULLIF(trim(p_reason), '');
  v_sa record;
BEGIN
  IF v_clean_reason IS NULL OR char_length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'cancel_reason_required' USING ERRCODE = 'P0001';
  END IF;

  -- Leitura leve sem lock para manter ordem única (payable -> settlement) e eliminar deadlock AB-BA
  SELECT payable_id INTO v_payable_id
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'settlement_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_payable_id IS NOT NULL THEN
    PERFORM 1
    FROM public.finance_payables
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_payable_id
    FOR UPDATE;
  END IF;

  SELECT * INTO v_settlement
  FROM public.employee_settlements
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_settlement_id
  FOR UPDATE;

  IF v_settlement.status = 'canceled' THEN
    RAISE EXCEPTION 'settlement_already_canceled' USING ERRCODE = 'P0001';
  END IF;

  IF v_settlement.paid_amount_cents > 0 THEN
    RAISE EXCEPTION 'cannot_cancel_paid_settlement' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.set_config('app.employee_internal', 'on', true);

  IF v_settlement.payable_id IS NOT NULL THEN
    UPDATE public.finance_payables
    SET status = 'canceled',
        canceled_by_user_id = p_actor_id,
        canceled_at = now(),
        cancel_reason = v_clean_reason
    WHERE id = v_settlement.payable_id
      AND paid_amount_cents = 0;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'cannot_cancel_paid_settlement' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Libera lançamentos para poderem ser incluídos em novo acerto
  UPDATE public.employee_entries
  SET status = 'approved', settlement_id = NULL
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND settlement_id = p_settlement_id;

  -- Estorna saldo abatido nos vales
  FOR v_sa IN
    SELECT advance_id, applied_amount_cents
    FROM public.employee_settlement_advances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND settlement_id = p_settlement_id
  LOOP
    UPDATE public.employee_advances
    SET applied_amount_cents = GREATEST(0, applied_amount_cents - v_sa.applied_amount_cents),
        status = CASE
          WHEN GREATEST(0, applied_amount_cents - v_sa.applied_amount_cents) = 0 THEN 'paid'
          ELSE 'partially_applied'
        END
    WHERE id = v_sa.advance_id;
  END LOOP;

  UPDATE public.employee_settlements
  SET status = 'canceled',
      canceled_by_user_id = p_actor_id,
      canceled_at = now(),
      cancel_reason = v_clean_reason
  WHERE id = p_settlement_id;

  INSERT INTO public.employee_audit_logs (
    tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
  ) VALUES (
    p_tenant_id, p_store_id, 'settlement', p_settlement_id, 'cancel', p_actor_id,
    jsonb_build_object('reason', v_clean_reason)
  );

  RETURN jsonb_build_object('settlement_id', p_settlement_id, 'status', 'canceled');
END;
$$;

-- ============================================================================
-- 6. DRE canônico (get_dre_analytics): exclui non_operating e reconhece
--    adiantamentos abatidos / acertos 100% cobertos por vale na competência.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_dre_analytics(
  p_tenant_id uuid,
  p_store_id uuid,
  p_start_utc timestamptz,
  p_end_utc timestamptz,
  p_start_date date,
  p_end_date date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orders jsonb;
  v_cmv_cents bigint := 0;
  v_unrec_cmv_cents bigint := 0;
  v_gateway_fallback_cents bigint := 0;
  v_other_rev_cents bigint := 0;
  v_expenses jsonb;
BEGIN
  WITH ord_base AS (
    SELECT
      o.id,
      o.operational_status,
      o.payment_status,
      o.external_provider,
      o.total_cents,
      o.subtotal_cents,
      o.delivery_fee_cents,
      o.discount_cents,
      o.merchant_funded_discount_cents,
      o.platform_funded_discount_cents,
      o.platform_commission_cents,
      o.platform_fee_cents,
      o.payment_processing_fee_cents,
      o.platform_logistics_cost_cents,
      p.order_id AS proj_order_id,
      p.financial_state,
      p.effective_gross_sale_cents,
      p.merchant_discounts_cents,
      p.marketplace_subsidies_cents,
      p.commission_cents,
      p.payment_fees_cents,
      p.logistics_costs_cents
    FROM public.orders o
    LEFT JOIN public.order_financial_projections p
      ON p.tenant_id = o.tenant_id
     AND p.store_id = o.store_id
     AND p.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.created_at >= p_start_utc
      AND o.created_at < p_end_utc
  ),
  ord_calc AS (
    SELECT
      id,
      operational_status,
      payment_status,
      external_provider,
      (proj_order_id IS NOT NULL) AS has_proj,
      (proj_order_id IS NOT NULL AND payment_fees_cents IS NOT NULL) AS has_canonical_fees,
      CASE
        WHEN proj_order_id IS NOT NULL
         AND financial_state = 'known'
         AND effective_gross_sale_cents IS NOT NULL
          THEN effective_gross_sale_cents
        ELSE COALESCE(subtotal_cents, 0) + COALESCE(delivery_fee_cents, 0)
      END AS order_gross_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND merchant_discounts_cents IS NOT NULL
          THEN merchant_discounts_cents
        WHEN merchant_funded_discount_cents IS NOT NULL
          THEN merchant_funded_discount_cents
        ELSE COALESCE(discount_cents, 0)
      END AS order_discount_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND commission_cents IS NOT NULL
          THEN ABS(commission_cents)
        ELSE ABS(COALESCE(platform_commission_cents, platform_fee_cents, 0))
      END AS order_comm_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND payment_fees_cents IS NOT NULL
          THEN ABS(payment_fees_cents)
        ELSE ABS(COALESCE(payment_processing_fee_cents, 0))
      END AS order_pay_fee_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND logistics_costs_cents IS NOT NULL
          THEN ABS(logistics_costs_cents)
        ELSE ABS(COALESCE(platform_logistics_cost_cents, 0))
      END AS order_logi_cents,
      CASE
        WHEN proj_order_id IS NOT NULL AND marketplace_subsidies_cents IS NOT NULL
          THEN ABS(marketplace_subsidies_cents)
        ELSE ABS(COALESCE(platform_funded_discount_cents, 0))
      END AS order_subs_cents,
      (
        CASE
          WHEN proj_order_id IS NOT NULL THEN financial_state = 'known'
          ELSE (external_provider IS NULL OR platform_commission_cents IS NOT NULL OR COALESCE(platform_fee_cents, 0) > 0)
        END
      ) AS is_known_fin
    FROM ord_base
  )
  SELECT jsonb_build_object(
    'totalOrdersCount', count(*)::integer,
    'pendingProjectionOrdersCount', count(*) FILTER (WHERE NOT has_proj)::integer,
    'eligibleOrdersCount', count(*) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded')::integer,
    'knownFinancialOrdersCount', count(*) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded' AND is_known_fin)::integer,
    'grossRevenueCents', COALESCE(SUM(order_gross_cents), 0)::bigint,
    'discountsCents', COALESCE(SUM(order_discount_cents), 0)::bigint,
    'canceledOrdersCents', COALESCE(SUM(GREATEST(0, order_gross_cents - order_discount_cents)) FILTER (WHERE operational_status = 'canceled'), 0)::bigint,
    'refundedOrdersCents', COALESCE(SUM(GREATEST(0, order_gross_cents - order_discount_cents)) FILTER (WHERE operational_status <> 'canceled' AND payment_status = 'refunded'), 0)::bigint,
    'marketplaceFeesCents', COALESCE(SUM(order_comm_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'orderPaymentProcessingFeesCents', COALESCE(SUM(order_pay_fee_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'logisticsCostsCents', COALESCE(SUM(order_logi_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint,
    'marketplaceSubsidiesCents', COALESCE(SUM(order_subs_cents) FILTER (WHERE operational_status <> 'canceled' AND payment_status <> 'refunded'), 0)::bigint
  )
  INTO v_orders
  FROM ord_calc;

  SELECT COALESCE(SUM(pc.gateway_fee_cents), 0)::bigint
  INTO v_gateway_fallback_cents
  FROM public.payment_charges pc
  JOIN public.orders o
    ON o.tenant_id = pc.tenant_id
   AND o.store_id = pc.store_id
   AND o.id = pc.order_id
  LEFT JOIN public.order_financial_projections p
    ON p.tenant_id = o.tenant_id
   AND p.store_id = o.store_id
   AND p.order_id = o.id
  WHERE pc.tenant_id = p_tenant_id
    AND pc.store_id = p_store_id
    AND pc.status IN ('confirmed', 'partially_refunded', 'refunded')
    AND o.created_at >= p_start_utc
    AND o.created_at < p_end_utc
    AND o.operational_status <> 'canceled'
    AND o.payment_status <> 'refunded'
    AND (p.order_id IS NULL OR p.payment_fees_cents IS NULL);

  SELECT
    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status <> 'canceled' AND o.payment_status <> 'refunded'), 0)::bigint,
    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status = 'canceled'), 0)::bigint
  INTO v_cmv_cents, v_unrec_cmv_cents
  FROM public.order_inventory_consumptions c
  JOIN public.orders o
    ON o.tenant_id = c.tenant_id
   AND o.store_id = c.store_id
   AND o.id = c.order_id
  WHERE c.tenant_id = p_tenant_id
    AND c.store_id = p_store_id
    AND c.status = 'consumed'
    AND o.created_at >= p_start_utc
    AND o.created_at < p_end_utc;

  SELECT COALESCE(SUM(r.amount_cents), 0)::bigint
  INTO v_other_rev_cents
  FROM public.finance_manual_receivables r
  WHERE r.tenant_id = p_tenant_id
    AND r.store_id = p_store_id
    AND r.status <> 'canceled'
    AND r.due_date >= p_start_date
    AND r.due_date <= p_end_date;

  WITH pay_raw AS (
    SELECT
      fp.category_id,
      COALESCE(fc.name, 'Sem categoria') AS category_name,
      COALESCE(fc.dre_group, 'operating_expense') AS dre_group,
      fp.amount_cents::bigint AS amount_cents
    FROM public.finance_payables fp
    LEFT JOIN public.finance_categories fc
      ON fc.id = fp.category_id
    WHERE fp.tenant_id = p_tenant_id
      AND fp.store_id = p_store_id
      AND fp.status <> 'canceled'
      AND fp.competence_date >= p_start_date
      AND fp.competence_date <= p_end_date

    UNION ALL

    -- MVP-27A: vales abatidos em acertos (e acertos quitados 100% por vale sem payable)
    -- reconhecidos na competência do acerto, evitando dupla contagem com finance_payables.
    SELECT
      COALESCE(sc.id, '00000000-0000-0000-0000-000000000000'::uuid) AS category_id,
      COALESCE(sc.name, 'Salários') AS category_name,
      COALESCE(sc.dre_group, 'operating_expense') AS dre_group,
      CASE
        WHEN es.payable_id IS NOT NULL THEN es.applied_advances_cents::bigint
        ELSE (es.net_payable_cents + es.applied_advances_cents)::bigint
      END AS amount_cents
    FROM public.employee_settlements es
    LEFT JOIN public.finance_categories sc
      ON sc.tenant_id = p_tenant_id AND sc.code = 'salaries'
    WHERE es.tenant_id = p_tenant_id
      AND es.store_id = p_store_id
      AND es.status <> 'canceled'
      AND es.competence_date >= p_start_date
      AND es.competence_date <= p_end_date
      AND (
        (es.payable_id IS NOT NULL AND es.applied_advances_cents > 0)
        OR (es.payable_id IS NULL AND (es.net_payable_cents + es.applied_advances_cents) > 0)
      )
  ),
  pay_agg AS (
    SELECT
      category_id,
      category_name,
      dre_group,
      SUM(amount_cents)::bigint AS total_cents
    FROM pay_raw
    GROUP BY category_id, category_name, dre_group
  )
  SELECT jsonb_build_object(
    'operatingExpensesCents', COALESCE(SUM(total_cents) FILTER (WHERE dre_group NOT IN ('inventory_purchase', 'non_operating')), 0)::bigint,
    'inventoryPurchasesCents', COALESCE(SUM(total_cents) FILTER (WHERE dre_group = 'inventory_purchase'), 0)::bigint,
    'categories', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'categoryId', category_id,
            'categoryName', category_name,
            'dreGroup', dre_group,
            'totalCents', total_cents
          )
          ORDER BY total_cents DESC
        )
        FROM pay_agg
        WHERE dre_group NOT IN ('inventory_purchase', 'non_operating')
      ),
      '[]'::jsonb
    )
  )
  INTO v_expenses
  FROM pay_agg;

  RETURN jsonb_build_object(
    'orders', v_orders,
    'gatewayFallbackFeesCents', ABS(COALESCE(v_gateway_fallback_cents, 0)),
    'cmvCents', COALESCE(v_cmv_cents, 0),
    'unrecoverableCancelledCmvCents', COALESCE(v_unrec_cmv_cents, 0),
    'otherRevenueCents', COALESCE(v_other_rev_cents, 0),
    'expenses', v_expenses
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date) TO service_role;

-- ACL restrito exclusivamente a service_role nas RPCs
REVOKE ALL ON FUNCTION public.finance_payables_employee_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_employee_payable_status() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.ensure_default_finance_categories(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_default_finance_categories(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.create_employee_atomic(uuid, uuid, text, text, text, text, text, text, date, uuid, uuid[], uuid, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_employee_atomic(uuid, uuid, text, text, text, text, text, text, date, uuid, uuid[], uuid, text, jsonb, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.update_employee_atomic(uuid, uuid, uuid, jsonb, uuid[], uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_employee_atomic(uuid, uuid, uuid, jsonb, uuid[], uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_employee_entry(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_employee_entry(uuid, uuid, uuid, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.create_employee_advance_payable(uuid, uuid, uuid, text, integer, date, date, text, text, text, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_employee_advance_payable(uuid, uuid, uuid, text, integer, date, date, text, text, text, uuid, uuid, text, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_employee_advance(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_employee_advance(uuid, uuid, uuid, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.approve_employee_settlement(uuid, uuid, uuid, text, date, date, date, date, uuid[], jsonb, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_employee_settlement(uuid, uuid, uuid, text, date, date, date, date, uuid[], jsonb, text, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.record_employee_settlement_payment(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_employee_settlement_payment(uuid, uuid, uuid, integer, text, timestamptz, text, text, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_employee_settlement(uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_employee_settlement(uuid, uuid, uuid, text, uuid) TO service_role;

COMMIT;
