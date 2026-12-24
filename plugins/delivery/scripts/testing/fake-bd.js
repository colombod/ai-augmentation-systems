#!/usr/bin/env node
// scripts/testing/fake-bd.js — a fake `bd` for tests. Backed by the JSON file named in
// BD_FAKE_STORE. Implements only what materialise and the hooks use. Never used in production.
const fs = require('fs');

// BD_FAKE_STORE=beads-dir: the store is fake-store.json in BEADS_DIR, so each project reads its own
// (a command that reads several projects sets BEADS_DIR per project); with none, in .beads where it runs, as bd finds it
const storePath = process.env.BD_FAKE_STORE === 'beads-dir' ? require('path').join(process.env.BEADS_DIR || '.beads', 'fake-store.json') : process.env.BD_FAKE_STORE;
if (!storePath) { process.stderr.write('fake-bd: BD_FAKE_STORE not set\n'); process.exit(2); }

function load() {
  if (!fs.existsSync(storePath)) return { issues: {}, deps: [] };
  return JSON.parse(fs.readFileSync(storePath, 'utf8'));
}
function save(s) { fs.writeFileSync(storePath, JSON.stringify(s, null, 2)); }

// flags of real bd that take no value, so the word after one is an id
const BOOLEAN = new Set(['claim', 'no-inherit-labels', 'json', 'all', 'silent', 'force', 'quiet']);
function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || BOOLEAN.has(key)) { flags[key] = true; continue; }
      if (key === 'add-label' || key === 'remove-label' || key === 'unset-metadata') { (flags[key] = flags[key] || []).push(next); } else { flags[key] = next; }
      i++;
    } else if (a === '-p' || a === '-t' || a === '-l' || a === '-d' || a === '-a' || a === '-s') {
      const map = { '-p': 'priority', '-t': 'type', '-l': 'labels', '-d': 'description', '-a': 'assignee', '-s': 'status' };
      flags[map[a]] = argv[i + 1]; i++;
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

// Mirror real bd's per-issue JSON shape: issue_type (not type), labels/metadata/parent/notes only when set.
function view(b) {
  const { type, labels, metadata, parent, notes, ...rest } = b;
  const v = { ...rest, issue_type: type };
  if (parent) v.parent = parent;
  if (labels && labels.length) v.labels = labels;
  if (metadata && Object.keys(metadata).length) v.metadata = metadata;
  if (notes) v.notes = notes;
  return v;
}

// Where a git+file:// remote keeps the database a push publishes (inside the bare repo); null for other URLs.
function remoteStore(url) {
  const m = /^git\+file:\/\/(.+)$/.exec(url || '');
  return m && fs.existsSync(m[1]) ? require('path').join(m[1], 'fake-dolt-store.json') : null;
}

function out(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`); }

// BD_FAKE_DELAY_MS: each call takes this long, as the real one does on a busy host; BD_FAKE_CALLS: a file that gets a line for each
if (process.env.BD_FAKE_CALLS) fs.appendFileSync(process.env.BD_FAKE_CALLS, `${process.argv.slice(2).join(' ')}\n`);
if (process.env.BD_FAKE_DELAY_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.BD_FAKE_DELAY_MS));

const [cmd, ...rest] = process.argv.slice(2);
const { pos, flags } = parse(rest);
const s = load();

// as bd 1.1.2 places the id it is given: the whole id, then the tracker's prefix with it, then the one id it is a part of,
// past the tracker's prefix, or past the last dash of an id with another. The store's prefix is the tracker's, else the first id's.
// Null when it is none, and bd's own words when it fits several
function placed(id) {
  if (!id || s.issues[id]) return id;
  const ids = Object.keys(s.issues);
  const prefix = `${s.prefix || (ids[0] || '').split('-')[0]}-`;
  if (s.issues[prefix + id]) return prefix + id;
  const part = id.startsWith(prefix) ? id.slice(prefix.length) : id;
  const past = (x) => x.slice(x.startsWith(prefix) ? prefix.length : x.lastIndexOf('-') + 1);
  const whole = ids.find((x) => past(x) === part);
  if (whole) return whole;
  const hits = part ? ids.filter((x) => past(x).includes(part)) : [];
  if (hits.length > 1) process.stderr.write(`Error fetching ${id}: ambiguous ID "${id}" matches ${hits.length} issues: [${hits.join(' ')}]\nUse more characters to disambiguate\n`);
  return hits.length === 1 ? hits[0] : null;
}

switch (cmd) {
  case 'where': process.exit(fs.existsSync(storePath) ? 0 : 1); // a tracker is there
  case 'show': {
    const id = pos[0] || flags.id;
    const b = s.issues[placed(id)];
    // real bd's words for an unknown id: lib/bd.js tells a missing bead from a failed read by them
    if (!b) { process.stderr.write(`Error fetching ${id}: no issue found matching "${id}"\n`); process.exit(1); }
    if (flags.json) out([view(b)]); else process.stdout.write(`${b.id}: ${b.title}\n`);
    break;
  }
  case 'create': {
    // as real bd: a child's id is its parent's with a number, and it takes the parent's labels
    const up = flags.parent ? s.issues[flags.parent] : null;
    let id = flags.id;
    if (!id && up) { let n = 1; while (s.issues[`${flags.parent}.${n}`]) n++; id = `${flags.parent}.${n}`; }
    if (!id) { process.stderr.write('fake-bd: --id required in tests\n'); process.exit(2); }
    if (flags.parent && flags.id) { process.stderr.write('fake-bd: cannot specify both --id and --parent flags\n'); process.exit(1); }
    // Test-time guard only: real bd silently overwrites an existing id (title replaced, metadata wiped).
    if (s.issues[id]) { process.stderr.write(`fake-bd: issue ${id} already exists\n`); process.exit(1); }
    const title = flags.title || pos[0] || '';
    s.issues[id] = {
      id, title, status: 'open', type: flags.type || 'task', parent: flags.parent || null,
      labels: [...new Set([...(flags.labels ? String(flags.labels).split(',') : []), ...(up && !flags['no-inherit-labels'] ? up.labels || [] : [])])],
      metadata: flags.metadata ? JSON.parse(flags.metadata) : {},
      notes: flags.notes || '', priority: flags.priority !== undefined ? Number(String(flags.priority).replace(/^P/, '')) : 2,
      description: flags.description || '', assignee: '', updated_at: new Date().toISOString(),
    };
    save(s);
    process.stdout.write(`${id}\n`);
    break;
  }
  case 'assign': // short for update <id> --assignee <name>
  case 'update': {
    if (cmd === 'assign') { flags.assignee = pos[1]; pos.length = 1; }
    if (flags.metadata !== undefined && (flags['set-metadata'] || flags['unset-metadata'])) { process.stderr.write('Error: cannot combine --metadata with --set-metadata or --unset-metadata\n'); process.exit(1); }
    // as bd 1.1.2 does with several ids: each is tried, and the exit is 1 only when none was updated
    let updated = 0;
    for (const id of pos.length ? pos : [undefined]) {
      const b = s.issues[placed(id)];
      if (!b) { process.stderr.write(`fake-bd: no such issue ${id}\n`); continue; }
      const me = process.env.BEADS_ACTOR || 'fake';
      if (flags.claim && b.assignee && b.assignee !== me) { process.stderr.write(`Error claiming ${id}: issue already claimed by ${b.assignee}\n`); continue; }
      if (flags.title) b.title = flags.title;
      if (flags.parent !== undefined) b.parent = flags.parent || null;
      if (flags['add-label']) for (const l of flags['add-label']) if (!b.labels.includes(l)) b.labels.push(l);
      if (flags['remove-label']) b.labels = b.labels.filter((l) => !flags['remove-label'].includes(l));
      // as bd 1.1.2 does: --metadata sets the keys it names and keeps the others; a value is replaced whole
      if (flags.metadata) b.metadata = { ...b.metadata, ...JSON.parse(flags.metadata) };
      for (const k of flags['unset-metadata'] || []) delete b.metadata[k];
      if (flags['append-notes']) b.notes = b.notes ? `${b.notes}\n${flags['append-notes']}` : flags['append-notes'];
      if (flags.status) b.status = flags.status;
    if (b.status === 'in_progress' || flags.claim) b.started_at = b.started_at || new Date().toISOString();
      if (flags.assignee !== undefined) b.assignee = flags.assignee;
      if (flags.claim) { b.assignee = me; b.status = 'in_progress'; }
      b.updated_at = new Date().toISOString();
      updated++;
      process.stdout.write(`updated ${id}\n`);
    }
    save(s);
    if (!updated) process.exitCode = 1;
    break;
  }
  case 'dep': {
    const sub = pos[0];
    if (sub === 'add') {
      const id = pos[1];
      const blockedBy = flags['blocked-by'] || flags['depends-on'] || pos[2];
      if (!s.issues[id] || !s.issues[blockedBy]) { process.stderr.write('fake-bd: unknown issue in dep\n'); process.exit(1); }
      // Mirror real bd: reject a dep whose blocker already (transitively) waits on id, whatever the status.
      const seen = new Set();
      const stack = [blockedBy];
      while (stack.length) {
        const cur = stack.pop();
        if (cur === id) { process.stderr.write('Error: adding dependency would create a cycle\n'); process.exit(1); }
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const d of s.deps) if (d.id === cur) stack.push(d.blocked_by);
      }
      if (!s.deps.some((d) => d.id === id && d.blocked_by === blockedBy)) s.deps.push({ id, blocked_by: blockedBy });
      save(s);
      process.stdout.write('ok\n');
    } else if (sub === 'remove' || sub === 'rm') {
      // real bd: `dep remove <id> <blocker>` (positional only); removing an absent dep exits 0.
      const id = pos[1];
      const blockedBy = pos[2];
      if (flags['blocked-by']) { process.stderr.write('Error: unknown flag: --blocked-by\n'); process.exit(1); }
      if (!id || !blockedBy) { process.stderr.write('fake-bd: dep remove <id> <blocker>\n'); process.exit(1); }
      s.deps = s.deps.filter((d) => !(d.id === id && d.blocked_by === blockedBy));
      save(s);
      process.stdout.write('ok\n');
    } else if (sub === 'list') {
      const id = pos[1];
      const rows = s.deps.filter((d) => d.id === id && s.issues[d.blocked_by])
        .map((d) => ({ ...view(s.issues[d.blocked_by]), dependency_type: 'blocks' }));
      const par = s.issues[id] && s.issues[id].parent;
      if (par && s.issues[par]) rows.push({ ...view(s.issues[par]), dependency_type: 'parent-child' });
      out(rows);
    } else { process.stderr.write('fake-bd: unknown dep subcommand\n'); process.exit(2); }
    break;
  }
  case 'list': {
    let items = Object.values(s.issues);
    if (!flags.all) items = items.filter((b) => b.status !== 'closed');
    if (flags.label) items = items.filter((b) => b.labels.includes(flags.label));
    if (flags.assignee) items = items.filter((b) => b.assignee === flags.assignee);
    if (flags.status) items = items.filter((b) => b.status === flags.status);
    if (flags.json) out(items.map(view)); else for (const b of items) process.stdout.write(`${b.id}: ${b.title}\n`);
    break;
  }
  case 'close': {
    const id = pos[0];
    const b = s.issues[placed(id)];
    if (!b) { process.stderr.write(`fake-bd: no such issue ${id}\n`); process.exit(1); }
    b.status = 'closed'; b.close_reason = flags.reason || ''; b.updated_at = new Date().toISOString();
    save(s);
    process.stdout.write(`closed ${id}\n`);
    break;
  }
  case 'dolt': {
    // The database "exists" when .beads/fake-config.json does (fake init and bootstrap write it).
    // `dolt remote list --json` prints what real bd 1.1.2 prints: [] or [{name, url, ...}].
    // BD_FAKE_DOLT_REMOTES overrides the list verbatim ("fail" makes it fail); BD_FAKE_PUSH=fail
    // makes `dolt push` fail; a push with no remote fails as real bd does.
    const cfgPath = require('path').join(process.cwd(), '.beads', 'fake-config.json');
    const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : null;
    const sub = `${pos[0]} ${pos[1] || ''}`.trim();
    if (sub === 'remote list') {
      const raw = process.env.BD_FAKE_DOLT_REMOTES;
      if (raw === 'fail') { process.stderr.write('fake-bd: dolt remote list failed\n'); process.exit(1); }
      process.stdout.write(`${raw || JSON.stringify((cfg && cfg.remotes) || [])}\n`);
    } else if (sub === 'remote add') {
      if (!cfg) { process.stderr.write('Error: no beads database found\n'); process.exit(1); }
      cfg.remotes = [...(cfg.remotes || []), { name: pos[2], url: pos[3], status: 'ok' }];
      fs.writeFileSync(cfgPath, JSON.stringify(cfg));
      // real bd persists the remote as sync.remote in .beads/config.yaml
      fs.appendFileSync(require('path').join(process.cwd(), '.beads', 'config.yaml'), `sync.remote: "${pos[3]}"\n`);
      process.stdout.write(`Added remote ${pos[2]}\n`);
    } else if (sub === 'push') {
      if (process.env.BD_FAKE_PUSH === 'fail') { process.stderr.write('fake-bd: push refused\n'); process.exit(1); }
      if (process.env.BD_FAKE_PUSH === '403') { process.stderr.write('error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403\n'); process.exit(1); }
      if (!cfg || !(cfg.remotes || []).length) { process.stderr.write('Error: no remote configured\n'); process.exit(1); }
      cfg.pushes = (cfg.pushes || 0) + 1;
      fs.writeFileSync(cfgPath, JSON.stringify(cfg));
      // a git+file:// remote keeps the pushed database, so a second clone's bootstrap can fetch it
      const dest = remoteStore(cfg.remotes[0].url);
      if (dest) fs.writeFileSync(dest, JSON.stringify(s));
      process.stdout.write('Push complete.\n');
    } else { process.stderr.write('fake-bd: unknown dolt subcommand\n'); process.exit(2); }
    break;
  }
  case 'stats': {
    if (!fs.existsSync(require('path').join(process.cwd(), '.beads', 'fake-config.json'))) { process.stderr.write('Error: no beads database found\n'); process.exit(1); }
    process.stdout.write(`Total issues: ${Object.keys(s.issues).length}\n`);
    break;
  }
  case 'bootstrap': {
    // a fresh clone fetching the team's database; BD_FAKE_BOOTSTRAP=fail when the remote has none
    if (process.env.BD_FAKE_BOOTSTRAP === 'fail') { process.stderr.write('fake-bd: nothing to bootstrap from\n'); process.exit(1); }
    const dir = require('path').join(process.cwd(), '.beads');
    fs.mkdirSync(dir, { recursive: true });
    const origin = require('child_process').spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
    const src = origin.status === 0 ? remoteStore(`git+file://${origin.stdout.trim()}`) : null;
    if (src && fs.existsSync(src)) save(JSON.parse(fs.readFileSync(src, 'utf8')));
    fs.writeFileSync(require('path').join(dir, 'fake-config.json'), JSON.stringify({ prefix: null, bootstrapped: true, remotes: [{ name: 'origin', url: 'git+file:///fake-origin', status: 'ok' }] }));
    process.stdout.write('Synced database\n');
    break;
  }
  case 'import': {
    // `import <file>`: one issue per JSONL line, upserted by id, as real bd does; its `dependencies`
    // ({issue_id, depends_on_id}) become blocked-by pairs. Keeping an existing issue's edits is start.js's job, not the tool's.
    const file = pos[0] || flags.input || flags.i;
    if (!file || !fs.existsSync(file)) { process.stderr.write(`fake-bd: no such file ${file}\n`); process.exit(1); }
    let n = 0;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const o = JSON.parse(line);
      // upsert, as real bd does: an id already held is overwritten with the file's fields
      s.deps = s.deps.filter((d) => d.id !== o.id);
      s.issues[o.id] = { id: o.id, title: o.title || '', status: o.status || 'open', type: o.issue_type || 'task', parent: null, labels: o.labels || [], metadata: o.metadata || {}, notes: o.notes || '', priority: o.priority === undefined ? 2 : o.priority, description: o.description || '', assignee: o.assignee || '', updated_at: new Date().toISOString() };
      for (const d of o.dependencies || []) s.deps.push({ id: d.issue_id || o.id, blocked_by: d.depends_on_id });
      n++;
    }
    save(s);
    process.stdout.write(`Imported ${n} issues\n`);
    break;
  }
  case 'prime': process.stdout.write('fake-bd prime\n'); break;
  case 'version': process.stdout.write('bd version 0.0.0-fake\n'); break;
  case 'init': {
    // what start.js relies on: a .beads directory in the working directory
    const dir = require('path').join(process.cwd(), '.beads');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(require('path').join(dir, 'fake-config.json'), JSON.stringify({ prefix: flags.prefix || null, skipAgents: flags['skip-agents'] === true }));
    // real bd also writes an ignore file of its own and starts a log it appends to on every close
    fs.writeFileSync(require('path').join(dir, '.gitignore'), '*.db\n');
    fs.writeFileSync(require('path').join(dir, 'interactions.jsonl'), '{"id":"int-1"}\n');
    process.stdout.write(`fake-bd init ${flags.prefix || ''}\n`);
    break;
  }
  case 'ready': {
    const blocked = new Set(s.deps.filter((d) => s.issues[d.blocked_by] && s.issues[d.blocked_by].status !== 'closed').map((d) => d.id));
    const items = Object.values(s.issues).filter((b) => b.status === 'open' && !blocked.has(b.id));
    if (flags.json) out(items.map(view)); else for (const b of items) process.stdout.write(`${b.id}: ${b.title}\n`);
    break;
  }
  default:
    process.stderr.write(`fake-bd: unknown command ${cmd}\n`);
    process.exit(2);
}
