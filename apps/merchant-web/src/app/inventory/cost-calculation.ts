export function decimal(value: string): bigint | null {
  if (value.length > 40) return null;
  const text = value.trim();
  const normalized = /^\d{1,3}(?:\.\d{3})+,\d{1,6}$/.test(text) ? text.replaceAll('.', '') : text;
  if (!/^\d+(?:[,.]\d{1,6})?$/.test(normalized)) return null;
  const [whole = '0', fraction = ''] = normalized.replace(',', '.').split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}

export type QuantityUnit = 'g' | 'kg' | 'ml' | 'l' | 'unit';
const factors = { g: 1000n, kg: 1000000n, ml: 1000n, l: 1000000n, unit: 1000n };
export function convertQuantity(value: string, from: QuantityUnit, to: QuantityUnit, content = '1', allowZero = false): string {
  const family = (unit: QuantityUnit) => unit === 'unit' ? 'unit' : ['g', 'kg'].includes(unit) ? 'mass' : 'volume';
  const n = decimal(value), size = decimal(content);
  if (family(from) !== family(to) || n === null || n < 0n || (!allowZero && n === 0n) || size === null || size <= 0n) return '';
  const numerator = n * size * factors[from];
  const denominator = 1000000000000n;
  if (numerator % denominator !== 0n) return '';
  const milli = numerator / denominator;
  if (milli > 1000000000000000n) return '';
  const scaled = milli * 1000000n / factors[to];
  return `${scaled / 1000000n}.${String(scaled % 1000000n).padStart(6, '0')}`.replace(/\.?0+$/, '');
}

export function calculateCost(quantity: string, amount: string, purchased?: string): number | null {
  const qty = decimal(quantity), money = decimal(amount), original = purchased === undefined ? 1000000n : decimal(purchased);
  if (qty === null || qty <= 0n || money === null || original === null || original <= 0n || (purchased !== undefined && qty > original)) return null;
  const denominator = original * 10000n;
  const cents = (qty * money + denominator / 2n) / denominator;
  return cents <= 10000000000000n ? Number(cents) : null;
}
