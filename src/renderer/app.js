(function () {
  'use strict';

  const logic = window.StudyTimeLogic;
  const api = window.studyAPI;
  const audio = window.StudyAudio;

  let appState = null;
  let currentView = 'timer';
  let selectedMode = 'timer';
  let selectedYear = new Date().getFullYear();
  let selectedDateKey = logic.toLocalDateKey(Date.now());
  let lastWindowTitle = 'StudyIdiot';
  let toastTimer = null;

  const els = {
    navTimer: document.getElementById('nav-timer'),
    navHistory: document.getElementById('nav-history'),
    viewTimer: document.getElementById('view-timer'),
    viewHistory: document.getElementById('view-history'),
    btnTheme: document.getElementById('btn-theme'),
    themeLabel: document.getElementById('theme-label'),
    btnFullscreen: document.getElementById('btn-fullscreen'),
    fullscreenLabel: document.getElementById('fullscreen-label'),

    bannerWarning: document.getElementById('banner-warning'),
    bannerWarningText: document.getElementById('banner-warning-text'),
    btnDismissWarning: document.getElementById('btn-dismiss-warning'),
    bannerSaveError: document.getElementById('banner-save-error'),
    bannerSaveErrorText: document.getElementById('banner-save-error-text'),
    btnRetrySave: document.getElementById('btn-retry-save'),

    modeTabs: Array.from(document.querySelectorAll('.mode-tab')),
    inputSubject: document.getElementById('input-subject'),
    phaseBadge: document.getElementById('phase-badge'),
    clockDisplay: document.getElementById('clock-display'),
    progressFill: document.getElementById('progress-fill'),
    pomodoroStatus: document.getElementById('pomodoro-status'),

    configTimer: document.getElementById('config-timer'),
    configPomodoro: document.getElementById('config-pomodoro'),
    configStopwatch: document.getElementById('config-stopwatch'),
    timerHours: document.getElementById('timer-hours'),
    timerMinutes: document.getElementById('timer-minutes'),
    timerSeconds: document.getElementById('timer-seconds'),
    presetBtns: Array.from(document.querySelectorAll('.preset-btn')),

    pomFocus: document.getElementById('pom-focus'),
    pomShort: document.getElementById('pom-short'),
    pomLong: document.getElementById('pom-long'),
    pomRounds: document.getElementById('pom-rounds'),

    btnStart: document.getElementById('btn-start'),
    btnPause: document.getElementById('btn-pause'),
    btnResume: document.getElementById('btn-resume'),
    btnEndBreak: document.getElementById('btn-end-break'),
    btnFinish: document.getElementById('btn-finish'),
    btnReset: document.getElementById('btn-reset'),
    quickBreakRow: document.getElementById('quick-break-row'),
    quickBreakBtns: Array.from(document.querySelectorAll('.quick-break-btn')),
    selectAlarm: document.getElementById('select-alarm'),
    timerTodayTotal: document.getElementById('timer-today-total'),

    statToday: document.getElementById('stat-today'),
    statWeek: document.getElementById('stat-week'),
    statMonth: document.getElementById('stat-month'),
    statAll: document.getElementById('stat-all'),
    statCurrentStreak: document.getElementById('stat-current-streak'),
    statLongestStreak: document.getElementById('stat-longest-streak'),
    selectYear: document.getElementById('select-year'),
    heatmapContainer: document.getElementById('heatmap-container'),
    heatmapTooltip: document.getElementById('heatmap-tooltip'),

    selectedDayHeading: document.getElementById('selected-day-heading'),
    selectedDaySummary: document.getElementById('selected-day-summary'),
    sessionsList: document.getElementById('sessions-list'),
    btnAddSession: document.getElementById('btn-add-session'),
    btnExportCsv: document.getElementById('btn-export-csv'),

    modalReset: document.getElementById('modal-reset'),
    btnResetCancel: document.getElementById('btn-reset-cancel'),
    btnResetConfirm: document.getElementById('btn-reset-confirm'),

    modalGap: document.getElementById('modal-gap'),
    modalGapMessage: document.getElementById('modal-gap-message'),
    btnGapDiscard: document.getElementById('btn-gap-discard'),
    btnGapCount: document.getElementById('btn-gap-count'),

    modalSession: document.getElementById('modal-session'),
    modalSessionTitle: document.getElementById('modal-session-title'),
    formSession: document.getElementById('form-session'),
    sessionEditId: document.getElementById('session-edit-id'),
    sessionDate: document.getElementById('session-date'),
    sessionStart: document.getElementById('session-start'),
    sessionEnd: document.getElementById('session-end'),
    sessionMode: document.getElementById('session-mode'),
    sessionSubject: document.getElementById('session-subject'),
    sessionFormError: document.getElementById('session-form-error'),
    btnSessionCancel: document.getElementById('btn-session-cancel'),

    toast: document.getElementById('toast')
  };

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.add('hidden');
    }, 3200);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    els.themeLabel.textContent = theme === 'dark' ? 'Light' : 'Dark';
  }

  function switchView(view) {
    currentView = view;
    const isTimer = view === 'timer';
    els.navTimer.classList.toggle('active', isTimer);
    els.navHistory.classList.toggle('active', !isTimer);
    els.viewTimer.classList.toggle('hidden', !isTimer);
    els.viewHistory.classList.toggle('hidden', isTimer);
    if (!isTimer) {
      renderHistory();
    }
  }

  function getTimerInputDurationMs() {
    const h = Math.max(0, Math.min(23, Number(els.timerHours.value) || 0));
    const m = Math.max(0, Math.min(59, Number(els.timerMinutes.value) || 0));
    const s = Math.max(0, Math.min(59, Number(els.timerSeconds.value) || 0));
    return ((h * 3600) + (m * 60) + s) * 1000;
  }

  function setTimerInputMinutes(totalMinutes) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    els.timerHours.value = String(h);
    els.timerMinutes.value = String(m);
    els.timerSeconds.value = '0';
    renderClock();
  }

  function syncSettingsInputs() {
    if (!appState) return;
    applyTheme(appState.settings.theme);
    els.selectAlarm.value = appState.settings.alarmSound || 'chime';
    const pom = appState.settings.pomodoro;
    if (document.activeElement !== els.pomFocus) els.pomFocus.value = String(pom.focusMinutes);
    if (document.activeElement !== els.pomShort) els.pomShort.value = String(pom.shortBreakMinutes);
    if (document.activeElement !== els.pomLong) els.pomLong.value = String(pom.longBreakMinutes);
    if (document.activeElement !== els.pomRounds) els.pomRounds.value = String(pom.roundsBeforeLongBreak);
  }

  function renderBanners() {
    if (!appState) return;
    if (appState.loadWarning) {
      els.bannerWarningText.textContent = appState.loadWarning;
      els.bannerWarning.classList.remove('hidden');
    } else {
      els.bannerWarning.classList.add('hidden');
    }

    if (appState.saveError) {
      els.bannerSaveErrorText.textContent = `Save error (session kept safely in memory): ${appState.saveError}`;
      els.bannerSaveError.classList.remove('hidden');
    } else {
      els.bannerSaveError.classList.add('hidden');
    }
  }

  function renderGapModal() {
    if (!appState || !appState.pendingGap) {
      els.modalGap.classList.add('hidden');
      return;
    }
    const mins = Math.round(appState.pendingGap.gapMs / 60000);
    els.modalGapMessage.textContent =
      `The computer slept or StudyIdiot was closed for about ${mins} minutes while your timer was running.`;
    els.modalGap.classList.remove('hidden');
  }

  function renderTimerControls() {
    const active = appState ? appState.activeSession : null;
    if (active) {
      selectedMode = active.mode;
    }

    for (const tab of els.modeTabs) {
      tab.classList.toggle('active', tab.dataset.mode === selectedMode);
      tab.disabled = Boolean(active);
    }

    els.configTimer.classList.toggle('hidden', Boolean(active) || selectedMode !== 'timer');
    els.configPomodoro.classList.toggle('hidden', Boolean(active) || selectedMode !== 'pomodoro');
    els.configStopwatch.classList.toggle('hidden', Boolean(active) || selectedMode !== 'stopwatch');

    if (active && typeof active.subject === 'string') {
      els.inputSubject.value = active.subject;
    }
    els.inputSubject.disabled = Boolean(active);

    const inQuickBreak = Boolean(active && active.quickBreak);
    els.btnStart.classList.toggle('hidden', Boolean(active));
    els.btnPause.classList.toggle('hidden', !active || active.status !== 'running' || inQuickBreak);
    els.btnResume.classList.toggle('hidden', !active || active.status !== 'paused' || inQuickBreak);
    els.btnEndBreak.classList.toggle('hidden', !inQuickBreak);
    els.btnFinish.classList.toggle('hidden', !active);
    els.btnReset.classList.toggle('hidden', !active);

    els.quickBreakRow.classList.toggle('hidden', selectedMode !== 'timer');
    const canTakeBreak = Boolean(
      active &&
      active.mode === 'timer' &&
      active.status === 'running' &&
      !active.quickBreak
    );
    for (const btn of els.quickBreakBtns) {
      btn.disabled = !canTakeBreak;
    }
  }

  function renderClock() {
    if (!appState) return;
    const nowMs = Date.now();
    const active = appState.activeSession;
    const totals = logic.computeTotals(appState.sessions, nowMs);
    els.timerTodayTotal.textContent = logic.formatDurationHuman(totals.todaySeconds);

    let displayText = '00:00';
    let titleText = 'StudyIdiot';
    let progressPct = 0;
    let badgeText = 'Ready';
    let badgeClass = 'phase-badge';
    let fillBreak = false;

    if (active) {
      const effectiveNow = appState.pendingGap ? appState.pendingGap.lastHeartbeatMs : nowMs;
      if (active.mode === 'stopwatch') {
        const elapsedMs = logic.computeActiveElapsedMs(active, effectiveNow);
        displayText = logic.formatDurationClock(elapsedMs, true);
        titleText = `${displayText} — StudyIdiot`;
        badgeText = active.status === 'paused' ? 'Paused' : 'Stopwatch';
        if (active.status === 'paused') badgeClass += ' paused';
        progressPct = 100;
      } else {
        const remainingMs = logic.computeRemainingMs(active, effectiveNow) || 0;
        const totalMs = active.targetDurationMs || 1;
        displayText = logic.formatDurationClock(remainingMs, totalMs >= 3600000);
        progressPct = Math.min(100, Math.max(0, ((totalMs - remainingMs) / totalMs) * 100));

        if (active.mode === 'pomodoro') {
          const pom = active.pomodoro || appState.settings.pomodoro;
          if (active.phase === 'focus') {
            badgeText = active.status === 'paused'
              ? `Paused · Focus ${pom.round}/${pom.roundsBeforeLongBreak}`
              : `Focus Round ${pom.round} of ${pom.roundsBeforeLongBreak}`;
            titleText = `${displayText} Focus — StudyIdiot`;
          } else if (active.phase === 'longBreak') {
            badgeText = active.status === 'paused' ? 'Paused · Long Break' : 'Long Break';
            badgeClass += ' break';
            fillBreak = true;
            titleText = `${displayText} Break — StudyIdiot`;
          } else {
            badgeText = active.status === 'paused' ? 'Paused · Break' : 'Short Break';
            badgeClass += ' break';
            fillBreak = true;
            titleText = `${displayText} Break — StudyIdiot`;
          }
          if (active.status === 'paused') badgeClass += ' paused';
          els.pomodoroStatus.textContent = active.phase === 'focus'
            ? 'Break starts automatically when this focus round ends.'
            : 'Next focus round will wait for you to press Start.';
          els.pomodoroStatus.classList.remove('hidden');
        } else if (active.mode === 'timer' && active.quickBreak) {
          const qb = active.quickBreak;
          const breakRemainingMs = logic.computeQuickBreakRemainingMs(active, nowMs) || 0;
          const studyRemainingMs = logic.computeRemainingMs(active, qb.startedAtMs) || 0;
          const studyText = logic.formatDurationClock(studyRemainingMs, active.targetDurationMs >= 3600000);
          displayText = logic.formatDurationClock(breakRemainingMs, false);
          progressPct = Math.min(100, Math.max(0, ((qb.durationMs - breakRemainingMs) / qb.durationMs) * 100));
          badgeText = 'Quick Break';
          badgeClass += ' break';
          fillBreak = true;
          titleText = `${displayText} Break — StudyIdiot`;
          els.pomodoroStatus.textContent = `Study timer paused at ${studyText} remaining`;
          els.pomodoroStatus.classList.remove('hidden');
        } else {
          badgeText = active.status === 'paused' ? 'Paused' : 'Focus Timer';
          if (active.status === 'paused') badgeClass += ' paused';
          titleText = `${displayText} — StudyIdiot`;
          els.pomodoroStatus.classList.add('hidden');
        }
      }
    } else {
      if (selectedMode === 'timer') {
        const ms = getTimerInputDurationMs();
        displayText = logic.formatDurationClock(ms, ms >= 3600000);
        badgeText = 'Timer Ready';
        els.pomodoroStatus.classList.add('hidden');
      } else if (selectedMode === 'pomodoro') {
        const pom = appState.settings.pomodoro;
        const focusMs = pom.focusMinutes * 60 * 1000;
        displayText = logic.formatDurationClock(focusMs, focusMs >= 3600000);
        badgeText = `Focus Round ${appState.pomodoroNextRound} of ${pom.roundsBeforeLongBreak}`;
        els.pomodoroStatus.textContent = `Focus ${pom.focusMinutes}m · Break ${pom.shortBreakMinutes}m · Long break ${pom.longBreakMinutes}m after ${pom.roundsBeforeLongBreak} rounds`;
        els.pomodoroStatus.classList.remove('hidden');
      } else {
        displayText = '00:00:00';
        badgeText = 'Stopwatch Ready';
        els.pomodoroStatus.classList.add('hidden');
      }
    }

    els.phaseBadge.textContent = badgeText;
    els.phaseBadge.className = badgeClass;
    els.clockDisplay.textContent = displayText;
    els.progressFill.style.width = `${progressPct}%`;
    els.progressFill.classList.toggle('break', fillBreak);

    if (titleText !== lastWindowTitle) {
      lastWindowTitle = titleText;
      document.title = titleText;
      api.setWindowTitle(titleText);
    }
  }

  function getAvailableYears(sessions) {
    const currentYear = new Date().getFullYear();
    const years = new Set([currentYear]);
    for (const s of sessions || []) {
      if (s && s.dateKey && s.dateKey.length >= 4) {
        const y = Number(s.dateKey.slice(0, 4));
        if (Number.isFinite(y)) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => b - a);
  }

  function renderHistory() {
    if (!appState) return;
    const nowMs = Date.now();
    const todayKey = logic.toLocalDateKey(nowMs);
    const totals = logic.computeTotals(appState.sessions, nowMs);
    const streaks = logic.computeStreaks(totals.dailyTotals, todayKey);

    els.statToday.textContent = logic.formatDurationHuman(totals.todaySeconds);
    els.statWeek.textContent = logic.formatDurationHuman(totals.weekSeconds);
    els.statMonth.textContent = logic.formatDurationHuman(totals.monthSeconds);
    els.statAll.textContent = logic.formatDurationHuman(totals.allTimeSeconds);
    els.statCurrentStreak.textContent = `${streaks.currentStreak}d`;
    els.statLongestStreak.textContent = `${streaks.longestStreak}d`;

    const years = getAvailableYears(appState.sessions);
    if (!years.includes(selectedYear)) {
      selectedYear = years[0];
    }
    els.selectYear.innerHTML = '';
    for (const y of years) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      if (y === selectedYear) opt.selected = true;
      els.selectYear.appendChild(opt);
    }

    renderHeatmap(selectedYear, totals.dailyTotals);
    renderDaySessions(selectedDateKey, totals.dailyTotals);
  }

  function renderHeatmap(year, dailyTotals) {
    const grid = logic.buildHeatmapGrid(year, dailyTotals);
    const wrapper = els.heatmapContainer;
    wrapper.innerHTML = '';

    const monthsDiv = document.createElement('div');
    monthsDiv.className = 'heatmap-months';
    for (const m of grid.monthLabels) {
      const span = document.createElement('span');
      span.className = 'heatmap-month-label';
      span.textContent = m.label;
      span.style.left = `${m.weekIndex * 16}px`;
      monthsDiv.appendChild(span);
    }

    const weekdaysDiv = document.createElement('div');
    weekdaysDiv.className = 'heatmap-weekdays';
    const weekdayNames = ['', 'Mon', '', 'Wed', '', 'Fri', ''];
    for (const name of weekdayNames) {
      const span = document.createElement('span');
      span.textContent = name;
      weekdaysDiv.appendChild(span);
    }

    const gridDiv = document.createElement('div');
    gridDiv.className = 'heatmap-grid';

    for (const week of grid.weeks) {
      const weekCol = document.createElement('div');
      weekCol.className = 'heatmap-week';
      for (const day of week) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = `heatmap-day level-${day.level}`;
        if (!day.inYear) {
          cell.classList.add('out-of-year');
          cell.tabIndex = -1;
        } else {
          if (day.dateKey === selectedDateKey) {
            cell.classList.add('selected');
          }
          cell.dataset.dateKey = day.dateKey;
          cell.dataset.totalSeconds = String(day.totalSeconds);
          const formatted = `${day.dateKey} · ${logic.formatDurationHuman(day.totalSeconds)}`;
          cell.setAttribute('aria-label', formatted);

          cell.addEventListener('mouseenter', (ev) => showHeatmapTooltip(ev, formatted));
          cell.addEventListener('mousemove', (ev) => moveHeatmapTooltip(ev));
          cell.addEventListener('mouseleave', hideHeatmapTooltip);
          cell.addEventListener('click', () => {
            selectedDateKey = day.dateKey;
            renderHistory();
          });
        }
        weekCol.appendChild(cell);
      }
      gridDiv.appendChild(weekCol);
    }

    wrapper.appendChild(monthsDiv);
    wrapper.appendChild(weekdaysDiv);
    wrapper.appendChild(gridDiv);
  }

  function showHeatmapTooltip(ev, text) {
    els.heatmapTooltip.textContent = text;
    els.heatmapTooltip.classList.remove('hidden');
    moveHeatmapTooltip(ev);
  }

  function moveHeatmapTooltip(ev) {
    const x = Math.min(window.innerWidth - 180, ev.clientX + 12);
    const y = Math.max(8, ev.clientY - 34);
    els.heatmapTooltip.style.left = `${x}px`;
    els.heatmapTooltip.style.top = `${y}px`;
  }

  function hideHeatmapTooltip() {
    els.heatmapTooltip.classList.add('hidden');
  }

  function renderDaySessions(dateKey, dailyTotals) {
    const daySessions = (appState.sessions || [])
      .filter((s) => s.dateKey === dateKey)
      .sort((a, b) => (a.startMs || 0) - (b.startMs || 0));

    const totalSec = dailyTotals[dateKey] || 0;
    els.selectedDayHeading.textContent = `Sessions on ${dateKey}`;
    els.selectedDaySummary.textContent = `Total: ${logic.formatDurationHuman(totalSec)} (${daySessions.length} session${daySessions.length === 1 ? '' : 's'})`;

    els.sessionsList.innerHTML = '';
    if (daySessions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'session-empty';
      empty.textContent = 'No study sessions recorded on this day.';
      els.sessionsList.appendChild(empty);
      return;
    }

    for (const s of daySessions) {
      const row = document.createElement('div');
      row.className = 'session-item';

      const meta = document.createElement('div');
      meta.className = 'session-meta';

      const title = document.createElement('div');
      title.className = 'session-title';
      title.textContent = s.subject ? s.subject : `${capitalize(s.mode || 'study')} session`;

      const sub = document.createElement('div');
      sub.className = 'session-sub';
      const timeRange = s.startMs && s.endMs
        ? `${logic.formatLocalTime(s.startMs)} – ${logic.formatLocalTime(s.endMs)}`
        : s.dateKey;
      sub.textContent = `${timeRange} · ${capitalize(s.mode || 'study')}`;

      meta.appendChild(title);
      meta.appendChild(sub);

      const right = document.createElement('div');
      right.className = 'session-right';

      const dur = document.createElement('span');
      dur.className = 'session-duration';
      dur.textContent = logic.formatDurationHuman(s.durationSeconds);

      const btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'link-btn';
      btnEdit.textContent = 'Edit';
      btnEdit.addEventListener('click', () => openEditSessionModal(s));

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'link-btn danger';
      btnDel.textContent = 'Delete';
      btnDel.addEventListener('click', async () => {
        const res = await api.deleteSession(s.id);
        if (res && !res.ok && res.error) {
          showToast(`Delete failed: ${res.error}`);
        } else {
          showToast('Session deleted');
        }
      });

      right.appendChild(dur);
      right.appendChild(btnEdit);
      right.appendChild(btnDel);

      row.appendChild(meta);
      row.appendChild(right);
      els.sessionsList.appendChild(row);
    }
  }

  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function openAddSessionModal() {
    els.modalSessionTitle.textContent = 'Add Study Session';
    els.sessionEditId.value = '';
    els.sessionDate.value = selectedDateKey;
    els.sessionStart.value = '09:00';
    els.sessionEnd.value = '10:00';
    els.sessionMode.value = 'manual';
    els.sessionSubject.value = '';
    els.sessionFormError.classList.add('hidden');
    els.modalSession.classList.remove('hidden');
  }

  function openEditSessionModal(session) {
    els.modalSessionTitle.textContent = 'Edit Study Session';
    els.sessionEditId.value = session.id;
    els.sessionDate.value = session.dateKey;
    els.sessionStart.value = session.startMs ? logic.formatLocalTime(session.startMs) : '09:00';
    els.sessionEnd.value = session.endMs ? logic.formatLocalTime(session.endMs) : '10:00';
    els.sessionMode.value = session.mode || 'manual';
    els.sessionSubject.value = session.subject || '';
    els.sessionFormError.classList.add('hidden');
    els.modalSession.classList.remove('hidden');
  }

  function parseDateAndTimeToMs(dateStr, startStr, endStr) {
    const startParts = startStr.split(':').map(Number);
    const endParts = endStr.split(':').map(Number);
    const baseDate = logic.parseLocalDateKey(dateStr);
    const startDate = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate(),
      startParts[0] || 0,
      startParts[1] || 0,
      0,
      0
    );
    const endDate = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate(),
      endParts[0] || 0,
      endParts[1] || 0,
      0,
      0
    );
    // Support crossing midnight naturally when end time is earlier than start time
    if (endDate.getTime() < startDate.getTime()) {
      endDate.setDate(endDate.getDate() + 1);
    }
    return { startMs: startDate.getTime(), endMs: endDate.getTime() };
  }

  function applyState(newState) {
    appState = newState;
    syncSettingsInputs();
    renderBanners();
    renderGapModal();
    renderTimerControls();
    renderClock();
    if (currentView === 'history') {
      renderHistory();
    }
  }

  function bindEvents() {
    els.navTimer.addEventListener('click', () => switchView('timer'));
    els.navHistory.addEventListener('click', () => switchView('history'));

    els.btnTheme.addEventListener('click', async () => {
      if (!appState) return;
      const nextTheme = appState.settings.theme === 'dark' ? 'light' : 'dark';
      await api.updateSettings({ theme: nextTheme });
    });

    els.btnFullscreen.addEventListener('click', async () => {
      const isFull = await api.toggleFullscreen();
      els.fullscreenLabel.textContent = isFull ? 'Exit Fullscreen' : 'Fullscreen';
    });

    els.btnDismissWarning.addEventListener('click', () => {
      els.bannerWarning.classList.add('hidden');
      if (appState) appState.loadWarning = null;
    });

    els.btnRetrySave.addEventListener('click', async () => {
      const res = await api.retrySave();
      if (res && res.ok) {
        showToast('Saved successfully');
      }
    });

    for (const tab of els.modeTabs) {
      tab.addEventListener('click', () => {
        if (appState && appState.activeSession) return;
        selectedMode = tab.dataset.mode;
        renderTimerControls();
        renderClock();
      });
    }

    for (const btn of els.presetBtns) {
      btn.addEventListener('click', () => {
        if (appState && appState.activeSession) return;
        setTimerInputMinutes(Number(btn.dataset.minutes));
      });
    }

    [els.timerHours, els.timerMinutes, els.timerSeconds].forEach((input) => {
      input.addEventListener('input', () => renderClock());
    });

    [els.pomFocus, els.pomShort, els.pomLong, els.pomRounds].forEach((input) => {
      input.addEventListener('change', async () => {
        await api.updateSettings({
          pomodoro: {
            focusMinutes: Number(els.pomFocus.value),
            shortBreakMinutes: Number(els.pomShort.value),
            longBreakMinutes: Number(els.pomLong.value),
            roundsBeforeLongBreak: Number(els.pomRounds.value)
          }
        });
      });
    });

    els.selectAlarm.addEventListener('change', async () => {
      await api.updateSettings({ alarmSound: els.selectAlarm.value });
    });

    els.btnStart.addEventListener('click', async () => {
      const subject = els.inputSubject.value.trim();
      if (selectedMode === 'timer') {
        const durationMs = getTimerInputDurationMs();
        if (durationMs < 1000) {
          showToast('Please set a timer duration of at least 1 second.');
          return;
        }
        await api.startSession({ mode: 'timer', durationMs, subject });
      } else if (selectedMode === 'pomodoro') {
        await api.startSession({ mode: 'pomodoro', subject });
      } else {
        await api.startSession({ mode: 'stopwatch', subject });
      }
    });

    els.btnPause.addEventListener('click', () => api.pauseSession());
    els.btnResume.addEventListener('click', () => api.resumeSession());
    els.btnEndBreak.addEventListener('click', () => api.endQuickBreak());

    for (const btn of els.quickBreakBtns) {
      btn.addEventListener('click', () => {
        api.startQuickBreak(Number(btn.dataset.breakMinutes));
      });
    }

    els.btnReset.addEventListener('click', () => {
      els.modalReset.classList.remove('hidden');
    });

    els.btnResetCancel.addEventListener('click', () => {
      els.modalReset.classList.add('hidden');
    });

    els.btnResetConfirm.addEventListener('click', async () => {
      els.modalReset.classList.add('hidden');
      await api.resetSession();
      showToast('Session discarded');
    });

    els.btnFinish.addEventListener('click', async () => {
      const res = await api.finishSession();
      if (res && res.ignoredTooShort) {
        showToast('Session under 1 minute was ignored.');
      } else if (res && res.savedCount > 0) {
        showToast('Study session saved.');
      }
    });

    els.btnGapDiscard.addEventListener('click', async () => {
      await api.resolveGap('discard');
      showToast('Gap discarded. Timer paused.');
    });

    els.btnGapCount.addEventListener('click', async () => {
      await api.resolveGap('count');
      showToast('Gap counted toward session.');
    });

    els.selectYear.addEventListener('change', () => {
      selectedYear = Number(els.selectYear.value);
      renderHistory();
    });

    els.btnAddSession.addEventListener('click', openAddSessionModal);

    els.btnSessionCancel.addEventListener('click', () => {
      els.modalSession.classList.add('hidden');
    });

    els.formSession.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      els.sessionFormError.classList.add('hidden');

      const { startMs, endMs } = parseDateAndTimeToMs(
        els.sessionDate.value,
        els.sessionStart.value,
        els.sessionEnd.value
      );
      if (endMs - startMs < logic.MIN_SESSION_MS) {
        els.sessionFormError.textContent = 'Sessions must be at least 1 minute long.';
        els.sessionFormError.classList.remove('hidden');
        return;
      }

      const editId = els.sessionEditId.value;
      const payload = {
        id: editId || undefined,
        startMs,
        endMs,
        mode: els.sessionMode.value,
        subject: els.sessionSubject.value.trim()
      };

      const res = editId
        ? await api.updateManualSession(payload)
        : await api.addManualSession(payload);

      if (!res || !res.ok) {
        els.sessionFormError.textContent = (res && res.error) || 'Failed to save session.';
        els.sessionFormError.classList.remove('hidden');
        return;
      }

      selectedDateKey = logic.toLocalDateKey(startMs);
      selectedYear = Number(selectedDateKey.slice(0, 4));
      els.modalSession.classList.add('hidden');
      showToast(editId ? 'Session updated' : 'Session added');
    });

    els.btnExportCsv.addEventListener('click', async () => {
      const res = await api.exportCsv();
      if (res && res.ok) {
        showToast('Exported history to CSV');
      } else if (res && !res.canceled && res.error) {
        showToast(`Export failed: ${res.error}`);
      }
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        els.modalReset.classList.add('hidden');
        els.modalSession.classList.add('hidden');
      }
    });

    api.onStateUpdated((newState) => {
      applyState(newState);
    });

    api.onAlarmTrigger((payload) => {
      audio.playAlarm(payload && payload.sound);
    });

    api.onFullscreenChanged((isFull) => {
      els.fullscreenLabel.textContent = isFull ? 'Exit Fullscreen' : 'Fullscreen';
    });
  }

  async function init() {
    bindEvents();
    const initialState = await api.getState();
    applyState(initialState);
    const isFull = await api.getFullscreen();
    els.fullscreenLabel.textContent = isFull ? 'Exit Fullscreen' : 'Fullscreen';

    setInterval(() => {
      renderClock();
    }, 200);
  }

  init();
}());
