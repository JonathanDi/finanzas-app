// Vista Inicio: KPIs del mes, ritmo, alertas, categorías y movimientos recientes.

import { monthSummary, dailySeries, previousMonth, loanStatus, loansSummary } from '../analytics.js';
import { computeAlerts } from '../alerts.js';
import { esc, money, moneyShort, pct, dateLabel } from '../format.js';
import { monthNav, emptyState, meter, statusTag, catIcon, txItem, readLocal, writeLocal } from './components.js';
import { cumulativeChart, donutChart } from './charts.js';
import { pickAndImport } from './settings.js';

const DISMISSED_KEY = 'finanzas.dismissedAlerts';
const DONUT_SLICES = 6;
const RECENT = 6;

export function summarize(ctx, month = ctx.month) {
  return monthSummary({
    transactions: ctx.transactions, budgets: ctx.budgets, categories: ctx.categories,
    month, today: ctx.today, warnPct: (Number(ctx.settings.warnPct) || 80) / 100, loans: ctx.loans,
  });
}

export function render(el, ctx) {
  if (!ctx.transactions.length && !ctx.budgets.length && !ctx.loans.length) {
    el.innerHTML = onboarding();
    el.querySelector('[data-import]').addEventListener('click', () => pickAndImport());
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

  el.innerHTML = `
    <div class="view-head">
      <h1>Inicio</h1>
      ${monthNav(ctx.month, ctx.maxMonth)}
    </div>
    ${kpis(s, ctx)}
    <div class="dash">
      <div class="stack span-7">
        ${paceCard(s)}
        ${alerts.length ? alertsCard(alerts) : ''}
        ${categoriesCard(s)}
      </div>
      <div class="stack span-5">
        ${loansCard(loansSummary(loanStatuses))}
        ${ctx.isDesktop ? chartCards(s) : ''}
        ${recentCard(s, ctx)}
      </div>
    </div>`;

  el.querySelector('.alerts')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dismiss]');
    if (!b) return;
    dismissed.add(b.dataset.dismiss);
    writeLocal(DISMISSED_KEY, [...dismissed].slice(-200));
    b.closest('li').remove();
  });

  if (ctx.isDesktop && s.expense > 0) {
    cumulativeChart(el.querySelector('#chart-cum'), dailySeries({ transactions: ctx.transactions, budgets: ctx.budgets, month: ctx.month }), ctx.today);
    donutChart(el.querySelector('#chart-donut'), donutItems(s));
  }
}

function onboarding() {
  return `
    <div class="view-head"><h1>Bienvenido 👋</h1></div>
    <div class="card">
      ${emptyState('📊', 'Aún no hay datos en este dispositivo. Importa tu respaldo una vez, o conecta la sincronización para traer lo que ya registraste en otro dispositivo.', `
        <div class="btn-row" style="justify-content:center">
          <button type="button" class="btn primary" data-import>Importar mis datos (JSON)</button>
          <a class="btn" href="#/ajustes?s=sync">Configurar sincronización</a>
        </div>
        <p class="hint" style="margin-top:16px">También puedes empezar de cero: toca <strong>+</strong> para registrar tu primer gasto.</p>`)}
    </div>`;
}

function kpis(s, ctx) {
  const goal = Number(ctx.settings.savingsGoalPct) || 0;
  const expected = Number(ctx.settings.monthlyIncomeExpected) || 0;

  let allowance;
  if (!s.budgetTotal) {
    allowance = kpi('Disponible por día', '—', '<a href="#/presupuesto">Define tu presupuesto</a>', 'hero');
  } else if (s.remainingBudget < 0) {
    allowance = kpi('Disponible por día', money(0), `<span class="bad">Excedido por ${esc(money(-s.remainingBudget))}</span>`, 'hero');
  } else if (!s.daysRemaining) {
    allowance = kpi('Sobrante del mes', money(s.remainingBudget), 'Mes cerrado', 'hero');
  } else {
    // Muestra lo libre de verdad: lo restante menos los fijos que aún falta pagar.
    const days = `${s.daysRemaining} ${s.daysRemaining === 1 ? 'día' : 'días'}`;
    const loanDue = s.pendingLoanPayments || 0;
    const reserved = s.pendingFixed + loanDue;
    const minus = [
      s.pendingFixed > 0 ? ` − ${esc(moneyShort(s.pendingFixed))} de fijos por pagar` : '',
      loanDue > 0 ? ` − ${esc(moneyShort(loanDue))} de cuotas de préstamo pendientes` : '',
    ].join('');
    const sub = `${esc(moneyShort(s.remainingBudget))} restantes${minus} · ${days}`;
    const short = reserved > s.remainingBudget
      ? `<br><span class="bad">Faltan ${esc(moneyShort(reserved - s.remainingBudget))} para cubrir ${loanDue > 0 ? (s.pendingFixed > 0 ? 'fijos y cuotas' : 'las cuotas') : 'los fijos'}</span>` : '';
    allowance = kpi('Libre por día', money(s.freeDailyAllowance), sub + short, 'hero');
  }

  const spentSub = s.isCurrentMonth && s.expense
    ? `Proyección al cierre ${esc(moneyShort(s.projectedExpense))}`
    : `${s.byCategory.reduce((n, c) => n + c.count, 0)} gastos`;
  const budgetSub = s.budgetTotal ? `Usado ${esc(pct(s.budgetUsedPct))}` : 'Sin presupuesto';
  const incomeSub = expected ? `Esperado ${esc(moneyShort(expected))}` : 'Aún sin ingresos';
  const savings = s.savingsRate == null
    ? kpi('Ahorro', '—', 'Registra ingresos para calcularlo')
    : kpi('Ahorro', pct(s.savingsRate), `<span class="${s.savingsRate * 100 >= goal ? 'good' : 'bad'}">Meta ${goal} %</span>`);

  return `<section class="kpis" aria-label="Indicadores del mes">
    ${allowance}
    ${kpi('Gastado', money(s.expense), spentSub)}
    ${kpi('Presupuesto', money(s.budgetTotal), budgetSub)}
    ${kpi('Ingresos', money(s.income), s.income ? `Neto ${esc(moneyShort(s.net))}` : incomeSub)}
    ${savings}
  </section>`;
}

/** subHtml ya viene escapado. */
function kpi(label, value, subHtml, cls = '') {
  return `<div class="kpi ${cls}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${subHtml}</div></div>`;
}

function paceCard(s) {
  if (!s.budgetTotal) {
    return `<section class="card"><h2>Ritmo del mes</h2>
      <p class="muted small" style="margin-top:6px">Define un presupuesto para comparar tu gasto con el avance del mes.</p></section>`;
  }
  const used = s.expense / s.budgetTotal;
  // El veredicto usa la proyección (incluye fijos pendientes), no solo lo gastado,
  // para no contradecir las alertas.
  const projectedOver = s.isCurrentMonth && s.projectedExpense > s.budgetTotal;
  const cls = used > 1 ? 'over' : (projectedOver || used > s.monthProgress + 0.05) ? 'warn' : 'ok';
  const verdict = used > 1 ? 'Superaste el presupuesto del mes.'
    : projectedOver ? `Proyección: cierras en ${moneyShort(s.projectedExpense)}.`
      : cls === 'warn' ? 'Vas más rápido que el calendario.'
        : 'Vas a buen ritmo.';
  return `<section class="card">
    <div class="card-head"><h2>Ritmo del mes</h2><span class="small ${cls === 'ok' ? 'good' : 'bad'}">${esc(verdict)}</span></div>
    <div class="pace">
      <div class="meter ${cls}" role="img" aria-label="Gastado ${esc(pct(used))} del presupuesto con ${esc(pct(s.monthProgress))} del mes transcurrido">
        <span style="width:${Math.min(100, used * 100).toFixed(1)}%"></span>
        <i class="marker" style="left:calc(${(s.monthProgress * 100).toFixed(1)}% - 1px)"></i>
      </div>
    </div>
    <div class="pace-legend">
      <span><i style="background:var(--${cls === 'ok' ? 'accent' : cls === 'warn' ? 'warn' : 'danger'})"></i>Gastado ${esc(pct(used))} · ${esc(moneyShort(s.expense))} de ${esc(moneyShort(s.budgetTotal))}</span>
      <span><i style="background:var(--ink);width:2px"></i>Mes transcurrido ${esc(pct(s.monthProgress))}</span>
    </div>
  </section>`;
}

function alertsCard(alerts) {
  return `<section class="card" aria-labelledby="alerts-title">
    <div class="card-head"><h2 id="alerts-title">Alertas</h2><span class="muted small">${alerts.length}</span></div>
    <ul class="alerts">${alerts.map((a) => `
      <li class="alert ${esc(a.level)}">
        <span class="a-icon" aria-hidden="true">${esc(a.icon)}</span>
        <div>
          <div class="a-title">${esc(a.title)}</div>
          <div class="a-msg">${esc(a.message)}</div>
          ${a.action ? `<a class="a-action" href="${esc(a.action.href)}">${esc(a.action.label)} →</a>` : ''}
        </div>
        <button type="button" class="dismiss" data-dismiss="${esc(a.id)}" aria-label="Descartar alerta">✕</button>
      </li>`).join('')}
    </ul>
  </section>`;
}

/** Acceso a Préstamos (en el celular no están en la barra inferior). */
function loansCard(sum) {
  let detail = 'Registra lo que te prestaron o prestaste y sus pagos';
  if (sum.activeCount) {
    const parts = [];
    if (sum.owed > 0) parts.push(`Debes ${esc(money(sum.owed))}`);
    if (sum.nextPayment) parts.push(`próxima cuota ${esc(moneyShort(sum.nextPayment.amount))} el ${esc(dateLabel(sum.nextPayment.date))}`);
    if (sum.owedToMe > 0) parts.push(`te deben ${esc(money(sum.owedToMe))}`);
    detail = parts.join(' · ') || 'Préstamos al día';
  }
  return `<section class="card" aria-label="Préstamos">
    <a class="loan-link" href="#/prestamos">
      <span class="cat-icon" aria-hidden="true">🏦</span>
      <strong>Préstamos</strong>
      <span class="go">Ver →</span>
      <span class="small muted">${detail}</span>
    </a>
  </section>`;
}

function categoriesCard(s) {
  if (!s.byCategory.length) {
    return `<section class="card"><h2>Categorías</h2>${emptyState('🧾', 'Aún no hay movimientos este mes')}</section>`;
  }
  return `<section class="card" aria-labelledby="cats-title">
    <div class="card-head"><h2 id="cats-title">Por categoría</h2><a href="#/presupuesto">Presupuesto →</a></div>
    <ul class="cat-list">${s.byCategory.map((c) => `
      <li><a class="cat-row" href="#/movimientos?cat=${encodeURIComponent(c.categoryId)}">
        ${catIcon(c)}
        <span class="cat-name">${esc(c.name)}${statusTag(c.status, c.pct)}</span>
        <span class="cat-amt"><strong>${esc(moneyShort(c.spent))}</strong>${c.budget ? ` <span class="of">/ ${esc(moneyShort(c.budget))}</span>` : ''}</span>
        ${c.budget ? meter(c.pct, c.status, `${c.name}: ${pct(c.pct)} del presupuesto`) : ''}
      </a></li>`).join('')}
    </ul>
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
      <div class="legend"><span><i style="background:var(--s1)"></i>Real</span>${s.budgetTotal ? '<span><i style="background:var(--ideal)"></i>Ritmo ideal del presupuesto</span>' : ''}</div>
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

function recentCard(s, ctx) {
  const recent = ctx.transactions
    .filter((t) => t.date.startsWith(ctx.month))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, RECENT);
  return `<section class="card" aria-labelledby="recent-title">
    <div class="card-head"><h2 id="recent-title">Recientes</h2><a href="#/movimientos">Ver todos →</a></div>
    ${recent.length
    ? `<ul class="tx-list">${recent.map((t) => txItem(t, ctx.catMap.get(t.categoryId), { showDate: true })).join('')}</ul>`
    : emptyState('🧾', 'Aún no hay movimientos este mes', '<button type="button" class="btn primary" data-action="quick-add">Registrar un gasto</button>')}
  </section>`;
}
