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

import { addMonths, daysInMonth } from './format.js';
import { nowISO, newId, createTransaction, TX, ACCOUNT_IDS } from './model.js';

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
export function recurringCandidates({ templates, transactions, type, categoryId, month, selfId = null }) {
  const others = (transactions || []).filter((t) => t && !t.deleted && t.id !== selfId);
  const covered = coveredRecurring(others);
  return (Array.isArray(templates) ? templates : [])
    .filter((t) => t?.recurring && t.amount > 0 && t.startMonth && month > t.startMonth && t.type === type && t.categoryId === categoryId)
    .map((template) => ({ id: recurringId(template.id, month), template }))
    .filter(({ id }) => id !== selfId && !covered.has(id) && !others.some((t) => t.id === id && !untouched(t)));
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
