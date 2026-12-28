// scripts/lib/lane-grants.js — what a change of hooks/lane-groups.json gives or takes, for lib/capabilities.js. That file says
// which commands each group of a role's lane may run: { group: [{ first, arg_prefix, sub, ... }] }. Every change of it
// changes what a role may run, whosever command a row names, so none is ever told as less than that.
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

// how one row of a group became another about the same command: [what]
function altered(a, b) {
  const out = []; const [x, y] = [subs(a), subs(b)];
  if (x && y) {
    const came = y.filter((s) => !x.includes(s)); const gone = x.filter((s) => !y.includes(s));
    if (came.length) out.push(`${command(b)} ${came.join(', ')} added`); if (gone.length) out.push(`${command(b)} ${gone.join(', ')} removed`);
  } else if (x) out.push(`${command(b)} every subcommand added (was ${x.join(', ')})`); else if (y) out.push(`${command(b)} every subcommand removed but ${y.join(', ')}`);
  const other = [...new Set([...conditions(a), ...conditions(b)])].filter((k) => text(a[k]) !== text(b[k]));
  if (other.length) out.push(`${command(b)} its conditions changed (${other.join(', ')})`);
  return out.length ? out : [`${command(b)} written in another order`];
}

// [{ group, says, row }]: every change, each in words; row is the text that names the program, for whose command it is.
// Never empty: a change that no group shows is said to be one of the file alone
function grants(before, after) {
  const a = read(before); const b = read(after);
  if (!a || !b) return [{ group: null, says: 'the file cannot be read as groups of commands', row: '' }];
  const out = []; const gone = []; const came = [];
  const say = (group, what, ...rows) => out.push({ group, says: `${group}: ${what}`, row: rows.map(text).join('\n') });
  for (const g of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[g] || [], b[g] || []]; const n = out.length + gone.length + came.length;
    const left = [...y]; const lost = [];
    for (const r of x) { const i = left.findIndex((z) => text(z) === text(r)); if (i < 0) lost.push(r); else left.splice(i, 1); }
    for (const r of lost) {
      const i = left.findIndex((z) => key(z) === key(r));
      if (i < 0) gone.push({ g, r }); else { const [z] = left.splice(i, 1); for (const w of altered(r, z)) say(g, w, r, z); }
    }
    came.push(...left.map((r) => ({ g, r })));
    if (n !== out.length + gone.length + came.length) continue;
    if (!Object.hasOwn(a, g) || !Object.hasOwn(b, g)) say(g, `the group, with no command in it, ${Object.hasOwn(b, g) ? 'added' : 'removed'}`);
    else if (text(x) !== text(y)) say(g, 'its commands put in another order');
  }
  for (const { g, r } of came) {
    const i = gone.findIndex((z) => text(z.r) === text(r));
    if (i < 0) say(g, `${allows(r)} added`, r); else { const [z] = gone.splice(i, 1); say(g, `${allows(r)} moved here from ${z.g}`, r); }
  }
  for (const { g, r } of gone) say(g, `${allows(r)} removed`, r);
  return out.length ? out : [{ group: null, says: 'no command added or removed: only the layout or the order of the groups', row: '' }];
}

module.exports = { isGrants, grants };
