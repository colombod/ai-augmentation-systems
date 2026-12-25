// scripts/testing/owner-session.js — a session the owner speaks in, for tests: its conversation in the shape Claude Code
// writes, and the processes around it, seen from a command of that session and from the automatic job.
const fs = require('fs');
const path = require('path');
const { tree, claude } = require('./fake-procs.js');

const MIN = 60e3;
const iso = (t) => new Date(t).toISOString();
const SESSION = 6000;
const COS_UNIT = 'delivery-role-chief-of-staff-0a1b2c3d.service';

// m: { p(...): a path on the made-up machine, write(file, value) }; its Claude configuration is p('claude-config')
function ownerSession(m) {
  const { p } = m;
  // the conversation: records as Claude Code writes them, one after another
  m.file = p('claude-config', 'projects', 'x', 'session-0001.jsonl');
  m.write(m.file, '');
  m.born = fs.statSync(m.file).birthtimeMs;
  m.t = m.born + 10 * MIN; // now
  m.n = 0;
  m.add = (rec, { ago = 2 * MIN } = {}) => { m.n += 1; fs.appendFileSync(m.file, `${JSON.stringify({ sessionId: 'session-0001', timestamp: iso(m.t - ago), entrypoint: 'cli', uuid: `u${m.n}`, parentUuid: m.n > 1 ? `u${m.n - 1}` : null, ...rec })}\n`); };
  m.typed = (content, over = {}, o) => m.add({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content }, ...over }, o);
  m.mid = (prompt, { sessionKind, ...o } = {}) => m.add({ sessionKind, type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true, delivery_id: `d${m.n}` } }, o);
  m.tap = (question, { answer = 'Yes', options = ['Yes', 'No'], multiSelect = false, more = {}, ...o } = {}) => {
    m.add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${m.n}`, name: 'AskUserQuestion', input: { questions: [{ question, multiSelect, options: options.map((label) => ({ label })) }] } }] } }, o);
    m.add({ type: 'user', sourceToolAssistantUUID: `u${m.n}`, toolUseResult: { questions: [{ question }], answers: { [question]: answer }, ...more }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${m.n - 1}`, content: answer }] } }, o);
  };

  // the processes: the session (6000) under what holds it, and beside them the command or the job
  m.session = (list, id = 'session-0001') => {
    m.others = list.map((x, i) => ({ ...x, ...(i < list.length - 1 ? { ppid: SESSION + i + 1 } : {}) }));
    fs.rmSync(p('claude-config', 'sessions'), { recursive: true, force: true });
    m.write(p('claude-config', 'sessions', `${SESSION}.json`), { pid: SESSION, sessionId: id, procStart: '77', name: 'helper' });
  };
  m.hosted = (cwd = p('plain')) => m.session([
    claude(cwd, { DELIVERY_ROLE: 'chief-of-staff' }, { argv: ['claude', 'bg-spare', '--bg-spare', '/tmp/x.sock'], unit: COS_UNIT }),
    claude('/tmp', {}, { argv: ['claude bg-pty-host --bg-pty-host /tmp/x.sock 200 50 -- /opt/claude/versions/2.1.353 --bg-spare /tmp/x.sock'], unit: COS_UNIT }),
    claude('/srv', {}, { comm: 'claude', argv: ['claude', 'daemon', 'run'], unit: COS_UNIT })]);
  m.hosted();
  m.atJob = () => tree([{ comm: 'node' }, { comm: 'bash', started: true }], { unit: 'delivery-watchdog-0a1b2c3d.service', others: m.others });
  // a command of the session: node under bash under it
  m.atSession = () => {
    const b = m.atJob();
    const own = { 7000: { pid: 7000, ppid: 7001, comm: 'node', exe: '/usr/bin/node', argv: ['node'], cwd: p('plain'), sid: 7001, tty: 0, uid: 1000 }, 7001: { pid: 7001, ppid: SESSION, comm: 'bash', exe: '/usr/bin/bash', argv: ['bash'], cwd: p('plain'), sid: 7001, tty: 0, uid: 1000 } };
    return { ...b, self: 7000, read: (pid) => own[pid] || b.read(pid), environ: (pid) => (own[pid] ? {} : b.environ(pid)), cgroup: (pid) => b.cgroup(own[pid] ? SESSION : pid) };
  };
}

module.exports = { ownerSession, SESSION };
