// scripts/lib/lane-grants.js — what a change of hooks/lane-groups.json gives or takes, for lib/capabilities.js. That file says
// which commands each group of a role's lane may run: { group: [{ first, arg_prefix, sub, ... }] }. Every change of it is a
// change of the rule that holds roles to their lane, but for one: new leave, a command that this same change makes and
// that nobody could run before, given to a group. In doubt it is a change of the rule: see newCommands below.
const path = require('path').posix;
const FILE = /(^|\/)hooks\/lane-groups\.json$/;
const isGrants = (f) => FILE.test(f);
const text = (x) => JSON.stringify(x);
const plain = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

function read(t) {
  try { const j = JSON.parse(t); return plain(j) && Object.values(j).every((l) => Array.isArray(l) && l.every(plain)) ? j : null; } catch (err) { return null; }
}

const key = (r) => text([r.first, r.arg_prefix]);
const command = (r) => (r.arg_prefix ? String(r.arg_prefix).replace(/^.*\//, '') : String(r.first));
const subs = (r) => (Array.isArray(r.sub) ? r.sub : null);
const conditions = (r) => Object.keys(r).filter((k) => !['first', 'arg_prefix', 'sub'].includes(k));
// a command as a row allows it: its subcommands, or all of them, and the conditions it puts on them
const allows = (r) => `${command(r)}${subs(r) ? ` ${subs(r).join(', ')}` : r.arg_prefix ? ' (every subcommand)' : ''}${conditions(r).length ? ` (with ${conditions(r).join(', ')})` : ''}`;

const keeps = (l, was) => text(l.filter((s) => was.includes(s))) === text(was); // nothing of it gone, nor in another order

// how one row of a group became another about the same command: [what]. give(row, subs) takes those that are new leave
// and hands back the others
function altered(a, b, give) {
  const out = []; const [x, y] = [subs(a), subs(b)];
  if (x && y) {
    let came = y.filter((s) => !x.includes(s)); const gone = x.filter((s) => !y.includes(s));
    if (came.length && keeps(y, x) && text({ ...a, sub: y }) === text(b)) { came = give(b, came); if (!came.length) return []; }
    if (came.length) out.push(`${command(b)} ${came.join(', ')} added`); if (gone.length) out.push(`${command(b)} ${gone.join(', ')} removed`);
  } else if (x) out.push(`${command(b)} every subcommand added (was ${x.join(', ')})`); else if (y) out.push(`${command(b)} every subcommand removed but ${y.join(', ')}`);
  const other = [...new Set([...conditions(a), ...conditions(b)])].filter((k) => text(a[k]) !== text(b[k]));
  if (other.length) out.push(`${command(b)} its conditions changed (${other.join(', ')})`);
  return out.length ? out : [`${command(b)} written in another order`];
}

// [{ group, says, row }]: every change, each in words; row is the text that names the program, for whose command it is.
// Never empty: a change that no group shows is said to be one of the file alone. New leave has { program, subs, conditions } too,
// and given, the row with those alone. isNew(row, sub) says whether this change makes that command
function grants(before, after, isNew = () => false) {
  const a = read(before); const b = read(after);
  if (!a || !b) return [{ group: null, says: 'the file cannot be read as groups of commands', row: '' }];
  const out = []; const gone = []; const came = []; const turned = new Set();
  const say = (group, what, ...rows) => out.push({ group, says: `${group}: ${what}`, row: rows.map(text).join('\n') });
  const give = (g) => (r, l) => {
    const fresh = l.filter((s) => isNew(r, s)); if (!fresh.length) return l;
    out.push({ group: g, says: `${g}: ${allows({ ...r, sub: fresh })} added`, row: text(r), program: command(r), subs: fresh, given: text({ ...r, sub: fresh }), conditions: conditions(r) });
    return l.filter((s) => !fresh.includes(s));
  };
  for (const g of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[g] || [], b[g] || []]; const n = out.length + gone.length + came.length;
    const left = [...y]; const lost = []; const at = new Map(); // where each row stands now
    for (const r of x) { const i = left.findIndex((z) => text(z) === text(r)); if (i < 0) lost.push(r); else at.set(r, y.indexOf(left.splice(i, 1)[0])); }
    for (const r of lost) {
      const i = left.findIndex((z) => key(z) === key(r));
      if (i < 0) gone.push({ g, r }); else { const [z] = left.splice(i, 1); at.set(r, y.indexOf(z)); for (const w of altered(r, z, give(g))) say(g, w, r, z); }
    }
    came.push(...left.map((r) => ({ g, r })));
    if (x.map((q) => at.get(q)).filter((k) => k !== undefined).some((k, i, l) => k < l[i - 1])) turned.add(g);
    if (n !== out.length + gone.length + came.length) continue;
    if (!Object.hasOwn(a, g) || !Object.hasOwn(b, g)) say(g, `the group, with no command in it, ${Object.hasOwn(b, g) ? 'added' : 'removed'}`);
    else if (text(x) !== text(y)) say(g, 'its commands put in another order');
  }
  for (const { g, r } of came) {
    const i = gone.findIndex((z) => text(z.r) === text(r));
    if (i < 0) { const l = subs(r) && subs(r).length ? give(g)(r, subs(r)) : null; if (!l || l.length) say(g, `${allows(l ? { ...r, sub: l } : r)} added`, r); } else { const [z] = gone.splice(i, 1); say(g, `${allows(r)} moved here from ${z.g}`, r); }
  }
  for (const { g, r } of gone) say(g, `${allows(r)} removed`, r);
  // new leave that also puts the other commands of its group in another order is not only added
  for (const g of turned) if (out.some((x) => x.group === g) && out.every((x) => x.group !== g || x.subs)) say(g, 'its commands put in another order');
  return out.length ? out : [{ group: null, says: 'no command added or removed: only the layout or the order of the groups', row: '' }];
}

// Whether a change makes the command a row names, as grants asks it: (row, sub) -> true only where all is seen of
//   it is run by node, and its program is one file under the folder of the list, and among the files changed;
//   the program, as it stands now, handles the word: a name in its code, or a string of its own;
//   before, no group allowed it by name, and the program was not there or its text did not hold the first word outside a
//   comment, nor a comment that shows it run; nor did a file it loads have it as a string of its own or a key;
//   the word is not only another name for a command the program had;
//   a program that is new is no old one under another name: less than half of its lines stood in one file beside it.
// list: the file; base, head: maps; changed(path): is it in the diff; loads(path): the files it loaded before;
// mask(map, path): its code without comments and strings, or null
function newCommands({ list, base, head, changed, loads, mask }) {
  const old = read(base.texts[list]) || {}; const root = path.dirname(path.dirname(list));
  const word = (w) => new RegExp(`(?<![\\w-])${w.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
  const literal = (t, w) => [`'${w}'`, `"${w}"`, `\`${w}\``].some((x) => t.includes(x));
  // the text of a program without its comments, whole where they cannot be told
  const spoken = (map, f) => { const t = map.texts[f]; const m = mask(map, f); return m ? t.split('').map((c, i) => (m[i] === ' ' ? ' ' : c)).join('') : t; };
  const handles = (map, f, w) => { const m = mask(map, f); return literal(map.texts[f], w) || word(w).test(m === null ? map.texts[f] : m); };
  const linesOf = (t) => t.split('\n').map((l) => l.trim()).filter((l) => l.length > 3 && !/^(?:\/\/|#|\*)/.test(l));
  const renamed = new Map();
  const wasAnother = (f) => {
    if (!renamed.has(f)) {
      const mine = linesOf(head.texts[f]);
      renamed.set(f, base.files.some((g) => path.extname(g) === path.extname(f) && base.texts[g] !== undefined && (path.basename(g) === path.basename(f)
        || (path.dirname(g) === path.dirname(f) && (() => { const l = new Set(linesOf(base.texts[g])); return mine.filter((x) => l.has(x)).length * 2 >= mine.length; })()))));
    }
    return renamed.get(f);
  };
  // whether the program knows the word only as another name of a command it had: { rec: 'record' }, cmd === 'rec' ? 'record'
  const alias = (f, w) => {
    if (base.texts[f] === undefined) return false;
    const t = spoken(head, f); const was = spoken(base, f); const q = w.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&');
    const all = [...t.matchAll(new RegExp(`(['"\`])${q}\\1|(?<![\\w$.'"\`-])${q}(?=\\s*:)`, 'g'))];
    const old = (x) => Boolean(x) && x !== w && word(x).test(was);
    return all.length > 0 && all.every((m) => {
      const to = /^\s*(?::|\?|\)\s*\{?\s*(?:return\b|[\w$.]+\s*=(?!=)))\s*(['"`])([\w-]+)\1/.exec(t.slice(m.index + m[0].length, m.index + m[0].length + 120));
      const from = /(?:(['"`])([\w-]+)\1|(?<![\w$.])([\w$]+))\s*:\s*$/.exec(t.slice(Math.max(0, m.index - 80), m.index));
      return old(to && to[2]) || old(from && (from[2] || from[3]));
    });
  };
  return (r, sub) => {
    if (typeof sub !== 'string' || !sub.trim() || typeof r.arg_prefix !== 'string' || r.first !== 'node') return false; // "*" allows every command
    const f = path.join(root, r.arg_prefix.replace(/^\$\{[^}]*\}\//, ''));
    if (!changed(f) || head.texts[f] === undefined) return false;
    if (Object.values(old).flat().some((x) => x.arg_prefix === r.arg_prefix && (subs(x) || []).includes(sub))) return false;
    const words = sub.trim().split(/\s+/); const [w] = words; // a new second word after an old command is that command's
    if (!words.every((x) => handles(head, f, x)) || alias(f, w)) return false;
    if (base.texts[f] === undefined) return !wasAnother(f);
    const t = spoken(base, f);
    const shown = (w) => new RegExp(`${path.basename(f).replace(/\./g, '\\.')}["'\`]?\\s+${w.replace(/[.$*+?^{}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(base.texts[f]);
    return !word(w).test(t) && !shown(w) && !loads(f).some((g) => base.texts[g] !== undefined && (literal(base.texts[g], w) || new RegExp(`(?<![\\w.-])${w.replace(/\W/g, '\\$&')}\\s*:`).test(mask(base, g) || '')));
  };
}

module.exports = { isGrants, grants, newCommands };
