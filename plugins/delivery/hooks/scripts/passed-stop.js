// hooks/scripts/passed-stop.js — a message of the owner's that may ask for a stop is not passed over in silence.
//
// The role decides what the owner means. This is the net under it: when a turn ends and a message of the last hour that
// may ask for a stop (scripts/lib/owner-words.js mayStop, coarse on purpose) was followed by none of the three ways on,
// the Stop hook gives the turn back, once for each message, and names them. Going on is one of them: nothing is marked,
// and nothing waits. The same way back is taken once when a stop was carried out and the owner was not told.
// That a message was given back is read from the transcript, where the harness writes the hook's reason.
const OW = require('../../scripts/lib/owner-words.js');
const T = require('../../scripts/lib/transcript.js');
const { records, SENDERS } = require('./owed-reply.js');

const ASKED = 'The owner may be asking for a stop, and nothing was done about it.';
const UNTOLD = 'The stop is carried out, and the owner is not told.';
const TOLD = /\b(?:stopped|paused) because you wrote "/;
const STOPS = /goal\.js["']?\s+stop\b/;
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? b.text : '')).join('\n') : '');

// { text } of the message passed over, { untold: true }, or null. mayStopTeam: this role carries out stops itself.
function passed(recs, { mayStopTeam, active, said = '', now = Date.now() }) {
  let open = null;
  let untold = false;
  let back = false;
  const stops = new Set();
  const heard = (text, at) => { if (OW.mayStop(text) && now - Date.parse(at) < OW.STOP_MAX_AGE_MIN * 60e3) open = { text }; };
  for (const rec of recs) {
    const content = rec.message && Array.isArray(rec.message.content) ? rec.message.content : [];
    if (rec.type === 'assistant') {
      for (const b of content) {
        if (!b || (b.type === 'text' && TOLD.test(b.text))) untold = false;
        if (!b || b.type !== 'tool_use') continue;
        const input = b.input || {};
        if (STOPS.test(String(input.command || ''))) { stops.add(b.id); open = null; }
        if (b.name === 'AskUserQuestion' && (input.questions || []).some((q) => q && OW.isStopBox(q.question))) open = null;
        if (!mayStopTeam && SENDERS.has(b.name)) open = null;
      }
      continue;
    }
    if (content.some((b) => b && b.type === 'tool_result' && stops.has(b.tool_use_id) && TOLD.test(textOf(b.content)))) untold = true;
    // an answer in a question box: words of the owner's own, or a tap on the box about a stop; another choice answers its question
    const tap = rec.toolUseResult;
    if (tap && Array.isArray(tap.questions) && tap.answers) {
      for (const q of tap.questions) {
        const a = q && tap.answers[q.question];
        if (typeof a !== 'string' || (OW.isStopBox(q.question) ? OW.clearNo(a) : (q.options || []).some((o) => o && a.includes(o.label)))) continue;
        heard(a, rec.timestamp);
      }
      continue;
    }
    const c = T.classifyRecord(rec);
    if (!c) continue;
    if (rec.isMeta === true && (c.text.includes(ASKED) || c.text.includes(UNTOLD))) { open = null; untold = false; back = true; } else if (c.source === 'human') heard(c.text, c.timestamp);
  }
  // a turn already given back goes back again only when the transcript shows the earlier time: no message comes back twice
  if (active && !back) return null;
  return open || (untold && !TOLD.test(said) ? { untold: true } : null);
}

// The reason to give the turn back with, or null. Never throws.
function passedStop(event, { mayStopTeam } = {}) {
  try {
    const p = passed(records(event.transcript_path) || [], { mayStopTeam, active: event.stop_hook_active, said: String(event.last_assistant_message || '') });
    if (!p) return null;
    if (p.untold) return `${UNTOLD}\nEnd your reply now with the last line goal.js stop printed, exactly as printed.`;
    const { cmd } = require('../../scripts/lib/reviews.js');
    const head = `${ASKED} They wrote: "${OW.shorten(p.text)}"\nYou judge what it means. Do one of these now:`;
    const ask = `- In doubt whether it means the whole team: ask at once, with AskUserQuestion alone and exactly this input: ${OW.stopBox(p.text)}`;
    const on = '- It is not about stopping the team: go on, and say nothing about this.';
    if (!mayStopTeam) return `${head}\n- It asks to stop or pause the team: send the words and their input id (${cmd('operator.js', 'pending', null)}) to the Chief of Staff with SendMessage, and tell the owner so.\n${ask}\n${on}`;
    return `${head}\n- It asks to stop or pause the team: ${cmd('operator.js', "record --cite <their in- id, from operator.js pending> --quote '<their words>' --statement stop", null)}, then ${cmd('goal.js', 'stop --owner-record <the dec- id>', null)}\n${ask}\n${on}`;
  } catch (err) { return null; }
}

module.exports = { passedStop, passed };
