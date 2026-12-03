// ---------- Notificaciones push (vista Ajustes) ----------
// Las preferencias viven en la clave "notif-prefs" (guardedSave, entra en el
// respaldo). La suscripción de cada dispositivo va a la tabla
// push_subscriptions de Supabase. Quien decide qué aviso toca y cuándo es la
// Edge Function "send-reminders" (cada 5 min, hora America/La_Paz), que lee
// estas mismas preferencias desde kv_store.

const NOTIF_PREFS_KEY = 'notif-prefs';
const NOTIF_TZ = 'America/La_Paz';

// Orden = orden en pantalla. schedule usa minutos de anticipación en vez de hora.
const NOTIF_TYPES = [
  { id: 'habits',   label: 'Hábitos del día',  desc: 'Si todavía no llegaste al 75%.', time: '21:00', on: true },
  { id: 'streak',   label: 'Llama en riesgo',  desc: 'Si tenés racha y hoy no llegaste al 75%.', time: '20:00', on: true },
  { id: 'expenses', label: 'Gastos',           desc: 'Si hoy no anotaste ningún movimiento.', time: '21:30', on: true },
  { id: 'goals',    label: 'Metas',            desc: 'Metas que vencen hoy, y aviso el día antes.', time: '08:00', on: true },
  { id: 'schedule', label: 'Horario',          desc: 'Antes de cada bloque del día.', lead: 5, on: false },
  { id: 'weekly',   label: 'Revisión semanal', desc: 'Los domingos: revisá tus reportes.', time: '19:00', on: true },
  { id: 'backup',   label: 'Respaldo',         desc: 'Los domingos: exportá tu respaldo.', time: '19:05', on: true },
];
const NOTIF_LEAD_OPTIONS = [5, 10, 15, 30];

let notifPrefs = defaultNotifPrefs();
let notifDeviceSub = null;   // PushSubscription de este dispositivo, si hay
let notifBusy = false;

function defaultNotifPrefs() {
  const types = {};
  NOTIF_TYPES.forEach(t => {
    types[t.id] = t.lead !== undefined ? { on: t.on, lead: t.lead } : { on: t.on, time: t.time };
  });
  return { enabled: false, tz: NOTIF_TZ, types };
}

const NOTIF_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Completa lo que falte con los valores por defecto (prefs viejas o dañadas).
function normalizeNotifPrefs(raw) {
  const d = defaultNotifPrefs();
  if (!raw || typeof raw !== 'object') return d;
  const out = { enabled: raw.enabled === true, tz: NOTIF_TZ, types: {} };
  NOTIF_TYPES.forEach(t => {
    const src = (raw.types && typeof raw.types[t.id] === 'object' && raw.types[t.id]) || {};
    const def = d.types[t.id];
    const v = { on: typeof src.on === 'boolean' ? src.on : def.on };
    if (def.lead !== undefined) {
      const n = parseInt(src.lead, 10);
      v.lead = NOTIF_LEAD_OPTIONS.includes(n) ? n : def.lead;
    } else {
      v.time = typeof src.time === 'string' && NOTIF_TIME_RE.test(src.time) ? src.time : def.time;
    }
    out.types[t.id] = v;
  });
  return out;
}

function saveNotifPrefs() {
  return guardedSave(NOTIF_PREFS_KEY, () => JSON.stringify(notifPrefs));
}

async function loadNotifPrefs() {
  const raw = await safeGet(NOTIF_PREFS_KEY);
  try { notifPrefs = normalizeNotifPrefs(raw ? JSON.parse(raw) : null); } catch (e) { notifPrefs = defaultNotifPrefs(); }
}

function resetNotifState() {
  notifPrefs = defaultNotifPrefs();
  notifDeviceSub = null;
  setNotifMsg('', '');
}

// ---------- Capacidades del dispositivo ----------

function notifIsIOS() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function notifIsStandalone() {
  return navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
}

function notifPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function notifIOSNeedsInstall() {
  return notifIsIOS() && !notifIsStandalone();
}

function notifUsingSupabase() {
  return typeof supabaseStorage !== 'undefined' && S === supabaseStorage && !!currentUserId;
}

function notifPermission() {
  return 'Notification' in window ? Notification.permission : 'unsupported';
}

function urlBase64ToUint8Array(b64) {
  const padded = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function notifRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  // El SW se registra en 'load'; si todavía no hay ninguno, esperar a que esté listo.
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise(resolve => setTimeout(() => resolve(null), 4000)),
  ]);
}

async function refreshNotifDeviceSub() {
  notifDeviceSub = null;
  if (!notifPushSupported()) return;
  try {
    const reg = await notifRegistration();
    if (reg && reg.pushManager) notifDeviceSub = await reg.pushManager.getSubscription();
  } catch (e) { notifDeviceSub = null; }
}

// ---------- Acciones ----------

let notifLastMsg = null; // sobrevive a los re-render del panel

function setNotifMsg(text, kind) {
  notifLastMsg = text ? { text, kind } : null;
  const el = document.getElementById('notif-msg');
  if (!el) return;
  el.textContent = text;
  el.className = 'sched-form-msg' + (kind ? ' ' + kind : '');
}

async function saveSubscriptionToSupabase(sub) {
  const j = sub.toJSON();
  const { error } = await supabaseClient.from('push_subscriptions').upsert({
    user_id: currentUserId,
    endpoint: j.endpoint,
    p256dh: j.keys.p256dh,
    auth: j.keys.auth,
  }, { onConflict: 'endpoint' });
  if (error) throw error;
}

async function activateNotifications() {
  if (notifBusy) return;
  if (notifIOSNeedsInstall()) { renderNotifSettings(); return; }
  if (!notifPushSupported()) { setNotifMsg('Este navegador no admite notificaciones push.', 'error'); return; }
  notifBusy = true;
  renderNotifSettings();
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      setNotifMsg(perm === 'denied'
        ? 'Bloqueaste las notificaciones. Activalas en los ajustes del sistema para esta app y volvé a intentar.'
        : 'No se dio permiso para notificaciones.', 'error');
      return;
    }
    if (!notifPrefs.enabled) { notifPrefs.enabled = true; await saveNotifPrefs(); }

    if (!notifUsingSupabase()) {
      // Modo local (sin sesión): sin servidor no hay avisos programados.
      setNotifMsg('Permiso concedido. Los avisos programados necesitan tu sesión iniciada; por ahora "Enviar prueba" muestra una notificación local.', 'warn');
      return;
    }
    const reg = await notifRegistration();
    if (!reg) throw new Error('El service worker no está listo. Recargá la app y probá de nuevo.');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await saveSubscriptionToSupabase(sub);
    notifDeviceSub = sub;
    setNotifMsg('Listo: este dispositivo va a recibir tus avisos.', 'ok');
  } catch (e) {
    console.error('Notificaciones: no se pudo activar:', e);
    setNotifMsg('No se pudo activar: ' + (e && e.message ? e.message : 'error desconocido') + '.', 'error');
  } finally {
    notifBusy = false;
    renderNotifSettings();
  }
}

async function sendTestNotification() {
  if (notifBusy) return;
  notifBusy = true;
  renderNotifSettings();
  try {
    if (notifUsingSupabase() && notifDeviceSub) {
      // Prueba de punta a punta: la Edge Function la manda por Web Push.
      const { data, error } = await supabaseClient.functions.invoke('send-reminders', { body: { test: true } });
      if (error) throw error;
      const n = data && typeof data.sent === 'number' ? data.sent : 0;
      setNotifMsg(n > 0 ? `Prueba enviada a ${n} dispositivo${n === 1 ? '' : 's'}.` : 'El servidor no encontró dispositivos suscritos. Tocá "Activar notificaciones".', n > 0 ? 'ok' : 'warn');
    } else {
      if (notifPermission() !== 'granted') { setNotifMsg('Primero tocá "Activar notificaciones".', 'warn'); return; }
      const reg = await notifRegistration();
      if (!reg) throw new Error('El service worker no está listo');
      await reg.showNotification('Notificación de prueba', {
        body: 'Prueba local en este dispositivo. Si la ves, el permiso funciona.',
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag: 'test',
        data: { url: './#ajustes' },
      });
      setNotifMsg('Prueba local mostrada.', 'ok');
    }
  } catch (e) {
    console.error('Notificaciones: la prueba falló:', e);
    setNotifMsg('No se pudo enviar la prueba: ' + (e && e.message ? e.message : 'error desconocido') + '.', 'error');
  } finally {
    notifBusy = false;
    renderNotifSettings();
  }
}

// Al cerrar sesión: este dispositivo deja de recibir avisos de esa cuenta.
// Con tope de tiempo para no trabar el cierre de sesión sin conexión.
async function detachNotifDevice() {
  if (!notifUsingSupabase() || !notifPushSupported()) return;
  const work = (async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    try { await supabaseClient.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); } catch (e) {}
    try { await sub.unsubscribe(); } catch (e) {}
  })();
  await Promise.race([work.catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
}

// ---------- Render ----------

function notifStatusText() {
  if (notifIOSNeedsInstall()) return '';
  if (!notifPushSupported()) return 'Este navegador no admite notificaciones push.';
  const p = notifPermission();
  if (p === 'denied') return 'Notificaciones bloqueadas en este dispositivo.';
  if (p !== 'granted') return 'Todavía no activaste las notificaciones en este dispositivo.';
  if (notifUsingSupabase()) return notifDeviceSub ? 'Este dispositivo recibe avisos.' : 'Permiso concedido, falta suscribir este dispositivo.';
  return 'Permiso concedido (modo local, sin sesión).';
}

function renderNotifSettings() {
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  const iosInstall = notifIOSNeedsInstall();
  const supported = notifPushSupported() && !iosInstall;
  const needsActivate = supported && (notifPermission() !== 'granted' || (notifUsingSupabase() && !notifDeviceSub));
  const canTest = supported && notifPermission() === 'granted';
  const master = notifPrefs.enabled;

  const rows = NOTIF_TYPES.map(t => {
    const p = notifPrefs.types[t.id];
    const ctrl = t.lead !== undefined
      ? `<select class="notif-time" data-notif-lead="${t.id}" aria-label="Anticipación para ${esc(t.label)}" ${master ? '' : 'disabled'}>
           ${NOTIF_LEAD_OPTIONS.map(m => `<option value="${m}" ${p.lead === m ? 'selected' : ''}>${m} min antes</option>`).join('')}
         </select>`
      : `<input type="time" class="notif-time" data-notif-time="${t.id}" value="${esc(p.time)}" aria-label="Hora para ${esc(t.label)}" ${master ? '' : 'disabled'}>`;
    return `<div class="notif-row${master ? '' : ' off'}">
      <div class="notif-row-text">
        <div class="notif-row-label">${esc(t.label)}</div>
        <div class="notif-row-desc">${esc(t.desc)}</div>
      </div>
      ${ctrl}
      <input type="checkbox" class="switch" role="switch" data-notif-type="${t.id}" ${p.on ? 'checked' : ''} ${master ? '' : 'disabled'} aria-label="${esc(t.label)}">
    </div>`;
  }).join('');

  panel.innerHTML = `
    ${iosInstall ? `<div class="notif-notice" role="note">${icon('info')}<div>Instalá la app desde Safari → Compartir → Agregar a inicio para recibir avisos.</div></div>` : ''}
    <div class="notif-row notif-master">
      <div class="notif-row-text">
        <div class="notif-row-label">Notificaciones</div>
        <div class="notif-row-desc" id="notif-status">${esc(notifStatusText())}</div>
      </div>
      <input type="checkbox" class="switch" role="switch" id="notif-master" ${master ? 'checked' : ''} aria-label="Notificaciones">
    </div>
    <div class="notif-actions">
      ${needsActivate ? `<button class="btn" id="notif-activate-btn" ${notifBusy ? 'disabled' : ''}>Activar notificaciones</button>` : ''}
      <button class="btn btn-secondary" id="notif-test-btn" ${canTest && !notifBusy ? '' : 'disabled'}>Enviar prueba</button>
    </div>
    <div class="sched-form-msg" id="notif-msg" role="status" aria-live="polite"></div>
    <div class="notif-list" aria-label="Tipos de aviso">${rows}</div>
    <div class="sub notif-foot">Horas en hora de Bolivia. Cada aviso llega una sola vez por día y solo si hace falta.</div>`;
  if (notifLastMsg) setNotifMsg(notifLastMsg.text, notifLastMsg.kind);
}

async function renderNotifView() {
  renderNotifSettings();
  await refreshNotifDeviceSub();
  renderNotifSettings();
}

function wireNotifEvents() {
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  panel.addEventListener('click', e => {
    if (e.target.closest('#notif-activate-btn')) activateNotifications();
    else if (e.target.closest('#notif-test-btn')) sendTestNotification();
  });
  panel.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'notif-master') {
      notifPrefs.enabled = t.checked;
      saveNotifPrefs();
      renderNotifSettings();
      if (t.checked && notifPermission() !== 'granted' && !notifIOSNeedsInstall()) activateNotifications();
    } else if (t.dataset.notifType) {
      notifPrefs.types[t.dataset.notifType].on = t.checked;
      saveNotifPrefs();
    } else if (t.dataset.notifTime) {
      if (!NOTIF_TIME_RE.test(t.value)) { t.value = notifPrefs.types[t.dataset.notifTime].time; return; }
      notifPrefs.types[t.dataset.notifTime].time = t.value;
      saveNotifPrefs();
    } else if (t.dataset.notifLead) {
      const n = parseInt(t.value, 10);
      if (NOTIF_LEAD_OPTIONS.includes(n)) { notifPrefs.types.schedule.lead = n; saveNotifPrefs(); }
    }
  });
}

// ---------- Abrir una sección desde un aviso (#metas, #horario, ...) ----------

function maybeOpenViewFromHash() {
  const view = (location.hash || '').slice(1);
  if (!view) return;
  const btn = document.querySelector(`.nav-item[data-view="${CSS.escape(view)}"]`);
  if (!btn) return;
  history.replaceState(null, '', location.pathname + location.search);
  btn.click();
}

if ('serviceWorker' in navigator) {
  // El SW manda { type: 'notif-open', url } cuando se toca un aviso con la app abierta.
  navigator.serviceWorker.addEventListener('message', e => {
    const d = e.data || {};
    if (d.type !== 'notif-open' || !d.url) return;
    let hash = '';
    try { hash = new URL(d.url, location.href).hash; } catch (err) { return; }
    if (!hash) return;
    if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = hash;
  });
}
