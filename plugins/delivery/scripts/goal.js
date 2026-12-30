#!/usr/bin/env node
// scripts/goal.js — the goal sheet's constraint fields (lib/goal.js) at the command line (R-42).
//   goal.js show [--json] [--project <root>]
//   goal.js sheet [--json]                             the one-page goal from the records (R-01): outcome,
//                                                       customer surface, done, budget, current waves,
//                                                       blocking unknowns, what waits on the owner; --json
//                                                       gives each line's record ids
//   goal.js ask <field> <value>                        records goal.js's own question for the change (Yes/No)
//   goal.js set <field> <value> --record <dec-id>     on the owner's yes to that question, recorded with
//                                                       operator.js record --answers <q> --goal <field>=<value>;
//                                                       free text only with the typed judge's yes as well
//   goal.js pause --trigger andon:<ev-row-id>          a failed check row pauses work until a pass follows
//   goal.js ask pause off --project <root>             the owner's resume of a product this project serves (its
//   goal.js set pause off --record <dec-id> --project <root>   committed team.json names it in served_by): the question
//                                                       names that product, the Yes is recorded here, and only that
//                                                       product's pause is lifted. look_back skip in the same two:
//                                                       its next sprint starts without a look back
//   goal.js stop --owner-record <dec-id> [--record-project <root>] [--all-products] [--include-self]
//                                                       the owner's recorded words of the last hour, which the role
//                                                       reads as an order to stop or pause, in any wording: sets
//                                                       the pause with no click and stops the running role sessions
//                                                       and wakes (lib/owner-stop.js); --all-products when they mean
//                                                       every product; the calling session is kept without
//                                                       --include-self. Resuming still needs the Yes/No question.
// No role sets a budget, a pause, the scope or the approval policy on its own say-so. Writes need a
// role session (the role comes from its marker); without one they are refused.
// Exit codes: 0 ok; 1 refused; 2 usage.
const Goal = require('./lib/goal.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = 'usage: goal.js show [--json] | goal.js sheet [--json] | goal.js ask <field> <value> | goal.js set <field> <value> --record <dec-id> | goal.js ask pause off --project <served root> | goal.js set pause off --record <dec-id> --project <served root> (look_back skip in the same two) | goal.js pause --trigger andon:<failed evidence row id> | goal.js stop --owner-record <dec-id> [--record-project <root>] [--project <root>] [--all-products] [--include-self]';

function parse(argv) {
  const out = { _: [], json: false, 'all-products': false, 'include-self': false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--all-products' || a === '--include-self') out[a.slice(2)] = true;
    else if (['--record', '--trigger', '--project', '--owner-record', '--record-project'].includes(a)) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else out._.push(a);
  }
  return out;
}

// judged: the typed judge's goal_instruction answer for a set ({ p, model }), asked by the CLI when the
// judge is on (see judgeFor); undefined means the judge is off and the rule alone decides.
function main(argv, { cwd = process.cwd(), env = process.env, now, who: given, verifyRecord, bd, judged, recordQuestion, gh, ci, budget, pending, stopDeps } = {}) {
  const a = parse(argv);
  let who = given || whoAmI({ cwd, env, project: a.project });
  if (!who.root) return { code: 2, out: 'goal.js: no project found; pass --project <root>' };
  // a read-only view of a product the caller's project serves: --project is honoured (the marker names the caller's own)
  // a link to a project is that project
  const real = (p) => { const at = require('path').resolve(cwd, p); try { return require('fs').realpathSync(at); } catch (err) { return at; } };
  const asked = a.project ? real(a.project) : null;
  const viewing = asked && (a._[0] === 'show' || a._[0] === 'sheet') && asked !== real(who.root);
  if (viewing) {
    const sv = require('./lib/owner-stop.js').servedBy(asked, who.root, stopDeps || {});
    if (!sv.ok) return { code: 1, out: `goal.js: ${asked} is not a product ${who.root} serves: ${sv.why}.\nShowing nothing.` };
    let team = null;
    try { team = require('./lib/manifest.js').loadManifest(asked).team; } catch (err) { team = null; }
    who = { ...who, root: asked, team };
  }
  const [cmd, field, value] = a._;
  // the changes act on the caller's own goal sheet: another project named with --project was dropped, and the change
  // made here in its place. Only a read, a stop, and what lib/goal.js SERVED names (a resume, a skipped look back, the new
  // work switch) reach a product it serves
  const other = asked && real(who.root) !== asked;
  const resuming = Boolean(other && (cmd === 'ask' || cmd === 'set') && Goal.isServed(field, value));
  if (resuming) {
    if (who.roleId !== 'chief-of-staff') return { code: 1, out: 'goal.js: refused: the Chief of Staff asks the owner about it and records the answer.\nMessage the Chief of Staff.' };
    const sv = require('./lib/owner-stop.js').servedBy(asked, who.root, stopDeps || {});
    if (!sv.ok) return { code: 1, out: `goal.js: refused: ${asked} is not a product ${who.root} serves: ${sv.why}.\nNothing was asked or written.` };
  }
  const P = resuming ? ` --project ${require('./lib/plugin-root.js').shellPath(asked)}` : '';
  if (other && !resuming && ['ask', 'set', 'pause'].includes(cmd)) return { code: 1, out: `goal.js: refused: ${cmd} changes this project's own goal sheet (${who.root}), not ${asked}'s; nothing was changed.\nWhat reaches a product you serve: \`goal.js show --project <root>\`, \`goal.js sheet --project <root>\`, \`goal.js stop --owner-record <dec-id> --project <root>\` and, to resume it, \`goal.js ask pause off --project <root>\`, to skip its look back, \`goal.js ask look_back skip --project <root>\`, to stop or start its new work, \`goal.js ask new_work off|on --project <root>\` or the reading of its issues, \`goal.js ask read_issues off|on --project <root>\`` };
  if (cmd === 'show') {
    if (a.json) {
      const g = Goal.read(who.root);
      const values = Object.fromEntries([...Object.keys(Goal.FIELDS).filter((f) => !Goal.FIELDS[f].op), 'scope', 'areas'].map((f) => [f, Goal.value(who.root, f, { g, verifyRecord, warn: false })]));
      return { code: 0, out: JSON.stringify({ project: who.root, values, fields: g.fields, pause: Goal.activePause(who.root, { verifyRecord, beadOf: beadReader(who, bd) }) }, null, 2) };
    }
    return { code: 0, out: [`showing project ${who.root}`, ...Goal.showLines(who.root, { verifyRecord, beadOf: beadReader(who, bd) })].join('\n') };
  }
  if (cmd === 'sheet') {
    const DP = require('./lib/daily-plan.js');
    const store = bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 });
    let rows;
    try { rows = DP.sheet(DP.facts(who.root, { bd: store, team: who.team, now, gh, ci, budget, verifyRecord, pending }), { verifyRecord }); } catch (err) {
      if (!(err instanceof DP.ReadError)) throw err;
      return { code: 1, out: `goal.js: ${err.message}.\nCheck: \`${err.hint}\`` };
    }
    if (a.json) return { code: 0, out: JSON.stringify(rows, null, 2) };
    const lines = [];
    for (const r of rows) {
      if (!lines.length || lines[lines.length - 1].section !== r.section) lines.push({ section: r.section, items: [] });
      lines[lines.length - 1].items.push(r.text);
    }
    return { code: 0, out: lines.map((g) => (g.items.length === 1 ? `${g.section}: ${g.items[0]}` : `${g.section}:\n${g.items.map((t) => `- ${t}`).join('\n')}`)).join('\n') };
  }
  if (cmd === 'ask' && field && value !== undefined) {
    // the question is worded here, never by the session, so a yes means exactly this change
    if (!Goal.writersOf(field).includes(who.roleId) || who.roleId !== 'chief-of-staff') return { code: 1, out: 'goal.js: the Chief of Staff asks the owner about a goal change.\nMessage the Chief of Staff.' };
    if (!Goal.isField(field)) {
      // the number of builders is not a goal setting: the refusal names the one command that changes it
      const builders = ['builders_cap', 'budget.builders_cap'].includes(field)
        ? ` The number of builders is changed on the owner's recorded words with \`${require('./lib/launcher.js').scriptCommand('team-role.js', who.root)} set-cap builders ${/^[1-9]\d*$/.test(value) ? value : '<n>'} --record <dec-id>\`; ${require('./team-role.js').raiseNeeds(/^[1-9]\d*$/.test(value) ? value : '<n>')}.` : '';
      return { code: 1, out: `goal.js: refused: ${field} is not a goal setting, so nothing was asked. The settings are: ${Object.keys(Goal.FIELDS).join(', ')}.${builders}` };
    }
    const text = Goal.questionText(field, value, { product: resuming ? asked : null, name: Goal.projectName(who.root) });
    if (resuming && field === 'pause' && !Goal.mergePause(asked, { verifyRecord })) return { code: 1, out: `goal.js: ${asked} is not paused, so there is nothing to resume and nothing was asked.\nSee it: \`goal.js show${P}\`` };
    const sh = require('./lib/plugin-root.js').shellPath;
    if (!text) return { code: 1, out: `goal.js: refused: ${field} ${value} is not a goal change.\nSee the fields: \`goal.js show\`` };
    let q;
    try { q = (recordQuestion || operatorAsk(who))({ text, field, value }); } catch (err) { return { code: 1, out: `goal.js: the question was not recorded (${String(err.message).split('\n')[0]}).\nRetry: \`goal.js ask ${field} ${value}${P}\`` }; }
    const payload = JSON.stringify({ questions: [{ question: text, header: 'Goal change', multiSelect: false, options: [{ label: 'Yes', description: 'Make this change' }, { label: 'No', description: 'Leave it as it is' }] }] });
    return { code: 0, out: `Ask with AskUserQuestion, exactly this input (only the owner's click on Yes counts). Question ${q}:\n${payload}\nRecord the yes: \`operator.js record --cite <in-id> --quote '<their answer>' --statement '<the change>' --answers ${q} --goal ${sh(`${field}=${value}`)}\`, then \`goal.js set ${field} ${sh(value)} --record <dec-id>${P}\`` };
  }
  if (cmd === 'set' && field && value !== undefined) {
    const fix = `ask the owner: \`goal.js ask ${field} ${require('./lib/plugin-root.js').shellPath(value)}${P}\``;
    if (!Goal.writersOf(field).includes(who.roleId)) return { code: 1, out: `goal.js: ${field} changes only on the owner's word, recorded by the Chief of Staff.\nMessage the Chief of Staff.` };
    if (!a.record) return { code: 1, out: `goal.js: ${field} changes only on the owner's yes to goal.js's question.\nTo change it, ${fix}` };
    if (resuming) {
      const r = Goal.resumeServed({ field, value, root: asked, who, record: a.record, store: who.root, verifyRecord, now });
      if (!r.ok) return { code: 1, out: `goal.js: refused: ${r.error}.\nTo change it, ${fix}` };
      return { code: 0, out: `${asked}: ${field} = ${value} under ${a.record}; this project's own goal sheet is unchanged.${field === 'pause' ? `\nStart its role sessions: \`${require('./lib/launcher.js').scriptCommand('team-revive.js')} start${P}\`` : ''}` };
    }
    const r = Goal.set({ root: who.root, who, field, value, record: a.record, verifyRecord, judged, now });
    if (!r.ok) return { code: 1, out: `goal.js: refused: ${r.error}.\nTo change it, ${fix}` };
    return { code: 0, out: `${field} = ${Array.isArray(r.entry.value) ? r.entry.value.join(', ') : r.entry.value} under ${a.record}` };
  }
  if (cmd === 'stop' && a['owner-record']) {
    if (a.project && a['all-products']) return { code: 2, out: `goal.js: --project and --all-products together: name one product, or all of them.\n${USAGE}` };
    return require('./lib/owner-stop.js').ownerStop({ record: a['owner-record'], store: a['record-project'] ? require('path').resolve(cwd, a['record-project']) : who.root, project: a.project && who.root && require('path').resolve(cwd, a.project) !== require('path').resolve(who.root) ? require('path').resolve(cwd, a.project) : null, all: a['all-products'], includeSelf: a['include-self'] }, who, { env, now, verifyRecord, ...(stopDeps || {}) });
  }
  if (cmd === 'pause' && a.trigger) {
    if (!Goal.TRIGGER_WRITERS.includes(who.roleId)) return { code: 1, out: 'goal.js: a trigger pause is the Delivery Manager\'s.\nMessage the Delivery Manager.' };
    const m = /^andon:ev-(.+)-\d+$/.exec(a.trigger);
    let bead = null;
    if (m) { try { bead = (bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 })).show(m[1]); } catch (err) { bead = null; } }
    if (m && !bead) return { code: 1, out: `goal.js: refused: bead ${m[1]} cannot be read, so its evidence cannot be checked.\nCheck it: \`bd show ${m[1]}\`` };
    const r = Goal.pauseOnTrigger({ root: who.root, who, trigger: a.trigger, bead, now });
    if (!r.ok) return { code: 1, out: `goal.js: refused: ${r.error}.\nA pause needs a failed check row or the owner's word: \`goal.js pause --trigger andon:<ev-row-id>\`` };
    return { code: 0, out: `paused on ${a.trigger}; it lifts when the trigger closes` };
  }
  return { code: 2, out: USAGE };
}

// operator.js ask from this role session (its own checks, records and publish); returns the q- id
function operatorAsk(who) {
  return ({ text }) => {
    const { execFileSync } = require('child_process');
    const out = execFileSync(process.execPath, [require('path').join(__dirname, 'operator.js'), 'ask', '--text', text, '--asker', who.instance, '--options', 'Yes|No', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const j = JSON.parse(out.trim().split('\n').pop());
    if (!j.ok || !j.id) throw new Error(j.error || j.message || 'operator.js ask refused');
    return j.id;
  };
}

function beadReader(who, bd) {
  return (id) => (bd || require('./lib/bd.js').makeBd({ cwd: who.root, timeoutMs: 10000 })).show(id);
}

// The second key (two-key rule): with the typed judge on, ask goal_instruction about the record's quote.
// Off, refused or failed: undefined when the judge is off (the rule alone decides); a failed call counts
// as p 0, so a change never passes on a judge that did not answer.
async function judgeFor(argv, { cwd = process.cwd(), env = process.env } = {}) {
  const a = parse(argv);
  const [cmd, field, value] = a._;
  if (cmd !== 'set' || !a.record) return undefined;
  const who = whoAmI({ cwd, env, project: a.project });
  // a served product's resume takes only the Yes to its question, never typed words
  const real = (p) => { const at = require('path').resolve(cwd, p); try { return require('fs').realpathSync(at); } catch (err) { return at; } };
  if (a.project && who.root && real(a.project) !== real(who.root)) return undefined;
  const judge = require('./lib/judge.js');
  const cfg = judge.judgeConfig(who.team, env);
  if (!cfg.enabled) return undefined;
  const quote = Goal.recordQuote(who.root, a.record);
  const r = await judge.ask('goal_instruction', { quote: quote || '', field, value }, { config: cfg, env, projectRoot: who.root, gate: 'goal.js' });
  return { p: typeof r.p === 'number' ? r.p : 0, model: r.model || null };
}

module.exports = { main, judgeFor };

if (require.main === module) {
  (async () => {
    let r;
    try { r = main(process.argv.slice(2), { judged: await judgeFor(process.argv.slice(2)) }); } catch (err) { r = { code: 2, out: `goal.js: ${err.message}\n${USAGE}` }; }
    (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
    process.exitCode = r.code;
  })();
}
