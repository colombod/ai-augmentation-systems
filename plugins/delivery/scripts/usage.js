#!/usr/bin/env node
// scripts/usage.js — the usage readings the budget uses (lib/usage.js).
//   usage.js show [--project <root>]   weighted tokens and US dollars this period, on two lines and
//                                      their sum: the team's roles, and other sessions on the project;
//                                      the status line's weekly reading when a fresh one exists;
//                                      names whatever was counted at an assumed price, says how
//                                      many web searches are left out, and once, after an upgrade
//                                      that changed the measure, that older totals cannot be compared
//   usage.js statusline                a statusLine command: reads Claude Code's status JSON on stdin,
//                                      keeps rate_limits.seven_day as .delivery/usage/statusline.json
//                                      and prints one short line. Opt-in: point a role session's
//                                      statusLine at it; without it the budget uses transcripts alone.
const fs = require('fs');
const U = require('./lib/usage.js');
const { findProjectRoot } = require('./lib/manifest.js');
const { BUDGET_SCOPE } = require('./lib/budget.js');

function statusline(input, { now } = {}) {
  const dir = (input && input.workspace && input.workspace.current_dir) || (input && input.cwd) || process.cwd();
  let root = null;
  try { root = findProjectRoot(dir); } catch (err) { root = null; }
  const snap = U.snapshotOf(input, now);
  if (snap && root) { try { U.writeSnapshot(root, snap); } catch (err) { /* the line still prints */ } }
  return snap ? `week ${Math.round(snap.seven_day.used_percentage)}% used` : 'week usage not reported';
}

function show(root, { now } = {}) {
  const snap = U.readSnapshot(root, now);
  const since = snap ? snap.periodStart : new Date(Date.parse(now || new Date().toISOString()) - U.WEEK_MS).toISOString();
  const files = U.projectFiles(root);
  const seen = new Set();
  const roles = U.tokensSince(root, since, { files: files.roles, seen });
  const other = U.tokensSince(root, since, { files: files.other, seen });
  const n = (x) => Math.round(x).toLocaleString('en-US');
  // one weighted token is one Sonnet 5.6 input token, USD 2 per million
  const usd = (tokens) => { const x = (tokens * 2) / 1e6; return `USD ${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: x < 100 ? 4 : 2 })}`; };
  const told = (t) => `${n(t.tokens)} weighted tokens in ${t.messages} replies across ${t.files} files${t.unreadable ? ` (${t.unreadable} unreadable lines skipped)` : ''}`;
  const assumed = [...new Set([...roles.assumed, ...other.assumed])].sort();
  const searches = roles.searches + other.searches;
  return [
    `Role transcripts since ${since.slice(0, 16)}: ${told(roles)}, ${usd(roles.tokens)}${files.roles.length ? '' : '; no role transcripts are known yet (the roster records them)'}.`,
    `Other sessions on this project: ${told(other)}, ${usd(other.tokens)}.`,
    `Total: ${n(roles.tokens + other.tokens)} weighted tokens, ${usd(roles.tokens + other.tokens)} at published prices. This is not a bill.`,
    'Other sessions are those that started in the project folder or below it, or in a worktree git lists for the project today. A removed worktree outside the project folder cannot be found, a product checkout elsewhere is not counted, and neither are removed transcripts.',
    ...(files.unplaced ? [`${files.unplaced} transcript${files.unplaced === 1 ? ' records' : 's record'} no folder and ${files.unplaced === 1 ? 'is' : 'are'} not counted.`] : []),
    BUDGET_SCOPE,
    ...(assumed.length ? [`Prices assumed (the nearest known one) for: ${assumed.join(', ')}.`] : []),
    ...(searches ? [`${searches} web search${searches === 1 ? '' : 'es'}, not in the total: it counts tokens only.`] : []),
    ...(U.takeMeasureNotice(root) ? ['The measure changed with this version: each kind of token is now counted at its published price, so totals from before cannot be compared. A weekly budget set against the old figures now allows a different amount of work.'] : []),
    snap ? `Status line: ${snap.usedPct}% of the weekly allowance used, resets ${snap.resetsAt.slice(0, 16)} (read ${snap.at.slice(0, 16)}).` : 'Status line: no fresh weekly reading (usage.js statusline is not wired, or the account reports none).',
  ].join('\n');
}

module.exports = { statusline, show };

if (require.main === module) {
  const [cmd] = process.argv.slice(2);
  if (cmd === 'statusline') {
    let input = null;
    try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (err) { input = null; }
    process.stdout.write(`${statusline(input)}\n`);
  } else if (cmd === 'show') {
    const i = process.argv.indexOf('--project');
    const root = i >= 0 ? require('path').resolve(process.argv[i + 1] || '.') : findProjectRoot(process.cwd());
    if (!root) { process.stderr.write('usage.js: no project found; pass --project <root>\n'); process.exitCode = 2; } else process.stdout.write(`${show(root)}\n`);
  } else { process.stderr.write('usage: usage.js show [--project <root>] | usage.js statusline\n'); process.exitCode = 2; }
}
