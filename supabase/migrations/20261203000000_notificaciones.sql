-- Notificaciones push: suscripciones por dispositivo y registro de envíos.

-- 1) Una fila por dispositivo suscrito (endpoint único).
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

-- Cada usuario solo ve y escribe las suyas.
drop policy if exists "push_subs_select_own" on public.push_subscriptions;
create policy "push_subs_select_own" on public.push_subscriptions
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "push_subs_insert_own" on public.push_subscriptions;
create policy "push_subs_insert_own" on public.push_subscriptions
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "push_subs_update_own" on public.push_subscriptions;
create policy "push_subs_update_own" on public.push_subscriptions
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "push_subs_delete_own" on public.push_subscriptions;
create policy "push_subs_delete_own" on public.push_subscriptions
  for delete to authenticated using (auth.uid() = user_id);

-- 2) Registro de avisos enviados: el mismo aviso (kind + ref) sale una sola
--    vez por día. Solo lo usa la Edge Function con la service role key
--    (RLS activo y sin políticas = nadie más puede leerlo ni escribirlo).
create table if not exists public.notif_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind    text not null,
  ref     text not null default '',
  sent_on date not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, kind, ref, sent_on)
);

alter table public.notif_log enable row level security;
