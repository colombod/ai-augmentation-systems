// hooks/scripts/owner-link.js — a message that sends the owner to another session has the link that opens it.
//
// Why: the first message about a step held in a role's chat had the link, and the lists and reminders after it only named
// the chat, so the owner had to look for it. A role's final text is read by the owner in its chat (agents get
// SendMessage, which is not looked at here); when it says that something waits for them, or tells them to go, in
//   - the chat of an open owner-queue step, of this project or (Chief of Staff) of a product it serves, or
//   - another role's chat, by its name or its role,
// and the message has no link for that chat, the Stop hook gives the turn back once (role-gate.js stop; never when
// stop_hook_active) with the exact link.
// A wrong link is worse than none, so whenever it is not sure which session is meant it says nothing: two projects or two
// builders the words could mean, a session that is not seen running with its link, a list or a team.json it cannot read.
// All it reads has one time budget (BUDGET_MS), and past it, it says nothing too.
const path = require('path');

const lib = (name) => require(path.join(__dirname, '..', '..', 'scripts', 'lib', name));
const BUDGET_MS = 4000;

const YES = '(?:yes|no|ok|okay|answer|reply|approval|consent|permission|go-ahead|decision|turn)';
const DO = '(?:answer|reply|say|write|type|approve|confirm|tap)';
const CHAT = '(?:chat|session|conversation)s?';
const re = (x, flags = 'i') => new RegExp(x, flags);
const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "nothing needs you" is no ask
const NOTHING = /\b(?:nothing|no need)\b[^.!?\n]{0,60}\b(?:you|your)\b/gi;
const ASKS = re([
  String.raw`\b(?:wait(?:s|ing)?|held|holds?|blocked|stuck|need(?:s|ed)?|asks?|asking|depends?)\b[^.!?\n]{0,60}\b(?:you|your)\b`,
  String.raw`\bwait(?:s|ing)? (?:for|on) an? (?:answer|yes|approval|decision)\b`,
  String.raw`\bwaiting\b(?!\s+(?:for|on)\b)`,
  String.raw`\byour ${YES}\b|\byour list (?:now |still )?(?:holds?|has)\b(?! (?:nothing|no)\b)`,
  String.raw`\b(?:only|until) you\b|\bfor you\s*(?:[:.]|$)|\bquestion for you\b|\byes or no\b|\bremind(?:er|ing)?\b|\b${CHAT} to open\b`,
  String.raw`\byou (?:need|have|must|can|should|still)\b[^.!?\n]{0,60}\b(?:open|go|decide|choose|${DO})\b`,
  String.raw`\bgo to\b[^.!?\n]{0,60}\band ${DO}\b`,
  String.raw`(?:^|[.!?:;,]\s+|\bplease\s+|[-*>]\s+|\d[.)]\s+)(?:(?:open|go to|switch to)\s+(?:the\s+)?(?:[\w' -]{0,40}\b${CHAT}\b|["'“\x60[]?[\w-]+@)|${DO}\s+(?:it|yes|no|there|in|to|with|that|this|["'“])\b)`,
].join('|'), 'im');
// what is over asks nothing: a yes that arrived, a wait that ended
const OVER = re([
  String.raw`\byour ${YES}\b[^.!?\n]{0,40}?\s(?:reached|arrived|came|got|went|passed|lifted|released|unblocked|settled|let)\b`,
  String.raw`\byour ${YES} (?:has|have|is|was) (?:been |already |now )*(?:in|through|there|enough|given|recorded|received|done|carried|passed)\b`,
  String.raw`\bno longer\b|\b(?:not|never) (?:need|wait|waiting|blocked|held)\b|n['’]t (?:need|wait)\b|\buntil you (?:said|answered|approved|confirmed)\b|\byour (?:earlier|previous) `,
].join('|'));
const AFTER_YES = re(String.raw`\b(?:after|since|following|thanks to|with|on|by) your ${YES}\b`);
const STILL = /\b(?:will|can|cannot|goes?|only|until|waits?|waiting|needs?|once|before)\b/i;
const isOver = (s) => OVER.test(s) || (AFTER_YES.test(s) && !STILL.test(s));
const ANOTHER = /\banother (?:session|chat|conversation)\b/i;
const ITS = re(`\\b(?:its|their) (?:own )?${CHAT}\\b`);
const LIST = /^\s*(?:[-*•]|\d+[.)])\s/;
// a role that was written to, not one the owner is sent to
const WROTE_TO = String.raw`\b(?:told|asked|messaged|sent|pinged|woke|wrote to|replied to)\s+(?:the\s+)?["'“\x60[]?`;
const LINK = /https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/g;

const titleOf = (names) => `\\b(?:${names.map((x) => esc(x).replace(/\\?-| /g, '[- ]')).join('|')})(?![- ]?\\d)\\b`;
// a project as people say it: its name, and without "-planning"
const spoken = (project) => [...new Set([project, project.replace(/-planning$/, '')])].filter(Boolean);
const NAME = (project) => `(?<![\\w@/.-])(?:${spoken(project).map((x) => esc(x).replace(/\\?-/g, '[- ]')).join('|')})(?![\\w@/-])`;

// the lines the owner is told something in, each with its sentences; quoted lines and code are nobody's ask
function linesOf(text) {
  let lead = null;
  let prev = null;
  return text.replace(/```[\s\S]*?(?:```|$)/g, ' ').split('\n').filter((l) => l.trim() && !/^\s*>/.test(l)).map((raw) => {
    const said = raw.replace(NOTHING, ' ').split(/(?<=[.!?;])\s+/);
    const live = said.filter((s) => !isOver(s));
    const line = { raw, sentences: live, asks: live.some((s) => ASKS.test(s)), over: live.length < said.length, item: LIST.test(raw), prev };
    line.lead = line.item ? lead : null;
    if (!line.item) lead = line;
    prev = line;
    return line;
  });
}
// asked in the line, in the line its list stands under, in the line before, or in one after that goes on about it
const near = (l, i, all) => l.asks || (!l.over && Boolean((l.lead && l.lead.asks) || (!l.item && l.prev && l.prev.asks) || (all[i + 1] && /^\s*(?:it|that|this)\b/i.test(all[i + 1].raw) && all[i + 1].asks)));

// how much of a step's words a line has, 0 below half of them or below two
function share(line, what, words) {
  const has = new Set(words(line));
  const w = [...new Set(words(what))];
  const hit = w.filter((x) => has.has(x)).length;
  return w.length && hit >= Math.min(w.length, Math.max(2, Math.ceil(w.length / 2))) ? hit / w.length : 0;
}

// The reason to give the turn back with, or null. Never throws. id: the session's identity; deps.until: the time (ms)
// this must be over; { env, live, home, roots, gitShow } for a test
function ownerLink(event, id, deps = {}) {
  try {
    const text = String(event.last_assistant_message || '');
    const lines = linesOf(text);
    if (!id.projectRoot || !lines.some((l) => l.asks)) return null;
    const until = Math.min(deps.until || Infinity, Date.now() + BUDGET_MS);
    const left = () => { const ms = until - Date.now(); if (ms < 50) throw new Error('no time left'); return ms; };
    const env = deps.env || process.env;
    const Q = lib('owner-queue.js');
    const M = lib('manifest.js');
    const SN = lib('session-name.js');
    const fs = require('fs');
    const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
    const own = real(id.projectRoot);

    // ---- the projects: this one, and what this host has beside it (Chief of Staff) ----
    let unsure = false; // a project may be missing from the list
    const read = (root) => {
      left();
      const team = M.loadManifest(root).team;
      const mine = root === own;
      const by = M.servingProject(team);
      return { root, mine, team, claims: Boolean(by) && real(by) === own,
        steps: mine || by ? Q.open(root).filter((s) => s.role) : [],
        roles: M.expandInstances(team).filter((i) => !(i.role && i.role.retired)).map((i) => ({ instance: i.instance, role: M.canonicalRoleId(i.role.id) })) };
    };
    const all = [read(own)];
    if (id.roleId === 'chief-of-staff') {
      const h = lib('team-versions.js').productRoots({ own: null, deps: { env, home: deps.home, roots: deps.roots } });
      unsure = Boolean((h.left || []).length);
      for (const r of new Set(h.roots.map(real))) {
        if (r === own || !fs.existsSync(r)) continue;
        try { all.push(read(r)); } catch (err) { unsure = true; }
      }
    }
    // served as its committed team.json says; asked of git only for one the message may be about
    const ours = (p) => {
      if (p.ours === undefined) {
        p.ours = p.mine || (p.claims && lib('owner-stop.js').servedBy(p.root, own, { gitShow: deps.gitShow, gitTimeoutMs: left() }).ok === true);
        if (!p.ours && p.claims) unsure = true;
      }
      return p.ours;
    };
    const self = all[0].roles.find((r) => r.instance === id.instance);
    const chats = all.filter((p) => p.mine || p.claims).flatMap((p) => p.roles.filter((r) => !(p.mine && r === self))
      .map((r) => ({ p, ...r, key: `${p.root}|${r.instance}`, name: SN.sessionName(r.instance, p.team.prefix), step: p.steps.some((s) => s.role === r.instance) })));
    const NAMED = (c) => `(?<![\\w.-])${esc(c.name)}(?![\\w-])`;

    // ---- the roles as they are said: "the Delivery Manager", "builder 1" ----
    const WORD = lib('daily-plan.js').ROLE_WORD;
    const titles = [];
    for (const c of chats) {
      const add = (word, names, list) => { if (!titles.some((t) => t.word === word)) titles.push({ word, re: titleOf(names), chats: list }); };
      if (c.instance !== c.role) add(c.instance, [c.instance], chats.filter((x) => x.instance === c.instance));
      // said of this session's own role it may mean itself
      if (!self || c.role !== self.role) add(c.role, [c.role, WORD[c.role] || c.role], chats.filter((x) => x.role === c.role));
    }

    // ---- which project a line is about ----
    const ROLES = titleOf([...new Set([...Object.keys(WORD), ...Object.values(WORD)])]);
    const bare = (raw) => raw.replace(re(ROLES, 'gi'), ' ').replace(/\S+@\S+|https?:\/\/\S+/g, ' ');
    const about = (l) => {
      for (const x of [l, l.lead].filter(Boolean)) {
        const b = bare(x.raw);
        const label = all.filter((p) => re(`^[\\s>#*_•-]*(?:\\d+[.)]\\s*)?[*_]*${NAME(p.team.project)}[*_]*\\s*(?::|—|–|-\\s)`).test(b));
        if (label.length) return { named: label, label: true };
        const named = all.filter((p) => re(NAME(p.team.project)).test(b));
        if (named.length) return { named, label: false };
      }
      return { named: [], label: false };
    };
    // a word of a project's name ("the plugin") does not say which project, but it says when another one is wrong
    const contradicts = (l, p) => {
      const b = bare(l.raw);
      const hinted = all.filter((x) => spoken(x.team.project).pop().split('-').some((w) => w.length > 3 && re(`\\b${esc(w)}\\b`).test(b)));
      return hinted.length > 0 && !hinted.includes(p);
    };
    // the one chat meant out of those a word could mean, or null
    const pick = (l, given) => {
      left();
      const from = given.filter((c) => ours(c.p));
      const { named, label } = about(l);
      const pool = named.length ? from.filter((c) => named.includes(c.p)) : from;
      if (unsure && !named.length) return null;
      const held = pool.filter((c) => c.step);
      const c = pool.length === 1 ? pool[0] : held.length === 1 ? held[0] : null;
      if (!c || (!label && ((!c.step && from.some((x) => x.step)) || contradicts(l, c.p)))) return null;
      return c;
    };

    // ---- the chats the message sends the owner to ----
    const items = [];
    const item = (l, c) => { if (c && !items.some((x) => x.c === c && x.l === l)) items.push({ l, c }); };
    lines.forEach((l, i) => {
      left();
      const here = near(l, i, lines);
      const under = Boolean(l.lead && l.lead.asks);
      const asked = l.sentences.filter((s) => under || ASKS.test(s));
      const without = (s, x) => s.replace(re(`${WROTE_TO}(?:${x})`, 'gi'), ' ');
      // by the name of the chat; one that two projects share is told apart as a role is
      const named = [...new Set(chats.map((c) => c.name))].map((n) => chats.filter((c) => c.name === n)).filter((same) => l.sentences.some((said) => {
        const s = without(said, NAMED(same[0]));
        return re(NAMED(same[0])).test(s) && (asked.includes(said) || (l.asks && re(`\\b${CHAT}\\b`).test(s)) || (here && same.some((c) => c.step)));
      }));
      for (const same of named) item(l, same.length === 1 ? (ours(same[0].p) ? same[0] : null) : pick(l, same));
      // by the role, as whose chat it is
      const said = titles.filter((t) => re(t.re).test(l.raw));
      const chatOfRole = titles.filter((t) => asked.some((x) => {
        const s = without(x, t.re);
        return re(`${t.re}(?:['’]s)?\\s+(?:own\\s+)?${CHAT}\\b|\\b${CHAT}\\s+(?:of|with)\\s+(?:the\\s+)?(?:[\\w-]+\\s+){0,3}?${t.re}|\\bgo to\\s+(?:the\\s+)?(?:[\\w-]+\\s+){0,3}?${t.re}[^.!?\\n]{0,40}\\band ${DO}\\b`).test(s)
          || (ITS.test(s) && said.length === 1 && said[0] === t);
      }));
      // by the words of an open step: the best match, never one that the chat named here rules out
      let steps = [];
      if (here && !named.length) {
        const { named: projects } = about(l);
        const hits = chats.filter((c) => c.step && (!projects.length || projects.includes(c.p)) && (!chatOfRole.length || chatOfRole.some((t) => t.chats.includes(c))))
          .map((c) => ({ c, n: Math.max(...c.p.steps.filter((s) => s.role === c.instance).map((s) => share(bare(l.raw), s.what, Q.words))) }))
          .filter((h) => h.n >= (projects.length || h.c.p.mine ? 0.5 : 0.75) && ours(h.c.p));
        const best = Math.max(0, ...hits.map((h) => h.n));
        steps = hits.filter((h) => h.n === best);
        if ((steps.length > 1 && best < 1) || new Set(steps.map((h) => h.c.p)).size > 1 || steps.some((h) => !projects.length && contradicts(l, h.c.p))) steps = [];
        for (const h of steps) item(l, h.c);
      }
      if (named.length || steps.length) return;
      for (const t of chatOfRole) item(l, pick(l, t.chats));
      if (chatOfRole.length) return;
      for (const t of titles) if (asked.some((s) => re(t.re).test(without(s, t.re)))) { const c = pick(l, t.chats); if (c && c.step) item(l, c); }
      if (!said.length && asked.some((s) => ANOTHER.test(s))) { const held = chats.filter((c) => c.step); if (held.length) { const c = pick(l, held); item(l, c); } }
    });
    if (!items.length) return null;

    // ---- the links ----
    let listed;
    const live = () => (listed !== undefined ? listed : (listed = deps.live !== undefined ? deps.live : require('../../scripts/watchdog.js').liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env, { timeout: Math.min(3000, left()), killSignal: 'SIGKILL' })));
    const chatOf = (c) => { left(); return c.chat || (c.chat = Q.chatOf(c.p.root, c.instance, { env, live, team: c.p.team })); };
    // the links the message has: whose chat each is for, by its id or by the name it is put under; [] when that is not known
    const has = [];
    for (const raw of text.split('\n')) {
      for (const m of raw.matchAll(LINK)) {
        const known = chats.filter((c) => chatOf(c).ids.includes(m[1]));
        const label = (/\[([^\]]*)\]\($/.exec(raw.slice(0, m.index)) || [])[1] || '';
        has.push({ raw, of: known.length ? known : chats.filter((c) => re(NAMED(c)).test(label)) });
      }
    }
    const linked = ({ l, c }) => has.some((h) => {
      if (h.of.includes(c)) return true;
      // on the line of another item it is that one's
      if (h.raw !== l.raw && items.some((x) => x.l.raw === h.raw && x.c !== c)) return false;
      return !h.of.length || h.of.some((x) => x.role === c.role && x.instance === c.instance);
    });
    const links = new Set();
    for (const x of items) if (!linked(x)) { const chat = chatOf(x.c); if (chat.current) links.add(Q.chatText(chat)); }
    if (!links.size) return null;
    return `You send the owner to another session without the link that opens it now.\nEnd your turn with the whole message again, with ${links.size > 1 ? 'each of these links at its item' : 'this link in it'}: ${[...links].join(' , ')} (if you do not send them there, end it again as it was).`;
  } catch (err) { return null; }
}

module.exports = { ownerLink, BUDGET_MS };
