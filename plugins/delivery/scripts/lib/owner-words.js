// scripts/lib/owner-words.js — the owner's recorded yes, read for one step. An owner who is not at the host's
// terminal (on a phone) says yes to the Chief of Staff, which records it; a script then acts on that record in
// place of a typed answer. Two steps take one: installing the host's front door (start.js --migrate --apply
// --owner-record, run by the host manager) and onboarding a product (start.js --project <dir> --owner-record,
// run by the Chief of Staff).
//
// The record is read from the one store named (a record id is unique only within one store: the same id is
// another decision in another project), must verify there and rest on the owner's own captured input
// (gate-context ownerRecord). What it approves is read from the owner's verified quote alone, never from the
// statement the recording agent wrote, and a quote that carries a negation approves nothing. Which product it
// names may be read from the statement too (the owner names it once in chat; the Chief of Staff writes its path),
// and any path or repository address the record names that is not the product being set up refuses it.
const fs = require('fs');
const os = require('os');
const path = require('path');

const norm = (s) => String(s || '').normalize('NFKC').replace(/[‘’ʼ]/g, "'");
// stop: for an order to stop only (gate-context.js ownerRecord)
// -> { ok: false, why } | { ok: true, id, store, quote, statement, host }
function ownerWords(id, store, { verifyRecord, negation = true, stop = false } = {}) {
  if (!store) return { ok: false, why: `${id}: name the project whose operator records hold it (--record-project <root>); a record id is only unique within one store` };
  const root = path.resolve(store);
  if (!fs.existsSync(path.join(root, '.delivery'))) return { ok: false, why: `${id}: ${root} holds no .delivery directory, so it is no record store` };
  const v = require('./gate-context.js').ownerRecord(root, String(id), verifyRecord, { stop });
  if (!v.ok) return { ok: false, why: v.why };
  const quote = norm(v.quote);
  let negated = negation;
  if (negation) try { negated = require('./operator-records.js').hasNegation(quote.toLowerCase(), { before: false }); } catch (err) { negated = true; }
  if (negated) return { ok: false, why: `the owner's quote in ${id} carries a negation ("${quote}")` };
  return { ok: true, id: String(id), store: root, inputs: v.inputs, quote, statement: norm(v.head && v.head.statement), host: (v.head && v.head.by && v.head.by.host) || null };
}

// what onboarding is, in the owner's words: "onboard ...", or setting up a team ("set up a delivery team for ...")
const ONBOARD = [/\bonboard(s|ed|ing)?\b/i, /\bset(ting)?[\s-]*up\b[^.]*\bteam\b/i];
// the choices /delivery:start asks that a record may settle: said as "<value> preset" or "preset <value>", so
// a "full team" is not read as the full preset
const PICK = {
  preset: /\b(minimal|full)\s+preset\b|\bpreset\s+(minimal|full)\b/i,
  models: /\b(quality|balanced|economy)\s+models?\b|\bmodels?\s+(quality|balanced|economy)\b/i,
};
const STOP_MAX_AGE_MIN = 60;
// Does this quote order a stop (lib/stop-words.js, the one rule)? id only names it in the refusal. ask: words near a
// stop and not clear, with the question box that settles them; near: they count as well, for a stop already taken.
// -> { ok: false, why, ask? } | { ok: true, value: 'stopped' | 'paused', all: whether the words say everything }
function stopWords(quote, statement, id, { near = false } = {}) {
  const q = norm(quote);
  const OR = require('./operator-records.js');
  if (OR.isShortQuote(q) && norm(statement).trim().toLowerCase() !== OR.STOP_STATEMENT) return { ok: false, why: `the owner's quote in ${id} ("${q}") is a bare short word; a stop on it is recorded with the statement "${OR.STOP_STATEMENT}" (operator.js record --statement ${OR.STOP_STATEMENT})` };
  const { is, value, all } = require('./stop-words.js').readStop(q);
  if (is === 'stop' || (near && is)) return { ok: true, value, all };
  if (is) return { ok: false, ask: true, why: `the owner's quote in ${id} ("${q}") may ask for a stop and is not clear: ask the owner now, with AskUserQuestion and this input, and start nothing new until it is answered: ${JSON.stringify(require('./stop-ask.js').boxFor(quote))}` };
  return { ok: false, why: `the owner's quote in ${id} ("${q}") is no order to stop or pause the team (a question, a denial, a report and a stop of one item are none)` };
}
// The record: words that ask for a stop need no such proof; every other use of the record does.
// -> { ok: false, why } | { ok: true, ...ownerWords, value, all }
// fresh: { now } also requires the cited input to be recent (STOP_MAX_AGE_MIN): an old order never stops a team today;
// left out when an order already taken is read again, so it holds until the owner's Yes lifts it.
// near: as stopWords; a stop in force is not lifted by reading its words more strictly.
function stopRecordFor(id, store, { verifyRecord, fresh, near } = {}) {
  if (!/^dec-/.test(String(id))) return { ok: false, why: `${id} is not an owner decision record (dec-...)` };
  const w = ownerWords(id, store, { verifyRecord, negation: false, stop: true });
  if (!w.ok) return w;
  const s = stopWords(w.quote, w.statement, id, { near });
  if (!s.ok) return s;
  if (fresh) {
    const t = (w.inputs || []).map((h) => Date.parse(h.ts)).filter((x) => Number.isFinite(x));
    const now = Date.parse(fresh.now || new Date().toISOString());
    if (!t.length || now - Math.min(...t) > STOP_MAX_AGE_MIN * 60e3) return { ok: false, why: `the owner's words in ${id} are older than ${STOP_MAX_AGE_MIN} minutes; an old order does not stop the team now: record what the owner says now` };
  }
  return { ...w, ...s };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (text, w) => new RegExp(`(^|[^A-Za-z0-9_])${esc(w)}($|[^A-Za-z0-9_])`, 'i').test(text);
const expand = (p, home) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
const repoName = (r) => String(r || '').replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop();
const ownerRepo = (r) => { const m = /github\.com[/:]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(String(r || '')); return m ? m[1] : null; };
const within = (p, root) => p === root || p.startsWith(`${root}${path.sep}`);

// The record for onboarding one product: { project } the project repo it is set up in, { productRepo } its
// product checkout or address when one is given. -> { ok: false, why } | { ok: true, ..., names, preset, models }
function onboardRecordFor(id, store, { project, productRepo, verifyRecord, home = os.homedir() } = {}) {
  const w = ownerWords(id, store, { verifyRecord });
  if (!w.ok) return w;
  if (!ONBOARD.some((re) => re.test(w.quote))) return { ok: false, why: `the owner's quote in ${id} ("${w.quote}") does not ask to onboard a product` };
  const text = `${w.quote}\n${w.statement}`;
  const projectRoot = path.resolve(project);
  const local = productRepo && !/^[a-z][a-z0-9+.-]*:\/\//i.test(productRepo) && !/^[^/\s]+@[^:\s]+:/.test(productRepo) ? path.resolve(productRepo) : null;
  // any path or address the record names must be the product being set up (or inside it)
  for (const raw of text.match(/(?:https?:\/\/|git@)[^\s"'«»,;)]+|(?:~\/|\/)[^\s"'«»,;)]+/g) || []) {
    const t = raw.replace(/[.:]+$/, '');
    if (/^(https?:\/\/|git@)/.test(t)) {
      const same = productRepo && (t === productRepo || (ownerRepo(t) && ownerRepo(t) === ownerRepo(productRepo)));
      if (!same) return { ok: false, why: `${id} names ${t}, which is not the product being set up (${productRepo || 'no --product-repo given'})` };
      continue;
    }
    const p = path.resolve(expand(t, home));
    if (!(within(p, projectRoot) || (local && within(p, local)))) return { ok: false, why: `${id} names ${t}, another place than the product being set up (${projectRoot}${local ? ` or ${local}` : ''})` };
  }
  const names = [...new Set([projectRoot, path.basename(projectRoot), local, local && path.basename(local), productRepo && repoName(productRepo), productRepo && ownerRepo(productRepo)].filter((n) => n && n.length > 1))];
  if (!names.some((n) => wordIn(text, n) || (path.isAbsolute(n) && text.includes(n.replace(home, '~'))))) return { ok: false, why: `${id} does not name the product being set up (it must name ${names.slice(1).join(' or ') || names[0]})` };
  const pick = (k) => { const m = PICK[k].exec(text); return m ? (m[1] || m[2]).toLowerCase() : null; };
  return { ...w, ok: true, step: 'onboard', project: projectRoot, names, preset: pick('preset'), models: pick('models') };
}

module.exports = { ownerWords, onboardRecordFor, stopRecordFor, stopWords, STOP_MAX_AGE_MIN };
