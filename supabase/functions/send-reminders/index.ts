// Edge Function "send-reminders"
//
// Dos modos:
//  - Cron (cada 5 min, pg_cron + pg_net, header x-cron-secret): para cada
//    usuario con suscripción, lee sus datos de kv_store, calcula qué avisos
//    tocan ahora en hora America/La_Paz y los manda por Web Push.
//  - Prueba (desde la app, con el JWT del usuario y body { test: true }):
//    manda una notificación de prueba a los dispositivos de ese usuario.
//
// Secretos (Edge Functions → Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
// VAPID_SUBJECT, CRON_SECRET. SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los
// inyecta Supabase solo.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') ?? '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:avisos@example.com';
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? '';

const TZ = 'America/La_Paz';
// Un aviso "de hora fija" puede salir hasta 30 min después de su hora, por si
// alguna corrida del cron se pierde. notif_log evita que salga dos veces.
const WINDOW_MIN = 30;
const STREAK_THRESHOLD = 75; // igual que streak.js
const STREAK_MAX_DAYS = 3660;
const DATA_KEYS = ['habits', 'logs', 'fin-tx', 'goals', 'schedule-blocks', 'notif-prefs'];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

type Sub = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };
type Payload = { title: string; body: string; url: string; tag: string };
type Due = Payload & { kind: string; ref: string; ttl: number };

// ---------- Fechas en hora de Bolivia ----------

function localNow(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(d)) p[x.type] = x.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), // 0 = domingo, como Date.getDay()
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

function addDays(ds: string, n: number): string {
  const [y, m, d] = ds.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function toMinutes(hhmm: unknown): number | null {
  if (typeof hhmm !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v < 1440 ? v : null;
}

const inWindow = (now: number, target: number, len = WINDOW_MIN) => now >= target && now < target + len;

// ---------- Mismo cálculo que la app (habits.js / streak.js) ----------

function dayPct(habits: any[], logs: Record<string, any>, ds: string): number {
  if (!habits.length) return 0;
  const l = logs[ds] || {};
  const done = habits.filter(h => l[h.id]).length;
  return Math.max(0, Math.round((done / habits.length) * 100));
}

function pastStreak(habits: any[], logs: Record<string, any>, today: string): number {
  let n = 0;
  let d = addDays(today, -1);
  while (n < STREAK_MAX_DAYS && dayPct(habits, logs, d) >= STREAK_THRESHOLD) { n++; d = addDays(d, -1); }
  return n;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function listTitles(gs: any[]): string {
  const names = gs.slice(0, 3).map(g => String(g.title || 'Meta'));
  return names.join(', ') + (gs.length > 3 ? ` y ${gs.length - 3} más` : '');
}

// ---------- Qué avisos tocan ahora para un usuario ----------

function computeDue(data: Record<string, any>, now: ReturnType<typeof localNow>): Due[] {
  const prefs = data['notif-prefs'];
  if (!prefs || prefs.enabled !== true || !prefs.types) return [];
  const T = prefs.types;
  const habits: any[] = Array.isArray(data.habits) ? data.habits : [];
  const logs: Record<string, any> = data.logs && typeof data.logs === 'object' ? data.logs : {};
  const today = now.date;
  const out: Due[] = [];
  const at = (id: string) => (T[id] && T[id].on === true ? toMinutes(T[id].time) : null);

  // 1. Hábitos del día
  let t = at('habits');
  if (t !== null && inWindow(now.minutes, t) && habits.length && dayPct(habits, logs, today) < STREAK_THRESHOLD) {
    const l = logs[today] || {};
    const done = habits.filter(h => l[h.id]).length;
    const missing = habits.length - done;
    // Menor cantidad que, con el mismo redondeo que dayPct, llega al 75%.
    let toGoal = 1;
    while (done + toGoal < habits.length && Math.round(((done + toGoal) / habits.length) * 100) < STREAK_THRESHOLD) toGoal++;
    out.push({
      kind: 'habits', ref: '', ttl: 3 * 3600,
      title: 'Hábitos del día',
      body: `Te faltan ${plural(missing, 'hábito', 'hábitos')}. Con ${toGoal} más llegás al 75%.`,
      url: './#hoy', tag: 'habits',
    });
  }

  // 2. Llama en riesgo
  t = at('streak');
  if (t !== null && inWindow(now.minutes, t) && habits.length && dayPct(habits, logs, today) < STREAK_THRESHOLD) {
    const streak = pastStreak(habits, logs, today);
    if (streak > 0) {
      out.push({
        kind: 'streak', ref: '', ttl: 3 * 3600,
        title: 'Tu racha está en riesgo',
        body: `Llevás ${plural(streak, 'día', 'días')}. Completá el 75% de hoy para no perderla.`,
        url: './#hoy', tag: 'streak',
      });
    }
  }

  // 3. Gastos (solo si hoy no hay ningún movimiento)
  t = at('expenses');
  if (t !== null && inWindow(now.minutes, t)) {
    const tx: any[] = Array.isArray(data['fin-tx']) ? data['fin-tx'] : [];
    if (!tx.some(x => x && x.date === today)) {
      out.push({
        kind: 'expenses', ref: '', ttl: 2 * 3600,
        title: 'Gastos',
        body: '¿Anotaste tus gastos de hoy?',
        url: './#quick-expense', tag: 'expenses',
      });
    }
  }

  // 4. Metas: vencen hoy, y aviso el día antes
  t = at('goals');
  if (t !== null && inWindow(now.minutes, t)) {
    const goals: any[] = (Array.isArray(data.goals) ? data.goals : []).filter(g => g && !g.done);
    const dueToday = goals.filter(g => g.end === today);
    const dueTomorrow = goals.filter(g => g.end === addDays(today, 1));
    if (dueToday.length) {
      out.push({
        kind: 'goals-today', ref: '', ttl: 6 * 3600,
        title: dueToday.length === 1 ? 'Meta que vence hoy' : `${dueToday.length} metas vencen hoy`,
        body: listTitles(dueToday), url: './#metas', tag: 'goals-today',
      });
    }
    if (dueTomorrow.length) {
      out.push({
        kind: 'goals-tomorrow', ref: '', ttl: 6 * 3600,
        title: dueTomorrow.length === 1 ? 'Meta que vence mañana' : `${dueTomorrow.length} metas vencen mañana`,
        body: listTitles(dueTomorrow), url: './#metas', tag: 'goals-tomorrow',
      });
    }
  }

  // 5. Horario: N min antes de cada bloque de hoy
  if (T.schedule && T.schedule.on === true) {
    const lead = [5, 10, 15, 30].includes(Number(T.schedule.lead)) ? Number(T.schedule.lead) : 5;
    const blocks: any[] = Array.isArray(data['schedule-blocks']) ? data['schedule-blocks'] : [];
    for (const b of blocks) {
      if (!b || Number(b.day) !== now.dow) continue;
      const start = toMinutes(b.start);
      if (start === null) continue;
      // Desde "lead" minutos antes hasta el inicio del bloque.
      const from = Math.max(0, start - lead);
      if (now.minutes >= from && now.minutes < start) {
        const mins = start - now.minutes;
        out.push({
          kind: 'schedule', ref: String(b.id ?? `${b.start}-${b.name}`), ttl: 10 * 60,
          title: `En ${mins} min: ${String(b.name || 'Bloque')}`,
          body: `${b.start}${b.end ? '–' + b.end : ''}`,
          url: './#horario', tag: 'schedule-' + String(b.id ?? b.start),
        });
      }
    }
  }

  // 6 y 7. Domingos: revisión semanal y respaldo
  if (now.dow === 0) {
    t = at('weekly');
    if (t !== null && inWindow(now.minutes, t)) {
      out.push({
        kind: 'weekly', ref: '', ttl: 6 * 3600,
        title: 'Revisión semanal', body: 'Revisá tus reportes de la semana.',
        url: './#reportes', tag: 'weekly',
      });
    }
    t = at('backup');
    if (t !== null && inWindow(now.minutes, t)) {
      out.push({
        kind: 'backup', ref: '', ttl: 6 * 3600,
        title: 'Respaldo', body: 'Exportá tu respaldo de la semana.',
        url: './#respaldo', tag: 'backup',
      });
    }
  }

  return out;
}

// ---------- Envío ----------

// Manda a todas las suscripciones; borra las que el servicio de push dio por
// muertas (404/410). Devuelve cuántas recibieron el aviso.
async function sendToSubs(db: SupabaseClient, subs: Sub[], payload: Payload, ttl: number) {
  let sent = 0;
  let removed = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: ttl, urgency: 'high' },
      );
      sent++;
    } catch (e: any) {
      const code = e?.statusCode;
      if (code === 404 || code === 410) {
        await db.from('push_subscriptions').delete().eq('id', s.id);
        removed++;
      } else {
        console.error('push falló', code, e?.body || e?.message);
      }
    }
  }));
  return { sent, removed };
}

async function loadUserData(db: SupabaseClient, userId: string) {
  const { data, error } = await db.from('kv_store').select('key,value').eq('user_id', userId).in('key', DATA_KEYS);
  if (error) throw error;
  const out: Record<string, any> = {};
  for (const row of data ?? []) {
    try { out[row.key] = typeof row.value === 'string' ? JSON.parse(row.value) : row.value; } catch { /* clave dañada: se ignora */ }
  }
  return out;
}

async function runCron(db: SupabaseClient) {
  const now = localNow();
  const { data: subs, error } = await db.from('push_subscriptions').select('id,user_id,endpoint,p256dh,auth');
  if (error) throw error;

  const byUser = new Map<string, Sub[]>();
  for (const s of (subs ?? []) as Sub[]) {
    if (!byUser.has(s.user_id)) byUser.set(s.user_id, []);
    byUser.get(s.user_id)!.push(s);
  }

  let sent = 0;
  let removed = 0;
  for (const [userId, userSubs] of byUser) {
    try {
      const due = computeDue(await loadUserData(db, userId), now);
      for (const d of due) {
        // "Reservar" el aviso de hoy: si ya existía la fila, otra corrida lo mandó.
        const claim = { user_id: userId, kind: d.kind, ref: d.ref, sent_on: now.date };
        const { data: ins, error: insErr } = await db.from('notif_log')
          .upsert(claim, { onConflict: 'user_id,kind,ref,sent_on', ignoreDuplicates: true })
          .select('kind');
        if (insErr) { console.error('notif_log', insErr.message); continue; }
        if (!ins || ins.length === 0) continue;

        const r = await sendToSubs(db, userSubs, { title: d.title, body: d.body, url: d.url, tag: d.tag }, d.ttl);
        sent += r.sent;
        removed += r.removed;
        // Si no llegó a ningún dispositivo, liberar la reserva para reintentar en la próxima corrida.
        if (r.sent === 0) {
          await db.from('notif_log').delete().match(claim);
        }
      }
    } catch (e) {
      console.error('usuario', userId, e);
    }
  }

  // Limpieza: el registro solo hace falta para el día en curso.
  await db.from('notif_log').delete().lt('sent_on', addDays(now.date, -14));

  return { ok: true, at: now, users: byUser.size, sent, removed };
}

async function runTest(db: SupabaseClient, userId: string) {
  const { data: subs, error } = await db.from('push_subscriptions')
    .select('id,user_id,endpoint,p256dh,auth').eq('user_id', userId);
  if (error) throw error;
  const r = await sendToSubs(db, (subs ?? []) as Sub[], {
    title: 'Notificación de prueba',
    body: 'Si ves esto, los avisos funcionan.',
    url: './#ajustes', tag: 'test',
  }, 600);
  return { ok: true, ...r };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return json({ error: 'faltan los secretos VAPID' }, 500);

  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  try {
    // Cron
    const cronHeader = req.headers.get('x-cron-secret') ?? '';
    if (CRON_SECRET && cronHeader) {
      if (cronHeader !== CRON_SECRET) return json({ error: 'unauthorized' }, 401);
      return json(await runCron(db));
    }

    // Prueba desde la app: el usuario se identifica con su JWT.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u, error } = await db.auth.getUser(token);
    if (error || !u?.user) return json({ error: 'unauthorized' }, 401);
    const body = await req.json().catch(() => ({}));
    if (body?.test !== true) return json({ error: 'bad request' }, 400);
    return json(await runTest(db, u.user.id));
  } catch (e: any) {
    console.error(e);
    return json({ error: e?.message ?? 'error' }, 500);
  }
});
