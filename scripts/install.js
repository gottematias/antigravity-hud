#!/usr/bin/env node
/**
 * Universal Installer for Antigravity CLI Custom HUD
 * Supports Windows, Linux, and macOS.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const isWindows = process.platform === 'win32';
const homeDir = os.homedir();

function getSettingsPath() {
  if (process.env.AGY_SETTINGS_PATH) {
    return process.env.AGY_SETTINGS_PATH;
  }
  return path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json');
}

function getLauncherPath() {
  const rootDir = path.resolve(__dirname, '..');
  if (isWindows) {
    return path.join(rootDir, 'bin', 'hud.cmd');
  }
  return path.join(rootDir, 'bin', 'hud.sh');
}

/**
 * Keeps the first backup ever taken, so reinstalling never loses the
 * user's original settings.
 */
function backupSettings(settingsPath, raw) {
  const backupPath = `${settingsPath}.bak`;
  if (fs.existsSync(backupPath)) {
    console.log(`  -> Keeping existing backup: ${backupPath}`);
    return;
  }
  fs.writeFileSync(backupPath, raw, 'utf-8');
  console.log(`  -> Created backup: ${backupPath}`);
}

/**
 * Writes to a temp file and renames it over the target, so an interrupted
 * write can never leave a truncated settings.json behind. Symlinks are
 * resolved first and the original file mode is kept.
 */
function writeJsonAtomic(filePath, data) {
  const targetPath = fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath;
  const tempPath = `${targetPath}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
    if (fs.existsSync(targetPath)) {
      fs.chmodSync(tempPath, fs.statSync(targetPath).mode & 0o777);
    }
    fs.renameSync(tempPath, targetPath);
  } catch (e) {
    fs.rmSync(tempPath, { force: true });
    throw e;
  }
}

function stripOuterQuotes(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function formatStatusLineCommand(launcherPath) {
  const unquoted = stripOuterQuotes(launcherPath);
  return /\s/.test(unquoted) ? `"${unquoted}"` : unquoted;
}

function isHudLauncher(command) {
  if (typeof command !== 'string') return false;
  const unquoted = stripOuterQuotes(command);
  if (!unquoted) return false;
  const normalize = (p) => {
    const resolved = path.resolve(p);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  return normalize(unquoted) === normalize(getLauncherPath());
}

function install() {
  const settingsPath = getSettingsPath();
  const launcherPath = getLauncherPath();

  console.log(`[1/3] Detecting platform... ${process.platform} (${os.arch()})`);
  console.log(`[2/3] Resolving launcher... ${launcherPath}`);

  if (!fs.existsSync(launcherPath)) {
    console.error(`Error: Launcher not found at ${launcherPath}`);
    process.exit(1);
  }

  // Ensure execution permissions on Unix
  if (!isWindows) {
    try {
      fs.chmodSync(launcherPath, 0o755);
      const scriptJs = path.join(path.dirname(launcherPath), 'hud.js');
      if (fs.existsSync(scriptJs)) {
        fs.chmodSync(scriptJs, 0o755);
      }
    } catch (e) {
      console.warn(`Warning: Could not set executable permissions: ${e.message}`);
    }
  }

  console.log(`[3/3] Configuring settings... ${settingsPath}`);

  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try {
      const raw = fs.readFileSync(settingsPath, 'utf-8');
      settings = JSON.parse(raw || '{}');
      backupSettings(settingsPath, raw);
    } catch (e) {
      console.error(`Error reading settings.json: ${e.message}`);
      process.exit(1);
    }
  } else {
    // Create directory if not exists
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  }

  // Configure statusLine
  const statusLineCommand = formatStatusLineCommand(launcherPath);
  const updatedSettings = {
    ...settings,
    statusLine: {
      type: 'command',
      command: statusLineCommand
    }
  };

  writeJsonAtomic(settingsPath, updatedSettings);
  console.log('\nSUCCESS! Antigravity HUD successfully installed.');
  console.log(`\nActive statusLine command set to:\n  ${statusLineCommand}\n`);
  console.log('You can also toggle or test it inside Antigravity CLI with:');
  console.log(`  /statusline "${launcherPath}"\n`);
}

function uninstall() {
  const settingsPath = getSettingsPath();
  if (!fs.existsSync(settingsPath)) {
    console.log('No settings.json found. Nothing to uninstall.');
    return;
  }

  try {
    const raw = fs.readFileSync(settingsPath, 'utf-8');
    const settings = JSON.parse(raw || '{}');
    if (!settings.statusLine) {
      console.log('No statusLine configuration found in settings.json.');
      return;
    }
    if (!isHudLauncher(settings.statusLine.command)) {
      console.log('statusLine is not managed by Antigravity HUD. Leaving it untouched:');
      console.log(`  ${settings.statusLine.command || JSON.stringify(settings.statusLine)}`);
      return;
    }

    backupSettings(settingsPath, raw);
    const { statusLine, ...remainingSettings } = settings;
    writeJsonAtomic(settingsPath, remainingSettings);
    console.log('SUCCESS! statusLine configuration removed from settings.json.');
  } catch (e) {
    console.error(`Error uninstalling: ${e.message}`);
    process.exit(1);
  }
}

const args = process.argv.slice(2);
if (args.includes('--uninstall') || args.includes('-u')) {
  uninstall();
} else {
  install();
}
