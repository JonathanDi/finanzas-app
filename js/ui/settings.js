// Vista Ajustes: sincronización con GitHub, preferencias, categorías y respaldo.

import * as store from '../store.js';
import * as sync from '../sync.js';
import { TX, createCategory, todayStr } from '../model.js';
import { esc, number } from '../format.js';
import {
  toast, confirmDialog, download, transactionsCsv, moneyInputHtml, bindMoneyInput, parseMoney, autoSave,
} from './components.js';

const THEMES = { auto: 'Automático', light: 'Claro', dark: 'Oscuro' };
const openCats = new Set();   // categorías desplegadas, se conservan entre renders
let unsubscribeStatus = null;

/* ---------- Importación (también usada por el onboarding de Inicio) ---------- */

/** Lee un JSON de respaldo o seed ({app:'finanzas', version, transactions, budgets, wishlist, categories?}). */
export async function importFromFile(file, mode = 'merge') {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error('El archivo no es un JSON válido.');
  }
  if (data && !data.app && Array.isArray(data.transactions)) data = { app: 'finanzas', version: 1, ...data };
  // Un seed sin categorías no debe borrar las actuales al reemplazar.
  if (data && mode === 'replace' && !Array.isArray(data.categories)) {
    data = { ...data, categories: await store.getAll('categories') };
  }
  await store.importAll(data, { mode });
  const n = Array.isArray(data.transactions) ? data.transactions.length : 0;
  return `Importados ${number(n)} movimientos ✓`;
}

/** Abre el selector de archivos e importa en modo merge. */
export function pickAndImport() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try { toast(await importFromFile(file, 'merge')); } catch (err) { toast(err.message); }
  });
  input.click();
}

/* ---------- Render ---------- */

export function render(el, ctx) {
  const s = ctx.settings;
  el.innerHTML = `
    <div class="view-head"><h1>Ajustes</h1></div>
    <div class="dash">
      <div class="stack span-6">
        ${loansLinkCard(ctx)}
        ${syncCard(s)}
        ${prefsCard(s)}
        ${backupCard()}
      </div>
      <div class="stack span-6">
        ${categoriesCard(ctx)}
      </div>
    </div>`;

  bindSync(el, s);
  bindPrefs(el);
  bindCategories(el, ctx);
  bindBackup(el, ctx);

  if (ctx.params.get('s') === 'sync') el.querySelector('#sync').scrollIntoView({ block: 'start' });
}

/* ---------- Préstamos (acceso desde el celular, donde no están en la barra inferior) ---------- */

function loansLinkCard(ctx) {
  const n = ctx.loans.filter((l) => l.status !== 'paid').length;
  return `<section class="card">
    <a class="loan-link" href="#/prestamos">
      <span class="cat-icon" aria-hidden="true">🏦</span>
      <strong>Préstamos</strong>
      <span class="go">Ver →</span>
      <span class="small muted">${n ? `${n} ${n === 1 ? 'préstamo activo' : 'préstamos activos'}` : 'Lleva la cuenta de lo que debes y te deben'}</span>
    </a>
  </section>`;
}

/* ---------- Sincronización ---------- */

function syncCard(s) {
  return `<section class="card" id="sync" aria-labelledby="sync-title">
    <div class="card-head"><h2 id="sync-title">Sincronización entre dispositivos</h2></div>
    <p class="card-sub">Tus datos se guardan en un archivo JSON dentro de un repositorio <strong>privado</strong> de GitHub. Sin configurar, la app funciona solo en este dispositivo.</p>
    <form class="form-grid" data-sync-form autocomplete="off">
      <label class="field"><span>Repositorio privado (usuario/repo)</span>
        <input class="input" name="repo" value="${esc(s.syncRepo || '')}" placeholder="usuario/finanzas-data" spellcheck="false" autocapitalize="off" data-focus-key="sync-repo"></label>
      <label class="field"><span>Token de GitHub (fine-grained)</span>
        <span style="display:flex;gap:6px">
          <input class="input" name="token" type="password" autocomplete="off" value="${esc(s.syncToken || '')}" placeholder="github_pat_…" spellcheck="false" autocapitalize="off" data-focus-key="sync-token">
          <button type="button" class="btn" data-toggle-token aria-pressed="false">Mostrar</button>
        </span></label>
      <details>
        <summary class="small muted">Avanzado</summary>
        <label class="field" style="margin-top:8px"><span>Archivo dentro del repositorio</span>
          <input class="input" name="path" value="${esc(s.syncPath || 'finanzas.json')}" spellcheck="false" data-focus-key="sync-path"></label>
      </details>
      <p class="small" data-sync-status aria-live="polite"></p>
      <div class="btn-row">
        <button type="submit" class="btn primary">Guardar y sincronizar</button>
        <button type="button" class="btn" data-test>Probar conexión</button>
        <button type="button" class="btn" data-sync-now>Sincronizar ahora</button>
      </div>
    </form>
    <h3 style="margin-top:16px">Cómo configurarla (una vez)</h3>
    <ol class="steps" style="margin-top:8px">
      <li>En GitHub crea un repositorio <strong>privado</strong> llamado <code>finanzas-data</code> (vacío).</li>
      <li>Crea un token <em>fine-grained</em> (Settings → Developer settings → Personal access tokens) con acceso <strong>solo a ese repositorio</strong> y permiso <strong>Contents: Read and write</strong>.</li>
      <li>Pega el repositorio y el token aquí, en cada dispositivo (PC y celular), y toca “Guardar y sincronizar”.</li>
    </ol>
    <p class="hint" style="margin-top:8px">El token se queda solo en este dispositivo y no se incluye en los respaldos. Guía completa: <a href="docs/SYNC.md" target="_blank" rel="noopener">docs/SYNC.md</a>.</p>
  </section>`;
}

const STATE_TEXT = { off: 'Desactivada', idle: 'Activa', syncing: 'Sincronizando…', error: 'Error' };

function bindSync(el, s) {
  const form = el.querySelector('[data-sync-form]');
  const statusEl = form.querySelector('[data-sync-status]');
  const tokenEl = form.elements.token;
  const busy = (on) => form.querySelectorAll('button').forEach((b) => { b.disabled = on; });

  unsubscribeStatus?.();
  unsubscribeStatus = sync.onStatus((st) => {
    if (!statusEl.isConnected) { unsubscribeStatus?.(); unsubscribeStatus = null; return; }
    const last = st.lastSyncAt || s.lastSyncAt;
    statusEl.innerHTML = `Estado: <strong>${esc(STATE_TEXT[st.state] || st.state)}</strong>`
      + (last ? ` · última: ${esc(new Date(last).toLocaleString('es-CO'))}` : '')
      + (st.state === 'error' && st.error ? `<br><span class="bad">${esc(st.error)}</span>` : '');
  });

  form.querySelector('[data-toggle-token]').addEventListener('click', (e) => {
    const show = tokenEl.type === 'password';
    tokenEl.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Ocultar' : 'Mostrar';
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    busy(true);
    try {
      const r = await sync.configure(form.elements.repo.value, tokenEl.value, form.elements.path.value);
      if (r) {
        sync.startAutoSync();
        toast(`Sincronizado ✓ · ${r.pushed} enviados, ${r.pulled} recibidos`);
      } else {
        toast('Sincronización desactivada');
      }
    } catch (err) {
      toast(err.message, { duration: 8000 });
    } finally { busy(false); }
  });

  form.querySelector('[data-test]').addEventListener('click', async () => {
    busy(true);
    try {
      const r = await sync.testConnection(form.elements.repo.value, tokenEl.value);
      toast(r.message || 'Conexión correcta ✓');
    } catch (err) {
      toast(err.message, { duration: 8000 });
    } finally { busy(false); }
  });

  form.querySelector('[data-sync-now]').addEventListener('click', async () => {
    busy(true);
    try {
      const r = await sync.syncNow();
      toast(`Sincronizado ✓ · ${r.pushed} enviados, ${r.pulled} recibidos`);
    } catch (err) {
      toast(err.message, { duration: 8000 });
    } finally { busy(false); }
  });
}

/* ---------- Preferencias ---------- */

function prefsCard(s) {
  return `<section class="card" aria-labelledby="prefs-title">
    <h2 id="prefs-title">Preferencias</h2>
    <div class="form-grid cols-2" style="margin-top:12px">
      <label class="field"><span>Ingreso mensual esperado</span>
        ${moneyInputHtml({ name: 'monthlyIncomeExpected', value: s.monthlyIncomeExpected, attrs: 'data-pref data-focus-key="pref-income"' })}</label>
      <label class="field"><span>Meta de ahorro (% del ingreso)</span>
        <input class="input num" type="number" min="0" max="100" step="1" name="savingsGoalPct" value="${esc(s.savingsGoalPct)}" data-pref data-focus-key="pref-goal"></label>
      <label class="field"><span>Avisar cuando una categoría llegue al (%)</span>
        <input class="input num" type="number" min="1" max="100" step="1" name="warnPct" value="${esc(s.warnPct)}" data-pref data-focus-key="pref-warn"></label>
      <div class="field"><span class="field-label" id="theme-label">Tema</span>
        <div class="seg" role="group" aria-labelledby="theme-label">
          ${Object.entries(THEMES).map(([k, v]) => `<button type="button" data-theme-opt="${k}" aria-pressed="${(s.theme || 'auto') === k}">${v}</button>`).join('')}
        </div></div>
    </div>
  </section>`;
}

function bindPrefs(el) {
  el.querySelectorAll('[data-pref]').forEach((input) => {
    const isMoney = input.classList.contains('money-input');
    if (isMoney) bindMoneyInput(input);
    // Se guarda mientras se escribe (y al minimizar la app): ver autoSave.
    autoSave(input, () => {
      const value = isMoney ? parseMoney(input.value) : Math.max(0, Math.min(100, Math.round(Number(input.value) || 0)));
      return store.setSetting(input.name, value);
    });
  });
  el.querySelectorAll('[data-theme-opt]').forEach((b) => b.addEventListener('click', () => store.setSetting('theme', b.dataset.themeOpt)));
}

/* ---------- Categorías ---------- */

function categoriesCard(ctx) {
  const group = (type, title) => {
    const cats = ctx.categories.filter((c) => c.type === type);
    return `<h3 class="section-title">${title}</h3>
      <div>${cats.map(categoryEditor).join('')}</div>
      <button type="button" class="btn small" data-add-cat="${type}" style="margin-top:8px">+ Nueva categoría</button>`;
  };
  return `<section class="card" aria-labelledby="cats-title">
    <h2 id="cats-title">Categorías</h2>
    <p class="hint" style="margin-top:4px">Las palabras clave ayudan a sugerir la categoría al escribir la descripción. Los cambios se guardan solos.</p>
    ${group(TX.EXPENSE, 'Gastos')}
    ${group(TX.INCOME, 'Ingresos')}
  </section>`;
}

function categoryEditor(c) {
  const k = `cat:${c.id}`;
  return `<details class="cat-edit" data-cat-id="${esc(c.id)}" ${openCats.has(c.id) ? 'open' : ''}>
    <summary>
      <span class="cat-icon" style="background:color-mix(in srgb, ${esc(c.color)} 18%, transparent)" aria-hidden="true">${esc(c.icon)}</span>
      <span>${esc(c.name)}</span>
      <span class="tags">${c.shared ? '<span class="status-tag">compartido</span>' : ''}${c.fixed ? '<span class="status-tag">fijo</span>' : ''}</span>
    </summary>
    <form class="form-grid">
      <div style="display:grid;grid-template-columns:64px 1fr 52px;gap:8px;align-items:end">
        <label class="field"><span>Ícono</span><input class="input" name="icon" value="${esc(c.icon)}" maxlength="4" style="text-align:center" data-focus-key="${esc(k)}:icon"></label>
        <label class="field"><span>Nombre</span><input class="input" name="name" value="${esc(c.name)}" required data-focus-key="${esc(k)}:name"></label>
        <label class="field"><span>Color</span><input class="swatch-input" type="color" name="color" value="${esc(c.color)}"></label>
      </div>
      <label class="field"><span>Palabras clave (separadas por coma)</span>
        <input class="input" name="keywords" value="${esc((c.keywords || []).join(', '))}" data-focus-key="${esc(k)}:kw"></label>
      <div style="display:flex;flex-wrap:wrap;gap:4px 20px">
        <label class="check"><input type="checkbox" name="shared" ${c.shared ? 'checked' : ''}> Gasto compartido</label>
        <label class="check"><input type="checkbox" name="fixed" ${c.fixed ? 'checked' : ''}> Costo fijo</label>
      </div>
      <div class="btn-row end">
        <button type="button" class="btn danger small" data-del-cat>Eliminar</button>
        <button type="submit" class="btn primary small">Guardar</button>
      </div>
    </form>
  </details>`;
}

function bindCategories(el, ctx) {
  el.querySelectorAll('details.cat-edit').forEach((d) => {
    const id = d.dataset.catId;
    const cat = ctx.catMap.get(id);
    d.addEventListener('toggle', () => { if (d.open) openCats.add(id); else openCats.delete(id); });
    const form = d.querySelector('form');
    /** Guarda lo que tenga el formulario; false si falta el nombre. */
    const saveCat = async () => {
      const f = new FormData(form);
      const name = String(f.get('name') || '').trim();
      if (!name) return false;
      await store.put('categories', {
        ...cat,
        name,
        icon: String(f.get('icon') || '').trim() || '🏷️',
        color: f.get('color'),
        keywords: String(f.get('keywords') || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean),
        shared: f.has('shared'),
        fixed: f.has('fixed'),
      });
      return true;
    };
    // Guardado automático (texto mientras se escribe; color y casillas al cambiar).
    form.querySelectorAll('input.input').forEach((input) => autoSave(input, saveCat));
    form.querySelectorAll('input[type="color"], input[type="checkbox"]').forEach((input) => input.addEventListener('change', saveCat));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!(await saveCat())) { toast('La categoría necesita un nombre.'); return; }
      toast('Categoría guardada ✓');
    });
    d.querySelector('[data-del-cat]').addEventListener('click', async () => {
      const uses = ctx.transactions.filter((t) => t.categoryId === id).length;
      const ok = await confirmDialog({
        title: `¿Eliminar "${cat.name}"?`,
        message: uses ? `Tiene ${uses} movimientos; se conservan con su categoría actual, pero ya no aparecerá para nuevos registros.` : '',
        ok: 'Eliminar', danger: true,
      });
      if (!ok) return;
      await store.remove('categories', id);
      openCats.delete(id);
      toast('Categoría eliminada', { actionLabel: 'Deshacer', onAction: () => store.put('categories', { ...cat, deleted: false }) });
    });
  });

  el.querySelectorAll('[data-add-cat]').forEach((b) => b.addEventListener('click', async () => {
    const order = Math.max(0, ...ctx.categories.map((c) => c.order ?? 0)) + 1;
    const cat = createCategory({ name: 'Nueva categoría', type: b.dataset.addCat, order });
    openCats.add(cat.id);
    await store.put('categories', cat);
  }));
}

/* ---------- Respaldo ---------- */

function backupCard() {
  return `<section class="card" aria-labelledby="backup-title">
    <h2 id="backup-title">Respaldo y datos</h2>
    <p class="card-sub" style="margin-top:4px">Exporta todo a un archivo, o importa un respaldo / tus datos iniciales (JSON).</p>
    <div class="btn-row">
      <button type="button" class="btn" data-export-json>Exportar JSON</button>
      <button type="button" class="btn" data-export-csv>Exportar CSV</button>
    </div>
    <div class="form-grid cols-2" style="margin-top:12px;align-items:end">
      <label class="field"><span>Al importar</span>
        <select class="input" name="importMode">
          <option value="merge">Combinar (gana lo más reciente)</option>
          <option value="replace">Reemplazar todo</option>
        </select></label>
      <label class="btn primary" style="cursor:pointer">Importar JSON…
        <input type="file" accept="application/json,.json" class="visually-hidden" data-import-file></label>
    </div>
  </section>`;
}

function bindBackup(el, ctx) {
  el.querySelector('[data-export-json]').addEventListener('click', async () => {
    const data = await store.exportAll();
    download(`finanzas-respaldo-${todayStr()}.json`, JSON.stringify(data, null, 2), 'application/json');
  });
  el.querySelector('[data-export-csv]').addEventListener('click', () => {
    download(`finanzas-movimientos-${todayStr()}.csv`, transactionsCsv(ctx.transactions, ctx.catMap), 'text/csv');
  });
  const fileEl = el.querySelector('[data-import-file]');
  fileEl.addEventListener('change', async () => {
    const file = fileEl.files?.[0];
    if (!file) return;
    const mode = el.querySelector('select[name="importMode"]').value;
    fileEl.value = '';
    if (mode === 'replace') {
      const ok = await confirmDialog({
        title: '¿Reemplazar todos los datos?',
        message: 'Lo que no esté en el archivo se eliminará de este dispositivo (y del repositorio al sincronizar).',
        ok: 'Reemplazar', danger: true,
      });
      if (!ok) return;
    }
    try { toast(await importFromFile(file, mode)); } catch (err) { toast(err.message, { duration: 8000 }); }
  });
}
