/** Client-side presentation only. Backend contracts remain authoritative. */
export function auditReasonError(value: string, min: number, max: number): string {
  const length = value.trim().length;
  if (length < min) return `Informe o motivo da alteração (pelo menos ${min} caracteres).`;
  if (length > max) return `O motivo deve ter no máximo ${max} caracteres.`;
  return '';
}

/** Interprets a datetime-local input in the administrator's browser time zone. */
export function localPlanDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const actual = [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];
  const expected = value.split(/[-T:]/).map(Number);
  return actual.every((part, index) => part === expected[index]) ? date : null;
}

export function planDateError(value: string, required: boolean, now = Date.now()): string {
  if (!value) return required ? 'Escolha a data e o horário de início da vigência.' : '';
  const date = localPlanDate(value);
  if (!date) return 'Informe uma data e um horário válidos.';
  if (required && date.getTime() <= now) return 'Escolha uma data e um horário futuros.';
  return '';
}

const fieldLabels: Record<string, string> = {
  planCode: 'Código do plano', code: 'Código do plano', name: 'Nome do plano',
  description: 'Descrição', model: 'Modelo de cobrança', billingCycle: 'Ciclo de cobrança',
  baseFeeCents: 'Mensalidade base', tiers: 'Faixas de faturamento', addOns: 'Adicionais',
  usageRules: 'Franquias e excedentes', moduleKeys: 'Recursos incluídos', limits: 'Limites de utilização',
  eligibleRevenueRule: 'Regras de faturamento', trialDays: 'Dias de teste', graceDays: 'Dias de carência',
  effectiveFrom: 'Data e horário de início', activationMode: 'Publicação', changeReason: 'Motivo da alteração',
};

export function planValidationMessage(issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>): string {
  return [...new Set(issues.map(({ path, message }) => {
    const field = fieldLabels[String(path[0])] ?? 'Configuração do plano';
    const minimum = message.match(/^String must contain at least (\d+) character/);
    const maximum = message.match(/^String must contain at most (\d+) character/);
    if (minimum) return `${field}: informe pelo menos ${minimum[1]} caracteres.`;
    if (maximum) return `${field}: informe até ${maximum[1]} caracteres.`;
    if (String(path[0]) === 'moduleKeys') return 'Selecione pelo menos um recurso para o plano.';
    if (String(path[0]) === 'trialDays') return 'Dias de teste: informe um número inteiro entre 0 e 365.';
    if (String(path[0]) === 'graceDays') return 'Dias de carência: informe um número inteiro entre 0 e 90.';
    if (/^(Plano|A primeira|A última|Faixa|Faixas|Somente|Os códigos|Configure|A base|Código deve)/u.test(message)) return message;
    return `${field}: confira os valores informados.`;
  }))].join(' ');
}

export function friendlyAdminError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const status = (error as Error & { status?: number }).status;
  if (status === 401) return 'Sua sessão expirou. Entre novamente no SaaS Admin.';
  if (status === 403) return 'Você não tem autorização para concluir esta operação. Verifique suas permissões e autenticação.';
  if (status && status >= 500) return 'Não foi possível concluir agora. Tente novamente em instantes.';
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(error.message)) return 'Não foi possível conectar à API. Verifique a conexão e tente novamente.';
  if (/String must contain|Invalid (?:input|enum|datetime|type)|Expected (?:string|number|boolean)|Unrecognized key|Required|changeReason\s*[—:]/i.test(error.message)) return 'Confira os campos obrigatórios e os valores informados antes de tentar novamente.';
  return error.message || fallback;
}
