// Campos "Cuenta para" (a qué mes pertenece el movimiento, ver budgetMonthOf en model.js) y "¿Paga un recurrente?".
// Los usan Nuevo movimiento, la bandeja del correo y las hojas de OnTop.

import { monthKey, countMonthFor } from '../model.js';
import { recurringCandidates, suggestCountMonth, daysApart, SAME_PAYMENT_DAYS, recurringId as repetitionId } from '../recurring.js';
import { esc, addMonths, monthLabel, MONTHS } from '../format.js';
import { normalize } from '../categorizer.js';

const BACK = 2;       // algo de un mes pasado que se paga tarde
const AHEAD = 12;     // hasta donde llega el selector de mes

const monthName = (month) => MONTHS[Number(month.slice(5, 7)) - 1];

export function monthFieldsHtml(label = 'Cuenta para') {
  return `<div class="month-fields" data-month-fields>
    <label class="field inline"><span data-month-label>${esc(label)}</span><select class="input" data-count-month></select></label>
    <p class="hint" data-month-hint hidden></p>
    <label class="field" data-rec-field hidden><span>¿Paga un recurrente?</span><select class="input" data-rec></select>
      <small class="hint">Si eliges uno, no se registra otra vez cuando le toque.</small></label>
  </div>`;
}

/**
 * Conecta los campos dentro de `root`.
 * @param {HTMLElement} root
 * @param {object} opts
 * @param {object} opts.data       datos cargados por app.js (plantillas y movimientos)
 * @param {() => {type, date, categoryId?, description?, amount?, visible?:boolean, label?:string}} opts.current lo escrito
 *   en la hoja; `visible: false` oculta los campos (un traslado no cuenta para ningún mes)
 * @param {string|null} [opts.countMonth] valor inicial
 * @param {string|null} [opts.recurringId]
 * @param {string|null} [opts.selfId] movimiento que se edita
 * @param {boolean} [opts.auto] proponer el mes (solo en movimientos nuevos) mientras no lo elijas tú
 * @returns {{paint: () => void, values: () => {countMonth: string|null, recurringId: string|null}, reset: () => void}}
 */
export function bindMonthFields(root, { data, current, countMonth = null, recurringId = null, selfId = null, auto = false }) {
  const box = root.querySelector('[data-month-fields]');
  const monthSel = box.querySelector('[data-count-month]');
  const recField = box.querySelector('[data-rec-field]');
  const recSel = box.querySelector('[data-rec]');
  let chosen = countMonth;          // null = el mes de la fecha
  let rec = recurringId;
  let picked = !auto || Boolean(countMonth);   // con un mes elegido o ya guardado no se propone otro
  let reason = '';
  const propose = (c) => {
    if (picked) { reason = ''; return; }
    const s = suggestCountMonth({ ...c, selfId }, { transactions: data.transactions, categories: data.categories, templates });
    chosen = s.month;
    reason = s.reason;
  };
  let recTouched = Boolean(selfId);   // al editar no se propone nada: se respeta lo guardado
  const templates = Array.isArray(data.settings?.templates) ? data.settings.templates : [];

  const values = () => {
    const c = current();
    if (c.visible === false) return { countMonth: null, recurringId: null };
    propose(c);
    return { countMonth: countMonthFor({ type: c.type, date: c.date, countMonth: chosen }), recurringId: rec };
  };

  function paint() {
    const c = current();
    box.hidden = c.visible === false || !/^\d{4}-\d{2}-\d{2}$/.test(c.date || '');
    if (box.hidden) return;
    if (c.label) box.querySelector('[data-month-label]').textContent = c.label;
    const own = monthKey(c.date);
    propose(c);
    if (chosen === own) chosen = null;
    const months = Array.from({ length: BACK + AHEAD + 1 }, (_, i) => addMonths(own, i - BACK));
    if (chosen && !months.includes(chosen)) months.push(chosen);
    monthSel.innerHTML = months.map((m) => `<option value="${m}"${m === (chosen || own) ? ' selected' : ''}>${esc(monthLabel(m))}${m === own ? ' (el de la fecha)' : ''}</option>`).join('');
    const hint = box.querySelector('[data-month-hint]');
    hint.hidden = !chosen;
    hint.textContent = chosen ? `${reason ? `${reason} ` : ''}Suma en ${monthLabel(chosen)}; el saldo de la cuenta cambia en la fecha real.` : '';

    const month = chosen || own;
    const list = recurringCandidates({ templates, transactions: data.transactions, type: c.type, categoryId: c.categoryId, amount: c.amount, month, selfId });
    if (rec && !rec.endsWith(`:${month}`)) { rec = null; if (!selfId) recTouched = false; }
    // Con la plantilla ya eliminada, el vínculo guardado se conserva.
    const kept = rec && rec === recurringId && !templates.some((t) => repetitionId(t.id, month) === rec);
    if (!recTouched) rec = suggest(list, c, own, month, data.transactions);
    else if (rec && !kept && !list.some((r) => r.id === rec)) rec = null;
    recField.hidden = !list.length && !kept;
    recSel.innerHTML = '<option value="">No, es otro movimiento</option>'
      + list.map((r) => `<option value="${esc(r.id)}"${r.id === rec ? ' selected' : ''}>Sí: «${esc(r.template.name)}» de ${esc(monthName(month))}</option>`).join('')
      + (kept ? `<option value="${esc(rec)}" selected>Sí, el de ${esc(monthName(month))}</option>` : '');
  }

  monthSel.addEventListener('change', () => { chosen = monthSel.value; picked = true; if (selfId) recTouched = false; paint(); });
  recSel.addEventListener('change', () => { rec = recSel.value || null; recTouched = true; });
  /** Para otro movimiento en la misma hoja: conserva el mes, no el recurrente. */
  const reset = () => { rec = null; recTouched = false; };
  return { paint, values, reset };
}

/** Se propone solo si se paga por adelantado y el monto o la descripción coinciden; queda a la vista para cambiarlo. */
function suggest(list, { description, amount, date }, own, month, transactions) {
  // Ya se generó hace pocos días y el monto es el mismo: este pago la reemplaza.
  const generated = list.filter(({ id, template }) => template.amount === amount
    && transactions.some((t) => t.id === id && !t.deleted && daysApart(t.date, date) <= SAME_PAYMENT_DAYS));
  if (generated.length === 1) return generated[0].id;
  if (month <= own) return null;
  const text = normalize(description || '');
  const alike = list.filter(({ template: t }) => {
    const names = [normalize(t.description || ''), normalize(t.name || '')].filter((n) => n.length >= 3);
    return t.amount === amount || (text.length >= 3 && names.some((n) => text.includes(n) || n.includes(text)));
  });
  return alike.length === 1 ? alike[0].id : null;
}

/** ' · cuenta para enero 2027' para los avisos, o ''. */
export const countNote = (countMonth) => (countMonth ? ` · cuenta para ${monthLabel(countMonth)}` : '');
