// Hoja de captura rápida (crear / editar movimiento).

import * as store from '../store.js';
import { parseQuickEntry, suggestCategory } from '../categorizer.js';
import { TX, createTransaction, validateTransaction, todayStr } from '../model.js';
import { esc, number } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast, confirmDialog, parseMoney, bindMoneyInput } from './components.js';

const FALLBACK_CAT = { [TX.EXPENSE]: 'otros', [TX.INCOME]: 'otros-ingresos' };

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
 * @param {object} [opts.prefill] {type, amount, description, categoryId, date}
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
  };

  const root = openSheet(`
    ${sheetHeader(editing ? 'Editar movimiento' : 'Nuevo movimiento')}
    <form class="form-grid" novalidate>
      <div class="seg type" role="group" aria-label="Tipo de movimiento">
        <button type="button" data-type="expense">Gasto</button>
        <button type="button" data-type="income">Ingreso</button>
      </div>
      <div class="amount-wrap">
        <label for="qa-amount" class="cur">$</label>
        <input id="qa-amount" class="amount-input" type="text" inputmode="numeric" autocomplete="off"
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
      <div class="field">
        <span class="field-label">Fecha</span>
        <div class="chips">
          <button type="button" class="chip" data-date="today">Hoy</button>
          <button type="button" class="chip" data-date="yesterday">Ayer</button>
          <input id="qa-date" class="input" type="date" aria-label="Fecha" style="width:auto;flex:1" value="${esc(init.date || todayStr())}">
        </div>
      </div>
      <p class="errors" role="alert"></p>
      <div class="btn-row end">
        ${editing ? '<button type="button" class="btn danger" data-delete>Eliminar</button>' : '<button type="button" class="btn" data-another>Agregar otro</button>'}
        <button type="submit" class="btn primary" style="flex:1;max-width:220px">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const amountEl = root.querySelector('#qa-amount');
  const descEl = root.querySelector('#qa-desc');
  const dateEl = root.querySelector('#qa-date');
  const chipsEl = root.querySelector('.cat-chips');
  const errorsEl = root.querySelector('.errors');
  bindMoneyInput(amountEl);

  function paintType() {
    root.querySelectorAll('.seg.type button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === st.type)));
    root.querySelector('.amount-wrap').classList.toggle('income', st.type === TX.INCOME);
  }

  function paintChips() {
    chipsEl.innerHTML = sortedCategories(data, st.type).map((c) => `
      <button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${c.id === st.categoryId}">
        <span aria-hidden="true">${esc(c.icon)}</span>${esc(c.name)}
        ${c.id === st.suggestedId && !st.manualCat ? '<span class="sug">sugerido</span>' : ''}
      </button>`).join('');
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
    });
  }

  async function save({ another }) {
    const rec = buildTx();
    const errors = validateTransaction(rec);
    if (errors.length) { errorsEl.textContent = errors.join(' '); return; }
    errorsEl.textContent = '';
    const saved = await store.put('transactions', rec);
    const undo = editing
      ? () => store.put('transactions', tx)
      : () => store.remove('transactions', saved.id);
    toast('Guardado ✓', { actionLabel: 'Deshacer', onAction: undo });
    if (!another) { closeSheet(); return; }
    amountEl.value = '';
    descEl.value = '';
    Object.assign(st, { categoryId: null, manualCat: false, suggestedId: null, amountAuto: false, parsedDesc: '' });
    paintChips();
    amountEl.focus();
  }

  root.querySelector('.seg.type').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]');
    if (!b) return;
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
  root.querySelector('[data-date="today"]').addEventListener('click', () => { dateEl.value = todayStr(); paintDate(); });
  root.querySelector('[data-date="yesterday"]').addEventListener('click', () => { dateEl.value = yesterdayStr(); paintDate(); });
  dateEl.addEventListener('change', paintDate);
  amountEl.addEventListener('input', () => { st.amountAuto = false; });
  descEl.addEventListener('input', onDescription);
  form.addEventListener('submit', (e) => { e.preventDefault(); save({ another: false }); });
  root.querySelector('[data-another]')?.addEventListener('click', () => save({ another: true }));
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este movimiento?', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await store.remove('transactions', tx.id);
    closeSheet();
    toast('Movimiento eliminado', { actionLabel: 'Deshacer', onAction: () => store.put('transactions', { ...tx, deleted: false }) });
  });

  // Si viene prellenado sin categoría (p. ej. desde un deseo comprado), sugerir una.
  if (!editing && init.description && !st.categoryId) onDescription();
  paintType();
  paintChips();
  paintDate();
  (editing ? descEl : amountEl).focus();
}
