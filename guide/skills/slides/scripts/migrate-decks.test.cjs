'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'migrate-decks.cjs');

function run(dir, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, '--dir', dir, ...extra], { encoding: 'utf8' });
}
function ws() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  fs.mkdirSync(path.join(dir, '.server'), { recursive: true });
  return dir;
}

test('migrates bound decks, keeps unbound, writes backup, idempotent', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({
    a: { session_id: 'ses_a' }, b: { session_id: 'ses_b' },
  }));
  fs.writeFileSync(path.join(dir, 'a.html'), '<section><h1>A</h1></section>');
  fs.writeFileSync(path.join(dir, 'b.html'), '<section><h1>B</h1></section>');
  fs.writeFileSync(path.join(dir, 'segments.html'), '<section><h1>S</h1></section>');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.ok, true);
  assert.equal(out.moved.length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'ses_a.html')));
  assert.ok(fs.existsSync(path.join(dir, 'ses_b.html')));
  assert.ok(!fs.existsSync(path.join(dir, 'a.html')));
  assert.ok(fs.existsSync(path.join(dir, 'segments.html')));
  assert.ok(fs.existsSync(out.backup));
  const r2 = run(dir);
  assert.equal(r2.status, 0, r2.stderr);
  const out2 = JSON.parse(r2.stdout.trim());
  assert.equal(out2.moved.length, 0);
  assert.equal(out2.skipped.length, 2);
  assert.ok(out2.skipped.every((s) => s.reason === 'source_missing'));
});

test('does not overwrite existing target and rejects invalid sessions file', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({ a: { session_id: 'ses_a' } }));
  fs.writeFileSync(path.join(dir, 'a.html'), '<section><h1>A</h1></section>');
  fs.writeFileSync(path.join(dir, 'ses_a.html'), '<section><h1>existing</h1></section>');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.moved.length, 0);
  assert.equal(out.skipped[0].reason, 'target_exists');
  assert.match(fs.readFileSync(path.join(dir, 'ses_a.html'), 'utf8'), /existing/);
  assert.ok(fs.existsSync(path.join(dir, 'a.html')));

  const dir2 = ws();
  fs.writeFileSync(path.join(dir2, '.server/sessions.json'), '{bad');
  const r2 = run(dir2);
  assert.equal(r2.status, 1);
  assert.ok(r2.stderr.includes('error'));
});

test('skips invalid topics and rejects entries without session_id without changes', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({
    'bad.topic': { session_id: 'ses_x' },
    good: { session_id: 'ses_good' },
  }));
  fs.writeFileSync(path.join(dir, 'bad.topic.html'), 'x');
  fs.writeFileSync(path.join(dir, 'good.html'), 'g');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.moved.length, 1);
  assert.equal(out.skipped[0].reason, 'invalid_topic');
  assert.equal(out.skipped[0].topic, 'bad.topic');
  assert.ok(fs.existsSync(path.join(dir, 'ses_good.html')));
  assert.ok(fs.existsSync(path.join(dir, 'bad.topic.html')));

  const dir2 = ws();
  fs.writeFileSync(path.join(dir2, '.server/sessions.json'), JSON.stringify({ a: {} }));
  fs.writeFileSync(path.join(dir2, 'a.html'), 'A');
  const r2 = run(dir2);
  assert.equal(r2.status, 1);
  assert.ok(JSON.parse(r2.stderr.trim()).error);
  assert.ok(fs.existsSync(path.join(dir2, 'a.html')));
  assert.ok(!fs.existsSync(path.join(dir2, '.server/sessions.json.bak')));
});

test('rejects unsafe session_id and non-object sessions file, missing file errors', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({ a: { session_id: '../escape' } }));
  fs.writeFileSync(path.join(dir, 'a.html'), 'A');
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.ok(JSON.parse(r.stderr.trim()).error);
  assert.ok(fs.existsSync(path.join(dir, 'a.html')));

  const dir2 = ws();
  fs.writeFileSync(path.join(dir2, '.server/sessions.json'), '[]');
  const r2 = run(dir2);
  assert.equal(r2.status, 1);
  assert.ok(JSON.parse(r2.stderr.trim()).error);

  const dir3 = ws();
  const r3 = run(dir3);
  assert.equal(r3.status, 1);
  assert.ok(JSON.parse(r3.stderr.trim()).error);
  assert.equal(r3.stdout, '');
});
