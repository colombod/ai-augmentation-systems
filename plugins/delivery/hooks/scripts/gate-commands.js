// hooks/scripts/gate-commands.js — the plain commands inside a shell command line, for the role gate
// (role-gate.js). Built on the lane's own word reading (lane.js), so a gate and the lane read a line the same way.
//
// Read: every command of a chain, a pipeline, a loop or a subshell; behind VAR=x, env, timeout, nohup, xargs and the
// other wrappers lane.js lists; inside bash -c '...', eval, $(...) and backticks; in a here-document or an echo that
// a shell reads as its script; across a line continuation. The text of any other here-document is data.
// Not read (this is not a shell): a command word or subcommand held in a variable ($GH pr merge), an alias or a
// function, a script file, code given to another interpreter (python -c, node -e), find -exec, ssh, a here-string.
const path = require('path');
const L = require('./lane.js');

const MAX_DEPTH = 4;
const base = (w) => path.basename(String(w || ''));

// -> [[word, ...], ...], quotes and redirections taken out
function simpleCalls(command, depth = 0) {
  const text = String(command == null ? '' : command).replace(/\\\r?\n/g, ' ');
  if (depth > MAX_DEPTH) return [];
  const bare = L.withoutHeredocBodies(text);
  const out = [];
  const printed = [];
  let shellReads = false;
  for (const seg of L.splitCommand(bare)) {
    const words = L.commandWords(L.stripGrammar(L.argWords(seg)));
    if (!words.length) continue;
    const name = base(words[0]);
    if (L.SHELLS.has(name)) {
      const c = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c$/.test(w));
      const script = c > 0 ? words.slice(c + 1).find((w) => w !== '--') : undefined;
      if (script !== undefined) out.push(...simpleCalls(script, depth + 1));
      else if (words.slice(1).some((w) => !w.startsWith('-'))) out.push(words); // a script file: the call, not its text
      else shellReads = true;
      continue;
    }
    if (name === 'eval') { out.push(...simpleCalls(words.slice(1).join(' '), depth + 1)); continue; }
    if (name === 'echo' || name === 'printf') printed.push(words.slice(1).join(' '));
    out.push(words);
  }
  for (const sub of L.substitutions(bare)) out.push(...simpleCalls(sub, depth + 1));
  if (shellReads) {
    for (const p of printed) out.push(...simpleCalls(p, depth + 1));
    if (bare !== text) out.push(...simpleCalls(text.split('\n').slice(1).join('\n'), depth + 1));
  }
  return out;
}

const quoted = (w) => (/^[A-Za-z0-9_./:@%+,=-]+$/.test(w) ? w : `'${String(w).replace(/'/g, "'\\''")}'`);
// one call as a command line again, for the parsers that take one
const lineOf = (words) => words.map(quoted).join(' ');

module.exports = { simpleCalls, lineOf, base };
