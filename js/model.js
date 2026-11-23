// Modelo de datos compartido. Ver ARCHITECTURE.md.

export const TX = Object.freeze({ EXPENSE: 'expense', INCOME: 'income' });
export const STORE_NAMES = Object.freeze(['transactions', 'categories', 'budgets', 'wishlist', 'loans', 'meta']);
export const SYNCED_STORES = Object.freeze(['transactions', 'categories', 'budgets', 'wishlist', 'loans']);

// Préstamos. Regla contable: recibir un préstamo NO es un ingreso y prestar NO es un gasto
// (es deuda / dinero por cobrar; contarlos distorsionaría la tasa de ahorro y el presupuesto).
// Solo los pagos son movimientos: pagar un préstamo recibido = gasto en 'pago-prestamo' con
// loanId; recibir un abono de un préstamo hecho = ingreso en 'cobro-prestamo' con loanId.
export const LOAN = Object.freeze({ RECEIVED: 'received', GIVEN: 'given' });
export const LOAN_CATEGORY = Object.freeze({ [LOAN.RECEIVED]: 'pago-prestamo', [LOAN.GIVEN]: 'cobro-prestamo' });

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
  // Ingresos
  c('salario', 'Salario', '💼', '#2b8a3e', { type: TX.INCOME, keywords: ['salario', 'nomina', 'sueldo', 'quincena'] }),
  c('freelance', 'Proyectos extra', '🧑‍💻', '#087f5b', { type: TX.INCOME, keywords: ['freelance', 'proyecto', 'consultoria', 'honorarios'] }),
  c('reembolsos', 'Reembolsos', '↩️', '#5c940d', { type: TX.INCOME, keywords: ['reembolso', 'devolucion', 'me pagaron', 'transferencia de'] }),
  c('otros-ingresos', 'Otros ingresos', '💰', '#74b816', { type: TX.INCOME, keywords: ['ingreso', 'venta', 'regalo', 'intereses'] }),
  // Préstamos (al final para no cambiar el orden de las existentes). Ver regla contable arriba.
  // 'pago-prestamo' es fijo: las cuotas no se extrapolan linealmente (no hay alerta de ritmo).
  c('pago-prestamo', 'Pago de préstamos', '🏦', '#5c7cfa', { fixed: true, keywords: ['pago prestamo', 'cuota prestamo', 'abono prestamo', 'abono deuda', 'pago deuda'] }),
  c('cobro-prestamo', 'Cobro de préstamos', '🤝', '#20c997', { type: TX.INCOME, keywords: ['me pago', 'abono a mi favor', 'cobro prestamo'] }),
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
});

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

export function budgetId(month, categoryId) { return `${month}:${categoryId}`; }

const toInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
};

export function createTransaction(p = {}) {
  const t = nowISO();
  return {
    id: p.id || newId(),
    type: p.type === TX.INCOME ? TX.INCOME : TX.EXPENSE,
    amount: Math.abs(toInt(p.amount)),
    date: p.date || todayStr(),
    categoryId: p.categoryId || 'otros',
    description: (p.description || '').trim(),
    tags: Array.isArray(p.tags) ? p.tags : [],
    loanId: p.loanId || null,   // préstamo al que abona (opcional; registros viejos no lo traen)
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

/** Devuelve lista de errores legibles (vacía si es válida). */
export function validateTransaction(tx) {
  const errors = [];
  if (!tx.amount || tx.amount <= 0) errors.push('El monto debe ser mayor que 0.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.date || '')) errors.push('Fecha inválida.');
  if (!tx.categoryId) errors.push('Selecciona una categoría.');
  if (![TX.EXPENSE, TX.INCOME].includes(tx.type)) errors.push('Tipo inválido.');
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
