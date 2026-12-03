-- Programa la Edge Function "send-reminders" cada 5 minutos con pg_cron + pg_net.
-- Antes: activar las extensiones pg_cron y pg_net (Database → Extensions) y
-- guardar el secreto del cron en Vault (ver NOTIFICACIONES_SETUP.md, paso 5).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Si ya existía, reemplazarla.
select cron.unschedule(jobid) from cron.job where jobname = 'send-reminders-every-5-min';

select cron.schedule(
  'send-reminders-every-5-min',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://skcfxkloayjxxpqxqmlq.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- La anon key es pública: solo sirve para pasar la verificación JWT del gateway.
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNrY2Z4a2xvYXlqeHhwcXhxbWxxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ3NTY4ODIsImV4cCI6MjEwMDMzMjg4Mn0.sHWemRrqi8Nfn9EymXAiLSchGMJuodM_E2EXiviNM8g',
      -- El secreto real lo lee de Vault: nunca queda escrito acá.
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'notif_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
  $$
);
