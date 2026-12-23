# Pagos detectados desde las notificaciones de Bancolombia

Cada vez que pagas con la tarjeta débito, con QR o haces una transferencia, Bancolombia manda un correo. Un workflow de
GitHub Actions lo lee de Gmail varias veces al día y la app te lo muestra para que lo confirmes. Costo: **$0**.

```
Gmail ──IMAP (solo lectura)──► Actions en finanzas-data ──► bancolombia-pending.json ──► app (al sincronizar) ──► bandeja ──► tú confirmas
```

**Nada se registra solo.** Al abrir la app (y cuando un sync trae pagos nuevos), lo primero que aparece es la hoja
**"Pagos detectados en Bancolombia"**: cada pago con su fecha y monto (los del correo), una descripción que puedes editar y su
categoría. Tocas **Registrar** (o **Registrar todos**), o **Descartar** si no quieres que cuente. **Después** la cierra; en Inicio
queda un aviso con **Revisar** para volver a abrirla.

- El workflow guarda **solo** monto, fecha, comercio o llave y últimos dígitos de las cuentas; el cuerpo del correo no se escribe ni se imprime.
- Registrar crea el movimiento con id `mail:<id del mensaje de Gmail>`: confirmar o descartar dos veces no duplica, y un pago descartado no vuelve.
- **Lo que ya registraste a mano no se pide otra vez:** si existe un movimiento tuyo con el mismo tipo, monto y fecha, ese pago se da por registrado.
- Descripción inicial: `QR a llave 0011…`, el comercio de la compra o `Transferencia a cuenta *9876…`. La categoría se toma del último
  movimiento con la misma llave, comercio o cuenta; si no hay, de las palabras clave del comercio; si no, "Otros".
- Todo sale de la cuenta **Banco**. Una transferencia a una cuenta tuya (por ejemplo Nequi) se propone como **traslado**, no como gasto:
  el ajuste `mailAccountMap` (últimos dígitos → cuenta, p. ej. `{"1234": "nequi"}`) dice cuáles son tuyas.
- Las compras con tarjeta de crédito no se proponen (no salen del banco: son deuda).
- Un aviso que no es un movimiento (como la inscripción de una cuenta de un tercero) se ignora. Un correo que el parser no entiende
  nunca se convierte en pago: el workflow termina en rojo y GitHub te avisa por correo. Pásale el texto a Claude para añadir el formato.
- El remitente se verifica con la autenticación de Gmail (DMARC o DKIM del dominio `notificacionesbancolombia.com`): un correo falso
  que diga "Bancolombia: Compraste…" no aparece en la bandeja.

## Puesta en marcha (una sola vez)

1. **Contraseña de aplicación de Gmail.** Activa la verificación en dos pasos y crea una en
   <https://myaccount.google.com/apppasswords>. Da lectura IMAP a *todo* el buzón (Google no permite limitarla):
   se guarda cifrada en GitHub Secrets y la revocas cuando quieras desde esa misma página.
2. **Secretos en `finanzas-data`** → *Settings → Secrets and variables → Actions → New repository secret*:
   `GMAIL_USER` (el correo de Gmail) y `GMAIL_APP_PASSWORD`.
3. **Archivos en `finanzas-data`** (copiados de `tools/mail-ingest/`):
   - `.github/workflows/bancolombia-inbox.yml`
   - `scripts/fetch-bancolombia.mjs`
4. **Prueba:** *Actions → bancolombia-inbox → Run workflow*. Debe terminar en verde y, si hubo pagos en los últimos 7 días,
   aparecer `bancolombia-pending.json` en el repo. Con la opción **diagnose** imprime, para los correos que no entiende, la frase
   con los números y nombres tapados (sirve para añadir formatos nuevos sin exponer datos).
5. En la app, toca **Sincronizar**: se abre la bandeja con los pagos detectados.

## Límites

- El cron pide una ejecución cada 30 minutos, pero GitHub retrasa y omite muchas: entre el 12 y el 23 de diciembre de 2026
  corrió unas 4 veces al día (mediana de 6 horas entre ejecuciones, máximo 21). Para verlos ya: *Actions → Run workflow*.
- Cada ejecución dura menos de 1 minuto y se cobra como 1: unos 120 de los 2.000 min/mes gratis de los repos privados
  (si GitHub cumpliera todas las programadas serían cerca de 1.500).
- El workflow mira los últimos 7 días de correo (`LOOKBACK_DAYS`); si no corre durante más tiempo, se pierden esos pagos.
- La app trae el buzón **al sincronizar**, así que necesita abrirse (o estar en segundo plano) para ver los pagos nuevos.
- Se entienden pagos con QR, compras con tarjeta débito y transferencias. Retiros y dinero recibido se añaden cuando haya un correo
  de ejemplo.
