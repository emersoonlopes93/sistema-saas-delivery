/**
 * Validadores e normalizadores de dados cadastrais brasileiros (Fase 03C.3).
 *
 * Estratégia de transição para dados legados:
 * - As validações abaixo são aplicadas SOMENTE aos campos efetivamente enviados
 *   em uma operação de escrita (PATCH com semântica de atualização parcial).
 * - Campos ausentes no payload preservam o valor persistido, mesmo que ele esteja
 *   em formato antigo (ex.: documento mascarado, telefone sem DDD). Assim, nenhum
 *   registro legado se torna "ineditável": basta não reenviar o campo.
 * - Valores novos são normalizados para um formato canônico (somente dígitos para
 *   documento e telefone; `00000-000` para CEP; UF em maiúsculas).
 */

export const BRAZILIAN_UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA',
  'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN',
  'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

export type BrazilianUF = (typeof BRAZILIAN_UFS)[number];

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

function allSameDigits(digits: string): boolean {
  return /^(\d)\1+$/.test(digits);
}

export function isValidCPF(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 11 || allSameDigits(digits)) return false;
  const calc = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) {
      sum += Number(digits[i]) * (length + 1 - i);
    }
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return calc(9) === Number(digits[9]) && calc(10) === Number(digits[10]);
}

export function isValidCNPJ(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 14 || allSameDigits(digits)) return false;
  const calc = (length: number) => {
    const weights = length === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < length; i++) {
      sum += Number(digits[i]) * weights[i]!;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return calc(12) === Number(digits[12]) && calc(13) === Number(digits[13]);
}

/** CPF (11 dígitos) ou CNPJ (14 dígitos) com dígitos verificadores válidos. */
export function isValidBrazilianDocument(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length === 11) return isValidCPF(digits);
  if (digits.length === 14) return isValidCNPJ(digits);
  return false;
}

/**
 * Telefone brasileiro com DDD: 10 dígitos (fixo) ou 11 dígitos (celular),
 * aceitando opcionalmente o prefixo internacional 55.
 */
export function normalizeBrazilianPhone(value: string): string | null {
  let digits = onlyDigits(value);
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  if (digits.startsWith('0')) return null;
  return digits;
}

export function normalizeCEP(value: string): string | null {
  const digits = onlyDigits(value);
  if (digits.length !== 8) return null;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

/** Mascara um valor sensível mantendo apenas os últimos `visible` caracteres. */
export function maskSensitive(value: string | null | undefined, visible = 2): string | null {
  if (value === null || value === undefined || value === '') return null;
  const digits = onlyDigits(value);
  const base = digits.length > 0 ? digits : value;
  if (base.length <= visible) return '*'.repeat(base.length);
  return `${'*'.repeat(base.length - visible)}${base.slice(-visible)}`;
}
