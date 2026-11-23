# Finanzas

App personal para registrar gastos e ingresos en segundos y ver analíticas y alertas accionables.
Funciona en el celular (instalable como app) y en el PC (dashboard con más gráficas). Costo: **$0**.

- **Sin servidor:** HTML + CSS + JavaScript, sin frameworks ni build. Se publica en GitHub Pages.
- **Offline-first:** los datos viven en el navegador (IndexedDB); la app abre al instante y funciona sin internet.
- **Sincronización opcional PC ↔ celular:** un archivo JSON en un repositorio **privado** de GitHub
  (ver [docs/SYNC.md](docs/SYNC.md)).

## Qué hace

| Vista | Para qué |
|---|---|
| Inicio | Libre por día, gastado vs. presupuesto, ritmo del mes, alertas, avance por categoría |
| Movimientos | Lista por día, filtros, edición, exportar CSV |
| Presupuesto | Presupuesto mensual por categoría, copiar del mes anterior |
| Deseos | Lista de compras deseadas, plan de ahorro mensual por deseo (calculadora), abonos y avance vs. plan |
| Préstamos | Lo que te prestaron y lo que prestaste: saldo, cuotas, próximo pago, historial de pagos |
| Análisis | Tendencia de 6 meses, categoría × mes, patrón semanal, gastos sin presupuesto |
| Ajustes | Sincronización, metas, categorías, respaldo/importación (los cambios se guardan solos) |

**Registro rápido:** botón **+** (o tecla **N** en el PC). Escribe `almuerzo 17000`, `taxi 35k` o
`mercado 1,2m`: la app separa el monto y sugiere la categoría según tu historial.

**Alertas:** categoría pasada de presupuesto, ritmo que la hará pasarse (con tope diario sugerido),
proyección del mes, gasto sin presupuesto, gastos inusualmente grandes, picos frente al mes anterior,
tasa de ahorro frente a tu meta, ingresos sin registrar, deseos que ya puedes comprar, cuotas de
préstamos próximas o atrasadas, préstamos vencidos y planes de ahorro de deseos atrasados.

**Sincronizar:** el botón de la barra superior sincroniza al tocarlo y muestra el estado (un punto naranja
indica cambios sin enviar). La app también sincroniza sola 1,5 s después de cada cambio y de inmediato al
minimizarla. Las preferencias (ingreso esperado, metas…) viajan entre dispositivos; el tema y el token no.

**Préstamos:** recibir un préstamo no cuenta como ingreso (ni prestar como gasto); solo los pagos se
registran, como gasto en *Pago de préstamos* o ingreso en *Cobro de préstamos*, vinculados al préstamo.
Las cuotas pendientes del mes se descuentan del *Libre por día*. En el celular se llega desde Inicio o Ajustes.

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
