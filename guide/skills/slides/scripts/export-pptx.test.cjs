'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { deckHtmlToPlan, validatePptx } = require('./pptx.cjs');

const CLI_PATH = path.join(__dirname, 'export-pptx.cjs');

const VALID_DECK = [
  '<section><h2>Итоги</h2><p class="lead">Мысль</p>',
  '<ul><li>Первый пункт</li><li>Второй пункт</li></ul>',
  '<div class="stats"><div class="stat"><div class="stat-num">3</div>',
  '<div class="stat-label">файла</div></div></div>',
  '<p class="note">Сноска слайда</p></section>',
  '<section class="group-intro"><h1>Группа</h1><p class="lead">Введение</p></section>',
].join('');

const tmpDirs = [];

function makeTmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-cli-'));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function assertError(result, code) {
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, `{"error":"${code}"}\n`);
}

function writeValidDeck(dir) {
  const deckPath = path.join(dir, 'deck.html');
  fs.writeFileSync(deckPath, VALID_DECK);
  return deckPath;
}

test('plan: valid deck writes atomic json plan and prints result', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const outPath = path.join(dir, 'plan.json');

  const res = runCli(['plan', '--deck', deckPath, '--out', outPath]);
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, out: outPath, slides: 2 });

  const raw = fs.readFileSync(outPath, 'utf8');
  assert.deepEqual(JSON.parse(raw), deckHtmlToPlan(VALID_DECK));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['deck.html', 'plan.json']);
});

test('plan: missing deck, invalid deck and bad args', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const outPath = path.join(dir, 'plan.json');

  assertError(runCli(['plan', '--deck', path.join(dir, 'missing.html'), '--out', outPath]), 'READ_ERROR');
  assert.equal(fs.existsSync(outPath), false);

  const badDeckPath = path.join(dir, 'bad.html');
  fs.writeFileSync(badDeckPath, '<section><script>alert(1)</script></section>');
  assertError(runCli(['plan', '--deck', badDeckPath, '--out', outPath]), 'INVALID_DECK');
  assert.equal(fs.existsSync(outPath), false);

  assertError(runCli(['plan', '--out', outPath]), 'USAGE');
  assertError(runCli(['plan', '--deck', deckPath, '--out', outPath, '--x', '1']), 'USAGE');
  assertError(runCli(['nope']), 'USAGE');
  assertError(runCli(['plan', '--deck', deckPath, '--deck', deckPath, '--out', outPath]), 'USAGE');
  assertError(runCli(['plan', '--deck', deckPath, '--out']), 'USAGE');

  assert.equal(fs.existsSync(outPath), false);
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('plan: write error when out directory is missing', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const missingDir = path.join(dir, 'missing-dir');
  const outPath = path.join(missingDir, 'plan.json');

  assertError(runCli(['plan', '--deck', deckPath, '--out', outPath]), 'WRITE_ERROR');
  assert.equal(fs.existsSync(missingDir), false);
  assert.deepEqual(fs.readdirSync(dir), ['deck.html']);
});

test('plan/build/check: paths with spaces and Cyrillic', () => {
  const dir = path.join(makeTmp(), 'папка с пробелом');
  fs.mkdirSync(dir);
  const deckPath = path.join(dir, 'Колода дня.html');
  const planPath = path.join(dir, 'план презентации.json');
  const outPath = path.join(dir, 'готовая презентация.pptx');
  fs.writeFileSync(deckPath, VALID_DECK);

  const planRes = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(planRes.code, 0);
  assert.equal(planRes.stderr, '');
  assert.deepEqual(JSON.parse(planRes.stdout), { ok: true, out: planPath, slides: 2 });

  const buildRes = runCli(['build', '--plan', planPath, '--out', outPath]);
  assert.equal(buildRes.code, 0);
  assert.equal(buildRes.stderr, '');
  assert.deepEqual(JSON.parse(buildRes.stdout), { ok: true, out: outPath, slides: 2 });
  assert.equal(validatePptx(fs.readFileSync(outPath)).ok, true);

  const checkRes = runCli(['check', '--file', outPath]);
  assert.equal(checkRes.code, 0);
  assert.equal(checkRes.stderr, '');
  assert.deepEqual(JSON.parse(checkRes.stdout), { ok: true });
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'Колода дня.html',
    'готовая презентация.pptx',
    'план презентации.json',
  ]);
});

test('build: valid plan builds pptx, output is valid', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const planPath = path.join(dir, 'plan.json');
  const outPath = path.join(dir, 'deck.pptx');

  const planRes = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(planRes.code, 0, planRes.stderr);

  const res = runCli(['build', '--plan', planPath, '--out', outPath]);
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, out: outPath, slides: 2 });
  assert.equal(fs.existsSync(outPath), true);
  assert.equal(validatePptx(fs.readFileSync(outPath)).ok, true);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')), []);
});

test('build: missing plan, broken json and invalid plan', () => {
  const dir = makeTmp();
  const outPath = path.join(dir, 'deck.pptx');

  assertError(runCli(['build', '--plan', path.join(dir, 'missing.json'), '--out', outPath]), 'READ_ERROR');
  assert.equal(fs.existsSync(outPath), false);

  const brokenPath = path.join(dir, 'broken.json');
  fs.writeFileSync(brokenPath, '{broken');
  assertError(runCli(['build', '--plan', brokenPath, '--out', outPath]), 'INVALID_PLAN');
  assert.equal(fs.existsSync(outPath), false);

  const invalidPath = path.join(dir, 'invalid.json');
  fs.writeFileSync(invalidPath, JSON.stringify({ version: 9, slides: [] }));
  assertError(runCli(['build', '--plan', invalidPath, '--out', outPath]), 'INVALID_PLAN');
  assert.equal(fs.existsSync(outPath), false);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')), []);
});

test('build: out path is a directory -> WRITE_ERROR without temp files', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const planPath = path.join(dir, 'plan.json');
  const outPath = path.join(dir, 'out.pptx');
  fs.mkdirSync(outPath);

  const planRes = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(planRes.code, 0, planRes.stderr);

  assertError(runCli(['build', '--plan', planPath, '--out', outPath]), 'WRITE_ERROR');
  assert.equal(fs.statSync(outPath).isDirectory(), true);
  const entries = fs.readdirSync(dir).sort();
  assert.deepEqual(entries, ['deck.html', 'out.pptx', 'plan.json']);
  assert.deepEqual(entries.filter((name) => name.startsWith('out.pptx.tmp-')), []);
});

test('build: oversized plan -> BUILD_FAILED and existing target intact', () => {
  const dir = makeTmp();
  const planPath = path.join(dir, 'big.json');
  const outPath = path.join(dir, 'deck.pptx');
  fs.writeFileSync(outPath, 'OLD-BYTES');

  const item = '&'.repeat(2790);
  const items = Array.from({ length: 50 }, () => item);
  const blocks = Array.from({ length: 30 }, () => ({ type: 'bullets', items }));
  const plan = { version: 1, slides: [{ title: 'Большой', blocks }] };
  fs.writeFileSync(planPath, JSON.stringify(plan));

  assertError(runCli(['build', '--plan', planPath, '--out', outPath]), 'BUILD_FAILED');
  assert.equal(fs.readFileSync(outPath, 'utf8'), 'OLD-BYTES');
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')), []);
});

test('check: valid pptx ok, broken or missing file fails', () => {
  const dir = makeTmp();
  const deckPath = writeValidDeck(dir);
  const planPath = path.join(dir, 'plan.json');
  const outPath = path.join(dir, 'deck.pptx');

  const planRes = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(planRes.code, 0, planRes.stderr);
  const buildRes = runCli(['build', '--plan', planPath, '--out', outPath]);
  assert.equal(buildRes.code, 0, buildRes.stderr);

  const okRes = runCli(['check', '--file', outPath]);
  assert.equal(okRes.code, 0);
  assert.equal(okRes.stderr, '');
  assert.deepEqual(JSON.parse(okRes.stdout), { ok: true });

  const brokenPath = path.join(dir, 'broken.pptx');
  fs.writeFileSync(brokenPath, 'garbage');
  assertError(runCli(['check', '--file', brokenPath]), 'INVALID_PPTX');

  assertError(runCli(['check', '--file', path.join(dir, 'missing.pptx')]), 'READ_ERROR');
  assertError(runCli(['check', '--file', outPath, '--x', 'a']), 'USAGE');
  assertError(runCli(['check']), 'USAGE');
});

const SVG_DECK =
  '<section><h2>Иллюстрация</h2>' +
  '<svg viewBox="0 0 10 10" aria-label="Схема"><rect x="0" y="0" width="2" height="2"/></svg>' +
  '<p class="lead">Мысль</p></section>';

test('plan: visual svg present in json plan', () => {
  const dir = makeTmp();
  const deckPath = path.join(dir, 'deck.html');
  const planPath = path.join(dir, 'plan.json');
  fs.writeFileSync(deckPath, SVG_DECK);

  const res = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');

  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  assert.equal(plan.slides[0].blocks[0].type, 'visual');
  assert.equal(typeof plan.slides[0].blocks[0].svg, 'string');
  assert.ok(plan.slides[0].blocks[0].svg.includes('<svg viewBox="0 0 10 10"'));
});

test('build: plan with svg builds and check accepts', () => {
  const dir = makeTmp();
  const deckPath = path.join(dir, 'deck.html');
  const planPath = path.join(dir, 'plan.json');
  const outPath = path.join(dir, 'deck.pptx');
  fs.writeFileSync(deckPath, SVG_DECK);

  const planRes = runCli(['plan', '--deck', deckPath, '--out', planPath]);
  assert.equal(planRes.code, 0, planRes.stderr);

  const buildRes = runCli(['build', '--plan', planPath, '--out', outPath]);
  assert.equal(buildRes.code, 0, buildRes.stderr);
  assert.equal(buildRes.stderr, '');
  assert.deepEqual(JSON.parse(buildRes.stdout), { ok: true, out: outPath, slides: 1 });

  const checkRes = runCli(['check', '--file', outPath]);
  assert.equal(checkRes.code, 0, checkRes.stderr);
  assert.equal(checkRes.stderr, '');
  assert.deepEqual(JSON.parse(checkRes.stdout), { ok: true });
});
