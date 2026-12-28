# Movimientos detectados en los correos de Bancolombia y OnTop

Cada vez que pagas con la tarjeta débito, con QR, haces una transferencia o recibes plata, Bancolombia manda un correo; OnTop
manda otro por cada envío. Un workflow de GitHub Actions los lee de Gmail tres veces al día y la app te los muestra para que los confirmes. Costo: **$0**.

```
Gmail ──IMAP (solo lectura)──► Actions en finanzas-data ──► bancolombia-pending.json ──► app (al sincronizar) ──► bandeja ──► tú confirmas
```

**Nada se registra solo.** Al abrir la app (y cuando un sync trae pagos nuevos), lo primero que aparece es la hoja
**"Movimientos detectados en tu correo"**: cada uno con su fecha y monto (los del correo), una descripción que puedes editar y su
categoría. Tocas **Registrar** (o **Registrar todos**), o **Descartar** si no quieres que cuente. **Después** la cierra; en Inicio
queda un aviso con **Revisar** para volver a abrirla.

- El workflow guarda **solo** monto, fecha, comercio o llave, últimos dígitos de las cuentas y, en OnTop, orden y banco destino (no el titular); el cuerpo del correo no se escribe ni se imprime.
- Registrar crea el movimiento con id `mail:<id del mensaje de Gmail>`: confirmar o descartar dos veces no duplica, y un pago descartado no vuelve.
- **Lo que ya registraste a mano no se pide otra vez:** si existe un movimiento tuyo con el mismo tipo, monto y fecha, ese pago se da por registrado.
- Descripción inicial: el nombre que le diste la última vez a esa llave o cuenta; si es nueva, `QR a llave 0011…` o
  `Transferencia a cuenta *9876…`. En compras, el comercio. La categoría se toma del último
  movimiento con la misma llave, comercio o cuenta; si no hay, de las palabras clave del comercio; si no, "Otros".
- Los pagos salen de la cuenta **Banco**. Una transferencia a una cuenta tuya (por ejemplo Nequi) se propone como **traslado**, no como gasto:
  el ajuste `mailAccountMap` (últimos dígitos → cuenta, p. ej. `{"1234": "nequi"}`) dice cuáles son tuyas.
- Las compras con tarjeta de crédito no se proponen (no salen del banco: son deuda).
- Un aviso de seguridad (cambio de clave, actualización de datos, inscripción a un servicio o de una cuenta de un tercero) se ignora,
  salvo que el correo mencione dinero.
- **"Run failed":** un correo que el parser no entiende nunca se convierte en movimiento. El workflow guarda lo demás y termina en
  rojo a propósito, y GitHub te avisa por correo (una sola vez por correo). Pásale el texto a Claude para añadir el formato.
- El remitente se verifica con la autenticación de Gmail (DMARC o DKIM de `notificacionesbancolombia.com` o `getontop.com`): un correo
  falso que diga "Bancolombia: Compraste…" no aparece en la bandeja.

### Plata recibida en Bancolombia

"Recibiste un … por $ …" se propone como **ingreso**. Si en realidad eran tus dólares de OnTop, elige **Traslado desde OnTop** y escribe
los US$ que salieron: así no se cuenta otra vez como ingreso (la app recuerda la elección para ese origen en ese dispositivo).
No se pregunta si ya hay un ingreso tuyo o un traslado al Banco con el mismo monto y fecha, ni si coincide con un traslado de OnTop al
Banco, registrado o pendiente: mismos pesos (±1) con hasta 5 días de diferencia.

### Envíos de OnTop

- Se leen los correos de `notifications@getontop.com` que traen "Amount sent". Varios correos con la misma orden son un solo envío.
- A **Bancolombia** se propone como traslado OnTop → Banco; a otro banco, como **gasto pagado con OnTop** (puede ser de otra
  persona). Si el correo no dice el banco (envío a una llave), tienes que elegir qué fue y escribir los pesos: sin eso no se registra,
  tampoco con **Registrar todos**. En la tarjeta se cambia: traslado a Banco, Nequi o Efectivo, o gasto.
- De OnTop sale exactamente lo enviado; la comisión va incluida y se registra como gasto en *Comisiones OnTop*. Si el correo no trae los
  pesos, los escribes al confirmar.
- Cada tarjeta trae *Cuenta para*: si el pago es de otro mes, elígelo ahí; la fecha sigue siendo la del correo.
- El monto de un traslado al Banco es el que dice Bancolombia, que puede variar unos pesos frente al que anuncia OnTop. Si ya lo
  habías registrado con otro monto, la bandeja ofrece ajustarlo.
- Si OnTop avisa que el envío falló, el pendiente desaparece. Si ya lo habías registrado, la bandeja ofrece quitarlo.
- No se propone si ya registraste a mano ese envío: mismos dólares con hasta 3 días de diferencia, o mismos pesos (±1) con hasta 5.
- Los demás correos de OnTop (seguridad, publicidad, soporte) se ignoran y no quedan anotados. Solo hay alarma si uno trae
  "Amount sent" y no se puede leer.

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

- El cron corre tres veces al día, a las 7:23, 13:23 y 20:23 de Colombia (`23 1,12,18 * * *` en UTC); GitHub puede retrasarlo varias horas. Lo que pagues
  después sale en la siguiente corrida. Para verlo ya: *Actions → Run workflow*.
- Cada ejecución dura menos de 1 minuto y se cobra como 1: unos 90 de los 2.000 min/mes gratis de los repos privados.
- Cada corrida relee los últimos 7 días de correo (`LOOKBACK_DAYS`) y lo ya visto no se repite: puede atrasarse o fallar varios días
  seguidos sin perder nada. Si no corre durante más de 7 días, se pierden los más viejos.
- La app trae el buzón **al sincronizar**, así que necesita abrirse (o estar en segundo plano) para ver los pagos nuevos.
- De Bancolombia se entienden pagos con QR, compras con tarjeta débito, transferencias y plata recibida ("Recibiste un … por $ …").
  Los retiros se añaden cuando haya un correo de ejemplo.
