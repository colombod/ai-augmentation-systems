// hooks/scripts/owner-link.test.js — a message that sends the owner to another session has its link, every time.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RG = require('./role-gate.js');
const Q = require('../../scripts/lib/owner-queue.js');

const LINK = (id) => `https://claude.ai/code/session_${id}`;
const mark = (name, id) => `[${name}](${LINK(id)})`;
const role = (id, more = {}) => ({ id, brief: `delivery/${id}`, host: 'pc', model: 'opus', ...more });

// projects side by side, each with a Product Manager, a Delivery Manager and a builder; the second is served by the first
function setup({ names = [['example', 'ex'], ['garden', 'gd']], builders = 1 } = {}) {
  const [HOME, SERVED] = names.map(([p]) => p);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-link-'));
  const cfg = path.join(base, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: cfg, DELIVERY_HOST: 'pc', DELIVERY_CLAUDE_BIN: '/none' };
  const roots = {};
  const teams = {};
  for (const [project, prefix] of names) {
    const root = roots[project] = path.join(base, project);
    fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
    fs.mkdirSync(path.join(root, '.delivery', 'owner-queue'));
    teams[root] = { project, prefix, bd_host: 'pc', roles: [role('chief-of-staff', project === SERVED ? { retired: true, served_by: roots[HOME] } : {}), role('product-manager'), role('delivery-lead'), role('builder', builders > 1 ? { count: builders } : {})] };
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify(teams[root]));
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' } } }));
  }
  const s = { roots, env, live: [], lists: 0 };
  // the role's session as it runs now: another id is a session that replaced it
  s.runs = (instance, id, project = HOME) => {
    const cwd = path.join(base, `${project}-team`, instance);
    s.live = [...s.live.filter((x) => x.cwd !== cwd), { sessionId: id, cwd, name: `${instance}-7f`, pid: 40 + s.live.length }];
    fs.writeFileSync(path.join(cfg, 'sessions', `${1000 + fs.readdirSync(path.join(cfg, 'sessions')).length}.json`), JSON.stringify({ sessionId: id, bridgeSessionId: `session_${id}` }));
  };
  s.step = (what, instance, project = HOME, stored = 'the chat "x@y" in the Claude app') => fs.appendFileSync(path.join(roots[project], '.delivery', 'owner-queue', 'chief-of-staff.ndjson'),
    `${JSON.stringify({ type: 'step', id: `o-${project}-${what.length}`, kind: 'consent', what, where: stored, steps: 'Answer Yes or No there', refusal: 'refused', role: instance, at: '2026-10-19T05:00:00Z' })}\n`);
  s.end = (said, { roleId = 'chief-of-staff', active = false, records = [], deps = {} } = {}) => {
    const tr = path.join(base, 't.jsonl');
    fs.writeFileSync(tr, records.map((r) => JSON.stringify(r)).join('\n'));
    const out = RG.stop({ hook_event_name: 'Stop', transcript_path: tr, stop_hook_active: active, last_assistant_message: said },
      { identity: { kind: 'role', roleId, instance: roleId, projectRoot: roots[HOME] }, env, get live() { s.lists += 1; return s.live; }, roots: Object.values(roots), gitShow: (r) => JSON.stringify(teams[r]), ...deps });
    if (!out) return '';
    const j = JSON.parse(out);
    assert.equal(j.decision, 'block');
    return j.reason;
  };
  return s;
}
const PAGE = 'Put the new search page live';

test('459t.71: the first message about a held step without the link comes back once with the exact link; with it, it passes', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.step(PAGE, 'product-manager');
  for (const said of [
    'The new search page can go live: it needs your yes. Open the chat "product-manager@ex" in the Claude app and answer Yes or No.',
    'Example: putting the new search page live waits for your answer in the Product Manager chat.',
    'One thing still waits for you in another session.',
  ]) {
    const r = s.end(said);
    assert.equal(r, `You send the owner to another session without the link that opens it now.\nEnd your turn with the whole message again, with this link in it: ${mark('product-manager@ex', 'aaa')} (if you do not send them there, end it again as it was).`, said);
    assert.equal(s.end(`${said} ${mark('product-manager@ex', 'aaa')}`), '', 'as markdown');
    assert.equal(s.end(`${said} ${LINK('aaa')}`), '', 'bare');
    assert.equal(s.end(said, { active: true }), '', 'a turn comes back once');
  }
});

test('459t.71: a later list with two items in two sessions needs both links; one covers only its own', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.runs('delivery-lead', 'bbb');
  s.step(PAGE, 'product-manager');
  s.step('Delete the old cart records', 'delivery-lead');
  const list = (a = '', b = '') => `Waiting on you:\n\n1. Put the new search page live, open 22 min ${a}\n2. Delete the old cart records, open 5 min ${b}\n\nAsk for details on any item`;
  const [pm, dm] = [mark('product-manager@ex', 'aaa'), mark('delivery-lead@ex', 'bbb')];
  assert.ok(s.end(list()).includes(`each of these links at its item: ${pm} , ${dm} (`));
  const one = s.end(list(pm));
  assert.ok(one.includes(`this link in it: ${dm} (`), one);
  assert.ok(!one.includes(pm));
  assert.equal(s.end(list(pm, dm)), '');
  // what the plugin's own list prints passes as it is
  assert.equal(s.end(Q.batchLines(Q.withChats(s.roots.example, Q.open(s.roots.example), { env: s.env, live: s.live })).join('\n')), '');
});

test('459t.71: a session replaced since the step was added: the new link is handed over; a message with a link for that chat is left alone', () => {
  const s = setup();
  s.runs('product-manager', 'old');
  s.step(PAGE, 'product-manager', undefined, `the chat "product-manager@ex" in the Claude app, ${LINK('old')}`);
  s.runs('product-manager', 'new');
  const said = (id) => `Reminder: put the new search page live, in ${mark('product-manager@ex', id)}.`;
  assert.ok(s.end('Reminder: put the new search page live, in product-manager@ex.').includes(`${mark('product-manager@ex', 'new')} (`));
  for (const id of ['old', 'new']) assert.equal(s.end(said(id)), '', id);
});

test('459t.71: with no link known the message is not caught, and the list says so in plain words', () => {
  const s = setup();
  s.step(PAGE, 'product-manager');
  assert.equal(s.end('The new search page waits for your yes in the chat product-manager@ex; no link to it is known.'), '');
  const [step] = Q.withChats(s.roots.example, Q.open(s.roots.example), { env: s.env, live: [] });
  assert.equal(step.chat, 'the chat "product-manager@ex" in the Claude app, no link to it is known now');
});

test('459t.71: a message to another agent, a report about the owner, and a message about something else are not caught, and list no sessions', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.step(PAGE, 'product-manager');
  s.lists = 0;
  const sent = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input: { to: 'product-manager-7f', message: 'Put the new search page live waits for your yes in product-manager@ex' } }] } }];
  assert.equal(s.end('Sent to the Product Manager.', { records: sent }), '');
  for (const said of [
    'The new search page is still held in product-manager@ex; the owner has not answered.',
    'The import is live. Nothing is waiting on you.',
    'One decision for you: keep the price at 7, or 9? I need your answer today.',
    'I told delivery-lead@ex to go on with the import. Your yes is recorded.',
    'The Product Manager is writing the import story. Reply 60 or 10: your decision sets the limit.',
    'Reply here in chief-of-staff@ex when you can: I need your answer.',
    '',
  ]) assert.equal(s.end(said), '', said);
  assert.equal(s.lists, 0);
});

test('459t.71: another role\'s chat named to the owner needs its link with no step open, from any role', () => {
  const s = setup();
  s.runs('delivery-lead', 'bbb');
  for (const roleId of ['chief-of-staff', 'product-manager']) {
    for (const said of ['Open the chat "delivery-lead@ex" and answer there.', 'Example: you can ask that in the Delivery Manager\'s chat: it needs your answer.', 'It waits for your approval in delivery-lead@ex.']) {
      assert.ok(s.end(said, { roleId }).includes(mark('delivery-lead@ex', 'bbb')), `${roleId}: ${said}`);
    }
  }
});

test('459t.71: a step in the queue of a product this project serves needs the link of that product\'s session', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.runs('product-manager', 'ccc', 'garden');
  s.step('Put the seed catalogue live', 'product-manager', 'garden');
  for (const said of ['Garden: the seed catalogue going live waits for your yes.', 'Garden: the Product Manager needs your yes.', 'Your yes is needed in product-manager@gd.']) {
    const r = s.end(said);
    assert.ok(r.includes(`${mark('product-manager@gd', 'ccc')} (`), `${said}: ${r}`);
    assert.ok(!r.includes('session_aaa'), said);
    assert.equal(s.end(said, { roleId: 'product-manager' }), '', 'the Chief of Staff answers for served products');
  }
});

test('459t.71: a turn that comes back for a stop passed over carries the link too', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.step(PAGE, 'product-manager');
  const r = s.end('The new search page waits for your yes.', { records: [{ type: 'user', origin: { kind: 'human' }, timestamp: new Date().toISOString(), message: { role: 'user', content: 'stop it all' } }] });
  assert.match(r, /^The owner may be asking for a stop/);
  assert.ok(r.includes(mark('product-manager@ex', 'aaa')));
});

// the review of 459t.71: a wrong link is worse than no link
const HYPHENS = { names: [['delivery-home-planning', 'home'], ['delivery-plugin-planning', 'dp']] };
const REAL = "**Delivery plugin:** a reviewed change waits for your Yes or No in the plugin delivery lead's chat";
test('459t.71: a product is known by its spoken name; the other project\'s chat is never handed over', () => {
  for (const what of [null, 'Merge the reviewed change', 'Put the seed catalogue live']) {
    const s = setup(HYPHENS);
    s.runs('delivery-lead', 'mine');
    s.runs('delivery-lead', 'theirs', 'delivery-plugin-planning');
    if (what) s.step(what, 'delivery-lead', 'delivery-plugin-planning');
    const theirs = mark('delivery-lead@dp', 'theirs');
    for (const said of [REAL, `Waiting on you:\n\n- ${REAL}, open 22 min.\n\nAsk for details on any item`, REAL.replace(/\*/g, ''), "Delivery plugin:\n- a reviewed change waits for your yes in the delivery lead's chat"]) {
      const r = s.end(said);
      assert.ok(r.includes(`in it: ${theirs} (`), `${what}: ${said}: ${r}`);
      assert.equal(s.end(`${said}\n${theirs}`), '', 'markdown link there');
      assert.equal(s.end(`${said}\n${LINK('theirs')}`), '', 'bare link there');
      assert.equal(s.end(`${said}\n${mark('Open the chat', 'theirs')}`), '');
    }
    assert.ok(s.end("Delivery home: a change waits for your yes in the delivery lead's chat.").includes(mark('delivery-lead@home', 'mine')));
  }
});

test('459t.71: a line that names no product: the project with the open step, else nothing; a link to that role in either does', () => {
  const said = "A reviewed change waits for your yes in the Delivery Manager's chat.";
  const make = (...steps) => {
    const s = setup(HYPHENS);
    s.runs('delivery-lead', 'mine');
    s.runs('delivery-lead', 'theirs', 'delivery-plugin-planning');
    for (const p of steps) s.step('Rotate the seed catalogue', 'delivery-lead', p);
    return s;
  };
  assert.equal(make().end(said), '');
  assert.equal(make('delivery-home-planning', 'delivery-plugin-planning').end(said), '');
  assert.ok(make('delivery-plugin-planning').end(said).includes(mark('delivery-lead@dp', 'theirs')));
  const own = make('delivery-home-planning');
  assert.ok(own.end(said).includes(mark('delivery-lead@home', 'mine')));
  assert.equal(own.end(`${said} ${LINK('theirs')}`), '');
  // "the plugin" is no product's name, but it is not this project's either
  assert.equal(own.end("A reviewed change waits for your yes in the plugin delivery lead's chat."), '');
  // the host's list names a project that cannot be read: it could be the one meant
  const broken = path.join(os.tmpdir(), path.basename(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-link-broken-'))));
  assert.equal(own.end(said, { deps: { roots: [...Object.values(own.roots), broken] } }), '');
});

test('459t.71: only the link of a session seen running is handed over; the list marks another as not checked', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.step(PAGE, 'product-manager');
  require('../../scripts/lib/roster.js').registerInstance(s.roots.example, { instance: 'product-manager', session_id: 'aaa', host: 'pc', remote_session_id: 'session_saved' });
  const said = 'The new search page waits for your yes.';
  assert.ok(s.end(said).includes(mark('product-manager@ex', 'aaa')));
  for (const live of [[], null]) {
    assert.equal(s.end(said, { deps: { live } }), '');
    const [step] = Q.withChats(s.roots.example, Q.open(s.roots.example), { env: s.env, live });
    assert.equal(step.chat, `${mark('product-manager@ex', 'saved')}, last known link, not checked`);
  }
});

test('459t.71: two steps that look alike: the one the line is about, never the other', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.runs('delivery-lead', 'bbb');
  s.step('Put the search page live', 'product-manager');
  s.step('Put the cart page live', 'delivery-lead');
  const r = s.end('Waiting on you: put the search page live.');
  assert.ok(r.includes(`in it: ${mark('product-manager@ex', 'aaa')} (`), r);
  assert.equal(s.end('Waiting on you: put the other page live.'), '');
});

test('459t.71: "the builder" of several is nobody in particular, unless one of them has the open step', () => {
  const s = setup({ builders: 2 });
  s.runs('builder-1', 'one');
  s.runs('builder-2', 'two');
  assert.equal(s.end("Example: it needs your yes in the builder's chat."), '');
  assert.ok(s.end("Example: it needs your yes in builder 2's chat.").includes(mark('builder-2@ex', 'two')));
  s.step('Drop the old table', 'builder-1');
  assert.ok(s.end("Example: it needs your yes in the builder's chat.").includes(mark('builder-1@ex', 'one')));
});

const PHRASES = [
  // [what the message says, the chat whose link is handed over, or null]
  ["Example: the change is held until you say yes in the builder's own session.", 'builder'],
  ['Example: the builder holds the change until you say yes in its own chat.', 'builder'],
  ["Your list now holds one item: the go-ahead for the old table, in the builder's chat.", 'builder'],
  ['It is ready; the chat to open is builder@ex.', 'builder'],
  ["The one thing needed from you is a yes in the builder's chat.", 'builder'],
  ['The Delivery Manager has a question for you: answer Yes or No in its chat.', 'delivery-lead'],
  ['Go to the Delivery Manager and say yes.', 'delivery-lead'],
  ["Your yes reached the Delivery Manager's session; it is merging now.", null],
  ["The Delivery Manager's chat no longer waits for you.", null],
  ["The builder's session is no longer blocked by your earlier pause.", null],
  ["The change is live after your approval in the builder's session.", null],
  ["> The change waits for your yes in the builder's chat.", null],
  ["You wrote:\n\n> Open the Delivery Manager's chat and answer there.\n\nDone.", null],
];
test('459t.71: the wordings of the review: what comes back, and what does not, with no step open and with one', () => {
  for (const open of [false, true]) {
    const s = setup({ names: [['example', 'ex']] });
    s.runs('builder', 'bbb');
    s.runs('delivery-lead', 'ddd');
    if (open) for (const r of ['builder', 'delivery-lead']) s.step(`Drop the ${r} table`, r);
    const ids = { builder: 'bbb', 'delivery-lead': 'ddd' };
    for (const [said, who] of PHRASES) {
      const r = s.end(said);
      if (who) assert.ok(r.includes(`in it: ${mark(`${who}@ex`, ids[who])} (`), `${open}: ${said}: ${r}`); else assert.equal(r, '', `${open}: ${said}`);
    }
  }
});

test('459t.71: out of time, the link check says nothing and the check before it stands', () => {
  const s = setup();
  s.runs('product-manager', 'aaa');
  s.step(PAGE, 'product-manager');
  const records = [{ type: 'user', origin: { kind: 'human' }, timestamp: new Date().toISOString(), message: { role: 'user', content: 'stop it all' } }];
  const r = s.end('The new search page waits for your yes.', { records, deps: { until: Date.now() } });
  assert.match(r, /^The owner may be asking for a stop/);
  assert.doesNotMatch(r, /claude\.ai/);
  // a claude that hangs, with a child that holds its output, is cut off in time
  const bin = path.join(s.env.CLAUDE_CONFIG_DIR, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\nsleep 20\necho "[]"\n', { mode: 0o755 });
  const from = Date.now();
  assert.equal(s.end('The new search page waits for your yes.', { deps: { live: undefined, env: { ...process.env, ...s.env, DELIVERY_CLAUDE_BIN: bin }, until: from + 1000 } }), '');
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
});
