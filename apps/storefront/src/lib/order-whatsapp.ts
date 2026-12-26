/** Only confirmed public order fields are included in the click-to-chat message.
 * Never include tracking tokens, customer identity/address, coordinates, or payment credentials.
 */
export type WhatsappModifier = { option_name: string; quantity: number };
export type WhatsappComponent = { product_name: string; variant_name?: string; modifiers?: WhatsappModifier[] };
export type WhatsappOrderItem = {
  product_name: string; variant_name?: string; quantity: number; total_cents: number;
  modifiers?: WhatsappModifier[];
  combo_components?: WhatsappComponent[];
  /** Compatibility with older public tracking fixtures/clients. */
  comboComponents?: { productName: string; variantName?: string; modifiers?: { optionName: string; quantity: number }[] }[];
};
export type WhatsappOrderSummary = {
  orderNumber: number; totalCents: number; subtotalCents?: number; deliveryFeeCents?: number;
  fulfillmentType: 'delivery' | 'pickup'; paymentMethod: string; paymentStatus: string;
  items: WhatsappOrderItem[];
};

const money = (cents: number) => new Intl.NumberFormat('pt-BR', {style:'currency',currency:'BRL'}).format(cents/100);
const cents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const quantity = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const clean = (value: unknown) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim() : '';
const nameWithVariant = (name: unknown, variant: unknown) => {
  const n=clean(name), v=clean(variant);
  return v && v !== n && v !== 'null' && v !== 'undefined' ? `${n} (${v})` : n;
};

export function getWhatsappComboComponents(item: WhatsappOrderItem): WhatsappComponent[] {
  if (Array.isArray(item.combo_components) && item.combo_components.length) return item.combo_components;
  if (!Array.isArray(item.comboComponents)) return [];
  return item.comboComponents.map(comp=>({
    product_name:comp.productName,variant_name:comp.variantName,
    modifiers:comp.modifiers?.map(m=>({option_name:m.optionName,quantity:m.quantity})),
  }));
}

function modifierLines(modifiers: WhatsappModifier[] | undefined, indent: string) {
  if (!Array.isArray(modifiers)) return [];
  return modifiers.filter(m=>m&&quantity(m.quantity)&&clean(m.option_name))
    .map(m=>`${indent}+ ${m.quantity}× ${clean(m.option_name)}`);
}

export function orderWhatsappUrl(phone: string | null | undefined, order: WhatsappOrderSummary): string | null {
  if (!phone || !/^\+?[0-9() .-]+$/.test(phone.trim())) return null;
  const raw=phone.replace(/\D/g,'');
  const number=raw.length===10||raw.length===11?'55'+raw:raw;
  if (!/^55[1-9][0-9](?:9[0-9]{8}|[2-5][0-9]{7})$/.test(number) ||
      !quantity(order.orderNumber) || !cents(order.totalCents) ||
      !Array.isArray(order.items) || !order.items.length ||
      order.items.some(i=>!i || !clean(i.product_name) || !quantity(i.quantity) || !cents(i.total_cents))) return null;

  const lines=[`Olá! Fiz o pedido #${order.orderNumber} pelo cardápio.`, '', '*Resumo do pedido*'];
  for (const item of order.items) {
    lines.push(`${item.quantity}× ${nameWithVariant(item.product_name,item.variant_name)} — ${money(item.total_cents)}`);
    for (const comp of getWhatsappComboComponents(item)) {
      if (!comp || !clean(comp.product_name)) continue;
      lines.push(`  • ${nameWithVariant(comp.product_name,comp.variant_name)}`);
      lines.push(...modifierLines(comp.modifiers,'    '));
    }
    lines.push(...modifierLines(item.modifiers,'  '));
  }
  lines.push('');
  if (cents(order.subtotalCents)) lines.push(`Subtotal: ${money(order.subtotalCents)}`);
  if (order.fulfillmentType === 'delivery' && cents(order.deliveryFeeCents)) lines.push(`Taxa de entrega: ${money(order.deliveryFeeCents)}`);
  if (cents(order.subtotalCents) && (order.fulfillmentType === 'pickup' || cents(order.deliveryFeeCents))) {
    const reduction=order.subtotalCents+(order.fulfillmentType==='delivery' ? order.deliveryFeeCents! : 0)-order.totalCents;
    if (cents(reduction) && reduction>0) lines.push(`Descontos/benefícios: -${money(reduction)}`);
  }
  lines.push(`*Total: ${money(order.totalCents)}*`);
  lines.push(`Recebimento: ${order.fulfillmentType==='delivery'?'Entrega':'Retirada na loja'}`);
  const method = ({cash:'Dinheiro',card:'Cartão',pix:'Pix'} as Record<string,string>)[order.paymentMethod];
  const status = ({paid:'Pago',pending:'Pendente',canceled:'Cancelado',refunded:'Estornado'} as Record<string,string>)[order.paymentStatus];
  if (method) lines.push(`Pagamento: ${method}${status?' · '+status:''}`);
  return 'https://wa.me/'+number+'?text='+encodeURIComponent(lines.join('\n'));
}
