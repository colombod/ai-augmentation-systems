// scripts/lib/stop-words.js — whether what the owner says asks for a stop: 'stop' (an order for the whole team, carried
// out as it stands), 'ask' (near one and not clear: the owner is asked at once, and nothing new starts until then) or
// null. The rule, not a list of phrases:
//   1. A message is read clause by clause, without what stands in quotation marks. The clearest clause decides.
//   2. A clause counts when a stop verb gives an order in it. A question, a denial, a reason asked for, and a report
//      of what stopped do not.
//   3. What the verb is about decides: the work as a whole (nothing named, "it", "them", "everything", "the team") is a
//      stop; one named activity ("stop working on the login page") is none; anything else is asked.
//   4. An end time changes nothing: "until tomorrow" is a stop now, and the owner's Yes resumes it. A condition or a
//      later start ("when the build is red", "at noon") is asked.
// It leans to asking: a question too many costs the owner one tap, a stop not heard costs their trust.
const norm = (s) => String(s || '').normalize('NFKC').replace(/[‘’ʼ]/g, "'").toLowerCase();
const re = (...parts) => new RegExp(parts.join(''), 'u');

// a verb that means a stop whatever follows it, and one that does only when it is about the whole
const STRONG = 'stop|halt|pause|freeze|suspend|cease';
const WEAK = 'kill|hold|quit|end|abort|cancel';
const PAST = 'stopped|halted|paused|frozen|suspended|shut down|turned off';
// "shut it all down", "turn everything off", "shut down the team", "put everything on hold", "bring it to a halt"
const SPLIT = /\b(?:(shut|stand|power)((?:\s+\S+){0,3}?)\s+down|(turn|switch)((?:\s+\S+){0,3}?)\s+off|(put|bring)((?:\s+\S+){1,4}?)\s+(?:on hold|on pause|to an? (?:halt|stop|end)))\b/u;
// said about the whole: the words an object may be made of, and those that add nothing to it
const WHOLE = new Set('it them everything everyone everybody all team teams agents agent sessions work working project projects product products'.split(' '));
const PLAIN = new Set('the a my our your whole entire every each of and this that these those please now right immediately instantly completely absolutely totally at once straight away for good today already just'.split(' '));
const SWEAR = /^(?:f\w*ck\w*|bloody|damn\w*|hell)$/u;
const END = /\s*\b(?:until|till|unless (?:i|we) (?:say|tell)|for (?:now|today|tonight|the |a |an |\d))\b.*$/u;
const CONDITION = /^(?:when|once|after|unless|if|whenever|as soon as|before)\b/u;
// where a new thought starts with no comma before it
const NEXT = /^(?:you|i|we|he|she|they|or|because|since|so|as|how|do|don't|i'm|you're)$/u;
const QUESTION = /^(?:why|how|hows|what|when|where|who|which|did|do you|does|have|has|is|are|was|were|should|shall)\b/u;
const POLITE = /^(?:(?:can|could|would|will)\s+you|(?:can|could)\s+we)\b/u;
const REASON = /\bwhy\b|\bhow'?s?\s+come\b/u;
const NEGATED = /\b(?:not|never|no longer|without|cannot|nobody|refuse|avoid|dont|wont|cant)\b|n't\b/u;
const GO_ON = /\b(?:keep|keeps|continue|carry on|go on)\b/u;
// before the verb: words that leave it an order ("I said", "so please", "I want you to", "everybody"), and those that
// make it something else ("the watchdog will stop", "an explicit stop", "they stop")
const REPORTED = /\b(?:the|a|an|this|that|to|will|would|may|might|does|do|i|he|she|it|they|which|who|when|if|its|their|and|or|of|on|by|for|as|say|says|saying)$|\b(?:a|an)(?: \S+){1,2}$/u;
const ORDERED = /\b(?:want|need|like|have|has|had|must|got) (?:(?:you|them|it|everyone|everybody|all|the team) )?(?:all )?to$|\b(?:tell|telling|ask|asking|asked|told) (?:you|them|everyone|everybody|all|the team|the agents) (?:all )?to$|^(?:(?:so|ok|okay|well|please|just|do|now) )+$/u;
// "get everything stopped", "it must be stopped", "all agents stopped now"
const PUT_AS_ORDER = re('\\b(?:get|want|need)\\b(?!.*\\b(?:know|if|whether|when)\\b).*\\b(?:', PAST, ')\\b|\\b(?:must|should|has to|have to|needs to) be (?:', PAST, ')\\b|\\b(?:', PAST, ')\\s+(?:right\\s+)?now\\b|^(?:', PAST, ')\\s+(?:until|till)\\b');
// a clause that only says to hold still
const STILL = /^(?:(?:so|ok|okay|but|please|now|just|for the moment|for now|at the moment) )*(?:wait|hold on|hold off|hold it|do nothing|enough|that's enough|stand by|not now)(?: (?:please|now|for now|a moment|a minute|a second))*$/u;
const FIRST = re('^(?:', STRONG, '|', PAST, '|shut)\\b');
// talk, and work on one named thing: clear, and no stop of the team
const ONE_THING = /^(?:\S+ing\s+)?(?:(?:the|all|any|your)\s+)*(?:work|working)\s+(?:on|for)\s+(.*)$/u;
const TALK = /^(?:\w+ )?(?:ask|tell|talk|say|explain|apologi[sz]|wait|repeat|nagg|ping|messag|report|answer|complain|lectur|bother|writ|email|show|giv)ing\b/u;

// what stands in quotation marks is somebody else's; a message that is all quotation is read as it stands
function spoken(text) {
  const bare = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|^\s*>.*$/gmu, ' ');
  return /[\p{L}]/u.test(bare) ? bare : text.replace(/["“”]/gu, ' ');
}
// "work on ...": the project is the whole; a bare name may be the project's ("all work on" it is a stop, else asked);
// "the ..." and what carries a number are one item
function onThing(thing, all) {
  const words = thing.split(/\s+/u);
  if (words.some((x) => WHOLE.has(x))) return words.every((x) => WHOLE.has(x) || PLAIN.has(x)) ? 'stop' : 'ask';
  if (/^(?:this|that|these|those)$/u.test(thing)) return 'ask';
  if (/^(?:the|a|an|my|our|your|this|that|these|those)\b|\d/u.test(thing)) return null;
  return all ? 'stop' : 'ask';
}
// the words after the verb -> 'stop' | 'ask' | null
function about(object, strong) {
  const o = object.replace(END, '').replace(/\bat once\b/u, 'now').replace(/^\s*do nothing$/u, '').trim();
  if (strong && TALK.test(o)) return null;
  const thing = strong && ONE_THING.exec(o);
  if (thing) return onThing(thing[1], /\ball\b/u.test(o.slice(0, -thing[1].length)));
  let whole = false;
  const words = o.split(/\s+/u).filter(Boolean);
  for (const [i, w] of words.entries()) {
    if (CONDITION.test(words.slice(i).join(' '))) return 'ask';
    if (WHOLE.has(w)) { whole = true; continue; }
    if (PLAIN.has(w) || SWEAR.test(w)) continue;
    if (i && NEXT.test(w)) break;
    // the whole was named, and what follows does not narrow it
    if (whole && !/^(?:on|from|in|at|with|about|for|to)$|ing$/u.test(w)) break;
    return strong ? 'ask' : null;
  }
  // "stop that": what "that" is, only the owner knows
  if (!whole && words.some((w) => /^(?:this|that|these|those)$/u.test(w))) return 'ask';
  return whole || strong ? 'stop' : null;
}
function readClause(c, question) {
  const lead = c.replace(/^(?:(?:so|ok|okay|well|hey|and|but|then|please)\s+)+/u, '');
  if (REASON.test(lead) || QUESTION.test(lead)) return null;
  // "stop everything?" may be an order as well as a question; "everything stopped?" is none
  if (question && !POLITE.test(lead)) return FIRST.test(lead) && readClause(c, false) ? 'ask' : null;
  if (STILL.test(c)) return 'ask';
  const split = SPLIT.exec(c);
  const m = split || re('(?<![-\\w/.])(?:', STRONG, '|', WEAK, ')(?![-\\w/]|\\.\\w)').exec(c);
  const pre = m ? c.slice(0, m.index).trim() : c;
  if (PUT_AS_ORDER.test(c)) return NEGATED.test(c) ? null : 'stop';
  if (!m || NEGATED.test(pre)) return null;
  // "stand down", with nothing named, is said to the team
  if (split && /^(?:shut|stand|power) down(?: (?:now|please))*$/u.test(c.slice(m.index).replace(END, '')) && (!pre || POLITE.test(pre) || ORDERED.test(pre) || ORDERED.test(`${pre} `) || pre.split(' ').every((x) => WHOLE.has(x)))) return 'stop';
  const strong = !split && re('^(?:', STRONG, ')$').test(m[0]);
  const is = about(split ? `${split[2] || split[4] || split[6] || ''} ${c.slice(m.index + m[0].length)}` : c.slice(m.index + m[0].length), strong);
  if (!is || !pre || POLITE.test(pre) || ORDERED.test(`${pre} `) || ORDERED.test(pre)) return is;
  if (REPORTED.test(pre)) return null;
  // some words before it that are no known way to order: a short outburst that names the whole is a stop, else asked
  const words = pre.split(/\s+/u);
  const named = c.slice(m.index).split(' ').some((w) => WHOLE.has(w)) || words.every((w) => WHOLE.has(w));
  if (words.length <= 4) return named ? is : 'ask';
  return is === 'stop' ? 'ask' : null;
}
// -> { is: 'stop' | 'ask' | null, value: 'stopped' | 'paused', all: whether the words say everything }
function readStop(text) {
  const t = spoken(norm(text));
  const found = [];
  for (const s of t.match(/(?:[^.!?\n]|[.!?](?=\w))+[.!?]*/gu) || []) {
    for (const c of s.split(/[,;:!?()]+|\.+(?!\w)|\s+(?:and|but|then)\s+|\s+-+\s+/u).map((x) => x.replace(/\s+/gu, ' ').trim()).filter(Boolean)) found.push(readClause(c, /\?/u.test(s)));
  }
  let is = found.includes('stop') ? 'stop' : found.includes('ask') ? 'ask' : null;
  // "stop everything and keep working" says both
  if (is === 'stop' && GO_ON.test(t)) is = 'ask';
  return { is, value: /\b(?:pause|freeze|suspend|hold)\b/u.test(t) && !/\b(?:stop|halt|shut|kill|cease|off)/u.test(t) ? 'paused' : 'stopped', all: /\b(?:everything|everywhere|all|every\s+(?:product|project|team))\b/u.test(t) };
}

module.exports = { readStop, norm };
