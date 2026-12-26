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

// projects side by side, each with a Product Manager and a Delivery Manager; the second is served by the first
function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-link-'));
  const cfg = path.join(base, 'cfg');
  fs.mkdirSync(path.join(cfg, 'sessions'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: cfg, DELIVERY_HOST: 'pc', DELIVERY_CLAUDE_BIN: '/none' };
  const roots = {};
  const teams = {};
  for (const [project, prefix] of [['example', 'ex'], ['garden', 'gd']]) {
    const root = roots[project] = path.join(base, project);
    fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
    fs.mkdirSync(path.join(root, '.delivery', 'owner-queue'));
    teams[root] = { project, prefix, bd_host: 'pc', roles: [role('chief-of-staff', project === 'garden' ? { retired: true, served_by: roots.example } : {}), role('product-manager'), role('delivery-lead')] };
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify(teams[root]));
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' } } }));
  }
  const s = { roots, env, live: [], lists: 0 };
  // the role's session as it runs now: another id is a session that replaced it
  s.runs = (instance, id, project = 'example') => {
    const cwd = path.join(base, `${project}-team`, instance);
    s.live = [...s.live.filter((x) => x.cwd !== cwd), { sessionId: id, cwd, name: `${instance}-7f`, pid: 40 + s.live.length }];
    fs.writeFileSync(path.join(cfg, 'sessions', `${1000 + fs.readdirSync(path.join(cfg, 'sessions')).length}.json`), JSON.stringify({ sessionId: id, bridgeSessionId: `session_${id}` }));
  };
  s.step = (what, instance, project = 'example', stored = 'the chat "x@y" in the Claude app') => fs.appendFileSync(path.join(roots[project], '.delivery', 'owner-queue', 'chief-of-staff.ndjson'),
    `${JSON.stringify({ type: 'step', id: `o-${what.length}`, kind: 'consent', what, where: stored, steps: 'Answer Yes or No there', refusal: 'refused', role: instance, at: '2026-10-19T05:00:00Z' })}\n`);
  s.end = (said, { roleId = 'chief-of-staff', active = false, records = [] } = {}) => {
    const tr = path.join(base, 't.jsonl');
    fs.writeFileSync(tr, records.map((r) => JSON.stringify(r)).join('\n'));
    const out = RG.stop({ hook_event_name: 'Stop', transcript_path: tr, stop_hook_active: active, last_assistant_message: said },
      { identity: { kind: 'role', roleId, instance: roleId, projectRoot: roots.example }, env, get live() { s.lists += 1; return s.live; }, roots: Object.values(roots), gitShow: (r) => JSON.stringify(teams[r]) });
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

test('459t.71: a session replaced since the step was added: the old link does not do, the new one is handed over', () => {
  const s = setup();
  s.runs('product-manager', 'old');
  s.step(PAGE, 'product-manager', 'example', `the chat "product-manager@ex" in the Claude app, ${LINK('old')}`);
  s.runs('product-manager', 'new');
  const said = (id) => `Reminder: put the new search page live, in ${mark('product-manager@ex', id)}.`;
  assert.ok(s.end(said('old')).includes(mark('product-manager@ex', 'new')));
  assert.equal(s.end(said('new')), '');
  assert.ok(s.end(said('newer')).includes(mark('product-manager@ex', 'new')), 'another id that only begins like it');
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
    for (const said of ['Open the chat "delivery-lead@ex" and answer there.', 'You can ask that in the Delivery Manager\'s chat: it needs your answer.', 'It waits for your approval in delivery-lead@ex.']) {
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
