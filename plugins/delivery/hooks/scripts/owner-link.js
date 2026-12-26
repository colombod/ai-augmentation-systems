// hooks/scripts/owner-link.js — a message that sends the owner to another session has the link that opens it.
//
// Why: the first message about a step held in a role's chat had the link, and the lists and reminders after it only named
// the chat, so the owner had to look for it. A role's final text is read by the owner in its chat (agents get
// SendMessage, which is not looked at here). When it asks something of them in another role's chat ("delivery-lead@ex",
// "the Delivery Manager's chat"), of this project or (Chief of Staff) of a product it serves, and the message has no link
// for that chat, the Stop hook gives the turn back once (role-gate.js stop; never when stop_hook_active) with the exact
// link. An item that names no chat is not looked for.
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
const ITS = re(`\\b(?:its|their) (?:own )?${CHAT}\\b`);
const LINK = /https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/g;

const titleOf = (names) => `\\b(?:${names.map((x) => esc(x).replace(/\\?-| /g, '[- ]')).join('|')})(?![- ]?\\d)\\b`;
// a project as people say it: its name, and without "-planning"
const spoken = (project) => [...new Set([project, project.replace(/-planning$/, '')])].filter(Boolean);
const NAME = (project) => `(?<![\\w@/.-])(?:${spoken(project).map((x) => esc(x).replace(/\\?-/g, '[- ]')).join('|')})(?![\\w@/-])`;

// the lines the owner is told something in, each with its sentences; quoted lines and code are nobody's ask
const linesOf = (text) => text.replace(/```[\s\S]*?(?:```|$)/g, ' ').split('\n').filter((l) => !/^\s*>/.test(l)).map((raw) => {
  const sentences = raw.replace(NOTHING, ' ').split(/(?<=[.!?;])\s+/).filter((s) => !isOver(s));
  return { raw, sentences, asks: sentences.some((s) => ASKS.test(s)) };
});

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
      .map((r) => ({ p, ...r, name: SN.sessionName(r.instance, p.team.prefix) })));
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
    const names = (p, b) => re(NAME(p.team.project)).test(b);
    // the products the line names; sure: it is labelled with one and names no other
    const about = (b) => {
      const label = all.filter((p) => re(`^[\\s>#*_•-]*(?:\\d+[.)]\\s*)?[*_]*${NAME(p.team.project)}[*_]*\\s*(?::|—|–|-\\s)`).test(b));
      const named = all.filter((p) => names(p, b));
      return label.length ? { named: label, sure: !named.some((p) => !label.includes(p)) } : { named, sure: false };
    };
    // a word of a product's spoken name ("the plugin") anywhere in the line: enough to rule another one out, not to choose
    const hints = (p, b) => spoken(p.team.project).pop().split('-').some((w) => w.length > 3 && re(`\\b${esc(w)}\\b`).test(b));
    // the word right before the role ("the plugin's Delivery Manager") chooses
    const beside = (p, raw, title) => Boolean(title) && spoken(p.team.project).pop().split('-').some((w) => w.length > 3 && re(`\\b${esc(w)}(?:['’]s)?\\s+${title}`).test(raw));
    // The one chat meant out of those a word could mean, or null. Where several projects have it, the line has to name the
    // project, or a word of its name right before the role; and unless it is labelled, nothing in it may point to another one.
    const pick = (l, given, title) => {
      left();
      const b = bare(l.raw);
      const from = given.filter((c) => ours(c.p));
      const { named, sure } = about(b);
      if (unsure && !named.length) return null;
      const pool = named.length ? from.filter((c) => named.includes(c.p)) : new Set(from.map((c) => c.p)).size > 1 ? from.filter((c) => beside(c.p, l.raw, title)) : from;
      const contradicted = (p) => !sure && all.some((x) => x !== p && hints(x, b));
      return pool.length === 1 && !contradicted(pool[0].p) ? pool[0] : null;
    };

    // ---- the chats the message sends the owner to ----
    const items = [];
    const item = (l, c) => { if (c && !items.some((x) => x.c === c && x.l === l)) items.push({ l, c }); };
    for (const l of lines.filter((x) => x.asks)) {
      left();
      const asked = l.sentences.filter((s) => ASKS.test(s));
      // by the name of the chat; one that two projects share is told apart as a role is
      const same = [...new Set(chats.map((c) => c.name))].map((n) => chats.filter((c) => c.name === n))
        .filter(([c]) => l.sentences.some((s) => re(NAMED(c)).test(s) && (asked.includes(s) || re(`\\b${CHAT}\\b`).test(s))));
      for (const cs of same) item(l, cs.length > 1 ? pick(l, cs) : ours(cs[0].p) ? cs[0] : null);
      if (same.length) continue;
      // by the role, as whose chat it is; "its chat" is that of the only role the line names
      const said = titles.filter((t) => re(t.re).test(l.raw));
      for (const t of said) if (asked.some((s) => re(`${t.re}(?:['’]s)?\\s+(?:own\\s+)?${CHAT}\\b`).test(s) || (said.length === 1 && ITS.test(s)))) item(l, pick(l, t.chats, t.re));
    }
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
      // on the line of another item it is that one's, so it hides no link that is missing here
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
