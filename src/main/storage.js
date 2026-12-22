'use strict';

const fs = require('fs');
const path = require('path');

const DATA_FILENAME = 'study-data.json';
const BACKUP_FILENAME = 'study-data.backup.json';
const TEMP_FILENAME = 'study-data.tmp.json';

function createDefaultStore() {
  return {
    version: 1,
    sessions: [],
    recordedSourceIds: [],
    activeSession: null,
    settings: {
      theme: 'dark',
      alarmSound: 'chime',
      pomodoro: {
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        roundsBeforeLongBreak: 4
      }
    }
  };
}

function validateStore(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return false;
  }
  if (!Array.isArray(obj.sessions)) {
    return false;
  }
  return true;
}

function normalizeStore(raw) {
  const defaults = createDefaultStore();
  const pom = raw.settings && raw.settings.pomodoro ? raw.settings.pomodoro : {};
  return {
    version: 1,
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
    recordedSourceIds: Array.isArray(raw.recordedSourceIds) ? raw.recordedSourceIds : [],
    activeSession: raw.activeSession && typeof raw.activeSession === 'object' ? raw.activeSession : null,
    settings: {
      theme: raw.settings && raw.settings.theme === 'light' ? 'light' : 'dark',
      alarmSound: raw.settings && typeof raw.settings.alarmSound === 'string'
        ? raw.settings.alarmSound
        : defaults.settings.alarmSound,
      pomodoro: {
        focusMinutes: clampInt(pom.focusMinutes, 1, 180, 25),
        shortBreakMinutes: clampInt(pom.shortBreakMinutes, 1, 60, 5),
        longBreakMinutes: clampInt(pom.longBreakMinutes, 1, 90, 15),
        roundsBeforeLongBreak: clampInt(pom.roundsBeforeLongBreak, 1, 12, 4)
      }
    }
  };
}

function clampInt(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function readAndParseFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  if (!text || !text.trim()) {
    throw new Error('Data file is empty');
  }
  const parsed = JSON.parse(text);
  if (!validateStore(parsed)) {
    throw new Error('Data file failed schema validation');
  }
  return normalizeStore(parsed);
}

function writeFileDurable(filePath, content) {
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function renameWithRetry(srcPath, destPath, retries = 5) {
  for (let i = 0; i <= retries; i++) {
    try {
      fs.renameSync(srcPath, destPath);
      return;
    } catch (err) {
      if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && i < retries) {
        const until = Date.now() + 30 * (i + 1);
        while (Date.now() < until) {
          // brief synchronous backoff for Windows AV/indexer locks
        }
        continue;
      }
      throw err;
    }
  }
}

class StudyStorage {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dataPath = path.join(dataDir, DATA_FILENAME);
    this.backupPath = path.join(dataDir, BACKUP_FILENAME);
    this.tempPath = path.join(dataDir, TEMP_FILENAME);
    this.primaryDamaged = false;
    this.loadWarning = null;
  }

  ensureDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  load() {
    this.ensureDir();
    this.primaryDamaged = false;
    this.loadWarning = null;

    const primaryExists = fs.existsSync(this.dataPath);
    const backupExists = fs.existsSync(this.backupPath);

    if (primaryExists) {
      try {
        const store = readAndParseFile(this.dataPath);
        return { store, warning: null, blockedOverwrite: false };
      } catch (primaryErr) {
        // Primary file exists but is damaged. NEVER silently overwrite it with empty data!
        if (backupExists) {
          try {
            const backupStore = readAndParseFile(this.backupPath);
            // Preserve the damaged primary file alongside before allowing saves again
            const corruptCopy = path.join(
              this.dataDir,
              `study-data.corrupt-${Date.now()}.json`
            );
            try {
              fs.copyFileSync(this.dataPath, corruptCopy);
            } catch (_) {
              // Ignore copy failure; primary is still on disk
            }
            this.loadWarning = `Main data file was damaged (${primaryErr.message}). Restored from automatic backup.`;
            return { store: backupStore, warning: this.loadWarning, blockedOverwrite: false };
          } catch (backupErr) {
            this.primaryDamaged = true;
            this.loadWarning = `Both main data file and backup are damaged (${primaryErr.message}). Saving is paused to avoid overwriting your file.`;
            return { store: createDefaultStore(), warning: this.loadWarning, blockedOverwrite: true };
          }
        }
        this.primaryDamaged = true;
        this.loadWarning = `Main data file is damaged (${primaryErr.message}) and no backup was found. Saving is paused to avoid overwriting your file.`;
        return { store: createDefaultStore(), warning: this.loadWarning, blockedOverwrite: true };
      }
    }

    if (backupExists) {
      try {
        const backupStore = readAndParseFile(this.backupPath);
        this.loadWarning = 'Main data file was missing; restored from automatic backup.';
        return { store: backupStore, warning: this.loadWarning, blockedOverwrite: false };
      } catch (backupErr) {
        this.primaryDamaged = true;
        this.loadWarning = `Backup data file is damaged (${backupErr.message}).`;
        return { store: createDefaultStore(), warning: this.loadWarning, blockedOverwrite: true };
      }
    }

    return { store: createDefaultStore(), warning: null, blockedOverwrite: false };
  }

  save(store, options = {}) {
    if (this.primaryDamaged && !options.forceRecover) {
      return {
        ok: false,
        error: 'Refusing to overwrite damaged data file. Please inspect or move the damaged file in %APPDATA%\\StudyIdiot first.'
      };
    }

    try {
      this.ensureDir();
      const normalized = normalizeStore(store);
      const json = JSON.stringify(normalized, null, 2);

      // Step 1: Write and fsync temp file
      writeFileDurable(this.tempPath, json);

      // Step 2: Only update backup if current primary exists and parses cleanly
      if (fs.existsSync(this.dataPath)) {
        try {
          readAndParseFile(this.dataPath);
          fs.copyFileSync(this.dataPath, this.backupPath);
        } catch (_) {
          // Existing primary is unreadable/corrupt; preserve existing backup untouched
        }
      }

      // Step 3: Atomically replace primary file
      renameWithRetry(this.tempPath, this.dataPath);

      // If no backup existed yet (very first save), create initial backup
      if (!fs.existsSync(this.backupPath)) {
        try {
          fs.copyFileSync(this.dataPath, this.backupPath);
        } catch (_) {
          // Non-fatal on first write
        }
      }

      return { ok: true };
    } catch (err) {
      try {
        if (fs.existsSync(this.tempPath)) {
          fs.unlinkSync(this.tempPath);
        }
      } catch (_) {
        // Ignore temp cleanup errors
      }
      return {
        ok: false,
        error: err && err.message ? err.message : String(err)
      };
    }
  }
}

module.exports = {
  StudyStorage,
  createDefaultStore,
  normalizeStore,
  validateStore,
  DATA_FILENAME,
  BACKUP_FILENAME
};
