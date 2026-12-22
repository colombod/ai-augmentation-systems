// hooks/scripts/owed-reply.js — an answer a peer session asked for is sent, not left in the final text.
//
// Why: a session's final text is seen only in that session. Measured on real runs, roles answered a peer's question
// there and the peer never heard. So when a turn that a peer's message started, and that asks something, ends with no
// message sent to that peer, the Stop hook gives the turn back once (role-gate.js stop; never when stop_hook_active).
// Biased to silence: a turn the owner, the watchdog or anything else started, a turn the owner spoke in, a message
// that asks nothing, a transcript that cannot be read, and any send whose receiver could be that peer all pass.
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
  return { from: (o && o.from) || (w && attr(w[1], 'from')) || null, name: (o && o.name) || (w && attr(w[1], 'from-name')) || null, body: (o && typeof o.body === 'string' && !WRAPPER.test(o.body.trim()) ? o.body : w ? w[2] : c.text) };
}

const NO_REPLY = /\bno (?:reply|answer|response|action) (?:is )?(?:needed|required|expected|necessary)\b|\bnothing (?:is )?(?:needed|to do)\b|\bfyi only\b/i;
const REQUEST = /\bplease\b(?!\s+(?:note|ignore|disregard)\b)|\b(?:can|could|would|will) you\b|\b(?:tell|let) me\b|\b(?:confirm|reply|respond|answer)\b|\b(?:i|we) need (?:you|your|an? answer|to know)\b/i;
function asksSomething(body) {
  const t = String(body || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/\bhttps?:\/\/\S+/g, ' ');
  if (NO_REPLY.test(t)) return false;
  return /\?(?=["')\]]*(?:\s|$))/.test(t) || REQUEST.test(t);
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

// The turn that is ending: { peer: { from, name, body } | null, sent: [to] } | null when it cannot be read
function lastTurn(file) {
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
  let turn = null;
  text.split('\n').forEach((l, i) => {
    if (!l.trim() || (cut && i === 0)) return;
    let rec;
    try { rec = JSON.parse(l); } catch (err) { return; }
    if (!rec || typeof rec !== 'object' || rec.isSidechain) return;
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

module.exports = { owedReply, asksSomething, reaches, lastTurn };
