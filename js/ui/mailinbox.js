// Bandeja de movimientos detectados en los correos de Bancolombia y OnTop: lo primero que se ve al entrar si hay pendientes.
// Cada uno llega con la fecha y el monto del correo; aquí se le pone la descripción, se dice qué fue y se registra, o se
// descarta. Nada se registra solo. Ver docs/EMAIL.md.

import * as store from '../store.js';
import { inboxToTransactions, sameArrival, sameSend } from '../bancolombia.js';
import { TX, USD, ACCOUNTS, ONTOP, accountName, createTransaction, buildOntopRecord, feeCopFor, parseUsdCents, gmfAmount, gmfApplies } from '../model.js';
import { esc, money, usd, usdPlain, fxRate, dateLabel } from '../format.js';
import { effectiveRate } from '../trm.js';
import { saveMove, removeMove } from './usd.js';
import { monthFieldsHtml, bindMonthFields } from './monthfield.js';
import { openSheet, closeSheet, sheetHeader, toast, confirmDialog, parseMoney, bindMoneyInput, moneyInputHtml, readLocal, writeLocal } from './components.js';

export const GMF_KEY = 'finanzas.gmf';   // última elección de "Registrar 4x1000"
const ORIGIN_KEY = 'finanzas.mailFromOntop';   // orígenes de plata recibida que la última vez marcaste como "viene de OnTop"

const originTag = (tx) => (tx.tags || []).find((t) => t.startsWith('origen:'));
const isReceived = (tx) => tx.type === TX.INCOME;

/**
 * Pendientes de confirmar (borradores sin guardar), del más antiguo al más reciente. Un envío de OnTop que ya habías
 * registrado y fue devuelto llega como `{returned:true, move}`; un traslado registrado con otros pesos que los que llegaron, como
 * `{adjust:true, move, cop}`.
 */
export async function pendingMail(data) {
  const inbox = data.settings?.mailInbox;
  if (!inbox || !Array.isArray(inbox.items) || !inbox.items.length) return [];
  // Los ya confirmados o descartados (incluso borrados) no vuelven: se compara contra todos los ids, también los de dólares.
  const [txs, moves] = await Promise.all(['transactions', 'usd'].map((s) => store.getAll(s, { includeDeleted: true })));
  const r = inboxToTransactions(inbox, {
    existingIds: new Set([...txs, ...moves].map((t) => t.id)),
    categories: data.categories,
    transactions: data.transactions,
    usd: data.usd,
    accountMap: data.settings?.mailAccountMap || {},
  });
  const move = (id) => data.usd.find((m) => m.id === id);
  return [
    ...r.returned.map((id) => ({ id, returned: true, move: move(id) })),
    ...r.adjust.filter((a) => !r.returned.includes(a.moveId)).map((a) => ({ ...a, adjust: true, move: move(a.moveId) })),
    ...r.txs,
  ];
}

/** Categorías del tipo, las más usadas primero (igual que en "Nuevo movimiento"). */
function sortedCategories(data, type) {
  const uses = new Map();
  for (const t of data.transactions) uses.set(t.categoryId, (uses.get(t.categoryId) || 0) + 1);
  return data.categories
    .filter((c) => c.type === type)
    .sort((a, b) => (uses.get(b.id) || 0) - (uses.get(a.id) || 0) || (a.order ?? 999) - (b.order ?? 999));
}

/** Opciones de "¿Qué fue?": un envío de OnTop es traslado o gasto; plata recibida es ingreso o la llegada de un traslado. */
function whatOptions(tx) {
  if (tx.source === 'ontop') {
    return [...(tx.type ? [] : [['', 'Elige…']]), ...ACCOUNTS.map((a) => [a.id, `Traslado a mi cuenta ${a.name}`]), ['expense', 'Gasto pagado con OnTop']];
  }
  return [['income', 'Ingreso'], ['ontop', 'Traslado desde OnTop']];
}
function initialWhat(tx) {
  if (tx.source === 'ontop') return tx.type === TX.TRANSFER ? tx.toAccountId : tx.type ? 'expense' : '';   // '' = hay que elegir
  return readLocal(ORIGIN_KEY, []).includes(originTag(tx)) ? 'ontop' : 'income';
}

function returnedCard({ id, move }) {
  return `<li class="mail-item" data-id="${esc(id)}">
    <div class="mail-top"><span class="mail-date">${esc(dateLabel(move.date))} · OnTop</span><strong class="mail-amt">${esc(usd(move.cents))}</strong></div>
    <p>OnTop no pudo completar «${esc(move.description || 'este envío')}» y te devolvió los dólares. Quítalo para que tus saldos cuadren.</p>
    <div class="btn-row end"><button type="button" class="btn primary small" data-undo-send>Quitar movimiento</button></div>
  </li>`;
}

/** El traslado ya está registrado, pero Bancolombia dice que llegaron otros pesos. */
function adjustCard({ id, move, cop, date, description }) {
  return `<li class="mail-item" data-id="${esc(id)}">
    <div class="mail-top"><span class="mail-date">${esc(dateLabel(date))} · Recibido en Bancolombia</span><strong class="mail-amt">${esc(money(cop))}</strong></div>
    <p>«${esc(description)}» parece ser la llegada de tu traslado «${esc(move.description || 'desde OnTop')}» del ${esc(dateLabel(move.date))}, que registraste por ${esc(money(move.cop))}.</p>
    <p class="hint">Al ajustarlo, el saldo del Banco queda con lo que realmente llegó. No suma como ingreso.</p>
    <div class="btn-row end"><button type="button" class="btn ghost small" data-keep>Dejar como está</button>
      <button type="button" class="btn primary small" data-adjust>Ajustar a ${esc(money(cop))}</button></div>
  </li>`;
}

const isNotice = (t) => Boolean(t?.returned || t?.adjust);   // avisos sobre algo ya registrado: "Registrar todos" no los toca

function card(tx, data) {
  if (tx.returned) return returnedCard(tx);
  if (tx.adjust) return adjustCard(tx);
  const isTransfer = tx.type === TX.TRANSFER && tx.source !== 'ontop';
  const fromOntop = tx.source === 'ontop';
  const asks = fromOntop || isReceived(tx);   // se puede cambiar qué fue
  const what = asks ? initialWhat(tx) : '';
  const cats = sortedCategories(data, isReceived(tx) ? TX.INCOME : TX.EXPENSE);
  const catOptions = cats.map((c) => `<option value="${esc(c.id)}"${c.id === tx.categoryId ? ' selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  return `<li class="mail-item" data-id="${esc(tx.id)}">
    <div class="mail-top">
      <span class="mail-date">${esc(dateLabel(tx.date))} · ${fromOntop ? 'OnTop' : isReceived(tx) ? 'Recibido en Bancolombia' : 'Bancolombia'}</span>
      <strong class="mail-amt">${isReceived(tx) ? '+' : ''}${esc(fromOntop ? usd(tx.usdCents) : money(tx.amount))}</strong>
    </div>
    ${isTransfer ? `<p class="hint">Traslado entre tus cuentas: ${esc(accountName(tx.accountId))} → ${esc(accountName(tx.toAccountId))}</p>` : ''}
    ${asks ? `<label class="field"><span>¿Qué fue?</span><select class="input" data-what>${whatOptions(tx).map(([v, label]) => `<option value="${v}"${v === what ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label>` : ''}
    ${fromOntop ? `<label class="field"><span data-cop-label>Pesos que llegan</span>${moneyInputHtml({ name: 'cop', value: tx.amount })}<small class="hint" data-cop-hint></small></label>` : ''}
    ${isReceived(tx) ? `<label class="field" data-usd-field><span>Dólares que salieron de OnTop (US$, con comisión)</span>
      <input class="input money-input" name="usd" type="text" inputmode="decimal" autocomplete="off" placeholder="0,00">
      <small class="hint">No suma como ingreso: el salario ya se contó cuando llegó a OnTop.</small></label>` : ''}
    <label class="field">
      <span>Descripción</span>
      <input class="input" type="text" data-desc autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done" value="${esc(tx.description)}">
    </label>
    ${isTransfer ? '' : `<label class="field" data-cat-field><span>Categoría</span><select class="input" data-cat>${catOptions}</select></label>`}
    ${isTransfer ? '' : monthFieldsHtml()}
    ${!fromOntop && gmfApplies(tx) ? `<label class="check"><input type="checkbox" data-gmf${readLocal(GMF_KEY) === '1' ? ' checked' : ''}> Registrar 4x1000 (${esc(money(gmfAmount(tx.amount)))})</label>` : ''}
    <p class="errors" role="alert"></p>
    <div class="btn-row end">
      <button type="button" class="btn ghost danger small" data-skip>Descartar</button>
      <button type="button" class="btn primary small" data-ok>Registrar</button>
    </div>
  </li>`;
}

/**
 * Abre la bandeja. `drafts` = pendientes (de pendingMail). Al registrar se guarda el movimiento con el id del correo.
 * @param {{data:object, drafts:object[]}} opts
 */
export function openMailInbox({ data, drafts }) {
  const left = new Map(drafts.map((t) => [t.id, t]));
  const rate = effectiveRate(data.settings)?.value || null;

  const root = openSheet(`
    ${sheetHeader('Movimientos detectados en tu correo')}
    <p class="hint">La fecha y el monto son los del correo. Revisa qué fue cada uno, ponle la descripción que quieras y regístralo.</p>
    <ul class="mail-list">${drafts.map((t) => card(t, data)).join('')}</ul>
    <div class="btn-row end sheet-actions">
      <button type="button" class="btn" data-close>Después</button>
      ${drafts.some((t) => !isNotice(t)) ? '<button type="button" class="btn primary grow" data-all>Registrar todos</button>' : ''}
    </div>`);

  const monthFields = new Map();   // id → campos "Cuenta para" de la tarjeta
  // Lo que se registra en esta hoja también cuenta para proponer el mes de las demás tarjetas.
  const known = { ...data, transactions: [...data.transactions] };
  const bindMonth = (li) => {
    const tx = left.get(li.dataset.id);
    if (!li.querySelector('[data-month-fields]')) return;
    const what = () => li.querySelector('[data-what]')?.value;
    const isMove = () => what() !== undefined && what() !== 'expense' && what() !== 'income';   // traslado: solo cuenta la comisión, si la hay
    const m = bindMonthFields(li, {
      data: known, auto: true,
      current: () => ({
        type: isReceived(tx) && !isMove() ? TX.INCOME : TX.EXPENSE, date: tx.date, categoryId: isMove() ? null : li.querySelector('[data-cat]').value,
        description: li.querySelector('[data-desc]').value, amount: tx.source === 'ontop' ? parseMoney(li.querySelector('[name="cop"]').value) : tx.amount,
        visible: !isMove() || (what() !== '' && tx.source === 'ontop' && tx.feeCents > 0), label: isMove() ? 'La comisión cuenta para' : 'Cuenta para',
      }),
    });
    monthFields.set(tx.id, m);
    li.querySelector('[data-cat]').addEventListener('change', m.paint);
    li.querySelector('[data-desc]').addEventListener('change', m.paint);
    m.paint();
  };
  const countsOf = (id) => monthFields.get(id)?.values() || { countMonth: null, recurringId: null };

  /** Muestra solo los campos que pide lo elegido en "¿Qué fue?". */
  const paintCard = (li) => {
    const tx = left.get(li.dataset.id);
    const what = li.querySelector('[data-what]')?.value;
    if (what === undefined) return;
    monthFields.get(tx.id).paint();
    li.querySelector('[data-cat-field]').hidden = what !== 'expense' && what !== 'income';
    const usdField = li.querySelector('[data-usd-field]');
    if (usdField) usdField.hidden = what !== 'ontop';
    const hint = li.querySelector('[data-cop-hint]');
    if (!hint) return;
    // La descripción propuesta sigue a lo elegido hasta que la escribes tú.
    const desc = li.querySelector('[data-desc]');
    if (what && desc.value === (desc.dataset.auto ?? tx.description)) {
      desc.value = what !== 'expense' ? `${ONTOP.name} → ${accountName(what)}` : tx.type !== TX.TRANSFER ? tx.description : 'Envío desde OnTop';
      desc.dataset.auto = desc.value;
    }
    const net = (tx.usdCents - tx.feeCents) / 100;
    const cop = parseMoney(li.querySelector('[name="cop"]').value);
    li.querySelector('[data-cop-label]').textContent = what === 'expense' ? 'Valor en pesos (cuenta en el presupuesto)' : !what ? 'Valor en pesos' : `Pesos que llegan a ${accountName(what)}`;
    hint.textContent = [
      tx.announced && cop === tx.amount ? `Es lo que llegó según Bancolombia; OnTop anunció ${money(tx.announced)}.` : '',
      tx.feeCents ? `Comisión de OnTop: ${usd(tx.feeCents)}, incluida en lo enviado.` : '',
      cop ? `Tasa: ${fxRate(cop / net)}.` : `El correo no trae los pesos: escríbelos.${rate ? ` A la tasa de hoy serían ${money(net * rate)}.` : ''}`,
    ].filter(Boolean).join(' ');
  };
  root.querySelectorAll('.mail-item').forEach((li) => {
    const cop = li.querySelector('[name="cop"]');
    if (cop) { bindMoneyInput(cop); cop.addEventListener('input', () => paintCard(li)); }
    const usdEl = li.querySelector('[name="usd"]');
    usdEl?.addEventListener('blur', () => { usdEl.value = usdPlain(parseUsdCents(usdEl.value)); });
    li.addEventListener('input', () => { const e = li.querySelector('.errors'); if (e) e.textContent = ''; });
    li.querySelector('[data-what]')?.addEventListener('change', () => paintCard(li));
    bindMonth(li);
    paintCard(li);
  });

  const finish = () => {
    if (left.size) return;
    closeSheet();
    toast('Listo, no queda nada por revisar');
  };
  const drop = (li) => { left.delete(li.dataset.id); li.remove(); };

  /** Movimiento en dólares de la tarjeta, si lo que fue pasa por OnTop; si no, null. */
  const ontopRecord = (li, tx) => {
    const what = li.querySelector('[data-what]')?.value;
    if (tx.source !== 'ontop' && what !== 'ontop') return null;
    const cents = tx.source === 'ontop' ? tx.usdCents : parseUsdCents(li.querySelector('[name="usd"]').value);
    const cop = tx.source === 'ontop' ? parseMoney(li.querySelector('[name="cop"]').value) : tx.amount;
    const feeCents = tx.feeCents || 0;
    const expense = what === 'expense';
    return buildOntopRecord({
      id: tx.id, type: expense ? TX.EXPENSE : TX.TRANSFER, accountId: ONTOP.id, toAccountId: tx.source === 'ontop' ? what : 'bank',
      cents, cop, feeCents, feeCop: feeCopFor({ cents, feeCents, cop }), date: tx.date,
      categoryId: expense ? li.querySelector('[data-cat]').value : null,
      description: li.querySelector('[data-desc]').value.trim() || tx.description,
    });
  };

  /** El correo de OnTop y el de Bancolombia por el mismo envío: al registrar uno, el otro sale de la lista. */
  const dropTwin = (move, source) => {
    for (const [id, t] of left) {
      // Solo entre fuentes distintas: dos envíos de OnTop iguales son dos envíos.
      const twin = isNotice(t) ? false
        : t.source === 'ontop' ? source !== 'ontop' && sameSend({ usdCents: t.usdCents, cop: t.amount, date: t.date }, move)
          : source === 'ontop' && isReceived(t) && move.kind === USD.CONVERT && move.accountId === 'bank' && sameArrival(t, move);
      if (twin) { drop(root.querySelector(`.mail-item[data-id="${CSS.escape(id)}"]`)); return; }
    }
  };

  /** Registra la tarjeta. Devuelve false (y muestra por qué) si le falta un dato. */
  const register = async (li) => {
    const tx = left.get(li.dataset.id);
    if (li.querySelector('[data-what]')?.value === '') {
      const noCop = !parseMoney(li.querySelector('[name="cop"]').value);
      li.querySelector('.errors').textContent = `El correo no dice a dónde fue: elige si fue un traslado o un gasto${noCop ? ' y escribe los pesos' : ''}.`;
      return false;
    }
    const built = ontopRecord(li, tx);
    if (built) {
      if (built.errors.length) {
        li.querySelector('.errors').textContent = tx.source === 'ontop' ? built.errors.join(' ') : 'Escribe cuántos dólares salieron de OnTop.';
        return false;
      }
      await saveMove(built.rec, countsOf(tx.id));
    } else {
      const desc = li.querySelector('[data-desc]').value.trim();
      const cat = li.querySelector('[data-cat]')?.value;
      const saved = await store.put('transactions', { ...tx, description: desc || tx.description, categoryId: cat || tx.categoryId, ...countsOf(tx.id) });
      const gmf = li.querySelector('[data-gmf]');
      if (gmf) { await store.setGmf(saved, gmf.checked); writeLocal(GMF_KEY, gmf.checked ? '1' : '0'); }
      known.transactions.push(saved);
    }
    if (isReceived(tx) && originTag(tx)) {
      const others = readLocal(ORIGIN_KEY, []).filter((t) => t !== originTag(tx));
      writeLocal(ORIGIN_KEY, built ? [...others, originTag(tx)] : others);
    }
    drop(li);
    monthFields.forEach((m, id) => { if (left.has(id)) m.paint(); });
    if (built) dropTwin(built.rec, tx.source);
    return true;
  };

  root.addEventListener('click', async (e) => {
    const li = e.target.closest('.mail-item');
    if (e.target.closest('[data-ok]') && li) {
      try { if (!await register(li)) return; } catch { toast('No se pudo registrar. Intenta de nuevo.'); return; }
      finish();
    } else if (e.target.closest('[data-undo-send]') && li) {
      const { move } = left.get(li.dataset.id);
      await removeMove(move);
      drop(li);
      finish();
    } else if (e.target.closest('[data-adjust]') && li) {
      const { move, cop } = left.get(li.dataset.id);
      try { await saveMove({ ...move, cop }); } catch { toast('No se pudo ajustar. Intenta de nuevo.'); return; }
      drop(li);
      finish();
    } else if (e.target.closest('[data-keep]') && li) {
      const { id, cop, date, description } = left.get(li.dataset.id);
      // Tumba del correo recibido: no se vuelve a preguntar, tampoco en otros dispositivos.
      await store.put('transactions', createTransaction({ id, type: TX.INCOME, amount: cop, date, accountId: 'bank', categoryId: 'otros-ingresos', description, deleted: true }));
      drop(li);
      finish();
    } else if (e.target.closest('[data-skip]') && li) {
      const ok = await confirmDialog({ title: '¿Descartar este movimiento?', message: 'No se registrará en la app y no volverá a aparecer.', ok: 'Descartar', danger: true });
      if (!ok) return;
      const { source, usdCents, feeCents, announced, ...tx } = left.get(li.dataset.id);
      // Tumba: así no reaparece, tampoco en otros dispositivos. (La de un envío de OnTop va sin sus dólares: no es un movimiento en pesos.)
      await store.put('transactions', { ...tx, type: tx.type || TX.EXPENSE, accountId: source === 'ontop' ? null : tx.accountId, deleted: true });
      drop(li);
      finish();
    } else if (e.target.closest('[data-all]')) {
      const items = [...root.querySelectorAll('.mail-item')].filter((item) => !isNotice(left.get(item.dataset.id)));
      let incomplete = 0;
      try {
        for (const item of items) if (item.isConnected && !await register(item)) incomplete++;
      } catch { toast('No se pudieron registrar todos. Revisa la lista.'); return; }
      if (incomplete) {
        toast(`${incomplete === 1 ? 'A un movimiento le falta' : `A ${incomplete} movimientos les falta`} un dato`);
        root.querySelector('.mail-item .errors:not(:empty)')?.closest('.mail-item').scrollIntoView({ block: 'nearest' });
      }
      finish();
    }
  });
}
