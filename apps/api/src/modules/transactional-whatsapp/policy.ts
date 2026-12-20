import { WhatsappEvent } from '@saas/contracts';

export function normalizeBrazilianWhatsappPhone(input: string): string | null {
  const raw = input.trim();
  if (!/^\+?[0-9() .-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+') && (!digits.startsWith('55') || digits.length < 12)) return null;
  const number = digits.length === 11 || digits.length === 10 ? '55' + digits : digits;
  return /^55[1-9][0-9](?:9[0-9]{8}|[2-5][0-9]{7})$/.test(number) ? number : null;
}

export function currentWhatsappEvent(status: string, fulfillment: string): WhatsappEvent | null {
  switch (status) {
    case 'pending': return 'received';
    case 'accepted': return 'accepted';
    case 'preparing': return 'preparing';
    case 'ready': return fulfillment === 'pickup' ? 'ready_for_pickup' : null;
    case 'dispatched': return fulfillment === 'delivery' ? 'dispatched' : null;
    case 'delivered': return 'delivered';
    case 'canceled': return 'canceled';
    default: return null;
  }
}

export function renderWhatsappMessage(event: WhatsappEvent, orderNumber: number, storeName: string, trackingUrl: string): string {
  const url = new URL(trackingUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/order\/[0-9a-f-]{36}$/i.test(url.pathname)) {
    throw new Error('Invalid tracking URL');
  }
  const status: Record<WhatsappEvent, string> = {
    received: 'Recebemos seu pedido!',
    accepted: 'Seu pedido foi confirmado.',
    preparing: 'Estamos preparando seu pedido.',
    ready_for_pickup: 'Seu pedido está pronto para retirada.',
    dispatched: 'Seu pedido saiu para entrega.',
    delivered: 'Seu pedido foi concluído. Obrigado pela preferência!',
    canceled: 'Seu pedido foi cancelado.',
    payment_confirmed: 'O pagamento do seu pedido foi confirmado.',
  };
  const name = storeName.replace(/[\r\n]/g, ' ').trim().slice(0, 120);
  return `${name} • Pedido #${orderNumber}\n\n${status[event]}\n\nAcompanhe seu pedido ou desative as atualizações: ${url.toString()}`;
}
