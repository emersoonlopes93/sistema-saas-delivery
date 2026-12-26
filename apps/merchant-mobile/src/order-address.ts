/** Render only known, user-facing address fields. Never list raw provider metadata. */
export function formatOrderDeliveryAddress(address: Record<string, unknown> | null | undefined): string {
  if (!address) return 'Endereço não informado';
  const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' && Number.isFinite(v) ? String(v).trim() : '';
  const safe = (v: unknown) => {
    const s=text(v);
    return /^(?:[\s*•xX#-]+|null|undefined|N\/A)$/i.test(s) ? '' : s;
  };
  const normalize = (v: string) => v.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const parts: string[]=[];
  const contains = (value: string) => {
    const key=normalize(value);
    return !!key && (' '+normalize(parts.join(' '))+' ').includes(' '+key+' ');
  };
  const add = (value: unknown, label='') => {
    const s=safe(value);
    if (s && !contains(s)) parts.push(label+s);
  };
  const street=safe(address.street), number=safe(address.number), formatted=safe(address.formatted);
  const protectedLabel=/endere[cç]o protegido/i.test(formatted);
  if(street) {
    add(street);
    if (number && !contains(number)) parts[0]+=', '+number;
  } else if (formatted && !protectedLabel) {
    // Provider strings can contain repeated components separated by bullets.
    for(const fragment of formatted.split(/\s*[•·]\s*/)) add(fragment);
  }
  add(address.complement);
  add(address.neighborhood);
  add(address.city);
  add(address.state);
  const cep=safe(address.zipCode);
  if(cep) {
    const digits=cep.replace(/\D/g,'');
    const formattedCep=digits.length===8?digits.slice(0,5)+'-'+digits.slice(5):cep;
    if (!contains(cep) && !contains(formattedCep)) add(formattedCep,'CEP ');
  }
  add(address.reference,'Referência: ');
  return parts.join(' · ') || (address.privacyProtected===true || protectedLabel ? 'Endereço protegido pela plataforma (privacidade)' : 'Endereço não informado');
}
