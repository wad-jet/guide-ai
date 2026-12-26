#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isValidDeckId } = require('./sessions.cjs');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseArgs(argv) {
  let dir = path.join(process.cwd(), '.slides');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dir') {
      const value = argv[i + 1];
      if (!value) throw new Error('missing value for --dir');
      dir = value;
      i++;
    } else if (arg.startsWith('--dir=')) {
      const value = arg.slice('--dir='.length);
      if (!value) throw new Error('missing value for --dir');
      dir = value;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return path.resolve(dir);
}

function readEntries(sessionsPath) {
  let raw;
  try {
    raw = fs.readFileSync(sessionsPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read sessions.json: ${err.code || err.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('invalid JSON in sessions.json');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('sessions.json must be an object');
  }

  const entries = [];
  for (const [topic, entry] of Object.entries(parsed)) {
    if (!isPlainObject(entry) || !isValidDeckId(entry.session_id)) {
      throw new Error(`invalid session_id for topic: ${topic}`);
    }
    entries.push({ topic, session_id: entry.session_id });
  }
  return entries;
}

function migrate(dir) {
  const serverDir = path.join(dir, '.server');
  const sessionsPath = path.join(serverDir, 'sessions.json');
  const entries = readEntries(sessionsPath);

  const backupPath = path.join(serverDir, 'sessions.json.bak');
  fs.copyFileSync(sessionsPath, backupPath);

  const moved = [];
  const skipped = [];
  for (const { topic, session_id } of entries) {
    if (!isValidDeckId(topic)) {
      skipped.push({ topic, session_id, reason: 'invalid_topic' });
      continue;
    }
    const source = path.join(dir, `${topic}.html`);
    const target = path.join(dir, `${session_id}.html`);
    if (!fs.existsSync(source)) {
      skipped.push({ topic, session_id, reason: 'source_missing' });
      continue;
    }
    if (fs.existsSync(target)) {
      skipped.push({ topic, session_id, reason: 'target_exists' });
      continue;
    }
    fs.renameSync(source, target);
    moved.push({ topic, session_id });
  }

  return { ok: true, moved, skipped, backup: backupPath };
}

function main() {
  try {
    const dir = parseArgs(process.argv.slice(2));
    const result = migrate(dir);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (err) {
    process.stderr.write(JSON.stringify({ error: err && err.message ? err.message : String(err) }) + '\n');
    process.exitCode = 1;
  }
}

main();
