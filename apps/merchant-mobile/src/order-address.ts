export interface FormattedOrderAddress {
  primaryLine: string;
  secondaryLine: string;
  complementLine: string;
  cepLine: string;
  referenceLine: string;
  isProtected: boolean;
  isMissing: boolean;
}

const cleanText = (v: unknown): string =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))
    ? String(v).trim()
    : '';

const safeValue = (v: unknown): string => {
  const s = cleanText(v);
  return /^(?:[\s*•xX#-]+|null|undefined|N\/A)$/i.test(s) ? '' : s;
};

const norm = (v: string): string =>
  v
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const containsNormalized = (haystack: string, needle: string): boolean => {
  const key = norm(needle);
  return Boolean(key) && (` ${norm(haystack)} `).includes(` ${key} `);
};

const formatCep = (raw: string): string => {
  const digits = raw.replace(/\D/g, '');
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : raw;
};

/**
 * Normalizes delivery addresses from own storefront, 99Food, and iFood into clean
 * structured lines without duplicates, raw metadata, or invented missing fields.
 *
 * Example output:
 *   primaryLine:   "Rua Orlando Ramalho, 552"
 *   secondaryLine: "Balneário Itaguaí — Mongaguá/SP"
 *   cepLine:       "CEP: 11730-000"
 *   referenceLine: "Referência: Casa 1"
 */
export function formatOrderDeliveryAddressLines(
  address: Record<string, unknown> | null | undefined,
): FormattedOrderAddress {
  if (!address) {
    return {
      primaryLine: 'Endereço não informado',
      secondaryLine: '',
      complementLine: '',
      cepLine: '',
      referenceLine: '',
      isProtected: false,
      isMissing: true,
    };
  }

  const street = safeValue(address.street);
  const number = safeValue(address.number);
  const formatted = safeValue(address.formatted);
  const complement = safeValue(address.complement);
  const neighborhood = safeValue(address.neighborhood);
  const city = safeValue(address.city);
  const state = safeValue(address.state).toUpperCase();
  const rawCep = safeValue(address.zipCode);
  const reference = safeValue(address.reference);
  const protectedLabel = /endere[cç]o protegido/i.test(formatted);

  const seenParts: string[] = [];
  const markSeen = (v: string) => {
    if (v) seenParts.push(v);
  };
  const alreadySeen = (v: string) => containsNormalized(seenParts.join(' '), v);

  let primaryLine = '';
  if (street) {
    primaryLine = street;
    markSeen(street);
    if (number && !containsNormalized(primaryLine, number)) {
      primaryLine += `, ${number}`;
      markSeen(number);
    }
  } else if (formatted && !protectedLabel) {
    const fragments: string[] = [];
    for (const rawFrag of formatted.split(/\s*[•·]\s*/)) {
      const frag = safeValue(rawFrag);
      if (frag && !containsNormalized(fragments.join(' '), frag)) {
        fragments.push(frag);
      }
    }
    primaryLine = fragments.shift() ?? '';
    markSeen(primaryLine);
    // Keep remaining fragments strictly if structured fields are missing
    if (!neighborhood && !city && fragments.length > 0) {
      const rest: string[] = [];
      for (const f of fragments) {
        if (!alreadySeen(f)) {
          rest.push(f);
          markSeen(f);
        }
      }
      if (rest.length > 0) {
        const complementLine = complement && !alreadySeen(complement) ? complement : '';
        if (complementLine) markSeen(complementLine);
        const cepFormatted = rawCep ? formatCep(rawCep) : '';
        const cepLine =
          cepFormatted && !alreadySeen(rawCep) && !alreadySeen(cepFormatted)
            ? `CEP: ${cepFormatted}`
            : '';
        const referenceLine = reference && !alreadySeen(reference) ? `Referência: ${reference}` : '';
        return {
          primaryLine,
          secondaryLine: rest.join(' — '),
          complementLine,
          cepLine,
          referenceLine,
          isProtected: false,
          isMissing: false,
        };
      }
    }
  }

  let cityState = '';
  if (city && !alreadySeen(city)) {
    cityState = city;
    markSeen(city);
    if (state && !alreadySeen(state)) {
      cityState += `/${state}`;
      markSeen(state);
    }
  } else if (state && !alreadySeen(state)) {
    cityState = state;
    markSeen(state);
  }

  const secondaryParts: string[] = [];
  if (neighborhood && !alreadySeen(neighborhood)) {
    secondaryParts.push(neighborhood);
    markSeen(neighborhood);
  }
  if (cityState) secondaryParts.push(cityState);
  const secondaryLine = secondaryParts.join(' — ');

  const complementLine = complement && !alreadySeen(complement) ? complement : '';
  if (complementLine) markSeen(complementLine);

  const cepFormatted = rawCep ? formatCep(rawCep) : '';
  const cepLine =
    cepFormatted && !alreadySeen(rawCep) && !alreadySeen(cepFormatted)
      ? `CEP: ${cepFormatted}`
      : '';
  if (cepFormatted) markSeen(cepFormatted);

  const referenceLine = reference && !alreadySeen(reference) ? `Referência: ${reference}` : '';

  if (!primaryLine && !secondaryLine && !complementLine && !cepLine && !referenceLine) {
    const isProtected = address.privacyProtected === true || protectedLabel;
    return {
      primaryLine: isProtected
        ? 'Endereço protegido pela plataforma (privacidade)'
        : 'Endereço não informado',
      secondaryLine: '',
      complementLine: '',
      cepLine: '',
      referenceLine: '',
      isProtected,
      isMissing: !isProtected,
    };
  }

  return {
    primaryLine,
    secondaryLine,
    complementLine,
    cepLine,
    referenceLine,
    isProtected: false,
    isMissing: false,
  };
}

/** Single-line backwards-compatible formatter. Never lists raw provider metadata. */
export function formatOrderDeliveryAddress(
  address: Record<string, unknown> | null | undefined,
): string {
  const lines = formatOrderDeliveryAddressLines(address);
  return [
    lines.primaryLine,
    lines.complementLine,
    lines.secondaryLine,
    lines.cepLine,
    lines.referenceLine,
  ]
    .filter(Boolean)
    .join(' · ');
}
