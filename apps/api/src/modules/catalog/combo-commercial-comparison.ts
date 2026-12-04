/** Comparison only: the sale engine has already priced every selected component.
 * Standalone items carry the same normal modifier charges, including those waived
 * by the combo. Never alter the authoritative total or its immutable hash.
 */
export function comboCommercialComparison(quote: { referenceCents?: number; extrasCents?: number; waivedModifiersCents?: number; unitTotalCents?: number }) {
  const values = [quote.referenceCents, quote.extrasCents, quote.waivedModifiersCents, quote.unitTotalCents];
  if (!values.every(v => Number.isSafeInteger(v) && v! >= 0)) return null;
  const referenceCents = quote.referenceCents! + quote.extrasCents! + quote.waivedModifiersCents!;
  if (!Number.isSafeInteger(referenceCents)) return null;
  return { referenceCents, savingsCents: Math.max(0, referenceCents - quote.unitTotalCents!) };
}
