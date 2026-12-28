// Cálculos puros de analítica. Sin DOM ni reloj: la fecha de hoy se inyecta como 'YYYY-MM-DD'.
// Ver contrato en ARCHITECTURE.md.

import { TX, LOAN, LOAN_CATEGORY, USD, USD_FEE_CATEGORY, ACCOUNTS, DEFAULT_ACCOUNT, accountOf, monthKey, budgetMonthOf } from './model.js';
import { WEEKDAYS, daysInMonth, addMonths, monthRange, parseDate } from './format.js';

const DEFAULT_WARN_PCT = 0.8;
const TOP_EXPENSES = 5;
// Orden Lun..Dom (más natural en Colombia); el número de día sigue siendo el de Date#getDay().
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const FALLBACK_CATEGORY = { icon: '🏷️', color: '#adb5bd', shared: false, fixed: false };

/** Filtra registros nulos o borrados (tombstones). */
const live = (items) => (Array.isArray(items) ? items.filter((x) => x && !x.deleted) : []);

const isExpense = (tx) => tx.type === TX.EXPENSE;
const isIncome = (tx) => tx.type === TX.INCOME;
const inMonth = (tx, month) => budgetMonthOf(tx) === month;   // mes al que cuenta, no necesariamente el de la fecha
const dayOf = (dateStr) => Number(String(dateStr).slice(8, 10));
const sum = (arr, fn = (x) => x) => arr.reduce((acc, x) => acc + (Number(fn(x)) || 0), 0);
const rate = (income, expense) => (income > 0 ? (income - expense) / income : null);

/**
 * Presupuesto de un mes por categoría. Es el único lugar donde se suma: lo usan el resumen del mes (y con él las
 * alertas y "Por pagar"), la línea ideal, Presupuesto y Deseos.
 * @param {object} args
 * @param {object[]} args.budgets   presupuesto de cada mes por categoría (el que se copia de un mes a otro)
 * @param {object[]} [args.planned] gastos de un solo mes
 * @param {string} args.month 'YYYY-MM'
 * @returns {Map<string, {base:number, once:number, total:number}>} total = base + once
 */
export function budgetsByCategory({ budgets, planned, month }) {
  const map = new Map();
  const add = (list, key) => {
    for (const b of live(list)) {
      if (b.month !== month) continue;
      const e = map.get(b.categoryId) || { base: 0, once: 0, total: 0 };
      e[key] += Number(b.amount) || 0;
      e.total = e.base + e.once;
      map.set(b.categoryId, e);
    }
  };
  add(budgets, 'base');
  add(planned, 'once');
  return map;
}

/**
 * Día del mes al que cuenta en el que cae un movimiento, para acumulados y comparaciones "a esta altura del mes": lo
 * pagado antes de que empiece el mes ya estaba el día 1; lo pagado después, el último día.
 */
export function budgetDayOf(tx) {
  const month = budgetMonthOf(tx);
  const real = monthKey(tx.date);
  return real === month ? dayOf(tx.date) : real < month ? 1 : daysInMonth(month);
}

/** Mes anterior a 'YYYY-MM'. */
export function previousMonth(month) {
  return addMonths(month, -1);
}

/**
 * Gasto por categoría en un mes (o en todo el historial si `month` se omite).
 * @param {object[]} transactions
 * @param {string} [month] 'YYYY-MM'
 * @returns {Object<string, number>} { categoryId: total }
 */
export function spendingByCategory(transactions, month) {
  const out = {};
  for (const tx of live(transactions)) {
    if (!isExpense(tx) || (month && !inMonth(tx, month))) continue;
    out[tx.categoryId] = (out[tx.categoryId] || 0) + tx.amount;
  }
  return out;
}

/**
 * Posición del mes respecto a hoy: días transcurridos (incluye hoy) y restantes (incluye hoy).
 * Mes pasado → transcurridos = todos, restantes = 0. Mes futuro → 0 transcurridos.
 */
function monthTiming(month, today) {
  const dim = daysInMonth(month);
  const todayMonth = monthKey(today);
  if (todayMonth === month) {
    const day = dayOf(today);
    return { dim, isCurrentMonth: true, daysElapsed: day, daysRemaining: dim - day + 1, isPast: false };
  }
  if (month < todayMonth) return { dim, isCurrentMonth: false, daysElapsed: dim, daysRemaining: 0, isPast: true };
  return { dim, isCurrentMonth: false, daysElapsed: 0, daysRemaining: dim, isPast: false };
}

const ONE_OFF_TOLERANCE = 0.25;   // cuánto puede alejarse lo pagado de lo planeado para reconocerlo

/**
 * Gastos de una categoría que no son ritmo del mes: los pagados en otro mes y los que corresponden a algo de "Solo este
 * mes" (el de monto más cercano, cada uno una sola vez). `pending` es lo planeado que aún no tiene su gasto.
 */
function oneOffs({ expenses, planned, month }) {
  const single = new Set(expenses.filter((tx) => monthKey(tx.date) !== month));
  const free = new Set(expenses);
  let pending = 0;
  for (const p of [...planned].sort((a, b) => b.amount - a.amount)) {
    const gap = (tx) => Math.abs(tx.amount - p.amount);
    const match = [...free].filter((tx) => gap(tx) <= p.amount * ONE_OFF_TOLERANCE).sort((a, b) => gap(a) - gap(b))[0];
    if (match) { free.delete(match); single.add(match); } else pending += p.amount;
  }
  return { paid: sum([...single], (tx) => tx.amount), pending };
}

/**
 * Resumen del mes: totales, presupuesto, proyección y estado por categoría.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.budgets
 * @param {object[]} [args.planned] gastos de un solo mes: suman al presupuesto de su categoría
 * @param {object[]} args.categories
 * @param {string} args.month 'YYYY-MM'
 * @param {string} args.today 'YYYY-MM-DD'
 * @param {number} [args.warnPct=0.8] fracción consumida a partir de la cual una categoría queda en 'warn'
 * @param {object[]} [args.loans] préstamos; en el mes en curso sus cuotas pendientes se reservan
 * @returns {object} ver contrato en ARCHITECTURE.md; además `daysRemaining` (incluye hoy),
 *   `pendingFixed` (presupuesto de categorías fijas aún no pagado), `pendingLoanPayments`
 *   (cuotas de préstamos recibidos aún por pagar este mes) y `freeDailyAllowance` (disponible
 *   por día después de reservar ambos). Categorías sin presupuesto se proyectan como lo ya
 *   gastado (compras puntuales).
 */
export function monthSummary({ transactions, budgets, planned, categories, month, today, warnPct = DEFAULT_WARN_PCT, loans }) {
  const txs = live(transactions).filter((tx) => inMonth(tx, month));
  const expenses = txs.filter(isExpense);
  const income = sum(txs.filter(isIncome), (tx) => tx.amount);
  const expense = sum(expenses, (tx) => tx.amount);
  const { dim, isCurrentMonth, daysElapsed, daysRemaining, isPast } = monthTiming(month, today);

  const catById = new Map(live(categories).map((c) => [c.id, c]));
  const budgetMap = budgetsByCategory({ budgets, planned, month });
  const spentMap = new Map();
  for (const tx of expenses) {
    const entry = spentMap.get(tx.categoryId) || { spent: 0, count: 0 };
    entry.spent += tx.amount;
    entry.count += 1;
    spentMap.set(tx.categoryId, entry);
  }

  const ids = new Set(spentMap.keys());
  for (const [id, b] of budgetMap) {
    if (b.total > 0 && catById.get(id)?.type !== TX.INCOME) ids.add(id);
  }

  const byCategory = [...ids].map((categoryId) => {
    const cat = catById.get(categoryId) || { ...FALLBACK_CATEGORY, name: categoryId };
    const { spent, count } = spentMap.get(categoryId) || { spent: 0, count: 0 };
    const { base, once, total: budget } = budgetMap.get(categoryId) || { base: 0, once: 0, total: 0 };
    const fixed = !!cat.fixed;
    const onceOnly = once > 0 && base === 0;   // solo hay un gasto puntual: gastarlo completo es lo esperado

    let projected;
    if (isPast) projected = spent;
    else if (fixed) projected = Math.max(spent, budget);
    // Sin presupuesto suelen ser compras puntuales (ropa, tecnología, viajes): extrapolarlas
    // linealmente infla la proyección, así que se proyectan tal cual.
    else if (budget === 0) projected = spent;
    else if (daysElapsed > 0) {
      // Solo se extrapola el gasto corriente: lo pagado en otro mes y lo planeado para este ocurren una vez.
      const { paid, pending } = oneOffs({
        expenses: expenses.filter((tx) => tx.categoryId === categoryId), month,
        planned: live(planned).filter((p) => p.month === month && p.categoryId === categoryId),
      });
      projected = onceOnly ? Math.max(spent, budget) : Math.round(paid + pending + ((spent - paid) / daysElapsed) * dim);
    } else projected = spent;

    const pct = budget > 0 ? spent / budget : null;
    let status = 'ok';
    if (budget > 0) {
      if (spent > budget) status = 'over';
      // Una categoría fija pagada completa es lo esperado: solo las variables se alertan antes de pasarse.
      else if (!fixed && !onceOnly && (pct >= warnPct || projected > budget)) status = 'warn';
    } else if (spent > 0) {
      status = 'unbudgeted';
    }

    return {
      categoryId, name: cat.name, icon: cat.icon, color: cat.color,
      spent, budget, pct, projected, status, count,
      shared: !!cat.shared, fixed, budgetBase: base, budgetOnce: once, onceOnly,
    };
  }).sort((a, b) => b.spent - a.spent || b.budget - a.budget);

  const budgetTotal = sum([...budgetMap.entries()].filter(([id]) => ids.has(id)), ([, b]) => b.total);
  const remainingBudget = budgetTotal - expense;
  const pendingFixed = sum(byCategory.filter((c) => c.fixed), (c) => Math.max(0, c.budget - c.spent));

  // Cuotas de préstamos recibidos aún por pagar este mes. Si el usuario ya reservó esas cuotas
  // como presupuesto fijo de 'pago-prestamo', esa parte ya está en pendingFixed: no se cuenta dos veces.
  let pendingLoanPayments = 0;
  if (isCurrentMonth && Array.isArray(loans) && loans.length) {
    const due = sum(loanStatus({ loans, transactions, today }).filter((l) => l.direction === LOAN.RECEIVED),
      (l) => l.installmentPendingThisMonth);
    const loanCat = byCategory.find((c) => c.categoryId === LOAN_CATEGORY[LOAN.RECEIVED] && c.fixed);
    const alreadyReserved = loanCat ? Math.max(0, loanCat.budget - loanCat.spent) : 0;
    pendingLoanPayments = Math.max(0, due - alreadyReserved);
  }

  return {
    month,
    income,
    expense,
    net: income - expense,
    savingsRate: rate(income, expense),
    budgetTotal,
    budgetUsedPct: budgetTotal > 0 ? expense / budgetTotal : null,
    daysInMonth: dim,
    daysElapsed,
    daysRemaining,
    monthProgress: daysElapsed / dim,
    isCurrentMonth,
    projectedExpense: sum(byCategory, (c) => c.projected),
    dailyAvgExpense: daysElapsed > 0 ? expense / daysElapsed : 0,
    remainingBudget,
    dailyAllowance: daysRemaining > 0 ? Math.max(0, remainingBudget) / daysRemaining : 0,
    pendingFixed,
    pendingLoanPayments,
    // Lo que de verdad se puede gastar por día tras reservar los fijos y las cuotas aún sin pagar.
    freeDailyAllowance: daysRemaining > 0
      ? Math.max(0, remainingBudget - pendingFixed - pendingLoanPayments) / daysRemaining : 0,
    byCategory,
    unbudgetedSpent: sum(byCategory.filter((c) => c.status === 'unbudgeted'), (c) => c.spent),
    topExpenses: [...expenses]
      .sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date))
      .slice(0, TOP_EXPENSES),
  };
}

/**
 * Serie diaria del mes con gasto acumulado y línea ideal (ritmo lineal del presupuesto total).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.budgets
 * @param {object[]} [args.planned]
 * @param {string} args.month 'YYYY-MM'
 * @returns {{date:string, expense:number, income:number, cumExpense:number, idealCum:number}[]}
 */
export function dailySeries({ transactions, budgets, planned, month }) {
  const dim = daysInMonth(month);
  const budgetTotal = sum([...budgetsByCategory({ budgets, planned, month }).values()], (b) => b.total);
  const days = Array.from({ length: dim }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, '0')}`, expense: 0, income: 0, cumExpense: 0, idealCum: 0,
  }));
  for (const tx of live(transactions)) {
    if (!inMonth(tx, month)) continue;
    const d = days[budgetDayOf(tx) - 1];
    if (!d) continue;
    if (isExpense(tx)) d.expense += tx.amount;
    else if (isIncome(tx)) d.income += tx.amount;
  }
  let cum = 0;
  days.forEach((d, i) => {
    cum += d.expense;
    d.cumExpense = cum;
    d.idealCum = Math.round((budgetTotal * (i + 1)) / dim);
  });
  return days;
}

/**
 * Ingresos, gastos, neto y tasa de ahorro de los últimos `months` meses (orden cronológico).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=6]
 * @returns {{month:string, income:number, expense:number, net:number, savingsRate:number|null}[]}
 */
export function monthlyTrend({ transactions, endMonth, months = 6 }) {
  const range = monthRange(endMonth, months);
  const totals = new Map(range.map((m) => [m, { income: 0, expense: 0 }]));
  for (const tx of live(transactions)) {
    const t = totals.get(budgetMonthOf(tx));
    if (!t) continue;
    if (isExpense(tx)) t.expense += tx.amount;
    else if (isIncome(tx)) t.income += tx.amount;
  }
  return range.map((month) => {
    const { income, expense } = totals.get(month);
    return { month, income, expense, net: income - expense, savingsRate: rate(income, expense) };
  });
}

/**
 * Matriz categoría × mes de gastos. Solo filas con gasto en el rango, ordenadas por total desc.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {object[]} args.categories
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=6]
 * @returns {{months:string[], rows:{categoryId:string, name:string, color:string, values:number[]}[]}}
 */
export function categoryMonthlyMatrix({ transactions, categories, endMonth, months = 6 }) {
  const range = monthRange(endMonth, months);
  const index = new Map(range.map((m, i) => [m, i]));
  const catById = new Map(live(categories).map((c) => [c.id, c]));
  const rowsById = new Map();
  for (const tx of live(transactions)) {
    if (!isExpense(tx)) continue;
    const i = index.get(budgetMonthOf(tx));
    if (i === undefined) continue;
    if (!rowsById.has(tx.categoryId)) {
      const cat = catById.get(tx.categoryId);
      rowsById.set(tx.categoryId, {
        categoryId: tx.categoryId,
        name: cat?.name || tx.categoryId,
        color: cat?.color || FALLBACK_CATEGORY.color,
        values: range.map(() => 0),
      });
    }
    rowsById.get(tx.categoryId).values[i] += tx.amount;
  }
  const rows = [...rowsById.values()].sort((a, b) => sum(b.values) - sum(a.values));
  return { months: range, rows };
}

/**
 * Gasto por día de la semana, ordenado Lun..Dom (`weekday` conserva la numeración 0=Dom..6=Sáb).
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} [args.month] 'YYYY-MM'; si se omite usa todo el historial
 * @returns {{weekday:number, label:string, total:number, count:number}[]}
 */
export function weekdayPattern({ transactions, month }) {
  const acc = WEEKDAYS.map((label, weekday) => ({ weekday, label, total: 0, count: 0 }));
  for (const tx of live(transactions)) {
    if (!isExpense(tx) || (month && !inMonth(tx, month))) continue;
    const slot = acc[parseDate(tx.date).getDay()];
    slot.total += tx.amount;
    slot.count += 1;
  }
  return WEEKDAY_ORDER.map((d) => acc[d]);
}

/**
 * Promedio del neto mensual (ingresos − gastos) de los meses del rango que tienen movimientos.
 * @param {object} args
 * @param {object[]} args.transactions
 * @param {string} args.endMonth 'YYYY-MM' (inclusive)
 * @param {number} [args.months=3]
 * @returns {number} 0 si no hay datos
 */
export function averageMonthlyNet({ transactions, endMonth, months = 3 }) {
  const range = new Set(monthRange(endMonth, months));
  const nets = new Map();
  for (const tx of live(transactions)) {
    const m = budgetMonthOf(tx);
    if (!range.has(m)) continue;
    const delta = isIncome(tx) ? tx.amount : isExpense(tx) ? -tx.amount : 0;
    nets.set(m, (nets.get(m) || 0) + delta);
  }
  return nets.size ? sum([...nets.values()]) / nets.size : 0;
}

/**
 * Plan de compra de la lista de deseos (solo pendientes), ordenado por prioridad y precio.
 * Cada deseo se evalúa de forma independiente contra la capacidad de ahorro.
 * @param {object} args
 * @param {object[]} args.wishlist
 * @param {number} args.monthlySavingsCapacity ahorro mensual disponible para deseos
 * @param {number} [args.availableNow=0] dinero disponible hoy
 * @param {string} [args.fromMonth] 'YYYY-MM' base para `etaMonth`; sin él `etaMonth` es null
 * @returns {object[]} `{...item, remaining, monthsToAfford|null, affordableNow, etaMonth|null, needsPrice}`
 */
export function wishlistPlan({ wishlist, monthlySavingsCapacity, availableNow = 0, fromMonth }) {
  const capacity = Number(monthlySavingsCapacity) || 0;
  return live(wishlist)
    .filter((w) => w.status === 'pending')
    .map((w) => {
      const price = Number(w.price) || 0;
      const needsPrice = price <= 0;
      const remaining = needsPrice ? 0 : Math.max(0, price - (Number(w.savedAmount) || 0));
      let monthsToAfford = null;
      if (!needsPrice) {
        if (remaining === 0) monthsToAfford = 0;
        else if (capacity > 0) monthsToAfford = Math.ceil(remaining / capacity);
      }
      return {
        ...w,
        remaining,
        needsPrice,
        monthsToAfford,
        affordableNow: !needsPrice && remaining <= availableNow,
        etaMonth: monthsToAfford !== null && fromMonth ? addMonths(fromMonth, monthsToAfford) : null,
      };
    })
    .sort((a, b) => (a.priority - b.priority) || (a.needsPrice - b.needsPrice) || (a.price - b.price));
}

// ───────────────────────── Plan de ahorro por deseo ─────────────────────────

/** Índice absoluto de un mes 'YYYY-MM' (para restar meses). */
const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * Plan de ahorro mensual de un deseo: apartar `planMonthly` cada mes desde `planStartMonth` hasta
 * completar el precio, partiendo de `planBaseSaved` (lo ahorrado cuando se creó el plan).
 * El abono de cada mes cuenta dentro de ese mes: 2.200.000 a 300.000/mes desde dic 2026 = 8 meses
 * (dic..jul) → etaMonth '2027-07'.
 * @param {object} args
 * @param {object} args.item WishItem (planMonthly/planStartMonth/planBaseSaved opcionales)
 * @param {string} args.today 'YYYY-MM-DD'
 * @returns {{active:boolean, monthly:number, startMonth:string|null, remaining:number,
 *   monthsNeeded:number|null, etaMonth:string|null, expectedSavedByNow:number|null,
 *   onTrack:boolean|null, diff:number|null, done:boolean, started:boolean,
 *   schedule:{month:string, amount:number, cumulative:number}[]}}
 *   - remaining: precio − ahorrado hoy (≥ 0).
 *   - monthsNeeded: meses del plan (0 si ya está cubierto); null sin plan.
 *   - expectedSavedByNow: lo que el plan dice que debería llevarse al cierre de este mes.
 *   - onTrack: a lo sumo una cuota por debajo de lo esperado (la de este mes puede faltar).
 *   - diff: ahorrado − esperado (positivo = adelantado).
 *   - schedule: abono y acumulado (incluye la base) por mes del plan.
 */
export function wishPlan({ item, today }) {
  const thisMonth = monthKey(today);
  const price = Math.max(0, Number(item?.price) || 0);
  const saved = Math.max(0, Number(item?.savedAmount) || 0);
  const monthly = Math.max(0, Math.round(Number(item?.planMonthly) || 0));
  const remaining = Math.max(0, price - saved);
  if (!(monthly > 0) || !(price > 0)) {
    return {
      active: false, monthly: 0, startMonth: null, remaining, monthsNeeded: null, etaMonth: null,
      expectedSavedByNow: null, onTrack: null, diff: null, done: price > 0 && remaining === 0, started: false, schedule: [],
    };
  }
  const startMonth = MONTH_RE.test(item.planStartMonth || '') ? item.planStartMonth : thisMonth;
  const started = thisMonth >= startMonth;
  if (remaining === 0) {
    return {
      active: true, monthly, startMonth, remaining, monthsNeeded: 0, etaMonth: thisMonth,
      expectedSavedByNow: price, onTrack: true, diff: saved - price, done: true, started, schedule: [],
    };
  }
  const base = Math.min(price, Math.max(0, Number(item.planBaseSaved) || 0));
  const monthsNeeded = Math.max(1, Math.ceil((price - base) / monthly));
  const schedule = [];
  for (let i = 0, prev = base; i < monthsNeeded; i++) {
    const cumulative = Math.min(price, base + monthly * (i + 1));
    schedule.push({ month: addMonths(startMonth, i), amount: cumulative - prev, cumulative });
    prev = cumulative;
  }
  const elapsed = Math.max(0, Math.min(monthsNeeded, monthIndex(thisMonth) - monthIndex(startMonth) + 1));
  const expectedSavedByNow = elapsed ? schedule[elapsed - 1].cumulative : base;
  return {
    active: true,
    monthly,
    startMonth,
    remaining,
    monthsNeeded,
    etaMonth: schedule[schedule.length - 1].month,
    expectedSavedByNow,
    onTrack: saved >= expectedSavedByNow - monthly,
    diff: saved - expectedSavedByNow,
    done: false,
    started,
    schedule,
  };
}

/**
 * Total mensual apartado para planes de deseos (pendientes, no borrados, con plan y sin completar).
 * @param {object[]} wishlist
 * @param {object} [opts]
 * @param {string} [opts.month] 'YYYY-MM': cuenta el abono que corresponde a ese mes (0 antes del
 *   inicio; la última cuota puede ser menor; pasado el plan, lo que falte hasta una cuota).
 *   Sin mes: suma planMonthly.
 * @param {string} [opts.today] 'YYYY-MM-DD' (inicio por defecto de planes sin planStartMonth)
 * @returns {{totalMonthly:number, count:number}}
 */
export function wishPlansSummary(wishlist, { month, today } = {}) {
  const ref = today || (month ? `${month}-01` : '1970-01-01');
  let totalMonthly = 0;
  let count = 0;
  for (const w of live(wishlist)) {
    if (w.status !== 'pending') continue;
    const p = wishPlan({ item: w, today: ref });
    if (!p.active || p.done) continue;
    let amount = p.monthly;
    if (month) {
      if (month < p.startMonth) amount = 0;
      else if (month > p.etaMonth) amount = Math.min(p.monthly, p.remaining);
      else amount = p.schedule.find((r) => r.month === month)?.amount || 0;
    }
    if (amount > 0) { totalMonthly += amount; count++; }
  }
  return { totalMonthly, count };
}

// ───────────────────────── Préstamos ─────────────────────────

const pad2 = (n) => String(n).padStart(2, '0');
/** Fecha del día `day` en `month`, recortado al largo del mes (31 → 30 en noviembre). */
const dayInMonth = (month, day) => `${month}-${pad2(Math.min(day, daysInMonth(month)))}`;
/** Días de `from` a `to` ('YYYY-MM-DD'), negativo si `to` es anterior. */
function daysBetween(from, to) {
  const utc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((utc(to) - utc(from)) / 86400000);
}

/**
 * Estado de cada préstamo (no borrado) a partir de sus pagos (transacciones con `loanId`).
 * Recibir/prestar el dinero no es un movimiento; solo los pagos lo son (ver model.js).
 * @param {object} args
 * @param {object[]} args.loans
 * @param {object[]} args.transactions
 * @param {string} args.today 'YYYY-MM-DD'
 * @returns {object[]} `{...loan, paid, balance, progress, paymentsCount, lastPaymentDate, payments,
 *   nextDueDate, nextDueAmount, daysToDue, overdue, paidThisMonth, installmentPendingThisMonth, estimatedPaymentsLeft}`
 *   - nextDueDate: próxima cuota (día de pago recortado al mes) en o después de hoy; si la cuota de
 *     este mes ya está cubierta, la del mes siguiente; si está pendiente y su día ya pasó, esa
 *     fecha (daysToDue < 0 = cuota atrasada). Sin día de pago: la fecha límite. Nunca después de
 *     la fecha límite. null si está saldado o marcado como pagado. Se saltan las cuotas ya cubiertas por adelantado.
 *   - nextDueAmount: lo que falta de esa cuota.
 *   - Un pago cubre la cuota del mes al que cuenta (`countMonth`): la de enero pagada el 28 de diciembre deja pendiente
 *     la de diciembre y no la de enero. El saldo baja con todos los pagos, sin importar el mes.
 *   - installmentPendingThisMonth: lo que falta de la cuota de este mes (recortado al saldo); 0 si
 *     el préstamo empezó después del día de pago de este mes.
 */
export function loanStatus({ loans, transactions, today }) {
  const month = monthKey(today);
  const byLoan = new Map();
  for (const tx of live(transactions)) {
    if (!tx.loanId) continue;
    if (!byLoan.has(tx.loanId)) byLoan.set(tx.loanId, []);
    byLoan.get(tx.loanId).push(tx);
  }

  return live(loans).map((loan) => {
    const payments = (byLoan.get(loan.id) || [])
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const total = Number(loan.totalToPay) || Number(loan.principal) || 0;
    const paid = sum(payments, (tx) => tx.amount);
    const balance = Math.max(0, total - paid);
    const closed = balance === 0 || loan.status === 'paid';
    const installment = Number(loan.installmentAmount) || 0;
    const day = Number(loan.paymentDay) || null;
    const paidFor = (m) => sum(payments.filter((tx) => inMonth(tx, m)), (tx) => tx.amount);
    const paidThisMonth = paidFor(month);

    // La primera cuota cae en el primer día de pago posterior al desembolso.
    const dueThisMonth = day && dayInMonth(month, day) > loan.date ? dayInMonth(month, day) : null;
    const installmentPendingThisMonth = !closed && installment > 0 && dueThisMonth && paidThisMonth < installment
      ? Math.min(installment - paidThisMonth, balance) : 0;

    let nextDueDate = null;
    let nextDueAmount = closed ? 0 : installmentPendingThisMonth || Math.min(installment || balance, balance);
    if (!closed && day) {
      if (installmentPendingThisMonth > 0) {
        nextDueDate = dueThisMonth;
      } else {
        const covered = installment > 0 && paidThisMonth >= installment;
        let m = month;
        let d = dayInMonth(m, day);
        if (d < today || covered) { m = addMonths(m, 1); d = dayInMonth(m, day); }
        while (d <= loan.date) { m = addMonths(m, 1); d = dayInMonth(m, day); }
        // La cuota siguiente puede estar pagada por adelantado (movimientos que cuentan para ese mes).
        while (installment > 0 && paidFor(m) >= installment) { m = addMonths(m, 1); d = dayInMonth(m, day); }
        nextDueDate = d;
        if (installment > 0) nextDueAmount = Math.min(installment - paidFor(m), balance);
      }
      if (loan.dueDate && nextDueDate > loan.dueDate) nextDueDate = loan.dueDate;
    } else if (!closed) {
      nextDueDate = loan.dueDate || null;
    }

    return {
      ...loan,
      paid,
      balance,
      progress: total > 0 ? Math.min(1, paid / total) : 1,
      paymentsCount: payments.length,
      lastPaymentDate: payments.length ? payments[0].date : null,
      payments,
      nextDueDate,
      nextDueAmount,
      daysToDue: nextDueDate ? daysBetween(today, nextDueDate) : null,
      overdue: !closed && !!loan.dueDate && loan.dueDate < today,
      paidThisMonth,
      installmentPendingThisMonth,
      estimatedPaymentsLeft: installment > 0 ? Math.ceil(balance / installment) : null,
    };
  });
}

/**
 * Totales de los préstamos activos (status 'active').
 * @param {object[]} statusList resultado de loanStatus
 * @returns {{owed:number, owedToMe:number, activeCount:number, pendingInstallmentsThisMonth:number,
 *   nextPayment:{loanId:string, person:string, date:string, amount:number}|null}}
 *   nextPayment: la cuota más próxima de un préstamo recibido (la que más urge pagar).
 */
export function loansSummary(statusList) {
  const active = (statusList || []).filter((l) => l && !l.deleted && l.status !== 'paid');
  const received = active.filter((l) => l.direction === LOAN.RECEIVED);
  const next = received
    .filter((l) => l.nextDueDate && l.balance > 0)
    .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate))[0];
  return {
    owed: sum(received, (l) => l.balance),
    owedToMe: sum(active.filter((l) => l.direction === LOAN.GIVEN), (l) => l.balance),
    activeCount: active.length,
    pendingInstallmentsThisMonth: sum(received, (l) => l.installmentPendingThisMonth),
    nextPayment: next ? {
      loanId: next.id,
      person: next.person,
      date: next.nextDueDate,
      amount: next.nextDueAmount,
    } : null,
  };
}

// ───────────────────────── Cuenta en dólares (OnTop) ─────────────────────────

/**
 * Saldo y movimientos de la cuenta en dólares (centavos de USD). Suben el saldo las entradas del store
 * 'usd' y los ingresos recibidos en dólares (transacciones de ingreso con `usdCents`, ya contados en
 * pesos a la TRM del día, ver model.js); lo bajan las salidas y las conversiones a pesos.
 * @param {object} args
 * @param {object[]} args.moves         store 'usd'
 * @param {object[]} args.transactions  solo cuentan los ingresos con usdCents > 0
 * @param {string}  [args.month]        'YYYY-MM' para los totales del mes
 * @returns {{balanceCents:number, receivedCents:number, receivedCop:number, convertedCents:number,
 *   convertedCop:number, avgConvertRate:number|null, month:{receivedCents:number, receivedCop:number,
 *   convertedCents:number, convertedCop:number, avgConvertRate:number|null}, rows:object[]}}
 *   rows (más reciente primero): {id, kind:'receive'|'in'|'out'|'convert', date, cents, description, createdAt,
 *   cop?, rate?, categoryId?, balanceAfter}. avgConvertRate = pesos recibidos / dólares convertidos.
 */
export function usdAccount({ moves, transactions, month } = {}) {
  const rows = [];
  for (const m of live(moves)) {
    const kind = m.kind === USD.OUT || m.kind === USD.CONVERT ? m.kind : USD.IN;
    const cents = Number(m.cents) || 0;
    const row = { id: m.id, kind, date: m.date, cents, description: m.description || '', createdAt: m.createdAt || '' };
    if (kind === USD.CONVERT) { row.cop = Number(m.cop) || 0; row.rate = cents > 0 ? row.cop / (cents / 100) : null;   // tasa efectiva: pesos recibidos / dólares enviados (con fee)
      const net = cents - (Number(m.feeCents) || 0); row.appliedRate = net > 0 ? row.cop / (net / 100) : null; }   // tasa de cambio sobre lo neto
    if (kind === USD.OUT && Number(m.cop) > 0) {
      row.cop = Number(m.cop); const net = cents - (Number(m.feeCents) || 0);
      row.appliedRate = net > 0 ? row.cop / (net / 100) : null;
      if (m.expenseCategoryId) row.categoryId = m.expenseCategoryId;
    }
    if (kind !== USD.IN) { row.feeCents = Number(m.feeCents) || 0; row.feeCop = Number(m.feeCop) || 0; }
    rows.push(row);
  }
  for (const tx of live(transactions)) {
    const cents = Number(tx.usdCents) || 0;
    if (cents <= 0 || !isIncome(tx)) continue;
    rows.push({
      id: tx.id, kind: 'receive', date: tx.date, cents, description: tx.description || '', createdAt: tx.createdAt || '',
      cop: Number(tx.amount) || 0, rate: (Number(tx.amount) || 0) / (cents / 100), categoryId: tx.categoryId,
    });
  }
  // Orden cronológico para el saldo después de cada movimiento; ante la misma fecha, primero lo que entra.
  const order = { receive: 0, in: 0, convert: 1, out: 2 };
  rows.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind] || String(a.createdAt).localeCompare(String(b.createdAt)));
  let running = 0;
  for (const r of rows) {
    running += r.kind === 'receive' || r.kind === USD.IN ? r.cents : -r.cents;   // el fee ya viene dentro del monto que sale
    r.balanceAfter = running;
  }
  const totals = (list) => {
    const rec = list.filter((r) => r.kind === 'receive');
    const conv = list.filter((r) => r.kind === USD.CONVERT);
    const convCents = sum(conv, (r) => r.cents);
    return {
      receivedCents: sum(rec, (r) => r.cents),
      receivedCop: sum(rec, (r) => r.cop),
      convertedCents: convCents,
      convertedCop: sum(conv, (r) => r.cop),
      avgConvertRate: convCents > 0 ? sum(conv, (r) => r.cop) / (convCents / 100) : null,
      feeCents: sum(list, (r) => r.feeCents || 0),
      feeCop: sum(list, (r) => r.feeCop || 0),
      paidCop: sum(list.filter((r) => r.kind === USD.OUT && r.categoryId), (r) => r.cop),   // gastos pagados desde OnTop
    };
  };
  return {
    balanceCents: running,
    ...totals(rows),
    month: totals(month ? rows.filter((r) => monthKey(r.date) === month) : []),
    rows: rows.reverse(),
  };
}

/**
 * Fees de OnTop por mes (últimos `months` hasta `endMonth`). Los pesos salen de los gastos ligados a la
 * categoría de fees (lo mismo que ve el Balance); los dólares, de los movimientos del store 'usd'. Ambos en el
 * mes al que cuenta el gasto del fee.
 * @returns {{month:string, feeCop:number, feeCents:number, count:number}[]}
 */
export function usdFeesMonthly({ moves, transactions, endMonth, months = 6 } = {}) {
  const range = monthRange(endMonth, months);
  const out = new Map(range.map((m) => [m, { month: m, feeCop: 0, feeCents: 0, count: 0 }]));
  const feeMonth = new Map();   // movimiento en dólares → mes al que cuenta su fee
  for (const tx of live(transactions)) {
    if (tx.usdMoveId && tx.categoryId === USD_FEE_CATEGORY) feeMonth.set(tx.usdMoveId, budgetMonthOf(tx));
    const r = out.get(budgetMonthOf(tx));
    if (r && isExpense(tx) && tx.categoryId === USD_FEE_CATEGORY) { r.feeCop += Number(tx.amount) || 0; r.count += 1; }
  }
  for (const m of live(moves)) {
    const r = out.get(feeMonth.get(m.id) || monthKey(m.date));
    if (r && m.kind !== USD.IN) r.feeCents += Number(m.feeCents) || 0;
  }
  return range.map((m) => out.get(m));
}

// ───────────────────────── Liquidez, dólares (costo promedio) y salud financiera ─────────────────────────

/**
 * Saldos en pesos por cuenta (Banco, Nequi, Efectivo) a `today`: saldo inicial de la cuenta + ingresos − gastos
 * ± traslados entre cuentas ± préstamos movidos. Los pesos recibidos al convertir dólares suman, y los pagados al
 * comprarlos restan, en la cuenta que diga el movimiento (`accountId`; sin ella, Banco).
 * Lo que vive en dólares no cuenta hasta que se convierte: el salario en USD (`usdCents` > 0) y los gastos/fees
 * pagados desde OnTop (`usdMoveId`) quedan fuera, porque nunca pasaron por las cuentas en pesos.
 * @param {object} [openings] saldos iniciales por id de cuenta: `{bank, nequi, cash}`
 * @returns {{bank:number, nequi:number, cash:number, total:number}}
 */
export function accountBalances({ transactions, usd: usdMoves, loans, openings = {}, today } = {}) {
  const upTo = (d) => !today || String(d) <= today;
  const bal = Object.fromEntries(ACCOUNTS.map((a) => [a.id, Number(openings[a.id]) || 0]));
  for (const tx of live(transactions)) {
    if (!upTo(tx.date)) continue;
    const acc = accountOf(tx);
    if (tx.type === TX.TRANSFER) {
      if (!tx.toAccountId) continue;
      bal[acc] -= tx.amount;
      bal[tx.toAccountId] += tx.amount;
    } else if (isIncome(tx) && !(Number(tx.usdCents) > 0)) bal[acc] += tx.amount;
    else if (isExpense(tx) && !tx.usdMoveId) bal[acc] -= tx.amount;
  }
  for (const m of live(usdMoves)) {
    if (!upTo(m.date)) continue;
    const cop = Number(m.cop) || 0;
    if (m.kind === USD.CONVERT) bal[accountOf(m)] += cop;
    else if (m.kind === USD.OUT) { if (!m.expenseCategoryId) bal[accountOf(m)] += cop; }
    else bal[accountOf(m)] -= cop;   // entrada con pesos pagados = compra de dólares
  }
  for (const l of live(loans)) {
    if (!upTo(l.date) || l.offBalance) continue;
    bal[accountOf(l)] += l.direction === LOAN.GIVEN ? -(Number(l.principal) || 0) : (Number(l.principal) || 0);
  }
  return { ...bal, total: ACCOUNTS.reduce((n, a) => n + bal[a.id], 0) };
}

/**
 * Lo disponible hoy para mostrar en Inicio: las cuentas en pesos más OnTop valorado a `rate` (COP por USD). Es solo de
 * presentación: los cálculos en pesos (salud financiera) usan `liquidity`, que no incluye dólares.
 * Los dólares se cortan en `today` igual que los pesos, para que un traslado con fecha futura no falte en los dos lados.
 * @returns {{accounts:object, ontopCents:number, ontopCop:number|null, total:number, complete:boolean}}
 *   ontopCop null = hay dólares pero no tasa; entonces `total` es solo pesos y `complete` false.
 */
export function availableFunds({ transactions, usd: usdMoves, loans, openings, today, rate = null } = {}) {
  const accounts = accountBalances({ transactions, usd: usdMoves, loans, openings, today });
  const upTo = (list) => live(list).filter((x) => !today || String(x.date) <= today);
  const ontopCents = usdAccount({ moves: upTo(usdMoves), transactions: upTo(transactions) }).balanceCents;
  const ontopCop = ontopCents === 0 ? 0 : Number(rate) > 0 ? Math.round((ontopCents / 100) * rate) : null;
  return { accounts, ontopCents, ontopCop, total: accounts.total + (ontopCop || 0), complete: ontopCop !== null };
}

/** Saldos iniciales por cuenta a partir de los ajustes (`openingBalance`, `openingNequi`, `openingCash`). */
export const openingsFromSettings = (settings = {}) => Object.fromEntries(ACCOUNTS.map((a) => [a.id, Number(settings[a.opening]) || 0]));

/** COP disponibles: suma de todas las cuentas en pesos (ver accountBalances). */
export function liquidity({ transactions, usd: usdMoves, loans, openingBalance = 0, openings, today } = {}) {
  return accountBalances({ transactions, usd: usdMoves, loans, openings: openings || { [DEFAULT_ACCOUNT]: openingBalance }, today }).total;
}

/**
 * Posición en dólares con costo promedio ponderado. Lo "comprado" = salarios recibidos (pesos a la TRM del día)
 * + entradas con pesos pagados; una entrada sin pesos (saldo inicial) no tiene costo conocido y no entra al promedio.
 * @param {number|null} rate pesos por dólar actuales (TRM o la que escribió el usuario)
 */
export function usdPosition({ moves, transactions, rate = null } = {}) {
  const acc = usdAccount({ moves, transactions });
  let boughtCents = 0;
  let investedCop = 0;
  for (const m of live(moves)) {
    if (m.kind === USD.OUT || m.kind === USD.CONVERT) continue;
    if ((Number(m.cop) || 0) > 0 && (Number(m.cents) || 0) > 0) { boughtCents += m.cents; investedCop += m.cop; }
  }
  for (const tx of live(transactions)) {
    if (isIncome(tx) && (Number(tx.usdCents) || 0) > 0) { boughtCents += tx.usdCents; investedCop += tx.amount; }
  }
  const r = Number(rate) > 0 ? Number(rate) : null;
  const avgCost = boughtCents > 0 ? investedCop / (boughtCents / 100) : null;
  const holding = Math.max(acc.balanceCents, 0) / 100;
  const value = r != null ? holding * r : null;
  const cost = avgCost != null ? holding * avgCost : null;
  const pnl = value != null && cost != null ? value - cost : null;
  return {
    balanceCents: acc.balanceCents, boughtCents, investedCop, avgCost, rate: r,
    value, cost, pnl, pnlPct: pnl != null && cost > 0 ? pnl / cost : null,
  };
}

/**
 * Indicadores de salud financiera del mes `month`:
 * - savingsRate: (ingresos − gastos) / ingresos del mes (null sin ingresos)
 * - avgMonthlyExpense / runwayMonths: gasto mensual promedio (hasta 3 meses cerrados anteriores con gasto;
 *   si no hay, el del propio mes) y cuántos meses cubre el ahorro líquido.
 * - topChange: la categoría de gasto que más subió (%) frente al mes anterior (sube ≥ minDelta y venía de gastar > 0).
 */
export function healthMetrics({ transactions, categories, month, liquid, minDelta = 10000 } = {}) {
  const trend = monthlyTrend({ transactions, endMonth: month, months: 1 })[0];
  const prevMonths = monthRange(addMonths(month, -1), 3);
  const spent = prevMonths.map((m) => monthlyTrend({ transactions, endMonth: m, months: 1 })[0].expense).filter((e) => e > 0);
  const avgMonthlyExpense = spent.length ? sum(spent) / spent.length : trend.expense;
  const runwayMonths = avgMonthlyExpense > 0 && liquid != null ? Math.max(0, liquid) / avgMonthlyExpense : null;

  const cur = spendingByCategory(transactions, month);
  const prev = spendingByCategory(transactions, addMonths(month, -1));
  const names = new Map(live(categories).map((c) => [c.id, c]));
  let topChange = null;
  for (const [id, now] of Object.entries(cur)) {
    const before = prev[id] || 0;
    if (before <= 0 || now - before < minDelta) continue;
    const pctUp = (now - before) / before;
    if (!topChange || pctUp > topChange.pct) {
      topChange = { categoryId: id, name: names.get(id)?.name || id, icon: names.get(id)?.icon || '', pct: pctUp, delta: now - before, before, now };
    }
  }
  return { savingsRate: trend.savingsRate, income: trend.income, expense: trend.expense, avgMonthlyExpense, runwayMonths, topChange };
}

/**
 * Cómo va el sueldo que cuenta para el mes de `summary` (de monthSummary). null si ese mes no tiene sueldo.
 * `planned`: gastos de «Solo este mes» de categorías no fijas que aún no se han hecho (los fijos ya van en pendingFixed).
 */
export function salaryPlan({ transactions, summary, loanStatuses = [], today }) {
  const salary = sum(live(transactions).filter((t) => isIncome(t) && t.categoryId === 'salario' && budgetMonthOf(t) === summary.month), (t) => t.amount);
  if (!salary) return null;
  const planned = sum(summary.byCategory.filter((c) => !c.fixed && c.budgetOnce > 0),
    (c) => Math.max(0, c.budgetOnce - Math.max(0, c.spent - c.budgetBase)));
  let pending = summary.pendingFixed + summary.pendingLoanPayments;
  // Un mes que no ha empezado: monthSummary no trae sus cuotas.
  if (today && summary.month > today.slice(0, 7)) {
    const due = sum(live(loanStatuses).filter((l) => l.direction === LOAN.RECEIVED && l.status !== 'paid'), (l) => Math.max(0,
      Math.min(l.installmentAmount || 0, l.balance) - sum((l.payments || []).filter((t) => budgetMonthOf(t) === summary.month), (t) => t.amount)));
    const reserved = sum(summary.byCategory.filter((c) => c.fixed && c.categoryId === LOAN_CATEGORY[LOAN.RECEIVED]), (c) => Math.max(0, c.budget - c.spent));
    pending += Math.max(0, due - reserved);
  }
  return { month: summary.month, salary, spent: summary.expense, pending, planned, free: salary - summary.expense - pending - planned };
}
