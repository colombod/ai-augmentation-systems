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

// -> { ok: false, why } | { ok: true, id, store, quote, statement, host }
function ownerWords(id, store, { verifyRecord, negation = true } = {}) {
  if (!store) return { ok: false, why: `${id}: name the project whose operator records hold it (--record-project <root>); a record id is only unique within one store` };
  const root = path.resolve(store);
  if (!fs.existsSync(path.join(root, '.delivery'))) return { ok: false, why: `${id}: ${root} holds no .delivery directory, so it is no record store` };
  const v = require('./gate-context.js').ownerRecord(root, String(id), verifyRecord);
  if (!v.ok) return { ok: false, why: v.why };
  const norm = (s) => String(s || '').normalize('NFKC').replace(/[‘’ʼ]/g, "'");
  const quote = norm(v.quote);
  let negated = negation;
  if (negation) try { negated = require('./operator-records.js').hasNegation(quote.toLowerCase(), { before: false }); } catch (err) { negated = true; }
  if (negated) return { ok: false, why: `the owner's quote in ${id} carries a negation ("${quote}")` };
  return { ok: true, id: String(id), store: root, quote, statement: norm(v.head && v.head.statement), host: (v.head && v.head.by && v.head.by.host) || null };
}

// what onboarding is, in the owner's words: "onboard ...", or setting up a team ("set up a delivery team for ...")
const ONBOARD = [/\bonboard(s|ed|ing)?\b/i, /\bset(ting)?[\s-]*up\b[^.]*\bteam\b/i];
// the choices /delivery:start asks that a record may settle: said as "<value> preset" or "preset <value>", so
// a "full team" is not read as the full preset
const PICK = {
  preset: /\b(minimal|full)\s+preset\b|\bpreset\s+(minimal|full)\b/i,
  models: /\b(quality|balanced|economy)\s+models?\b|\bmodels?\s+(quality|balanced|economy)\b/i,
};
// An owner's order to stop or pause the work, read from the verified quote alone. Unlike onboarding it needs no
// product named (the store holding the record is the product asked, or every product when the words say so);
// the verbs themselves are in the negation lexicon, so they are taken out before the rest is checked: "do not
// stop", "never stop", "don't pause" carry a negation and order nothing, and a question or a condition is no order.
const STOP_VERB = /\b(?:stop(?!\s+waiting)|pause|halt|freeze|suspend|shut\s*(?:it\s*)?down)\b/gi;
const STOP_NOT_ORDER = /\?|\b(?:if|unless|whenever|should|shall|would|could)\b/i;
const STOP_ALL = /\b(?:everything|everywhere|all|every\s+(?:product|project|team))\b/i;
// -> { ok: false, why } | { ok: true, ...ownerWords, value: 'stopped' | 'paused', all: whether the words say everything }
function stopRecordFor(id, store, { verifyRecord } = {}) {
  const w = ownerWords(id, store, { verifyRecord, negation: false });
  if (!w.ok) return w;
  const q = w.quote;
  if (!new RegExp(STOP_VERB.source, 'i').test(q)) return { ok: false, why: `the owner's quote in ${id} ("${q}") does not ask to stop or pause` };
  if (STOP_NOT_ORDER.test(q)) return { ok: false, why: `the owner's quote in ${id} ("${q}") is a question or a condition, not an order to stop` };
  let negated = true;
  try { negated = require('./operator-records.js').hasNegation(q.replace(STOP_VERB, ' ').toLowerCase(), { before: false }); } catch (err) { negated = true; }
  if (negated) return { ok: false, why: `the owner's quote in ${id} carries a negation ("${q}")` };
  return { ...w, value: /\b(?:stop|halt|shut\s*(?:it\s*)?down)\b/i.test(q) ? 'stopped' : 'paused', all: STOP_ALL.test(q) };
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

module.exports = { ownerWords, onboardRecordFor, stopRecordFor };
