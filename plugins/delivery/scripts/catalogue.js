#!/usr/bin/env node
// scripts/catalogue.js — the feature catalogue review: every feature, the code only it reaches, the
// code it shares and with which features, and which features stand alone. The owner's ask (2026-11-27):
// a periodic look at the whole catalogue, where a feature with no shared code and no shared sub-feature
// is suspect: it went in for a reason that may no longer hold. Everything comes from a script reading one
// commit: the map's file links (lib/codemap.js, text patterns, not syntax trees), the names agents,
// skills, commands and roles are called by, and git history. Nothing is estimated or retired here.
//   catalogue.js [--repo <dir>] [--at <ref>] [--json]
// Exit codes: 0 done; 1 the repository or commit cannot be read; 2 usage.
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('./lib/codemap.js');
const F = require('./lib/features.js');

const USAGE = 'usage: catalogue.js [--repo <dir>] [--at <ref>] [--json]';

// the commit's history of `files`: { sha, date, subject } of the oldest or newest commit, or null
function commitOf(repo, sha, files, oldest) {
  const r = spawnSync('git', ['log', ...(oldest ? ['--diff-filter=A'] : ['-1']), '--format=%h%x09%as%x09%s', sha, '--', ...files.map((f) => `:(top,literal)${f}`)], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
  const lines = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  const line = oldest ? lines[lines.length - 1] : lines[0];
  if (!line) return null;
  const [commit, date, ...subject] = line.split('\t');
  return { sha: commit, date, subject: subject.join('\t') };
}

// Some features are called by name, not by file: a skill dispatches an agent as `plugin:name`. The
// names a derived feature answers to; a bare name only when hyphenated and not a plugin's own name, so
// neither a word such as "map" nor a mention of the plugin counts as a use of the feature.
const BY_NAME = ['skill', 'agent', 'command', 'role'];
function namesOf(f, plugins) {
  if (f.source !== 'derived' || !BY_NAME.includes(f.kind)) return [];
  const parts = f.id.split(':');
  const name = parts[parts.length - 1];
  return [...(parts.length > 1 ? [`${parts[0]}:${name}`] : []), ...(name.includes('-') && !plugins.has(name) ? [name] : [])];
}
const naming = (names) => new RegExp(`(?<![\\w-])(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`);

// Pure but for `history(files, oldest)`. A feature shares with another when both walk to the same code
// file, or when one walks to a file the other starts from (a sub-feature). A document both merely name
// is not shared code.
function catalogue(map, feats, history = () => null) {
  const live = feats.filter((f) => f.anchors.length).map((f) => ({ f, files: new Set(C.reach(map, f.anchors).keys()) }));
  const code = (p) => C.langOf(p) !== 'doc';
  const users = new Map();
  for (const { files } of live) for (const p of files) users.set(p, (users.get(p) || 0) + 1);
  // which features' files name which other feature: pairs, read both ways below
  const named = new Map(live.map((a) => [a.f.id, new Set()]));
  const plugins = new Set(live.filter((a) => a.f.source === 'derived' && a.f.id.includes(':')).map((a) => a.f.id.split(':')[0]));
  for (const a of live) {
    const names = namesOf(a.f, plugins);
    if (!names.length) continue;
    const re = naming(names);
    const files = new Set(Object.keys(map.texts || {}).filter((p) => !a.f.anchors.includes(p) && re.test(map.texts[p])));
    if (!files.size) continue;
    for (const b of live) {
      if (a === b || ![...files].some((p) => b.files.has(p))) continue;
      named.get(a.f.id).add(b.f.id);
      named.get(b.f.id).add(a.f.id);
    }
  }
  const rows = live.map((a) => {
    const mine = [...a.files].filter(code);
    const sharesWith = [];
    const subFeatures = [];
    for (const b of live) {
      if (a === b) continue;
      const both = mine.filter((p) => b.files.has(p)).length;
      const linked = b.f.anchors.some((p) => a.files.has(p)) || a.f.anchors.some((p) => b.files.has(p));
      if (both) sharesWith.push({ id: b.f.id, files: both });
      if (linked) subFeatures.push(b.f.id);
    }
    const own = mine.filter((p) => users.get(p) === 1).sort();
    return {
      id: a.f.id, name: a.f.name || a.f.id, kind: a.f.kind, anchors: a.f.anchors,
      ownCode: own, sharedCode: mine.length - own.length,
      sharesWith: sharesWith.sort((x, y) => y.files - x.files || x.id.localeCompare(y.id)), subFeatures: subFeatures.sort(),
      namedWith: [...named.get(a.f.id)].sort(),
      standsAlone: !sharesWith.length && !subFeatures.length && !named.get(a.f.id).size,
      added: history(a.f.anchors, true), lastChanged: history([...new Set([...a.f.anchors, ...own])], false),
    };
  });
  // the review reads suspects first, then the least connected, oldest change first
  const ties = (r) => new Set([...r.sharesWith.map((s) => s.id), ...r.subFeatures, ...r.namedWith]).size;
  rows.sort((x, y) => Number(y.standsAlone) - Number(x.standsAlone) || ties(x) - ties(y)
    || String((x.lastChanged || {}).date || '').localeCompare(String((y.lastChanged || {}).date || '')) || x.id.localeCompare(y.id));
  return { sha: map.sha, features: rows, withoutCode: feats.filter((f) => !f.anchors.length).map((f) => f.id).sort(), blind: map.blind.length, files: map.files.length };
}

const said = (c) => (c ? `${c.date} ${c.sha} ${c.subject}` : 'not found in history');

function report(r) {
  const alone = r.features.filter((x) => x.standsAlone);
  const out = [`Feature catalogue at ${r.sha}: ${r.features.length} features with code, ${alone.length} standing alone (no shared code, no sub-feature, no use by name)`];
  for (const x of r.features) {
    out.push('', `${x.standsAlone ? 'ALONE ' : ''}${x.id} (${x.kind})`,
      `  code only it reaches: ${x.ownCode.length}; shared code: ${x.sharedCode}`,
      `  shares code with: ${x.sharesWith.length ? `${x.sharesWith.slice(0, 5).map((s) => `${s.id} (${s.files})`).join(', ')}${x.sharesWith.length > 5 ? ` and ${x.sharesWith.length - 5} more` : ''}` : 'none'}`,
      `  linked features: ${x.subFeatures.length ? `${x.subFeatures.slice(0, 5).join(', ')}${x.subFeatures.length > 5 ? ` and ${x.subFeatures.length - 5} more` : ''}` : 'none'}`,
      `  tied by name: ${x.namedWith.length ? `${x.namedWith.slice(0, 5).join(', ')}${x.namedWith.length > 5 ? ` and ${x.namedWith.length - 5} more` : ''}` : 'none'}`,
      `  added: ${said(x.added)}`,
      `  last changed (its own files): ${said(x.lastChanged)}`);
  }
  if (r.withoutCode.length) out.push('', `No code at this commit: ${r.withoutCode.join(', ')}`);
  out.push('', `Blind spots: ${r.blind} of ${r.files} files are read by no rule (map.js blind); sharing through them is not seen. Links are found by text patterns, not by parsing code: one can be missed or false.`,
    'This shows structure, not use: standing alone is a question to put to the owner, never a reason to delete. Before retiring: map.js retire <id>, evidence of use, and the owner\'s recorded decision.');
  return out.join('\n');
}

function main(argv, { write = (s) => process.stdout.write(s) } = {}) {
  const o = { repo: process.cwd(), at: 'HEAD', json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') o.json = true;
    else if ((argv[i] === '--repo' || argv[i] === '--at') && argv[i + 1] !== undefined) o[argv[i].slice(2)] = argv[++i];
    else { write(`catalogue.js: unknown or incomplete option ${argv[i]}\n${USAGE}\n`); return 2; }
  }
  const repo = path.resolve(o.repo);
  let r;
  try {
    const map = C.buildMap(repo, o.at);
    r = catalogue(map, F.featuresOf(map), (files, oldest) => commitOf(repo, map.sha, files, oldest));
  } catch (err) { write(`catalogue.js: refused: ${String(err.message).split('\n')[0]}\n`); return 1; }
  write(`${o.json ? JSON.stringify(r) : report(r)}\n`);
  return 0;
}

module.exports = { catalogue, report, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
