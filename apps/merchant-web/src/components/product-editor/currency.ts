export function formatBrl(cents: number | null | undefined): string {
  if (cents == null || isNaN(cents)) return 'R$ 0,00';
  return (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatBrlInput(cents: number | null | undefined): string {
  if (cents == null || isNaN(cents)) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

export function parseBrlToCents(raw: string): number {
  if (!raw || !raw.trim()) return 0;
  // Clean everything except digits, comma, and period
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return 0;

  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    // e.g. 1.250,50
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    // e.g. 29,90
    normalized = cleaned.replace(',', '.');
  }

  const num = parseFloat(normalized);
  if (isNaN(num) || num < 0) return 0;
  return Math.round(num * 100);
}

