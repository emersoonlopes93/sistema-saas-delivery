export function formatBRL(cents: number | undefined | null): string {
  const value = (cents ?? 0) / 100;
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
}

export function formatDateBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

export function parseMoneyToCents(raw: string): number {
  const cleaned = raw.replace(/[^\d.,]/g, '').replace(/\./g, '').replace(',', '.');
  const num = Number.parseFloat(cleaned);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

export const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  monthly: 'Mensalista',
  daily: 'Diarista',
  hourly: 'Horista',
  commission: 'Comissionado',
  mixed: 'Fixo + variável',
};

export const EMPLOYEE_STATUS_LABELS: Record<string, string> = {
  active: 'Ativo',
  on_leave: 'Afastado',
  inactive: 'Desligado',
};

export const EMPLOYEE_STATUS_STYLES: Record<string, string> = {
  active: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  on_leave: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  inactive: 'bg-muted text-muted-foreground',
};

export const EMPLOYEE_ACCESS_STATUS_LABELS: Record<string, string> = {
  none: 'Sem acesso',
  invite_pending: 'Convite pendente',
  active: 'Acesso ativo',
  blocked: 'Acesso bloqueado',
};

export const EMPLOYEE_ACCESS_STATUS_STYLES: Record<string, string> = {
  none: 'bg-muted text-muted-foreground',
  invite_pending: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  active: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  blocked: 'bg-destructive/15 text-destructive',
};

export function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const RULE_TYPE_LABELS: Record<string, string> = {
  monthly_salary: 'Salário mensal',
  daily_rate: 'Valor da diária',
  hourly_rate: 'Valor da hora',
  commission_pct: 'Comissão (%)',
  fixed_bonus: 'Ajuda/Bônus fixo',
};

export const ENTRY_TYPE_LABELS: Record<string, string> = {
  daily_work: 'Diária',
  hourly_work: 'Horas trabalhadas',
  monthly_salary: 'Salário mensal',
  commission: 'Comissão',
  bonus: 'Bonificação',
  reimbursement: 'Reembolso',
  benefit: 'Benefício',
  adjustment: 'Ajuste',
  deduction: 'Desconto',
};

export const ADVANCE_TYPE_LABELS: Record<string, string> = {
  advance: 'Vale / Adiantamento',
  benefit_advance: 'Adiantamento de benefício',
  reimbursement_advance: 'Adiantamento de reembolso',
};

export const ADVANCE_STATUS_LABELS: Record<string, string> = {
  pending_payment: 'Aguardando pagamento',
  paid: 'Pago (disponível)',
  partially_applied: 'Abatido parcialmente',
  applied: 'Abatido',
  canceled: 'Cancelado',
};

export const SETTLEMENT_PERIOD_LABELS: Record<string, string> = {
  daily: 'Diário',
  weekly: 'Semanal',
  biweekly: 'Quinzenal',
  monthly: 'Mensal',
};

export const SETTLEMENT_STATUS_LABELS: Record<string, string> = {
  draft: 'Rascunho',
  approved: 'Aguardando pagamento',
  partially_paid: 'Pago parcialmente',
  paid: 'Pago',
  canceled: 'Cancelado',
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  bank_transfer: 'Transferência',
  card: 'Cartão',
  boleto: 'Boleto',
  other: 'Outro',
};

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Gera e mantém uma chave de idempotência estável por intenção/payload
 * (preservada mesmo se o modal for fechado/reaberto após falha de rede).
 */
export function getIntentIdempotencyKey(scope: string, payload: unknown): string {
  const sig = `${scope}:${JSON.stringify(payload)}`;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const storageKey = `pedehub_idemp_${scope}`;
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { sig: string; key: string };
        if (parsed.sig === sig && parsed.key) return parsed.key;
      }
      const key = crypto.randomUUID();
      window.sessionStorage.setItem(storageKey, JSON.stringify({ sig, key }));
      return key;
    }
  } catch {
    // fallback em memória caso sessionStorage esteja indisponível
  }
  return crypto.randomUUID();
}

export function clearIntentIdempotencyKey(scope: string): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(`pedehub_idemp_${scope}`);
    }
  } catch {
    // ignore
  }
}
