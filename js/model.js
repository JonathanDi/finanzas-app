// Modelo de datos compartido. Ver ARCHITECTURE.md.

export const TX = Object.freeze({ EXPENSE: 'expense', INCOME: 'income', TRANSFER: 'transfer' });

// Cuentas de pesos. El dinero vive en una de tres bolsas fijas; cada movimiento dice de cuál sale o a cuál entra
// (`accountId`). Un movimiento viejo sin cuenta cuenta como Banco. Pasar plata de una a otra es un traslado
// (`type` 'transfer', de `accountId` a `toAccountId`): mueve saldo entre cuentas, no es gasto ni ingreso.
// El saldo inicial de cada cuenta es un ajuste sincronizado (`opening` de ACCOUNTS).
export const ACCOUNTS = Object.freeze([
  Object.freeze({ id: 'bank', name: 'Banco', icon: '🏦', opening: 'openingBalance' }),
  Object.freeze({ id: 'nequi', name: 'Nequi', icon: '📱', opening: 'openingNequi' }),
  Object.freeze({ id: 'cash', name: 'Efectivo', icon: '💵', opening: 'openingCash' }),
]);
export const DEFAULT_ACCOUNT = 'bank';
export const ACCOUNT_IDS = Object.freeze(ACCOUNTS.map((a) => a.id));
// OnTop (dólares) no es una cuenta de pesos: no está en ACCOUNTS, así ningún cálculo en COP la suma. Solo se ofrece como
// una opción más al elegir cuenta; lo que entra o sale de ella se guarda con el modelo de dólares (ver buildOntopRecord).
export const ONTOP = Object.freeze({ id: 'ontop', name: 'OnTop', icon: '🌐' });
export const WALLETS = Object.freeze([...ACCOUNTS, ONTOP]);
export const accountName = (id) => WALLETS.find((a) => a.id === id)?.name || 'Banco';
/** Cuenta efectiva de un registro: la que trae, o Banco si es anterior a las cuentas. */
export const accountOf = (rec) => (ACCOUNT_IDS.includes(rec?.accountId) ? rec.accountId : DEFAULT_ACCOUNT);
/** Cuenta para mostrar y filtrar: OnTop si el movimiento se pagó o se recibió en dólares; si no, su cuenta en pesos. */
export const walletOf = (tx) => (tx?.accountId === ONTOP.id || tx?.usdMoveId || (tx?.type === TX.INCOME && tx.usdCents > 0) ? ONTOP.id : accountOf(tx));
export const STORE_NAMES = Object.freeze(['transactions', 'categories', 'budgets', 'wishlist', 'loans', 'usd', 'planned', 'meta']);
export const SYNCED_STORES = Object.freeze(['transactions', 'categories', 'budgets', 'wishlist', 'loans', 'usd', 'planned']);

// Préstamos. Regla contable: recibir un préstamo NO es un ingreso y prestar NO es un gasto
// (es deuda / dinero por cobrar; contarlos distorsionaría la tasa de ahorro y el presupuesto).
// Solo los pagos son movimientos: pagar un préstamo recibido = gasto en 'pago-prestamo' con
// loanId; recibir un abono de un préstamo hecho = ingreso en 'cobro-prestamo' con loanId.
export const LOAN = Object.freeze({ RECEIVED: 'received', GIVEN: 'given' });
export const LOAN_CATEGORY = Object.freeze({ [LOAN.RECEIVED]: 'pago-prestamo', [LOAN.GIVEN]: 'cobro-prestamo' });

// Cuenta en dólares (OnTop). Regla contable: el ingreso se reconoce cuando el salario LLEGA a OnTop,
// valorado en pesos a la TRM de ese día (así el balance del mes refleja lo ganado, aunque los dólares
// sigan sin convertir). Ese ingreso es un movimiento normal en COP con `usdCents` = dólares recibidos.
// Convertir a pesos NO es ingreso (ya se contó): solo cambia de bolsillo y va en el store 'usd' como
// 'convert' con los pesos que llegaron (sirve para la tasa real). Los demás movimientos del store
// ('in' = saldo inicial u otra entrada que no es ingreso, 'out' = comisión, retiro) solo mueven el saldo.
// Montos en centavos de USD.
export const USD = Object.freeze({ IN: 'in', OUT: 'out', CONVERT: 'convert' });
export const USD_INCOME_CATEGORY = 'salario';
// Lo que sale de OnTop sí pega en el Balance: el fee de OnTop (en pesos) y los gastos pagados directo desde
// OnTop se materializan como gastos normales en COP con id `${moveId}:fee` / `${moveId}:expense`,
// `usdMoveId` = movimiento de origen. Así presupuesto, análisis y Balance los cuentan sin lógica aparte.
export const USD_FEE_CATEGORY = 'comisiones-ontop';
export const usdLinkedId = (moveId, role) => `${moveId}:${role}`;

/**
 * Registro de un movimiento en el que OnTop es una de las cuentas (hoja "Nuevo movimiento" y bandeja del correo):
 *   gasto pagado con OnTop    → store 'usd', 'out' con `expenseCategoryId` (saveMove crea el gasto en COP ligado)
 *   ingreso recibido en OnTop → store 'transactions', ingreso en COP con `usdCents`
 *   traslado OnTop → pesos    → store 'usd', 'convert' (`accountId` = cuenta donde llegaron los pesos)
 *   traslado pesos → OnTop    → store 'usd', 'in' con `cop` (`accountId` = cuenta de donde salieron)
 * @param {object} p {id?, type, accountId, toAccountId, cents, cop, feeCents?, feeCop?, categoryId?, description?, date, countMonth?}
 *   `countMonth` solo aplica al ingreso; el del gasto y el fee ligados lo pone saveMove (viven en 'transactions').
 * @returns {{store:'usd'|'transactions', rec:object, errors:string[]}}
 */
export function buildOntopRecord(p) {
  const base = { id: p.id, date: p.date, description: p.description };
  if (p.type === TX.INCOME) {
    const rec = createTransaction({ ...base, type: TX.INCOME, amount: p.cop, usdCents: p.cents, countMonth: p.countMonth, categoryId: p.categoryId || USD_INCOME_CATEGORY });
    const errors = rec.usdCents > 0 ? [] : ['Escribe cuántos dólares recibiste.'];
    if (!(rec.amount > 0)) errors.push('Escribe el valor en pesos.');
    return { store: 'transactions', rec, errors };
  }
  const fee = { feeCents: p.feeCents, feeCop: p.feeCop };
  let rec;
  if (p.type === TX.EXPENSE) rec = createUsdMove({ ...base, ...fee, kind: USD.OUT, cents: p.cents, cop: p.cop, expenseCategoryId: p.categoryId || 'otros' });
  else if (p.accountId === ONTOP.id) rec = createUsdMove({ ...base, ...fee, kind: USD.CONVERT, cents: p.cents, cop: p.cop, accountId: p.toAccountId });
  else rec = createUsdMove({ ...base, kind: USD.IN, cents: p.cents, cop: p.cop, accountId: p.accountId });
  const errors = validateUsdMove(rec);
  if (rec.kind === USD.IN && !(rec.cop > 0)) errors.push('Escribe los pesos que salieron.');
  return { store: 'usd', rec, errors };
}

/** Pesos del fee a la tasa aplicada: los pesos que llegaron salen de cambiar `cents − feeCents`. 0 si falta algún dato. */
export const feeCopFor = ({ cents, feeCents, cop }) => (feeCents > 0 && cents > feeCents && cop > 0 ? Math.round((feeCents * cop) / (cents - feeCents)) : 0);

/**
 * Traslados entre OnTop y las cuentas en pesos, con forma de movimiento, para mostrarlos en Movimientos. Son filas
 * derivadas: no se guardan ni entran a los cálculos (`usdMove` las distingue; el id es el del movimiento en dólares).
 */
export function usdTransferRows(moves = []) {
  return moves.filter((m) => m && !m.deleted && m.cop > 0 && !m.expenseCategoryId).map((m) => {
    const toCop = m.kind !== USD.IN;
    return {
      id: m.id, usdMove: true, type: TX.TRANSFER, amount: m.cop, cents: m.cents, date: m.date, categoryId: 'transferencia', description: m.description,
      accountId: toCop ? ONTOP.id : accountOf(m), toAccountId: toCop ? accountOf(m) : ONTOP.id, createdAt: m.createdAt, deleted: false,
    };
  });
}

// 4x1000 (GMF): un gasto aparte, ligado al movimiento del Banco que lo causó (id `gmf:<id>`).
export const GMF_CATEGORY = 'gmf';
export const gmfId = (txId) => `gmf:${txId}`;
export const gmfAmount = (amount) => Math.round((Number(amount) || 0) * 4 / 1000);
/** Solo lo que sale del Banco: gastos (no los pagados desde OnTop) y traslados. */
export const gmfApplies = (t) => !!t && (t.accountId || 'bank') === 'bank' && (t.type === 'expense' || t.type === 'transfer')
  && !t.usdMoveId && t.categoryId !== GMF_CATEGORY && gmfAmount(t.amount) > 0;

// Categorías por defecto. Las primeras 11 vienen de la pestaña "General" del Excel.
// keywords: palabras (normalizadas, sin tildes) que disparan la auto-categorización.
const c = (id, name, icon, color, opts = {}) => ({
  id, name, icon, color,
  type: opts.type || TX.EXPENSE,
  keywords: opts.keywords || [],
  shared: !!opts.shared,
  fixed: !!opts.fixed,
});

export const DEFAULT_CATEGORIES = [
  c('mercado', 'Mercado', '🛒', '#2f9e44', { shared: true, keywords: ['mercado', 'minimercado', 'mini mercado', 'super', 'supermercado', 'd1', 'ara', 'exito', 'carulla', 'olimpica', 'jumbo', 'fruver', 'tienda'] }),
  c('almuerzos', 'Almuerzos', '🍽️', '#e8590c', { shared: true, keywords: ['almuerzo', 'almuerzos', 'desayuno', 'corrientazo'] }),
  c('comida-gatos', 'Comida gatos', '🐟', '#f08c00', { shared: true, fixed: true, keywords: ['comida gatos', 'concentrado', 'whiskas', 'purina', 'gatos comida'] }),
  c('arena-gatos', 'Arena gatos', '🪣', '#ae8b5a', { shared: true, fixed: true, keywords: ['arena'] }),
  c('veterinaria', 'Veterinaria', '🐱', '#d6336c', { keywords: ['veterinaria', 'veterinario', 'vacuna', 'vet'] }),
  c('emergencias', 'Emergencias', '🚨', '#c92a2a', { keywords: ['emergencia', 'imprevisto', 'urgencia'] }),
  c('claro', 'Claro (celular)', '📱', '#e03131', { fixed: true, keywords: ['claro', 'factura claro', 'plan celular', 'recarga'] }),
  c('gym', 'Gimnasio', '🏋️', '#1971c2', { fixed: true, keywords: ['gym', 'gimnasio', 'smartfit', 'bodytech'] }),
  c('ingles', 'Inglés', '🗣️', '#5f3dc4', { fixed: true, keywords: ['ingles', 'english', 'clase ingles'] }),
  c('cuota-apto', 'Cuota apto', '🏠', '#364fc7', { shared: true, fixed: true, keywords: ['cuota apto', 'arriendo', 'cuota', 'hipoteca', 'administracion'] }),
  c('servicios-apto', 'Servicios apto', '💡', '#0c8599', { shared: true, fixed: true, keywords: ['servicios', 'luz', 'agua', 'gas', 'internet', 'enel', 'codensa', 'acueducto', 'vanti'] }),
  // Aportes a seguridad social (PILA). Ya existe en los datos sincronizados del usuario con esta misma forma:
  // ensureSeeded solo la crea donde falta y nunca sobrescribe una existente.
  c('planilla', 'Pago de planilla', '🧾', '#5c7cfa', { fixed: true, keywords: ['planilla', 'pila', 'seguridad social', 'aportes', 'salud y pension', 'pension'] }),
  // Categorías extra para gastos no planeados (detectados en la pestaña "Gastos").
  c('transporte', 'Transporte', '🚕', '#fab005', { keywords: ['taxi', 'uber', 'didi', 'cabify', 'transporte', 'bus', 'transmilenio', 'gasolina', 'peaje', 'parqueadero'] }),
  c('restaurantes', 'Restaurantes y café', '☕', '#a61e4d', { keywords: ['cafe', 'cena', 'restaurante', 'pizza', 'hamburguesa', 'helado', 'postre', 'brunch', 'domicilio', 'rappi'] }),
  c('salidas', 'Salidas y ocio', '🏞️', '#37b24d', { keywords: ['salida', 'cerro', 'paseo', 'rio', 'cine', 'concierto', 'fiesta', 'vaca', 'cerveza', 'bar', 'implementos'] }),
  c('ropa', 'Ropa y cuidado', '👕', '#9c36b5', { keywords: ['ropa', 'zapatos', 'tenis', 'camisa', 'pantalon', 'peluqueria', 'barberia', 'lavada', 'lavanderia'] }),
  c('tecnologia', 'Tecnología', '💻', '#495057', { keywords: ['ram', 'memoria', 'computador', 'pc', 'cable', 'audifonos', 'celular', 'teclado', 'mouse', 'ssd'] }),
  c('viajes', 'Viajes', '✈️', '#1098ad', { keywords: ['viaje', 'aeropuerto', 'vuelo', 'hotel', 'tiquete', 'airbnb', 'hostal'] }),
  c('salud', 'Salud', '🩺', '#f03e3e', { keywords: ['medico', 'drogueria', 'farmacia', 'medicamento', 'eps', 'odontologo', 'examen'] }),
  c('hogar', 'Hogar', '🧺', '#868e96', { keywords: ['hogar', 'aseo', 'limpieza', 'detergente', 'ferreteria'] }),
  c('otros', 'Otros', '📦', '#adb5bd', { keywords: [] }),
  c('comisiones-ontop', 'Comisiones OnTop', '💸', '#e67700', { keywords: ['fee ontop', 'comision ontop'] }),
  // Ingresos
  c('salario', 'Salario', '💼', '#2b8a3e', { type: TX.INCOME, keywords: ['salario', 'nomina', 'sueldo', 'quincena'] }),
  c('freelance', 'Proyectos extra', '🧑‍💻', '#087f5b', { type: TX.INCOME, keywords: ['freelance', 'proyecto', 'consultoria', 'honorarios'] }),
  c('reembolsos', 'Reembolsos', '↩️', '#5c940d', { type: TX.INCOME, keywords: ['reembolso', 'devolucion', 'me pagaron', 'transferencia de'] }),
  c('otros-ingresos', 'Otros ingresos', '💰', '#74b816', { type: TX.INCOME, keywords: ['ingreso', 'venta', 'regalo', 'intereses'] }),
  // Préstamos (al final para no cambiar el orden de las existentes). Ver regla contable arriba.
  // 'pago-prestamo' es fijo: las cuotas no se extrapolan linealmente (no hay alerta de ritmo).
  c('pago-prestamo', 'Pago de préstamos', '🏦', '#5c7cfa', { fixed: true, keywords: ['pago prestamo', 'cuota prestamo', 'abono prestamo', 'abono deuda', 'pago deuda'] }),
  c('cobro-prestamo', 'Cobro de préstamos', '🤝', '#20c997', { type: TX.INCOME, keywords: ['me pago', 'abono a mi favor', 'cobro prestamo'] }),
  c('gmf', '4x1000', '🏛️', '#868e96'),
].map((cat, i) => ({ ...cat, order: i }));

export const DEFAULT_SETTINGS = Object.freeze({
  currency: 'COP',
  locale: 'es-CO',
  savingsGoalPct: 20,          // meta de ahorro (% del ingreso)
  warnPct: 80,                 // alerta cuando una categoría consume ≥80% del presupuesto
  largeExpenseMultiplier: 3,   // gasto "grande" si supera N× la mediana de su categoría
  largeExpenseMin: 150000,     // y además supera este monto
  monthlyIncomeExpected: 0,    // ingreso mensual esperado (0 = desconocido)
  syncRepo: '',                // repositorio PRIVADO de GitHub 'usuario/repo' (ver docs/SYNC.md)
  syncToken: '',               // token fine-grained (Contents: Read and write) solo para ese repo
  syncPath: 'finanzas.json',   // archivo dentro del repo
  lastSyncAt: null,            // hora de la última sincronización exitosa
  lastPushAt: null,            // hora del último envío de cambios al repo
  theme: 'auto',               // 'auto' | 'light' | 'dark'
  openingBalance: 0,           // saldo inicial de la cuenta Banco (base de COP disponibles)
  openingNequi: 0,             // saldo inicial de Nequi
  openingCash: 0,              // saldo inicial en efectivo
  usdRate: 0,                  // tasa COP por USD escrita a mano (0 = usar la TRM)
  monthClosed: {},             // sobrante ya apartado en el Cierre de cada mes: {'YYYY-MM': pesos}
  usdSubs: [],                 // pagos periódicos en dólares (ver js/upcoming.js); se sincronizan
  templates: [],               // plantillas rápidas y recurrentes (ver js/recurring.js); se sincronizan
  mailAccountMap: {},          // cuentas propias a las que transfieres: últimos dígitos → cuenta ({'1234': 'nequi'}); un envío a ellas es un traslado
  mailInbox: null,             // buzón de pagos detectados en los correos de Bancolombia (lo trae el sync; solo este dispositivo)
});

// Ajustes propios de cada dispositivo: nunca viajan en la sincronización. Los secretos/estado del
// sync, el repositorio configurado y el tema (cada pantalla puede preferir uno distinto).
export const DEVICE_SETTINGS = Object.freeze(['syncRepo', 'syncToken', 'syncPath', 'lastSyncAt', 'lastPushAt', 'seeded', 'theme', 'mailInbox']);
// Preferencias del usuario que se sincronizan entre dispositivos (last-write-wins por clave).
export const SYNCED_SETTINGS = Object.freeze(Object.keys(DEFAULT_SETTINGS).filter((k) => !DEVICE_SETTINGS.includes(k)));
// Marca para ajustes guardados por versiones anteriores (sin updatedAt): pierden ante cualquier edición fechada.
export const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

export function nowISO() { return new Date().toISOString(); }

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** 'YYYY-MM-DD' local de hoy */
export function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 'YYYY-MM' a partir de 'YYYY-MM-DD' */
export function monthKey(dateStr) { return String(dateStr).slice(0, 7); }

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// Mes al que cuenta un movimiento. `date` es siempre el día real (saldos, dólares y cruces con el correo usan esa);
// `countMonth` ('YYYY-MM') dice a qué mes pertenece en presupuesto, flujo del mes y análisis cuando no es el de la fecha:
// el arriendo de enero pagado el 28 de diciembre, o el sueldo de enero que llegó el 23. null = el mes de la fecha.
// Un traslado no es gasto ni ingreso: no cuenta para ningún mes.
/** Normaliza `countMonth`: null si no hace falta guardarlo (traslado, inválido o igual al mes de la fecha). */
export const countMonthFor = ({ type, date, countMonth }) => (type !== TX.TRANSFER && MONTH_RE.test(countMonth || '') && countMonth !== monthKey(date) ? countMonth : null);
/** Mes ('YYYY-MM') en el que cuenta el movimiento. Todo cálculo mensual de presupuesto y flujo pasa por aquí. */
export const budgetMonthOf = (tx) => countMonthFor(tx) || monthKey(tx.date);

/**
 * Ajuste de saldo: `diff` = real − app (pesos; centavos de USD en OnTop). En pesos es un ingreso o gasto sin identificar;
 * en OnTop una entrada o salida sin pesos, que solo mueve el saldo. null si ya cuadra.
 */
export function buildAdjustment({ walletId, diff, date }) {
  if (!diff) return null;
  const description = 'Ajuste de saldo';
  if (walletId === ONTOP.id) return { move: createUsdMove({ kind: diff > 0 ? USD.IN : USD.OUT, cents: Math.abs(diff), date, description }) };
  return { tx: createTransaction({ type: diff > 0 ? TX.INCOME : TX.EXPENSE, amount: Math.abs(diff), date, accountId: walletId,
    categoryId: diff > 0 ? 'otros-ingresos' : 'otros', description }) };
}

export function budgetId(month, categoryId) { return `${month}:${categoryId}`; }

const toInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
};

export function createTransaction(p = {}) {
  const t = nowISO();
  const type = p.type === TX.INCOME || p.type === TX.TRANSFER ? p.type : TX.EXPENSE;
  const date = p.date || todayStr();
  const countMonth = countMonthFor({ type, date, countMonth: p.countMonth });
  return {
    id: p.id || newId(),
    type,
    amount: Math.abs(toInt(p.amount)),
    date,
    countMonth,   // mes al que cuenta si no es el de la fecha (ver budgetMonthOf)
    // Repetición que este pago cubre ('rec:<plantilla>:<mes>'): así no se genera ni se cuenta dos veces. Solo vale para su mes.
    recurringId: type !== TX.TRANSFER && /^rec:.+/.test(p.recurringId || '') && p.recurringId.endsWith(`:${countMonth || monthKey(date)}`) ? p.recurringId : null,
    accountId: ACCOUNT_IDS.includes(p.accountId) ? p.accountId : null,   // null = anterior a las cuentas (cuenta como Banco)
    toAccountId: p.type === TX.TRANSFER && ACCOUNT_IDS.includes(p.toAccountId) ? p.toAccountId : null,   // solo traslados
    categoryId: p.categoryId || 'otros',
    description: (p.description || '').trim(),
    tags: Array.isArray(p.tags) ? p.tags : [],
    loanId: p.loanId || null,   // préstamo al que abona (opcional; registros viejos no lo traen)
    usdMoveId: p.usdMoveId || null,          // gasto/fee generado por un movimiento en dólares (se edita desde Dólares)
    usdCents: Math.abs(toInt(p.usdCents)),   // > 0: ingreso recibido en dólares (centavos de USD); amount = su valor en COP
    createdAt: p.createdAt || t,
    updatedAt: p.updatedAt || t,
    deleted: !!p.deleted,
  };
}

export function createCategory(p = {}) {
  return {
    id: p.id || newId(),
    name: (p.name || 'Nueva categoría').trim(),
    type: p.type === TX.INCOME ? TX.INCOME : TX.EXPENSE,
    icon: p.icon || '🏷️',
    color: p.color || '#868e96',
    keywords: Array.isArray(p.keywords) ? p.keywords : [],
    shared: !!p.shared,
    fixed: !!p.fixed,
    order: Number.isFinite(p.order) ? p.order : 999,
    updatedAt: p.updatedAt || nowISO(),
    deleted: !!p.deleted,
  };
}

export function createBudget(p = {}) {
  return {
    id: budgetId(p.month, p.categoryId),
    month: p.month,
    categoryId: p.categoryId,
    amount: Math.abs(toInt(p.amount)),
    updatedAt: p.updatedAt || nowISO(),
    deleted: !!p.deleted,
  };
}

/** Gasto planeado para un solo mes: se suma al presupuesto de su categoría en ese mes y no se copia a otros. */
export function createPlanned(p = {}) {
  const t = nowISO();
  return {
    id: p.id || newId(),
    month: MONTH_RE.test(p.month || '') ? p.month : null,
    name: String(p.name || '').trim(),
    amount: Math.abs(toInt(p.amount)),
    categoryId: p.categoryId || 'otros',
    createdAt: p.createdAt || t,
    updatedAt: p.updatedAt || t,
    deleted: !!p.deleted,
  };
}

export function validatePlanned(p) {
  const errors = [];
  if (!p.name) errors.push('Escribe un nombre.');
  if (!(p.amount > 0)) errors.push('El monto debe ser mayor que 0.');
  if (!p.month) errors.push('Elige un mes.');
  return errors;
}

export function createWishItem(p = {}) {
  const t = nowISO();
  return {
    id: p.id || newId(),
    name: (p.name || '').trim(),
    price: Math.abs(toInt(p.price)),
    priority: [1, 2, 3].includes(Number(p.priority)) ? Number(p.priority) : 2,
    savedAmount: Math.abs(toInt(p.savedAmount)),
    targetDate: p.targetDate || null,
    status: ['pending', 'bought', 'discarded'].includes(p.status) ? p.status : 'pending',
    link: p.link || '',
    notes: p.notes || '',
    // Plan de ahorro mensual (opcional; deseos anteriores no lo traen = sin plan).
    planMonthly: Math.abs(toInt(p.planMonthly)),                     // COP por mes, 0 = sin plan
    planStartMonth: /^\d{4}-\d{2}$/.test(p.planStartMonth || '') ? p.planStartMonth : null,   // 'YYYY-MM'
    planBaseSaved: Math.abs(toInt(p.planBaseSaved)),                 // lo ahorrado al crear el plan
    createdAt: p.createdAt || t,
    updatedAt: p.updatedAt || t,
    deleted: !!p.deleted,
  };
}

export function createLoan(p = {}) {
  const t = nowISO();
  const principal = Math.abs(toInt(p.principal));
  const totalToPay = Math.abs(toInt(p.totalToPay));
  const day = Math.round(Number(p.paymentDay));
  return {
    id: p.id || newId(),
    direction: p.direction === LOAN.GIVEN ? LOAN.GIVEN : LOAN.RECEIVED,
    person: (p.person || '').trim(),             // quién me prestó / a quién le presté
    principal,                                    // monto que se movió
    accountId: ACCOUNT_IDS.includes(p.accountId) ? p.accountId : null,   // cuenta donde entró / de donde salió el dinero
    offBalance: !!p.offBalance,                   // esa plata ya estaba en el saldo: no mueve la cuenta
    totalToPay: totalToPay > 0 ? totalToPay : principal,   // incluye intereses
    date: p.date || todayStr(),                   // cuándo se movió el dinero
    dueDate: p.dueDate || null,                   // fecha límite final
    installmentAmount: Math.abs(toInt(p.installmentAmount)),   // 0 = sin cuota fija
    paymentDay: day >= 1 && day <= 31 ? day : null,            // día del mes de la cuota
    notes: (p.notes || '').trim(),
    status: p.status === 'paid' ? 'paid' : 'active',
    createdAt: p.createdAt || t,
    updatedAt: p.updatedAt || t,
    deleted: !!p.deleted,
  };
}

/** Movimiento de la cuenta en dólares que no es ingreso: entrada (saldo inicial), salida (comisión, retiro) o conversión a pesos. */
export function createUsdMove(p = {}) {
  const t = nowISO();
  return {
    id: p.id || newId(),
    kind: [USD.OUT, USD.CONVERT].includes(p.kind) ? p.kind : USD.IN,
    cents: Math.abs(toInt(p.cents)),             // centavos de USD (enteros: sin errores de punto flotante)
    cop: Math.abs(toInt(p.cop)),                 // 'convert' y 'out': pesos que llegaron (neto de fee); en 'out' con expenseCategoryId es además el gasto del Balance
    accountId: ACCOUNT_IDS.includes(p.accountId) ? p.accountId : null,   // cuenta en pesos a la que llegó `cop` (o de la que salió, en 'in'); null = Banco
    expenseCategoryId: p.expenseCategoryId || null,   // solo 'out': categoría del gasto pagado desde OnTop (null = no es gasto)
    feeCents: Math.abs(toInt(p.feeCents)),       // fee de OnTop en USD: OnTop lo descuenta DEL monto enviado (cents incluye el fee; el cambio se hace sobre cents − fee)
    feeCop: Math.abs(toInt(p.feeCop)),           // fee de OnTop en pesos (cuenta como gasto del mes)
    date: p.date || todayStr(),
    description: (p.description || '').trim(),
    createdAt: p.createdAt || t,
    updatedAt: p.updatedAt || t,
    deleted: !!p.deleted,
  };
}

/**
 * Texto de un monto en dólares → centavos. Acepta '2500', '2.500,50', '2,500.50', '2500.5', 'US$ 1.200'.
 * El último separador es decimal solo si lo siguen 1 o 2 dígitos; si lo siguen 3, es de miles.
 */
export function parseUsdCents(text) {
  const s = String(text ?? '').replace(/[^\d.,]/g, '');
  const i = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  const tail = i >= 0 ? s.length - i - 1 : 0;
  const decimal = i >= 0 && tail >= 1 && tail <= 2;
  const int = (decimal ? s.slice(0, i) : s).replace(/\D/g, '');
  const dec = decimal ? s.slice(i + 1).padEnd(2, '0') : '00';
  return Number(int || 0) * 100 + Number(dec);
}

export function validateUsdMove(m) {
  const errors = [];
  if (!m.cents || m.cents <= 0) errors.push('El monto en dólares debe ser mayor que 0.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.date || '')) errors.push('Fecha inválida.');
  if (![USD.IN, USD.OUT, USD.CONVERT].includes(m.kind)) errors.push('Tipo inválido.');
  if (m.kind === USD.CONVERT && !(m.cop > 0)) errors.push('Escribe los pesos que recibiste.');
  if (m.kind === USD.OUT && m.expenseCategoryId && !(m.cop > 0)) errors.push('Escribe el valor en pesos del gasto.');
  if (m.kind !== USD.IN && m.feeCents >= m.cents && m.feeCents > 0) errors.push('El fee no puede ser igual o mayor que el monto.');
  if (m.kind !== USD.IN && m.feeCents > 0 && !(m.feeCop > 0)) errors.push('Escribe el valor en pesos del fee.');
  return errors;
}

/** Devuelve lista de errores legibles (vacía si es válida). */
export function validateTransaction(tx) {
  const errors = [];
  if (!tx.amount || tx.amount <= 0) errors.push('El monto debe ser mayor que 0.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.date || '')) errors.push('Fecha inválida.');
  if (!tx.categoryId) errors.push('Selecciona una categoría.');
  if (![TX.EXPENSE, TX.INCOME, TX.TRANSFER].includes(tx.type)) errors.push('Tipo inválido.');
  if (tx.type === TX.TRANSFER && (!tx.toAccountId || tx.toAccountId === accountOf(tx))) errors.push('Elige dos cuentas distintas.');
  return errors;
}

export function validateWishItem(w) {
  const errors = [];
  if (!w.name) errors.push('Escribe un nombre.');
  if (w.price < 0) errors.push('Precio inválido.');
  return errors;
}

export function validateLoan(l) {
  const errors = [];
  const received = l.direction !== LOAN.GIVEN;
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  if (!l.person) errors.push(received ? 'Escribe quién te prestó.' : 'Escribe a quién le prestaste.');
  if (!l.principal || l.principal <= 0) errors.push(received ? 'El monto recibido debe ser mayor que 0.' : 'El monto prestado debe ser mayor que 0.');
  if (l.totalToPay < l.principal) errors.push('El total a pagar no puede ser menor que el monto del préstamo.');
  if (!isDate(l.date)) errors.push('Fecha del préstamo inválida.');
  if (l.dueDate && !isDate(l.dueDate)) errors.push('Fecha límite inválida.');
  else if (l.dueDate && isDate(l.date) && l.dueDate < l.date) errors.push('La fecha límite no puede ser anterior a la fecha del préstamo.');
  if (l.installmentAmount > l.totalToPay) errors.push('La cuota no puede ser mayor que el total a pagar.');
  if (l.paymentDay != null && !(l.paymentDay >= 1 && l.paymentDay <= 31)) errors.push('El día de pago debe estar entre 1 y 31.');
  if (![LOAN.RECEIVED, LOAN.GIVEN].includes(l.direction)) errors.push('Tipo de préstamo inválido.');
  return errors;
}
