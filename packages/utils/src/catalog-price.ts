/** Missing variability is unknown on older API responses; present a valid minimum conservatively. */
export function catalogPriceLabel(cents: unknown, priceFrom?: boolean | null): string {
  if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0) return 'Preço indisponível';
  const amount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
  return (priceFrom === false ? '' : 'A partir de ') + amount;
}
