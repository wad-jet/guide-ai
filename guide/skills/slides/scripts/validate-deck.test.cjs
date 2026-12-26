'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'validate-deck.cjs');
const tempDirs = [];

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function makeTmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-deck-'));
  tempDirs.push(dir);
  return dir;
}

function writeDeck(name, html) {
  const file = path.join(makeTmp(), name);
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

test('valid deck exits 0 with ok true', () => {
  const file = writeDeck('valid.html', '<section><h1>Тема</h1></section>');
  const res = run([file]);
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), { ok: true });
});

test('invalid deck exits 1 with unbalanced_tags', () => {
  const file = writeDeck('invalid.html', '<section><p>unbalanced</section>');
  const res = run([file]);
  assert.equal(res.status, 1);
  assert.deepEqual(JSON.parse(res.stdout), { ok: false, reason: 'unbalanced_tags' });
});

test('unsafe SVG exits 1 with ok false', () => {
  const file = writeDeck(
    'unsafe.svg.html',
    '<section><svg viewBox="0 0 1 1"><script>alert(1)</script></svg></section>'
  );
  const res = run([file]);
  assert.equal(res.status, 1);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, false);
});

test('wrong arg count exits 1 with usage', () => {
  const noArgs = run([]);
  assert.equal(noArgs.status, 1);
  assert.deepEqual(JSON.parse(noArgs.stdout), { ok: false, reason: 'usage' });

  const file = writeDeck('two.html', '<section><h1>Тема</h1></section>');
  const twoArgs = run([file, file]);
  assert.equal(twoArgs.status, 1);
  assert.deepEqual(JSON.parse(twoArgs.stdout), { ok: false, reason: 'usage' });
});

test('missing file exits 1 with read_error', () => {
  const file = path.join(makeTmp(), 'does-not-exist.html');
  const res = run([file]);
  assert.equal(res.status, 1);
  assert.deepEqual(JSON.parse(res.stdout), { ok: false, reason: 'read_error' });
});
