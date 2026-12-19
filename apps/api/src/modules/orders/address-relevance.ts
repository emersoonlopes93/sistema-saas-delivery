// Provider-independent matching. Postal codes can be outdated; locality and street cannot be silently substituted.
type Candidate = {
  street: string | null; number: string | null; neighborhood: string | null;
  city: string | null; state: string | null; zipCode: string | null;
  confidence: number; isConfirmableBuildingLevel: boolean;
};
type Context = { city?: string; state?: string; zipCode?: string };
const ignored = new Set(['rua', 'avenida', 'travessa', 'estrada', 'rodovia', 'praca', 'alameda', 'r', 'av', 'tv', 'dr', 'doutor', 'da', 'de', 'do', 'das', 'dos', 'e', 'brasil']);

export function normalizeAddressText(value?: string | null): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function streetKind(value?: string | null): string | undefined {
  const first = normalizeAddressText(value).split(' ')[0];
  return ({ r: 'rua', av: 'avenida', tv: 'travessa', rua: 'rua', avenida: 'avenida', travessa: 'travessa',
    estrada: 'estrada', rodovia: 'rodovia', alameda: 'alameda', praca: 'praca' } as Record<string, string>)[first];
}
function streetTokens(value?: string | null): string[] {
  return normalizeAddressText(value).split(' ').filter(token => token && !ignored.has(token));
}

export function matchesBuildingAddress(candidate: Candidate, address: { street: string; city: string; state?: string; number: string }): boolean {
  const expectedStreet = streetTokens(address.street).join(' ');
  const inputKind = streetKind(address.street);
  const candidateKind = streetKind(candidate.street);
  return candidate.isConfirmableBuildingLevel &&
    (!inputKind || !candidateKind || inputKind === candidateKind) &&
    Boolean(expectedStreet) && streetTokens(candidate.street).join(' ') === expectedStreet &&
    Boolean(normalizeAddressText(address.city)) && normalizeAddressText(candidate.city) === normalizeAddressText(address.city) &&
    (!address.state || normalizeAddressText(candidate.state) === normalizeAddressText(address.state)) &&
    normalizeAddressText(candidate.number) === normalizeAddressText(address.number) &&
    !['sn', 's n'].includes(normalizeAddressText(address.number));
}

export function rankAddressSuggestions<T extends Candidate>(
  candidates: T[], query: Context & { text: string }, localityHint?: Context,
): T[] {
  const postalOnly = /^\d{5}-?\d{3}$/.test(query.text.trim());
  const tokens = streetTokens(query.text).filter(token => !/^\d+$/.test(token));
  const explicitNumber = /(?:,\s*|\s)(\d{1,6}[a-z]?)\s*$/i.exec(query.text)?.[1]?.toLowerCase();
  return candidates.filter(candidate => {
    if (query.city && normalizeAddressText(candidate.city) !== normalizeAddressText(query.city)) return false;
    if (query.state && normalizeAddressText(candidate.state) !== normalizeAddressText(query.state)) return false;
    if (postalOnly) return candidate.zipCode === query.text.replace(/\D/g, '');
    const inputKind = streetKind(query.text);
    const candidateKind = streetKind(candidate.street);
    if (inputKind && candidateKind && inputKind !== candidateKind) return false;
    const street = streetTokens(candidate.street);
    if (street.length === 0 || tokens.length === 0) return false;
    const all = streetTokens([candidate.street, candidate.city, candidate.state, candidate.neighborhood].filter(Boolean).join(' '));
    const matches = (token: string, words: string[]) => words.some(word => word === token || (token.length >= 3 && word.startsWith(token)));
    return tokens.some(token => matches(token, street)) && tokens.every(token => matches(token, all)) &&
      (!explicitNumber || !candidate.number || candidate.number.toLowerCase() === explicitNumber);
  }).map((candidate, index) => ({
    candidate, index,
    score: (query.zipCode && candidate.zipCode === query.zipCode.replace(/\D/g, '') ? 4 : 0) +
      (localityHint?.city && normalizeAddressText(candidate.city) === normalizeAddressText(localityHint.city) ? 4 : 0) +
      (localityHint?.state && normalizeAddressText(candidate.state) === normalizeAddressText(localityHint.state) ? 1 : 0) +
      (explicitNumber && candidate.number?.toLowerCase() === explicitNumber ? 2 : 0) + candidate.confidence,
  })).sort((a, b) => b.score - a.score || a.index - b.index).map(row => row.candidate);
}

// Only used when postal data has been independently verified. Allow one spelling
// substitution in one long token, never a different street type or token count.
export function postalStreetMatches(candidate: string | null, expected: string): boolean {
  const kind = streetKind(candidate), targetKind = streetKind(expected);
  if (kind && targetKind && kind !== targetKind) return false;
  const a = streetTokens(candidate), b = streetTokens(expected);
  if (!a.length || a.length !== b.length) return false;
  let edits = 0;
  for (let i=0;i<a.length;i++) {
    if (a[i] === b[i]) continue;
    if (a[i].length < 6 || a[i].length !== b[i].length) return false;
    edits += [...a[i]].filter((ch,j)=>ch!==b[i][j]).length;
  }
  return edits <= 1;
}
export function samePostalLocality(candidate: Candidate, address: {city:string;state?:string;neighborhood:string}): boolean {
  return Boolean(address.state && candidate.state && normalizeAddressText(candidate.state)===normalizeAddressText(address.state)
    && normalizeAddressText(candidate.city)===normalizeAddressText(address.city)
    && normalizeAddressText(candidate.neighborhood) && normalizeAddressText(candidate.neighborhood)===normalizeAddressText(address.neighborhood));
}
