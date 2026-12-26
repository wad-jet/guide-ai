'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'guide-models.cjs');
const REPO_ROOT = path.resolve(__dirname, '../../../..');
const REAL_CONFIG = path.join(REPO_ROOT, '.opencode', 'opencode.json');
const REAL_CONFIG_FREE = path.join(REPO_ROOT, '.opencode', 'opencode.free.json');
const REAL_SLIDES_DIR = path.join(REPO_ROOT, '.slides');

const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guide-models-')));
  tempDirs.push(dir);
  return dir;
}

function makeFakeOpencode(dir, body) {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, 'opencode');
  fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.chmodSync(bin, 0o755);
  return bin;
}

function writeConfig(dir, value, name = 'opencode.json') {
  const file = path.join(dir, name);
  const content = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function run(args, opts = {}) {
  const env = { ...process.env };
  delete env.GUIDE_MODELS_CONFIG;
  delete env.GUIDE_OPENCODE_BIN;
  const fullArgs = [];
  if (opts.config) {
    if (opts.useFlag !== false) fullArgs.push('--config', opts.config);
    else env.GUIDE_MODELS_CONFIG = opts.config;
  }
  if (opts.fake) env.GUIDE_OPENCODE_BIN = opts.fake;
  if (opts.env) Object.assign(env, opts.env);
  fullArgs.push(...args);
  return spawnSync(process.execPath, [SCRIPT, ...fullArgs], { encoding: 'utf8', env });
}

function expectError(res, code) {
  assert.equal(res.status, 1, `expected exit 1, got ${res.status}; stdout=${res.stdout} stderr=${res.stderr}`);
  assert.deepEqual(JSON.parse(res.stderr), { error: code });
  assert.equal(res.stdout, '');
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

test('list parses lines, ignores junk, dedupes preserving order', () => {
  const dir = makeTmp();
  const fake = makeFakeOpencode(
    dir,
    "printf '%s\\n' 'anthropic/claude-sonnet' ' nano-gpt/anthropic/claude-opus-4.5 ' '' 'bad line' 'anthropic/claude-sonnet' 'nano-gpt/anthropic/claude-opus-4.5'"
  );
  const res = run(['list'], { fake });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(res.stdout.split('\n').filter(Boolean), [
    'anthropic/claude-sonnet',
    'nano-gpt/anthropic/claude-opus-4.5',
  ]);
  assert.equal(res.stdout.endsWith('\n'), true);
});

test('list uses env GUIDE_MODELS_CONFIG and GUIDE_OPENCODE_BIN', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {});
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m'");
  const res = run(['current'], { config, useFlag: false, fake });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), {
    config: path.resolve(config),
    agents: { 'slide-designer': null, 'slide-charts': null, 'slide-images': null },
  });
});

test('list CLI failure and empty output produce MODELS_UNAVAILABLE', () => {
  const dir = makeTmp();
  const failing = makeFakeOpencode(dir, 'exit 1');
  expectError(run(['list'], { fake: failing }), 'MODELS_UNAVAILABLE');

  const other = makeTmp();
  const empty = makeFakeOpencode(other, ':');
  expectError(run(['list'], { fake: empty }), 'MODELS_UNAVAILABLE');

  const junkOnly = makeFakeOpencode(makeTmp(), "printf '%s\\n' 'bad line' 'no-slash'");
  expectError(run(['list'], { fake: junkOnly }), 'MODELS_UNAVAILABLE');

  expectError(
    run(['list'], { fake: path.join(dir, 'missing-bin'), env: { GUIDE_OPENCODE_BIN: path.join(dir, 'missing-bin') } }),
    'MODELS_UNAVAILABLE'
  );
  expectError(run(['list'], { fake: path.join(dir, 'missing-bin') }), 'MODELS_UNAVAILABLE');
});

test('current reads agent models and prints null for unset', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {
    model: 'top/secret',
    theme: 'dark',
    agents: {
      'slide-designer': { model: 'p/m', temperature: 0.2 },
      'slide-charts': {},
      other: { model: 'x/y' },
    },
  });
  const res = run(['current'], { config });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out, {
    config: path.resolve(config),
    agents: {
      'slide-designer': 'p/m',
      'slide-charts': null,
      'slide-images': null,
    },
  });
  assert.equal(res.stdout.includes('secret'), false);
  assert.equal(res.stdout.includes('other'), false);
});

test('current errors on missing and invalid config', () => {
  const dir = makeTmp();
  expectError(run(['current'], { config: path.join(dir, 'missing.json') }), 'CONFIG_NOT_FOUND');

  const broken = writeConfig(dir, '{not json', 'broken.json');
  expectError(run(['current'], { config: broken }), 'CONFIG_INVALID');

  const arr = writeConfig(dir, '[]', 'array.json');
  expectError(run(['current'], { config: arr }), 'CONFIG_INVALID');

  const nul = writeConfig(dir, 'null', 'null.json');
  expectError(run(['current'], { config: nul }), 'CONFIG_INVALID');

  const str = writeConfig(dir, '"str"', 'string.json');
  expectError(run(['current'], { config: str }), 'CONFIG_INVALID');
});

test('set --force preserves other keys, agents and sibling fields', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {
    model: 'keep/top',
    theme: 'dark',
    agents: {
      haiku: { model: 'h/m', temperature: 0.1 },
      'slide-designer': { temperature: 0.2 },
    },
  });
  const before = fs.readFileSync(config, 'utf8');
  const res = run(['set', 'slide-designer', 'p/m', '--force'], { config });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, agent: 'slide-designer', model: 'p/m' });
  assert.notEqual(fs.readFileSync(config, 'utf8'), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')), {
    model: 'keep/top',
    theme: 'dark',
    agents: {
      haiku: { model: 'h/m', temperature: 0.1 },
      'slide-designer': { temperature: 0.2, model: 'p/m' },
    },
  });
});

test('set validates agent and model ids', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {});
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m' 'p/m#high' 'p/m:thinking'");
  const original = fs.readFileSync(config, 'utf8');

  expectError(run(['set', 'nobody', 'p/m', '--force'], { config }), 'UNKNOWN_AGENT');
  expectError(run(['set', 'nobody', 'p/m'], { config, fake }), 'UNKNOWN_AGENT');
  expectError(run(['set', 'slide-designer', 'p/m with space', '--force'], { config }), 'INVALID_MODEL');
  expectError(run(['set', 'slide-designer', ' p/m', '--force'], { config }), 'INVALID_MODEL');
  expectError(run(['set', 'slide-designer', '', '--force'], { config }), 'INVALID_MODEL');
  expectError(run(['set', 'slide-designer', '-bad', '--force'], { config }), 'USAGE');
  expectError(run(['set', 'slide-designer', 'p/m\n', '--force'], { config }), 'INVALID_MODEL');
  expectError(run(['set', 'slide-designer', 'p/m\nextra', '--force'], { config }), 'INVALID_MODEL');
  assert.equal(fs.readFileSync(config, 'utf8'), original);

  const a = run(['set', 'slide-designer', 'p/m#high', '--force'], { config });
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(JSON.parse(a.stdout), { ok: true, agent: 'slide-designer', model: 'p/m#high' });

  const b = run(['set', 'slide-charts', 'p/m:thinking', '--force'], { config });
  assert.equal(b.status, 0, b.stderr);
  assert.deepEqual(JSON.parse(b.stdout), { ok: true, agent: 'slide-charts', model: 'p/m:thinking' });

  const c = run(['set', 'slide-images', 'nano-gpt/anthropic/claude-opus-4.5', '--force'], { config });
  assert.equal(c.status, 0, c.stderr);
  assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).agents['slide-images'].model, 'nano-gpt/anthropic/claude-opus-4.5');
});

test('set without --force checks model list', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {});
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m' 'p/other'");
  const original = fs.readFileSync(config, 'utf8');

  expectError(run(['set', 'slide-designer', 'not/in-list'], { config, fake }), 'MODEL_NOT_FOUND');
  assert.equal(fs.readFileSync(config, 'utf8'), original);

  const ok = run(['set', 'slide-designer', 'p/m'], { config, fake });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), { ok: true, agent: 'slide-designer', model: 'p/m' });
  assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).agents['slide-designer'].model, 'p/m');

  // CLI unavailable without --force
  const failing = makeFakeOpencode(makeTmp(), 'exit 1');
  expectError(run(['set', 'slide-charts', 'p/m'], { config, fake: failing }), 'MODELS_UNAVAILABLE');
});

test('set creates agents section and formats with 2 spaces plus trailing newline', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, '{"model":"keep","theme":"dark"}');
  fs.chmodSync(config, 0o640);

  const res = run(['set', 'slide-images', 'p/m', '--force'], { config });
  assert.equal(res.status, 0, res.stderr);
  const raw = fs.readFileSync(config, 'utf8');
  const expected = { model: 'keep', theme: 'dark', agents: { 'slide-images': { model: 'p/m' } } };
  assert.equal(raw, JSON.stringify(expected, null, 2) + '\n');
  assert.equal(fs.statSync(config).mode & 0o777, 0o640);

  // creates agent entry inside existing agents without model
  const dir2 = makeTmp();
  const config2 = writeConfig(dir2, { agents: { 'slide-designer': { temperature: 0.5 } } });
  const res2 = run(['set', 'slide-designer', 'p/m', '--force'], { config: config2 });
  assert.equal(res2.status, 0, res2.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(config2, 'utf8')), {
    agents: { 'slide-designer': { temperature: 0.5, model: 'p/m' } },
  });

  // invalid agents shape is rejected, file not rewritten
  const dir3 = makeTmp();
  const config3 = writeConfig(dir3, { agents: [] });
  const before3 = fs.readFileSync(config3, 'utf8');
  expectError(run(['set', 'slide-designer', 'p/m', '--force'], { config: config3 }), 'CONFIG_INVALID');
  assert.equal(fs.readFileSync(config3, 'utf8'), before3);
});

test('set errors on missing/invalid config without writing', () => {
  const dir = makeTmp();
  expectError(run(['set', 'slide-designer', 'p/m', '--force'], { config: path.join(dir, 'missing.json') }), 'CONFIG_NOT_FOUND');
  const broken = writeConfig(dir, '{broken', 'broken.json');
  expectError(run(['set', 'slide-designer', 'p/m', '--force'], { config: broken }), 'CONFIG_INVALID');
  assert.equal(fs.readFileSync(broken, 'utf8'), '{broken');
  const arr = writeConfig(dir, '[]', 'arr.json');
  expectError(run(['set', 'slide-designer', 'p/m', '--force'], { config: arr }), 'CONFIG_INVALID');
  assert.equal(fs.readFileSync(arr, 'utf8'), '[]');
});

test('unset removes only model and is idempotent without writing', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {
    model: 'keep',
    agents: {
      'slide-designer': { model: 'p/m', temperature: 0.2 },
      'slide-charts': { model: 'c/m', temperature: 0.3 },
      haiku: { model: 'h/m' },
    },
  });

  const res = run(['unset', 'slide-designer'], { config });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, agent: 'slide-designer', model: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')), {
    model: 'keep',
    agents: {
      'slide-designer': { temperature: 0.2 },
      'slide-charts': { model: 'c/m', temperature: 0.3 },
      haiku: { model: 'h/m' },
    },
  });

  const contentBefore = fs.readFileSync(config, 'utf8');
  const statBefore = fs.statSync(config);
  const again = run(['unset', 'slide-designer'], { config });
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout), { ok: true, agent: 'slide-designer', model: null });
  assert.equal(fs.readFileSync(config, 'utf8'), contentBefore);
  const statAfter = fs.statSync(config);
  assert.equal(statAfter.ino, statBefore.ino);
  assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);

  // missing agent / agents section is idempotent and does not write
  const dir2 = makeTmp();
  const config2 = writeConfig(dir2, { model: 'keep' });
  const before2 = fs.readFileSync(config2, 'utf8');
  const res2 = run(['unset', 'slide-images'], { config: config2 });
  assert.equal(res2.status, 0, res2.stderr);
  assert.deepEqual(JSON.parse(res2.stdout), { ok: true, agent: 'slide-images', model: null });
  assert.equal(fs.readFileSync(config2, 'utf8'), before2);
});

test('unset validates agent and config', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, { agents: { 'slide-designer': { model: 'p/m' } } });
  const before = fs.readFileSync(config, 'utf8');
  expectError(run(['unset', 'unknown'], { config }), 'UNKNOWN_AGENT');
  assert.equal(fs.readFileSync(config, 'utf8'), before);

  expectError(run(['unset', 'slide-designer'], { config: path.join(dir, 'missing.json') }), 'CONFIG_NOT_FOUND');
  const broken = writeConfig(dir, '{nope', 'broken.json');
  expectError(run(['unset', 'slide-designer'], { config: broken }), 'CONFIG_INVALID');
  assert.equal(fs.readFileSync(broken, 'utf8'), '{nope');
});

test('usage errors', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {});
  expectError(run([], { config }), 'USAGE');
  expectError(run(['bogus'], { config }), 'USAGE');
  expectError(run(['list', 'extra'], { config }), 'USAGE');
  expectError(run(['current', 'extra'], { config }), 'USAGE');
  expectError(run(['set'], { config }), 'USAGE');
  expectError(run(['set', 'slide-designer'], { config }), 'USAGE');
  expectError(run(['set', 'slide-designer', 'p/m', 'extra'], { config }), 'USAGE');
  expectError(run(['set', 'slide-designer', 'p/m', 'extra', 'more'], { config }), 'USAGE');
  expectError(run(['unset'], { config }), 'USAGE');
  expectError(run(['unset', 'slide-designer', 'extra'], { config }), 'USAGE');
  expectError(run(['--bogus', 'list'], { config }), 'USAGE');
  expectError(run(['--config'], {}), 'USAGE');
  expectError(run(['--opencode-bin'], {}), 'USAGE');
  expectError(run(['list', '--config', config, '--what'], { fake: makeFakeOpencode(dir, ':') }), 'USAGE');
});

test('errors never corrupt config and never leak content or raw CLI output', () => {
  const dir = makeTmp();
  const config = writeConfig(dir, {
    secret: 'TOP-SECRET-VALUE',
    agents: { 'slide-designer': { model: 'old/m' } },
  });
  const before = fs.readFileSync(config, 'utf8');
  const fakeJunk = makeFakeOpencode(
    makeTmp(),
    "printf '%s\\n' 'LEAK-CLI-OUTPUT' 'p/m'; exit 3"
  );

  const res = run(['set', 'slide-designer', 'p/m'], { config, fake: fakeJunk });
  expectError(res, 'MODELS_UNAVAILABLE');
  assert.equal(fs.readFileSync(config, 'utf8'), before);
  assert.equal(res.stderr.includes('LEAK-CLI-OUTPUT'), false);
  assert.equal(res.stdout.includes('TOP-SECRET-VALUE'), false);

  const err = run(['set', 'slide-designer', 'bad model', '--force'], { config });
  expectError(err, 'INVALID_MODEL');
  assert.equal(err.stderr.includes('TOP-SECRET-VALUE'), false);
  assert.equal(fs.readFileSync(config, 'utf8'), before);

  const t = run(['current'], { config });
  assert.equal(t.status, 0);
  assert.equal(t.stdout.includes('TOP-SECRET-VALUE'), false);
});

test('repository example config has no placeholder models and current reports nulls', () => {
  const examplePath = path.join(REPO_ROOT, 'guide', 'opencode.example.json');
  const example = JSON.parse(fs.readFileSync(examplePath, 'utf8'));
  for (const id of ['slide-designer', 'slide-charts', 'slide-images']) {
    assert.ok(example.agents && typeof example.agents === 'object', 'example has agents object');
    assert.ok(Object.prototype.hasOwnProperty.call(example.agents, id), `example agents.${id}`);
    assert.equal(
      Object.prototype.hasOwnProperty.call(example.agents[id], 'model'),
      false,
      `example agents.${id} must not define a placeholder model`
    );
  }

  const dir = makeTmp();
  const config = path.join(dir, 'opencode.json');
  fs.copyFileSync(examplePath, config);
  const res = run(['current'], { config });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), {
    config: path.resolve(config),
    agents: { 'slide-designer': null, 'slide-charts': null, 'slide-images': null },
  });
});

test('does not touch real repository config files', () => {
  function snapshot(file) {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
  }
  const realBefore = snapshot(REAL_CONFIG);
  const freeBefore = snapshot(REAL_CONFIG_FREE);
  const slidesBefore = (() => {
    try {
      return fs.readdirSync(REAL_SLIDES_DIR).join(',');
    } catch {
      return null;
    }
  })();

  const dir = makeTmp();
  const config = writeConfig(dir, {});
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m'");
  const res = run(['set', 'slide-designer', 'p/m'], { config, fake });
  assert.equal(res.status, 0, res.stderr);

  assert.equal(snapshot(REAL_CONFIG), realBefore);
  assert.equal(snapshot(REAL_CONFIG_FREE), freeBefore);
  const slidesAfter = (() => {
    try {
      return fs.readdirSync(REAL_SLIDES_DIR).join(',');
    } catch {
      return null;
    }
  })();
  assert.equal(slidesAfter, slidesBefore);
});

test('default config resolves relative to install dir, source tree gives CONFIG_NOT_FOUND', () => {
  const dir = makeTmp();
  const install = path.join(dir, 'install');
  const scripts = path.join(install, 'skills', 'slides', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(scripts, 'guide-models.cjs'));
  const cfg = writeConfig(install, { agents: { 'slide-designer': { model: 'p/m' } } });
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m'");
  const env = { ...process.env, GUIDE_OPENCODE_BIN: fake };
  delete env.GUIDE_MODELS_CONFIG;
  const ok = spawnSync(process.execPath, [path.join(scripts, 'guide-models.cjs'), 'current'], {
    encoding: 'utf8',
    cwd: dir,
    env,
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), {
    config: path.resolve(cfg),
    agents: { 'slide-designer': 'p/m', 'slide-charts': null, 'slide-images': null },
  });
  const src = spawnSync(process.execPath, [SCRIPT, 'current'], { encoding: 'utf8', env });
  expectError(src, 'CONFIG_NOT_FOUND');
});
