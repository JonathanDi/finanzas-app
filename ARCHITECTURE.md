# Finanzas Personales — Arquitectura

## Objetivos
- Registrar gastos e ingresos en segundos desde el celular o el PC.
- Analíticas y alertas accionables (presupuesto, ritmo de gasto, ahorro, lista de deseos).
- **Costo $0**: sin servidores ni bases de datos pagas.
- Arquitectura simple: sin frameworks, sin build step, sin dependencias de npm.

## Decisión de arquitectura

```
 ┌───────────── Navegador (PC o celular) ─────────────┐
 │  PWA estática (HTML + CSS + JS módulos ES)          │
 │   ├─ UI (vistas por hash-router)                    │
 │   ├─ analytics.js / alerts.js / categorizer.js      │  ← funciones puras
 │   ├─ store.js  → IndexedDB (fuente local, offline)  │
 │   └─ sync.js   → GitHub REST API ────────┐          │
 └──────────────────────────────────────────┼──────────┘
                                            ▼
        Repositorio PRIVADO de GitHub (finanzas-data) ──► finanzas.json (tus datos)

 Código de la app: repositorio PÚBLICO servido con GitHub Pages (sin datos personales).
```

| Pieza | Tecnología | Costo |
|---|---|---|
| Hosting de la app | GitHub Pages (o abrir local en PC) | $0 |
| Almacenamiento local | IndexedDB (offline-first) | $0 |
| Sincronización PC ↔ celular | Archivo JSON en repo privado de GitHub (API Contents + token fine-grained) | $0 |
| Gráficas | Chart.js 4 (vendorizado en `vendor/`) | $0 |

**Por qué así:** local-first hace la app instantánea y funciona sin internet; un repo privado de
GitHub da respaldo con historial de versiones (cada sincronización es un commit) y sincronización, sin
backend propio: la API de GitHub admite CORS desde el navegador. La sincronización es opcional: sin
configurarla la app funciona igual (solo en ese dispositivo). Guía de configuración: `docs/SYNC.md`.

**Privacidad:** el repo del código es público; los datos reales nunca van en él. `private/` está en
`.gitignore` (ahí queda `private/seed.json`, generado del Excel e importado una vez desde Ajustes).

## Estructura
```
finanzas-app/
  index.html               shell de la app
  manifest.webmanifest     PWA (instalable en el celular)
  sw.js                    service worker (cache offline)
  css/app.css
  js/
    model.js               [compartido] entidades, categorías por defecto, fábricas, validación
    format.js              [compartido] formato COP, fechas, meses
    store.js               IndexedDB + export/import + seed
    sync.js                sincronización con repo privado de GitHub
    analytics.js           cálculos puros
    alerts.js              motor de reglas de alertas
    categorizer.js         auto-categorización + parser de entrada rápida
    app.js                 bootstrap + router
    ui/*.js                vistas
  vendor/chart.umd.min.js
  private/seed.json        datos iniciales del Excel (NO versionado; se importa desde Ajustes)
  private/                 (no se versiona) datos reales y script Excel → seed.json
  docs/SYNC.md             cómo configurar la sincronización (repo privado + token)
  tests/tests.html         pruebas de funciones puras en navegador
```

## Modelo de datos (ver `js/model.js`)
Todas las entidades tienen `id` (string), `updatedAt` (ISO) y `deleted` (bool, tombstone para sync).
Montos: **enteros en COP, siempre positivos**; el signo lo da `type`.

- **Transaction** `{id, type:'expense'|'income', amount, date:'YYYY-MM-DD', categoryId, description, tags:[], createdAt, updatedAt, deleted}`
- **Category** `{id, name, type:'expense'|'income', icon, color, keywords:[], shared, fixed, order, updatedAt, deleted}`
  - `shared`: gasto compartido (apto, mercado…). `fixed`: costo fijo recurrente (cuota, Claro, gym).
- **Budget** `{id:'YYYY-MM:categoryId', month:'YYYY-MM', categoryId, amount, updatedAt, deleted}`
- **WishItem** `{id, name, price, priority:1|2|3 (1=alta), savedAmount, targetDate|null, status:'pending'|'bought'|'discarded', link, notes, createdAt, updatedAt, deleted}`
- **Settings** (store `meta`, clave/valor) — ver `DEFAULT_SETTINGS` en `model.js`.

## Contratos entre módulos

### store.js (async)
```js
openDB(): Promise<IDBDatabase>
getAll(store, {includeDeleted=false}={}): Promise<obj[]>
get(store, id): Promise<obj|undefined>
put(store, obj): Promise<obj>            // pone updatedAt=now, guarda, notifica
remove(store, id): Promise<void>         // soft delete: deleted=true, updatedAt=now
bulkPut(store, objs, {fromSync=false}={}): Promise<void> // fromSync: respeta updatedAt entrante (LWW)
getSetting(key, fallback): Promise<any>
setSetting(key, value): Promise<void>
getSettings(): Promise<object>           // DEFAULT_SETTINGS mezclado con lo guardado
exportAll(): Promise<{app:'finanzas', version:1, exportedAt, transactions, categories, budgets, wishlist, settings}>
importAll(data, {mode:'merge'|'replace'}): Promise<void>
ensureSeeded(): Promise<void>            // primera ejecución: categorías por defecto + data/seed.json
subscribe(fn): () => void                // fn({store, op}) en cada cambio; retorna unsubscribe
changedSince(store, isoTime): Promise<obj[]> // incluye borrados
```
Stores: `transactions`, `categories`, `budgets`, `wishlist`, `meta`. Exportar `STORES` (= `STORE_NAMES`).
Evento de `subscribe`: `{store, op:'put'|'remove'|'bulkPut'|'setting'|'import'|'seed', source:'local'|'sync'|'remote', key?}`
(`source:'remote'` = cambio en otra pestaña vía BroadcastChannel; `key` solo en `op:'setting'`).
`importAll` acepta también el formato del seed (`categories`/`settings` opcionales; entidades ausentes no se tocan).

### sync.js
```js
isConfigured(): Promise<boolean>
syncNow(): Promise<{pushed:number, pulled:number, at:string}>   // lanza Error con mensaje legible
startAutoSync(): void   // al abrir, al volver online, y 4s después del último cambio local (debounce)
getStatus(): {state:'idle'|'syncing'|'error'|'off', lastSyncAt, error}
onStatus(fn): () => void   // llama fn de inmediato con el estado actual
testConnection(repo, token): Promise<{ok:true, repo, message}>  // exige repo PRIVADO; lanza Error legible
configure(repo, token, path='finanzas.json'): Promise<resultado de syncNow | null>  // valida, guarda y sincroniza
```
Ajustes en `meta`: `syncRepo` ('usuario/repo'), `syncToken`, `syncPath`, `lastSyncAt`, `lastPushAt`.

Protocolo (API REST de GitHub, `Authorization: Bearer <token>`, `X-GitHub-Api-Version: 2022-11-28`):
1. `GET /repos/{repo}/contents/{path}` → `{content(base64), sha}`; 404 = archivo aún no existe.
2. Documento remoto: `{app:'finanzas', version:1, updatedAt, transactions, categories, budgets, wishlist}` (incluye borrados).
3. Fusión por `id` con last-write-wins por `updatedAt`; ganadores remotos → `bulkPut(..., {fromSync:true})`.
4. Si el resultado difiere del remoto → `PUT` con el `sha` leído (commit `sync: <dispositivo> <iso>`).
   Conflicto 409/422 (otro dispositivo escribió) → se repite el ciclo, máx. 3 intentos.
5. Los borrados con más de 90 días se podan del archivo remoto (se conservan localmente).

### analytics.js (funciones puras; `today` inyectable como 'YYYY-MM-DD')
```js
monthSummary({transactions, budgets, categories, month, today}) → {
  month, income, expense, net, savingsRate /*0..1|null*/, budgetTotal, budgetUsedPct,
  daysInMonth, daysElapsed, monthProgress /*0..1*/, isCurrentMonth,
  projectedExpense, dailyAvgExpense, remainingBudget, dailyAllowance /*por día restante*/,
  byCategory: [{categoryId, name, icon, color, spent, budget, pct /*spent/budget|null*/,
                projected, status:'ok'|'warn'|'over'|'unbudgeted', count, shared, fixed}],
  unbudgetedSpent, topExpenses:[tx]
}
dailySeries({transactions, budgets, month}) → [{date, expense, income, cumExpense, idealCum}]
monthlyTrend({transactions, endMonth, months=6}) → [{month, income, expense, net, savingsRate}]
categoryMonthlyMatrix({transactions, categories, endMonth, months=6}) → {months:[], rows:[{categoryId,name,color,values:[]}]}
weekdayPattern({transactions, month}) → [{weekday:0..6, label, total, count}]
wishlistPlan({wishlist, monthlySavingsCapacity, availableNow}) → [{...item, remaining, monthsToAfford|null, affordableNow, etaMonth|null}]
averageMonthlyNet({transactions, endMonth, months=3}) → number
```

### alerts.js
```js
computeAlerts({summary, prevSummary, transactions, wishlist, settings, today}) →
  [{id, level:'danger'|'warning'|'info'|'success', icon, title, message, categoryId?, action?:{label, href}}]
// ordenadas danger > warning > info > success
```

### categorizer.js
```js
parseQuickEntry(text) → {amount:number|null, description:string}
  // "almuerzo 17000", "17k almuerzo", "taxi 35.000", "mercado 1,2m", "$50.000 café"
suggestCategory(description, {categories, transactions}) → {categoryId|null, confidence:0..1, source:'history'|'keyword'|null}
normalize(text) → string // minúsculas, sin tildes, sin números
```

## UX
- **Celular** (<768px): navegación inferior, botón flotante “+”, hoja de captura rápida
  (monto grande con teclado numérico, descripción con sugerencia de categoría, chips de categoría,
  gasto/ingreso, fecha = hoy). Inicio: disponible del mes, barra de ritmo, alertas, top categorías.
- **PC** (≥1024px): barra lateral, dashboard en grilla con más gráficas (diario acumulado vs
  presupuesto, donut por categoría, tendencia 6 meses, matriz categoría×mes, patrón por día de semana).
- Vistas: `#/` Inicio · `#/movimientos` · `#/presupuesto` · `#/deseos` · `#/analisis` · `#/ajustes`.
- Tema claro/oscuro automático. Español (Colombia), moneda COP sin decimales.
