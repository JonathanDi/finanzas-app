// Plantillas rápidas y movimientos recurrentes. Funciones puras + un aplicador idempotente.
//
// Una plantilla vive en el ajuste sincronizado `templates` (lista):
//   {id, name, type:'expense'|'income', amount, categoryId, description,
//    quick: bool      → aparece como botón de 1 toque en "Nuevo movimiento"
//    recurring: bool  → se registra sola cada mes
//    day: 1..31       → día del mes (31 se recorta al último día)
//    startMonth: 'YYYY-MM' → mes del movimiento original (al que cuenta); la primera repetición es el mes siguiente}
//
// Cada repetición tiene id determinista `rec:<plantilla>:<YYYY-MM>`: si dos dispositivos la generan a la
// vez, la sincronización la fusiona por id y no se duplica; si la borras, el borrado se respeta.
//
// Pagada a mano (por adelantado, o detectada en el correo): el movimiento guarda en `recurringId` la repetición que cubre
// y esta no se genera. Si ya se había generado y nadie la tocó, se quita; si ese pago se borra, vuelve. El pago NO usa el
// id de la repetición: la que genere otro dispositivo lleva la fecha de vencimiento, más nueva, y lo pisaría al sincronizar.

import { addMonths, daysInMonth, monthLabel } from './format.js';
import { normalize } from './categorizer.js';
import { nowISO, newId, createTransaction, budgetMonthOf, TX, ACCOUNT_IDS, GMF_CATEGORY } from './model.js';

export const MAX_CATCHUP_MONTHS = 12;
export const recurringId = (templateId, month) => `rec:${templateId}:${month}`;

export function createTemplate(p = {}) {
  return {
    id: p.id || newId(),
    name: String(p.name || p.description || 'Plantilla').trim(),
    type: p.type === TX.INCOME ? TX.INCOME : TX.EXPENSE,
    amount: Math.abs(Math.round(Number(p.amount) || 0)),
    categoryId: p.categoryId || null,
    accountId: ACCOUNT_IDS.includes(p.accountId) ? p.accountId : null,   // cuenta con la que se paga (null = la última que usaste / Banco)
    description: String(p.description || '').trim(),
    quick: !!p.quick,
    recurring: !!p.recurring,
    day: Math.min(31, Math.max(1, Math.round(Number(p.day) || 1))),
    startMonth: p.startMonth || null,
  };
}

/** Repeticiones que ya tocan hasta `today` ('YYYY-MM-DD'): [{template, id, date}], más antiguas primero. */
export function dueRecurring(templates, today, maxBack = MAX_CATCHUP_MONTHS) {
  const out = [];
  const thisMonth = today.slice(0, 7);
  const floor = addMonths(thisMonth, -maxBack);
  for (const t of templates || []) {
    if (!t || !t.recurring || !t.startMonth || !(t.amount > 0)) continue;
    let m = addMonths(t.startMonth, 1);
    if (m < floor) m = floor;
    for (; m <= thisMonth; m = addMonths(m, 1)) {
      const day = Math.min(t.day || 1, daysInMonth(m));
      const date = `${m}-${String(day).padStart(2, '0')}`;
      if (date <= today) out.push({ template: t, id: recurringId(t.id, m), date });
    }
  }
  return out;
}

/** Movimiento a crear a partir de una repetición o de un toque en la plantilla. */
export function templateToTransaction(t, { id, date }) {
  return createTransaction({
    id, type: t.type, amount: t.amount, date, categoryId: t.categoryId || undefined, description: t.description || t.name,
    accountId: t.accountId || undefined,
  });
}

/** Repetición generada que nadie ha editado (editar o borrar cambia `updatedAt`). */
const untouched = (tx) => !tx.deleted && tx.updatedAt === tx.createdAt;

/** Repeticiones cubiertas por un pago hecho a mano: Set de `recurringId`. */
export const coveredRecurring = (transactions) => new Set((transactions || []).filter((t) => t && !t.deleted && t.recurringId).map((t) => t.recurringId));

/**
 * Recurrentes de la misma categoría y tipo cuya repetición de `month` podría ser este pago: las que nadie ha cubierto y
 * que no se han generado, o se generaron y siguen intactas.
 * @param {object} args {templates, transactions, type, categoryId, month, selfId?} (selfId: movimiento que se edita)
 * @returns {{id:string, template:object}[]}
 */
export function recurringCandidates({ templates, transactions, type, categoryId, month, amount = null, selfId = null }) {
  const others = (transactions || []).filter((t) => t && !t.deleted && t.id !== selfId);
  const covered = coveredRecurring(others);
  return (Array.isArray(templates) ? templates : [])
    .filter((t) => t?.recurring && t.amount > 0 && t.startMonth && month > t.startMonth && t.type === type && (t.categoryId === categoryId || t.amount === amount))
    .map((template) => ({ id: recurringId(template.id, month), template }))
    .filter(({ id }) => id !== selfId && !covered.has(id) && !others.some((t) => t.id === id && !untouched(t)));
}

const sameText = (a, b) => normalize(a || '').length >= 3 && normalize(a || '') === normalize(b || '');
const nearAmount = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= b * 0.05;
/** El mismo pago: igual nombre o monto; un monto solo parecido no basta si cada uno tiene su nombre (luz ≠ internet). */
const samePayment = (t, amount, description) => sameText(t.description, description) || (amount > 0 && t.amount === amount)
  || (nearAmount(t.amount, amount) && (!normalize(t.description || '') || !normalize(description || '')));
export const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
/** A esta distancia, una repetición generada y un pago nuevo se toman como el mismo pago. */
export const SAME_PAYMENT_DAYS = 10;

/**
 * Mes al que se propone que cuente un gasto NUEVO. Fijo (categoría fija o igual a un recurrente): si el mismo pago ya está
 * en el mes, pasa al siguiente. Los demás: al siguiente si ya llegó el sueldo de ese mes. Nunca cambia lo ya guardado.
 * @returns {{month:string|null, reason:string}} month null = el mes de la fecha
 */
export function suggestCountMonth({ type, date, categoryId, description, amount, selfId = null }, { transactions, categories, templates }) {
  const none = { month: null, reason: '' };
  if (type !== TX.EXPENSE || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return none;
  const own = date.slice(0, 7);
  const live = (transactions || []).filter((t) => t && !t.deleted && t.id !== selfId);
  const tpl = (Array.isArray(templates) ? templates : []).find((t) => t?.recurring && t.type === type
    && (t.amount === amount || sameText(t.description, description) || sameText(t.name, description)));
  if (tpl || (categories || []).find((c) => c.id === categoryId)?.fixed) {
    const same = live.filter((t) => t.type === TX.EXPENSE && t.categoryId !== GMF_CATEGORY && (tpl || t.categoryId === categoryId)
      && samePayment(t, amount, description)
      // Una repetición generada hace pocos días es este mismo pago, no uno anterior.
      && !(t.id.startsWith('rec:') && untouched(t) && daysApart(t.date, date) <= SAME_PAYMENT_DAYS));
    let month = own;
    let first = null;
    for (let i = 0; i < 3; i++) {
      const prior = same.find((t) => budgetMonthOf(t) === month);
      if (!prior) break;
      first ||= prior;
      month = addMonths(month, 1);
    }
    return first ? { month, reason: `${monthLabel(own)} ya tiene este pago fijo («${first.description}»): este pasa a ${monthLabel(month)}.` } : none;
  }
  const next = addMonths(own, 1);
  const paid = live.some((t) => t.type === TX.INCOME && t.categoryId === 'salario' && t.countMonth === next && t.date <= date);
  return paid ? { month: next, reason: `Ya llegó el sueldo de ${monthLabel(next)}, así que se propone ese mes.` } : none;
}

/**
 * Registra las repeticiones pendientes. `covered`: las que ya cubre un pago (coveredRecurring). `getTx(id)` devuelve el registro existente (incluso borrado) y
 * `putTx(tx)` lo guarda. Devuelve cuántas creó.
 */
export async function applyRecurring({ templates, today, getTx, putTx, covered = new Set() }) {
  let created = 0;
  for (const due of dueRecurring(templates, today)) {
    const cur = await getTx(due.id);
    if (covered.has(due.id)) {
      // Se generó antes de saber del pago (p. ej. en otro dispositivo): `superseded` distingue este borrado del tuyo.
      if (cur && untouched(cur)) await putTx({ ...cur, deleted: true, superseded: true, updatedAt: nowISO() });
      continue;
    }
    if (cur && !(cur.deleted && cur.superseded)) continue;   // ya generada (o borrada a propósito)
    // Fecha fija: si otro dispositivo ya la editó o borró, su versión gana al sincronizar.
    // (Si vuelve porque se borró el pago que la cubría, tiene que ganarle a su propio borrado.)
    const stamp = cur ? nowISO() : `${due.date}T00:00:00.000Z`;
    await putTx({ ...templateToTransaction(due.template, due), createdAt: stamp, updatedAt: stamp });
    created++;
  }
  return created;
}
