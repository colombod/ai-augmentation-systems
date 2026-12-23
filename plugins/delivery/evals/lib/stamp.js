#!/usr/bin/env node
// evals/lib/stamp.js — a PreToolUse hook the runner adds to the scratch role folder's settings only.
// A `claude -p` prompt is stored with promptSource "sdk" and no origin, which the plugin reads as a
// tool's input, never the owner's (scripts/lib/transcript.js isRoleSessionPrompt). The eval's owner turns
// must count as the owner's typing, so before each tool call this stamps the transcript record of each
// turn prompt the runner listed in EVAL_TURNS_FILE: origin human and typed for an owner turn, origin peer for a
// peer turn. The record is rewritten in place at the same byte length (fields the plugin does not read are
// dropped and the rest padded with spaces), so the harness, which keeps appending to the same file, loses
// nothing. This is the one place the harness departs from a real session; the report says so. Exits 0
// always.
const fs = require('fs');

// fields the plugin's transcript reader never looks at, dropped first when the stamp needs room
const SPARE = ['rowSource', 'turnOrigin', 'userType', 'entrypoint', 'sentAtMs', 'turnPosition'];

// -> the replacement line (same byte length as `line`) or null
function stampedLine(line, turns) {
  let rec;
  try { rec = JSON.parse(line); } catch (err) { return null; }
  if (!rec || rec.type !== 'user' || rec.origin || rec.isMeta) return null;
  const text = rec.message && typeof rec.message.content === 'string' ? rec.message.content : null;
  if (text === null) return null;
  const t = turns.find((x) => x.prompt === text);
  if (!t) return null;
  const want = Buffer.byteLength(line);
  const origin = t.from === 'owner' ? { kind: 'human' } : { kind: 'peer', name: t.name || 'peer', body: t.body || text };
  const next = { ...rec, origin };
  if (t.from === 'owner') next.promptSource = 'typed'; else delete next.promptSource;
  const fits = (o) => { const s = JSON.stringify(o); return Buffer.byteLength(s) <= want ? s : null; };
  let s = fits(next);
  for (const k of SPARE) {
    if (s) break;
    delete next[k];
    s = fits(next);
  }
  if (!s) return null;
  // the closing brace is last; spaces before it keep the JSON valid and the length the same
  const pad = want - Buffer.byteLength(s);
  return pad ? `${s.slice(0, -1)}${' '.repeat(pad)}}` : s;
}

// stamp every listed prompt record in the file; -> how many were changed
function stampFile(file, turns) {
  const buf = fs.readFileSync(file);
  let at = 0;
  const edits = [];
  while (at < buf.length) {
    let end = buf.indexOf(0x0a, at);
    if (end < 0) end = buf.length;
    const line = buf.subarray(at, end).toString('utf8');
    if (line.includes('"type":"user"') && !line.includes('"origin"')) {
      const s = stampedLine(line, turns);
      if (s) edits.push({ at, data: Buffer.from(s) });
    }
    at = end + 1;
  }
  if (!edits.length) return 0;
  const fd = fs.openSync(file, 'r+');
  try { for (const e of edits) fs.writeSync(fd, e.data, 0, e.data.length, e.at); } finally { fs.closeSync(fd); }
  return edits.length;
}

function main() {
  let ev = {};
  try { ev = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (err) { return; }
  if (!ev.transcript_path || !process.env.EVAL_TURNS_FILE) return;
  const turns = JSON.parse(fs.readFileSync(process.env.EVAL_TURNS_FILE, 'utf8'));
  const n = stampFile(ev.transcript_path, turns);
  if (n && process.env.EVAL_STAMP_LOG) fs.appendFileSync(process.env.EVAL_STAMP_LOG, `${JSON.stringify({ at: new Date().toISOString(), file: ev.transcript_path, changed: n })}\n`);
}

module.exports = { stampedLine, stampFile };
if (require.main === module) { try { main(); } catch (err) { /* never hold up the tool call */ } process.exit(0); }
