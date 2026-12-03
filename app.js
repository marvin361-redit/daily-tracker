let dataLoadPromise = null;

// ---------- Pantalla de carga (anillo del logo) ----------
// Se saca cuando hay algo que mostrar (los datos cargados, o el login si no
// hay sesión), pero no antes de que el arco termine de dibujarse (~1,2 s desde
// que aparece). Si los datos tardan más, se va apenas llegan. Con movimiento
// reducido no hay dibujo, así que tampoco hay espera.
const SPLASH_MAX_MS = 10000; // tope por si algo se cuelga (queda el aviso de "Cargando tus datos…")
let splashHidden = false;

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

// Milisegundos que le faltan al arco de la pantalla de carga para terminar de dibujarse.
function splashDrawRemaining() {
  const arc = document.querySelector('#splash .lr-arc');
  if (!arc || prefersReducedMotion() || !arc.getAnimations) return 0;
  const draw = arc.getAnimations().find(a => a.animationName === 'lr-draw');
  if (!draw) return 0;
  const t = draw.effect.getComputedTiming();
  return Math.max(0, (t.endTime || 0) - (t.localTime || 0));
}

function hideSplash() {
  if (splashHidden) return;
  splashHidden = true;
  setTimeout(fadeOutSplash, splashDrawRemaining());
}

function fadeOutSplash() {
  const el = document.getElementById('splash');
  if (el) {
    const remove = () => el.remove();
    if (prefersReducedMotion()) remove();
    el.classList.add('done');
    el.addEventListener('transitionend', remove, { once: true });
    setTimeout(remove, 500); // por si transitionend no llega
  }
  if (!document.body.classList.contains('authed')) playAuthRing();
}

// El anillo del login se dibuja una vez cada vez que aparece el formulario.
function playAuthRing() {
  const ring = document.getElementById('auth-ring');
  if (!ring) return;
  ring.classList.remove('is-waiting', 'lr-draw');
  void ring.getBoundingClientRect(); // reiniciar la animación
  ring.classList.add('lr-draw');
}

setTimeout(hideSplash, SPLASH_MAX_MS);

async function load() {
  // Mientras carga, las vistas quedan bloqueadas: editar sobre listas todavía
  // vacías podría guardar encima de los datos reales.
  const blocked = [document.getElementById('app-views'), document.getElementById('quick-expense-fab')];
  document.body.classList.add('loading-data');
  blocked.forEach(el => { el.inert = true; });
  try {
    dataLoadPromise = loadData();
    await dataLoadPromise;
    clearSyncError();
  } catch (e) {
    console.error('Error cargando datos:', e);
    showSyncError('No se pudieron cargar tus datos (revisá tu conexión). Los cambios que hagas ahora podrían no reflejar tu historial real hasta reconectar.');
    hideSplash();
    return;
  } finally {
    document.body.classList.remove('loading-data');
    blocked.forEach(el => { el.inert = false; });
  }
  render();
  hideSplash();
  maybeOpenQuickExpenseFromHash();
  maybeOpenViewFromHash();
}

async function loadData() {
  const rawHabits = await safeGet('habits');
  if (rawHabits) {
    try { habits = JSON.parse(rawHabits); } catch (e) { habits = defaultHabits(); }
  } else {
    habits = defaultHabits();
    await saveHabits();
  }
  let needsResave = false;
  habits.forEach(h => { if (!h.goal || h.goal < 1 || h.goal > 7) { h.goal = 7; needsResave = true; } });
  if (needsResave) await saveHabits();

  const rawLogs = await safeGet('logs');
  try { logs = rawLogs ? JSON.parse(rawLogs) : {}; } catch (e) { logs = {}; }

  const rawEngActivities = await safeGet('eng-activities');
  if (rawEngActivities) {
    try { engActivities = JSON.parse(rawEngActivities); } catch (e) { engActivities = defaultEngActivities(); }
  } else {
    engActivities = defaultEngActivities();
    await saveEngActivities();
  }

  const rawEngLogs = await safeGet('eng-logs');
  try { engLogs = rawEngLogs ? JSON.parse(rawEngLogs) : {}; } catch (e) { engLogs = {}; }
  let engMigrated = false;
  Object.keys(engLogs).forEach(ds => {
    engActivities.forEach(a => {
      const v = engLogs[ds][a.id];
      if (v === true) { engLogs[ds][a.id] = a.defaultMinutes; engMigrated = true; }
      else if (v === false) { delete engLogs[ds][a.id]; engMigrated = true; }
    });
  });
  if (engMigrated) await saveEngLogs();

  engBase = clampNonNegative(await safeGet('eng-base'), DEFAULT_ENG_BASE);
  engWeekGoal = clampNonNegative(await safeGet('eng-goal'), DEFAULT_ENG_GOAL);

  const rawNotes = await safeGet('notes');
  try { notes = rawNotes ? JSON.parse(rawNotes) : {}; } catch (e) { notes = {}; }

  const rawTx = await safeGet('fin-tx');
  try { finTx = rawTx ? JSON.parse(rawTx) : []; } catch (e) { finTx = []; }

  const rawCatE = await safeGet('fin-cat-expense');
  if (rawCatE) {
    try { finCatExpense = JSON.parse(rawCatE); } catch (e) { finCatExpense = [...DEFAULT_EXPENSE_CATS]; }
  } else {
    finCatExpense = [...DEFAULT_EXPENSE_CATS];
    await saveFinCatExpense();
  }

  const rawCatI = await safeGet('fin-cat-income');
  if (rawCatI) {
    try { finCatIncome = JSON.parse(rawCatI); } catch (e) { finCatIncome = [...DEFAULT_INCOME_CATS]; }
  } else {
    finCatIncome = [...DEFAULT_INCOME_CATS];
    await saveFinCatIncome();
  }

  const rawGoals = await safeGet('fin-goals');
  try { finGoals = rawGoals ? JSON.parse(rawGoals) : []; } catch (e) { finGoals = []; }

  const rawSavingsPlans = await safeGet('fin-savings-plans');
  try { finSavingsPlans = rawSavingsPlans ? JSON.parse(rawSavingsPlans) : []; } catch (e) { finSavingsPlans = []; }

  const rawSavingsLog = await safeGet('fin-savings-log');
  try { finSavingsLog = rawSavingsLog ? JSON.parse(rawSavingsLog) : {}; } catch (e) { finSavingsLog = {}; }

  const rawBlocSubjects = await safeGet('blocmarvin-subjects');
  try { blocSubjects = rawBlocSubjects ? JSON.parse(rawBlocSubjects) : []; } catch (e) { blocSubjects = []; }

  const rawBlocNotes = await safeGet('blocmarvin-notes');
  try { blocNotes = rawBlocNotes ? JSON.parse(rawBlocNotes) : {}; } catch (e) { blocNotes = {}; }

  const rawBlocTasks = await safeGet('blocmarvin-tasks');
  try { blocTasks = rawBlocTasks ? JSON.parse(rawBlocTasks) : {}; } catch (e) { blocTasks = {}; }

  const rawSchedBlocks = await safeGet('schedule-blocks');
  try { schedBlocks = rawSchedBlocks ? JSON.parse(rawSchedBlocks) : []; } catch (e) { schedBlocks = []; }
  if (!Array.isArray(schedBlocks)) schedBlocks = [];

  const rawSchedDone = await safeGet('schedule-done');
  try { schedDone = rawSchedDone ? JSON.parse(rawSchedDone) : {}; } catch (e) { schedDone = {}; }

  const rawGoalsList = await safeGet('goals');
  try { goals = normalizeGoals(rawGoalsList ? JSON.parse(rawGoalsList) : []); } catch (e) { goals = []; }

  await loadNotifPrefs();

  const dateInput = document.getElementById('fin-date');
  if (dateInput && !dateInput.value) dateInput.value = fmt(new Date());
  const hoyJump = document.getElementById('hoy-date-jump');
  if (hoyJump) hoyJump.value = selectedDate;
  const engJump = document.getElementById('eng-date-jump');
  if (engJump) engJump.value = engSelectedDate;
}

function render() {
  const now = new Date();
  document.getElementById('today-label').textContent =
    now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  renderHoy();
  renderMes();
  renderAnalytics();
  renderEditor();
  renderIngles();
  renderFinanzas();
  renderBlocMarvin();
  renderSchedule();
  renderGoals();
  renderReportes();
  renderNotifView();
}

function wireStaticEvents() {
  const navDrawer = document.getElementById('nav-drawer');
  const navOverlay = document.getElementById('nav-overlay');
  const viewTitle = document.getElementById('view-title');
  const menuBtn = document.getElementById('menu-btn');
  // Más de 1024px: barra lateral fija, siempre visible. Menos: cajón que se abre con la hamburguesa.
  const sidebarMq = window.matchMedia('(min-width: 1025px)');
  const isMenuOpen = () => navDrawer.classList.contains('open');
  const syncDrawerA11y = () => {
    // Cerrado en móvil: fuera del orden de tabulación y de los lectores de pantalla.
    navDrawer.inert = !sidebarMq.matches && !isMenuOpen();
    menuBtn.setAttribute('aria-expanded', String(isMenuOpen()));
  };
  const openMenu = () => {
    navDrawer.classList.add('open'); navOverlay.classList.add('open');
    syncDrawerA11y();
    (navDrawer.querySelector('.nav-item.active') || navDrawer.querySelector('.nav-item')).focus({ preventScroll: true });
  };
  const closeMenu = () => {
    const wasOpen = isMenuOpen();
    navDrawer.classList.remove('open'); navOverlay.classList.remove('open');
    syncDrawerA11y();
    if (wasOpen && !sidebarMq.matches) menuBtn.focus({ preventScroll: true });
  };
  sidebarMq.addEventListener('change', () => { navDrawer.classList.remove('open'); navOverlay.classList.remove('open'); syncDrawerA11y(); });
  syncDrawerA11y();
  menuBtn.addEventListener('click', openMenu);
  document.getElementById('close-menu-btn').addEventListener('click', closeMenu);
  navOverlay.addEventListener('click', closeMenu);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closeQuickExpenseModal(); closeGoalModal(); } });

  document.querySelectorAll('.nav-item').forEach(t => {
    t.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(x => { x.classList.remove('active'); x.removeAttribute('aria-current'); });
      document.querySelectorAll('.view').forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      t.setAttribute('aria-current', 'page');
      document.getElementById('view-' + t.dataset.view).classList.add('active');
      viewTitle.textContent = t.querySelector('span').textContent;
      closeMenu();
      if (t.dataset.view === 'analytics') renderTrendChart();
      else if (t.dataset.view === 'horario') { renderSchedule(); if (schedTab === 'semana') scrollSchedWeekToToday(); }
      if (t.dataset.view === 'finanzas') renderFinChart();
      if (t.dataset.view === 'reportes') renderReportes();
      if (t.dataset.view === 'metas') renderGoals();
      if (t.dataset.view === 'ajustes') renderNotifView();
      if (t.dataset.view === 'mes') scrollMesToToday();
    });
  });

  document.getElementById('add-habit-btn').addEventListener('click', addHabit);
  document.getElementById('add-eng-activity-btn').addEventListener('click', addEngActivity);
  document.getElementById('new-habit').addEventListener('keydown', e => { if (e.key === 'Enter') addHabit(); });
  document.getElementById('save-eng-base-btn').addEventListener('click', saveEngBase);
  document.getElementById('day-note').addEventListener('change', e => saveNote(e.target.value));
  document.getElementById('eng-goal-input').addEventListener('change', e => saveEngGoal(e.target.value));
  document.getElementById('month-picker').addEventListener('change', e => {
    const [y, m] = e.target.value.split('-');
    monthCursor = new Date(+y, +m - 1, 1);
    renderMes();
    scrollMesToToday();
  });

  document.getElementById('fin-type').addEventListener('change', populateFinCategorySelect);
  document.getElementById('fin-add-btn').addEventListener('click', addTransaction);
  document.getElementById('fin-amount').addEventListener('keydown', e => { if (e.key === 'Enter') addTransaction(); });
  document.getElementById('add-cat-expense-btn').addEventListener('click', () => addCategory('expense'));
  document.getElementById('new-cat-expense').addEventListener('keydown', e => { if (e.key === 'Enter') addCategory('expense'); });
  document.getElementById('add-cat-income-btn').addEventListener('click', () => addCategory('income'));
  document.getElementById('new-cat-income').addEventListener('keydown', e => { if (e.key === 'Enter') addCategory('income'); });
  document.getElementById('add-goal-btn').addEventListener('click', addGoal);
  document.getElementById('add-saving-plan-btn').addEventListener('click', addSavingsPlan);
  document.getElementById('add-subject-btn').addEventListener('click', addSubject);
  document.getElementById('new-subject').addEventListener('keydown', e => { if (e.key === 'Enter') addSubject(); });
  document.getElementById('add-task-btn').addEventListener('click', addTask);
  document.getElementById('new-task').addEventListener('keydown', e => { if (e.key === 'Enter') addTask(); });
  populateSchedFormOptions();
  wireGoalEvents();
  wireNotifEvents();
  document.getElementById('sched-save-btn').addEventListener('click', saveSchedBlock);
  document.getElementById('sched-cancel-btn').addEventListener('click', cancelEditSchedBlock);
  document.getElementById('sched-name').addEventListener('keydown', e => { if (e.key === 'Enter') saveSchedBlock(); });
  ['sched-day', 'sched-start', 'sched-end'].forEach(id => document.getElementById(id).addEventListener('change', validateSchedForm));
  document.getElementById('backup-export-btn').addEventListener('click', exportBackup);
  document.getElementById('backup-file-input').addEventListener('change', e => onBackupFileChosen(e.target));
  document.getElementById('backup-summary').addEventListener('click', e => {
    if (e.target.closest('#backup-confirm-btn')) confirmBackupImport();
    else if (e.target.closest('#backup-cancel-btn')) cancelBackupImport();
  });
  document.getElementById('bloc-notes-textarea').addEventListener('input', e => onBlocNoteInput(e.target.value));
  const hoyJumpInput = document.getElementById('hoy-date-jump');
  hoyJumpInput.addEventListener('change', e => { if (e.target.value) selectDay(e.target.value); });
  // En escritorio el input invisible no abre el calendario solo: pedirlo explícitamente.
  hoyJumpInput.addEventListener('click', e => { try { if (e.target.showPicker) e.target.showPicker(); } catch (err) {} });
  document.getElementById('eng-date-jump').addEventListener('change', e => { if (e.target.value) selectEngDay(e.target.value); });

  document.getElementById('quick-expense-fab').addEventListener('click', openQuickExpenseModal);
  document.getElementById('quick-expense-close-btn').addEventListener('click', closeQuickExpenseModal);
  document.getElementById('quick-expense-overlay').addEventListener('click', closeQuickExpenseModal);
  document.getElementById('quick-expense-save-btn').addEventListener('click', saveQuickExpense);
  const themeSeg = document.getElementById('theme-seg');
  const syncThemeSeg = () => {
    const pref = document.documentElement.getAttribute('data-theme-pref') || 'system';
    themeSeg.querySelectorAll('.seg-btn').forEach(b => {
      const on = b.dataset.themePref === pref;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  };
  themeSeg.addEventListener('click', e => {
    const b = e.target.closest('[data-theme-pref]');
    if (!b) return;
    setThemePref(b.dataset.themePref);
  });
  themeSeg.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const order = ['system', 'light', 'dark'];
    const cur = document.documentElement.getAttribute('data-theme-pref') || 'system';
    setThemePref(order[(order.indexOf(cur) + step + order.length) % order.length]);
    themeSeg.querySelector('.seg-btn.active').focus();
  });
  document.addEventListener('themeprefapplied', syncThemeSeg);
  syncThemeSeg();
  const periodSeg = document.getElementById('report-period');
  periodSeg.addEventListener('click', e => {
    const b = e.target.closest('[data-period]');
    if (b) setReportPeriod(b.dataset.period);
  });
  periodSeg.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const order = Object.keys(REPORT_PERIODS);
    setReportPeriod(order[(order.indexOf(reportPeriod) + step + order.length) % order.length]);
    periodSeg.querySelector('.seg-btn.active').focus();
  });
  const quickSeg = document.getElementById('quick-move-type');
  quickSeg.addEventListener('click', e => {
    const b = e.target.closest('[data-quick-type]');
    if (b) setQuickMoveType(b.dataset.quickType);
  });
  // Flechas para cambiar de tipo, como un grupo de radios.
  quickSeg.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    setQuickMoveType(quickMoveType === 'expense' ? 'income' : 'expense');
    quickSeg.querySelector('.seg-btn.active').focus();
  });
  window.addEventListener('hashchange', maybeOpenQuickExpenseFromHash);
  window.addEventListener('hashchange', maybeOpenViewFromHash);
  document.getElementById('quick-expense-amount').addEventListener('keydown', e => { if (e.key === 'Enter') saveQuickExpense(); });

  document.body.addEventListener('click', e => {
    const t = e.target.closest('[data-toggle-habit], [data-select-day], [data-toggle-month], [data-toggle-eng], [data-select-eng-day], [data-delete-habit], [data-delete-tx], [data-delete-cat-type], [data-add-funds], [data-delete-goal], [data-edit-tx], [data-save-edit-tx], [data-cancel-edit-tx], [data-select-saving-period], [data-save-saving], [data-delete-saving-plan], [data-delete-eng-activity], [data-select-subject], [data-delete-subject], [data-toggle-task], [data-delete-task], [data-sched-tab], [data-toggle-sched], [data-edit-sched], [data-dup-sched], [data-delete-sched], [data-dup-day], [data-dup-confirm], [data-dup-cancel]');
    if (!t) return;
    if (t.dataset.toggleHabit) { toggle(selectedDate, t.dataset.toggleHabit); }
    else if (t.dataset.selectDay) { selectDay(t.dataset.selectDay); }
    else if (t.dataset.toggleMonth) { const [ds, id] = t.dataset.toggleMonth.split('|'); toggle(ds, id); }
    else if (t.dataset.toggleEng) { toggleEng(engSelectedDate, t.dataset.toggleEng); }
    else if (t.dataset.selectEngDay) { selectEngDay(t.dataset.selectEngDay); }
    else if (t.dataset.deleteHabit) { deleteHabit(t.dataset.deleteHabit); }
    else if (t.dataset.deleteTx) { deleteTransaction(t.dataset.deleteTx); }
    else if (t.dataset.deleteCatType) { deleteCategory(t.dataset.deleteCatType, t.dataset.deleteCatName); }
    else if (t.dataset.addFunds) {
      const row = t.closest('.goal-row');
      const input = row ? row.querySelector('[data-goal-input]') : null;
      if (input) { addFundsToGoal(t.dataset.addFunds, input.value); input.value = ''; }
    }
    else if (t.dataset.deleteGoal) { deleteGoal(t.dataset.deleteGoal); }
    else if (t.dataset.editTx) { startEditTx(t.dataset.editTx); }
    else if (t.dataset.saveEditTx) { saveEditTx(t.dataset.saveEditTx); }
    else if (t.dataset.cancelEditTx) { cancelEditTx(); }
    else if (t.dataset.selectSavingPeriod) { const [planId, key] = t.dataset.selectSavingPeriod.split('|'); selectSavingPeriod(planId, key); }
    else if (t.dataset.saveSaving) {
      const card = t.closest('.savings-plan-card');
      const input = card ? card.querySelector('[data-saving-amount-input]') : null;
      if (input) saveSavingAmount(t.dataset.saveSaving, input.value);
    }
    else if (t.dataset.deleteSavingPlan) { deleteSavingsPlan(t.dataset.deleteSavingPlan); }
    else if (t.dataset.deleteEngActivity) { deleteEngActivity(t.dataset.deleteEngActivity); }
    else if (t.dataset.selectSubject) { selectSubject(t.dataset.selectSubject); }
    else if (t.dataset.deleteSubject) { deleteSubject(t.dataset.deleteSubject); }
    else if (t.dataset.toggleTask) { toggleTask(t.dataset.toggleTask); }
    else if (t.dataset.deleteTask) { deleteTask(t.dataset.deleteTask); }
    else if (t.dataset.schedTab) { selectSchedTab(t.dataset.schedTab); }
    else if (t.dataset.toggleSched) { toggleSchedDone(t.dataset.toggleSched); }
    else if (t.dataset.editSched) { startEditSchedBlock(t.dataset.editSched); }
    else if (t.dataset.dupSched) { openSchedDuplicate(t.dataset.dupSched); }
    else if (t.dataset.deleteSched) { deleteSchedBlock(t.dataset.deleteSched); }
    else if (t.dataset.dupDay) { toggleSchedDupDay(parseInt(t.dataset.dupDay, 10)); }
    else if (t.dataset.dupConfirm) { confirmSchedDuplicate(); }
    else if (t.dataset.dupCancel) { openSchedDuplicate(schedDupId); }
  });

  // Los .chk, días y entradas del menú son <div>: con role + tabindex se
  // activan con Espacio/Enter como un control nativo.
  document.body.addEventListener('keydown', e => {
    if ((e.key === ' ' || e.key === 'Enter') && e.target.matches('[role="checkbox"], [role="button"]')) {
      e.preventDefault();
      const attr = [...e.target.attributes].find(a => a.name.startsWith('data-'));
      e.target.click();
      // Si el re-render reemplazó el nodo, devolver el foco al nuevo para no perderlo.
      if (attr && !e.target.isConnected) {
        const again = document.querySelector(`[${attr.name}="${CSS.escape(attr.value)}"]`);
        if (again) again.focus();
      }
    }
  });

  document.body.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.renameHabit) renameHabit(t.dataset.renameHabit, t.value);
    else if (t.dataset.goalHabit) setHabitGoal(t.dataset.goalHabit, t.value);
    else if (t.dataset.engMinutes) setEngMinutes(engSelectedDate, t.dataset.engMinutes, t.value);
    else if (t.dataset.renameEngActivity) renameEngActivity(t.dataset.renameEngActivity, t.value);
    else if (t.dataset.engActivityMinutes) setEngActivityDefaultMinutes(t.dataset.engActivityMinutes, t.value);
    else if (t.dataset.renameSubject) renameSubject(t.dataset.renameSubject, t.value);
  });
}

function showAuthError(msg) {
  const el = document.getElementById('auth-error');
  el.textContent = msg;
  el.style.display = 'block';
}

function clearAuthError() {
  document.getElementById('auth-error').style.display = 'none';
}

async function handleSignIn() {
  clearAuthError();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) { showAuthError('Completá correo y contraseña.'); return; }
  document.getElementById('auth-status').textContent = 'Entrando...';
  const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
  document.getElementById('auth-status').textContent = '';
  if (error) { showAuthError(error.message); return; }
  onAuthed(data.user);
}

async function handleSignUp() {
  clearAuthError();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) { showAuthError('Completá correo y contraseña.'); return; }
  if (password.length < 6) { showAuthError('La contraseña debe tener al menos 6 caracteres.'); return; }
  document.getElementById('auth-status').textContent = 'Creando cuenta...';
  const { data, error } = await supabaseClient.auth.signUp({ email, password });
  document.getElementById('auth-status').textContent = '';
  if (error) { showAuthError(error.message); return; }
  if (data.session) { onAuthed(data.user); }
  else { document.getElementById('auth-status').textContent = 'Revisá tu correo para confirmar la cuenta, luego iniciá sesión.'; }
}

async function handleSignOut() {
  // Antes de cerrar la sesión (después RLS ya no deja borrar la suscripción).
  await detachNotifDevice();
  await supabaseClient.auth.signOut();
  document.body.classList.remove('authed');
  document.getElementById('logout-btn').style.display = 'none';
  document.getElementById('auth-email').value = '';
  document.getElementById('auth-password').value = '';
  clearSyncError();

  // Clear the previous user's data from memory so it can't be seen by
  // whoever signs in next on this device.
  currentUserId = null;
  S = localStorageShim;
  habits = []; logs = {};
  engActivities = []; engLogs = {};
  engBase = DEFAULT_ENG_BASE; engWeekGoal = DEFAULT_ENG_GOAL;
  notes = {};
  finTx = []; finCatExpense = []; finCatIncome = [];
  finGoals = []; finSavingsPlans = []; finSavingsLog = {}; savingsSelectedPeriod = {};
  finEditingId = null;
  blocSubjects = []; blocNotes = {}; blocTasks = {}; blocSelectedId = null;
  clearTimeout(blocSaveTimer); clearTimeout(blocIndicatorTimer);
  schedBlocks = []; schedDone = {}; schedDupId = null; schedTab = 'hoy';
  resetSchedForm(); stopSchedClock();
  resetGoalsState();
  resetNotifState();
  cancelBackupImport();
  ['backup-export-status', 'backup-import-status'].forEach(id => setBackupStatus(id, '', ''));
  if (trendChart) { trendChart.destroy(); trendChart = null; }
  if (finChart) { finChart.destroy(); finChart = null; }
  destroyReportCharts();
  playAuthRing();
}

function onAuthed(user) {
  currentUserId = user.id;
  S = supabaseStorage;
  document.body.classList.add('authed');
  document.getElementById('logout-btn').style.display = '';
  load();
}

async function bootstrap() {
  document.getElementById('logout-btn').addEventListener('click', handleSignOut);
  document.getElementById('auth-signin-btn').addEventListener('click', handleSignIn);
  document.getElementById('auth-signup-btn').addEventListener('click', handleSignUp);
  document.getElementById('auth-password').addEventListener('keydown', e => { if (e.key === 'Enter') handleSignIn(); });

  if (window.storage && typeof window.storage.get === 'function') {
    // Corriendo dentro de Claude.ai: no hace falta login, se usa su storage propio.
    document.body.classList.add('authed');
    load();
    return;
  }

  supabaseClient = initSupabase();
  if (!supabaseClient) {
    showAuthError('No se pudo conectar con Supabase. Revisá supabase-config.js.');
    hideSplash();
    return;
  }

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session && session.user) {
    onAuthed(session.user);
  } else {
    hideSplash(); // sin sesión: mostrar el login ya
  }

  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      const wasAuthed = document.body.classList.contains('authed');
      document.body.classList.remove('authed');
      document.getElementById('logout-btn').style.display = 'none';
      if (wasAuthed) playAuthRing();
    }
  });
}

// Gráficos con la tipografía del sistema, y redibujados si cambia el tema claro/oscuro.
if (typeof Chart !== 'undefined') {
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
}
// Tema: los gráficos toman colores de los tokens, así que se redibujan al cambiar.
document.addEventListener('themechange', () => { renderTrendChart(); renderFinChart(); renderReportes(); });
if (systemDarkQuery) {
  // Con "Sistema" elegido, seguir los cambios del sistema en vivo.
  const onSystemChange = () => { if (document.documentElement.getAttribute('data-theme-pref') === 'system') applyTheme(); };
  if (systemDarkQuery.addEventListener) systemDarkQuery.addEventListener('change', onSystemChange);
  else if (systemDarkQuery.addListener) systemDarkQuery.addListener(onSystemChange);
}

wireStaticEvents();
bootstrap();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  });
}
