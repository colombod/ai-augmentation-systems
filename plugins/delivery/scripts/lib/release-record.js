// scripts/lib/release-record.js — what the team that builds the plugin is told when the host's upgrade (watchdog.js
// autoUpgrade, the one route that installs a release) brings its release in:
//   - each change in it that no gated merge is on record for, once, at the look that finds the release. It is
//     installed all the same: a rule that held it would hold every later release for good, since nothing lets such a
//     change in afterwards;
//   - that it is installed, once, at the first pass that finds it so, whoever installed it, for the merged items in it
//     whose deploy is not recorded yet: the record of the deploy starts
//     the reality check and what the owner hears.
// Only for the team on this host whose product (team.json product_github) is the repository the marketplace installs
// from; a host with no such team says nothing.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { sameRepo, repoOf } = require('./gh-pr.js');
const M = require('./manifest.js');

const PR_OF = /\(#(\d+)\)\s*$/;
const git = (clone, args) => execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60e3 }).trim();
const ghExec = (args, cwd) => execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30e3 });

// The marketplace the host installs from, as its last refresh left it: { clone, repo, src }, or null when it names none.
function marketplace(config) {
  const TV = require('./team-versions.js');
  try {
    const m = JSON.parse(fs.readFileSync(path.join(config, 'plugins', 'known_marketplaces.json'), 'utf8'))[TV.MARKETPLACE];
    const repo = m.source.repo || repoOf(m.source.url);
    if (!repo || !m.installLocation) return null;
    let src = `plugins/${TV.PLUGIN}`;
    try { const p = JSON.parse(fs.readFileSync(path.join(m.installLocation, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins.find((x) => x.name === TV.PLUGIN); if (typeof p.source === 'string') src = p.source.replace(/^\.\//, '').replace(/\/$/, ''); } catch (err) { /* the conventional layout */ }
    return { clone: m.installLocation, repo, src };
  } catch (err) { return null; }
}

// { root, manager } of the team among `roots` that builds what `repo` holds, or null
function builderOf(roots, repo) {
  for (const root of roots) {
    try {
      const { team } = M.loadManifest(root);
      if (!sameRepo(String(team.product_github || '').trim(), repo)) continue;
      const dm = M.expandInstances(team).find((i) => i.role.id === 'delivery-lead' && !i.role.retired);
      return { root, manager: dm ? dm.instance : require('./watchdog.js').chiefOf(team) };
    } catch (err) { /* that project's own fault is said by the upgrade */ }
  }
  return null;
}

// Claude Code keeps the clone shallow (depth 1), so it is deepened, in bounded steps, until it holds `base`
function holds(clone, base) {
  const has = () => { try { git(clone, ['cat-file', '-e', `${base}^{commit}`]); return true; } catch (err) { return false; } };
  if (has()) return true;
  if (git(clone, ['rev-parse', '--is-shallow-repository']) !== 'true') return false;
  for (const n of [50, 200, 1000]) { git(clone, ['fetch', '--quiet', `--deepen=${n}`, 'origin']); if (has()) return true; }
  return false;
}

// The pull request GitHub says commit `sha` is the merge of, or null: one that only contains the commit is not its merge
function prOfCommit(exec, repo, cwd, sha) {
  try { const p = JSON.parse(exec(['api', `repos/${repo}/commits/${sha}/pulls`], cwd)).find((x) => x.merged_at && x.merge_commit_sha === sha); return p ? p.number : null; } catch (err) { return null; }
}

// Why the team's review record does not show `sha` as the gated merge of pull request `pr`, or null when it does. The
// gate merges only what passed its review; the "(#N)" of a subject only says which record to read, since anyone types it.
function unproven(root, pr, repo, sha, mergeCommitOf) {
  const r = require('./reviews.js').read(root, pr);
  if (r.problem) return r.problem;
  const m = r.rows.filter((x) => x.type === 'merged' && x.by === 'delivery-lead' && sameRepo(x.repo, repo)).pop();
  if (!m) return 'the review record holds no merge of it by the Delivery Manager';
  if (m.gated !== true) return 'it was merged without passing the review gate';
  const mc = m.merge_commit || mergeCommitOf(pr); // a row from before it was recorded, or written while gh did not say it
  if (!mc) return `its merge commit is not on record and GitHub did not give it, so commit ${sha.slice(0, 12)} is not matched to it`;
  return mc !== sha ? `commit ${sha.slice(0, 12)} names it and is not its merge` : null;
}
// GitHub's merge commit of a pull request, or null
function mergeCommit(exec, repo, cwd, pr) {
  try { const x = String(exec(['api', `repos/${repo}/pulls/${pr}`, '--jq', '.merge_commit_sha'], cwd)).trim(); return /^[0-9a-f]{40}$/.test(x) ? x : null; } catch (err) { return null; }
}

// At a look that read a release: tell the Delivery Manager of each change in it with no gated merge on record. `checked`
// is { version, sha } of the last release looked at, kept with the host's upgrade state, so each change is told once; with
// none, the newest version installed on the host is the start. -> { checked, lines }, checked at the start still when the
// read failed, so the next look compares the same changes although the release is installed by then.
function tellUnreviewed({ config, roots, released, checked, now, exec = ghExec }) {
  const m = marketplace(config);
  const team = m && builderOf(roots, m.repo);
  if (!team) return { checked, lines: [] };
  const TV = require('./team-versions.js');
  const base = checked || (TV.installs(config).entries || []).filter((e) => e.version).sort((a, b) => TV.compareVersions(b.version, a.version))[0];
  if (!base) return { checked, lines: [] };
  const start = { version: base.version, sha: base.sha };
  // main may move on under the same version: those changes are compared with the release that carries them
  if (base.version === released) return { checked: base.sha ? start : checked, lines: [] };
  try {
    const sha = git(m.clone, ['rev-parse', 'HEAD']);
    const at = { version: released, sha };
    let said;
    if (!base.sha || !holds(m.clone, base.sha)) said = [`Which changes it holds since ${base.version} could not be read, so none was compared with the review record.`];
    else {
      const seen = new Map();
      for (const l of git(m.clone, ['log', '--reverse', '--format=%H%x00%s', `${base.sha}..${sha}`, '--', m.src]).split('\n').filter(Boolean)) {
        const [commit, subject] = l.split('\0');
        const named = Number((PR_OF.exec(subject) || [])[1]);
        const pr = named || prOfCommit(exec, m.repo, team.root, commit);
        // one found by its commit was matched to it by GitHub; a merge commit on record still has to agree
        const why = pr ? unproven(team.root, pr, m.repo, commit, (n) => (named ? mergeCommit(exec, m.repo, team.root, n) : commit)) : 'it names no pull request, and GitHub gave none for it';
        const what = pr ? `Pull request ${pr}` : `Commit ${commit.slice(0, 12)}`;
        if (why && !seen.has(what)) seen.set(what, `${what}: ${why}.`);
      }
      said = [...seen.values()];
    }
    if (said.length) {
      // kept for its next wake: nothing is held, so nothing has to be done at once
      require('./inbox.js').queue(team.root, { to: team.manager, from: 'watchdog', quiet: true, at: now, summary: `release ${released}: changes with no gated merge on record`,
        message: `Release ${released} of the plugin holds changes the team's review record does not show as reviewed and merged through the gate. It is installed all the same.\n${said.map((l) => `- ${l}`).join('\n')}` });
    }
    return { checked: at, lines: said.map((l) => `Release ${released}: ${l}`) };
  } catch (err) { return { checked: start, lines: [`Release ${released} was not compared with the review record (${String(err.message).split('\n')[0].slice(0, 160)}); the next look tries again.`] }; }
}

// The item as the record has it, or a throw: a handoff's own row does not say it is deployed, since one a wake carried
// stays open. An item that cannot be read is named
function readBead(root, id) {
  const BD = require('./bd.js');
  const r = BD.makeBd({ cwd: root, env: BD.bdEnv(root, process.env), timeoutMs: 15000 }).lookup(id);
  if (r.error) throw new Error(r.error);
  return r.bead || null;
}

// Whether merged pull request `pr` is in the release installed as commit `sha`: false when its merge commit on record is
// a later one, null when that cannot be told
function inRelease(root, clone, repo, pr, sha) {
  try {
    const m = require('./reviews.js').read(root, pr).rows.filter((x) => x.type === 'merged' && sameRepo(x.repo, repo) && x.merge_commit).pop();
    if (!m || !holds(clone, m.merge_commit) || !holds(clone, sha)) return null;
    git(clone, ['merge-base', '--is-ancestor', m.merge_commit, sha]);
    return true;
  } catch (err) { return err.status === 1 ? false : null; }
}

// At a pass that finds the building team's own folders on `released` (`on`: the roots whose folders all are), however it
// got there: the merged items in it whose deploy is not on record are named to the Delivery Manager, whose record of the
// deploy starts the steps after it. `told` is the release last told, kept with the host's upgrade state; it moves only
// once the message is queued. -> { told, lines }
function tellInstalled({ config, roots, released, told, on, now, beadOf = readBead }) {
  if (told === released) return { told, lines: [] };
  const m = marketplace(config);
  const team = m && builderOf(roots, m.repo);
  if (!team || !on.includes(team.root)) return { told, lines: [] };
  try {
    const TV = require('./team-versions.js');
    const own = (TV.installs(config).entries || []).find((e) => e.version === released && e.sha);
    const sha = own ? own.sha : git(m.clone, ['rev-parse', 'HEAD']);
    const HO = require('./handoff.js');
    const done = (r) => { try { return HO.done(r, beadOf(team.root, r.bead)); } catch (err) { return false; } };
    const waits = [...new Set(HO.rows(team.root).filter((r) => r.step === 'deploy' && !r.done_at && Date.parse(r.at) <= Date.parse(now) && !done(r) && !(r.pr && inRelease(team.root, m.clone, m.repo, r.pr, sha) === false)).map((r) => r.bead))];
    if (!waits.length) return { told, lines: [] };
    require('./inbox.js').queue(team.root, { to: team.manager, from: 'watchdog', at: now, summary: `release ${released} is installed`,
      message: `Release ${released} of the plugin (commit ${sha}) is installed in this team's role folders. Merged, and no deploy of it was read on record: ${waits.join(', ')}. For each one that this release holds: evidence.js state <item> deployed --sha ${sha} --version ${released}.` });
    return { told: released, lines: [`Release ${released} is installed: ${team.manager} is told to record the deploy of ${waits.join(', ')}.`] };
  } catch (err) { return { told, lines: [`Release ${released} is installed, and its Delivery Manager could not be told (${String(err.message).split('\n')[0].slice(0, 160)}); the next look tries again.`] }; }
}

module.exports = { tellUnreviewed, tellInstalled };
