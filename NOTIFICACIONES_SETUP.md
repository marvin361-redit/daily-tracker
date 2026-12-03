# Notificaciones push: puesta en marcha en Supabase

**Estado (3 dic 2026): desplegado con `npx supabase` (CLI 3.5.0).** Ya están
hechos los pasos 1 a 6: tablas, extensiones, secretos, función, Vault y
cron. Falta solo el paso 7: probar en el iPhone. Los pasos siguen acá por si
hay que rehacer algo a mano desde el panel (proyecto `skcfxkloayjxxpqxqmlq`).
Al desplegar, `VAPID_SUBJECT` quedó como `https://skcfxkloayjxxpqxqmlq.supabase.co`.

Los valores secretos **no están en el repo**. Están en este archivo, fuera
del repo:

```
C:\Users\Marvin Dior\daily-tracker-secretos-notificaciones.txt
```

Tiene `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `CRON_SECRET`. Guardalo en tu
gestor de contraseñas y después podés borrarlo. Si alguna vez se filtra la
privada: generá un par nuevo, cambiá la pública en `supabase-config.js` y en
los secretos, y cada dispositivo tiene que tocar "Activar notificaciones" de
nuevo.

---

## 1. Crear las tablas

**SQL Editor → New query**: pegá todo el contenido de
`supabase/migrations/20261203000000_notificaciones.sql` y tocá **Run**.

Crea `push_subscriptions` (con RLS: cada usuario solo ve y escribe las suyas)
y `notif_log` (RLS sin políticas: solo la Edge Function con la service role
puede usarla).

## 2. Activar extensiones

**Database → Extensions**: buscá y activá **pg_cron** y **pg_net**.
(Vault ya viene activo; si no, activá también **supabase_vault**.)

## 3. Cargar los secretos de la función

**Edge Functions → Secrets** (o *Project Settings → Edge Functions*). Agregá
estos cuatro:

| Nombre              | Valor                                              |
|---------------------|----------------------------------------------------|
| `VAPID_PUBLIC_KEY`  | el del archivo de secretos                         |
| `VAPID_PRIVATE_KEY` | el del archivo de secretos                         |
| `VAPID_SUBJECT`     | `mailto:` + tu correo (ej. `mailto:vos@gmail.com`) |
| `CRON_SECRET`       | el del archivo de secretos                         |

La service role key **no hace falta cargarla**: Supabase ya le da a cada Edge
Function `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` como secretos propios
(no se pueden crear a mano nombres que empiecen con `SUPABASE_`). Nunca va en
el cliente ni en el repo.

## 4. Crear la Edge Function

**Edge Functions → Deploy a new function → Via Editor**.

- Nombre: `send-reminders` (exacto: la app y el cron la llaman así).
- Borrá el código de ejemplo y pegá todo
  `supabase/functions/send-reminders/index.ts`.
- **Deploy function**.
- En los ajustes de la función dejá **Verify JWT / Enforce JWT verification
  activado** (es lo que viene por defecto). El cron pasa con la anon key y la
  app con tu sesión; la función además revisa `CRON_SECRET` o tu usuario.

## 5. Guardar el secreto del cron en Vault

**SQL Editor → New query**. Reemplazá `PEGAR_CRON_SECRET` por el valor de
`CRON_SECRET` del archivo y tocá **Run**:

```sql
select vault.create_secret('PEGAR_CRON_SECRET', 'notif_cron_secret');
```

(Si después lo cambiás: `select vault.update_secret((select id from vault.secrets where name = 'notif_cron_secret'), 'NUEVO_VALOR');`
y actualizá también el secreto `CRON_SECRET` de la función.)

## 6. Programar el cron cada 5 minutos

**SQL Editor → New query**: pegá todo `supabase/cron_send_reminders.sql` y
**Run**. Crea el job `send-reminders-every-5-min` (`*/5 * * * *`) que llama a
la función con `pg_net`.

## 7. Probar

1. Publicá la app con estos cambios (después del merge) y abrila en el
   iPhone **desde el ícono de inicio** (iOS 16.4+; en Safari normal no hay
   push: la app muestra el aviso para instalarla).
2. Iniciá sesión → menú → **Ajustes** → **Activar notificaciones** → Permitir.
3. **Enviar prueba**: tiene que llegar "Notificación de prueba" en segundos.
   Eso prueba claves VAPID + suscripción + función de punta a punta.
4. Para probar un aviso programado: poné la hora de "Gastos" 2–3 minutos más
   adelante en un día sin movimientos y esperá a la siguiente corrida.

## 8. Si algo no llega

- **Logs de la función**: Edge Functions → `send-reminders` → Logs.
- **¿Corre el cron?**
  ```sql
  select status, return_message, start_time
  from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'send-reminders-every-5-min')
  order by start_time desc limit 10;
  ```
- **¿Qué respondió la función?** (`users`, `sent`, `removed`)
  ```sql
  select created, status_code, content from net._http_response order by created desc limit 10;
  ```
- **¿Está suscrito el dispositivo?**
  ```sql
  select user_id, left(endpoint, 60) as endpoint, created_at from public.push_subscriptions;
  ```
- **¿Ya salió hoy?** `select * from public.notif_log order by sent_at desc limit 20;`
  Cada aviso sale una vez por día (por bloque, en el caso del horario); para
  repetir una prueba, borrá su fila de `notif_log`.
- `401` en `net._http_response`: el secreto de Vault y `CRON_SECRET` no
  coinciden.
- `500 faltan los secretos VAPID`: revisá el paso 3.

Para apagar todo: `select cron.unschedule('send-reminders-every-5-min');`

---

## Alternativa con Supabase CLI

Si instalás la CLI (`npm i -g supabase`, luego `supabase login` y
`supabase link --project-ref skcfxkloayjxxpqxqmlq`):

```sh
supabase db push                                   # paso 1 (migración)
supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:... CRON_SECRET=...
supabase functions deploy send-reminders           # paso 4
```

Los pasos 2, 5 y 6 igual van por el SQL Editor.

---

## Cómo decide la función qué mandar

Cada 5 minutos, para cada usuario con al menos una suscripción, lee de
`kv_store`: `habits`, `logs`, `fin-tx`, `goals`, `schedule-blocks` y
`notif-prefs`. Con el interruptor general apagado no manda nada. Todas las
horas son de America/La_Paz. Un aviso de hora fija puede salir hasta 30 min
después de su hora (por si se pierde una corrida), pero nunca dos veces el
mismo día.

| Aviso            | Hora por defecto | Condición                                              | Abre             |
|------------------|------------------|--------------------------------------------------------|------------------|
| Hábitos del día  | 21:00            | hoy < 75% (mismo cálculo que `dayPct`)                 | Hoy              |
| Llama en riesgo  | 20:00            | racha hasta ayer > 0 y hoy < 75%                       | Hoy              |
| Gastos           | 21:30            | ningún movimiento con fecha de hoy                     | Movimiento rápido|
| Metas            | 08:00            | metas sin hacer que vencen hoy / mañana (dos avisos)   | Metas            |
| Horario          | 5 min antes      | cada bloque de hoy (apagado por defecto)               | Horario          |
| Revisión semanal | domingo 19:00    | siempre                                                | Reportes         |
| Respaldo         | domingo 19:05    | siempre                                                | Respaldo         |

Si una suscripción responde 404 o 410 (el dispositivo se desuscribió), se
borra. Al cerrar sesión en la app, ese dispositivo borra su suscripción.
