# Tunjo

App personal de finanzas para registrar gastos e ingresos en segundos y ver analíticas y alertas accionables.
Funciona en el celular (instalable como app) y en el PC (dashboard con más gráficas). Costo: **$0**.

- **Sin servidor:** HTML + CSS + JavaScript, sin frameworks ni build. Se publica en GitHub Pages.
- **Offline-first:** los datos viven en el navegador (IndexedDB); la app abre al instante y funciona sin internet.
- **Sincronización opcional PC ↔ celular:** un archivo JSON en un repositorio **privado** de GitHub
  (ver [docs/SYNC.md](docs/SYNC.md)).

**El nombre y el logo.** *Tunjo* es el nombre de las figuras votivas de oro de los muiscas, las que se guardan en el Museo del Oro:
oro, ahorro y herencia colombiana en una palabra corta. El logo es una moneda de oro con una **T** en negativo, con su grosor
y su anillo grabado; la idea es una sola (moneda = inicial) y se lee igual a 16 px que a 512. El nombre solo es de la app: el
repositorio sigue llamándose `finanzas-app` para no romper la dirección publicada ni la sincronización.

## Qué hace

| Vista | Para qué |
|---|---|
| Inicio | Próximos pagos (15 días, incluidos los periódicos en dólares), sueldo del mes (llegó, gastado, fijos por pagar y libre), cuadrar saldos, disponible por cuenta (Banco, Nequi, Efectivo y OnTop en US$ con su equivalente en pesos), flujo neto del mes, ejecución del presupuesto, lo que falta pagar este mes, ahorro, deudas, las 3 alertas principales y avance por categoría |
| Movimientos | Lista por día, filtros, edición, exportar CSV |
| Planificación → Presupuesto | Presupuesto mensual por categoría, copiar del mes anterior y gastos de «Solo este mes» (se planean hasta 12 meses adelante) |
| Planificación → Deseos | Lista de compras deseadas, plan de ahorro mensual por deseo (calculadora), abonos y avance vs. plan |
| Patrimonio → Préstamos | Lo que te prestaron y lo que prestaste: saldo, cuotas, próximo pago, historial de pagos |
| Patrimonio → Dólares | Saldo en dólares de OnTop (valorado a la TRM oficial), salario recibido (cuenta como ingreso en pesos), conversiones con su tasa real, entradas y salidas |
| Análisis | Tendencia de 6 meses, categoría × mes, patrón semanal, gastos sin presupuesto |
| Ajustes | Sincronización, metas, categorías, respaldo/importación (los cambios se guardan solos) |

Hay cinco secciones (Inicio, Movimientos, Planificación, Patrimonio y Análisis): en el celular en la barra inferior y en el PC en la barra lateral. Ajustes se abre con el engranaje de la barra superior.

**Registro rápido:** botón **+** (o tecla **N** en el PC). Escribe `almuerzo 17000`, `taxi 35k` o
`mercado 1,2m`: la app separa el monto y sugiere la categoría según tu historial.

**Pagar por adelantado:** registra el movimiento con su fecha real y en *Cuenta para* elige el mes al que pertenece. Los saldos
cambian en la fecha real; presupuesto, flujo del mes y análisis lo suman en el mes elegido. Si adelantas gastos con un sueldo que
también es de ese mes, marca los dos: si marcas solo uno, el ahorro de ambos meses queda torcido.

Al registrar un gasto nuevo la app propone el mes: el segundo pago de un mismo fijo pasa al siguiente y, cuando ya llegó el
sueldo del mes siguiente, los demás gastos también (los fijos no). Se cambia en *Cuenta para*. Para mover varios ya guardados:
*Movimientos → Seleccionar*.

**Desde el correo:** los pagos y abonos de Bancolombia y los envíos de OnTop se detectan tres veces al día y quedan en una bandeja
para confirmarlos (ver [docs/EMAIL.md](docs/EMAIL.md)).

**Alertas:** categoría pasada de presupuesto, ritmo que la hará pasarse (con tope diario sugerido),
proyección del mes, gasto sin presupuesto, gastos inusualmente grandes, picos frente al mes anterior,
tasa de ahorro frente a tu meta, ingresos sin registrar, deseos que ya puedes comprar, cuotas de
préstamos próximas o atrasadas, préstamos vencidos y planes de ahorro de deseos atrasados.

**Sincronizar:** el botón de la barra superior sincroniza al tocarlo y muestra el estado (un punto naranja
indica cambios sin enviar). La app también sincroniza sola 1,5 s después de cada cambio y de inmediato al
minimizarla. Las preferencias (ingreso esperado, metas…) viajan entre dispositivos; el tema y el token no.

**Préstamos:** recibir un préstamo no cuenta como ingreso (ni prestar como gasto); solo los pagos se
registran, como gasto en *Pago de préstamos* o ingreso en *Cobro de préstamos*, vinculados al préstamo.
Las cuotas pendientes del mes aparecen en *Por pagar este mes* de Inicio. Se llega desde **Patrimonio** o la tarjeta *Deudas* de Inicio.

## Usarla

- **En línea:** abre la URL de GitHub Pages; en el celular usa *Agregar a pantalla de inicio*.
- **En local:** `python -m http.server 8000` en esta carpeta y abre <http://localhost:8000>.
- **Pruebas:** con el servidor local abre <http://localhost:8000/tests/tests.html>.

## Privacidad

Este repositorio es público y **no contiene datos financieros**. Los datos reales viven en tu
navegador y, si activas la sincronización, en tu repositorio privado. La carpeta `private/` está
excluida de git.

## Publicar cambios

Al cambiar archivos de la app, sube `VERSION` en `sw.js` para que los dispositivos descarguen la
versión nueva. Arquitectura y contratos entre módulos: [ARCHITECTURE.md](ARCHITECTURE.md).

**Dólares (OnTop):** OnTop aparece como una cuenta más en *Nuevo movimiento*. Un **traslado** entre OnTop y Banco, Nequi o Efectivo
pide los dólares y los pesos y muestra la tasa; un **gasto** pagado con OnTop descuenta los dólares y cuenta en pesos en el presupuesto.
El salario cuenta como ingreso el día que llega a OnTop, valorado en pesos a la TRM de
ese día (se calcula solo y se puede corregir), así el balance del mes y el ahorro reflejan lo ganado aunque los
dólares sigan sin convertir. Convertir a pesos no suma otro ingreso: solo cambia de bolsillo y guarda los pesos
que llegaron para mostrar la tasa real (con la comisión de OnTop). Las entradas que no son ingreso (el saldo que
ya tenías) y las salidas (comisiones, retiros) solo mueven el saldo en dólares. La TRM viene de datos.gov.co.
