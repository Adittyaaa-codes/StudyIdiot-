(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.StudyTimeLogic = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MIN_SESSION_MS = 60 * 1000;
  const GAP_THRESHOLD_MS = 5 * 60 * 1000;

  const LEVEL_1_MAX_SEC = 4 * 3600;
  const LEVEL_2_MAX_SEC = 8 * 3600;
  const LEVEL_3_MAX_SEC = 12 * 3600;

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toLocalDateKey(input) {
    const d = input instanceof Date ? input : new Date(input);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseLocalDateKey(dateKey) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
    if (!match) {
      throw new Error(`Invalid date key: ${dateKey}`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    return new Date(year, month - 1, day, 0, 0, 0, 0);
  }

  function addDaysToDateKey(dateKey, deltaDays) {
    const d = parseLocalDateKey(dateKey);
    d.setDate(d.getDate() + deltaDays);
    return toLocalDateKey(d);
  }

  function getNextLocalMidnightMs(ms) {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
  }

  function getLocalWeekStartKey(msOrDate) {
    const d = msOrDate instanceof Date ? new Date(msOrDate.getTime()) : new Date(msOrDate);
    const localMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    // Monday-based local week (Mon=0 ... Sun=6)
    const diffToMonday = (localMidnight.getDay() + 6) % 7;
    localMidnight.setDate(localMidnight.getDate() - diffToMonday);
    return toLocalDateKey(localMidnight);
  }

  function getLocalMonthPrefix(msOrDate) {
    const d = msOrDate instanceof Date ? msOrDate : new Date(msOrDate);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function normalizeSegments(segments) {
    if (!Array.isArray(segments)) return [];
    const clean = [];
    for (const seg of segments) {
      if (!seg || typeof seg.startMs !== 'number' || typeof seg.endMs !== 'number') continue;
      if (Number.isFinite(seg.startMs) && Number.isFinite(seg.endMs) && seg.endMs > seg.startMs) {
        clean.push({ startMs: seg.startMs, endMs: seg.endMs });
      }
    }
    return clean;
  }

  function sumSegmentsMs(segments) {
    let total = 0;
    for (const seg of normalizeSegments(segments)) {
      total += seg.endMs - seg.startMs;
    }
    return total;
  }

  function computeActiveElapsedMs(activeState, nowMs) {
    if (!activeState) return 0;
    let total = sumSegmentsMs(activeState.segments);
    if (
      activeState.status === 'running' &&
      typeof activeState.currentRunStartMs === 'number' &&
      Number.isFinite(activeState.currentRunStartMs)
    ) {
      total += Math.max(0, nowMs - activeState.currentRunStartMs);
    }
    if (
      typeof activeState.targetDurationMs === 'number' &&
      activeState.targetDurationMs > 0
    ) {
      return Math.min(total, activeState.targetDurationMs);
    }
    return total;
  }

  function computeRemainingMs(activeState, nowMs) {
    if (!activeState || typeof activeState.targetDurationMs !== 'number' || activeState.targetDurationMs <= 0) {
      return null;
    }
    return Math.max(0, activeState.targetDurationMs - computeActiveElapsedMs(activeState, nowMs));
  }

  function computeTargetEndTimeMs(activeState) {
    if (
      !activeState ||
      activeState.status !== 'running' ||
      typeof activeState.targetDurationMs !== 'number' ||
      activeState.targetDurationMs <= 0 ||
      typeof activeState.currentRunStartMs !== 'number'
    ) {
      return null;
    }
    const completedMs = sumSegmentsMs(activeState.segments);
    const remainingAtRunStart = Math.max(0, activeState.targetDurationMs - completedMs);
    return activeState.currentRunStartMs + remainingAtRunStart;
  }

  function pauseActiveSession(activeState, nowMs) {
    if (!activeState || activeState.status !== 'running') return activeState;
    const segments = normalizeSegments(activeState.segments);
    if (typeof activeState.currentRunStartMs === 'number' && nowMs > activeState.currentRunStartMs) {
      const targetEnd = computeTargetEndTimeMs(activeState);
      const effectiveEnd = targetEnd !== null ? Math.min(nowMs, targetEnd) : nowMs;
      if (effectiveEnd > activeState.currentRunStartMs) {
        segments.push({ startMs: activeState.currentRunStartMs, endMs: effectiveEnd });
      }
    }
    return {
      ...activeState,
      status: 'paused',
      segments,
      currentRunStartMs: null,
      lastHeartbeatMs: nowMs
    };
  }

  function resumeActiveSession(activeState, nowMs) {
    if (!activeState || activeState.status !== 'paused') return activeState;
    return {
      ...activeState,
      status: 'running',
      currentRunStartMs: nowMs,
      lastHeartbeatMs: nowMs
    };
  }

  function startQuickBreak(activeState, breakMinutes, nowMs) {
    if (
      !activeState ||
      activeState.mode !== 'timer' ||
      activeState.status !== 'running' ||
      activeState.quickBreak
    ) {
      return activeState;
    }
    const durationMs = Math.max(1, Number(breakMinutes) || 0) * 60 * 1000;
    const paused = pauseActiveSession(activeState, nowMs);
    return {
      ...paused,
      quickBreak: {
        durationMs,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durationMs,
        lastHeartbeatMs: nowMs
      }
    };
  }

  function endQuickBreak(activeState, resumeAtMs) {
    if (!activeState || !activeState.quickBreak) return activeState;
    const next = { ...activeState };
    delete next.quickBreak;
    return resumeActiveSession(next, resumeAtMs);
  }

  function computeQuickBreakRemainingMs(activeState, nowMs) {
    if (!activeState || !activeState.quickBreak) return null;
    return Math.max(0, activeState.quickBreak.endsAtMs - nowMs);
  }

  function detectUnexpectedGap(activeState, nowMs, thresholdMs = GAP_THRESHOLD_MS) {
    if (!activeState || activeState.status !== 'running') {
      return { hasGap: false, gapMs: 0 };
    }
    const refMs = typeof activeState.lastHeartbeatMs === 'number'
      ? activeState.lastHeartbeatMs
      : activeState.currentRunStartMs;
    if (typeof refMs !== 'number' || !Number.isFinite(refMs)) {
      return { hasGap: false, gapMs: 0 };
    }
    const gapMs = Math.max(0, nowMs - refMs);
    return {
      hasGap: gapMs > thresholdMs,
      gapMs,
      lastHeartbeatMs: refMs,
      nowMs
    };
  }

  function resolveUnexpectedGap(activeState, decision, nowMs) {
    if (!activeState) return null;
    if (decision === 'count') {
      return {
        ...activeState,
        lastHeartbeatMs: nowMs
      };
    }
    // 'discard': pause right at lastHeartbeatMs so the gap is excluded
    const refMs = typeof activeState.lastHeartbeatMs === 'number'
      ? activeState.lastHeartbeatMs
      : activeState.currentRunStartMs;
    const paused = pauseActiveSession(activeState, refMs);
    return {
      ...paused,
      lastHeartbeatMs: nowMs
    };
  }

  function finalizeActiveSegments(activeState, endMs) {
    if (!activeState || activeState.phase !== 'focus') {
      return [];
    }
    const segments = normalizeSegments(activeState.segments);
    if (
      activeState.status === 'running' &&
      typeof activeState.currentRunStartMs === 'number' &&
      endMs > activeState.currentRunStartMs
    ) {
      const targetEnd = computeTargetEndTimeMs(activeState);
      const effectiveEnd = targetEnd !== null ? Math.min(endMs, targetEnd) : endMs;
      if (effectiveEnd > activeState.currentRunStartMs) {
        segments.push({ startMs: activeState.currentRunStartMs, endMs: effectiveEnd });
      }
    }
    return segments;
  }

  function splitSegmentByLocalMidnight(startMs, endMs) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return [];
    }
    const slices = [];
    let cursor = startMs;
    while (cursor < endMs) {
      const nextMidnight = getNextLocalMidnightMs(cursor);
      const sliceEnd = Math.min(endMs, nextMidnight);
      slices.push({
        dateKey: toLocalDateKey(cursor),
        startMs: cursor,
        endMs: sliceEnd,
        durationMs: sliceEnd - cursor
      });
      cursor = sliceEnd;
    }
    return slices;
  }

  function buildSavedSessionRecords({
    sourceSessionId,
    mode,
    subject = '',
    segments,
    source = 'timer'
  }) {
    const cleanSegments = normalizeSegments(segments);
    const totalDurationMs = sumSegmentsMs(cleanSegments);
    if (totalDurationMs < MIN_SESSION_MS) {
      return [];
    }

    const byDate = new Map();
    for (const seg of cleanSegments) {
      const slices = splitSegmentByLocalMidnight(seg.startMs, seg.endMs);
      for (const slice of slices) {
        let entry = byDate.get(slice.dateKey);
        if (!entry) {
          entry = {
            dateKey: slice.dateKey,
            startMs: slice.startMs,
            endMs: slice.endMs,
            durationMs: 0
          };
          byDate.set(slice.dateKey, entry);
        }
        entry.startMs = Math.min(entry.startMs, slice.startMs);
        entry.endMs = Math.max(entry.endMs, slice.endMs);
        entry.durationMs += slice.durationMs;
      }
    }

    const trimmedSubject = String(subject || '').trim();
    const records = [];
    const sortedDates = Array.from(byDate.keys()).sort();
    for (const dateKey of sortedDates) {
      const entry = byDate.get(dateKey);
      const durationSeconds = Math.max(1, Math.round(entry.durationMs / 1000));
      records.push({
        id: `${sourceSessionId}::${dateKey}`,
        sourceSessionId,
        dateKey,
        startMs: entry.startMs,
        endMs: entry.endMs,
        durationSeconds,
        mode: mode || 'timer',
        subject: trimmedSubject,
        source
      });
    }
    return records;
  }

  function mergeSessionsWithoutDuplicates(existingSessions, newRecords, recordedSourceIds) {
    const sessions = Array.isArray(existingSessions) ? [...existingSessions] : [];
    const recordedSet = new Set(Array.isArray(recordedSourceIds) ? recordedSourceIds : []);
    const existingIds = new Set(sessions.map((s) => s.id));
    let addedCount = 0;

    for (const rec of newRecords) {
      if (!rec || !rec.id) continue;
      if (rec.sourceSessionId && recordedSet.has(rec.sourceSessionId)) {
        continue;
      }
      if (existingIds.has(rec.id)) {
        continue;
      }
      sessions.push(rec);
      existingIds.add(rec.id);
      addedCount += 1;
    }

    for (const rec of newRecords) {
      if (rec && rec.sourceSessionId && addedCount > 0) {
        recordedSet.add(rec.sourceSessionId);
      }
    }

    return {
      sessions,
      recordedSourceIds: Array.from(recordedSet),
      addedCount,
      duplicate: newRecords.length > 0 && addedCount === 0
    };
  }

  function getHeatmapLevel(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return 0;
    if (totalSeconds < LEVEL_1_MAX_SEC) return 1;
    if (totalSeconds < LEVEL_2_MAX_SEC) return 2;
    if (totalSeconds < LEVEL_3_MAX_SEC) return 3;
    return 4;
  }

  function aggregateDailyTotals(sessions) {
    const totals = Object.create(null);
    if (!Array.isArray(sessions)) return totals;

    for (const session of sessions) {
      if (!session) continue;
      const secs = Number(session.durationSeconds) || 0;
      if (secs <= 0) continue;

      if (
        typeof session.startMs === 'number' &&
        typeof session.endMs === 'number' &&
        session.endMs > session.startMs &&
        toLocalDateKey(session.startMs) !== toLocalDateKey(session.endMs - 1)
      ) {
        // Defensive midnight split if an unsplit record spans midnight
        const slices = splitSegmentByLocalMidnight(session.startMs, session.endMs);
        const totalSpanMs = session.endMs - session.startMs;
        for (const slice of slices) {
          const shareSec = Math.round((secs * slice.durationMs) / totalSpanMs);
          if (shareSec > 0) {
            totals[slice.dateKey] = (totals[slice.dateKey] || 0) + shareSec;
          }
        }
      } else {
        const key = session.dateKey || (typeof session.startMs === 'number' ? toLocalDateKey(session.startMs) : null);
        if (key) {
          totals[key] = (totals[key] || 0) + secs;
        }
      }
    }
    return totals;
  }

  function computeTotals(sessions, nowMs = Date.now()) {
    const dailyTotals = aggregateDailyTotals(sessions);
    const todayKey = toLocalDateKey(nowMs);
    const weekStartKey = getLocalWeekStartKey(nowMs);
    const monthPrefix = getLocalMonthPrefix(nowMs);

    let todaySeconds = 0;
    let weekSeconds = 0;
    let monthSeconds = 0;
    let allTimeSeconds = 0;

    for (const [dateKey, secs] of Object.entries(dailyTotals)) {
      allTimeSeconds += secs;
      if (dateKey === todayKey) {
        todaySeconds += secs;
      }
      if (dateKey >= weekStartKey && dateKey <= todayKey) {
        weekSeconds += secs;
      }
      if (dateKey.startsWith(monthPrefix)) {
        monthSeconds += secs;
      }
    }

    return {
      todaySeconds,
      weekSeconds,
      monthSeconds,
      allTimeSeconds,
      dailyTotals
    };
  }

  function computeStreaks(dailyTotals, todayDateKey) {
    const activeDates = Object.keys(dailyTotals || {})
      .filter((k) => dailyTotals[k] > 0)
      .sort();

    if (activeDates.length === 0) {
      return { currentStreak: 0, longestStreak: 0 };
    }

    let longestStreak = 0;
    let run = 0;
    let prevKey = null;
    for (const key of activeDates) {
      if (prevKey !== null && addDaysToDateKey(prevKey, 1) === key) {
        run += 1;
      } else {
        run = 1;
      }
      if (run > longestStreak) {
        longestStreak = run;
      }
      prevKey = key;
    }

    let currentStreak = 0;
    const yesterdayKey = addDaysToDateKey(todayDateKey, -1);
    let cursor = null;
    if ((dailyTotals[todayDateKey] || 0) > 0) {
      cursor = todayDateKey;
    } else if ((dailyTotals[yesterdayKey] || 0) > 0) {
      cursor = yesterdayKey;
    }

    while (cursor && (dailyTotals[cursor] || 0) > 0) {
      currentStreak += 1;
      cursor = addDaysToDateKey(cursor, -1);
    }

    return { currentStreak, longestStreak };
  }

  function buildHeatmapGrid(year, dailyTotals) {
    const jan1 = new Date(year, 0, 1, 0, 0, 0, 0);
    const dec31 = new Date(year, 11, 31, 0, 0, 0, 0);

    // Pad back to Sunday (0) of Jan 1's week
    const startCursor = new Date(jan1.getTime());
    startCursor.setDate(startCursor.getDate() - startCursor.getDay());

    // Pad forward to Saturday (6) of Dec 31's week
    const endCursor = new Date(dec31.getTime());
    endCursor.setDate(endCursor.getDate() + (6 - endCursor.getDay()));

    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const weeks = [];
    const monthLabels = [];
    let lastLabeledMonth = -1;

    const cursor = new Date(startCursor.getTime());
    while (cursor <= endCursor) {
      const weekIndex = weeks.length;
      const days = [];
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 0, 0, 0, 0);
        const inYear = d.getFullYear() === year;
        const dateKey = toLocalDateKey(d);
        const totalSeconds = inYear ? (dailyTotals[dateKey] || 0) : 0;
        const level = inYear ? getHeatmapLevel(totalSeconds) : 0;

        if (inYear && d.getDate() === 1 && d.getMonth() !== lastLabeledMonth) {
          monthLabels.push({
            month: d.getMonth(),
            label: MONTH_NAMES[d.getMonth()],
            weekIndex
          });
          lastLabeledMonth = d.getMonth();
        } else if (inYear && weekIndex === 0 && dow === jan1.getDay() && lastLabeledMonth === -1) {
          monthLabels.push({
            month: 0,
            label: MONTH_NAMES[0],
            weekIndex: 0
          });
          lastLabeledMonth = 0;
        }

        days.push({
          dateKey,
          inYear,
          totalSeconds,
          level,
          month: d.getMonth(),
          dayOfMonth: d.getDate()
        });
        cursor.setDate(cursor.getDate() + 1);
      }
      weeks.push(days);
    }

    return { year, weeks, monthLabels };
  }

  function formatDurationClock(totalMs, showHoursAlways = false) {
    const clampedMs = Math.max(0, Math.floor(totalMs));
    const totalSeconds = Math.floor(clampedMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0 || showHoursAlways) {
      return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
    }
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }

  function formatDurationHuman(totalSeconds) {
    const secs = Math.max(0, Math.round(totalSeconds || 0));
    const hours = Math.floor(secs / 3600);
    const minutes = Math.floor((secs % 3600) / 60);
    if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h 0m`;
    if (minutes > 0) return `${minutes}m`;
    if (secs > 0) return `${secs}s`;
    return '0m';
  }

  function formatLocalTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function csvEscape(value) {
    const str = String(value == null ? '' : value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function sessionsToCsv(sessions) {
    const header = ['Date', 'Start Time', 'End Time', 'Duration (minutes)', 'Duration (seconds)', 'Mode', 'Subject', 'Source'];
    const sorted = [...(sessions || [])].sort((a, b) => {
      if (a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey);
      return (a.startMs || 0) - (b.startMs || 0);
    });
    const rows = [header.join(',')];
    for (const s of sorted) {
      const mins = (Number(s.durationSeconds || 0) / 60).toFixed(2);
      rows.push([
        csvEscape(s.dateKey || ''),
        csvEscape(formatLocalTime(s.startMs)),
        csvEscape(formatLocalTime(s.endMs)),
        csvEscape(mins),
        csvEscape(s.durationSeconds || 0),
        csvEscape(s.mode || ''),
        csvEscape(s.subject || ''),
        csvEscape(s.source || 'timer')
      ].join(','));
    }
    return rows.join('\r\n');
  }

  return {
    MIN_SESSION_MS,
    GAP_THRESHOLD_MS,
    toLocalDateKey,
    parseLocalDateKey,
    addDaysToDateKey,
    getNextLocalMidnightMs,
    getLocalWeekStartKey,
    getLocalMonthPrefix,
    normalizeSegments,
    sumSegmentsMs,
    computeActiveElapsedMs,
    computeRemainingMs,
    computeTargetEndTimeMs,
    pauseActiveSession,
    resumeActiveSession,
    startQuickBreak,
    endQuickBreak,
    computeQuickBreakRemainingMs,
    detectUnexpectedGap,
    resolveUnexpectedGap,
    finalizeActiveSegments,
    splitSegmentByLocalMidnight,
    buildSavedSessionRecords,
    mergeSessionsWithoutDuplicates,
    getHeatmapLevel,
    aggregateDailyTotals,
    computeTotals,
    computeStreaks,
    buildHeatmapGrid,
    formatDurationClock,
    formatDurationHuman,
    formatLocalTime,
    sessionsToCsv
  };
}));
