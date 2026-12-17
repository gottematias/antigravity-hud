const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate tests from the user's live HUD session state file
const TEST_SESSION_FILE = path.join(os.tmpdir(), `antigravity-hud-test-${process.pid}-${Date.now()}.json`);
process.env.AGY_HUD_SESSION_FILE = TEST_SESSION_FILE;
process.on('exit', () => {
  try {
    if (fs.existsSync(TEST_SESSION_FILE)) fs.unlinkSync(TEST_SESSION_FILE);
  } catch (_) {}
});

const {
  render,
  makeBar,
  formatTokens,
  formatLimitTokens,
  formatResetDuration,
  formatElapsedDuration,
  resolveModelAndReasoning,
  resolveAccount,
  resolveContextWindow,
  resolveSessionTiming,
  resolveSessionKey,
  countActiveSubagents
} = require('../bin/hud.js');

console.log('Running test suite for Antigravity HUD...');

// 1. Test token formatting
assert.strictEqual(formatTokens(0), '0');
assert.strictEqual(formatTokens(950), '950');
assert.strictEqual(formatTokens(45200), '45.2k');
assert.strictEqual(formatTokens(1048576), '1.0M');
console.log('✔ formatTokens passed');

// 2. Test duration formatting
assert.strictEqual(formatResetDuration(0), '');
assert.strictEqual(formatResetDuration(300), '5m');
assert.strictEqual(formatResetDuration(7200), '2h 0m');
assert.strictEqual(formatResetDuration(396000), '4d 14h');
console.log('✔ formatResetDuration passed');

// Helper to strip ANSI escape codes for testing
function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

// 3. Test progress bar bounds and color thresholds
// Thresholds: <75% -> Green (\x1b[32m), >=75% -> Yellow (\x1b[33m), >=90% -> Red (\x1b[31m)
const rawBar50 = makeBar(50, 8);
const rawBar74 = makeBar(74, 8);
const rawBar75 = makeBar(75, 8);
const rawBar89 = makeBar(89, 8);
const rawBar90 = makeBar(90, 8);

assert(rawBar50.startsWith('\x1b[32m'), '50% must be GREEN');
assert(rawBar74.startsWith('\x1b[32m'), '74% must be GREEN');
assert(rawBar75.startsWith('\x1b[33m'), '75% must be YELLOW');
assert(rawBar89.startsWith('\x1b[33m'), '89% must be YELLOW');
assert(rawBar90.startsWith('\x1b[31m'), '90% must be RED');

const bar0 = stripAnsi(makeBar(0, 8));
const bar50 = stripAnsi(rawBar50);
const bar100 = stripAnsi(makeBar(100, 8));
assert.strictEqual(bar0, '░░░░░░░░');
assert.strictEqual(bar50, '████░░░░');
assert.strictEqual(bar100, '████████');
console.log('✔ makeBar color thresholds (<75% green, >=75% yellow, >=90% red) and bounds passed');

// 3b. Test custom thresholds (Weekly quota: <85% green, >=85% yellow, >=95% red)
const rawBarWeek84 = makeBar(84, 8, 85, 95);
const rawBarWeek85 = makeBar(85, 8, 85, 95);
const rawBarWeek94 = makeBar(94, 8, 85, 95);
const rawBarWeek95 = makeBar(95, 8, 85, 95);

assert(rawBarWeek84.startsWith('\x1b[32m'), 'Weekly 84% must be GREEN');
assert(rawBarWeek85.startsWith('\x1b[33m'), 'Weekly 85% must be YELLOW');
assert(rawBarWeek94.startsWith('\x1b[33m'), 'Weekly 94% must be YELLOW');
assert(rawBarWeek95.startsWith('\x1b[31m'), 'Weekly 95% must be RED');
console.log('✔ makeBar custom thresholds (<85% green, >=85% yellow, >=95% red) passed');

// 4. Test model and reasoning resolution
assert.strictEqual(
  resolveModelAndReasoning({ model: { display_name: 'Gemini 3.8 Flash (Medium)' } }),
  'Gemini 3.8 Flash · 🧠 Medium'
);
assert.strictEqual(
  resolveModelAndReasoning({ model: { display_name: 'Gemini 3.8 Flash (High)' } }),
  'Gemini 3.8 Flash · 🧠 High'
);
assert.strictEqual(
  resolveModelAndReasoning({ model: { id: 'gemini-pro' }, reasoning_effort: 'Low' }),
  'gemini-pro · 🧠 Low'
);
console.log('✔ resolveModelAndReasoning passed');

// 5. Test render with standard payload (3 lines layout)
const samplePayload = {
  terminal_width: 120,
  user: { email: 'manigounl92@gmail.com' },
  model: { display_name: 'Gemini 3.8 Flash (Medium)' },
  cycle_mode: 'auto',
  agent_state: 'idle',
  subagents: { a1: {} },
  tokens: { input: 38200, output: 7100, cached: 14500 },
  context_window: { current: 45200, limit: 1048576, percentage: 4.31 },
  quota: {
    'gemini-5h': { remaining_fraction: 0.82, reset_in_seconds: 11400 },
    'gemini-weekly': { remaining_fraction: 0.66, reset_in_seconds: 392000 }
  }
};

const fullOutput = render(samplePayload);
const lines = fullOutput.split('\n');
assert.strictEqual(lines.length, 3, 'Output must have exactly 3 lines');

const output = stripAnsi(fullOutput);
// Line 1 assertions
assert(output.includes('manigounl92@gmail.com'));
assert(output.includes('Gemini 3.8 Flash · 🧠 Medium'));
assert(output.includes('[AUTO]'));
assert(output.includes('IDLE'));

// Line 2 assertions (column-padded)
assert(output.includes('1 subagent'));
assert(/In:\s+38\.2k/.test(output));
assert(/Out:\s+7\.1k/.test(output));
assert(/Cache:\s+14\.5k\s+\(\s*38%\)/.test(output));

// Line 3 assertions (column-padded)
assert(/Ctx:\s+45\.2k\/\s*1\.0M\s+\(\s*4\.3%\)/.test(output));
assert(/5h:\s+18%/.test(output));
assert(/Wk:\s+34%/.test(output));
assert(lines[2].includes('\x1b[36mCtx:\x1b[0m'));
assert(lines[2].includes('\x1b[36m5h:\x1b[0m'));
assert(lines[2].includes('\x1b[36mWk:\x1b[0m'));

// Box connectors
assert(lines[0].startsWith('\x1b[90m┌─ '));
assert(lines[1].startsWith('\x1b[90m├─ '));
assert(lines[2].startsWith('\x1b[90m└─ '));

console.log('✔ render 3-line standard payload passed');

// 5b. Test render with the payload shape Antigravity CLI actually sends (captured from v1.4.5)
const realPayload = {
  version: '1.4.5',
  email: 'user@example.com',
  terminal_width: 187,
  model: { id: 'Gemini 3.8 Flash (Medium)', display_name: 'Gemini 3.8 Flash (Medium)', effort: 'medium' },
  agent_state: 'working',
  context_window: {
    total_input_tokens: 79509,
    total_output_tokens: 6988,
    context_window_size: 1048576,
    used_percentage: 7.582569122314453,
    remaining_percentage: 92.41743087768555,
    current_usage: {
      input_tokens: 2635,
      output_tokens: 112,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 64355
    }
  },
  quota: {
    'gemini-5h': { remaining_fraction: 0.5725157, reset_in_seconds: 5386 },
    'gemini-weekly': { remaining_fraction: 0.5010628, reset_in_seconds: 173564 }
  }
};

const realOutput = stripAnsi(render(realPayload));
assert(/In:\s+79\.5k/.test(realOutput), 'In must come from context_window.total_input_tokens');
assert(/Out:\s+7\.0k/.test(realOutput), 'Out must come from context_window.total_output_tokens');
// 64355 / (2635 input + 0 creation + 64355 read) = 96% hit rate for the last turn
assert(/Cache:\s+64\.4k\s+\(\s*96%\)/.test(realOutput), 'Cache must use current_usage.cache_read_input_tokens over the same turn prompt');
assert(/Ctx:\s+79\.5k\/\s*1\.0M\s+\(\s*7\.6%\)/.test(realOutput), 'Ctx must come from total_input_tokens / context_window_size / used_percentage');
assert(/5h:\s+43%/.test(realOutput));
assert(/Wk:\s+50%/.test(realOutput));

// Context window refreshes: a later payload with grown totals must render the new values
const grown = JSON.parse(JSON.stringify(realPayload));
grown.context_window.total_input_tokens = 120000;
grown.context_window.used_percentage = 11.44;
assert(/Ctx:\s+120\.0k\/\s*1\.0M\s+\(\s*11\.4%\)/.test(stripAnsi(render(grown))), 'Ctx must refresh with new payload values');

// used_percentage absent: percentage is derived from total_input_tokens / context_window_size
const noPct = JSON.parse(JSON.stringify(realPayload));
delete noPct.context_window.used_percentage;
assert(/Ctx:\s+79\.5k\/\s*1\.0M\s+\(\s*7\.6%\)/.test(stripAnsi(render(noPct))), 'Ctx percentage must be derived when used_percentage is missing');

// Explicit nulls in context_window fall through to the legacy flat fields instead of rendering 0
const nullTotals = {
  context_window: { total_input_tokens: null, total_output_tokens: null, context_window_size: null, used_percentage: null },
  tokens: { input: 1000, output: 200, cached: 500 }
};
const nullOutput = stripAnsi(render(nullTotals));
assert(/In:\s+1\.0k/.test(nullOutput), 'null total_input_tokens must fall back to tokens.input');
assert(/Out:\s+200/.test(nullOutput), 'null total_output_tokens must fall back to tokens.output');
assert(/Cache:\s+500\s+\(\s*50%\)/.test(nullOutput), 'legacy cache hit rate must still use input tokens as base');

// Payload carrying both shapes: context_window wins
const mixed = JSON.parse(JSON.stringify(realPayload));
mixed.tokens = { input: 1, output: 2, cached: 3 };
const mixedOutput = stripAnsi(render(mixed));
assert(/In:\s+79\.5k/.test(mixedOutput) && /Out:\s+7\.0k/.test(mixedOutput), 'context_window must take precedence over flat tokens');

// current_usage without cache fields: no cache segment value, no crash
const noCache = JSON.parse(JSON.stringify(realPayload));
noCache.context_window.current_usage = { input_tokens: 100, output_tokens: 5 };
assert(/Cache:\s+0/.test(stripAnsi(render(noCache))), 'missing cache_read_input_tokens must render Cache: 0');

// Effective context limit alignment: Orchestrator reports 1M nominal window while computing used_percentage against 512k
const orchestratorPayload = JSON.parse(JSON.stringify(realPayload));
orchestratorPayload.model = { id: 'Orchestrator (Neon)', display_name: 'Orchestrator (Neon)' };
orchestratorPayload.context_window.total_input_tokens = 86064;
orchestratorPayload.context_window.context_window_size = 1048576;
orchestratorPayload.context_window.used_percentage = 16.809375;
const orchestratorOutput = stripAnsi(render(orchestratorPayload));
assert(/Ctx:\s+86\.1k\/\s*512k\s+\(\s*16\.8%\)/.test(orchestratorOutput), 'Orchestrator effective 512k limit must match used_percentage');

// High-usage Orchestrator payload preserves warning bar % and Line 3 column alignment
const highOrchestrator = JSON.parse(JSON.stringify(orchestratorPayload));
highOrchestrator.context_window.total_input_tokens = 437700;
highOrchestrator.context_window.used_percentage = 85.5;
const highOrchOutput = stripAnsi(render(highOrchestrator));
assert(/Ctx:\s+437\.7k\/\s*512k\s+\(\s*85\.5%\)/.test(highOrchOutput), 'High-usage Orchestrator must show 437.7k/ 512k ( 85.5%)');
assert.strictEqual(
  highOrchOutput.split('\n')[2].indexOf('│'),
  realOutput.split('\n')[2].indexOf('│'),
  'Effective 512k denominator must preserve Line 3 pipe 1 alignment'
);

// Low-token rounded percentage must not override the nominal 1.0M denominator
const lowRounded = resolveContextWindow({
  total_input_tokens: 5000,
  context_window_size: 1048576,
  used_percentage: 1
});
assert.strictEqual(lowRounded.limitTokens, 1048576, 'Low-token rounded percentage (<1% diff) must keep nominal limit');
assert.strictEqual(formatLimitTokens(512000), '512k');
assert.strictEqual(formatLimitTokens(1048576), '1.0M');

// Aligned used_percentage keeps nominal 1.0M denominator
const alignedWindow = resolveContextWindow(realPayload.context_window);
assert.strictEqual(alignedWindow.limitTokens, 1048576, 'Aligned used_percentage must keep 1.0M nominal limit');

console.log('✔ render real Antigravity payload passed');

// 6. Test agent states with custom icons
const testStates = [
  { state: 'idle', expected: '⚡ IDLE' },
  { state: 'thinking', expected: '🧠 THINKING' },
  { state: 'streaming', expected: '✍ STREAMING' },
  { state: 'waiting_confirmation', expected: '✋ CONFIRM' },
  { state: 'executing', expected: '⚙ EXECUTING' },
  { state: 'running', expected: '⚙ RUNNING' },
  { state: 'working', expected: '● WORKING' },
  { state: 'tool', expected: '🔧 TOOL' },
  { state: 'compacting', expected: '📦 COMPACTING' },
  { state: 'authenticating', expected: '🔑 AUTH' },
  { state: 'error', expected: '❌ ERROR' }
];

for (const { state, expected } of testStates) {
  const rendered = stripAnsi(render({ agent_state: state }));
  assert(rendered.includes(expected), `Expected state "${state}" to render with "${expected}"`);
}
console.log('✔ agent states and icons passed');

// 7. Test render with empty payload / fallback
const emptyOutput = stripAnsi(render({})).replace(/\s+/g, ' ');
assert(emptyOutput.includes('Gemini'));
assert(emptyOutput.includes('0 subagents'));
assert(emptyOutput.includes('Ctx: 0/ 1.0M ( 0.0%)'));
console.log('✔ render fallback passed');

// 8. Test column alignment invariance across variable payloads
const pA = render(samplePayload);
const pB = render({ terminal_width: 120, user: { email: 'test@example.com' } });
const pC = render({ terminal_width: 120, tokens: { input: 0, output: 0 }, context_window: { current: 0, limit: 1048576, percentage: 0 } });

const linesA = stripAnsi(pA).split('\n');
const linesB = stripAnsi(pB).split('\n');
const linesC = stripAnsi(pC).split('\n');

// Line 2: separator pipe and Cache positions must be identical
assert.strictEqual(linesA[1].indexOf('│'), linesB[1].indexOf('│'), 'Line 2 pipe column must be invariant');
assert.strictEqual(linesA[1].indexOf('│'), linesC[1].indexOf('│'), 'Line 2 pipe column must be invariant');
assert.strictEqual(linesA[1].indexOf('⚡'), linesB[1].indexOf('⚡'), 'Line 2 Cache icon column must be invariant');

// Line 3: pipe1 and pipe2 positions must be identical
assert.strictEqual(linesA[2].indexOf('│'), linesB[2].indexOf('│'), 'Line 3 pipe 1 column must be invariant');
assert.strictEqual(linesA[2].indexOf('│'), linesC[2].indexOf('│'), 'Line 3 pipe 1 column must be invariant');
assert.strictEqual(linesA[2].lastIndexOf('│'), linesB[2].lastIndexOf('│'), 'Line 3 pipe 2 column must be invariant');
assert.strictEqual(linesA[2].lastIndexOf('│'), linesC[2].lastIndexOf('│'), 'Line 3 pipe 2 column must be invariant');
assert.strictEqual(linesA[2].indexOf('Wk:'), linesB[2].indexOf('Wk:'), 'Line 3 Wk label column must be invariant');
console.log('✔ column alignment invariance across payloads verified');

// 9. Test elapsed duration formatting
assert.strictEqual(formatElapsedDuration(0), '0s');
assert.strictEqual(formatElapsedDuration(18), '18s');
assert.strictEqual(formatElapsedDuration(59), '59s');
assert.strictEqual(formatElapsedDuration(60), '1m');
assert.strictEqual(formatElapsedDuration(180), '3m');
assert.strictEqual(formatElapsedDuration(5040), '1h 24m');
assert.strictEqual(formatElapsedDuration(86400), '1d 0h');
assert.strictEqual(formatElapsedDuration(90000), '1d 1h');
console.log('✔ formatElapsedDuration passed');

// 10. Test resolveSessionTiming transitions and boundaries
const baseTime = 1700000000000;
const testState = { sessions: {} };

// Step A: First prompt in session (idle at t=0)
const timingA = resolveSessionTiming(
  { session_id: 'test-sess', agent_state: 'idle' },
  { now: baseTime, sessionState: testState, persist: false }
);
assert.strictEqual(timingA.sessionElapsedSec, 0);
assert.strictEqual(timingA.turnElapsedSec, 0);
assert.strictEqual(timingA.idleElapsedSec, 0);
assert.strictEqual(timingA.isActive, false);

// Step B: Agent transitions to executing 20s later
const timingB = resolveSessionTiming(
  { session_id: 'test-sess', agent_state: 'executing' },
  { now: baseTime + 20000, sessionState: testState, persist: false }
);
assert.strictEqual(timingB.sessionElapsedSec, 20);
assert.strictEqual(timingB.turnElapsedSec, 0);
assert.strictEqual(timingB.isActive, true);

// Step C: Agent still executing 18s into the turn (t=38s)
const timingC = resolveSessionTiming(
  { session_id: 'test-sess', agent_state: 'executing' },
  { now: baseTime + 38000, sessionState: testState, persist: false }
);
assert.strictEqual(timingC.sessionElapsedSec, 38);
assert.strictEqual(timingC.turnElapsedSec, 18);
assert.strictEqual(timingC.isActive, true);

// Step D: Agent finishes and goes idle at t=50s
const timingD = resolveSessionTiming(
  { session_id: 'test-sess', agent_state: 'idle' },
  { now: baseTime + 50000, sessionState: testState, persist: false }
);
assert.strictEqual(timingD.sessionElapsedSec, 50);
assert.strictEqual(timingD.turnElapsedSec, 0);
assert.strictEqual(timingD.idleElapsedSec, 0);
assert.strictEqual(timingD.isActive, false);

// Step E: Agent idle 3 minutes later (t=230s, 180s of inactivity)
const timingE = resolveSessionTiming(
  { session_id: 'test-sess', agent_state: 'idle' },
  { now: baseTime + 230000, sessionState: testState, persist: false }
);
assert.strictEqual(timingE.sessionElapsedSec, 230);
assert.strictEqual(timingE.idleElapsedSec, 180);
assert.strictEqual(timingE.isActive, false);

// Step F: New session_id resets timing
const timingF = resolveSessionTiming(
  { session_id: 'new-sess', agent_state: 'idle' },
  { now: baseTime + 300000, sessionState: testState, persist: false }
);
assert.strictEqual(timingF.sessionElapsedSec, 0);
console.log('✔ resolveSessionTiming transitions and boundaries passed');

// 11. Test Line 1 session and activity rendering
const sessionMemory = {
  sessions: {
    'render-sess': {
      sessionStartTime: baseTime,
      lastActiveTime: baseTime + 5040000 - 180000, // 3 minutes ago
      lastState: 'idle',
      turnStartTime: null,
      totalActiveMs: 600000,
      lastTick: baseTime + 5040000,
      lastTokens: 5000
    }
  }
};

// 11a: IDLE with 3m inactivity renders session time and idle indicator
const idleRender = stripAnsi(render(
  { session_id: 'render-sess', agent_state: 'idle', terminal_width: 120 },
  { now: baseTime + 5040000, sessionState: sessionMemory, persist: false }
));
assert(idleRender.includes('⚡ IDLE   ⏱️ 1h 24m (💤 hace 3m)'), 'Line 1 IDLE must show session duration and idle elapsed');

// 11b: EXECUTING with turn in progress renders turn duration
sessionMemory.sessions['render-sess'].lastState = 'executing';
sessionMemory.sessions['render-sess'].turnStartTime = baseTime + 5040000 - 18000; // 18s ago
const execRender = stripAnsi(render(
  { session_id: 'render-sess', agent_state: 'executing', terminal_width: 120 },
  { now: baseTime + 5040000, sessionState: sessionMemory, persist: false }
));
assert(execRender.includes('⚙ EXECUTING (18s)   ⏱️ 1h 24m'), 'Line 1 EXECUTING must show turn duration and session duration');

// 11c: Narrow terminal omits idle suffix to prevent overflow
const narrowRender = stripAnsi(render(
  { session_id: 'render-sess', agent_state: 'idle', terminal_width: 80 },
  { now: baseTime + 5040000, sessionState: sessionMemory, persist: false }
));
assert(narrowRender.includes('⏱️ 1h 24m'), 'Narrow mode must retain session duration');
assert(!narrowRender.includes('💤 hace'), 'Narrow mode must omit idle detail to avoid line wrap');
console.log('✔ Line 1 session and activity rendering passed');

// 12. Test 3-line grid alignment and In/Out centered divider
const gridOutput = stripAnsi(render(samplePayload));
const gLines = gridOutput.split('\n');

// All 3 lines share the exact same first column divider
assert.strictEqual(gLines[0].indexOf('│'), gLines[1].indexOf('│'), 'Line 1 and Line 2 first pipe must align');
assert.strictEqual(gLines[1].indexOf('│'), gLines[2].indexOf('│'), 'Line 2 and Line 3 first pipe must align');

// All 3 lines share the exact same second column divider
assert.strictEqual(gLines[0].lastIndexOf('│'), gLines[2].lastIndexOf('│'), 'Line 1 and Line 3 second pipe must align');
assert.strictEqual(gLines[1].lastIndexOf('│'), gLines[2].lastIndexOf('│'), 'Line 2 and Line 3 outer pipe must align');

// Line 2 In/Out pipe is centered at the midpoint between the two outer pipes
const firstPipe = gLines[1].indexOf('│');
const midPipe = gLines[1].indexOf('│', firstPipe + 1);
const lastPipe = gLines[1].lastIndexOf('│');
assert(midPipe > firstPipe && midPipe < lastPipe, 'In/Out pipe must be between outer pipes');
const leftDist = midPipe - firstPipe;
const rightDist = lastPipe - midPipe;
assert(Math.abs(leftDist - rightDist) <= 1, 'In/Out pipe must be centered at the midpoint of Column 2');
console.log('✔ 3-line grid alignment and In/Out centered divider passed');

// 13. Test weekly quota custom threshold integration in render()
const renderWeek80 = render({ quota: { 'gemini-weekly': { remaining_fraction: 0.20, reset_in_seconds: 1000 } } });
const renderWeek85 = render({ quota: { 'gemini-weekly': { remaining_fraction: 0.15, reset_in_seconds: 1000 } } });
const renderWeek95 = render({ quota: { 'gemini-weekly': { remaining_fraction: 0.05, reset_in_seconds: 1000 } } });

const weekLine80 = renderWeek80.split('\n')[2];
const weekLine85 = renderWeek85.split('\n')[2];
const weekLine95 = renderWeek95.split('\n')[2];

const barPart80 = weekLine80.substring(weekLine80.indexOf('Wk:'));
const barPart85 = weekLine85.substring(weekLine85.indexOf('Wk:'));
const barPart95 = weekLine95.substring(weekLine95.indexOf('Wk:'));

assert(barPart80.includes('\x1b[32m'), 'Weekly quota 80% used must be GREEN');
assert(barPart85.includes('\x1b[33m'), 'Weekly quota 85% used must be YELLOW');
assert(barPart95.includes('\x1b[31m'), 'Weekly quota 95% used must be RED');
console.log('✔ weekly quota custom threshold integration in render() passed');

// 14. Test resolveSessionKey avoids [object Object] and extracts safe identifiers
assert.strictEqual(resolveSessionKey({ session_id: 'sess-abc' }), 'sess-abc');
assert.strictEqual(resolveSessionKey({ conversation_id: 'conv-xyz' }), 'conv-xyz');
assert.strictEqual(resolveSessionKey({ workspace: 'C:\\projects\\app' }), 'C:\\projects\\app');
assert.strictEqual(resolveSessionKey({ workspace: { path: 'C:\\projects\\obj-path' } }), 'C:\\projects\\obj-path');
assert.strictEqual(resolveSessionKey({ workspace: { id: 'ws-obj-id' } }), 'ws-obj-id');
assert.strictEqual(resolveSessionKey({ workspace: { name: 'ws-obj-name' } }), 'ws-obj-name');
assert.strictEqual(resolveSessionKey({}), 'default');
assert.strictEqual(resolveSessionKey({ session_id: 12345 }), '12345');
assert.notStrictEqual(resolveSessionKey({ workspace: { path: '/safe' } }), '[object Object]');
console.log('✔ resolveSessionKey handles objects and strings safely without [object Object] passed');

// 15. Test "working" state transitions, active tracking and transition to idle
const workState = { sessions: {} };
const t0 = 1700000000000;

// Step A: Agent enters "working" state at t0
const workT1 = resolveSessionTiming(
  { session_id: 'work-sess', agent_state: 'working' },
  { now: t0, sessionState: workState, persist: false }
);
assert.strictEqual(workT1.isActive, true, 'working must be recognized as an active state');
assert.strictEqual(workT1.turnElapsedSec, 0);

// Step B: Agent has been "working" for 45s
const workT2 = resolveSessionTiming(
  { session_id: 'work-sess', agent_state: 'working' },
  { now: t0 + 45000, sessionState: workState, persist: false }
);
assert.strictEqual(workT2.isActive, true);
assert.strictEqual(workT2.turnElapsedSec, 45, 'turn duration must advance during working state');
assert.strictEqual(workT2.activeWorkElapsedSec, 45);

// Step C: Agent finishes and goes to "idle" at t0 + 50s
const workT3 = resolveSessionTiming(
  { session_id: 'work-sess', agent_state: 'idle' },
  { now: t0 + 50000, sessionState: workState, persist: false }
);
assert.strictEqual(workT3.isActive, false);
assert.strictEqual(workT3.idleElapsedSec, 0, 'idleElapsedSec must be 0 immediately after turn finishes');
assert.strictEqual(workT3.hasActiveTurns, true);

// Right after turn finishes, idle is < 60s, so it must NOT render "(💤 hace ...)"
const postWorkRender = stripAnsi(render(
  { session_id: 'work-sess', agent_state: 'idle', terminal_width: 120 },
  { now: t0 + 50000, sessionState: workState, persist: false }
));
assert(postWorkRender.includes('⚡ IDLE   ⏱️ 50s'));
assert(!postWorkRender.includes('💤 hace'), 'Must not display idle sleep tag immediately after working');

// 90s after finishing work (t0 + 140s total, 90s idle), idle tag appears with legitimate inactivity
const laterRender = stripAnsi(render(
  { session_id: 'work-sess', agent_state: 'idle', terminal_width: 120 },
  { now: t0 + 140000, sessionState: workState, persist: false }
));
assert(laterRender.includes('⚡ IDLE   ⏱️ 2m (💤 hace 1m)'), 'Must display idle tag only after elapsed idle time');
console.log('✔ "working" state active tracking and clean transition to idle passed');

// 16. Test clean idle rendering without prior activity (no redundant "⏱️ 2m (💤 hace 2m)")
const freshIdleState = { sessions: {} };
const freshRender1 = stripAnsi(render(
  { session_id: 'fresh-idle', agent_state: 'idle', terminal_width: 120 },
  { now: t0, sessionState: freshIdleState, persist: false }
));
assert(freshRender1.includes('⚡ IDLE   ⏱️ 0s'));
assert(!freshRender1.includes('💤 hace'));

// 2 minutes later with zero active turns: must only render session duration, never redundant "(💤 hace 2m)"
const freshRender2 = stripAnsi(render(
  { session_id: 'fresh-idle', agent_state: 'idle', terminal_width: 120 },
  { now: t0 + 120000, sessionState: freshIdleState, persist: false }
));
assert(freshRender2.includes('⚡ IDLE   ⏱️ 2m'));
assert(!freshRender2.includes('💤 hace'), 'Clean idle sessions must not render redundant (💤 hace 2m)');
console.log('✔ clean idle rendering without prior activity passed');

// 17. Test token compaction drop does not reset session when session_id is explicit
const compactState = {
  sessions: {
    'compact-sess': {
      sessionStartTime: t0,
      lastActiveTime: t0 + 100000,
      lastState: 'idle',
      turnStartTime: null,
      totalActiveMs: 50000,
      hasActiveTurns: true,
      lastTick: t0 + 100000,
      lastTokens: 45000 // Was 45k tokens
    }
  }
};

// Compaction drops tokens to 3500: sessionStartTime must be preserved
const compactTiming = resolveSessionTiming(
  { session_id: 'compact-sess', agent_state: 'idle', context_window: { total_input_tokens: 3500 } },
  { now: t0 + 120000, sessionState: compactState, persist: false }
);
assert.strictEqual(compactTiming.sessionElapsedSec, 120, 'Compaction must not reset sessionStartTime when session_id is present');
console.log('✔ compaction token drops preserve session duration passed');

// 18. Test 5h/weekly quota reset timer resilience against transient missing fields or omitted quota
const quotaState = { sessions: {}, quotas: {} };
const qT0 = 1700000000000;

const qRender1 = stripAnsi(render(
  {
    session_id: 'q-sess',
    user: { email: 'quota-test@example.com' },
    agent_state: 'idle',
    terminal_width: 120,
    quota: {
      'gemini-5h': { remaining_fraction: 0.70, reset_in_seconds: 5400 },
      'gemini-weekly': { remaining_fraction: 0.50, reset_in_seconds: 172800 }
    }
  },
  { now: qT0, sessionState: quotaState, persist: false }
));
assert(qRender1.includes('5h:  30%'), 'Initial 5h usage should be 30%');
assert(qRender1.includes('↻  1h 30m'), 'Initial 5h reset should be 1h 30m');

// Tick 2: CLI transiently omits quota object -> must keep cached 5h usage & decremented countdown
const qRender2 = stripAnsi(render(
  {
    session_id: 'q-sess',
    user: { email: 'quota-test@example.com' },
    agent_state: 'working',
    terminal_width: 120
  },
  { now: qT0 + 120000, sessionState: quotaState, persist: false }
));
assert(qRender2.includes('5h:  30%'), 'Transient missing quota must preserve 5h percentage');
assert(qRender2.includes('↻  1h 28m'), 'Transient missing quota must continue 5h reset countdown');
assert(qRender2.includes('Wk:  50%'), 'Transient missing quota must preserve weekly percentage');

// Tick 3: remaining_fraction is null/omitted while reset_in_seconds is provided -> reset countdown still renders
const qRender3 = stripAnsi(render(
  {
    session_id: 'q-sess',
    user: { email: 'quota-test@example.com' },
    agent_state: 'idle',
    terminal_width: 120,
    quota: {
      'gemini-5h': { remaining_fraction: null, reset_in_seconds: 5220 }
    }
  },
  { now: qT0 + 180000, sessionState: quotaState, persist: false }
));
assert(qRender3.includes('↻  1h 27m'), 'Missing remaining_fraction must not hide reset_in_seconds');

// Tick 4: 5h still has usage (35%) but reset_in_seconds transiently arrives as 0 -> keep cached countdown
const qRender4 = stripAnsi(render(
  {
    session_id: 'q-sess',
    user: { email: 'quota-test@example.com' },
    agent_state: 'idle',
    terminal_width: 120,
    quota: {
      'gemini-5h': { remaining_fraction: 0.65, reset_in_seconds: 0 }
    }
  },
  { now: qT0 + 240000, sessionState: quotaState, persist: false }
));
assert(qRender4.includes('5h:  35%'), 'Updated usage must render');
assert(qRender4.includes('↻  1h 26m'), 'Transient 0 reset_in_seconds with active usage must fall back to cached countdown');

// Tick 5: Window genuinely resets (remaining_fraction = 1, reset_in_seconds = 0) -> clears reset timer
const qRender5 = stripAnsi(render(
  {
    session_id: 'q-sess',
    user: { email: 'quota-test@example.com' },
    agent_state: 'idle',
    terminal_width: 120,
    quota: {
      'gemini-5h': { remaining_fraction: 1, reset_in_seconds: 0 }
    }
  },
  { now: qT0 + 300000, sessionState: quotaState, persist: false }
));
assert(qRender5.includes('5h:   0%'), 'Genuine reset must show 0% used');
assert(!qRender5.includes('1h 25m'), 'Genuine reset must clear previous 5h countdown');

// Tick 6: Alternate bucket key + reset_at ISO timestamp
const qRender6 = stripAnsi(render(
  {
    session_id: 'q-sess-alt',
    user: { email: 'alt-quota@example.com' },
    agent_state: 'idle',
    terminal_width: 120,
    quota: {
      'claude-5h': { remaining_fraction: 0.8, reset_at: new Date(qT0 + 3600 * 1000).toISOString() }
    }
  },
  { now: qT0, sessionState: quotaState, persist: false }
));
assert(qRender6.includes('5h:  20%') && qRender6.includes('↻   1h 0m'), 'Alternate 5h key and reset_at ISO timestamp must render');
console.log('✔ 5h and weekly quota reset timer resilience passed');

// 19. Test active subagents, extended active states, and token progress suppress sleep counter
const activeEdgeState = { sessions: {} };
// First become active, then go idle for 90s so sleep counter starts
resolveSessionTiming({ session_id: 'edge-sess', agent_state: 'working' }, { now: qT0, sessionState: activeEdgeState, persist: false });
resolveSessionTiming({ session_id: 'edge-sess', agent_state: 'idle' }, { now: qT0 + 10000, sessionState: activeEdgeState, persist: false });
const edgeIdle = stripAnsi(render(
  { session_id: 'edge-sess', agent_state: 'idle', terminal_width: 120 },
  { now: qT0 + 100000, sessionState: activeEdgeState, persist: false }
));
assert(edgeIdle.includes('💤 hace 1m'), 'Precondition: idle after turn must show sleep counter');

// 19a: Subagents active while main agent_state is idle must hide sleep counter
const edgeSubagents = stripAnsi(render(
  { session_id: 'edge-sess', agent_state: 'idle', subagents: { a1: {} }, terminal_width: 120 },
  { now: qT0 + 110000, sessionState: activeEdgeState, persist: false }
));
assert(!edgeSubagents.includes('💤 hace'), 'Active subagents must suppress sleep counter');

// 19b: Extended active state variants (e.g. generating, working...) must be treated as active
const edgeVariant = stripAnsi(render(
  { session_id: 'edge-sess', agent_state: 'generating', terminal_width: 120 },
  { now: qT0 + 120000, sessionState: activeEdgeState, persist: false }
));
assert(!edgeVariant.includes('💤 hace'), 'Extended active state "generating" must suppress sleep counter');

const edgeWorkingVariant = stripAnsi(render(
  { session_id: 'edge-sess', agent_state: 'working...', terminal_width: 120 },
  { now: qT0 + 125000, sessionState: activeEdgeState, persist: false }
));
assert(!edgeWorkingVariant.includes('💤 hace'), 'Variant "working..." must suppress sleep counter');

// 19c: Token growth during idle resets inactivity timer
const tokState = { sessions: {} };
resolveSessionTiming(
  { session_id: 'tok-sess', agent_state: 'working', context_window: { total_input_tokens: 1000, total_output_tokens: 100 } },
  { now: qT0, sessionState: tokState, persist: false }
);
resolveSessionTiming(
  { session_id: 'tok-sess', agent_state: 'idle', context_window: { total_input_tokens: 1000, total_output_tokens: 100 } },
  { now: qT0 + 10000, sessionState: tokState, persist: false }
);
const tokGrowth = resolveSessionTiming(
  { session_id: 'tok-sess', agent_state: 'idle', context_window: { total_input_tokens: 2500, total_output_tokens: 250 } },
  { now: qT0 + 100000, sessionState: tokState, persist: false }
);
assert.strictEqual(tokGrowth.idleElapsedSec, 0, 'Token progress must reset idleElapsedSec');
console.log('✔ active subagents, state variants, and token progress sleep suppression passed');

// 20. Test concurrent session persistence merge preserves sibling sessions
const mergeFile = path.join(os.tmpdir(), `antigravity-hud-merge-${process.pid}-${Date.now()}.json`);
try {
  render({ session_id: 'sess-1', agent_state: 'working' }, { now: qT0, stateFile: mergeFile });
  render({ session_id: 'sess-2', agent_state: 'idle' }, { now: qT0 + 1000, stateFile: mergeFile });
  const persisted = JSON.parse(fs.readFileSync(mergeFile, 'utf8'));
  assert(persisted.sessions['sess-1'], 'Session 1 must remain persisted');
  assert(persisted.sessions['sess-2'], 'Session 2 must be persisted');
  assert.strictEqual(persisted.sessions['sess-1'].lastState, 'working');
} finally {
  if (fs.existsSync(mergeFile)) fs.unlinkSync(mergeFile);
}
console.log('✔ multi-session persistence merge passed');

// 21. Test real Antigravity CLI StatusLineData subagents array, agent, task_count, and agent_state values
assert.strictEqual(countActiveSubagents({ subagents: [] }), 0);
assert.strictEqual(
  countActiveSubagents({
    subagents: [
      { name: 'Explorer', role: 'research', model: 'Gemini 4', status: 'running' },
      { name: 'Reviewer', status: 'completed' }
    ]
  }),
  1,
  'Only running/active subagents in array must be counted as active'
);
assert.strictEqual(
  countActiveSubagents({
    subagents: [
      { name: 'Done 1', status: 'completed' },
      { name: 'Done 2', status: 'failed' }
    ]
  }),
  0,
  'Completed/failed subagents must not be counted as active'
);

// Completed subagents must NOT suppress idle sleep timer
const completedSubState = { sessions: {} };
resolveSessionTiming({ session_id: 'done-sub-sess', agent_state: 'working' }, { now: qT0, sessionState: completedSubState, persist: false });
resolveSessionTiming({ session_id: 'done-sub-sess', agent_state: 'idle' }, { now: qT0 + 10000, sessionState: completedSubState, persist: false });
const doneSubRender = stripAnsi(render(
  {
    session_id: 'done-sub-sess',
    agent_state: 'idle',
    subagents: [{ name: 'Worker', status: 'completed' }],
    terminal_width: 120
  },
  { now: qT0 + 100000, sessionState: completedSubState, persist: false }
));
assert(doneSubRender.includes('0 subagents (1 done)'), 'Completed subagents must render 0 active with done count');
assert(doneSubRender.includes('💤 hace 1m'), 'Completed subagents must NOT suppress idle sleep counter');

// Mixed running + completed subagents + task_count + agent.name
const mixedAgentsPayload = {
  terminal_width: 120,
  agent: { name: 'architect' },
  agent_state: 'tool_use',
  task_count: 2,
  subagents: [
    { name: 'Sub 1', status: 'running' },
    { name: 'Sub 2', status: 'completed' }
  ]
};
const mixedAgentsOut = render(mixedAgentsPayload);
const mixedAgentsPlain = stripAnsi(mixedAgentsOut);
assert(mixedAgentsOut.includes('\x1b[34m🔧 TOOL\x1b[0m'), 'tool_use must render with TOOL icon');
assert(mixedAgentsPlain.includes('1 subagent (1 done)'), 'Must show active and completed subagents');
assert(mixedAgentsPlain.includes('2 tasks'), 'Must show background task_count');

// Long agent name + subagents + task_count must preserve Line 2 column alignment
const longAgentOut = stripAnsi(render({
  terminal_width: 120,
  agent: { name: 'very-long-custom-agent-identifier-name' },
  task_count: 3,
  subagents: [
    { name: 'A', status: 'running' },
    { name: 'B', status: 'running' },
    { name: 'C', status: 'completed' }
  ]
}));
const baseLine2Pipe = stripAnsi(render(samplePayload)).split('\n')[1].indexOf('│');
assert.strictEqual(
  longAgentOut.split('\n')[1].indexOf('│'),
  baseLine2Pipe,
  'Line 2 pipe must stay aligned even with long agent name, subagents, and task_count'
);

// Agent name renders when space permits
const agentNameOut = stripAnsi(render({ terminal_width: 120, agent: { name: 'reviewer' } }));
assert(agentNameOut.includes('@reviewer'), 'Line 2 must surface active agent.name when present');

// Extended real agy.exe agent_state values: reviewing, initializing
for (const { state, expected } of [
  { state: 'tool_use', expected: '🔧 TOOL' },
  { state: 'reviewing', expected: '👀 REVIEW' },
  { state: 'initializing', expected: '⏳ INIT' }
]) {
  const rendered = stripAnsi(render({ agent_state: state }));
  assert(rendered.includes(expected), `Expected state "${state}" to render with "${expected}"`);
  const t = resolveSessionTiming(
    { session_id: `state-${state}`, agent_state: state },
    { now: qT0, sessionState: { sessions: {} }, persist: false }
  );
  assert.strictEqual(t.isActive, true, `${state} must be treated as active`);
}
console.log('✔ real Antigravity agent/subagent/task telemetry passed');

console.log('\nAll tests passed successfully! 🚀');
