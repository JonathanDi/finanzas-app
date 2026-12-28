// Hoja de captura rápida (crear / editar movimiento).

import * as store from '../store.js';
import { parseQuickEntry, suggestCategory, normalize } from '../categorizer.js';
import { TX, LOAN, LOAN_CATEGORY, WALLETS, ACCOUNTS, ONTOP, buildOntopRecord, parseUsdCents, DEFAULT_ACCOUNT, ACCOUNT_IDS, accountOf, accountName, budgetMonthOf, createTransaction, validateTransaction, todayStr, gmfId, gmfAmount, gmfApplies, GMF_CATEGORY } from '../model.js';
import { loanStatus, usdAccount } from '../analytics.js';
import { createTemplate, templateToTransaction } from '../recurring.js';
import { saveMove, removeMove, feeFieldsHtml, bindFee, trackTrm, rateLines, balanceNote } from './usd.js';
import { esc, number, money, usd, usdPlain } from '../format.js';
import { GMF_KEY } from './mailinbox.js';
import { monthFieldsHtml, bindMonthFields, countNote } from './monthfield.js';
import { openSheet, closeSheet, sheetHeader, toast, confirmDialog, parseMoney, bindMoneyInput, moneyInputHtml, readLocal, writeLocal } from './components.js';

const FALLBACK_CAT = { [TX.EXPENSE]: 'otros', [TX.INCOME]: 'otros-ingresos', [TX.TRANSFER]: 'transferencia' };
const LAST_ACCOUNT_KEY = 'finanzas.lastAccount';
// Categoría de pago → dirección del préstamo que se puede vincular ('pago-prestamo' → recibidos).
const LOAN_DIRECTION_BY_CAT = Object.fromEntries(Object.entries(LOAN_CATEGORY).map(([dir, cat]) => [cat, dir]));

function yesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayStr(d);
}

function dayBeforeYesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 2);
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
 * @param {object} [opts.prefill] {type, amount, description, categoryId, date, loanId, countMonth}
 *   (p. ej. "Lo compré" en Deseos o "Registrar pago" en Préstamos)
 */
export function openQuickAdd({ data, tx = null, prefill = {} }) {
  const editing = !!tx;
  const init = tx || prefill;
  const lastAccount = readLocal(LAST_ACCOUNT_KEY, DEFAULT_ACCOUNT);
  // OnTop se ofrece como una cuenta más al crear. Un movimiento en pesos ya guardado no se pasa a dólares al editarlo:
  // vive en otro store (los de OnTop se editan en su hoja, ver usd.js).
  const wallets = editing ? ACCOUNTS : WALLETS;
  const walletIds = wallets.map((a) => a.id);
  let balanceCents = editing ? 0 : usdAccount({ moves: data.usd, transactions: data.transactions }).balanceCents;
  const st = {
    type: init.type === TX.INCOME || init.type === TX.TRANSFER ? init.type : TX.EXPENSE,
    // Cuenta del movimiento (en un traslado, la de origen): la que trae, si no la última que usaste.
    accountId: walletIds.includes(init.accountId) ? init.accountId : (editing ? accountOf(init) : (ACCOUNT_IDS.includes(lastAccount) ? lastAccount : DEFAULT_ACCOUNT)),
    toAccountId: walletIds.includes(init.toAccountId) ? init.toAccountId : null,
    categoryId: init.categoryId || null,
    manualCat: !!init.categoryId,
    manualType: editing || !!init.type,
    suggestedId: null,
    amountAuto: false,
    parsedDesc: init.description || '',
    loanId: init.loanId || null,
    loanTouched: !!init.loanId,
    copAuto: true,   // con OnTop: el valor en pesos sale de la TRM hasta que se escribe a mano
  };
  /** ¿OnTop es una de las cuentas? Entonces el monto va en dólares, con su valor en pesos al lado. */
  const ontop = () => st.accountId === ONTOP.id || (st.type === TX.TRANSFER && st.toAccountId === ONTOP.id);
  // Préstamos que se pueden vincular (con saldo), según la categoría elegida.
  const loans = loanStatus({ loans: data.loans || [], transactions: data.transactions, today: todayStr() });

  const templates = (Array.isArray(data.settings?.templates) ? data.settings.templates : []).filter((t) => t.quick && t.amount > 0);

  const root = openSheet(`
    ${sheetHeader(editing ? 'Editar movimiento' : 'Nuevo movimiento')}
    <form class="form-grid" novalidate data-type="${st.type}">
      <div class="seg type" role="group" aria-label="Tipo de movimiento">
        <button type="button" data-type="expense">Gasto</button>
        <button type="button" data-type="income">Ingreso</button>
        <button type="button" data-type="transfer" title="Pasar plata de una cuenta a otra (no cuenta como ingreso ni gasto)">Traslado</button>
      </div>
      ${!editing && templates.length ? `<div class="field">
        <span class="field-label" id="qa-tpl-label">Plantillas (1 toque)</span>
        <div class="chips tpl-chips" role="group" aria-labelledby="qa-tpl-label">${templates.map((t) => `
          <button type="button" class="chip tpl ${t.type}" data-tpl="${esc(t.id)}">${esc(data.catMap.get(t.categoryId)?.icon || '')} ${esc(t.name)} · ${esc(money(t.amount))}</button>`).join('')}</div>
      </div>` : ''}
      <div class="amount-wrap" data-cop-amount>
        <label for="qa-amount" class="cur">$</label>
        <input id="qa-amount" class="amount-input" type="text" inputmode="numeric" pattern="[0-9.]*" autocomplete="off"
          enterkeyhint="next" placeholder="0" aria-label="Monto" value="${init.amount ? number(init.amount) : ''}">
      </div>
      ${editing ? '' : `<div class="usd-amount" data-ontop hidden>
        <div class="amount-wrap">
          <label for="qa-usd" class="cur">US$</label>
          <input id="qa-usd" class="amount-input" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="next" placeholder="0" aria-label="Monto en dólares">
        </div>
        <small class="hint" data-avail></small>
      </div>`}
      <label class="field">
        <span>Descripción</span>
        <input id="qa-desc" class="input" type="text" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done"
          placeholder="ej. almuerzo 17000" value="${esc(init.description || '')}">
      </label>
      <div class="field">
        <span class="field-label" id="qa-acct-label">Cuenta</span>
        <div class="chips acct-chips" role="group" aria-labelledby="qa-acct-label"></div>
      </div>
      <div class="field" data-to-field style="display:none">
        <span class="field-label" id="qa-to-label">Hacia</span>
        <div class="chips to-chips" role="group" aria-labelledby="qa-to-label"></div>
      </div>
      ${editing ? '' : `<div class="form-grid ontop-box" data-ontop hidden>
        <label class="field"><span data-cop-label></span>${moneyInputHtml({ name: 'cop' })}<small class="hint" data-est></small></label>
        <p class="plan-line" data-rate></p>
        <details data-fee><summary>Comisión de OnTop (opcional)</summary>${feeFieldsHtml({ feeCents: 0, feeCop: 0 })}</details>
      </div>`}
      <div class="field" data-cat-field>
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
          <button type="button" class="chip" data-date="daybefore">Anteayer</button>
          <input id="qa-date" name="date" class="input date-input" type="date" aria-label="Fecha" value="${esc(init.date || todayStr())}">
        </div>
      </div>
      ${monthFieldsHtml()}
      ${editing ? '' : `<div class="check-row" data-check-row>
        <label class="check"><input type="checkbox" id="qa-recurring"> Repetir mensualmente</label>
        <label class="check"><input type="checkbox" id="qa-template"> Guardar como plantilla</label>
      </div>`}
      <label class="check" data-gmf><input type="checkbox" id="qa-gmf"> <span data-gmf-label>Registrar 4x1000</span></label>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">
        ${editing ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button><button type="button" class="btn" data-duplicate title="Abre uno nuevo igual, con fecha de hoy">Duplicar</button>' : '<button type="button" class="btn" data-another>Guardar y otro</button>'}
        <button type="submit" class="btn primary grow">Guardar</button>
      </div>
    </form>`);

  const form = root.querySelector('form');
  const amountEl = root.querySelector('#qa-amount');
  const descEl = root.querySelector('#qa-desc');
  const dateEl = root.querySelector('#qa-date');
  const chipsEl = root.querySelector('.cat-chips');
  const acctEl = root.querySelector('.acct-chips');
  const toEl = root.querySelector('.to-chips');
  const toField = root.querySelector('[data-to-field]');
  const catField = root.querySelector('[data-cat-field]');
  const errorsEl = root.querySelector('.errors');
  const loanField = root.querySelector('[data-loan-field]');
  const loanSel = root.querySelector('#qa-loan');
  bindMoneyInput(amountEl);
  const gmfEl = root.querySelector('#qa-gmf');
  const hadGmf = editing && data.transactions.some((t) => t.id === gmfId(tx.id) && !t.deleted);
  // Al editar refleja lo que ya hay; al crear, la última elección.
  gmfEl.checked = editing ? hadGmf : readLocal(GMF_KEY) === '1';

  // A qué mes cuenta. En un traslado con OnTop solo cuenta la comisión.
  const monthFields = bindMonthFields(root, {
    data, countMonth: init.countMonth || null, recurringId: tx?.recurringId || null, selfId: tx?.id || null, auto: !editing,
    current: () => {
      const transfer = st.type === TX.TRANSFER;
      return {
        type: transfer ? TX.EXPENSE : st.type, date: dateEl.value, categoryId: transfer ? null : st.categoryId || FALLBACK_CAT[st.type],
        description: st.amountAuto ? st.parsedDesc : descEl.value, amount: parseMoney(inUsd ? form.elements.cop.value : amountEl.value),
        visible: !transfer || (ontop() && feeCentsNow() > 0), label: transfer ? 'La comisión cuenta para' : 'Cuenta para',
      };
    },
  });

  function paintGmf() {
    monthFields.paint();
    const amount = parseMoney(amountEl.value);
    const applies = !ontop() && st.accountId === 'bank' && (st.type === TX.EXPENSE || st.type === TX.TRANSFER) && !tx?.usdMoveId && st.categoryId !== GMF_CATEGORY;
    root.querySelector('[data-gmf]').style.display = applies ? '' : 'none';
    root.querySelector('[data-gmf-label]').textContent = `Registrar 4x1000${gmfAmount(amount) ? ` (${money(gmfAmount(amount))})` : ''}`;
  }

  function paintType() {
    root.querySelectorAll('.seg.type button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === st.type)));
    root.querySelector('.amount-wrap').classList.toggle('income', st.type === TX.INCOME);
    root.querySelector('.amount-wrap').classList.toggle('expense', st.type === TX.EXPENSE);
    form.dataset.type = st.type;
    const transfer = st.type === TX.TRANSFER;
    catField.style.display = transfer ? 'none' : '';
    toField.style.display = transfer ? '' : 'none';
    root.querySelector('#qa-acct-label').textContent = transfer ? 'Desde' : 'Cuenta';
    if (transfer) { loanField.style.display = 'none'; descEl.placeholder = 'ej. Retiro cajero (opcional)'; }
    else descEl.placeholder = 'ej. almuerzo 17000';
    paintAccounts();
  }

  /** Cuenta (o "Desde") y, en un traslado, "Hacia": la de destino no puede ser la de origen. */
  function paintAccounts() {
    const chip = (a, selected, attr) => `<button type="button" class="chip" ${attr}="${a.id}" aria-pressed="${selected}"><span aria-hidden="true">${a.icon}</span>${esc(a.name)}</button>`;
    acctEl.innerHTML = wallets.map((a) => chip(a, a.id === st.accountId, 'data-acct')).join('');
    if (st.type === TX.TRANSFER) {
      if (!st.toAccountId || st.toAccountId === st.accountId) st.toAccountId = wallets.find((a) => a.id !== st.accountId).id;
      toEl.innerHTML = wallets.filter((a) => a.id !== st.accountId).map((a) => chip(a, a.id === st.toAccountId, 'data-to')).join('');
    }
    paintOntop();
    paintGmf();
  }

  /* ---------- OnTop: monto en dólares + valor en pesos ---------- */

  const usdEl = root.querySelector('#qa-usd');
  const copEl = form.elements.cop;
  const feeBox = root.querySelector('[data-fee]');
  let trm = null;        // TRM de la fecha; se consulta la primera vez que se elige OnTop
  let feePaint = null;
  let inUsd = false;     // la hoja está mostrando el monto en dólares

  /** Muestra u oculta los campos de dólares y, al cambiar de moneda, lleva lo ya escrito. */
  function paintOntop() {
    if (editing) return;
    const on = ontop();
    root.querySelectorAll('[data-ontop]').forEach((el) => { el.hidden = !on; });
    root.querySelector('[data-cop-amount]').hidden = on;
    root.querySelector('[data-check-row]').style.display = on || st.type === TX.TRANSFER ? 'none' : '';   // una plantilla es en pesos
    if (on && !inUsd) {
      if (st.amountAuto) {   // "almuerzo 17000" o el monto de la última vez: son pesos
        copEl.value = amountEl.value;
        st.copAuto = false;
        descEl.value = st.parsedDesc;
        st.amountAuto = false;
      } else if (amountEl.value && !usdEl.value) usdEl.value = usdPlain(parseMoney(amountEl.value) * 100);   // el número escrito pasa a ser US$
      trm = trm || trackTrm(form, () => paintRate());
    } else if (!on && inUsd) amountEl.value = copEl.value || amountEl.value;
    inUsd = on;
    if (!on) return;
    const from = st.accountId === ONTOP.id;
    const transfer = st.type === TX.TRANSFER;
    root.querySelector('.usd-amount .amount-wrap').className = `amount-wrap ${transfer ? '' : st.type}`;
    root.querySelector('[data-cop-label]').textContent = !transfer ? `Valor en pesos (${st.type === TX.INCOME ? 'cuenta como ingreso' : 'cuenta en el presupuesto'})`
      : from ? `Pesos que llegan a ${accountName(st.toAccountId)}` : `Pesos que salen de ${accountName(st.accountId)}`;
    feeBox.hidden = !from || st.type === TX.INCOME;
    paintRate();
  }

  const feeCentsNow = () => (feeBox.hidden ? 0 : parseUsdCents(form.elements.feeCents.value));

  function paintRate() {
    if (!inUsd) return;
    const cents = parseUsdCents(usdEl.value);
    const fee = feeCentsNow();
    const transfer = st.type === TX.TRANSFER;
    // En un traslado los pesos son los que de verdad llegaron o salieron: se escriben, no se estiman.
    if (st.copAuto) copEl.value = !transfer && trm.value && cents > fee ? number(Math.round((cents - fee) / 100 * trm.value)) : '';
    feePaint();
    monthFields.paint();
    const lines = rateLines({ trm: trm.value, cents, fee, cop: parseMoney(copEl.value) });
    root.querySelector('[data-rate]').innerHTML = lines.html;
    root.querySelector('[data-est]').textContent = transfer ? lines.est : 'Se calcula con la TRM de la fecha; puedes corregirlo.';
    const avail = root.querySelector('[data-avail]');
    const spends = st.accountId === ONTOP.id && st.type !== TX.INCOME;
    avail.textContent = spends ? `Disponible en OnTop: ${usd(balanceCents)}${cents > balanceCents ? ' · el monto lo supera' : ''}` : `Saldo en OnTop: ${usd(balanceCents)}`;
    avail.classList.toggle('bad', spends && cents > balanceCents);
  }

  if (!editing) {
    bindMoneyInput(copEl);
    feePaint = bindFee(form, root, () => {
      const cents = parseUsdCents(usdEl.value);
      const fee = feeCentsNow();
      const cop = parseMoney(copEl.value);
      return cents > fee && cop ? cop / ((cents - fee) / 100) : trm?.value || null;
    });
    const clearError = () => { errorsEl.textContent = ''; paintRate(); };
    usdEl.addEventListener('input', clearError);
    usdEl.addEventListener('blur', () => { usdEl.value = usdPlain(parseUsdCents(usdEl.value)); });
    copEl.addEventListener('input', () => { st.copAuto = !parseMoney(copEl.value); if (!st.copAuto) clearError(); });
    copEl.addEventListener('change', clearError);   // si se borró, se vuelve a estimar al salir del campo
    form.elements.feeCents.addEventListener('input', clearError);
  }

  /** Guarda el movimiento con OnTop en el modelo de dólares (ver buildOntopRecord). Devuelve cómo deshacerlo, o null si hay errores. */
  async function saveOntop() {
    const transfer = st.type === TX.TRANSFER;
    const cents = parseUsdCents(usdEl.value);
    const counts = monthFields.values();
    const built = buildOntopRecord({
      countMonth: counts.countMonth,
      type: st.type, accountId: st.accountId, toAccountId: st.toAccountId, cents, cop: parseMoney(copEl.value),
      feeCents: feeCentsNow(), feeCop: feeBox.hidden ? 0 : parseMoney(form.elements.feeCop.value),
      categoryId: st.categoryId || (st.type === TX.INCOME ? null : FALLBACK_CAT[st.type]),
      description: descEl.value.trim() || (transfer ? `${accountName(st.accountId)} → ${accountName(st.toAccountId)}` : ''),
      date: dateEl.value,
    });
    if (built.errors.length) {
      errorsEl.textContent = built.errors.join(' ');
      (cents ? copEl : usdEl).focus();
      errorsEl.scrollIntoView({ block: 'nearest' });
      return null;
    }
    const { rec } = built;
    if (built.store === 'transactions') await store.put('transactions', rec);
    else await saveMove(rec, { loanId: LOAN_DIRECTION_BY_CAT[st.categoryId] ? st.loanId : null, ...counts });
    const cat = data.catMap.get(rec.expenseCategoryId || rec.categoryId);
    const out = st.accountId === ONTOP.id && st.type !== TX.INCOME;
    return {
      msg: `${transfer ? 'Traslado' : `${cat?.icon || ''} ${cat?.name || 'Movimiento'}`.trim()} · ${usd(cents)} guardado ✓${countNote(counts.countMonth)}${balanceNote(balanceCents + (out ? -cents : cents))}`,
      undo: () => (built.store === 'transactions' ? store.remove('transactions', rec.id) : removeMove(rec)),
    };
  }

  function paintChips() {
    chipsEl.innerHTML = sortedCategories(data, st.type).map((c) => `
      <button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${c.id === st.categoryId}">
        <span aria-hidden="true">${esc(c.icon)}</span>${esc(c.name)}
        ${c.id === st.suggestedId && !st.manualCat ? '<span class="sug">sugerido</span>' : ''}
      </button>`).join('');
    paintLoan();
    paintGmf();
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
    root.querySelector('[data-date="daybefore"]').setAttribute('aria-pressed', String(v === dayBeforeYesterdayStr()));
  }

  function setType(type) {
    if (type === st.type) return;
    st.type = type;
    if (type === TX.TRANSFER || data.catMap.get(st.categoryId)?.type !== type) { st.categoryId = null; st.manualCat = false; st.suggestedId = null; }
    paintType();
    paintChips();
  }

  /** Monto del movimiento más reciente con la misma descripción (≥ 3 letras), o null. */
  function lastAmountFor(desc) {
    const key = normalize(desc || '');
    if (key.length < 3) return null;
    let best = null;
    for (const t of data.transactions) {
      if (t.deleted || t.type === TX.TRANSFER || !(t.amount > 0) || normalize(t.description || '') !== key) continue;
      if (!best || t.date > best.date) best = t;
    }
    return best ? best.amount : null;
  }

  function onDescription() {
    const text = descEl.value;
    // Con OnTop el monto va en dólares: un número en la descripción es solo texto.
    const parsed = inUsd ? { amount: null, description: text } : parseQuickEntry(text);
    st.parsedDesc = parsed.description;
    if (inUsd) st.amountAuto = false;
    else if (parsed.amount != null && (!amountEl.value || st.amountAuto)) {
      amountEl.value = number(parsed.amount);
      st.amountAuto = true;
    } else if (parsed.amount == null && (!amountEl.value || st.amountAuto)) {
      // Sin monto escrito: se propone el de la última vez con la misma descripción (editable).
      const usual = editing ? null : lastAmountFor(parsed.description);
      amountEl.value = usual ? number(usual) : '';
      st.amountAuto = Boolean(usual);
    }
    paintGmf();
    if (st.manualCat || st.type === TX.TRANSFER) return;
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
    const transfer = st.type === TX.TRANSFER;
    let description = (st.amountAuto ? st.parsedDesc : descEl.value).trim();
    if (transfer && !description) description = `${accountName(st.accountId)} → ${accountName(st.toAccountId)}`;
    return createTransaction({
      ...(tx || {}),
      type: st.type,
      amount: parseMoney(amountEl.value),
      date: dateEl.value,
      accountId: st.accountId,
      toAccountId: transfer ? st.toAccountId : null,
      categoryId: transfer ? FALLBACK_CAT[TX.TRANSFER] : (st.categoryId || FALLBACK_CAT[st.type]),
      description,
      // El vínculo solo tiene sentido en las categorías de préstamos.
      loanId: !transfer && LOAN_DIRECTION_BY_CAT[st.categoryId] ? st.loanId : null,
      ...monthFields.values(),
    });
  }

  /** "Repetir mensualmente" / "Guardar como plantilla": crea una plantilla (ver js/recurring.js). */
  async function saveTemplateIfAsked(rec) {
    const recurring = root.querySelector('#qa-recurring')?.checked;
    const quick = root.querySelector('#qa-template')?.checked;
    if ((!recurring && !quick) || rec.type === TX.TRANSFER) return;   // un traslado no se repite como gasto
    const cat = data.catMap.get(rec.categoryId);
    const tpl = createTemplate({
      name: rec.description || cat?.name, type: rec.type, amount: rec.amount, categoryId: rec.categoryId,
      description: rec.description, accountId: rec.accountId, quick, recurring, day: Number(rec.date.slice(8, 10)), startMonth: budgetMonthOf(rec),
    });
    const current = await store.getSetting('templates', []);
    await store.setSetting('templates', [...(Array.isArray(current) ? current : []), tpl]);
  }

  async function save({ another }) {
    if (ontop()) {
      const done = await saveOntop();
      if (!done) return;
      if (!another) closeSheet();
      toast(done.msg, { actionLabel: 'Deshacer', onAction: done.undo });
      if (another) {
        const [moves, transactions] = await Promise.all([store.getAll('usd'), store.getAll('transactions')]);
        balanceCents = usdAccount({ moves, transactions }).balanceCents;
        resetForm();
      }
      return;
    }
    const rec = buildTx();
    const errors = validateTransaction(rec);
    if (errors.length) {
      errorsEl.textContent = errors.join(' ');
      // Con el teclado abierto el mensaje queda fuera de vista: se lleva el foco al campo con problema.
      const badAmount = !(rec.amount > 0);
      amountEl.setAttribute('aria-invalid', String(badAmount));
      if (badAmount) amountEl.focus();
      errorsEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    errorsEl.textContent = '';
    amountEl.removeAttribute('aria-invalid');
    const saved = await store.put('transactions', rec);
    const gmfOn = gmfEl.checked;
    await store.setGmf(saved, gmfOn);
    if (gmfApplies(saved)) writeLocal(GMF_KEY, gmfOn ? '1' : '0');
    if (rec.type !== TX.TRANSFER) writeLocal(LAST_ACCOUNT_KEY, rec.accountId);
    await saveTemplateIfAsked(rec);
    const undo = editing
      ? async () => { await store.put('transactions', tx); await store.setGmf(tx, hadGmf); }
      : async () => { await store.remove('transactions', saved.id); await store.setGmf(saved, false); };
    // El aviso dice qué se guardó (la categoría pudo salir del autocategorizador).
    const cat = data.catMap.get(rec.categoryId);
    const what = rec.type === TX.TRANSFER ? 'Traslado' : `${cat ? `${cat.icon || ''} ${cat.name}`.trim() : 'Movimiento'}`;
    const repeats = root.querySelector('#qa-recurring')?.checked ? ' · se repetirá cada mes' : '';
    const msg = `${what} · ${money(rec.amount)} ${editing ? 'actualizado' : 'guardado'} ✓${countNote(rec.countMonth)}${repeats}`;
    // Primero se cierra la hoja: un toast creado dentro del diálogo se borra al cerrarlo (y con él, Deshacer).
    if (!another) closeSheet();
    toast(msg, { actionLabel: 'Deshacer', onAction: undo });
    if (another) resetForm();
  }

  /** Deja la hoja lista para otro movimiento (mismo tipo, cuenta, fecha y mes al que cuenta). */
  function resetForm() {
    amountEl.value = '';
    descEl.value = '';
    usdEl.value = '';
    copEl.value = '';
    form.elements.feeCents.value = '';
    form.elements.feeCop.value = '';
    form.elements.feeCop.dispatchEvent(new Event('input'));
    for (const id of ['#qa-recurring', '#qa-template']) { const c = root.querySelector(id); if (c) c.checked = false; }
    Object.assign(st, { categoryId: null, manualCat: false, suggestedId: null, amountAuto: false, parsedDesc: '', loanId: null, loanTouched: false, copAuto: true });
    monthFields.reset();
    paintAccounts();
    paintChips();
    (inUsd ? usdEl : amountEl).focus();
  }

  root.querySelector('.seg.type').addEventListener('click', (e) => {
    const b = e.target.closest('[data-type]');
    if (!b) return;
    st.manualType = true;
    setType(b.dataset.type);
  });
  acctEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-acct]');
    if (!b) return;
    st.accountId = b.dataset.acct;
    paintAccounts();
  });
  toEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-to]');
    if (!b) return;
    st.toAccountId = b.dataset.to;
    paintAccounts();
  });
  chipsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    st.categoryId = b.dataset.cat;
    st.manualCat = true;
    paintChips();
  });
  loanSel.addEventListener('change', () => { st.loanId = loanSel.value || null; st.loanTouched = true; });
  // Avisa con `change`: la TRM de la fecha se vuelve a consultar.
  const setDate = (v) => { dateEl.value = v; dateEl.dispatchEvent(new Event('change')); };
  root.querySelector('[data-date="today"]').addEventListener('click', () => setDate(todayStr()));
  root.querySelector('[data-date="yesterday"]').addEventListener('click', () => setDate(yesterdayStr()));
  root.querySelector('[data-date="daybefore"]').addEventListener('click', () => setDate(dayBeforeYesterdayStr()));
  dateEl.addEventListener('change', () => { paintDate(); monthFields.paint(); });
  amountEl.addEventListener('input', () => {
    paintGmf();
    st.amountAuto = false;
    errorsEl.textContent = '';
    amountEl.removeAttribute('aria-invalid');
  });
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
    const saved = await store.put('transactions', templateToTransaction({ ...t, accountId: t.accountId || (st.accountId === ONTOP.id ? DEFAULT_ACCOUNT : st.accountId) }, { id: undefined, date: todayStr() }));
    closeSheet();
    toast(`${t.name} registrado ✓`, { actionLabel: 'Deshacer', onAction: () => store.remove('transactions', saved.id) });
  });
  root.querySelector('[data-another]')?.addEventListener('click', () => save({ another: true }));
  // Duplicar: un movimiento nuevo con los mismos datos y fecha de hoy (el mismo almuerzo, el mismo taxi).
  root.querySelector('[data-duplicate]')?.addEventListener('click', () => {
    const { type, amount, description, categoryId, accountId, toAccountId, loanId } = tx;
    openQuickAdd({ data, prefill: { type, amount, description, categoryId, accountId, toAccountId, loanId, date: todayStr() } });
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '¿Eliminar este movimiento?', ok: 'Eliminar', danger: true });
    if (!ok) return;
    await store.remove('transactions', tx.id);
    await store.setGmf(tx, false);
    closeSheet();
    toast('Movimiento eliminado', { actionLabel: 'Deshacer', onAction: async () => { await store.put('transactions', { ...tx, deleted: false }); await store.setGmf(tx, hadGmf); } });
  });

  // Si viene prellenado sin categoría (p. ej. desde un deseo comprado), sugerir una.
  // Con categoría y loanId (pago de préstamo) queda todo fijado.
  if (!editing && init.description && !st.categoryId) onDescription();
  paintType();
  paintChips();
  paintDate();
  // Una categoría preseleccionada puede quedar fuera de la vista de los chips: mostrarla.
  if (st.categoryId) chipsEl.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  (editing ? descEl : inUsd ? usdEl : amountEl).focus();
}
