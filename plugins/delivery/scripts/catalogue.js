#!/usr/bin/env node
// scripts/catalogue.js — the feature catalogue review: every feature, the code only it reaches, the
// code it shares and with which features, and the features for which no link was found. The owner's ask
// (2026-11-27): a periodic look at the whole catalogue, where a feature with no shared code and no shared
// sub-feature is suspect: it went in for a reason that may no longer hold. Everything comes from a script
// reading one commit: the map's file links (lib/codemap.js, text patterns, not syntax trees), the names
// skills, agents, commands and roles are called by, and git history. It says what it could not check,
// estimates nothing and retires nothing.
//   catalogue.js [--repo <dir>] [--at <ref>] [--json]
// Exit codes: 0 done; 1 the repository or commit cannot be read; 2 usage.
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('./lib/codemap.js');
const F = require('./lib/features.js');

const USAGE = 'usage: catalogue.js [--repo <dir>] [--at <ref>] [--json]';
const BATCH = 400; // paths per git call, within a command line on any system

function log(repo, args, files) {
  const r = spawnSync('git', ['log', '--format=%ct%x09%h%x09%as%x09%s', ...args, '--', ...files.map((f) => `:(top,literal)${f}`)], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error('git log failed');
  return r.stdout.split('\n').filter(Boolean).map((line) => { const [time, sha, date, ...subject] = line.split('\t'); return { time: Number(time), sha, date, subject: subject.join('\t') }; });
}

// the commit's history of `files`: the one that added the oldest of them (following renames), or the
// newest that changed any: { sha, date, subject }, null when there is none, { unread } when it cannot
// be known
function commitOf(repo, sha, files, oldest, shallow) {
  if (oldest && shallow) return { unread: 'the history is shallow' };
  try {
    const found = [];
    if (oldest) {
      for (const f of files.slice(0, 20)) {
        let rows = log(repo, ['--follow', '--diff-filter=A', sha], [f]);
        if (!rows.length) rows = log(repo, ['--follow', sha], [f]); // added in a merge
        if (rows.length) found.push(rows[rows.length - 1]);
      }
    } else {
      for (let i = 0; i < files.length; i += BATCH) found.push(...log(repo, ['-1', sha], files.slice(i, i + BATCH)));
    }
    found.sort((a, b) => (oldest ? a.time - b.time : b.time - a.time));
    if (!found.length) return null;
    const { time, ...commit } = found[0];
    return commit;
  } catch (err) { return { unread: 'git could not read it' }; }
}

// Some features are called by name, not by file: a skill dispatches an agent as `plugin:name`, a person
// types `/name`. The patterns a derived feature answers to. A bare name only when hyphenated and not a
// plugin's own name, so neither a word such as "map" nor a mention of the plugin counts.
const BY_NAME = ['skill', 'agent', 'command', 'role'];
const quote = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function namesOf(f, plugins) {
  if (f.source !== 'derived' || !BY_NAME.includes(f.kind)) return null;
  const parts = f.id.split(':');
  const name = parts[parts.length - 1];
  const plugin = parts.length > 1 ? parts[0].split('@')[0] : ''; // same-named plugins are told apart by @folder
  const out = [];
  if (plugin) out.push(`(?<![\\w-])${quote(`${plugin}:${name}`)}(?![\\w-])`);
  if (name.includes('-') && !plugins.has(name)) out.push(`(?<![\\w-])${quote(name)}(?![\\w-])`);
  if (f.kind === 'command' || f.kind === 'skill') out.push(`(?<![\\w./-])/${quote(name)}(?![\\w/-]|\\.\\w)`);
  return out.length ? out : null;
}

// local imports the map did not follow: a link may be missing wherever there is one
const LOCAL = /^(?:\.{1,2}(?:\/|\.|\w)|\.$|@\/|~\/|#)/;
function unfollowed(map, file) {
  const lang = C.langOf(file);
  const text = (map.texts || {})[file];
  if (!lang || lang === 'doc' || lang === 'conf' || typeof text !== 'string') return 0;
  const linked = new Set((map.edges.get(file) || []).map((e) => e.line));
  const refs = C.references(file, text, lang).filter((r) => r.kind !== 'mention' && r.kind !== 'path' && LOCAL.test(r.spec));
  // the map keeps one link per target, at its first line: the same spec again further down was followed
  const followed = new Set(refs.filter((r) => linked.has(r.line)).map((r) => r.spec));
  return new Set(refs.filter((r) => !followed.has(r.spec)).map((r) => `${r.line} ${r.spec}`)).size;
}
const TEST_FILE = /(?:^|\/)(?:tests?|testing|__tests__|spec)\/|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/;

// Pure but for `history(files, oldest)`. A feature shares with another when both walk to the same code
// file, or when one walks to a file the other starts from (a sub-feature). A document both merely name
// is not shared code.
function catalogue(map, feats, history = () => null) {
  const live = feats.filter((f) => f.anchors.length).map((f) => ({ f, files: new Set(C.reach(map, f.anchors).keys()) }));
  const code = (p) => C.langOf(p) !== 'doc';
  const users = new Map();
  for (const { files } of live) for (const p of files) users.set(p, (users.get(p) || 0) + 1);
  // which features' files name which other feature (pairs, read both ways below), and who else names it
  const named = new Map(live.map((a) => [a.f.id, new Set()]));
  const elsewhere = new Map();
  const searched = new Set();
  const plugins = new Set(live.filter((a) => a.f.source === 'derived' && a.f.id.includes(':')).map((a) => a.f.id.split(':')[0].split('@')[0]));
  for (const a of live) {
    const names = namesOf(a.f, plugins);
    if (!names) continue;
    searched.add(a.f.id);
    const re = new RegExp(names.join('|'));
    for (const p of Object.keys(map.texts || {})) {
      if (a.f.anchors.includes(p) || !re.test(map.texts[p])) continue;
      const by = live.filter((b) => b !== a && b.files.has(p));
      if (!by.length && !a.files.has(p)) { if (!elsewhere.has(a.f.id)) elsewhere.set(a.f.id, []); elsewhere.get(a.f.id).push(p); }
      for (const b of by) { named.get(a.f.id).add(b.f.id); named.get(b.f.id).add(a.f.id); }
    }
  }
  // languages where the product has an import nobody followed: a feature in one may be used unseen
  const gaps = new Map();
  let notFollowed = 0;
  for (const p of map.analysed) {
    if (TEST_FILE.test(p)) continue;
    const n = unfollowed(map, p);
    if (n) { notFollowed += n; gaps.set(C.langOf(p), (gaps.get(C.langOf(p)) || 0) + n); }
  }
  const analysed = new Set(map.analysed);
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
    const noLink = !sharesWith.length && !subFeatures.length && !named.get(a.f.id).size;
    const unclear = [];
    if (a.f.anchors.some((p) => !analysed.has(p))) unclear.push('a starting file the map cannot read');
    for (const lang of new Set(mine.map((p) => C.langOf(p)))) {
      if (gaps.has(lang)) unclear.push(`${gaps.get(lang)} local import(s) in ${lang} files were not followed`);
      if (lang === 'rs') unclear.push('Rust use declarations are not read');
    }
    return {
      id: a.f.id, name: a.f.name || a.f.id, kind: a.f.kind, anchors: a.f.anchors,
      ownCode: own, sharedCode: mine.length - own.length,
      sharesWith: sharesWith.sort((x, y) => y.files - x.files || x.id.localeCompare(y.id)), subFeatures: subFeatures.sort(),
      namedWith: [...named.get(a.f.id)].sort(), namesSearched: searched.has(a.f.id), namedElsewhere: (elsewhere.get(a.f.id) || []).sort(),
      noLinkFound: noLink, unclear: noLink ? unclear : [],
      added: history(a.f.anchors, true), lastChanged: history([...new Set([...a.f.anchors, ...own])], false),
    };
  });
  // the review reads suspects first (those fully checked before the unclear), then the least connected,
  // oldest change first
  const rank = (r) => (r.noLinkFound ? (r.unclear.length ? 1 : 0) : 2);
  const ties = (r) => new Set([...r.sharesWith.map((s) => s.id), ...r.subFeatures, ...r.namedWith]).size;
  rows.sort((x, y) => rank(x) - rank(y) || ties(x) - ties(y)
    || String((x.lastChanged || {}).date || '').localeCompare(String((y.lastChanged || {}).date || '')) || x.id.localeCompare(y.id));
  return { sha: map.sha, features: rows, withoutCode: feats.filter((f) => !f.anchors.length).map((f) => f.id).sort(), blind: map.blind.length, files: map.files.length, notFollowed };
}

const said = (c) => (!c ? 'not found in history' : c.unread ? `not known (${c.unread})` : `${c.date} ${c.sha} ${c.subject}`);
const few = (list) => (list.length ? `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}` : 'none');

function report(r) {
  const suspects = r.features.filter((x) => x.noLinkFound && !x.unclear.length).length;
  const unclear = r.features.filter((x) => x.noLinkFound && x.unclear.length).length;
  const out = [`Feature catalogue at ${r.sha}: ${r.features.length} features with code; no link found for ${suspects}, and ${unclear} more are unclear (shared code, sub-features and names were looked for)`];
  for (const x of r.features) {
    const mark = !x.noLinkFound ? '' : x.unclear.length ? 'UNCLEAR ' : 'NO LINK FOUND ';
    out.push('', `${mark}${x.id} (${x.kind})`,
      ...(x.unclear.length ? [`  cannot tell: ${x.unclear.join('; ')}`] : []),
      `  code only it reaches: ${x.ownCode.length}; shared code: ${x.sharedCode}`,
      `  shares code with: ${few(x.sharesWith.map((s) => `${s.id} (${s.files})`))}`,
      `  linked features: ${few(x.subFeatures)}`,
      `  tied by name: ${x.namesSearched || x.namedWith.length ? few(x.namedWith) : 'none; its own name is not searched for (only skills, agents, commands and roles)'}`,
      ...(x.namedElsewhere.length ? [`  also named outside any feature (check): ${few(x.namedElsewhere)}`] : []),
      `  added: ${said(x.added)}`,
      `  last changed (starting files and code only it reaches): ${said(x.lastChanged)}`);
  }
  if (r.withoutCode.length) out.push('', `No code at this commit: ${r.withoutCode.join(', ')}`);
  out.push('', `Blind spots: ${r.blind} of ${r.files} files are read by no rule (map.js blind), and ${r.notFollowed} local import(s) were not followed. Links are found by text patterns, not by parsing code: one can be missed or false.`,
    'This shows structure, not use: no link found is a question to put to the owner, never a reason to delete. Before retiring: map.js retire <id>, evidence of use, and the owner\'s recorded decision.');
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
    const shallow = String(spawnSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: repo, encoding: 'utf8' }).stdout).trim() === 'true';
    r = catalogue(map, F.featuresOf(map), (files, oldest) => commitOf(repo, map.sha, files, oldest, shallow));
  } catch (err) { write(`catalogue.js: refused: ${String(err.message).split('\n')[0]}\n`); return 1; }
  write(`${o.json ? JSON.stringify(r) : report(r)}\n`);
  return 0;
}

module.exports = { catalogue, report, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
