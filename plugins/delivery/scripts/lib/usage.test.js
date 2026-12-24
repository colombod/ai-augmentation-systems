// scripts/lib/usage.test.js — what the budget can measure (R-31 probe, R-34): transcript tokens and the
// status line's weekly reading.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const U = require('./usage.js');
const { statusline, show } = require('../usage.js');
const plan = require('../plan.js');
const { BUDGET_SCOPE } = require('./budget.js');
const { goalProject, ownerSets } = require('../testing/goal-fixture.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
// no test reads the transcripts of the machine it runs on
process.env.CLAUDE_CONFIG_DIR = tmp();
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
    // a cloud name that can stand for one region is priced the same and named as assumed
    const regional = /@|^us\./.test(model) ? [`${model} (a regional cloud name, counted at the global price)`] : [];
    assert.deepEqual([r.tokens, r.assumed], [1000 * rate, regional], model);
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

// ---- every session on the project ----
const AT2 = '2026-10-12T10:00:00Z';
const NOW2 = { now: '2026-10-13T00:00:00Z' };
let replies = 0;
const said = (cwd, tokens, { id = `p${replies++}`, model = 'claude-sonnet-5-6' } = {}) => JSON.stringify({ type: 'assistant', cwd, timestamp: AT2, message: { id, model, usage: { input_tokens: tokens } } });
const written = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

// a project with a git repository, one role on the roster and a store of transcripts of its own
function world() {
  const base = fs.realpathSync(tmp());
  const root = path.join(base, 'proj');
  fs.mkdirSync(root);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: 'ignore' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  process.env.CLAUDE_CONFIG_DIR = path.join(base, 'config');
  const store = path.join(base, 'config', 'projects');
  const session = (folder, name, ...lines) => {
    const file = path.join(store, written(folder), `${name}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n'));
    return file;
  };
  const roleDir = path.join(base, 'proj-team', 'builder');
  const roster = (more = {}) => {
    fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'proj' }));
    const role = session(roleDir, 'role', said(roleDir, 1000, { id: 'role-reply' }));
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: { builder: { session_id: 'role', role_dir: roleDir, transcript_path: role } }, ...more }));
  };
  roster();
  return { base, root, git, session, roster, roleDir, store };
}

function spend(root) {
  const out = show(root, NOW2);
  const of = (re) => Number(new RegExp(`^${re}.*?: ([\\d,]+) weighted`, 'm').exec(out)[1].replace(/,/g, ''));
  return { out, roles: of('Role transcripts'), other: of('Other sessions'), total: of('Total') };
}

test('usage: show has the roles, the other sessions and their sum on lines of their own, in dollars, not a bill', () => {
  const w = world();
  w.session(w.root, 'here', said(w.root, 500000));
  const { out, roles, other, total } = spend(w.root);
  assert.deepEqual([roles, other, total], [1000, 500000, 501000]);
  assert.match(out, /^Role transcripts since 2026-10-06T00:00: .*, USD 0\.002\.$/m);
  assert.match(out, /^Other sessions on this project: .*, USD 1\.00\.$/m);
  assert.match(out, /^Total: 501,000 weighted tokens, USD 1\.002 at published prices\. This is not a bill\.$/m);
});

test('usage: a session counts when it started in the project folder, below it, or in a worktree of it, listed or removed below it', () => {
  const w = world();
  const tree = path.join(w.base, 'elsewhere');
  w.git('worktree', 'add', '-q', '--detach', tree);
  w.session(w.root, 'a', said(w.root, 1));
  w.session(path.join(w.root, 'docs'), 'b', said(path.join(w.root, 'docs'), 10));
  // a worktree counts also where the folders around it are another project's role folder
  fs.writeFileSync(path.join(w.base, '.delivery-role.json'), JSON.stringify({ project_root: path.join(w.base, 'other-project') }));
  w.session(tree, 'c', said(path.join(tree, 'sub'), 100));
  w.session(path.join(w.root, 'gone'), 'd', said(path.join(w.root, 'gone', 'tree'), 10000));
  // a folder reached by another path to the same place
  fs.symlinkSync(w.root, path.join(w.base, 'link'));
  w.session(path.join(w.base, 'link'), 'e', said(path.join(w.base, 'link'), 100000));
  assert.equal(spend(w.root).other, 110111);
});

test('usage: a role folder, its subfolders and the folder of a role no longer on the team are the roles', () => {
  const w = world();
  const sub = path.join(w.roleDir, 'product');
  const departed = path.join(w.base, 'proj-team', 'gone-role');
  const kept = path.join(w.base, 'kept-role');
  w.roster({ role_dirs: { extra: kept } });
  w.session(sub, 'a', said(sub, 1));
  w.session(departed, 'b', said(departed, 10));
  w.session(kept, 'c', said(kept, 100));
  const { roles, other } = spend(w.root);
  assert.deepEqual([roles, other], [1111, 0]);
});

test('usage: another project is never counted, inside this one, beside it, or written the same way', () => {
  const w = world();
  const inner = path.join(w.root, 'inner');
  fs.mkdirSync(path.join(inner, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(inner, '.delivery', 'team', 'team.json'), '{}');
  w.session(inner, 'a', said(path.join(inner, 'src'), 1));
  w.session(`${w.root}-two`, 'b', said(`${w.root}-two`, 10));
  // the same directory name as the project's own transcripts, told apart by the folder recorded
  w.session(w.root, 'twin', said(path.join(w.base, 'pro.j'), 100));
  w.session(w.roleDir, 'twin-of-role', said(path.join(w.base, 'proj.team', 'builder'), 1000));
  const { roles, other, out } = spend(w.root);
  assert.deepEqual([roles, other], [1000, 0]);
  const kept = fs.readFileSync(path.join(w.root, '.delivery', 'usage', 'transcripts.json'), 'utf8');
  for (const name of ['a.jsonl', 'b.jsonl', 'twin.jsonl', 'twin-of-role.jsonl']) assert.ok(!kept.includes(name) && !out.includes(name), name);
});

test('usage: where a session started decides, not where it went, and all its replies and subagents count', () => {
  const w = world();
  const away = path.join(w.base, 'away');
  w.session(away, 'in', said(away, 1), said(w.root, 10));
  const out = w.session(w.root, 'out', said(w.root, 100), said(away, 1000));
  const sub = path.join(out.slice(0, -'.jsonl'.length), 'subagents', 'workflows', 'w1');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent.jsonl'), said(away, 10000));
  assert.equal(spend(w.root).other, 11100);
});

test('usage: the folder is read however long the first message before it is, and a transcript with none is not counted but told', () => {
  const w = world();
  const long = (folder) => JSON.stringify({ type: 'user', message: { content: 'x'.repeat(200000) }, cwd: folder });
  w.session(w.root, 'long', long(w.root), said(w.root, 5));
  // the last line, with no newline after it
  w.session(w.root, 'only', said(w.root, 20, { id: 'only' }));
  w.session(w.root, 'none', said(undefined, 100));
  const { other, out } = spend(w.root);
  assert.equal(other, 25);
  assert.match(out, /^1 transcript records no folder and is not counted\.$/m);
});

test('usage: a folder named inside a message is not the session\'s folder, in a long line too', () => {
  const w = world();
  const away = path.join(w.base, 'away');
  const nested = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', input: { cwd: w.root } }], padding: 'x'.repeat(200000) }, cwd: away });
  w.session(away, 'nested', nested, said(away, 5));
  w.session(away, 'cut', JSON.stringify({ type: 'user', message: { input: { cwd: w.root }, content: 'x'.repeat(200000) } }).slice(0, -10));
  assert.equal(spend(w.root).other, 0);
});

test('usage: a project of its own under the team folder\'s name is not the roles', () => {
  const w = world();
  const sibling = path.join(w.base, 'proj-team');
  fs.mkdirSync(path.join(sibling, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(sibling, '.delivery', 'team', 'team.json'), '{}');
  w.session(sibling, 'a', said(sibling, 1));
  w.session(path.join(sibling, 'src'), 'b', said(path.join(sibling, 'src'), 10));
  const { roles, other } = spend(w.root);
  assert.deepEqual([roles, other], [1000, 0]);
});

test('usage: a reply of a role session copied into another folder counts once, with the roles', () => {
  const w = world();
  w.session(w.root, 'copy', said(w.root, 1000, { id: 'role-reply' }), said(w.root, 7));
  const { roles, other, total } = spend(w.root);
  assert.deepEqual([roles, other, total], [1000, 7, 1007]);
});

test('usage: a project folder inside a larger repository does not take that repository\'s checkouts', () => {
  const w = world();
  const inner = path.join(w.root, 'team-project');
  fs.mkdirSync(inner);
  w.session(w.root, 'above', said(w.root, 100));
  assert.equal(U.projectFiles(inner).other.length, 0);
});

test('usage: a regional cloud name is counted at the global price and named as assumed, without an account number', () => {
  const w = world();
  const arn = 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-5-6-v1:0';
  w.session(w.root, 'a', said(w.root, 10, { model: arn }), said(w.root, 10, { model: 'claude-sonnet-5-6@20260101' }), said(w.root, 10, { model: 'global.anthropic.claude-sonnet-5-6-v1:0' }));
  const { other, out } = spend(w.root);
  w.session(w.root, 'b', said(w.root, 10, { model: 'projects/an-org/locations/europe-west1/publishers/anthropic/models/claude-sonnet-5-6@20260101' }), said(w.root, 10, { model: 'anthropic.claude-sonnet-5-6:123456789012' }));
  assert.equal(spend(w.root).other, 50);
  assert.doesNotMatch(spend(w.root).out, /an-org|123456789012/);
  const line = out.split('\n').find((l) => l.startsWith('Prices assumed'));
  assert.match(line, /us\.anthropic\.claude-sonnet-5-6-v1:0 \(a regional cloud name, counted at the global price\)/);
  assert.match(line, /claude-sonnet-5-6@20260101 \(a regional/);
  assert.doesNotMatch(line, /global\.anthropic/);
  assert.doesNotMatch(out, /123456789012/);
  assert.doesNotMatch(fs.readFileSync(path.join(w.root, '.delivery', 'usage', 'transcripts.json'), 'utf8'), /123456789012/);
});

test('usage: the budget counts the roster\'s role transcripts only, and show says so', () => {
  const w = world();
  w.session(w.root, 'big', said(w.root, 9000000));
  assert.equal(U.tokensSince(w.root, '2026-10-06T00:00:00Z').tokens, 1000);
  assert.match(spend(w.root).out, /budget .* roles/);
});

test('usage: plan.js budget says it counts the roles only', async () => {
  const t = goalProject();
  ownerSets(t, 'budget.weekly_units', 1000);
  const who = { root: t.root, team: null, roleId: null, instance: null };
  const out = (await plan.main(['budget'], { cwd: t.root, who, bd: { list: () => [], show: () => null } })).out;
  assert.ok(out.split('\n').includes(BUDGET_SCOPE), out);
  assert.match(BUDGET_SCOPE, /budget .*only.*roles/);
});

test('usage: a count cached by the version before this one is reread without saying the measure changed', () => {
  const root = tmp();
  const [f] = readingFiles(reply('a', AT, { input_tokens: 10 }));
  team(root, [f]);
  const cache = path.join(root, '.delivery', 'usage', 'transcripts.json');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ v: 4, files: {} }));
  assert.doesNotMatch(show(root, { now: '2026-10-13T00:00:00Z' }), /measure changed/);
  assert.equal(JSON.parse(fs.readFileSync(cache, 'utf8')).v, 5);
});

test('usage: a subagent left by a removed session goes by the folder it records itself', () => {
  const w = world();
  const left = (name, line) => {
    const file = path.join(w.store, written(w.roleDir), 'removed', 'subagents', `${name}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, line);
  };
  left('role', said(w.roleDir, 1));
  left('project', said(w.root, 10));
  // another project whose folder is written the same way
  left('twin', said(path.join(w.base, 'proj.team', 'builder'), 100));
  left('none', said(undefined, 10000));
  const { roles, other, out } = spend(w.root);
  assert.deepEqual([roles, other], [1001, 10]);
  assert.match(out, /^1 transcript records no folder and is not counted\.$/m);
});
