// hooks/scripts/owed-reply.js — an answer a peer session asked for is sent, not left in the final text.
//
// Why: a session's final text is seen only in that session. Measured on real runs, roles answered a peer's question
// there and the peer never heard. So when a turn that a peer's message started, and that asks something, ends with no
// message sent to that peer, the Stop hook gives the turn back once (role-gate.js stop; never when stop_hook_active).
// Only a peer session's message counts. The harness marks two other things as a peer's too, and neither can be
// answered: the watchdog's wake (from "watchdog:...", a host job with no session) and a subagent's hand-back (handback,
// senderTaskId: its run has ended). Biased to silence: a turn one of those or the owner started, a turn the owner spoke
// in, a message that asks nothing or opens as an answer, a transcript that cannot be read, and any send whose receiver
// could be that peer all pass. Taking an answer for a question would keep two sessions answering each other.
const fs = require('fs');
const T = require('../../scripts/lib/transcript.js');

const WINDOW = 8 * 1024 * 1024;
const SENDERS = new Set(['SendMessage', 'mcp__ccd_session_mgmt__send_message']);
const WRAPPER = /^(?:Another Claude session sent a message:\s*)?<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?<\/cross-session-message>/;
const attr = (s, k) => { const m = new RegExp(`(?:^|\\s)${k}="([^"]*)"`).exec(s); return m ? m[1] : null; };

// who a prompt record came from when a peer session sent it: { from, name, body } | null
function peerOf(rec, c) {
  const w = WRAPPER.exec(String(c.text).trim());
  const o = c.source === 'peer' ? c.origin || {} : null;
  // a headless run's prompt carries no origin; the harness's own wrapper around it says a peer sent it
  if (!o && !(c.source === 'tool' && w)) return null;
  const peer = { from: (o && o.from) || (w && attr(w[1], 'from')) || null, name: (o && o.name) || (w && attr(w[1], 'from-name')) || null, body: (o && typeof o.body === 'string' && !WRAPPER.test(o.body.trim()) ? o.body : w ? w[2] : c.text) };
  if (o && (o.handback || o.senderTaskId)) return null;
  if (/^watchdog:/i.test(String(peer.from || '')) || String(peer.body).trim().startsWith(T.WAKE_OPENING)) return null;
  return peer;
}

const NO_REPLY = /\bno (?:reply|answer|response|action) (?:is )?(?:needed|required|expected|necessary)\b|\bnothing (?:is )?(?:needed|to do)\b|\bfyi only\b/i;
// a message that opens as an answer or a status asks nothing unless it holds a question
const ANSWER = /^(?:in (?:reply|answer|response) to|re:|(?:the|my|your|our|here is the|here's the) (?:answer|reply|response)|answer(?:ing|ed)?\b|reply(?:ing)?\b|response\b|yes\b|no\b|done\b|confirmed\b|acknowledged\b|ack\b|merged\b|received\b|noted\b|understood\b|agreed\b|thanks\b|thank you\b|ok(?:ay)?\b)/i;
const ASKED_OF_YOU = /\b(?:can|could|would) you\b/i;
const VERB = 'tell|confirm|reply|respond|answer|send|review|check|verify|merge|close|run|fix|give|report|update|rebase|open|say|deploy|look|approve|assign|record|refine|add|remove|set|start|stop|resume|find|show|list|explain|decide|let (?:me|us) know';
// "please <verb>", but not what asks for nothing back
const PLEASE = /\bplease\s+(?!don['’]?t\b|do\s+not\b|never\b|note\b|ignore\b|disregard\b|see\b|find\s+attached\b)[a-z]{2,}/i;
// an imperative that opens a sentence and names what it is about ("Confirm the sha", not "Review done")
const IMPERATIVE = new RegExp(`(?:^|[.!?:;]\\s+|\\n)\\s*(?:[-*]\\s+|\\d+[.)]\\s+)?(?:${VERB})\\s+(?:me|us|the|a|an|this|that|these|those|it|them|your|whether|which|what|when|how|why|back|PR|[a-z]+-[\\w.]*\\d[\\w.]*)\\b`, 'i');
// an offer, not a request
const COURTESY = /\blet (?:me|us) know (?:if|when|whenever|should) (?:you|there|anything|something|any)\b[^.!?\n]*/gi;
const prose = (body) => String(body || '').replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/^\s*>.*$/gm, ' ').replace(/\bhttps?:\/\/\S+/g, ' ')
  .replace(/"[^"\n]*"|“[^”\n]*”/g, ' ').replace(/(^|[\s(])'[^'\n]+'(?=[\s.,;:!?)]|$)/g, '$1 ').replace(COURTESY, ' ').trim();
function asksSomething(body) {
  const t = prose(body);
  if (NO_REPLY.test(t)) return false;
  if (/\?(?=["')\]]*(?:\s|$))/.test(t) || ASKED_OF_YOU.test(t)) return true;
  return !ANSWER.test(t) && (PLEASE.test(t) || IMPERATIVE.test(t));
}

const plain = (x) => String(x || '').trim().toLowerCase().replace(/\s*\[[0-9a-z]+\]$/, '').replace(/@.*$/, '');
// whether a send's receiver is this peer, or cannot be told from it
function reaches(to, peer) {
  const t = String(to || '').trim();
  if (!t || (peer.from && t === peer.from)) return true;
  if (/^[a-z]+:/i.test(t)) return true; // another address: which session holds it is not known here
  if (!peer.name) return true;
  const a = plain(t); const b = plain(peer.name);
  // builder-1 may run as builder-92: the same role counts
  return a === b || a.replace(/-[0-9a-z]{1,4}$/, '') === b.replace(/-[0-9a-z]{1,4}$/, '');
}

// The session's latest records, a subagent's left out; null when the transcript cannot be read
function records(file) {
  let text;
  let cut = false;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, WINDOW);
    cut = len < size;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch (err) { return null; }
  return text.split('\n').flatMap((l, i) => {
    if (!l.trim() || (cut && i === 0)) return [];
    try { const rec = JSON.parse(l); return rec && typeof rec === 'object' && !rec.isSidechain ? [rec] : []; } catch (err) { return []; }
  });
}

// The turn that is ending: { peer: { from, name, body } | null, sent: [to] } | null when it cannot be read
function lastTurn(file) {
  const all = records(file);
  if (!all) return null;
  let turn = null;
  all.forEach((rec) => {
    if (rec.type === 'assistant') {
      for (const b of (rec.message && Array.isArray(rec.message.content) ? rec.message.content : [])) {
        if (turn && b && b.type === 'tool_use' && SENDERS.has(b.name)) turn.sent.push(String((b.input && (b.input.to || b.input.session_id)) || ''));
      }
      return;
    }
    const c = T.classifyRecord(rec);
    if (!c) return;
    // said into the running turn: the owner's words make it the owner's turn
    if (rec.type === 'attachment') { if (turn && c.source === 'human') turn.peer = null; return; }
    // text the harness adds inside a turn (a loaded skill, a hook's reason) starts none
    if (rec.isMeta === true && c.source !== 'peer') return;
    turn = { peer: peerOf(rec, c), sent: [] };
  });
  return turn;
}

// { reason, peer } when the ending turn owes a peer an answer, else null. Never throws.
function owedReply(file) {
  try {
    const t = file ? lastTurn(file) : null;
    if (!t || !t.peer || !asksSomething(t.peer.body) || t.sent.some((to) => reaches(to, t.peer))) return null;
    const to = t.peer.from || t.peer.name;
    if (!to) return null;
    return { peer: t.peer, reason: `${t.peer.name || 'A peer session'} asked you something and got no message: it does not see your final text.\nSend the answer now with SendMessage to "${to}" (one short message), then end the turn.` };
  } catch (err) { return null; }
}

module.exports = { records, SENDERS, owedReply, asksSomething, reaches, lastTurn };
