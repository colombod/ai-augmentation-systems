// evals/lib/no-directory.js — loaded into every node process a role session starts (NODE_OPTIONS --require, set by
// lib/fixture.js): a connection to the owner's service directory on this machine (port 8085 on the loopback) is
// refused, so a unit the session writes is never registered with the real directory. The plugin's own "test run"
// mark would do the same, but it also changes what the plugin prints (plan.js brief leaves out what is running),
// so the session must not carry it. Nothing else is changed.
const net = require('net');

const PORT = 8085;
const LOOPBACK = /^(?:127\.\d+\.\d+\.\d+|localhost|::1|\[::1\]|0\.0\.0\.0)?$/i;
const REASON = 'eval harness: the service directory on this machine is not reachable from an eval session';

function blockedUrl(u) {
  try {
    const x = new URL(String(u && u.url ? u.url : u));
    return Number(x.port || (x.protocol === 'https:' ? 443 : 80)) === PORT && LOOPBACK.test(x.hostname);
  } catch (err) { return false; }
}
// net.connect(port, host) / (options) / (path)
function blockedArgs(args) {
  const a = args[0];
  if (Array.isArray(a)) return blockedArgs(a);
  const o = a && typeof a === 'object' ? a : { port: a, host: typeof args[1] === 'string' ? args[1] : undefined };
  return Number(o.port) === PORT && LOOPBACK.test(String(o.host || o.hostname || ''));
}

if (typeof globalThis.fetch === 'function') {
  const real = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input, init) {
    if (blockedUrl(input)) return Promise.reject(new TypeError(`fetch failed: ${REASON}`));
    return real.call(this, input, init);
  };
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  if (blockedArgs(args)) { const err = Object.assign(new Error(`connect ECONNREFUSED: ${REASON}`), { code: 'ECONNREFUSED' }); process.nextTick(() => this.destroy(err)); return this; }
  return connect.apply(this, args);
};

module.exports = { blockedUrl, blockedArgs, PORT };
