// Parser de las notificaciones por correo de Bancolombia ("Alertas y Notificaciones") y su conversión a movimiento.
// Funciones puras, sin DOM ni red: las usa la app y el script que lee el buzón. Ver ARCHITECTURE.md.
//
// Formatos reconocidos (la frase útil empieza en "Bancolombia:"):
//   QR       "…pagaste $16,200.00 por codigo QR desde tu cuenta *1234 a la llave 0011223344 el 11/12/2026 a las 20:56."
//   Tarjeta  "…Compraste $271.215,00 en EXITO WOW VILLAMAYOR con tu T.Deb *5678, el 06/12/2026 a las 18:06."
//   Transf.  "…Transferiste $50,000.00 desde tu cuenta *1234 a la cuenta *9876543210 el 11/12/26 a las 20:56."
//   Recibido "…Recibiste un Pago de Prueba por $ 50,000.00 en tu cuenta *1234 el 11/12/26 a las 20:56."
// Los avisos que no son movimientos (inscribir una cuenta, cambiar la clave…) devuelven reason 'ignored', salvo que
// mencionen dinero. Todo lo demás (retiros, otros abonos…) devuelve {ok:false, reason:'unrecognized'}: nunca se inventa un
// movimiento a partir de un texto que no se entiende.

import { TX, USD, ONTOP, createTransaction, accountName, accountOf, ACCOUNT_IDS } from './model.js';
import { normalize, suggestCategory } from './categorizer.js';
import { ONTOP_DOMAIN, isOntopDomain, isOntopSender, parseOntopEmail, ontopItem, mergeOntopItem, toBank } from './ontop.js';

export const SENDER_DOMAIN = 'notificacionesbancolombia.com';
export const MAIL_TAG = 'bancolombia';
export const mailTxId = (messageId) => `mail:${messageId}`;
const SUGGEST_TRUST = 0.5;
export const TRANSFER_CATEGORY = 'transferencia';   // la misma que usa "Nuevo movimiento → Traslado"

/**
 * Monto de un correo de Bancolombia → pesos enteros. Acepta "16,200.00" (coma de miles), "271.215,00" (punto de
 * miles), "1.200", "1,200", "5000". El último separador es decimal solo si le siguen exactamente 2 dígitos.
 * @param {string} raw
 * @returns {number|null} null si no es un monto válido o es cero
 */
export function parseCopAmount(raw) {
  const s = String(raw ?? '').replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  let intPart = s;
  let decPart = '';
  if (last >= 0 && s.length - last - 1 === 2) {
    intPart = s.slice(0, last);
    decPart = s.slice(last + 1);
  }
  const digits = intPart.replace(/[.,]/g, '');
  if (!digits) return null;
  const n = Math.round(Number(`${digits}.${decPart || '0'}`));
  return Number.isFinite(n) && n > 0 ? n : null;
}

const isoDate = (d, m, y) => {
  const dt = new Date(Date.UTC(+y, +m - 1, +d));
  if (dt.getUTCFullYear() !== +y || dt.getUTCMonth() !== +m - 1 || dt.getUTCDate() !== +d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-/.])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());

const WHEN = String.raw`(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s+a\s+las\s+(\d{1,2}):(\d{2})`;
const QR_RE = new RegExp(String.raw`pagaste\s+\$\s*([\d.,]+)\s+por\s+c[oó]digo\s+QR\s+desde\s+tu\s+cuenta\s+\*(\d+)\s+a\s+la\s+llave\s+(\S+?)\s+el\s+${WHEN}`, 'i');
const TRANSFER_RE = new RegExp(String.raw`transferiste\s+\$\s*([\d.,]+)\s+desde\s+tu\s+cuenta\s+\*(\d+)\s+a\s+la\s+cuenta\s+\*(\d+)\s+el\s+${WHEN}`, 'i');
// "Recibiste un <concepto o quien paga> por $ …": la frase del medio se guarda tal cual, sin asumir cuál de los dos es.
const RECEIVED_RE = new RegExp(String.raw`recibiste\s+(?:una?\s+)?([^$]{1,120}?)\s+por\s+\$\s*([\d.,]+)\s+en\s+tu\s+cuenta\s+\*(\d+)\s+el\s+${WHEN}`, 'i');
// Avisos de seguridad: no son movimientos. Solo se ignoran si el correo no menciona dinero (MONEY_RE).
const MONEY_RE = /\$|\b(?:COP|USD)\b|\d\s*(?:de\s+)?pesos\b/i;
const LISTO = String.raw`^Bancolombia:\s*Listo[.,]\s*`;
const NOTICE_RES = [
  /cuenta\s+de\s+un\s+tercero/i,
  /como\s+nos\s+lo\s+pediste.*clave\s+principal/i,
  new RegExp(String.raw`${LISTO}cambiaste\s+tu\s+clave`, 'i'),
  new RegExp(String.raw`${LISTO}\S+\s+inscribiste\s+al\s+servicio\s+de\s`, 'i'),
  // "Listo. <verbo> tu <dato> por <canal> el <fecha>. ¿No fuiste tú?": sin cifras antes de la fecha.
  new RegExp(String.raw`${LISTO}\S+\s+tu\s+[^\d]{1,120}?\s+por\s+[^\d]{1,80}?\s+el\s+${WHEN}[^\d]{0,12}?no\s+fuiste\s+t[uú]`, 'i'),
];
const CARD_RE = new RegExp(String.raw`compraste\s+\$\s*([\d.,]+)\s+en\s+(.+?)\s+con\s+tu\s+T\.\s*(Deb|Cred)\s+\*(\d+)\s*,?\s+el\s+${WHEN}`, 'i');

/**
 * Extrae el movimiento de un correo de Bancolombia (texto plano del cuerpo; el HTML ya convertido a texto).
 * @param {string} text
 * @returns {{ok:true, kind:'qr'|'card'|'transfer'|'received', instrument:'account'|'debit'|'credit', amount:number, date:string,
 *   time:string, accountMask:string, destMask:string|null, merchant:string|null, llave:string|null, description:string}
 *   | {ok:false, reason:'unrecognized'|'ignored'|'bad-amount'|'bad-date'}}
 */
export function parseBancolombiaEmail(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ');   // \s ya cubre espacios duros y saltos de línea
  const at = flat.search(/Bancolombia:/i);
  if (at < 0) return { ok: false, reason: 'unrecognized' };
  const body = flat.slice(at);

  const m = QR_RE.exec(body);
  if (m) {
    const [, rawAmount, mask, llave, d, mo, y, hh, mm] = m;
    return finish({ kind: 'qr', instrument: 'account', rawAmount, mask, merchant: null, llave, d, mo, y, hh, mm,
      description: `QR a llave ${llave}` });
  }
  const t = TRANSFER_RE.exec(body);
  if (t) {
    const [, rawAmount, mask, destMask, d, mo, y, hh, mm] = t;
    return finish({ kind: 'transfer', instrument: 'account', rawAmount, mask, destMask, merchant: null, llave: null, d, mo, y, hh, mm,
      description: `Transferencia a cuenta *${destMask}` });
  }
  const c = CARD_RE.exec(body);
  if (c) {
    const [, rawAmount, merchantRaw, type, mask, d, mo, y, hh, mm] = c;
    const merchant = titleCase(merchantRaw.trim());
    return finish({ kind: 'card', instrument: /^cred/i.test(type) ? 'credit' : 'debit', rawAmount, mask, merchant,
      llave: null, d, mo, y, hh, mm, description: merchant });
  }
  const r = RECEIVED_RE.exec(body);
  if (r) {
    const [, what, rawAmount, mask, d, mo, y, hh, mm] = r;
    const from = what.trim();
    return finish({ kind: 'received', instrument: 'account', rawAmount, mask, merchant: from, llave: null, d, mo, y, hh, mm,
      description: from[0].toUpperCase() + from.slice(1) });
  }
  return { ok: false, reason: !MONEY_RE.test(flat) && NOTICE_RES.some((re) => re.test(body)) ? 'ignored' : 'unrecognized' };
}

function finish({ kind, instrument, rawAmount, mask, destMask = null, merchant, llave, d, mo, y, hh, mm, description }) {
  const amount = parseCopAmount(rawAmount);
  if (!amount) return { ok: false, reason: 'bad-amount' };
  const date = isoDate(d, mo, y.length === 2 ? `20${y}` : y);
  if (!date || +hh > 23 || +mm > 59) return { ok: false, reason: 'bad-date' };
  return { ok: true, kind, instrument, amount, date, time: `${String(hh).padStart(2, '0')}:${mm}`,
    accountMask: mask, destMask, merchant, llave, description };
}

/** Etiqueta con la que se recuerda a quién se pagó (llave o comercio), para repetir la categoría la próxima vez. */
export function counterpartyTag(parsed) {
  if (parsed.llave) return `llave:${parsed.llave}`;
  if (parsed.destMask) return `cuenta:${parsed.destMask}`;
  const key = normalize(parsed.merchant || '').replace(/ /g, '-');
  return key ? `${parsed.kind === 'received' ? 'origen' : 'comercio'}:${key}` : null;
}

/** El nombre que le pusiste la última vez a esa llave o cuenta (los comercios ya traen el suyo en el correo). */
function rememberedName(tag, type, transactions) {
  if (!/^(llave|cuenta):/.test(tag || '')) return null;
  return transactions
    .filter((t) => !t.deleted && t.type === type && (t.tags || []).includes(tag) && t.description && !/^(QR a llave|Transferencia a cuenta) /.test(t.description))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)))[0]?.description || null;
}

/**
 * Borrador de movimiento a partir de un correo reconocido (la app lo muestra para que lo confirmes). El id sale del
 * mensaje de Gmail: confirmar o descartar dos veces el mismo correo no genera otro movimiento. La descripción es la
 * del correo y la editas al confirmar. Categoría: la del último movimiento con la misma llave/comercio/cuenta; si no,
 * keywords del comercio; si no, "otros". Una transferencia a una cuenta tuya (`accountMap`: últimos dígitos →
 * cuenta, p. ej. {'1234': 'nequi'}) es un traslado entre tus cuentas, no un gasto.
 * @param {ReturnType<typeof parseBancolombiaEmail>} parsed
 * @param {{messageId:string, categories?:object[], transactions?:object[], accountMap?:Record<string,string>}} ctx
 * @returns {{ok:true, tx:object} | {ok:false, reason:string}}
 */
export function emailToTransaction(parsed, { messageId, categories = [], transactions = [], accountMap = {} } = {}) {
  if (!parsed?.ok) return { ok: false, reason: parsed?.reason || 'unrecognized' };
  if (!messageId) return { ok: false, reason: 'no-message-id' };
  // Una compra con tarjeta de crédito no sale del banco: es deuda, y la app aún no la modela.
  if (parsed.instrument === 'credit') return { ok: false, reason: 'credit-card' };

  const own = parsed.destMask
    ? Object.entries(accountMap || {}).find(([tail, id]) => tail && parsed.destMask.endsWith(String(tail)) && ACCOUNT_IDS.includes(id) && id !== 'bank')
    : null;
  if (own) {
    return { ok: true, tx: createTransaction({
      id: mailTxId(messageId),
      type: TX.TRANSFER,
      amount: parsed.amount,
      date: parsed.date,
      accountId: 'bank',
      toAccountId: own[1],
      categoryId: TRANSFER_CATEGORY,
      description: `Traslado a ${accountName(own[1])}`,
      tags: [MAIL_TAG],
    }) };
  }

  // Plata que llegó al Banco: ingreso. Si venía de OnTop, en la bandeja se marca como traslado (el salario ya se contó).
  const type = parsed.kind === 'received' ? TX.INCOME : TX.EXPENSE;
  const tag = counterpartyTag(parsed);
  const prev = tag && transactions
    .filter((t) => !t.deleted && t.type === type && (t.tags || []).includes(tag))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  let categoryId = prev?.categoryId || null;
  if (!categoryId && parsed.merchant) {
    // Llaves y cuentas son números: normalize() los descarta, así que solo se sugiere por texto para comercios.
    const sg = suggestCategory(parsed.description, { categories, transactions, type });
    if (sg.categoryId && sg.confidence >= SUGGEST_TRUST) categoryId = sg.categoryId;
  }
  const tx = createTransaction({
    id: mailTxId(messageId),
    type,
    amount: parsed.amount,
    date: parsed.date,
    accountId: 'bank',
    categoryId: categoryId || (type === TX.INCOME ? 'otros-ingresos' : 'otros'),
    description: rememberedName(tag, type, transactions) || parsed.description,
    tags: [MAIL_TAG, ...(tag ? [tag] : [])],
  });
  return { ok: true, tx };
}

/** ¿El remitente es de Bancolombia? Cubre ayn., an. y cualquier subdominio de notificacionesbancolombia.com. */
export function isBancolombiaSender(from) {
  const m = /@([a-z0-9.-]+)/i.exec(String(from ?? ''));
  if (!m) return false;
  const host = m[1].toLowerCase();
  return host === SENDER_DOMAIN || host.endsWith(`.${SENDER_DOMAIN}`);
}

// ───────────────────────── Buzón (bancolombia-pending.json) ─────────────────────────
// Un workflow de GitHub Actions en el repositorio privado lee Gmail cada cierto tiempo, pasa cada correo por
// parseBancolombiaEmail y deja aquí SOLO los campos extraídos (nunca el cuerpo del correo). La app lo lee al
// sincronizar, la guarda en el dispositivo y la bandeja ofrece cada pago para confirmarlo. Forma del archivo:
//   {app:'finanzas-inbox', version:1, updatedAt, items:[{id, receivedAt, kind, instrument, amount, date, time,
//    accountMask, merchant, llave, description}], unrecognized:[{id, receivedAt, reason}]}
// `id` = identificador estable del mensaje en Gmail (X-GM-MSGID); en un envío de OnTop, `ontop-<orden>` (ver ontop.js).
// Lo que no es un pago del Banco (kind 'received' y 'ontop') trae los pesos en `cop` y no en `amount`: una versión de la app
// anterior a la v32 no los entiende y, sin `amount`, los salta en vez de proponerlos como gasto del Banco.

export const INBOX_FILE = 'bancolombia-pending.json';
const QUIET_REASONS = new Set(['ignored', 'credit-card', 'manual']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Ruta del buzón: junto al archivo de datos (misma carpeta que `syncPath`). */
export function inboxPathFor(syncPath = 'finanzas.json') {
  const i = String(syncPath).lastIndexOf('/');
  return (i >= 0 ? String(syncPath).slice(0, i + 1) : '') + INBOX_FILE;
}

/** Entrada del buzón para un correo ya parseado y reconocido. */
export function inboxItem(parsed, { messageId, receivedAt }) {
  const { kind, instrument, amount, date, time, accountMask, destMask = null, merchant, llave, description } = parsed;
  return { id: String(messageId), receivedAt, kind, instrument, ...(kind === 'received' ? { cop: amount } : { amount }), date, time, accountMask, destMask, merchant, llave, description };
}

/**
 * Pendientes por confirmar a partir del buzón: borradores de movimiento (sin guardar). Salta lo que ya existe (aunque
 * esté borrado: descartar un pendiente no lo hace volver), lo que no valida, las compras con tarjeta de crédito y lo
 * que ya registraste a mano: un movimiento tuyo del Banco (no importado) con el mismo tipo, monto y fecha cuenta como ese pago
 * (cada uno de los tuyos tapa un solo correo). Los de la misma tanda cuentan como historial para categorizar.
 * Envíos de OnTop: borrador {source:'ontop', type:'transfer'|'expense'|null, accountId:'ontop', usdCents, feeCents, amount (0 =
 * falta)…}, que se guarda con buildOntopRecord. Lo tapa un movimiento en dólares tuyo (ver sameSend). Plata recibida en el Banco:
 * la tapa un ingreso o traslado tuyo al Banco, o el envío de OnTop que la originó, registrado o pendiente (ver sameArrival).
 * Los pesos de un traslado al Banco son los que dice Bancolombia, no los que anunció OnTop: un envío pendiente toma ese monto
 * (`announced` = lo anunciado, si cambió) y, si el traslado ya estaba registrado con otro, sale en `adjust` para ofrecer corregirlo.
 * `returned`: ids de envíos ya registrados que OnTop devolvió.
 * @param {object} inbox contenido de bancolombia-pending.json
 * @param {{existingIds?:Set<string>, categories?:object[], transactions?:object[], usd?:object[], accountMap?:object}} ctx
 * @returns {{txs:object[], skipped:number, matched:number, returned:string[],
 *   adjust:{id:string, moveId:string, cop:number, date:string, description:string}[]}} `adjust[].id` = id del correo de Bancolombia
 */
export function inboxToTransactions(inbox, { existingIds = new Set(), categories = [], transactions = [], usd = [], accountMap = {} } = {}) {
  const items = Array.isArray(inbox?.items) ? inbox.items : [];
  const history = [...transactions];
  // Los pagos del correo salen del Banco: un gasto en Efectivo, Nequi u OnTop del mismo monto es otro pago.
  const manual = transactions.filter((t) => !t.deleted && !/^(mail|gmf):/.test(String(t.id))
    && !t.usdMoveId && !(t.usdCents > 0));
  const moves = usd.filter((m) => !m.deleted && m.kind !== USD.IN);
  const sends = moves.filter((m) => !String(m.id).startsWith(mailTxId('ontop-')));   // los que registraste sin el correo de OnTop
  const arrivals = moves.filter((m) => !m.expenseCategoryId && accountOf(m) === 'bank');
  const returned = [];
  const adjust = [];
  const txs = [];
  let skipped = 0;
  let matched = 0;
  // Primero los envíos de OnTop: un pendiente también tapa la plata que llegó al Banco.
  const rank = (x) => (x?.kind === 'ontop' ? 0 : 1);
  const ordered = [...items].sort((a, b) => rank(a) - rank(b) || String(a?.date).localeCompare(String(b?.date)) || String(a?.time).localeCompare(String(b?.time)));
  let landed = null;   // correo recibido → traslado de OnTop del que es la llegada
  for (const raw of ordered) {
    if (raw?.kind === 'ontop') {
      const id = mailTxId(raw.id);
      if (raw.failed && moves.some((m) => m.id === id)) returned.push(id);
      if (raw.failed || existingIds.has(id) || !(raw.usdCents > 0) || !DATE_RE.test(String(raw.date))) { skipped++; continue; }
      if (take(sends, (m) => sameSend(raw, m), raw.date)) { matched++; continue; }
      const draft = ontopDraft(raw, id);
      txs.push(draft);
      if (draft.type !== TX.EXPENSE && draft.amount) arrivals.push({ id, cop: draft.amount, date: draft.date, draft });
      continue;
    }
    const it = raw?.kind === 'received' ? { ...raw, amount: raw.cop } : raw;
    const valid = it && typeof it === 'object' && it.id && Number.isInteger(it.amount) && it.amount > 0
      && DATE_RE.test(String(it.date)) && typeof it.description === 'string' && it.description.trim();
    if (!valid || existingIds.has(mailTxId(it.id))) { skipped++; continue; }
    const r = emailToTransaction({ ok: true, ...it }, { messageId: it.id, categories, transactions: history, accountMap });
    if (!r.ok) { skipped++; continue; }
    const received = it.kind === 'received';
    landed ||= pairArrivals(items.filter((x) => x?.kind === 'received' && Number.isInteger(x.cop) && DATE_RE.test(String(x.date)) && !existingIds.has(mailTxId(x.id))), arrivals);
    const send = received && landed.get(it.id);
    if (send) {
      matched++;
      if (Math.abs(send.cop - it.amount) <= 1) continue;   // solo es el redondeo de los centavos
      if (send.draft) Object.assign(send.draft, { amount: it.amount, announced: send.cop });
      else adjust.push({ id: r.tx.id, moveId: send.id, cop: it.amount, date: r.tx.date, description: r.tx.description });
      continue;
    }
    const same = (t) => (received && t.type === TX.TRANSFER ? t.toAccountId === 'bank' : t.type === r.tx.type && accountOf(t) === 'bank');
    if (take(manual, (t) => same(t) && t.amount === r.tx.amount && t.date === r.tx.date, r.tx.date)
      || (received && take(manual, (t) => same(t) && t.date === r.tx.date && closeCop(t.amount, r.tx.amount), r.tx.date))) { matched++; continue; }
    txs.push(r.tx);
    history.push(r.tx);
    existingIds.add(r.tx.id);
  }
  txs.sort((a, b) => a.date.localeCompare(b.date));
  return { txs, skipped, matched, returned, adjust };
}

const dayGap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/** Saca de `list` el que cumple `test` con la fecha más cercana. Cada registro tapa un solo correo. */
function take(list, test, date) {
  const best = list.filter(test).sort((a, b) => dayGap(a.date, date) - dayGap(b.date, date))[0];
  if (best) list.splice(list.indexOf(best), 1);
  return best;
}

/**
 * Lo que llega al Banco puede variar unos pesos frente a lo que anunció OnTop. Hasta 100, y nunca más del 0,5 %: en un monto
 * pequeño, 100 pesos ya es otra plata.
 */
const ARRIVAL_TOLERANCE = 100;
const closeCop = (a, b) => Math.abs(a - b) <= Math.max(1, Math.min(ARRIVAL_TOLERANCE, b * 0.005));

/** Empareja cada correo recibido con su traslado: primero los montos más parecidos y luego las fechas; cada uno se usa una vez. */
function pairArrivals(received, arrivals) {
  const pairs = received.flatMap((it) => arrivals.filter((m) => sameArrival({ amount: it.cop, date: it.date }, m)).map((m) => ({ it, m })));
  const diff = ({ it, m }) => Math.abs(m.cop - it.cop);
  pairs.sort((a, b) => diff(a) - diff(b) || dayGap(a.it.date, a.m.date) - dayGap(b.it.date, b.m.date));
  const out = new Map();
  const used = new Set();
  for (const { it, m } of pairs) if (!out.has(it.id) && !used.has(m)) { out.set(it.id, m); used.add(m); }
  return out;
}

/**
 * ¿El movimiento en dólares `m` es este envío de OnTop? Mismos pesos (±1) con ≤ 5 días de diferencia, o mismos dólares con
 * ≤ 3 días (si se conocen los pesos de los dos, que no difieran más de 5 %: a mano se suelen estimar con la TRM).
 */
export const sameSend = (item, m) => {
  const gap = dayGap(item.date, m.date);
  const diff = item.cop > 0 && m.cop > 0 ? Math.abs(m.cop - item.cop) : null;
  // Pesos casi iguales (anotaste los que llegaron): además los dólares deben ser parecidos.
  const near = diff !== null && gap <= 3 && closeCop(m.cop, item.cop) && Math.abs(m.cents - item.usdCents) <= item.usdCents * 0.05;
  return (gap <= 5 && diff !== null && diff <= 1) || near || (gap <= 3 && m.cents === item.usdCents && (diff === null || diff <= item.cop * 0.05));
};

/** ¿La plata recibida en el Banco (`tx`) es la llegada del traslado de OnTop `m`? Mismos pesos ±1 con
 * ≤ 5 días de diferencia, o casi iguales (closeCop) si llegó entre el día anterior y 3 días después del envío. */
export const sameArrival = (tx, m) => {
  if (!(m.cop > 0)) return false;
  const days = (Date.parse(tx.date) - Date.parse(m.date)) / 86400000;
  return (Math.abs(m.cop - tx.amount) <= 1 && Math.abs(days) <= 5) || (closeCop(m.cop, tx.amount) && days >= -1 && days <= 3);
};

/**
 * Borrador de un envío de OnTop: traslado al Banco si va a Bancolombia; a otro banco (puede ser de otra persona), gasto.
 * Sin banco (envío a una llave) no se sabe: `type` null, y la bandeja obliga a elegir.
 */
function ontopDraft(it, id) {
  const transfer = toBank(it);
  return {
    id, source: 'ontop', type: transfer ? TX.TRANSFER : it.bank ? TX.EXPENSE : null, accountId: ONTOP.id, toAccountId: transfer ? 'bank' : null,
    usdCents: it.usdCents, feeCents: it.feeCents || 0, amount: it.cop || 0, date: it.date,
    description: transfer ? `${ONTOP.name} → ${accountName('bank')}` : it.description, categoryId: 'otros', deleted: false,
  };
}

// ───────────────────────── Lectura del buzón de Gmail (lógica pura del workflow) ─────────────────────────

/**
 * ¿El correo realmente viene de `domain` (Bancolombia u OnTop)? El encabezado From se falsifica con facilidad; Gmail deja su veredicto
 * en Authentication-Results. Se exige dmarc=pass, o dkim=pass firmado por ese dominio. Sin esto, cualquiera
 * podría mandarte un "Bancolombia: Compraste…" y meterte un gasto.
 */
export function senderAuthenticated(authResults, domain = SENDER_DOMAIN) {
  const h = String(authResults ?? '').toLowerCase();
  // El dominio exacto o un subdominio suyo: "otro-dominio.com" o "dominio.com.otro" no sirven.
  const dom = String.raw`(?:[\w-]+\.)*${domain.replace(/\./g, '\\.')}(?![\w-]|\.\w)`;
  if (new RegExp(String.raw`dmarc=pass[^;]*header\.from=${dom}`).test(h)) return true;
  return new RegExp(String.raw`dkim=pass[^;]*header\.(?:d|i)=(?:[^\s;@]*@)?${dom}`).test(h);
}

/**
 * Clasifica un correo del buzón: entrada para `items`, o `unrecognized` con el motivo.
 * Motivos: 'sender' (no es de Bancolombia), 'auth' (no pasa la autenticación), 'credit-card' y los del parser.
 * @param {{id:string|number, from:string, authResults?:string, text:string, receivedAt:string}} mail
 * @returns {{kind:'item', item:object} | {kind:'unrecognized', entry:{id:string, receivedAt:string, reason:string}}}
 */
export function classifyMail({ id, from, authResults, text, receivedAt }) {
  const bad = (reason) => ({ kind: 'unrecognized', entry: { id: String(id), receivedAt, reason } });
  if (isOntopDomain(from)) {
    // OnTop manda muchos correos que no son envíos: se ignoran. Solo alarma uno con "Amount sent" que no se pueda leer.
    const p = isOntopSender(from) ? parseOntopEmail(text) : { ok: false, reason: 'ignored' };
    if (p.reason === 'ignored') return bad('ignored');
    if (!senderAuthenticated(authResults, ONTOP_DOMAIN)) return bad('auth');
    return p.ok ? { kind: 'item', item: ontopItem(p, { receivedAt }) } : bad(p.reason);
  }
  if (!isBancolombiaSender(from)) return bad('sender');
  if (!senderAuthenticated(authResults)) return bad('auth');
  const parsed = parseBancolombiaEmail(text);
  if (!parsed.ok) return bad(parsed.reason);
  if (parsed.instrument === 'credit') return bad('credit-card');
  return { kind: 'item', item: inboxItem(parsed, { messageId: id, receivedAt }) };
}

/**
 * Suma lo recién leído al buzón anterior. `addedUnrecognized` cuenta solo lo que merece una alarma (no los avisos
 * ignorados, las tarjetas de crédito ni lo ya registrado a mano). Deduplica por id y poda lo más viejo de `keepDays` (el buzón solo
 * necesita cubrir la ventana de lectura; los movimientos ya creados quedan en la app).
 * @returns {{inbox:object, added:number, addedUnrecognized:number, changed:boolean}}
 */
export function mergeInbox(prev, { items = [], unrecognized = [] }, nowIso, keepDays = 30) {
  const cutoff = new Date(new Date(nowIso).getTime() - keepDays * 86400000).toISOString();
  const keep = (list) => (Array.isArray(list) ? list : []).filter((x) => x && x.id && String(x.receivedAt) >= cutoff);
  const oldItems = keep(prev?.items);
  // Un envío de OnTop llega en varios correos con el mismo id (la orden): se unen en una sola entrada.
  let updated = false;
  const joinOntop = (list, it) => {
    const at = list.findIndex((x) => x.kind === 'ontop' && String(x.id) === String(it.id));
    if (at < 0) return false;
    const joined = mergeOntopItem(list[at], it);
    if (joined !== list[at]) { list[at] = joined; updated = true; }
    return true;
  };
  // Un correo que antes no se entendía y ahora sí (el parser mejoró) sale de "no reconocidos" y entra como ítem.
  const nowItems = new Set(items.map((x) => String(x.id)));
  const oldUnr = keep(prev?.unrecognized).filter((u) => u.reason === 'manual' || !nowItems.has(String(u.id)));
  const seen = new Set([...oldItems, ...oldUnr].map((x) => String(x.id)));
  const newItems = [];
  const newUnr = [];
  for (const it of items) {
    if (it.kind === 'ontop' && (joinOntop(oldItems, it) || joinOntop(newItems, it))) continue;
    if (!seen.has(String(it.id))) { seen.add(String(it.id)); newItems.push(it); }
  }
  for (const u of unrecognized) if (!seen.has(String(u.id))) { seen.add(String(u.id)); newUnr.push(u); }
  const nextItems = [...oldItems, ...newItems].sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const nextUnr = [...oldUnr, ...newUnr].sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const pruned = oldItems.length !== (prev?.items?.length || 0) || oldUnr.length !== (prev?.unrecognized?.length || 0);
  const changed = Boolean(newItems.length || newUnr.length || updated || pruned || !prev);
  const alarming = newUnr.filter((u) => !QUIET_REASONS.has(u.reason));
  return {
    inbox: { app: 'finanzas-inbox', version: 1, updatedAt: changed ? nowIso : (prev?.updatedAt || nowIso), items: nextItems, unrecognized: nextUnr },
    added: newItems.length,
    addedUnrecognized: alarming.length,
    changed,
  };
}
