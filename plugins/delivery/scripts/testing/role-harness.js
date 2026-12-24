// scripts/testing/role-harness.js — role sessions for tests: real role markers, the fake bd, the real scripts, and a
// tool call judged by what a real role folder has. Never used in production.
//
// The settings are the ones prepare-role.js writes for that role of this project's team.json, made by running it on a
// scratch copy of the team files. A call then meets, as in Claude Code:
//   role gate         the PreToolUse hooks those settings register, each run as its own process under a stand-in session of
//                     the role, with the event on stdin (the stub, then hooks/scripts/role-gate.js);
//   permission rule   the settings' deny rules, read by permission-rules.js, which states what it does not read.
// Both are asked every time. `deny` is the first refusal, its layer named in front; `by` lists every layer that refused.
// A command nothing refuses is run. That shows only that the plugin does not refuse it: Claude Code's auto mode may still
// stop it, and the harness does not judge that. An owner-approved allow rule (team.json "permissions") is not made: its
// record is not in the scratch copy, and an allow rule never lifts a refusal.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { makeProject } = require('./gate-fixture.js');
const { spawnInSession } = require('./fake-procs.js');
const { refusingRule } = require('./permission-rules.js');

const P = path.join(__dirname, '..', '..');

// the settings.local.json prepare-role.js writes for an instance of root's team, with root's own paths in it
const made = new Map(); // one preparation per team and instance in a test process
function roleSettings(root, inst) {
  const teamDir = path.join(root, '.delivery', 'team');
  const files = fs.readdirSync(teamDir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(teamDir, f)).isFile() && !/^(?:roster\.json|\.gitignore)/.test(f)).sort();
  const key = JSON.stringify([inst, files.map((f) => [f, fs.readFileSync(path.join(teamDir, f), 'utf8')])]);
  if (!made.has(key)) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'role-settings-'));
    try {
      const scratch = path.join(base, 'project');
      for (const f of files) { fs.mkdirSync(path.dirname(path.join(scratch, '.delivery', 'team', f)), { recursive: true }); fs.copyFileSync(path.join(teamDir, f), path.join(scratch, '.delivery', 'team', f)); }
      const g = (...a) => execFileSync('git', ['-C', scratch, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'pipe' });
      g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'team');
      const { roleDir } = require('../prepare-role.js').prepareRole({ projectRoot: scratch, instance: inst, teamDir: path.join(base, 'team'), pluginRoot: P, identity: { kind: 'none' } });
      made.set(key, { scratch, text: fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8') });
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  }
  const { scratch, text } = made.get(key);
  return JSON.parse(text.split(scratch).join(root));
}

// root: a project from gate-fixture (or makeProject()); beads: { id: bead } for the fake bd; deps: [{ id, blockedBy }];
// prs: { "<n>": gh pr view fields } for the fake gh (testing/fake-gh.js) on repo, which also becomes the
// manifest's product_github; without prs gh is signed out
// runs: CI runs for `gh run list` (with prs, or alone)
// restOnly: gh refuses GraphQL (as in Claude Code's cloud sessions) and answers `gh api` from prs
// clone: each role's project/ is its own copy of the project, as prepare-role's clone is (default: a link
// to the shared root)
function harness({ root = makeProject(), beads = {}, deps = [], prs = null, runs = null, repo = 'example/example', clone = false, restOnly = false, contents = null } = {}) {
  const tj = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(tj, 'utf8'));
  if (!team.roles.some((r) => r.id === 'reality-checker')) team.roles.push({ id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' });
  if ((prs || runs) && repo) team.product_github = repo;
  // which role session runs a command is read from the processes above it (lib/session-identity.js), and a role
  // folder counts only where its project keeps it: <project>-team/<instance> beside the project. The project is
  // named for its own scratch directory, so two harnesses never share a team folder.
  team.project = path.basename(root);
  fs.writeFileSync(tj, JSON.stringify(team, null, 2));
  const store = path.join(root, 'bd-store.json');
  const issues = {};
  for (const b of Object.values(beads)) issues[b.id] = { title: b.id, status: 'open', type: 'task', notes: '', priority: 1, description: '', assignee: '', updated_at: new Date().toISOString(), labels: [], metadata: {}, ...b };
  fs.writeFileSync(store, JSON.stringify({ issues, deps: deps.map((d) => ({ id: d.id, blocked_by: d.blockedBy })) }, null, 2));
  const ghStore = path.join(root, 'gh-store.json');
  if (prs || runs) fs.writeFileSync(ghStore, JSON.stringify({ repo, prs: prs || {}, runs: runs || [], ...(restOnly ? { rest_only: true } : {}), ...(contents ? { contents } : {}) }, null, 2));
  const rolesDir = path.join(path.dirname(root), `${team.project}-team`);
  const roleDir = (inst) => {
    const d = path.join(rolesDir, inst);
    if (!fs.existsSync(d)) {
      fs.mkdirSync(path.join(d, 'product'), { recursive: true });
      // a real product checkout, so the plan sync after a merge can map what shipped (lib/plan-sync.js)
      const g = (...a) => spawnSync('git', ['-C', path.join(d, 'product'), ...a], { encoding: 'utf8' });
      g('init', '-q'); g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'product');
      if (clone) fs.cpSync(root, path.join(d, 'project'), { recursive: true }); else fs.symlinkSync(root, path.join(d, 'project'));
      fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance: inst, project_root: root, actor: `dev@pc/${inst}` }));
      // the plugin installed for this folder, as the version gate reads it (lib/team-versions.js); only in a scratch configuration directory
      const cfg = process.env.CLAUDE_CONFIG_DIR;
      if (cfg && path.resolve(cfg).startsWith(`${os.tmpdir()}${path.sep}`)) require('./installs.js').writeInstalls(cfg, [d]);
    }
    return d;
  };
  const env = (inst) => ({ ...process.env, DELIVERY_ROLE: inst, DELIVERY_ROLE_DIR: roleDir(inst), BD_FAKE_STORE: store, GH_FAKE_STORE: ghStore, PATH: `${__dirname}${path.delimiter}${process.env.PATH}`,
    BEADS_ACTOR: `dev@pc/${inst}`, CLAUDE_PLUGIN_ROOT: P, TYPESAFE_API_KEY: 'fake', DELIVERY_JUDGE_ENDPOINT: 'http://127.0.0.1:9' });
  // -> { deny: null | '<layer>: <reason>', by: [layer] }
  const judge = (inst, toolName, toolInput) => {
    const cwd = roleDir(inst);
    const settings = roleSettings(root, inst);
    const problem = require('../lib/role-hook.js').ensureStub(root, P);
    if (problem) throw new Error(problem);
    const refusals = [];
    const event = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: toolName, tool_input: toolInput, cwd });
    for (const group of settings.hooks.PreToolUse) {
      if (!new RegExp(group.matcher).test(toolName)) continue;
      for (const h of group.hooks) {
        const r = spawnInSession(cwd, h.command, h.args, { env: env(inst), input: event, timeout: h.timeout * 1000 });
        if (r.status !== 0) throw new Error(`the role's hook ended with ${r.status}: ${r.stderr}`); // the stub always exits 0
        const said = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
        if (said.permissionDecision === 'deny') refusals.push({ layer: 'role gate', why: said.permissionDecisionReason });
      }
    }
    const rule = refusingRule(settings, toolName, toolInput);
    if (rule) refusals.push({ layer: 'permission rule', why: rule });
    return { deny: refusals.length ? `${refusals[0].layer}: ${refusals[0].why}` : null, by: refusals.map((x) => x.layer) };
  };
  // the call judged, then the command itself when nothing refuses it
  const bash = (inst, command, { run = true } = {}) => {
    const j = judge(inst, 'Bash', { command });
    if (j.deny || !run) return j;
    // run as a command of that role's session: a stand-in Claude Code process in its folder is above it
    const r = spawnInSession(roleDir(inst), 'bash', ['-c', command], { env: env(inst) });
    return { ...j, out: `${r.stdout}${r.stderr}`.trim(), code: r.status };
  };
  // whether the plan and the Delivery Manager's pass would offer this bead now (lib/daily-plan.js claimAdmission): the
  // live reading of a stopped area, a red main, an open assumption and the waves. The role gate refuses a claim on
  // the same reading, but for the waves, the budget and a child's criterion (lib/claim-gate.js).
  const offered = (id) => {
    const code = `const [, root, id] = process.argv; const { team } = require('../lib/manifest.js').loadManifest(root);
      const bd = require('../lib/bd.js').makeBd({ cwd: root });
      process.stdout.write(String(require('../lib/daily-plan.js').claimAdmission(root, { bd, team, now: new Date().toISOString() })(bd.show(id))));`;
    const r = spawnSync(process.execPath, ['-e', code, root, id], { cwd: __dirname, env: env('delivery-lead'), encoding: 'utf8' });
    if (!['true', 'false'].includes(r.stdout)) throw new Error(`offered ${id}: ${r.stdout}${r.stderr}`);
    return r.stdout === 'true';
  };
  const script = (name) => `node ${path.join(P, 'scripts', name)}`;
  const db = () => JSON.parse(fs.readFileSync(store, 'utf8'));
  const setBead = (id, f) => { const s = db(); f(s.issues[id]); fs.writeFileSync(store, JSON.stringify(s, null, 2)); };
  const gh = () => (fs.existsSync(ghStore) ? JSON.parse(fs.readFileSync(ghStore, 'utf8')).prs : {});
  // what `gh api repos/<repo>/actions/runs/<id>` answers: { "<id>": "<event>" }
  const setRunEvents = (events) => { const s = JSON.parse(fs.readFileSync(ghStore, 'utf8')); s.run_events = events; fs.writeFileSync(ghStore, JSON.stringify(s, null, 2)); };
  const setPr = (n, f) => { const s = JSON.parse(fs.readFileSync(ghStore, 'utf8')); f(s.prs[n]); fs.writeFileSync(ghStore, JSON.stringify(s, null, 2)); };
  const setRuns = (list) => { const g = JSON.parse(fs.readFileSync(ghStore, 'utf8')); g.runs = list; fs.writeFileSync(ghStore, JSON.stringify(g, null, 2)); };
  return { root, store, settings: (inst) => roleSettings(root, inst), roleDir, gh, setPr, setRunEvents, setRuns, bash, tool: judge, offered, script, db, setBead };
}

const evIdOf = (out) => (/(ev-[a-z0-9.-]+-\d+)/.exec(out || '') || [])[1];

module.exports = { harness, evIdOf };
