// scripts/lib/deploy-command.js — the deploy commands a project names (team.json "deploy_command"), and whether a shell
// command line holds one. The value is a list of { words, services? }, or "merge" (merging is the deploy, and the merge
// gate holds it) or "none". The role gate asks before a deploy whether the owner's pause holds (hooks/scripts/role-gate.js).
// A match: a call whose program has the first word's name and whose other words follow in order, whatever stands between.
// npx <program> is read as the program, a shell running a script as the script, and so is the name after a
// shell -c whose text is not written out (sh -c "$s" scripts/update.sh); a dry run is no deploy. With services
// named, a call that names other ones only is no deploy. It reads the command as written: it prevents a mistake, not intent.
const path = require('path');

const name = (w) => path.basename(String(w || ''));
// a call's words from its program on
function program(words) {
  let w = words;
  if (name(w[0]) === 'npx' || /^(?:ba|z|da)?sh$/.test(name(w[0]))) {
    let i = 1;
    while (i < w.length && w[i].startsWith('-')) i += /^(?:-p|--package)$/.test(w[i]) ? 2 : 1;
    if (i < w.length) w = [name(w[0]) === 'npx' ? w[i].replace(/(?<=.)@[^/@]*$/, '') : w[i], ...w.slice(i + 1)];
  }
  return w;
}
function matches(words, entry) {
  const [first, ...rest] = program(String(entry.words).trim().split(/\s+/));
  const w = program(words);
  if (name(w[0]) !== name(first)) return false;
  let at = 1;
  for (const word of rest) { const k = w.indexOf(word, at); if (k < 0) return false; at = k + 1; }
  // a bare `up` names no service and starts them all, so it counts; a number is a flag's value
  const named = w.slice(at).filter((x) => !x.startsWith('-') && !/^\d+$/.test(x));
  return !entry.services || !named.length || named.some((x) => entry.services.includes(x));
}
// the entries of `list` that the command line runs; [] for "merge", "none" and nothing named
function deploysIn(command, list) {
  if (!Array.isArray(list)) return [];
  const { readCalls, lineOf } = require('../../hooks/scripts/gate-commands.js');
  const { dryRun } = require('./check-command.js');
  if (/^dry/i.test(dryRun({ command }) || '')) return []; // DRY_RUN=1 in front
  const read = readCalls(command);
  const calls = [...read.calls, ...read.handed].filter((words) => !dryRun({ command: lineOf(words) }));
  return list.filter((e) => calls.some((words) => matches(words, e)));
}
// why --like, the line the project types to deploy, does not show that the words are held, for set-deploy to say. It
// never gives the words back as a line to pass: that would pass and leave the real deploy unheld.
function unmatched(entry, like) {
  const { readCalls } = require('../../hooks/scripts/gate-commands.js');
  const [fetched] = readCalls(entry.words).handed;
  if (fetched) return `the words are the script's name: give '${fetched[0]}' as the words, and as --like the line the project really types`;
  const start = '--like is the line the project really types to deploy.';
  if (!like) return `${start} None was given, so give --like`;
  const never = `${start} "${entry.words}" does not match it, so it would never be checked:`;
  if (entry.services && deploysIn(like, [{ words: entry.words }]).length) return `${never} it starts only services other than ${entry.services.join(', ')}, so change --services`;
  const [first, ...rest] = program(entry.words.split(/\s+/));
  const held = (w) => new RegExp(`(^|[^\\w.-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w.-])`).test(like);
  if (![name(first), ...rest].every(held)) return `${never} that line does not hold the words, so change the words to ones it holds`;
  if (/\.sh$/.test(first)) return `${never} it names ${first}, in a form the gate cannot read. Where the script's text is fetched first, the gate reads s=$(<the fetch>) && sh -c "$s" ${first}; a text piped or redirected into a shell is not read`;
  return `${never} the gate cannot read that line as a run of them (a dry run, a command only printed, or a program or word held in a variable)`;
}
// whether team.json's value is one of the forms above
const valid = (v) => v === 'merge' || v === 'none' || (Array.isArray(v) && v.length > 0 && v.every((e) => e && typeof e.words === 'string' && e.words.trim() && !/[\r\n]/.test(e.words)
  && (e.services === undefined || (Array.isArray(e.services) && e.services.length > 0 && e.services.every((s) => typeof s === 'string' && s)))));
// how a role names it, for the texts that ask for it
const how = (root) => `${require('./reviews.js').cmd('team-role.js', "set-deploy '<words>' [--services a,b] --like '<a real deploy command>'", root)} (--services where other services are started with the same words; \`set-deploy merge\` when merging is the deploy, \`set-deploy none\` when there is none)`;

module.exports = { deploysIn, unmatched, valid, how };
