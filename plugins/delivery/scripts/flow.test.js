// scripts/flow.test.js — flow limits (R-23) as a role session meets them (testing/role-harness.js): a builder's third
// open pull request. The in-progress and queued limits are read by the plan and the status; a claim past them is not
// warned about or refused.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./testing/role-harness.js');

const H = (n) => `${String(n).padStart(4, '0')}${'a'.repeat(36)}`;
const GREEN = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const story = (id, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });

test('R-23: a third open pull request from one builder warns at review request', () => {
  const pr = (n) => ({ headRefOid: H(n), headRefName: 'team/builder-1', mergeable: 'MERGEABLE', statusCheckRollup: GREEN, files: [{ path: `a${n}.js`, additions: 5, deletions: 0 }], body: `Refs ex-col-${n}\nDoc-impact: none (a test fixture)`, title: `t${n}` });
  const beads = Object.fromEntries([1, 2, 3].map((n) => [`ex-col-${n}`, story(`ex-col-${n}`, { assignee: 'dev@pc/builder-1', status: 'in_progress' })]));
  const h = harness({ beads, prs: { 1: pr(1), 2: pr(2), 3: pr(3) } });
  const req = (n) => h.bash('delivery-lead', `${h.script('review.js')} request ${n} --reviewer builder-2`);
  assert.doesNotMatch(req(1).out + req(2).out, /open pull request/);
  const third = req(3);
  assert.equal(third.code, 0);
  assert.match(third.out, /warning w-.*: builder-1 already has 2 open pull request\(s\) \(PR 1, PR 2\), the limit is 2/);
});

test('Copilot 925: a pull request closed on GitHub without merging no longer counts as open', () => {
  const pr = (n, state) => ({ headRefOid: H(n), headRefName: 'team/builder-1', mergeable: 'MERGEABLE', statusCheckRollup: GREEN, files: [{ path: `a${n}.js`, additions: 5, deletions: 0 }], body: `Refs ex-col-${n}\nDoc-impact: none (a test fixture)`, title: `t${n}`, ...(state ? { state } : {}) });
  const beads = Object.fromEntries([1, 2, 3].map((n) => [`ex-col-${n}`, story(`ex-col-${n}`, { assignee: 'dev@pc/builder-1', status: 'in_progress' })]));
  const h = harness({ beads, prs: { 1: pr(1), 2: pr(2), 3: pr(3) } });
  const req = (n) => h.bash('delivery-lead', `${h.script('review.js')} request ${n} --reviewer builder-2`);
  req(1); req(2);
  h.setPr(1, (p) => { p.state = 'CLOSED'; });
  h.setPr(2, (p) => { p.state = 'CLOSED'; });
  assert.doesNotMatch(req(3).out, /open pull request/);
});
