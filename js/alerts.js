// Motor de reglas de alertas. Funciones puras: recibe el resumen del mes (analytics.monthSummary)
// y devuelve alertas concretas y accionables. Ver contrato en ARCHITECTURE.md.

import { TX, LOAN, DEFAULT_SETTINGS, monthKey } from './model.js';
import { money, moneyShort, pct, monthLabel, dateLabel, daysInMonth } from './format.js';
import { previousMonth, wishPlan } from './analytics.js';

const LEVEL_ORDER = { danger: 0, warning: 1, info: 2, success: 3 };
const MAX_ALERTS = 12;
const NO_INCOME_GRACE_DAYS = 5;
const UNBUDGETED_MIN = 100_000;      // gasto sin presupuesto que amerita alerta
const SPIKE_RATIO = 1.5;             // +50 % vs. el mes anterior al mismo día
const SPIKE_MIN_DELTA = 100_000;
const LARGE_MIN_HISTORY = 3;         // movimientos previos necesarios para hablar de "mediana"
const MAX_LARGE_ALERTS = 2;
const LOAN_DUE_WARN_DAYS = 5;        // cuota de préstamo a ≤5 días → warning
const LOAN_DUE_INFO_DAYS = 15;       // a ≤15 días → info

const ROUTES = {
  budget: '#/presupuesto',
  wishlist: '#/deseos',
  loans: '#/prestamos',
  movements: '#/movimientos',
  category: (id) => `#/movimientos?cat=${encodeURIComponent(id)}`,
};

/** Acepta porcentajes como 80 o como 0.8. */
const ratio = (v, fallback) => {
  const n = Number(v ?? fallback);
  return n > 1 ? n / 100 : n;
};

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const listNames = (items, max = 3) => {
  const names = items.slice(0, max);
  const rest = items.length - names.length;
  return names.join(', ') + (rest > 0 ? ` y ${rest} más` : '');
};

/**
 * Calcula las alertas del mes del resumen.
 * @param {object} args
 * @param {object} args.summary resultado de monthSummary para el mes a evaluar
 * @param {object} [args.prevSummary] monthSummary del mes anterior (contexto del total)
 * @param {object[]} [args.transactions] todas las transacciones (historial para medianas y picos)
 * @param {object[]} [args.wishlist]
 * @param {object} [args.settings] Settings (DEFAULT_SETTINGS mezclado con lo guardado)
 * @param {string} [args.today] 'YYYY-MM-DD' (la posición en el mes ya viene en `summary`; se usa para los planes de deseos)
 * @param {object[]} [args.loanStatuses] resultado de analytics.loanStatus (calculado con el mismo `today`)
 * @returns {{id:string, level:'danger'|'warning'|'info'|'success', icon:string, title:string,
 *   message:string, categoryId?:string, action?:{label:string, href:string}}[]}
 *   ordenadas danger > warning > info > success, máximo 12.
 */
export function computeAlerts({ summary, prevSummary, transactions = [], wishlist = [], settings = {}, loanStatuses = [], today } = {}) {
  if (!summary || !summary.month) return [];
  const cfg = { ...DEFAULT_SETTINGS, ...settings };
  const ctx = {
    s: summary,
    prev: prevSummary || null,
    txs: (transactions || []).filter((tx) => tx && !tx.deleted),
    wishlist: (wishlist || []).filter((w) => w && !w.deleted && w.status === 'pending'),
    loans: (loanStatuses || []).filter((l) => l && !l.deleted && l.status !== 'paid'),
    warnPct: ratio(cfg.warnPct, 80),
    savingsGoal: ratio(cfg.savingsGoalPct, 20),
    largeMultiplier: Number(cfg.largeExpenseMultiplier) || 3,
    largeMin: Number(cfg.largeExpenseMin) || 0,
    today,
  };

  const alerts = [
    ...categoryAlerts(ctx),
    ...totalAlerts(ctx),
    ...unbudgetedAlerts(ctx),
    ...largeExpenseAlerts(ctx),
    ...incomeAlerts(ctx),
    ...spikeAlerts(ctx),
    ...wishlistAlerts(ctx),
    ...wishPlanAlerts(ctx),
    ...loanAlerts(ctx),
  ];
  return alerts
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (LEVEL_ORDER[x.a.level] - LEVEL_ORDER[y.a.level]) || (x.i - y.i))
    .slice(0, MAX_ALERTS)
    .map(({ a }) => a);
}

/** Por categoría: pasada, en camino a pasarse, o cerca del límite (una alerta por categoría). */
function categoryAlerts({ s, warnPct }) {
  const out = [];
  for (const c of s.byCategory || []) {
    if (!(c.budget > 0)) continue;
    const key = `${c.categoryId}:${s.month}`;
    const action = { label: 'Ver movimientos', href: ROUTES.category(c.categoryId) };

    if (c.status === 'over') {
      const over = c.spent - c.budget;
      const tip = s.isCurrentMonth && s.daysRemaining > 0
        ? `Evita más gastos en ${c.name} los ${s.daysRemaining} días que quedan y compénsalo recortando otra categoría, o sube el presupuesto si se quedó corto.`
        : 'Si se repite, sube el presupuesto de esta categoría para el próximo mes.';
      out.push({
        id: `over:${key}`, level: 'danger', icon: '🚨', categoryId: c.categoryId, action,
        title: `${c.name}: te pasaste ${moneyShort(over)}`,
        message: `Llevas ${money(c.spent)} de ${money(c.budget)} (${pct(c.pct)}). ${tip}`,
      });
    } else if (s.isCurrentMonth && !c.fixed && c.projected > c.budget) {
      const perDay = s.daysRemaining > 0 ? (c.budget - c.spent) / s.daysRemaining : 0;
      out.push({
        id: `pace:${key}`, level: 'warning', icon: '📈', categoryId: c.categoryId, action,
        title: `${c.name} va camino a pasarse`,
        message: `A este ritmo cerrarás en ${money(c.projected)} (presupuesto ${money(c.budget)}). `
          + `Para cerrar en presupuesto gasta máx. ${money(perDay)}/día en esta categoría.`,
      });
    } else if (!c.fixed && c.pct !== null && c.pct >= warnPct) {
      out.push({
        id: `near:${key}`, level: 'warning', icon: '⚠️', categoryId: c.categoryId, action,
        title: `${c.name}: ya usaste ${pct(c.pct)}`,
        message: `Gastaste ${money(c.spent)} de ${money(c.budget)}; te quedan ${money(c.budget - c.spent)} en esta categoría.`,
      });
    }
  }
  return out;
}

/** Total del mes vs. presupuesto total, y cupo diario restante. */
function totalAlerts({ s, prev }) {
  if (!(s.budgetTotal > 0)) return [];
  const out = [];
  const action = { label: 'Ver presupuesto', href: ROUTES.budget };
  const prevNote = prev && prev.expense > 0 ? ` En ${monthLabel(prev.month)} gastaste ${money(prev.expense)}.` : '';

  if (s.isCurrentMonth) {
    const over = s.projectedExpense - s.budgetTotal;
    if (over > 0) {
      out.push({
        id: `total-over:${s.month}`, level: 'danger', icon: '🔥', action,
        title: `Vas a cerrar el mes ${moneyShort(over)} por encima`,
        message: `A este ritmo gastarás ${money(s.projectedExpense)} frente a un presupuesto de ${money(s.budgetTotal)}. `
          + `Llevas ${money(s.expense)} con el ${pct(s.monthProgress)} del mes transcurrido.${prevNote}`,
      });
    } else {
      out.push({
        id: `total-ok:${s.month}`, level: 'success', icon: '✅', action,
        title: 'Vas dentro del presupuesto',
        message: `Proyección de cierre: ${money(s.projectedExpense)} de ${money(s.budgetTotal)} `
          + `(margen ${money(-over)}).${prevNote}`,
      });
    }
    if (s.remainingBudget > 0 && s.daysRemaining > 0) {
      // Lo libre descuenta los fijos presupuestados que aún no se han pagado (cuota, inglés…)
      // y las cuotas de préstamos pendientes del mes.
      const fixed = s.pendingFixed || 0;
      const loanDue = s.pendingLoanPayments || 0;
      const hasPendingFixed = fixed + loanDue > 0;
      const freePerDay = Math.max(0, s.remainingBudget - fixed - loanDue) / s.daysRemaining;
      const parts = [
        fixed > 0 ? `${money(fixed)} son fijos` : '',
        loanDue > 0 ? `${money(loanDue)} cuotas de préstamos` : '',
      ].filter(Boolean).join(' y ');
      const fixedNote = hasPendingFixed
        ? ` De eso, ${parts} aún por pagar: lo libre es ${money(freePerDay)}/día.`
        : '';
      let title = `Puedes gastar ${moneyShort(s.dailyAllowance)}/día`;
      if (hasPendingFixed) {
        title = freePerDay > 0 ? `Puedes gastar ${moneyShort(freePerDay)}/día libres`
          : `Lo que queda ya está comprometido en ${loanDue > 0 && fixed === 0 ? 'cuotas de préstamos' : 'fijos'}`;
      }
      out.push({
        id: `allowance:${s.month}`, level: 'info', icon: '💵', action, title,
        message: `Te quedan ${money(s.remainingBudget)} para ${s.daysRemaining} días → ${money(s.dailyAllowance)}/día.${fixedNote}`,
      });
    }
  } else if (s.daysElapsed > 0) {
    const over = s.expense - s.budgetTotal;
    out.push(over > 0
      ? {
        id: `total-over:${s.month}`, level: 'danger', icon: '🔥', action,
        title: `Cerraste ${monthLabel(s.month)} ${moneyShort(over)} por encima`,
        message: `Gastaste ${money(s.expense)} frente a un presupuesto de ${money(s.budgetTotal)}.${prevNote}`,
      }
      : {
        id: `total-ok:${s.month}`, level: 'success', icon: '✅', action,
        title: `Cerraste ${monthLabel(s.month)} dentro del presupuesto`,
        message: `Gastaste ${money(s.expense)} de ${money(s.budgetTotal)} (te sobraron ${money(-over)}).${prevNote}`,
      });
  }
  return out;
}

/** Gasto significativo en categorías sin presupuesto. */
function unbudgetedAlerts({ s }) {
  if (!(s.unbudgetedSpent >= UNBUDGETED_MIN)) return [];
  const cats = (s.byCategory || []).filter((c) => c.status === 'unbudgeted');
  const top = listNames(cats.map((c) => `${c.name} (${moneyShort(c.spent)})`));
  const share = s.expense > 0 ? ` (${pct(s.unbudgetedSpent / s.expense)} de tu gasto)` : '';
  return [{
    id: `unbudgeted:${s.month}`, level: 'warning', icon: '🧾',
    action: { label: 'Crear presupuesto', href: ROUTES.budget },
    title: `${moneyShort(s.unbudgetedSpent)} en gastos sin presupuesto`,
    message: `Llevas ${money(s.unbudgetedSpent)}${share} en categorías sin presupuesto: ${top}. `
      + 'Asígnales un presupuesto para controlarlas.',
  }];
}

/** Gastos del mes muy por encima de la mediana histórica de su categoría. */
function largeExpenseAlerts({ s, txs, largeMultiplier, largeMin }) {
  const names = new Map((s.byCategory || []).map((c) => [c.categoryId, c.name]));
  const expenses = txs.filter((tx) => tx.type === TX.EXPENSE);
  const candidates = [];
  for (const tx of expenses) {
    if (monthKey(tx.date) !== s.month || tx.amount < largeMin) continue;
    const history = expenses.filter((o) => o.categoryId === tx.categoryId && o.id !== tx.id).map((o) => o.amount);
    if (history.length < LARGE_MIN_HISTORY) continue;
    const med = median(history);
    if (med > 0 && tx.amount >= largeMultiplier * med) candidates.push({ tx, med });
  }
  return candidates
    .sort((a, b) => b.tx.amount - a.tx.amount)
    .slice(0, MAX_LARGE_ALERTS)
    .map(({ tx, med }) => {
      const times = tx.amount / med;
      const name = names.get(tx.categoryId) || tx.categoryId;
      return {
        id: `large:${tx.id}`, level: times >= 2 * largeMultiplier ? 'warning' : 'info', icon: '💸',
        categoryId: tx.categoryId,
        action: { label: 'Ver movimientos', href: ROUTES.category(tx.categoryId) },
        title: `Gasto grande en ${name}: ${moneyShort(tx.amount)}`,
        message: `"${tx.description || name}" (${dateLabel(tx.date)}) es ${times.toFixed(1).replace('.', ',')}× tu gasto típico `
          + `en ${name} (${money(med)}). Revisa que esté bien categorizado o si fue un gasto puntual.`,
      };
    });
}

/** Ingresos sin registrar y tasa de ahorro vs. meta. */
function incomeAlerts({ s, savingsGoal }) {
  if (s.income <= 0) {
    if (s.daysElapsed <= NO_INCOME_GRACE_DAYS) return [];
    return [{
      id: `no-income:${s.month}`, level: 'info', icon: '💼',
      action: { label: 'Registrar ingreso', href: ROUTES.movements },
      title: `Sin ingresos registrados en ${monthLabel(s.month)}`,
      message: 'Registra tus ingresos para calcular tu tasa de ahorro y cuánto puedes destinar a tus deseos.',
    }];
  }
  const expected = s.isCurrentMonth ? s.projectedExpense : s.expense;
  const savings = (s.income - expected) / s.income;
  const goal = pct(savingsGoal);
  const basis = s.isCurrentMonth ? 'proyectada al cierre' : 'del mes';
  if (savings < savingsGoal) {
    const gap = Math.max(0, expected - s.income * (1 - savingsGoal));
    return [{
      id: `savings-low:${s.month}`, level: 'warning', icon: '🐷',
      action: { label: 'Ver presupuesto', href: ROUTES.budget },
      title: `Ahorro ${basis}: ${pct(savings)} (meta ${goal})`,
      message: `Con ingresos de ${money(s.income)} y gastos de ${money(expected)}, para llegar a la meta `
        + `necesitas recortar ${money(gap)}.`,
    }];
  }
  return [{
    id: `savings-ok:${s.month}`, level: 'success', icon: '🐷',
    title: `Ahorro ${basis}: ${pct(savings)} (meta ${goal})`,
    message: `Vas a ahorrar ${money(s.income - expected)} de ${money(s.income)}. ¡Bien!`,
  }];
}

/** Picos de gasto por categoría vs. el mes anterior al mismo día del mes. */
function spikeAlerts({ s, txs }) {
  if (!txs.length || s.daysElapsed <= 0) return [];
  const prevMonth = previousMonth(s.month);
  const cutoffDay = Math.min(s.daysElapsed, daysInMonth(prevMonth));
  const cur = new Map();
  const prev = new Map();
  for (const tx of txs) {
    if (tx.type !== TX.EXPENSE) continue;
    const m = monthKey(tx.date);
    const day = Number(tx.date.slice(8, 10));
    if (m === s.month && day <= s.daysElapsed) cur.set(tx.categoryId, (cur.get(tx.categoryId) || 0) + tx.amount);
    else if (m === prevMonth && day <= cutoffDay) prev.set(tx.categoryId, (prev.get(tx.categoryId) || 0) + tx.amount);
  }
  const names = new Map((s.byCategory || []).map((c) => [c.categoryId, c.name]));
  const when = s.isCurrentMonth ? `a esta altura de ${monthLabel(prevMonth)}` : `en ${monthLabel(prevMonth)}`;
  const out = [];
  for (const [id, now] of cur) {
    const before = prev.get(id) || 0;
    if (before <= 0 || now < before * SPIKE_RATIO || now - before <= SPIKE_MIN_DELTA) continue;
    const name = names.get(id) || id;
    out.push({
      id: `spike:${id}:${s.month}`, level: 'info', icon: '📊', categoryId: id,
      action: { label: 'Ver movimientos', href: ROUTES.category(id) },
      title: `${name}: +${pct(now / before - 1)} vs. el mes pasado`,
      message: `Llevas ${money(now)} en ${name} frente a ${money(before)} ${when}.`,
      _delta: now - before,
    });
  }
  return out.sort((a, b) => b._delta - a._delta).map(({ _delta, ...a }) => a);
}

/** Deseos sin precio y deseos que ya se pueden comprar con lo ahorrado más el excedente del mes. */
function wishlistAlerts({ s, wishlist }) {
  const out = [];
  const action = { label: 'Ver deseos', href: ROUTES.wishlist };
  const noPrice = wishlist.filter((w) => !(Number(w.price) > 0));
  if (noPrice.length) {
    out.push({
      id: 'wish-noprice', level: 'info', icon: '🏷️', action,
      title: `Ponle precio a ${noPrice.length} ${noPrice.length === 1 ? 'deseo' : 'deseos'} para planear`,
      message: `Sin precio no puedo calcular cuándo podrás comprar: ${listNames(noPrice.map((w) => w.name), 5)}.`,
    });
  }
  // Excedente del mes: en el mes en curso se usa el proyectado al cierre, no el neto parcial.
  const available = Math.max(0, (s.income || 0) - (s.isCurrentMonth ? s.projectedExpense : s.expense) || 0);
  const ready = wishlist.filter((w) => Number(w.price) > 0
    && Math.max(0, w.price - (Number(w.savedAmount) || 0)) <= available)
    .sort((a, b) => (a.priority - b.priority) || (a.price - b.price));
  if (ready.length) {
    out.push({
      id: `wish-affordable:${s.month}`, level: 'success', icon: '🎁', action,
      title: ready.length === 1 ? `Ya puedes comprar: ${ready[0].name}` : `Ya puedes comprar ${ready.length} deseos`,
      message: `Con lo ahorrado${available > 0 ? ` y el excedente del mes (${money(available)})` : ''} te alcanza para `
        + `${listNames(ready.map((w) => `${w.name} (${moneyShort(w.price)})`))}.`,
    });
  }
  return out;
}

/** Planes de ahorro de deseos atrasados más de una cuota (solo con `today`). */
function wishPlanAlerts({ wishlist, today }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today || '')) return [];
  const out = [];
  for (const w of wishlist) {
    const p = wishPlan({ item: w, today });
    if (!p.active || p.done || p.onTrack !== false) continue;
    const saved = Number(w.savedAmount) || 0;
    out.push({
      id: `wish-plan-behind:${w.id}`, level: 'info', icon: '🐢',
      action: { label: 'Abonar', href: ROUTES.wishlist },
      title: `${w.name}: vas atrasado en tu plan de ahorro`,
      message: `Llevas ${money(saved)} y según tu plan de ${money(p.monthly)}/mes deberías llevar `
        + `${money(p.expectedSavedByNow)}. Abona ${money(p.expectedSavedByNow - saved)} para ponerte al día `
        + `y comprarlo en ${monthLabel(p.etaMonth)}.`,
    });
  }
  return out;
}

/** Cuándo vence una cuota, en palabras: "hoy", "mañana", "en 3 días", "hace 2 días". */
function dueWhen(days) {
  if (days === 0) return 'hoy';
  if (days === 1) return 'mañana';
  if (days > 1) return `en ${days} días`;
  return days === -1 ? 'ayer' : `hace ${-days} días`;
}

/**
 * Préstamos (solo activos): fecha límite vencida, cuota próxima o atrasada, y préstamos ya saldados
 * que conviene marcar como pagados. Los préstamos recibidos y hechos usan textos distintos.
 */
function loanAlerts({ loans }) {
  const out = [];
  const action = (label = 'Ver préstamos') => ({ label, href: ROUTES.loans });
  for (const l of loans) {
    const received = l.direction !== LOAN.GIVEN;
    const who = l.person || (received ? 'alguien' : 'Alguien');

    if (l.balance <= 0) {
      out.push({
        id: `loan-done:${l.id}`, level: 'success', icon: '🎉', action: action('Marcar como pagado'),
        title: received ? `Terminaste de pagarle a ${who}` : `${who} ya te pagó todo`,
        message: `${received ? 'Pagaste' : 'Recibiste'} ${money(l.paid)} en ${l.paymentsCount} `
          + `${l.paymentsCount === 1 ? 'pago' : 'pagos'}. Márcalo como pagado para archivarlo.`,
      });
      continue;
    }

    if (l.overdue) {
      out.push(received
        ? {
          id: `loan-overdue:${l.id}`, level: 'danger', icon: '⏰', action: action('Registrar pago'),
          title: `Préstamo de ${who} vencido`,
          message: `La fecha límite era el ${dateLabel(l.dueDate)} y aún le debes ${money(l.balance)}. `
            + 'Paga o acuerda una nueva fecha y actualízala en el préstamo.',
        }
        : {
          id: `loan-overdue:${l.id}`, level: 'info', icon: '🤝', action: action(),
          title: `${who} te debe ${moneyShort(l.balance)}`,
          message: `La fecha acordada era el ${dateLabel(l.dueDate)} y aún te debe ${money(l.balance)} `
            + `de ${money(l.totalToPay)}. Recuérdale o registra el abono cuando te pague.`,
        });
      continue;
    }

    const pending = l.installmentPendingThisMonth;
    if (!(pending > 0) || !l.nextDueDate || l.daysToDue > LOAN_DUE_INFO_DAYS) continue;
    const id = `loan-due:${l.id}:${monthKey(l.nextDueDate)}`;
    const when = dueWhen(l.daysToDue);
    const late = l.daysToDue < 0;
    if (received) {
      const left = l.balance - pending;
      out.push({
        id, level: l.daysToDue <= LOAN_DUE_WARN_DAYS ? 'warning' : 'info', icon: '🏦', action: action('Registrar pago'),
        title: late ? `Cuota atrasada a ${who}: ${moneyShort(pending)}` : `Cuota a ${who} ${when}: ${moneyShort(pending)}`,
        message: `${late ? `Venció ${when} (${dateLabel(l.nextDueDate)})` : `Vence el ${dateLabel(l.nextDueDate)}`}: `
          + `paga ${money(pending)}. ${left > 0 ? `Después te quedarán ${money(left)} por pagar.` : 'Con este pago terminas el préstamo.'}`,
      });
    } else if (l.daysToDue <= LOAN_DUE_WARN_DAYS) {
      out.push({
        id, level: 'info', icon: '🤝', action: action('Registrar abono'),
        title: `${who} debería pagarte ${moneyShort(pending)} ${when}`,
        message: `Cuota del ${dateLabel(l.nextDueDate)}. Aún te debe ${money(l.balance)} en total.`,
      });
    }
  }
  return out;
}
