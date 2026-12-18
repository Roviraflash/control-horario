(() => {
  'use strict';

  // ==================== CONSTANTES Y ESTADO ====================
  const STORAGE_KEYS = {
    entries: 'ch_entries_v1',
    locations: 'ch_locations_v1',
    activeShift: 'ch_active_shift_v1',
    theme: 'ch_theme_v1',
    syncConfig: 'ch_sync_config_v1',
    syncMeta: 'ch_sync_meta_v1'
  };

  const GITHUB_DATA_FILE = 'datos.json';
  const DEFAULT_SYNC_OWNER = 'Roviraflash';
  const DEFAULT_SYNC_REPO = 'control-horario-datos';

  const DEFAULT_LOCATIONS = [
    'Almacén',
    'Teatro',
    'Sala',
    'Exterior / Festival'
  ];

  const TASK_TAGS = [
    'Montaje',
    'Pruebas',
    'Bolo / Show',
    'Desmontaje',
    'Almacén',
    'Viaje'
  ];

  const state = {
    entries: [],
    locations: [],
    activeShift: null, // { startIso, location, tag, notes, updatedAt }
    syncConfig: null, // { owner, repo, token, lastSha, lastSyncedAt }
    syncMeta: {
      deletedIds: {},
      locationsUpdatedAt: '',
      activeShiftClearedAt: '',
      pendingPush: false
    },
    syncStatus: 'local', // 'local' | 'syncing' | 'synced' | 'pending' | 'error'
    syncErrorMessage: '',
    syncInFlight: false,
    syncQueued: false,
    syncDebounceTimer: null,
    lastAutoPullMs: 0,
    liveSelectedTag: '',
    manualSelectedTag: '',
    editSelectedTag: '',
    manualEndDateTouched: false,
    historyYear: new Date().getFullYear(),
    historyMonth: new Date().getMonth(), // 0-11
    liveInterval: null,
    toastTimer: null
  };

  // ==================== UTILIDADES DE FECHA Y HORA ====================
  const pad = (n) => String(n).padStart(2, '0');

  function toDateInputValue(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function toTimeInputValue(date) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function toDateTimeLocalValue(date) {
    return `${toDateInputValue(date)}T${toTimeInputValue(date)}`;
  }

  function addDaysToDateStr(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + days);
    return toDateInputValue(dt);
  }

  function buildLocalDate(dateStr, timeStr) {
    if (!dateStr || !timeStr) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    const [hh, mm] = timeStr.split(':').map(Number);
    const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function formatDurationMinutes(totalMinutes) {
    const safe = Math.max(0, Math.round(totalMinutes));
    const h = Math.floor(safe / 60);
    const m = safe % 60;
    return `${h}h ${pad(m)}m`;
  }

  function formatClockSeconds(totalSeconds) {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = safe % 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

  function formatDecimalHours(totalMinutes) {
    return (totalMinutes / 60).toFixed(2).replace('.', ',');
  }

  /**
   * Calcula minutos nocturnos (22:00 a 06:00 hora local) dentro de [startMs, endMs).
   * Recorre minuto a minuto de forma exacta (rápido incluso para turnos largos).
   */
  function calculateNightMinutes(startIso, endIso) {
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;

    const totalMins = Math.min(Math.round((endMs - startMs) / 60000), 60 * 24 * 14);
    let nightMins = 0;
    const cursor = new Date(startMs);
    for (let i = 0; i < totalMins; i++) {
      const hour = cursor.getHours();
      if (hour >= 22 || hour < 6) {
        nightMins++;
      }
      cursor.setMinutes(cursor.getMinutes() + 1);
    }
    return nightMins;
  }

  function isDifferentLocalDay(startIso, endIso) {
    return toDateInputValue(new Date(startIso)) !== toDateInputValue(new Date(endIso));
  }

  function formatFriendlyDay(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString('es-ES', {
      weekday: 'long',
      day: 'numeric',
      month: 'short'
    });
  }

  function formatMonthTitle(year, month) {
    const dt = new Date(year, month, 1);
    return dt.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  }

  function generateId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `id_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  // ==================== PERSISTENCIA LOCAL ====================
  function loadState() {
    try {
      const rawEntries = localStorage.getItem(STORAGE_KEYS.entries);
      state.entries = rawEntries ? JSON.parse(rawEntries) : [];
      if (!Array.isArray(state.entries)) state.entries = [];
    } catch {
      state.entries = [];
    }

    try {
      const rawLocs = localStorage.getItem(STORAGE_KEYS.locations);
      if (rawLocs) {
        const parsed = JSON.parse(rawLocs);
        state.locations = Array.isArray(parsed) ? parsed : [...DEFAULT_LOCATIONS];
      } else {
        state.locations = [...DEFAULT_LOCATIONS];
        saveLocations();
      }
    } catch {
      state.locations = [...DEFAULT_LOCATIONS];
    }

    try {
      const rawActive = localStorage.getItem(STORAGE_KEYS.activeShift);
      state.activeShift = rawActive ? JSON.parse(rawActive) : null;
    } catch {
      state.activeShift = null;
    }

    try {
      const rawSyncCfg = localStorage.getItem(STORAGE_KEYS.syncConfig);
      state.syncConfig = rawSyncCfg ? JSON.parse(rawSyncCfg) : null;
    } catch {
      state.syncConfig = null;
    }

    try {
      const rawSyncMeta = localStorage.getItem(STORAGE_KEYS.syncMeta);
      if (rawSyncMeta) {
        const parsed = JSON.parse(rawSyncMeta);
        state.syncMeta = {
          deletedIds: parsed.deletedIds && typeof parsed.deletedIds === 'object' ? parsed.deletedIds : {},
          locationsUpdatedAt: parsed.locationsUpdatedAt || '',
          activeShiftClearedAt: parsed.activeShiftClearedAt || '',
          pendingPush: Boolean(parsed.pendingPush)
        };
      }
    } catch {
      state.syncMeta = { deletedIds: {}, locationsUpdatedAt: '', activeShiftClearedAt: '', pendingPush: false };
    }

    if (isSyncConfigured()) {
      state.syncStatus = state.syncMeta.pendingPush ? 'pending' : 'synced';
    } else {
      state.syncStatus = 'local';
    }

    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme) || 'dark';
    applyTheme(savedTheme);
  }

  function saveEntries() {
    state.entries.sort((a, b) => new Date(b.startIso) - new Date(a.startIso));
    localStorage.setItem(STORAGE_KEYS.entries, JSON.stringify(state.entries));
  }

  function saveLocations(markUpdated = false) {
    localStorage.setItem(STORAGE_KEYS.locations, JSON.stringify(state.locations));
    if (markUpdated) {
      state.syncMeta.locationsUpdatedAt = new Date().toISOString();
      saveSyncMeta();
    }
  }

  function saveActiveShift() {
    if (state.activeShift) {
      localStorage.setItem(STORAGE_KEYS.activeShift, JSON.stringify(state.activeShift));
    } else {
      localStorage.removeItem(STORAGE_KEYS.activeShift);
    }
  }

  function saveSyncConfig() {
    if (state.syncConfig) {
      localStorage.setItem(STORAGE_KEYS.syncConfig, JSON.stringify(state.syncConfig));
    } else {
      localStorage.removeItem(STORAGE_KEYS.syncConfig);
    }
  }

  function saveSyncMeta() {
    localStorage.setItem(STORAGE_KEYS.syncMeta, JSON.stringify(state.syncMeta));
  }

  function isSyncConfigured() {
    return Boolean(
      state.syncConfig &&
      state.syncConfig.owner &&
      state.syncConfig.repo &&
      state.syncConfig.token
    );
  }

  function addLocationIfNew(name) {
    const clean = name.trim();
    if (!clean) return false;
    const exists = state.locations.some((loc) => loc.toLowerCase() === clean.toLowerCase());
    if (exists) return false;
    state.locations.push(clean);
    saveLocations(true);
    renderAllLocationUI();
    scheduleCloudSync();
    showToast(`Ubicación "${clean}" guardada`);
    return true;
  }

  // ==================== ELEMENTOS DOM ====================
  const $ = (id) => document.getElementById(id);

  const el = {
    currentDateLabel: $('currentDateLabel'),
    liveIndicator: $('liveIndicator'),
    topbarSyncBtn: $('topbarSyncBtn'),
    topbarSyncDot: $('topbarSyncDot'),
    topbarSyncLabel: $('topbarSyncLabel'),
    themeToggleBtn: $('themeToggleBtn'),
    themeIcon: $('themeIcon'),

    // Live
    liveCard: $('liveCard'),
    liveStatusEyebrow: $('liveStatusEyebrow'),
    liveClockDisplay: $('liveClockDisplay'),
    liveStateBadge: $('liveStateBadge'),
    liveStartMeta: $('liveStartMeta'),
    liveLocationChips: $('liveLocationChips'),
    liveLocationInput: $('liveLocationInput'),
    liveSaveLocBtn: $('liveSaveLocBtn'),
    liveTagChips: $('liveTagChips'),
    liveNotesInput: $('liveNotesInput'),
    liveEditStartRow: $('liveEditStartRow'),
    liveStartAdjustInput: $('liveStartAdjustInput'),
    startShiftBtn: $('startShiftBtn'),
    stopShiftBtn: $('stopShiftBtn'),
    cancelShiftBtn: $('cancelShiftBtn'),

    // Manual
    manualForm: $('manualForm'),
    manualStartDate: $('manualStartDate'),
    manualStartTime: $('manualStartTime'),
    manualEndDate: $('manualEndDate'),
    manualEndTime: $('manualEndTime'),
    manualDurationPreview: $('manualDurationPreview'),
    manualPreviewBar: $('manualPreviewBar'),
    manualPreviewText: $('manualPreviewText'),
    manualLocationChips: $('manualLocationChips'),
    manualLocationInput: $('manualLocationInput'),
    manualSaveLocBtn: $('manualSaveLocBtn'),
    manualTagChips: $('manualTagChips'),
    manualNotesInput: $('manualNotesInput'),

    // Recientes
    recentEntriesList: $('recentEntriesList'),
    goToHistoryBtn: $('goToHistoryBtn'),

    // Historial
    prevMonthBtn: $('prevMonthBtn'),
    nextMonthBtn: $('nextMonthBtn'),
    currentMonthBtn: $('currentMonthBtn'),
    historyMonthLabel: $('historyMonthLabel'),
    statTotalHours: $('statTotalHours'),
    statTotalDecimal: $('statTotalDecimal'),
    statNightHours: $('statNightHours'),
    statShiftsCount: $('statShiftsCount'),
    statDaysCount: $('statDaysCount'),
    filterLocationSelect: $('filterLocationSelect'),
    filterSearchInput: $('filterSearchInput'),
    exportMonthCsvBtn: $('exportMonthCsvBtn'),
    copyMonthSummaryBtn: $('copyMonthSummaryBtn'),
    historyEntriesList: $('historyEntriesList'),

    // Ajustes y sincronización
    syncCard: $('syncCard'),
    syncStatusBadge: $('syncStatusBadge'),
    syncStatusDetail: $('syncStatusDetail'),
    syncConfigForm: $('syncConfigForm'),
    syncOwnerInput: $('syncOwnerInput'),
    syncRepoInput: $('syncRepoInput'),
    syncTokenInput: $('syncTokenInput'),
    syncSaveBtn: $('syncSaveBtn'),
    syncNowBtn: $('syncNowBtn'),
    syncDisconnectBtn: $('syncDisconnectBtn'),
    addLocationForm: $('addLocationForm'),
    newLocationInput: $('newLocationInput'),
    locationsManageList: $('locationsManageList'),
    exportAllCsvBtn: $('exportAllCsvBtn'),
    exportBackupBtn: $('exportBackupBtn'),
    importBackupInput: $('importBackupInput'),
    clearAllDataBtn: $('clearAllDataBtn'),

    // Modal edición
    editModal: $('editModal'),
    closeEditModalBtn: $('closeEditModalBtn'),
    editForm: $('editForm'),
    editEntryId: $('editEntryId'),
    editStartDate: $('editStartDate'),
    editStartTime: $('editStartTime'),
    editEndDate: $('editEndDate'),
    editEndTime: $('editEndTime'),
    editPreviewBar: $('editPreviewBar'),
    editPreviewText: $('editPreviewText'),
    editLocationChips: $('editLocationChips'),
    editLocationInput: $('editLocationInput'),
    editTagChips: $('editTagChips'),
    editNotesInput: $('editNotesInput'),
    deleteFromModalBtn: $('deleteFromModalBtn'),

    toast: $('toast')
  };

  // ==================== TEMA Y TOAST ====================
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    el.themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0b0f17' : '#f1f5f9');
    }
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, 2700);
  }

  // ==================== NAVEGACIÓN ====================
  function switchView(viewName) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));

    const targetView = $(`view-${viewName}`);
    const targetBtn = document.querySelector(`.nav-btn[data-view="${viewName}"]`);
    if (targetView) targetView.classList.add('active');
    if (targetBtn) targetBtn.classList.add('active');

    if (viewName === 'history') {
      renderHistory();
    } else if (viewName === 'settings') {
      renderLocationsManageList();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ==================== CHIPS DE UBICACIÓN Y TAREAS ====================
  function renderLocationChips(container, inputEl, saveBtnEl, onChange) {
    container.innerHTML = '';
    const currentVal = inputEl.value.trim().toLowerCase();

    state.locations.forEach((loc) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (currentVal === loc.toLowerCase() ? ' selected' : '');
      btn.textContent = loc;
      btn.addEventListener('click', () => {
        if (inputEl.value.trim().toLowerCase() === loc.toLowerCase()) {
          inputEl.value = '';
        } else {
          inputEl.value = loc;
        }
        updateSaveLocationBtn(inputEl, saveBtnEl);
        renderLocationChips(container, inputEl, saveBtnEl, onChange);
        if (onChange) onChange(inputEl.value.trim());
      });
      container.appendChild(btn);
    });
    updateSaveLocationBtn(inputEl, saveBtnEl);
  }

  function updateSaveLocationBtn(inputEl, saveBtnEl) {
    if (!saveBtnEl) return;
    const val = inputEl.value.trim();
    const exists = state.locations.some((loc) => loc.toLowerCase() === val.toLowerCase());
    if (val.length >= 2 && !exists) {
      saveBtnEl.classList.remove('hidden');
    } else {
      saveBtnEl.classList.add('hidden');
    }
  }

  function renderTagChips(container, selectedTag, onSelect) {
    container.innerHTML = '';
    TASK_TAGS.forEach((tag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (selectedTag === tag ? ' selected' : '');
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        const next = selectedTag === tag ? '' : tag;
        onSelect(next);
      });
      container.appendChild(btn);
    });
  }

  function renderAllLocationUI() {
    renderLocationChips(el.liveLocationChips, el.liveLocationInput, el.liveSaveLocBtn, syncLiveMetadata);
    renderLocationChips(el.manualLocationChips, el.manualLocationInput, el.manualSaveLocBtn);
    renderLocationChips(el.editLocationChips, el.editLocationInput, null);
    renderFilterLocationOptions();
    renderLocationsManageList();
  }

  function renderFilterLocationOptions() {
    const previous = el.filterLocationSelect.value;
    const usedLocations = new Set(state.locations);
    state.entries.forEach((entry) => {
      if (entry.location) usedLocations.add(entry.location);
    });

    el.filterLocationSelect.innerHTML = '<option value="">Todas las ubicaciones</option>';
    const noneOpt = document.createElement('option');
    noneOpt.value = '__NONE__';
    noneOpt.textContent = 'Sin ubicación';
    el.filterLocationSelect.appendChild(noneOpt);

    Array.from(usedLocations)
      .sort((a, b) => a.localeCompare(b, 'es'))
      .forEach((loc) => {
        const opt = document.createElement('option');
        opt.value = loc;
        opt.textContent = loc;
        el.filterLocationSelect.appendChild(opt);
      });

    el.filterLocationSelect.value = previous;
  }

  // ==================== FICHAJE EN VIVO ====================
  function syncLiveMetadata(debounceMs) {
    if (!state.activeShift) return;
    const wait = typeof debounceMs === 'number' ? debounceMs : 1500;
    state.activeShift.location = el.liveLocationInput.value.trim();
    state.activeShift.tag = state.liveSelectedTag;
    state.activeShift.notes = el.liveNotesInput.value.trim();
    state.activeShift.updatedAt = new Date().toISOString();
    saveActiveShift();
    scheduleCloudSync(wait);
  }

  function updateLiveTimerTick() {
    if (!state.activeShift) {
      el.liveClockDisplay.textContent = '00:00:00';
      return;
    }
    const startMs = new Date(state.activeShift.startIso).getTime();
    const diffSeconds = Math.max(0, (Date.now() - startMs) / 1000);
    el.liveClockDisplay.textContent = formatClockSeconds(diffSeconds);
  }

  function renderLiveCard() {
    clearInterval(state.liveInterval);

    if (state.activeShift) {
      const startDate = new Date(state.activeShift.startIso);
      el.liveCard.classList.add('running');
      el.liveIndicator.classList.add('running');
      el.liveStatusEyebrow.textContent = 'TURNO EN CURSO';
      el.liveStateBadge.textContent = 'Trabajando';
      el.liveStateBadge.className = 'badge badge-running';

      el.liveStartMeta.textContent = `Entrada: ${startDate.toLocaleDateString('es-ES', {
        weekday: 'short',
        day: 'numeric',
        month: 'short'
      })} a las ${toTimeInputValue(startDate)}`;
      el.liveStartMeta.classList.remove('hidden');

      el.liveLocationInput.value = state.activeShift.location || '';
      state.liveSelectedTag = state.activeShift.tag || '';
      el.liveNotesInput.value = state.activeShift.notes || '';
      el.liveStartAdjustInput.value = toDateTimeLocalValue(startDate);
      el.liveEditStartRow.classList.remove('hidden');

      el.startShiftBtn.classList.add('hidden');
      el.stopShiftBtn.classList.remove('hidden');
      el.cancelShiftBtn.classList.remove('hidden');

      updateLiveTimerTick();
      state.liveInterval = setInterval(updateLiveTimerTick, 1000);
    } else {
      el.liveCard.classList.remove('running');
      el.liveIndicator.classList.remove('running');
      el.liveStatusEyebrow.textContent = 'FICHAJE EN VIVO';
      el.liveClockDisplay.textContent = '00:00:00';
      el.liveStateBadge.textContent = 'Sin turno activo';
      el.liveStateBadge.className = 'badge';
      el.liveStartMeta.classList.add('hidden');
      el.liveEditStartRow.classList.add('hidden');

      el.startShiftBtn.classList.remove('hidden');
      el.stopShiftBtn.classList.add('hidden');
      el.cancelShiftBtn.classList.add('hidden');
    }

    renderLocationChips(el.liveLocationChips, el.liveLocationInput, el.liveSaveLocBtn, syncLiveMetadata);
    renderLiveTags();
  }

  function renderLiveTags() {
    renderTagChips(el.liveTagChips, state.liveSelectedTag, (next) => {
      state.liveSelectedTag = next;
      syncLiveMetadata();
      renderLiveTags();
    });
  }

  function startLiveShift() {
    const nowIso = new Date().toISOString();
    state.activeShift = {
      startIso: nowIso,
      location: el.liveLocationInput.value.trim(),
      tag: state.liveSelectedTag,
      notes: el.liveNotesInput.value.trim(),
      updatedAt: nowIso
    };
    saveActiveShift();
    renderLiveCard();
    scheduleCloudSync(250);
    showToast('Entrada fichada');
  }

  function stopLiveShift() {
    if (!state.activeShift) return;
    const startDate = new Date(state.activeShift.startIso);
    const endDate = new Date();
    const nowIso = endDate.toISOString();
    const durationMinutes = Math.max(1, Math.round((endDate - startDate) / 60000));

    const entry = {
      id: generateId(),
      startIso: startDate.toISOString(),
      endIso: nowIso,
      durationMinutes,
      nightMinutes: calculateNightMinutes(startDate.toISOString(), nowIso),
      location: el.liveLocationInput.value.trim(),
      tag: state.liveSelectedTag,
      notes: el.liveNotesInput.value.trim(),
      updatedAt: nowIso
    };

    state.entries.unshift(entry);
    saveEntries();

    state.activeShift = null;
    state.syncMeta.activeShiftClearedAt = nowIso;
    saveSyncMeta();
    state.liveSelectedTag = '';
    el.liveLocationInput.value = '';
    el.liveNotesInput.value = '';
    saveActiveShift();

    renderLiveCard();
    renderRecentEntries();
    renderFilterLocationOptions();
    scheduleCloudSync(250);
    showToast(`Turno guardado · ${formatDurationMinutes(durationMinutes)}`);
  }

  function cancelLiveShift() {
    if (!state.activeShift) return;
    if (!confirm('¿Descartar el turno activo sin guardarlo?')) return;
    state.activeShift = null;
    state.syncMeta.activeShiftClearedAt = new Date().toISOString();
    saveSyncMeta();
    saveActiveShift();
    renderLiveCard();
    scheduleCloudSync(250);
    showToast('Turno descartado');
  }

  // ==================== REGISTRO MANUAL ====================
  function initManualFormDefaults() {
    const now = new Date();
    const todayStr = toDateInputValue(now);
    const startDefault = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    el.manualStartDate.value = toDateInputValue(startDefault);
    el.manualStartTime.value = toTimeInputValue(startDefault);
    el.manualEndDate.value = todayStr;
    el.manualEndTime.value = toTimeInputValue(now);
    state.manualEndDateTouched = false;
    updateManualPreview();
  }

  function autoAdjustManualEndDate() {
    if (state.manualEndDateTouched) return;
    const sDate = el.manualStartDate.value;
    const sTime = el.manualStartTime.value;
    const eTime = el.manualEndTime.value;
    if (!sDate || !sTime || !eTime) return;

    if (eTime <= sTime) {
      el.manualEndDate.value = addDaysToDateStr(sDate, 1);
    } else {
      el.manualEndDate.value = sDate;
    }
  }

  function updateShiftPreview(sDateEl, sTimeEl, eDateEl, eTimeEl, barEl, textEl, badgeEl) {
    const start = buildLocalDate(sDateEl.value, sTimeEl.value);
    const end = buildLocalDate(eDateEl.value, eTimeEl.value);

    barEl.classList.remove('overnight', 'invalid');

    if (!start || !end) {
      textEl.textContent = 'Selecciona fecha y hora de entrada y salida';
      if (badgeEl) badgeEl.textContent = '0h 00m';
      return null;
    }

    const diffMins = Math.round((end - start) / 60000);
    if (diffMins <= 0) {
      barEl.classList.add('invalid');
      textEl.textContent = 'La salida debe ser posterior a la entrada';
      if (badgeEl) badgeEl.textContent = 'Revisar';
      return null;
    }

    const overnight = isDifferentLocalDay(start.toISOString(), end.toISOString());
    const nightMins = calculateNightMinutes(start.toISOString(), end.toISOString());
    const parts = [`Duración: ${formatDurationMinutes(diffMins)}`];

    if (overnight) {
      barEl.classList.add('overnight');
      parts.push('🌙 Cruza medianoche');
    }
    if (nightMins > 0) {
      parts.push(`Nocturnas: ${formatDurationMinutes(nightMins)}`);
    }

    textEl.textContent = parts.join(' · ');
    if (badgeEl) badgeEl.textContent = formatDurationMinutes(diffMins);

    return { start, end, durationMinutes: diffMins, nightMinutes: nightMins };
  }

  function updateManualPreview() {
    return updateShiftPreview(
      el.manualStartDate,
      el.manualStartTime,
      el.manualEndDate,
      el.manualEndTime,
      el.manualPreviewBar,
      el.manualPreviewText,
      el.manualDurationPreview
    );
  }

  function handleManualSubmit(e) {
    e.preventDefault();
    const result = updateManualPreview();
    if (!result) {
      showToast('Revisa las fechas y horas del turno');
      return;
    }

    const entry = {
      id: generateId(),
      startIso: result.start.toISOString(),
      endIso: result.end.toISOString(),
      durationMinutes: result.durationMinutes,
      nightMinutes: result.nightMinutes,
      location: el.manualLocationInput.value.trim(),
      tag: state.manualSelectedTag,
      notes: el.manualNotesInput.value.trim(),
      updatedAt: new Date().toISOString()
    };

    state.entries.unshift(entry);
    saveEntries();

    // Limpiar notas pero mantener cómodo el formulario
    el.manualNotesInput.value = '';
    state.manualSelectedTag = '';
    renderManualTags();
    renderRecentEntries();
    renderFilterLocationOptions();
    scheduleCloudSync(250);
    showToast(`Turno añadido · ${formatDurationMinutes(entry.durationMinutes)}`);
  }

  function renderManualTags() {
    renderTagChips(el.manualTagChips, state.manualSelectedTag, (next) => {
      state.manualSelectedTag = next;
      renderManualTags();
    });
  }

  // ==================== TARJETA DE TURNO (REUTILIZABLE) ====================
  function createEntryCard(entry, showDate = false) {
    const start = new Date(entry.startIso);
    const end = new Date(entry.endIso);
    const overnight = isDifferentLocalDay(entry.startIso, entry.endIso);
    const nightMins = typeof entry.nightMinutes === 'number'
      ? entry.nightMinutes
      : calculateNightMinutes(entry.startIso, entry.endIso);

    const card = document.createElement('div');
    card.className = 'entry-card';

    const timeRange = `${toTimeInputValue(start)} – ${toTimeInputValue(end)}${overnight ? ' (+1d)' : ''}`;

    const pills = [];
    if (entry.location) {
      pills.push(`<span class="meta-pill">📍 ${escapeHtml(entry.location)}</span>`);
    }
    if (entry.tag) {
      pills.push(`<span class="meta-pill tag">${escapeHtml(entry.tag)}</span>`);
    }
    if (nightMins > 0) {
      pills.push(`<span class="meta-pill night">🌙 ${formatDurationMinutes(nightMins)}</span>`);
    }

    const dateLabel = showDate
      ? start.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })
      : '';

    card.innerHTML = `
      <div class="entry-top">
        <span class="entry-time">${timeRange}</span>
        <span class="entry-duration">${formatDurationMinutes(entry.durationMinutes)}</span>
      </div>
      ${pills.length ? `<div class="entry-meta-row">${pills.join('')}</div>` : ''}
      ${entry.notes ? `<p class="entry-notes">${escapeHtml(entry.notes)}</p>` : ''}
      <div class="entry-footer">
        <span class="entry-date-sub">${escapeHtml(dateLabel)}</span>
        <div class="entry-actions">
          <button type="button" class="tiny-btn" data-action="edit">Editar</button>
          <button type="button" class="tiny-btn danger" data-action="delete">Borrar</button>
        </div>
      </div>
    `;

    card.querySelector('[data-action="edit"]').addEventListener('click', () => openEditModal(entry.id));
    card.querySelector('[data-action="delete"]').addEventListener('click', () => deleteEntry(entry.id));

    return card;
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function renderRecentEntries() {
    el.recentEntriesList.innerHTML = '';
    const recent = state.entries.slice(0, 5);
    if (recent.length === 0) {
      el.recentEntriesList.innerHTML = `
        <div class="empty-state">
          Todavía no hay turnos registrados. Empieza fichando arriba o añadiendo uno manual.
        </div>
      `;
      return;
    }
    recent.forEach((entry) => {
      el.recentEntriesList.appendChild(createEntryCard(entry, true));
    });
  }

  // ==================== HISTORIAL Y ESTADÍSTICAS ====================
  function getFilteredMonthEntries() {
    const locFilter = el.filterLocationSelect.value;
    const query = el.filterSearchInput.value.trim().toLowerCase();

    return state.entries.filter((entry) => {
      const start = new Date(entry.startIso);
      if (start.getFullYear() !== state.historyYear || start.getMonth() !== state.historyMonth) {
        return false;
      }
      if (locFilter === '__NONE__' && entry.location) return false;
      if (locFilter && locFilter !== '__NONE__' && entry.location !== locFilter) return false;

      if (query) {
        const haystack = `${entry.location || ''} ${entry.tag || ''} ${entry.notes || ''}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }

  function renderHistory() {
    el.historyMonthLabel.textContent = formatMonthTitle(state.historyYear, state.historyMonth);

    const list = getFilteredMonthEntries();
    const totalMins = list.reduce((acc, e) => acc + (e.durationMinutes || 0), 0);
    const totalNightMins = list.reduce(
      (acc, e) => acc + (typeof e.nightMinutes === 'number' ? e.nightMinutes : calculateNightMinutes(e.startIso, e.endIso)),
      0
    );
    const distinctDays = new Set(list.map((e) => toDateInputValue(new Date(e.startIso)))).size;

    el.statTotalHours.textContent = formatDurationMinutes(totalMins);
    el.statTotalDecimal.textContent = `${formatDecimalHours(totalMins)} h`;
    el.statNightHours.textContent = formatDurationMinutes(totalNightMins);
    el.statShiftsCount.textContent = String(list.length);
    el.statDaysCount.textContent = `${distinctDays} ${distinctDays === 1 ? 'día' : 'días'}`;

    el.historyEntriesList.innerHTML = '';

    if (list.length === 0) {
      el.historyEntriesList.innerHTML = `
        <div class="empty-state">
          No hay turnos registrados en ${escapeHtml(formatMonthTitle(state.historyYear, state.historyMonth))} con los filtros actuales.
        </div>
      `;
      return;
    }

    // Agrupar por día de entrada
    const groups = new Map();
    list.forEach((entry) => {
      const dayKey = toDateInputValue(new Date(entry.startIso));
      if (!groups.has(dayKey)) groups.set(dayKey, []);
      groups.get(dayKey).push(entry);
    });

    groups.forEach((dayEntries, dayKey) => {
      const dayTotalMins = dayEntries.reduce((acc, e) => acc + e.durationMinutes, 0);
      const groupEl = document.createElement('div');
      groupEl.className = 'day-group';

      const header = document.createElement('div');
      header.className = 'day-header';
      header.innerHTML = `
        <span>${escapeHtml(formatFriendlyDay(dayKey))}</span>
        <span class="day-total">${formatDurationMinutes(dayTotalMins)}</span>
      `;
      groupEl.appendChild(header);

      dayEntries.forEach((entry) => {
        groupEl.appendChild(createEntryCard(entry, false));
      });

      el.historyEntriesList.appendChild(groupEl);
    });
  }

  // ==================== MODAL DE EDICIÓN ====================
  function openEditModal(entryId) {
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;

    const start = new Date(entry.startIso);
    const end = new Date(entry.endIso);

    el.editEntryId.value = entry.id;
    el.editStartDate.value = toDateInputValue(start);
    el.editStartTime.value = toTimeInputValue(start);
    el.editEndDate.value = toDateInputValue(end);
    el.editEndTime.value = toTimeInputValue(end);
    el.editLocationInput.value = entry.location || '';
    state.editSelectedTag = entry.tag || '';
    el.editNotesInput.value = entry.notes || '';

    renderLocationChips(el.editLocationChips, el.editLocationInput, null);
    renderEditTags();
    updateEditPreview();

    el.editModal.classList.remove('hidden');
  }

  function closeEditModal() {
    el.editModal.classList.add('hidden');
  }

  function renderEditTags() {
    renderTagChips(el.editTagChips, state.editSelectedTag, (next) => {
      state.editSelectedTag = next;
      renderEditTags();
    });
  }

  function updateEditPreview() {
    return updateShiftPreview(
      el.editStartDate,
      el.editStartTime,
      el.editEndDate,
      el.editEndTime,
      el.editPreviewBar,
      el.editPreviewText,
      null
    );
  }

  function handleEditSubmit(e) {
    e.preventDefault();
    const result = updateEditPreview();
    if (!result) {
      showToast('Revisa las fechas y horas');
      return;
    }

    const id = el.editEntryId.value;
    const idx = state.entries.findIndex((item) => item.id === id);
    if (idx === -1) return;

    state.entries[idx] = {
      ...state.entries[idx],
      startIso: result.start.toISOString(),
      endIso: result.end.toISOString(),
      durationMinutes: result.durationMinutes,
      nightMinutes: result.nightMinutes,
      location: el.editLocationInput.value.trim(),
      tag: state.editSelectedTag,
      notes: el.editNotesInput.value.trim(),
      updatedAt: new Date().toISOString()
    };

    saveEntries();
    closeEditModal();
    renderRecentEntries();
    renderHistory();
    renderFilterLocationOptions();
    scheduleCloudSync(250);
    showToast('Turno actualizado');
  }

  function deleteEntry(entryId) {
    if (!confirm('¿Seguro que quieres borrar este turno?')) return;
    state.entries = state.entries.filter((e) => e.id !== entryId);
    state.syncMeta.deletedIds[entryId] = new Date().toISOString();
    saveSyncMeta();
    saveEntries();
    closeEditModal();
    renderRecentEntries();
    renderHistory();
    renderFilterLocationOptions();
    scheduleCloudSync(250);
    showToast('Turno borrado');
  }

  // ==================== GESTIÓN DE UBICACIONES ====================
  function renderLocationsManageList() {
    el.locationsManageList.innerHTML = '';
    if (state.locations.length === 0) {
      el.locationsManageList.innerHTML = `
        <li class="empty-state">No tienes ubicaciones guardadas. Añade una arriba.</li>
      `;
      return;
    }

    state.locations.forEach((loc, index) => {
      const li = document.createElement('li');
      li.className = 'manage-item';
      li.innerHTML = `
        <span class="manage-item-name">📍 ${escapeHtml(loc)}</span>
        <button type="button" class="tiny-btn danger">Eliminar</button>
      `;
      li.querySelector('button').addEventListener('click', () => {
        state.locations.splice(index, 1);
        saveLocations(true);
        renderAllLocationUI();
        scheduleCloudSync(250);
        showToast('Ubicación eliminada de la lista');
      });
      el.locationsManageList.appendChild(li);
    });
  }

  // ==================== EXPORTACIÓN Y COPIA DE SEGURIDAD ====================
  function csvEscape(val) {
    const s = String(val ?? '');
    if (s.includes(';') || s.includes('"') || s.includes('\n')) {
      return `"${s.replaceAll('"', '""')}"`;
    }
    return s;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportEntriesToCsv(entries, filename) {
    if (entries.length === 0) {
      showToast('No hay turnos para exportar');
      return;
    }

    const headers = [
      'Fecha entrada',
      'Hora entrada',
      'Fecha salida',
      'Hora salida',
      'Duración (hh:mm)',
      'Horas decimales',
      'Nocturnas (22-06h)',
      'Ubicación',
      'Tipo',
      'Notas'
    ];

    const sorted = [...entries].sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
    const rows = sorted.map((e) => {
      const s = new Date(e.startIso);
      const end = new Date(e.endIso);
      const nightMins = typeof e.nightMinutes === 'number'
        ? e.nightMinutes
        : calculateNightMinutes(e.startIso, e.endIso);

      return [
        toDateInputValue(s),
        toTimeInputValue(s),
        toDateInputValue(end),
        toTimeInputValue(end),
        formatDurationMinutes(e.durationMinutes),
        formatDecimalHours(e.durationMinutes),
        formatDurationMinutes(nightMins),
        e.location || '',
        e.tag || '',
        e.notes || ''
      ].map(csvEscape).join(';');
    });

    // BOM UTF-8 para que Excel abra acentos y columnas correctamente
    const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\n');
    downloadFile(filename, csvContent, 'text/csv;charset=utf-8;');
    showToast(`Exportado ${filename}`);
  }

  async function copyMonthSummary() {
    const list = getFilteredMonthEntries();
    if (list.length === 0) {
      showToast('No hay turnos este mes');
      return;
    }

    const sorted = [...list].sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
    const totalMins = sorted.reduce((acc, e) => acc + e.durationMinutes, 0);
    const totalNightMins = sorted.reduce((acc, e) => acc + (e.nightMinutes || 0), 0);

    const lines = [
      `Control Horario · ${formatMonthTitle(state.historyYear, state.historyMonth).toUpperCase()}`,
      `Total: ${formatDurationMinutes(totalMins)} (${formatDecimalHours(totalMins)} h) | Nocturnas: ${formatDurationMinutes(totalNightMins)}`,
      '----------------------------------------'
    ];

    sorted.forEach((e) => {
      const s = new Date(e.startIso);
      const end = new Date(e.endIso);
      const over = isDifferentLocalDay(e.startIso, e.endIso) ? ' (+1d)' : '';
      const extras = [e.location, e.tag, e.notes].filter(Boolean).join(' · ');
      lines.push(
        `${toDateInputValue(s)} | ${toTimeInputValue(s)}-${toTimeInputValue(end)}${over} (${formatDurationMinutes(e.durationMinutes)})${extras ? ' · ' + extras : ''}`
      );
    });

    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('Resumen copiado al portapapeles');
    } catch {
      downloadFile(`resumen-${state.historyYear}-${pad(state.historyMonth + 1)}.txt`, text, 'text/plain;charset=utf-8;');
      showToast('Resumen descargado en .txt');
    }
  }

  function exportJsonBackup() {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      locations: state.locations,
      entries: state.entries
    };
    const dateStamp = toDateInputValue(new Date());
    downloadFile(`backup-horario-${dateStamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
    showToast('Copia de seguridad descargada');
  }

  function handleImportBackup(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (!Array.isArray(data.entries)) {
          throw new Error('Formato no válido');
        }
        const msg = state.entries.length > 0
          ? `Se importarán ${data.entries.length} turnos y se fusionarán con tus ${state.entries.length} turnos actuales (sin borrar nada). ¿Continuar?`
          : `Se importarán ${data.entries.length} turnos desde la copia de seguridad. ¿Continuar?`;
        if (!confirm(msg)) {
          return;
        }

        const nowIso = new Date().toISOString();
        const byId = new Map();
        state.entries.forEach((entry) => {
          if (entry && entry.id) byId.set(entry.id, entry);
        });

        let addedCount = 0;
        data.entries.forEach((entry) => {
          if (!entry || !entry.startIso || !entry.endIso) return;
          const id = entry.id || generateId();
          if (!byId.has(id)) {
            byId.set(id, { ...entry, id, updatedAt: entry.updatedAt || nowIso });
            // Si ese ID estaba en deletedIds, quitarlo para permitir re-importarlo
            delete state.syncMeta.deletedIds[id];
            addedCount++;
          }
        });

        state.entries = Array.from(byId.values());

        if (Array.isArray(data.locations)) {
          const seen = new Set(state.locations.map((l) => l.toLowerCase()));
          data.locations.forEach((loc) => {
            const clean = String(loc || '').trim();
            if (clean && !seen.has(clean.toLowerCase())) {
              state.locations.push(clean);
              seen.add(clean.toLowerCase());
            }
          });
        }

        saveSyncMeta();
        saveEntries();
        saveLocations(true);
        renderAllLocationUI();
        renderRecentEntries();
        renderHistory();
        scheduleCloudSync(250);
        showToast(addedCount > 0 ? `Fusionados ${addedCount} turnos nuevos` : 'No había turnos nuevos que añadir');
      } catch {
        showToast('El archivo no es una copia válida');
      } finally {
        el.importBackupInput.value = '';
      }
    };
    reader.readAsText(file);
  }

  // ==================== SINCRONIZACIÓN GITHUB (REPO PRIVADO) ====================
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function tsOf(iso) {
    if (!iso) return 0;
    const t = new Date(iso).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function entryTimestamp(entry) {
    return tsOf(entry.updatedAt || entry.endIso || entry.startIso);
  }

  function pruneOldDeletions(deletedMap) {
    const cutoff = Date.now() - 180 * 24 * 60 * 60 * 1000;
    const cleaned = {};
    Object.entries(deletedMap || {}).forEach(([id, iso]) => {
      if (tsOf(iso) >= cutoff) cleaned[id] = iso;
    });
    return cleaned;
  }

  function buildCloudPayload() {
    return {
      version: 2,
      updatedAt: new Date().toISOString(),
      entries: state.entries,
      deletedIds: pruneOldDeletions(state.syncMeta.deletedIds),
      locations: state.locations,
      locationsUpdatedAt: state.syncMeta.locationsUpdatedAt || '',
      activeShift: state.activeShift,
      activeShiftClearedAt: state.syncMeta.activeShiftClearedAt || ''
    };
  }

  /**
   * Fusiona los datos remotos de GitHub con los locales sin perder cambios ni resucitar borrados.
   * Devuelve true si el resultado fusionado difiere del remoto (hay que subir cambios locales).
   */
  function mergeRemoteIntoLocal(remote) {
    if (!remote || typeof remote !== 'object') return true;

    const remoteEntries = Array.isArray(remote.entries) ? remote.entries : [];
    const remoteDeleted = remote.deletedIds && typeof remote.deletedIds === 'object' ? remote.deletedIds : {};

    // 1. Fusionar mapa de borrados (conservar fecha más reciente)
    const mergedDeleted = pruneOldDeletions({ ...state.syncMeta.deletedIds });
    Object.entries(remoteDeleted).forEach(([id, iso]) => {
      if (tsOf(iso) > tsOf(mergedDeleted[id])) {
        mergedDeleted[id] = iso;
      }
    });

    // 2. Fusionar turnos por ID (gana el updatedAt más reciente; borrados ganan si son posteriores)
    const byId = new Map();
    const considerEntry = (entry) => {
      if (!entry || !entry.id) return;
      const prev = byId.get(entry.id);
      if (!prev || entryTimestamp(entry) > entryTimestamp(prev)) {
        byId.set(entry.id, entry);
      }
    };
    state.entries.forEach(considerEntry);
    remoteEntries.forEach(considerEntry);

    const mergedEntries = [];
    byId.forEach((entry, id) => {
      const delTs = tsOf(mergedDeleted[id]);
      if (delTs && delTs >= entryTimestamp(entry)) return;
      mergedEntries.push(entry);
    });
    mergedEntries.sort((a, b) => new Date(b.startIso) - new Date(a.startIso));

    // 3. Fusionar ubicaciones
    const localLocTs = tsOf(state.syncMeta.locationsUpdatedAt);
    const remoteLocTs = tsOf(remote.locationsUpdatedAt);
    let mergedLocations = [...state.locations];
    let mergedLocUpdatedAt = state.syncMeta.locationsUpdatedAt;

    if (Array.isArray(remote.locations)) {
      if (remoteLocTs > localLocTs) {
        mergedLocations = [...remote.locations];
        mergedLocUpdatedAt = remote.locationsUpdatedAt;
      } else if (localLocTs === 0 && remote.locations.length > 0) {
        // Dispositivo nuevo sin modificaciones locales: adopta lista remota
        mergedLocations = [...remote.locations];
        mergedLocUpdatedAt = remote.locationsUpdatedAt || new Date().toISOString();
      } else if (remoteLocTs === localLocTs) {
        const seen = new Set(mergedLocations.map((l) => l.toLowerCase()));
        remote.locations.forEach((l) => {
          if (!seen.has(l.toLowerCase())) {
            mergedLocations.push(l);
            seen.add(l.toLowerCase());
          }
        });
      }
    }

    // 4. Fusionar turno activo en vivo
    const localActive = state.activeShift;
    const remoteActive = remote.activeShift || null;
    const localActiveTs = localActive ? tsOf(localActive.updatedAt || localActive.startIso) : 0;
    const remoteActiveTs = remoteActive ? tsOf(remoteActive.updatedAt || remoteActive.startIso) : 0;
    const maxClearedTs = Math.max(
      tsOf(state.syncMeta.activeShiftClearedAt),
      tsOf(remote.activeShiftClearedAt)
    );
    const maxActiveTs = Math.max(localActiveTs, remoteActiveTs);

    let mergedActive = null;
    if (maxActiveTs > maxClearedTs) {
      mergedActive = localActiveTs >= remoteActiveTs ? localActive : remoteActive;
    }
    const mergedClearedAt = maxClearedTs ? new Date(maxClearedTs).toISOString() : '';

    // Aplicar estado fusionado localmente
    state.entries = mergedEntries;
    state.locations = mergedLocations;
    state.activeShift = mergedActive;
    state.syncMeta.deletedIds = mergedDeleted;
    state.syncMeta.locationsUpdatedAt = mergedLocUpdatedAt;
    state.syncMeta.activeShiftClearedAt = mergedClearedAt;

    saveEntries();
    saveLocations(false);
    saveActiveShift();
    saveSyncMeta();

    // Comprobar si la fusión contiene novedades que todavía no están en remoto
    const remoteCore = JSON.stringify({
      entries: [...remoteEntries].sort((a, b) => new Date(b.startIso) - new Date(a.startIso)),
      locations: Array.isArray(remote.locations) ? remote.locations : [],
      activeShift: remoteActive
    });
    const mergedCore = JSON.stringify({
      entries: mergedEntries,
      locations: mergedLocations,
      activeShift: mergedActive
    });
    return remoteCore !== mergedCore;
  }

  function renderSyncUI() {
    const configured = isSyncConfigured();
    el.syncCard.classList.toggle('connected', configured);
    el.syncNowBtn.classList.toggle('hidden', !configured);
    el.syncDisconnectBtn.classList.toggle('hidden', !configured);

    if (configured) {
      if (!el.syncOwnerInput.value) el.syncOwnerInput.value = state.syncConfig.owner;
      if (!el.syncRepoInput.value) el.syncRepoInput.value = state.syncConfig.repo;
      if (!el.syncTokenInput.value) el.syncTokenInput.value = state.syncConfig.token;
    } else {
      if (!el.syncOwnerInput.value) el.syncOwnerInput.value = DEFAULT_SYNC_OWNER;
      if (!el.syncRepoInput.value) el.syncRepoInput.value = DEFAULT_SYNC_REPO;
    }

    el.topbarSyncBtn.className = 'sync-pill';

    if (!configured) {
      el.topbarSyncLabel.textContent = 'Local';
      el.syncStatusBadge.textContent = 'Solo local';
      el.syncStatusBadge.className = 'badge';
      el.syncStatusDetail.innerHTML =
        'Conecta un repositorio <strong>privado</strong> de GitHub para sincronizar automáticamente tus turnos y ubicaciones entre el PC y el iPhone. Tu token solo se guarda en este dispositivo.';
      return;
    }

    const lastTime = state.syncConfig.lastSyncedAt
      ? new Date(state.syncConfig.lastSyncedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
      : '';

    if (state.syncStatus === 'syncing') {
      el.topbarSyncBtn.classList.add('syncing');
      el.topbarSyncLabel.textContent = 'Sincronizando...';
      el.syncStatusBadge.textContent = 'Sincronizando...';
      el.syncStatusBadge.className = 'badge badge-info';
      el.syncStatusDetail.textContent = `Conectando con ${state.syncConfig.owner}/${state.syncConfig.repo}...`;
    } else if (state.syncStatus === 'error') {
      el.topbarSyncBtn.classList.add('error');
      el.topbarSyncLabel.textContent = 'Error sync';
      el.syncStatusBadge.textContent = 'Error de conexión';
      el.syncStatusBadge.className = 'badge';
      el.syncStatusDetail.textContent = state.syncErrorMessage || 'No se pudo sincronizar con GitHub.';
    } else if (state.syncStatus === 'pending') {
      el.topbarSyncBtn.classList.add('pending');
      el.topbarSyncLabel.textContent = 'Pendiente';
      el.syncStatusBadge.textContent = 'Pendiente de red';
      el.syncStatusBadge.className = 'badge badge-night';
      el.syncStatusDetail.textContent =
        'Hay cambios guardados en local. Se subirán automáticamente en cuanto haya conexión.';
    } else {
      el.topbarSyncBtn.classList.add('synced');
      el.topbarSyncLabel.textContent = 'Nube';
      el.syncStatusBadge.textContent = lastTime ? `Sincronizado · ${lastTime}` : 'Conectada';
      el.syncStatusBadge.className = 'badge badge-running';
      el.syncStatusDetail.textContent = `Sincronizado con el repositorio privado ${state.syncConfig.owner}/${state.syncConfig.repo}${lastTime ? ` (última vez a las ${lastTime})` : ''}.`;
    }
  }

  function scheduleCloudSync(delayMs = 350) {
    if (!isSyncConfigured()) return;
    state.syncMeta.pendingPush = true;
    saveSyncMeta();
    if (!navigator.onLine) {
      state.syncStatus = 'pending';
      renderSyncUI();
      return;
    }
    clearTimeout(state.syncDebounceTimer);
    state.syncDebounceTimer = setTimeout(() => {
      syncWithGitHub({ pushIfLocalChanges: true, silent: true });
    }, delayMs);
  }

  async function githubApiFetch(path, options = {}) {
    const cfg = state.syncConfig;
    const url = `https://api.github.com${path}`;
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cfg.token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {})
    };
    return fetch(url, {
      method: options.method || 'GET',
      cache: 'no-store',
      headers,
      body: options.body
    });
  }

  function humanizeGitHubError(status, fallback) {
    if (status === 401) return 'Token inválido o caducado. Revísalo en Sitios y Datos.';
    if (status === 403) return 'El token no tiene permisos de escritura sobre ese repositorio.';
    if (status === 404) return 'Repositorio no encontrado. Asegúrate de crearlo antes en GitHub.';
    if (status === 422) return 'No se pudo guardar el archivo en GitHub (error 422).';
    return fallback || `Error de GitHub (HTTP ${status}).`;
  }

  async function syncWithGitHub({ pushIfLocalChanges = false, silent = false, verifyPrivate = false } = {}) {
    if (!isSyncConfigured()) return false;

    if (!navigator.onLine) {
      state.syncStatus = 'pending';
      renderSyncUI();
      if (!silent) showToast('Sin conexión · Guardado en local');
      return false;
    }

    if (state.syncInFlight) {
      state.syncQueued = true;
      return false;
    }

    state.syncInFlight = true;
    state.syncStatus = 'syncing';
    state.syncErrorMessage = '';
    renderSyncUI();

    const cfg = state.syncConfig;
    const owner = encodeURIComponent(cfg.owner);
    const repo = encodeURIComponent(cfg.repo);
    const contentsPath = `/repos/${owner}/${repo}/contents/${GITHUB_DATA_FILE}`;

    try {
      // 1. Si se pide verificar (al conectar), comprobar que existe y es PRIVADO
      if (verifyPrivate) {
        const repoRes = await githubApiFetch(`/repos/${owner}/${repo}`);
        if (!repoRes.ok) {
          throw new Error(humanizeGitHubError(repoRes.status));
        }
        const repoInfo = await repoRes.json();
        if (!repoInfo.private) {
          throw new Error(
            `El repositorio "${cfg.repo}" es PÚBLICO. Por privacidad, crea uno PRIVADO (ej. control-horario-datos) para guardar tus horarios.`
          );
        }
      }

      // 2. Ejecutar pull -> merge -> push (con 1 reintento automático si hay conflicto 409)
      for (let attempt = 0; attempt < 2; attempt++) {
        let remoteSha = null;
        let shouldPush = pushIfLocalChanges || state.syncMeta.pendingPush;

        const getRes = await githubApiFetch(contentsPath);
        if (getRes.status === 200) {
          const fileObj = await getRes.json();
          remoteSha = fileObj.sha || null;
          if (fileObj.content) {
            const decoded = base64ToUtf8(fileObj.content);
            const remoteData = JSON.parse(decoded);
            const hasLocalDiff = mergeRemoteIntoLocal(remoteData);
            if (hasLocalDiff) shouldPush = true;
          }
        } else if (getRes.status === 404) {
          // Archivo o rama aún no creados en el repo privado
          remoteSha = null;
          shouldPush = true;
        } else {
          throw new Error(humanizeGitHubError(getRes.status));
        }

        if (shouldPush) {
          const payload = buildCloudPayload();
          const jsonText = JSON.stringify(payload, null, 2);
          const putBody = {
            message: `Sync horario ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
            content: utf8ToBase64(jsonText)
          };
          if (remoteSha) putBody.sha = remoteSha;

          const putRes = await githubApiFetch(contentsPath, {
            method: 'PUT',
            body: JSON.stringify(putBody)
          });

          if (putRes.status === 409 && attempt === 0) {
            // Otro dispositivo subió justo a la vez: reintentar fusionando de nuevo
            continue;
          }

          if (!putRes.ok) {
            throw new Error(humanizeGitHubError(putRes.status));
          }

          const putData = await putRes.json();
          cfg.lastSha = putData?.content?.sha || remoteSha;
        } else {
          cfg.lastSha = remoteSha;
        }

        break;
      }

      cfg.lastSyncedAt = new Date().toISOString();
      state.syncMeta.pendingPush = false;
      state.syncStatus = 'synced';
      state.lastAutoPullMs = Date.now();
      saveSyncConfig();
      saveSyncMeta();

      // Refrescar toda la interfaz con los datos sincronizados
      renderLiveCard();
      renderAllLocationUI();
      renderRecentEntries();
      renderHistory();
      renderSyncUI();

      if (!silent) showToast('Sincronizado con GitHub ☁️');
      return true;
    } catch (err) {
      const msg = err?.message || 'Error de conexión con GitHub';
      state.syncErrorMessage = msg;
      state.syncStatus = navigator.onLine ? 'error' : 'pending';
      renderSyncUI();
      if (!silent) showToast(msg);
      return false;
    } finally {
      state.syncInFlight = false;
      if (state.syncQueued) {
        state.syncQueued = false;
        syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: true });
      }
    }
  }

  async function handleSyncConfigSubmit(e) {
    e.preventDefault();
    const owner = el.syncOwnerInput.value.trim();
    const repo = el.syncRepoInput.value.trim();
    const token = el.syncTokenInput.value.trim();

    if (!owner || !repo || !token) {
      showToast('Rellena usuario, repositorio privado y token');
      return;
    }

    const previous = state.syncConfig;
    state.syncConfig = {
      owner,
      repo,
      token,
      lastSha: previous?.repo === repo && previous?.owner === owner ? previous.lastSha : null,
      lastSyncedAt: previous?.lastSyncedAt || ''
    };
    saveSyncConfig();

    const ok = await syncWithGitHub({
      pushIfLocalChanges: state.entries.length > 0 || Boolean(state.activeShift),
      silent: false,
      verifyPrivate: true
    });

    if (!ok && state.syncErrorMessage.includes('PÚBLICO')) {
      // Revertir si intentó usar un repo público
      state.syncConfig = previous || null;
      saveSyncConfig();
      state.syncStatus = isSyncConfigured() ? 'synced' : 'local';
      renderSyncUI();
    }
  }

  function handleSyncDisconnect() {
    if (!confirm('¿Desconectar este dispositivo de GitHub? Tus datos locales y los de GitHub se conservan intactos.')) {
      return;
    }
    state.syncConfig = null;
    state.syncStatus = 'local';
    state.syncErrorMessage = '';
    saveSyncConfig();
    el.syncTokenInput.value = '';
    renderSyncUI();
    showToast('Sincronización desconectada en este dispositivo');
  }

  // ==================== EVENTOS E INICIO ====================
  function bindEvents() {
    // Navegación
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    el.goToHistoryBtn.addEventListener('click', () => switchView('history'));

    // Tema y botón de sincronización en cabecera
    el.themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });

    el.topbarSyncBtn.addEventListener('click', () => {
      if (isSyncConfigured()) {
        syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: false });
      } else {
        switchView('settings');
      }
    });

    // Configuración de sincronización GitHub
    el.syncConfigForm.addEventListener('submit', handleSyncConfigSubmit);
    el.syncNowBtn.addEventListener('click', () => {
      syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: false });
    });
    el.syncDisconnectBtn.addEventListener('click', handleSyncDisconnect);

    // Sincronización automática al recuperar red o volver a abrir la app
    window.addEventListener('online', () => {
      if (isSyncConfigured()) {
        syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: true });
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && isSyncConfigured()) {
        const elapsed = Date.now() - state.lastAutoPullMs;
        if (state.syncMeta.pendingPush || elapsed > 15000) {
          syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: true });
        }
      }
    });

    // Fichaje en vivo
    el.startShiftBtn.addEventListener('click', startLiveShift);
    el.stopShiftBtn.addEventListener('click', stopLiveShift);
    el.cancelShiftBtn.addEventListener('click', cancelLiveShift);

    el.liveLocationInput.addEventListener('input', () => {
      syncLiveMetadata(1500);
      renderLocationChips(el.liveLocationChips, el.liveLocationInput, el.liveSaveLocBtn, () => syncLiveMetadata(350));
    });
    el.liveSaveLocBtn.addEventListener('click', () => {
      addLocationIfNew(el.liveLocationInput.value);
    });
    el.liveNotesInput.addEventListener('input', () => syncLiveMetadata(1500));
    el.liveStartAdjustInput.addEventListener('change', () => {
      if (!state.activeShift || !el.liveStartAdjustInput.value) return;
      const adjusted = new Date(el.liveStartAdjustInput.value);
      if (Number.isNaN(adjusted.getTime()) || adjusted > new Date()) {
        showToast('La entrada no puede ser futura');
        el.liveStartAdjustInput.value = toDateTimeLocalValue(new Date(state.activeShift.startIso));
        return;
      }
      state.activeShift.startIso = adjusted.toISOString();
      state.activeShift.updatedAt = new Date().toISOString();
      saveActiveShift();
      renderLiveCard();
      scheduleCloudSync(250);
      showToast('Hora de entrada ajustada');
    });

    // Registro manual
    el.manualStartDate.addEventListener('change', () => {
      autoAdjustManualEndDate();
      updateManualPreview();
    });
    el.manualStartTime.addEventListener('change', () => {
      autoAdjustManualEndDate();
      updateManualPreview();
    });
    el.manualEndTime.addEventListener('change', () => {
      autoAdjustManualEndDate();
      updateManualPreview();
    });
    el.manualEndDate.addEventListener('change', () => {
      state.manualEndDateTouched = true;
      updateManualPreview();
    });
    el.manualLocationInput.addEventListener('input', () => {
      renderLocationChips(el.manualLocationChips, el.manualLocationInput, el.manualSaveLocBtn);
    });
    el.manualSaveLocBtn.addEventListener('click', () => {
      addLocationIfNew(el.manualLocationInput.value);
    });
    el.manualForm.addEventListener('submit', handleManualSubmit);

    // Historial
    el.prevMonthBtn.addEventListener('click', () => {
      state.historyMonth--;
      if (state.historyMonth < 0) {
        state.historyMonth = 11;
        state.historyYear--;
      }
      renderHistory();
    });
    el.nextMonthBtn.addEventListener('click', () => {
      state.historyMonth++;
      if (state.historyMonth > 11) {
        state.historyMonth = 0;
        state.historyYear++;
      }
      renderHistory();
    });
    el.currentMonthBtn.addEventListener('click', () => {
      const now = new Date();
      state.historyYear = now.getFullYear();
      state.historyMonth = now.getMonth();
      renderHistory();
    });
    el.filterLocationSelect.addEventListener('change', renderHistory);
    el.filterSearchInput.addEventListener('input', renderHistory);
    el.exportMonthCsvBtn.addEventListener('click', () => {
      const entries = getFilteredMonthEntries();
      const fname = `horario-${state.historyYear}-${pad(state.historyMonth + 1)}.csv`;
      exportEntriesToCsv(entries, fname);
    });
    el.copyMonthSummaryBtn.addEventListener('click', copyMonthSummary);

    // Ajustes y ubicaciones
    el.addLocationForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = el.newLocationInput.value.trim();
      if (!val) return;
      if (!addLocationIfNew(val)) {
        showToast('Esa ubicación ya existe');
        return;
      }
      el.newLocationInput.value = '';
    });

    el.exportAllCsvBtn.addEventListener('click', () => {
      const stamp = toDateInputValue(new Date());
      exportEntriesToCsv(state.entries, `horario-completo-${stamp}.csv`);
    });
    el.exportBackupBtn.addEventListener('click', exportJsonBackup);
    el.importBackupInput.addEventListener('change', handleImportBackup);

    el.clearAllDataBtn.addEventListener('click', () => {
      if (state.entries.length === 0) {
        showToast('No hay turnos que borrar');
        return;
      }
      if (!confirm(`¿Seguro que quieres borrar TODOS los ${state.entries.length} turnos guardados?`)) return;
      const nowIso = new Date().toISOString();
      state.entries.forEach((entry) => {
        if (entry.id) state.syncMeta.deletedIds[entry.id] = nowIso;
      });
      state.entries = [];
      saveSyncMeta();
      saveEntries();
      renderRecentEntries();
      renderHistory();
      renderFilterLocationOptions();
      scheduleCloudSync(250);
      showToast('Todos los turnos han sido borrados');
    });

    // Modal edición
    el.closeEditModalBtn.addEventListener('click', closeEditModal);
    el.editModal.addEventListener('click', (e) => {
      if (e.target === el.editModal) closeEditModal();
    });
    [el.editStartDate, el.editStartTime, el.editEndDate, el.editEndTime].forEach((input) => {
      input.addEventListener('change', updateEditPreview);
    });
    el.editLocationInput.addEventListener('input', () => {
      renderLocationChips(el.editLocationChips, el.editLocationInput, null);
    });
    el.editForm.addEventListener('submit', handleEditSubmit);
    el.deleteFromModalBtn.addEventListener('click', () => {
      deleteEntry(el.editEntryId.value);
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function init() {
    el.currentDateLabel.textContent = new Date().toLocaleDateString('es-ES', {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });

    loadState();
    bindEvents();
    initManualFormDefaults();
    renderManualTags();
    renderLiveCard();
    renderAllLocationUI();
    renderRecentEntries();
    renderSyncUI();
    registerServiceWorker();

    if (isSyncConfigured()) {
      syncWithGitHub({ pushIfLocalChanges: state.syncMeta.pendingPush, silent: true });
    }
  }

  init();
})();
