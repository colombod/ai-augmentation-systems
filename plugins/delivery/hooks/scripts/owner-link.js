// hooks/scripts/owner-link.js — a message that sends the owner to another session has the link that opens it.
//
// Why: the first message about a step held in a role's chat had the link, and the lists and reminders after it only named
// the chat, so the owner had to look for it. A role's final text is read by the owner in its chat (agents get
// SendMessage, which is not looked at here); when it says that something waits for them, or tells them to go, in
//   - the chat of an open owner-queue step, of this project or (Chief of Staff) of a product it serves, or
//   - another role's chat, by its name,
// and that session's link is not in it, the Stop hook gives the turn back once (role-gate.js stop; never when
// stop_hook_active) with the exact link. One link covers one session. No link known: nothing to add, so nothing is said.
// It lets through whatever it cannot read. Only text that speaks to "you" counts, so a report about the owner passes. The
// open sessions are listed only once a chat or a step is named.
const path = require('path');

const lib = (name) => require(path.join(__dirname, '..', '..', 'scripts', 'lib', name));
const LIST_MS = 3000; // well under the stub's limit on this hook, so the other two checks are never lost to it

// "nothing needs you" is no ask
const NOTHING = /\b(?:nothing|no need)\b[^.!?\n]{0,60}\b(?:you|your)\b/gi;
const ASKS = new RegExp([
  String.raw`\b(?:wait(?:s|ing)?|held|holds?|blocked|stuck|needs?|asks?|asking|depends?)\b[^.!?\n]{0,60}\b(?:you|your)\b`,
  String.raw`\bwait(?:s|ing)? (?:for|on) an? (?:answer|yes|approval|decision)\b`,
  String.raw`\bwaiting\b(?!\s+(?:for|on)\b)`,
  String.raw`\byour (?:yes|no|ok|okay|answer|reply|approval|consent|permission|go-ahead|decision|turn)\b`,
  String.raw`\b(?:only|until) you\b|\bfor you\s*(?:[:.]|$)|\byes or no\b|\bremind(?:er|ing)?\b`,
  String.raw`\byou (?:need|have|must|can|should|still)\b[^.!?\n]{0,60}\b(?:answer|open|say|approve|write|reply|go|type|confirm|tap|decide|choose)\b`,
  String.raw`(?:^|[.!?:;,]\s+|\bplease\s+|[-*>]\s+|\d[.)]\s+)(?:(?:open|go to|switch to)\s+(?:the\s+)?(?:[\w' -]{0,40}\b(?:chat|session|conversation)\b|["'“\x60[]?[\w-]+@)|(?:answer|reply|say|write|type|approve|confirm|tap)\s+(?:it|yes|no|there|in|to|with|that|this|["'“])\b)`,
].join('|'), 'im');
const ANOTHER = /\b(?:an)?other (?:session|chat|conversation)s?\b/i;
const CHAT = '(?:chat|session|conversation)';
// a role that was written to, not one the owner is sent to
const WROTE_TO = String.raw`\b(?:told|asked|messaged|sent|pinged|woke|wrote to|replied to)\s+(?:the\s+)?["'“\x60[]?`;
const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// the sentences of a message, each with its line
const sentencesOf = (text) => text.split('\n').flatMap((line) => line.split(/(?<=[.!?])\s+/).map((s) => ({ s, line })));

// whether a line is about a step: at least half the words of what it asks, and two
function shares(line, what, words) {
  const has = new Set(words(line));
  const w = [...new Set(words(what))];
  return w.length > 0 && w.filter((x) => has.has(x)).length >= Math.min(w.length, Math.max(2, Math.ceil(w.length / 2)));
}

// The roles of one project whose chat the message sends the owner to: [instance]
function sentTo(text, p, { about, self, open, words }) {
  const M = lib('manifest.js');
  const active = M.expandInstances(p.team).filter((i) => !(i.role && i.role.retired) && i.instance !== self);
  const all = sentencesOf(text);
  const out = [];
  for (const i of active) {
    const name = `(?<![\\w.-])${esc(lib('session-name.js').sessionName(i.instance, p.team.prefix))}(?![\\w-])`;
    const word = lib('daily-plan.js').ROLE_WORD[M.canonicalRoleId(i.role.id)];
    const alone = active.filter((x) => x.role.id === i.role.id).length === 1;
    const title = `\\b(?:${[i.instance, ...(word && alone ? [word] : [])].map((x) => esc(x).replace(/\\?-| /g, '[- ]')).join('|')})\\b`;
    const re = (x) => new RegExp(x, 'i');
    const steps = open.filter((s) => s.role === i.instance);
    const step = steps.length > 0 && (re(name).test(text)
      || steps.some((s) => all.some(({ line }) => [p, null].includes(about(line)) && shares(line, s.what, words)))
      || all.some(({ s, line }) => ASKS.test(s) && (ANOTHER.test(s) || (about(line) === (p.own ? null : p) && re(title).test(s)))));
    const byName = () => all.some(({ s: said, line }) => {
      const s = said.replace(new RegExp(`${WROTE_TO}(?:${name}|${title})`, 'gi'), ' ');
      if (re(name).test(s)) return ASKS.test(s) || (re(`\\b${CHAT}\\b`).test(s) && ASKS.test(line));
      return about(line) === (p.own ? null : p) && ASKS.test(s) && re(`${title}(?:['’]s)?\\s+${CHAT}\\b|\\b${CHAT}\\s+(?:of|with)\\s+(?:the\\s+)?${title}`).test(s);
    });
    if (step || byName()) out.push(i.instance);
  }
  return out;
}

// The reason to give the turn back with, or null. Never throws. id: the session's identity; deps: { env, live, home,
// roots, gitShow } for a test
function ownerLink(event, id, deps = {}) {
  try {
    const text = String(event.last_assistant_message || '').replace(NOTHING, ' ');
    if (!id.projectRoot || !ASKS.test(text)) return null;
    const env = deps.env || process.env;
    const Q = lib('owner-queue.js');
    const host = { env, home: deps.home, roots: deps.roots, gitShow: deps.gitShow };
    const own = path.resolve(id.projectRoot);
    const read = (root) => { try { return { root, own: root === own, team: lib('manifest.js').loadManifest(root).team }; } catch (err) { return null; } };
    let others = [];
    if (id.roleId === 'chief-of-staff') {
      try { others = lib('team-versions.js').productRoots({ own: null, deps: host }).roots.map((r) => path.resolve(r)).filter((r) => r !== own).map(read).filter(Boolean); } catch (err) { others = []; }
    }
    // whether this project serves it is read from its commit, so only once the message seems to be about it
    const served = (p) => (p.served === undefined ? (p.served = lib('owner-stop.js').servedBy(p.root, own, host).ok === true) : p.served);
    // the served product a line names; null: none, so the line is about this project
    const about = (line) => others.find((p) => new RegExp(`(?<![\\w-])${esc(p.team.project)}(?![\\w-])`, 'i').test(line) && served(p)) || null;
    let listed;
    const live = () => (listed !== undefined ? listed : (listed = deps.live !== undefined ? deps.live : require('../../scripts/watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env, { timeout: LIST_MS, killSignal: 'SIGKILL' })));
    const links = new Set();
    for (const p of [read(own), ...others].filter(Boolean)) {
      try {
        const open = Q.open(p.root).filter((s) => s.role);
        const to = sentTo(text, p, { about, self: p.own ? id.instance : null, open, words: Q.words });
        if (!to.length || !(p.own || served(p))) continue;
        for (const instance of to) {
          const c = Q.chatOf(p.root, instance, { env, live, team: p.team });
          if (c && c.link && !new RegExp(`${esc(c.link)}(?![A-Za-z0-9])`).test(text)) links.add(Q.chatText(c));
        }
      } catch (err) { /* one product that cannot be read hides no other */ }
    }
    if (!links.size) return null;
    return `You send the owner to another session without the link that opens it now.\nEnd your turn with the whole message again, with ${links.size > 1 ? 'each of these links at its item' : 'this link in it'}: ${[...links].join(' , ')} (if you do not send them there, end it again as it was).`;
  } catch (err) { return null; }
}

module.exports = { ownerLink };
