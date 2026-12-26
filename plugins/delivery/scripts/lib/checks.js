// scripts/lib/checks.js — what check.js found, kept on this host: <state>/delivery/checks/<repository>/<merged tree>.json,
// and allowed/<head>.json for a head the Delivery Manager lets through without a pass.
//
// The push gate (hooks/scripts/gate-push.js) reads these, and nothing else does: they are the author's own word on the
// author's own work, so neither a review nor the merge gate ever takes one for a review, a test run or green CI.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { checksDir } = require('./run-queue.js');

// one folder per repository; key: gate-push.js's name for it, `repo:<owner>/<name>` or `dir:<path>`
function folderOf(env, key) {
  const m = /^repo:([\w.-]+)\/([\w.-]+)$/.exec(key);
  const name = m ? `${m[1]}--${m[2]}` : `${path.basename(key).replace(/[^\w.-]/g, '_')}-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
  return path.join(checksDir(env), name);
}
const parsed = (file) => { try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); return r && typeof r === 'object' ? r : null; } catch (err) { return null; } };
// every record of a repository, oldest first
function read(folder, field = 'result') {
  let files = [];
  try { files = fs.readdirSync(folder).filter((f) => f.endsWith('.json')); } catch (err) { files = []; }
  return files.map((f) => parsed(path.join(folder, f))).filter((r) => r && r.head && r[field]).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  fs.renameSync(tmp, file);
}
// a head that does not merge has no merged tree, and is kept under its own name
const write = (folder, record) => put(path.join(folder, `${record.tree || `head-${record.head}`}.json`), record);
// The newest record that speaks for a commit: of the same head, of one with the same files, or whose merged files are
// this commit's own (main merged into the branch after the run). A run that could not be made speaks only where no other does.
const find = (records, head, tree) => {
  const all = records.filter((r) => r.head === head || (tree && (r.head_tree === tree || r.tree === tree)));
  return all.filter((r) => r.result !== 'cannot').pop() || all.pop() || null;
};

const allowedFile = (folder, head) => path.join(folder, 'allowed', `${head}.json`);
const allow = (folder, row) => put(allowedFile(folder, row.head), row);
const allowed = (folder, head) => parsed(allowedFile(folder, head));
const allowedAll = (folder) => read(path.join(folder, 'allowed'), 'reason');

module.exports = { folderOf, read, write, find, allow, allowed, allowedAll };
