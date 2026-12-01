// Utilidades de formato compartidas (es-CO, COP).

const LOCALE = 'es-CO';
const cop = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const usdFmt = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num2 = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/* Modo privacidad: con él activo todo monto en pesos o dólares se muestra como ••••. Lo activa
   app.js (se guarda en este dispositivo) y la vista se redibuja al cambiarlo. */
let masked = false;
const MASK = '••••';
export function setPrivacy(on) { masked = Boolean(on); }
export function isPrivacyOn() { return masked; }

/** $ 1.234.567 */
export function money(n) { if (masked) return `$ ${MASK}`; return cop.format(Math.round(n || 0)).replace(/ /g, ' '); }

/** Compacto para gráficas y tarjetas: $1,2 M · $350 mil · $17 mil */
export function moneyShort(n) {
  if (masked) return `$${MASK}`;
  const v = Math.round(n || 0);
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} M`;
  if (a >= 1_000) return `${sign}$${Math.round(a / 1_000).toLocaleString(LOCALE)} mil`;
  return `${sign}$${a}`;
}

export function number(n) { return num.format(Math.round(n || 0)); }

/** Centavos de USD → 'US$ 2.500,50' */
export function usd(cents) { return masked ? `US$ ${MASK}` : usdFmt.format(Math.round(cents || 0) / 100).replace(/ /g, ' '); }

/** Centavos de USD → '2.500,50' (para inputs; se vuelve a leer con parseUsdCents) */
export function usdPlain(cents) { return cents ? num2.format(cents / 100) : ''; }

/** Tasa COP por USD → '$ 3.495,77' */
export function fxRate(r) { return Number.isFinite(r) && r > 0 ? `$ ${num2.format(r)}` : '—'; }

/** 0.873 → "87 %" */
export function pct(ratio, digits = 0) {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`;
}

/** 'YYYY-MM' → 'noviembre 2026' */
export function monthLabel(month, short = false) {
  const [y, m] = month.split('-').map(Number);
  return `${(short ? MONTHS_SHORT : MONTHS)[m - 1]} ${short ? String(y).slice(2) : y}`;
}

/** 'YYYY-MM-DD' → 'sáb 22 nov' */
export function dateLabel(dateStr) {
  const d = parseDate(dateStr);
  return `${WEEKDAYS[d.getDay()].toLowerCase()} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/** 'YYYY-MM-DD' → Date local (sin desfase UTC) */
export function parseDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** Suma n meses a 'YYYY-MM' */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Lista de meses terminando en endMonth (inclusive), en orden cronológico */
export function monthRange(endMonth, count) {
  return Array.from({ length: count }, (_, i) => addMonths(endMonth, i - count + 1));
}

/** Escapa texto para insertar en innerHTML */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
