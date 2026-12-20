/** Click-to-chat only: never includes the private tracking token or personal data. */
export function orderWhatsappUrl(phone: string | null | undefined, orderNumber: number, totalCents: number): string | null {
  if (!phone || !/^\+?[0-9() .-]+$/.test(phone.trim())) return null;
  const raw=phone.replace(/\D/g,"");
  const number=raw.length===10||raw.length===11?"55"+raw:raw;
  if(!/^55[1-9][0-9](?:9[0-9]{8}|[2-5][0-9]{7})$/.test(number)||!Number.isSafeInteger(orderNumber)||!Number.isSafeInteger(totalCents))return null;
  const total=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(totalCents/100);
  return "https://wa.me/"+number+"?text="+encodeURIComponent(`Olá! Fiz o pedido #${orderNumber} pelo cardápio, no valor de ${total}.`);
}
