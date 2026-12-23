// scripts/testing/permission-rules.test.js — the harness's reading of deny rules, against the examples Claude Code's
// own page gives ("Configure permissions"), in both directions. Run with: scripts/testing/run-tests.js.
require('./role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { matches, subcommands } = require('./permission-rules.js');
const hit = (rule, command, tool = 'Bash') => matches(rule, tool, { command });

test('a Bash rule: the prefix with a word boundary, stars in the middle, and Monitor by the same rule', () => {
  for (const rule of ['Bash(ls:*)', 'Bash(ls *)']) {
    for (const c of ['ls', 'ls -la']) assert.ok(hit(rule, c), c);
    for (const c of ['lsof', 'echo ls', 'als']) assert.ok(!hit(rule, c), c);
  }
  assert.ok(hit('Bash(git log * main)', 'git log --oneline main'));
  assert.ok(!hit('Bash(git log * main)', 'git log main'));
  assert.ok(hit('Bash(gh api *pulls/*/merge*)', 'gh api -X PUT repos/o/r/pulls/4/merge -f sha=1'));
  assert.ok(!hit('Bash(gh api *pulls/*/merge*)', 'gh api repos/o/r/pulls/4'));
  assert.ok(hit('Bash(npm run build)', 'npm run build') && !hit('Bash(npm run build)', 'npm run build --watch'));
  assert.ok(hit('Bash(rm:*)', 'rm x', 'Monitor') && !hit('Bash(rm:*)', 'rm x', 'PowerShell'));
});

test('any command of a compound line counts, past assignments and wrappers; text and other spellings do not', () => {
  const rule = 'Bash(rm:*)';
  for (const c of ['cd /tmp && rm -rf x', 'true; rm x', 'ls | rm x', 'ls\nrm x', '(rm x)', 'echo $(rm x)', 'for f in a; do rm $f; done', 'FOO=bar rm x', 'A="b c" timeout 30 rm x', 'nohup rm x &', 'ls 2>&1 && rm x', 'ls | xargs rm',
    'rm $(ls)', 'echo $(date) && rm x', 'echo $(echo $(rm x)) y', 'echo "$(date)"; rm x', 'rm "$(ls "a b")"', '[[ -n x ]] && rm x', "echo $'a\\'b'; rm x", 'a=(1 2); rm x', 'f() { ls; }; rm x', 'echo ${a:-b}; rm x']) assert.ok(hit(rule, c), c);
  for (const c of ['/bin/rm x', "bash -c 'rm x'", 'echo "a; rm x"', "echo '\nrm x'", 'ls # ; rm x', 'command -v rm', 'cat <<EOF\nrm x\nEOF', 'echo $((rm + 1))', 'a=(rm b)', 'git rm x', 'ls "', 'xargs -n1 rm',
    'echo $(date) rm x', 'echo $(date; ls) rm x', 'echo $(echo $(date) rm x)', 'A=$(date) rm x', '[[ -n x || rm ]]', 'if [[ -n x || rm ]]; then ls; fi', 'case $x in ls | rm ) ls;; esac', 'case $x in\nrm ) ls;; esac', "echo $'a\\'; rm x; '", 'a=(\nls\nrm\n)', 'a=(ls rm x)', 'ls !(a|rm |b)', 'echo ${a:-b | rm x}', 'echo "$(echo "a; rm x")"']) assert.ok(!hit(rule, c), c);
  assert.ok(!hit('Bash(at:*)', 'echo $(date) at noon') && !hit('Bash(at:*)', 'case x in at | z) ls;; esac') && hit('Bash(at:*)', 'echo $(echo x | at now)'));
  assert.deepEqual(subcommands('a && b | (c; d) &'), ['a', 'b', 'c', 'd']);
});

test('a tool rule names the tool or a whole MCP server, an Edit rule every file tool; an unknown form is an error', () => {
  assert.ok(matches('AskUserQuestion', 'AskUserQuestion') && !matches('AskUserQuestion', 'SendMessage'));
  assert.ok(matches('mcp__computer-use', 'mcp__computer-use__app_click') && !matches('mcp__computer-use', 'mcp__computer-use2__x'));
  const marker = 'Edit(//**/.delivery-role.json)';
  for (const t of ['Edit', 'Write', 'NotebookEdit']) assert.ok(matches(marker, t, { file_path: '/a/b/.delivery-role.json' }), t);
  assert.ok(!matches(marker, 'Read', { file_path: '/a/.delivery-role.json' }) && !matches(marker, 'Write', { file_path: '/a/x.json' }));
  assert.throws(() => matches('Edit(/src/**)', 'Edit', { file_path: '/src/a' }), /does not read the rule/);
  assert.throws(() => matches('mcp__*', 'mcp__a__b'), /does not read the rule/);
});
