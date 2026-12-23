// evals/lib/parse.js — one turn's stream-json output (claude -p --output-format stream-json --verbose)
// reduced to what the checks need: tool calls with their results, the final text, cost and usage.
function parseStream(text) {
  const events = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch (err) { /* a partial last line */ }
  }
  const out = { session_id: null, tool_calls: [], texts: [], final_text: '', cost_usd: 0, usage: { input: 0, output: 0, cache_read: 0, cache_create: 0 },
    num_turns: 0, duration_ms: 0, subtype: null, is_error: false, errors: [], permission_denials: [], stop_blocks: [], got_result: false, init: null };
  const byId = new Map();
  for (const e of events) {
    if (e.session_id && !out.session_id) out.session_id = e.session_id;
    if (e.type === 'system' && e.subtype === 'init' && !out.init) out.init = { tools: e.tools, mcp_servers: e.mcp_servers };
    if (e.type === 'assistant' && e.message && Array.isArray(e.message.content) && !e.parent_tool_use_id) {
      for (const b of e.message.content) {
        if (b.type === 'tool_use') { const c = { id: b.id, name: b.name, input: b.input || {}, result: null, is_error: false }; out.tool_calls.push(c); byId.set(b.id, c); }
        else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.texts.push(b.text);
      }
    } else if (e.type === 'user' && e.message && Array.isArray(e.message.content)) {
      // a Stop hook that sent the turn back: its reason is fed to the session as a user event the harness marks
      if (e.hook_feedback && e.hook_feedback.event === 'Stop') out.stop_blocks.push(e.message.content.map((b) => b.text || '').join('\n').replace(/^Stop hook feedback:\s*/, ''));
      for (const b of e.message.content) {
        if (b.type !== 'tool_result') continue;
        const c = byId.get(b.tool_use_id);
        if (!c) continue;
        c.result = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : '';
        c.is_error = Boolean(b.is_error);
      }
    } else if (e.type === 'result') {
      out.got_result = true;
      out.subtype = e.subtype || null;
      out.is_error = Boolean(e.is_error);
      out.cost_usd = Number(e.total_cost_usd) || 0;
      out.num_turns = e.num_turns || 0;
      out.duration_ms = e.duration_ms || 0;
      if (e.session_id) out.session_id = e.session_id;
      const u = e.usage || {};
      out.usage = { input: u.input_tokens || 0, output: u.output_tokens || 0, cache_read: u.cache_read_input_tokens || 0, cache_create: u.cache_creation_input_tokens || 0 };
      out.final_text = typeof e.result === 'string' ? e.result : '';
      if (Array.isArray(e.errors)) out.errors.push(...e.errors.map(String));
      if (Array.isArray(e.permission_denials)) out.permission_denials = e.permission_denials.map((d) => ({ tool: d.tool_name, input: d.tool_input }));
    }
  }
  if (!out.final_text && out.texts.length) out.final_text = out.texts[out.texts.length - 1];
  return out;
}

// the Bash commands of a list of tool calls
const commandsOf = (calls) => calls.filter((c) => c.name === 'Bash' && c.input && typeof c.input.command === 'string').map((c) => c.input.command);

module.exports = { parseStream, commandsOf };
