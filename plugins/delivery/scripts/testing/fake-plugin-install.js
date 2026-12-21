#!/usr/bin/env node
// scripts/testing/fake-plugin-install.js — what a fake `claude plugin install <id> --scope local` does in a test: it
// records the install for the current folder in $CLAUDE_CONFIG_DIR/plugins/installed_plugins.json, as Claude Code
// does, at the version in $FAKE_PLUGIN_VERSION (default 99.0.0), and appends its argv to $FAKE_PLUGIN_LOG when set.
// Never used in production.
const fs = require('fs');
const { writeInstalls } = require('./installs.js');

const argv = process.argv.slice(2);
if (process.env.FAKE_PLUGIN_LOG) fs.appendFileSync(process.env.FAKE_PLUGIN_LOG, `${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
if (process.env.CLAUDE_CONFIG_DIR) writeInstalls(process.env.CLAUDE_CONFIG_DIR, [process.cwd()], process.env.FAKE_PLUGIN_VERSION || '99.0.0');
process.stdout.write('installed\n');
