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
// An owner's order to stop or pause the work, read from the verified quote alone. The gate is a safety net, not
// the judge of intent (the Chief of Staff judges that): it accepts the imperative forms an owner types in a hurry
// ("stop", "halt everything", "ALL AGENT STOPPED NOW", "get them stopped", "So stop do nothing") and refuses what
// is plainly not an order to the team: a negation inside the clause holding the stop verb ("do not stop"),
// a question (with or without its mark), a condition (when, once, after, unless, until, if), a stop about the
// role's talk ("stop asking me", "stop talking about X"), and an order that keeps the work going.
// The verbs are in the negation lexicon, so each clause is checked with them taken out. Negation is read within a
// clause only ("stop everything, do not start anything" is an order), and "nothing" negates no stop.
const STOP_VERB_SRC = String.raw`\b(?:stop(?:ped)?|halt(?:ed)?|pause[d]?|freeze|frozen|suspend(?:ed)?|shut\s*(?:it\s*|them\s*|everything\s*)?down)\b`;
const STOP_MAX_AGE_MIN = 60;
const STOP_ASKS = new RegExp(STOP_VERB_SRC, 'i');
// a question about the past or a reason is no order; a polite request ("can you stop everything") is one
const STOP_QUESTION = /^(?:why|how|what|when|where|who|which|did|do you|does|have|has|is|are|was|were|should|shall)\b/i;
const FILLER = /^(?:(?:so|ok|okay|well|hey|and|but|then|please)\s+)+/i;
const STOP_CONDITION = /\b(?:when|once|after|unless|until|if|whenever|as soon as)\b/i;
const STOP_TALK = /\bstop(?:ped)?\s+(?:\w+\s+)?(?:asking|telling|talking|saying|explaining|apologi[sz]ing|waiting|repeating|nagging|pinging|messaging|reporting|answering|complaining|lecturing|bothering|writing|emailing|showing|giving)\b/i;
const STOP_KEEP_GOING = /\b(?:keep|keeps|continue|carry\s+on|go\s+on)\s+(?:working|going|on|building|running|the work)\b|\bcontinue\b/i;
const STOP_ALL = /\b(?:everything|everywhere|all|every\s+(?:product|project|team))\b/i;
const clausesOf = (q) => q.split(/[,;.!\n]+|\s+(?:and|but|then)\s+/i).map((c) => c.trim()).filter(Boolean);
// The words alone: does this quote order a stop? id only names it in the refusal.
// -> { ok: false, why } | { ok: true, value: 'stopped' | 'paused', all: whether the words say everything }
function stopWords(quote, statement, id) {
  const q = norm(quote);
  const lower = q.toLowerCase();
  const OR = require('./operator-records.js');
  if (OR.isShortQuote(q) && norm(statement).trim().toLowerCase() !== OR.STOP_STATEMENT) return { ok: false, why: `the owner's quote in ${id} ("${q}") is a bare short word; a stop on it is recorded with the statement "${OR.STOP_STATEMENT}" (operator.js record --statement ${OR.STOP_STATEMENT})` };
  if (!STOP_ASKS.test(lower)) return { ok: false, why: `the owner's quote in ${id} ("${q}") does not ask to stop or pause` };
  const not = (what) => ({ ok: false, why: `the owner's quote in ${id} ("${q}") is ${what}, not an order to stop` });
  if (STOP_TALK.test(lower)) return not('about what a role says, not about the team');
  // a question mark makes it a question unless it is a polite request ("can you stop everything?"); a reason asked
  // for ("why", "how come") is never an order
  const polite = new RegExp(`^(?:${FILLER.source.replace(/^\^/, '')})?(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?${STOP_VERB_SRC}`, 'i');
  if (/\?/.test(lower) && !polite.test(lower)) return not('a question');
  if (/\bwhy\b|\bhow'?s?\s+come\b|\bhows\s+come\b/.test(lower)) return not('asking a reason');
  // "you stopped everything", "everything stopped": a statement about the past, unless it is put as an order
  if (!/\b(?:stop|halt|pause|freeze|suspend|shut\s*(?:it\s*|them\s*|everything\s*)?down)\b/.test(lower) && !/\bget\b[^.]*\b(?:stopped|halted|paused)\b|\b(?:stopped|halted|paused)\s+now\b|\bi\s+want\b[^.]*\b(?:stopped|halted|paused)\b/.test(lower)) return not('about what already happened');
  const stops = clausesOf(lower).filter((c) => STOP_ASKS.test(c));
  if (stops.some((c) => STOP_QUESTION.test(c.replace(FILLER, '')))) return not('a question');
  if (stops.some((c) => STOP_CONDITION.test(c.replace(/\b(?:until|unless)\s+(?:i|we)\s+(?:say|tell)\b/g, ' ')))) return not('a condition');
  if (STOP_KEEP_GOING.test(lower)) return not('an order that keeps the work going');
  const hasNegation = require('./operator-records.js').hasNegation;
  let negated = true;
  try { negated = stops.some((c) => hasNegation(c.replace(new RegExp(STOP_VERB_SRC, 'gi'), ' ').replace(/\bnothing\b/g, ' '), { before: false })); } catch (err) { negated = true; }
  if (negated) return { ok: false, why: `the owner's quote in ${id} carries a negation ("${q}")` };
  return { ok: true, value: /\b(?:stop(?:ped)?|halt(?:ed)?|shut)\b/.test(lower) ? 'stopped' : 'paused', all: STOP_ALL.test(lower) };
}
// The record: words that ask for a stop are obeyed whoever typed them; every other use of the record needs the proof.
// -> { ok: false, why } | { ok: true, ...ownerWords, value, all }
// fresh: { now } also requires the cited input to be recent (STOP_MAX_AGE_MIN): an old order never stops a team today;
// left out when an order already taken is read again, so it holds until the owner's Yes lifts it.
function stopRecordFor(id, store, { verifyRecord, fresh } = {}) {
  if (!/^dec-/.test(String(id))) return { ok: false, why: `${id} is not an owner decision record (dec-...)` };
  const w = ownerWords(id, store, { verifyRecord, negation: false, stop: true });
  if (!w.ok) return w;
  const s = stopWords(w.quote, w.statement, id);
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
