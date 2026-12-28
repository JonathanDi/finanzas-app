// Mini test runner sin dependencias. Abrir tests/tests.html desde un servidor estático
// (p. ej. `python -m http.server` en la raíz del proyecto) y ver resultados en la página y consola.

import {
  DEFAULT_CATEGORIES, DEFAULT_SETTINGS, SYNCED_SETTINGS, DEVICE_SETTINGS, EPOCH_ISO,
  createTransaction, createLoan, validateLoan, createWishItem,
  createUsdMove, validateUsdMove, parseUsdCents, SYNCED_STORES,
} from '../js/model.js';
import {
  monthSummary, dailySeries, monthlyTrend, categoryMonthlyMatrix, weekdayPattern,
  averageMonthlyNet, wishlistPlan, previousMonth, spendingByCategory, loanStatus, loansSummary,
  wishPlan, wishPlansSummary, usdAccount, usdFeesMonthly, liquidity, usdPosition, healthMetrics,
  accountBalances, openingsFromSettings, budgetsByCategory, budgetDayOf, availableFunds, salaryPlan,
} from '../js/analytics.js';
import { usd, usdPlain, addMonths, monthRange, daysInMonth, parseDate, dateLabel } from '../js/format.js';
import { mergeSettings, mergeEntity } from '../js/sync.js';
import { computeAlerts } from '../js/alerts.js';
import { dueRecurring, applyRecurring, recurringId, createTemplate, templateToTransaction, coveredRecurring, recurringCandidates, suggestCountMonth } from '../js/recurring.js';
import { parseQuickEntry, suggestCategory, normalize } from '../js/categorizer.js';
import {
  parseBancolombiaEmail, parseCopAmount, emailToTransaction, isBancolombiaSender, counterpartyTag, mailTxId,
  inboxPathFor, inboxItem, inboxToTransactions, senderAuthenticated, classifyMail, mergeInbox,
} from '../js/bancolombia.js';
import { parseMoney, parsePastedMoney, transactionsCsv } from '../js/ui/components.js';
import { gmfAmount, gmfApplies, buildOntopRecord, feeCopFor, usdTransferRows, walletOf, budgetMonthOf, createPlanned, validatePlanned, buildAdjustment } from '../js/model.js';
import { parseOntopEmail } from '../js/ontop.js';
import { upcomingPayments, nextCharge } from '../js/upcoming.js';
import * as fx from './fixtures.js';

// ---------- runner ----------
const results = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

class AssertionError extends Error {}

function assert(cond, msg = 'assert falló') {
  if (!cond) throw new AssertionError(msg);
}
function assertEqual(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) {
    throw new AssertionError(`${msg} → esperado ${JSON.stringify(expected)}, obtenido ${JSON.stringify(actual)}`);
  }
}
function assertClose(actual, expected, eps = 1e-6, msg = '') {
  if (!(Math.abs(actual - expected) <= eps)) {
    throw new AssertionError(`${msg} → esperado ≈${expected}, obtenido ${actual}`);
  }
}
function assertDeep(actual, expected, msg = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${msg} → esperado ${e}, obtenido ${a}`);
}

async function run() {
  for (const t of tests) {
    try {
      await t.fn();
      results.push({ name: t.name, ok: true });
      console.log(`✔ ${t.name}`);
    } catch (err) {
      results.push({ name: t.name, ok: false, error: err.message });
      console.error(`✘ ${t.name}\n   ${err.message}`);
    }
  }
  render();
}

function render() {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const summary = `${passed} pasaron · ${failed} fallaron · ${results.length} en total`;
  console.log(`\n${summary}`);
  document.title = `${failed ? '✘' : '✔'} ${summary}`;
  const root = document.getElementById('results');
  const header = document.createElement('h2');
  header.textContent = summary;
  header.className = failed ? 'fail' : 'pass';
  const list = document.createElement('ul');
  for (const r of results) {
    const li = document.createElement('li');
    li.className = r.ok ? 'pass' : 'fail';
    li.textContent = `${r.ok ? '✔' : '✘'} ${r.name}${r.ok ? '' : ` — ${r.error}`}`;
    list.append(li);
  }
  root.replaceChildren(header, list);
}

// ---------- fixture pequeño (cálculos verificables a mano) ----------
const MONTH = '2026-11';
const TODAY = '2026-11-10'; // 10 días transcurridos, 21 restantes (incluye hoy), noviembre = 30 días
const smallCategories = [
  { id: 'a', name: 'A', type: 'expense', fixed: false },
  { id: 'b', name: 'B', type: 'expense', fixed: true },
  { id: 'c', name: 'C', type: 'expense', fixed: false },
  { id: 'd', name: 'D', type: 'expense', fixed: false },
  { id: 's', name: 'Salario', type: 'income' },
];
const smallBudgets = [
  { id: '2026-11:a', month: MONTH, categoryId: 'a', amount: 100000 },
  { id: '2026-11:b', month: MONTH, categoryId: 'b', amount: 50000 },
  { id: '2026-11:d', month: MONTH, categoryId: 'd', amount: 200000 },
  { id: '2026-11:x', month: MONTH, categoryId: 'd', amount: 999999, deleted: true },
];
const t = (id, date, categoryId, amount, extra = {}) => ({ id, type: 'expense', date, categoryId, amount, description: '', ...extra });
const smallTx = [
  t('t1', '2026-11-02', 'a', 60000),
  t('t2', '2026-11-05', 'a', 50000),
  t('t3', '2026-11-03', 'c', 30000),
  t('t4', '2026-11-08', 'd', 70000),
  t('t5', '2026-11-04', 'a', 999999, { deleted: true }),
  t('t6', '2026-10-03', 'a', 40000),
];
const small = () => monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY });

// ---------- categorizer ----------
const QUICK_CASES = [
  ['almuerzo 17000', 17000, 'almuerzo'],
  ['17k almuerzo', 17000, 'almuerzo'],
  ['taxi 35.000', 35000, 'taxi'],
  ['taxi 35,000', 35000, 'taxi'],
  ['mercado 1,2m', 1200000, 'mercado'],
  ['1.5M arriendo', 1500000, 'arriendo'],
  ['$50.000 café', 50000, 'café'],
  ['almuerzo 17 mil', 17000, 'almuerzo'],
  ['Almuerzo 09 17000', 17000, 'Almuerzo 09'],
  ['  Almuerzo   2 personas 34000 ', 34000, 'Almuerzo 2 personas'],
  ['cuota 1.234.567', 1234567, 'cuota'],
];
for (const [input, amount, description] of QUICK_CASES) {
  test(`parseQuickEntry("${input}")`, () => {
    assertDeep(parseQuickEntry(input), { amount, description });
  });
}
test('parseQuickEntry sin monto', () => {
  assertDeep(parseQuickEntry('solo texto'), { amount: null, description: 'solo texto' });
  assertDeep(parseQuickEntry(''), { amount: null, description: '' });
});

test('normalize quita tildes, números y puntuación', () => {
  assertEqual(normalize('  Café  Éxito #2! Ñame '), 'cafe exito name');
  assertEqual(normalize(null), '');
});

test('suggestCategory por keyword (la más larga gana)', () => {
  const opts = { categories: DEFAULT_CATEGORIES, transactions: [] };
  assertDeep(suggestCategory('Almuerzo', opts), { categoryId: 'almuerzos', confidence: 0.7, source: 'keyword' });
  assertEqual(suggestCategory('compra comida gatos', opts).categoryId, 'comida-gatos');
  assertEqual(suggestCategory('compra comida gatos', opts).confidence, 0.85);
  assertEqual(suggestCategory('Taxi al aeropuerto', opts).categoryId, 'viajes');
  assertDeep(suggestCategory('xyz', opts), { categoryId: null, confidence: 0, source: null });
});

test('suggestCategory aprende del historial', () => {
  const transactions = [
    { id: 'h1', type: 'expense', description: 'Donas Krispy', categoryId: 'restaurantes', amount: 9000, date: '2026-11-01' },
    { id: 'h2', type: 'expense', description: 'Donas krispy', categoryId: 'restaurantes', amount: 9000, date: '2026-11-08' },
    { id: 'h3', type: 'expense', description: 'Donas krispy', categoryId: 'otros', amount: 9000, date: '2026-11-09', deleted: true },
  ];
  const r = suggestCategory('donas krispy', { categories: DEFAULT_CATEGORIES, transactions });
  assertDeep(r, { categoryId: 'restaurantes', confidence: 1, source: 'history' });
});

test('suggestCategory respeta el tipo', () => {
  const opts = { categories: DEFAULT_CATEGORIES, transactions: [] };
  assertEqual(suggestCategory('reembolso', { ...opts, type: 'expense' }).categoryId, null);
  assertEqual(suggestCategory('Quincena', { ...opts, type: 'income' }).categoryId, 'salario');
});

// ---------- analytics ----------
test('monthSummary: totales y presupuesto', () => {
  const s = small();
  assertEqual(s.expense, 210000, 'expense');
  assertEqual(s.income, 0, 'income');
  assertEqual(s.net, -210000, 'net');
  assertEqual(s.savingsRate, null, 'savingsRate');
  assertEqual(s.budgetTotal, 350000, 'budgetTotal');
  assertClose(s.budgetUsedPct, 0.6, 1e-9, 'budgetUsedPct');
  assertEqual(s.isCurrentMonth, true);
  assertEqual(s.daysInMonth, 30);
  assertEqual(s.daysElapsed, 10);
  assertEqual(s.daysRemaining, 21);
  assertEqual(s.dailyAvgExpense, 21000);
  assertEqual(s.remainingBudget, 140000);
  assertClose(s.dailyAllowance, 140000 / 21, 1e-9, 'dailyAllowance');
  // Sin presupuesto se proyecta como lo ya gastado (compra puntual), no linealmente.
  assertEqual(s.projectedExpense, 620000, 'projectedExpense');
  assertEqual(s.pendingFixed, 50000, 'pendingFixed');
  assertClose(s.freeDailyAllowance, (140000 - 50000) / 21, 1e-9, 'freeDailyAllowance');
  assertEqual(s.unbudgetedSpent, 30000, 'unbudgetedSpent');
  assertDeep(s.topExpenses.map((x) => x.amount), [70000, 60000, 50000, 30000], 'topExpenses');
});

test('monthSummary: categorías, estados y proyección', () => {
  const rows = Object.fromEntries(small().byCategory.map((c) => [c.categoryId, c]));
  assertDeep(small().byCategory.map((c) => c.categoryId), ['a', 'd', 'c', 'b'], 'orden por gasto');
  assertEqual(rows.a.status, 'over');
  assertClose(rows.a.pct, 1.1, 1e-9, 'pct a');
  assertEqual(rows.a.projected, 330000);
  assertEqual(rows.a.count, 2);
  assertEqual(rows.d.status, 'warn', 'd proyecta 210k > 200k');
  assertEqual(rows.d.projected, 210000);
  assertEqual(rows.c.status, 'unbudgeted');
  assertEqual(rows.c.pct, null);
  assertEqual(rows.b.status, 'ok');
  assertEqual(rows.b.projected, 50000, 'fija proyecta a su presupuesto');
  assert(!('s' in rows), 'categoría de ingreso no aparece');
});

test('monthSummary: warnPct configurable', () => {
  const s = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: '2026-11-30', warnPct: 0.3 });
  assertEqual(s.byCategory.find((c) => c.categoryId === 'd').status, 'warn');
  assertEqual(s.daysRemaining, 1);
});

test('monthSummary: mes pasado y futuro', () => {
  const past = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: '2026-10', today: TODAY });
  assertEqual(past.daysElapsed, 31);
  assertEqual(past.daysRemaining, 0);
  assertEqual(past.dailyAllowance, 0);
  assertEqual(past.byCategory[0].status, 'unbudgeted');
  assertEqual(past.projectedExpense, 40000);
  const future = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: '2026-12', today: TODAY });
  assertEqual(future.daysElapsed, 0);
  assertEqual(future.monthProgress, 0);
  assertEqual(future.byCategory.length, 0);
});

test('monthSummary: datos vacíos', () => {
  const s = monthSummary({ transactions: [], budgets: [], categories: [], month: MONTH, today: TODAY });
  assertEqual(s.expense, 0);
  assertEqual(s.budgetUsedPct, null);
  assertEqual(s.dailyAllowance, 0);
  assertDeep(s.byCategory, []);
});

test('monthSummary: fixture realista de noviembre', () => {
  const s = monthSummary({ ...fx, month: fx.MONTH, today: fx.TODAY });
  assertEqual(s.expense, 2104000);
  assertEqual(s.budgetTotal, 3445000);
  assertEqual(s.projectedExpense, 4354454);
  assertEqual(s.unbudgetedSpent, 1169000);
  assertEqual(s.pendingFixed, 2013000);
  assertClose(s.dailyAllowance, 1341000 / 9, 1e-6);
  const alm = s.byCategory.find((c) => c.categoryId === 'almuerzos');
  assertEqual(alm.spent, 489000);
  assertEqual(alm.status, 'over');
  assertEqual(s.byCategory.find((c) => c.categoryId === 'arena-gatos').status, 'ok', 'fija al 96 % no alerta');
  assertEqual(s.byCategory.find((c) => c.categoryId === 'ropa').status, 'unbudgeted');
});

test('dailySeries: longitud, acumulado y línea ideal', () => {
  const series = dailySeries({ transactions: smallTx, budgets: smallBudgets, month: MONTH });
  assertEqual(series.length, 30);
  assertEqual(series[0].date, '2026-11-01');
  assertEqual(series[4].cumExpense, 140000, 'día 5');
  assertEqual(series[29].cumExpense, 210000, 'día 30');
  assertEqual(series[14].idealCum, 175000, 'ideal día 15');
  assertEqual(series[29].idealCum, 350000, 'ideal día 30');
  assertEqual(dailySeries({ transactions: [], budgets: [], month: '2026-02' }).length, 28);
});

test('monthlyTrend, matriz y averageMonthlyNet', () => {
  const trend = monthlyTrend({ transactions: smallTx, endMonth: MONTH, months: 2 });
  assertDeep(trend.map((m) => [m.month, m.expense]), [['2026-10', 40000], ['2026-11', 210000]]);
  const matrix = categoryMonthlyMatrix({ transactions: smallTx, categories: smallCategories, endMonth: MONTH, months: 2 });
  assertDeep(matrix.months, ['2026-10', '2026-11']);
  assertDeep(matrix.rows[0], { categoryId: 'a', name: 'A', color: '#adb5bd', values: [40000, 110000] });
  assertEqual(averageMonthlyNet({ transactions: smallTx, endMonth: MONTH, months: 3 }), -125000);
  assertEqual(averageMonthlyNet({ transactions: [], endMonth: MONTH }), 0);
});

test('weekdayPattern: Lun..Dom', () => {
  const p = weekdayPattern({ transactions: smallTx, month: MONTH });
  assertDeep(p.map((d) => d.label), ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']);
  assertDeep(p[0], { weekday: 1, label: 'Lun', total: 60000, count: 1 });
  assertEqual(p[6].weekday, 0);
  assertEqual(p[6].total, 70000);
});

test('previousMonth y spendingByCategory', () => {
  assertEqual(previousMonth('2026-01'), '2025-12');
  assertDeep(spendingByCategory(smallTx, MONTH), { a: 110000, c: 30000, d: 70000 });
});

test('wishlistPlan', () => {
  const wl = [
    { id: 'A', name: 'A', price: 1000000, savedAmount: 200000, priority: 2, status: 'pending' },
    { id: 'B', name: 'B', price: 300000, savedAmount: 0, priority: 1, status: 'pending' },
    { id: 'C', name: 'C', price: 0, savedAmount: 0, priority: 1, status: 'pending' },
    { id: 'D', name: 'D', price: 10, savedAmount: 0, priority: 1, status: 'bought' },
    { id: 'E', name: 'E', price: 10, savedAmount: 0, priority: 1, status: 'pending', deleted: true },
  ];
  const plan = wishlistPlan({ wishlist: wl, monthlySavingsCapacity: 250000, availableNow: 300000, fromMonth: '2026-11' });
  assertDeep(plan.map((w) => w.id), ['B', 'C', 'A']);
  const [b, c, a] = plan;
  assertDeep([b.remaining, b.monthsToAfford, b.affordableNow, b.etaMonth], [300000, 2, true, '2027-01']);
  assertDeep([c.needsPrice, c.monthsToAfford, c.affordableNow, c.etaMonth], [true, null, false, null]);
  assertDeep([a.remaining, a.monthsToAfford, a.affordableNow, a.etaMonth], [800000, 4, false, '2027-03']);
  const noCapacity = wishlistPlan({ wishlist: wl, monthlySavingsCapacity: 0 });
  assertEqual(noCapacity.find((w) => w.id === 'A').monthsToAfford, null);
});

// ---------- alerts ----------
test('computeAlerts: fixture pequeño', () => {
  const alerts = computeAlerts({ summary: small(), transactions: smallTx, wishlist: [], settings: DEFAULT_SETTINGS, today: TODAY });
  assertDeep(alerts.map((a) => a.id), [
    'over:a:2026-11', 'total-over:2026-11', 'pace:d:2026-11', 'no-income:2026-11',
  ]);
  const pace = alerts.find((a) => a.id === 'pace:d:2026-11');
  assert(pace.message.includes('/día'), 'pace sugiere tope diario');
  assertEqual(alerts[0].action.href, '#/movimientos?cat=a');
});

test('computeAlerts: fixture realista de noviembre', () => {
  const summary = monthSummary({ ...fx, month: fx.MONTH, today: fx.TODAY });
  const prevSummary = monthSummary({ ...fx, month: previousMonth(fx.MONTH), today: fx.TODAY });
  const alerts = computeAlerts({ summary, prevSummary, transactions: fx.transactions, wishlist: fx.wishlist, settings: DEFAULT_SETTINGS, today: fx.TODAY });
  const ids = alerts.map((a) => a.id);
  assertDeep(ids, [
    'over:almuerzos:2026-11', 'total-over:2026-11',
    'unbudgeted:2026-11', 'large:fx-34',
    'no-income:2026-11', 'spike:ropa:2026-11', 'spike:almuerzos:2026-11', 'wish-noprice',
  ]);
  const levels = alerts.map((a) => a.level);
  assertDeep(levels, ['danger', 'danger', 'warning', 'warning', 'info', 'info', 'info', 'info']);
  assert(alerts.every((a) => a.title && a.message && a.icon), 'todas tienen título, mensaje e ícono');
});

test('computeAlerts: entradas vacías no fallan', () => {
  assertDeep(computeAlerts(), []);
  assertDeep(computeAlerts({}), []);
  const empty = monthSummary({ transactions: [], budgets: [], categories: [], month: MONTH, today: TODAY });
  assert(Array.isArray(computeAlerts({ summary: empty })), 'retorna arreglo');
});

test('computeAlerts: ahorro y deseos alcanzables', () => {
  const tx = [
    { id: 'i1', type: 'income', date: '2026-11-01', categoryId: 's', amount: 1000000 },
    { id: 'e1', type: 'expense', date: '2026-11-02', categoryId: 'a', amount: 30000 },
  ];
  const summary = monthSummary({ transactions: tx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY });
  const wishlist = [{ id: 'w', name: 'Gafas', price: 80000, savedAmount: 0, priority: 1, status: 'pending' }];
  const alerts = computeAlerts({ summary, transactions: tx, wishlist, settings: DEFAULT_SETTINGS, today: TODAY });
  const ids = alerts.map((a) => a.id);
  assert(ids.includes('savings-ok:2026-11'), `ahorro ok en ${ids}`);
  assert(ids.includes('wish-affordable:2026-11'), `deseo alcanzable en ${ids}`);
  assert(!ids.includes('no-income:2026-11'), 'hay ingresos');
});

// ---------- préstamos ----------
const loan = (extra = {}) => ({
  id: 'L1', direction: 'received', person: 'Mamá', principal: 2000000, totalToPay: 2000000,
  date: '2026-09-01', dueDate: null, installmentAmount: 500000, paymentDay: 15, notes: '', status: 'active', ...extra,
});
const pay = (id, date, amount, loanId = 'L1', extra = {}) => ({
  id, type: 'expense', date, categoryId: 'pago-prestamo', amount, description: '', loanId, ...extra,
});
const statusOf = (l, txs = [], today = TODAY) => loanStatus({ loans: [l], transactions: txs, today })[0];

test('model: createLoan, validateLoan y loanId en transacciones', () => {
  const l = createLoan({ person: ' Mamá ', principal: '2000000', paymentDay: '15' });
  assertDeep([l.direction, l.person, l.totalToPay, l.paymentDay, l.installmentAmount, l.dueDate, l.status],
    ['received', 'Mamá', 2000000, 15, 0, null, 'active']);
  assertEqual(createLoan({ paymentDay: 0 }).paymentDay, null);
  assertEqual(createLoan({ paymentDay: 32 }).paymentDay, null);
  assertEqual(createLoan({ direction: 'given' }).direction, 'given');
  assertDeep(validateLoan(l), []);
  assert(validateLoan(createLoan({ principal: 0 })).length >= 2, 'sin persona ni monto');
  assert(validateLoan(createLoan({ person: 'X', principal: 100, totalToPay: 50 })).some((e) => e.includes('total')), 'total < monto');
  assertEqual(createTransaction({ amount: 1 }).loanId, null, 'registro viejo sin loanId');
  assertEqual(createTransaction({ amount: 1, loanId: 'L1' }).loanId, 'L1');
  assert(DEFAULT_CATEGORIES.some((c) => c.id === 'pago-prestamo' && c.type === 'expense' && c.fixed), 'categoría pago (fija: sin alerta de ritmo)');
  assert(DEFAULT_CATEGORIES.some((c) => c.id === 'cobro-prestamo' && c.type === 'income'), 'categoría cobro');
});

test('loanStatus: saldo, progreso y cuota pendiente del mes', () => {
  const txs = [
    pay('p1', '2026-10-15', 500000),
    pay('p2', '2026-11-02', 200000),
    pay('p3', '2026-11-03', 999999, 'L1', { deleted: true }),
    pay('p4', '2026-11-05', 50000, null),
    pay('p5', '2026-11-06', 70000, 'OTRO'),
  ];
  const l = statusOf(loan(), txs);
  assertEqual(l.paid, 700000, 'paid');
  assertEqual(l.balance, 1300000, 'balance');
  assertClose(l.progress, 0.35, 1e-9, 'progress');
  assertEqual(l.paymentsCount, 2);
  assertEqual(l.lastPaymentDate, '2026-11-02');
  assertEqual(l.paidThisMonth, 200000);
  assertEqual(l.installmentPendingThisMonth, 300000);
  assertEqual(l.nextDueDate, '2026-11-15');
  assertEqual(l.daysToDue, 5);
  assertEqual(l.overdue, false);
  assertEqual(l.estimatedPaymentsLeft, 3);
  assertDeep(l.payments.map((p) => p.id), ['p2', 'p1'], 'pagos del más reciente al más viejo');
});

test('loanStatus: día 31 en un mes de 30 días y cuota ya cubierta', () => {
  const l31 = loan({ paymentDay: 31 });
  const a = statusOf(l31);
  assertEqual(a.nextDueDate, '2026-11-30', 'noviembre tiene 30 días');
  assertEqual(a.daysToDue, 20);
  assertEqual(a.installmentPendingThisMonth, 500000);
  const b = statusOf(l31, [pay('p1', '2026-11-05', 500000)]);
  assertEqual(b.installmentPendingThisMonth, 0, 'cuota de noviembre cubierta');
  assertEqual(b.nextDueDate, '2026-12-31', 'siguiente: diciembre');
  assertEqual(statusOf(l31, [], '2027-02-03').nextDueDate, '2027-02-28', 'febrero');
});

test('loanStatus: cuota atrasada, vencido, sin día de pago y primer mes', () => {
  const late = statusOf(loan(), [], '2026-11-20');
  assertEqual(late.nextDueDate, '2026-11-15', 'la cuota pendiente sigue siendo la del 15');
  assertEqual(late.daysToDue, -5);
  assertEqual(late.installmentPendingThisMonth, 500000);

  const overdue = statusOf(loan({ paymentDay: null, installmentAmount: 0, dueDate: '2026-11-01' }));
  assertEqual(overdue.overdue, true);
  assertEqual(overdue.nextDueDate, '2026-11-01', 'sin día de pago → fecha límite');
  assertEqual(overdue.daysToDue, -9);
  assertEqual(overdue.installmentPendingThisMonth, 0);
  assertEqual(overdue.estimatedPaymentsLeft, null);

  const fresh = statusOf(loan({ date: '2026-11-12', paymentDay: 5 }), [], '2026-11-20');
  assertEqual(fresh.installmentPendingThisMonth, 0, 'prestado después del día de pago de este mes');
  assertEqual(fresh.nextDueDate, '2026-12-05');

  const capped = statusOf(loan({ paymentDay: 20, dueDate: '2026-11-18' }), [], TODAY);
  assertEqual(capped.nextDueDate, '2026-11-18', 'nunca después de la fecha límite');
});

test('loanStatus: saldado, intereses, última cuota y borrados', () => {
  const done = statusOf(loan({ totalToPay: 600000 }), [pay('p1', '2026-10-15', 600000)]);
  assertDeep([done.balance, done.progress, done.nextDueDate, done.overdue, done.installmentPendingThisMonth, done.estimatedPaymentsLeft],
    [0, 1, null, false, 0, 0]);
  const interest = statusOf(loan({ totalToPay: 2400000 }), [pay('p1', '2026-10-15', 400000)]);
  assertEqual(interest.balance, 2000000);
  const last = statusOf(loan({ totalToPay: 600000 }), [pay('p1', '2026-10-15', 500000)]);
  assertEqual(last.installmentPendingThisMonth, 100000, 'la última cuota se recorta al saldo');
  const paid = statusOf(loan({ status: 'paid' }));
  assertDeep([paid.nextDueDate, paid.installmentPendingThisMonth], [null, 0], 'marcado como pagado');
  assertEqual(loanStatus({ loans: [loan({ deleted: true })], transactions: [], today: TODAY }).length, 0);
  assertDeep(loanStatus({ loans: undefined, transactions: undefined, today: TODAY }), []);
});

test('loansSummary', () => {
  const loans = [
    loan(),
    loan({ id: 'L2', person: 'Banco', paymentDay: 12, installmentAmount: 100000, totalToPay: 300000 }),
    loan({ id: 'G1', direction: 'given', person: 'Andrés', totalToPay: 400000, principal: 400000 }),
    loan({ id: 'P1', status: 'paid' }),
  ];
  const txs = [pay('p1', '2026-11-02', 200000), pay('g1', '2026-11-03', 100000, 'G1', { type: 'income', categoryId: 'cobro-prestamo' })];
  const sum = loansSummary(loanStatus({ loans, transactions: txs, today: TODAY }));
  assertEqual(sum.owed, 1800000 + 300000, 'owed');
  assertEqual(sum.owedToMe, 300000, 'owedToMe');
  assertEqual(sum.activeCount, 3);
  assertEqual(sum.pendingInstallmentsThisMonth, 300000 + 100000, 'solo recibidos');
  assertDeep(sum.nextPayment, { loanId: 'L2', person: 'Banco', date: '2026-11-12', amount: 100000 });
  assertDeep(loansSummary([]), { owed: 0, owedToMe: 0, activeCount: 0, pendingInstallmentsThisMonth: 0, nextPayment: null });
});

test('monthSummary con préstamos: reserva cuotas en lo libre por día', () => {
  const loans = [loan({ installmentAmount: 60000, totalToPay: 600000 }), loan({ id: 'G1', direction: 'given' })];
  const s = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY, loans });
  assertEqual(s.expense, 210000, 'el préstamo no es gasto');
  assertEqual(s.pendingFixed, 50000);
  assertEqual(s.pendingLoanPayments, 60000, 'cuota recibida pendiente');
  assertClose(s.freeDailyAllowance, (140000 - 50000 - 60000) / 21, 1e-9, 'freeDailyAllowance');
  assertClose(s.dailyAllowance, 140000 / 21, 1e-9, 'dailyAllowance no cambia');
  assertEqual(small().pendingLoanPayments, 0, 'sin préstamos');

  const withPay = monthSummary({
    transactions: [...smallTx, pay('lp', '2026-11-04', 20000)], budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY, loans,
  });
  assertEqual(withPay.expense, 230000, 'el pago sí es gasto');
  assertEqual(withPay.pendingLoanPayments, 40000);

  const past = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: '2026-10', today: TODAY, loans });
  assertEqual(past.pendingLoanPayments, 0, 'solo el mes en curso');

  const cats = [...smallCategories, { id: 'pago-prestamo', name: 'Pago de préstamos', type: 'expense', fixed: true }];
  const budgets = [...smallBudgets, { id: '2026-11:pago-prestamo', month: MONTH, categoryId: 'pago-prestamo', amount: 60000 }];
  const reserved = monthSummary({ transactions: smallTx, budgets, categories: cats, month: MONTH, today: TODAY, loans });
  assertEqual(reserved.pendingFixed, 110000);
  assertEqual(reserved.pendingLoanPayments, 0, 'no cuenta dos veces lo ya presupuestado como fijo');
});

test('computeAlerts: préstamos', () => {
  const loans = [
    loan({ id: 'due5' }),                                                     // cuota el 15 (en 5 días)
    loan({ id: 'due12', person: 'Banco', paymentDay: 22 }),                   // en 12 días
    loan({ id: 'due20', person: 'Tío', paymentDay: 30 }),                     // en 20 días: sin alerta
    loan({ id: 'late', person: 'Ana', paymentDay: null, installmentAmount: 0, dueDate: '2026-11-01' }),
    loan({ id: 'done', person: 'Luis', totalToPay: 100000, principal: 100000 }),
    loan({ id: 'gave', direction: 'given', person: 'Andrés', paymentDay: null, installmentAmount: 0, dueDate: '2026-11-05', totalToPay: 300000, principal: 300000 }),
    loan({ id: 'closed', status: 'paid', dueDate: '2026-10-01' }),
  ];
  const txs = [pay('d1', '2026-10-20', 100000, 'done'), pay('g1', '2026-10-20', 100000, 'gave', { type: 'income' })];
  const loanStatuses = loanStatus({ loans, transactions: txs, today: TODAY });
  const alerts = computeAlerts({ summary: small(), transactions: smallTx, settings: DEFAULT_SETTINGS, today: TODAY, loanStatuses });
  const byId = Object.fromEntries(alerts.map((a) => [a.id, a]));
  assertEqual(byId['loan-overdue:late']?.level, 'danger', 'vencido');
  assertEqual(byId['loan-due:due5:2026-11']?.level, 'warning', 'cuota en 5 días');
  assertEqual(byId['loan-due:due12:2026-11']?.level, 'info', 'cuota en 12 días');
  assert(!alerts.some((a) => a.id.startsWith('loan-due:due20')), 'a 20 días no alerta');
  assertEqual(byId['loan-done:done']?.level, 'success', 'saldado pero activo');
  assertEqual(byId['loan-overdue:gave']?.level, 'info', 'me deben');
  assert(byId['loan-overdue:gave'].title.includes('Andrés te debe'), byId['loan-overdue:gave'].title);
  assert(!alerts.some((a) => a.id.includes('closed')), 'pagados no alertan');
  assert(byId['loan-due:due5:2026-11'].message.includes('500.000'), 'monto en el mensaje');
  assert(alerts.filter((a) => a.id.startsWith('loan-')).every((a) => a.action.href === '#/prestamos'), 'acción a #/prestamos');

  const s = monthSummary({ transactions: smallTx, budgets: smallBudgets, categories: smallCategories, month: MONTH, today: TODAY, loans: [loan({ installmentAmount: 60000 })] });
  // La alerta de "libre por día" se retiró (Inicio muestra "Por pagar este mes"); el dato sigue en el resumen.
  assert(!computeAlerts({ summary: s, settings: DEFAULT_SETTINGS }).some((a) => a.id.startsWith('allowance:')), 'sin alerta allowance');
  assert(s.pendingLoanPayments > 0, 'la cuota pendiente sigue en el resumen');
});

// ---------- planes de ahorro de deseos ----------
const wish = (extra = {}) => ({
  id: 'W1', name: 'Bici', price: 2200000, savedAmount: 0, priority: 2, status: 'pending', ...extra,
});

test('model: planilla por defecto y campos de plan en WishItem', () => {
  const ids = DEFAULT_CATEGORIES.map((c) => c.id);
  assertEqual(ids.indexOf('planilla'), ids.indexOf('servicios-apto') + 1, 'planilla va después de servicios-apto');
  const { order, ...planilla } = DEFAULT_CATEGORIES.find((c) => c.id === 'planilla');
  assertDeep(planilla, {
    id: 'planilla', name: 'Pago de planilla', icon: '🧾', color: '#5c7cfa', type: 'expense',
    keywords: ['planilla', 'pila', 'seguridad social', 'aportes', 'salud y pension', 'pension'], shared: false, fixed: true,
  });
  const old = createWishItem({ id: 'x', name: 'Viejo', price: 100 });   // deseo de una versión anterior
  assertDeep([old.planMonthly, old.planStartMonth, old.planBaseSaved], [0, null, 0], 'sin plan por defecto');
  const p = createWishItem({ name: 'Nuevo', planMonthly: '300000', planStartMonth: '2026-12', planBaseSaved: 5 });
  assertDeep([p.planMonthly, p.planStartMonth, p.planBaseSaved], [300000, '2026-12', 5]);
  assertEqual(createWishItem({ planStartMonth: 'dic' }).planStartMonth, null, 'mes inválido');
});

test('wishPlan: 2.200.000 a 300.000/mes desde dic 2026 → jul 2027', () => {
  const p = wishPlan({ item: wish({ planMonthly: 300000, planStartMonth: '2026-12' }), today: '2026-11-22' });
  assertDeep([p.active, p.remaining, p.monthsNeeded, p.etaMonth, p.started], [true, 2200000, 8, '2027-07', false]);
  assertEqual(p.schedule.length, 8);
  assertDeep(p.schedule[0], { month: '2026-12', amount: 300000, cumulative: 300000 });
  assertDeep(p.schedule[7], { month: '2027-07', amount: 100000, cumulative: 2200000 }, 'última cuota parcial');
  assertDeep([p.expectedSavedByNow, p.onTrack, p.diff], [0, true, 0], 'inicio en el futuro: nada esperado aún');
});

test('wishPlan: avance vs. esperado, base y plan en curso', () => {
  const base = wish({ planMonthly: 300000, planStartMonth: '2026-09' });   // sep, oct, nov → 900.000
  let p = wishPlan({ item: { ...base, savedAmount: 900000 }, today: '2026-11-10' });
  assertDeep([p.expectedSavedByNow, p.onTrack, p.diff, p.started], [900000, true, 0, true]);
  p = wishPlan({ item: { ...base, savedAmount: 600000 }, today: '2026-11-10' });
  assertDeep([p.onTrack, p.diff], [true, -300000], 'falta solo la cuota de este mes');
  p = wishPlan({ item: { ...base, savedAmount: 500000 }, today: '2026-11-10' });
  assertEqual(p.onTrack, false, 'más de una cuota atrasado');
  // Con base: 400.000 ya ahorrados al crear el plan → faltan 1.800.000 = 6 meses.
  p = wishPlan({ item: wish({ savedAmount: 400000, planBaseSaved: 400000, planMonthly: 300000, planStartMonth: '2026-11' }), today: '2026-11-22' });
  assertDeep([p.monthsNeeded, p.etaMonth, p.expectedSavedByNow, p.schedule[0].cumulative], [6, '2027-04', 700000, 700000]);
  // Pasado el fin del plan, lo esperado se queda en el precio.
  p = wishPlan({ item: { ...base, savedAmount: 1000000 }, today: '2028-01-01' });
  assertDeep([p.expectedSavedByNow, p.onTrack], [2200000, false]);
});

test('wishPlan: precio cubierto, sin plan y deseos viejos', () => {
  let p = wishPlan({ item: wish({ savedAmount: 2500000, planMonthly: 300000, planStartMonth: '2026-12' }), today: '2026-11-22' });
  assertDeep([p.active, p.done, p.remaining, p.monthsNeeded, p.onTrack, p.schedule.length], [true, true, 0, 0, true, 0]);
  p = wishPlan({ item: wish({ planMonthly: 0, planStartMonth: '2026-12' }), today: '2026-11-22' });
  assertDeep([p.active, p.monthsNeeded, p.etaMonth, p.onTrack, p.schedule.length], [false, null, null, null, 0]);
  p = wishPlan({ item: { id: 'v', name: 'Viejo', price: 100000, savedAmount: 0, status: 'pending' }, today: '2026-11-22' });
  assertDeep([p.active, p.remaining], [false, 100000], 'sin campos de plan');
  p = wishPlan({ item: wish({ price: 0, planMonthly: 100000 }), today: '2026-11-22' });
  assertEqual(p.active, false, 'sin precio no hay plan');
  p = wishPlan({ item: wish({ planMonthly: 500000 }), today: '2026-11-22' });
  assertEqual(p.startMonth, '2026-11', 'sin mes de inicio arranca este mes');
});

test('wishPlansSummary', () => {
  const wl = [
    wish({ id: 'a', planMonthly: 300000, planStartMonth: '2026-12' }),                      // dic..jul, julio 100.000
    wish({ id: 'b', price: 1000000, planMonthly: 200000, planStartMonth: '2026-11' }),      // nov..mar
    wish({ id: 'c', planMonthly: 0 }),                                                       // sin plan
    wish({ id: 'd', planMonthly: 100000, status: 'bought' }),
    wish({ id: 'e', planMonthly: 100000, deleted: true }),
    wish({ id: 'f', price: 500000, savedAmount: 500000, planMonthly: 100000 }),             // ya cubierto
  ];
  assertDeep(wishPlansSummary(wl), { totalMonthly: 500000, count: 2 }, 'sin mes: suma de cuotas');
  assertDeep(wishPlansSummary(wl, { month: '2026-11', today: '2026-11-22' }), { totalMonthly: 200000, count: 1 }, 'a empieza en diciembre');
  assertDeep(wishPlansSummary(wl, { month: '2026-12', today: '2026-11-22' }), { totalMonthly: 500000, count: 2 });
  assertDeep(wishPlansSummary(wl, { month: '2027-07', today: '2026-11-22' }), { totalMonthly: 300000, count: 2 }, 'a: última cuota parcial; b: plan vencido sin completar → una cuota');
  const bDone = wl.map((w) => (w.id === 'b' ? { ...w, savedAmount: 1000000 } : w));
  assertDeep(wishPlansSummary(bDone, { month: '2027-07', today: '2026-11-22' }), { totalMonthly: 100000, count: 1 }, 'b completado no cuenta');
  assertDeep(wishPlansSummary([], { month: '2026-11' }), { totalMonthly: 0, count: 0 });
  assertDeep(wishPlansSummary(undefined), { totalMonthly: 0, count: 0 });
});

test('computeAlerts: plan de deseo atrasado', () => {
  const wl = [
    wish({ id: 'late', name: 'Bici', savedAmount: 300000, planMonthly: 300000, planStartMonth: '2026-09' }),   // esperado 900.000
    wish({ id: 'ok', name: 'Tenis', price: 600000, savedAmount: 300000, planMonthly: 100000, planStartMonth: '2026-11' }),
  ];
  const alerts = computeAlerts({ summary: small(), wishlist: wl, settings: DEFAULT_SETTINGS, today: TODAY });
  const ids = alerts.map((a) => a.id);
  assert(ids.includes('wish-plan-behind:late'), `atrasado en ${ids}`);
  assert(!ids.includes('wish-plan-behind:ok'), 'al día no alerta');
  const a = alerts.find((x) => x.id === 'wish-plan-behind:late');
  assertEqual(a.level, 'info');
  assert(a.message.includes('900.000') && a.message.includes('600.000'), a.message);
  const noToday = computeAlerts({ summary: small(), wishlist: wl, settings: DEFAULT_SETTINGS });
  assert(!noToday.some((x) => x.id.startsWith('wish-plan-behind')), 'sin today no evalúa planes');
});

// ---------- mes propuesto ----------
test('mes propuesto: segundo pago fijo del mes y gastos después del sueldo', () => {
  const categories = [{ id: 'claro', fixed: true }, { id: 'mercado' }];
  const transactions = [
    { id: 'a', type: 'expense', categoryId: 'claro', amount: 69400, date: '2026-12-05', description: 'Claro' },
    { id: 's', type: 'income', categoryId: 'salario', amount: 1, date: '2026-12-23', countMonth: '2027-01', description: 'Salario' },
  ];
  const templates = [{ recurring: true, type: 'expense', amount: 1914308, name: 'Cuota apto', description: 'Cuota apto' }];
  const of = (p, txs = transactions) => suggestCountMonth({ type: 'expense', description: '', ...p }, { transactions: txs, categories, templates }).month;
  assert(of({ categoryId: 'claro', amount: 69400, date: '2026-12-28' }) === '2027-01', 'segundo fijo');
  assert(of({ categoryId: 'claro', amount: 69400, date: '2026-12-28' }, []) === null, 'primer fijo se queda, aunque ya llegó el sueldo');
  assert(of({ categoryId: 'otros', amount: 1914308, date: '2026-12-28' }, [{ ...transactions[0], categoryId: 'otros', amount: 1914308 }]) === '2027-01', 'recurrente en categoría no fija');
  assert(of({ categoryId: 'mercado', amount: 5000, date: '2026-12-24' }) === '2027-01', 'después del sueldo');
  assert(of({ categoryId: 'mercado', amount: 5000, date: '2026-12-20' }) === null, 'antes del sueldo');
  assert(of({ type: 'income', categoryId: 'mercado', amount: 5000, date: '2026-12-24' }) === null, 'ingresos no');
});

test('cuadrar saldos: pesos como gasto o ingreso, OnTop solo mueve el saldo', () => {
  const short = buildAdjustment({ walletId: 'bank', diff: -500, date: '2026-12-27' }).tx;
  assert(short.type === 'expense' && short.amount === 500 && short.accountId === 'bank', 'falta plata');
  assert(buildAdjustment({ walletId: 'cash', diff: 300, date: '2026-12-27' }).tx.type === 'income', 'sobra plata');
  const m = buildAdjustment({ walletId: 'ontop', diff: 2500, date: '2026-12-27' }).move;
  assert(m.kind === 'in' && m.cents === 2500 && !m.cop, 'OnTop');
  assert(buildAdjustment({ walletId: 'bank', diff: 0, date: '2026-12-27' }) === null, 'ya cuadra');
});

test('sueldo del mes: libre = sueldo − gastado − fijos − planeado', () => {
  const transactions = [{ type: 'income', categoryId: 'salario', amount: 1000, date: '2026-12-23', countMonth: '2027-01' }];
  const summary = { month: '2027-01', expense: 100, pendingFixed: 200, pendingLoanPayments: 50,
    byCategory: [{ fixed: false, budgetOnce: 300, budgetBase: 0, spent: 40 }] };
  assert(salaryPlan({ transactions, summary }).free === 390, 'libre');
  assert(salaryPlan({ transactions: [], summary }) === null, 'sin sueldo');
});

test('correo: repite el nombre que le diste a una cuenta', () => {
  const parsed = { ok: true, kind: 'transfer', instrument: 'account', amount: 5, date: '2026-12-27', destMask: '316', description: 'Transferencia a cuenta *316' };
  const prev = [{ type: 'expense', description: 'Arriendo', date: '2026-12-01', tags: ['cuenta:316'] }];
  assert(emailToTransaction(parsed, { messageId: '1', transactions: prev }).tx.description === 'Arriendo', 'recordado');
  assert(emailToTransaction(parsed, { messageId: '1' }).tx.description === parsed.description, 'sin historial');
});

test('próximos pagos: cobro en dólares cada 28 días, fijos y préstamo fuera del saldo', () => {
  const sub = { id: 'p', name: 'Preply', cents: 12768, everyDays: 28, nextDate: '2026-12-31', categoryId: 'ingles' };
  assert(nextCharge(sub, []) === '2026-12-31', 'sin registrar');
  assert(nextCharge(sub, [{ kind: 'out', cents: 12768, date: '2026-12-30' }]) === '2027-01-28', 'ya cobrado: el siguiente');
  const list = upcomingPayments({ today: '2026-12-27', transactions: [], subs: [sub], categories: [{ id: 'claro', name: 'Claro', type: 'expense', fixed: true }],
    budgets: [{ month: '2026-12', categoryId: 'claro', amount: 69400 }] });
  assert(list.length === 2 && list[0].kind === 'usd' && list[1].date === null, 'dólares y fijo sin fecha');
  const loan = createLoan({ principal: 1000, person: 'x', date: '2026-01-01', offBalance: true });
  assert(accountBalances({ transactions: [], loans: [loan] }).bank === 0, 'ya estaba en el saldo');
});

test('revisión: recibos distintos, repetición generada y dos suscripciones iguales', () => {
  const categories = [{ id: 'serv', fixed: true }];
  const luz = { id: 'a', type: 'expense', categoryId: 'serv', amount: 80000, date: '2026-12-10', description: 'Luz' };
  const of = (p, t, templates = []) => suggestCountMonth({ type: 'expense', categoryId: 'serv', ...p }, { transactions: t, categories, templates }).month;
  assert(of({ amount: 82000, description: 'Internet', date: '2026-12-20' }, [luz]) === null, 'luz no es internet');
  const gen = { id: 'rec:x:2026-12', type: 'expense', categoryId: 'serv', amount: 100, date: '2026-12-12', description: 'Cuota', createdAt: 'a', updatedAt: 'a' };
  assert(of({ amount: 100, description: 'Cuota', date: '2026-12-13' }, [gen]) === null, 'es el mismo pago generado');
  const s = (id) => ({ id, name: id, cents: 999, everyDays: 28, nextDate: '2026-12-27' });
  const list = upcomingPayments({ today: '2026-12-27', transactions: [], categories: [], subs: [s('a'), s('b')], usd: [{ id: 'm', kind: 'out', cents: 999, date: '2026-12-27' }] });
  assert(list.filter((p) => p.date === '2026-12-27').length === 1, 'un pago cubre una sola');
});

// ---------- sincronización de preferencias ----------
test('settings: claves sincronizadas y propias del dispositivo', () => {
  for (const k of ['syncToken', 'syncRepo', 'syncPath', 'lastSyncAt', 'lastPushAt', 'seeded', 'theme']) {
    assert(!SYNCED_SETTINGS.includes(k), `${k} no se sincroniza`);
    assert(DEVICE_SETTINGS.includes(k), `${k} es del dispositivo`);
  }
  for (const k of ['monthlyIncomeExpected', 'savingsGoalPct', 'warnPct']) assert(SYNCED_SETTINGS.includes(k), `${k} se sincroniza`);
});

test('mergeSettings: LWW por clave entre dos dispositivos', () => {
  const T1 = '2026-11-20T10:00:00.000Z';
  const T2 = '2026-11-21T10:00:00.000Z';
  const T3 = '2026-11-22T10:00:00.000Z';
  // Celular (local) cambió el ingreso el 22; el PC (remoto) cambió la meta de ahorro el 21.
  const phone = {
    monthlyIncomeExpected: { value: 5000000, updatedAt: T3 },
    savingsGoalPct: { value: 20, updatedAt: T1 },
    warnPct: { value: 70, updatedAt: T2 },
  };
  const remote = {
    monthlyIncomeExpected: { value: 4000000, updatedAt: T1 },
    savingsGoalPct: { value: 30, updatedAt: T2 },
    warnPct: { value: 70, updatedAt: T2 },
    futuraPreferencia: { value: 'x', updatedAt: T1 },   // de una versión más nueva: se conserva, no se aplica
  };
  const m = mergeSettings(phone, remote);
  assertDeep(m.toApply, { savingsGoalPct: { value: 30, updatedAt: T2 } }, 'gana el PC en la meta');
  assertDeep(m.merged.monthlyIncomeExpected, { value: 5000000, updatedAt: T3 }, 'gana el celular en el ingreso');
  assertDeep(m.merged.savingsGoalPct, remote.savingsGoalPct);
  assertDeep(m.merged.futuraPreferencia, remote.futuraPreferencia, 'clave desconocida conservada');
  assertDeep([m.pushed, m.changed], [1, true]);

  // El PC después recibe el documento fusionado: aplica el ingreso, no envía nada.
  const pc = { monthlyIncomeExpected: remote.monthlyIncomeExpected, savingsGoalPct: remote.savingsGoalPct, warnPct: remote.warnPct };
  const m2 = mergeSettings(pc, m.merged);
  assertDeep(m2.toApply, { monthlyIncomeExpected: { value: 5000000, updatedAt: T3 } });
  assertDeep([m2.pushed, m2.changed], [0, false], 'nada que reescribir');
});

test('mergeSettings: remoto sin settings, filas viejas sin fecha y entradas inválidas', () => {
  const local = { monthlyIncomeExpected: { value: 3000000 } };   // fila de una versión anterior (sin updatedAt)
  let m = mergeSettings(local, undefined);
  assertDeep(m.merged, { monthlyIncomeExpected: { value: 3000000, updatedAt: EPOCH_ISO } }, 'se migra con fecha época');
  assertDeep([m.pushed, m.changed, Object.keys(m.toApply).length], [1, true, 0]);
  // Cualquier edición fechada gana a una fila sin fecha.
  m = mergeSettings(local, { monthlyIncomeExpected: { value: 1, updatedAt: '2026-01-01T00:00:00.000Z' } });
  assertDeep(m.toApply, { monthlyIncomeExpected: { value: 1, updatedAt: '2026-01-01T00:00:00.000Z' } });
  // Empate de fecha con valores distintos: gana el remoto (convergencia).
  m = mergeSettings({ warnPct: { value: 80, updatedAt: EPOCH_ISO } }, { warnPct: { value: 90, updatedAt: EPOCH_ISO } });
  assertDeep([m.toApply.warnPct?.value, m.changed], [90, false]);
  // Remoto mal formado o con claves no sincronizables: no se aplican.
  m = mergeSettings({}, { theme: { value: 'dark', updatedAt: '2026-11-01T00:00:00.000Z' }, warnPct: 'basura' });
  assertDeep(m.toApply, {}, 'tema y basura no se aplican');
  m = mergeSettings({ warnPct: { value: 75, updatedAt: '2026-11-01T00:00:00.000Z' } }, { warnPct: 'basura' });
  assertDeep([m.merged.warnPct.value, m.changed], [75, true], 'lo local reemplaza la entrada inválida');
  m = mergeSettings({}, []);
  assertDeep([m.merged, m.changed], [{}, false], 'remoto no-objeto');
});

// ---------- cuenta en dólares (OnTop) ----------
test('parseUsdCents: formatos colombianos y gringos', () => {
  const cases = [
    ['2500', 250000], ['2.500', 250000], ['2.500,50', 250050], ['2,500.50', 250050], ['2500.5', 250050],
    ['2500,05', 250005], ['US$ 1.200', 120000], ['1.234.567,89', 123456789], ['', 0], ['abc', 0], ['2500,', 250000], ['0,99', 99],
  ];
  for (const [text, cents] of cases) assertEqual(parseUsdCents(text), cents, text);
  // Ida y vuelta con el formato del input.
  for (const c of [1, 99, 250050, 123456789]) assertEqual(parseUsdCents(usdPlain(c)), c, `ida y vuelta ${c}`);
  assert(usd(250050).includes('2.500,50'), usd(250050));
});

test('createUsdMove / validateUsdMove y usdCents en movimientos', () => {
  const m = createUsdMove({ kind: 'raro', cents: -1500.4, description: '  Saldo  ' });
  assertDeep([m.kind, m.cents, m.cop, m.description, m.deleted], ['in', 1500, 0, 'Saldo', false]);
  assertEqual(createUsdMove({ kind: 'out' }).kind, 'out');
  assertDeep([createUsdMove({ kind: 'convert', cents: 100, cop: 3500.4 }).kind, createUsdMove({ kind: 'convert', cop: -3500.4 }).cop], ['convert', 3500]);
  assert(validateUsdMove(createUsdMove({})).length > 0, 'monto 0 inválido');
  assertDeep(validateUsdMove(createUsdMove({ cents: 100, date: '2026-11-30' })), []);
  assert(validateUsdMove(createUsdMove({ kind: 'convert', cents: 100, date: '2026-11-30' })).length > 0, 'conversión sin pesos inválida');
  assertDeep(validateUsdMove(createUsdMove({ kind: 'convert', cents: 100, cop: 3500, date: '2026-11-30' })), []);
  assertEqual(createTransaction({ amount: 1000 }).usdCents, 0, 'movimientos viejos sin usdCents → 0');
  assertEqual(createTransaction({ amount: 1000, usdCents: 12345 }).usdCents, 12345);
  assert(SYNCED_STORES.includes('usd'), 'la cuenta en dólares se sincroniza');
});

test('usdAccount: salario recibido (ingreso), conversiones (no ingreso), saldo y tasas', () => {
  const moves = [
    createUsdMove({ id: 'i0', kind: 'in', cents: 50000, date: '2026-10-31', description: 'Saldo inicial' }),
    createUsdMove({ id: 'c1', kind: 'convert', cents: 100000, cop: 3480000, date: '2026-11-16' }),
    createUsdMove({ id: 'o1', kind: 'out', cents: 1000, date: '2026-11-16', description: 'Comisión' }),
    createUsdMove({ id: 'c0', kind: 'convert', cents: 20000, cop: 700000, date: '2026-10-31' }),
    createUsdMove({ id: 'gone', kind: 'in', cents: 999999, date: '2026-11-16', deleted: true }),
  ];
  const txs = [
    createTransaction({ id: 's1', type: 'income', amount: 10440000, usdCents: 300000, date: '2026-11-15', categoryId: 'salario' }),
    createTransaction({ id: 'x', type: 'expense', amount: 5000, usdCents: 100, date: '2026-11-16' }),   // gasto: no cuenta
    createTransaction({ id: 'n', type: 'income', amount: 9000, date: '2026-11-16' }),                   // ingreso normal en pesos
  ];
  const a = usdAccount({ moves, transactions: txs, month: '2026-11' });
  assertEqual(a.balanceCents, 50000 + 300000 - 100000 - 1000 - 20000, 'saldo');
  assertDeep([a.receivedCents, a.receivedCop, a.convertedCents, a.convertedCop], [300000, 10440000, 120000, 4180000]);
  assertClose(a.avgConvertRate, 4180000 / 1200, 1e-9, 'tasa promedio de conversión');
  assertDeep([a.month.receivedCents, a.month.receivedCop, a.month.convertedCents, a.month.convertedCop], [300000, 10440000, 100000, 3480000]);
  assertClose(a.month.avgConvertRate, 3480, 1e-9);
  assertDeep(a.rows.map((r) => r.id), ['o1', 'c1', 's1', 'c0', 'i0'], 'más reciente primero; misma fecha: lo que entra, conversión, salida');
  assertDeep(a.rows.map((r) => r.balanceAfter), [229000, 230000, 330000, 30000, 50000], 'saldo después de cada uno');
  assertClose(a.rows.find((r) => r.id === 's1').rate, 3480, 1e-9, 'tasa del salario = pesos / dólares');
  const empty = usdAccount({ moves: undefined, transactions: undefined });
  assertDeep([empty.balanceCents, empty.avgConvertRate, empty.rows.length, empty.month.avgConvertRate], [0, null, 0, null]);
  // Contable: la conversión no es ingreso; el salario sí (monthSummary solo ve transacciones).
  const s = monthSummary({ transactions: txs, budgets: [], categories: [], month: '2026-11', today: '2026-11-20' });
  assertEqual(s.income, 10440000 + 9000, 'ingreso del mes = salario valorado + otros ingresos en pesos');
});


test('usdAccount: fee de OnTop baja el saldo y se suma por mes; salida con gasto pagado desde OnTop', () => {
  const moves = [
    createUsdMove({ id: 'i', kind: 'in', cents: 100000, date: '2026-11-01' }),
    createUsdMove({ id: 'c', kind: 'convert', cents: 50000, cop: 1740000, feeCents: 500, feeCop: 17400, date: '2026-11-10' }),
    createUsdMove({ id: 'o', kind: 'out', cents: 2000, cop: 70000, expenseCategoryId: 'servicios-apto', feeCents: 100, feeCop: 3500, date: '2026-11-12' }),
  ];
  const a = usdAccount({ moves, transactions: [], month: '2026-11' });
  assertEqual(a.balanceCents, 100000 - 50000 - 2000, 'el fee viene dentro del monto: no resta otra vez');
  const conv = a.rows.find((r) => r.id === 'c');
  assertClose(conv.rate, 1740000 / 500, 1e-9, 'tasa efectiva = pesos / dólares enviados');
  assertClose(conv.appliedRate, 1740000 / 495, 1e-9, 'tasa aplicada = pesos / (enviados − fee)');
  assertDeep([a.month.feeCents, a.month.feeCop, a.month.paidCop], [600, 20900, 70000]);
  assertEqual(createUsdMove({ kind: 'in', feeCents: 5 }).feeCents, 5);
  assert(validateUsdMove(createUsdMove({ kind: 'out', cents: 100, date: '2026-11-12', expenseCategoryId: 'otros' })).length > 0, 'gasto sin pesos inválido');
  assert(validateUsdMove(createUsdMove({ kind: 'out', cents: 100, date: '2026-11-12', feeCents: 10 })).length > 0, 'fee sin pesos inválido');
  assert(validateUsdMove(createUsdMove({ kind: 'out', cents: 100, date: '2026-11-12', feeCents: 100, feeCop: 3500 })).length > 0, 'fee igual al monto inválido');
  assertEqual(createTransaction({ usdMoveId: 'o' }).usdMoveId, 'o');
});

test('usdFeesMonthly: fees por mes en pesos (gastos ligados) y dólares', () => {
  const moves = [createUsdMove({ id: 'c', kind: 'convert', cents: 1000, cop: 3500, feeCents: 500, feeCop: 17000, date: '2026-11-10' }),
    createUsdMove({ id: 'o', kind: 'out', cents: 100, feeCents: 100, feeCop: 3500, date: '2026-10-05' })];
  const txs = [createTransaction({ id: 'c:fee', amount: 17000, categoryId: 'comisiones-ontop', date: '2026-11-10', usdMoveId: 'c' }),
    createTransaction({ id: 'o:fee', amount: 3500, categoryId: 'comisiones-ontop', date: '2026-10-05', usdMoveId: 'o' }),
    createTransaction({ id: 'z', amount: 999, categoryId: 'otros', date: '2026-11-10' })];
  const f = usdFeesMonthly({ moves, transactions: txs, endMonth: '2026-11', months: 3 });
  assertDeep(f.map((x) => [x.month, x.feeCop, x.feeCents]), [['2026-09', 0, 0], ['2026-10', 3500, 100], ['2026-11', 17000, 500]]);
});

test('dueRecurring: repeticiones mensuales desde el mes siguiente, recortando el día', () => {
  const t = { id: 'a', recurring: true, amount: 1000, day: 31, startMonth: '2026-01', type: 'expense' };
  const due = dueRecurring([t], '2026-04-30');
  assertDeep(due.map((d) => d.date), ['2026-02-28', '2026-03-31', '2026-04-30']);
  assertEqual(due[0].id, recurringId('a', '2026-02'));
  assertDeep(dueRecurring([t], '2026-04-29').map((d) => d.date), ['2026-02-28', '2026-03-31'], 'abril aún no llega al día 30');
});

test('dueRecurring: ignora no recurrentes, sin monto y limita el retraso a 12 meses', () => {
  const base = { recurring: true, amount: 5, day: 1, startMonth: '2020-01' };
  assertEqual(dueRecurring([{ ...base, id: 'x', recurring: false }], '2026-04-10').length, 0);
  assertEqual(dueRecurring([{ ...base, id: 'y', amount: 0 }], '2026-04-10').length, 0);
  assertEqual(dueRecurring([{ ...base, id: 'z' }], '2026-04-10').length, 13, 'de 2025-04 a 2026-04');
});

// ---------- Mes al que cuenta y gastos de un solo mes (v33) ----------
const T = (p) => createTransaction({ type: 'expense', categoryId: 'mercado', ...p });
const CATS = [{ id: 'mercado', name: 'Mercado', type: 'expense' }, { id: 'ingles', name: 'Inglés', type: 'expense', fixed: true }, { id: 'pago-prestamo', name: 'Pago', type: 'expense', fixed: true }, { id: 'salario', name: 'Salario', type: 'income' }];
const B = (month, categoryId, amount) => ({ id: `${month}:${categoryId}`, month, categoryId, amount });

test('countMonth: solo se guarda si aporta; nunca en traslados', () => {
  assertEqual(T({ date: '2026-12-28', countMonth: '2027-01' }).countMonth, '2027-01');
  assertEqual(T({ date: '2026-12-28', countMonth: '2026-12' }).countMonth, null, 'mismo mes');
  assertEqual(T({ date: '2026-12-28', countMonth: '2027-13' }).countMonth, null, 'inválido');
  assertEqual(T({ type: 'transfer', date: '2026-12-28', countMonth: '2027-01' }).countMonth, null, 'traslado');
  assertEqual(budgetMonthOf({ type: 'expense', date: '2026-12-28' }), '2026-12', 'registro viejo sin el campo');
  assertEqual(T({ date: '2027-01-03', countMonth: '2027-02', recurringId: 'rec:x:2027-01' }).recurringId, null, 'el recurrente es de otro mes');
  assertEqual(createTransaction(T({ date: '2026-12-28', countMonth: '2027-01', recurringId: 'rec:x:2027-01' })).recurringId, 'rec:x:2027-01', 'sobrevive a editar');
});

test('Pagado el 28-dic para enero: saldo en diciembre; presupuesto, flujo y análisis en enero', () => {
  const transactions = [
    T({ id: 's', type: 'income', categoryId: 'salario', amount: 4000000, date: '2026-12-23', countMonth: '2027-01' }),
    T({ id: 'a', amount: 300000, date: '2026-12-28', countMonth: '2027-01' }),
    T({ id: 'b', amount: 50000, date: '2026-12-10' }),
  ];
  assertEqual(accountBalances({ transactions, today: '2026-12-28' }).bank, 3650000, 'saldo con la fecha real');
  const sum = (month) => monthSummary({ transactions, budgets: [B('2027-01', 'mercado', 600000)], categories: CATS, month, today: '2026-12-28' });
  assertDeep([sum('2026-12').income, sum('2026-12').expense, sum('2027-01').income, sum('2027-01').expense], [0, 50000, 4000000, 300000]);
  assertDeep([spendingByCategory(transactions, '2026-12').mercado, spendingByCategory(transactions, '2027-01').mercado], [50000, 300000]);
  assertDeep(monthlyTrend({ transactions, endMonth: '2027-01', months: 2 }).map((m) => [m.income, m.expense]), [[0, 50000], [4000000, 300000]]);
  assertDeep(categoryMonthlyMatrix({ transactions, categories: CATS, endMonth: '2027-01', months: 2 }).rows[0].values, [50000, 300000]);
  const daily = dailySeries({ transactions, budgets: [], month: '2027-01' });
  assertDeep([daily[0].expense, daily[27].expense, daily[30].cumExpense], [300000, 0, 300000], 'cae el día 1, no el 28');
  assertEqual(dailySeries({ transactions, budgets: [], month: '2026-12' })[30].cumExpense, 50000);
  assertEqual(budgetDayOf(T({ date: '2027-02-03', countMonth: '2027-01' })), 31, 'pagado tarde: último día');
});

test('La proyección no extrapola lo pagado por adelantado ni lo planeado para un solo mes', () => {
  const budgets = [B('2027-01', 'mercado', 600000)];
  const proj = (transactions, planned = []) => monthSummary({ transactions, budgets, planned, categories: CATS, month: '2027-01', today: '2027-01-02' }).projectedExpense;
  const early = T({ amount: 200000, date: '2026-12-28', countMonth: '2027-01' });
  assertEqual(proj([early]), 200000, 'sin gasto corriente');
  assertEqual(proj([early, T({ amount: 20000, date: '2027-01-02' })]), 200000 + 310000);
  assertEqual(proj([T({ amount: 20000, date: '2027-01-02' })]), 310000, 'sin adelantos, igual que antes');
  assertEqual(proj([early], [{ month: '2027-01', categoryId: 'mercado', amount: 200000 }]), 200000, 'lo adelantado es lo planeado: no se duplica');
  // Puntual de 300.000 en una categoría con gasto normal, a mitad de mes: sin pagar se suma; ya pagado, no se extrapola.
  const cat = (transactions, base = 500000) => monthSummary({ transactions, budgets: [B('2027-01', 'mercado', base)], planned: [{ month: '2027-01', categoryId: 'mercado', amount: 300000 }], categories: CATS, month: '2027-01', today: '2027-01-15' }).byCategory[0];
  const usual = [1, 2, 3, 4, 5].map((d) => T({ amount: 50000, date: `2027-01-0${d}` }));
  assertDeep([cat(usual).projected, cat(usual).status], [816667, 'warn'], 'pendiente');
  assertEqual(cat([...usual, T({ amount: 290000, date: '2027-01-08' })]).projected, 806667, 'pagado');
  assertDeep([cat([T({ amount: 100000, date: '2027-01-08' })], 0).projected, cat([T({ amount: 100000, date: '2027-01-08' })], 0).status], [300000, 'ok'], 'solo puntual, pago parcial');
});

test('Solo este mes: suma al presupuesto de su mes en resumen, línea ideal y "Por pagar"', () => {
  const budgets = [B('2026-12', 'mercado', 500000), B('2026-12', 'ingles', 200000), B('2027-01', 'mercado', 500000)];
  const planned = [
    createPlanned({ month: '2026-12', name: 'Regalos', categoryId: 'mercado', amount: 150000 }),
    createPlanned({ month: '2026-12', name: 'Examen', categoryId: 'ingles', amount: 90000 }),
    { ...createPlanned({ month: '2026-12', name: 'Borrado', categoryId: 'mercado', amount: 999 }), deleted: true },
  ];
  assertDeep(budgetsByCategory({ budgets, planned, month: '2026-12' }).get('mercado'), { base: 500000, once: 150000, total: 650000 });
  const s = monthSummary({ transactions: [T({ amount: 600000, date: '2026-12-05' })], budgets, planned, categories: CATS, month: '2026-12', today: '2026-12-20' });
  assertDeep([s.budgetTotal, s.pendingFixed, s.byCategory.find((c) => c.categoryId === 'mercado').status !== 'over'], [940000, 290000, true]);
  assertEqual(dailySeries({ transactions: [], budgets, planned, month: '2026-12' })[30].idealCum, 940000);
  assertEqual(monthSummary({ transactions: [], budgets, planned, categories: CATS, month: '2027-01', today: '2026-12-20' }).budgetTotal, 500000, 'enero no lo trae');
  // Categoría que solo tiene lo puntual: gastarlo completo no alerta; pasarse, sí.
  const only = (amount) => {
    const summary = monthSummary({ transactions: [T({ amount, date: '2026-12-05' })], budgets: [], planned: planned.slice(0, 1), categories: CATS, month: '2026-12', today: '2026-12-20' });
    return [summary.byCategory[0].status, computeAlerts({ summary, today: '2026-12-20' }).some((a) => a.categoryId === 'mercado')];
  };
  assertDeep([only(150000), only(160000)], [['ok', false], ['over', true]]);
  assertDeep(validatePlanned(createPlanned({ month: 'x' })).length, 3);
});

test('Alertas de pico y gasto grande usan el mes al que cuenta', () => {
  const transactions = [T({ amount: 100000, date: '2026-12-03' }), T({ amount: 400000, date: '2026-12-28', countMonth: '2027-01' })];
  const alerts = (month, today) => computeAlerts({ summary: monthSummary({ transactions, budgets: [], categories: CATS, month, today }), transactions, today }).map((a) => a.id);
  assert(alerts('2027-01', '2027-01-05').includes('spike:mercado:2027-01'), 'pico en enero');
  assert(!alerts('2026-12', '2026-12-31').some((id) => id.startsWith('spike')), 'no en diciembre');
});

test('Préstamos: una cuota adelantada cubre su mes, no el de la fecha; el saldo baja igual', () => {
  const loans = [createLoan({ id: 'L', person: 'Ana', principal: 900000, installmentAmount: 300000, paymentDay: 15, date: '2026-11-20' })];
  const pay = (date, countMonth, amount = 300000) => T({ loanId: 'L', categoryId: 'pago-prestamo', amount, date, countMonth });
  const st = (transactions, today) => { const l = loanStatus({ loans, transactions, today })[0]; return [l.balance, l.installmentPendingThisMonth, l.nextDueDate, l.nextDueAmount]; };
  assertDeep(st([pay('2026-12-28', '2027-01')], '2026-12-28'), [600000, 300000, '2026-12-15', 300000], 'diciembre sigue pendiente');
  assertDeep(st([pay('2026-12-14'), pay('2026-12-28', '2027-01')], '2026-12-28'), [300000, 0, '2027-02-15', 300000], 'salta la de enero');
  assertDeep(st([pay('2026-12-14'), pay('2026-12-28', '2027-01', 100000)], '2026-12-28'), [500000, 0, '2027-01-15', 200000], 'adelanto parcial');
  assertDeep(st([pay('2026-12-14'), pay('2026-12-28', '2027-01')], '2027-01-10'), [300000, 0, '2027-02-15', 300000], 'en enero ya está al día');
});

test('Fee de OnTop: pesos y dólares caen en el mismo mes', () => {
  const moves = [createUsdMove({ id: 'm', kind: 'convert', cents: 10000, cop: 343000, feeCents: 200, feeCop: 7000, date: '2026-12-28' })];
  const transactions = [T({ id: 'm:fee', usdMoveId: 'm', categoryId: 'comisiones-ontop', amount: 7000, date: '2026-12-28', countMonth: '2027-01' })];
  assertDeep(usdFeesMonthly({ moves, transactions, endMonth: '2027-01', months: 2 }).map((m) => [m.feeCop, m.feeCents]), [[0, 0], [7000, 200]]);
});

test('Recurrente pagado por adelantado: no se genera, se quita si ya estaba y vuelve si se borra el pago', async () => {
  const templates = [{ id: 'i', recurring: true, amount: 200000, day: 5, startMonth: '2026-11', type: 'expense', categoryId: 'ingles', name: 'Inglés' }];
  const id = recurringId('i', '2027-01');
  const paid = T({ id: 'p', categoryId: 'ingles', amount: 200000, date: '2026-12-28', countMonth: '2027-01', recurringId: id });
  const run = (db, today = '2027-01-06') => applyRecurring({
    templates, today, covered: coveredRecurring([...db.values()]), getTx: async (k) => db.get(k), putTx: async (tx) => { db.set(tx.id, tx); },
  });
  const alive = (db) => [...db.values()].filter((t) => !t.deleted && budgetMonthOf(t) === '2027-01').map((t) => t.id);
  // Mismo dispositivo.
  const db = new Map([['p', paid]]);
  assertEqual(await run(db), 1, 'solo la de diciembre');
  assertDeep(alive(db), ['p']);
  // Otro dispositivo generó la de enero antes de recibir el pago.
  const other = new Map();
  await run(other);
  assertDeep(alive(other), [id]);
  other.set('p', paid);
  await run(other);
  assertDeep(alive(other), ['p'], 'se quita la generada');
  // Se borra el pago: vuelve, y le gana a su propio borrado al sincronizar.
  other.set('p', { ...paid, deleted: true });
  const grave = other.get(id).updatedAt;
  await run(other);
  assertDeep(alive(other), [id]);
  assert(other.get(id).updatedAt >= grave);
  // Editada a mano: no se toca. Borrada a mano: no vuelve.
  other.set(id, { ...other.get(id), amount: 1, updatedAt: '2027-01-06T10:00:00.000Z', createdAt: '2027-01-05T00:00:00.000Z' });
  other.set('p', paid);
  await run(other);
  assertEqual(other.get(id).deleted, false);
  other.set(id, { ...other.get(id), deleted: true });
  other.set('p', { ...paid, deleted: true });
  await run(other);
  assertDeep(alive(other), [], 'tu borrado se respeta');
});

test('recurringCandidates: misma categoría, tipo y mes; sin las ya cubiertas o editadas', () => {
  const t = { id: 'i', recurring: true, amount: 200000, day: 5, startMonth: '2026-12', type: 'expense', categoryId: 'ingles', name: 'Inglés' };
  const id = recurringId('i', '2027-01');
  const ask = (p = {}) => recurringCandidates({ templates: [t], transactions: [], type: 'expense', categoryId: 'ingles', month: '2027-01', ...p }).map((r) => r.id);
  assertDeep(ask(), [id]);
  assertDeep([ask({ month: '2026-12' }), ask({ categoryId: 'mercado' }), ask({ type: 'income' }), ask({ selfId: id })], [[], [], [], []]);
  const pay = T({ id: 'p', categoryId: 'ingles', date: '2026-12-28', countMonth: '2027-01', recurringId: id });
  assertDeep([ask({ transactions: [pay] }), ask({ transactions: [pay], selfId: 'p' })], [[], [id]]);
  const made = { id, type: 'expense', categoryId: 'ingles', date: '2027-01-05', createdAt: 'x', updatedAt: 'x' };
  assertDeep([ask({ transactions: [made] }), ask({ transactions: [{ ...made, updatedAt: 'y' }] })], [[id], []]);
});

test('CSV: el mes al que cuenta va en la última columna', () => {
  const rows = transactionsCsv([T({ amount: 1, date: '2026-12-28', countMonth: '2027-01' }), T({ amount: 1, date: '2026-12-29' })], new Map()).split('\r\n');
  assertDeep(rows.map((r) => r.split(';').pop()), ['cuenta_para', '2027-01', '2026-12']);
});

test('applyRecurring es idempotente y respeta lo borrado', async () => {
  const t = { id: 'r', recurring: true, amount: 700, day: 5, startMonth: '2026-01', type: 'expense', categoryId: 'claro', name: 'Claro' };
  const db = new Map();
  const io = { templates: [t], today: '2026-03-10', getTx: async (id) => db.get(id), putTx: async (tx) => { db.set(tx.id, tx); } };
  assertEqual(await applyRecurring(io), 2);
  assertEqual(await applyRecurring(io), 0, 'segunda corrida no duplica');
  db.set(recurringId('r', '2026-02'), { id: recurringId('r', '2026-02'), deleted: true });
  assertEqual(await applyRecurring(io), 0, 'un borrado no se regenera');
  assertEqual(db.get(recurringId('r', '2026-03')).amount, 700);
});

test('liquidity: pesos reales (sin lo que vive en dólares) + préstamos + conversiones', () => {
  const tx = [
    createTransaction({ id: 'i', type: 'income', amount: 1000000, date: '2026-11-01' }),
    createTransaction({ id: 'e', type: 'expense', amount: 300000, date: '2026-11-02' }),
    createTransaction({ id: 'sal', type: 'income', amount: 3500000, usdCents: 100000, date: '2026-11-03' }),   // llega en USD
    createTransaction({ id: 'fee', type: 'expense', amount: 17000, date: '2026-11-04', usdMoveId: 'c' }),      // pagado desde USD
    createTransaction({ id: 'fut', type: 'expense', amount: 999, date: '2026-12-31' }),
  ];
  const moves = [createUsdMove({ id: 'c', kind: 'convert', cents: 50000, cop: 1700000, date: '2026-11-05' }),
    createUsdMove({ id: 'b', kind: 'in', cents: 10000, cop: 350000, date: '2026-11-06' })];
  const loans = [createLoan({ id: 'l1', direction: 'received', person: 'A', principal: 200000, date: '2026-11-01' }),
    createLoan({ id: 'l2', direction: 'given', person: 'B', principal: 50000, date: '2026-11-02' })];
  // 100.000 inicial + 1.000.000 − 300.000 + 1.700.000 − 350.000 + 200.000 − 50.000
  assertEqual(liquidity({ transactions: tx, usd: moves, loans, openingBalance: 100000, today: '2026-11-30' }), 2300000);
});

test('usdPosition: costo promedio ponderado y ganancia no realizada', () => {
  const tx = [createTransaction({ id: 's', type: 'income', amount: 3600000, usdCents: 100000, date: '2026-10-01' })];   // US$1.000 a 3.600
  const moves = [createUsdMove({ id: 'b', kind: 'in', cents: 100000, cop: 3800000, date: '2026-11-01' }),             // US$1.000 a 3.800
    createUsdMove({ id: 'o', kind: 'in', cents: 5000, date: '2026-11-02' })];                                       // saldo inicial sin costo
  const p = usdPosition({ moves, transactions: tx, rate: 4000 });
  assertEqual(p.avgCost, 3700);
  assertEqual(p.investedCop, 7400000);
  assertEqual(p.balanceCents, 205000);
  assertEqual(Math.round(p.value), 8200000);
  assertEqual(Math.round(p.pnl), Math.round(2050 * (4000 - 3700)));
  assertEqual(usdPosition({ moves: [], transactions: [], rate: 4000 }).avgCost, null);
});

test('healthMetrics: ahorro, meses de supervivencia y categoría que más subió', () => {
  const m = (id, type, amount, date, categoryId) => createTransaction({ id, type, amount, date, categoryId });
  const tx = [
    m('a1', 'expense', 100000, '2026-09-10', 'mercado'), m('a2', 'expense', 300000, '2026-10-10', 'mercado'), m('a3', 'expense', 100000, '2026-10-11', 'ropa'),
    m('n1', 'income', 2000000, '2026-11-01', 'salario'), m('n2', 'expense', 600000, '2026-11-10', 'mercado'), m('n3', 'expense', 130000, '2026-11-11', 'ropa'),
  ];
  const cats = [{ id: 'mercado', name: 'Mercado', icon: '🛒' }, { id: 'ropa', name: 'Ropa', icon: '👕' }];
  const h = healthMetrics({ transactions: tx, categories: cats, month: '2026-11', liquid: 3000000 });
  assertEqual(Math.round(h.savingsRate * 1000), 635, '(2.000.000 − 730.000) / 2.000.000');
  assertEqual(h.avgMonthlyExpense, 250000, 'promedio de sept (100.000) y oct (400.000)');
  assertEqual(h.runwayMonths, 12);
  assertEqual(h.topChange.categoryId, 'mercado', 'mercado +100 % (ropa solo +30 %)');
  assertEqual(healthMetrics({ transactions: [], categories: [], month: '2026-11', liquid: 0 }).topChange, null);
});

// ---------- saldos por cuenta, fusión de sync, fechas y plantillas ----------

test('accountBalances: cuentas, traslados, borrados, futuro, USD y préstamos', () => {
  const tx = [
    createTransaction({ id: 'i', type: 'income', amount: 500000, date: '2026-11-01' }),
    createTransaction({ id: 'e', type: 'expense', amount: 30000, accountId: 'nequi', date: '2026-11-02' }),
    createTransaction({ id: 't', type: 'transfer', amount: 200000, accountId: 'bank', toAccountId: 'cash', date: '2026-11-03' }),
    createTransaction({ id: 'd', type: 'expense', amount: 99999, deleted: true, date: '2026-11-04' }),
    createTransaction({ id: 'f', type: 'expense', amount: 50000, date: '2026-12-01' }),
  ];
  const usdMoves = [
    createUsdMove({ id: 'o1', kind: 'out', cents: 10000, cop: 300000, date: '2026-11-05' }),
    createUsdMove({ id: 'o2', kind: 'out', cents: 5000, cop: 80000, expenseCategoryId: 'mercado', date: '2026-11-05' }),
  ];
  const loans = [
    createLoan({ id: 'l1', direction: 'received', person: 'A', principal: 150000, accountId: 'nequi', date: '2026-11-06' }),
    createLoan({ id: 'l2', direction: 'given', person: 'B', principal: 50000, accountId: 'cash', date: '2026-11-07' }),
  ];
  const openings = openingsFromSettings({ openingBalance: '100000', openingNequi: 20000 });
  assertDeep(openings, { bank: 100000, nequi: 20000, cash: 0 });
  assertDeep(accountBalances({ transactions: tx, usd: usdMoves, loans, openings, today: '2026-11-30' }),
    { bank: 700000, nequi: 140000, cash: 150000, total: 990000 });
});

test('mergeEntity: LWW, tombstones viejos fuera y conteos', () => {
  const T = (d) => `2026-${d}T00:00:00.000Z`;
  const local = [
    { id: 'a', v: 'L', updatedAt: T('11-10') },
    { id: 'b', v: 'L', updatedAt: T('11-05') },
    { id: 'c', deleted: true, updatedAt: T('10-01') },
    { id: 'd', v: 'L', updatedAt: T('11-12') },
  ];
  const remote = [
    { id: 'a', v: 'R', updatedAt: T('11-08') },
    { id: 'b', v: 'R', updatedAt: T('11-06') },
    { id: 'e', v: 'R', updatedAt: T('11-07') },
    { id: 'f', deleted: true, updatedAt: T('10-15') },
  ];
  const r = mergeEntity(local, remote, T('11-01'));
  assertDeep(r.merged.map((o) => `${o.id}${o.v}`), ['aL', 'bR', 'dL', 'eR']);
  assertDeep(r.toApply.map((o) => o.id), ['b', 'e', 'f']);
  assertEqual(r.pushed, 2);
  assertEqual(r.changed, true);
});

test('mergeEntity: listas idénticas no cambian nada', () => {
  const x = [{ id: 'x', updatedAt: '2026-11-01T00:00:00.000Z' }];
  const r = mergeEntity(x, [{ ...x[0] }], '2026-10-01T00:00:00.000Z');
  assertEqual(r.changed, false);
  assertEqual(r.pushed, 0);
  assertEqual(r.toApply.length, 0);
});

test('fechas: addMonths, monthRange, daysInMonth, parseDate, dateLabel', () => {
  assertEqual(addMonths('2026-12', 1), '2027-01');
  assertEqual(addMonths('2026-01', -1), '2025-12');
  assertEqual(addMonths('2026-11', -13), '2025-10');
  assertDeep(monthRange('2027-01', 3), ['2026-11', '2026-12', '2027-01']);
  assertEqual(daysInMonth('2028-02'), 29);
  assertEqual(daysInMonth('2026-02'), 28);
  assertEqual(daysInMonth('2100-02'), 28);
  assertEqual(daysInMonth('2026-12'), 31);
  const d = parseDate('2026-11-22');
  assertEqual(d.getDate(), 22);
  assertEqual(d.getMonth(), 10);
  assertEqual(dateLabel('2026-11-22'), 'dom 22 nov');
});

test('createTemplate normaliza y templateToTransaction arma el movimiento', () => {
  const t = createTemplate({ id: 't1', description: ' Arriendo ', amount: -1500000.4, day: 45, accountId: 'nequi', recurring: 1 });
  assertDeep([t.name, t.type, t.amount, t.day, t.accountId, t.recurring, t.quick, t.categoryId],
    ['Arriendo', 'expense', 1500000, 31, 'nequi', true, false, null]);
  const t2 = createTemplate({ name: 'Netflix', amount: 45000, day: 0, accountId: 'xx', type: 'income' });
  assertDeep([t2.day, t2.accountId, t2.type, t2.description], [1, null, 'income', '']);
  const tx = templateToTransaction(t, { id: 'rec:t1:2026-02', date: '2026-02-28' });
  assertDeep([tx.id, tx.type, tx.amount, tx.date, tx.categoryId, tx.description, tx.accountId],
    ['rec:t1:2026-02', 'expense', 1500000, '2026-02-28', 'otros', 'Arriendo', 'nequi']);
  assertEqual(templateToTransaction(t2, { id: 'q', date: '2026-11-01' }).description, 'Netflix');
  const rec = { ...t, startMonth: '2026-01' };
  assertEqual(dueRecurring([rec], '2026-02-27').length, 0);
  assertEqual(dueRecurring([rec], '2026-02-28')[0].date, '2026-02-28');
});

// ---------- Correos de Bancolombia (datos inventados con la misma forma que los reales) ----------
const MAIL_QR = `Alertas y Notificaciones
¡Listo!
Todo salió bien con tus movimientos
Bancolombia: JUAN PEREZ pagaste $16,200.00 por codigo QR desde tu cuenta *1234 a la llave 0011223344 el 11/12/2026 a las 20:56. Con codigo QR es facil y de una. Dudas al 018000912345.
Para que enviar plata siempre sea un éxito, estos consejos de seguridad:`;
const MAIL_CARD = `Bancolombia: Compraste $271.215,00 en EXITO WOW VILLAMAYOR con tu T.Deb *5678, el 06/12/2026 a las 18:06. Si tienes dudas, encuentranos aqui: 6045109095 o 018000931987. Estamos cerca.`;

test('parseCopAmount: formatos con coma o punto de miles y decimales', () => {
  assertEqual(parseCopAmount('16,200.00'), 16200);
  assertEqual(parseCopAmount('271.215,00'), 271215);
  assertEqual(parseCopAmount('1.234.567,89'), 1234568);
  assertEqual(parseCopAmount('1.200'), 1200);
  assertEqual(parseCopAmount('1,200'), 1200);
  assertEqual(parseCopAmount('5000'), 5000);
  assertEqual(parseCopAmount('$ 950,50'), 951);
  assertEqual(parseCopAmount('0,00'), null);
  assertEqual(parseCopAmount('abc'), null);
  assertEqual(parseCopAmount(''), null);
});

test('parseBancolombiaEmail: pago con QR', () => {
  const p = parseBancolombiaEmail(MAIL_QR);
  assert(p.ok, 'debe reconocerlo');
  assertDeep([p.kind, p.instrument, p.amount, p.date, p.time, p.accountMask, p.llave, p.merchant],
    ['qr', 'account', 16200, '2026-12-11', '20:56', '1234', '0011223344', null]);
  assertEqual(p.description, 'QR a llave 0011223344');
});

test('parseBancolombiaEmail: el aviso de cambio de clave se ignora, pero no si trae un monto', () => {
  const notice = 'Bancolombia: Listo. Actualizamos tu dato, como nos lo pediste en la App el 01/12/2026 a las 10:00. ¿No fuiste tu?, cambia tu clave principal en un cajero.';
  assertEqual(parseBancolombiaEmail(notice).reason, 'ignored');
  assertEqual(parseBancolombiaEmail(notice.replace('tu dato', 'tu pago de $5,000.00')).reason, 'unrecognized');
});

test('parseBancolombiaEmail: compra con tarjeta débito', () => {
  const p = parseBancolombiaEmail(MAIL_CARD);
  assert(p.ok, 'debe reconocerlo');
  assertDeep([p.kind, p.instrument, p.amount, p.date, p.time, p.accountMask, p.merchant, p.llave],
    ['card', 'debit', 271215, '2026-12-06', '18:06', '5678', 'Exito Wow Villamayor', null]);
  assertEqual(p.description, 'Exito Wow Villamayor');
});

test('parseBancolombiaEmail: tolera saltos de línea, espacios duros y mayúsculas', () => {
  const messy = 'Bancolombia:\n  Compraste\u00a0$8.500,00 en  d1  zona 5\n con tu T.Deb *5678,\u00a0el 1/2/2027 a las 7:05.';
  const p = parseBancolombiaEmail(messy);
  assert(p.ok);
  assertDeep([p.amount, p.merchant, p.date, p.time], [8500, 'D1 Zona 5', '2027-02-01', '07:05']);
});

test('parseBancolombiaEmail: lo que no entiende no se inventa', () => {
  assertDeep(parseBancolombiaEmail(''), { ok: false, reason: 'unrecognized' });
  assertDeep(parseBancolombiaEmail(null), { ok: false, reason: 'unrecognized' });
  assertDeep(parseBancolombiaEmail('Hola, tu factura de luz está lista'), { ok: false, reason: 'unrecognized' });
  assertDeep(parseBancolombiaEmail('Bancolombia: Recibiste $50.000,00 de JUAN en tu cuenta *1234 el 01/12/2026 a las 10:00.'),
    { ok: false, reason: 'unrecognized' });
  assertEqual(parseBancolombiaEmail('Bancolombia: Compraste $0,00 en TIENDA con tu T.Deb *5678, el 01/12/2026 a las 10:00.').reason, 'bad-amount');
  assertEqual(parseBancolombiaEmail('Bancolombia: Compraste $10.000,00 en TIENDA con tu T.Deb *5678, el 31/02/2026 a las 10:00.').reason, 'bad-date');
  assertEqual(parseBancolombiaEmail('Bancolombia: Compraste $10.000,00 en TIENDA con tu T.Deb *5678, el 01/12/2026 a las 25:00.').reason, 'bad-date');
});

test('emailToTransaction: arma el gasto, con id del mensaje, cuenta Banco y descripción del correo', () => {
  const r = emailToTransaction(parseBancolombiaEmail(MAIL_QR), { messageId: 'abc123', categories: fx.categories });
  assert(r.ok);
  const t = r.tx;
  assertDeep([t.id, t.type, t.amount, t.date, t.accountId, t.categoryId, t.description, t.deleted],
    ['mail:abc123', 'expense', 16200, '2026-12-11', 'bank', 'otros', 'QR a llave 0011223344', false]);
  assertDeep(t.tags, ['bancolombia', 'llave:0011223344']);
  assertEqual(mailTxId('abc123'), t.id);
});

test('emailToTransaction: categoría por keyword del comercio y por historial de la misma llave', () => {
  const card = emailToTransaction(parseBancolombiaEmail(MAIL_CARD), { messageId: 'm1', categories: fx.categories });
  assertEqual(card.tx.categoryId, 'mercado');   // keyword "exito"
  assertDeep(card.tx.tags, ['bancolombia', 'comercio:exito-wow-villamayor']);
  // La llave ya categorizada (y la descripción editada a mano) fija la categoría del próximo pago a esa llave.
  const history = [
    { id: 'x1', type: 'expense', date: '2026-11-01', createdAt: '2026-11-01T10:00:00Z', categoryId: 'almuerzos', description: 'Almuerzo', tags: ['bancolombia', 'llave:0011223344'], deleted: false },
    { id: 'x2', type: 'expense', date: '2026-11-20', createdAt: '2026-11-20T10:00:00Z', categoryId: 'restaurantes', description: 'Cena', tags: ['bancolombia', 'llave:0011223344'], deleted: false },
    { id: 'x3', type: 'expense', date: '2026-11-25', createdAt: '2026-11-25T10:00:00Z', categoryId: 'ropa', description: 'Otra llave', tags: ['llave:9999'], deleted: false },
    { id: 'x4', type: 'expense', date: '2026-12-01', createdAt: '2026-12-01T10:00:00Z', categoryId: 'salud', description: 'Borrado', tags: ['llave:0011223344'], deleted: true },
  ];
  const qr = emailToTransaction(parseBancolombiaEmail(MAIL_QR), { messageId: 'm2', categories: fx.categories, transactions: history });
  assertEqual(qr.tx.categoryId, 'restaurantes');   // el más reciente no borrado con esa llave
  assertEqual(qr.tx.description, 'Cena');   // y repite el nombre que le diste
});

test('emailToTransaction: tarjeta de crédito, texto no reconocido y falta de id no se registran', () => {
  const credit = parseBancolombiaEmail('Bancolombia: Compraste $90.000,00 en CINE COLOMBIA con tu T.Cred *4321, el 05/12/2026 a las 19:30.');
  assertEqual(credit.instrument, 'credit');
  assertDeep(emailToTransaction(credit, { messageId: 'c1' }), { ok: false, reason: 'credit-card' });
  assertDeep(emailToTransaction(parseBancolombiaEmail('nada'), { messageId: 'c2' }), { ok: false, reason: 'unrecognized' });
  assertDeep(emailToTransaction(parseBancolombiaEmail(MAIL_QR), {}), { ok: false, reason: 'no-message-id' });
});

test('isBancolombiaSender y counterpartyTag', () => {
  assert(isBancolombiaSender('alertasynotificaciones@ayn.notificacionesbancolombia.com'));
  assert(isBancolombiaSender('Alertas y Notificaciones <alertasynotificaciones@an.notificacionesbancolombia.com>'));
  assert(isBancolombiaSender('x@notificacionesbancolombia.com'));
  assert(!isBancolombiaSender('x@notificacionesbancolombia.com.evil.co'));
  assert(!isBancolombiaSender('x@evilnotificacionesbancolombia.com'));
  assert(!isBancolombiaSender('sin arroba'));
  assertEqual(counterpartyTag({ llave: '123', merchant: null }), 'llave:123');
  assertEqual(counterpartyTag({ llave: null, merchant: 'Éxito Wow' }), 'comercio:exito-wow');
  assertEqual(counterpartyTag({ llave: null, merchant: '' }), null);
});

test('buzón: ruta junto al archivo de datos e ítems sin el cuerpo del correo', () => {
  assertEqual(inboxPathFor('finanzas.json'), 'bancolombia-pending.json');
  assertEqual(inboxPathFor(), 'bancolombia-pending.json');
  assertEqual(inboxPathFor('datos/finanzas.json'), 'datos/bancolombia-pending.json');
  const it = inboxItem(parseBancolombiaEmail(MAIL_CARD), { messageId: 1850123, receivedAt: '2026-12-06T23:06:10Z' });
  assertDeep(Object.keys(it).sort(), ['accountMask', 'amount', 'date', 'description', 'destMask', 'id', 'instrument', 'kind', 'llave', 'merchant', 'receivedAt', 'time']);
  assertEqual(it.id, '1850123');
});

test('inboxToTransactions: crea lo nuevo, salta lo existente, lo borrado, lo inválido y el crédito', () => {
  const qr = inboxItem(parseBancolombiaEmail(MAIL_QR), { messageId: 'a1', receivedAt: 'x' });
  const card = inboxItem(parseBancolombiaEmail(MAIL_CARD), { messageId: 'a2', receivedAt: 'x' });
  const credit = { ...card, id: 'a3', instrument: 'credit' };
  const bad = [{ id: 'a4', amount: -5, date: '2026-12-01', description: 'x' }, { id: 'a5', amount: 100.5, date: '2026-12-01', description: 'x' },
    { id: 'a6', amount: 100, date: 'ayer', description: 'x' }, { id: 'a7', amount: 100, date: '2026-12-01', description: ' ' }, null, {}];
  const inbox = { app: 'finanzas-inbox', version: 1, items: [qr, card, credit, ...bad] };
  const r = inboxToTransactions(inbox, { categories: fx.categories });
  assertDeep(r.txs.map((t) => t.id), ['mail:a2', 'mail:a1']);   // por fecha: la tarjeta (06/12) antes que el QR (11/12)
  assertEqual(r.skipped, 7);
  // Reimportar: lo que ya existe (incluso borrado por el usuario) no se vuelve a crear.
  const again = inboxToTransactions(inbox, { categories: fx.categories, existingIds: new Set(['mail:a1', 'mail:a2']) });
  assertEqual(again.txs.length, 0);
  assertDeep(inboxToTransactions({}, {}), { txs: [], skipped: 0, matched: 0, returned: [], adjust: [] });
  assertDeep(inboxToTransactions({ items: 'no' }, {}), { txs: [], skipped: 0, matched: 0, returned: [], adjust: [] });
});

test('inboxToTransactions: dos pagos a la misma llave en una tanda comparten categoría aprendida del historial', () => {
  const mk = (id, date) => ({ ...inboxItem(parseBancolombiaEmail(MAIL_QR), { messageId: id, receivedAt: 'x' }), date });
  const history = [{ id: 'h', type: 'expense', date: '2026-11-01', createdAt: '2026-11-01T00:00:00Z', categoryId: 'transporte', description: 'Taxi', tags: ['llave:0011223344'], deleted: false }];
  const r = inboxToTransactions({ items: [mk('b1', '2026-12-01'), mk('b2', '2026-12-02')] }, { categories: fx.categories, transactions: history });
  assertDeep(r.txs.map((t) => t.categoryId), ['transporte', 'transporte']);
});

const AUTH_OK = 'mx.google.com; dkim=pass header.i=@ayn.notificacionesbancolombia.com header.s=sel header.b=abc; spf=pass smtp.mailfrom=x; dmarc=pass (p=REJECT) header.from=notificacionesbancolombia.com';
const FROM_OK = 'Alertas y Notificaciones <alertasynotificaciones@ayn.notificacionesbancolombia.com>';

test('senderAuthenticated: exige dmarc o dkim del dominio de Bancolombia', () => {
  assert(senderAuthenticated(AUTH_OK));
  assert(senderAuthenticated('mx.google.com; dmarc=pass (p=NONE) header.from=an.notificacionesbancolombia.com'));
  assert(senderAuthenticated('mx.google.com; dkim=pass header.i=@notificacionesbancolombia.com; dmarc=none'));
  assert(!senderAuthenticated('mx.google.com; dkim=pass header.i=@evil.com; spf=pass; dmarc=pass header.from=evil.com'));
  assert(!senderAuthenticated('mx.google.com; dkim=fail header.i=@notificacionesbancolombia.com; dmarc=fail header.from=notificacionesbancolombia.com'));
  assert(!senderAuthenticated('mx.google.com; spf=pass smtp.mailfrom=notificacionesbancolombia.com'));
  assert(!senderAuthenticated(''));
  assert(!senderAuthenticated(undefined));
});

test('classifyMail: ítem válido y motivos de descarte', () => {
  const base = { id: 77, from: FROM_OK, authResults: AUTH_OK, text: MAIL_QR, receivedAt: '2026-12-11T20:57:00Z' };
  const ok = classifyMail(base);
  assertEqual(ok.kind, 'item');
  assertDeep([ok.item.id, ok.item.amount, ok.item.llave], ['77', 16200, '0011223344']);
  assertDeep(classifyMail({ ...base, from: 'x@evil.com' }).entry, { id: '77', receivedAt: base.receivedAt, reason: 'sender' });
  assertEqual(classifyMail({ ...base, authResults: 'dmarc=fail' }).entry.reason, 'auth');
  assertEqual(classifyMail({ ...base, text: 'Bancolombia: Recibiste $5.000,00 en tu cuenta' }).entry.reason, 'unrecognized');
  assertEqual(classifyMail({ ...base, text: 'Bancolombia: Compraste $9.000,00 en CINE con tu T.Cred *4321, el 05/12/2026 a las 19:30.' }).entry.reason, 'credit-card');
  assertEqual(classifyMail({ ...base, text: 'Bancolombia: Compraste $0,00 en CINE con tu T.Deb *4321, el 05/12/2026 a las 19:30.' }).entry.reason, 'bad-amount');
});

test('mergeInbox: deduplica, poda lo viejo y no marca cambio si nada cambió', () => {
  const NOW = '2026-12-12T00:00:00.000Z';
  const it = (id, receivedAt) => ({ id, receivedAt, amount: 1000, date: '2026-12-01', description: 'x' });
  const first = mergeInbox(null, { items: [it('1', '2026-12-11T10:00:00Z'), it('2', '2026-12-10T10:00:00Z')], unrecognized: [{ id: '9', receivedAt: '2026-12-11T09:00:00Z', reason: 'unrecognized' }] }, NOW);
  assertDeep([first.added, first.addedUnrecognized, first.changed, first.inbox.items.map((x) => x.id), first.inbox.app], [2, 1, true, ['2', '1'], 'finanzas-inbox']);
  // Misma lectura otra vez: nada nuevo, nada que escribir (el workflow no hace commit).
  const same = mergeInbox(first.inbox, { items: [it('1', '2026-12-11T10:00:00Z')], unrecognized: [{ id: '9', receivedAt: '2026-12-11T09:00:00Z', reason: 'unrecognized' }] }, '2026-12-12T01:00:00.000Z');
  assertDeep([same.added, same.addedUnrecognized, same.changed, same.inbox.updatedAt], [0, 0, false, first.inbox.updatedAt]);
  // Un id que antes no se reconocía y ahora llega como ítem (el parser mejoró) sale de "no reconocidos".
  const known = mergeInbox(first.inbox, { items: [it('9', '2026-12-11T09:00:00Z'), it('3', '2026-12-12T10:00:00Z')] }, '2026-12-13T00:00:00.000Z');
  assertDeep([known.added, known.inbox.items.map((x) => x.id), known.inbox.unrecognized.length], [2, ['2', '9', '1', '3'], 0]);
  // Lo de más de 30 días se poda (y cuenta como cambio aunque no entre nada nuevo).
  const pruned = mergeInbox(first.inbox, {}, '2027-01-21T00:00:00.000Z');
  assertDeep([pruned.added, pruned.changed, pruned.inbox.items.length, pruned.inbox.unrecognized.length], [0, true, 0, 0]);
});

const MAIL_TRANSFER = `Bancolombia: JUAN PEREZ Transferiste $50,000.00 desde tu cuenta *1234 a la cuenta *9876543210 el 11/12/26 a las 20:56. ¿Dudas? Llámanos al 018000912345.`;
const MAIL_TRANSFER_NEQUI = `Bancolombia: Transferiste $150,000 desde tu cuenta *1234 a la cuenta *3001234455 el 05/12/2026 a las 09:15. ¿Dudas?`;

test('transferencias: año de 2 dígitos, monto con o sin decimales y avisos que se ignoran', () => {
  const t = parseBancolombiaEmail(MAIL_TRANSFER);
  assert(t.ok);
  assertDeep([t.kind, t.amount, t.date, t.time, t.accountMask, t.destMask, t.description],
    ['transfer', 50000, '2026-12-11', '20:56', '1234', '9876543210', 'Transferencia a cuenta *9876543210']);
  const n = parseBancolombiaEmail(MAIL_TRANSFER_NEQUI);
  assertDeep([n.amount, n.date, n.destMask], [150000, '2026-12-05', '3001234455']);
  assertEqual(counterpartyTag(t), 'cuenta:9876543210');
  assertDeep(parseBancolombiaEmail('Bancolombia: Muy bien. Inscribiste la cuenta de un tercero desde la Sucursal Virtual. Si no fuiste tú, llámanos.'),
    { ok: false, reason: 'ignored' });
});

test('emailToTransaction: transferencia a una cuenta tuya es un traslado; a otra, un gasto', () => {
  const map = { 4455: 'nequi' };
  const own = emailToTransaction(parseBancolombiaEmail(MAIL_TRANSFER_NEQUI), { messageId: 't1', accountMap: map });
  assert(own.ok);
  assertDeep([own.tx.type, own.tx.accountId, own.tx.toAccountId, own.tx.categoryId, own.tx.description, own.tx.amount],
    ['transfer', 'bank', 'nequi', 'transferencia', 'Traslado a Nequi', 150000]);
  const other = emailToTransaction(parseBancolombiaEmail(MAIL_TRANSFER), { messageId: 't2', accountMap: map });
  assertDeep([other.tx.type, other.tx.toAccountId, other.tx.categoryId, other.tx.description], ['expense', null, 'otros', 'Transferencia a cuenta *9876543210']);
  assertDeep(other.tx.tags, ['bancolombia', 'cuenta:9876543210']);
  // Sin mapa, o apuntando a la cuenta Banco, todo es un gasto.
  assertEqual(emailToTransaction(parseBancolombiaEmail(MAIL_TRANSFER_NEQUI), { messageId: 't3' }).tx.type, 'expense');
  assertEqual(emailToTransaction(parseBancolombiaEmail(MAIL_TRANSFER_NEQUI), { messageId: 't4', accountMap: { 4455: 'bank' } }).tx.type, 'expense');
});

test('inboxToTransactions: lo que ya registraste a mano (mismo tipo, monto y fecha) no vuelve como pendiente', () => {
  const it = (id, amount, date) => ({ id, amount, date, time: '10:00', kind: 'card', instrument: 'debit', merchant: 'Tienda', llave: null, description: 'Tienda' });
  const manual = (id, amount, date, type = 'expense') => ({ id, type, amount, date, categoryId: 'otros', description: 'a mano', tags: [], deleted: false });
  const inbox = { items: [it('p1', 271215, '2026-12-06'), it('p2', 230930, '2026-12-06'), it('p3', 5000, '2026-12-07'), it('p4', 5000, '2026-12-07')] };
  const r = inboxToTransactions(inbox, { categories: fx.categories, transactions: [manual('m1', 271215, '2026-12-06'), manual('m2', 5000, '2026-12-07'), manual('m3', 230930, '2026-12-05'), manual('m4', 230930, '2026-12-06', 'income')] });
  // p1 lo tapa m1; p2 sigue (m3 es de otro día y m4 es un ingreso); de p3/p4 solo uno lo tapa m2.
  assertDeep(r.txs.map((t) => t.id).sort(), ['mail:p2', 'mail:p4']);
  assertEqual(r.matched, 2);
  // Un movimiento ya importado (mail:) o borrado a mano no tapa nada.
  const r2 = inboxToTransactions({ items: [it('p1', 271215, '2026-12-06')] }, { categories: fx.categories, transactions: [{ ...manual('mail:zz', 271215, '2026-12-06') }, { ...manual('m9', 271215, '2026-12-06'), deleted: true }] });
  assertEqual(r2.txs.length, 1);
});

test('mergeInbox: un correo antes no reconocido que ahora sí se entiende pasa a ítem; las alarmas excluyen lo silencioso', () => {
  const NOW = '2026-12-12T00:00:00.000Z';
  const it = (id) => ({ id, receivedAt: '2026-12-11T10:00:00Z', amount: 1000, date: '2026-12-11', description: 'x' });
  const prev = { app: 'finanzas-inbox', version: 1, updatedAt: 'a', items: [], unrecognized: [
    { id: '1', receivedAt: '2026-12-11T10:00:00Z', reason: 'unrecognized' },
    { id: '2', receivedAt: '2026-12-11T10:00:00Z', reason: 'manual' },
    { id: '3', receivedAt: '2026-12-11T10:00:00Z', reason: 'unrecognized' }] };
  const r = mergeInbox(prev, { items: [it('1'), it('2')], unrecognized: [{ id: '3', receivedAt: '2026-12-11T10:00:00Z', reason: 'unrecognized' }] }, NOW);
  assertDeep(r.inbox.items.map((x) => x.id), ['1']);                       // el 1 se reconoció; el 2 sigue bloqueado como manual
  assertDeep(r.inbox.unrecognized.map((x) => x.id).sort(), ['2', '3']);
  assertDeep([r.added, r.addedUnrecognized], [1, 0]);                       // el 3 no es nuevo: no hay alarma otra vez
  const quiet = mergeInbox(null, { unrecognized: [
    { id: 'a', receivedAt: '2026-12-11T10:00:00Z', reason: 'ignored' }, { id: 'b', receivedAt: '2026-12-11T10:00:00Z', reason: 'credit-card' },
    { id: 'c', receivedAt: '2026-12-11T10:00:00Z', reason: 'unrecognized' }] }, NOW);
  assertEqual(quiet.addedUnrecognized, 1);
});

test('parseMoney: los centavos se redondean, no multiplican el monto', () => {
  assertDeep(['312.450,75', '17500,50', '312450.75', '312.450', '1.23', '12,', ''].map(parseMoney), [312451, 17501, 312451, 312450, 123, 12, 0]);
  assertDeep(['$ 312.450,75', '16,200.00', '500.50', '485.469,44', '1.200', '228,19'].map(parsePastedMoney), [312451, 16200, 501, 485469, 1200, 228]);
});

test('inboxToTransactions: un gasto igual en otra cuenta no tapa el pago del banco', () => {
  const item = { id: 'z1', amount: 18000, date: '2026-12-06', time: '10:00', kind: 'qr', instrument: 'account', merchant: null, llave: '1', description: 'QR a llave 1' };
  const mine = (accountId) => ({ id: 'm', type: 'expense', amount: 18000, date: '2026-12-06', accountId, categoryId: 'otros', tags: [], deleted: false });
  const run = (accountId) => inboxToTransactions({ items: [item] }, { categories: fx.categories, transactions: [mine(accountId)] }).txs.length;
  assertDeep([run('cash'), run('nequi'), run('bank')], [1, 1, 0]);
});

test('4x1000: 0,4 % solo de lo que sale del Banco', () => {
  assertDeep([gmfAmount(1914308), gmfAmount(100)], [7657, 0]);
  const t = (p) => gmfApplies({ type: 'expense', amount: 10000, accountId: 'bank', categoryId: 'otros', ...p });
  assertDeep([t({}), t({ type: 'transfer' }), t({ type: 'income' }), t({ accountId: 'cash' }), t({ usdMoveId: 'u' }), t({ categoryId: 'gmf' })], [true, true, false, false, false, false]);
});

// ---------- OnTop como cuenta (traslados, gastos e ingresos en dólares) ----------
test('buildOntopRecord: cada combinación va al modelo de dólares que ya existía', () => {
  const p = { cents: 10000, cop: 392000, feeCents: 200, feeCop: 8000, date: '2026-12-24', description: 'x' };
  const spend = buildOntopRecord({ ...p, type: 'expense', accountId: 'ontop', categoryId: 'viajes' });
  assertDeep([spend.store, spend.rec.kind, spend.rec.expenseCategoryId, spend.rec.cents, spend.rec.cop, spend.errors], ['usd', 'out', 'viajes', 10000, 392000, []]);
  const toCop = buildOntopRecord({ ...p, type: 'transfer', accountId: 'ontop', toAccountId: 'nequi' });
  assertDeep([toCop.rec.kind, toCop.rec.accountId, toCop.rec.feeCents, toCop.errors], ['convert', 'nequi', 200, []]);
  const toUsd = buildOntopRecord({ ...p, type: 'transfer', accountId: 'cash', toAccountId: 'ontop' });
  assertDeep([toUsd.rec.kind, toUsd.rec.accountId, toUsd.rec.feeCents, toUsd.errors], ['in', 'cash', 0, []]);
  const income = buildOntopRecord({ ...p, type: 'income', accountId: 'ontop' });
  assertDeep([income.store, income.rec.type, income.rec.usdCents, income.rec.amount, income.rec.categoryId], ['transactions', 'income', 10000, 392000, 'salario']);
  for (const type of ['expense', 'transfer', 'income']) {
    assert(buildOntopRecord({ ...p, type, accountId: 'ontop', toAccountId: 'bank', cop: 0 }).errors.length, `${type} sin pesos`);
    assert(buildOntopRecord({ ...p, type, accountId: 'ontop', toAccountId: 'bank', cents: 0 }).errors.length, `${type} sin dólares`);
  }
  assert(buildOntopRecord({ ...p, type: 'transfer', accountId: 'bank', toAccountId: 'ontop', cop: 0 }).errors.length, 'compra sin pesos');
});

test('accountBalances: un movimiento en dólares mueve la cuenta que dice; sin cuenta (registros viejos), Banco', () => {
  const m = (p) => createUsdMove({ cents: 10000, cop: 100000, date: '2026-12-01', ...p });
  const run = (...usdMoves) => { const { bank, nequi, cash } = accountBalances({ transactions: [], usd: usdMoves, today: '2026-12-31' }); return [bank, nequi, cash]; };
  assertDeep(run(m({ kind: 'convert' })), [100000, 0, 0]);
  assertDeep(run({ ...m({ kind: 'convert' }), accountId: undefined }), [100000, 0, 0]);
  assertDeep(run(m({ kind: 'convert', accountId: 'nequi' })), [0, 100000, 0]);
  assertDeep(run(m({ kind: 'in', accountId: 'cash' })), [0, 0, -100000]);
  assertDeep(run(m({ kind: 'out', accountId: 'nequi' })), [0, 100000, 0]);
  assertDeep(run(m({ kind: 'out', expenseCategoryId: 'otros' })), [0, 0, 0]);
});

test('walletOf y usdTransferRows: OnTop se muestra como cuenta y sus traslados salen en Movimientos', () => {
  assertDeep([{ usdMoveId: 'm' }, { type: 'income', usdCents: 5 }, { type: 'expense', usdCents: 5 }, { accountId: 'nequi' }, {}].map(walletOf), ['ontop', 'ontop', 'bank', 'nequi', 'bank']);
  const mk = (id, p) => createUsdMove({ id, cents: 100, cop: 4000, date: '2026-12-01', ...p });
  const rows = usdTransferRows([mk('a', { kind: 'convert', accountId: 'nequi' }), mk('b', { kind: 'in' }), mk('c', { kind: 'out', expenseCategoryId: 'otros' }), mk('d', { kind: 'in', cop: 0 }), mk('e', { kind: 'convert', deleted: true })]);
  assertDeep(rows.map((r) => [r.id, r.type, walletOf(r), r.toAccountId, r.amount]), [['a', 'transfer', 'ontop', 'nequi', 4000], ['b', 'transfer', 'bank', 'ontop', 4000]]);
});

// ---------- Avisos de seguridad y plata recibida (Bancolombia; datos inventados) ----------
test('parseBancolombiaEmail: los avisos de seguridad se ignoran, pero nunca si mencionan dinero', () => {
  const notices = [
    'Bancolombia: Listo, cambiaste tu clave principal. No la compartas con nadie. ¿No fuiste tu? Llamanos al 018000912345.',
    'Bancolombia: Listo. Actualizaste tu Correo Electronico por APP PERSONAS el 01/12/2026 a las 10:00. ¿No fuiste tu? Llamanos al 018000912345. A tu lado en cada paso',
    'Bancolombia: Listo. Te inscribiste al servicio de Clave Dinamica por App el 01/12/2026 a las 10:00. A partir de ahora, disfruta mas seguridad al mover tu plata. ¿No fuiste tu? llamanos al 018000912345.',
    'Bancolombia: Muy bien. Inscribiste la cuenta de un tercero desde la Sucursal Virtual. Si no fuiste tú, llámanos.',
  ];
  for (const n of notices) {
    assertEqual(parseBancolombiaEmail(n).reason, 'ignored', n);
    for (const extra of [' Valor: $5,000.00', ' Valor: COP 5,000', ' Fueron 5.000 pesos.']) assertEqual(parseBancolombiaEmail(n + extra).reason, 'unrecognized', n + extra);
  }
  assertEqual(parseBancolombiaEmail(notices[1].replace('¿', '&iquest;')).reason, 'ignored', 'HTML con la entidad sin convertir');
  // Una cifra antes de la fecha puede ser un monto escrito de otra forma: se avisa.
  assertEqual(parseBancolombiaEmail('Bancolombia: Listo. Pagaste tu Factura 50,000 por APP PERSONAS el 01/12/2026 a las 10:00. ¿No fuiste tu?').reason, 'unrecognized');
});

const MAIL_RECEIVED = 'Bancolombia: Recibiste un Pago de Prueba por $ 343,000.00 en tu cuenta *1234 el 26/12/26 a las 09:15. Estamos contigo. Llamanos al 018000912345';
const receivedItem = (messageId = 'r1') => inboxItem(parseBancolombiaEmail(MAIL_RECEIVED), { messageId, receivedAt: '2026-12-26T14:15:00Z' });

test('plata recibida: se propone como ingreso y el buzón la guarda sin `amount` (las versiones anteriores la saltan)', () => {
  const p = parseBancolombiaEmail(MAIL_RECEIVED);
  assertDeep([p.ok, p.kind, p.amount, p.date, p.accountMask, p.description], [true, 'received', 343000, '2026-12-26', '1234', 'Pago de Prueba']);
  const it = receivedItem();
  assertDeep([it.cop, 'amount' in it], [343000, false]);
  const [t] = inboxToTransactions({ items: [it] }, { categories: fx.categories }).txs;
  assertDeep([t.id, t.type, t.amount, t.accountId, t.categoryId, t.tags[1]], ['mail:r1', 'income', 343000, 'bank', 'otros-ingresos', 'origen:pago-de-prueba']);
});

test('plata recibida: no se propone si ya está registrada como ingreso, traslado al Banco o conversión de OnTop', () => {
  const run = (ctx) => inboxToTransactions({ items: [receivedItem()] }, { categories: fx.categories, ...ctx }).txs.length;
  const tx = (p) => createTransaction({ type: 'income', amount: 343000, date: '2026-12-26', ...p });
  assertEqual(run({ transactions: [tx({ accountId: 'bank' })] }), 0, 'ingreso a mano');
  assertEqual(run({ transactions: [tx({ type: 'transfer', accountId: 'nequi', toAccountId: 'bank' })] }), 0, 'traslado al Banco');
  assertEqual(run({ transactions: [tx({ type: 'transfer', accountId: 'bank', toAccountId: 'nequi' })] }), 1, 'traslado desde el Banco');
  assertEqual(run({ transactions: [tx({ usdCents: 10000 })] }), 1, 'un salario en OnTop no llegó al Banco');
  assertEqual(run({ transactions: [tx({ accountId: 'nequi' })] }), 1, 'ingreso en otra cuenta');
  const conv = (p) => createUsdMove({ kind: 'convert', cents: 10000, cop: 343001, date: '2026-12-23', ...p });
  assertEqual(run({ usd: [conv({})] }), 0, 'conversión ±1 peso, 3 días antes');
  assertEqual(run({ usd: [conv({ cop: 343101 })] }), 1, 'otro monto');
  assertEqual(run({ usd: [conv({ date: '2026-12-15' })] }), 1, 'otra fecha');
  assertEqual(run({ usd: [conv({ accountId: 'nequi' })] }), 1, 'llegó a Nequi');
  assertEqual(run({ usd: [conv({ deleted: true })] }), 1, 'borrada');
  assertEqual(inboxToTransactions({ items: [receivedItem('r1'), receivedItem('r2')] }, { categories: fx.categories, usd: [conv({})] }).txs.length, 1, 'una conversión tapa un solo correo');
  assertEqual(run({ existingIds: new Set(['mail:r1']) }), 0, 'ya guardada (o borrada) con el id del correo');
});

// ---------- Correos de OnTop (datos inventados) ----------
const ontopMail = ({ order = '1111111', sent = '100.00', fee = '2.00', cop = '343000.00', date = '24/12/26 18:09', bank = 'Bancolombia' } = {}) =>
  `Your money is on its way\nTransfer [${order}] is in motion. Expected arrival: Dec 25, 2026.\nPayment details\nAmount sent ${sent} USD\n${fee ? `Transaction fee ${fee} USD\n` : ''}${cop ? `Amount to be received ${cop} COP\n` : ''}Transaction date ${date}\nExpected arrival date Dec 25, 2026\nTransaction order ${order}\nRecipient details\nAccount holder ABC**** DEF****\nBank name ${bank}\nNeed help? Contact us`;
const ONTOP_FAILED = 'Your transfer needs another try. We could not complete it. Your full amount is already back in your account. Transaction order 1111111 Contact us';
const ONTOP_MAIL = { id: 5, from: 'OnTop <notifications@getontop.com>', authResults: 'mx.google.com; dkim=pass header.i=@getontop.com; dmarc=pass header.from=getontop.com', receivedAt: '2026-12-24T23:10:00Z' };
const ontop = (text, over = {}) => classifyMail({ ...ONTOP_MAIL, text, ...over });

test('parseOntopEmail: envío completo, sin comisión ni pesos, y sin datos indispensables', () => {
  assertDeep(parseOntopEmail(ontopMail()), { ok: true, order: '1111111', failed: false, usdCents: 10000, feeCents: 200, cop: 343000, date: '2026-12-24', time: '18:09', bank: 'Bancolombia' });
  const llave = parseOntopEmail(ontopMail({ fee: '', cop: '', bank: '' }));
  assertDeep([llave.ok, llave.usdCents, llave.feeCents, llave.cop, llave.bank], [true, 10000, 0, null, null]);
  assertEqual(parseOntopEmail(ontopMail({ sent: '1,250.50' })).usdCents, 125050);
  assertEqual(parseOntopEmail(ontopMail({ bank: 'NEQUI' })).bank, 'Nequi');
  assertEqual(parseOntopEmail(ontopMail().replace(/ USD/g, ' EUR')).reason, 'unrecognized');
  assertEqual(parseOntopEmail(ontopMail({ date: '31/02/26' })).reason, 'unrecognized');
  assertEqual(parseOntopEmail(ontopMail().replace('Transaction order 1111111', '')).reason, 'unrecognized');
  assertDeep([parseOntopEmail(ONTOP_FAILED).failed, parseOntopEmail(ONTOP_FAILED).order], [true, '1111111']);
  for (const t of ['Your payment has arrived. Log in to see it.', 'New bank account added', '', null]) assertEqual(parseOntopEmail(t).reason, 'ignored');
});

test('classifyMail: OnTop exige remitente y dominio autenticado; lo que no es un envío se ignora sin alarma', () => {
  assertEqual(ontop(ontopMail()).item.id, 'ontop-1111111');
  assert(!('amount' in ontop(ontopMail()).item), 'sin amount: las versiones anteriores lo saltan');
  assert(!JSON.stringify(ontop(ontopMail()).item).includes('ABC'), 'el titular no se guarda');
  assertEqual(ontop('Security alert: new login').entry.reason, 'ignored');
  assertEqual(ontop('Security alert', { authResults: 'dmarc=fail' }).entry.reason, 'ignored');
  assertEqual(ontop(ontopMail(), { authResults: 'mx.google.com; dkim=pass header.i=@evilgetontop.com; dmarc=fail header.from=getontop.com' }).entry.reason, 'auth');
  assertEqual(ontop(ontopMail(), { authResults: 'mx.google.com; dkim=pass header.i=@getontop.com.evil.co' }).entry.reason, 'auth');
  assertEqual(ontop(ontopMail(), { from: 'support@getontop.com' }).entry.reason, 'ignored');
  assertEqual(ontop(ontopMail(), { from: 'notifications@getontop.com.evil.co' }).entry.reason, 'sender');
  assertEqual(ontop('Amount sent 100.00 USD').entry.reason, 'unrecognized');
  assertEqual(mergeInbox(null, { unrecognized: [ontop('Amount sent 100.00 USD').entry] }, '2026-12-25T00:00:00Z').addedUnrecognized, 1);
});

test('mergeInbox: varios correos de una orden son una entrada; un fallo la anula y un reintento la revive', () => {
  const at = (text, receivedAt) => ontop(text, { receivedAt }).item;
  const NOW = '2026-12-26T00:00:00.000Z';
  const partial = at(ontopMail({ cop: '', fee: '' }), '2026-12-24T10:00:00Z');
  const full = at(ontopMail(), '2026-12-24T12:00:00Z');
  const first = mergeInbox(null, { items: [partial, full] }, NOW);
  assertDeep([first.added, first.inbox.items.length, first.inbox.items[0].cop, first.inbox.items[0].feeCents], [1, 1, 343000, 200]);
  assertEqual(mergeInbox(first.inbox, { items: [partial, full] }, NOW).changed, false, 'releer los mismos correos no cambia nada');
  const failed = mergeInbox(first.inbox, { items: [partial, full, at(ONTOP_FAILED, '2026-12-25T10:00:00Z')] }, NOW);
  assertDeep([failed.changed, failed.added, failed.addedUnrecognized, failed.inbox.items[0].failed, failed.inbox.items[0].usdCents], [true, 0, 0, true, 10000]);
  assertEqual(inboxToTransactions(failed.inbox, {}).txs.length, 0, 'el pendiente fallido no se propone');
  assertEqual(mergeInbox(failed.inbox, { items: [full] }, NOW).inbox.items[0].failed, true, 'un correo anterior no lo revive');
  const retry = mergeInbox(failed.inbox, { items: [at(ontopMail(), '2026-12-25T15:00:00Z')] }, NOW);
  assertEqual(inboxToTransactions(retry.inbox, {}).txs.length, 1, 'un reintento posterior sí');
});

test('mergeInbox: una corrida diaria con retrasos de varios días no pierde ni repite correos', () => {
  const mails = Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, receivedAt: new Date(Date.UTC(2026, 11, 1 + i, 15)).toISOString(), amount: 1000 }));
  let inbox = null;
  let added = 0;
  for (const day of [2, 3, 9, 10, 16, 21]) {   // huecos de hasta 6 días entre corridas
    const now = Date.UTC(2026, 11, day, 1, 23);
    const seen = mails.filter((m) => Date.parse(m.receivedAt) <= now && Date.parse(m.receivedAt) > now - 7 * 86400000);
    const r = mergeInbox(inbox, { items: seen }, new Date(now).toISOString());
    inbox = r.inbox;
    added += r.added;
  }
  assertDeep([added, inbox.items.length, new Set(inbox.items.map((x) => x.id)).size], [20, 20, 20]);
});

test('envíos de OnTop: Bancolombia es traslado al Banco; otro banco, gasto; sin pesos quedan por completar', () => {
  const draft = (over) => inboxToTransactions({ items: [ontop(ontopMail(over)).item] }, {}).txs[0];
  const own = draft();
  assertDeep([own.id, own.type, own.accountId, own.toAccountId, own.usdCents, own.feeCents, own.amount, own.date], ['mail:ontop-1111111', 'transfer', 'ontop', 'bank', 10000, 200, 343000, '2026-12-24']);
  assertDeep([draft({ bank: 'Davivienda' }).type, draft({ bank: 'Davivienda' }).description], ['expense', 'Envío desde OnTop a Davivienda']);
  const llave = draft({ bank: '', cop: '', fee: '' });
  assertDeep([llave.type, llave.toAccountId, llave.amount], [null, null, 0], 'sin banco: hay que elegir');
  const noCop = draft({ cop: '' });
  assertDeep([noCop.type, noCop.toAccountId, noCop.usdCents, noCop.feeCents, noCop.amount], ['transfer', 'bank', 10000, 200, 0], 'Bancolombia con comisión y sin pesos');
  assertEqual(feeCopFor({ cents: 10000, feeCents: 200, cop: 343000 }), 7000);   // US$ 2 a 3.500
  assertEqual(feeCopFor({ cents: 10000, feeCents: 0, cop: 343000 }), 0);
});

test('envío de OnTop y "Recibiste" con centavos, dos minutos después: un solo traslado y ningún ingreso', () => {
  for (const cents of ['49', '50', '51', '99']) {
    const send = ontop(ontopMail({ cop: `343000.${cents}`, date: '26/12/26 09:13' }), { receivedAt: '2026-12-26T14:13:00Z' });
    const got = classifyMail({ id: 'r1', from: FROM_OK, authResults: AUTH_OK, text: MAIL_RECEIVED.replace('343,000.00', `343,000.${cents}`), receivedAt: '2026-12-26T14:15:00Z' });
    const { inbox } = mergeInbox(null, { items: [got.item, send.item] }, '2026-12-27T01:23:00.000Z');
    const r = inboxToTransactions(inbox, { categories: fx.categories });
    assertDeep([r.txs.map((t) => [t.id, t.type, t.toAccountId]), r.matched], [[['mail:ontop-1111111', 'transfer', 'bank']], 1], `centavos ${cents}`);
    const b = r.txs[0];
    const { rec, errors } = buildOntopRecord({ id: b.id, type: b.type, accountId: b.accountId, toAccountId: b.toAccountId, cents: b.usdCents, cop: b.amount, feeCents: b.feeCents, feeCop: feeCopFor({ cents: b.usdCents, feeCents: b.feeCents, cop: b.amount }), date: b.date });
    assertDeep([errors, inboxToTransactions(inbox, { categories: fx.categories, usd: [rec], existingIds: new Set([rec.id]) }).txs.length], [[], 0], 'tras registrarlo no queda nada');
  }
});

test('envíos de OnTop: no duplican lo registrado a mano ni la plata que llega a Bancolombia', () => {
  const send = ontop(ontopMail()).item;
  const run = (items, ctx = {}) => inboxToTransactions({ items }, { categories: fx.categories, ...ctx });
  const move = (p) => createUsdMove({ id: 'm', kind: 'convert', cents: 10000, cop: 343000, date: '2026-12-24', ...p });
  assertEqual(run([send], { usd: [move({ date: '2026-12-22', cop: 350000 })] }).txs.length, 0, 'mismos dólares, pesos estimados');
  assertEqual(run([send], { usd: [move({ cop: 0, kind: 'out' })] }).txs.length, 0, 'mismos dólares, sin pesos');
  assertEqual(run([send], { usd: [move({ cop: 250000 })] }).txs.length, 1, 'mismos dólares, pesos muy distintos');
  assertEqual(run([send], { usd: [move({ cents: 9800, date: '2026-12-28' })] }).txs.length, 0, 'mismos pesos');
  assertEqual(run([send], { usd: [move({ kind: 'out', expenseCategoryId: 'otros' })] }).txs.length, 0, 'registrado como gasto');
  assertEqual(run([send], { usd: [move({ kind: 'in' })] }).txs.length, 1, 'una entrada no es un envío');
  assertEqual(run([send], { usd: [move({ id: 'mail:ontop-222222' })] }).txs.length, 1, 'otra orden del mismo monto');
  assertDeep(run([receivedItem(), send]).txs.map((t) => t.id), ['mail:ontop-1111111'], 'el pendiente tapa lo recibido');
  const registered = { usd: [move({ id: 'mail:ontop-1111111' })], existingIds: new Set(['mail:ontop-1111111']) };
  assertEqual(run([receivedItem(), send], registered).txs.length, 0, 'registrado también');
  assertDeep(run([receivedItem(), { ...send, failed: true }]).txs.map((t) => t.id), ['mail:r1'], 'uno fallido no tapa nada');
  assertDeep(run([{ ...send, failed: true }], registered).returned, ['mail:ontop-1111111'], 'registrado y devuelto: se avisa');
  assertDeep(run([{ ...send, failed: true }], { existingIds: registered.existingIds }).returned, [], 'ya quitado');
});

test('traslado de OnTop: al Banco llegan unos pesos menos que los anunciados', () => {
  const send = { ...ontop(ontopMail()).item, cop: 343000 };
  const got = (cop, p = {}) => ({ ...receivedItem(p.id || 'r1'), cop, date: '2026-12-24', ...p });
  const run = (items, ctx = {}) => { const r = inboxToTransactions({ items }, { categories: fx.categories, ...ctx }); return { txs: r.txs.map((t) => [t.id, t.amount]), adjust: r.adjust.map((a) => [a.id, a.moveId, a.cop]), all: r }; };
  const S = 'mail:ontop-1111111';
  // Los dos pendientes: un solo traslado, con lo que llegó.
  const both = run([got(342988), send]);
  assertDeep([both.txs, both.adjust, both.all.txs[0].announced], [[[S, 342988]], [], 343000]);
  assertEqual(run([got(342999), send]).all.txs[0].announced, undefined, 'el redondeo no se anuncia');
  // Fuera de rango: es otra plata.
  assertEqual(run([got(342899), send]).txs.length, 2, 'más de 100 pesos');
  assertEqual(run([got(342988, { date: '2026-12-28' }), send]).txs.length, 2, 'más de 3 días');
  assertEqual(run([got(342988, { date: '2026-12-22' }), send]).txs.length, 2, 'llegó antes del envío');
  assertEqual(run([got(5060), { ...send, cop: 5000 }]).txs.length, 2, 'monto pequeño: 60 pesos es otra plata');
  // Un ingreso ajeno parecido no le quita el puesto al verdadero, sin importar el orden.
  const other = got(342950, { id: 'r2' });
  for (const items of [[other, got(342988), send], [got(342988), other, send]]) assertDeep(run(items).txs.sort(), [['mail:r2', 342950], [S, 342988]].sort());
  // Ya registrado: se ofrece ajustar una vez; ajustado o descartado, no vuelve.
  const move = (p) => createUsdMove({ id: S, kind: 'convert', cents: 10000, cop: 343000, date: '2026-12-24', ...p });
  const ids = (...x) => ({ existingIds: new Set([S, ...x]) });
  assertDeep([run([got(342988), send], { usd: [move()], ...ids() }).txs, run([got(342988), send], { usd: [move()], ...ids() }).adjust], [[], [['mail:r1', S, 342988]]]);
  assertDeep(run([got(342988), send], { usd: [move({ cop: 342988 })], ...ids() }).adjust, [], 'ajustado');
  assertDeep(run([got(342988), send], { usd: [move()], ...ids('mail:r1') }).adjust, [], 'dejado como está');
  // Registrado a mano (sin el correo): con lo que llegó o con lo anunciado.
  assertDeep([run([got(342988), send], { usd: [move({ id: 'm', cop: 342988 })] }).txs, run([got(342988), send], { usd: [move({ id: 'm', cop: 342988 })] }).adjust], [[], []]);
  assertDeep(run([got(342988), send], { usd: [move({ id: 'm' })] }).adjust, [['mail:r1', 'm', 342988]]);
  assertEqual(run([send], { usd: [move({ id: 'm', cop: 342950, cents: 5000 })] }).txs.length, 1, 'pesos parecidos, dólares muy distintos');
  const income = (amount, date = '2026-12-24') => ({ transactions: [createTransaction({ type: 'income', amount, date, accountId: 'bank' })] });
  assertDeep([run([got(342988)], income(343000)).txs.length, run([got(342988)], income(343000, '2026-12-23')).txs.length], [0, 1], 'ingreso a mano: solo el mismo día');
});

test('availableFunds: OnTop suma al disponible a la tasa; sin tasa no hay un 0 falso', () => {
  const data = {
    transactions: [
      createTransaction({ type: 'income', amount: 3500000, usdCents: 100000, date: '2026-12-01' }),
      createTransaction({ type: 'expense', amount: 200000, date: '2026-12-02', accountId: 'bank' }),
    ],
    usd: [createUsdMove({ kind: 'convert', cents: 20000, cop: 700000, date: '2026-12-03' }), createUsdMove({ kind: 'convert', cents: 10000, cop: 350000, date: '2026-12-30' })],
    loans: [], openings: { cash: 50000 }, today: '2026-12-10',
  };
  const f = availableFunds({ ...data, rate: 3600 });
  assertDeep([f.accounts.bank, f.ontopCents, f.ontopCop, f.total, f.complete], [500000, 80000, 2880000, 3430000, true], 'el traslado futuro no resta aún');
  const off = availableFunds(data);
  assertDeep([off.ontopCents, off.ontopCop, off.total, off.complete], [80000, null, 550000, false]);
  assertEqual(off.total, liquidity(data), 'liquidity sigue siendo solo pesos');
  const none = availableFunds({ ...data, transactions: [], usd: [] });
  assertDeep([none.ontopCop, none.total, none.complete], [0, 50000, true], 'sin dólares no hace falta tasa');
  assertEqual(availableFunds({ transactions: [], usd: [createUsdMove({ kind: 'out', cents: 1000, date: '2026-12-01' })], today: '2026-12-10', rate: 3000 }).total, -30000, 'saldo negativo también cuenta');
});

run();
