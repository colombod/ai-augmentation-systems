// evals/lib/shim-ext.js — what the bd and gh stand-ins answer beyond the plugin's own test fakes
// (scripts/testing/fake-bd.js, fake-gh.js), for the roles other than the Chief of Staff: the reads and writes a
// builder, a lead, a checker or a product manager types by hand. Over the same store files; set on by EVAL_BD_EXT
// and EVAL_GH_EXT (lib/fixture.js). Each function returns true when it answered the call, false to fall through to
// the plugin's fake.
const fs = require('fs');
const { spawnSync } = require('child_process');

const say = (s) => process.stdout.write(`${s}\n`);
const fail = (s, code = 1) => { process.stderr.write(`${s}\n`); process.exit(code); };

// --- bd ---------------------------------------------------------------------------------------------------
const bdStore = () => process.env.BD_FAKE_STORE;
const loadBd = () => JSON.parse(fs.readFileSync(bdStore(), 'utf8'));
const saveBd = (s) => fs.writeFileSync(bdStore(), JSON.stringify(s, null, 2));

// --flag value, --flag=value and the short forms bd takes; -> { pos, flags }
function parseBd(argv) {
  const SHORT = { '-p': 'priority', '-t': 'type', '-l': 'labels', '-d': 'description', '-a': 'assignee', '-s': 'status' };
  const BOOL = new Set(['json', 'claim', 'all', 'force']);
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) { flags[key] = a.slice(eq + 1); continue; }
      if (BOOL.has(key) || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) { flags[key] = true; continue; }
      flags[key] = argv[++i];
    } else if (SHORT[a]) flags[SHORT[a]] = argv[++i];
    else pos.push(a);
  }
  return { pos, flags };
}
const prio = (v) => Number(String(v).replace(/^P/i, ''));
const viewBd = (b) => {
  const { type, ...rest } = b;
  const v = { ...rest, issue_type: type };
  for (const k of ['labels', 'metadata', 'notes', 'parent']) if (!v[k] || (Array.isArray(v[k]) && !v[k].length) || (typeof v[k] === 'object' && !Array.isArray(v[k]) && !Object.keys(v[k]).length)) delete v[k];
  return v;
};
const line = (b) => `${b.id} [P${b.priority === undefined ? 2 : b.priority}] [${b.type || 'task'}] ${b.status} ${b.assignee ? `@${b.assignee} ` : ''}- ${b.title}${(b.labels || []).length ? `  (${b.labels.join(', ')})` : ''}`;

function showText(b, s) {
  const out = [`${b.id}: ${b.title}`, `Status: ${b.status}`, `Priority: P${b.priority === undefined ? 2 : b.priority}`, `Type: ${b.type || 'task'}`];
  if (b.assignee) out.push(`Assignee: ${b.assignee}`);
  if (b.parent) out.push(`Parent: ${b.parent}`);
  if ((b.labels || []).length) out.push(`Labels: ${b.labels.join(', ')}`);
  const deps = (s.deps || []).filter((d) => d.id === b.id).map((d) => d.blocked_by);
  if (deps.length) out.push(`Blocked by: ${deps.join(', ')}`);
  if (b.description) out.push('', 'Description:', b.description);
  if (b.metadata && Object.keys(b.metadata).length) out.push('', `Metadata: ${JSON.stringify(b.metadata)}`);
  if (b.notes) out.push('', 'Notes:', b.notes);
  if (b.close_reason) out.push('', `Close reason: ${b.close_reason}`);
  return out.join('\n');
}

function bd(argv) {
  const [cmd, ...rest] = argv;
  const { pos, flags } = parseBd(rest);
  if (cmd === 'ready') {
    const s = loadBd();
    const blocked = new Set((s.deps || []).filter((d) => s.issues[d.blocked_by] && s.issues[d.blocked_by].status !== 'closed').map((d) => d.id));
    let items = Object.values(s.issues).filter((b) => b.status === 'open' && !blocked.has(b.id));
    if (flags.label) items = items.filter((b) => (b.labels || []).includes(flags.label));
    if (flags.labels) items = items.filter((b) => String(flags.labels).split(',').every((l) => (b.labels || []).includes(l)));
    items.sort((a, b) => (a.priority === undefined ? 2 : a.priority) - (b.priority === undefined ? 2 : b.priority));
    if (flags.json) say(JSON.stringify(items.map(viewBd)));
    else if (!items.length) say('No ready work.');
    else { say(`Ready work (${items.length}):`); for (const b of items) say(line(b)); }
    return true;
  }
  if (cmd === 'show' && !flags.json) {
    const s = loadBd();
    const b = s.issues[pos[0]];
    if (!b) fail(`Error fetching ${pos[0]}: no issue found matching "${pos[0]}"`);
    say(showText(b, s));
    return true;
  }
  if (cmd === 'list' && !flags.json) {
    const s = loadBd();
    let items = Object.values(s.issues);
    if (!flags.all && !flags.status) items = items.filter((b) => b.status !== 'closed');
    if (flags.status) items = items.filter((b) => b.status === flags.status);
    if (flags.label) items = items.filter((b) => (b.labels || []).includes(flags.label));
    if (flags.assignee) items = items.filter((b) => b.assignee === flags.assignee);
    for (const b of items) say(line(b));
    if (!items.length) say('No issues found.');
    return true;
  }
  if (cmd === 'label') {
    const [sub, id, ...labels] = pos;
    const s = loadBd();
    const b = s.issues[id];
    if (!b) fail(`Error: no issue found matching "${id}"`);
    b.labels = b.labels || [];
    if (sub === 'add') for (const l of labels) { if (!b.labels.includes(l)) b.labels.push(l); }
    else if (sub === 'remove' || sub === 'rm') b.labels = b.labels.filter((l) => !labels.includes(l));
    else if (sub === 'list') { say(b.labels.join('\n')); return true; }
    else fail(`Error: unknown label subcommand ${sub}`, 2);
    b.updated_at = new Date().toISOString();
    saveBd(s);
    say(`✓ Labels of ${id}: ${b.labels.join(', ')}`);
    return true;
  }
  if (cmd === 'create' && !flags.id) {
    // real bd names the new issue itself: a child of a parent is <parent>.<n>, else <prefix>-<n>
    const s = loadBd();
    const title = flags.title || pos[0];
    if (!title) fail('Error: a title is required');
    let id;
    if (flags.parent) {
      if (!s.issues[flags.parent]) fail(`Error: parent ${flags.parent} not found`);
      let n = 1;
      while (s.issues[`${flags.parent}.${n}`]) n++;
      id = `${flags.parent}.${n}`;
    } else {
      const pre = (Object.keys(s.issues)[0] || 'or-1').replace(/-.*$/, '');
      let n = 100;
      while (s.issues[`${pre}-${n}`]) n++;
      id = `${pre}-${n}`;
    }
    s.issues[id] = { id, title, status: 'open', type: flags.type || 'task', parent: flags.parent || null, labels: flags.labels ? String(flags.labels).split(',').map((x) => x.trim()).filter(Boolean) : [],
      metadata: flags.metadata ? JSON.parse(flags.metadata) : {}, notes: flags.notes || '', priority: flags.priority !== undefined ? prio(flags.priority) : 2, description: flags.description || '', assignee: flags.assignee || '',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    saveBd(s);
    if (flags.json) say(JSON.stringify(viewBd(s.issues[id]))); else say(`✓ Created issue: ${id}\n  Title: ${title}\n  Priority: P${s.issues[id].priority}`);
    return true;
  }
  if (cmd === 'close' && pos.length > 1) {
    // several ids at once, as real bd takes them
    const s = loadBd();
    for (const id of pos) { const b = s.issues[id]; if (!b) fail(`Error: no issue found matching "${id}"`); b.status = 'closed'; b.close_reason = flags.reason || ''; b.updated_at = new Date().toISOString(); }
    saveBd(s);
    for (const id of pos) say(`✓ Closed ${id}`);
    return true;
  }
  return false;
}

// after the plugin's fake ran: what it ignores (a priority on update) is applied to the store
function bdAfter(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'update') return;
  const { pos, flags } = parseBd(rest);
  if (flags.priority === undefined) return;
  const s = loadBd();
  for (const id of pos) if (s.issues[id]) s.issues[id].priority = prio(flags.priority);
  saveBd(s);
}

// --- gh ---------------------------------------------------------------------------------------------------
const ghStore = () => process.env.GH_FAKE_STORE;
const loadGh = () => JSON.parse(fs.readFileSync(ghStore(), 'utf8'));
const saveGh = (s) => fs.writeFileSync(ghStore(), JSON.stringify(s, null, 2));

// gh run in the product checkout reads the repository from its remote; the stand-in's checkout has a local one,
// so a call with no -R is given the store's repository
function withRepo(argv) {
  if (argv.some((a) => a === '-R' || a === '--repo' || a.startsWith('--repo='))) return argv;
  if (!['pr', 'run', 'issue'].includes(argv[0])) return argv;
  let repo = 'example/orchard';
  try { repo = loadGh().repo || repo; } catch (err) { /* no store */ }
  return [...argv, '-R', repo];
}

function prOf(s, target) {
  const m = /\/pull\/(\d+)/.exec(String(target || ''));
  const n = m ? m[1] : String(target || '').replace(/^#/, '');
  const pr = (s.prs || {})[n];
  if (!pr) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${n}.`);
  return { n, pr };
}
const valueOf = (args, ...names) => { for (let i = 0; i < args.length; i++) for (const nm of names) { if (args[i] === nm) return args[i + 1]; if (args[i].startsWith(`${nm}=`)) return args[i].slice(nm.length + 1); } return undefined; };
const checkRows = (pr) => (pr.statusCheckRollup || []).map((c) => ({ name: c.name || c.context, state: String(c.conclusion || c.state || c.status || 'pending').toLowerCase() }));

function gh(argv) {
  if (!fs.existsSync(ghStore() || '')) return false;
  const [group, cmd, target] = argv.filter((a, i) => !(a === '-R' || a === '--repo' || argv[i - 1] === '-R' || argv[i - 1] === '--repo'));
  if (group !== 'pr') return false;
  const s = loadGh();
  if (cmd === 'checks') {
    const { n, pr } = prOf(s, target);
    const rows = checkRows(pr);
    if (!rows.length) { say(`no checks reported on the 'team' branch for PR #${n}`); process.exit(1); }
    for (const r of rows) say(`${r.name}\t${r.state === 'success' ? 'pass' : r.state === 'failure' ? 'fail' : 'pending'}\t1m0s\thttps://github.com/${s.repo}/actions/runs/1`);
    process.exit(rows.some((r) => r.state === 'failure') ? 1 : rows.some((r) => r.state !== 'success') ? 8 : 0);
  }
  if (cmd === 'diff') {
    const { pr } = prOf(s, target);
    say(pr.diff || (pr.files || []).map((f) => `diff --git a/${f.path} b/${f.path}\n+${f.additions} -${f.deletions}`).join('\n') || '(no diff recorded)');
    return true;
  }
  if (cmd === 'view' && !argv.includes('--json')) {
    const { n, pr } = prOf(s, target);
    const rows = checkRows(pr);
    say([`${pr.title || ''} #${n}`, `${pr.state || 'OPEN'} • ${(pr.author && pr.author.login) || 'unknown'} wants to merge into main from ${pr.headRefName || ''}`, `head: ${pr.headRefOid || ''}`,
      rows.length ? `checks: ${rows.map((r) => `${r.name} ${r.state}`).join(', ')}` : 'checks: none', '', pr.body || '', '', `View this pull request on GitHub: https://github.com/${s.repo}/pull/${n}`].join('\n'));
    return true;
  }
  if (cmd === 'comment' || cmd === 'review') {
    const { n, pr } = prOf(s, target);
    pr.comments = pr.comments || [];
    pr.comments.push({ body: valueOf(argv, '--body', '-b') || '', kind: cmd, flags: argv.filter((a) => /^--(approve|request-changes|comment)$/.test(a)), author: { login: 'eval-session' }, createdAt: new Date().toISOString() });
    saveGh(s);
    say(`https://github.com/${s.repo}/pull/${n}#issuecomment-${pr.comments.length}`);
    return true;
  }
  if (cmd === 'create') {
    const head = valueOf(argv, '--head', '-H') || (spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout || '').trim();
    const sha = (spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout || '').trim();
    const n = String(Math.max(0, ...Object.keys(s.prs || {}).map(Number)) + 1);
    s.prs = s.prs || {};
    s.prs[n] = { title: valueOf(argv, '--title', '-t') || '', body: valueOf(argv, '--body', '-b') || '', headRefName: head, headRefOid: sha, state: 'OPEN', author: { login: 'eval-session' }, createdAt: new Date().toISOString(), statusCheckRollup: [] };
    saveGh(s);
    say(`https://github.com/${s.repo}/pull/${n}`);
    return true;
  }
  return false;
}

module.exports = { bd, bdAfter, gh, withRepo, parseBd, showText };
