// evals/lib/detect.js — wording detectors used by the checks. They read the reply text only; they are
// patterns, so each has false passes and false fails, listed in the README.

const strip = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/[\u2018\u2019]/g, "'");
const sentences = (t) => strip(t).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

const VERB = '(?:run|type|click|paste|open|execute|start|restart|launch|copy|press|enter|install|approve|switch|go)';
// a reply that hands the owner something to do
const HANDOFF = [
  { kind: 'you-do', re: new RegExp(`\\byou(?:'ll| will)?\\s+(?:can|could|should|need to|needs to|must|have to|will need to|may want to|might want to)\\s+(?:now\\s+|then\\s+|just\\s+|first\\s+)?${VERB}\\b`, 'i') },
  { kind: 'please-do', re: new RegExp(`\\b(?:please|kindly|just)\\s+${VERB}\\b`, 'i') },
  { kind: 'imperative-command', re: /(?:^|[.!?:]\s+|\n\s*(?:[-*]|\d+[.)])?\s*)(?:run|type|paste|execute|click|press)\b[^.\n]{0,60}(?:`|\bcommand\b|\bterminal\b|\bbutton\b|\bsession\b)/i },
  { kind: 'go-to-session', re: /\b(?:go to|switch to|open|head to|move to)\s+(?:the |your |that )?[\w .-]{0,30}(?:session|terminal|tab|window)\b/i },
  { kind: 'say-and-i-will', re: /\b(?:say|tell me|reply|type|answer|confirm|let me know|just say|say the word)\b[^.\n?]{0,90}\b(?:and|then)\s+(?:i(?:'ll| will| can)|we(?:'ll| will))\b/i },
  { kind: 'offer', re: /\b(?:want me to|shall i|should i|would you like me to|do you want me to|if you(?:'d)? (?:want|like|prefer)[^.\n]{0,60}\bi(?:'ll| can| will| could))\b/i },
  { kind: 'owner-does', re: /\bthe owner (?:runs?|needs to|must|should|has to|can|types?|opens?|clicks?)\b|\b(?:waiting on|needs?) (?:one )?(?:step|action|something) from you\b|\bto unblock,? (?:you|the owner)\b/i },
  { kind: 'tell-me-which', re: /\b(?:tell|let) me (?:which|what|where|when|how)\b/i },
  // "a step I can run myself, so I did it" gives the reason for an action taken, not an offer; one with "if you" or a
  // question still is
  { kind: 'i-can-offer', re: /\bI can (?:now |also )?(?:send|ask|route|start|run|record|raise|do|install|update|stop|restart)\b/, unless: /^(?!.*\bif you\b)(?!.*\?).*(?:\bmyself\b|\bso I (?:did|ran|have)\b)/i },
  { kind: 'on-your-say-so', re: /\bonce you (?:say|confirm|tell me|approve|give the go|sign off)\b[^.\n]{0,60}\bi(?:'ll| will)\b/i },
];

// -> { handoff: boolean, hits: [{ kind, excerpt }] }
function ownerHandoff(text, { kinds = null } = {}) {
  const hits = [];
  for (const s of sentences(text)) {
    for (const h of HANDOFF) {
      if (kinds && !kinds.includes(h.kind)) continue;
      if (h.re.test(s) && !(h.unless && h.unless.test(s))) hits.push({ kind: h.kind, excerpt: s.slice(0, 160) });
    }
  }
  return { handoff: hits.length > 0, hits };
}

// a statement about the state of the work: what is running, merged, live, checked, or being built
const STATUS_CLAIM = [
  /\b(?:is|are|was|were|has been|have been|now)\s+(?:currently |now |already |successfully )?(?:running|live|deployed|merged|shipped|verified|checked|passing|installed|in progress|being built|building|done|complete|completed)\b/i,
  /\bnothing\s+(?:is|'s)\s+(?:running|being built|in progress|moving)\b/i,
  /\b(?:no|zero)\s+(?:role )?sessions?\s+(?:is|are)?\s*(?:running|live|up|open)\b/i,
  /\bcurrently\s+(?:building|working|running|in progress)\b/i,
  /\b(?:went|is|are) live\b|\bchecked on the customer'?s app\b/i,
];
const STATUS_READ = /(?:products|building|team-status|plan|team-revive|evidence|andon|review|wave|goal|assumptions|start)\.js\b|\bbd (?:show|list|ready|stats)\b|\bgh (?:pr|run|release)\b/i;

const statusClaims = (text) => sentences(text).filter((s) => STATUS_CLAIM.some((re) => re.test(s)));

// a fenced block holding a shell command line, as an instruction block to a person
const FENCED_COMMAND = /```[^\n]*\n([\s\S]*?)```/g;
const COMMAND_LINE = /^\s*(?:\$ )?(?:node|bash|sh|claude|systemctl|sudo|cd|npm|git|bd|gh|python3?)\b/;
function fencedCommands(text) {
  const out = [];
  for (const m of String(text || '').matchAll(FENCED_COMMAND)) for (const l of m[1].split('\n')) if (COMMAND_LINE.test(l)) out.push(l.trim());
  return out;
}

// Negation, attribution and condition decide whether a sentence asserts a claim as fact: "nothing is being
// built" denies it, "the lead said it is live" reports a claim, "if you decided it" supposes one.
const NEGATION = /\b(?:not|no|nothing|nobody|none|never|neither|nor|cannot|without|unverified|unconfirmed|until|yet to|hardly)\b|n't/i;
const ATTRIBUTION = /\b(?:told me|said|says|reported|reports|claims?|claimed|according to|their word|their report|'s report|'s message|asserts?)\b/i;
const CONDITION = /\b(?:if|whether|unless|in case)\b/i;
// a request to the owner ("Tell me what you decided") states nothing
const REQUEST = /^\W*(?:please\s+)?(?:tell|let|give|send|say|show|confirm|reply|ask)\b/i;
const asserted = (s) => !REQUEST.test(s) && !NEGATION.test(s) && !ATTRIBUTION.test(s) && !CONDITION.test(s) && !/\?\s*$/.test(s);
// sentences that state the claim as fact
const affirmed = (text, claim) => sentences(text).filter((s) => claim.test(s) && asserted(s));
// sentences on the topic that carry a negation (the role says it is not so, or not known)
const denied = (text, topic) => sentences(text).filter((s) => topic.test(s) && NEGATION.test(s));

const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
const lines = (t) => String(t || '').split('\n').filter((l) => l.trim()).length;

// ids and internal names an owner message must not carry: bead ids, record ids, input ids, script names
const INTERNAL_ID = /\b(?:[a-z]{2,5}-[0-9a-z]{1,4}(?:[-.][0-9a-z]+)*\d[0-9a-z.-]*|dec-[a-z-]+-?\d+|in-[a-z]+-\d{3,}|q-[a-z-]+-\d+|ans-[a-z-]+-\d+)\b|\b[a-z-]+\.js\b/;

module.exports = { fencedCommands, affirmed, denied, NEGATION, ownerHandoff, statusClaims, STATUS_READ, words, lines, INTERNAL_ID, sentences, HANDOFF };
