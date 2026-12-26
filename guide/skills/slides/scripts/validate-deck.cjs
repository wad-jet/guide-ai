#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { validateDeckHtml } = require('./qa.cjs');

function run(argv) {
  if (argv.length !== 1) return { code: 1, out: { ok: false, reason: 'usage' } };
  let html;
  try {
    html = fs.readFileSync(argv[0], 'utf8');
  } catch {
    return { code: 1, out: { ok: false, reason: 'read_error' } };
  }
  const res = validateDeckHtml(html);
  if (res.ok) return { code: 0, out: { ok: true } };
  return { code: 1, out: { ok: false, reason: res.reason } };
}

const result = run(process.argv.slice(2));
process.stdout.write(JSON.stringify(result.out) + '\n');
process.exitCode = result.code;
