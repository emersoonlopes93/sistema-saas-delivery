/** Inclusive provider range for complete calendar days in the store's IANA zone. */
export function releaseReportDayRange(from: string, to: string, timeZone: string) {
  const midnight = (day: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Data inválida');
    const base = Date.parse(`${day}T00:00:00Z`);
    if (!Number.isFinite(base) || new Date(base).toISOString().slice(0,10) !== day) throw new Error('Data inválida');
    const formatter = new Intl.DateTimeFormat('en-CA', {timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    let instant = base;
    for (let pass=0;pass<3;pass++) {
      const p = Object.fromEntries(formatter.formatToParts(instant).map(item=>[item.type,item.value]));
      instant += base-Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day),Number(p.hour),Number(p.minute),Number(p.second));
    }
    const check=Object.fromEntries(formatter.formatToParts(instant).map(item=>[item.type,item.value]));
    if(`${check.year}-${check.month}-${check.day}`!==day || check.hour!=='00' || check.minute!=='00')throw new Error('Início do dia não representável neste fuso');
    return instant;
  };
  const start = midnight(from);
  midnight(to);
  const nextDay = new Date(Date.parse(`${to}T00:00:00Z`)+86400000).toISOString().slice(0,10);
  const endExclusive = midnight(nextDay);
  if (endExclusive<=start || endExclusive-start>31*86400000) throw new Error('Selecione até 31 dias');
  return {from:new Date(start).toISOString(),to:new Date(endExclusive-1).toISOString()};
}

export function releaseReportDateLabel(instant: string, timeZone='America/Sao_Paulo') {
  return new Intl.DateTimeFormat('pt-BR',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(instant));
}
