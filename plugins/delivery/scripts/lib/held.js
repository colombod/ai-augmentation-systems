// scripts/lib/held.js — a regression that cannot be fixed is held until the owner approves shipping it,
// very explicitly. The owner: "that needs a deepr discussion and then udnerstaind if worth proceed and
// see how much that would imapct changes across teh product and why is no shippable, what is teh blocker,
// and if the blocker can be worked iwth or aronf, this needs very explicit approavl". The story states
// those facts in a "## Held regressions" table, and the owner approves by sending one fixed sentence that
// names the feature and the pull request. Words are never read for their drift: "do not ship it" holds
// every word an approval does, so only the sentence itself, as a whole message, approves.
//   | Feature | Blocker | Why not shippable | Impact across the product | With or around it | Approval |
const FACTS = [['blocker', 'the blocker'], ['why', 'why it is not shippable'], ['impact', 'the impact across the product'], ['around', 'how it can be worked with or around']];
const EMPTY = /^(?:|-+|\?+|none|n\/a|na|tbd|todo|unknown|pending)\.?$/i;

function parseHeld(text) {
  const m = /^##\s+Held regressions\s*$/im.exec(String(text || ''));
  if (!m) return [];
  const rows = [];
  for (const line of String(text).slice(m.index + m[0].length).split(/^##\s/m)[0].split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    // a "|" inside a cell is written inside backticks
    const [id = '', blocker = '', why = '', impact = '', around = '', approval = ''] = (line.trim().replace(/^\||\|$/g, '').match(/(?:`[^`]*`|[^|])+/g) || []).map((c) => c.trim());
    if (!id || /^:?-+:?$/.test(id) || /^blocker$/i.test(blocker)) continue;
    // "import (PR 478)" holds that pull request alone; a row naming none holds any that affects the feature
    const [, name, pr = null] = /^(.*?)(?:\s*\(PR\s*#?(\d+)\))?$/i.exec(id.replace(/`/g, ''));
    rows.push({ id: name, pr, blocker, why, impact, around, approval: approval.replace(/`/g, '') });
  }
  return rows;
}

const sentence = (id, pr) => `I approve shipping the ${id} regression in PR ${pr}`;
const LINE = /^i approve shipping the `?(.+?)`? regression in (?:pr ?#?|pull request #?|#)(\d+)[.!]?$/i;
// a message approves only when every line of it is that sentence: anything else said with it may take it back
function approves(message, id, pr) {
  const lines = String(message || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => LINE.exec(l));
  return lines.length > 0 && lines.every(Boolean) && lines.some((m) => m[1].toLowerCase() === id.toLowerCase() && m[2] === String(pr));
}

// Where one feature's held regression stands: { state: 'none' | 'incomplete' | 'waiting' | 'approved',
// row, lacks, why, record }
function standing(id, rows, { pr, ownerRecord }) {
  const mine = rows.filter((r) => r.id === id);
  if (!mine.length) return { state: 'none' };
  let best = null;
  for (const row of mine) {
    const lacks = FACTS.filter(([k]) => EMPTY.test(row[k])).map(([, said]) => said);
    if (lacks.length) { best = best || { state: 'incomplete', row, lacks }; continue; }
    const record = (/^(dec-[\w.-]+)$/.exec(row.approval) || [])[1];
    if (!record) { best = { state: 'waiting', row, why: 'no approval is recorded' }; continue; }
    const v = ownerRecord ? ownerRecord(record) : null;
    if (!v || !v.ok) { best = { state: 'waiting', row, why: (v && v.why) || 'no verifier' }; continue; }
    if (!(v.inputs || []).some((message) => approves(message, id, pr))) {
      best = { state: 'waiting', row, why: `${record} holds no message of theirs reading "${sentence(id, pr)}"` };
      continue;
    }
    return { state: 'approved', row, record: `${record}${require('./gate-context.js').whose(v)}` };
  }
  return best;
}

const facts = (r) => `blocker: ${r.blocker}; not shippable because: ${r.why}; impact: ${r.impact}; with or around: ${r.around}`;

module.exports = { parseHeld, standing, facts, sentence, approves };
