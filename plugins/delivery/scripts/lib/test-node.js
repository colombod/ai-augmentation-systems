// scripts/lib/test-node.js — the Node a builder's run before the push is made on (scripts/check.js): the major version the
// product's GitHub workflow names, so that what passes here is not told otherwise there by another version.
//
// Read as text from .github/workflows: `node-version` as written, a list, a matrix or a .nvmrc file. The workflows that
// run the test command count; where none names it, every one that runs for a pull request. A product whose tests start no
// Node, and one whose workflows name no version, get no answer, and nothing about their run changes.
// The Node is looked for, in order: the one first in PATH; <state>/delivery/node; the folders of common version managers.
// Each is asked for its version, since a folder's name is only a name. Nothing is ever downloaded.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checksDir } = require('./run-queue.js');

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { return ''; } };
const names = (dir) => { try { return fs.readdirSync(dir); } catch (err) { return []; } };
const VERSION = /^v?(\d{1,3})(?:\.[\dx*]+){0,2}$/;

// the values of `<key>:` in a workflow, on its line or as the list under it
function valuesOf(lines, key) {
  const out = [];
  lines.forEach((l, i) => {
    const m = /^(\s*)(?:-\s+)?["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(l);
    if (!m || m[2] !== key) return;
    if (m[3]) { out.push(...(/\$\{\{/.test(m[3]) ? [m[3]] : m[3].split(/[[\],\s]+/))); return; }
    for (let k = i + 1; k < lines.length; k++) { const x = /^\s*-\s+([^:]+)$/.exec(lines[k]); if (!x) break; out.push(x[1]); }
  });
  return out.map((v) => v.replace(/["']/g, '').trim()).filter(Boolean);
}
// `with: { node-version: 24 }` as the lines it stands for
function opened(line) {
  const m = /^(\s*)((?:-\s+)?(?:["']?[\w-]+["']?\s*:\s*)?)\{(?!\{)(.*)\}\s*$/.exec(line);
  return m ? [`${m[1]}${m[2]}`, ...m[3].split(/,(?![^[]*\])(?![^{]*\})/).flatMap((x) => opened(`${m[1]}  ${x.trim()}`))] : [line];
}
function majorsIn(dir, text) {
  const lines = text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd()).filter(Boolean).flatMap(opened);
  const said = valuesOf(lines, 'node-version').flatMap((v) => { const m = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/.exec(v); return m ? valuesOf(lines, m[1]) : [v]; });
  for (const f of valuesOf(lines, 'node-version-file')) if (/(?:^|\/)\.(?:nvmrc|node-version)$/.test(f) && !f.split('/').includes('..')) said.push(read(path.join(dir, f)).trim());
  return said.map((v) => Number((VERSION.exec(v) || [])[1])).filter(Boolean);
}

// the major versions GitHub tests this product on, highest first; [] when that is not known or it is no Node product
function wantedOf(dir, command) {
  if (!/\b(?:node|npm|npx|pnpm|yarn)\b/.test(command) && !/"test"\s*:/.test(read(path.join(dir, 'package.json')))) return [];
  const at = path.join(dir, '.github', 'workflows');
  const all = names(at).filter((f) => /\.ya?ml$/.test(f)).map((f) => read(path.join(at, f)));
  const pulls = all.filter((t) => /\bpull_request\b/.test(t));
  const some = pulls.length ? pulls : all.filter((t) => /\bpush\b/.test(t));
  const own = some.filter((t) => t.includes(command.split('&&').pop().trim()));
  return [...new Set((own.length ? own : some).flatMap((t) => majorsIn(dir, t)))].sort((a, b) => b - a);
}

// where a Node may be kept, by the folder that holds one folder for each version
function places(env) {
  const home = env.HOME || os.homedir();
  const h = (...p) => path.join(home, ...p);
  return [path.join(checksDir(env), '..', 'node'), path.join(env.NVM_DIR || h('.nvm'), 'versions', 'node'), ...[env.FNM_DIR, h('.local', 'share', 'fnm'), h('.fnm')].filter(Boolean).map((d) => path.join(d, 'node-versions')),
    path.join(env.VOLTA_HOME || h('.volta'), 'tools', 'image', 'node'), path.join(env.ASDF_DATA_DIR || h('.asdf'), 'installs', 'nodejs'), path.join(env.MISE_DATA_DIR || h('.local', 'share', 'mise'), 'installs', 'node'),
    h('.nodenv', 'versions'), path.join(env.N_PREFIX || '/usr/local', 'n', 'versions', 'node')];
}

// null when wanted is empty, else { ran, github, same, note, env, bin, show }: the version the run is made on, those GitHub
// names, whether it is one of them, what has to be said of it, the run's environment, the folder of the
// Node chosen, and the one a sealed run needs to see
// cwd: a folder with no settings of the product's in it, where a version manager's stand-in for node reads none
function pick(wanted, { env, cwd, spawn, platform = process.platform }) {
  if (!wanted.length) return null;
  const bare = { ...env };
  delete bare.NODE_OPTIONS; // what it preloads may not be there, and a Node that cannot start says no version
  const ask = (node) => {
    const r = spawn(node, ['-p', 'JSON.stringify([process.versions.node, process.execPath])'], { cwd, env: bare, encoding: 'utf8', timeout: 10e3 });
    try { const [version, file] = JSON.parse(r.stdout); return { version, bin: path.dirname(fs.realpathSync(file)) }; } catch (err) { return null; }
  };
  const major = (n) => Number(String(n.version).split('.')[0]);
  const right = (n) => Boolean(n) && wanted.includes(major(n));
  const first = ask('node');
  let found = right(first) ? first : null;
  for (const dir of found || platform === 'win32' ? [] : places(env)) {
    const parts = (f) => (/(\d+)(?:\.(\d+)\.(\d+))?/.exec(f) || []).slice(1).map((x) => Number(x) || 0);
    const newer = (a, b) => { const [x, y] = [parts(a), parts(b)]; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; };
    for (const f of names(dir).filter((x) => wanted.includes(parts(x)[0])).sort(newer)) {
      const node = [['bin', 'node'], ['installation', 'bin', 'node']].map((p) => path.join(dir, f, ...p)).find((p) => fs.existsSync(p));
      const n = node && ask(node);
      if (right(n)) { found = n; break; }
    }
    if (found) break;
  }
  const list = (v) => v.join(', ');
  if (!found) {
    return { ran: first ? first.version : null, github: wanted, same: false, env, show: null,
      note: `this run was made on ${first ? `Node ${first.version}` : 'no known Node'} and GitHub tests on Node ${list(wanted)}, so the result there can differ. Put a Node ${wanted[0]} from nodejs.org, unpacked, in ${path.join(checksDir(env), '..', 'node')} and run it again.` };
  }
  const rest = wanted.filter((v) => v !== major(found));
  // the whole install, since npm lies beside bin; never a home folder or what holds programs of every kind
  const up = path.dirname(found.bin);
  let home = env.HOME || os.homedir();
  try { home = fs.realpathSync(home); } catch (err) { /* as it is written */ }
  const whole = path.basename(found.bin) === 'bin' && !`${home}/`.startsWith(`${up === '/' ? '' : up}/`) && up !== path.join(home, '.local');
  return { ran: found.version, github: wanted, same: true, bin: found.bin, note: rest.length ? `GitHub also tests on Node ${list(rest)}; this run was made on Node ${found.version} alone.` : null,
    env: { ...env, PATH: `${found.bin}${path.delimiter}${env.PATH || ''}` }, show: whole ? up : found.bin };
}

module.exports = { wantedOf, pick };
