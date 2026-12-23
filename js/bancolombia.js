// Parser de las notificaciones por correo de Bancolombia ("Alertas y Notificaciones") y su conversión a movimiento.
// Funciones puras, sin DOM ni red: las usa la app y el script que lee el buzón. Ver ARCHITECTURE.md.
//
// Formatos reconocidos (la frase útil empieza en "Bancolombia:"):
//   QR       "…pagaste $16,200.00 por codigo QR desde tu cuenta *1234 a la llave 0011223344 el 11/12/2026 a las 20:56."
//   Tarjeta  "…Compraste $271.215,00 en EXITO WOW VILLAMAYOR con tu T.Deb *5678, el 06/12/2026 a las 18:06."
//   Transf.  "…Transferiste $50,000.00 desde tu cuenta *1234 a la cuenta *9876543210 el 11/12/26 a las 20:56."
// Los avisos que no son movimientos (p. ej. inscripción de una cuenta de un tercero) devuelven reason 'ignored'.
// Todo lo demás (retiros, abonos recibidos…) devuelve {ok:false, reason:'unrecognized'}: nunca se inventa un
// movimiento a partir de un texto que no se entiende.

import { TX, createTransaction, accountName, ACCOUNT_IDS } from './model.js';
import { normalize, suggestCategory } from './categorizer.js';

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
const IGNORED_RE = /cuenta\s+de\s+un\s+tercero/i;   // aviso de seguridad: no es un movimiento
// Confirmación de un cambio pedido por ti (clave). Sin "$": un pago con el mismo pie de seguridad no debe ignorarse.
const KEY_NOTICE_RE = /^[^$]*como\s+nos\s+lo\s+pediste[^$]*clave\s+principal[^$]*$/i;
const CARD_RE = new RegExp(String.raw`compraste\s+\$\s*([\d.,]+)\s+en\s+(.+?)\s+con\s+tu\s+T\.\s*(Deb|Cred)\s+\*(\d+)\s*,?\s+el\s+${WHEN}`, 'i');

/**
 * Extrae el movimiento de un correo de Bancolombia (texto plano del cuerpo; el HTML ya convertido a texto).
 * @param {string} text
 * @returns {{ok:true, kind:'qr'|'card'|'transfer', instrument:'account'|'debit'|'credit', amount:number, date:string,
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
  return { ok: false, reason: IGNORED_RE.test(body) || KEY_NOTICE_RE.test(body) ? 'ignored' : 'unrecognized' };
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
  return key ? `comercio:${key}` : null;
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

  const tag = counterpartyTag(parsed);
  const prev = tag && transactions
    .filter((t) => !t.deleted && t.type === TX.EXPENSE && (t.tags || []).includes(tag))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  let categoryId = prev?.categoryId || null;
  if (!categoryId && parsed.merchant) {
    // Llaves y cuentas son números: normalize() los descarta, así que solo se sugiere por texto para comercios.
    const sg = suggestCategory(parsed.description, { categories, transactions, type: TX.EXPENSE });
    if (sg.categoryId && sg.confidence >= SUGGEST_TRUST) categoryId = sg.categoryId;
  }
  const tx = createTransaction({
    id: mailTxId(messageId),
    type: TX.EXPENSE,
    amount: parsed.amount,
    date: parsed.date,
    accountId: 'bank',
    categoryId: categoryId || 'otros',
    description: parsed.description,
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
// `id` = identificador estable del mensaje en Gmail (X-GM-MSGID).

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
  return { id: String(messageId), receivedAt, kind, instrument, amount, date, time, accountMask, destMask, merchant, llave, description };
}

/**
 * Pendientes por confirmar a partir del buzón: borradores de movimiento (sin guardar). Salta lo que ya existe (aunque
 * esté borrado: descartar un pendiente no lo hace volver), lo que no valida, las compras con tarjeta de crédito y lo
 * que ya registraste a mano: un movimiento tuyo del Banco (no importado) con el mismo tipo, monto y fecha cuenta como ese pago
 * (cada uno de los tuyos tapa un solo correo). Los de la misma tanda cuentan como historial para categorizar.
 * @param {object} inbox contenido de bancolombia-pending.json
 * @param {{existingIds?:Set<string>, categories?:object[], transactions?:object[], accountMap?:object}} ctx
 * @returns {{txs:object[], skipped:number, matched:number}}
 */
export function inboxToTransactions(inbox, { existingIds = new Set(), categories = [], transactions = [], accountMap = {} } = {}) {
  const items = Array.isArray(inbox?.items) ? inbox.items : [];
  const history = [...transactions];
  // Los pagos del correo salen del Banco: un gasto en Efectivo, Nequi u OnTop del mismo monto es otro pago.
  const manual = transactions.filter((t) => !t.deleted && !/^(mail|gmf):/.test(String(t.id))
    && (t.accountId || 'bank') === 'bank' && !t.usdMoveId);
  const txs = [];
  let skipped = 0;
  let matched = 0;
  const ordered = [...items].sort((a, b) => String(a?.date).localeCompare(String(b?.date)) || String(a?.time).localeCompare(String(b?.time)));
  for (const it of ordered) {
    const valid = it && typeof it === 'object' && it.id && Number.isInteger(it.amount) && it.amount > 0
      && DATE_RE.test(String(it.date)) && typeof it.description === 'string' && it.description.trim();
    if (!valid || existingIds.has(mailTxId(it.id))) { skipped++; continue; }
    const r = emailToTransaction({ ok: true, ...it }, { messageId: it.id, categories, transactions: history, accountMap });
    if (!r.ok) { skipped++; continue; }
    const at = manual.findIndex((t) => t.type === r.tx.type && t.amount === r.tx.amount && t.date === r.tx.date);
    if (at >= 0) { manual.splice(at, 1); matched++; continue; }
    txs.push(r.tx);
    history.push(r.tx);
    existingIds.add(r.tx.id);
  }
  return { txs, skipped, matched };
}

// ───────────────────────── Lectura del buzón de Gmail (lógica pura del workflow) ─────────────────────────

/**
 * ¿El correo realmente viene de Bancolombia? El encabezado From se falsifica con facilidad; Gmail deja su veredicto
 * en Authentication-Results. Se exige dmarc=pass, o dkim=pass firmado por el dominio de Bancolombia. Sin esto, cualquiera
 * podría mandarte un "Bancolombia: Compraste…" y meterte un gasto.
 */
export function senderAuthenticated(authResults) {
  const h = String(authResults ?? '').toLowerCase();
  const dom = SENDER_DOMAIN.replace(/\./g, '\\.');
  if (new RegExp(String.raw`dmarc=pass[^;]*header\.from=[\w.-]*${dom}`).test(h)) return true;
  return new RegExp(String.raw`dkim=pass[^;]*header\.(?:d|i)=@?[\w.-]*${dom}`).test(h);
}

/**
 * Clasifica un correo del buzón: entrada para `items`, o `unrecognized` con el motivo.
 * Motivos: 'sender' (no es de Bancolombia), 'auth' (no pasa la autenticación), 'credit-card' y los del parser.
 * @param {{id:string|number, from:string, authResults?:string, text:string, receivedAt:string}} mail
 * @returns {{kind:'item', item:object} | {kind:'unrecognized', entry:{id:string, receivedAt:string, reason:string}}}
 */
export function classifyMail({ id, from, authResults, text, receivedAt }) {
  const bad = (reason) => ({ kind: 'unrecognized', entry: { id: String(id), receivedAt, reason } });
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
  // Un correo que antes no se entendía y ahora sí (el parser mejoró) sale de "no reconocidos" y entra como ítem.
  const nowItems = new Set(items.map((x) => String(x.id)));
  const oldUnr = keep(prev?.unrecognized).filter((u) => u.reason === 'manual' || !nowItems.has(String(u.id)));
  const seen = new Set([...oldItems, ...oldUnr].map((x) => String(x.id)));
  const newItems = [];
  const newUnr = [];
  for (const it of items) if (!seen.has(String(it.id))) { seen.add(String(it.id)); newItems.push(it); }
  for (const u of unrecognized) if (!seen.has(String(u.id))) { seen.add(String(u.id)); newUnr.push(u); }
  const nextItems = [...oldItems, ...newItems].sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const nextUnr = [...oldUnr, ...newUnr].sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const pruned = oldItems.length !== (prev?.items?.length || 0) || oldUnr.length !== (prev?.unrecognized?.length || 0);
  const changed = Boolean(newItems.length || newUnr.length || pruned || !prev);
  const alarming = newUnr.filter((u) => !QUIET_REASONS.has(u.reason));
  return {
    inbox: { app: 'finanzas-inbox', version: 1, updatedAt: changed ? nowIso : (prev?.updatedAt || nowIso), items: nextItems, unrecognized: nextUnr },
    added: newItems.length,
    addedUnrecognized: alarming.length,
    changed,
  };
}
