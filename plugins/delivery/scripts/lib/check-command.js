// scripts/lib/check-command.js — what can be told about a reality-check command before and after it runs
// (8l1.4.1.2), without running it here.
//
// Why: a check command was saved without ever running, so its first run was the real check on the
// deployed build, and a defect in the command itself became an andon on a product that was fine
// (ev-delivery-plugin-planning-8l1.4.1-1..3: DELIVERY_TEST_FILES named paths that exist only under the
// plugin root, the sealed runner found no test, and each run exited 1 in under a second). These checks
// are pure: refine (the Delivery Manager's, whose lane runs no product code) uses the path check and the
// pipe warning; verify-run.js (the Reality Checker's, which runs the command) uses the path check before
// the run and the zero-test check after it, and records neither outcome as a fail.
//   - a DELIVERY_TEST_FILES path that is not a file under the plugin root (a relative path counts only
//     after a cd that names where it runs: the check runs the command in another directory);
//   - a test run that reports zero tests;
//   - a command that ends in a pipe passes or fails on the last command's exit alone (a warning);
//   - a dry run does not do what the criterion says, so its exit 0 proves nothing (dryRun).
const fs = require('fs');
const path = require('path');

const ROOT_ENV = 'DELIVERY_PLUGIN_ROOT';
const WORD = String.raw`"([^"]*)"|'([^']*)'|([^\s;&|()<>]+)`;
const unq = (m, at) => (m[at] !== undefined ? m[at] : m[at + 1] !== undefined ? m[at + 1] : m[at + 2]);

// ${DELIVERY_PLUGIN_ROOT} and $DELIVERY_PLUGIN_ROOT filled in; null when another variable is left
function expand(text, pluginRoot) {
  const out = String(text).replace(/\$\{DELIVERY_PLUGIN_ROOT\}|\$DELIVERY_PLUGIN_ROOT\b/g, pluginRoot);
  return /\$/.test(out) ? null : out;
}

// a path's real location, or its resolved one when it does not exist
function real(p) { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } }

// Each DELIVERY_TEST_FILES path the command names that is not a file under the plugin root, as a line
function testFileProblems(command, pluginRoot) {
  const text = String(command);
  const root = real(pluginRoot);
  const out = [];
  const assign = new RegExp(String.raw`\bDELIVERY_TEST_FILES=(?:${WORD})`, 'g');
  let m;
  while ((m = assign.exec(text))) {
    const before = text.slice(0, m.index);
    const cds = [...before.matchAll(new RegExp(String.raw`(?:^|[\s;&|(])cd\s+(?:${WORD})`, 'g'))];
    const cd = cds.length ? unq(cds[cds.length - 1], 1) : null;
    for (const p of String(unq(m, 1)).split(':').filter(Boolean)) {
      const e = expand(p, pluginRoot);
      if (e === null) { out.push(`${p} names a variable other than \${${ROOT_ENV}}, so where it points cannot be checked`); continue; }
      let abs = null;
      if (path.isAbsolute(e)) abs = e;
      else if (cd !== null) { const d = expand(cd, pluginRoot); abs = d === null ? null : path.resolve(d, e); }
      if (abs === null) { out.push(`${p} is relative and no cd before it names where it runs (the check runs the command elsewhere): name it \${${ROOT_ENV}}/${e}`); continue; }
      const r = real(abs);
      if (r !== root && !r.startsWith(root + path.sep)) { out.push(`${p} is not under the plugin root (${pluginRoot})`); continue; }
      let isFile = false;
      try { isFile = fs.statSync(r).isFile(); } catch (err) { isFile = false; }
      if (!isFile) out.push(`${p} is not a file under the plugin root (${pluginRoot})`);
    }
  }
  return out;
}

// whether the command's last top-level step is the end of a pipeline (a | outside quotes, not ||, with
// no ; && || after it)
function endsInPipe(command) {
  const t = String(command);
  let q = null;
  let lastPipe = -1;
  let lastSep = -1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '|' && t[i + 1] === '|') { lastSep = i; i++; continue; }
    if (c === '&' && t[i + 1] === '&') { lastSep = i; i++; continue; }
    if (c === ';' || c === '\n') { lastSep = i; continue; }
    if (c === '|') lastPipe = i;
  }
  return lastPipe > lastSep;
}

// whether the command runs tests: the plugin's sealed runner, or node's own test runner (rv-217 F2: only
// then can an empty run mean the command is wrong; any other command may print what it likes)
const RUNS_TESTS = /\brun-tests\.js\b|\bnode\b[^;&|\n]*\s--test\b/;
const runsTests = (command) => RUNS_TESTS.test(String(command));

// whether such a run found no test: the TAP summary says # tests 0, or node says it found no test file
// (rv-217 F1: "Could not find" a test file, or no test files)
const NONE_FOUND = /^#\s*tests\s+0\s*$|Could not find\b|\bno test files\b/im;
const zeroTests = (command, text) => runsTests(command) && NONE_FOUND.test(String(text));

// The plugin scripts whose exit a top-level && hands to what follows (a3-reality-checker-28, -29): a step
// passes only on exit 0 with its match found, so `node team-status.js ... && grep ...` fails on any
// non-zero exit of the script (team-status.js exits 1 on roster drift) before the match is looked for, and
// the criterion is never observed. A plugin script is node running a .js file, or delivery.js. The exit a
// segment hands on is its last command's: through a pipeline's last stage, a ( ) subshell or { } group's
// last command, and an assignment's command substitution (`R=$(node x.js) && ...` exits as node did).
// A command inside quotes for another shell (bash -c "...") is not read. -> [script name]
const PLUGIN_SCRIPT = /^(?:\w+=\S*\s+)*node\s+(?:-\S+\s+)*["']?(?:[^\s"']*\/)?([\w.-]+\.js)\b|^(?:\w+=\S*\s+)*(?:\S*\/)?(delivery\.js)\b/;
// split text at its top-level separators: [{ text, sep }]; quotes and ( ) $( ) { } nesting are kept whole
function split(t, seps) {
  const out = [];
  let q = null; let depth = 0; let start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '(' || (c === '{' && /(^|[\s;&|()])$/.test(t.slice(0, i)) && /\s/.test(t[i + 1] || ''))) { depth++; continue; }
    if (c === ')' || (c === '}' && depth)) { depth = Math.max(0, depth - 1); continue; }
    if (depth) continue;
    const two = t.slice(i, i + 2);
    if (seps.includes(two)) { out.push({ text: t.slice(start, i), sep: two }); i++; start = i + 1; continue; }
    if (seps.includes(c) && !(c === '|' && (t[i + 1] === '|' || t[i - 1] === '|')) && !(c === '&' && (t[i + 1] === '&' || t[i - 1] === '&'))) { out.push({ text: t.slice(start, i), sep: c }); start = i + 1; }
  }
  out.push({ text: t.slice(start), sep: null });
  return out;
}
// the contents of the last $( ) in text, quotes around it allowed: null when there is none
function lastSubstitution(t) {
  let found = null;
  for (let i = t.indexOf('$('); i >= 0; i = t.indexOf('$(', i + 1)) {
    let depth = 0; let q = null; let j = i + 1;
    for (; j < t.length; j++) {
      const c = t[j];
      if (q) { if (c === '\\' && q === '"') j++; else if (c === q) q = null; continue; }
      if (c === "'") { q = c; continue; }
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
    }
    if (j < t.length) { found = t.slice(i + 2, j); i = j; }
  }
  return found;
}
// the command whose exit a piece of shell text ends with, unwrapped; '' when it has none
function exitCommand(text, depth = 0) {
  const segs = split(String(text), ['&&', '||', ';', '\n']).filter((x) => x.text.trim());
  if (!segs.length || depth > 8) return '';
  const stages = split(segs[segs.length - 1].text, ['|']);
  let c = stages[stages.length - 1].text.trim();
  if (/^\(/.test(c) && /\)$/.test(c)) return exitCommand(c.slice(1, -1), depth + 1);
  if (/^\{\s/.test(c) && /\}$/.test(c)) return exitCommand(c.slice(1, -1), depth + 1);
  // only assignments: the exit is the last command substitution's
  const bare = c.replace(/\$\((?:[^()]|\([^()]*\))*\)/g, 'X').replace(/"[^"]*"|'[^']*'/g, 'X');
  if (/^(?:\w+=\S*\s*)+$/.test(bare)) { const sub = lastSubstitution(c); return sub === null ? '' : exitCommand(sub, depth + 1); }
  return c;
}
function exitChained(command) {
  const out = [];
  for (const sg of split(String(command), ['&&', '||', ';', '\n'])) {
    if (sg.sep !== '&&') continue;
    const m = PLUGIN_SCRIPT.exec(exitCommand(sg.text));
    if (m) out.push(m[1] || m[2]);
  }
  return [...new Set(out)];
}
const SAFE_FORM = 'R=$(<the script> 2>&1); RC=$?; echo "$R"';
const chainWarning = (names) => `${names.join(', ')} exit${names.length === 1 ? 's' : ''} into &&, so a non-zero exit there skips what follows and fails the step before its match is looked for; capture it and decide on the match: ${SAFE_FORM}`;

const PIPE_WARNING = 'the command ends in a pipe, so its exit is the last command\'s alone and a pass rests on the match';

// ---- a dry run is not a pass ----
// The flags that say so on any program, and those that say so on one: -n is a dry run for make and rsync, and
// something else for most programs, so it counts only where it is known. A program that only prints or searches text
// may name a flag without using it.
const DRY_FLAG = /^--(?:dry[-_]?run|just-print|no-act|what-?if)(?:=(.*))?$/i;
const OFF = /^(?:false|0|no|none|off)$/i;
const TEXT_ONLY = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'test', '[', '[[']);
// A cluster is read up to its first letter that takes a value: the rest of the word is that value (make -Cfrontend).
const cluster = (letter, valued) => (w) => {
  for (const c of (/^-([A-Za-z0-9]+)/.exec(w) || ['', ''])[1]) { if (c === letter) return true; if (valued.includes(c)) return false; }
  return false;
};
const MAKE_N = cluster('n', 'CfIjlOoWE');
const DRY_N = { make: MAKE_N, gmake: MAKE_N, rsync: cluster('n', 'efBTM') };
const SHELL_N = cluster('n', 'cOo');
// Flags whose next word is text of theirs, whatever it looks like (npm test -- --grep --dry-run). The one-letter ones
// mean other things to other programs, so they count for a test runner, after npm's --, and git's -m.
const TEXT_VALUE = new Set(['--grep', '--testNamePattern', '--test-name-pattern', '--filter', '--match', '--message', '--title', '--body']);
const TEXT_LETTER = new Set(['-g', '-t', '-k', '-m']);
const RUNNERS = new Set(['npx', 'mocha', 'jest', 'vitest', 'playwright', 'pytest', 'python', 'python3']);
const isText = (name, words, i) => TEXT_VALUE.has(words[i - 1])
  || (TEXT_LETTER.has(words[i - 1]) && (RUNNERS.has(name) || words.slice(1, i - 1).includes('--') || (name === 'git' && words[i - 1] === '-m')));
const DRY_GIT_N = new Set(['clean', 'push', 'add', 'rm', 'mv', 'prune']);
const DRY_ENV = /(?:^|[\s;&|(])(DRY_?RUN=["']?(?:1|true|yes|on)\b)/i;
// what in these words makes the call a dry run: { flag, rest: the words without it } | null
function dryCall(words) {
  const name = path.basename(String(words[0] || ''));
  if (TEXT_ONLY.has(name)) return null;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w === '--' && name !== 'npm' && name !== 'pnpm' && name !== 'yarn') break;
    if (isText(name, words, i)) continue;
    const m = DRY_FLAG.exec(w);
    const on = m ? !OFF.test(m[1] !== undefined ? m[1] : words[i + 1] || '')
      : (DRY_N[name] && DRY_N[name](w)) || (name === 'git' && w === '-n' && DRY_GIT_N.has(words[1])) || (/^apt(?:-get)?$/.test(name) && /^(?:-s|--simulate)$/.test(w));
    if (on) return { flag: w, rest: words.filter((x, k) => k !== i) };
  }
  return null;
}
// `bash -n x.sh` reads the script and runs nothing: "bash -n", or null, also when another call of the command runs
// that script.
function shellReadsOnly(words, calls) {
  const { SHELLS } = require('../../hooks/scripts/lane.js');
  const isShell = (w) => SHELLS.has(path.basename(String(w[0])));
  const script = (w) => String((isShell(w) ? w.slice(1).find((x) => !x.startsWith('-')) : w[0]) || '').replace(/^(?:\.\/)+/, '');
  const only = (w) => { const k = w.findIndex((x, i) => i && !x.startsWith('-')); return isShell(w) && w.slice(1, k < 0 ? w.length : k).some(SHELL_N); };
  if (!only(words) || calls.some((w) => !only(w) && script(w) === script(words))) return null;
  return `${path.basename(words[0])} -n`;
}
// What makes this step a dry run (the flag, or "declared a dry run"), or null. Not one: a step whose criterion is
// itself about a dry run (its text says so), a command that also runs the same call without the flag, and a step whose
// dry run the Delivery Manager declared to be the check itself, with the reason (overrideOf).
function dryRun(step, criterionText = '') {
  if (/\bdry[-_ ]?run\b|--just-print\b|--what-?if\b/i.test(String(criterionText))) return null;
  if (step && step.dry_run === true) return 'declared a dry run';
  if (overrideOf(step)) return null;
  const command = String((step && step.command) || '');
  if (!command.trim()) return null;
  const env = DRY_ENV.exec(command);
  if (env) return env[1];
  const calls = require('../../hooks/scripts/gate-commands.js').simpleCalls(command);
  for (const words of calls) {
    const read = shellReadsOnly(words, calls);
    if (read) return read;
    const d = dryCall(words);
    if (d && !calls.some((w) => w.join('\0') === d.rest.join('\0'))) return d.flag;
  }
  return null;
}

// The Delivery Manager's word that a step's dry run is itself the check (refine --no-dry-run '<why>'; a syntax check):
// { flag, why, by, at } or null. A dry_run false with no reason, or nobody's name, overrides nothing.
function overrideOf(step) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  if (!step || step.dry_run !== false || !text(step.dry_run_why) || !text(step.dry_run_by)) return null;
  return { flag: dryRun({ command: step.command }) || step.dry_run_flag || 'declared a dry run', why: text(step.dry_run_why), by: step.dry_run_by, at: step.dry_run_at || null };
}
// Declares it on a step, for the command it holds. -> the line that says so; nothing is stored when nothing is overridden.
function declareNoDryRun(step, { why, by, at, text }) {
  const flag = dryRun({ command: step.command, dry_run: step.dry_run === true }, text) || (overrideOf(step) || {}).flag;
  clearDryRun(step);
  if (!flag) return 'it is no dry run, so --no-dry-run has nothing to override';
  Object.assign(step, { dry_run: false, dry_run_flag: flag, dry_run_why: String(why).replace(/\s+/g, ' ').trim(), dry_run_by: by, dry_run_at: at });
  return overrideText(overrideOf(step));
}
function clearDryRun(step) { for (const k of ['dry_run', 'dry_run_flag', 'dry_run_why', 'dry_run_by', 'dry_run_at']) delete step[k]; }
const overrideText = (o) => `a dry run (${o.flag}), counted because ${o.by} declared it the check itself${o.at ? ` at ${o.at}` : ''}: ${o.why}`;

module.exports = { overrideOf, declareNoDryRun, clearDryRun, overrideText, dryRun, testFileProblems, endsInPipe, exitChained, chainWarning, SAFE_FORM, zeroTests, runsTests, PIPE_WARNING, ROOT_ENV };
