'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const logic = require('../src/shared/time-logic');
const { StudyStorage, DATA_FILENAME, BACKUP_FILENAME } = require('../src/main/storage');

function localTimeMs(year, month, day, hour = 0, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

test('Time calculation uses timestamps accurately without tick counting', () => {
  const start = localTimeMs(2026, 12, 22, 10, 0, 0);
  const state = {
    sessionId: 's-1',
    mode: 'timer',
    phase: 'focus',
    status: 'running',
    targetDurationMs: 25 * 60 * 1000,
    segments: [],
    currentRunStartMs: start,
    lastHeartbeatMs: start
  };

  // 10 minutes 15 seconds later
  const check1 = start + (10 * 60 + 15) * 1000;
  assert.equal(logic.computeActiveElapsedMs(state, check1), 615000);
  assert.equal(logic.computeRemainingMs(state, check1), (14 * 60 + 45) * 1000);

  // Target end timestamp is exact
  assert.equal(logic.computeTargetEndTimeMs(state), start + 25 * 60 * 1000);

  // Clamped at targetDurationMs if clock advances past target
  const pastTarget = start + 30 * 60 * 1000;
  assert.equal(logic.computeActiveElapsedMs(state, pastTarget), 25 * 60 * 1000);
  assert.equal(logic.computeRemainingMs(state, pastTarget), 0);
});

test('Pause handling excludes paused durations and break phases from study time', () => {
  const t0 = localTimeMs(2026, 12, 22, 14, 0, 0);
  let state = {
    sessionId: 's-pause',
    mode: 'stopwatch',
    phase: 'focus',
    status: 'running',
    targetDurationMs: null,
    segments: [],
    currentRunStartMs: t0,
    lastHeartbeatMs: t0
  };

  // Study 12m, pause 20m, resume and study 8m -> total must be 20m, not 40m
  const tPause = t0 + 12 * 60 * 1000;
  state = logic.pauseActiveSession(state, tPause);
  assert.equal(state.status, 'paused');
  assert.equal(logic.computeActiveElapsedMs(state, tPause + 15 * 60 * 1000), 12 * 60 * 1000);

  const tResume = tPause + 20 * 60 * 1000;
  state = logic.resumeActiveSession(state, tResume);
  assert.equal(state.status, 'running');

  const tEnd = tResume + 8 * 60 * 1000;
  assert.equal(logic.computeActiveElapsedMs(state, tEnd), 20 * 60 * 1000);

  const segments = logic.finalizeActiveSegments(state, tEnd);
  assert.equal(segments.length, 2);
  assert.equal(logic.sumSegmentsMs(segments), 20 * 60 * 1000);

  // Break phases must yield zero recorded focus segments
  const breakState = {
    ...state,
    mode: 'pomodoro',
    phase: 'break'
  };
  assert.deepEqual(logic.finalizeActiveSegments(breakState, tEnd), []);
});

test('Sessions under 1 minute are ignored', () => {
  const t0 = localTimeMs(2026, 12, 22, 9, 0, 0);
  const shortRecords = logic.buildSavedSessionRecords({
    sourceSessionId: 'short-1',
    mode: 'stopwatch',
    subject: 'Quick test',
    segments: [{ startMs: t0, endMs: t0 + 59 * 1000 }]
  });
  assert.equal(shortRecords.length, 0);

  const exactMinute = logic.buildSavedSessionRecords({
    sourceSessionId: 'exact-1',
    mode: 'stopwatch',
    subject: 'Valid minute',
    segments: [{ startMs: t0, endMs: t0 + 60 * 1000 }]
  });
  assert.equal(exactMinute.length, 1);
  assert.equal(exactMinute[0].durationSeconds, 60);
});

test('Midnight splitting splits sessions across local days accurately', () => {
  const start = localTimeMs(2026, 12, 22, 23, 35, 0);
  const end = localTimeMs(2026, 12, 23, 0, 20, 0);

  const records = logic.buildSavedSessionRecords({
    sourceSessionId: 'mid-1',
    mode: 'timer',
    subject: 'Late night math',
    segments: [{ startMs: start, endMs: end }]
  });

  assert.equal(records.length, 2);
  assert.equal(records[0].dateKey, '2026-12-22');
  assert.equal(records[0].durationSeconds, 25 * 60);
  assert.equal(records[1].dateKey, '2026-12-23');
  assert.equal(records[1].durationSeconds, 20 * 60);
  assert.equal(records[0].sourceSessionId, 'mid-1');
  assert.equal(records[1].sourceSessionId, 'mid-1');
  assert.notEqual(records[0].id, records[1].id);
});

test('Sleep/unexpected close gap > 5 minutes is detected and resolved cleanly', () => {
  const t0 = localTimeMs(2026, 12, 22, 16, 0, 0);
  const state = {
    sessionId: 'gap-1',
    mode: 'timer',
    phase: 'focus',
    status: 'running',
    targetDurationMs: 60 * 60 * 1000,
    segments: [],
    currentRunStartMs: t0,
    lastHeartbeatMs: t0 + 10 * 60 * 1000
  };

  // 4 minutes after heartbeat -> no gap prompt
  const noGap = logic.detectUnexpectedGap(state, t0 + 14 * 60 * 1000);
  assert.equal(noGap.hasGap, false);

  // 8 minutes after heartbeat -> gap detected
  const wakeMs = t0 + 18 * 60 * 1000;
  const hasGap = logic.detectUnexpectedGap(state, wakeMs);
  assert.equal(hasGap.hasGap, true);
  assert.equal(hasGap.gapMs, 8 * 60 * 1000);

  // Discard gap -> paused at lastHeartbeatMs (10m elapsed)
  const discarded = logic.resolveUnexpectedGap(state, 'discard', wakeMs);
  assert.equal(discarded.status, 'paused');
  assert.equal(logic.computeActiveElapsedMs(discarded, wakeMs), 10 * 60 * 1000);

  // Count gap -> keeps running (18m elapsed)
  const counted = logic.resolveUnexpectedGap(state, 'count', wakeMs);
  assert.equal(counted.status, 'running');
  assert.equal(logic.computeActiveElapsedMs(counted, wakeMs), 18 * 60 * 1000);
});

test('Duplicate saves are prevented across repeated submissions', () => {
  const t0 = localTimeMs(2026, 12, 22, 23, 45, 0);
  const t1 = localTimeMs(2026, 12, 23, 0, 15, 0);
  const recs = logic.buildSavedSessionRecords({
    sourceSessionId: 'dup-1',
    mode: 'timer',
    subject: 'Physics',
    segments: [{ startMs: t0, endMs: t1 }]
  });

  const first = logic.mergeSessionsWithoutDuplicates([], recs, []);
  assert.equal(first.addedCount, 2);
  assert.equal(first.duplicate, false);
  assert.equal(first.sessions.length, 2);

  // Attempt to save exact same session again
  const second = logic.mergeSessionsWithoutDuplicates(
    first.sessions,
    recs,
    first.recordedSourceIds
  );
  assert.equal(second.addedCount, 0);
  assert.equal(second.duplicate, true);
  assert.equal(second.sessions.length, 2);
});

test('Heatmap levels match exact thresholds (0, <4h, 4-8h, 8-12h, 12h+)', () => {
  assert.equal(logic.getHeatmapLevel(0), 0);
  assert.equal(logic.getHeatmapLevel(1), 1);
  assert.equal(logic.getHeatmapLevel(4 * 3600 - 1), 1);
  assert.equal(logic.getHeatmapLevel(4 * 3600), 2);
  assert.equal(logic.getHeatmapLevel(8 * 3600 - 1), 2);
  assert.equal(logic.getHeatmapLevel(8 * 3600), 3);
  assert.equal(logic.getHeatmapLevel(12 * 3600 - 1), 3);
  assert.equal(logic.getHeatmapLevel(12 * 3600), 4);
  assert.equal(logic.getHeatmapLevel(16 * 3600), 4);
});

test('Streaks compute current and longest streaks using local dates', () => {
  const dailyTotals = {
    '2026-12-01': 1800,
    '2026-12-02': 3600,
    '2026-12-03': 2400,
    '2026-12-04': 1200,
    // gap on Dec 5
    '2026-12-20': 1500,
    '2026-12-21': 2000,
    '2026-12-22': 900
  };

  // On 2026-12-22 (studied today) -> current=3, longest=4
  assert.deepEqual(logic.computeStreaks(dailyTotals, '2026-12-22'), {
    currentStreak: 3,
    longestStreak: 4
  });

  // On 2026-12-23 (not yet studied today, studied yesterday) -> current=3
  assert.deepEqual(logic.computeStreaks(dailyTotals, '2026-12-23'), {
    currentStreak: 3,
    longestStreak: 4
  });

  // On 2026-12-24 (missed 2026-12-23) -> current=0, longest=4
  assert.deepEqual(logic.computeStreaks(dailyTotals, '2026-12-24'), {
    currentStreak: 0,
    longestStreak: 4
  });
});

test('Totals compute today, this week, this month, and all time in local time', () => {
  const now = localTimeMs(2026, 12, 23, 15, 0, 0); // Wednesday
  const sessions = [
    { id: '1', dateKey: '2026-11-30', durationSeconds: 3600 }, // previous month
    { id: '2', dateKey: '2026-12-10', durationSeconds: 1800 }, // same month, earlier week
    { id: '3', dateKey: '2026-12-21', durationSeconds: 1200 }, // Monday of this week
    { id: '4', dateKey: '2026-12-23', durationSeconds: 900 }   // Today
  ];

  const totals = logic.computeTotals(sessions, now);
  assert.equal(totals.todaySeconds, 900);
  assert.equal(totals.weekSeconds, 1200 + 900);
  assert.equal(totals.monthSeconds, 1800 + 1200 + 900);
  assert.equal(totals.allTimeSeconds, 3600 + 1800 + 1200 + 900);
});

test('Storage writes atomically with backup and refuses to overwrite corrupt file without backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studyidiot-test-'));
  try {
    const storage = new StudyStorage(tmpDir);
    const initial = storage.load();
    assert.equal(initial.blockedOverwrite, false);

    // Save v1
    const store1 = initial.store;
    store1.sessions.push({ id: 'a', dateKey: '2026-12-22', durationSeconds: 1200 });
    assert.equal(storage.save(store1).ok, true);
    assert.equal(fs.existsSync(path.join(tmpDir, DATA_FILENAME)), true);
    assert.equal(fs.existsSync(path.join(tmpDir, BACKUP_FILENAME)), true);

    // Save v2 so backup holds v1
    const store2 = JSON.parse(JSON.stringify(store1));
    store2.sessions.push({ id: 'b', dateKey: '2026-12-22', durationSeconds: 600 });
    assert.equal(storage.save(store2).ok, true);

    // Corrupt primary file -> should recover from backup
    fs.writeFileSync(path.join(tmpDir, DATA_FILENAME), '{broken json', 'utf8');
    const recovered = storage.load();
    assert.equal(recovered.blockedOverwrite, false);
    assert.ok(recovered.warning);
    assert.equal(recovered.store.sessions.length, 1);

    // Corrupt both primary and backup -> must refuse to overwrite
    fs.writeFileSync(path.join(tmpDir, DATA_FILENAME), '{broken', 'utf8');
    fs.writeFileSync(path.join(tmpDir, BACKUP_FILENAME), '{also broken', 'utf8');
    const damaged = storage.load();
    assert.equal(damaged.blockedOverwrite, true);
    const saveBlocked = storage.save(damaged.store);
    assert.equal(saveBlocked.ok, false);
    assert.equal(fs.readFileSync(path.join(tmpDir, DATA_FILENAME), 'utf8'), '{broken');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Heatmap grid renders full year weeks with month labels and CSV export escapes values', () => {
  const dailyTotals = {
    '2026-01-01': 3600,
    '2026-07-15': 8 * 3600
  };
  const grid = logic.buildHeatmapGrid(2026, dailyTotals);
  assert.ok(grid.weeks.length >= 52 && grid.weeks.length <= 54);
  for (const w of grid.weeks) {
    assert.equal(w.length, 7);
  }
  assert.equal(grid.monthLabels.length, 12);
  assert.equal(grid.monthLabels[0].label, 'Jan');
  assert.equal(grid.monthLabels[11].label, 'Dec');

  const csv = logic.sessionsToCsv([
    {
      dateKey: '2026-12-22',
      startMs: localTimeMs(2026, 12, 22, 9, 0, 0),
      endMs: localTimeMs(2026, 12, 22, 10, 0, 0),
      durationSeconds: 3600,
      mode: 'timer',
      subject: 'Algorithms, "DP" & Graphs',
      source: 'timer'
    }
  ]);
  assert.match(csv, /^Date,Start Time,End Time,Duration \(minutes\),Duration \(seconds\),Mode,Subject,Source/);
  assert.match(csv, /"Algorithms, ""DP"" & Graphs"/);
});

test('Quick break pauses study timer, freezes study time, and never counts break time', () => {
  const t0 = localTimeMs(2026, 12, 22, 15, 0, 0);
  let state = {
    sessionId: 'qb-1',
    mode: 'timer',
    phase: 'focus',
    status: 'running',
    targetDurationMs: 45 * 60 * 1000,
    segments: [],
    currentRunStartMs: t0,
    lastHeartbeatMs: t0
  };

  // Study for 12 minutes, then start a 10m quick break
  const breakStart = t0 + 12 * 60 * 1000;
  state = logic.startQuickBreak(state, 10, breakStart);
  assert.equal(state.status, 'paused');
  assert.ok(state.quickBreak);
  assert.equal(state.quickBreak.durationMs, 10 * 60 * 1000);
  assert.equal(state.quickBreak.endsAtMs, breakStart + 10 * 60 * 1000);

  // 4 minutes into break: study time stays frozen at 12m (33m remaining), break has 6m left
  const duringBreak = breakStart + 4 * 60 * 1000;
  assert.equal(logic.computeActiveElapsedMs(state, duringBreak), 12 * 60 * 1000);
  assert.equal(logic.computeRemainingMs(state, duringBreak), 33 * 60 * 1000);
  assert.equal(logic.computeQuickBreakRemainingMs(state, duringBreak), 6 * 60 * 1000);

  // Finish & Save during break records only the 12m study segment
  const segsDuringBreak = logic.finalizeActiveSegments(state, duringBreak);
  assert.equal(logic.sumSegmentsMs(segsDuringBreak), 12 * 60 * 1000);

  // Ending break early at 4m resumes study timer from that timestamp
  const endedEarly = logic.endQuickBreak(state, duringBreak);
  assert.equal(endedEarly.quickBreak, undefined);
  assert.equal(endedEarly.status, 'running');
  assert.equal(endedEarly.currentRunStartMs, duringBreak);
  assert.equal(logic.computeActiveElapsedMs(endedEarly, duringBreak + 3 * 60 * 1000), 15 * 60 * 1000);
});

test('Quick break crossing local midnight excludes break and splits study across days', () => {
  const start = localTimeMs(2026, 12, 22, 23, 40, 0);
  let state = {
    sessionId: 'qb-midnight',
    mode: 'timer',
    phase: 'focus',
    status: 'running',
    targetDurationMs: 60 * 60 * 1000,
    segments: [],
    currentRunStartMs: start,
    lastHeartbeatMs: start
  };

  // Study 23:40 -> 23:55 (15m on Dec 22), then 10m break (23:55 -> 00:05)
  const breakStart = localTimeMs(2026, 12, 22, 23, 55, 0);
  state = logic.startQuickBreak(state, 10, breakStart);

  // Break ends at 00:05 on Dec 23 -> resume from endsAtMs
  const breakEnd = state.quickBreak.endsAtMs;
  assert.equal(breakEnd, localTimeMs(2026, 12, 23, 0, 5, 0));
  state = logic.endQuickBreak(state, breakEnd);

  // Study 00:05 -> 00:25 (20m on Dec 23)
  const finishMs = localTimeMs(2026, 12, 23, 0, 25, 0);
  const segments = logic.finalizeActiveSegments(state, finishMs);
  const records = logic.buildSavedSessionRecords({
    sourceSessionId: state.sessionId,
    mode: state.mode,
    subject: 'Midnight Break',
    segments
  });

  assert.equal(records.length, 2);
  assert.equal(records[0].dateKey, '2026-12-22');
  assert.equal(records[0].durationSeconds, 15 * 60);
  assert.equal(records[1].dateKey, '2026-12-23');
  assert.equal(records[1].durationSeconds, 20 * 60);
});

test('Restart after quick break ended resumes from break end and prompts on >5m gap', () => {
  const t0 = localTimeMs(2026, 12, 22, 18, 0, 0);
  let state = {
    sessionId: 'qb-gap',
    mode: 'timer',
    phase: 'focus',
    status: 'running',
    targetDurationMs: 60 * 60 * 1000,
    segments: [],
    currentRunStartMs: t0,
    lastHeartbeatMs: t0
  };

  const breakStart = t0 + 10 * 60 * 1000;
  state = logic.startQuickBreak(state, 5, breakStart);
  const breakEnd = state.quickBreak.endsAtMs; // 18:15

  // Restart at 18:23 (8 minutes after break ended -> > 5 minutes)
  const restartNow = breakEnd + 8 * 60 * 1000;
  const resumed = logic.endQuickBreak(state, breakEnd);
  const gap = logic.detectUnexpectedGap(resumed, restartNow);
  assert.equal(gap.hasGap, true);
  assert.equal(gap.gapMs, 8 * 60 * 1000);

  // Discarding gap pauses at breakEnd (10m study elapsed, 0m after break)
  const discarded = logic.resolveUnexpectedGap(resumed, 'discard', restartNow);
  assert.equal(discarded.status, 'paused');
  assert.equal(logic.computeActiveElapsedMs(discarded, restartNow), 10 * 60 * 1000);

  // Counting gap keeps running from breakEnd (10m + 8m = 18m elapsed)
  const counted = logic.resolveUnexpectedGap(resumed, 'count', restartNow);
  assert.equal(counted.status, 'running');
  assert.equal(logic.computeActiveElapsedMs(counted, restartNow), 18 * 60 * 1000);
});


