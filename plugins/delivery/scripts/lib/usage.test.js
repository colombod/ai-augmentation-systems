// scripts/lib/usage.test.js — what the budget can measure (R-31 probe, R-34): transcript tokens and the
// status line's weekly reading.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const U = require('./usage.js');
const { statusline, show } = require('../usage.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
const reply = (id, at, usage, model = 'claude-sonnet-5-6') => JSON.stringify({ type: 'assistant', timestamp: at, message: { id, model, usage } });

function team(root, files) {
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  const instances = Object.fromEntries(files.map((f, i) => [`builder-${i + 1}`, { session_id: `s${i}`, transcript_path: f, last_seen: '2026-10-12T00:00:00Z' }]));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances }));
}

test('R-34 measurable: a streamed reply counts once, cost-weighted by kind and model, only since the period start', () => {
  const root = tmp();
  const dir = tmp();
  const a = path.join(dir, 'a.jsonl');
  const u = { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 10000, output_tokens: 100 };
  fs.writeFileSync(a, [
    reply('m1', '2026-10-12T10:00:00Z', u), reply('m1', '2026-10-12T10:00:01Z', u), // one message streamed on two lines
    reply('m2', '2026-10-12T11:00:00Z', u, 'claude-opus-5-6'),
    reply('m0', '2026-10-01T09:00:00Z', u), // before the period
    '{"type":"user","message":{"content":"not usage"}}', '{torn',
  ].join('\n'));
  // an earlier session of the same role directory and a subagent transcript are the team's too
  fs.writeFileSync(path.join(dir, 'b.jsonl'), reply('m3', '2026-10-12T12:00:00Z', { output_tokens: 10 }));
  fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-1.jsonl'), reply('m4', '2026-10-12T12:30:00Z', { input_tokens: 7 }));
  team(root, [a]);
  const one = 1000 + 0.05 * 10000 + 5 * 100; // 2000 sonnet input equivalents; Opus 5.6 is twice that
  const r = U.tokensSince(root, '2026-10-05T00:00:00Z');
  assert.equal(r.files, 3);
  assert.equal(Math.round(r.tokens * 100) / 100, one + one * 2 + 50 + 7);
  // cached per file: an unchanged file is not rescanned; an appended reply is counted
  assert.ok(fs.existsSync(path.join(root, '.delivery', 'usage', 'transcripts.json')));
  fs.appendFileSync(a, `\n${reply('m5', '2026-10-12T13:00:00Z', { output_tokens: 2 })}`);
  assert.equal(Math.round(U.tokensSince(root, '2026-10-05T00:00:00Z').tokens * 100) / 100, one + one * 2 + 50 + 7 + 10);
  // no roster, no transcripts: zero, said plainly
  assert.match(U.tokensSince(tmp(), '2026-10-05T00:00:00Z').note, /no role transcripts/);
});

test('R-31 probe: the status line weekly reading is kept, and read only while fresh and before its reset', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), '{}');
  const resets = Date.parse('2026-10-13T12:00:00Z') / 1000;
  const input = { workspace: { current_dir: root }, rate_limits: { seven_day: { used_percentage: 85, resets_at: resets }, five_hour: { used_percentage: 97, resets_at: resets } } };
  assert.equal(statusline(input, { now: '2026-10-12T23:00:00Z' }), 'week 85% used');
  const s = U.readSnapshot(root, '2026-10-12T23:30:00Z');
  assert.equal(s.usedPct, 85);
  assert.equal(s.periodStart, '2026-10-06T12:00:00.000Z');
  assert.equal(U.readSnapshot(root, '2026-10-13T06:00:00Z'), null, 'older than six hours');
  assert.equal(statusline({ workspace: { current_dir: root } }), 'week usage not reported', 'an API-key session has no rate_limits');
  U.writeSnapshot(root, U.snapshotOf(input, '2026-10-13T11:00:00Z'));
  assert.equal(U.readSnapshot(root, '2026-10-13T12:30:00Z'), null, 'the window reset');
});

test('PR 54 I-3: a streamed reply counts at its largest reading, as Claude Code writes them (output tokens grow line by line)', () => {
  const root = tmp();
  const f = path.join(tmp(), 's.jsonl');
  const at = '2026-10-12T10:00:00Z';
  // three content blocks of one message: thinking, text, tool_use; usage grows to the final count
  fs.writeFileSync(f, [
    reply('msg_1', at, { input_tokens: 3, cache_creation_input_tokens: 2000, cache_read_input_tokens: 40000, output_tokens: 7 }),
    reply('msg_1', at, { input_tokens: 3, cache_creation_input_tokens: 2000, cache_read_input_tokens: 40000, output_tokens: 312 }),
    reply('msg_1', at, { input_tokens: 3, cache_creation_input_tokens: 2000, cache_read_input_tokens: 40000, output_tokens: 24335 }),
  ].join('\n') + '\n');
  const r = U.tokensSince(root, '2026-10-01T00:00:00Z', { files: [f] });
  assert.equal(r.messages, 1);
  assert.equal(r.tokens, 3 + 1.25 * 2000 + 0.05 * 40000 + 5 * 24335);
});

test('PR 54 Copilot 637: the period start cuts at the message time, not the hour', () => {
  const f = path.join(tmp(), 'h.jsonl');
  fs.writeFileSync(f, `${reply('a', '2026-10-12T12:01:00Z', { output_tokens: 100 })}\n${reply('b', '2026-10-12T12:45:00Z', { output_tokens: 1 })}\n`);
  assert.equal(U.tokensSince(tmp(), '2026-10-12T12:30:00Z', { files: [f] }).tokens, 5);
});

test('PR 54 I-4: the scan keeps to its deadline, says the figure is partial, saves its progress and resumes; a message split across a resume counts once', () => {
  const root = tmp();
  const f = path.join(tmp(), 'big.jsonl');
  const lines = [];
  for (let i = 0; i < 400; i++) lines.push(reply(`m${i}`, '2026-10-12T10:00:00Z', { output_tokens: 1 }));
  fs.writeFileSync(f, `${lines.join('\n')}\n`);
  const cut = U.tokensSince(root, '2026-10-01T00:00:00Z', { files: [f], deadline: Date.now() - 1 });
  assert.equal(cut.partial, true);
  assert.match(cut.note, /partial/);
  // read in small chunks: every chunk boundary splits a line, and nothing is lost or counted twice
  const full = U.tokensSince(root, '2026-10-01T00:00:00Z', { files: [f], chunk: 97 });
  assert.deepEqual([full.partial, full.messages, full.tokens], [false, 400, 2000]);
  // the file grows: only the new bytes are read, and the open message keeps its largest reading
  fs.appendFileSync(f, `${reply('m399', '2026-10-12T10:00:00Z', { output_tokens: 9 })}\n${reply('m400', '2026-10-12T10:01:00Z', { output_tokens: 1 })}\n`);
  const more = U.tokensSince(root, '2026-10-01T00:00:00Z', { files: [f], chunk: 97 });
  assert.deepEqual([more.messages, more.tokens], [401, 2000 - 5 + 45 + 5]);
});

test('PR 54 I-b: the deadline holds inside one file\'s scan, not only between files', () => {
  const f = path.join(tmp(), 'one.jsonl');
  fs.writeFileSync(f, `${reply('a', '2026-10-12T10:00:00Z', { output_tokens: 1 })}\n`);
  const r = U.scanFile(f, { deadline: Date.now() - 1 });
  assert.deepEqual([r.done, r.msgs.length, r.offset], [false, 0, 0]);
  assert.equal(U.scanFile(f).msgs.length, 1);
});

const AT = '2026-10-12T10:00:00Z';
const SINCE = '2026-10-01T00:00:00Z';
const spent = (model, usage = { input_tokens: 1000 }) => {
  const f = path.join(tmp(), 'm.jsonl');
  fs.writeFileSync(f, `${reply('a', AT, usage, model)}\n`);
  return U.tokensSince(tmp(), SINCE, { files: [f] });
};

test('usage: each model is counted at its own published rate, under every way its name is written', () => {
  const rates = {
    'claude-fable-5-2': 4, 'claude-fable-5-1': 5, 'claude-fable-5': 5, 'claude-mythos-5-2': 4,
    'claude-opus-5-6': 2, 'claude-opus-5': 2.5, 'claude-opus-4-8': 2.5, 'claude-opus-4-20250514': 7.5,
    'claude-sonnet-5-6': 1, 'claude-sonnet-5': 1, 'claude-sonnet-4-6[1m]': 1.5, 'claude-sonnet-4-5@20250929': 1.5,
    'us.anthropic.claude-opus-4-6-v1:0': 2.5, 'claude-haiku-4-5-20251001': 0.5, 'claude-haiku-5-5': 0.05,
    fable: 4, opus: 2, sonnet: 1, haiku: 0.05,
  };
  for (const [model, rate] of Object.entries(rates)) {
    const r = spent(model);
    assert.deepEqual([r.tokens, r.assumed], [1000 * rate, []], model);
  }
});

test('usage: a Haiku 5.5 prompt over 100,000 tokens is counted at its long-prompt rate', () => {
  assert.equal(spent('claude-haiku-5-5', { input_tokens: 100000 }).tokens, 100000 * 0.05);
  assert.equal(spent('claude-haiku-5-5', { input_tokens: 1, cache_read_input_tokens: 100000 }).tokens, (1 + 0.1 * 100000) * 0.25);
});

test('usage: a model with no known rate is counted at the Sonnet rate and the report names it', () => {
  for (const model of ['made-up-model-x', 'claude-opus-9-9', 'claude-sonnet-latest']) {
    const r = spent(model);
    assert.deepEqual([r.tokens, r.assumed], [1000, [model]], model);
  }
  const root = tmp();
  const f = path.join(tmp(), 's.jsonl');
  fs.writeFileSync(f, [
    reply('a', AT, { input_tokens: 5 }, 'made-up-model-x'), reply('b', AT, { input_tokens: 5 }, 'made-up-model-x'),
    reply('old', '2026-09-01T10:00:00Z', { input_tokens: 5 }, 'before-the-period'),
    reply('c', AT, { input_tokens: 0, output_tokens: 0 }, '<synthetic>'),
  ].join('\n') + '\n');
  team(root, [f]);
  const out = show(root, { now: '2026-10-13T00:00:00Z' });
  assert.deepEqual(out.split('\n').filter((l) => /assumed/.test(l) && l.includes('made-up-model-x')).length, 1);
  assert.doesNotMatch(out, /synthetic|before-the-period/);
  // the cache keeps the name: a second reading, with nothing rescanned, still warns
  assert.match(show(root, { now: '2026-10-13T00:00:00Z' }), /assumed/);
  const known = tmp();
  const g = path.join(tmp(), 'k.jsonl');
  fs.writeFileSync(g, `${reply('a', AT, { input_tokens: 5 }, 'claude-fable-5-2')}\n`);
  team(known, [g]);
  assert.doesNotMatch(show(known, { now: '2026-10-13T00:00:00Z' }), /assumed/);
});

test('usage: replies counted before a rate change are counted again', () => {
  const root = tmp();
  const f = path.join(tmp(), 'r.jsonl');
  fs.writeFileSync(f, `${reply('a', AT, { input_tokens: 1000 }, 'claude-fable-5-2')}\n`);
  const st = fs.statSync(f);
  // the cache as the version before wrote it: the Fable reply weighted at the Sonnet rate
  fs.mkdirSync(path.join(root, '.delivery', 'usage'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'usage', 'transcripts.json'), JSON.stringify({ v: 2, files: { [f]: { size: st.size, mtimeMs: st.mtimeMs, offset: st.size, msgs: [[Date.parse(AT) / 1000, 1000]], tailId: 'a', unreadable: 0, done: true } } }));
  assert.equal(U.tokensSince(root, SINCE, { files: [f] }).tokens, 4000);
});

// 702.1: every kind of token at its published price (story team-runtime-39's table, one test per row)
const split = (w5, w1) => ({ cache_creation_input_tokens: w5 + w1, cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1 } });
const R = { input_tokens: 1000, ...split(2000, 3000), cache_read_input_tokens: 100000, output_tokens: 100 };
const AS_SONNET = 1000 + 1.25 * 2000 + 2 * 3000 + 0.1 * 100000 + 5 * 100; // on a model that reads its cache at 0.1
const readingFiles = (...texts) => {
  const dir = tmp();
  return texts.map((t, i) => { const f = path.join(dir, `${i}.jsonl`); fs.writeFileSync(f, `${t}\n`); return f; });
};

test('usage: a cache read costs its model\'s published share of the input price', () => {
  const read = { cache_read_input_tokens: 1000000 };
  const share = { 'claude-fable-5-2': [4, 0.025], 'claude-mythos-5-1': [5, 0.025], 'claude-fable-5': [5, 0.1], 'claude-opus-5-6': [2, 0.05], 'claude-opus-5-5': [2, 0.05], 'claude-opus-5': [2.5, 0.1], 'claude-sonnet-5-6': [1, 0.05], 'claude-sonnet-5': [1, 0.1], 'claude-haiku-4-5': [0.5, 0.1], 'made-up-model-x': [1, 0.1] };
  for (const [model, [rate, of]] of Object.entries(share)) assert.equal(Math.round(spent(model, read).tokens), Math.round(1000000 * rate * of), model);
});

test('usage: a one-hour cache write costs 2 and a five-minute one 1.25, in one reply', () => {
  const r = spent('claude-sonnet-5', split(2000, 3000));
  assert.deepEqual([r.tokens, r.assumed], [1.25 * 2000 + 2 * 3000, []]);
});

test('usage: cache writes of no recorded kind are counted at the five-minute price and named', () => {
  for (const u of [{ cache_creation_input_tokens: 1000 }, { cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } }]) {
    const r = spent('claude-sonnet-5', u);
    assert.deepEqual([r.tokens, r.assumed], [1250, ['cache writes of no recorded kind']]);
  }
});

test('usage: a fast reply costs twice, a US-only one 1.1 times, both 2.2 times', () => {
  const cost = (model, more) => spent(model, { input_tokens: 1000, ...more });
  const tokens = (model, more) => { const r = cost(model, more); assert.deepEqual(r.assumed, [], JSON.stringify([model, more])); return Math.round(r.tokens); };
  for (const [model, rate] of [['claude-fable-5-2', 4], ['claude-mythos-5-2', 4], ['claude-opus-5-6', 2], ['claude-opus-5-5', 2], ['claude-opus-5', 2.5]]) {
    assert.equal(tokens(model, { speed: 'fast' }), 1000 * rate * 2, model);
    assert.equal(tokens(model, { inference_geo: 'us' }), Math.round(1000 * rate * 1.1), model);
    assert.equal(tokens(model, { speed: 'fast', inference_geo: 'us' }), Math.round(1000 * rate * 2.2), model);
  }
  assert.equal(tokens('claude-opus-4-6', { inference_geo: 'us' }), Math.round(2500 * 1.1));
  assert.equal(tokens('claude-sonnet-5-6', { speed: 'standard', inference_geo: 'global', service_tier: 'standard' }), 1000);
  assert.equal(tokens('claude-haiku-4-5', { inference_geo: 'not_available' }), 500);
  // no published price: counted at the nearest one, and named
  for (const [model, more, total, name] of [
    ['claude-sonnet-5-6', { speed: 'fast' }, 2000, 'fast mode on claude-sonnet-5-6'],
    ['claude-haiku-4-5', { inference_geo: 'us' }, 550, 'US-only inference on claude-haiku-4-5'],
  ]) {
    const r = cost(model, more);
    assert.deepEqual([Math.round(r.tokens), r.assumed], [total, [name]]);
  }
});

test('usage: a made-up speed, service tier or place is counted as standard and named', () => {
  for (const [field, name] of [['speed', 'speed made-up-x'], ['service_tier', 'service tier made-up-x'], ['inference_geo', 'inference place made-up-x']]) {
    const r = spent('claude-sonnet-5-6', { input_tokens: 1000, [field]: 'made-up-x' });
    assert.deepEqual([r.tokens, r.assumed], [1000, [name]]);
  }
});

test('usage: one reply written on several lines, or copied into two files, counts once across the project', () => {
  const line = (out, at = AT) => reply('same', at, { output_tokens: out }, 'claude-sonnet-5-6');
  const files = readingFiles([line(1), line(100)].join('\n'), line(100, '2026-10-12T11:00:00Z'), line(3));
  const r = U.tokensSince(tmp(), SINCE, { files });
  assert.deepEqual([r.tokens, r.messages], [500, 1]);
  // it happened when it was first written: a later copy does not bring an old reply into the period
  const old = readingFiles(line(100, '2026-09-01T10:00:00Z'), line(100));
  assert.equal(U.tokensSince(tmp(), SINCE, { files: old }).tokens, 0);
});

test('usage: a reply that lists its parts is weighed as the sum of them, each at its own model', () => {
  const none = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const parts = [{ type: 'compaction', ...R }, { type: 'message', ...R }];
  assert.equal(spent('claude-sonnet-5', { ...none, iterations: parts }).tokens, 2 * AS_SONNET);
  assert.equal(spent('claude-sonnet-5', { ...R, iterations: parts }).tokens, 2 * AS_SONNET, 'not the figures above the parts');
  assert.equal(spent('claude-sonnet-5', { ...R, iterations: [] }).tokens, AS_SONNET);
  assert.equal(spent('claude-sonnet-5', { iterations: [{ type: 'message', ...R }, { type: 'advisor_message', model: 'claude-haiku-4-5', ...R }] }).tokens, AS_SONNET * 1.5);
});

test('usage: a reply that used no tokens is never named', () => {
  const r = spent('<synthetic>', { input_tokens: 0, output_tokens: 0, speed: null, service_tier: 'made-up-x', inference_geo: 'made-up-y' });
  assert.deepEqual([r.tokens, r.assumed], [0, []]);
});

test('usage: a cache written by the version before is counted again, and show says once that the measure changed', () => {
  const root = tmp();
  const f = path.join(tmp(), 'r.jsonl');
  fs.writeFileSync(f, `${reply('a', AT, { cache_read_input_tokens: 100000 }, 'claude-opus-5-6')}\n`);
  team(root, [f]);
  const st = fs.statSync(f);
  const cache = path.join(root, '.delivery', 'usage', 'transcripts.json');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ v: 3, files: { [f]: { size: st.size, mtimeMs: st.mtimeMs, offset: st.size, msgs: [[Date.parse(AT) / 1000, 20000]], tailId: 'a', unreadable: 0, done: true } } }));
  // a budget check reads first: the notice still reaches the report
  assert.equal(U.tokensSince(root, SINCE).tokens, 10000);
  const now = { now: '2026-10-13T00:00:00Z' };
  const first = show(root, now);
  assert.match(first, /measure changed.*cannot be compared/);
  assert.match(first, /weekly budget/);
  assert.doesNotMatch(first, /assum/i);
  assert.doesNotMatch(show(root, now), /measure changed/);
  // a session still on the version before writes its own count again: not a second notice
  fs.writeFileSync(cache, JSON.stringify({ v: 3, files: {} }));
  assert.doesNotMatch(show(root, now), /measure changed/);
  // a project that was never counted has nothing to compare with
  const fresh = tmp();
  team(fresh, [f]);
  assert.doesNotMatch(show(fresh, now), /measure changed/);
});

test('usage: web searches are not in the total, and show says how many there were', () => {
  const root = tmp();
  const searched = (id, n) => reply(id, AT, { input_tokens: 10, server_tool_use: { web_search_requests: n } }, 'claude-sonnet-5-6');
  const [f, g] = readingFiles([searched('a', 1), searched('a', 2), searched('b', 3)].join('\n'), searched('a', 2));
  team(root, [f, g]);
  const out = show(root, { now: '2026-10-13T00:00:00Z' });
  assert.match(out, /: 20 weighted tokens/);
  assert.match(out, /5 web searches, not in the total/);
  const none = tmp();
  team(none, readingFiles(searched('c', 0)));
  assert.doesNotMatch(show(none, { now: '2026-10-13T00:00:00Z' }), /web search/);
});

test('usage: show names everything counted at an assumed price, and nothing when every price is known', () => {
  const root = tmp();
  const known = reply('k', AT, R, 'claude-opus-5-6');
  team(root, readingFiles([known, reply('a', AT, { input_tokens: 5, speed: 'made-up-speed' }, 'claude-opus-5-6'), reply('b', AT, { cache_creation_input_tokens: 5 }, 'made-up-model-x')].join('\n')));
  const line = show(root, { now: '2026-10-13T00:00:00Z' }).split('\n').find((l) => /assum/i.test(l));
  for (const name of ['made-up-model-x', 'made-up-speed', 'cache writes of no recorded kind']) assert.ok(line.includes(name), `${name}: ${line}`);
  const plain = tmp();
  team(plain, readingFiles(known));
  assert.doesNotMatch(show(plain, { now: '2026-10-13T00:00:00Z' }), /assum/i);
});
