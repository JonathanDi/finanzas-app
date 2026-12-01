// Hoja de captura rápida (crear / editar movimiento).

import * as store from '../store.js';
import { parseQuickEntry, suggestCategory } from '../categorizer.js';
import { TX, LOAN, LOAN_CATEGORY, createTransaction, validateTransaction, todayStr } from '../model.js';
import { loanStatus } from '../analytics.js';
import { createTemplate, templateToTransaction } from '../recurring.js';
import { openConvert } from './usd.js';
import { esc, number, money } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast, confirmDialog, parseMoney, bindMoneyInput } from './components.js';

const FALLBACK_CAT = { [TX.EXPENSE]: 'otros', [TX.INCOME]: 'otros-ingresos' };
// Categoría de pago → dirección del préstamo que se puede vincular ('pago-prestamo' → recibidos).
const LOAN_DIRECTION_BY_CAT = Object.fromEntries(Object.entries(LOAN_CATEGORY).map(([dir, cat]) => [cat, dir]));

function yesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayStr(d);
}

/** Categorías del tipo, las más usadas primero. */
function sortedCategories(data, type) {
  const uses = new Map();
  for (const t of data.transactions) uses.set(t.categoryId, (uses.get(t.categoryId) || 0) + 1);
  return data.categories
    .filter((c) => c.type === type)
    .sort((a, b) => (uses.get(b.id) || 0) - (uses.get(a.id) || 0) || (a.order ?? 999) - (b.order ?? 999));
}

/**
 * @param {object} opts
 * @param {object} opts.data  datos cargados por app.js
 * @param {object} [opts.tx]  movimiento a editar
 * @param {object} [opts.prefill] {type, amount, description, categoryId, date, loanId}
 *   (p. ej. "Lo compré" en Deseos o "Registrar pago" en Préstamos)
 */
export function openQuickAdd({ data, tx = null, prefill = {} }) {
  const editing = !!tx;
  const init = tx || prefill;
  const st = {
    type: init.type === TX.INCOME ? TX.INCOME : TX.EXPENSE,
    categoryId: init.categoryId || null,
    manualCat: !!init.categoryId,
    manualType: editing || !!init.type,
    suggestedId: null,
    amountAuto: false,
    parsedDesc: init.description || '',
    loanId: init.loanId || null,
    loanTouched: !!init.loanId,
  };
  // Préstamos que se pueden vincular (con saldo), según la categoría elegida.
  const loans = loanStatus({ loans: data.loans || [], transactions: data.transactions, today: todayStr() });

  const templates = (Array.isArray(data.settings?.templates) ? data.settings.templates : []).filter((t) => t.quick && t.amount > 0);

  const root = openSheet(`
    ${sheetHeader(editing ? 'Editar movimiento' : 'Nuevo movimiento')}
    <form class="form-grid" novalidate data-type="${st.type}">
      <div class="seg type" role="group" aria-label="Tipo de movimiento">
        <button type="button" data-type="expense">Gasto</button>
        <button type="button" data-type="income">Ingreso</button>
        ${editing ? '' : '<button type="button" data-type="transfer" title="Convertir dólares a pesos (no cuenta como ingreso ni gasto)">Divisa</button>'}
      </div>
      ${!editing && templates.length ? `<div class="field">
        <span class="field-label" id="qa-tpl-label">Plantillas (1 toque)</span>
        <div class="chips tpl-chips" role="group" aria-labelledby="qa-tpl-label">${templates.map((t) => `
          <button type="button" class="chip tpl ${t.type}" data-tpl="${esc(t.id)}">${esc(data.catMap.get(t.categoryId)?.icon || '')} ${esc(t.name)} · ${esc(money(t.amount))}</button>`).join('')}</div>
      </div>` : ''}
      <div class="amount-wrap">
        <label for="qa-amount" class="cur">$</label>
        <input id="qa-amount" class="amount-input" type="text" inputmode="numeric" pattern="[0-9.]*" autocomplete="off"
          enterkeyhint="next" placeholder="0" aria-label="Monto" value="${init.amount ? number(init.amount) : ''}">
      </div>
      <label class="field">
        <span>Descripción</span>
        <input id="qa-desc" class="input" type="text" autocomplete="off" enterkeyhint="done"
          placeholder="ej. almuerzo 17000" value="${esc(init.description || '')}">
      </label>
      <div class="field">
        <span class="field-label" id="qa-cat-label">Categoría</span>
        <div class="chips cat-chips" role="group" aria-labelledby="qa-cat-label"></div>
      </div>
      <label class="field" data-loan-field style="display:none">
        <span>Préstamo (opcional)</span>
        <select id="qa-loan" class="input"></select>
      </label>
      <div class="field">
        <span class="field-label">Fecha</span>
        <div class="chips date-chips">
          <button type="button" class="chip" data-date="today">Hoy</button>
          <button type="button" class="chip" data-date="yesterday">Ayer</button>
          <input id="qa-date" class="input date-input" type="date" aria-label="Fecha" value="${esc(init.date || todayStr())}">
        </div>
      </div>
      ${editing ? '' : `<div class="check-row">
        <label class="check"><input type="checkbox" id="qa-recurring"> Repetir mensualmente</label>
        <label class="check"><input type="checkbox" id="qa-template"> Guardar como plantilla</label>
      </div>`}
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${editing ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : '<button type="button" class="btn" data-another>Guardar y otro</button>'}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const amountEl = root.querySelector('#qa-amount');
  const descEl = root.querySelector('#qa-desc');
  const dateEl = root.querySelector('#qa-date');
  const chipsEl = root.querySelector('.cat-chips');
  const errorsEl = root.querySelector('.errors');
  const loanField = root.querySelector('[data-loan-field]');
  const loanSel = root.querySelector('#qa-loan');
  bindMoneyInput(amountEl);

  function paintType() {
    root.querySelectorAll('.seg.type button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === st.type)));
    root.querySelector('.amount-wrap').classList.toggle('income', st.type === TX.INCOME);
    root.querySelector('.amount-wrap').classList.toggle('expense', st.type === TX.EXPENSE);
    form.dataset.type = st.type;
  }

  function paintChips() {
    chipsEl.innerHTML = sortedCategories(data, st.type).map((c) => `
      <button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${c.id === st.categoryId}">
        <span aria-hidden="true">${esc(c.icon)}</span>${esc(c.name)}
        ${c.id === st.suggestedId && !st.manualCat ? '<span class="sug">sugerido</span>' : ''}
      </button>`).join('');
    paintLoan();
  }

  /** Selector de préstamo: solo con 'pago-prestamo' / 'cobro-prestamo' y préstamos de esa dirección. */
  function paintLoan() {
    const dir = LOAN_DIRECTION_BY_CAT[st.categoryId];
    const opts = dir
      ? loans.filter((l) => l.direction === dir && (l.id === st.loanId || (l.status !== 'paid' && l.balance > 0)))
      : [];
    if (!opts.length && !(dir && st.loanId)) { loanField.style.display = 'none'; return; }
    // Con un único préstamo posible se vincula solo (el usuario puede desvincularlo).
    if (!st.loanId && !st.loanTouched && !editing && opts.length === 1) st.loanId = opts[0].id;
    const owes = dir === LOAN.RECEIVED ? 'debes' : 'te debe';
    loanSel.innerHTML = '<option value="">Sin vincular</option>'
      + opts.map((l) => `<option value="${esc(l.id)}" ${l.id === st.loanId ? 'selected' : ''}>${esc(l.person)} · ${owes} ${esc(money(l.balance))}</option>`).join('')
      + (st.loanId && !opts.some((l) => l.id === st.loanId) ? `<option value="${esc(st.loanId)}" selected>Préstamo eliminado</option>` : '');
    loanField.style.display = '';
  }

  function paintDate() {
    const v = dateEl.value;
    root.querySelector('[data-date="today"]').setAttribute('aria-pressed', String(v === todayStr()));
    root.querySelector('[data-date="yesterday"]').setAttribute('aria-pressed', String(v === yesterdayStr()));
  }

  function setType(type) {
    if (type === st.type) return;
    st.type = type;
    if (data.catMap.get(st.categoryId)?.type !== type) { st.categoryId = null; st.manualCat = false; st.suggestedId = null; }
    paintType();
    paintChips();
  }

  function onDescription() {
    const text = descEl.value;
    const parsed = parseQuickEntry(text);
    st.parsedDesc = parsed.description;
    if (parsed.amount != null && (!amountEl.value || st.amountAuto)) {
      amountEl.value = number(parsed.amount);
      st.amountAuto = true;
    } else if (parsed.amount == null && st.amountAuto) {
      amountEl.value = '';
      st.amountAuto = false;
    }
    if (st.manualCat) return;
    const sug = suggestCategory(parsed.description, { categories: data.categories, transactions: data.transactions });
    const cat = sug.categoryId ? data.catMap.get(sug.categoryId) : null;
    if (cat && !cat.deleted) {
      if (cat.type !== st.type && !st.manualType) { st.type = cat.type; paintType(); }
      if (cat.type === st.type) { st.categoryId = cat.id; st.suggestedId = cat.id; }
    } else {
      st.categoryId = null;
      st.suggestedId = null;
    }
    paintChips();
  }

  function buildTx() {
    const description = (st.amountAuto ? st.parsedDesc : descEl.value).trim();
    return createTransaction({
      ...(tx || {}),
      type: st.type,
      amount: parseMoney(amountEl.value),
      date: dateEl.value,
      categoryId: st.categoryId || FALLBACK_CAT[st.type],
      description,
      // El vínculo solo tiene sentido en las categorías de préstamos.
      loanId: LOAN_DIRECTION_BY_CAT[st.categoryId] ? st.loanId : null,
    });
  }

  /** "Repetir mensualmente" / "Guardar como plantilla": crea una plantilla (ver js/recurring.js). */
  async function saveTemplateIfAsked(rec) {
    const recurring = root.querySelector('#qa-recurring')?.checked;
    const quick = root.querySelector('#qa-template')?.checked;
    if (!recurring && !quick) return;
    const cat = data.catMap.get(rec.categoryId);
    const tpl = createTemplate({
      name: rec.description || cat?.name, type: rec.type, amount: rec.amount, categoryId: rec.categoryId,
      description: rec.description, quick, recurring, day: Number(rec.date.slice(8, 10)), startMonth: rec.date.slice(0, 7),
    });
    const current = await store.getSetting('templates', []);
    await store.setSetting('templates', [...(Array.isArray(current) ? current : []), tpl]);
  }

  async function save({ another }) {
    const rec = buildTx();
    const errors = validateTransaction(rec);
    if (errors.length) { errorsEl.textContent = errors.join(' '); return; }
    errorsEl.textContent = '';
    const saved = await store.put('transactions', rec);
    await saveTemplateIfAsked(rec);
    const undo = editing
      ? () => store.put('transactions', tx)
      : () => store.remove('transactions', saved.id);
    toast(root.querySelector('#qa-recurring')?.checked ? 'Guardado ✓ · se repetirá cada mes' : 'Guardado ✓', { actionLabel: 'Deshacer', onAction: undo });
    if (!another) { closeSheet(); return; }
    amountEl.value = '';
    descEl.value = '';
    for (const id of ['#qa-recurring', '#qa-template']) { const c = root.querySelector(id); if (c) c.checked = false; }
    Object.assign(st, { categoryId: null, manualCat: false, suggestedId: null, amountAuto: false, parsedDesc: '', loanId: null, loanTouched: false });
    paintChips();
    amountEl.focus();
  }

  // Transferencia / cambio de divisa: no es gasto ni ingreso, así que se hace en la hoja de conversión.
  root.querySelector('.seg.type').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]');
    if (!b) return;
    if (b.dataset.type === 'transfer') { closeSheet(); openConvert(data); return; }
    st.manualType = true;
    setType(b.dataset.type);
  });
  chipsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    st.categoryId = b.dataset.cat;
    st.manualCat = true;
    paintChips();
  });
  loanSel.addEventListener('change', () => { st.loanId = loanSel.value || null; st.loanTouched = true; });
  root.querySelector('[data-date="today"]').addEventListener('click', () => { dateEl.value = todayStr(); paintDate(); });
  root.querySelector('[data-date="yesterday"]').addEventListener('click', () => { dateEl.value = yesterdayStr(); paintDate(); });
  dateEl.addEventListener('change', paintDate);
  amountEl.addEventListener('input', () => { st.amountAuto = false; });
  descEl.addEventListener('input', onDescription);
  form.addEventListener('submit', (e) => { e.preventDefault(); save({ another: false }); });
  // Ctrl/Cmd + Enter: guardar y crear otro (Enter guarda; Esc cierra la hoja).
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !editing) { e.preventDefault(); save({ another: true }); }
  });
  // Plantilla: un toque registra el movimiento de hoy.
  root.querySelector('.tpl-chips')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-tpl]');
    if (!b) return;
    const t = templates.find((x) => x.id === b.dataset.tpl);
    const saved = await store.put('transactions', templateToTransaction(t, { id: undefined, date: todayStr() }));
    closeSheet();
    toast(`${t.name} registrado ✓`, { actionLabel: 'Deshacer', onAction: () => store.remove('transactions', saved.id) });
  });
  root.querySelector('[data-another]')?.addEventListener('click', () => save({ another: true }));
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este movimiento?', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await store.remove('transactions', tx.id);
    closeSheet();
    toast('Movimiento eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('transactions', { ...tx, deleted: false }) });
  });

  // Si viene prellenado sin categoría (p. ej. desde un deseo comprado), sugerir una.
  // Con categoría y loanId (pago de préstamo) queda todo fijado.
  if (!editing && init.description && !st.categoryId) onDescription();
  paintType();
  paintChips();
  paintDate();
  // Una categoría preseleccionada puede quedar fuera de la vista de los chips: mostrarla.
  if (st.categoryId) chipsEl.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  (editing ? descEl : amountEl).focus();
}
