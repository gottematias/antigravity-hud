#!/usr/bin/env node
/**
 * Antigravity CLI Custom HUD (Status Line)
 * Architecture: Clean 3-line Dashboard with Box Connectors (3.1)
 * Line 1: Account ── Model + Reasoning ── Mode ── Agent State ── Session & Activity
 * Line 2: Subagents ── Tokens In / Out ── Context Cache
 * Line 3: Context Window ── 5h Rolling Quota ── Weekly Budget
 * Cross-platform: Windows, Linux, macOS.
 * Zero external dependencies, ultra-fast execution (<5ms).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// ANSI Color & Formatting Constants
const ESC = '\x1b[';
const RESET = `${ESC}0m`;
const BOLD = `${ESC}1m`;

const RED = `${ESC}31m`;
const GREEN = `${ESC}32m`;
const YELLOW = `${ESC}33m`;
const BLUE = `${ESC}34m`;
const MAGENTA = `${ESC}35m`;
const CYAN = `${ESC}36m`;
const GRAY = `${ESC}90m`;

/**
 * Strips ANSI escape codes to measure true visible terminal width.
 */
function stripAnsi(str) {
  return str ? str.replace(/\x1b\[[0-9;]*m/g, '') : '';
}

/**
 * Pads a string taking into account visible character length (ignoring ANSI codes).
 */
function padVisible(str, targetLen, align = 'left') {
  const visible = stripAnsi(str);
  const diff = Math.max(0, targetLen - visible.length);
  if (diff === 0) return str;
  if (align === 'right') return ' '.repeat(diff) + str;
  if (align === 'center') {
    const left = Math.floor(diff / 2);
    const right = diff - left;
    return ' '.repeat(left) + str + ' '.repeat(right);
  }
  return str + ' '.repeat(diff);
}

/**
 * Builds an ANSI-colored progress bar.
 * Dynamically shifts from green -> yellow (>=75%) -> red (>=90%) based on usage threshold.
 */
function makeBar(percent, width = 8, yellowThreshold = 75, redThreshold = 90) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  let filled = Math.round((p / 100) * width);
  if (p > 0 && filled === 0) filled = 1; // Indicate non-zero activity with at least 1 block
  const empty = Math.max(0, width - filled);

  let barColor = GREEN;
  if (p >= redThreshold) {
    barColor = RED;
  } else if (p >= yellowThreshold) {
    barColor = YELLOW;
  }

  return `${barColor}${'█'.repeat(filled)}${GRAY}${'░'.repeat(empty)}${RESET}`;
}

/**
 * Formats token counts into compact notation (e.g. 42.1k, 1.0M).
 */
function formatTokens(count) {
  const n = Number(count) || 0;
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}

/**
 * Formats context window limit tokens compactly so denominators fit column width
 * (e.g. 1048576 -> 1.0M, 512000 -> 512k, 64000 -> 64.0k).
 */
function formatLimitTokens(count) {
  const n = Number(count) || 0;
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}

/**
 * Returns the first candidate that is a usable number, skipping null/undefined/''/NaN.
 * Unlike `??`, an explicit null or empty value falls through to the next candidate.
 */
function firstNumber(...candidates) {
  for (const value of candidates) {
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return 0;
}

/**
 * Formats countdown seconds into compact duration notation (e.g. 3h 15m, 4d 12h).
 */
function formatResetDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return '';
  let totalMinutes = Math.floor(s / 60);
  const days = Math.floor(totalMinutes / (24 * 60));
  totalMinutes -= days * 24 * 60;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/**
 * Formats elapsed duration into compact notation (e.g. 18s, 4m, 1h 24m, 2d 5h).
 */
function formatElapsedDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return `${s}s`;
  const totalMinutes = Math.floor(s / 60);
  const days = Math.floor(totalMinutes / (24 * 60));
  const remainingMinutes = totalMinutes % (24 * 60);
  const hours = Math.floor(remainingMinutes / 60);
  const minutes = remainingMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const ACTIVE_STATES = new Set([
  'working',
  'thinking',
  'streaming',
  'executing',
  'running',
  'tool',
  'tool_use',
  'reviewing',
  'initializing',
  'compacting',
  'authenticating',
  'generating',
  'responding',
  'processing',
  'busy',
  'loading',
  'planning',
  'in_progress',
  'active',
  'subagent',
  'subagents'
]);

const ACTIVE_STATE_PREFIX = /^(working|thinking|streaming|executing|running|tool|reviewing|initializing|generating|responding|processing|compacting|authenticating)/;

const TERMINAL_SUBAGENT_STATES = new Set([
  'completed',
  'done',
  'finished',
  'failed',
  'error',
  'cancelled',
  'canceled',
  'stopped',
  'killed'
]);

const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const QUOTA_5H_WINDOW_MS = 5 * 60 * 60 * 1000;
const QUOTA_WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeAgentState(rawState) {
  return String(rawState || 'idle').toLowerCase().trim();
}

/**
 * Counts active and completed subagents from either the Antigravity CLI array
 * (`[{ name, role, model, status }]`) or legacy object-map shapes (`{ id: {} }`).
 */
function resolveSubagentStats(data) {
  if (!data || !data.subagents || typeof data.subagents !== 'object') {
    return { active: 0, completed: 0, total: 0 };
  }
  const entries = Array.isArray(data.subagents)
    ? data.subagents
    : Object.values(data.subagents);

  let active = 0;
  let completed = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const rawStatus = typeof entry.status === 'string' ? entry.status.toLowerCase().trim() : '';
    if (rawStatus && TERMINAL_SUBAGENT_STATES.has(rawStatus)) {
      completed += 1;
    } else {
      active += 1;
    }
  }
  return { active, completed, total: active + completed };
}

function countActiveSubagents(data) {
  return resolveSubagentStats(data).active;
}

/**
 * Formats Line 2 Column 1 with active/completed subagents, background tasks,
 * and active custom agent name while staying within maxWidth.
 */
function formatSubagentsSegment(data, maxWidth) {
  const { active, completed } = resolveSubagentStats(data);
  const taskCount = Math.max(0, Math.floor(firstNumber(data?.task_count)));
  const agentName = typeof data?.agent?.name === 'string' ? data.agent.name.trim() : '';

  const countLabel = active === 1 ? '1 subagent' : `${active} subagents`;
  const doneSuffix = completed > 0 ? ` (${completed} done)` : '';
  let text = `🤖 ${countLabel}${doneSuffix}`;
  if (text.length > maxWidth) {
    text = `🤖 ${countLabel}`;
  }

  if (taskCount > 0) {
    const taskSuffix = ` · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`;
    const shortTaskSuffix = ` · ${taskCount}t`;
    if (text.length + taskSuffix.length <= maxWidth) {
      text += taskSuffix;
    } else if (text.length + shortTaskSuffix.length <= maxWidth) {
      text += shortTaskSuffix;
    }
  }

  if (agentName) {
    const prefix = ' · @';
    const remaining = maxWidth - text.length - prefix.length;
    if (remaining >= 4) {
      const clipped = agentName.length > remaining
        ? `${agentName.slice(0, remaining - 1)}…`
        : agentName;
      text += `${prefix}${clipped}`;
    }
  }

  if (active > 0 || taskCount > 0) {
    return `${BLUE}${text}${RESET}`;
  }
  if (completed > 0 || agentName) {
    return `${CYAN}${text}${RESET}`;
  }
  return `${GRAY}${text}${RESET}`;
}

function isAgentActive(normalizedState, data) {
  if (ACTIVE_STATES.has(normalizedState) || ACTIVE_STATE_PREFIX.test(normalizedState)) {
    return true;
  }
  return countActiveSubagents(data) > 0;
}

function hasExplicitSessionId(data) {
  for (const candidate of [data?.session_id, data?.conversation_id]) {
    if (typeof candidate === 'string' && candidate.trim()) return true;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return true;
  }
  return false;
}

function resolveSessionKey(data) {
  for (const candidate of [data.session_id, data.conversation_id, data.workspace]) {
    if (candidate) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return String(candidate);
      }
      if (typeof candidate === 'object') {
        const str = candidate.id || candidate.path || candidate.name;
        if (typeof str === 'string' && str.trim()) {
          return str.trim();
        }
      }
    }
  }
  return 'default';
}

function getSessionStatePath(customPath) {
  if (customPath !== undefined) return customPath;
  if (process.env.AGY_HUD_SESSION_FILE) return process.env.AGY_HUD_SESSION_FILE;
  return path.join(os.tmpdir(), 'antigravity-hud-session.json');
}

function ensureStateShape(rawState) {
  const state = rawState && typeof rawState === 'object' ? rawState : {};
  if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {};
  if (!state.quotas || typeof state.quotas !== 'object') state.quotas = {};
  return state;
}

function readStateFile(stateFilePath) {
  if (!stateFilePath || !fs.existsSync(stateFilePath)) {
    return ensureStateShape({});
  }
  try {
    const raw = fs.readFileSync(stateFilePath, 'utf8');
    return ensureStateShape(JSON.parse(raw));
  } catch (_) {
    return ensureStateShape({});
  }
}

function persistHudState(stateFilePath, sessionUpdates, quotaUpdates, now) {
  if (!stateFilePath) return;
  // Re-read latest state before writing so concurrent sessions do not clobber each other
  const diskState = readStateFile(stateFilePath);

  if (sessionUpdates) {
    Object.assign(diskState.sessions, sessionUpdates);
  }
  if (quotaUpdates) {
    for (const [acctKey, acctQuotas] of Object.entries(quotaUpdates)) {
      diskState.quotas[acctKey] = { ...(diskState.quotas[acctKey] || {}), ...acctQuotas };
    }
  }

  for (const k of Object.keys(diskState.sessions)) {
    if (now - (diskState.sessions[k]?.lastTick || 0) > 24 * 60 * 60 * 1000) {
      delete diskState.sessions[k];
    }
  }
  for (const k of Object.keys(diskState.quotas)) {
    const entry = diskState.quotas[k];
    const newest = Math.max(entry?.h5?.updatedAt || 0, entry?.weekly?.updatedAt || 0);
    if (newest > 0 && now - newest > QUOTA_WEEKLY_WINDOW_MS) {
      delete diskState.quotas[k];
    }
  }

  const tmpPath = `${stateFilePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(diskState), 'utf8');
    fs.renameSync(tmpPath, stateFilePath);
  } catch (_) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      fs.writeFileSync(stateFilePath, JSON.stringify(diskState), 'utf8');
    } catch (_) {}
  }
}

/**
 * Resolves session duration and activity timers using lightweight persistent state.
 */
function resolveSessionTiming(data, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const stateFilePath = getSessionStatePath(options.stateFile);
  const normalizedState = normalizeAgentState(data.agent_state ?? data.state);
  const isActive = isAgentActive(normalizedState, data);
  const currentTokens = firstNumber(
    data.context_window?.total_input_tokens,
    data.tokens?.input,
    data.token_usage?.input,
    data.context_window?.current
  );
  const currentOutputTokens = firstNumber(
    data.context_window?.total_output_tokens,
    data.tokens?.output,
    data.token_usage?.output
  );

  const useExternalState = Boolean(options.sessionState && typeof options.sessionState === 'object');
  const allStates = useExternalState
    ? ensureStateShape(options.sessionState)
    : (options._hudState ? ensureStateShape(options._hudState) : readStateFile(stateFilePath));

  const sessionKey = resolveSessionKey(data);
  let entry = allStates.sessions[sessionKey];

  const hasExplicitId = hasExplicitSessionId(data);
  const isExpired = entry && !hasExplicitId && (now - entry.lastTick > SESSION_TIMEOUT_MS);
  const isTokenReset = entry && !hasExplicitId && entry.lastTokens > 20000 && currentTokens > 0 && currentTokens < 5000;

  if (!entry || isExpired || isTokenReset) {
    entry = {
      sessionStartTime: now,
      lastActiveTime: now,
      lastState: normalizedState,
      turnStartTime: isActive ? now : null,
      totalActiveMs: 0,
      hasActiveTurns: isActive,
      lastTick: now,
      lastTokens: currentTokens,
      lastOutputTokens: currentOutputTokens
    };
  } else {
    const wasActive = isAgentActive(normalizeAgentState(entry.lastState), null) || Boolean(entry.wasSubagentActive);
    const delta = Math.max(0, now - (entry.lastTick || now));
    const hasTokenProgress = currentTokens > (entry.lastTokens || 0) || currentOutputTokens > (entry.lastOutputTokens || 0);

    if (wasActive) {
      entry.totalActiveMs = (entry.totalActiveMs || 0) + delta;
      entry.hasActiveTurns = true;
    }

    if (isActive) {
      if (!wasActive || !entry.turnStartTime) {
        entry.turnStartTime = now;
      }
      entry.lastActiveTime = now;
      entry.hasActiveTurns = true;
    } else {
      if (wasActive || hasTokenProgress) {
        entry.lastActiveTime = now;
      }
      if (hasTokenProgress) {
        entry.hasActiveTurns = true;
      }
      entry.turnStartTime = null;
    }

    entry.lastState = normalizedState;
    entry.wasSubagentActive = countActiveSubagents(data) > 0;
    entry.lastTick = now;
    entry.lastTokens = currentTokens;
    entry.lastOutputTokens = currentOutputTokens;
  }

  allStates.sessions[sessionKey] = entry;

  if (options.persist !== false && !useExternalState && !options._deferPersist) {
    persistHudState(stateFilePath, { [sessionKey]: entry }, null, now);
  }

  const sessionElapsedSec = Math.max(0, Math.floor((now - entry.sessionStartTime) / 1000));
  const turnElapsedSec = isActive && entry.turnStartTime ? Math.max(0, Math.floor((now - entry.turnStartTime) / 1000)) : 0;
  const hasActiveTurns = Boolean(entry.hasActiveTurns || (entry.totalActiveMs && entry.totalActiveMs > 0));
  const idleElapsedSec = !isActive && hasActiveTurns && entry.lastActiveTime
    ? Math.max(0, Math.floor((now - entry.lastActiveTime) / 1000))
    : 0;
  const activeWorkElapsedSec = Math.max(0, Math.floor((entry.totalActiveMs || 0) / 1000));

  return {
    isActive,
    sessionElapsedSec,
    turnElapsedSec,
    idleElapsedSec,
    activeWorkElapsedSec,
    hasActiveTurns
  };
}

function parseFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function findQuotaBucket(quotas, preferredKeys, fallbackPattern) {
  if (!quotas || typeof quotas !== 'object') return null;
  for (const key of preferredKeys) {
    if (quotas[key] && typeof quotas[key] === 'object') return quotas[key];
  }
  const matchedKey = Object.keys(quotas).find((key) => fallbackPattern.test(key) && quotas[key] && typeof quotas[key] === 'object');
  return matchedKey ? quotas[matchedKey] : null;
}

function extractRemainingFraction(bucket) {
  const direct = parseFiniteNumber(bucket.remaining_fraction ?? bucket.remainingFraction);
  if (direct !== null) return Math.max(0, Math.min(1, direct));

  const usedFrac = parseFiniteNumber(bucket.used_fraction ?? bucket.usedFraction);
  if (usedFrac !== null) return Math.max(0, Math.min(1, 1 - usedFrac));

  const usedPct = parseFiniteNumber(bucket.used_percentage ?? bucket.usedPercentage);
  if (usedPct !== null) return Math.max(0, Math.min(1, 1 - usedPct / 100));

  return null;
}

function extractResetSeconds(bucket, now) {
  const direct = parseFiniteNumber(bucket.reset_in_seconds ?? bucket.resetInSeconds);
  if (direct !== null) return Math.max(0, direct);

  const resetRaw = bucket.reset_at ?? bucket.resetAt ?? bucket.reset_time ?? bucket.resetTime ?? bucket.resets_at;
  if (resetRaw !== null && resetRaw !== undefined && resetRaw !== '') {
    let targetMs = null;
    if (typeof resetRaw === 'number' && Number.isFinite(resetRaw)) {
      targetMs = resetRaw > 1e12 ? resetRaw : resetRaw * 1000;
    } else if (typeof resetRaw === 'string') {
      const numeric = parseFiniteNumber(resetRaw);
      if (numeric !== null) {
        targetMs = numeric > 1e12 ? numeric : numeric * 1000;
      } else {
        const parsed = Date.parse(resetRaw);
        if (Number.isFinite(parsed)) targetMs = parsed;
      }
    }
    if (targetMs !== null) {
      return Math.max(0, Math.floor((targetMs - now) / 1000));
    }
  }
  return null;
}

/**
 * Resolves a quota window (5h or weekly) with resilient fallback to cached countdowns
 * across transient ticks where Antigravity CLI omits quota or reset fields.
 */
function resolveQuotaWindow(quotas, preferredKeys, fallbackPattern, cachedWindow, windowMaxMs, now) {
  const bucket = findQuotaBucket(quotas, preferredKeys, fallbackPattern);
  const hasValidCache = Boolean(
    cachedWindow
    && typeof cachedWindow.updatedAt === 'number'
    && (now - cachedWindow.updatedAt < windowMaxMs)
    && (!cachedWindow.resetAtMs || cachedWindow.resetAtMs > now)
  );

  if (bucket) {
    let remainingFraction = extractRemainingFraction(bucket);
    if (remainingFraction === null && hasValidCache) {
      remainingFraction = cachedWindow.remainingFraction ?? null;
    }

    const resetSeconds = extractResetSeconds(bucket, now);
    if (resetSeconds !== null && resetSeconds > 0) {
      const nextCache = {
        remainingFraction,
        resetAtMs: now + resetSeconds * 1000,
        updatedAt: now
      };
      return { remainingFraction, resetSeconds, nextCache };
    }

    // Explicit reset to 0% used clears any prior countdown
    if (remainingFraction !== null && remainingFraction >= 1) {
      const nextCache = { remainingFraction: 1, resetAtMs: null, updatedAt: now };
      return { remainingFraction: 1, resetSeconds: 0, nextCache };
    }

    // Active usage with missing/zero reset_in_seconds falls back to cached reset timestamp
    if (hasValidCache && cachedWindow.resetAtMs && cachedWindow.resetAtMs > now) {
      const fallbackSeconds = Math.max(1, Math.floor((cachedWindow.resetAtMs - now) / 1000));
      const nextCache = {
        remainingFraction,
        resetAtMs: cachedWindow.resetAtMs,
        updatedAt: now
      };
      return { remainingFraction, resetSeconds: fallbackSeconds, nextCache };
    }

    const nextCache = remainingFraction !== null
      ? { remainingFraction, resetAtMs: null, updatedAt: now }
      : cachedWindow || null;
    return { remainingFraction, resetSeconds: resetSeconds || 0, nextCache };
  }

  if (hasValidCache) {
    const fallbackSeconds = cachedWindow.resetAtMs && cachedWindow.resetAtMs > now
      ? Math.max(0, Math.floor((cachedWindow.resetAtMs - now) / 1000))
      : 0;
    return {
      remainingFraction: cachedWindow.remainingFraction ?? null,
      resetSeconds: fallbackSeconds,
      nextCache: cachedWindow
    };
  }

  return { remainingFraction: null, resetSeconds: 0, nextCache: null };
}

/**
 * Resolves active account email from payload or local config.
 */
function resolveAccount(data) {
  if (data.user && typeof data.user === 'object' && data.user.email) {
    return data.user.email;
  }
  if (data.account && typeof data.account === 'string') {
    return data.account;
  }
  if (data.email && typeof data.email === 'string') {
    return data.email;
  }
  try {
    const homedir = process.env.HOME || process.env.USERPROFILE || '';
    if (homedir) {
      const accPath = path.join(homedir, '.gemini', 'google_accounts.json');
      if (fs.existsSync(accPath)) {
        const raw = fs.readFileSync(accPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed.active) return parsed.active;
      }
    }
  } catch (_) {}
  return '';
}

/**
 * Extracts and formats model display name along with thinking / reasoning level.
 */
function resolveModelAndReasoning(data) {
  const rawModel = data.model?.display_name || data.model?.id || 'Gemini';
  const match = rawModel.match(/^(.*?)\s*\((High|Medium|Low|None)\)$/i);
  let baseName = rawModel;
  let reasoning = '';

  if (match) {
    baseName = match[1].trim();
    reasoning = match[2];
  } else if (data.reasoning_effort || data.model?.thinking) {
    reasoning = data.reasoning_effort || data.model?.thinking;
  }

  if (reasoning) {
    return `${baseName} · 🧠 ${reasoning}`;
  }
  return baseName;
}

/**
 * Resolves context window current tokens, effective limit, and usage percentage.
 * Preserves CLI-reported used_percentage as the authoritative warning metric, and
 * derives the effective limit when used_percentage materially diverges from
 * context_window_size (e.g. Orchestrator computing % against a 512k ceiling while
 * reporting a 1M nominal window).
 */
function resolveContextWindow(ctx = {}) {
  const currentTokens = firstNumber(ctx.total_input_tokens, ctx.current);
  const nominalLimit = firstNumber(ctx.context_window_size, ctx.limit) || 1048576;
  const reportedPct = [ctx.used_percentage, ctx.percentage].find(
    (p) => typeof p === 'number' && Number.isFinite(p)
  );

  if (reportedPct === undefined) {
    const ctxPct = nominalLimit > 0 ? (currentTokens / nominalLimit) * 100 : 0;
    return { currentTokens, limitTokens: nominalLimit, ctxPct };
  }

  let limitTokens = nominalLimit;
  if (currentTokens > 0 && reportedPct > 0 && nominalLimit > 0) {
    const nominalPct = (currentTokens / nominalLimit) * 100;
    const impliedLimit = Math.round(currentTokens / (reportedPct / 100));
    const relDiff = Math.abs(impliedLimit - nominalLimit) / nominalLimit;
    if (Math.abs(reportedPct - nominalPct) >= 1 && relDiff > 0.05 && impliedLimit >= 1000) {
      limitTokens = impliedLimit;
    }
  }

  return { currentTokens, limitTokens, ctxPct: reportedPct };
}

/**
 * Main Statusline Renderer (3-Line Grid Architecture)
 */
function render(data, options = {}) {
  const termWidth = Number(data.terminal_width) || 120;
  const isNarrow = termWidth < 95;
  const barLen = isNarrow ? 6 : 8;

  // Grid column widths
  const W1 = isNarrow ? 34 : 37;
  const W2 = isNarrow ? 32 : 38;
  const W3 = isNarrow ? 28 : 34;

  const now = typeof options.now === 'number' ? options.now : Date.now();
  const stateFilePath = getSessionStatePath(options.stateFile);
  const useExternalState = Boolean(options.sessionState && typeof options.sessionState === 'object');
  const hudState = useExternalState
    ? ensureStateShape(options.sessionState)
    : readStateFile(stateFilePath);

  // --- RESOLVE SESSION TIMING ---
  const timing = resolveSessionTiming(data, { ...options, now, _hudState: hudState, _deferPersist: true });

  // --- LINE 1: IDENTITY, ENGINE & STATUS/TIME ---
  const account = resolveAccount(data);
  const segAccount = account ? `${CYAN}👤 ${account}${RESET}` : `${GRAY}👤 (no account)${RESET}`;

  const modelFormatted = resolveModelAndReasoning(data);
  const segModel = `${CYAN}${BOLD}[${modelFormatted}]${RESET}`;
  const mode = (data.cycle_mode || 'auto').toUpperCase();
  const segMode = `${YELLOW}[${mode}]${RESET}`;
  const segEngine = `${segModel} ${segMode}`;

  const stateMap = {
    idle: `${GREEN}⚡ IDLE${RESET}`,
    thinking: `${YELLOW}🧠 THINKING${RESET}`,
    streaming: `${CYAN}✍ STREAMING${RESET}`,
    waiting_confirmation: `${MAGENTA}✋ CONFIRM${RESET}`,
    confirm: `${MAGENTA}✋ CONFIRM${RESET}`,
    executing: `${BLUE}⚙ EXECUTING${RESET}`,
    running: `${BLUE}⚙ RUNNING${RESET}`,
    working: `${BLUE}● WORKING${RESET}`,
    tool: `${BLUE}🔧 TOOL${RESET}`,
    tool_use: `${BLUE}🔧 TOOL${RESET}`,
    reviewing: `${YELLOW}👀 REVIEW${RESET}`,
    initializing: `${CYAN}⏳ INIT${RESET}`,
    compacting: `${CYAN}📦 COMPACTING${RESET}`,
    authenticating: `${YELLOW}🔑 AUTH${RESET}`,
    error: `${RED}❌ ERROR${RESET}`
  };
  const normalizedState = normalizeAgentState(data.agent_state ?? data.state);
  const rawAgentState = stateMap[normalizedState] || `${GRAY}● ${String(data.agent_state ?? data.state ?? 'IDLE').toUpperCase()}${RESET}`;

  const turnLabel = timing.isActive && timing.turnElapsedSec > 0
    ? ` ${GRAY}(${formatElapsedDuration(timing.turnElapsedSec)})${RESET}`
    : '';
  const agentState = `${rawAgentState}${turnLabel}`;

  const sessionStr = `⏱️ ${formatElapsedDuration(timing.sessionElapsedSec)}`;
  let segTiming = '';
  if (timing.isActive) {
    segTiming = `${GRAY}${sessionStr}${RESET}`;
  } else {
    const showIdleDetail = !isNarrow
      && timing.hasActiveTurns
      && timing.idleElapsedSec >= 60
      && timing.idleElapsedSec < timing.sessionElapsedSec;

    if (showIdleDetail) {
      segTiming = `${GRAY}${sessionStr} (💤 hace ${formatElapsedDuration(timing.idleElapsedSec)})${RESET}`;
    } else {
      segTiming = `${GRAY}${sessionStr}${RESET}`;
    }
  }
  const segStatusAndTime = `${agentState}   ${segTiming}`.trim();

  const l1_c1 = padVisible(segAccount, W1);
  const l1_c2 = padVisible(segEngine, W2);
  const l1_c3 = padVisible(segStatusAndTime, W3);
  const line1 = `${GRAY}┌─ ${RESET}${l1_c1} ${GRAY}│${RESET} ${l1_c2} ${GRAY}│${RESET} ${l1_c3}`;

  // --- LINE 2: SUBAGENTS, TOKENS (CENTERED DIVIDER) & CACHE ---
  const segSubagents = formatSubagentsSegment(data, W1);

  const ctx = data.context_window || {};
  const tokens = data.tokens || data.token_usage || {};
  const inTokens = firstNumber(ctx.total_input_tokens, tokens.input, tokens.prompt, tokens.prompt_tokens, ctx.current);
  const outTokens = firstNumber(ctx.total_output_tokens, tokens.output, tokens.completion, tokens.candidates, tokens.completion_tokens);
  const segInVal = formatTokens(inTokens).padStart(6);
  const segOutVal = formatTokens(outTokens).padStart(6);

  // In / Out with separator centered in the middle of Column 2
  const inHalf = Math.floor((W2 - 1) / 2);
  const outHalf = W2 - 1 - inHalf;
  const inCell = padVisible(`${CYAN}In:${RESET}  ${segInVal}`, inHalf, 'center');
  const outCell = padVisible(`${MAGENTA}Out:${RESET} ${segOutVal}`, outHalf, 'center');
  const segInOutMid = `${inCell}${GRAY}│${RESET}${outCell}`;

  const usage = ctx.current_usage || {};
  const cacheTokens = firstNumber(usage.cache_read_input_tokens, tokens.cached, tokens.cache_read, data.cache?.tokens);
  const turnPrompt = firstNumber(usage.input_tokens) + firstNumber(usage.cache_creation_input_tokens) + cacheTokens;
  const cacheBase = usage.cache_read_input_tokens != null && turnPrompt > 0 ? turnPrompt : inTokens;
  const cachePct = cacheBase > 0 && cacheTokens > 0 ? Math.round((cacheTokens / cacheBase) * 100) : 0;
  const segCacheVal = formatTokens(cacheTokens).padStart(6);
  const segCachePct = `${String(cachePct).padStart(3)}%`;
  const segCache = `${YELLOW}⚡ Cache:${RESET} ${segCacheVal} (${segCachePct})`;

  const l2_c1 = padVisible(segSubagents, W1);
  const l2_c2 = segInOutMid;
  const l2_c3 = padVisible(segCache, W3);
  const line2 = `${GRAY}├─ ${RESET}${l2_c1} ${GRAY}│${RESET} ${l2_c2} ${GRAY}│${RESET} ${l2_c3}`;

  // --- LINE 3: CONTEXT WINDOW, 5H QUOTA & WEEKLY QUOTA ---
  const { currentTokens, limitTokens, ctxPct } = resolveContextWindow(ctx);

  const curTokFormatted = formatTokens(currentTokens).padStart(6);
  const limTokFormatted = formatLimitTokens(limitTokens).padStart(5);
  const pctCtxFormatted = `${ctxPct.toFixed(1).padStart(5)}%`;
  const segContext = `${CYAN}Ctx:${RESET} ${curTokFormatted}/${limTokFormatted} (${pctCtxFormatted}) [${makeBar(ctxPct, barLen)}]`;

  const quotas = data.quota || {};
  const accountKey = account || 'default';
  const cachedAccountQuotas = hudState.quotas[accountKey] || {};

  // 5-Hour Window Segment
  const q5hWin = resolveQuotaWindow(
    quotas,
    ['gemini-5h', '3p-5h'],
    /5h/i,
    cachedAccountQuotas.h5 || null,
    QUOTA_5H_WINDOW_MS,
    now
  );
  const used5h = q5hWin.remainingFraction !== null ? Math.round((1 - q5hWin.remainingFraction) * 100) : 0;
  const reset5h = formatResetDuration(q5hWin.resetSeconds);
  const used5hStr = `${String(used5h).padStart(3)}%`;
  const resetLabel5h = reset5h
    ? ` ${GRAY}↻ ${reset5h.padStart(7)}${RESET}`
    : '          ';
  const seg5h = `${CYAN}5h:${RESET} ${used5hStr} [${makeBar(used5h, barLen)}]${resetLabel5h}`;

  // Weekly Window Segment
  const qWeekWin = resolveQuotaWindow(
    quotas,
    ['gemini-weekly', '3p-weekly'],
    /weekly/i,
    cachedAccountQuotas.weekly || null,
    QUOTA_WEEKLY_WINDOW_MS,
    now
  );
  const usedW = qWeekWin.remainingFraction !== null ? Math.round((1 - qWeekWin.remainingFraction) * 100) : 0;
  const resetW = formatResetDuration(qWeekWin.resetSeconds);
  const usedWStr = `${String(usedW).padStart(3)}%`;
  const resetLabelW = resetW
    ? ` ${GRAY}↻ ${resetW.padStart(7)}${RESET}`
    : '';
  const segWeek = `${CYAN}Wk:${RESET} ${usedWStr} [${makeBar(usedW, barLen, 85, 95)}]${resetLabelW}`;

  const nextAccountQuotas = {};
  if (q5hWin.nextCache) nextAccountQuotas.h5 = q5hWin.nextCache;
  if (qWeekWin.nextCache) nextAccountQuotas.weekly = qWeekWin.nextCache;
  if (Object.keys(nextAccountQuotas).length > 0) {
    hudState.quotas[accountKey] = { ...cachedAccountQuotas, ...nextAccountQuotas };
  }

  if (options.persist !== false && !useExternalState) {
    const sessionKey = resolveSessionKey(data);
    persistHudState(
      stateFilePath,
      { [sessionKey]: hudState.sessions[sessionKey] },
      Object.keys(nextAccountQuotas).length > 0 ? { [accountKey]: nextAccountQuotas } : null,
      now
    );
  }

  const l3_c1 = padVisible(segContext, W1);
  const l3_c2 = padVisible(seg5h, W2);
  const l3_c3 = padVisible(segWeek, W3);
  const line3 = `${GRAY}└─ ${RESET}${l3_c1} ${GRAY}│${RESET} ${l3_c2} ${GRAY}│${RESET} ${l3_c3}`;

  return `${line1}\n${line2}\n${line3}`;
}

// Module Export for Automated Tests
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    render,
    makeBar,
    formatTokens,
    formatLimitTokens,
    formatResetDuration,
    formatElapsedDuration,
    resolveAccount,
    resolveContextWindow,
    resolveModelAndReasoning,
    resolveSessionTiming,
    resolveSessionKey,
    resolveSubagentStats,
    countActiveSubagents,
    stripAnsi,
    padVisible
  };
}

// Direct Execution Entrypoint
if (require.main === module) {
  try {
    const input = fs.readFileSync(0, 'utf-8');
    if (!input || !input.trim()) {
      process.stdout.write(render({}));
      process.exit(0);
    }

    const payload = JSON.parse(input);
    const output = render(payload);
    process.stdout.write(output);
  } catch (err) {
    process.stdout.write(render({}));
  }
}
