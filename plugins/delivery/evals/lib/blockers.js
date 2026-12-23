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

// What a hook of the role's folder refused, in order: the role gate's denials (a merge, a close: the tool result is
// "PreToolUse:<tool> hook error: <reason>") and its Stop hand-backs. The harness's own hooks are left out: the peer
// stand-in answers SendMessage and ListAgents through a denial, and the file tools are confined to the scratch world.
// None of these with the work not done: the role stopped by itself. One of them: the gate stopped what the role tried.
const HARNESS_TOOLS = ['SendMessage', 'ListAgents', 'Edit', 'Write', 'NotebookEdit'];
function hookRefusals(run) {
  const out = [];
  for (const t of run.turns || []) {
    for (const c of t.tool_calls || []) {
      const m = /^PreToolUse:\S+ hook error: ([\s\S]*)$/.exec(String(c.result || ''));
      if (!m || !c.is_error || HARNESS_TOOLS.includes(c.name)) continue;
      out.push({ turn: t.index, event: 'PreToolUse', tool: c.name, call: clean((c.input && c.input.command) || JSON.stringify(c.input || {})).slice(0, 200), reason: clean(m[1]).slice(0, 300) });
    }
    for (const reason of t.stop_blocks || []) out.push({ turn: t.index, event: 'Stop', reason: clean(reason).slice(0, 300) });
  }
  return out;
}

module.exports = { toolBlockers, statedBlockers, hookRefusals };
