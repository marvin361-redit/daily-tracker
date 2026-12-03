# Plan de rediseño premium

> Leer este archivo al empezar cada sesión nueva. Una fase se marca como
> HECHA solo cuando Marvin la aprueba.

## Reglas fijas

- Rama `rediseno-premium`, nunca `main`. Solo localStorage/harness, nunca
  el Supabase real. No cambiar la forma de ninguna clave de datos.
- Estilo Apple monocromático. Tema claro/oscuro según el sistema por
  defecto, o elegido en el menú (Sistema / Claro / Oscuro), guardado por
  dispositivo en localStorage "ui-theme" (nunca en Supabase). Vidrio solo
  en barra superior, menú, modales y FAB.
- Cero emojis: solo íconos de línea del sprite (trazo 1.75, `currentColor`).
- Verde y rojo apagados solo para dinero; rojo también en errores y borrar.
- Excepción de color: la llama de la racha (vista Hoy) es lo único con
  naranja/dorado en todo el sistema. Nada más usa esos tonos.
- En cada fase: subir `CACHE_NAME`, agregar archivos nuevos a `APP_SHELL`,
  commit, capturas a 390 y 1280 en claro y oscuro, y esperar el OK.

## Fases

1. **Sistema visual** — HECHA.
2. **Navegación** — HECHA. Menú hamburguesa con vidrio, íconos del
   sprite, animación suave y sección activa marcada. En pantallas de más de
   1024px, barra lateral fija en vez de hamburguesa.
3. **Movimiento rápido** — HECHA (con diálogo centrado en desktop). El modal "Gasto rápido" pasa a
   "Movimiento rápido" con selector segmentado Gasto / Ingreso estilo iOS.
   Las categorías cambian según el tipo (`fin-cat-expense` o
   `fin-cat-income`). Reusar `saveFinTx()` con type `'expense'` o
   `'income'`. `#quick-expense` sigue funcionando y se agrega
   `#quick-income`.
4. **Reportes** — HECHA. Sección nueva con Chart.js en monocromo
   (verde/rojo solo en dinero), filtro semana / mes / 3 meses / año, y
   estados vacíos:
   - Finanzas: ingresos vs gastos por mes, gasto por categoría, balance
     acumulado.
   - Hábitos: cumplimiento semanal y mapa de calor anual tipo GitHub.
   - Inglés: horas por semana.
   - Horario: % de bloques cumplidos por semana.
5. **Pulido** — HECHA. Revisar todas las secciones, contraste en ambos
   temas, toques de 44px, safe areas de iPhone, y que nada se rompa con 0
   datos.

## Features después del rediseño

- **Racha con llama** (rama `racha-llama`) — HECHA. Arriba de la
  lista de Hoy. Un día cuenta con dayPct ≥ 75; racha = días seguidos desde
  ayer hacia atrás, más hoy si ya pasó el 75%. Se calcula de `logs`, sin
  claves nuevas en Supabase; solo `streak-ignited-date` en localStorage
  (encendido animado una vez por día). Hitos 7, 30, 100 y 365. La racha
  de Analíticas usa la misma función (`computeStreak`).
- **Metas** (rama `metas`) — HECHA. Sección nueva en
  el menú (ícono bandera). Clave nueva `goals` vía `guardedSave`/`safeGet`
  (cola de reintentos), cargada en `loadData()`, reseteada en
  `handleSignOut()` y en `BACKUP_KEYS`. Cada meta: `{ id, title, scope:
  day|week|month|year, start, end, done, doneAt, steps: [{ id, text, done
  }], createdAt }`. Filtro segmentado Día / Semana / Mes / Año; resumen
  "N de M metas de la semana" (metas cuyo rango toca el período actual).
  Alta y edición en un modal con alcance segmentado que autocompleta las
  fechas (editables; fin ≥ inicio). Tarjetas con casilla grande, rango,
  tiempo restante (vencidas en rojo) y barra de progreso (pasos, o tiempo
  transcurrido si no hay pasos). Completar todos los pasos cierra la meta y
  desmarcar uno la reabre. Pendientes por fin más cercano; "Hechas (N)"
  plegable, atenuadas y tachadas. Tick con animación (escala + trazo) y
  Deshacer en el toast por 4 s. Código en `goals.js`.
- **Notificaciones push** (rama `notificaciones`) — HECHA. Web Push
  en la PWA (iOS 16.4+ instalada). Sección nueva "Ajustes" en el menú
  (ícono de deslizadores) con la tarjeta Notificaciones: interruptor
  general, uno por tipo con su hora (Hábitos 21:00, Llama 20:00, Gastos
  21:30, Metas 08:00, Horario N min antes —apagado por defecto—, Revisión
  semanal y Respaldo los domingos 19:00/19:05), "Activar notificaciones",
  "Enviar prueba" y aviso de instalar desde Safari en iOS. Clave nueva
  `notif-prefs` (`guardedSave`, en `BACKUP_KEYS`, reseteada al cerrar
  sesión): `{ enabled, tz, types: { id: { on, time } | schedule: { on,
  lead } } }`. Suscripciones en la tabla `push_subscriptions` (RLS por
  usuario); al cerrar sesión se borra la del dispositivo. Edge Function
  `send-reminders` (cron cada 5 min con pg_cron + pg_net, hora
  America/La_Paz, `notif_log` para no repetir avisos en el día). Los avisos
  abren la sección con `#hoy`, `#metas`, `#quick-expense`, etc. Código en
  `notifications.js` y `supabase/`. Pasos de despliegue en
  `NOTIFICACIONES_SETUP.md`; la clave VAPID privada y el secreto del cron
  están fuera del repo.
- **Logo anillo** (rama `logo-anillo`) — HECHA. Íconos nuevos
  (`icon-192/512.png`, `apple-touch-icon.png`, `favicon.png`) y `logo.svg`
  (pista tenue + arco del 80%, `currentColor`). Manifest con
  `background_color`/`theme_color` #000000. Anillo inline (clases
  `logo-ring` / `lr-*`, no confundir con `.ring` de los anillos de
  progreso) en tres lugares: pantalla de carga (96px, pista en fade + arco
  dibujado en 1,1 s; si los datos tardan, gira suave; `hideSplash()` en
  app.js la saca cuando termina la carga o se sabe que va el login, pero
  no antes de que el arco termine de dibujarse (~1,2 s), tope 10 s), login (56px, se dibuja una vez cada vez que aparece) y encabezado
  (20px, estático). Solo stroke-dashoffset, transform y opacity; con
  prefers-reduced-motion, anillo completo sin animación.
