// Tarjeta "Próximos pagos" de Inicio y alta de pagos periódicos en dólares (se pagan con OnTop y no llegan por correo).

import * as store from '../store.js';
import { upcomingPayments, addDays, nextCharge } from '../upcoming.js';
import { TX, USD, createUsdMove, newId, todayStr, parseUsdCents } from '../model.js';
import { suggestCountMonth } from '../recurring.js';
import { getTrmOn } from '../trm.js';
import { esc, money, usd, usdPlain, dateLabel } from '../format.js';
import { openSheet, closeSheet, sheetHeader, toast } from './components.js';
import { countNote } from './monthfield.js';
import { saveMove, removeMove } from './usd.js';

const subsOf = (ctx) => (Array.isArray(ctx.settings.usdSubs) ? ctx.settings.usdSubs : []);

export function upcomingCard(ctx, loanStatuses) {
  const list = upcomingPayments({
    transactions: ctx.transactions, budgets: ctx.budgets, categories: ctx.categories, templates: ctx.settings.templates,
    subs: subsOf(ctx), usd: ctx.usd, loanStatuses, today: ctx.today,
  });
  const pending = list.filter((p) => !p.paid);
  const paid = list.filter((p) => p.paid);
  const item = (p) => `<li>
    <span class="up-name">${esc(p.name)}<small class="${p.overdue ? 'bad' : 'muted'}">${p.date ? `${esc(dateLabel(p.date))}${p.overdue ? ' · atrasado' : ''}` : 'sin fecha'}</small></span>
    <strong class="num">${esc(p.kind === 'usd' ? usd(p.cents) : money(p.amount))}</strong>
    ${p.kind === 'usd' ? `<span class="up-actions">
      ${p.date <= addDays(ctx.today, 3) ? `<button type="button" class="btn small primary" data-sub-pay="${esc(p.sub.id)}" data-date="${p.date}">Ya se cobró</button>
      <button type="button" class="btn small ghost" data-sub-skip="${esc(p.sub.id)}" data-date="${p.date}">Saltar</button>` : ''}
      <button type="button" class="btn small ghost" data-sub-edit="${esc(p.sub.id)}">Editar</button></span>` : ''}
  </li>`;
  return `<section class="card" aria-labelledby="up-title">
    <div class="card-head"><h2 id="up-title">Próximos pagos</h2><span class="small muted">15 días</span></div>
    ${pending.length ? `<ul class="up-list">${pending.map(item).join('')}</ul>` : '<p class="hint">Nada pendiente.</p>'}
    ${paid.length ? `<p class="hint">Ya pagado este mes: ${paid.map((p) => esc(p.name)).join(', ')}.</p>` : ''}
    ${hiddenSubs(ctx, list)}
    <button type="button" class="btn ghost small" data-sub-new>+ Pago en dólares</button>
  </section>`;
}

/** Los que no tienen cobro en la ventana: siguen a la mano para editarlos o eliminarlos. */
function hiddenSubs(ctx, list) {
  const rest = subsOf(ctx).filter((s) => !list.some((p) => p.sub?.id === s.id));
  return rest.length ? `<ul class="up-list">${rest.map((s) => `<li><span class="up-name">${esc(s.name)}<small class="muted">próximo: ${esc(dateLabel(nextCharge(s, ctx.usd)))}</small></span>
    <button type="button" class="btn small ghost" data-sub-edit="${esc(s.id)}">Editar</button></li>`).join('')}</ul>` : '';
}

const setNext = async (id, nextDate) => {
  const subs = await store.getSetting('usdSubs', []);
  await store.setSetting('usdSubs', subs.map((s) => (s.id === id ? { ...s, nextDate } : s)));
};

export function bindUpcoming(view, ctx) {
  view.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sub-new], [data-sub-edit], [data-sub-pay], [data-sub-skip]');
    if (!b) return;
    if (b.dataset.subNew !== undefined) return editSub(ctx);
    const sub = subsOf(ctx).find((s) => s.id === (b.dataset.subEdit || b.dataset.subPay || b.dataset.subSkip));
    if (!sub) return;
    if (b.dataset.subEdit) return editSub(ctx, sub);
    const due = b.dataset.date;
    const after = addDays(due, sub.everyDays);
    if (b.dataset.subSkip) {
      await setNext(sub.id, after);
      return toast('Cobro saltado', { actionLabel: 'Deshacer', onAction: () => setNext(sub.id, sub.nextDate) });
    }
    b.disabled = true;
    const id = `sub:${sub.id}:${due}`;
    if ((await store.get('usd', id))?.deleted === false) return setNext(sub.id, after);   // ya estaba registrado
    const date = due < ctx.today ? due : ctx.today;
    const manual = Number(ctx.settings.usdRate);
    const rate = date === ctx.today && manual > 0 ? manual : (await getTrmOn(date))?.value;
    if (!rate) { b.disabled = false; return toast('Sin tasa del dólar: regístralo a mano.'); }
    const rec = createUsdMove({ id, kind: USD.OUT, cents: sub.cents, cop: Math.round(sub.cents / 100 * rate),
      expenseCategoryId: sub.categoryId, description: sub.name, date });
    const { month } = suggestCountMonth({ type: TX.EXPENSE, date, categoryId: sub.categoryId, description: sub.name, amount: rec.cop },
      { transactions: ctx.transactions, categories: ctx.categories, templates: ctx.settings.templates });
    await saveMove(rec, { countMonth: month });
    await setNext(sub.id, after);
    toast(`${sub.name} registrado ✓${countNote(month)}`, { actionLabel: 'Deshacer', onAction: async () => { await removeMove(rec); await setNext(sub.id, sub.nextDate); } });
  });
}

function editSub(ctx, item = null) {
  const s = item || { name: '', cents: 0, categoryId: 'otros', everyDays: 28, nextDate: todayStr() };
  const cats = ctx.categories.filter((c) => c.type === TX.EXPENSE);
  const root = openSheet(`
    ${sheetHeader(item ? 'Editar pago en dólares' : 'Pago periódico en dólares')}
    <form class="form-grid" novalidate>
      <label class="field"><span>Nombre</span><input class="input" name="name" value="${esc(s.name)}" placeholder="ej. Preply"></label>
      <label class="field"><span>Valor (US$)</span><input class="input money-input" name="cents" inputmode="decimal" value="${s.cents ? esc(usdPlain(s.cents)) : ''}" placeholder="0,00"></label>
      <label class="field"><span>Categoría</span><select class="input" name="categoryId">${cats.map((c) => `<option value="${esc(c.id)}"${c.id === s.categoryId ? ' selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Cada cuántos días</span><input class="input" type="number" name="everyDays" min="1" max="366" value="${esc(s.everyDays)}"></label>
      <label class="field"><span>Próximo cobro</span><input class="input" type="date" name="nextDate" value="${esc(item ? nextCharge(s, ctx.usd) : s.nextDate)}"></label>
      <p class="errors" role="alert"></p>
      <div class="btn-row end sheet-actions">${item ? '<button type="button" class="btn ghost danger" data-delete>Eliminar</button>' : ''}
        <button type="submit" class="btn primary grow">Guardar</button></div>
    </form>`);
  const form = root.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const rec = { id: item?.id || newId(), name: String(f.get('name')).trim(), cents: parseUsdCents(f.get('cents')), categoryId: f.get('categoryId'),
      everyDays: Math.max(1, Math.round(Number(f.get('everyDays'))) || 28), nextDate: f.get('nextDate') };
    if (!rec.name || !rec.cents || !rec.nextDate) { root.querySelector('.errors').textContent = 'Completa nombre, valor y fecha.'; return; }
    await store.setSetting('usdSubs', item ? subsOf(ctx).map((x) => (x.id === rec.id ? rec : x)) : [...subsOf(ctx), rec]);
    closeSheet();
    toast('Guardado ✓');
  });
  root.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const before = subsOf(ctx);
    await store.setSetting('usdSubs', before.filter((x) => x.id !== item.id));
    closeSheet();
    toast('Eliminado', { actionLabel: 'Deshacer', onAction: () => store.setSetting('usdSubs', before) });
  });
}
