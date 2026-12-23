# Sincronización entre PC y celular

La app guarda todo en el dispositivo (funciona sin internet). Para tener los mismos datos en el PC y
en el celular, cada dispositivo sincroniza con un archivo `finanzas.json` en un **repositorio privado
de GitHub**. No hay servidor propio y el costo es $0.

Cada sincronización que cambia algo queda como un commit: tienes historial y puedes recuperar
cualquier versión anterior desde GitHub.

## 1. Crear el repositorio privado (una sola vez)

1. Entra a <https://github.com/new>.
2. Nombre: `finanzas-data`.
3. Visibilidad: **Private** (obligatorio: la app se niega a usar un repositorio público).
4. Crear. No hace falta agregar archivos; la app crea `finanzas.json` en la primera sincronización.

## 2. Crear el token (una sola vez)

1. Entra a <https://github.com/settings/personal-access-tokens/new> (*Fine-grained token*).
2. Nombre: `finanzas-app`. Expiración: **1 año** (GitHub propone 30 días: cámbialo, y pon un recordatorio para renovarlo).
3. *Repository access* → **Only select repositories** → elige solo `finanzas-data`.
4. *Permissions* → *Repository permissions* → **Contents: Read and write**. Nada más.
5. *Generate token* y cópialo (empieza por `github_pat_`). GitHub no lo vuelve a mostrar; si lo
   pierdes, genera otro.

## 3. Configurar cada dispositivo

En la app: **Ajustes → Sincronización**

- Repositorio: `tu-usuario/finanzas-data`
- Token: el que copiaste
- Probar conexión → debe decir *Conexión correcta … (privado)*. Luego Guardar.

Repite en el otro dispositivo con el mismo repositorio y token. Desde ahí la app sincroniza sola:
al abrirla, al recuperar internet, al volver a la pestaña, 1,5 s después de cada cambio y de inmediato al
minimizarla. También puedes tocar el botón de sincronización de la barra superior.

## 4. Cargar los datos del Excel (una sola vez, en un solo dispositivo)

```
python private/scripts/excel_to_seed.py
```

Genera `private/seed.json` (la carpeta `private/` no se sube a git). Impórtalo en
**Ajustes → Importar**; la sincronización lo lleva al otro dispositivo. Importarlo dos veces no
duplica nada.

## Seguridad

- El token se guarda **solo en este dispositivo** (IndexedDB del navegador). No va en el código, ni en
  los respaldos exportados, ni en el repositorio.
- El token solo puede leer y escribir el contenido de `finanzas-data`; no toca tus otros repositorios.
- El repositorio del **código** de la app es público (GitHub Pages) y no contiene datos personales.
  Los datos viven únicamente en `finanzas-data`, que es privado.
- **Si pierdes un dispositivo:** revoca el token en <https://github.com/settings/personal-access-tokens>,
  crea uno nuevo y configúralo en los dispositivos que sigues usando.
- **No publiques otros sitios de GitHub Pages en la misma cuenta.** Todo lo que se sirve en
  `jonathandi.github.io/…` comparte origen con la app: cualquier otra página publicada ahí podría leer
  el IndexedDB de este navegador (datos y token). Si algún día necesitas otro sitio Pages, publícalo
  desde otra cuenta o mueve la app a un subdominio propio.
- El historial del repositorio de datos es permanente: borrar un movimiento en la app no lo quita
  de los commits anteriores.

## Cómo resuelve conflictos

Cada registro tiene una fecha de última modificación: si el mismo movimiento se editó en los dos
dispositivos, gana la edición más reciente. Si los dos sincronizan al mismo tiempo, el segundo detecta
que el archivo cambió y vuelve a fusionar (hasta 3 intentos). Los borrados se recuerdan 90 días en el
archivo remoto para propagarse; un dispositivo que pase más de 90 días sin sincronizar podría
reintroducir algo borrado.

Las preferencias (ingreso mensual esperado, meta de ahorro, umbrales de alerta…) también se sincronizan,
cada una por separado: gana el último cambio de cada preferencia. El tema, el repositorio y el token son de
cada dispositivo.

## Límites

Gratis. La API de GitHub permite 5.000 peticiones por hora por token; cada sincronización usa 1 o 2.
Si alguna vez aparece *"GitHub limitó las peticiones"*, espera unos minutos.
