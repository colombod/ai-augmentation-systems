// scripts/lib/capability-edits.js — who holds a file of a capability that is taken out, and which lines would have to be
// edited, for lib/capability-retire.js. The rule is the Product Manager's: a use holds a file only when it is running code
// of something that stays. The capability's own files and tests do not, and a text or a test that only names the file does
// not either: that is a line to edit. A plan, a story, a review or the glossary (W.isRecord) is told once, as a mention.
//
// A name is taken as this file's where its path says so, where no other file has that name, or where it stands in a list of
// its neighbours (`bread` beside `milk` and `eggs`, three skills). Else it is a word that may be another thing:
// counted and said beside the file, and not told as a user.
const path = require('path');
const C = require('./codemap.js');
const N = require('./code-names.js');
const S = require('./services.js');
const W = require('./named-by.js');
const { ASSET } = require('./feature-checks.js');

const uniq = (l) => [...new Set(l)];
// a text whose name has no ending, in capitals: NOTICE and LICENSE by the list the feature checks keep, and others of that
// kind. With an ending the ending says what it is: license.js is code
const isNotice = (f) => /(^|\/)[A-Z][A-Z\d_-]*$/.test(f) && (ASSET.test(f) || /(^|\/)(?:README|CHANGELOG|HISTORY|COPYING|COPYRIGHT|LICENCE|AUTHORS|CONTRIBUTORS|MAINTAINERS|CONTRIBUTING|CODEOWNERS|CREDITS|THANKS|INSTALL|NEWS|TODO|VERSION)$/.test(f));
// a file that builds or installs the product, though it ends as a text does
const isBuild = (f) => /(^|\/)(?:CMakeLists|(?:[\w.-]*[-_.])?(?:requirements|constraints)(?:[-_.][\w.-]*)?)\.txt$/i.test(f);
const isDoc = (f) => !isBuild(f) && (isNotice(f) || (C.langOf(f) === 'doc' && !/\.(?:html?|mdx)$/i.test(f)) || /\.adoc$/i.test(f)); // a web page runs what it loads
// a file without an ending whose first line says what runs it is code, whatever it is called: INSTALL with #!/bin/sh
const isScript = (map, f) => !path.posix.extname(f) && W.textOf(map, f).startsWith('#!');
const isText = (map, f) => isDoc(f) && !isScript(map, f);
const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$|(^|\/)(?:test_[^/]*|[^/]*_test)\.\w+$/;
// a settings file that some program runs commands from; any other JSON is a list, read by code that is judged itself
const RUN_LIST = /(^|\/)(?:package\.json|hooks\.json|settings(?:\.local)?\.json|\.mcp\.json|\.claude-plugin\/[^/]*\.json|(?:tasks|launch|crontab|vercel)\.json)$/;
// a file whose own name says nothing: it is called by its folder, as a skill is
const FOLDERS = /^(?:SKILL\.md|README(?:\.\w+)?|index\.\w+|__init__\.py|__main__\.py|mod\.rs)$/;
const esc = (s) => s.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&');

// a file with nothing to run, by its ending, or by its whole name where it has none (.gitignore)
const isAsset = (f) => ASSET.test(path.posix.extname(f) ? `x${path.posix.extname(f)}` : /(^|\/)\.[^/]*$/.test(f) ? f : '');

// What stays and runs: code, a script, a compose or a unit file, a page of a framework, anything no rule here reads. A
// text, a test, a log and a list kept as JSON do not run by themselves
const runs = (map, f, isTest) => !isTest(f) && !TEST_NAME.test(f) && !isText(map, f) && !W.isRegister(f) && (!/\.jsonc?$/.test(f) || RUN_LIST.test(f)) && (isBuild(f) || isScript(map, f) || !isAsset(f)) && !/\.(?:jsonl|snap)$/i.test(f);

// the unbroken path around text[a, b): { run, at }, without what a variable stands for
function pathAt(text, a, b) {
  let i = a; let k = b; const ok = /[\w@.\/-]/;
  while (i > 0 && ok.test(text[i - 1])) i--;
  while (k < text.length && ok.test(text[k])) k++;
  return text.slice(i, k).replace(/[./]+$/, '');
}

// The key a value stands under in a file of settings (JSON, YAML, TOML), through the lists it is in: "keywords": ["bread"]
function keyOf(file, text, index) {
  const from = text.lastIndexOf('\n', index - 1) + 1;
  if (/\.jsonc?$/.test(file)) {
    const m = N.mask(text).code; let i = index; while (i > 0 && m[i - 1] === '\u0001') i--;
    // from the string itself, and from each list it stands in: a colon before it, or the bracket that opens what holds it
    for (i--; i > 0;) {
      const colon = /:\s*$/.exec(m.slice(0, i)); if (colon) { const k = /"((?:[^"\\]|\\.)*)"\s*$/.exec(text.slice(0, colon.index)); return k ? k[1] : null; }
      let d = 0; for (i--; i >= 0; i--) if (/[\]}]/.test(m[i])) d++; else if (/[[{]/.test(m[i]) && !d--) break;
      if (m[i] !== '[') return null; // a key itself, or the top
    }
    return null;
  }
  if (!/\.(?:ya?ml|toml)$/.test(file)) return null;
  const KEY = /^\s*(?:-\s+)?["']?([\w.-]+)["']?\s*[:=](?=\s|["'[{|>]|$)/; const here = KEY.exec(text.slice(from, index)); if (here) return here[1];
  const deep = (l) => l.search(/\S/); const lines = text.slice(0, from).split('\n').slice(0, -1); const mine = deep(text.slice(from));
  for (const l of lines.reverse()) if (l.trim() && (deep(l) < mine || (deep(l) === mine && /^\s*-\s/.test(text.slice(from)) && !/^\s*-/.test(l)))) { const k = KEY.exec(l); return k ? k[1] : null; }
  return null;
}
// what such a file says to people, or to a search: no program opens a file by it
const SAYS = /^(?:keywords?|categor(?:y|ies)|classifiers|topics|tags|labels?|name|display-?name|title|summary|(?:short|long)?-?_?description|author|license|homepage|repository)$/i;
// what a program finds a file by though it is a bare word: "agent": "baker", as in the head of a text
const CALLS = /^(?:agents?|skills?|commands?|run|cmd|exec|script|entrypoint|main|uses)$/i;
const isSettings = (f) => /\.(?:jsonc?|ya?ml|toml)$/.test(f);
// Whether a name in a file of settings can be a use of a file: never where it is told to people; a bare word only under a
// key that calls by name; else a path, a name with its ending or a command (x: one place, means: what meaning says of it)
function usedBySettings(map, x, means) {
  if (!isSettings(x.file)) return true;
  const text = W.textOf(map, x.file); const key = keyOf(x.file, text, x.index); if (key && SAYS.test(key)) return false;
  return x.whole || means === 'path' || /[\w-]:$/.test(text.slice(0, x.index)) || Boolean(key && CALLS.test(key));
}

// Tells of one place where a file's name stands whether it means the file: 'path' or 'name' where it does, null where the word may
// be another thing, false where it is another file
function meaning(map) {
  const bases = new Map(); const ends = new Map(); const kids = new Map(); const put = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  const forms = (f) => { const l = [f]; const e = path.posix.extname(f); if (e && path.posix.basename(f) !== e) l.push(f.slice(0, -e.length)); if (/^\.[cm]?tsx?$/.test(e)) l.push(f.slice(0, -e.length) + e.replace('t', 'j').replace('x', '')); if (FOLDERS.test(path.posix.basename(f))) l.push(path.posix.dirname(f)); return l; };
  for (const f of map.files) {
    for (const g of forms(f)) { put(bases, path.posix.basename(g), f); put(ends, g, f); }
    const p = f.split('/'); for (let i = 1; i < p.length; i++) put(kids, p.slice(0, i).join('/'), p[i].replace(/(?!^)\.\w+$/, ''));
  }
  const tails = (run) => { const last = path.posix.basename(run); return [...(bases.get(last) || [])].filter((f) => forms(f).some((g) => g === run || g.endsWith(`/${run}`))); };
  const plugins = map.pluginRoots.map((r) => { try { return [r, JSON.parse(map.texts[path.posix.join(r, '.claude-plugin/plugin.json')]).name]; } catch (err) { return [r, null]; } });
  return (f, x) => {
    const text = W.textOf(map, x.file); const base = path.posix.basename(f); const folder = FOLDERS.test(base);
    const called = folder ? path.posix.dirname(f) : f; const word = path.posix.basename(called).replace(folder ? /$^/ : /(?!^)\.\w+$/, '');
    const run = pathAt(text, x.index, x.index + word.length); const whole = x.whole && !folder;
    if (run.includes('/')) {
      if (/^\.\.?\//.test(run)) { const to = ends.get(path.posix.join(path.posix.dirname(x.file), run)); if (to) return to.has(f) ? 'path' : false; }
      const tail = run.replace(/^(?:\.{0,2}\/)+/, '');
      if (tail.includes('/')) { const to = tails(tail); if (to.length) return to.includes(f) ? 'path' : false; if (!whole) return null; }
    }
    // a skill, an agent or a command of a plugin, by the plugin's name: /shop:report
    const before = /([\w-]+):$/.exec(text.slice(Math.max(0, x.index - 60), x.index));
    if (before) for (const [r, name] of plugins) if (name === before[1] && !/[\w-]/.test(text[x.index + word.length] || '') && (r === '' || f.startsWith(`${r}/`)) && /^(?:skills\/[^/]+\/SKILL\.md|(?:agents|commands)\/.*\.md)$/.test(f.slice(r ? r.length + 1 : 0))) return 'name';
    // a piece of a path put together, 'bread', 'SKILL.md': it is a folder there, and the file is what the path says
    const piece = whole ? null : /^['"`]\s*,\s*['"`]([\w@.-]+)['"`]/.exec(text.slice(x.index + word.length, x.index + word.length + 120));
    if (piece) { const to = tails(`${word}/${piece[1]}`); if (to.length) return to.includes(f) ? 'path' : false; }
    if (whole) return (bases.get(path.posix.basename(f)) || new Set([f])).size === 1 ? 'name' : 'several';
    // a word on its own, marked as a name, beside two of its neighbours marked so too
    const marked = (w) => new RegExp(`(?:(['"\`])${esc(w)}\\1|(?<=[{,]\\s*)${esc(w)}(?=\\s*:))`);
    const from = text.lastIndexOf('\n', x.index) + 1; const to = text.indexOf('\n', x.index); const line = text.slice(from, to < 0 ? undefined : to).slice(0, 4000);
    if (!marked(word).test(line)) return null;
    if (/[a-z0-9][-_][a-z0-9]|[a-z][A-Z]/.test(word)) return 'name'; // no common word is written so
    // a keyword, or a word of a description, is a word
    if (isSettings(x.file) && SAYS.test(keyOf(x.file, text, x.index) || '')) return null;
    const near = [...(kids.get(path.posix.dirname(called)) || [])].filter((w) => w !== word && w.length > 2 && marked(w).test(line));
    return near.length > 1 || (/\.jsonc?$/.test(x.file) && !W.isRecord(x.file) && new RegExp(`["']${esc(word)}["']`).test(line)) ? 'name' : null;
  };
}

// Where a name stands in code: 'comment', 'path' (a string that is nothing but a path, or a command that starts it),
// 'words' (a string that tells of it) or 'code'
function standing(map, look, file, index) {
  if (C.langOf(file) !== 'js' || map.texts[file] === undefined) {
    const text = W.textOf(map, file); const line = text.slice(text.lastIndexOf('\n', index) + 1, index);
    return /^\s*(?:#(?!!)|\/\/|\*|--|<!--)/.test(line) ? 'comment' : 'code';
  }
  const text = map.texts[file]; const { code, ok } = look.mask(file); if (!ok) return 'code';
  if (code[index] !== '\u0001') return /\s/.test(code[index]) ? 'comment' : 'code';
  let a = index; let b = index; while (code[a - 1] === '\u0001') a--; while (code[b] === '\u0001') b++;
  const s = text.slice(a, b);
  return !/\s/.test(s.trim()) || /(?:^|[\s"'`;&|(])(?:node|bun|deno|bash|sh|zsh|python3?|ruby|php|exec|source|npx)\s+(?:-\S+\s+)*\S*$/.test(s.slice(0, index - a)) || (/^\S*\s/.test(text.slice(index, b)) && /^[\w@./-]*$/.test(s.slice(0, index - a))) ? 'path' : 'words';
}

// whether the string that holds a name at text[index] is that name alone, with or without its ending: lib('print')
function quoted(text, index, base) {
  let a = index; while (/[\w@./-]/.test(text[a - 1] || '')) a--;
  const m = /^(['"`])([\w@./-]*)\1/.exec(text.slice(a - 1, a + 300)); if (!m) return false;
  const said = path.posix.basename(m[2]); return said === base || said === base.replace(/(?!^)\.\w+$/, '');
}

// whether a name at text[index], on line n of code, may be started there: a program is started (spawn(...), execFile(...),
// run('node', ...)) on a line near it, or the name is kept in a variable or a field, from where it may be
const STARTS = /(?<![\w$])(?:\w*spawn\w*|exec\w*|fork|run\w*)\s*\(|\bprocess\.execPath\b|(['"])node\1/i;
const starts = (map, file, n, index) => {
  const text = map.texts[file] || ''; if (STARTS.test(text.split('\n').slice(Math.max(0, n - 5), n + 4).join('\n'))) return true;
  // what stands before the string, without a join(...) it is an argument of and the entries of a list before it
  const before = text.slice(text.lastIndexOf('\n', index) + 1, index).replace(/['"`][\w@./-]*$/, '').replace(/[\w$.]*(?:join|resolve)\((?:[^()]|\([^()]*\))*$/, '').replace(/(?:['"`][^'"`]*['"`]\s*,\s*)+$/, '');
  return /(?:(?<![=!<>])=|=>|:|\[)\s*$/.test(before);
};

// Whether a name in any other .txt may be there for a program, as a list of sources is: a path or a name with its ending
// that no sentence stands around. A sentence has two words of its own on the line, outside the brackets of a call and
// after no command or option. In doubt it is there for a program
function isListed(map, file, x) {
  if (!/\.txt$/i.test(file) || isBuild(file) || !x.whole) return false;
  const text = W.textOf(map, file); const from = text.lastIndexOf('\n', x.index - 1) + 1; const to = text.indexOf('\n', x.index); const line = text.slice(from, to < 0 ? undefined : to);
  if (/^\s*(?:#|\/\/)/.test(line)) return false;
  if (/^\s*(?:\$\s+)?(?:-{1,2}[a-z]|(?:node|bun|deno|bash|sh|python3?|ruby|php|cc|gcc|clang|g\+\+|make|include|source)\s)/i.test(line)) return true;
  if (/(?:^|[^\w])[\w.]+\([^()]*$/.test(text.slice(Math.max(0, x.index - 4000), x.index)) && /^[^()]*\)/.test(text.slice(x.index, x.index + 4000))) return true;
  return line.split(/\s+/).filter((w) => /^[("'`]*\p{L}[\p{L}'’-]*[)"'`.,:;!?]*$/u.test(w)).length < 2;
}

// whether a name in any other JSON is there to be started: "run": "node report.js"
function isCommand(map, file, index) {
  if (!/\.jsonc?$/.test(file) || RUN_LIST.test(file) || W.isRecord(file) || W.isRegister(file)) return false;
  const text = W.textOf(map, file); const line = text.slice(text.lastIndexOf('\n', index) + 1, index);
  return /"(?:run|command|cmd|exec|script|entrypoint)"\s*:\s*\[?[^{}[\]]*$/i.test(line) || /(?:^|[\s"&|;(])(?:node|bun|deno|bash|sh|python3?|ruby|php)\s+[\w@./-]*$/.test(line);
}

// The files that the head of a text names (between its first two ---): a role's `composes: agents/x.md`, an agent's
// `skills: a, b`, a hook's command. Programs read these and open the file: Map(file -> [{ file, line }])
const NOT_FILES = /^(?:name|description|argument-hint|allowed-tools|tools|disallowedTools)$/;
function headed(map) {
  const out = new Map(); const has = new Set(map.files);
  for (const f of map.files) {
    const t = map.texts[f]; if (!isDoc(f) || !t || !/^---\r?\n/.test(t) || W.isRecord(f)) continue;
    const lines = t.split(/\r?\n/); const end = lines.indexOf('---', 1); let k = null;
    const roots = [path.posix.dirname(f), ...map.pluginRoots.filter((r) => r === '' || f.startsWith(`${r}/`)), ''];
    for (let i = 1; i < end; i++) {
      const m = /^([\w-]+):(.*)$/.exec(lines[i]); if (m) k = m[1]; if (!k || NOT_FILES.test(k)) continue;
      for (const w of (m ? m[2] : lines[i]).replaceAll('${CLAUDE_PLUGIN_ROOT}/', '').split(/[\s,'"`()[\]{}]+/)) {
        const word = w.replace(/^\.\//, ''); if (!word) continue;
        const l = word.includes('/') || /\.\w+$/.test(word) ? roots.map((r) => path.posix.join(r, word)) : /^skills?$/.test(k) ? roots.map((r) => path.posix.join(r, 'skills', word.replace(/^.*:/, ''), 'SKILL.md')) : /^agents?$/.test(k) ? roots.map((r) => path.posix.join(r, 'agents', `${word.replace(/^.*:/, '')}.md`)) : [];
        const to = l.find((g) => has.has(g) && g !== f); if (to) { if (!out.has(to)) out.set(to, []); out.get(to).push({ file: f, line: i + 1 }); }
      }
    }
  }
  return out;
}

// A text an agent works from: a role, an agent, a skill, a command, and what they send it to
const isPrompt = (f) => isDoc(f) && !W.isRecord(f) && (/(^|\/)(?:roles|agents|skills|commands|references)\//.test(f) || /(^|\/)(?:CLAUDE|AGENTS)(?:\.local)?\.md$/.test(f));
// whether line n of such a text sends the agent to file f, and to do what: 'run', 'start' or 'read'; null where it does not
function tells(map, file, n, f) {
  if (!isPrompt(file)) return null;
  const line = W.textOf(map, file).split('\n')[n - 1] || ''; const base = path.posix.basename(f);
  if (/(^|\/)skills\/[^/]+\/SKILL\.md$/.test(f)) return new RegExp(`(?:/|[\\w-]+:|skill[^.]{0,20}[\`'"*]*)${esc(path.posix.basename(path.posix.dirname(f)))}(?![\\w-])|(?<![\\w-])${esc(path.posix.basename(path.posix.dirname(f)))}[\`'"*]* skill`, 'i').test(line) ? 'run' : null;
  if (/(^|\/)agents\/[^/]+\.md$/.test(f)) return 'start';
  if (!isDoc(f) && C.langOf(f)) return new RegExp(`(?:\\bnode\\b|\\brun\\b|\`|/)[^\`]*${esc(base)}`, 'i').test(line) ? 'run' : null;
  return isDoc(f) ? 'read' : null;
}

// ---- the lines to edit ----

// the lines of a test, or of any code, that go on using what line n gives a name to: const x = read('it.md')
function follows(lines, n) {
  const m = /^(\s*)(?:const|let|var)\s+([\w$]+)\s*=/.exec(lines[n - 1] || ''); if (!m) return [];
  const out = []; const uses = new RegExp(`(?<![\\w$.])${m[2].replace(/\$/g, '\\$')}(?![\\w$])`);
  if (!m[1]) return [];
  for (let k = n; k < lines.length; k++) { const l = lines[k]; if (l.trim() && l.search(/\S/) < m[1].length) break; if (uses.test(l)) out.push(k + 1); }
  return out;
}
const heading = (l) => { const m = /^(#{1,6})\s/.exec(l || ''); return m ? m[1].length : 0; };
// the last line of the section a heading opens
function sectionEnd(lines, n) {
  const d = heading(lines[n - 1]); let k = n; while (k < lines.length && !(heading(lines[k]) && heading(lines[k]) <= d)) k++;
  while (k > n && !lines[k - 1].trim()) k--;
  return k;
}
const NEAR = 8; // in one section of a text, lines this close are one place to edit
// [{ line, end, why }] in order, with places that touch, or stand near one another in a text, as one
function places(lines, l, doc) {
  const out = [];
  for (const x of [...l].sort((a, b) => a.line - b.line || b.end - a.end)) {
    const p = out[out.length - 1];
    const apart = p && x.line > p.end + 1 && (!doc || x.line - p.end > NEAR || lines.slice(p.end - 1, x.line).some((t) => heading(t) || t.startsWith('|')));
    if (!p || apart) out.push({ line: x.line, end: x.end, why: [x.why] }); else { p.end = Math.max(p.end, x.end); if (!p.why.includes(x.why)) p.why.push(x.why); }
  }
  return out;
}

// The options of a command that stays which only what goes tells about: `sprint --runner` in a text that goes, where the skill
// `sprint` is a file it shares. [{ word, option, file }]
function optionsOf(map, gone, shared) {
  const out = []; const text = gone.filter(isDoc).map((f) => map.texts[f] || '').join('\n');
  for (const f of shared.filter(isDoc)) {
    const base = path.posix.basename(f); const word = FOLDERS.test(base) ? path.posix.basename(path.posix.dirname(f)) : base.replace(/\.\w+$/, '');
    for (const o of uniq([...text.matchAll(new RegExp(`(?<![\\w-])${esc(word)}[\`"' ]+(--[a-z][\\w-]*)`, 'g'))].map((m) => m[1]))) if (new RegExp(`${esc(o)}(?![\\w-])`).test(map.texts[f] || '')) out.push({ word, option: o, file: f });
  }
  return out;
}

// Every place to edit: [{ file, places: [{ line, end, why }], kind: 'shared' | 'list' | 'test' | 'code' | 'text' }]
//   named: [{ file, line, of }] what names a file that goes; gone: Set of those files; shared: files the capability has
//   a part in, which stay; parts: [{ file, line, end, name }] functions of its own in such files; counts(f): whether a
//   text may be edited, as a record may not
function edits({ map, id, isTest, named, gone, shared, parts, counts, register }) {
  const by = new Map(); const put = (file, line, end, why) => { if (!by.has(file)) by.set(file, []); by.get(file).push({ line, end, why }); };
  const linesOf = (f) => (by.lines = by.lines || new Map()).get(f) || by.lines.set(f, W.textOf(map, f).split('\n')).get(f);
  const short = (f) => (FOLDERS.test(path.posix.basename(f)) ? path.posix.join(path.posix.basename(path.posix.dirname(f)), path.posix.basename(f)) : path.posix.basename(f));
  for (const { file, line, of } of named) {
    const l = linesOf(file); const whole = isDoc(file) && shared.includes(file) && heading(l[line - 1]);
    put(file, line, whole ? sectionEnd(l, line) : line, tells(map, file, line, of) ? `tells an agent to ${tells(map, file, line, of)} ${short(of)}: with this line gone, nobody is told to` : `names ${short(of)}`);
    if (!isDoc(file)) for (const n of follows(l, line)) put(file, n, n, `uses what line ${line} reads`);
  }
  for (const { word, option, file: at } of optionsOf(map, [...gone], shared)) {
    const has = new RegExp(`${esc(option)}(?![\\w-])`); const called = new RegExp(`(?:[\\w-]+:${esc(word)}(?![\\w-])|(?<![\\w-])${esc(word)}[\`"' ]+${esc(option)}(?![\\w-]))`);
    for (const f of map.files) if (isDoc(f) && !gone.has(f) && (f === at || counts(f)) && has.test(map.texts[f] || '')) linesOf(f).forEach((t, i) => {
      if (has.test(t) && (f === at || called.test(t))) put(f, i + 1, f === at && heading(t) ? sectionEnd(linesOf(f), i + 1) : i + 1, `${word} ${option}`);
    });
  }
  for (const p of parts) put(p.file, p.line, p.end, `its own part: ${p.name}`);
  for (const f of map.files.filter((x) => W.isRegister(x) && x === register)) {
    const { own, more } = inList(map.texts[f] || '', id, map, gone);
    if (own) put(f, own[0], own[1], 'its own entry');
    for (const n of more) if (!own || n < own[0] || n > own[1]) put(f, n, n, 'names what goes');
  }
  const kind = (f) => (W.isRegister(f) ? 'list' : isTest(f) || TEST_NAME.test(f) ? 'test' : shared.includes(f) ? 'shared' : isPrompt(f) ? 'prompt' : isText(map, f) || /\.jsonc?$/.test(f) ? 'text' : 'code');
  const order = ['shared', 'code', 'test', 'prompt', 'text', 'list'];
  return [...by].map(([file, l]) => ({ file, kind: kind(file), places: places(linesOf(file), l, isText(map, file)) })).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.file < b.file ? -1 : 1));
}

// In the list itself: the lines of the capability's entry, and the other lines whose text matches only what goes, or
// names a file that goes among others
function inList(text, id, map, gone) {
  const lines = text.split('\n'); const from = text.search(/"capabilities"\s*:/); const at = from < 0 ? -1 : text.slice(from).search(new RegExp(`"id"\\s*:\\s*"${esc(id)}"`));
  let own = null;
  if (at >= 0) {
    const m = N.mask(text).code; let d = 0; let a = from + at; let b = a;
    for (; a >= 0; a--) if (m[a] === '}') d++; else if (m[a] === '{' && !d--) break;
    for (d = 0; b < m.length; b++) if (m[b] === '{') d++; else if (m[b] === '}' && !d--) break;
    own = [W.lineIn(text, a), W.lineIn(text, b)];
  }
  const { globRe } = require('./features.js'); const more = [];
  lines.forEach((l, i) => {
    for (const [, s] of l.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const g = s.split('#')[0]; if (!g.includes('/')) continue;
      const hit = /\s/.test(g) ? null : g.includes('*') ? map.files.filter((f) => globRe(g).test(f)) : gone.has(g) ? [g] : [];
      if (hit ? hit.length && hit.every((f) => gone.has(f)) : [...gone].some((f) => new RegExp(`(?<![\\w./-])${esc(f)}(?![\\w/-])`).test(s))) { more.push(i + 1); break; }
    }
  });
  return { own, more };
}

// ---- the documents that name its commands ----

// What a person or an agent types to use a capability, and every document that names it, whether or not its file goes:
// [{ file, line, command }]. A skill or a command of a plugin is /shop:bread; one of a folder .claude is /bread; a program
// is bread.js, and where only a part of the program is the capability's, that part's word after it: bread.js pack
//   files: its files, those it shares among them; whole(f): the whole of f is its; parts: [{ file, name }] its functions in
//   the others; skip(f): what is no document to tell of
function naming(map, { files, whole, parts, isProgram, skip }) {
  const CALLED = /(?:^|\/)(?:skills\/[^/]+\/SKILL|commands\/.*[^/])\.md$/; const means = meaning(map); const out = [];
  const its = files.filter((f) => CALLED.test(f) || isProgram(f)); const name = W.namers(map, its, map.files.filter((f) => (C.langOf(f) === 'doc' || isDoc(f)) && !isScript(map, f) && !skip(f)));
  const inPlugin = (f) => map.pluginRoots.find((r) => { const at = r ? `${r}/` : ''; return f.startsWith(at) && /^(?:skills|commands)\//.test(f.slice(at.length)); });
  for (const f of its) {
    const base = path.posix.basename(f); const word = base === 'SKILL.md' ? path.posix.basename(path.posix.dirname(f)) : base.replace(/\.md$/, '');
    const root = CALLED.test(f) ? inPlugin(f) : null; let plugin = null; if (root !== undefined && root !== null) try { plugin = JSON.parse(map.texts[path.posix.join(root, '.claude-plugin/plugin.json')]).name; } catch (err) { /* a plugin with no name */ }
    const command = CALLED.test(f) ? `/${plugin ? `${plugin}:` : ''}${word}` : base;
    const subs = CALLED.test(f) || whole(f) ? null : uniq(parts.filter((p) => p.file === f).map((p) => p.name.split(/[:.]/).pop()));
    const twin = !CALLED.test(f) && map.files.some((g) => g !== f && path.posix.basename(g) === base && isProgram(g));
    for (const x of name(f)) {
      const text = W.textOf(map, x.file); const m = means(f, x); const after = text.slice(x.index + word.length, x.index + word.length + 60);
      if (CALLED.test(f)) { if (!m && !(!plugin && /(?:^|[\s`"'(*])\/$/.test(text.slice(Math.max(0, x.index - 2), x.index)) && !/^[\w/-]/.test(after))) continue; }
      else if (!x.whole || !m || (m === 'several' && twin)) continue;
      if (!subs) { out.push({ file: x.file, line: x.line(), command }); continue; }
      const sub = subs.find((s) => new RegExp(`^["'\`]?\\s+${esc(s)}(?![\\w-])`).test(text.slice(x.index + base.length, x.index + base.length + 60)) || new RegExp(`^${esc(base.slice(word.length))}["'\`]?\\s+${esc(s)}(?![\\w-])`).test(after));
      if (sub) out.push({ file: x.file, line: x.line(), command: `${command} ${sub}` });
    }
  }
  return [...new Map(out.map((x) => [`${x.file}\0${x.line}\0${x.command}`, x])).values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

// ---- the plans that are still open ----

const DONE = /^(?:done|verified|deployed|merged|shipped|released|live|closed|complete[d]?|cut|cancell?ed|superseded|rejected|abandoned|retired|dropped|removed)$/i;
const CHANGES = /\b(?:extend\w*|modif\w*|chang\w*|add\w*|rewrit\w*|edit\w*|updat\w*|creat\w*|renam\w*|mov\w*)\b/i;
const LEAVES = /\b(?:untouched|unchanged|read(?:-only| only)?|reference|see)\b/i;
// The plans and stories that are not finished and say in a table of files that they change one that goes:
// [{ plan, file, line, of, open, stories }]. records: [{ file, line, of }]
function openPlans(map, records) {
  const field = (f, k) => { const m = new RegExp(`^${k}:[ \\t]*["']?([\\w-]+)`, 'm').exec(map.texts[f] || ''); return m ? m[1] : null; };
  const stories = map.files.filter((f) => /(^|\/)stories\/[^/]+\.md$/.test(f) && W.isRecord(f));
  const out = new Map();
  for (const { file, line, of } of records) {
    const row = W.textOf(map, file).split('\n')[line - 1] || ''; const cells = row.split('|').map((x) => x.trim()); if (!row.trim().startsWith('|') || cells.length < 4) continue;
    const says = cells.slice(2).join(' '); const word = path.posix.basename(FOLDERS.test(path.posix.basename(of)) ? path.posix.dirname(of) : of);
    if (!cells[1].includes(word) || !CHANGES.test(says) || (LEAVES.test(says) && says.search(LEAVES) < says.search(CHANGES))) continue;
    const plan = (/(?:^|\/)initiatives\/([^/]+)\//.exec(file) || [])[1] || field(file, 'epic') || path.posix.basename(file).replace(/\.\w+$/, '');
    const its = stories.filter((f) => field(f, 'epic') === plan); const left = its.filter((f) => !DONE.test(field(f, 'status') || '') && !field(f, 'superseded_by'));
    const own = /^(?:>\s*)?\**status:?\**:?[ \t]*["']?([\w-]+)/im.exec(map.texts[file] || '');
    if (its.length ? !left.length : own && DONE.test(own[1])) continue;
    const k = `${plan}\0${of}`; if (!out.has(k)) out.set(k, { plan, file, line, of, stories: its.length, open: left.length });
  }
  return [...out.values()];
}

module.exports = { runs, usedBySettings, naming, meaning, standing, quoted, isCommand, isListed, starts, headed, tells, edits, openPlans, isDoc, TEST_NAME };
