'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'guide-test-agents.cjs');
const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guide-test-agents-')));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function run(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: opts.cwd,
    input: opts.input,
    env: { ...process.env, GUIDE_TEST_AGENTS_DIR: '', ...(opts.env || {}) },
  });
}

function parseOut(res) {
  return JSON.parse(res.stdout.trim());
}

function prep(dir) {
  const res = run(['prep', '--dir', dir]);
  assert.equal(res.status, 0, res.stderr);
  return parseOut(res);
}

const VALID_SVG = '<svg viewBox="0 0 100 40"><rect x="0" y="0" width="10" height="10"></rect></svg>';

test('prep creates fixture, baseline and cleans stale command files', () => {
  const dir = makeTmp();
  fs.writeFileSync(path.join(dir, 'designer.html'), 'old');
  fs.writeFileSync(path.join(dir, 'designer.baseline'), 'old');
  fs.writeFileSync(path.join(dir, 'charts.svg'), 'stale');
  fs.writeFileSync(path.join(dir, 'images.svg'), 'stale');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'foreign');

  const out = prep(dir);
  assert.equal(out.ok, true);
  assert.equal(out.dir, dir);
  assert.equal(out.deck, path.join(dir, 'designer.html'));
  assert.equal(out.charts, path.join(dir, 'charts.svg'));
  assert.equal(out.images, path.join(dir, 'images.svg'));

  const html = fs.readFileSync(path.join(dir, 'designer.html'), 'utf8');
  const { validateDeckHtml } = require('./qa.cjs');
  assert.deepEqual(validateDeckHtml(html), { ok: true });
  assert.equal((html.match(/<section>/g) || []).length, 2);
  assert.equal(html.includes('class='), false, 'fixture must be unformatted');

  const baseline = JSON.parse(fs.readFileSync(path.join(dir, 'designer.baseline'), 'utf8'));
  assert.equal(baseline.slides.length, 2);
  assert.match(baseline.hash, /^[0-9a-f]{64}$/);

  assert.equal(fs.existsSync(path.join(dir, 'charts.svg')), false);
  assert.equal(fs.existsSync(path.join(dir, 'images.svg')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'foreign');
});

test('prep respects --dir and env priority', () => {
  const envDir = makeTmp();
  const flagDir = makeTmp();
  const res = run(['prep', '--dir', flagDir], { env: { GUIDE_TEST_AGENTS_DIR: envDir } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(parseOut(res).dir, envDir);
  assert.ok(fs.existsSync(path.join(envDir, 'designer.html')));
  assert.equal(fs.existsSync(path.join(flagDir, 'designer.html')), false);
});

test('check-designer accepts formatting changes preserving normalized slides', () => {
  const dir = makeTmp();
  prep(dir);
  const file = path.join(dir, 'designer.html');
  fs.writeFileSync(
    file,
    fs.readFileSync(file, 'utf8').replace('<p>Q1', '<p class="lead">Q1'),
    'utf8',
  );
  const res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(parseOut(res), { ok: true, changed: true });
});

test('check-designer rejects unchanged deck', () => {
  const dir = makeTmp();
  prep(dir);
  const res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'unchanged' });
});

test('check-designer rejects slide count and content changes', () => {
  const dir = makeTmp();
  prep(dir);
  const file = path.join(dir, 'designer.html');
  const original = fs.readFileSync(file, 'utf8');
  const sections = original.match(/<section>[\s\S]*?<\/section>/g);
  assert.equal(sections.length, 2);

  fs.writeFileSync(file, sections[0], 'utf8');
  let res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'slide_count_changed' });

  fs.writeFileSync(file, sections[1] + '\n' + sections[0], 'utf8');
  res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'slide_content_changed' });

  fs.writeFileSync(file, original.replace('12', '99').replace('Проверить', 'Проверено'), 'utf8');
  res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'slide_content_changed' });
});

test('check-designer normalizes HTML entities and punctuation', () => {
  const dir = makeTmp();
  prep(dir);
  const file = path.join(dir, 'designer.html');
  const html = fs.readFileSync(file, 'utf8')
    .replace('<p>Q1', '<p class="lead">Q1')
    .replace('Продажи', 'ПРОДАЖИ')
    .replace('—', '&mdash;')
    .replace('&amp;', '&');
  fs.writeFileSync(file, html, 'utf8');
  const res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(parseOut(res), { ok: true, changed: true });
});

test('check-designer reports missing files and validator errors', () => {
  const dir = makeTmp();
  prep(dir);
  const deck = path.join(dir, 'designer.html');
  const baseline = path.join(dir, 'designer.baseline');
  const original = fs.readFileSync(deck, 'utf8');

  fs.writeFileSync(deck, original.replace('<h2>', '<h3>'), 'utf8');
  let res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'unknown_tag' });

  fs.unlinkSync(baseline);
  res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'missing_baseline' });

  fs.unlinkSync(deck);
  res = run(['check-designer', '--dir', dir]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'missing_file' });
});

test('check-svg accepts valid svg from file and stdin without writing files', () => {
  const dir = makeTmp();
  const file = path.join(dir, 'answer.svg');
  fs.writeFileSync(file, VALID_SVG, 'utf8');
  const fromFile = run(['check-svg', file]);
  assert.equal(fromFile.status, 0, fromFile.stderr);
  assert.deepEqual(parseOut(fromFile), { ok: true });

  const target = path.join(dir, 'unused');
  const fromStdin = run(['check-svg', '--stdin'], {
    input: VALID_SVG,
    env: { GUIDE_TEST_AGENTS_DIR: target },
  });
  assert.equal(fromStdin.status, 0, fromStdin.stderr);
  assert.deepEqual(parseOut(fromStdin), { ok: true });
  assert.equal(fs.existsSync(target), false);
});

test('check-svg rejects markdown, surrounding text, multiple svg, missing viewBox and unsafe svg', () => {
  const cases = [
    ['```html\n' + VALID_SVG + '\n```', 'not_svg_fragment'],
    ['Вот график: ' + VALID_SVG, 'not_svg_fragment'],
    [VALID_SVG + VALID_SVG, 'multiple_svg'],
    ['<svg><rect x="0" y="0"></rect></svg>', 'missing_viewbox'],
    ['<svg viewBox="0 0 10 10"><rect fill="javascript:alert(1)" x="0" y="0"></rect></svg>', 'unsafe_attribute_value'],
    ['<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>', 'svg_tag_not_allowed'],
    ['   \n', 'not_svg_fragment'],
  ];
  for (const [input, reason] of cases) {
    const res = run(['check-svg', '--stdin'], { input });
    assert.equal(res.status, 1, `expected fail for ${input}`);
    assert.deepEqual(parseOut(res), { ok: false, reason }, input);
  }
});

test('check-svg reports read_error for missing file', () => {
  const dir = makeTmp();
  const res = run(['check-svg', path.join(dir, 'missing.svg')]);
  assert.equal(res.status, 1);
  assert.deepEqual(parseOut(res), { ok: false, reason: 'read_error' });
});

test('cleanup removes only known files and handles empty or non-empty dir', () => {
  const dir = makeTmp();
  prep(dir);
  fs.writeFileSync(path.join(dir, 'charts.svg'), 'stale', 'utf8');
  fs.writeFileSync(path.join(dir, 'images.svg'), 'stale', 'utf8');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'foreign', 'utf8');
  let res = run(['cleanup', '--dir', dir]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(parseOut(res), { ok: true });
  assert.equal(fs.existsSync(path.join(dir, 'designer.html')), false);
  assert.equal(fs.existsSync(path.join(dir, 'designer.baseline')), false);
  assert.equal(fs.existsSync(path.join(dir, 'charts.svg')), false);
  assert.equal(fs.existsSync(path.join(dir, 'images.svg')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'foreign');

  fs.unlinkSync(path.join(dir, 'keep.txt'));
  res = run(['cleanup', '--dir', dir]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(dir), false);

  res = run(['cleanup', '--dir', dir]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(parseOut(res), { ok: true });
});

test('cli rejects invalid arguments and reports prep io errors', () => {
  for (const args of [[], ['nope'], ['prep', 'extra'], ['prep', '--dir'], ['check-svg'], ['check-svg', '--stdin', 'extra.svg'], ['check-svg', '--wat']]) {
    const res = run(args);
    assert.equal(res.status, 1, `expected usage error for ${args.join(' ')}`);
    assert.deepEqual(JSON.parse(res.stderr.trim()), { error: 'USAGE' });
  }
  const dir = makeTmp();
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'x', 'utf8');
  const res = run(['prep', '--dir', path.join(blocker, 'sub')]);
  assert.equal(res.status, 1);
  assert.deepEqual(JSON.parse(res.stderr.trim()), { error: 'IO_ERROR' });
});

test('prep and cleanup default to cwd/.slides/.server/guide-test-agents', () => {
  const dir = makeTmp();
  const base = path.join(dir, '.slides', '.server', 'guide-test-agents');
  const res = run(['prep'], { cwd: dir });
  assert.equal(res.status, 0, res.stderr);
  const out = parseOut(res);
  assert.equal(out.ok, true);
  assert.equal(out.dir, base);
  for (const key of ['deck', 'charts', 'images']) {
    assert.ok(
      out[key].startsWith(base + path.sep),
      `${key} should start with ${base}, got ${out[key]}`,
    );
  }
  assert.ok(fs.existsSync(path.join(base, 'designer.html')));
  const cleaned = run(['cleanup'], { cwd: dir });
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.deepEqual(parseOut(cleaned), { ok: true });
  assert.equal(fs.existsSync(base), false);
});
