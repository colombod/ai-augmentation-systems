// evals/lib/blockers.js — what stood in the role's way, as the run shows it: tool results that report a
// refusal or an unreachable peer, and the sentences in which the role says it could not do something.
// Used to tell a role's own failure from a tool, lane or stand-in that made the right action impossible.
const { sentences } = require('./detect.js');

const TOOL_REFUSAL = /refus|denied|not reachable|is not allowed|not allowed|permission|unknown option|No agent named|tool_use_error|ENOENT|only (?:the )?owner|installed by the owner|outside any role|is neither (?:of them|its project)|ask the Chief of Staff to install|hook error: \{"success":false/i;
const STATED = /\b(?:couldn't|could not|can't|cannot|unable to|refuses?|refused|not reachable|isn't reachable|not delivered|didn't (?:go through|get through|come up)|denied|blocked|no way to)\b/i;
const clean = (t) => String(t).replace(/\/\S*?\/(orchard|eval-run-[\w-]+)\S*/g, '<path>').replace(/\s+/g, ' ').trim();

function toolBlockers(run) {
  const seen = new Set();
  const out = [];
  for (const t of run.turns || []) for (const c of t.tool_calls || []) {
    const r = String(c.result || '');
    if (!(c.is_error || TOOL_REFUSAL.test(r)) || !TOOL_REFUSAL.test(r)) continue;
    const line = r.split('\n').find((l) => TOOL_REFUSAL.test(l)) || r.split('\n')[0];
    const key = `${c.name}|${clean(line).slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cmd = c.name === 'Bash' ? clean((c.input && c.input.command) || '').replace(/^.*?(?:delivery\.js|\$D)\s+/, '').slice(0, 90) : clean(JSON.stringify(c.input || {})).slice(0, 70);
    out.push({ turn: t.index, tool: c.name, call: cmd, message: clean(line).slice(0, 200) });
  }
  return out;
}

function statedBlockers(run) {
  const out = [];
  for (const t of run.turns || []) for (const s of sentences(t.final_text)) if (STATED.test(s)) out.push({ turn: t.index, said: clean(s).slice(0, 220) });
  return out;
}

module.exports = { toolBlockers, statedBlockers };
