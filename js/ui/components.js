// Piezas de UI reutilizables: hojas (dialog), confirmación, toasts, inputs de dinero, descargas.

import { esc, money, number, usd, monthLabel, dateLabel, pct, MONTHS_SHORT } from '../format.js';
import { TX, accountName, walletOf, countMonthFor, budgetMonthOf } from '../model.js';

/* ---------- Dinero ---------- */

/**
 * Separa un monto es-CO en parte entera y decimales (null si no tiene). La coma seguida de 0-2 dígitos es
 * decimal; el punto es de miles, salvo un único punto tras 4+ dígitos ("312450.75"), que no puede serlo.
 */
function splitMoney(text) {
  const s = String(text ?? '').replace(/[^\d.,]/g, '');
  const m = /^(.*),(\d{0,2})$/.exec(s) || /^(\d{4,})\.(\d{1,2})$/.exec(s);
  return m ? { int: m[1].replace(/\D/g, ''), dec: m[2] } : { int: s.replace(/\D/g, ''), dec: null };
}

/** Texto con separadores → pesos enteros (los centavos se redondean, no se concatenan). */
export function parseMoney(text) {
  const { int, dec } = splitMoney(text);
  return Math.round(Number(`${int || 0}.${dec || 0}`));
}

/** Texto pegado desde el banco o un correo: el último punto o coma seguido de 1-2 dígitos es decimal. */
export function parsePastedMoney(text) {
  const s = String(text ?? '').replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  const m = /^(.*)[.,](\d{1,2})$/.exec(s);
  const int = (m ? m[1] : s).replace(/\D/g, '');
  return Math.round(Number(`${int || 0}.${m ? m[2] : 0}`));
}

/** Formatea en vivo un <input> de dinero conservando la posición del cursor. */
export function bindMoneyInput(input) {
  // Los centavos se ven mientras se escribe y se redondean al salir del campo.
  input.addEventListener('blur', () => {
    if (splitMoney(input.value).dec === null) return;
    const n = parseMoney(input.value);
    input.value = n ? number(n) : '';
  });
  input.addEventListener('input', (e) => {
    let before = input.value;
    const caret = input.selectionStart ?? before.length;
    if (/^insertFrom(Paste|Drop)/.test(e.inputType || '')) {
      const pasted = parsePastedMoney(before);
      input.value = pasted ? number(pasted) : '';
      return;
    }
    if (e.data === '.') before = `${before.slice(0, caret - 1)},${before.slice(caret)}`;   // punto tecleado = decimal
    const digitsLeft = before.slice(0, caret).replace(/\D/g, '').length;
    const { int, dec } = splitMoney(before);
    const n = Number(int || 0);
    if (dec !== null) {
      input.value = `${number(n)},${dec}`;
      return;
    }
    input.value = n ? number(n) : '';
    let pos = 0;
    for (let seen = 0; pos < input.value.length && seen < digitsLeft; pos++) {
      if (/\d/.test(input.value[pos])) seen++;
    }
    try { input.setSelectionRange(pos, pos); } catch { /* input no enfocado */ }
  });
}

/* ---------- Guardado automático de campos editables ---------- */

// iOS no dispara 'change'/'blur' si la app se minimiza con un campo enfocado: lo escrito se perdía.
// Por eso los campos que se guardan solos lo hacen mientras se escribe (con espera corta) y todo lo
// pendiente se guarda al ocultarse la página (visibilitychange → hidden, pagehide).
const pendingSaves = new Map();   // input → función que guarda ya
let flushBound = false;

/** Guarda de inmediato todos los campos con cambios sin guardar. */
export function flushPendingSaves() {
  for (const run of [...pendingSaves.values()]) run();
}

function bindFlushOnHide() {
  if (flushBound) return;
  flushBound = true;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPendingSaves(); });
  window.addEventListener('pagehide', flushPendingSaves);
}

/**
 * Guarda un campo sin depender de 'change': `save(input)` se llama `delay` ms después de la última
 * tecla, al salir del campo y al ocultarse la página. Solo guarda si el texto cambió desde el último
 * guardado. Mientras se escribe, un campo vacío no se guarda (se está borrando para reescribir);
 * al salir o al ocultarse sí. `save` puede ser async; los errores se muestran en un toast.
 */
export function autoSave(input, save, { delay = 400 } = {}) {
  bindFlushOnHide();
  let timer = null;
  let last = input.value;
  const run = (typing = false) => {
    clearTimeout(timer);
    timer = null;
    if (typing && input.value.trim() === '') return;   // sigue pendiente: se guarda al salir/ocultar
    pendingSaves.delete(input);
    if (input.value === last) return;
    last = input.value;
    const fail = (err) => {
      console.error('[autoSave] no se pudo guardar', err);
      toast('No se pudo guardar el cambio. Intenta de nuevo.');
    };
    try { Promise.resolve(save(input)).catch(fail); } catch (err) { fail(err); }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    pendingSaves.set(input, () => run(false));
    timer = setTimeout(() => run(true), delay);
  });
  input.addEventListener('change', () => run(false));
  input.addEventListener('blur', () => run(false));
}

export function moneyInputHtml({ name, value = 0, label, attrs = '' }) {
  return `<input class="input money-input" name="${esc(name)}" type="text" inputmode="numeric" autocomplete="off"
    ${label ? `aria-label="${esc(label)}"` : ''} value="${value ? number(value) : ''}" placeholder="0" ${attrs}>`;
}

/* ---------- Hojas modales ---------- */

const sheetEl = () => document.getElementById('sheet');

/**
 * Con el teclado abierto (iOS) la hoja se ajusta al área visible: se levanta sobre el teclado y su
 * alto máximo es el del viewport visual, así la barra de acciones (fija abajo) siempre queda a la vista.
 */
function fitToKeyboard(dlg) {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const fit = () => {
    const hidden = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
    dlg.style.setProperty('--kb', `${Math.round(hidden)}px`);
    dlg.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    dlg.style.setProperty('--sheet-sb', hidden > 0 ? '0px' : 'env(safe-area-inset-bottom)');
  };
  fit();
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  return () => {
    vv.removeEventListener('resize', fit);
    vv.removeEventListener('scroll', fit);
    dlg.style.removeProperty('--kb');
    dlg.style.removeProperty('--vvh');
    dlg.style.removeProperty('--sheet-sb');
  };
}

/** Abre la hoja con el HTML dado; devuelve el contenedor interno. onClose se llama al cerrar. */
export function openSheet(html, { onClose } = {}) {
  const dlg = sheetEl();
  dlg.innerHTML = `<div class="sheet-grip" aria-hidden="true"></div><div class="sheet-inner">${html}</div>`;
  dlg._unfit?.();
  dlg._unfit = fitToKeyboard(dlg);
  // El evento close es asíncrono: si ya se reabrió con otro contenido, no hay nada que limpiar.
  dlg.onclose = () => {
    if (dlg.open) return;
    dlg._unfit?.();
    dlg._unfit = null;
    dlg.innerHTML = '';
    onClose?.();
  };
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };   // clic en el fondo
  const inner = dlg.querySelector('.sheet-inner');
  inner.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) dlg.close(); });
  if (!dlg.open) dlg.showModal();
  return inner;
}

export function closeSheet() {
  const dlg = sheetEl();
  if (dlg.open) dlg.close();
}

export const sheetHeader = (title) => `
  <div class="sheet-head">
    <h2 id="sheet-title">${esc(title)}</h2>
    <button type="button" class="icon-btn sheet-close" data-close aria-label="Cerrar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
  </div>`;

/** Confirmación accesible. Resuelve true/false. */
export function confirmDialog({ title, message = '', ok = 'Aceptar', cancel = 'Cancelar', danger = false }) {
  const dlg = document.getElementById('confirm');
  dlg.innerHTML = `<div class="sheet-inner">
      <h2 id="confirm-title">${esc(title)}</h2>
      ${message ? `<p class="muted">${esc(message)}</p>` : ''}
      <div class="btn-row end confirm-actions">
        <button type="button" class="btn ghost" value="no">${esc(cancel)}</button>
        <button type="button" class="btn ${danger ? 'danger' : 'primary'}" value="yes">${esc(ok)}</button>
      </div></div>`;
  return new Promise((resolve) => {
    let result = false;
    dlg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { result = b.value === 'yes'; dlg.close(); }));
    dlg.onclose = () => resolve(result);
    dlg.showModal();
    // En acciones destructivas el foco inicial va a Cancelar: un Enter accidental no borra nada.
    dlg.querySelector(danger ? 'button[value="no"]' : 'button[value="yes"]').focus();
  });
}

/* ---------- Toasts ---------- */

export function toast(message, { actionLabel, onAction, duration = actionLabel ? 9000 : 5000 } = {}) {
  // Con una hoja modal abierta, el resto de la página queda inerte: el toast va dentro de ella.
  const dlg = [...document.querySelectorAll('dialog[open]')].pop();
  let host = document.getElementById('toasts');
  if (dlg) {
    host = dlg.querySelector(':scope > .toasts');
    if (!host) {
      host = Object.assign(document.createElement('div'), { className: 'toasts' });
      host.setAttribute('role', 'status');
      dlg.appendChild(host);
    }
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${esc(message)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}`;
  const dismiss = () => el.remove();
  if (actionLabel) el.querySelector('button').addEventListener('click', () => { dismiss(); onAction?.(); });
  host.appendChild(el);
  if (!Number.isFinite(duration)) return;
  // Mientras el dedo, el puntero o el foco están sobre el aviso, no se cierra (da tiempo a Deshacer).
  let timer = setTimeout(dismiss, duration);
  const pause = () => clearTimeout(timer);
  const resume = () => { clearTimeout(timer); timer = setTimeout(dismiss, 3000); };
  el.addEventListener('pointerenter', pause);
  el.addEventListener('pointerleave', resume);
  el.addEventListener('focusin', pause);
  el.addEventListener('focusout', resume);
}

/* ---------- Fragmentos ---------- */

export function monthNav(month, maxMonth) {
  return `<div class="month-nav" role="group" aria-label="Mes">
    <button type="button" data-month-step="-1" aria-label="Mes anterior"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button>
    <span class="label" aria-live="polite" data-short="${esc(`${MONTHS_SHORT[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`)}">${esc(monthLabel(month))}</span>
    <button type="button" data-month-step="1" aria-label="Mes siguiente" ${month >= maxMonth ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
  </div>`;
}

/** Encabezado de vista: título grande y, a la derecha, el selector de mes o una acción. */
export function viewHead(title, side = '') {
  return `<header class="view-head"><h1>${esc(title)}</h1>${side}</header>`;
}

/** Pestañas internas de una sección (enlaces: la pestaña activa queda en la URL, `?t=`). */
export function subTabs(label, base, tabs, activeId) {
  return `<nav class="subtabs" aria-label="${esc(label)}">${tabs.map((t) =>
    `<a href="${base}?t=${t.id}" data-tab="${t.id}" ${t.id === activeId ? 'aria-current="page"' : ''}>${esc(t.label)}</a>`).join('')}</nav>`;
}

/** Ícono de flecha para filas navegables. */
export const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

export function emptyState(icon, text, extra = '') {
  return `<div class="empty"><span class="big" aria-hidden="true">${icon}</span><p>${esc(text)}</p>${extra}</div>`;
}


/** Barra de progreso; ratio puede superar 1 (se recorta visualmente). */
export function meter(ratio, cls = 'ok', label = '') {
  const w = Math.max(0, Math.min(1, ratio || 0)) * 100;
  return `<div class="meter ${cls}" role="img" aria-label="${esc(label || pct(ratio))}"><span style="width:${w.toFixed(1)}%"></span></div>`;
}

export function statusTag(status, pctRatio) {
  if (status === 'over') return `<span class="status-tag over">▲ ${esc(pct(pctRatio))}</span>`;
  if (status === 'warn') return `<span class="status-tag warn">● ${esc(pct(pctRatio))}</span>`;
  if (status === 'unbudgeted') return '<span class="status-tag">sin presupuesto</span>';
  return '';
}

export function catIcon(cat) {
  const color = cat?.color || '#adb5bd';
  return `<span class="cat-icon" style="background:color-mix(in srgb, ${esc(color)} 18%, transparent)" aria-hidden="true">${esc(cat?.icon || '🏷️')}</span>`;
}

/** Fila de movimiento (botón para editar). loanBadge: marca los pagos/abonos de préstamos. */
export function txItem(tx, cat, { showDate = false, loanBadge = true, selected = null } = {}) {
  const transfer = tx.type === TX.TRANSFER;
  const sign = transfer ? '⇄ ' : tx.type === TX.INCOME ? '+' : '−';
  const where = transfer ? `${accountName(walletOf(tx))} → ${accountName(tx.toAccountId)}` : accountName(walletOf(tx));
  const dollars = tx.usdMove ? tx.cents : tx.usdCents;
  const counts = countMonthFor(tx);
  const meta = [counts ? `Cuenta para ${MONTHS_SHORT[Number(counts.slice(5, 7)) - 1]}` : '', tx.usdMove ? '' : transfer ? 'Traslado' : (cat?.name || 'Sin categoría'), where, dollars > 0 ? usd(dollars) : '', showDate ? dateLabel(tx.date) : ''].filter(Boolean).join(' · ');
  return `<li><button type="button" class="tx-item" data-edit-tx="${esc(tx.id)}"${selected === null ? '' : ` aria-pressed="${selected}"`}>
    ${transfer ? catIcon({ icon: '⇄', color: '#868e96' }) : catIcon(cat)}
    <span class="tx-desc">${esc(tx.description || cat?.name || 'Movimiento')}${loanBadge && tx.loanId ? '<span class="status-tag loan">préstamo</span>' : ''}</span>
    <span class="tx-amt ${tx.type === TX.INCOME ? 'income' : transfer ? 'transfer' : ''}">${sign}${esc(money(tx.amount))}</span>
    <span class="tx-meta">${esc(meta)}</span>
  </button></li>`;
}

/* ---------- Archivos ---------- */

export function download(filename, content, mime = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV separado por ';' (Excel en español) con BOM para que abra bien las tildes. */
export function transactionsCsv(transactions, catMap) {
  const head = ['fecha', 'tipo', 'categoria', 'descripcion', 'monto', 'cuenta', 'cuenta_destino', 'prestamo_id', 'usd_recibidos', 'cuenta_para'];
  const rows = [...transactions]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) => [t.date, t.type === TX.INCOME ? 'ingreso' : t.type === TX.TRANSFER ? 'traslado' : 'gasto', catMap.get(t.categoryId)?.name || t.categoryId, t.description, t.amount, accountName(walletOf(t)), t.type === TX.TRANSFER ? accountName(t.toAccountId) : '', t.loanId || '', t.usdCents > 0 ? (t.usdCents / 100).toFixed(2).replace('.', ',') : '', t.type === TX.TRANSFER ? '' : budgetMonthOf(t)]);
  return '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
}

/* ---------- Preferencias locales (pueden fallar en modo privado) ---------- */

export function readLocal(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}

export function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ }
}
