#!/usr/bin/env node
// scripts/testing/fake-gh.js — a fake `gh` for tests: `pr view <n|url> --json ...`, `run list --branch <b>` and `pr merge <n|url>
// --match-head-commit <sha>`, over the JSON file named in GH_FAKE_STORE ({ repo: "owner/name", prs:
// { "<n>": view } }). Like gh outside a checkout of the product, it needs -R (or a URL target) naming
// that repository and fails on any other. Without the store it fails the way a signed-out gh does.
// A filter (--jq) is applied as gh applies it, and only those the plugin asks with are known: any other, and any
// --template, is refused, so a filter mistyped in the plugin fails its tests as it fails on GitHub.
// With rest_only in the store, GraphQL commands fail with the cloud's 403 and `api` serves the
// REST endpoints from the same store. Never used in production.
const fs = require('fs');

const store = process.env.GH_FAKE_STORE;
const fail = (msg) => { process.stderr.write(`${msg}\n`); process.exit(1); };
if (!store || !fs.existsSync(store)) fail('gh: not logged in to any hosts (fake)');
const s = JSON.parse(fs.readFileSync(store, 'utf8'));
// GH_FAKE_LOG: each call appends its arguments, so a test can count the calls that reached gh
if (process.env.GH_FAKE_LOG) fs.appendFileSync(process.env.GH_FAKE_LOG, `${JSON.stringify(process.argv.slice(2))}\n`);
// GH_FAKE_DELAY_MS: a slow GitHub, so concurrent callers overlap
if (process.env.GH_FAKE_DELAY_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.GH_FAKE_DELAY_MS));
const argv = process.argv.slice(2);
let repo = null;
const args = [];
const FILTERS = new Map([
  ['.[] | "\\(.number) \\(.head.sha)"', (j) => j.map((p) => `${p.number} ${p.head.sha}\n`).join('')],
  ['.merge_commit_sha', (j) => `${j.merge_commit_sha === null ? '' : j.merge_commit_sha}\n`],
]);
let filter = null;
for (let i = 0; i < argv.length; i++) {
  const o = /^(--jq|-q|--template|-t)(?:=([\s\S]*))?$/.exec(argv[i]);
  if (o && !(o[1] === '-t' && argv.includes('merge'))) { // -t of a merge is its subject
    const text = o[2] !== undefined ? o[2] : argv[++i];
    if (['--template', '-t'].includes(o[1]) || !FILTERS.has(text)) fail(`fake gh: unknown filter ${o[1]} ${text}`);
    filter = FILTERS.get(text);
    continue;
  }
  if (argv[i] === '-R' || argv[i] === '--repo') repo = argv[++i];
  else if (argv[i].startsWith('--repo=')) repo = argv[i].slice(7);
  else args.push(argv[i]);
}
// written synchronously: process.exit would cut an asynchronous write to a pipe short
const print = (j) => fs.writeSync(1, filter ? filter(j) : `${JSON.stringify(j)}\n`);
const [group, cmd, target] = args;
// rest_only in the store: GraphQL is refused the way Claude Code's cloud sessions refuse it, and the
// REST endpoints the plugin reads (and the merge endpoint) answer from the same store
if (s.rest_only && group !== 'api' && !(group === 'run' && cmd === 'list')) fail('HTTP 403: GitHub GraphQL is not available from Claude Code sessions; use the REST API (gh api repos/{owner}/{repo}/...). (https://api.github.com/graphql)');
if (group === 'api') {
  let method = null;
  let endpoint = null;
  const fields = {};
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '-X' || a === '--method') method = String(args[++i]).toUpperCase();
    else if (['-f', '-F', '--field', '--raw-field'].includes(a)) { const kv = args[++i]; const k = kv.indexOf('='); fields[kv.slice(0, k)] = kv.slice(k + 1); }
    else if (a === '-H' || a === '--header') i++;
    else if (!a.startsWith('-')) endpoint = a;
  }
  // the open pull requests, all on one page
  const op = /^repos\/([^/]+\/[^/]+)\/pulls\?state=open&/.exec(endpoint || '');
  if (op) {
    if (op[1].toLowerCase() !== String(s.repo).toLowerCase()) fail('gh: Not Found (HTTP 404)');
    print(Object.entries(s.prs || {}).filter(([, p]) => (p.state || 'OPEN') === 'OPEN').map(([n, p]) => ({ number: Number(n), head: { sha: p.headRefOid || null } })));
    process.exit(0);
  }
  method = method || (Object.keys(fields).length ? 'POST' : 'GET');
  // contents/<path>?ref=<ref>: the store's contents { "<ref>": { "<path>": "<text>" } }; contents_down fails every read
  const c = /^\/?repos\/([^/]+\/[^/]+)\/contents\/([^?]+)\?ref=(.+)$/.exec(endpoint || '');
  if (c) {
    if (c[1].toLowerCase() !== String(s.repo).toLowerCase()) fail('gh: Not Found (HTTP 404)');
    if (s.contents_down) fail('gh: Server Error (HTTP 502)');
    const file = c[2].split('/').map(decodeURIComponent).join('/');
    const text = ((s.contents || {})[decodeURIComponent(c[3])] || {})[file];
    if (typeof text !== 'string') fail('gh: Not Found (HTTP 404)');
    print({ type: 'file', path: file, encoding: 'base64', content: Buffer.from(text, 'utf8').toString('base64') });
    process.exit(0);
  }
  // a pull request's comments (the issues endpoint), as GitHub serves them: [{ body }]
  const ic = /^\/?repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments(?:\?(.*))?$/.exec(endpoint || '');
  // GitHub pages a list (per_page, default 30) and returns only the page asked for
  const pageOf = (list, query) => { const q = new URLSearchParams(query || ''); const per = Number(q.get('per_page') || 30); const page = Number(q.get('page') || 1); return list.slice((page - 1) * per, page * per); };
  if (ic) {
    if (ic[1].toLowerCase() !== String(s.repo).toLowerCase()) fail('gh: Not Found (HTTP 404)');
    const p = s.prs && s.prs[ic[2]];
    if (!p) fail('gh: Not Found (HTTP 404)');
    print(pageOf(p.comments || [], ic[3]).map((c) => ({ body: c.body, user: { login: (c.author && c.author.login) || null }, author_association: c.authorAssociation || null, created_at: c.createdAt || null })));
    process.exit(0);
  }
  const m = /^\/?repos\/([^/]+\/[^/]+)\/(pulls\/(\d+)(\/files|\/merge|\/commits)?|commits\/([0-9a-f]+)\/(check-runs|status))(?:\?(.*))?$/.exec(endpoint || '');
  if (!m) fail(`fake gh: unsupported api ${endpoint}`);
  if (m[1].toLowerCase() !== String(s.repo).toLowerCase()) fail('gh: Not Found (HTTP 404)');
  const out = (j) => { print(j); process.exit(0); };
  if (m[5]) {
    const pr = Object.values(s.prs || {}).find((p) => p.headRefOid === m[5]) || { statusCheckRollup: [] };
    const roll = pr.statusCheckRollup || [];
    // GitHub pages both lists (per_page, default 30) and reports the full count; the combined status
    // state covers every status, listed or not
    const q = new URLSearchParams(m[7] || '');
    const per = Number(q.get('per_page') || 30);
    const page = Number(q.get('page') || 1);
    const slice = (list) => list.slice((page - 1) * per, page * per);
    const runs = roll.filter((c) => c.__typename !== 'StatusContext').map((c) => ({ name: c.name, status: String(c.status || '').toLowerCase(), conclusion: c.conclusion ? String(c.conclusion).toLowerCase() : null }));
    if (m[6] === 'check-runs') out({ total_count: runs.length, check_runs: slice(runs) });
    const sts = roll.filter((c) => c.__typename === 'StatusContext').map((c) => ({ context: c.context, state: String(c.state || '').toLowerCase() }));
    const combined = !sts.length ? 'pending' : sts.some((x) => ['failure', 'error'].includes(x.state)) ? 'failure' : sts.some((x) => x.state === 'pending') ? 'pending' : 'success';
    out({ state: combined, total_count: sts.length, statuses: slice(sts) });
  }
  const pr = s.prs && s.prs[m[3]];
  if (!pr) fail('gh: Not Found (HTTP 404)');
  if (m[4] === '/files') {
    const page = Number((/(?:^|&)page=(\d+)/.exec(m[7] || '') || [])[1] || 1);
    out(page === 1 ? (pr.files || []).map((f) => ({ filename: f.path, additions: f.additions, deletions: f.deletions })) : []);
  }
  if (m[4] === '/commits') out(pageOf(pr.commits || [], m[7]).map((c) => ({ commit: { message: c.messageBody ? `${c.messageHeadline}\n\n${c.messageBody}` : String(c.messageHeadline || ''), committer: { date: c.committedDate || null } } })));
  if (m[4] === '/merge') {
    if (method !== 'PUT') out({ message: 'Not Found' });
    if (fields.sha && fields.sha !== pr.headRefOid) fail('gh: Head branch was modified. Review and try the merge again. (HTTP 409)');
    Object.assign(pr, { state: 'MERGED', mergeCommit: { oid: 'f'.repeat(40) } });
    fs.writeFileSync(store, JSON.stringify(s, null, 2));
    out({ sha: 'f'.repeat(40), merged: true, message: 'Pull Request successfully merged' });
  }
  const conflicting = String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
  out({ number: Number(m[3]), state: pr.state === 'MERGED' ? 'closed' : 'open', merged: pr.state === 'MERGED', merged_at: pr.mergedAt || null, merge_commit_sha: (pr.mergeCommit && pr.mergeCommit.oid) || null, head: { sha: pr.headRefOid, ref: pr.headRefName, repo: { full_name: pr.isCrossRepository ? 'someone/fork' : m[1] } }, base: { ref: pr.baseRefName, repo: { full_name: m[1] } },
    mergeable: String(pr.mergeable || '').toUpperCase() === 'MERGEABLE' ? true : conflicting ? false : null, additions: pr.additions, deletions: pr.deletions, body: pr.body, title: pr.title, created_at: pr.createdAt || null, user: { login: (pr.author && pr.author.login) || null } });
}
if (group === 'run' && cmd === 'list') {
  // `run list -R <repo> --branch <b> --json ...`: the store's runs on that branch, newest first
  if (!repo) fail('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
  if (String(repo).toLowerCase() !== String(s.repo).toLowerCase()) fail(`GraphQL: Could not resolve to a Repository with the name '${repo}'.`);
  const b = args.indexOf('--branch');
  const runs = (s.runs || []).filter((r) => b < 0 || (r.headBranch || 'main') === args[b + 1]);
  print(runs);
  process.exit(0);
}
if (group === 'pr' && cmd === 'list') {
  // `pr list -R <repo> --state open --json ...`: the store's pull requests not merged or closed, by number
  if (!repo) fail('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
  if (String(repo).toLowerCase() !== String(s.repo).toLowerCase()) fail(`GraphQL: Could not resolve to a Repository with the name '${repo}'.`);
  const open = Object.entries(s.prs || {}).map(([n, pr]) => ({ number: Number(n), state: 'OPEN', ...pr })).filter((pr) => pr.state === 'OPEN').sort((a, b) => a.number - b.number);
  print(open);
  process.exit(0);
}
if (group !== 'pr' || !['view', 'merge'].includes(cmd)) fail(`fake gh: unsupported ${args.join(' ')}`);
const url = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(target || '');
if (url) repo = url[1];
if (!repo) fail('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
if (String(repo).toLowerCase() !== String(s.repo).toLowerCase()) fail(`GraphQL: Could not resolve to a Repository with the name '${repo}'.`);
const n = url ? url[2] : target;
const pr = s.prs && s.prs[n];
if (!pr) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${n}.`);
if (cmd === 'view') {
  // like gh: only the fields --json names come back, so a field the caller never asked for is missing
  // here as it is on GitHub (a test of a new field fails if the request does not name it)
  const full = { number: Number(n), state: 'OPEN', ...pr };
  const j = args.indexOf('--json');
  // gh pr view gives at most the first 100 comments and 100 commits
  for (const k of ['comments', 'commits']) if (Array.isArray(full[k])) full[k] = full[k].slice(0, 100);
  const shown = j >= 0 ? Object.fromEntries(String(args[j + 1] || '').split(',').filter((k) => k in full).map((k) => [k, full[k]])) : full;
  print(shown);
  process.exit(0);
}
const at = args.indexOf('--match-head-commit');
if (at >= 0 && args[at + 1] !== pr.headRefOid) fail('Head branch was modified. Review and try the merge again.');
// the squash commit GitHub made on the base: the merge-gate records it, lib/release-record.js binds to it
Object.assign(pr, { state: 'MERGED', mergeCommit: { oid: 'e'.repeat(40) } });
fs.writeFileSync(store, JSON.stringify(s, null, 2));
process.stdout.write(`✓ Merged pull request #${n}\n`);
