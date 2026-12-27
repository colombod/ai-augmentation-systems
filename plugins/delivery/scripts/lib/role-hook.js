// scripts/lib/role-hook.js — the hook a role folder's settings register for the role gate
// (hooks/scripts/role-gate.js): the stub it runs, and the settings entries prepare-role.js writes.
//
// Why in the role folder's settings and not in the plugin's hooks.json: the plugin's hooks run in every session that
// loads the plugin, the customer's own among them, and those are left alone (sprint 0a, hooks-none.test.js). A role
// folder is the plugin's own, its settings are written by prepare-role.js, and removing the folder removes the hook.
//
// Why a stub: a hook command that named one installed version would break at the next install, and a hook that breaks
// must not hold up every command of every role session. The launcher (lib/launcher.js) cannot stand here: it exits 2
// when it cannot find a script, and Claude Code reads exit 2 as "block the call". So <project>/.delivery/bin/role-gate.js
//   - ends at once, with nothing said, for a command that names no merge, no push, no close, no claim and no deploy command
//     of the project's (the common case);
//   - else finds the plugin installed now, as the launcher does, and runs its role-gate.js with a time limit;
//   - ALWAYS exits 0. When the gate crashes, hangs or prints something else, a merge is refused (one line, and the
//     command to run instead) and anything else goes ahead;
//   - hands a question box over too (the Chief of Staff opens one only while the owner is there); when the gate fails, it opens;
//   - says nothing when no plugin is installed, or the one installed has no role gate: removing the plugin, or going
//     back to an older one, is the owner's, and a leftover hook never stands in the way.
const fs = require('fs');
const path = require('path');
const { RESOLVER, checkoutRoot } = require('./launcher.js');

const STUB_REL = path.join('.delivery', 'bin', 'role-gate.js');
const MATCHER = '^(?:Bash|Monitor|PowerShell|AskUserQuestion|mcp__.*[Mm]erge.*)$';
// seconds, Claude Code's own limit on the stub; the stub's limits on the gate are shorter, so it answers first.
// Only a command that names a merge, a push, a close or a claim ever takes more than the stub's own start.
const TIMEOUT = { pre: 60, stop: 15, prompt: 10 };
// characters: past what one shell word may hold on Linux (128 KiB), so no command a shell takes in one piece is cut off
const MAX_TEXT = 131072;
const LIMIT_MS = { merge: 45000, close: 20000, push: 20000, claim: 15000, deploy: 15000, question: 8000, stop: 8000, prompt: 5000 };

// These three are copied into the stub (toString): no name from outside them.
const flat = (text) => String(text).replace(/\\\r?\n/g, '').replace(/['"\\]/g, '');
// whether the gate has to read the command at all: broad, since a miss here is a gate not run
const gated = (t) => /\b(?:gh|curl|wget)\b/.test(t) && /merge|graphql|%[0-9a-f]{2}/i.test(t) ? 'merge'
  : /\bbd\b/.test(t) && /\b(?:close|closed|done|duplicate|supersede|resolve|state-verified)\b/.test(t) ? 'close'
  : /\bgit\b/.test(t) && /\b(?:push|send-pack)\b/.test(t) ? 'push'
  : /\bbd\b/.test(t) && (/--claim\b|\bassign\b/.test(t) || (/\bupdate\b/.test(t) && /--(?:status|assignee)\b|\s-\w{0,8}[as]/.test(t))) ? 'claim' : null;
// The deploy commands team.json names (lib/deploy-command.js): a list, empty when none is, null when the file is there and
// cannot be read. Copied into the stub, as mayDeploy is: they use its fs and path.
const deployList = (project) => {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')).deploy_command;
    if (v === undefined || v === 'merge' || v === 'none') return [];
    return Array.isArray(v) && v.every((e) => e && typeof e.words === 'string') ? v : null;
  } catch (err) { return err.code === 'ENOENT' ? [] : null; }
};
// whether the text may hold one, broad as gated is: the words' names in their order; the gate decides
const mayDeploy = (t, list) => list.some((e) => {
  let at = 0;
  return e.words.trim().split(/\s+/).filter((w) => w !== 'npx').every((w) => { const n = w.slice(w.lastIndexOf('/') + 1); const k = t.indexOf(n, at); at = k + n.length; return k >= 0; });
});
// whether it plainly is a merge: what is refused when the gate itself fails, and in a text too long to be read. Every
// repeat is bounded, so a long text costs what it is long.
const plainMerge = (t) => /\bgh\b[^;&|\n]{0,300}?\spr\s{1,20}(?:(?:-R|--repo)[\s=]\S{1,200}\s{1,20}){0,3}merge\b|\/pulls\/[^\s/]{1,100}\/merge\b|mergePullRequest|enablePullRequestAutoMerge/i.test(t);

// The beads the bd calls of a command name, as far as a plain look tells: what a gate that broke could not say itself.
function idsIn(command) {
  const plain = String(command).replace(/\\\r?\n/g, ' ').replace(/"[^"]*\s[^"]*"|'[^']*\s[^']*'/g, '_').replace(/['"]/g, '');
  const out = new Set();
  for (const m of plain.matchAll(/\bbd\s([^;&|\n]*)/g)) {
    const words = m[1].split(/\s+/).filter((w, i, all) => !/^-/.test(w) && !/^(?:-(?![qf]$)[a-z]|--(?!claim$|json$|force$|quiet$)[\w-]+)$/.test(all[i - 1] || ''));
    const ids = words.filter((w) => /^[A-Za-z0-9][\w.:-]*$/.test(w) && /[\d-]/.test(w));
    for (const id of words[0] === 'assign' ? ids.slice(0, 1) : ids) out.add(id);
  }
  return [...out].slice(0, 10);
}

function stubPath(projectRoot) { return path.join(path.resolve(projectRoot), STUB_REL); }

function stubBody(projectRoot, pluginRoot, configDir) {
  const config = configDir || process.env.CLAUDE_CONFIG_DIR || null;
  return `#!/usr/bin/env node
// written by the delivery plugin (prepare-role.js) for ${path.resolve(projectRoot)}; do not edit.
// The role folders' hook: a merge passes the merge gate, the product's default branch is not pushed to, a story closes on evidence, a bead that is held is not claimed, a question box opens only while the owner is there, a peer gets its answer.
// It always exits 0 and never holds up any other command (scripts/lib/role-hook.js in the plugin says why).
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJECT = ${JSON.stringify(path.resolve(projectRoot))};
const AT_INSTALL = ${JSON.stringify(checkoutRoot(pluginRoot, config))};
const AT_CONFIG = ${JSON.stringify(config)};
const LIMIT_MS = ${JSON.stringify(LIMIT_MS)};
const MAX_TEXT = ${MAX_TEXT};
${RESOLVER}
const flat = ${flat.toString()};
const gated = ${gated.toString()};
const deployList = ${deployList.toString()};
const mayDeploy = ${mayDeploy.toString()};
const plainMerge = ${plainMerge.toString()};
const idsIn = ${idsIn.toString()};
const deny = (why) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
function main(kind) {
  const raw = fs.readFileSync(0, 'utf8');
  let ev = null;
  try { ev = JSON.parse(raw); } catch (err) { ev = null; }
  let what = null;
  let merge = false;
  if (kind === 'stop') {
    if (!ev || ev.stop_hook_active) return '';
    what = 'stop';
  } else if (kind === 'prompt') {
    what = 'prompt';
  } else if (ev && ev.tool_name === 'AskUserQuestion') {
    what = 'question';
  } else {
    const mcp = Boolean(ev && /^mcp__/.test(String(ev.tool_name)));
    const text = flat(ev ? (ev.tool_input && ev.tool_input.command) || '' : raw);
    const names = !mcp && text ? deployList(PROJECT) : [];
    // an unreadable team.json lets a deploy pass: said once on record, however many commands follow
    if (!names) {
      try {
        const root = resolveInstalledRoot({ project: PROJECT, atInstall: AT_INSTALL, configDir: process.env.CLAUDE_CONFIG_DIR || AT_CONFIG });
        const W = require(path.join(root, 'scripts', 'lib', 'warnings.js'));
        W.record(PROJECT, { kind: W.UNCHECKED, detail: "team.json cannot be read, so no deploy is checked against the owner's pause" });
      } catch (err) { /* nothing to record it with */ }
    }
    // a chain may deploy and close a bead: the gate reads both, within the longer of the two limits
    const deploy = Boolean(names) && mayDeploy(text, names);
    const other = mcp ? 'merge' : gated(text);
    what = other || (deploy ? 'deploy' : null);
    if (!what) return '';
    merge = mcp ? /merge_(?:pull|merge)_?request|auto_?merge/i.test(ev.tool_name) : plainMerge(text);
    if (text.length > MAX_TEXT) return merge ? deny('the merge is refused because the command is too long to be read (' + text.length + ' characters).\\nRun the merge as a command of its own.') : '';
  }
  const failed = (why) => (merge ? deny('the merge is refused because the merge gate could not run (' + why + ').\\nRun: node ' + path.join(PROJECT, '.delivery', 'bin', 'delivery.js') + ' merge-gate.js check <pr>, then the merge command it prints.') : kind !== 'pre' || what === 'question' ? '' : unchecked(why));
  // A gate that was started and failed: the session is told, and the plan and the team status show it (lib/warnings.js
  // uncheckedLines). Nothing is said at a turn's end, for a command too long to be read that is no merge, and where no
  // plugin or an older one with no gate is installed.
  let root = null;
  const unchecked = (why) => {
    const ids = idsIn((ev && ev.tool_input && ev.tool_input.command) || '');
    try {
      const lib = (name) => require(path.join(root, 'scripts', 'lib', name));
      let who = null;
      try { who = lib('session-identity.js').identify().instance; } catch (err) { /* the row says it is not known */ }
      const W = lib('warnings.js');
      W.record(PROJECT, { kind: W.UNCHECKED, bead: ids.length === 1 ? ids[0] : null, instance: who, detail: (who || 'a session whose role is not known') + ' went ahead with a ' + what + (ids.length ? ' of ' + ids.join(', ') : '') + ': the role gate could not run (' + why + ')' });
    } catch (err) { /* told below all the same */ }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'Not checked: the role gate could not run (' + why + '). The ' + what + " goes ahead, and the Delivery Manager's plan lists it." } });
  };
  try {
    if (AT_CONFIG && !process.env.CLAUDE_CONFIG_DIR) process.env.CLAUDE_CONFIG_DIR = AT_CONFIG;
    root = resolveInstalledRoot({ project: PROJECT, atInstall: AT_INSTALL, configDir: process.env.CLAUDE_CONFIG_DIR });
    const gate = root && path.join(root, 'hooks', 'scripts', 'role-gate.js');
    if (!gate || !fs.existsSync(gate)) return '';
    const r = require('child_process').spawnSync(process.execPath, [gate, kind], { input: raw, encoding: 'utf8', detached: process.platform !== 'win32', timeout: LIMIT_MS[what], killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
    // the gate leads a process group of its own (detached), so the bd or gh it was waiting on ends with it
    if (r.error && r.error.code === 'ETIMEDOUT' && r.pid && process.platform !== 'win32') { try { process.kill(-r.pid, 'SIGKILL'); } catch (err) { /* none left */ } }
    if (r.error && r.error.code === 'ETIMEDOUT') return failed('it took longer than ' + LIMIT_MS[what] / 1000 + ' seconds');
    if (r.error || r.status !== 0) return failed('it stopped with an error');
    const out = String(r.stdout || '').trim();
    if (!out) return '';
    try { JSON.parse(out); } catch (err) { return failed('it gave no readable answer'); }
    return out;
  } catch (err) { return failed('it could not be started'); }
}
let out = '';
try { out = main(process.argv[2]); } catch (err) { out = ''; }
if (out) { try { fs.writeSync(1, out); } catch (err) { /* nothing more to do */ } }
process.exit(0);
`;
}

// Writes the stub where it differs. Never throws: a problem string or null.
function ensureStub(projectRoot, pluginRoot, configDir) {
  try {
    const file = stubPath(projectRoot);
    const body = stubBody(projectRoot, pluginRoot, configDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // the stub holds this machine's paths, so it is never committed (as lib/launcher.js keeps its own)
    const ignore = path.join(path.dirname(file), '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    let old = null;
    try { old = fs.readFileSync(file, 'utf8'); } catch (err) { old = null; }
    if (old !== body) {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, body, { mode: 0o755 });
      fs.renameSync(tmp, file);
    }
    return null;
  } catch (err) { return `cannot write the role gate's stub (${err && err.message ? err.message : err})`; }
}

// the settings entries: { PreToolUse: [...], Stop: [...] }, and the Chief of Staff's UserPromptSubmit (its core rules)
function entries(projectRoot, roleId) {
  const hook = (kind) => ({ type: 'command', command: 'node', args: [stubPath(projectRoot), kind], timeout: TIMEOUT[kind] });
  return { PreToolUse: [{ matcher: MATCHER, hooks: [hook('pre')] }], Stop: [{ hooks: [hook('stop')] }], ...(roleId === 'chief-of-staff' ? { UserPromptSubmit: [{ hooks: [hook('prompt')] }] } : {}) };
}

// what in a settings object's hooks the gate cannot be added beside, or null. Such a value is the user's: it is left as
// it is, and preparing again changes nothing, so the text says who corrects what.
function hooksProblem(hooks) {
  if (hooks === undefined) return null;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return 'the "hooks" value in .claude/settings.local.json is not an object; correct or delete it, then prepare the folder again';
  const event = Object.keys(entries('/', 'chief-of-staff')).find((k) => hooks[k] !== undefined && !Array.isArray(hooks[k]));
  return event ? `"hooks.${event}" in .claude/settings.local.json is not a list; correct or delete it, then prepare the folder again` : null;
}

const isOurs = (h) => Boolean(h && Array.isArray(h.args) && /[\\/]\.delivery[\\/]bin[\\/]role-gate\.js$/.test(String(h.args[0] || '')));
// A settings object's hooks with the role gate's entries as this version writes them, once each; every hook that is
// not the role gate's stays as it is. projectRoot null: the role gate's entries are taken out.
// -> { hooks (undefined when none is left), problem? }
function withRoleHooks(hooks, projectRoot, roleId) {
  const problem = projectRoot || !hooks || typeof hooks !== 'object' || Array.isArray(hooks) ? hooksProblem(hooks) : null;
  if (problem) return { hooks, problem };
  const out = {};
  for (const [event, groups] of Object.entries(hooks || {})) {
    if (!Array.isArray(groups)) { out[event] = groups; continue; }
    const kept = groups.map((g) => (g && Array.isArray(g.hooks) && g.hooks.some(isOurs) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g)).filter((g) => !(g && Array.isArray(g.hooks) && !g.hooks.length));
    if (kept.length) out[event] = kept;
  }
  if (projectRoot) {
    for (const [event, groups] of Object.entries(entries(projectRoot, roleId))) {
      out[event] = [...(out[event] || []), ...groups];
    }
  }
  return { hooks: Object.keys(out).length ? out : undefined };
}

module.exports = { deployList, mayDeploy, idsIn, STUB_REL, MATCHER, TIMEOUT, LIMIT_MS, stubPath, stubBody, ensureStub, entries, withRoleHooks, hooksProblem, MAX_TEXT, gated, plainMerge, flat };
