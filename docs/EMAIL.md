# Gastos automáticos desde las notificaciones de Bancolombia

Cada vez que pagas con la tarjeta débito o con QR, Bancolombia manda un correo. Un workflow de GitHub Actions
lo lee de Gmail cada 30 minutos y la app crea el gasto sola al sincronizar. Costo: **$0**.

```
Gmail ──IMAP (solo lectura)──► Actions en finanzas-data ──► bancolombia-inbox.json ──► app (al sincronizar) ──► gasto
```

- El workflow guarda **solo** monto, fecha, comercio o llave y últimos dígitos de la cuenta; el cuerpo del correo
  no se escribe ni se imprime.
- La app crea el gasto con id `mail:<id del mensaje de Gmail>`: importar dos veces no duplica, y si lo borras no vuelve.
- La descripción sale del correo (`QR a llave 0011…` o el comercio); edítala cuando quieras. La categoría se toma del último
  gasto con la misma llave o comercio; si no hay, de las palabras clave del comercio; si no, "Otros".
- Todo va a la cuenta **Banco**. Las compras con tarjeta de crédito no se registran (no salen del banco: son deuda).
- Un correo que el parser no entiende nunca se convierte en gasto: el workflow termina en rojo y GitHub te avisa por correo.
  Pásale el texto a Claude para añadir el formato.
- El remitente se verifica con la autenticación de Gmail (DMARC o DKIM del dominio `notificacionesbancolombia.com`):
  un correo falso que diga "Bancolombia: Compraste…" no entra.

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
   aparecer `bancolombia-inbox.json` en el repo.
5. En la app, toca **Sincronizar**: aparece el aviso "N gastos nuevos desde Bancolombia".

## Límites

- GitHub puede retrasar un cron entre 5 y 15 minutos. Con 30 minutos se usan ~1.500 de los 2.000 min/mes gratis de los
  repos privados; si te quedas corto, cambia el cron a cada hora.
- El workflow mira los últimos 7 días de correo (`LOOKBACK_DAYS`); si no corre durante más tiempo, se pierden esos pagos.
- La app importa **al sincronizar**, así que necesita abrirse (o estar en segundo plano) para traer los gastos.
- Solo se entienden pagos con QR y compras con tarjeta débito. Transferencias, retiros y dinero recibido se añaden
  cuando haya un correo de ejemplo.
