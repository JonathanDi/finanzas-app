// Ordenar «Otros» (reclasificar en tanda) y Cierre de mes (resumen y sobrante a un deseo).

import * as store from '../store.js';
import { TX } from '../model.js';
import { esc, money, number, monthLabel, dateLabel } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast, parseMoney, bindMoneyInput, moneyInputHtml } from './components.js';
import { saveMove } from './usd.js';
import { summarize } from './home.js';

/** Gastos en «Otros» agrupados por a quién se pagó (llave, cuenta o comercio) o por descripción. */
export function otherGroups(transactions) {
  const groups = new Map();
  for (const t of transactions) {
    if (t.deleted || t.type !== TX.EXPENSE || t.categoryId !== 'otros' || t.description === 'Ajuste de saldo') continue;
    const key = (t.tags || []).find((x) => /^(llave|cuenta|comercio):/.test(x)) || `d:${t.description}`;
    groups.set(key, [...(groups.get(key) || []), t]);
  }
  return [...groups.values()].map((list) => list.sort((a, b) => b.date.localeCompare(a.date)))
    .sort((a, b) => b.reduce((n, t) => n + t.amount, 0) - a.reduce((n, t) => n + t.amount, 0));
}

export function openRecategorize(ctx) {
  const groups = otherGroups(ctx.transactions);
  const options = ctx.categories.filter((c) => c.type === TX.EXPENSE)
    .map((c) => `<option value="${esc(c.id)}"${c.id === 'otros' ? ' selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  const root = openSheet(`
    ${sheetHeader('Ordenar «Otros»')}
    <p class="hint">Elige la categoría y, si quieres, un nombre. Lo que pagues después a la misma cuenta o llave saldrá así.</p>
    <ul class="mail-list">${groups.map((g, i) => `<li class="mail-item" data-group="${i}">
      <div class="mail-top"><span class="mail-date">${g.length > 1 ? `${g.length} pagos · último ` : ''}${esc(dateLabel(g[0].date))}</span><strong class="mail-amt">${esc(money(g.reduce((n, t) => n + t.amount, 0)))}</strong></div>
      <label class="field"><span>Descripción</span><input class="input" data-name value="${esc(g[0].description)}"></label>
      <label class="field"><span>Categoría</span><select class="input" data-cat>${options}</select></label>
    </li>`).join('') || '<li class="muted">No queda nada en «Otros» ✓</li>'}</ul>
    <div class="btn-row end sheet-actions"><button type="button" class="btn primary grow" data-apply>Guardar cambios</button></div>`);
  root.querySelector('[data-apply]').addEventListener('click', async () => {
    let n = 0;
    for (const li of root.querySelectorAll('[data-group]')) {
      const list = groups[li.dataset.group];
      const cat = li.querySelector('[data-cat]').value;
      const name = li.querySelector('[data-name]').value.trim();
      const renamed = name && name !== list[0].description;
      if (cat === 'otros' && !renamed) continue;
      for (const t of list) {
        const description = renamed ? name : t.description;
        // Un gasto pagado con OnTop se guarda desde su movimiento en dólares.
        const move = t.usdMoveId && ctx.usd.find((m) => m.id === t.usdMoveId);
        if (move) await saveMove({ ...move, expenseCategoryId: cat, description });
        else await store.put('transactions', { ...t, categoryId: cat, description });
        n++;
      }
    }
    closeSheet();
    toast(n ? `${n} movimientos actualizados ✓` : 'No cambiaste nada');
  });
}

export function openMonthClose(ctx) {
  const s = summarize(ctx);
  const left = s.income - s.expense;
  const closed = Number(ctx.settings.monthClosed?.[ctx.month]) || 0;
  const free = left - closed;
  const wishes = ctx.wishlist.filter((w) => !w.deleted && w.status === 'pending' && w.price > w.savedAmount);
  const rows = s.byCategory.filter((c) => c.spent || c.budget).sort((a, b) => b.spent - a.spent).slice(0, 8);
  const line = (label, value) => `<div class="kv"><dt>${label}</dt><dd class="num">${value}</dd></div>`;
  const signed = (n) => `${n < 0 ? '−' : ''}${esc(money(Math.abs(n)))}`;
  const root = openSheet(`
    ${sheetHeader(`Cierre de ${monthLabel(ctx.month)}`)}
    <dl class="kv-list">${line('Entró', signed(s.income))}${line('Salió', signed(s.expense))}${line(left < 0 ? 'Faltó' : 'Sobró', signed(Math.abs(left)))}</dl>
    <h3 class="section-title">En qué se fue</h3>
    <dl class="kv-list compact">${rows.map((c) => line(esc(c.name), `${esc(money(c.spent))}${c.budget ? ` <small class="${c.spent > c.budget ? 'bad' : 'muted'}">de ${esc(money(c.budget))}</small>` : ''}`)).join('')}</dl>
    ${closed ? `<p class="hint">Ya apartaste ${esc(money(closed))} de este mes.</p>` : ''}
    ${free > 0 && wishes.length ? `<form novalidate>
      <h3 class="section-title">Apartar el sobrante</h3>
      <label class="field"><span>Deseo</span><select class="input" name="wish">${wishes.map((w) => `<option value="${esc(w.id)}">${esc(w.name)} (faltan ${esc(money(w.price - w.savedAmount))})</option>`).join('')}</select></label>
      <label class="field"><span>Monto</span>${moneyInputHtml({ name: 'amount', value: Math.min(free, wishes[0].price - wishes[0].savedAmount) })}</label>
      <div class="btn-row end sheet-actions"><button type="submit" class="btn primary grow">Abonar</button></div>
    </form>` : ''}`);
  const form = root.querySelector('form');
  if (!form) return;
  bindMoneyInput(form.elements.amount);
  form.elements.wish.addEventListener('change', () => {
    const w = wishes.find((x) => x.id === form.elements.wish.value);
    form.elements.amount.value = number(Math.min(free, w.price - w.savedAmount));
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const w = wishes.find((x) => x.id === form.elements.wish.value);
    const amount = parseMoney(form.elements.amount.value);
    if (!(amount > 0) || amount > free) return toast(`Puedes apartar hasta ${money(free)}.`);
    form.querySelector('[type="submit"]').disabled = true;
    const before = await store.getSetting('monthClosed', {});
    await store.put('wishlist', { ...w, savedAmount: w.savedAmount + amount });
    await store.setSetting('monthClosed', { ...before, [ctx.month]: closed + amount });
    closeSheet();
    toast(`Abonaste ${money(amount)} a ${w.name} ✓`, { actionLabel: 'Deshacer', onAction: async () => { await store.put('wishlist', w); await store.setSetting('monthClosed', before); } });
  });
}
