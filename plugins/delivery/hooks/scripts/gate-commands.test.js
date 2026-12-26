// hooks/scripts/gate-commands.test.js — which commands the role gate's reader finds in a shell line: the ones a shell
// would run, and not the text around them.
require('../../scripts/testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { readCalls } = require('./gate-commands.js');

const M = 'gh pr merge 4 --squash';
const merges = (c) => readCalls(c).calls.filter((w) => w.slice(0, 3).join(' ') === 'gh pr merge').length;
const reads = (c, n) => { const r = readCalls(c); assert.equal(merges(c), n, c); assert.equal(r.unread, false, `unread: ${c}`); };

test('lone is the call that is the whole line, written as it runs', () => {
  const lone = (c) => readCalls(c).lone;
  const words = ['gh', 'pr', 'merge', '4', '--squash'];
  // a line continuation and a quoted program name change nothing the shell runs
  for (const c of [M, `${M}\n`, 'gh pr merge 4 \\\n  --squash', '"gh" pr merge 4 --squash', "g'h' pr merge 4 --squash"]) assert.deepEqual(lone(c), words, c);
  for (const c of [`${M} <<< yes`, `command ${M}`, `${M}\necho done`, `echo start\n${M}`]) assert.equal(lone(c), null, c);
});

test('a ${...} is one unit: a # or a quote in it hides nothing after it', () => {
  for (const c of [`echo \${v/ #/}; ${M}`, `echo "\${v:-it's}"; ${M}`, `echo "\${v%'}'}"; ${M}`, `echo \${v:-"a } b"} \${#v} \${a[@]#x} \${!p}; ${M}`, `x=\${v:-$(${M})}`]) reads(c, 1);
  assert.equal(readCalls('echo ${v').unread, true);
});

test('a case after {, !, if or while is a case, inside a quoted $(...) too, and its ) closes nothing', () => {
  for (const c of [`echo "$({ case a in a) ${M}\n;; b) echo;; esac\n}\n)" 'it'`, `x=$(if case a in a) true;; esac; then ${M}; fi)`, `x=$(! case a in a) ${M};; esac)`, `x=$(while case a in a) false;; esac; do :; done; ${M})`]) reads(c, 1);
  reads(`x=$(echo in case of); ${M}`, 1);
});

test('a trap\'s command and a script a shell reads after -s or an option\'s value are read', () => {
  for (const c of [`trap '${M}' EXIT`, `trap -- '${M}' INT TERM`, `bash -s x <<'E'\n${M}\nE`, `bash -o pipefail <<'E'\n${M}\nE`, `bash -ce '${M}'`]) reads(c, 1);
  for (const c of ['trap - EXIT', `bash x.sh <<'E'\n${M}\nE`]) reads(c, 0);
});

test('a shell reads its own pipeline, not a text printed elsewhere in the line', () => {
  for (const c of [`echo "${M}"; echo 'npm test' | bash`, `echo "${M}"; bash --version`, `cat <<'A' > n; echo ls | bash\n${M}\nA`, `echo "${M}" | bash <<'E'\nls\nE`]) reads(c, 0);
  for (const c of [`echo '${M}' | bash`, `echo '${M}' | tee f | sudo bash`, `echo '${M}' |\n bash`, `echo '${M}' |& bash`, `(echo '${M}') | bash`, `{ echo '${M}'; echo x; } | bash`, `for x in 1; do echo '${M}'; done | sh`, `echo '${M}' | (cd /; bash)`, `cat <<'A' | bash\n${M}\nA`]) reads(c, 1);
});

test('a bracket at the end of a quoted text, an old $[...] and a shift in an index break nothing', () => {
  for (const c of [`bash -c 'echo "next: ${M} (after review)" $(date)'`, `echo $[1<<2]; echo "${M}"`, `a[1<<2]=3; echo "${M}"`, 'c=(gh pr merge 4 it)']) reads(c, 0);
  for (const c of [`echo $[1<<2]\n${M}`, `(${M})`, `f() { ${M}; }; f`, `git commit -m "f(x)"; ${M}`]) reads(c, 1);
});

test('a comment ends at its line, a backslash at its end included', () => {
  reads(`# a \\\n# don't\n${M}`, 1);
  reads(`echo a\\\n#b; ${M}`, 1);
  reads(`echo a \\\n# b; ${M}`, 0);
});
