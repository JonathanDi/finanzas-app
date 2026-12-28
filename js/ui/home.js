// Vista Inicio: indicadores del mes (balance, presupuesto, por pagar, ahorro, deudas), alertas,
// categorías y movimientos recientes.

import { monthSummary, dailySeries, previousMonth, loanStatus, loansSummary, availableFunds, openingsFromSettings, salaryPlan } from '../analytics.js';
import { openReconcile } from './reconcile.js';
import { upcomingCard, bindUpcoming } from './upcoming.js';
import * as store from '../store.js';
import * as sync from '../sync.js';
import { getTrm, effectiveRate } from '../trm.js';
import { loadDemo, clearDemo, hasDemo } from '../demo.js';
import { computeAlerts } from '../alerts.js';
import { LOAN, LOAN_CATEGORY, TX, ACCOUNTS, ONTOP, usdTransferRows, budgetMonthOf, createBudget } from '../model.js';
import { esc, money, moneyShort, pct, dateLabel, usd, fxRate, addMonths, monthLabel, MONTHS } from '../format.js';
import { viewHead, emptyState, meter, statusTag, catIcon, txItem, readLocal, writeLocal, confirmDialog, toast, CHEVRON } from './components.js';
import { cumulativeChart, donutChart } from './charts.js';
import { pickAndImport } from './settings.js';

const DISMISSED_KEY = 'finanzas.dismissedAlerts';
const DONUT_SLICES = 6;
const RECENT = 5;
const TOP_ALERTS = 3;
const TOP_CATEGORIES = 6;

// Desplegables abiertos: se conservan entre renders (p. ej. al guardar un movimiento).
const open = { pending: false, alerts: false, cats: false };

export function summarize(ctx, month = ctx.month) {
  return monthSummary({
    transactions: ctx.transactions, budgets: ctx.budgets, planned: ctx.planned, categories: ctx.categories,
    month, today: ctx.today, warnPct: (Number(ctx.settings.warnPct) || 80) / 100, loans: ctx.loans,
  });
}

let trmRequested = null;   // día de la última consulta (la app instalada puede quedar abierta varios días)

export function render(el, ctx) {
  // La tasa para valorar los dólares: una consulta de TRM por sesión; si cambia, se redibuja.
  if (trmRequested !== ctx.today) {
    trmRequested = ctx.today;
    const before = effectiveRate(ctx.settings)?.value;
    getTrm(ctx.today).then((t) => {
      // Sin red llega la guardada de otro día (o nada): se reintenta en el próximo render, pero NO se
      // redibuja por ella (con tasa manual, `before` nunca coincide y se entraría en un bucle).
      if (!t || t.fetchedOn !== ctx.today) { trmRequested = null; return; }
      if (t.value !== before && document.body.dataset.route === '/') ctx.refresh();
    });
  }
  if (!ctx.transactions.length && !ctx.budgets.length && !ctx.planned.length && !ctx.loans.length) {
    el.innerHTML = onboarding();
    el.querySelector('[data-import]').addEventListener('click', () => pickAndImport());
    el.querySelector('[data-first]').addEventListener('click', () => ctx.quickAdd());
    el.querySelector('[data-demo]').addEventListener('click', () => startDemo());
    return;
  }

  const s = summarize(ctx);
  const prev = summarize(ctx, previousMonth(ctx.month));
  const loanStatuses = loanStatus({ loans: ctx.loans, transactions: ctx.transactions, today: ctx.today });
  const dismissed = new Set(readLocal(DISMISSED_KEY, []));
  const alerts = computeAlerts({
    summary: s, prevSummary: prev, transactions: ctx.transactions, wishlist: ctx.wishlist, settings: ctx.settings, today: ctx.today,
    loanStatuses,
  }).filter((a) => !dismissed.has(a.id));

  el.innerHTML = `<div class="home-view">
    ${viewHead('Inicio')}
    ${hasDemo(ctx) ? demoBanner() : ''}
    ${ctx.mailPending?.length ? mailBanner(ctx.mailPending.length) : ''}
    ${kpis(s, ctx, loanStatuses)}
    ${salaryCard(s, ctx, loanStatuses)}
    <div class="dash">
      <div class="stack span-7">
        ${alerts.length ? alertsCard(alerts) : ''}
        ${upcomingCard(ctx, loanStatuses)}
        ${categoriesCard(s)}
      </div>
      <div class="stack span-5">
        ${ctx.isDesktop ? chartCards(s) : ''}
        ${recentCard(ctx)}
      </div>
    </div>
  </div>`;

  const view = el.querySelector('.home-view');
  view.querySelector('[data-reconcile]')?.addEventListener('click', () => openReconcile({ data: ctx, today: ctx.today }));
  view.querySelector('[data-copy-budget]')?.addEventListener('click', (e) => copyBudget(ctx, e.currentTarget.dataset.copyBudget));
  bindUpcoming(view, ctx);
  view.querySelector('[data-review-mail]')?.addEventListener('click', () => ctx.reviewMail());
  view.querySelector('[data-pending]')?.addEventListener('toggle', (e) => { open.pending = e.currentTarget.open; });
  view.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dismiss], [data-more], [data-add-income], [data-clear-demo]');
    if (!b) return;
    if (b.dataset.clearDemo !== undefined) { removeDemo(); return; }
    if (b.dataset.addIncome !== undefined) { ctx.quickAdd({ prefill: { type: TX.INCOME } }); return; }
    if (b.dataset.more) {
      const key = b.dataset.more;
      open[key] = !open[key];
      const box = b.closest('section');
      box.classList.toggle('show-all', open[key]);
      b.setAttribute('aria-expanded', String(open[key]));
      b.textContent = open[key] ? 'Ver menos' : b.dataset.label;
      return;
    }
    const id = b.dataset.dismiss;
    dismissed.add(id);
    writeLocal(DISMISSED_KEY, [...dismissed].slice(-200));
    b.closest('li').remove();
    toast('Alerta descartada', {
      actionLabel: 'Deshacer',
      onAction: () => {
        const list = new Set(readLocal(DISMISSED_KEY, []));
        list.delete(id);
        writeLocal(DISMISSED_KEY, [...list]);
        if (document.body.dataset.route === '/') ctx.refresh();
      },
    });
  });

  if (ctx.isDesktop && s.expense > 0) {
    cumulativeChart(el.querySelector('#chart-cum'), dailySeries({ transactions: ctx.transactions, budgets: ctx.budgets, planned: ctx.planned, month: ctx.month }), ctx.today);
    donutChart(el.querySelector('#chart-donut'), donutItems(s));
  }
}

function onboarding() {
  return `
    ${viewHead('Bienvenido 👋')}
    <div class="card">
      ${emptyState('📊', 'Aún no hay datos en este dispositivo. Empieza registrando un movimiento, explora con datos de prueba, o importa tu respaldo.', `
        <div class="btn-row center">
          <button type="button" class="btn primary" data-first>Registrar mi primer movimiento</button>
          <button type="button" class="btn" data-demo>Cargar datos de prueba</button>
        </div>
        <div class="btn-row center" style="margin-top:8px">
          <button type="button" class="btn ghost small" data-import>Importar respaldo (JSON)</button>
          <a class="btn ghost small" href="#/ajustes?s=sync">Configurar sincronización</a>
        </div>
        <p class="hint" style="margin-top:16px">Los datos de prueba (≈30 movimientos, 2 préstamos y 2 compras de dólares) se pueden borrar de una vez.</p>`)}
    </div>`;
}

function mailBanner(n) {
  return `<div class="demo-banner mail-banner" role="status"><span><strong>${n} ${n === 1 ? 'movimiento detectado' : 'movimientos detectados'}</strong> en tu correo por revisar.</span>
    <button type="button" class="btn small primary" data-review-mail>Revisar</button></div>`;
}

function demoBanner() {
  return `<div class="demo-banner" role="status"><span>Estás viendo <strong>datos de prueba</strong>.</span>
    <button type="button" class="btn small" data-clear-demo>Borrar datos de prueba</button></div>`;
}

async function startDemo() {
  // Con la sincronización activa los datos de prueba viajarían al repositorio: se avisa antes.
  if (await sync.isConfigured()) {
    const ok = await confirmDialog({
      title: '¿Cargar datos de prueba?',
      message: 'Tienes la sincronización conectada: estos datos de prueba también se enviarán a tu repositorio hasta que los borres.',
      ok: 'Cargar',
    });
    if (!ok) return;
  }
  const n = await loadDemo();
  toast(`${n} movimientos de prueba cargados`);
}

async function removeDemo() {
  const ok = await confirmDialog({
    title: '¿Borrar los datos de prueba?',
    message: 'Se eliminan solo los movimientos, préstamos y compras de dólares de prueba. Tus datos reales no se tocan.',
    ok: 'Borrar', danger: true,
  });
  if (!ok) return;
  await clearDemo();
  toast('Datos de prueba borrados');
}

/* ---------- Sueldo ---------- */

const monthName = (m) => MONTHS[Number(m.slice(5, 7)) - 1].toLowerCase();

/** El sueldo que ya llegó: el del mes siguiente si ya está (lo estás gastando), si no el del mes visible. */
function salaryCard(s, ctx, loanStatuses) {
  const plan = (summary) => salaryPlan({ transactions: ctx.transactions, summary, loanStatuses, today: ctx.today });
  const next = ctx.month === ctx.today.slice(0, 7) ? plan(summarize(ctx, addMonths(ctx.month, 1))) : null;
  const p = next || plan(s);
  if (!p) return '';
  const prev = previousMonth(p.month);
  const has = (m) => ctx.budgets.some((b) => b.month === m && b.amount > 0 && !b.deleted);
  const line = (label, value, sign = '−') => `<div class="kv"><dt>${label}</dt><dd class="num">${value ? sign : ''}${esc(money(value))}</dd></div>`;
  return `<section class="card salary-card" aria-label="Sueldo de ${esc(monthName(p.month))}">
    <div class="card-head"><h2>Sueldo de ${esc(monthName(p.month))}</h2></div>
    <dl class="kv-list">
      ${line('Llegó', p.salary, '')}
      ${line('Ya gastado', p.spent)}
      ${line('Fijos y cuotas por pagar', p.pending)}
      ${p.planned ? line('Planeado solo ese mes', p.planned) : ''}
      <div class="kv total"><dt>Te queda libre</dt><dd class="num ${p.free < 0 ? 'bad' : ''}">${p.free < 0 ? '−' : ''}${esc(money(Math.abs(p.free)))}</dd></div>
    </dl>
    ${has(p.month) ? '' : `<p class="hint">${esc(monthLabel(p.month))} no tiene presupuesto, así que los fijos por pagar no se están descontando.</p>
      ${has(prev) ? `<button type="button" class="btn primary small" data-copy-budget="${p.month}">Copiar el de ${esc(monthName(prev))}</button>` : ''}`}
  </section>`;
}

async function copyBudget(ctx, month) {
  const prev = previousMonth(month);
  const made = ctx.budgets.filter((b) => b.month === prev && b.amount > 0 && !b.deleted)
    .map((b) => createBudget({ month, categoryId: b.categoryId, amount: b.amount }));
  for (const b of made) await store.put('budgets', b);
  toast(`Presupuesto de ${monthName(month)} copiado`, { actionLabel: 'Deshacer', onAction: async () => { for (const b of made) await store.put('budgets', { ...b, amount: 0 }); } });
}

/* ---------- Indicadores ---------- */

function kpis(s, ctx, loanStatuses) {
  const loans = loansSummary(loanStatuses);
  const debts = loans.owed > 0 ? debtsTile(loans) : '';
  return `<section class="kpis top-kpis" aria-label="Indicadores principales">
    ${liquidTile(ctx)}
    ${flowTile(s)}
    ${budgetTile(s)}
  </section>
  <section class="kpis home-kpis ${debts ? 'has-debts' : ''}" aria-label="Más indicadores del mes">
    ${pendingTile(s, loanStatuses)}
    ${savingsTile(s, ctx)}
    ${debts}
  </section>`;
}

/** Disponible hoy por cuenta: Banco, Nequi, Efectivo y OnTop (en US$, con su equivalente en pesos). Ver analytics.availableFunds. */
function liquidTile(ctx) {
  const eff = effectiveRate(ctx.settings);
  const f = availableFunds({ transactions: ctx.transactions, usd: ctx.usd, loans: ctx.loans, openings: openingsFromSettings(ctx.settings), today: ctx.today, rate: eff?.value });
  const signed = (n, fmt) => `${n < 0 ? '−' : ''}${esc(fmt(Math.abs(n)))}`;
  const accounts = ACCOUNTS.map((a) => `<li><span aria-hidden="true">${a.icon}</span> ${esc(a.name)} <strong class="${f.accounts[a.id] < 0 ? 'bad' : ''}">${signed(f.accounts[a.id], money)}</strong></li>`).join('');
  const hasUsd = f.ontopCents !== 0;
  const ontop = `<li><a href="#/patrimonio?t=dolares"><span aria-hidden="true">${ONTOP.icon}</span> ${esc(ONTOP.name)} <strong class="${f.ontopCents < 0 ? 'bad' : ''}">${signed(f.ontopCents, usd)}</strong>
    ${hasUsd ? `<small>${f.complete ? `≈ ${signed(f.ontopCop, money)}` : 'Sin TRM para pasarlo a pesos'}</small>` : ''}</a></li>`;
  const approx = hasUsd && f.complete;
  const note = !f.complete ? 'Solo pesos: no incluye OnTop porque no hay TRM disponible.'
    : approx ? `Aproximado: incluye OnTop a ${eff.manual ? 'tu tasa' : 'la TRM'} de ${esc(fxRate(eff.value))}` : 'Lo que tienes hoy en tus cuentas';
  const negative = f.total < 0 ? 'Saldo negativo: ¿falta tu saldo inicial? <a href="#/ajustes">Configúralo</a>' : '';
  return `<div class="kpi hero k-liquid">
    <div class="label">${f.complete ? 'Disponible' : 'Disponible en pesos'}</div>
    <div class="value hero-value ${f.total >= 0 ? '' : 'bad'}">${approx ? '≈ ' : ''}${signed(f.total, money)}</div>
    <div class="sub">${[negative, negative && !hasUsd ? '' : note].filter(Boolean).join('<br>')}</div>
    <ul class="acct-list" aria-label="Saldo por cuenta">${accounts}${ontop}</ul>
    <button type="button" class="btn ghost small" data-reconcile>Cuadrar saldos</button>
  </div>`;
}

/** Flujo neto del mes = ingresos − gastos del período seleccionado. */
function flowTile(s) {
  const cls = s.net >= 0 ? 'good' : 'bad';
  const sub = s.income > 0
    ? `Entró <strong>${esc(moneyShort(s.income))}</strong> · Salió <strong>${esc(moneyShort(s.expense))}</strong>`
    : `Salió <strong>${esc(moneyShort(s.expense))}</strong> <button type="button" class="link-btn own-line" data-add-income>Registra ingresos</button>`;
  return `<div class="kpi k-flow">
    <div class="label">Flujo neto del mes</div>
    <div class="value ${cls}">${s.net < 0 ? '−' : s.net > 0 ? '+' : ''}${esc(money(Math.abs(s.net)))}</div>
    <div class="sub">${sub}</div>
  </div>`;
}

/** Presupuesto: gastado de presupuestado, barra con la marca del día del mes y proyección. */
function budgetTile(s) {
  if (!s.budgetTotal) {
    return `<a class="kpi k-budget" href="#/presupuesto">
      <div class="label">Presupuesto</div>
      <div class="value">—</div>
      <div class="sub link">Define tu presupuesto ${CHEVRON}</div>
    </a>`;
  }
  const used = s.expense / s.budgetTotal;
  const projectedOver = s.isCurrentMonth && s.projectedExpense > s.budgetTotal;
  const cls = used > 1 ? 'over' : (projectedOver || (s.isCurrentMonth && used > s.monthProgress + 0.05)) ? 'warn' : 'ok';
  const tone = cls === 'over' ? 'bad' : cls === 'warn' ? 'warn' : 'good';
  let line;
  if (s.isCurrentMonth) line = `Proyección: ${esc(moneyShort(s.projectedExpense))} al cierre`;
  else if (s.daysElapsed > 0) line = used > 1 ? `Cerraste ${esc(moneyShort(s.expense - s.budgetTotal))} por encima` : `Te sobraron ${esc(moneyShort(s.budgetTotal - s.expense))}`;
  else line = 'Mes por empezar';
  const marker = s.isCurrentMonth
    ? `<i class="marker" style="left:calc(${(s.monthProgress * 100).toFixed(1)}% - 1px)" title="Hoy"></i>` : '';
  return `<a class="kpi k-budget" href="#/presupuesto">
    <div class="label">Presupuesto <span class="label-end">${esc(pct(used))}</span></div>
    <div class="value">${esc(money(s.expense))} <span class="of">de ${esc(moneyShort(s.budgetTotal))}</span></div>
    <div class="meter pace ${cls}" role="img" aria-label="Gastado ${esc(pct(used))} del presupuesto${s.isCurrentMonth ? ` con ${esc(pct(s.monthProgress))} del mes transcurrido` : ''}">
      <span style="width:${Math.min(100, used * 100).toFixed(1)}%"></span>${marker}
    </div>
    <div class="sub split"><span class="${tone}">${line}</span>${s.isCurrentMonth ? `<span class="muted">Día ${s.daysElapsed} de ${s.daysInMonth}</span>` : ''}</div>
  </a>`;
}

/**
 * Por pagar: fijos presupuestados sin pagar + cuotas de préstamos recibidos pendientes del mes.
 * La lista suma lo mismo que el total: la parte de "Pago de préstamos" ya cubierta por las cuotas
 * se muestra como cuotas (por persona) y no dos veces (ver monthSummary.pendingLoanPayments).
 */
function pendingItems(s, loanStatuses) {
  const loanCatId = LOAN_CATEGORY[LOAN.RECEIVED];
  const loans = s.isCurrentMonth
    ? loanStatuses.filter((l) => l.direction === LOAN.RECEIVED && l.status !== 'paid' && l.installmentPendingThisMonth > 0)
    : [];
  const loanDue = loans.reduce((n, l) => n + l.installmentPendingThisMonth, 0);
  const items = [];
  for (const c of s.byCategory) {
    if (!c.fixed || !(c.budget > c.spent)) continue;
    let amount = c.budget - c.spent;
    if (c.categoryId === loanCatId) amount = Math.max(0, amount - loanDue);
    if (amount > 0) items.push({ icon: c, name: c.name, amount, href: `#/movimientos?cat=${encodeURIComponent(c.categoryId)}` });
  }
  for (const l of loans) {
    items.push({
      icon: { icon: '🏦', color: '#5c7cfa' }, name: `Cuota a ${l.person}`, amount: l.installmentPendingThisMonth,
      meta: l.nextDueDate ? dateLabel(l.nextDueDate) : '', href: '#/prestamos',
    });
  }
  return items.sort((a, b) => b.amount - a.amount);
}

function pendingTile(s, loanStatuses) {
  const total = (s.pendingFixed || 0) + (s.pendingLoanPayments || 0);
  const items = pendingItems(s, loanStatuses);
  const n = items.length;
  if (!n) {
    return `<div class="kpi k-pending">
      <div class="label">Por pagar${s.isCurrentMonth ? ' este mes' : ''}</div>
      <div class="value">${esc(money(total))}</div>
      <div class="sub good">✓ Fijos y cuotas al día</div>
    </div>`;
  }
  return `<details class="kpi k-pending" data-pending ${open.pending ? 'open' : ''}>
    <summary>
      <span class="label">Por pagar${s.isCurrentMonth ? ' este mes' : ''}</span>
      <span class="value">${esc(money(total))}</span>
      <span class="sub link">${n} ${n === 1 ? 'pendiente' : 'pendientes'} <span class="toggle-icon" aria-hidden="true">${CHEVRON}</span></span>
    </summary>
    <ul class="pending-list">${items.map((i) => `
      <li><a href="${esc(i.href)}">
        ${catIcon(i.icon)}
        <span class="p-name">${esc(i.name)}${i.meta ? `<small>${esc(i.meta)}</small>` : ''}</span>
        <span class="num">${esc(money(i.amount))}</span>
      </a></li>`).join('')}
    </ul>
  </details>`;
}

function savingsTile(s, ctx) {
  const goal = Number(ctx.settings.savingsGoalPct) || 0;
  if (s.savingsRate == null) {
    return `<div class="kpi k-savings">
      <div class="label">Ahorro</div>
      <div class="value muted">—</div>
      <div class="sub">Sin ingresos este mes</div>
    </div>`;
  }
  const ok = s.savingsRate * 100 >= goal;
  return `<div class="kpi k-savings">
    <div class="label">Ahorro</div>
    <div class="value">${esc(pct(s.savingsRate))}</div>
    <div class="sub ${ok ? 'good' : 'bad'}">${ok ? '▲' : '▼'} Meta ${goal} %</div>
  </div>`;
}

function debtsTile(loans) {
  const next = loans.nextPayment;
  return `<a class="kpi k-debts" href="#/prestamos">
    <div class="label">Deudas</div>
    <div class="value">${esc(moneyShort(loans.owed))}</div>
    <div class="sub">${next ? `Cuota ${esc(dateLabel(next.date))}` : 'Sin cuota próxima'}</div>
  </a>`;
}

/* ---------- Alertas y categorías ---------- */

function moreButton(key, total, shown) {
  if (total <= shown) return '';
  const label = `Ver todas (${total})`;
  return `<button type="button" class="btn ghost small more-btn" data-more="${key}" data-label="${esc(label)}" aria-expanded="${open[key]}">${open[key] ? 'Ver menos' : esc(label)}</button>`;
}

function alertsCard(alerts) {
  return `<section class="card ${open.alerts ? 'show-all' : ''}" aria-labelledby="alerts-title">
    <div class="card-head"><h2 id="alerts-title">Alertas</h2></div>
    <ul class="alerts">${alerts.map((a, i) => `
      <li class="alert ${esc(a.level)} ${i >= TOP_ALERTS ? 'extra' : ''}">
        <span class="a-icon" aria-hidden="true">${esc(a.icon)}</span>
        <div class="a-body">
          <div class="a-title">${esc(a.title)}</div>
          <div class="a-msg">${esc(a.message)}</div>
          ${a.action ? `<a class="a-action" href="${esc(a.action.href)}">${esc(a.action.label)}</a>` : ''}
        </div>
        <button type="button" class="dismiss" data-dismiss="${esc(a.id)}" aria-label="Descartar alerta"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg></button>
      </li>`).join('')}
    </ul>
    ${moreButton('alerts', alerts.length, TOP_ALERTS)}
  </section>`;
}

function categoriesCard(s) {
  if (!s.byCategory.length) {
    return `<section class="card"><div class="card-head"><h2>Categorías</h2></div>${emptyState('🧾', 'Cuando registres gastos verás aquí en qué se va tu dinero', '<button type="button" class="btn primary" data-action="quick-add">Registrar un gasto</button>')}</section>`;
  }
  return `<section class="card ${open.cats ? 'show-all' : ''}" aria-labelledby="cats-title">
    <div class="card-head"><h2 id="cats-title">Categorías</h2><a href="#/presupuesto">Presupuesto</a></div>
    <ul class="cat-list">${s.byCategory.map((c, i) => `
      <li class="${i >= TOP_CATEGORIES ? 'extra' : ''}"><a class="cat-row" href="#/movimientos?cat=${encodeURIComponent(c.categoryId)}">
        ${catIcon(c)}
        <span class="cat-name"><span class="nm">${esc(c.name)}</span>${statusTag(c.status === 'unbudgeted' ? '' : c.status, c.pct)}</span>
        <span class="cat-amt"><strong>${esc(moneyShort(c.spent))}</strong>${c.budget ? ` <span class="of">/ ${esc(moneyShort(c.budget))}</span>` : ''}</span>
        ${c.budget ? meter(c.pct, c.status, `${c.name}: ${pct(c.pct)} del presupuesto`) : ''}
      </a></li>`).join('')}
    </ul>
    ${moreButton('cats', s.byCategory.length, TOP_CATEGORIES)}
  </section>`;
}

function donutItems(s) {
  const spent = s.byCategory.filter((c) => c.spent > 0);
  const top = spent.slice(0, DONUT_SLICES).map((c) => ({ name: c.name, value: c.spent, color: c.color }));
  const rest = spent.slice(DONUT_SLICES).reduce((n, c) => n + c.spent, 0);
  if (rest > 0) top.push({ name: 'Otras', value: rest, color: '#adb5bd' });
  return top;
}

function chartCards(s) {
  if (!s.expense) return '';
  const items = donutItems(s);
  return `
    <section class="card">
      <div class="card-head"><h2>Gasto acumulado</h2></div>
      <div class="legend"><span><i style="background:var(--s1)"></i>Real</span>${s.budgetTotal ? '<span><i style="background:var(--ideal)"></i>Ritmo ideal</span>' : ''}</div>
      <div class="chart-box short"><canvas id="chart-cum" role="img" aria-label="Gasto acumulado por día frente al ritmo ideal"></canvas></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Distribución del gasto</h2></div>
      <div class="donut-wrap">
        <div class="chart-box"><canvas id="chart-donut" role="img" aria-label="Gasto por categoría"></canvas></div>
        <ul class="donut-legend">${items.map((i) => `
          <li><i style="background:${esc(i.color)}"></i><span>${esc(i.name)}</span><span class="num">${esc(pct(i.value / s.expense))}</span></li>`).join('')}
        </ul>
      </div>
    </section>`;
}

function recentCard(ctx) {
  const recent = [...ctx.transactions, ...usdTransferRows(ctx.usd)]
    // Lo pagado este mes aunque cuente para otro, y lo que cuenta para este aunque se pagara antes.
    .filter((t) => t.date.startsWith(ctx.month) || budgetMonthOf(t) === ctx.month)
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, RECENT);
  return `<section class="card" aria-labelledby="recent-title">
    <div class="card-head"><h2 id="recent-title">Recientes</h2><a href="#/movimientos">Ver todos</a></div>
    ${recent.length
    ? `<ul class="tx-list">${recent.map((t) => txItem(t, ctx.catMap.get(t.categoryId), { showDate: true })).join('')}</ul>`
    : emptyState('🧾', 'Aún no hay movimientos este mes', '<button type="button" class="btn primary" data-action="quick-add">Registrar un gasto</button>')}
  </section>`;
}
