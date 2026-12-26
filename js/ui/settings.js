// Vista Ajustes: sincronización con GitHub, preferencias, categorías y respaldo.

import * as store from '../store.js';
import * as sync from '../sync.js';
import { TX, ACCOUNTS, createCategory, todayStr } from '../model.js';
import { esc, money } from '../format.js';
import {
  viewHead, toast, confirmDialog, moneyInputHtml, bindMoneyInput, parseMoney, autoSave,
} from './components.js';
import { exportJson, exportCsv, importFileSafely, lastExportAt } from './storage.js';

const THEMES = { auto: 'Automático', light: 'Claro', dark: 'Oscuro' };
const openCats = new Set();   // categorías desplegadas, se conservan entre renders
let unsubscribeStatus = null;

/* ---------- Importación (también usada por el onboarding de Inicio) ---------- */

// La validación, la confirmación y el registro del último respaldo viven en storage.js.
export { pickAndImport } from './storage.js';

/* ---------- Render ---------- */

export function render(el, ctx) {
  const s = ctx.settings;
  el.innerHTML = `
    ${viewHead('Ajustes')}
    <div class="dash settings-view">
      <div class="span-6">
        ${syncCard(s)}
        ${prefsCard(s)}
        ${templatesCard(ctx)}
        ${backupCard()}
      </div>
      <div class="span-6">
        ${categoriesCard(ctx)}
      </div>
    </div>`;

  bindSync(el, s);
  bindPrefs(el);
  bindCategories(el, ctx);
  bindTemplates(el, ctx);
  bindBackup(el, ctx);

  if (ctx.params.get('s') === 'sync') el.querySelector('#sync').scrollIntoView({ block: 'start' });
}

/* ---------- Sincronización ---------- */

function syncCard(s) {
  return `<h2 class="section-title" id="sync-title">Sincronización</h2>
  <section class="card group" id="sync" aria-labelledby="sync-title">
    <p class="card-sub">Guarda tus datos en un repositorio <strong>privado</strong> de GitHub para usarlos en el PC y el celular.</p>
    <form class="form-grid" data-sync-form autocomplete="off">
      <label class="field"><span>Repositorio (usuario/repo)</span>
        <input class="input" name="repo" value="${esc(s.syncRepo || '')}" placeholder="usuario/finanzas-data" spellcheck="false" autocapitalize="off" autocorrect="off" data-focus-key="sync-repo"></label>
      <label class="field"><span>Token de GitHub</span>
        <span class="input-with-btn">
          <input class="input" name="token" type="password" autocomplete="off" value="${esc(s.syncToken || '')}" placeholder="github_pat_…" spellcheck="false" autocapitalize="off" autocorrect="off" data-focus-key="sync-token">
          <button type="button" class="btn" data-toggle-token aria-pressed="false">Mostrar</button>
        </span></label>
      <details class="disclosure">
        <summary>Avanzado</summary>
        <label class="field" style="margin-top:8px"><span>Archivo dentro del repositorio</span>
          <input class="input" name="path" value="${esc(s.syncPath || 'finanzas.json')}" spellcheck="false" autocapitalize="off" data-focus-key="sync-path"></label>
      </details>
      <p class="small sync-state" data-sync-status aria-live="polite"></p>
      <div class="btn-row sync-actions">
        <button type="submit" class="btn primary grow">Guardar y sincronizar</button>
        <button type="button" class="btn" data-test>Probar</button>
        <button type="button" class="btn" data-sync-now>Sincronizar ahora</button>
      </div>
    </form>
    <details class="disclosure">
      <summary>Cómo configurarla</summary>
      <ol class="steps">
        <li>En GitHub crea un repositorio <strong>privado</strong> llamado <code>finanzas-data</code> (vacío).</li>
        <li>Crea un token <em>fine-grained</em> (Settings → Developer settings → Personal access tokens) con acceso <strong>solo a ese repositorio</strong> y permiso <strong>Contents: Read and write</strong>.</li>
        <li>Pega el repositorio y el token aquí, en cada dispositivo, y toca “Guardar y sincronizar”.</li>
      </ol>
      <p class="hint">El token se queda en este dispositivo y no va en los respaldos. Guía: <a href="docs/SYNC.md" target="_blank" rel="noopener">docs/SYNC.md</a>.</p>
    </details>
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
  return `<h2 class="section-title" id="prefs-title">Preferencias</h2>
  <section class="card group" aria-labelledby="prefs-title">
    <label class="set-row"><span>Ingreso mensual esperado</span>
      ${moneyInputHtml({ name: 'monthlyIncomeExpected', value: s.monthlyIncomeExpected, attrs: 'data-pref data-focus-key="pref-income"' })}</label>
    ${ACCOUNTS.map((a) => `<label class="set-row"><span>${a.icon} Saldo inicial · ${esc(a.name)} <small>lo que tenías ahí al empezar; base de «Disponible» en Inicio</small></span>
      ${moneyInputHtml({ name: a.opening, value: s[a.opening], attrs: `data-pref data-focus-key="pref-opening-${a.id}"` })}</label>`).join('')}
    <label class="set-row"><span>Meta de ahorro <small>% del ingreso</small></span>
      <input class="input num" type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="100" step="1" name="savingsGoalPct" value="${esc(s.savingsGoalPct)}" data-pref data-focus-key="pref-goal"></label>
    <label class="set-row"><span>Avisar al llegar al <small>% de una categoría</small></span>
      <input class="input num" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="100" step="1" name="warnPct" value="${esc(s.warnPct)}" data-pref data-focus-key="pref-warn"></label>
    <div class="set-row"><span id="theme-label">Tema</span>
      <div class="seg seg-sm" role="group" aria-labelledby="theme-label">
        ${Object.entries(THEMES).map(([k, v]) => `<button type="button" data-theme-opt="${k}" aria-pressed="${(s.theme || 'auto') === k}">${v}</button>`).join('')}
      </div></div>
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
    return `<h2 class="section-title">${title}</h2>
      <section class="card group cat-group">
        ${cats.map(categoryEditor).join('')}
        <button type="button" class="list-add" data-add-cat="${type}">+ Nueva categoría</button>
      </section>`;
  };
  return `${group(TX.EXPENSE, 'Categorías de gasto')}
    ${group(TX.INCOME, 'Categorías de ingreso')}
    <p class="hint group-hint">Las palabras clave sugieren la categoría al escribir. Todo se guarda solo.</p>`;
}

function categoryEditor(c) {
  const k = `cat:${c.id}`;
  return `<details class="cat-edit" data-cat-id="${esc(c.id)}" ${openCats.has(c.id) ? 'open' : ''}>
    <summary>
      <span class="cat-icon" style="background:color-mix(in srgb, ${esc(c.color)} 18%, transparent)" aria-hidden="true">${esc(c.icon)}</span>
      <span class="cat-edit-name">${esc(c.name)}</span>
      <span class="tags">${c.shared ? '<span class="status-tag">compartido</span>' : ''}${c.fixed ? '<span class="status-tag">fijo</span>' : ''}</span>
    </summary>
    <form class="form-grid">
      <div class="cat-edit-grid">
        <label class="field"><span>Ícono</span><input class="input" name="icon" value="${esc(c.icon)}" maxlength="4" style="text-align:center" data-focus-key="${esc(k)}:icon"></label>
        <label class="field"><span>Nombre</span><input class="input" name="name" value="${esc(c.name)}" required data-focus-key="${esc(k)}:name"></label>
        <label class="field"><span>Color</span><input class="swatch-input" type="color" name="color" value="${esc(c.color)}"></label>
      </div>
      <label class="field"><span>Palabras clave (separadas por coma)</span>
        <input class="input" name="keywords" value="${esc((c.keywords || []).join(', '))}" data-focus-key="${esc(k)}:kw"></label>
      <div class="check-row">
        <label class="check"><input type="checkbox" name="shared" ${c.shared ? 'checked' : ''}> Gasto compartido</label>
        <label class="check"><input type="checkbox" name="fixed" ${c.fixed ? 'checked' : ''}> Costo fijo</label>
      </div>
      <div class="btn-row end">
        <button type="button" class="btn ghost danger small" data-del-cat>Eliminar</button>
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

/* ---------- Plantillas y recurrentes ---------- */

function templatesCard(ctx) {
  const list = Array.isArray(ctx.settings.templates) ? ctx.settings.templates : [];
  const rows = list.map((t) => `
    <li class="tpl-row">
      <span class="tpl-name">${esc(ctx.catMap.get(t.categoryId)?.icon || '')} ${esc(t.name)}
        <small class="muted">${esc(money(t.amount))}${t.recurring ? ` · cada mes, día ${t.day}` : ''}${t.quick ? ' · plantilla' : ''}</small></span>
      <button type="button" class="icon-btn quiet danger" data-del-tpl="${esc(t.id)}" aria-label="Eliminar ${esc(t.name)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </li>`).join('');
  return `<h2 class="section-title" id="tpl-title">Plantillas y recurrentes</h2>
  <section class="card group" aria-labelledby="tpl-title">
    ${list.length ? `<ul class="tpl-list">${rows}</ul>
      <p class="small muted">Eliminar una plantilla no borra los movimientos ya registrados.</p>`
    : '<p class="small muted">Al crear un movimiento marca "Repetir mensualmente" o "Guardar como plantilla" y aparecerá aquí.</p>'}
  </section>`;
}

function bindTemplates(el, ctx) {
  el.querySelectorAll('[data-del-tpl]').forEach((b) => b.addEventListener('click', async () => {
    const t = (ctx.settings.templates || []).find((x) => x.id === b.dataset.delTpl);
    if (!t) return;
    const ok = await confirmDialog({
      title: `¿Eliminar "${t.name}"?`,
      message: t.recurring ? 'Dejará de registrarse cada mes. Lo ya registrado se conserva.' : 'Los movimientos ya registrados se conservan.',
      ok: 'Eliminar', danger: true,
    });
    if (!ok) return;
    await store.setSetting('templates', ctx.settings.templates.filter((x) => x.id !== t.id));
  }));
}

/* ---------- Respaldo ---------- */

function backupCard() {
  return `<h2 class="section-title" id="backup-title">Respaldo y datos</h2>
  <section class="card group" aria-labelledby="backup-title">
    <p class="small muted">Último respaldo exportado: ${lastExportAt() ? esc(new Date(lastExportAt()).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })) : 'nunca'}</p>
    <div class="btn-row">
      <button type="button" class="btn grow" data-export-json>Exportar JSON</button>
      <button type="button" class="btn grow" data-export-csv>Exportar CSV</button>
    </div>
    <div class="import-row">
      <label class="field"><span>Al importar</span>
        <select class="input" name="importMode">
          <option value="merge">Combinar</option>
          <option value="replace">Reemplazar todo</option>
        </select></label>
      <label class="btn primary">Importar JSON…
        <input type="file" accept="application/json,.json" class="visually-hidden" data-import-file></label>
    </div>
  </section>`;
}

function bindBackup(el, ctx) {
  el.querySelector('[data-export-json]').addEventListener('click', async () => {
    await exportJson();
    toast('Respaldo exportado ✓');
  });
  el.querySelector('[data-export-csv]').addEventListener('click', () => exportCsv(ctx));
  const fileEl = el.querySelector('[data-import-file]');
  fileEl.addEventListener('change', async () => {
    const file = fileEl.files?.[0];
    if (!file) return;
    const mode = el.querySelector('select[name="importMode"]').value;
    fileEl.value = '';
    try {
      const msg = await importFileSafely(file, mode);
      if (msg) toast(msg);
    } catch (err) { toast(err.message, { duration: 8000 }); }
  });
}
