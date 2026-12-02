// ---------- Metas ----------
// Clave "goals": [{ id, title, scope: 'day'|'week'|'month'|'year', start, end,
// done, doneAt, steps: [{ id, text, done }], createdAt }]
let goals = [];
let goalsScope = 'week';          // filtro de la vista
let goalsDoneOpen = false;        // "Hechas (N)" plegado o abierto
let goalsExpanded = new Set();    // metas con los pasos abiertos
let goalEditingId = null;         // null = creando
let goalFormScope = 'week';
let goalModalOpen = false;
let goalModalOpener = null;
let goalUndo = null;              // { id, snapshot } del último tick
let goalRenderTimer = null;

const GOAL_SCOPES = ['day', 'week', 'month', 'year'];
const GOAL_SCOPE_OF = { day: 'del día', week: 'de la semana', month: 'del mes', year: 'del año' };
const GOAL_SCOPE_EMPTY = { day: 'hoy', week: 'esta semana', month: 'este mes', year: 'este año' };
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DS_RE = /^\d{4}-\d{2}-\d{2}$/;

async function saveGoals() { await guardedSave('goals', () => JSON.stringify(goals)); }

// Normaliza lo que venga del storage o de un respaldo viejo.
function normalizeGoals(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.filter(g => g && typeof g === 'object' && g.id).map(g => ({
    id: String(g.id),
    title: String(g.title || ''),
    scope: GOAL_SCOPES.includes(g.scope) ? g.scope : 'week',
    start: DS_RE.test(g.start) ? g.start : fmt(new Date()),
    end: DS_RE.test(g.end) ? g.end : (DS_RE.test(g.start) ? g.start : fmt(new Date())),
    done: !!g.done,
    doneAt: g.done ? (g.doneAt || null) : null,
    steps: Array.isArray(g.steps) ? g.steps.filter(s => s && s.id).map(s => ({ id: String(s.id), text: String(s.text || ''), done: !!s.done })) : [],
    createdAt: g.createdAt || 0,
  }));
}

function parseDs(ds) { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); }
// Días de calendario entre dos fechas (b - a), sin líos de horario de verano.
function dayDiff(a, b) { return Math.round((parseDs(b) - parseDs(a)) / 86400000); }

function goalScopeRange(scope, base) {
  const d = base ? new Date(base) : new Date();
  if (scope === 'day') { const t = fmt(d); return { start: t, end: t }; }
  if (scope === 'week') { const w = getWeekDates(d); return { start: w[0], end: w[6] }; }
  if (scope === 'month') return { start: fmt(new Date(d.getFullYear(), d.getMonth(), 1)), end: fmt(new Date(d.getFullYear(), d.getMonth() + 1, 0)) };
  return { start: `${d.getFullYear()}-01-01`, end: `${d.getFullYear()}-12-31` };
}

function fmtShortDate(ds, withYear) {
  const d = parseDs(ds);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${withYear ? ' ' + d.getFullYear() : ''}`;
}

function goalRangeText(g) {
  const y = new Date().getFullYear();
  const sy = +g.start.slice(0, 4), ey = +g.end.slice(0, 4);
  const withYear = sy !== ey || sy !== y;
  if (g.start === g.end) return fmtShortDate(g.start, withYear);
  return `${fmtShortDate(g.start, withYear)} – ${fmtShortDate(g.end, withYear)}`;
}

// { text, overdue }
function goalRemaining(g, today) {
  if (g.done) {
    const at = g.doneAt ? new Date(g.doneAt) : null;
    return { text: at ? `Hecha el ${fmtShortDate(fmt(at), at.getFullYear() !== new Date().getFullYear())}` : 'Hecha', overdue: false };
  }
  const n = dayDiff(today, g.end);
  if (n < 0) { const k = -n; return { text: `venció hace ${k} día${k === 1 ? '' : 's'}`, overdue: true }; }
  if (n === 0) return { text: 'vence hoy', overdue: false };
  if (n === 1) return { text: 'vence mañana', overdue: false };
  return { text: `quedan ${n} días`, overdue: false };
}

// { pct (0-100), label }
function goalProgress(g, today) {
  if (g.steps.length) {
    const done = g.steps.filter(s => s.done).length;
    return { pct: Math.round(done / g.steps.length * 100), label: `${done} de ${g.steps.length} paso${g.steps.length === 1 ? '' : 's'}` };
  }
  if (g.done) return { pct: 100, label: 'Cumplida' };
  const total = dayDiff(g.start, g.end) + 1;
  const passed = Math.min(Math.max(dayDiff(g.start, today) + 1, 0), total);
  const pct = Math.round(passed / total * 100);
  return { pct, label: `${pct}% del tiempo` };
}

function goalsInScope(scope) { return goals.filter(g => g.scope === scope); }

// Metas del alcance cuyo rango toca el período actual (para el resumen).
function goalsInCurrentPeriod(scope) {
  const p = goalScopeRange(scope);
  return goalsInScope(scope).filter(g => g.start <= p.end && g.end >= p.start);
}

// ---------- Acciones ----------
function findGoal(id) { return goals.find(g => g.id === id); }
function snapshotGoal(g) { return JSON.parse(JSON.stringify(g)); }

function markGoalDone(g) {
  const snapshot = snapshotGoal(g);
  g.done = true;
  g.doneAt = new Date().toISOString();
  return snapshot;
}

// Tilde con animación en su lugar; la lista se reordena cuando termina.
function celebrateGoal(id, snapshot) {
  const card = document.querySelector(`.goal-card[data-goal-id="${CSS.escape(id)}"]`);
  if (card) {
    const chk = card.querySelector('.goal-chk');
    if (chk) {
      chk.classList.add('on', 'is-checking');
      chk.setAttribute('aria-checked', 'true');
    }
    card.classList.add('is-completing');
  }
  goalUndo = { id, snapshot };
  showToast('Meta cumplida', { action: 'Deshacer', onAction: undoGoal, duration: 4000 });
  clearTimeout(goalRenderTimer);
  goalRenderTimer = setTimeout(renderGoals, card ? 700 : 0);
}

function undoGoal() {
  if (!goalUndo) return;
  const i = goals.findIndex(g => g.id === goalUndo.id);
  if (i !== -1) {
    goals[i] = goalUndo.snapshot;
    saveGoals();
  }
  goalUndo = null;
  clearTimeout(goalRenderTimer);
  renderGoals();
}

function toggleGoal(id) {
  const g = findGoal(id);
  if (!g) return;
  if (g.done) {
    g.done = false;
    g.doneAt = null;
    saveGoals();
    renderGoals();
    return;
  }
  const snapshot = markGoalDone(g);
  saveGoals();
  celebrateGoal(id, snapshot);
}

function toggleGoalStep(goalId, stepId) {
  const g = findGoal(goalId);
  const s = g && g.steps.find(x => x.id === stepId);
  if (!s) return;
  const before = snapshotGoal(g);
  s.done = !s.done;
  if (!s.done && g.done) {
    // Desmarcar un paso reabre la meta.
    g.done = false;
    g.doneAt = null;
  } else if (s.done && !g.done && g.steps.every(x => x.done)) {
    markGoalDone(g);
    saveGoals();
    renderGoals(); // pinta el paso tildado antes de animar la casilla grande
    celebrateGoal(goalId, before);
    return;
  }
  saveGoals();
  renderGoals();
}

function addGoalStep(goalId, input) {
  const g = findGoal(goalId);
  const text = input.value.trim();
  if (!g || !text) return;
  g.steps.push({ id: uid('step'), text, done: false });
  input.value = '';
  saveGoals();
  renderGoals();
  const again = document.querySelector(`[data-step-input="${CSS.escape(goalId)}"]`);
  if (again) again.focus();
}

function deleteGoalStep(goalId, stepId) {
  const g = findGoal(goalId);
  if (!g) return;
  g.steps = g.steps.filter(s => s.id !== stepId);
  saveGoals();
  renderGoals();
}

function deleteGoal(id) {
  const g = findGoal(id);
  if (!g) return;
  if (!confirm(`¿Eliminar la meta "${g.title}"?`)) return;
  goals = goals.filter(x => x.id !== id);
  goalsExpanded.delete(id);
  if (goalUndo && goalUndo.id === id) goalUndo = null;
  saveGoals();
  renderGoals();
}

function toggleGoalSteps(id) {
  if (goalsExpanded.has(id)) goalsExpanded.delete(id); else goalsExpanded.add(id);
  renderGoals();
  const input = goalsExpanded.has(id) && document.querySelector(`[data-step-input="${CSS.escape(id)}"]`);
  const g = findGoal(id);
  if (input && g && !g.steps.length) input.focus();
}

function setGoalsScope(scope) {
  if (!GOAL_SCOPES.includes(scope)) return;
  goalsScope = scope;
  renderGoals();
}

// ---------- Modal Nueva / Editar ----------
function setGoalFormScope(scope, autofill) {
  if (!GOAL_SCOPES.includes(scope)) return;
  goalFormScope = scope;
  syncSeg(document.getElementById('goal-form-scope'), 'goalFormScope', scope);
  if (autofill) {
    const r = goalScopeRange(scope);
    document.getElementById('goal-start').value = r.start;
    document.getElementById('goal-end').value = r.end;
    setGoalFormMsg('');
  }
}

function setGoalFormMsg(msg) {
  const el = document.getElementById('goal-form-msg');
  el.textContent = msg;
  el.className = 'sched-form-msg' + (msg ? ' error' : '');
}

async function openGoalModal(id) {
  if (dataLoadPromise) { try { await dataLoadPromise; } catch (e) {} }
  const g = id ? findGoal(id) : null;
  goalEditingId = g ? g.id : null;
  goalModalOpener = document.activeElement;
  document.getElementById('goal-modal-title').textContent = g ? 'Editar meta' : 'Nueva meta';
  document.getElementById('goal-save-btn').textContent = g ? 'Guardar cambios' : 'Agregar meta';
  document.getElementById('goal-title').value = g ? g.title : '';
  setGoalFormScope(g ? g.scope : goalsScope, !g);
  if (g) {
    document.getElementById('goal-start').value = g.start;
    document.getElementById('goal-end').value = g.end;
  }
  setGoalFormMsg('');
  document.getElementById('goal-overlay').classList.add('open');
  document.getElementById('goal-modal').classList.add('open');
  goalModalOpen = true;
  setTimeout(() => document.getElementById('goal-title').focus(), 50);
}

function closeGoalModal() {
  if (!goalModalOpen) return;
  document.getElementById('goal-overlay').classList.remove('open');
  document.getElementById('goal-modal').classList.remove('open');
  goalModalOpen = false;
  goalEditingId = null;
  if (goalModalOpener && goalModalOpener.isConnected) goalModalOpener.focus({ preventScroll: true });
  goalModalOpener = null;
}

function saveGoalForm() {
  const title = document.getElementById('goal-title').value.trim();
  const start = document.getElementById('goal-start').value;
  const end = document.getElementById('goal-end').value;
  if (!title) { setGoalFormMsg('Escribí un título para la meta.'); document.getElementById('goal-title').focus(); return; }
  if (!DS_RE.test(start) || !DS_RE.test(end)) { setGoalFormMsg('Elegí la fecha de inicio y la de fin.'); return; }
  if (end < start) { setGoalFormMsg('La fecha de fin no puede ser anterior a la de inicio.'); document.getElementById('goal-end').focus(); return; }

  const editing = goalEditingId ? findGoal(goalEditingId) : null;
  if (editing) {
    Object.assign(editing, { title, scope: goalFormScope, start, end });
  } else {
    goals.push({ id: uid('goal'), title, scope: goalFormScope, start, end, done: false, doneAt: null, steps: [], createdAt: Date.now() });
  }
  // Mostrar la meta en su alcance.
  goalsScope = goalFormScope;
  saveGoals();
  closeGoalModal();
  renderGoals();
  showToast(editing ? 'Meta actualizada' : 'Meta agregada');
}

// Control segmentado: marca el activo y deja el foco de tabulación solo en él.
function syncSeg(seg, dataKey, value) {
  if (!seg) return;
  seg.querySelectorAll('.seg-btn').forEach(b => {
    const on = b.dataset[dataKey] === value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
}

// ---------- Render ----------
function renderGoalCard(g, today) {
  const rem = goalRemaining(g, today);
  const prog = goalProgress(g, today);
  const open = goalsExpanded.has(g.id);
  const t = esc(g.title);
  const steps = g.steps.map(s => `
      <div class="goal-step ${s.done ? 'done' : ''}">
        <div class="chk ${s.done ? 'on' : ''}" data-goal-step="${g.id}|${s.id}" role="checkbox" tabindex="0" aria-checked="${s.done}" aria-label="${esc(s.text)}"></div>
        <span class="goal-step-text">${esc(s.text)}</span>
        <button class="icon-btn icon-btn-danger" data-delete-step="${g.id}|${s.id}" aria-label="Eliminar paso ${esc(s.text)}" title="Eliminar paso">${icon('trash')}</button>
      </div>`).join('');
  return `
  <div class="card goal-card ${g.done ? 'done' : ''}" data-goal-id="${g.id}">
    <div class="goal-head">
      <button type="button" class="goal-chk ${g.done ? 'on' : ''}" data-toggle-goal="${g.id}" role="checkbox" aria-checked="${g.done}" aria-label="${t}">
        <svg class="goal-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
      </button>
      <div class="goal-main">
        <div class="goal-title">${t}</div>
        <div class="goal-meta"><span class="goal-range">${esc(goalRangeText(g))}</span><span class="goal-rem${rem.overdue ? ' goal-overdue' : ''}">${esc(rem.text)}</span></div>
      </div>
      <div class="goal-actions">
        <button class="icon-btn" data-edit-goal="${g.id}" aria-label="Editar ${t}" title="Editar">${icon('edit')}</button>
        <button class="icon-btn icon-btn-danger" data-delete-goal-id="${g.id}" aria-label="Eliminar ${t}" title="Eliminar">${icon('trash')}</button>
      </div>
    </div>
    <div class="goal-progress">
      <div class="barwrap" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${prog.pct}" aria-label="Progreso de ${t}"><div class="bar" style="width:${prog.pct}%"></div></div>
      <span class="goal-progress-label">${esc(prog.label)}</span>
    </div>
    <button type="button" class="goal-steps-toggle ${open ? 'open' : ''}" data-toggle-steps="${g.id}" aria-expanded="${open}">
      ${icon('chevron')}<span>${g.steps.length ? 'Pasos' : 'Agregar pasos'}</span>
    </button>
    ${open ? `
    <div class="goal-steps">
      ${steps}
      <div class="add-row goal-step-add">
        <input type="text" data-step-input="${g.id}" aria-label="Nuevo paso para ${t}" placeholder="Nuevo paso" autocomplete="off">
        <button class="btn btn-icon btn-secondary" data-add-step="${g.id}" aria-label="Agregar paso">${icon('plus')}</button>
      </div>
    </div>` : ''}
  </div>`;
}

function renderGoals() {
  const view = document.getElementById('view-metas');
  if (!view) return;
  clearTimeout(goalRenderTimer);
  syncSeg(document.getElementById('goals-scope'), 'goalScope', goalsScope);

  const today = fmt(new Date());
  const all = goalsInScope(goalsScope);
  const pending = all.filter(g => !g.done).sort((a, b) => a.end.localeCompare(b.end) || a.start.localeCompare(b.start) || a.createdAt - b.createdAt);
  const done = all.filter(g => g.done).sort((a, b) => String(b.doneAt || '').localeCompare(String(a.doneAt || '')));
  const current = goalsInCurrentPeriod(goalsScope);
  const currentDone = current.filter(g => g.done).length;

  const summary = document.getElementById('goals-summary');
  summary.textContent = current.length
    ? `${currentDone} de ${current.length} meta${current.length === 1 ? '' : 's'} ${GOAL_SCOPE_OF[goalsScope]}`
    : '';

  // Si el foco estaba en un control de la vista, devolverlo al nodo nuevo.
  const active = view.contains(document.activeElement) ? document.activeElement : null;
  const focusAttr = active && [...active.attributes].find(a => a.name.startsWith('data-'));

  const list = document.getElementById('goals-list');
  if (!pending.length) {
    list.innerHTML = currentDone
      ? `<div class="card goal-all-done">${icon('check')}<span>Cumpliste todas tus metas ${GOAL_SCOPE_OF[goalsScope]}</span></div>`
      : `<div class="card goal-empty"><div class="empty">No tenés metas para ${GOAL_SCOPE_EMPTY[goalsScope]}</div></div>`;
  } else {
    list.innerHTML = pending.map(g => renderGoalCard(g, today)).join('');
  }

  const doneWrap = document.getElementById('goals-done');
  doneWrap.innerHTML = done.length ? `
    <button type="button" class="goals-done-toggle ${goalsDoneOpen ? 'open' : ''}" data-toggle-done aria-expanded="${goalsDoneOpen}">
      ${icon('chevron')}<span>Hechas (${done.length})</span>
    </button>
    ${goalsDoneOpen ? done.map(g => renderGoalCard(g, today)).join('') : ''}` : '';

  if (focusAttr && !active.isConnected) {
    const again = view.querySelector(`[${focusAttr.name}="${CSS.escape(focusAttr.value)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

// ---------- Eventos ----------
function wireGoalEvents() {
  const view = document.getElementById('view-metas');
  const scopeSeg = document.getElementById('goals-scope');
  const formSeg = document.getElementById('goal-form-scope');
  const segKeys = (seg, current, apply) => seg.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    apply(GOAL_SCOPES[(GOAL_SCOPES.indexOf(current()) + step + GOAL_SCOPES.length) % GOAL_SCOPES.length]);
    seg.querySelector('.seg-btn.active').focus();
  });
  scopeSeg.addEventListener('click', e => { const b = e.target.closest('[data-goal-scope]'); if (b) setGoalsScope(b.dataset.goalScope); });
  segKeys(scopeSeg, () => goalsScope, setGoalsScope);
  formSeg.addEventListener('click', e => { const b = e.target.closest('[data-goal-form-scope]'); if (b) setGoalFormScope(b.dataset.goalFormScope, true); });
  segKeys(formSeg, () => goalFormScope, s => setGoalFormScope(s, true));

  document.getElementById('goal-new-btn').addEventListener('click', () => openGoalModal(null));
  document.getElementById('goal-close-btn').addEventListener('click', closeGoalModal);
  document.getElementById('goal-overlay').addEventListener('click', closeGoalModal);
  document.getElementById('goal-save-btn').addEventListener('click', saveGoalForm);
  document.getElementById('goal-title').addEventListener('keydown', e => { if (e.key === 'Enter') saveGoalForm(); });
  ['goal-start', 'goal-end'].forEach(id => document.getElementById(id).addEventListener('change', () => setGoalFormMsg('')));

  view.addEventListener('click', e => {
    const t = e.target.closest('[data-toggle-goal], [data-goal-step], [data-delete-step], [data-edit-goal], [data-delete-goal-id], [data-toggle-steps], [data-add-step], [data-toggle-done]');
    if (!t) return;
    const d = t.dataset;
    if (d.toggleGoal) toggleGoal(d.toggleGoal);
    else if (d.goalStep) { const [g, s] = d.goalStep.split('|'); toggleGoalStep(g, s); }
    else if (d.deleteStep) { const [g, s] = d.deleteStep.split('|'); deleteGoalStep(g, s); }
    else if (d.editGoal) openGoalModal(d.editGoal);
    else if (d.deleteGoalId) deleteGoal(d.deleteGoalId);
    else if (d.toggleSteps) toggleGoalSteps(d.toggleSteps);
    else if (d.addStep) { const inp = view.querySelector(`[data-step-input="${CSS.escape(d.addStep)}"]`); if (inp) addGoalStep(d.addStep, inp); }
    else if ('toggleDone' in d) { goalsDoneOpen = !goalsDoneOpen; renderGoals(); }
  });
  view.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset.stepInput) { e.preventDefault(); addGoalStep(e.target.dataset.stepInput, e.target); }
  });
}

function resetGoalsState() {
  goals = [];
  goalsExpanded = new Set();
  goalsDoneOpen = false;
  goalUndo = null;
  clearTimeout(goalRenderTimer);
  closeGoalModal();
}
