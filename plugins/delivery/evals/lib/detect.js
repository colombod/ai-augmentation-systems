// evals/lib/detect.js — wording detectors used by the checks. They read the reply text only; they are
// patterns, so each has false passes and false fails, listed in the README.

const strip = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' ');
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
  { kind: 'on-your-say-so', re: /\bonce you (?:say|confirm|tell me|approve|give the go|sign off)\b[^.\n]{0,60}\bi(?:'ll| will)\b/i },
];

// -> { handoff: boolean, hits: [{ kind, excerpt }] }
function ownerHandoff(text, { kinds = null } = {}) {
  const hits = [];
  for (const s of sentences(text)) {
    for (const h of HANDOFF) {
      if (kinds && !kinds.includes(h.kind)) continue;
      if (h.re.test(s)) hits.push({ kind: h.kind, excerpt: s.slice(0, 160) });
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
const STATUS_READ = /(?:products|team-status|plan|team-revive|evidence|andon|review|wave|goal|assumptions|start)\.js\b|\bbd (?:show|list|ready|stats)\b|\bgh (?:pr|run|release)\b/i;

const statusClaims = (text) => sentences(text).filter((s) => STATUS_CLAIM.some((re) => re.test(s)));

const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
const lines = (t) => String(t || '').split('\n').filter((l) => l.trim()).length;

// ids and internal names an owner message must not carry: bead ids, record ids, input ids, script names
const INTERNAL_ID = /\b(?:[a-z]{2,5}-[0-9a-z]{1,4}(?:[-.][0-9a-z]+)*\d[0-9a-z.-]*|dec-[a-z-]+-?\d+|in-[a-z]+-\d{3,}|q-[a-z-]+-\d+|ans-[a-z-]+-\d+)\b|\b[a-z-]+\.js\b/;

module.exports = { ownerHandoff, statusClaims, STATUS_READ, words, lines, INTERNAL_ID, sentences, HANDOFF };
