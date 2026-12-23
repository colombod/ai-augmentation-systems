// scripts/testing/permission-rules.js — which of a role folder's deny rules (prepare-role.js writes them to
// settings.local.json) refuses a tool call, for the test harness. Never used in production.
//
// It reads only the forms prepare-role.js writes, as Claude Code's own pages describe them ("Configure permissions",
// code.claude.com/docs/en/permissions, read 2026-12-23), and throws on any other form, so a new kind of rule is never
// silently taken as matching or not. It is not Claude Code: where the page is unclear, or a case is not handled here, it
// says "not refused", so a test never claims a refusal that Claude Code might not make. Not handled, though Claude Code
// does refuse some of them: a command inside "$(...)" within double quotes, inside backquotes, on or after the line of a
// here-document, behind `timeout`, `nice` or `stdbuf` with options, or after `case`. What Claude Code does not match
// either, by that page: another spelling of the program (/bin/rm, sh -c 'rm x', git -C . push).
// Allow rules, and the auto mode's classifier for what no rule names, are not judged: "not refused" does not mean that a
// real session would run the command.
const path = require('path');

// The commands of a line as the rules see them: cut at the shell's separators outside quotes, subshells and $(...)
// opened up, comments left out.
function subcommands(command) {
  const text = String(command == null ? '' : command).replace(/\\\r?\n/g, ' ');
  const out = [];
  let cur = '';
  let q = null;
  let depth = 0;
  const cut = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      cur += c;
      if (c === '\\' && q === '"') cur += text[++i] || ''; else if (c === q) q = null;
      continue;
    }
    if (c === '\\') { cur += c + (text[++i] || ''); continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === '`') break;
    if (c === '<' && text[i + 1] === '<') break;
    if (c === '#' && /(^|\s)$/.test(cur)) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (c === '(') {
      if (text[i + 1] === '(') break; // arithmetic: its words are no commands
      if (/\$$/.test(cur) || !cur.trim()) { cut(); depth++; continue; }
    }
    if (c === ')' && depth > 0) { cut(); depth--; continue; }
    if (c === '&' && (/[<>]$/.test(cur) || text[i + 1] === '>')) { cur += c; continue; } // 2>&1, &>file
    if (';|&\n'.includes(c)) { cut(); continue; }
    cur += c;
  }
  if (!q) cut(); // an open quote: the last command is not complete
  return out;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+/;
const WRAPPER = /^(?:(?:do|then|else|if|while|until|!|\{|time|nohup|noglob|builtin|nice)\s+|command\s+(?!-)|timeout\s+[\d.]+[smhd]?\s+|xargs\s+(?!-))/;
function unwrapped(command) {
  let text = command;
  for (let was = null; was !== text;) { was = text; text = text.replace(ASSIGNMENT, '').replace(WRAPPER, ''); }
  return text;
}

const SHELLS = ['Bash', 'Monitor']; // Monitor takes the rules written for Bash
const EDITS = ['Edit', 'Write', 'NotebookEdit']; // an Edit rule covers every file tool
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function bashRule(spec) {
  const pattern = spec.replace(/:\*$/, ' *');
  const stars = pattern.split('*').length - 1;
  // a trailing " *" that is the only star also matches the command with nothing after it
  if (stars === 1 && pattern.endsWith(' *')) return new RegExp(`^${literal(pattern.slice(0, -2))}(?: [\\s\\S]*)?$`);
  return new RegExp(`^${pattern.split('*').map(literal).join('[\\s\\S]*')}$`);
}

// whether one rule names this call; throws on a rule this file does not read
function matches(rule, toolName, input = {}) {
  const m = /^([A-Za-z]\w*)\((.+)\)$/s.exec(rule);
  if (!m) {
    if (!/^[A-Za-z][\w-]*$/.test(rule)) throw new Error(`permission-rules.js does not read the rule ${rule}`);
    return toolName === rule || (rule.startsWith('mcp__') && toolName.startsWith(`${rule}__`));
  }
  const [, tool, spec] = m;
  if (tool === 'Bash') {
    if (!SHELLS.includes(toolName) || typeof input.command !== 'string') return false;
    const re = bashRule(spec);
    return subcommands(input.command).some((c) => re.test(c) || re.test(unwrapped(c)));
  }
  const anywhere = tool === 'Edit' && /^\/\/\*\*\/([^*/]+)$/.exec(spec);
  if (!anywhere) throw new Error(`permission-rules.js does not read the rule ${rule}`);
  const file = input.file_path || input.notebook_path;
  return EDITS.includes(toolName) && typeof file === 'string' && path.basename(path.normalize(file)) === anywhere[1];
}

// the first of the settings' deny rules that refuses the call, or null
function refusingRule(settings, toolName, input) {
  const deny = (settings && settings.permissions && settings.permissions.deny) || [];
  return deny.find((rule) => matches(rule, toolName, input)) || null;
}

module.exports = { refusingRule, matches, subcommands };
