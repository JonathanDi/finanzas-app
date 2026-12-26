// Parser de los correos de OnTop ("Your money is on its way"): cada envío de dólares → traslado o gasto por confirmar.
// Funciones puras, sin DOM ni red. Las usa bancolombia.js (clasificación del correo y bandeja). Ver ARCHITECTURE.md.
//
// Datos que se leen (texto del cuerpo; el asunto no sirve para distinguir los envíos):
//   "Amount sent 100.00 USD · Transaction fee 2.00 USD · Amount to be received 343000.00 COP ·
//    Transaction date 24/12/26 18:09 · Transaction order 1111111 · Bank name Bancolombia"
// La comisión va DENTRO de "Amount sent": pesos = (enviado − comisión) × tasa. La comisión y los pesos pueden faltar
// (envío a una llave): los pesos se completan al confirmar. El titular de la cuenta destino no se guarda.

import { parseUsdCents } from './model.js';

export const ONTOP_DOMAIN = 'getontop.com';
export const ONTOP_SENDER = `notifications@${ONTOP_DOMAIN}`;

const SEP = String.raw`[\s:*|]*`;
const field = (label, value) => new RegExp(label.replace(/ /g, String.raw`\s+`) + SEP + value, 'i');
const SENT_LABEL = /amount\s+sent/i;
const SENT_RE = field('amount sent', String.raw`([\d.,]*\d)\s*USD\b`);
const FEE_RE = field('transaction fee', String.raw`([\d.,]*\d)\s*USD\b`);
const COP_RE = field('amount to be received', String.raw`([\d.,]*\d)\s*COP\b`);
const DATE_RE = field('transaction date', String.raw`(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?:\s+(\d{1,2}):(\d{2}))?`);
const ORDER_RE = field('transaction order', String.raw`#?((?=[A-Z-]*\d)[A-Z0-9-]{4,})`);
// Solo bancos conocidos: con el campo vacío, lo que sigue en el texto es otra cosa.
const BANK_RE = field('bank name', String.raw`(?:banco\s+)?(bancolombia|nequi|daviplata|davivienda|bbva|nu\b|lulo|scotiabank|colpatria|falabella|itau|av villas|caja social|popular|occidente|bogot[aá])`);
const FAILED_RE = /transfer\s+needs\s+another\s+try|full\s+amount\s+is\s+already\s+back|didn.?t\s+make\s+it\s+this\s+time/i;

export const isOntopSender = (from) => {
  const m = /([\w.+-]+@[a-z0-9.-]+)/i.exec(String(from ?? ''));
  return Boolean(m) && m[1].toLowerCase() === ONTOP_SENDER;
};
export const isOntopDomain = (from) => /@(?:[\w-]+\.)*getontop\.com\b(?![.-])/i.test(String(from ?? ''));

/**
 * @param {string} text cuerpo del correo en texto plano
 * @returns {{ok:true, order:string, failed:boolean, usdCents:number, feeCents:number, cop:number|null, date:string|null,
 *   time:string|null, bank:string|null} | {ok:false, reason:'ignored'|'unrecognized'}}
 *   'ignored' = no es un envío; 'unrecognized' = trae "Amount sent" pero falta un dato indispensable.
 */
export function parseOntopEmail(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  const failed = FAILED_RE.test(flat);
  const hasAmount = SENT_LABEL.test(flat);
  const order = ORDER_RE.exec(flat)?.[1] || null;
  if (!hasAmount && !(failed && order)) return { ok: false, reason: 'ignored' };

  const usdCents = parseUsdCents(SENT_RE.exec(flat)?.[1]);
  const feeCents = parseUsdCents(FEE_RE.exec(flat)?.[1]);
  const d = DATE_RE.exec(flat);
  const date = d ? isoDate(d[1], d[2], d[3]) : null;
  if (!order || (!failed && (!usdCents || !date || feeCents >= usdCents))) return { ok: false, reason: 'unrecognized' };
  const cop = Math.round(parseUsdCents(COP_RE.exec(flat)?.[1]) / 100) || null;   // mismo formato que los dólares: 343000.00
  const bank = BANK_RE.exec(flat)?.[1] || null;
  return {
    ok: true, order, failed, usdCents, feeCents, cop, date, time: d?.[4] ? `${d[4].padStart(2, '0')}:${d[5]}` : null,
    bank: bank ? bank[0].toUpperCase() + bank.slice(1).toLowerCase() : null,
  };
}

function isoDate(d, m, y) {
  const iso = `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Entrada del buzón. El id sale de la orden: varios correos del mismo envío son una sola entrada (ver mergeOntopItem). */
export function ontopItem(parsed, { receivedAt }) {
  const { order, failed, usdCents, feeCents, cop, date, time, bank } = parsed;
  return {
    id: `ontop-${order}`, receivedAt, kind: 'ontop', failed, usdCents, feeCents, cop, date, time, bank,
    description: bank && !toBank({ bank }) ? `Envío desde OnTop a ${bank}` : 'Envío desde OnTop',
  };
}
export const toBank = (item) => item?.bank === 'Bancolombia';

/**
 * Une dos correos del mismo envío: manda el estado (en camino o fallido) del más reciente, y los datos que uno no trae
 * salen del otro. Devuelve `a` sin tocar si `b` no aporta nada.
 */
export function mergeOntopItem(a, b) {
  const [old, last] = String(b.receivedAt) > String(a.receivedAt) ? [a, b] : [b, a];
  const out = { ...last };
  for (const k of ['usdCents', 'feeCents', 'cop', 'date', 'time', 'bank']) out[k] = last[k] || old[k];
  if (!last.bank && old.bank) out.description = old.description;
  return JSON.stringify(out) === JSON.stringify(a) ? a : out;
}
