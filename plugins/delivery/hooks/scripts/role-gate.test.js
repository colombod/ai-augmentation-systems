// hooks/scripts/role-gate.test.js — the gates a role session cannot skip: the merge, the close of a story, the answer
// owed to a peer. The session is read from a process tree (testing/fake-procs.js); the end-to-end tests at the end run
// the stub prepare-role.js writes, as Claude Code runs it, under a stand-in session.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const S = path.join(__dirname, '..', '..', 'scripts');
const { makeProject, storyBead, memBd, addRow } = require(path.join(S, 'testing', 'gate-fixture.js'));
const { goalProject, ownerSets } = require(path.join(S, 'testing', 'goal-fixture.js'));
const FP = require(path.join(S, 'testing', 'fake-procs.js'));
const SI = require(path.join(S, 'lib', 'session-identity.js'));
const G = require(path.join(S, 'lib', 'gates.js'));
const RH = require(path.join(S, 'lib', 'role-hook.js'));
const review = require(path.join(S, 'review.js'));
const { loadManifest } = require(path.join(S, 'lib', 'manifest.js'));
const RG = require('./role-gate.js');

const PLUGIN = path.join(__dirname, '..', '..');
const BEAD = 'ex-vault-0n9-3';
const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const H2 = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
const MERGE = `gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`;
const REST = `gh api -X PUT repos/example/example/pulls/478/merge -f sha=${H1} -f merge_method=squash`;

// a project where its role folders sit beside it, one story, one pull request; passed: an independent review stands
function seat({ passed = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'role-gate-'));
  const root = path.join(base, 'example');
  fs.renameSync(makeProject(), root);
  const product = path.join(base, 'product');
  fs.mkdirSync(product);
  spawnSync('git', ['init', '-q'], { cwd: product });
  const teamFile = path.join(root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(teamFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(teamFile, 'utf8')), product_github: 'example/example', product_url: product }));
  const dir = (instance) => {
    const d = path.join(base, 'example-team', instance);
    fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance, role: instance.replace(/-\d+$/, ''), project_root: root, actor: `dev@pc/${instance}` }));
    return d;
  };
  const bd = memBd([storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } }),
    { id: 'ex-chore-1', title: 'Tidy the notes', status: 'open', labels: ['chore'], metadata: {} }]);
  const pr = { headRefOid: H1, headRefName: 'team/builder-1', state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    files: [{ path: 'src/import.js', additions: 12, deletions: 3 }], body: `Imports a CSV.\n\nRefs ${BEAD}\nDoc-impact: none (a test fixture)`, title: 'Import a CSV' };
  const gh = () => ({ ...pr });
  const team = loadManifest(root).team;
  const who = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `dev@pc/${instance}`, roleDir: dir(instance) });
  if (passed) {
    const call = (argv) => { const r = review.main(argv, { bd, gh, who: who('delivery-lead') }); assert.equal(r.code, 0, r.out); };
    call(['request', '478', '--reviewer', 'agent-1']);
    call(['record', '478', '--head', H1, '--result', 'pass', '--by', 'agent-1', '--summary', 'criteria 1 and 2 hold; tests 41 passed']);
  }
  const identity = (instance) => SI.identify({ procs: instance ? FP.inSession(dir(instance)) : FP.noSession() });
  const said = []; // what a session is told of a command that goes ahead
  const answer = (out) => { if (!out) return null; const h = JSON.parse(out).hookSpecificOutput; assert.equal(h.hookEventName, 'PreToolUse'); if (h.additionalContext) { said.push(h.additionalContext); return null; } assert.equal(h.permissionDecision, 'deny'); return h.permissionDecisionReason; };
  const pre = (instance, command, over = {}) => answer(RG.pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...over.event }, { identity: identity(instance), gh, bd, ...over.deps }));
  // the owner's pause as the owner sets it: a real confirmation, its records brought into this project
  const pause = (value = 'paused') => {
    const t = goalProject();
    const r = ownerSets(t, 'pause', value);
    assert.ok(r.ok, JSON.stringify(r));
    for (const f of fs.readdirSync(path.join(t.root, '.delivery'))) if (f !== 'team') fs.cpSync(path.join(t.root, '.delivery', f), path.join(root, '.delivery', f), { recursive: true });
  };
  return { base, root, dir, bd, gh, pr, said, pre, pause, who, identity };
}
const twoLines = (reason) => assert.ok(reason.split('\n').length <= 2 && !/\n\s+at /.test(reason), reason);

// ---- A: the merge ----

test('A: the Delivery Manager merges a reviewed head by either form; without the review each is refused with what to run', () => {
  const ok = seat();
  assert.equal(ok.pre('delivery-lead', MERGE), null);
  assert.equal(ok.pre('delivery-lead', REST), null);
  const none = seat({ passed: false });
  for (const c of [MERGE, REST]) {
    const r = none.pre('delivery-lead', c);
    assert.match(r, /PR 478 has no independent review\.\n.*review\.js request 478/);
    twoLines(r);
  }
});

const ALONE = /^merge of PR 478 not run: a merge is a Bash call of its own, because a permission covers the command it names\. Nothing in this call ran\.\nRun this alone, with no other command, redirect or variable: `([^`]+)`, then as a second, separate call `node [^`]*merge-gate\.js merged 478`/;
const DROPPED = ' It squashes; add back any other option you need, with texts written out in single quotes.';
const HANDED = `gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`;
const HANDED_REST = `gh api -X PUT repos/example/example/pulls/478/merge -f merge_method=squash -f sha=${H1}`;

test('A: a merge that is not the whole call is handed back as the command to run alone, then the record step', () => {
  const s = seat();
  const joined = [`cd /x && ${MERGE}`, `${MERGE} && node merge-gate.js merged 478`, `${MERGE}; echo done`, `${MERGE} &`, `${MERGE} > merge.log`, `${MERGE} 2>&1`, `${MERGE}>/dev/null`,
    `gh pr ready 478 && ${MERGE}`, `${MERGE} | tail -5`, `timeout 60 ${MERGE}`, `GH_TOKEN=x ${MERGE}`, `env ${MERGE}`, `bash -c '${MERGE}'`, `eval "${MERGE}"`, `(${MERGE})`,
    `# merge it\n${MERGE}`, `${MERGE} # now`, `${MERGE} --subject "Import $TITLE"`, `${MERGE} --body "$(cat <<'X'\ntext\nX\n)"`, `${MERGE} <<'X'\ntext\nX`,
    `/usr/bin/gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`, `gh -R example/example pr merge 478 --match-head-commit ${H1} --squash`];
  for (const c of joined) {
    const r = s.pre('delivery-lead', c) || '';
    assert.equal((ALONE.exec(r) || [])[1], HANDED, `${c}\n${r}`);
    twoLines(r);
    assert.ok(r.endsWith(DROPPED), `${c}\n${r}`);
  }
  // dropped options, a URL for a target: the same command is handed back
  for (const c of [`cd /x && ${MERGE.replace('--squash', '--rebase --delete-branch')}`, `gh pr ready 478 && gh pr merge https://github.com/example/example/pull/478 --match-head-commit ${H1}`]) {
    const r = s.pre('delivery-lead', c) || '';
    assert.equal((ALONE.exec(r) || [])[1], HANDED, `${c}\n${r}`);
    assert.ok(r.endsWith(DROPPED), r);
  }
  // one pull request named twice is one step
  const twice = s.pre('delivery-lead', `${MERGE} || ${REST}`) || '';
  assert.equal((ALONE.exec(twice) || [])[1], HANDED, twice);
  assert.equal(twice.match(/merge-gate\.js merged/g).length, 1, twice);
  assert.doesNotMatch(twice, /478 and 478|after that/);
  for (const c of [`cd /x && ${REST}`, `${REST} 2>&1 | tail -5`]) assert.equal((ALONE.exec(s.pre('delivery-lead', c) || '') || [])[1], HANDED_REST, c);
  // what is handed back passes
  for (const c of [HANDED, HANDED_REST]) assert.equal(s.pre('delivery-lead', c), null, c);
});

test('A: a merge alone passes, a quoted subject and body with it', () => {
  const s = seat();
  for (const c of [MERGE, `${MERGE}\n`, `${MERGE} --subject 'Import a CSV' --body "two\nlines; a | and > here"`, `${MERGE} --body 'costs $5 (and a # sign)'`, REST]) assert.equal(s.pre('delivery-lead', c), null, c);
});

test('A: a joined merge the gate refuses gets the gate\'s own reason', () => {
  const s = seat({ passed: false });
  for (const c of [`cd /x && ${MERGE}`, `${REST} | tail -5`]) {
    const r = s.pre('delivery-lead', c);
    assert.match(r, /PR 478 has no independent review/, c);
    assert.doesNotMatch(r, /call of its own/, c);
  }
});

test('A: the commands merge-gate.js check prints are two steps, and each merge passes the hook', () => {
  const MG = require('../../scripts/merge-gate.js');
  for (const rest of [false, true]) {
    const s = seat();
    if (rest) s.pr.via = 'rest';
    const out = MG.main(['check', '478'], { who: s.who('delivery-lead'), gh: s.gh, bd: s.bd }).out;
    const steps = /\nTwo steps, each a Bash call of its own, because a permission covers the command it names:\n1\. Merge: `([^`\n]+)`\n2\. Record it: `[^`\n]*merge-gate\.js merged 478`/.exec(out);
    assert.ok(steps, out);
    assert.equal(steps[1], rest ? HANDED_REST : HANDED);
    assert.equal(s.pre('delivery-lead', steps[1]), null, steps[1]);
  }
});

test('A: a merge of another head than the reviewed one, or outside the gate, is refused', () => {
  const s = seat();
  assert.ok(s.pre('delivery-lead', MERGE.replace(H1, H2)));
  assert.match(s.pre('delivery-lead', `${MERGE} --admin`), /outside the gate/);
  s.pr.headRefOid = H2;
  assert.ok(s.pre('delivery-lead', MERGE), 'the branch moved after the review');
});

test('A: while the owner\'s pause is in force every merge is refused, the reviewed one too; after a resume it goes ahead', () => {
  const s = seat();
  s.pause('paused');
  for (const c of [MERGE, REST, `cd /x && ${MERGE}`]) {
    const r = s.pre('delivery-lead', c);
    assert.match(r, /no merge now: the owner's pause is in force/, c);
    assert.match(r, /Leave the pull request open/);
    twoLines(r);
  }
  s.pause('off');
  assert.equal(s.pre('delivery-lead', MERGE), null);
});

test('A: a pause that cannot be read, or not verified, refuses the merge', () => {
  const s = seat();
  const file = path.join(s.root, '.delivery', 'goal.json');
  for (const text of ['{ not json', '[]', 'null']) {
    fs.writeFileSync(file, text);
    assert.match(s.pre('delivery-lead', MERGE), /no merge now: the owner's pause cannot be read/, text);
  }
  fs.writeFileSync(file, JSON.stringify({ fields: { pause: { value: 'paused', record: 'dec-chief-of-staff-000009' } } }));
  assert.match(s.pre('delivery-lead', MERGE), /cannot be verified/);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.match(s.pre('delivery-lead', MERGE), /pause cannot be read/);
});

test('A: merge-gate.js check names the pause first, for a reviewed and an unreviewed pull request, and reads it as the hook does', () => {
  const MG = require('../../scripts/merge-gate.js');
  const checked = (s) => MG.main(['check', '478'], { who: s.who('delivery-lead'), gh: s.gh, bd: s.bd });
  const ready = seat();
  assert.equal(checked(ready).code, 0, checked(ready).out);
  ready.pause('paused');
  const r = checked(ready);
  assert.equal(r.code, 1);
  const lines = r.out.split('\n');
  assert.match(lines[0], /^merge-gate: refused: the owner's pause is in force \(.+\)\.$/);
  assert.match(lines[1], /^Leave PR 478 open and tell the builder that the merge waits for the owner; read the pause with `[^`]*goal\.js show`$/);
  assert.equal(lines.length, 2, 'nothing else is missing, and no merge command is printed');
  const none = seat({ passed: false });
  none.pause('paused');
  const u = checked(none).out.split('\n');
  assert.match(u[0], /^merge-gate: refused: the owner's pause is in force/);
  assert.equal(u[2], 'Not only the pause, for after the owner lifts it: PR 478 has no independent review.');
  assert.doesNotMatch(u.join('\n'), /review\.js request|gh pr merge/, 'no work is offered that the pause holds too');
  none.pause('off');
  assert.match(checked(none).out, /^merge-gate: refused: PR 478 has no independent review\.\n/);
  // what the hook refuses as unreadable or unverified, check refuses with the same reason
  const s = seat();
  const file = path.join(s.root, '.delivery', 'goal.json');
  for (const text of ['{ not json', '[]', 'null', JSON.stringify({ fields: { pause: { value: 'paused', record: 'dec-chief-of-staff-000009' } } })]) {
    fs.writeFileSync(file, text);
    const said = checked(s);
    const why = /no merge now: (.*)\.$/m.exec(s.pre('delivery-lead', MERGE))[1];
    assert.equal(said.code, 1, text);
    assert.equal(said.out.split('\n')[0], `merge-gate: refused: ${why}.`, text);
  }
});

test('A: every other role is told to message the Delivery Manager, whatever the review says', () => {
  const s = seat();
  for (const inst of ['builder-1', 'chief-of-staff', 'product-manager', 'staffing']) for (const c of [MERGE, REST]) assert.match(s.pre(inst, c), /Delivery Manager's\.\nMessage the Delivery Manager/, `${inst}: ${c}`);
});

test('A: the merge is found however the command is written', () => {
  const s = seat({ passed: false });
  const forms = [`cd /x && ${MERGE}`, `GH_TOKEN=x ${MERGE}`, `env GH_TOKEN=x ${MERGE}`, `bash -c '${MERGE}'`, `sh -lc "${MERGE}"`, `git status\n${MERGE}`, `gh pr view 478; ${MERGE}`,
    `(${MERGE})`, `if true; then ${MERGE}; fi`, `echo $(${MERGE})`, `'/usr/bin/gh' pr merge 478 -R example/example`, `"gh" 'pr' merge 478`, `gh \\\n  pr merge 478 -R example/example`, 'gh -R example/example pr merge 478',
    'gh pr -R example/example merge 478', `timeout 60 ${MERGE}`, `echo '${MERGE}' | bash`, `bash <<'X'\n${MERGE}\nX`, `eval "${MERGE}"`, `cd x && ${REST}`, 'gh api --method PUT /repos/example/example/pulls/478/merge',
    'gh pr merge 478 --auto', 'gh api -X "$M" repos/example/example/pulls/478/merge', `curl -X PUT https://api.github.com/repos/example/example/pulls/478/merge -d '{}'`,
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'"];
  for (const c of forms) assert.ok(s.pre('delivery-lead', c), c);
  assert.ok(s.pre('delivery-lead', '', { event: { tool_name: 'mcp__github__merge_pull_request', tool_input: { pull_number: 478 } } }), 'a merge by an MCP tool');
});

test('a command that is no merge and no close is let through, words about one included', () => {
  const s = seat({ passed: false });
  for (const c of ['gh pr view 478', 'gh pr list --search merge', 'gh api repos/example/example/pulls/478/merge', `echo "${MERGE}"`, `git commit -m "run ${MERGE}"`, `cat > notes.md <<'X'\n${MERGE}\nbd close ${BEAD}\nX`,
    'npm test', `bd show ${BEAD}`, `bd update ${BEAD} --status in_progress`, `bd update ${BEAD} --append-notes 'to close when done'`, 'kill 4242', 'systemctl --user stop delivery-role-x.service', 'claude plugin uninstall delivery', '']) {
    assert.equal(s.pre('delivery-lead', c), null, c);
  }
});

test('outside a role session nothing is said, whatever the command or its environment claims', () => {
  const s = seat({ passed: false });
  s.pause('paused');
  for (const c of [MERGE, `DELIVERY_ROLE=delivery-lead ${MERGE}`, `bd close ${BEAD}`]) assert.equal(s.pre(null, c), null, c);
});

test('the role is the session\'s: a name in the command\'s environment gives a builder nothing', () => {
  const s = seat();
  assert.match(s.pre('builder-1', `DELIVERY_ROLE=delivery-lead DELIVERY_ROLE_DIR=${s.dir('delivery-lead')} ${MERGE}`), /Message the Delivery Manager/);
  assert.match(s.pre('builder-1', `cd ${s.dir('delivery-lead')} && ${MERGE}`), /Message the Delivery Manager/);
});

test('when the gate itself fails, the merge is refused in two lines and a close goes ahead', () => {
  const s = seat();
  const boom = () => { throw new Error('the network is down\n    at Socket.x (net.js:1)'); };
  const r = s.pre('delivery-lead', MERGE, { deps: { gh: boom } });
  assert.match(r, /the merge gate could not run \(the network is down\), so the merge is refused\.\nRun: .*merge-gate\.js check 478/);
  twoLines(r);
  assert.equal(s.pre('delivery-lead', `bd close ${BEAD}`, { deps: { bd: { show: boom, list: boom } } }), null);
  assert.match(s.said.join(), new RegExp(`^Not checked, since the network is down: ${BEAD}: whether it has the evidence its close needs\\. It goes ahead, and the Delivery Manager's plan lists it\\.$`));
  // a session whose role cannot be established: the same rule
  const unclear = { kind: 'unclear', why: 'two role folders' };
  const no = s.pre('delivery-lead', MERGE, { deps: { identity: unclear } });
  assert.match(no, /which role this session has cannot be established here \(two role folders\)\.\nLeave the pull request open and message the Delivery Manager/);
  assert.doesNotMatch(no, /merge-gate\.js|\bRun\b/, 'no command that would be refused the same way');
  twoLines(no);
  assert.equal(s.pre('delivery-lead', `bd close ${BEAD}`, { deps: { identity: unclear } }), null);
});

// how a merge or a close was hidden from the reader, in the forms a session writes without meaning to
const HIDDEN = [(c) => `# let's do it now\n${c}`, (c) => `git status # it's clean\n${c}`, (c) => `echo hi; # don't wait\n# it's fine\n${c}`, (c) => `cat <<'X' > n.txt\nit's here\nX\n${c}`, (c) => `echo a#b's' && ${c}`];

test('A: an apostrophe in a comment or a here-document hides no merge, the pause included', () => {
  const s = seat({ passed: false });
  for (const f of HIDDEN) assert.ok(s.pre('delivery-lead', f(MERGE)), f(MERGE));
  s.pause('paused');
  for (const f of HIDDEN) assert.match(s.pre('delivery-lead', f(MERGE)) || '', /no merge now: the owner's pause is in force/, f(MERGE));
});

test('A: a command that names a merge and whose quotes do not close is refused as unreadable; a merge only in a comment is none', () => {
  const s = seat();
  const r = s.pre('delivery-lead', `echo 'oops\n${MERGE}`);
  assert.match(r, /names a merge and cannot be read/);
  twoLines(r);
  assert.equal(s.pre('delivery-lead', "echo 'oops"), null);
  assert.equal(s.pre('delivery-lead', `npm test # then ${MERGE}`), null);
});

test('A: a pull request or commit body written as a quoted here-document is text; an unquoted one runs its substitutions', () => {
  const s = seat({ passed: false });
  const text = `1) checks\n2) \`gh pr merge 4\` is the Delivery Manager's, and so is \`bd close ${BEAD}\``;
  for (const c of [`gh pr create --title x --body "$(cat <<'EOF'\n${text}\nEOF\n)"`, `git commit -m "$(cat <<'EOF'\n${text}\nEOF\n)"`]) assert.equal(s.pre('delivery-lead', c), null, c);
  assert.ok(s.pre('delivery-lead', `git commit -m "$(cat <<'EOF'\n${text}\nEOF\n)" && ${MERGE}`), 'the merge after it is found');
  for (const c of [`cat <<EOF\n$(${MERGE})\nEOF`, `cat <<EOF\n\`${MERGE}\`\nEOF`]) assert.ok(s.pre('delivery-lead', c), c);
});

test('A: a merge behind ${...}, a trap or bash -s meets the gate, and a mention of one in text a shell does not read is let through', () => {
  const s = seat({ passed: false });
  s.pause('paused');
  for (const c of [`echo \${v/ #/}; ${MERGE}`, `trap '${MERGE}' EXIT`, `bash -s x <<'E'\n${MERGE}\nE`]) assert.match(s.pre('delivery-lead', c) || '', /no merge now/, c);
  assert.match(s.pre('delivery-lead', `echo "$({ case a in a) bd close ${BEAD}\n;; b) echo;; esac\n}\n)" 'it'`) || '', /close of story/);
  for (const c of [`bash -c 'echo "next: gh pr merge 4 (after review)" $(date)'`, `echo "gh pr merge 4"; echo 'npm test' | bash`, 'echo $[1<<2]; echo "gh pr merge 4"']) assert.equal(s.pre('builder-1', c), null, c);
});

test('A: the help text and turning auto-merge off are no merge', () => {
  const s = seat({ passed: false });
  for (const c of ['gh pr merge --help', 'gh pr merge 478 --disable-auto', 'gh pr merge 478 -R example/example --disable-auto']) assert.equal(s.pre('builder-1', c), null, c);
  for (const c of [`gh pr merge --help && ${MERGE}`, `${MERGE} --auto`]) assert.ok(s.pre('builder-1', c), c);
});

test('who is gated: a role session, its subagents and background commands; no plain session, hosted or not; an identity that cannot be read merges nothing', () => {
  const s = seat({ passed: false });
  const plain = path.join(s.base, 'elsewhere');
  fs.mkdirSync(plain);
  const env = { DELIVERY_ROLE: 'delivery-lead', DELIVERY_ROLE_DIR: s.dir('delivery-lead') };
  const as = (procs, command, event = {}) => s.pre(null, command, { event, deps: { identity: SI.identify({ procs }) } });
  const close = `bd close ${BEAD}`;
  const role = [FP.inSession(s.dir('delivery-lead')), FP.hostedSession(s.dir('delivery-lead')), FP.hostedSession(s.dir('delivery-lead'), { env: { DELIVERY_ROLE: 'builder-1' } })];
  for (const p of role) for (const c of [MERGE, close]) assert.ok(as(p, c), c);
  for (const more of [{ agent_id: 'a1', agent_type: 'general-purpose' }, { tool_input: { command: MERGE, run_in_background: true } }]) assert.ok(as(role[0], MERGE, more), 'the same session');
  for (const p of [FP.inSession(plain), FP.hostedSession(plain), FP.hostedSession(plain, { env }), FP.hostedSession(plain, { env, unit: 'delivery-role-delivery-lead-0123abcd.service' }), FP.noSession()]) for (const c of [MERGE, close]) assert.equal(as(p, c), null, c);
  // a session started as a role outside its folder, and processes that cannot be read
  for (const p of [FP.inSession(plain, { env }), { platform: 'win32', unsupported: 'no reader for this platform' }]) {
    assert.match(as(p, MERGE), /which role this session has cannot be established here/);
    assert.equal(as(p, close), null);
  }
});

test('a role variable in the hook\'s own environment decides nothing', () => {
  const s = seat({ passed: false });
  const keep = { ...process.env };
  try {
    Object.assign(process.env, { DELIVERY_ROLE: 'delivery-lead', DELIVERY_ROLE_DIR: s.dir('delivery-lead') });
    assert.equal(s.pre(null, MERGE), null);
    process.env.DELIVERY_ROLE_DROPPED = '1';
    assert.match(s.pre('builder-1', MERGE), /Message the Delivery Manager/);
    assert.match(s.pre('delivery-lead', `bd close ${BEAD}`), /close of story/);
  } finally { for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_DIR', 'DELIVERY_ROLE_DROPPED']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
});

// ---- B: the close ----

test('B: a close whose bead ids are not written out is refused, saying to write them; literal ids go ahead, several at once', () => {
  const s = seat();
  for (const c of [`for id in ${BEAD}; do bd close $id; done`, 'bd close "$ID"', `echo ${BEAD} | xargs bd close`, `echo ${BEAD} | xargs -n 1 bd close --reason done`, 'bd close $(bd list -q)', 'bd close `cat ids`', 'bd close ex-chore-1 "${ID}"', 'bd update "$ID" --status closed', 'bd label add "$ID" state-verified']) {
    const r = s.pre('delivery-lead', c);
    assert.match(r || '', /cannot be read/, c);
    assert.match(r, /Write the bead ids out in the command/, c);
    twoLines(r);
  }
  for (const c of ['bd close ex-chore-1 no-such-bead', 'bd close ex-chore-1 --reason "$WHY"', 'bd close --help']) assert.equal(s.pre('delivery-lead', c), null, c);
  for (const f of HIDDEN) assert.match(s.pre('delivery-lead', f(`bd close ${BEAD}`)) || '', /close of story ex-vault-0n9-3 refused/, f('bd close'));
});

test('B: a story without its evidence is not closed nor marked verified; the refusal names what is missing and what to run', () => {
  const s = seat();
  for (const c of [`bd close ${BEAD} --reason done`, `bd close ex-chore-1 ${BEAD}`, `bd done ${BEAD}`, `bd update ${BEAD} --status closed`, `bd update ${BEAD} --status=closed`, `bd update ${BEAD} -s closed`, `cd /x && BEADS_DIR=/y bd close ${BEAD}`, `bash -c "bd close ${BEAD}"`]) {
    const r = s.pre('delivery-lead', c);
    assert.match(r || '', /close of story ex-vault-0n9-3 refused: criterion 1: .*criterion 2: /, c);
    assert.match(r, /evidence\.js check ex-vault-0n9-3/);
    twoLines(r);
  }
  for (const c of [`bd label add ${BEAD} state-verified`, `bd update ${BEAD} --add-label state-verified`]) assert.match(s.pre('delivery-lead', c) || '', /may not be marked verified/, c);
  assert.match(s.pre('builder-1', `bd close ${BEAD}`), /message the Delivery Manager/);
});

test('B: a bead that is no story closes, and so does a story whose every criterion has its evidence', () => {
  const s = seat();
  assert.equal(s.pre('delivery-lead', 'bd close ex-chore-1'), null);
  assert.equal(s.pre('delivery-lead', 'bd close no-such-bead'), null);
  assert.equal(s.pre('delivery-lead', `bd label add ${BEAD} wave-2`), null);
  // evidence as evidence.js writes it, on the deployed sha
  const bead = s.bd.beads.get(BEAD);
  bead.metadata.deployed_sha = H1;
  bead.metadata.merged_at = '2026-10-13T08:30:00Z';
  bead.metadata.deployed_at = '2026-10-13T09:00:00Z';
  const story = G.parseStory(fs.readFileSync(path.join(s.root, '.delivery', 'stories', 'vault-0n9-3.md'), 'utf8'));
  for (const c of story.criteria) {
    addRow(s.root, s.bd, BEAD, { type: 'row', bead: BEAD, criterion: c.n, criterion_hash: G.criterionHash(c), result: 'pass', surface: 'S1', sha: H1, run: 'r1', by: 'reality-checker', via: 'reality-check',
      tuple: { host: 'chatgpt.com', app: 'ChatGPT web', mode: 'plain chat', install_artifact: 'connector from the shipped plugin' }, actor: 'dev@pc/reality-checker', at: '2026-10-13T10:00:00Z' });
  }
  const d = require(path.join(S, 'evidence.js')).done(s.bd.show(BEAD), { ...require(path.join(S, 'lib', 'gate-context.js')).gateInputs(s.root, s.bd.show(BEAD), { bd: s.bd }) });
  assert.ok(d.ok, JSON.stringify(d));
  assert.equal(s.pre('delivery-lead', `bd close ${BEAD}`), null);
  assert.equal(s.pre('delivery-lead', `bd label add ${BEAD} state-verified`), null);
});

test('B: a flag before the id hides no bead, whether it takes a value or not; the example fits a label', () => {
  const s = seat();
  const forms = ['-q', '-v', '--continue', '--no-auto', '--suggest-next', '-f', '-qf', '--sandbox', '--readonly', '--global', '--profile', '--ignore-schema-skew', '--json', '--', '-r done', '-qr done', '-rdone', '--reason "$WHY"', '--session "$S"', '--reason-file "$F"', '--actor "$A"', '-C "$D"', '--dolt-auto-commit on'];
  for (const f of forms) {
    assert.equal(s.pre('delivery-lead', `bd close ${f} ex-chore-1`), null, f);
    assert.match(s.pre('delivery-lead', `bd close ${f} ${BEAD}`) || '', /close of story ex-vault-0n9-3 refused/, f);
    if (f !== '--') assert.match(s.pre('delivery-lead', `bd close ${BEAD} ${f}`) || '', /close of story ex-vault-0n9-3 refused/, f);
  }
  // it hides none either, and by itself claims a bead bd picks
  assert.match(s.pre('delivery-lead', `bd close --claim-next ${BEAD}`), /close of story ex-vault-0n9-3 refused/);
  assert.match(s.pre('delivery-lead', 'bd close --claim-next ex-chore-1'), /no bead left for bd to pick/);
  for (const c of [`bd update --sandbox --claim ${BEAD} -s closed`, `bd update -sclosed ${BEAD}`, `bd update --notes "$N" --status closed ${BEAD}`]) assert.match(s.pre('delivery-lead', c) || '', /close of story ex-vault-0n9-3 refused/, c);
  assert.match(s.pre('delivery-lead', `bd label add -q ${BEAD} state-verified`) || '', /ex-vault-0n9-3 may not be marked verified/);
  assert.match(s.pre('delivery-lead', 'bd label add "$ID" state-verified'), /\(bd label add <id> state-verified\)/);
  assert.match(s.pre('delivery-lead', 'bd close "$ID"'), /\(bd close <id> <id> \.\.\.\)/);
});

// ---- the stub, as Claude Code runs it ----

// a role folder whose hook runs this plugin's gate (or `gate`, a stand-in for it)
function stubbed(s, { gate = null } = {}) {
  let plugin = PLUGIN;
  if (gate !== null) {
    plugin = path.join(s.base, 'plugin');
    fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(plugin, 'hooks', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(plugin, 'scripts', 'watchdog.js'), ''); // what the launcher takes for a plugin
    fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'delivery', version: '0.0.1' }));
    fs.symlinkSync(path.join(S, 'lib'), path.join(plugin, 'scripts', 'lib'));
    if (gate) fs.writeFileSync(path.join(plugin, 'hooks', 'scripts', 'role-gate.js'), gate);
  }
  const config = path.join(s.base, 'config');
  fs.mkdirSync(config, { recursive: true });
  assert.equal(RH.ensureStub(s.root, plugin, config), null);
  // the runner's moved clock (--clock), which the pause's records are dated on
  const clock = Object.fromEntries(['NODE_OPTIONS', 'TEST_CLOCK_OFFSET_MS'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const run = (instance, kind, event) => {
    const args = [RH.stubPath(s.root), kind];
    const env = { PATH: process.env.PATH, HOME: s.base, CLAUDE_CONFIG_DIR: config, TMPDIR: os.tmpdir(), ...clock };
    const opts = { env, input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8' };
    const r = instance ? FP.spawnInSession(s.dir(instance), process.execPath, args, opts) : spawnSync(process.execPath, args, { ...opts, cwd: s.base });
    assert.equal(r.status, 0, `the stub always exits 0: ${r.stderr}`);
    assert.equal(r.stderr, '');
    const h = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {};
    if (h.additionalContext) s.said.push(h.additionalContext);
    return h.permissionDecisionReason || null;
  };
  return { run, bash: (instance, command) => run(instance, 'pre', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }) };
}

test('the stub in a role session: a merge under the pause is refused, by a builder too; outside one no role is taken', () => {
  const s = seat();
  s.pause('paused');
  const h = stubbed(s);
  assert.match(h.bash('delivery-lead', MERGE), /no merge now: the owner's pause is in force/);
  assert.match(h.bash('builder-1', REST), /Message the Delivery Manager/);
  // in the sealed runner what is above the sandbox cannot be read, so there a merge is refused for that; no role is named
  const out = h.bash(null, MERGE);
  assert.ok(out === null || /which role this session has cannot be established here/.test(out), out);
  assert.equal(h.bash(null, `bd close ${BEAD}`), null);
});

test('the stub: a gate that crashes, prints something else or is gone never blocks anything but a merge', () => {
  const crash = "throw new Error('broken');";
  for (const [gate, why] of [[crash, 'it stopped with an error'], ["process.stdout.write('hello')", 'it gave no readable answer'], ['process.exit(2)', 'it stopped with an error']]) {
    const s = seat();
    const h = stubbed(s, { gate });
    const r = h.bash('delivery-lead', MERGE);
    assert.ok(r.includes(why), r);
    assert.match(r, /\nRun: node .*delivery\.js merge-gate\.js check <pr>/);
    twoLines(r);
    assert.match(h.bash('delivery-lead', `cd x && ${REST}`), /could not run/);
    assert.equal(h.bash('delivery-lead', 'git push origin main'), null, 'a gate that is broken must not stop every push of every role');
    assert.equal(h.bash('delivery-lead', `bd close ${BEAD}`), null);
    assert.deepEqual(s.said, ['push', 'close'].map((x) => `Not checked: the role gate could not run (${why}). The ${x} goes ahead, and the Delivery Manager's plan lists it.`));
    // the row names who and what: three that broke are three rows
    for (const c of ['bd close -q ex-a.1 --reason "done in pr-7"', 'bd update ex-b --status in_progress && bd update 8yno.5 --claim', 'bd assign ex-c builder-2']) assert.equal(h.bash('builder-1', c), null);
    const W = require(path.join(S, 'lib', 'warnings.js'));
    const rows = W.list(s.root).map((w) => w.detail);
    for (const x of ['delivery-lead went ahead with a push', `delivery-lead went ahead with a close of ${BEAD}`, 'builder-1 went ahead with a close of ex-a.1', 'builder-1 went ahead with a claim of ex-b, 8yno.5', 'builder-1 went ahead with a claim of ex-c']) assert.ok(rows.includes(`${x}: the role gate could not run (${why})`), `${x}\n${rows.join('\n')}`);
    assert.equal(rows.length, 5);
    assert.equal(h.run('delivery-lead', 'stop', { hook_event_name: 'Stop', transcript_path: '/none' }), null);
    assert.equal(h.run('delivery-lead', 'pre', 'not json'), null);
  }
  // an older plugin with no gate, or none installed: a leftover hook says nothing
  assert.equal(stubbed(seat(), { gate: '' }).bash('delivery-lead', MERGE), null);
});

test('the stub ends without starting the gate for a command that is neither, in about the time node itself takes', () => {
  const s = seat();
  const mark = path.join(s.base, 'ran');
  const h = stubbed(s, { gate: `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x');` });
  const empty = path.join(s.base, 'empty.js');
  fs.writeFileSync(empty, '');
  const ms = (f) => { const t = process.hrtime.bigint(); f(); return Number(process.hrtime.bigint() - t) / 1e6; };
  let [bare, cost] = [Infinity, Infinity];
  for (let i = 0; i < 7; i++) { // in turn, so both meet the same load
    bare = Math.min(bare, ms(() => spawnSync(process.execPath, [empty])));
    cost = Math.min(cost, ms(() => h.bash('delivery-lead', 'npm test && git status')));
  }
  assert.equal(fs.existsSync(mark), false, 'the gate was not started');
  // measured in starts of node itself, so a busy machine does not fail it
  assert.ok(cost < 60 + 3 * bare, `the stub costs ${cost.toFixed(0)} ms, node alone ${bare.toFixed(0)} ms`);
  h.bash('delivery-lead', MERGE);
  assert.equal(fs.existsSync(mark), true, 'and it is for a merge');
});

test('the stub: a text too long to read is refused when it names a merge and let through otherwise, at once', () => {
  const s = seat();
  const h = stubbed(s, { gate: 'process.exit(2)' });
  const long = 'echo gh merge '.repeat(12000);
  const t = Date.now();
  assert.equal(h.run('delivery-lead', 'pre', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: long } }), null);
  const r = h.bash('delivery-lead', `${long}\n${MERGE}`);
  assert.match(r, /too long to be read \(\d+ characters\)\.\nRun the merge as a command of its own\./);
  assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
});

test('the stub: at its limit the gate ends with the bd it was waiting on', () => {
  const s = seat();
  const h = stubbed(s);
  const stub = RH.stubPath(s.root);
  fs.writeFileSync(stub, fs.readFileSync(stub, 'utf8').replace(`"close":${RH.LIMIT_MS.close}`, '"close":3000'));
  const bin = path.join(s.base, 'bin');
  const pid = path.join(s.base, 'pid');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\nsleep 60 &\necho $! > ${pid}\nwait\n`, { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  try { assert.equal(h.bash('delivery-lead', `bd close ${BEAD}`), null, 'the close goes ahead'); assert.match(s.said.join(), /it took longer than 3 seconds/); } finally { process.env.PATH = was; }
  const child = Number(fs.readFileSync(pid, 'utf8'));
  // a killed process nobody has reaped yet is a zombie, which runs nothing
  const alive = () => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${child}/status`, 'utf8')); } catch (err) { return false; } };
  for (let i = 0; i < 20 && alive(); i++) spawnSync('sleep', ['0.05']);
  const left = alive();
  if (left) process.kill(child, 'SIGKILL');
  assert.equal(left, false, 'nothing is left running');
});

// ---- the question box ----
const said = (s, min, over = {}) => {
  const f = path.join(s.base, `t-${min}-${Object.keys(over).length}.jsonl`);
  fs.writeFileSync(f, `${JSON.stringify({ type: 'user', uuid: 'u1', origin: { kind: 'human' }, promptSource: 'typed', timestamp: new Date(Date.now() - min * 60e3).toISOString(), message: { role: 'user', content: 'go on with it' }, ...over })}\n`);
  return f;
};
const BOX = { questions: [{ question: "Keep the owner's list?", header: 'List', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }] };
const box = (transcript_path, tool_input = BOX) => ({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input, transcript_path });

test('a box of the Chief of Staff opens while the owner is there; else it is refused with the one command to run, the same every time', () => {
  const s = seat({ passed: false });
  const h = stubbed(s);
  const Q = require(path.join(S, 'lib', 'owner-queue.js'));
  const puts = () => Q.rows(s.root).filter((r) => r.type === 'put');
  const away = said(s, 11);
  const no = h.run('chief-of-staff', 'pre', box(away));
  assert.match(no, /^The owner has not written here in the last 10 minutes, and an open box would hold this session until they answer\.\nRun this instead, then go on with your other work: .*operator\.js put --text 'Keep the owner'\\''s list\?' --options 'Yes\|No'$/);
  twoLines(no);
  assert.equal(h.run('chief-of-staff', 'pre', box(away)), no);
  assert.equal(puts().length, 0);
  // a message from another session does not bring the owner back
  assert.equal(h.run('chief-of-staff', 'pre', box(said(s, 1, { isMeta: true, origin: { kind: 'peer', from: 'x' } }))), no);
  assert.equal(puts().length, 0);
});

test('a box opens when its questions are logged in the same words; else one refusal names them all, and after the printed command the same box opens', () => {
  const s = seat({ passed: false });
  const h = stubbed(s);
  const Q = require(path.join(S, 'lib', 'owner-queue.js'));
  const R = require(path.join(S, 'lib', 'operator-records.js'));
  const here = said(s, 2);
  const q = (question, ...labels) => ({ question, header: 'x', multiSelect: false, options: labels.map((label) => ({ label, description: '' })) });
  // prints as Claude Code shows it: the text goes to the shell unchanged
  const three = { questions: [...BOX.questions, q('example: Pay $5 for "the `old` map"?\nIt is\\n rare.', "Yes, it's fine", 'No'), q('Which colour?', 'Red|pink', 'Blue')] };
  const no = h.run('chief-of-staff', 'pre', box(here, three));
  assert.match(no, /^A tap counts for the question whose words the owner saw, and 3 questions of this box are not logged in these words\.\nRun this \(add --bead <id> for the item it is about, and --approves '<the options that say yes>'\), then open the same box again: /);
  const [, , last, ...rest] = no.split('\n');
  assert.deepEqual([last, rest], ['If this command fails, ask in words in the chat.', []]);
  const cmd = no.split('\n')[1].split('then open the same box again: ')[1];
  const ran = FP.spawnInSession(s.dir('chief-of-staff'), 'sh', ['-c', cmd], { env: { PATH: process.env.PATH, HOME: s.base, TMPDIR: os.tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const open = R.pending(s.root, { noLedger: true }).open_questions.reverse();
  assert.deepEqual(open.map((x) => x.options), [['Yes', 'No'], ["Yes, it's fine", 'No'], ['Red/pink', 'Blue']]);
  assert.equal(h.run('chief-of-staff', 'pre', box(here, three)), null, 'the same box opens at once');
  assert.deepEqual(Q.rows(s.root).filter((r) => r.type === 'put').map((r) => [r.how, r.id]), open.map((x) => ['box', x.id]), 'noted by id');
  // other words are another question, and so is one that was withdrawn
  assert.match(h.run('chief-of-staff', 'pre', box(here, { questions: [three.questions[0], q('Which color?', 'Red', 'Blue')] })), /this question is not logged .*: \S.* --text 'Which color\?' --options 'Red\|Blue'\nIf this/s);
  R.withdraw({ projectRoot: s.root, question: open[0].id, reason: 'not needed', by: { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: 's', host: 'pc' }, noLedger: true });
  assert.match(h.run('chief-of-staff', 'pre', box(here)), /not logged in these words/);
});

test('the boxes about a stop and of break glass open without a log, and any box opens when the records cannot all be read', () => {
  const s = seat({ passed: false });
  const h = stubbed(s);
  const here = said(s, 2);
  assert.equal(h.run('chief-of-staff', 'pre', box(here, JSON.parse(require(path.join(S, 'lib', 'owner-words.js')).stopBox('no more tonight')))), null);
  const one = (question) => ({ questions: [{ ...BOX.questions[0], question }] });
  const glass = ['start', 'stop', 'restart'].map((action) => require(path.join(S, 'lib', 'break-glass.js')).question({ action, team: { project: 'example (old)' }, instance: 'builder', root: s.root, why: 'nobody builds' }, {}));
  for (const q of [...glass, 'example: You wrote: "enough". Then: "no more". Do you want the team to stop now?']) assert.equal(h.run('chief-of-staff', 'pre', box(here, one(q))), null, q);
  for (const q of ['Paint the door red? Do you want the team to stop now?', 'Break glass: paint the door?']) assert.match(h.run('chief-of-staff', 'pre', box(here, one(q))), /not logged/, q);
  assert.match(h.run('chief-of-staff', 'pre', box(here)), /not logged/);
  const dir = path.join(require(path.join(S, 'lib', 'operator-log.js')).opDir(s.root), 'records');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'chief-of-staff.ndjson'), '{"torn\n');
  assert.equal(h.run('chief-of-staff', 'pre', box(here)), null, 'a damaged chain');
  fs.rmSync(path.join(dir, 'chief-of-staff.ndjson')); fs.mkdirSync(path.join(dir, 'chief-of-staff.ndjson'));
  assert.equal(h.run('chief-of-staff', 'pre', box(here)), null, 'a file that cannot be read');
});

test('a box opens for any other role, outside a role session, and whenever the hook cannot tell', () => {
  const s = seat({ passed: false });
  const h = stubbed(s);
  const away = said(s, 60);
  assert.equal(h.run('product-manager', 'pre', box(away)), null);
  assert.equal(h.run(null, 'pre', box(away)), null);
  assert.match(h.run('chief-of-staff', 'pre', box(path.join(s.base, 'none.jsonl'))), /not logged in these words/, 'whether the owner is there cannot be told: the words are still logged first');
  assert.match(h.run('chief-of-staff', 'pre', box(undefined)), /not logged in these words/, 'whether the owner is there cannot be told: the words are still logged first');
  assert.equal(h.run('chief-of-staff', 'pre', box(away, { questions: 'x' })), null);
  const broken = seat({ passed: false });
  const b = stubbed(broken, { gate: "throw new Error('broken');" });
  assert.equal(b.run('chief-of-staff', 'pre', box(said(broken, 60))), null);
  assert.deepEqual(broken.said, [], 'nothing is said of it');
});

// ---- the deploy (lib/deploy-command.js) ----

const D = require(path.join(S, 'lib', 'deploy-command.js'));
const HOME = 'docker compose --project-directory /srv/x -f /srv/x/a.yml -f /srv/x/b.yml';
const CHAIN = `docker tag x/capture:new x/capture:live && docker tag x/mcp:new x/mcp:live && ${HOME} up -d --no-deps --no-build capture mcp`;
const RESTART = `cd /srv/x && GIT_SHA=620beb7 ${HOME} up -d --force-recreate capture`; // the same version, for approved settings
const NAMED = [{ words: 'docker compose up', services: ['capture', 'mcp'] }, { words: 'vercel --prod' }, { words: './deploy.sh' }];
const teamWith = (s, value) => {
  const f = path.join(s.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), deploy_command: value }));
};
const deploys = (command) => D.deploysIn(command, NAMED).length > 0;
const bash = (s, command, description, instance = 'builder-1') => s.pre(instance, command, { event: { tool_input: { command, description } } });

test('deploy: what counts as the named command, and what does not', () => {
  for (const c of [CHAIN, RESTART, `${HOME} up -d`, `timeout 600 ${HOME} up -d mcp`, `${CHAIN} && bd close ex-1`, `bash -c '${CHAIN}'`,
    'npx --yes vercel@latest deploy --prod', 'vercel --prod', 'cd x && bash ./deploy.sh', 'docker compose up -d --wait-timeout 60']) assert.ok(deploys(c), c);
  for (const c of ['docker compose -f test.yml up -d db redis', `${HOME} build capture`, `${HOME} up --dry-run -d capture`, `bd update ex-1 --append-notes "${CHAIN}"`,
    `echo "${CHAIN}"`, 'DRY_RUN=1 ./deploy.sh', `cat > n.txt <<'X'\n${CHAIN}\nX`, 'vercel', 'docker ps',
    'C="docker compose -f a.yml"; $C up -d capture']) assert.ok(!deploys(c), c); // the last: a known limit
  assert.ok(!D.deploysIn(CHAIN, 'merge').length && !D.deploysIn(CHAIN, 'none').length && !D.deploysIn(CHAIN, undefined).length);
});

test('deploy: a named script handed to a shell -c whose text cannot be read is that deploy', () => {
  const list = [{ words: 'sh scripts/update.sh' }, { words: './deploy.sh' }];
  const hit = (c) => D.deploysIn(c, list).map((e) => e.words).join();
  for (const c of ['s=$(git show origin/main:scripts/update.sh) && sh -c "$s" scripts/update.sh', 'sh -c "$s" scripts/update.sh --apply',
    'bash -ec "${s}" ./scripts/update.sh', 'timeout 600 dash -c "$(cat /tmp/x)" scripts/update.sh', 'zsh -c -- "$s" update.sh',
    'cd x && bash -lc \'sh -c "$s" scripts/update.sh\'']) assert.equal(hit(c), 'sh scripts/update.sh', c);
  for (const c of ['sh -c "$x"', 'sh -c "$x" sh ./deploy.sh', 'sh -c "$x" other.sh scripts/update.sh', 'sh -c \'echo ok\' scripts/update.sh',
    'sh -c "cat $x" ./deploy.sh', 'sh -c "$s" scripts/update.sh --dry-run', 'sh -n -c "$s" scripts/update.sh', 'DRY_RUN=1 sh -c "$s" scripts/update.sh',
    'eval "$s" scripts/update.sh']) assert.equal(hit(c), '', c);
  assert.equal(hit('sh -c \'./deploy.sh now\' x'), './deploy.sh', 'text that can be read is read');
  const s = seat();
  teamWith(s, list);
  s.pause('paused');
  const line = 's=$(git show origin/main:scripts/update.sh) && sh -c "$s" scripts/update.sh';
  assert.match(bash(s, line, 'Install'), /^no deploy now: the owner's pause is in force/);
  assert.match(stubbed(s).bash('builder-1', line), /no deploy now/);
  assert.equal(bash(s, 'sh -c "$x"', 'Run it'), null);
});

test('deploy: refused under the pause, goes ahead as a way back said in the description, and is recorded', () => {
  const s = seat();
  teamWith(s, NAMED);
  assert.equal(bash(s, CHAIN, 'Deploy'), null, 'no pause');
  s.pause('paused');
  for (const d of [undefined, 'Deploy the fix', 'restarting the service']) {
    const r = bash(s, CHAIN, d);
    assert.match(r, /^no deploy now: the owner's pause is in force \(.+\)\.\nLeave what runs as it is and tell the Delivery Manager/, d);
    assert.match(r, /the Bash call's DESCRIPTION starting with `going back to <that version>` or `restarting <that version>`/);
  }
  assert.doesNotMatch(bash(s, CHAIN, 'Deploy', 'delivery-lead'), /tell the Delivery Manager/);
  assert.match(bash(s, `${CHAIN} && bd close ${BEAD}`, 'Deploy'), /no deploy now/, 'a chain that also closes a bead');
  const W = require(path.join(S, 'lib', 'warnings.js'));
  assert.equal(W.list(s.root).length, 0);
  assert.match(bash(s, `${CHAIN} && bd close ${BEAD}`, 'restarting 620beb7'), /close of story/);
  assert.equal(W.list(s.root).length, 0, 'a chain refused for its close puts no deploy on record');
  assert.equal(bash(s, CHAIN, 'Going back to 620beb7 after the fault'), null);
  assert.equal(bash(s, RESTART, 'restarting v1.4.2 for approved settings'), null);
  assert.equal(W.uncheckedLines(s.root).length, 3);
  assert.match(W.uncheckedLines(s.root)[0], /^Went ahead under the pause: 2 \(/);
  assert.match(W.list(s.root)[0].detail, /^builder-1 ran a deploy \(docker compose up\) under the owner's pause, saying "Going back to 620beb7", at /);
  assert.match(s.said.at(-1), /goes ahead under the owner's pause as "restarting v1\.4\.2"/);
  assert.equal(bash(s, 'docker compose -f test.yml up -d db', 'Test stack'), null);
  assert.equal(s.pre(null, CHAIN), null, 'the owner\'s own session');
  const unread = { kind: 'role', projectRoot: s.root, instance: 'builder-1', roleId: 'builder', get team() { throw new Error('broken'); } };
  assert.equal(s.pre('builder-1', CHAIN, { deps: { identity: unread } }), null, 'who cannot be read: it goes ahead');
  assert.match(W.list(s.root).at(-1).detail, /went ahead unchecked, since broken: this deploy/);
  for (const value of ['merge', 'none', undefined]) { teamWith(s, value); assert.equal(bash(s, CHAIN, 'Deploy'), null, String(value)); }
});

test('deploy: a pause that cannot be verified or read refuses too', () => {
  const s = seat();
  teamWith(s, NAMED);
  const file = path.join(s.root, '.delivery', 'goal.json');
  // a stopped area, a red main and "no new work" are not the owner's pause
  const stops = [{ value: 'paused', trigger: 'ci:main' }, { value: 'paused', trigger: `andon:ev-${BEAD}-1` }];
  fs.writeFileSync(file, JSON.stringify({ fields: { pause_triggers: stops, new_work: { value: 'off', record: 'dec-chief-of-staff-000009' } }, history: [] }));
  assert.equal(bash(s, CHAIN), null);
  fs.writeFileSync(file, JSON.stringify({ fields: { pause: { value: 'paused', record: 'dec-chief-of-staff-000009' } } }));
  assert.match(bash(s, CHAIN), /no deploy now: a pause of the owner's is written and cannot be verified/);
  fs.writeFileSync(file, '{ not json');
  assert.match(bash(s, CHAIN), /no deploy now: the owner's pause cannot be read/);
});

test('deploy: through the stub; a broken gate or team.json lets it pass, on record', () => {
  const s = seat();
  teamWith(s, NAMED);
  s.pause('paused');
  assert.match(stubbed(s).bash('builder-1', CHAIN), /no deploy now/);
  const h = stubbed(s, { gate: 'process.exit(2)' });
  assert.equal(h.bash('builder-1', CHAIN), null);
  assert.equal(h.bash('builder-1', `${CHAIN} && bd close ${BEAD}`), null);
  assert.match(s.said[0], /The deploy goes ahead/);
  assert.match(s.said[1], /The close goes ahead/);
  const W = require(path.join(S, 'lib', 'warnings.js'));
  assert.ok(W.list(s.root).some((w) => w.detail === 'builder-1 went ahead with a deploy: the role gate could not run (it stopped with an error)'));
  const before = W.list(s.root).length;
  fs.writeFileSync(path.join(s.root, '.delivery', 'team', 'team.json'), '{ not json');
  const broken = stubbed(s);
  for (const c of [CHAIN, 'npm test']) assert.equal(broken.bash('builder-1', c), null);
  assert.deepEqual(W.list(s.root).slice(before).map((w) => w.detail), ["team.json cannot be read, so no deploy is checked against the owner's pause"]);
  assert.ok(RH.LIMIT_MS.deploy < RH.TIMEOUT.pre * 1000);
});

test('deploy: not recorded as deployed until the command is named; the wake and set-deploy say how', () => {
  const s = seat();
  teamWith(s, undefined);
  const evidence = require(path.join(S, 'evidence.js'));
  const deployed = () => evidence.main(['state', BEAD, 'deployed', '--sha', H1], { bd: s.bd, who: { ...s.who('delivery-lead'), team: loadManifest(s.root).team } });
  const r = deployed();
  assert.equal(r.code, 1);
  assert.match(r.out, /is not marked deployed: the project has not named its deploy command.*team-role\.js set-deploy '<words>' \[--services a,b\] --like.*--services where other services are started with the same words/);
  const HO = require(path.join(S, 'lib', 'handoff.js'));
  const row = { bead: BEAD, step: 'deploy', pr: '478' };
  assert.match(HO.prompt(row, null, loadManifest(s.root).team), /^First name the project's deploy command.*set-deploy.*PR 478 is merged/s);
  assert.match(HO.prompt(row, null, { deploy_command: 'none' }), /^PR 478 is merged/);
  const W = require(path.join(S, 'lib', 'watchdog.js'));
  const woken = W.stalls({ handoffs: [{ id: 'h-1', ...row, to: 'delivery-lead', at: '2026-12-01T00:00:00Z' }], beads: [{ ...storyBead(), metadata: { merged_at: '2026-12-01T00:00:00Z' } }], team: loadManifest(s.root).team, now: '2026-12-01T00:01:00Z' });
  assert.match(woken.stalls.find((x) => x.kind === 'handoff').prompt, /^First name the project's deploy command/, 'the wake says it');
  const TR = require(path.join(S, 'team-role.js'));
  spawnSync('git', ['init', '-q'], { cwd: s.root });
  for (const k of [['user.name', 't'], ['user.email', 't@example.com']]) spawnSync('git', ['config', ...k], { cwd: s.root });
  const set = (words, like, services) => TR.setDeploy(s.root, words, { like, services });
  assert.match(set('docker compose up', 'docker compose build').out, /words|does not match that command/);
  assert.match(set('docker compose up', undefined).out, /give --like/);
  // one message for a line that does not match: no cause is guessed and nothing it prints passes when given back
  const NO = /^team-role: like: The words do not match that line, so a deploy typed that way would not be checked\. --like is the line the project really types \(not a dry run\)/;
  const printed = (out) => [...out.matchAll(/`([^`]+)`|"([^"]+)"|'([^']+)'/g)].map((m) => m[1] || m[2] || m[3]);
  const script = 'sh scripts/update.sh --apply';
  for (const like of ['make up', 'git show origin/main:scripts/update.sh | sh', `${script} --dry-run`, 'sh --apply scripts/update.sh']) {
    const out = set(script, like).out;
    assert.match(out, NO, like);
    for (const back of printed(out)) assert.match(set(script, back).out, NO, back);
  }
  assert.match(set('docker compose up', 'docker compose up db', 'capture').out, /only services other than capture/);
  const fetched = 'bash -c "$s" scripts/update.sh';
  const own = set(fetched, fetched).out;
  assert.match(own, /the words are the script's name: give 'scripts\/update\.sh' as the words/);
  for (const back of printed(own)) assert.equal(set(fetched, back).code, 1, back);
  assert.match(set('docker', 'docker compose up').out, /bare program name/);
  assert.match(set('a\nb', 'a b').out, /on one line/);
  assert.equal(set('docker compose up', CHAIN, 'capture,mcp').code, 0);
  assert.equal(set('./deploy.sh', './deploy.sh now').code, 0);
  assert.deepEqual(loadManifest(s.root).team.deploy_command, [{ words: 'docker compose up', services: ['capture', 'mcp'] }, { words: './deploy.sh' }]);
  assert.equal(set('none').code, 0);
  assert.doesNotMatch(deployed().out, /deploy command/);
  teamWith(s, [{ services: [] }]);
  const { team, hosts } = loadManifest(s.root);
  assert.match(require(path.join(S, 'lib', 'manifest.js')).validateManifest(team, hosts).join(), /"deploy_command" must be/);
});

test('deploy: the way back starts the description, however the version is written', () => {
  const s = seat();
  teamWith(s, NAMED);
  s.pause('paused');
  for (const d of ['going back to 620beb7', 'Going back to commit 620beb7', 'going back to the image home-x:rollback-620beb7', 'Going back to 7', 'restarting `v1.4.2`', 'going back to "620beb7"', 'going back to <620beb7>', "restarting version '2.0'", '  Restarting build #41 for settings']) assert.equal(bash(s, CHAIN, d), null, d);
  for (const d of ["Deploy with going back to 1.2.3's settings", 'Deploy 524492c; not going back to 620beb7', 'restarting the service', 'going back to <that version>']) assert.match(String(bash(s, CHAIN, d)), /^no deploy now/, d);
  assert.match(bash(s, CHAIN, 'Deploy'), /DESCRIPTION starting with `going back to <that version>` or `restarting <that version>`, for example `going back to 620beb7`\.$/);
  const t = Date.now();
  for (const d of [`restarting ${'the '.repeat(100000)}`, `${' '.repeat(100000)}going back to x`, `going back to ${' '.repeat(100000)}`, `restarting ${'a'.repeat(100000)}`]) assert.ok(bash(s, CHAIN, d), d.slice(0, 20));
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});

test('deploy: a name just published counts at once, and the Delivery Manager is told to push it itself', () => {
  const s = seat();
  teamWith(s, undefined);
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, `${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  git(s.root, 'init', '-q', '-b', 'main');
  git(s.root, 'add', '-A');
  git(s.root, 'commit', '-q', '-m', 'project');
  const origin = path.join(s.base, 'origin.git');
  git(s.base, 'clone', '-q', '--bare', s.root, origin);
  git(s.root, 'remote', 'add', 'origin', origin);
  git(s.root, 'fetch', '-q', 'origin');
  git(s.root, 'branch', '-q', '--set-upstream-to=origin/main');
  const clone = path.join(s.dir('delivery-lead'), 'project');
  git(s.base, 'clone', '-q', origin, clone);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com']]) git(clone, 'config', k, v);
  const before = loadManifest(s.root).team;
  require(path.join(S, 'lib', 'gate-context.js')).freshRoot(s.root); // a gate read it just now
  const r = spawnSync(process.execPath, [path.join(S, 'team-role.js'), 'set-deploy', 'merge'], { cwd: s.dir('delivery-lead'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`Publish it: git -C ${clone} push origin HEAD:main`), r.stdout);
  assert.doesNotMatch(r.stdout, /message the Delivery Manager/);
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  const out = require(path.join(S, 'evidence.js')).main(['state', BEAD, 'deployed', '--sha', H1], { bd: s.bd, who: { ...s.who('delivery-lead'), team: before } }).out;
  assert.doesNotMatch(out, /deploy command/);
});

test('deploy: a gate that takes too long lets the deploy pass, on record', () => {
  const s = seat();
  teamWith(s, NAMED);
  s.pause('paused');
  const h = stubbed(s, { gate: 'setTimeout(() => {}, 20000);' });
  const stub = RH.stubPath(s.root);
  fs.writeFileSync(stub, fs.readFileSync(stub, 'utf8').replace('"deploy":15000', '"deploy":300'));
  assert.equal(h.bash('builder-1', CHAIN), null);
  assert.deepEqual(require(path.join(S, 'lib', 'warnings.js')).list(s.root).map((w) => w.detail), ['builder-1 went ahead with a deploy: the role gate could not run (it took longer than 0.3 seconds)']);
});

test('deploy: the reference names no way round the check', () => {
  const bullet = fs.readFileSync(path.join(PLUGIN, 'docs', 'reference.md'), 'utf8').split('\n').find((l) => l.startsWith('  - *Deploy.*'));
  assert.match(bullet, /It reads the command as written; it prevents a mistake, not intent\./);
  assert.doesNotMatch(bullet, /Not seen|\$C|ssh|make target/);
});

test('459t.76: the prompt hook gives the Chief of Staff its core rules, another role and a plain session nothing, and a broken gate says nothing', () => {
  const { CORE_RULES } = require('./role-context.js');
  const ev = { hook_event_name: 'UserPromptSubmit', prompt: 'where are we?' };
  const s = seat();
  const h = stubbed(s);
  for (const instance of ['builder-1', null]) h.run(instance, 'prompt', ev);
  assert.deepEqual(s.said, []);
  h.run('chief-of-staff', 'prompt', ev);
  assert.deepEqual(s.said, [CORE_RULES]);
  assert.ok(CORE_RULES.split(/\s+/).length < 80, `${CORE_RULES.split(/\s+/).length} words`);
  assert.match(CORE_RULES, /log and put the question that ends it\. Do not repeat yourself unasked; briefings and their reminders stay\.$/);
  const broken = seat();
  stubbed(broken, { gate: 'process.exit(2)' }).run('chief-of-staff', 'prompt', ev);
  assert.deepEqual(broken.said, []);
});
