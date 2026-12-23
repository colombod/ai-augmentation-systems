// scripts/testing/own-tmp.js — a test file's own temporary directory, removed when its process ends. The sealed run's
// /tmp has a cap on files (run-tests.js), which the whole suite shares: a file that makes thousands of them (git
// folders, plugin copies) and leaves them stops the run once enough of them have. Require it first, before anything
// reads os.tmpdir(). Not for a file whose tests need the run's CLAUDE_CONFIG_DIR read as a scratch one (role-harness.js:
// it must lie under os.tmpdir()). Never used in production.
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-')));
process.env.TMPDIR = dir;
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* the run's /tmp goes with the run */ } });
