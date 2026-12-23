// Plantillas rápidas y movimientos recurrentes. Funciones puras + un aplicador idempotente.
//
// Una plantilla vive en el ajuste sincronizado `templates` (lista):
//   {id, name, type:'expense'|'income', amount, categoryId, description,
//    quick: bool      → aparece como botón de 1 toque en "Nuevo movimiento"
//    recurring: bool  → se registra sola cada mes
//    day: 1..31       → día del mes (31 se recorta al último día)
//    startMonth: 'YYYY-MM' → mes del movimiento original; la primera repetición es el mes siguiente}
//
// Cada repetición tiene id determinista `rec:<plantilla>:<YYYY-MM>`: si dos dispositivos la generan a la
// vez, la sincronización la fusiona por id y no se duplica; si la borras, el borrado se respeta.

import { addMonths, daysInMonth } from './format.js';
import { newId, createTransaction, TX, ACCOUNT_IDS } from './model.js';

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

/**
 * Registra las repeticiones pendientes. `getTx(id)` devuelve el registro existente (incluso borrado) y
 * `putTx(tx)` lo guarda. Devuelve cuántas creó.
 */
export async function applyRecurring({ templates, today, getTx, putTx }) {
  let created = 0;
  for (const due of dueRecurring(templates, today)) {
    if (await getTx(due.id)) continue;   // ya generada (o borrada a propósito)
    // Fecha fija: si otro dispositivo ya la editó o borró, su versión gana al sincronizar.
    const stamp = `${due.date}T00:00:00.000Z`;
    await putTx({ ...templateToTransaction(due.template, due), createdAt: stamp, updatedAt: stamp });
    created++;
  }
  return created;
}
