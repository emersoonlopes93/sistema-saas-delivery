export interface PricedOption { id: string; price_cents: number; max_quantity: number | null; active: boolean }
export interface PricedGroup { id: string; min_quantity: number; max_quantity: number; free_quantity: number; max_per_option: number; active: boolean; options: PricedOption[] }
export interface Selection { optionId: string; quantity: number }
export class InvalidCatalogSelection extends Error {}

/** Free units apply to lowest-priced options first, then by option ID, never input order. */
export function calculateCatalogPrice(baseCents: number, groups: PricedGroup[], selections: Selection[]) {
  if (!Number.isSafeInteger(baseCents) || baseCents < 0) throw new InvalidCatalogSelection('Preço inválido');
  const requested = new Map<string, number>();
  for (const selection of selections) {
    if (requested.has(selection.optionId) || !Number.isSafeInteger(selection.quantity) || selection.quantity < 1) throw new InvalidCatalogSelection('Seleção inválida');
    requested.set(selection.optionId, selection.quantity);
  }
  let extras = 0;
  for (const group of groups) {
    const selected = group.options.filter(o => requested.has(o.id));
    if (!group.active && selected.length) throw new InvalidCatalogSelection('Grupo indisponível');
    if (!group.active) continue;
    let quantity = 0;
    const priced: { id: string; price: number; quantity: number }[] = [];
    for (const option of selected) {
      const count = requested.get(option.id)!;
      if (!option.active || !Number.isSafeInteger(option.price_cents) || option.price_cents < 0 || count > group.max_per_option || (option.max_quantity !== null && count > option.max_quantity)) throw new InvalidCatalogSelection('Opção indisponível ou quantidade inválida');
      quantity += count;
      priced.push({ id: option.id, price: option.price_cents, quantity: count });
      requested.delete(option.id);
    }
    if (quantity < group.min_quantity || quantity > group.max_quantity) throw new InvalidCatalogSelection('Quantidade fora dos limites do grupo');
    priced.sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
    let free = group.free_quantity;
    for (const item of priced) {
      const freeUnits = Math.min(free, item.quantity);
      free -= freeUnits;
      extras += (item.quantity - freeUnits) * item.price;
    }
  }
  if (requested.size) throw new InvalidCatalogSelection('Opção não pertence ao produto');
  const total = baseCents + extras;
  if (!Number.isSafeInteger(total)) throw new InvalidCatalogSelection('Preço excede o limite');
  return { currency: 'BRL', baseCents, extrasCents: extras, totalCents: total };
}
