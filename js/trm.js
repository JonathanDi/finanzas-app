// TRM oficial (Superintendencia Financiera) desde datos abiertos de Colombia: gratis, sin llave y con
// CORS. Solo sirve de referencia para valorar en pesos el saldo en dólares; las conversiones guardan
// la tasa real que dio OnTop. Se guarda en localStorage (propio de cada dispositivo, no se sincroniza).

const KEY = 'finanzas.trm';
const URL_TRM = 'https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=3&$order=vigenciadesde%20DESC';
const TIMEOUT_MS = 10000;

let inflight = null;

/** {value:number, date:'YYYY-MM-DD', fetchedOn:'YYYY-MM-DD'} o null. */
export function cachedTrm() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && Number(v.value) > 0 ? v : null;
  } catch { return null; }
}

/**
 * TRM vigente hoy. Usa la guardada si ya se consultó hoy; si la red falla, devuelve la guardada (o null).
 * @param {string} today 'YYYY-MM-DD'
 */
export function getTrm(today) {
  const cached = cachedTrm();
  if (cached && cached.fetchedOn === today) return Promise.resolve(cached);
  if (!inflight) inflight = fetchTrm(today).finally(() => { inflight = null; });
  return inflight.then((fresh) => fresh || cached).catch(() => cached);
}

async function fetchTrm(today) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(URL_TRM, { signal: ctrl.signal, cache: 'no-cache' });
    if (!res.ok) return null;
    const rows = await res.json();
    // La TRM de mañana se publica hoy en la tarde: se toma la vigente hoy.
    const row = (Array.isArray(rows) ? rows : []).find((r) => String(r.vigenciadesde).slice(0, 10) <= today);
    const value = Number(row?.valor);
    if (!(value > 0)) return null;
    const out = { value, date: String(row.vigenciadesde).slice(0, 10), fetchedOn: today };
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch { /* sin almacenamiento */ }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/** Tasa COP por USD para valorar el saldo: la escrita a mano en Dólares (`usdRate`) o, si no hay, la TRM guardada. */
export function effectiveRate(settings) {
  const manual = Number(settings?.usdRate);
  if (manual > 0) return { value: manual, manual: true };
  const t = cachedTrm();
  return t ? { value: t.value, manual: false, date: t.date } : null;
}

const BY_DATE_KEY = 'finanzas.trmPorFecha';

/**
 * TRM vigente en una fecha pasada o de hoy ('YYYY-MM-DD'), para valorar en pesos un ingreso en dólares.
 * Usa la guardada de esa fecha; sin red devuelve la TRM más reciente guardada (approx:true) o null.
 */
export async function getTrmOn(date) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(BY_DATE_KEY) || '{}') || {}; } catch { /* sin almacenamiento */ }
  if (saved[date] > 0) return { value: saved[date], date };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const q = new URLSearchParams({ $where: `vigenciadesde <= '${date}T23:59:59'`, $order: 'vigenciadesde DESC', $limit: '1' });
    const res = await fetch(`https://www.datos.gov.co/resource/32sa-8pi3.json?${q}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(String(res.status));
    const value = Number((await res.json())[0]?.valor);
    if (!(value > 0)) throw new Error('sin TRM');
    saved[date] = value;
    try { localStorage.setItem(BY_DATE_KEY, JSON.stringify(Object.fromEntries(Object.entries(saved).slice(-400)))); } catch { /* sin almacenamiento */ }
    return { value, date };
  } catch {
    const c = cachedTrm();
    return c ? { value: c.value, date: c.date, approx: true } : null;
  } finally {
    clearTimeout(timer);
  }
}
