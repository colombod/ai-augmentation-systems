// scripts/look.test.js — look.js on a machine of its own: two teams, a tracker, a job, and each of them broken in turn.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { host } = require('./testing/versions-fixture.js');
const { memBd, addRow } = require('./testing/gate-fixture.js');
const { GIT_ENV } = require('./testing/seated-team.js');

const LOOK = path.join(__dirname, 'look.js');
const J = JSON.stringify;

// A machine where everything is in order: acme (with the Chief of Staff) and garden, which acme serves; every role runs,
// both have their job, both follow a remote, and every program look starts is a stand-in in <base>/bin.
function machine(o = {}) {
  const m = host(o);
  const at = (...p) => path.join(m.base, ...p);
  for (const d of ['home', 'conf/delivery', 'state', 'bin', 'units']) fs.mkdirSync(at(d), { recursive: true });
  m.at = at;
  m.program = (name, text) => { fs.rmSync(at('bin', name), { force: true }); if (text !== null) fs.writeFileSync(at('bin', name), `#!/bin/sh\n${text}\n`, { mode: 0o755 }); };
  m.write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : J(text)); };
  m.beads = (list) => m.write(at('beads.json'), list);
  m.beads([{ id: 'g-1', title: 'one', status: 'open' }]);
  m.program('bd', `echo "$@" >> ${at('calls')}\ncat ${at('beads.json')}`);
  m.program('gh', 'echo "[]"');
  m.program('systemctl', 'echo LoadState=loaded; echo ActiveState=active');
  m.sessions = (list) => { m.write(at('sessions.json'), list); m.program('claude', `cat ${at('sessions.json')}`); };
  m.running = [m.acme, m.garden].flatMap((p) => Object.entries(p.dirs).map(([id, cwd], i) => ({ pid: 900000 + i, sessionId: `${p.name}-${id}`, name: `${p.name}-${id}`, cwd, status: 'idle' })));
  m.sessions(m.running);
  m.list = at('conf', 'delivery', 'host-teams.json');
  m.write(m.list, { teams: [m.acme.root, m.garden.root] });
  for (const p of [m.acme, m.garden]) {
    const team = path.join(p.root, '.delivery', 'team', 'team.json');
    m.write(path.join(path.dirname(team), 'hosts.json'), { hosts: { pc: { kind: 'pc', bd: 'native', headless: false, desktop_apps: true } } });
    m.write(team, { bd_host: 'pc', budget: { max_roles: 9, builders_cap: 3, staleness_hours: 2 }, ...JSON.parse(fs.readFileSync(team, 'utf8')) });
    fs.mkdirSync(path.join(p.root, '.beads'));
    m.write(path.join(p.root, '.gitignore'), '.beads\n.delivery/watchdog\n');
    m.write(at('units', `${p.name}.service`), 'x');
    m.write(path.join(p.root, '.delivery', 'watchdog', 'installed.json'), { kind: 'systemd', file: at('units', `${p.name}.service`), every_s: 900 });
    m.write(path.join(p.root, '.delivery', 'watchdog', 'job.log'), 'ran\n');
    const git = (...a) => execFileSync('git', ['-C', p.root, ...a], { env: { ...process.env, ...GIT_ENV }, stdio: 'ignore' });
    p.git = git;
    git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'team');
    git('clone', '-q', '--bare', p.root, at(`${p.name}.git`));
    git('remote', 'add', 'origin', at(`${p.name}.git`)); git('fetch', '-q', 'origin');
  }
  const env = { ...process.env, HOME: at('home'), XDG_CONFIG_HOME: at('conf'), XDG_STATE_HOME: at('state'), CLAUDE_CONFIG_DIR: m.config, DELIVERY_HOST: 'pc', PATH: `${at('bin')}:/usr/bin:/bin` };
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_PROJECT_ROOT', 'BEADS_DIR', 'DELIVERY_CLAUDE_BIN']) delete env[k];
  m.env = env;
  m.look = (...args) => {
    const from = Date.now();
    const r = spawnSync(process.execPath, [LOOK, ...args], { encoding: 'utf8', env: m.env, cwd: at('home') });
    return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - from };
  };
  m.one = (p = m.garden) => m.look('--project', p.root);
  return m;
}
// every file under dir by its content, its mode and its time: a file written again as it was shows too
const tree = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); const st = fs.lstatSync(f); out[f] = e.isFile() ? `${st.mode} ${st.mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}` : `${st.mode} ${st.mtimeMs}`; if (e.isDirectory()) walk(f); } };
  walk(dir);
  return out;
};
// the parts that still answer when one of them does not
const FINE = { roles: /all 2 roles run/, job: /the automatic job ran/, versions: /every folder is on plugin 0\.65\.19/, folder: /the project folder is up to date/, ci: /the main build is not red/, work: /the tracker answers \(1 open item, 0 in progress\)/, list: /the list of teams holds 2/ };
const rest = (out, ...but) => { for (const [k, re] of Object.entries(FINE)) if (!but.includes(k)) assert.match(out, re, `${k} still answers`); };

test('a team in order is one line and what is fine; without --project every team is one line', () => {
  const m = machine();
  const r = m.one();
  assert.equal(r.err, '');
  assert.match(r.out, /^garden is fine\.\n\nFine: /);
  rest(r.out);
  assert.equal(r.code, 0);
  const all = m.look();
  assert.match(all.out, /^All 2 teams on this machine are fine\.\n\nacme is fine\.\n\ngarden is fine\.\n/);
  assert.equal(all.code, 0);
});

test('look writes nothing, in the projects, the home or the machine\'s folders, with every part broken in the way that makes other readers write', () => {
  const m = machine({ versions: { 'garden/builder': '0.65.1' } });
  // roster.js moves a damaged roster aside, warnings are recorded for a pause that does not verify, the stamp is damaged
  m.write(path.join(m.garden.root, '.delivery', 'team', 'roster.json'), '{ half');
  m.write(path.join(m.garden.root, '.delivery', 'goal.json'), { fields: { pause: { value: 'paused', record: 'in-none', at: '2026-01-01T00:00:00Z' } } });
  m.sessions(m.running.slice(0, 2));
  // the log of calls is the stand-in bd's own
  m.program('bd', `cat ${m.at('beads.json')}`);
  const before = tree(m.base);
  const one = m.one();
  const all = m.look();
  assert.match(one.out, /The record of which session holds which role is damaged/);
  assert.match(all.out, /^1 of 2 teams on this machine does not work/);
  assert.deepEqual(tree(m.base), before);
  // the damaged roster is also what proves the guard: the same reader, unguarded, moves it
  require('./lib/roster.js').readRoster(m.garden.root);
  assert.notDeepEqual(tree(m.base), before);
});

test('in the process of a part no way of writing a file is left', () => {
  const dir = machine().at('home');
  const f = path.join(dir, 'x');
  const tries = ['fs.writeFileSync(f,"x")', 'fs.appendFileSync(f,"x")', 'fs.mkdirSync(f)', 'fs.openSync(f,"w")', 'fs.openSync(f,"a")', 'fs.openSync(f,fs.constants.O_CREAT|fs.constants.O_WRONLY)', 'fs.renameSync(d,f)', 'fs.rmSync(d,{recursive:true})', 'fs.createWriteStream(f)', 'fs.copyFileSync(process.execPath,f)', 'fs.symlinkSync(d,f)', 'fs.utimesSync(d,1,1)'];
  const out = execFileSync(process.execPath, ['-e', `const fs=require('fs');require(${J(path.join(__dirname, 'lib', 'look-parts.js'))}).readOnly();const f=${J(f)},d=${J(dir)};
    const left=[];${tries.map((t) => `try{${t};left.push(${J(t)})}catch(e){if(e.code!=='EROFS')left.push(${J(t)}+e.message)}`).join(';')};
    fs.promises.writeFile(f,'x').then(()=>left.push('promises'),()=>{}).then(()=>{fs.closeSync(fs.openSync(process.execPath,'r'));console.log(JSON.stringify(left))})`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), []);
  assert.equal(fs.existsSync(f), false);
});

test('the work tracker missing, damaged and hanging: said with its reason, and the rest answers', () => {
  const m = machine();
  m.program('bd', null);
  let r = m.one();
  assert.match(r.out, /^garden does not work: 1 problem\.\n\n1\. No work can be read, claimed or finished: the work tracker does not answer\.\n   Why: the program bd is not on this machine/);
  rest(r.out, 'work');
  m.program('bd', 'echo "warning: x" >&2; echo "Error: database is corrupt" >&2; exit 1');
  r = m.one();
  assert.match(r.out, /Why: Error: database is corrupt\.\n   Next: .* Who: nobody may do this today\./);
  rest(r.out, 'work');
  fs.rmdirSync(path.join(m.garden.root, '.beads'));
  assert.match(m.one().out, /there is no \.beads folder/);
  fs.mkdirSync(path.join(m.garden.root, '.beads'));
  m.program('bd', 'sleep 60 & sleep 60');
  r = m.one();
  assert.match(r.out, /Why: bd did not answer within 9 s/);
  rest(r.out, 'work');
  assert.ok(r.ms < 20000, `${r.ms} ms`);
});

test('everything that can hang hangs: every team is still named, within the limit', () => {
  const m = machine();
  for (const p of ['gh', 'systemctl', 'claude', 'git']) m.program(p, 'trap "" TERM\nsleep 60');
  m.program('bd', 'exec sleep 60');
  const r = m.look();
  assert.ok(r.ms < 20000, `${r.ms} ms`);
  assert.match(r.out, /^2 of 2 teams on this machine do not work\./);
  assert.match(r.out, /Why: bd did not answer within 9 s/);
  for (const t of ['acme', 'garden']) assert.match(r.out, new RegExp(`^${t} does not work`, 'm'));
  assert.match(r.out, /Could not read which sessions are open: no answer within 6 s/);
  assert.match(r.out, /Could not read which roles run: the open sessions are not known/);
  assert.equal(r.code, 1);
  // one that does not even end when asked: the limit of the whole part stops it
  m.program('bd', 'trap "" TERM\nwhile :; do sleep 1; done');
  const deaf = m.one();
  assert.ok(deaf.ms < 20000, `${deaf.ms} ms`);
  assert.match(deaf.out, /Could not read [^\n]*the work tracker: no answer within 11 s\./);
});

test('the team file gone, damaged and with a mistake', () => {
  const m = machine();
  const file = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  const good = fs.readFileSync(file, 'utf8');
  m.write(file, '{ "roles": [');
  let r = m.one();
  assert.match(r.out, /^garden does not work: .*\n\n1\. No role can work: the file that says who is on the team is damaged\./);
  assert.match(r.out, /Put back git's last copy\. Who: a person at a terminal\./);
  assert.match(r.out, /checkout HEAD -- \.delivery\/team\/team\.json/);
  assert.match(r.out, /Could not read [^\n]*which roles run[^\n]*: the team file must be mended first\./);
  rest(r.out, 'roles', 'versions', 'ci');
  fs.rmSync(file);
  assert.match(m.one().out, /1\. No role can work: the file that says who is on the team is gone\./);
  m.garden.git('rm', '-q', '--cached', '.delivery/team/team.json'); m.garden.git('commit', '-q', '-m', 'gone');
  assert.match(m.one().out, /Write it again: git holds no copy of it/);
  const bad = JSON.parse(good); bad.roles[1].model = undefined; delete bad.roles[1].brief;
  m.write(file, bad);
  r = m.one();
  assert.match(r.out, /The team file has \d+ mistakes?\./);
  assert.match(m.look('--project', m.at('home')).out, /1\. There is no team in this folder\./);
  fs.rmSync(m.garden.root, { recursive: true });
  assert.match(m.look().out, /garden does not work: 1 problem\.\n1\. The project folder is not on this machine\./);
});

test('the list of teams missing, damaged, shorter than a copy, and never written', () => {
  const m = machine();
  const HM = require('./lib/host-manager.js');
  fs.rmSync(m.list);
  let r = m.one();
  assert.match(r.out, /^garden is fine\./);
  assert.match(r.out, /this machine has no list of teams, and nothing says it had one/);
  for (const p of [m.acme, m.garden]) HM.addHostTeam(m.list, p.root);
  assert.match(m.one().out, /the list of teams holds 2, with 2 copies kept/);
  // cut by hand to one: the copy that holds both is the one to put back
  m.write(m.list, { teams: [m.acme.root] });
  r = m.look();
  assert.match(r.out, /^garden is fine/m, 'a team the list lost is looked at all the same');
  assert.match(r.out, /The machine's list of teams has lost garden\.\n   Why: .*holds 1 team; a kept copy holds more\.\n   Next: Put back the copy \S*host-teams\.json\.bak-1\. .* Who: nobody may do this today\./);
  m.write(m.list, 'nope');
  assert.match(m.look().out, /list of teams is damaged\.\n   Why: .*it would hold acme, garden\.\n   Next: Put back the copy \S*\.bak-1\./);
  fs.rmSync(m.list);
  assert.match(m.look().out, /list of teams is gone\./);
  // a team whose project is gone belongs on no list
  m.write(m.list, { teams: [m.acme.root] });
  fs.rmSync(m.garden.root, { recursive: true });
  assert.doesNotMatch(m.look().out, /garden/);
});

test('the automatic job: not installed, its timer stopped, silent, no systemd, and a failed look for a new version', () => {
  const m = machine();
  const wd = path.join(m.garden.root, '.delivery', 'watchdog');
  m.program('systemctl', 'echo LoadState=loaded; echo ActiveState=inactive');
  assert.match(m.one().out, /the timer of its automatic job is stopped/);
  m.program('systemctl', 'echo LoadState=not-found; echo ActiveState=inactive');
  assert.match(m.one().out, /not known to systemd/);
  m.program('systemctl', 'echo "Failed to connect to bus" >&2; exit 1');
  let r = m.one();
  assert.match(r.out, /^garden works; 1 thing to put right\./);
  assert.match(r.out, /Failed to connect to bus/);
  rest(r.out);
  m.program('systemctl', 'echo LoadState=loaded; echo ActiveState=active');
  const old = new Date(Date.now() - 5 * 3600 * 1000);
  fs.utimesSync(path.join(wd, 'job.log'), old, old);
  assert.match(m.one().out, /The automatic job does not run\.\n   Why: its timer is on, and its last run was 5 hours ago/);
  fs.rmSync(path.join(wd, 'installed.json'));
  r = m.one();
  assert.match(r.out, /Nothing wakes, starts or upgrades this team by itself\.\n   Why: its automatic job is not installed; its last run was 5 hours ago\.\n   Next: Install it\. Who: the Chief of Staff of acme, who is running\.\n   node \S*watchdog\.js install --apply --project \S*garden/);
  rest(r.out, 'job');
  const AU = require('./lib/auto-upgrade.js');
  m.write(AU.stampFile(m.env, m.at('home')), { lookedAt: new Date().toISOString(), lastAt: new Date().toISOString(), lastResult: 'failed', failures: 3 });
  assert.match(m.one().out, /the last look for a new version failed \(3 times in a row\)/);
});

test('roles that do not run: the cause that holds them, who may start them, and nobody past the day\'s limit', () => {
  const m = machine();
  const only = (...ids) => m.sessions(m.running.filter((x) => ids.includes(x.sessionId)));
  only('acme-chief-of-staff', 'garden-product-manager');
  let r = m.one();
  assert.match(r.out, /1 of 2 roles does not run: Builder\.\n   Why: the automatic job starts roles only while work is in progress, and no item is claimed/);
  assert.match(r.out, /Who: the Chief of Staff of acme, who is running\.\n   node \S*team-revive\.js start --only builder --project \S*garden/);
  // nobody at all, the Chief of Staff included: a person at a terminal
  only();
  const job = path.join(m.garden.root, '.delivery', 'watchdog', 'installed.json');
  fs.renameSync(job, `${job}.away`);
  assert.match(m.one().out, /none of the 2 roles runs\.\n   Why: no automatic job is installed to start them\./);
  fs.renameSync(`${job}.away`, job);
  r = m.one();
  assert.match(r.out, /^garden does not work: .*\n\n1\. Nobody is working: none of the 2 roles runs\./);
  assert.match(r.out, /Who: a person at a terminal \(the Chief of Staff of acme is not running\)/);
  m.sessions([...m.running, { ...m.running.find((x) => x.sessionId === 'garden-builder'), sessionId: 'second', pid: 900077 }]);
  assert.match(m.one().out, /The Builder runs twice\.\n   Why: /);
  only();
  // no work waits: not a problem
  m.beads([]);
  assert.match(m.one().out, /^garden is fine\.[^]*0 of 2 roles run, and no work waits/);
  m.beads([{ id: 'g-1', title: 'one', status: 'open' }]);
  // the day's starts are used up
  const R = require('./lib/team-revive.js');
  const row = (h, instance) => J({ type: 'start', instance, at: new Date(Date.now() - h * 3600 * 1000).toISOString(), pid: 999999 });
  m.write(R.ledgerFile(m.garden.root), `${[7, 6, 5, 4, 3, 2].map((h) => row(h, 'product-manager')).join('\n')}\n`);
  r = m.one();
  assert.match(r.out, /started 6 times in the last day, the most a day allows[^\n]*\n   Next: Wait: no command goes past the limit\. Who: nobody may do this today\./);
  // the cap on role sessions, no start held by itself
  fs.rmSync(R.ledgerFile(m.garden.root));
  const file = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  m.program('ps', `echo "4242 /opt/bin/claude remote-control --name garden-x --spawn same-dir --capacity 1"`);
  m.write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), budget: { role_servers_cap: 1 } });
  assert.match(m.one().out, /1 is the most this team allows\.\n   Next: End a role session that is not needed, [^\n]* Who: the owner\./);
});

test('a role folder on an old version, or with no plugin: who is off the release, and the start that waits for it', () => {
  const m = machine({ versions: { 'garden/builder': '0.65.1', 'garden/product-manager': null } });
  let r = m.one();
  assert.match(r.out, /Not everybody is on plugin 0\.65\.19\.\n   Why: no plugin in the folder of Product Manager; an old one in the folder of Builder \(0\.65\.1\)\.\n   Next: Bring the team onto the release\..*\n   node \S*upgrade-teams\.js /);
  m.sessions([]);
  r = m.one();
  assert.match(r.out, /Why: the Product Manager's folder has no plugin, the release is 0\.65\.19, and no session starts from another version/);
});

test('the project folder behind its remote, on another branch, and with a change of its own', () => {
  const m = machine();
  const { git } = m.garden;
  git('commit', '-q', '--allow-empty', '-m', 'a'); git('push', '-q', 'origin', 'main'); git('reset', '-q', '--hard', 'HEAD~1');
  assert.match(m.one().out, /it is 1 change behind, as fetched 0 minutes ago\.\n   Next: Nothing by hand/);
  require('./lib/warnings.js').record(m.garden.root, { kind: 'project-behind', detail: 'a file is changed here' });
  assert.match(m.one().out, /a file is changed here\. Now it is 1 change behind[^\n]*\n   Next: Clear what it names/);
  git('checkout', '-q', '-b', 'side'); git('commit', '-q', '--allow-empty', '-m', 'b');
  assert.match(m.one().out, /it is on the branch side, it is 1 change behind, it holds 1 change the remote does not have/);
});

test('claims of sessions that are gone: a role that is down is started, one not on the team is released', () => {
  const m = machine();
  m.beads([{ id: 'g-1', status: 'in_progress', assignee: 'x@pc/builder' }, { id: 'g-2', status: 'in_progress', assignee: 'builder-9' }, { id: 'g-3', status: 'in_progress', assignee: 'product-manager' }]);
  m.sessions(m.running.filter((x) => x.sessionId !== 'garden-builder'));
  const r = m.one();
  assert.match(r.out, /1 item waits for a role that does not run\.\n   Why: claimed by Builder: g-1\./);
  assert.match(r.out, /1 item is held by a session that no longer runs\.\n   Why: claimed by builder-9, not on the team now: g-2\.[^]*bd update g-2 /);
  assert.doesNotMatch(r.out, /g-3/);
});

test('a stop is said with the area it holds, and still said when the tracker does not answer', () => {
  const m = machine();
  const bd = memBd([{ id: 'g-1', title: 'Letters arrive', status: 'open', labels: [], metadata: { area: 'post', story: '1' } }]);
  addRow(m.garden.root, bd, 'g-1', { type: 'row', criterion: 'letters', result: 'fail', by: 'reality-checker' });
  m.beads([...bd.beads.values()]);
  m.write(path.join(m.garden.root, '.delivery', 'goal.json'), { fields: { pause_triggers: [{ trigger: 'andon:ev-g-1-1', value: 'x' }] } });
  let r = m.one();
  assert.match(r.out, /No new work may start in 1 area: post\.\n   Why: 1 failed check stopped it[^\n]*it has no cause record yet\./);
  addRow(m.garden.root, bd, 'g-1', { type: 'row', criterion: 'letters', result: 'pass', by: 'reality-checker' });
  m.beads([...bd.beads.values()]);
  assert.match(m.one().out, /a later check passed for 1, whose record may still ask for more\.\n[^\n]*close it only when what it asks for is met/);
  m.program('bd', 'exit 1');
  r = m.one();
  assert.match(r.out, /1 stop holds work; which areas is not known without the tracker\./);
});

test('the owner\'s pause leads, and roles at rest under it are no problem; one that cannot be read is', () => {
  const m = machine();
  const goal = path.join(m.garden.root, '.delivery', 'goal.json');
  m.write(goal, '{ half');
  assert.match(m.one().out, /1\. No change is merged: the pause cannot be read\./);
  const L = require('./lib/look.js');
  const ok = (v) => ({ ok: true, v });
  const roles = ok({ chief: null, none: null, waiting: [], servers: 0, cap: 9, roles: [{ instance: 'builder', role: 'builder', running: false }] });
  const work = ok({ tracker: { ok: true }, stops: [], open: 3, inProgress: 1, claims: [{ id: 'g-1', holder: 'builder', onTeam: true }] });
  const t = L.lookTeam({ root: '/x/garden', parts: { manifest: ok({ name: 'garden', problems: [] }), pause: ok({ paused: true, since: '2026-01-02T03:04:05Z' }), roles, work } }, { now: Date.now(), scripts: '/s', tilde: (p) => p });
  assert.equal(t.headline, 'garden is paused by the owner since 2026-01-02, so nothing starts.');
  assert.deepEqual(t.problems, []);
  assert.ok(t.fine.includes('1 claimed item waits for the pause to end'), t.fine.join('; '));
});

test('a red main build holds everything, and the build not read is said', () => {
  const m = machine();
  const file = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  m.write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), product_github: 'example/garden' });
  const at = new Date().toISOString();
  m.program('gh', `echo '${J([{ databaseId: 77, workflowName: 'tests', event: 'push', status: 'completed', conclusion: 'failure', headSha: 'abc', createdAt: at, updatedAt: at, url: 'https://example.invalid/runs/77' }])}'`);
  assert.match(m.one().out, /1\. No new build work may start: the build of the main branch is red\.\n   Why: tests fails on main/);
  m.program('gh', 'echo "not signed in" >&2; exit 4');
  const r = m.one();
  assert.match(r.out, /Could not read the main build: gh gave no answer/);
  rest(r.out, 'ci', 'folder');
});

test('a library that does not load costs only its own part', () => {
  const m = machine();
  const copy = m.at('plugin');
  fs.cpSync(path.join(__dirname, '..'), copy, { recursive: true, filter: (f) => !/\.test\.js$|node_modules/.test(f) });
  fs.writeFileSync(path.join(copy, 'scripts', 'lib', 'team-versions.js'), 'half a file (');
  const r = spawnSync(process.execPath, [path.join(copy, 'scripts', 'look.js'), '--project', m.garden.root], { encoding: 'utf8', env: m.env });
  assert.match(r.stdout, /Could not read [^\n]*the plugin versions/, r.stdout + r.stderr);
  for (const k of ['folder', 'ci', 'work', 'list']) assert.match(r.stdout, FINE[k]);
});

test('--json gives the same findings; a wrong option is a usage error; no part asks bd for more than one list', () => {
  const m = machine();
  m.sessions([]);
  const j = JSON.parse(m.look('--json', '--project', m.garden.root).out);
  assert.equal(j.ok, false);
  assert.equal(j.teams[0].name, 'garden');
  assert.deepEqual(Object.keys(j.teams[0].problems[0]), ['level', 'what', 'cause', 'next', 'who', 'command']);
  assert.equal(fs.readFileSync(m.at('calls'), 'utf8').trim().split('\n').length, 1);
  assert.match(fs.readFileSync(m.at('calls'), 'utf8'), /^--readonly list /);
  for (const a of [['--what'], ['--project'], ['--project', '--json']]) { const r = m.look(...a); assert.equal(r.code, 2); assert.match(r.err, /usage: look\.js/); }
});
