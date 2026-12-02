/**
 * Utilitários de formatação e sanitização
 */

export function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

export function formatCurrencyBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export function formatCurrencyCentsBRL(cents: number): string {
  return formatCurrencyBRL((cents || 0) / 100);
}

export function formatPhoneBR(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return phone;
}

export function formatCNPJ(cnpj: string): string {
  const digits = cnpj.replace(/\D/g, '');
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  return cnpj;
}

export function formatCPF(cpf: string): string {
  const digits = cpf.replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return cpf;
}

export type ParseBrlReaisResult =
  | { ok: true; cents: number | null }
  | { ok: false; error: string };

export const MAX_BRL_CHANGE_CENTS = 100_000_000;

/**
 * Converte um valor monetário informado exclusivamente em reais (pt-BR ou decimal simples)
 * para centavos inteiros usando aritmética exata em BigInt (sem ponto flutuante).
 */
export function parseBrlReaisToCents(
  raw: string,
  maxCents = MAX_BRL_CHANGE_CENTS,
): ParseBrlReaisResult {
  const stripped = String(raw ?? '')
    .replace(/R\$/gi, '')
    .trim();
  if (!stripped) {
    return { ok: true, cents: null };
  }
  if (/[-+eE]/.test(stripped) || /[^0-9.,]/.test(stripped)) {
    return {
      ok: false,
      error: 'Informe apenas valores positivos em reais (ex.: 50,00).',
    };
  }

  let intPart = '';
  let fracPart = '';

  if (/^\d+$/.test(stripped)) {
    intPart = stripped;
  } else if (/^\d+,\d{1,2}$/.test(stripped)) {
    [intPart = '', fracPart = ''] = stripped.split(',');
  } else if (/^\d+\.\d{1,2}$/.test(stripped)) {
    [intPart = '', fracPart = ''] = stripped.split('.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(stripped)) {
    intPart = stripped.replace(/\./g, '');
  } else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(stripped)) {
    const [left = '', right = ''] = stripped.split(',');
    intPart = left.replace(/\./g, '');
    fracPart = right;
  } else {
    return {
      ok: false,
      error: 'Formato inválido. Informe o valor em reais (ex.: 50,00 ou 1.000,00).',
    };
  }

  const centsBig = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0'));
  if (centsBig > BigInt(maxCents)) {
    return {
      ok: false,
      error: `Valor acima do limite máximo permitido (${formatCurrencyCentsBRL(maxCents)}).`,
    };
  }
  return { ok: true, cents: Number(centsBig) };
}
