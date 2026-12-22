# StudyIdiot

A simple, reliable, fully offline Windows 11 desktop study-time tracker built with Electron, plain HTML, CSS, and JavaScript.

## Features

- **Timer Screen**: Countdown timer (hours/minutes/seconds + `15m`, `25m`, `45m`, `1h`, `2h` presets), customizable Pomodoro (`25m` focus / `5m` break / `15m` long break after `4` rounds; breaks auto-start, next focus waits for Start), and Stopwatch.
- **Reliability**: Timestamp-based elapsed calculation, continuous state persistence, automatic >5-minute sleep/crash gap confirmation, local-date midnight splitting, duplicate-save protection, and `<1m` session filtering.
- **History Screen**: GitHub/LeetCode-style 5-level heatmap (`0`, `<4h`, `4–8h`, `8–12h`, `12h+`), today/week/month/all-time totals, current & longest streaks, manual session add/edit/delete, and CSV export.

## Installing

1. Run the Windows installer at `dist/StudyIdiot-Setup-1.0.0.exe`.
2. Follow the NSIS installer prompts. It creates **Start Menu** and **Desktop** shortcuts named **StudyIdiot**.
3. Open the Windows 11 search bar, type **StudyIdiot**, and launch the app.

## Rebuilding & Updating

From the project root (`StudyIdiot!`):

```powershell
# Install dependencies (first time or after pulling changes)
npm install

# Run automated tests
npm test

# Run directly from local files (no web server or localhost ports)
npm start

# Build the Windows NSIS installer into dist/
npm run build
```

To update an existing installation:
1. Bump `"version"` in `package.json` (if desired) and run `npm run build`.
2. Close StudyIdiot if it is running, then run the new `dist/StudyIdiot-Setup-<version>.exe`.
3. Updating or reinstalling **does not erase your study data**, because user data is stored separately in `%APPDATA%\StudyIdiot`.

## Data Storage & Backups

All study history, settings, and active-session recovery state are stored locally in:

```text
%APPDATA%\StudyIdiot\
├── study-data.json         # Primary JSON data store (written atomically)
└── study-data.backup.json  # Automatic backup updated after valid saves
```

To open this folder in File Explorer or PowerShell:

```powershell
explorer "$env:APPDATA\StudyIdiot"
```

### How to Back Up Your Data

- **Full backup**: Copy the entire `%APPDATA%\StudyIdiot` folder (or `study-data.json` and `study-data.backup.json`) to another drive or cloud folder. To restore, close StudyIdiot and copy `study-data.json` back into `%APPDATA%\StudyIdiot\`.
- **Spreadsheet export**: Open the **History** tab in StudyIdiot and click **Export CSV** to save a `.csv` copy of all recorded sessions.
