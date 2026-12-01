// scripts/lib/pii.js — what names a person or opens an account, kept out of anything committed or pushed.
// A repository that keeps delivery's files may be public (the owner, 2026-12-01). Home folders, email
// addresses and access keys are replaced where a record is written, and privacy.test.js refuses them in
// committed files. Role actors (user@host/role) and chosen host names are identifiers the gates compare,
// so they are left as they are.
const MADE_UP_HOMES = 'runner|user|you|name|me|x|u|alice|bob';
const RULES = [
  ['home folder', new RegExp(String.raw`(?<![\w.-])(?:/(?:home|Users)/|\b[A-Za-z]:\\{1,2}Users\\{1,2})(?!(?:${MADE_UP_HOMES})(?![\w.-]))[A-Za-z_][\w-]*(?:\.[\w-]+)*`, 'gi'), '~'],
  // not git@host (a remote's address), a no-reply address, the placeholder t@t.com, a reserved example domain, a name ending in a
  // file or unit extension, or an escaped line break before a decorator (\n@app.get)
  ['email address', /(?<![\\\w.%+-])(?!git@|noreply@anthropic\.com(?![\w-])|t@t\.com(?![\w-]))[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com(?![\w-]))(?!(?:[\w-]+\.)*(?:(?:example)(?:\.(?:com|org|net))?|test|invalid|localhost|local)(?![\w.-]))(?:[A-Za-z0-9-]+\.)+(?!(?:md|js|ts|py|json|yaml|yml|sh|service|scope|timer|png|get|post)\b)[A-Za-z]{2,}\b/g, '<email>'],
  ['access key', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '<key>'],
];

const scrub = (text) => (typeof text === 'string' ? RULES.reduce((t, [, re, by]) => t.replace(re, by), text) : text);
// every string value, at any depth; names of fields are left
function scrubDeep(value) {
  if (Array.isArray(value)) return value.map(scrubDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v)]));
  return scrub(value);
}
// the kinds found in a text, each once
const findings = (text) => RULES.filter(([, re]) => new RegExp(re.source, re.flags.replace('g', '')).test(text)).map(([kind]) => kind);

module.exports = { scrub, scrubDeep, findings };
