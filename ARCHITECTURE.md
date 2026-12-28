# Tunjo — Arquitectura

## Objetivos
- Registrar gastos e ingresos en segundos desde el celular o el PC.
- Analíticas y alertas accionables (presupuesto, ritmo de gasto, ahorro, lista de deseos, préstamos).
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
    ui/*.js                vistas (loans.js = Préstamos, usd.js = Dólares)
    bancolombia.js         [compartido] parser de correos de Bancolombia → pendientes; lógica del buzón (ver abajo)
    ontop.js               [compartido] parser de los correos de envíos de OnTop
    trm.js                 TRM oficial (datos.gov.co) con caché diaria en localStorage
  vendor/chart.umd.min.js
  private/seed.json        datos iniciales del Excel (NO versionado; se importa desde Ajustes)
  private/                 (no se versiona) datos reales y script Excel → seed.json
  docs/SYNC.md             cómo configurar la sincronización (repo privado + token)
  docs/EMAIL.md            movimientos detectados en los correos de Bancolombia y OnTop (workflow + puesta en marcha)
  tools/mail-ingest/       workflow de Actions y script IMAP que se copian a finanzas-data
  tests/tests.html         pruebas de funciones puras en navegador
```

## Modelo de datos (ver `js/model.js`)
Todas las entidades tienen `id` (string), `updatedAt` (ISO) y `deleted` (bool, tombstone para sync).
Montos: **enteros en COP, siempre positivos**; el signo lo da `type`.

- **Transaction** `{id, type:'expense'|'income', amount, date:'YYYY-MM-DD', categoryId, description, tags:[], loanId|null, countMonth|null, recurringId|null, createdAt, updatedAt, deleted}`
  - `loanId`: préstamo al que abona (opcional). Registros anteriores no tienen el campo y se tratan como `null`.
  - `countMonth` ('YYYY-MM'): mes al que cuenta si no es el de `date`; `recurringId`: repetición que este pago cubre (ver "Mes al que cuenta").
- **Category** `{id, name, type:'expense'|'income', icon, color, keywords:[], shared, fixed, order, updatedAt, deleted}`
  - `shared`: gasto compartido (apto, mercado…). `fixed`: costo fijo recurrente (cuota, Claro, gym).
- **Budget** `{id:'YYYY-MM:categoryId', month:'YYYY-MM', categoryId, amount, updatedAt, deleted}`
- **Planned** `{id, month:'YYYY-MM', name, amount, categoryId, createdAt, updatedAt, deleted}`: gasto de un solo mes ("Solo este mes").
- **WishItem** `{id, name, price, priority:1|2|3 (1=alta), savedAmount, targetDate|null, status:'pending'|'bought'|'discarded', link, notes, planMonthly, planStartMonth|null, planBaseSaved, createdAt, updatedAt, deleted}`
  - Plan de ahorro (opcional; deseos anteriores no traen los campos = sin plan): `planMonthly` COP/mes (0 = sin plan),
    `planStartMonth` 'YYYY-MM', `planBaseSaved` = lo ahorrado al guardar el plan (el cronograma parte de ahí).
    "Abonar" solo suma a `savedAmount` (apartar dinero): **no** crea movimientos.
- **Loan** `{id, direction:'received'|'given', person, principal, totalToPay, date:'YYYY-MM-DD', dueDate|null, installmentAmount, paymentDay:1..31|null, notes, status:'active'|'paid', createdAt, updatedAt, deleted}`
  - `received` = me prestaron (debo); `given` = yo presté (me deben). `principal` = dinero que se movió;
    `totalToPay` (≥ principal, por defecto igual) incluye intereses. `installmentAmount` 0 = sin cuota fija;
    `paymentDay` = día del mes de la cuota (31 se recorta al último día del mes). `dueDate` = fecha límite final.
- **Settings** (store `meta`, filas `{key, value, updatedAt}`) — ver `DEFAULT_SETTINGS` en `model.js`.
  - `SYNCED_SETTINGS` (preferencias: ingreso esperado, metas, umbrales…) se sincronizan con LWW **por clave**.
  - `DEVICE_SETTINGS` (`syncRepo`, `syncToken`, `syncPath`, `lastSyncAt`, `lastPushAt`, `seeded`, `theme`) nunca salen del dispositivo.
  - Filas de versiones anteriores sin `updatedAt` cuentan como `EPOCH_ISO` (pierden ante cualquier edición fechada).

### Mes al que cuenta (`countMonth`)
`date` es siempre el día real. `budgetMonthOf(tx)` (model.js) es el mes al que cuenta: `countMonth` o, sin él, el de la fecha.

- **Propuesta:** `suggestCountMonth` (recurring.js) solo elige el valor inicial de un gasto nuevo (segundo pago de un fijo, o sueldo
  del mes siguiente ya recibido); nunca reescribe lo guardado.
- **Sueldo del mes** (`analytics.salaryPlan`, tarjeta de Inicio) y **Cuadrar saldos** (`model.buildAdjustment`, `ui/reconcile.js`).
- **Próximos pagos** (`js/upcoming.js`, `ui/upcoming.js`): recurrentes, fijos presupuestados, cuotas y pagos en dólares (ajuste sincronizado
  `usdSubs`). Nada se registra solo. **Ordenar «Otros»** y **Cierre de mes**: `ui/tools.js`. Un préstamo con `offBalance` no mueve cuentas.
- **Por fecha real:** `accountBalances`, `usdAccount`, `usdPosition`, cruces de la bandeja del correo, TRM.
- **Por mes asignado:** `monthSummary`, `dailySeries`, tendencia, matriz, patrón semanal, promedio, fees, alertas, y la lista y los totales de
  Movimientos (por eso la lista de una categoría suma lo mismo que Inicio). Lo pagado en el mes visible que cuenta para otro va al
  final de Movimientos, en una sección que no suma.
- `budgetDayOf`: en acumulados y comparaciones "a esta altura del mes", lo pagado antes del mes cae el día 1 y lo pagado después, el último.
- Los traslados no cuentan para ningún mes. En uno con OnTop, el campo aplica a la comisión. El mes se guarda en los gastos ligados
  (`saveMove`), no en el movimiento en dólares. El 4x1000 hereda el de su movimiento.
- **Préstamos:** un pago cubre la cuota del mes al que cuenta. La de enero pagada el 28 de diciembre deja pendiente la de diciembre y la
  próxima pasa a febrero. El saldo baja con todos los pagos.
- **Compatibilidad:** v32 y anteriores conservan el campo al sincronizar, pero lo borran si **editan** ese movimiento.

### Gastos de un solo mes (store `planned`)
Suman al presupuesto de su categoría solo en su mes. `budgetsByCategory({budgets, planned, month})` → `{base, once, total}` es el único
cálculo de presupuesto: lo usan `monthSummary` (y con él alertas y "Por pagar"), la línea ideal, Presupuesto y Deseos. "Copiar de…" solo
copia `budgets`. "Por pagar" incluye lo puntual si su categoría es fija, igual que el resto del presupuesto. La proyección no
extrapola lo puntual ni lo pagado por adelantado (un gasto se reconoce como el planeado si su monto está a ±25 %). Va en su propio store, y no en `budgets` ni en un ajuste, porque una versión anterior conserva
intactas las listas que no conoce (`syncCycle`), mientras que `budgets` admite un solo registro por mes y categoría.

### 4x1000
Opcional por movimiento: "Registrar 4x1000" (al registrar o en la bandeja) crea un gasto aparte en `gmf` con id `gmf:<id>` por el
0,4 % de lo que sale del Banco (gasto o traslado). `store.setGmf` lo recalcula al editar y lo borra con su movimiento.
Las plantillas de un toque, los recurrentes y los traslados con OnTop no lo agregan.

### Regla contable de los préstamos
Recibir un préstamo **no es un ingreso** y prestar **no es un gasto**: es deuda o dinero por cobrar, y
contarlos inflaría o hundiría la tasa de ahorro y el presupuesto del mes. El préstamo vive solo en la
entidad `Loan`; **solo los pagos son movimientos**:
- pagar un préstamo recibido = **gasto** en la categoría `pago-prestamo` con `loanId`;
- recibir un abono de un préstamo hecho = **ingreso** en `cobro-prestamo` con `loanId`.

El saldo de un préstamo es `totalToPay − Σ pagos vinculados` (`analytics.loanStatus`). `pago-prestamo` es
categoría fija (las cuotas no se extrapolan como gasto variable). Ambas categorías se agregan solas a los
usuarios existentes (`ensureSeeded` crea las categorías por defecto que falten).

`ensureSeeded` **solo agrega** categorías por defecto cuyo `id` no exista (ni siquiera borrado) y con
`updatedAt` fijo (2026-01-01): nunca pisa una categoría existente ni gana a una editada en otro dispositivo.
Así llega `planilla` (Pago de planilla, fija), que ya existía en los datos sincronizados.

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
setSetting(key, value): Promise<void>   // guarda {key, value, updatedAt: ahora}
getSettings(): Promise<object>           // DEFAULT_SETTINGS mezclado con lo guardado
getSyncedSettingEntries(): Promise<{[key]: {value, updatedAt}}>   // solo SYNCED_SETTINGS fijados alguna vez
applySyncedSettings(entries): Promise<number>   // LWW contra lo guardado; notifica source:'sync'
exportAll(): Promise<{app:'finanzas', version:1, exportedAt, transactions, categories, budgets, wishlist, loans, settings}>
importAll(data, {mode:'merge'|'replace'}): Promise<void>
ensureSeeded(): Promise<void>            // primera ejecución: categorías por defecto + data/seed.json
subscribe(fn): () => void                // fn({store, op}) en cada cambio; retorna unsubscribe
changedSince(store, isoTime): Promise<obj[]> // incluye borrados
```
Stores: `transactions`, `categories`, `budgets`, `wishlist`, `loans`, `usd`, `planned`, `meta`. Exportar `STORES` (= `STORE_NAMES`).
Versiones de IndexedDB: 1 = stores originales; **2 = + `loans`**; **3 = + `usd`** (cuenta en dólares); **4 = + `planned`** (IndexedDB no
baja de versión: tras abrir la v33, ese navegador no puede volver a una app anterior sin borrar sus datos locales). `onupgradeneeded` solo crea los stores que
faltan, así que actualizar desde la v1 conserva todos los datos.
Evento de `subscribe`: `{store, op:'put'|'remove'|'bulkPut'|'setting'|'import'|'seed', source:'local'|'sync'|'remote', key?}`
(`source:'remote'` = cambio en otra pestaña vía BroadcastChannel; `key` solo en `op:'setting'`).
`importAll` acepta también el formato del seed (`categories`/`loans`/`settings` opcionales; entidades ausentes no se tocan:
un respaldo anterior a los préstamos no borra los préstamos actuales, ni siquiera en modo reemplazar).

### sync.js
```js
isConfigured(): Promise<boolean>
syncNow(): Promise<{pushed:number, pulled:number, at:string}>   // lanza Error con mensaje legible
startAutoSync(): void   // al abrir, al volver online, al volver a la app y 1,5 s después del último cambio local;
                        // con la página oculta (visibilitychange hidden / pagehide) envía lo pendiente de inmediato
getStatus(): {state:'idle'|'syncing'|'error'|'off', lastSyncAt, error, pending /*cambios locales sin enviar*/}
mergeSettings(local, remote): {merged, toApply, pushed, changed}   // pura: LWW por clave de las preferencias
onStatus(fn): () => void   // llama fn de inmediato con el estado actual
testConnection(repo, token): Promise<{ok:true, repo, message}>  // exige repo PRIVADO; lanza Error legible
configure(repo, token, path='finanzas.json'): Promise<resultado de syncNow | null>  // valida, guarda y sincroniza
```
Ajustes en `meta`: `syncRepo` ('usuario/repo'), `syncToken`, `syncPath`, `lastSyncAt`, `lastPushAt`.

Protocolo (API REST de GitHub, `Authorization: Bearer <token>`, `X-GitHub-Api-Version: 2022-11-28`):
1. `GET /repos/{repo}/contents/{path}` → `{content(base64), sha}`; 404 = archivo aún no existe.
2. Documento remoto: `{app:'finanzas', version:1, updatedAt, transactions, categories, budgets, wishlist, loans, settings}` (incluye borrados).
   `settings: {clave: {value, updatedAt}}` (solo `SYNCED_SETTINGS`; se fusiona por clave, gana el `updatedAt` mayor;
   empate con valores distintos → gana el remoto para converger; claves desconocidas se conservan).
   Las entidades salen de `SYNCED_STORES`. Un remoto sin `loans` (escrito por una versión anterior) se fusiona como
   lista vacía. Al reescribir se parte del documento remoto (`{...doc}`): las claves que esta versión no conoce se
   conservan, así ninguna diferencia de esquema entre versiones borra datos.
3. Fusión por `id` con last-write-wins por `updatedAt`; ganadores remotos → `bulkPut(..., {fromSync:true})`.
4. Si el resultado difiere del remoto → `PUT` con el `sha` leído (commit `sync: <dispositivo> <iso>`).
   Conflicto 409/422 (otro dispositivo escribió) → se repite el ciclo, máx. 3 intentos.
5. Los borrados con más de 90 días se podan del archivo remoto (se conservan localmente).

### analytics.js (funciones puras; `today` inyectable como 'YYYY-MM-DD')
```js
budgetsByCategory({budgets, planned?, month}) → Map<categoryId, {base, once, total}>
monthSummary({transactions, budgets, planned?, categories, month, today, warnPct?, loans?}) → {
  month, income, expense, net, savingsRate /*0..1|null*/, budgetTotal, budgetUsedPct,
  daysInMonth, daysElapsed, daysRemaining, monthProgress /*0..1*/, isCurrentMonth,
  projectedExpense, dailyAvgExpense, remainingBudget, dailyAllowance /*por día restante*/,
  pendingFixed /*fijos presupuestados sin pagar*/,
  pendingLoanPayments /*mes en curso: cuotas de préstamos recibidos sin pagar, sin contar lo ya reservado como fijo en pago-prestamo*/,
  freeDailyAllowance /*(remainingBudget − pendingFixed − pendingLoanPayments) / días restantes*/,
  byCategory: [{categoryId, name, icon, color, spent, budget, pct /*spent/budget|null*/,
                projected, status:'ok'|'warn'|'over'|'unbudgeted', count, shared, fixed, budgetBase, budgetOnce, onceOnly}],
  unbudgetedSpent, topExpenses:[tx]
}
dailySeries({transactions, budgets, planned?, month}) → [{date, expense, income, cumExpense, idealCum}]
monthlyTrend({transactions, endMonth, months=6}) → [{month, income, expense, net, savingsRate}]
categoryMonthlyMatrix({transactions, categories, endMonth, months=6}) → {months:[], rows:[{categoryId,name,color,values:[]}]}
weekdayPattern({transactions, month}) → [{weekday:0..6, label, total, count}]
wishlistPlan({wishlist, monthlySavingsCapacity, availableNow}) → [{...item, remaining, monthsToAfford|null, affordableNow, etaMonth|null}]
averageMonthlyNet({transactions, endMonth, months=3}) → number
loanStatus({loans, transactions, today}) → [{...loan, paid, balance, progress /*0..1*/, paymentsCount,
  lastPaymentDate, payments:[tx], nextDueDate|null, nextDueAmount, daysToDue|null /*<0 = cuota atrasada*/, overdue,
  paidThisMonth, installmentPendingThisMonth, estimatedPaymentsLeft|null}]
  // nextDueDate: cuota de este mes si está pendiente (aunque ya pasó su día); si no, el próximo día de pago
  // (recortado al mes) en o después de hoy y posterior al desembolso; sin día de pago = dueDate; nunca
  // después de dueDate; null si el saldo es 0 o está marcado como pagado.
  // installmentPendingThisMonth: min(cuota − pagado este mes, saldo); 0 si el préstamo empezó después del día de pago del mes.
usdAccount({moves, transactions, month?}) → {balanceCents, receivedCents, receivedCop, convertedCents, convertedCop,
  avgConvertRate, month:{receivedCents, receivedCop, convertedCents, convertedCop, avgConvertRate},
  rows /*más reciente primero, con balanceAfter*/}
  // Salario en dólares = ingreso COP con `usdCents` > 0 (amount = valor a la TRM del día): cuenta en el balance.
  // Store `usd`: {id, kind:'in'|'out'|'convert', cents, cop, feeCents, feeCop, expenseCategoryId|null, accountId|null, date, description};
  // ninguno es ingreso. `accountId` = cuenta en pesos del otro lado (null o ausente = Banco).
loansSummary(loanStatusList) → {owed, owedToMe, activeCount, pendingInstallmentsThisMonth /*solo recibidos*/,
  nextPayment:{loanId, person, date, amount}|null}
wishPlan({item, today}) → {active, monthly, startMonth, remaining, monthsNeeded|null, etaMonth|null,
  expectedSavedByNow|null, onTrack|null, diff /*ahorrado − esperado*/, done, started, schedule:[{month, amount, cumulative}]}
  // la cuota de cada mes cuenta en ese mes: 2.200.000 a 300.000 desde 2026-12 → 8 meses, etaMonth '2027-07'.
  // expectedSavedByNow incluye la cuota del mes en curso; onTrack = ahorrado ≥ esperado − una cuota.
wishPlansSummary(wishlist, {month?, today?}) → {totalMonthly, count}
  // con month: abono que toca ese mes (0 antes del inicio, última cuota parcial); sin month: suma de planMonthly
```

### alerts.js
```js
computeAlerts({summary, prevSummary, transactions, wishlist, settings, today, loanStatuses?}) →
  [{id, level:'danger'|'warning'|'info'|'success', icon, title, message, categoryId?, action?:{label, href}}]
// ordenadas danger > warning > info > success
// Préstamos (solo activos; acción → #/prestamos):
//   loan-overdue:{id}          danger: fecha límite vencida con saldo (recibido) · info "X te debe $Y" (hecho)
//   loan-due:{id}:{YYYY-MM}    cuota pendiente a ≤5 días o atrasada → warning; a ≤15 días → info (hechos: info a ≤5 días)
//   loan-done:{id}             success: saldo 0 pero sigue activo → sugerir "Marcar como pagado"
//   (la alerta allowance:{mes} de "libre por día" se retiró; monthSummary conserva dailyAllowance/freeDailyAllowance)
// Deseos con plan (requiere `today`):
//   wish-plan-behind:{id}      info: lo ahorrado va más de una cuota por debajo de lo esperado
```

### categorizer.js
```js
parseQuickEntry(text) → {amount:number|null, description:string}
  // "almuerzo 17000", "17k almuerzo", "taxi 35.000", "mercado 1,2m", "$50.000 café"
suggestCategory(description, {categories, transactions}) → {categoryId|null, confidence:0..1, source:'history'|'keyword'|null}
normalize(text) → string // minúsculas, sin tildes, sin números
```

## Plantillas y recurrentes (`js/recurring.js`)
Ajuste sincronizado `templates` (lista; LWW por clave como el resto de preferencias): `{id, name, type, amount, categoryId, description, quick, recurring, day, startMonth}`.
`quick` = botón de 1 toque en "Nuevo movimiento"; `recurring` = se registra solo cada mes desde el mes siguiente a `startMonth` (día recortado al fin de mes, retraso máx. 12 meses).
Id determinista `rec:<plantilla>:<YYYY-MM>` → idempotente entre dispositivos y un borrado no se regenera. `app.js` lo aplica al abrir, al volver a la app, tras cada
sincronización y al cambiar un movimiento.
**Pagado a mano:** si hay un recurrente de la misma categoría que toque ese mes, la hoja y la bandeja preguntan "¿Paga un recurrente?" (se propone solo si se
paga por adelantado y coincide el monto o la descripción). El movimiento guarda la repetición en `recurringId` y esta no se genera; si ya se
generó y nadie la tocó, se quita (`superseded`), y si el pago se borra, vuelve. No usa el id de la repetición porque la que genere otro
dispositivo lleva la fecha de vencimiento, más nueva, y lo pisaría al sincronizar.
"Nuevo movimiento": Gasto (coral) · Ingreso (verde) · Traslado (azul; incluye pasar dólares a pesos, que antes era "Divisa"). `Enter` guarda, `Esc` cierra, `Ctrl/Cmd+Enter` guarda y crea otro.

## Inicio, dólares y salud financiera (Fases 3-4)
- **Cuentas en pesos** (`ACCOUNTS` en model.js): Banco, Nequi y Efectivo. Cada movimiento y cada préstamo trae `accountId` (sin él, cuenta como Banco). Pasar plata entre cuentas es un movimiento `type: 'transfer'` (de `accountId` a `toAccountId`): mueve saldo, no es gasto ni ingreso, y presupuesto/análisis lo ignoran. Saldo inicial por cuenta: ajustes `openingBalance` (Banco), `openingNequi`, `openingCash`.
- `analytics.accountBalances` = saldo por cuenta y total; `analytics.liquidity` = COP disponibles (suma de las tres; antes «Balance disponible real»): saldo inicial + ingresos − gastos ± traslados ± préstamos + pesos de conversiones − pesos pagados al comprar dólares. Los pesos de OnTop entran y salen por la cuenta del movimiento (`accountId`; sin ella, Banco). Lo que vive en USD (salario con `usdCents`, gastos/fees con `usdMoveId`) no cuenta hasta convertirse.
- **OnTop como cuenta** (`ONTOP`/`WALLETS` en model.js): solo es una opción de la interfaz; **no** está en `ACCOUNTS`, que es la lista de
  cuentas en pesos que recorren los cálculos. `buildOntopRecord` traduce lo elegido al modelo de dólares: gasto = `usd` `out` con
  `expenseCategoryId` (y su gasto ligado en COP), ingreso = transacción con `usdCents`, OnTop → pesos = `convert`, pesos → OnTop = `in`
  con `cop`. Los traslados siguen en el store `usd`; `usdTransferRows` los muestra en Movimientos y Recientes como filas derivadas que no
  entran a ningún cálculo. `walletOf` es la cuenta para mostrar y filtrar; `accountOf`, la de los saldos. Con OnTop no se ofrecen
  plantillas ni repetición (son en pesos), y un movimiento en pesos ya guardado no se pasa a OnTop al editarlo.
- `analytics.usdPosition`: costo promedio ponderado = (salarios en pesos a la TRM + entradas con `cop` pagados) / USD correspondientes; ganancia no realizada = saldo × (tasa − costo). Tasa = `usdRate` (escrita a mano en Dólares) o TRM (`trm.effectiveRate`). Una entrada USD con `cop` > 0 es una compra; sin `cop` es saldo inicial sin costo conocido.
- `analytics.healthMetrics`: tasa de ahorro, meses de supervivencia (liquidez / gasto mensual promedio de hasta 3 meses cerrados) y categoría que más subió (≥ $10.000 y % mayor).
- `analytics.availableFunds` = `accountBalances` + OnTop a `effectiveRate` (tasa escrita a mano o TRM). Solo lo usa la tarjeta Disponible de Inicio, que marca el total como aproximado (≈). Sin tasa, el total es solo pesos, la tarjeta lo dice y OnTop muestra sus US$. `liquidity` sigue siendo solo pesos: lo usa Análisis → meses de supervivencia.
- Inicio: 3 KPI (Disponible, Flujo neto, Ejecución de presupuesto con marca del día) + Por pagar, Ahorro y Deudas. Estado vacío: "Registrar mi primer movimiento" y "Cargar datos de prueba" (`js/demo.js`: ids `demo-*`, ≈30 movimientos, 2 préstamos, 2 compras de dólares; banner "Borrar datos de prueba"; avisa si la sincronización está conectada).
- Préstamos: "Deudas (yo debo)" y "Cuentas por cobrar (me deben)"; "Registrar abono" crea el movimiento vinculado y el saldo se recalcula (saldo = total − Σ pagos vinculados).
- UI: `font-variant-numeric: tabular-nums` global, rellenos de botón AA (`--accent-fill`, `--danger-fill`, `--good-fill`, ≥ 4,5:1 con texto blanco), `pct()` con coma decimal.

## Movimientos desde el correo (`js/bancolombia.js`, `js/ontop.js`, `js/ui/mailinbox.js`, `docs/EMAIL.md`)
Funciones puras compartidas por la app y el script del workflow (Node, sin DOM):
```js
parseBancolombiaEmail(text) → {ok:true, kind:'qr'|'card'|'transfer'|'received', instrument:'account'|'debit'|'credit', amount, date, time,
  accountMask, destMask|null, merchant|null, llave|null, description}
  | {ok:false, reason:'unrecognized'|'ignored'|'bad-amount'|'bad-date'}     // 'ignored' = aviso que no es un movimiento y no menciona dinero
parseOntopEmail(text) → {ok:true, order, failed, usdCents, feeCents, cop|null, date, time, bank|null} | {ok:false, reason:'ignored'|'unrecognized'}
parseCopAmount(raw) → number|null          // "16,200.00" y "271.215,00"
emailToTransaction(parsed, {messageId, categories, transactions, accountMap}) → {ok:true, tx} | {ok:false, reason}
  // borrador con id `mail:<messageId>`, gasto en Banco, tags ['bancolombia', 'llave:…'|'comercio:…'|'cuenta:…'];
  // transferencia a una cuenta de `accountMap` (últimos dígitos → cuenta propia) = type 'transfer' Banco → esa cuenta;
  // categoría: última con la misma etiqueta → keywords del comercio → 'otros'. 'credit-card' no se propone.
classifyMail({id, from, authResults, text, receivedAt}) → {kind:'item', item} | {kind:'unrecognized', entry:{id, receivedAt, reason}}
senderAuthenticated(authResults, domain?)  // dmarc=pass o dkim=pass del dominio de Bancolombia (Authentication-Results de Gmail)
mergeInbox(prev, {items, unrecognized}, nowIso, keepDays=30) → {inbox, added, addedUnrecognized, changed}
  // un id antes no reconocido que ahora se entiende pasa a ítem; 'manual' lo bloquea; addedUnrecognized ignora ignored/credit-card/manual
  // ítems de OnTop: id `ontop-<orden>`; varios correos de una orden se unen y manda el estado del más reciente (`failed`)
inboxToTransactions(inbox, {existingIds, categories, transactions, usd, accountMap}) → {txs, skipped, matched, returned, adjust}
  // pendientes por confirmar: salta lo existente (incluso borrado) y lo que ya está a mano (mismo tipo, monto y fecha; cada uno tapa un correo)
  // recibido = ingreso (tags 'origen:…'); envío de OnTop = borrador {source:'ontop', type (null = sin banco: hay que elegir), usdCents, feeCents,
  // amount (0 = falta)…} para
  // buildOntopRecord. `sameSend` y `sameArrival` cruzan el correo de OnTop, el de Bancolombia y lo registrado a mano.
  // Lo anunciado por OnTop y lo que llega varía unos pesos: se cruzan con ≤ 100 (y ≤ 0,5 %) si llegó entre el día anterior y 3 días
  // después; el par más parecido gana. Mandan los pesos de Bancolombia: el pendiente los toma (`announced` = lo anunciado) y, si el
  // traslado ya estaba registrado con otro monto, `adjust` trae el aviso para corregirlo.
  // `returned`: envíos ya registrados que OnTop devolvió. Los ítems 'received' y 'ontop' llevan los pesos en `cop`, no en `amount`,
  // para que una versión anterior a la v32 los salte en vez de proponerlos como gasto.
inboxPathFor(syncPath) → 'bancolombia-pending.json' junto al archivo de datos
```
Flujo: el workflow (`tools/mail-ingest/`) lee Gmail por IMAP y escribe `bancolombia-pending.json`
(`{app:'finanzas-inbox', version:1, updatedAt, items:[…], unrecognized:[…]}`, sin cuerpos de correo) en `finanzas-data`.
`sync.js` lo lee **después** de traer lo remoto y lo guarda en el ajuste de dispositivo `mailInbox` (no se sincroniza ni va en
respaldos); un buzón ausente o dañado se ignora sin afectar el sync. `sync.onMailInbox(fn)` avisa a la app, que calcula
`state.data.mailPending` (`ui/mailinbox.pendingMail`) y abre la bandeja una vez por sesión sin interrumpir otra hoja; en Inicio queda
el aviso "N movimientos detectados · Revisar". **Registrar** guarda el movimiento (en `transactions` o, si pasa por OnTop, en `usd`) con el id del correo; **Descartar** lo guarda con
`deleted: true` (tumba): no reaparece, tampoco en otros dispositivos. El ajuste sincronizado `mailAccountMap` marca las cuentas propias.

## UX
- **Celular** (<1024px, diseñado para iPhone 13 Pro 390×844): barra de pestañas inferior con las 5 secciones
  (Inicio, Movimientos, Planificación, Patrimonio, Análisis); Ajustes va en el engranaje de la barra superior.
  botón flotante “+”, hoja de captura rápida (monto grande con teclado numérico, descripción con sugerencia de
  categoría, chips de categoría, gasto/ingreso, fecha = hoy). Áreas seguras con `env(safe-area-inset-*)`,
  campos ≥16px (iOS no hace zoom), áreas táctiles ≥44px, sin desplazamiento horizontal de la página (tablas
  anchas como el mapa categoría×mes se desplazan dentro de su contenedor).
- **Inicio**: Disponible (con saldo por cuenta, OnTop incluido), Flujo neto del mes y Ejecución de presupuesto
  (ver "Inicio, dólares y salud financiera"), Por pagar este mes (`pendingFixed + pendingLoanPayments`, desplegable con la lista:
  fijos con presupuesto > gastado y cuotas `installmentPendingThisMonth` de préstamos recibidos; la parte de
  "Pago de préstamos" ya cubierta por las cuotas no se repite, así la lista suma el total), Ahorro vs. meta y
  Deudas (solo con préstamos recibidos activos). Alertas: las 3 más graves + "Ver todas (N)". Categorías: 6 + "Ver todas".
- **Hojas** (`dialog.sheet`): encabezado y barra de acciones (`.sheet-actions`) fijos y cuerpo con desplazamiento;
  con teclado, `components.fitToKeyboard` ajusta la hoja al `visualViewport` (variables `--kb` y `--vvh`).
- **PC** (≥1024px): barra lateral, dashboard en grilla con más gráficas (diario acumulado vs
  presupuesto, donut por categoría, tendencia 6 meses, matriz categoría×mes, patrón por día de semana).
- Vistas (5 secciones): `#/` Inicio · `#/movimientos` · `#/planificacion?t=presupuesto|deseos` · `#/patrimonio?t=prestamos|dolares` · `#/analisis`; Ajustes `#/ajustes` (engranaje de la barra superior). Las rutas anteriores (`#/presupuesto`, `#/deseos`, `#/prestamos`, `#/dolares`, `#/mas`) se redirigen (`LEGACY` en `app.js`).
- **Barra superior**: selector de mes global (solo en Inicio, Movimientos, Presupuesto y Análisis), Modo privacidad (ojo, `Shift+P`; `setPrivacy` en `format.js` enmascara `money`/`moneyShort`/`usd` como ••••; se guarda en localStorage del dispositivo), estado de almacenamiento (botón Local/Sincronizar → `ui/storage.js`: uso de espacio, último respaldo, exportar/importar con validación y confirmación; punto rojo si el último .json tiene > 15 días) y Ajustes.
- Registro rápido (`openQuickAdd({data, tx?, prefill?})`): `prefill` = `{type, amount, description, categoryId, date, loanId, countMonth}`
  (lo usan "Lo compré" en Deseos y "Registrar pago" en Préstamos). Con la categoría `pago-prestamo`/`cobro-prestamo`
  aparece un selector opcional de préstamo (`loanId`); editar un movimiento conserva su `loanId`.
- Tema claro/oscuro automático. Español (Colombia), moneda COP sin decimales.
- **Guardado sin "Guardar"** (Ajustes → Preferencias y categorías, Presupuesto): `autoSave` (components.js) guarda
  400 ms después de la última tecla, al salir del campo y, sobre todo, al ocultarse la página
  (`visibilitychange → hidden`, `pagehide`): iOS no dispara `change`/`blur` al minimizar la app instalada.
  Mientras un campo de texto de la vista tiene el foco, `app.js` recarga datos pero no redibuja (en el celular
  reemplazar el campo cerraría el teclado); redibuja al salir del campo.
- **Botón de sincronización** (barra superior, celular y PC): "Local" (sin configurar → Ajustes), "Sincronizar"
  (con punto naranja si hay cambios sin enviar), "Sincronizando…", "✓ Sincronizado hh:mm", "⚠ Error" (toca → mensaje).
- Al arrancar se pide `navigator.storage.persist()` para que el navegador no borre IndexedDB.
- **Deseos**: cada tarjeta tiene Eliminar (con confirmación), Abonar, Plan de ahorro (calculadora: cuota ↔ meses,
  la cuota calculada se redondea hacia arriba a 10.000; mes de inicio; cronograma) y el avance real vs. esperado.
  En Presupuesto, el ahorro planeado = ingreso esperado − presupuesto − planes de deseos del mes.
