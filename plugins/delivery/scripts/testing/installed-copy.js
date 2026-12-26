#!/usr/bin/env node
// The plugin as a machine installs it: a copy of every file of its folder, nothing above it, laid out as Claude
// Code's cache, and the whole suite run from that copy. What passes only in the repository is found before a merge.
// Run sealed: run-tests.js --installed. As a module it makes the copy; as a command it also runs and reports.
//
// Output. Only this file writes to stdout: what a test prints is dropped, so no line of the suite's can be read as
// a result. One line per test (file, name, outcome, reason), then one result line, which a run cut short never prints.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_ROOT = path.join(__dirname, '..', '..');
const SKIPS = path.join('scripts', 'testing', 'installed-skips.json');
const LINE = 'installed-copy:';

const git = (cwd, args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return r.status === 0 ? r.stdout : ''; };
// the folder's files: what git holds or would add, and where there is no checkout (an install) all there is
function filesOf(root) {
  const listed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  if (listed.length) return listed.filter((f) => fs.existsSync(path.join(root, f)));
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else out.push(p);
    }
  })('');
  return out;
}

// -> { base: the temporary directory that holds it, dest: the copy of the plugin's folder }
function installedCopy(root = PLUGIN_ROOT) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-'));
  const dest = path.join(base, '.claude', 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', version);
  for (const f of filesOf(root)) {
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
    fs.cpSync(path.join(root, f), path.join(dest, f), { verbatimSymlinks: true });
  }
  return { base, dest };
}

// The skipped tests against the list kept in the repository. Each entry stands for one skip; one marked "either" may
// also run (a tool the machine may or may not have). -> what differs, as lines
function skipDifferences(skipped, ran, list) {
  const key = (t) => `${t.file}\0${t.name}`;
  const count = (all) => all.reduce((m, t) => m.set(key(t), (m.get(key(t)) || 0) + 1), new Map());
  const listed = count(list);
  const either = new Set(list.filter((t) => t.either).map(key));
  const seen = count(skipped);
  const passed = new Set(ran.map(key));
  const said = (k) => k.split('\0').map((s) => JSON.stringify(s)).join(' ');
  const out = [];
  for (const [k, n] of seen) if (n > (listed.get(k) || 0)) out.push(`skipped and not on the list: ${said(k)}`);
  for (const [k, n] of listed) if (n > (seen.get(k) || 0) && !(either.has(k) && passed.has(k))) out.push(`on the list and not skipped: ${said(k)}`);
  return out;
}

async function runInstalled(root = PLUGIN_ROOT, write = (s) => process.stdout.write(`${s}\n`)) {
  const { run } = require('node:test');
  const commit = git(root, ['rev-parse', 'HEAD']).trim() || 'unknown';
  const { base, dest } = installedCopy(root);
  const files = require('./run-tests.js').testFiles(root).map((f) => path.relative(root, f));
  const skipped = [];
  const ran = [];
  let failed = 0;
  const done = (d, ok) => {
    const at = d.file ? path.resolve(d.file) : null;
    const file = at ? path.relative(real, at) : '';
    const own = at && path.resolve(d.name) === at; // the entry node adds for a file: it says the file did not load
    const suite = d.details && d.details.type === 'suite';
    const skip = d.skip !== undefined ? d.skip : d.todo;
    if (own && ok) return;
    if (suite && ok && skip === undefined) return;
    const t = { file, name: own ? '(the file)' : d.name };
    const why = skip !== undefined ? `skipped ${JSON.stringify(skip === true ? '' : String(skip))}` : ok ? 'passed' : 'failed';
    write(`${LINE} test ${JSON.stringify(t.file)} ${JSON.stringify(t.name)} ${why}`);
    if (skip !== undefined) skipped.push(t);
    else if (!own) ran.push(t);
    if (!ok && d.todo === undefined) {
      failed += 1;
      const e = d.details.error;
      for (const l of String((e && e.cause && e.cause.stack) || (e && e.message) || e).split('\n').slice(0, 30)) write(`${LINE}   | ${l}`);
    }
  };
  const real = fs.realpathSync(dest);
  process.chdir(real);
  delete process.env.NODE_TEST_CONTEXT; // the copy's files report to this run, not to one above it
  try {
    const events = run({ files: files.map((f) => path.join(real, f)).filter((f) => fs.existsSync(f)), concurrency: true });
    events.on('test:pass', (d) => done(d, true));
    events.on('test:fail', (d) => done(d, false));
    for await (const event of events) void event; // drained; the listeners above do the reading
    let list = [];
    try { list = JSON.parse(fs.readFileSync(path.join(real, SKIPS), 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    const has = new Set(ran.map((t) => t.file));
    const missing = files.filter((f) => !has.has(f));
    const differ = skipDifferences(skipped, ran, list);
    for (const f of missing) write(`${LINE} no test ran in ${JSON.stringify(f)}`);
    for (const d of differ) write(`${LINE} ${d}`);
    write(`${LINE} result files=${files.length} missing=${missing.length} failed=${failed} unlisted-skips=${differ.length} commit=${commit}`);
    return missing.length || failed || differ.length ? 1 : 0;
  } finally {
    process.chdir(os.tmpdir());
    fs.rmSync(base, { recursive: true, force: true });
  }
}

module.exports = { installedCopy, filesOf, skipDifferences, runInstalled };

if (require.main === module) {
  // as a command it runs the suite, so only inside what run-tests.js sealed, or what the owner recorded as unsealed
  const R = require('./run-tests.js');
  const no = process.env.DELIVERY_UNSEALED_TEST_RUN ? null : R.sealProblem({ sealActive: process.env.DELIVERY_SEAL_ACTIVE }) || R.networkProblem();
  if (no) { process.stderr.write(`installed-copy: refused: not a sealed run (${no}). Run run-tests.js --installed. Nothing was run.\n`); process.exitCode = 2; } else runInstalled(process.argv[2] ? path.resolve(process.argv[2]) : PLUGIN_ROOT).then((code) => { process.exitCode = code; });
}
