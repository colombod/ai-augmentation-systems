// scripts/lib/json-entries.js — what changed in a list kept as JSON, entry by entry, for lib/capabilities.js: a list that
// one capability owns may hold rows about others (which commands a role may run), and a row that is added says something
// about the command it names and not about the rule that reads the list.
const plain = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const text = (x) => JSON.stringify(x);

// everything in `old` still stands in `now`, which may hold more
function holds(now, old) {
  if (Array.isArray(old)) return Array.isArray(now) && old.every((x) => now.some((y) => holds(y, x)));
  if (plain(old)) return plain(now) && Object.keys(old).every((k) => Object.hasOwn(now, k) && holds(now[k], old[k]));
  return now === old;
}

// The entries that differ between two values: [{ text, whole }]. whole: the entry came or went as one, or only gained;
// false where something in it was altered, taken out or put in another order. same(a, b): two entries are about one thing
function changed(a, b, same) {
  if (text(a) === text(b)) return [];
  if (plain(a) && plain(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => (Object.hasOwn(a, k) && Object.hasOwn(b, k) ? changed(a[k], b[k], same) : each(Object.hasOwn(a, k) ? a[k] : b[k])));
  }
  if (!Array.isArray(a) || !Array.isArray(b)) return [{ text: text([a, b]), whole: false }];
  const left = b.map(text); const gone = [];
  for (const x of a) { const i = left.indexOf(text(x)); if (i < 0) gone.push(x); else left.splice(i, 1); }
  const came = left.map((x) => JSON.parse(x)); const out = [];
  for (const x of gone) {
    const i = came.findIndex((y) => same(text(x), text(y)));
    if (i < 0) out.push({ text: text(x), whole: true }); else { const [y] = came.splice(i, 1); out.push({ text: text([x, y]), whole: holds(y, x) }); }
  }
  out.push(...came.map((y) => ({ text: text(y), whole: true })));
  return out.length ? out : [{ text: '', whole: false }];
}
const each = (x) => (Array.isArray(x) && x.length ? x : [x]).map((y) => ({ text: text(y), whole: true }));

// the same of two texts; null where either is no JSON
function entries(before, after, same) {
  let a; let b;
  try { a = JSON.parse(before); b = JSON.parse(after); } catch (err) { return null; }
  return changed(a, b, same);
}

module.exports = { entries };
