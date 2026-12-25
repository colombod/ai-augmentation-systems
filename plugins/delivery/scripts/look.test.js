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
    m.write(team, { product_github: `example/${p.name}`, bd_host: 'pc', budget: { max_roles: 9, builders_cap: 3, staleness_hours: 2 }, ...JSON.parse(fs.readFileSync(team, 'utf8')) });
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
  // a tracker that runs out of time is slow, not dead: no team is called broken on that alone
  assert.match(r.out, /^Not everything could be read, so whether every team on this machine works is not known\./);
  assert.doesNotMatch(r.out, /does not answer/);
  assert.match(r.out, /Why: bd did not answer within 9 s/);
  for (const t of ['acme', 'garden']) assert.match(r.out, new RegExp(`^${t}\\b`, 'm'));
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
  assert.match(r.out, /Put back git's last copy; the damaged file is kept beside it, for changes that were never committed\. Who: a person at a terminal\./);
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
  assert.match(r.out, /1 of 2 roles does not run: Builder\.\n   Why: the automatic job starts roles only while work is in progress, and there is none: no item is claimed and no pull request of the team is open/);
  assert.match(r.out, /Who: the Chief of Staff of acme, who is running\.\n   node \S*team-revive\.js start --only builder --project \S*garden/);
  // nobody at all, the Chief of Staff included: a person at a terminal
  only();
  const job = path.join(m.garden.root, '.delivery', 'watchdog', 'installed.json');
  fs.renameSync(job, `${job}.away`);
  const jobless = m.one().out;
  assert.match(jobless, /none of the 2 roles runs\.\n   Why: no automatic job is installed to start them\.\n   Next: Start the Product Manager[^\n]*\n   node [^\n]*\n   Or the owner types this, [^\n]*:\n   Break glass: start the Product Manager of garden\n/, 'the job of the other team would do it');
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
  m.write(R.ledgerFile(m.garden.root), `${[7, 6, 5, 4, 3, 2].flatMap((h) => [row(h, 'product-manager'), row(h, 'builder')]).join('\n')}\n`);
  r = m.one();
  assert.match(r.out, /started 6 times in the last day, the most a day allows[^\n]*\n   Next: Wait until then, or the owner has it started now\. Who: the owner\.\n   Or the owner types this, [^\n]*while it is idle:\n   Break glass: start the Product Manager of garden\n/);
  // no job of this machine is active, so nobody would carry it out: no sentence, and the way to one
  m.program('systemctl', 'echo LoadState=loaded; echo ActiveState=inactive');
  r = m.one();
  assert.match(r.out, /Next: Install the automatic job; through it the owner can have the role started before then\. Who: a person at a terminal[^\n]*\n   node \S*watchdog\.js install --apply /);
  assert.doesNotMatch(r.out, /Break glass:/);
  m.program('systemctl', 'echo LoadState=loaded; echo ActiveState=active');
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
  assert.match(r.out, /Why: the folder of the Product Manager has no plugin, the release is 0\.65\.19, and no session starts from another version/);
  assert.doesNotMatch(r.out, /Break glass:/, 'the owner\'s word would not lift that');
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
  m.beads([{ id: 'g-1', status: 'in_progress', assignee: 'x@pc/builder' }, { id: 'g-2', status: 'in_progress', assignee: 'Jo Owner', updated_at: new Date(Date.now() - 5 * 864e5).toISOString() }, { id: 'g-3', status: 'in_progress', assignee: 'product-manager' }]);
  m.sessions(m.running.filter((x) => x.sessionId !== 'garden-builder'));
  const r = m.one();
  assert.match(r.out, /1 item waits for a role that does not run\.\n   Why: claimed by Builder: g-1\.\n   Next: Get the Builder running: see the roles that do not run, in this list\. Who: as said there\.\n\n/);
  assert.match(r.out, /1 item is held by somebody who is not on this team\.\n   Why: Jo Owner holds g-2; there is no sign of life from there since 5 days ago, [^\n]*\n   Next: Ask them first; release [^\n]*\n   bd -C \S*garden update g-2 /);
  assert.equal(r.out.match(/start --only/g).length, 1, 'one start command, not two');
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

test('a stop on work of no area is not said as an area called none, and a tracker that runs out of time is slow', () => {
  const m = machine();
  const bd = memBd([{ id: 'g-1', title: 'Letters arrive', status: 'open', labels: [], metadata: { story: '1' } }]);
  addRow(m.garden.root, bd, 'g-1', { type: 'row', criterion: 'letters', result: 'fail', by: 'reality-checker' });
  m.beads([...bd.beads.values()]);
  m.write(path.join(m.garden.root, '.delivery', 'goal.json'), { fields: { pause_triggers: [{ trigger: 'andon:ev-g-1-1', value: 'x' }] } });
  const r = m.one();
  assert.match(r.out, /1 failed check holds work that is in no named area\./);
  assert.doesNotMatch(r.out, /\bnone\b/);
  // bd killed at its time limit, as it is when the machine is busy
  m.program('bd', 'exec sleep 30');
  const slow = m.one().out;
  assert.match(slow, /The work tracker is slow, so what it holds was not read\.\n {3}Why: bd did not answer within 9 s \(timed out\)/);
  assert.doesNotMatch(slow, /does not answer/);
  // a server that cannot be reached answers at once, with an error of its own: that is not slow
  m.program('bd', 'echo "Error: dial tcp 127.0.0.1:1: connect: connection timed out" >&2; exit 1');
  const unreachable = m.one().out;
  assert.match(unreachable, /the work tracker does not answer\./);
  assert.doesNotMatch(unreachable, /is slow/);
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
  const at = new Date().toISOString();
  m.program('gh', `[ "$1" = run ] || { echo '[]'; exit 0; }; echo '${J([{ databaseId: 77, workflowName: 'tests', event: 'push', status: 'completed', conclusion: 'failure', headSha: 'abc', createdAt: at, updatedAt: at, url: 'https://example.invalid/runs/77' }])}'`);
  assert.match(m.one().out, /1\. No new build work may start: the build of the main branch is red\.\n   Why: tests fails on main/);
  m.program('gh', 'echo "not signed in" >&2; exit 4');
  const r = m.one();
  assert.match(r.out, /Could not read the main build, the open pull requests: GitHub gave no answer \(not signed in\)\./);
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
  assert.deepEqual(Object.keys(j.teams[0].problems[0]), ['level', 'what', 'cause', 'next', 'who', 'command', 'say']);
  assert.equal(fs.readFileSync(m.at('calls'), 'utf8').trim().split('\n').length, 1);
  assert.match(fs.readFileSync(m.at('calls'), 'utf8'), /^--readonly list /);
  for (const a of [['--what'], ['--project'], ['--project', '--json']]) { const r = m.look(...a); assert.equal(r.code, 2); assert.match(r.err, /usage: look\.js/); }
});

// every command look printed, run by a real shell in a home of its own, with each program replaced by one that prints
// what it was given
const pasted = (m, out) => out.split('\n').filter((l) => /^ {3}(node|git|bd|mv|cp|chmod|gh) |^ {3}All of it: /.test(l)).map((l) => {
  const c = l.replace(/^ {3}(All of it: )?/, '');
  const fake = ['node', 'git', 'bd', 'mv', 'cp', 'chmod', 'gh'].map((x) => `${x}() { printf '%s\\n' "$@"; }`).join('; ');
  return execFileSync('bash', ['-c', `${fake}\n${c}`], { encoding: 'utf8', env: { ...process.env, HOME: m.at('home') } }).trim().split('\n');
});

test('a printed command reaches its program with the real path, under a home folder and through a space and a quote', () => {
  const m = machine();
  const dir = m.at('home', "Jo's projects");
  fs.mkdirSync(dir);
  const root = path.join(dir, 'garden');
  fs.renameSync(m.garden.root, root);
  fs.renameSync(m.at('garden-team'), path.join(dir, 'garden-team'));
  fs.rmSync(path.join(root, '.delivery', 'watchdog', 'installed.json'));
  m.garden.git = null;
  m.beads([{ id: 'g-2', status: 'in_progress', assignee: 'Jo Owner' }]);
  const r = m.look('--project', root);
  const ran = pasted(m, r.out);
  assert.ok(ran.length >= 2, r.out);
  for (const a of ran) assert.ok(a.includes(root), `${a.join(' | ')}\n${r.out}`);
  assert.doesNotMatch(r.out, /  --project/);
  // the short form prints its own
  m.write(m.list, { teams: [root] });
  const all = m.look();
  assert.match(all.out, /All of it: /);
  for (const a of pasted(m, all.out)) assert.ok(a.includes(root), a.join(' | '));
  const L = require('./lib/look.js');
  for (const [p, want] of [["~/a b/it's", "/h/a b/it's"], ['/x y', '/x y'], ['~/plain', '/h/plain'], ['/a$b`c"', '/a$b`c"']]) assert.equal(execFileSync('bash', ['-c', `printf %s ${L.q(p)}`], { encoding: 'utf8', env: { HOME: '/h' } }), want);
});

test('a damaged list with no copy: the steps printed work one after the other; a list this user may not read is no empty one', () => {
  const m = machine();
  const HM = require('./lib/host-manager.js');
  m.write(m.list, '{"teams": [');
  const r = m.look();
  assert.match(r.out, /^Which teams are on this machine is not known\./);
  assert.match(r.out, /Next: Move the damaged file aside, then install the automatic job of each team again/);
  assert.throws(() => HM.addHostTeam(m.list, m.garden.root), /left as it is/);
  execFileSync('bash', ['-c', r.out.split('\n').find((l) => /^ {3}mv /.test(l))]);
  assert.equal(HM.addHostTeam(m.list, m.garden.root), true);
  fs.chmodSync(m.list, 0);
  const no = m.look();
  assert.match(no.out, /list of teams cannot be read\.\n   Why: this user may not read \S*host-teams\.json\.\n   Next: Make it readable again\. Who: a person at a terminal\.\n   chmod u\+rw /);
  assert.throws(() => HM.addHostTeam(m.list, '/other'), /cannot be read \(EACCES\); it was left as it is/);
  fs.chmodSync(m.list, 0o600);
  assert.deepEqual(HM.readHostTeams(m.list).teams, [m.garden.root]);
});

test('what break glass did in the last day is said; a role it keeps down is said with the hour; a damaged record is named', () => {
  const m = machine();
  const BG = require('./lib/break-glass.js');
  const env = { XDG_STATE_HOME: m.at('state') };
  const t = Date.now();
  const iso = (x) => new Date(x).toISOString();
  const o = (id, action, role, from, project = m.garden.root) => ({ type: 'open', id, action, role, project, team: 'garden', at: iso(from), ends: iso(from + 3600e3) });
  BG.append({ env }, o('bg-old', 'start', 'builder', t - 25 * 3600e3));
  BG.append({ env }, o('bg-1', 'start', 'builder', t - 2 * 3600e3));
  BG.append({ env }, { type: 'done', id: 'bg-1', try: 1 });
  BG.append({ env }, o('bg-2', 'stop', 'builder', t - 60e3));
  BG.append({ env }, o('bg-3', 'start', 'builder', t - 60e3, m.acme.root));
  BG.append({ env }, o('bg-4', 'restart', 'product-manager', t - 50e3));
  BG.append({ env }, { type: 'refused', id: 'bg-4', try: 1, how: 'left_down', after: 'down' });
  BG.append({ env }, o('bg-5', 'start', 'product-manager', t - 40e3));
  BG.append({ env }, { type: 'refused', id: 'bg-5', try: 1, after: null });
  m.sessions(m.running.filter((x) => x.sessionId !== 'garden-builder'));
  const r = m.one();
  assert.match(r.out, /\nBreak glass in the last day: started the Builder of garden at \d\d:\d\d; began to stop the Builder of garden at \d\d:\d\d, and how it ended is not recorded yet; tried to restart the Product Manager of garden at \d\d:\d\d, and left it down: it was stopped and did not start again; tried to start the Product Manager of garden at \d\d:\d\d, without success\.\n/);
  assert.match(r.out, /Why: the owner stopped it by break glass, and it stays down until \d\d:\d\d\.\n   Next: Wait until then, or the owner has it started now\./);
  assert.match(m.look().out, /   Break glass in the last day: started/);
  const file = BG.ledgerFile({ env });
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"builder"', '"tester"'));
  const damaged = m.one().out;
  assert.match(damaged, /Could not read what was done by break glass: the record of break glass is damaged/);
  assert.match(damaged, /Why: the owner stopped it by break glass, and it stays down until/, 'and his stop still holds');
  assert.doesNotMatch(damaged, /may not be holding/);
  fs.rmSync(file); fs.mkdirSync(file);
  assert.match(m.one().out, /Could not read what was done by break glass: the record of break glass cannot be read \(EISDIR[^\n]*; a stop made by break glass may not be holding\.\n/);
});

test('no start is offered that would be refused, for the roles that are down nor for a claim one of them holds', () => {
  const m = machine();
  const R = require('./lib/team-revive.js');
  const down = (...ids) => m.sessions(m.running.filter((x) => !ids.includes(x.sessionId)));
  down('garden-builder');
  m.beads([{ id: 'g-1', status: 'in_progress', assignee: 'builder' }]);
  const starts = (instance) => `${[7, 6, 5, 4, 3, 2].map((h) => J({ type: 'start', instance, at: new Date(Date.now() - h * 3600e3).toISOString(), pid: 999999 })).join('\n')}\n`;
  m.write(R.ledgerFile(m.garden.root), starts('builder'));
  let r = m.one();
  assert.match(r.out, /Who: the owner\.\n   Or the owner types this, [^\n]*\n   Break glass: start the Builder of garden\n/);
  assert.match(r.out, /1 item waits for a role that does not run/);
  assert.doesNotMatch(r.out, /start --only/);
  // one of two held back: the other is offered, and the first is not "the same way"
  down('garden-builder', 'garden-product-manager');
  r = m.one();
  assert.match(r.out, /; no start is made now for the Builder \(started 6 times in the last day[^\n]*\)\.\n   Next: Start the Product Manager\. Who:[^\n]*\n   node \S*team-revive\.js start --only product-manager /);
  // the first of them held back: the next one leads
  m.write(R.ledgerFile(m.garden.root), starts('product-manager'));
  assert.match(m.one().out, /Next: Start the Builder\. Who:[^\n]*\n   node \S*team-revive\.js start --only builder /);
  fs.rmSync(R.ledgerFile(m.garden.root));
  // its folder is gone
  down('garden-builder');
  fs.renameSync(m.garden.dirs.builder, `${m.garden.dirs.builder}.away`);
  r = m.one();
  assert.match(r.out, /Why: its role directory \S* is not on this host[^\n]*\n   Next: Mend that; a start is refused until then/);
  assert.doesNotMatch(r.out, /start --only/);
  fs.renameSync(`${m.garden.dirs.builder}.away`, m.garden.dirs.builder);
  // a folder on another version, older or newer than the release
  for (const [v, re] of [['0.65.1', /plugin 0\.65\.1, the release is[^\n]*\n   Next: Bring the team onto the release/], ['0.65.99', /plugin 0\.65\.99, which is newer than the release[^\n]*\n   Next: Wait until that version is released[^\n]*nobody may do this today/]]) {
    const o = machine({ versions: { 'garden/builder': v } });
    o.beads([{ id: 'g-1', status: 'in_progress', assignee: 'builder' }]);
    o.sessions(o.running.filter((x) => x.sessionId !== 'garden-builder'));
    const out = o.one().out;
    assert.match(out, re);
    assert.doesNotMatch(out, /start --only|every folder is on/);
  }
  // room for one more, and two are down
  down('garden-builder', 'garden-product-manager');
  const file = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  m.write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), budget: { max_roles: 9, builders_cap: 3, staleness_hours: 2, role_servers_cap: 1 } });
  m.program('ps', 'echo "1 /sbin/init"');
  assert.match(m.one().out, /the limit on role sessions leaves room for 1 more/);
});

test('what was not read is never called fine: the folder, the main build, the job, the stops, and the first line', () => {
  const m = machine();
  const { git, root } = m.garden;
  git('commit', '-q', '--allow-empty', '-m', 'a'); git('push', '-q', 'origin', 'main');
  const sha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  git('reset', '-q', '--hard', 'HEAD~1');
  fs.rmSync(path.join(root, '.git', 'objects', sha.slice(0, 2), sha.slice(2)), { force: true });
  let r = m.one();
  assert.match(r.out, /^garden shows no problem in what could be read\./);
  assert.match(r.out, /Could not read the project folder: /);
  assert.doesNotMatch(r.out, /up to date/);

  const file = path.join(m.acme.root, '.delivery', 'team', 'team.json');
  const t = JSON.parse(fs.readFileSync(file, 'utf8')); delete t.product_github;
  m.write(file, t);
  r = m.one(m.acme);
  // no repository is named: nothing to read, and nothing wrong
  assert.match(r.out, /^acme is fine\.[^]*the main build is not watched: no GitHub repository is named/);
  assert.doesNotMatch(r.out, /is not red|Could not read/);
  assert.equal(r.code, 0);
  m.sessions(m.running.filter((x) => x.sessionId !== 'acme-builder'));
  assert.match(m.one(m.acme).out, /and there is none: no item is claimed; open items alone start nobody\./);
  // no repository, and the team's own record of builds: a red one there holds the build all the same
  const andon = path.join(m.acme.root, '.delivery', 'andon');
  const red = { n: 1, prev: 'start', type: 'ci', result: 'red', workflow: 'nightly', sha: 'abc1234', by: 'delivery-lead', at: new Date().toISOString() };
  m.write(path.join(andon, 'pc.ndjson'), `${J(red)}\n`);
  r = m.one(m.acme);
  assert.match(r.out, /the build of the main branch is red\.\n   Why: nightly fails on main/);
  assert.doesNotMatch(r.out, /not watched/);
  // that record not readable: nobody can say the build is not red
  fs.chmodSync(andon, 0);
  r = m.one(m.acme);
  fs.chmodSync(andon, 0o755);
  assert.match(r.out, /Could not read the main build: andon cannot be read \(EACCES\)/);
  assert.doesNotMatch(r.out, /not watched/);

  const n = machine();
  const at = (...p) => path.join(n.garden.root, '.delivery', ...p);
  for (const d of ['watchdog', 'andon', 'warnings']) { fs.mkdirSync(at(d), { recursive: true }); fs.chmodSync(at(d), 0); }
  r = n.one();
  for (const d of ['watchdog', 'andon', 'warnings']) fs.chmodSync(at(d), 0o755);
  assert.match(r.out, /Could not read the automatic job: watchdog cannot be read \(EACCES\)/);
  assert.match(r.out, /Could not read every stop in force: andon cannot be read \(EACCES\)/);
  assert.doesNotMatch(r.out, /not installed|no stop is in force|the automatic job ran/);
  n.write(at('watchdog', 'installed.json'), '{ half');
  assert.match(n.one().out, /Why: the record of its automatic job is damaged; its last run/);
  n.write(at('watchdog', 'installed.json'), { kind: 'systemd', file: n.at('units', 'garden.service'), every_s: 900 });

  // one small problem beside parts nobody read: the first line does not say it works
  n.program('claude', 'exit 1');
  n.program('systemctl', 'exit 1');
  r = n.one();
  assert.match(r.out, /^garden has 1 problem, and 1 part could not be read, so whether it works is not known\./);
  assert.match(n.look().out, /^Not everything could be read, so whether every team on this machine works is not known\./);
});

test('why roles do not run: only what was read is given as the cause', () => {
  const m = machine();
  m.sessions(m.running.filter((x) => x.sessionId !== 'garden-builder'));
  // a pull request of the team is work in flight, one of somebody else is not
  m.program('gh', `[ "$1" = run ] && { echo '[]'; exit 0; }; echo '${J([{ number: 7, headRefName: 'team/builder-g-1' }, { number: 8, headRefName: 'mine' }])}'`);
  assert.match(m.one().out, /the automatic job starts them while work is in progress \(pull request #7\), and has not yet/);
  m.program('gh', 'echo "not signed in" >&2; exit 4');
  assert.match(m.one().out, /whether any is could not be read in full \(open pull requests of the team\)/);
  m.program('gh', 'echo "[]"');
  m.program('bd', 'echo "Error: database is corrupt" >&2; exit 1');
  const r = m.one();
  assert.match(r.out, /whether any is could not be read in full \(claimed items\)/);
  assert.doesNotMatch(r.out, /no item is claimed/);
  // the last start failed: its reason and its log, not a guess
  m.beads([{ id: 'g-1', status: 'in_progress', assignee: 'builder' }]);
  m.program('bd', `cat ${m.at('beads.json')}`);
  const at = new Date(Date.now() - 600e3).toISOString();
  m.write(require('./lib/team-revive.js').ledgerFile(m.garden.root), `${J({ type: 'start', instance: 'builder', at, pid: 999999 })}\n${J({ type: 'failed', instance: 'builder', at, start_at: at, why: 'exited within 90s of its start', log: '/x/start.log' })}\n`);
  assert.match(m.one().out, /the last start of the Builder failed: exited within 90s of its start; its log is \/x\/start\.log\.\n   Next: Read that log, then start the Builder\./);
});

test('a way back is offered only when it is one: git\'s copy is read first, and what it loses is said', () => {
  const m = machine();
  const { git, root } = m.garden;
  const goal = path.join(root, '.delivery', 'goal.json');
  m.write(goal, { fields: {} });
  git('add', '-A'); git('commit', '-q', '-m', 'goal');
  m.write(goal, '{ half');
  let r = m.one();
  assert.match(r.out, /Put back git's last copy; the damaged file is kept beside it\. What was recorded since[^\n]* the owner says again at once whether the team is paused or stopped\. Who: a person at a terminal, then the owner\.\n   cp [^\n]* && git -C \S*garden checkout HEAD -- \.delivery\/goal\.json/);
  assert.match(r.out, /Could not read every stop in force: \.delivery\/goal\.json cannot be read/);
  git('commit', '-q', '-am', 'damaged');
  r = m.one();
  assert.doesNotMatch(r.out, /checkout HEAD/);
  assert.match(r.out, /Keep a copy of the damaged file, then say again that the team is paused or stopped: that starts a new file\.[^\n]*\n   cp /);
  m.write(goal, { fields: {} });
  const team = path.join(root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(team, '<<<<<<< HEAD\n{');
  assert.match(m.one().out, /Put back git's last copy; the damaged file is kept/);
  git('commit', '-q', '-am', 'bad merge');
  r = m.one();
  assert.match(r.out, /Write it again: git's last copy is damaged too/);
  assert.doesNotMatch(r.out, /checkout HEAD/);
});

test('the way back from a damaged goal sheet works as written: the one it names takes the owner\'s stop, for its own team and for one it serves', () => {
  const log = require('./lib/operator-log.js');
  const m = machine();
  const stopDeps = { env: { DELIVERY_HOST: 'pc' }, live: () => [], ancestors: new Set(), serverOf: () => null, stop: () => true, settleMs: 0, exec: () => '', unitOf: () => null, wakeRows: () => [], wakeAlive: () => false, stopWake: () => [] };
  for (const p of [m.acme, m.garden]) {
    const goal = path.join(p.root, '.delivery', 'goal.json');
    m.write(goal, '{ half');
    const { out } = m.one(p);
    const named = /that starts a new file\.[^\n]*Who: the owner, to the Chief of Staff of (\w+)\.\n {3}(cp .*)/.exec(out);
    assert.ok(named, out);
    execFileSync('bash', ['-c', named[2]], { env: m.env, stdio: 'ignore' });
    const home = m[named[1]];
    // the owner says it to that Chief of Staff, who records it and stops the team
    const by = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: 's1', host: 'pc' };
    const tr = m.at(`${p.name}.jsonl`);
    m.write(tr, `${J({ sessionId: 's1', type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: p.name, uuid: p.name, timestamp: new Date().toISOString(), message: { role: 'user', content: 'stop the team now' } })}\n`);
    log.syncTranscript({ projectRoot: home.root, transcriptPath: tr, sessionId: 's1', instance: by.instance, role: by.role, host: 'pc', now: new Date() });
    const cite = log.listInputs(home.root, { source: 'human' }).pop().id;
    const { id } = require('./lib/operator-records.js').recordDecision({ projectRoot: home.root, cite, quote: 'stop the team now', statement: 'stop', scope: { beads: [], labels: [], initiatives: [] }, by });
    const stop = (roleId, root) => require('./goal.js').main(['stop', '--owner-record', id, ...(root === p.root ? [] : ['--project', p.root])], { who: { root, roleId, instance: roleId }, stopDeps });
    assert.equal(stop('product-manager', p.root).code, 1);
    const r = stop('chief-of-staff', home.root);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(fs.readFileSync(goal, 'utf8')).fields.pause.value, 'stopped');
    assert.doesNotMatch(m.one(p).out, /the pause cannot be read/);
  }
});

test('on a team with no Chief of Staff the way back from a damaged goal sheet is a person\'s at a terminal, and works as written', () => {
  const m = machine();
  const { root } = m.garden;
  const team = path.join(root, '.delivery', 'team', 'team.json');
  const t = JSON.parse(fs.readFileSync(team, 'utf8'));
  m.write(team, { ...t, roles: t.roles.filter((r) => r.id !== 'chief-of-staff') });
  const goal = path.join(root, '.delivery', 'goal.json');
  m.write(goal, '{ half');
  const { out } = m.one();
  const named = /Every setting in it, and any stop, is then gone, and the owner says each again\. Who: the owner, at a terminal \(this team has no Chief of Staff\)\.\n {3}(mv .*)/.exec(out);
  assert.ok(named, out);
  assert.doesNotMatch(out, /host manager|to the Chief of Staff/);
  execFileSync('bash', ['-c', named[1]], { env: m.env, stdio: 'ignore' });
  assert.equal(fs.existsSync(goal), false);
  assert.deepEqual(fs.readdirSync(path.dirname(goal)).filter((f) => f.startsWith('goal.json.')).map((f) => fs.readFileSync(path.join(path.dirname(goal), f), 'utf8')), ['{ half']);
  assert.equal(require('./lib/goal.js').mergePause(root), null);
  assert.doesNotMatch(m.one().out, /the pause cannot be read|paused by the owner/);
});

test('the Chief of Staff of another project whose team file is damaged is not "no Chief of Staff"; no program error is quoted as node words it', () => {
  const m = machine();
  m.sessions([]);
  fs.writeFileSync(path.join(m.acme.root, '.delivery', 'team', 'team.json'), '{');
  const r = m.one();
  assert.match(r.out, /whether its Chief of Staff runs is not known: the team file of acme cannot be read/);
  assert.doesNotMatch(r.out, /has no Chief of Staff/);
  const { plain } = require('./lib/look-parts.js');
  assert.equal(plain('systemctl failed: spawnSync systemctl ETIMEDOUT'), 'systemctl failed: systemctl did not answer in time');
  assert.equal(plain('Error: spawnSync /usr/bin/gh ENOENT'), 'gh is not installed here');
  m.program('systemctl', 'sleep 30');
  assert.match(m.one().out, /systemctl did not answer in time/);
});

test('a printed step that replaces or moves a file keeps the old bytes, each time it is run', () => {
  const m = machine();
  const { git, root } = m.garden;
  const kept = (file) => fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.`)).map((f) => fs.readFileSync(path.join(path.dirname(file), f), 'utf8')).sort();
  const paste = (out, re) => { const l = out.split('\n').find((x) => /^ {3}(cp|mv) /.test(x) && re.test(x)); assert.ok(l, out); execFileSync('bash', ['-c', l], { env: m.env, stdio: 'ignore' }); };
  const goal = path.join(root, '.delivery', 'goal.json');
  const team = path.join(root, '.delivery', 'team', 'team.json');
  m.write(goal, { version: 2, fields: {}, history: [] });
  git('add', '-A'); git('commit', '-q', '-m', 'goal');
  for (const [file, re] of [[goal, /goal\.json/], [team, /team\.json/], [m.list, /host-teams/]]) {
    const good = fs.readFileSync(file, 'utf8');
    for (const old of ['{ the first', '{ the second']) { fs.writeFileSync(file, old); paste(m.one().out, re); if (file === m.list) assert.equal(fs.existsSync(file), false); else assert.equal(fs.readFileSync(file, 'utf8'), good); }
    assert.deepEqual(kept(file), ['{ the first', '{ the second']);
    fs.writeFileSync(file, good);
  }
  // the team file is gone: there is nothing to keep a copy of, and the step does not speak of one
  const was = fs.readFileSync(team, 'utf8');
  fs.rmSync(team);
  const gone = m.one().out;
  assert.match(gone, /Next: Put back git's last copy\. Who: a person at a terminal\.\n   git -C \S*garden checkout HEAD -- \.delivery\/team\/team\.json/);
  assert.doesNotMatch(gone, /is kept beside it|mktemp/);
  fs.writeFileSync(team, was);
  // git holds no good copy of the goal sheet: only the copy is made
  fs.writeFileSync(goal, '{ third'); git('commit', '-q', '-am', 'x');
  paste(m.one().out, /goal\.json/);
  assert.ok(kept(goal).includes('{ third'));
});

test('a damaged install record is not "no plugin", and no upgrade is offered for it; an empty answer of bd is no empty tracker', () => {
  const m = machine();
  const f = path.join(m.config, 'plugins', 'installed_plugins.json');
  const good = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, '{');
  m.sessions(m.running.filter((x) => x.sessionId !== 'garden-builder'));
  const AU = require('./lib/auto-upgrade.js');
  m.write(AU.stampFile(m.env, m.at('home')), { lookedAt: new Date().toISOString(), lastResult: 'failed', failures: 3 });
  const r = m.one();
  assert.match(r.out, /Could not read the plugin versions: the plugin install record cannot be read/);
  assert.match(r.out, /1 of 2 roles does not run: Builder\.\n   Why: the plugin install record cannot be read[^\n]*\n   Next: It needs a repair, and no command makes one\. Who: nobody may do this today/);
  assert.doesNotMatch(r.out, /no plugin|upgrade-teams|start --only/);
  assert.match(r.out, /Next: The plugin install record needs a repair first, and no command makes one\. Who: nobody may do this today/);
  fs.writeFileSync(f, good);
  const file = path.join(m.garden.root, '.delivery', 'team', 'team.json');
  m.write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), permission_mode: 'bypassPermissions' });
  assert.match(m.one().out, /Why: the team file newly lets every role work without asking[^\n]*\n   Next: Apply it, or take that line out of the team file\. Who: a person at a terminal\.\n   node \S*upgrade-teams/);
  m.program('bd', 'exit 0');
  assert.match(m.one().out, /the work tracker does not answer\.\n   Why: bd gave an empty answer/);
});

test('help: the installed command prints the one answer, and --json carries it', () => {
  const m = machine();
  const fine = m.look('--answer', '--project', m.garden.root);
  assert.equal(fine.code, 0);
  assert.match(fine.out, /^I found nothing wrong in what I could read\.\nRead: /);
  m.sessions([]);
  const down = m.look('--answer', '--project', m.garden.root);
  assert.equal(down.code, 1);
  assert.match(down.out, /^(Do this one thing|A session of the team does this)\.\ngarden: /);
  assert.equal(down.out.split('\n').filter((l) => l.startsWith('Next: ')).length, 1, down.out);
  const j = JSON.parse(m.look('--json', '--project', m.garden.root).out);
  assert.ok(['do', 'session'].includes(j.answer.kind));
  assert.equal(j.answerText, undefined);
});
