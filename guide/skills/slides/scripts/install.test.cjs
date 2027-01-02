'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const INSTALL = path.join(ROOT, 'guide-install.sh');
const UPDATE = path.join(ROOT, 'guide-update.sh');

const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-install-')));
  tempDirs.push(dir);
  return dir;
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

function makeEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.XDG_CONFIG_HOME;
  delete env.HOME;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function runInstall(args, { cwd, env } = {}) {
  const res = spawnSync('bash', [INSTALL, ...args], {
    encoding: 'utf8',
    cwd,
    env,
  });
  if (res.error) throw res.error;
  return res;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

function hashTree(dir) {
  return listFiles(dir).map((rel) => {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, rel)))
      .digest('hex');
    return `${rel} ${hash}`;
  });
}

function runUpdate(args, { script = UPDATE, cwd, env } = {}) {
  const res = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    cwd,
    env,
  });
  if (res.error) throw res.error;
  return res;
}

function runGit(args, { cwd, env } = {}) {
  const res = spawnSync('git', args, { encoding: 'utf8', cwd, env });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr}`);
  }
  return res;
}

function makeGitFixture() {
  const base = makeTmp();
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = makeEnv({ HOME: home, GIT_CONFIG_NOSYSTEM: '1' });
  const git = (args, cwd) => runGit(args, { cwd, env });
  const src = path.join(base, 'src');
  const remote = path.join(base, 'remote.git');
  const clone = path.join(base, 'clone');

  fs.mkdirSync(src, { recursive: true });
  fs.cpSync(path.join(ROOT, 'guide'), path.join(src, 'guide'), { recursive: true });
  for (const script of ['guide-install.sh', 'guide-update.sh']) {
    const dst = path.join(src, script);
    fs.copyFileSync(path.join(ROOT, script), dst);
    fs.chmodSync(dst, 0o755);
  }
  git(['init', '-q'], src);
  git(['config', 'user.email', 'test@example.com'], src);
  git(['config', 'user.name', 'Test'], src);
  git(['add', '-A'], src);
  git(['commit', '-qm', 'init'], src);
  const branch = git(['symbolic-ref', '--short', 'HEAD'], src).stdout.trim();

  git(['init', '-q', '--bare', remote], base);
  git(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], remote);
  git(['remote', 'add', 'origin', remote], src);
  git(['push', '-q', '-u', 'origin', `HEAD:${branch}`], src);
  git(['clone', '-q', remote, clone], base);
  git(['config', 'user.email', 'test@example.com'], clone);
  git(['config', 'user.name', 'Test'], clone);

  const marker = `UPDATE_MARKER_${crypto.randomBytes(4).toString('hex')}`;
  fs.appendFileSync(path.join(src, 'guide/agents/guide.md'), `\n<!-- ${marker} -->\n`);
  git(['add', '-A'], src);
  git(['commit', '-qm', 'update marker'], src);
  git(['push', '-q', 'origin', `HEAD:${branch}`], src);

  return { base, home, env, git, src, remote, clone, branch, marker };
}

test('local install copies agents, commands, skill, example; excludes test files', () => {
  const tmp = makeTmp();
  const res = runInstall([], {
    cwd: tmp,
    env: makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') }),
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.equal(res.stderr, '');
  const target = path.join(tmp, '.opencode');
  assert.ok(res.stdout.includes(target), `stdout should print target: ${res.stdout}`);
  assert.match(res.stdout, /Installed Guide \S+ \(\d+ file\(s\) into /);

  for (const rel of [
    'agents/guide.md',
    'agents/slide-designer.md',
    'agents/slide-charts.md',
    'agents/slide-images.md',
    'commands/guide-models.md',
    'commands/guide-test-agents.md',
    'skills/slides/SKILL.md',
    'skills/slides/scripts/server.cjs',
    'skills/slides/scripts/guide-models.cjs',
    'skills/slides/scripts/start.sh',
    'skills/slides/scripts/stop.sh',
    'skills/slides/scripts/template.html',
    'opencode.example.json',
  ]) {
    assert.ok(fs.existsSync(path.join(target, rel)), `missing ${rel}`);
  }

  const installed = listFiles(target);
  assert.equal(
    installed.some((rel) => rel.endsWith('.test.cjs')),
    false,
    `test files must be excluded: ${installed.join(', ')}`,
  );
  assert.equal(fs.existsSync(path.join(target, 'opencode.json')), false);
});

test('local install renders token to .opencode and quotes commands', () => {
  const tmp = makeTmp();
  const res = runInstall([], {
    cwd: tmp,
    env: makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') }),
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const guide = fs.readFileSync(path.join(tmp, '.opencode/agents/guide.md'), 'utf8');
  assert.ok(guide.includes('".opencode/skills/slides/scripts/start.sh"'));
  assert.equal(guide.includes('{{OPENCODE_DIR}}'), false);
  for (const rel of [
    'agents/guide.md',
    'agents/slide-designer.md',
    'agents/slide-charts.md',
    'agents/slide-images.md',
    'commands/guide-models.md',
    'commands/guide-test-agents.md',
    'skills/slides/SKILL.md',
  ]) {
    const text = fs.readFileSync(path.join(tmp, '.opencode', rel), 'utf8');
    assert.equal(text.includes('{{OPENCODE_DIR}}'), false, `${rel} still has token`);
  }
});

test('global install respects absolute XDG_CONFIG_HOME incl. space', () => {
  const tmp = makeTmp();
  const xdg = path.join(tmp, 'Library', 'Application Support');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(xdg, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const sourceBefore = fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8');
  const res = runInstall(['--global'], {
    cwd: tmp,
    env: makeEnv({ HOME: home, XDG_CONFIG_HOME: xdg }),
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const target = path.join(xdg, 'opencode');
  assert.ok(res.stdout.includes(target), `stdout should print target: ${res.stdout}`);
  assert.ok(fs.existsSync(path.join(target, 'agents/guide.md')));
  assert.ok(fs.existsSync(path.join(target, 'skills/slides/scripts/start.sh')));
  const guide = fs.readFileSync(path.join(target, 'agents/guide.md'), 'utf8');
  assert.ok(guide.includes(`"${target}/skills/slides/scripts/start.sh"`));
  assert.equal(guide.includes('{{OPENCODE_DIR}}'), false);
  assert.equal(
    fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8'),
    sourceBefore,
    'source token must remain',
  );
  assert.ok(sourceBefore.includes('{{OPENCODE_DIR}}'));
  assert.equal(fs.existsSync(path.join(target, 'opencode.json')), false);
  assert.equal(fs.existsSync(path.join(home, '.config/opencode')), false);
});

test('global install falls back to HOME/.config/opencode', () => {
  const tmp = makeTmp();
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const res = runInstall(['--global'], { cwd: tmp, env: makeEnv({ HOME: home }) });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const target = path.join(home, '.config/opencode');
  assert.ok(res.stdout.includes(target));
  assert.ok(fs.existsSync(path.join(target, 'agents/guide.md')));
  assert.ok(fs.existsSync(path.join(target, 'skills/slides/scripts/server.cjs')));
  assert.ok(fs.existsSync(path.join(target, 'opencode.example.json')));
});

test('global install validates env', () => {
  const tmp = makeTmp();
  const noEnv = runInstall(['--global'], { cwd: tmp, env: makeEnv({}) });
  assert.notEqual(noEnv.status, 0);
  assert.ok(noEnv.stderr.trim().length > 0, 'stderr should explain missing env');
  assert.equal(noEnv.stderr.includes('unbound variable'), false);
  assert.equal(fs.existsSync(path.join(tmp, '.opencode')), false);

  const relative = runInstall(['--global'], {
    cwd: tmp,
    env: makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: 'relative/config' }),
  });
  assert.notEqual(relative.status, 0);
  assert.match(relative.stderr, /XDG_CONFIG_HOME/);
  assert.equal(relative.stderr.includes('unbound variable'), false);
  assert.equal(fs.existsSync(path.join(tmp, 'home/.config/opencode')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'relative')), false);
});

test('install fails clearly when guide/skills/slides is missing', () => {
  const repo = makeTmp();
  fs.mkdirSync(path.join(repo, 'guide'), { recursive: true });
  const script = path.join(repo, 'guide-install.sh');
  fs.copyFileSync(INSTALL, script);
  fs.chmodSync(script, 0o755);
  const caller = makeTmp();
  const res = spawnSync('bash', [script], {
    encoding: 'utf8',
    cwd: caller,
    env: makeEnv({ HOME: path.join(caller, 'home'), XDG_CONFIG_HOME: path.join(caller, 'xdg') }),
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /guide\/skills\/slides directory not found/);
  assert.equal(res.stderr.includes('unbound variable'), false);
  assert.equal(fs.existsSync(path.join(caller, '.opencode')), false);
});

test('existing opencode.json and foreign files are never overwritten/deleted', () => {
  const tmp = makeTmp();
  const home = path.join(tmp, 'home');
  const xdg = path.join(tmp, 'xdg');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(xdg, { recursive: true });
  const localTarget = path.join(tmp, '.opencode');
  fs.mkdirSync(path.join(localTarget, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(localTarget, 'opencode.json'), '{"sentinel":true}\n');
  fs.writeFileSync(path.join(localTarget, 'agents/custom.md'), 'sentinel\n');

  const local = runInstall([], { cwd: tmp, env: makeEnv({ HOME: home, XDG_CONFIG_HOME: xdg }) });
  assert.equal(local.status, 0, `stderr: ${local.stderr}`);
  assert.equal(
    fs.readFileSync(path.join(localTarget, 'opencode.json'), 'utf8'),
    '{"sentinel":true}\n',
  );
  assert.equal(fs.readFileSync(path.join(localTarget, 'agents/custom.md'), 'utf8'), 'sentinel\n');

  const globalTarget = path.join(xdg, 'opencode');
  fs.mkdirSync(globalTarget, { recursive: true });
  fs.writeFileSync(path.join(globalTarget, 'opencode.json'), '{"globalSentinel":true}\n');
  fs.writeFileSync(path.join(globalTarget, 'foreign.txt'), 'foreign\n');
  const globalRes = runInstall(['--global'], {
    cwd: tmp,
    env: makeEnv({ HOME: home, XDG_CONFIG_HOME: xdg }),
  });
  assert.equal(globalRes.status, 0, `stderr: ${globalRes.stderr}`);
  assert.equal(
    fs.readFileSync(path.join(globalTarget, 'opencode.json'), 'utf8'),
    '{"globalSentinel":true}\n',
  );
  assert.equal(fs.readFileSync(path.join(globalTarget, 'foreign.txt'), 'utf8'), 'foreign\n');
});

test('scripts are executable; reinstall is idempotent', () => {
  const tmp = makeTmp();
  const env = makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') });
  const first = runInstall([], { cwd: tmp, env });
  assert.equal(first.status, 0, `stderr: ${first.stderr}`);
  const target = path.join(tmp, '.opencode');
  const start = path.join(target, 'skills/slides/scripts/start.sh');
  const stop = path.join(target, 'skills/slides/scripts/stop.sh');
  assert.notEqual(fs.statSync(start).mode & 0o111, 0);
  assert.notEqual(fs.statSync(stop).mode & 0o111, 0);

  const firstList = listFiles(target);
  const firstHashes = hashTree(target);
  const second = runInstall([], { cwd: tmp, env });
  assert.equal(second.status, 0, `stderr: ${second.stderr}`);
  assert.deepEqual(listFiles(target), firstList);
  assert.deepEqual(hashTree(target), firstHashes);
  assert.notEqual(fs.statSync(start).mode & 0o111, 0);
  assert.notEqual(fs.statSync(stop).mode & 0o111, 0);
});

test('--help exits 0; unknown flag fails', () => {
  const tmp = makeTmp();
  const env = makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') });
  const help = runInstall(['--help'], { cwd: tmp, env });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('--global'));

  const bogus = runInstall(['--bogus'], { cwd: tmp, env });
  assert.notEqual(bogus.status, 0);
  assert.ok(bogus.stderr.trim().length > 0);
  assert.equal(fs.existsSync(path.join(tmp, '.opencode')), false);
});

test('install script is bash 3.2 compatible', () => {
  const text = fs.readFileSync(INSTALL, 'utf8');
  assert.ok(text.startsWith('#!/usr/bin/env bash\n'), 'shebang');
  assert.match(text, /^set -u$/m, 'set -u');
  const bash4Patterns = [
    [/\bdeclare\s+-[a-zA-Z]*[AAn]/, 'associative array / nameref declare'],
    [/\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)\}/, 'case modification expansion'],
    [/\$\{[A-Za-z_][A-Za-z0-9_]*@[A-Za-z]\}/, 'parameter transformation'],
    [/\b(mapfile|readarray)\b/, 'mapfile/readarray'],
    [/\blocal\s+-[a-zA-Z]*n\b/, 'local -n nameref'],
    [/\bwait\s+-n\b/, 'wait -n'],
    [/&>/, '&> redirection'],
    [/\|&/, '|& pipe'],
  ];
  for (const [pattern, label] of bash4Patterns) {
    assert.equal(pattern.test(text), false, `guide-install.sh uses Bash 4-only ${label}`);
  }
});

test('update pulls and reinstalls', () => {
  const fx = makeGitFixture();
  const env = makeEnv({
    HOME: path.join(fx.base, 'home'),
    XDG_CONFIG_HOME: path.join(fx.base, 'xdg'),
  });
  const before = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  const res = runUpdate([], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: fx.clone,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const after = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  assert.notEqual(after, before, 'clone HEAD should advance after pull');
  const pulled = fs.readFileSync(path.join(fx.clone, 'guide/agents/guide.md'), 'utf8');
  assert.ok(pulled.includes(fx.marker), 'pull should fetch marker into clone');
  const installed = fs.readFileSync(path.join(fx.clone, '.opencode/agents/guide.md'), 'utf8');
  assert.ok(installed.includes(fx.marker), 'installed guide.md should contain pulled marker');
  assert.equal(installed.includes('{{OPENCODE_DIR}}'), false);
});

test('update local target is caller cwd, pull happens in repo dir', () => {
  const fx = makeGitFixture();
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const before = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  const res = runUpdate([], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const after = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  assert.notEqual(after, before, 'pull should run in script repo dir');
  const installed = fs.readFileSync(path.join(caller, '.opencode/agents/guide.md'), 'utf8');
  assert.ok(installed.includes(fx.marker));
  assert.equal(
    fs.existsSync(path.join(fx.clone, '.opencode')),
    false,
    'must not install into repo dir when cwd differs',
  );
});

test('update pulls in a git worktree where .git is a file', () => {
  const fx = makeGitFixture();
  const wt = path.join(fx.base, 'wt');
  fx.git(['worktree', 'add', '-q', '-b', 'wt-branch', wt, 'HEAD'], fx.clone);
  fx.git(['branch', '--set-upstream-to', `origin/${fx.branch}`, 'wt-branch'], wt);
  assert.equal(
    fs.statSync(path.join(wt, '.git')).isFile(),
    true,
    '.git should be a file in a linked worktree',
  );
  const before = fx.git(['rev-parse', 'HEAD'], wt).stdout.trim();
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const res = runUpdate([], {
    script: path.join(wt, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.equal(res.stderr.includes('unbound variable'), false);
  const after = fx.git(['rev-parse', 'HEAD'], wt).stdout.trim();
  assert.notEqual(after, before, 'worktree HEAD should advance after pull');
  const installed = fs.readFileSync(path.join(caller, '.opencode/agents/guide.md'), 'utf8');
  assert.ok(installed.includes(fx.marker), 'installed guide.md should contain pulled marker');
});

test('update refuses dirty worktree and leaves install unchanged', () => {
  const fx = makeGitFixture();
  fs.appendFileSync(path.join(fx.clone, 'guide/agents/guide.md'), '\nlocal uncommitted edit\n');
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const headBefore = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();

  const fresh = runUpdate([], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.stderr, /dirty|uncommitted/i);
  assert.equal(fresh.stderr.includes('unbound variable'), false);
  assert.equal(fs.existsSync(path.join(caller, '.opencode')), false);

  const existing = makeTmp();
  const target = path.join(existing, '.opencode');
  fs.mkdirSync(path.join(target, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(target, 'agents/guide.md'), 'sentinel\n');
  fs.writeFileSync(path.join(target, 'opencode.json'), '{"sentinel":true}\n');
  const before = hashTree(target);
  const second = runUpdate([], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: existing,
    env,
  });
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /dirty|uncommitted/i);
  assert.deepEqual(hashTree(target), before);
  assert.equal(fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim(), headBefore);
});

test('update --no-pull skips git pull', () => {
  const fx = makeGitFixture();
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const headBefore = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  const res = runUpdate(['--no-pull'], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.equal(
    fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim(),
    headBefore,
    'HEAD must not change with --no-pull',
  );
  const localSource = fs.readFileSync(path.join(fx.clone, 'guide/agents/guide.md'), 'utf8');
  assert.equal(localSource.includes(fx.marker), false);
  const installed = fs.readFileSync(path.join(caller, '.opencode/agents/guide.md'), 'utf8');
  assert.equal(installed, localSource.split('{{OPENCODE_DIR}}').join('.opencode'));
  assert.equal(installed.includes(fx.marker), false);
});

test('update --global installs to global target', () => {
  const fx = makeGitFixture();
  const tmp = makeTmp();
  const xdg = path.join(tmp, 'config');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = makeEnv({ HOME: home, XDG_CONFIG_HOME: xdg });
  const res = runUpdate(['--global'], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: tmp,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const target = path.join(xdg, 'opencode');
  assert.ok(fs.existsSync(path.join(target, 'agents/guide.md')));
  assert.ok(fs.readFileSync(path.join(target, 'agents/guide.md'), 'utf8').includes(fx.marker));
  assert.ok(fs.existsSync(path.join(target, 'skills/slides/scripts/server.cjs')));
  assert.equal(fs.existsSync(path.join(tmp, '.opencode')), false);
});

test('update --help exits 0; unknown flag fails', () => {
  const tmp = makeTmp();
  const env = makeEnv({
    HOME: path.join(tmp, 'home'),
    XDG_CONFIG_HOME: path.join(tmp, 'xdg'),
  });
  const help = runUpdate(['--help'], { cwd: tmp, env });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes('--global'));
  assert.ok(help.stdout.includes('--no-pull'));

  const shortHelp = runUpdate(['-h'], { cwd: tmp, env });
  assert.equal(shortHelp.status, 0);

  const bogus = runUpdate(['--bogus'], { cwd: tmp, env });
  assert.equal(bogus.status, 2);
  assert.ok(bogus.stderr.trim().length > 0);
  assert.equal(fs.existsSync(path.join(tmp, '.opencode')), false);
});

test('update fails when git pull fails and leaves install unchanged', () => {
  const fx = makeGitFixture();
  fs.writeFileSync(path.join(fx.clone, 'local.txt'), 'diverging local commit\n');
  fx.git(['add', '-A'], fx.clone);
  fx.git(['commit', '-qm', 'local divergence'], fx.clone);
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const headBefore = fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim();
  const res = runUpdate([], {
    script: path.join(fx.clone, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /git pull --ff-only failed/);
  assert.equal(res.stderr.includes('unbound variable'), false);
  assert.equal(fs.existsSync(path.join(caller, '.opencode')), false);
  assert.equal(fx.git(['rev-parse', 'HEAD'], fx.clone).stdout.trim(), headBefore);
});

test('update without git directory skips pull and installs', () => {
  const repo = makeTmp();
  fs.cpSync(path.join(ROOT, 'guide'), path.join(repo, 'guide'), { recursive: true });
  for (const script of ['guide-install.sh', 'guide-update.sh']) {
    const dst = path.join(repo, script);
    fs.copyFileSync(path.join(ROOT, script), dst);
    fs.chmodSync(dst, 0o755);
  }
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const res = runUpdate([], {
    script: path.join(repo, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(fs.existsSync(path.join(caller, '.opencode/agents/guide.md')));
});

test('update script is bash 3.2 compatible', () => {
  const text = fs.readFileSync(UPDATE, 'utf8');
  assert.ok(text.startsWith('#!/usr/bin/env bash\n'), 'shebang');
  assert.match(text, /^set -u$/m, 'set -u');
  const bash4Patterns = [
    [/\bdeclare\s+-[a-zA-Z]*[AAn]/, 'associative array / nameref declare'],
    [/\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)\}/, 'case modification expansion'],
    [/\$\{[A-Za-z_][A-Za-z0-9_]*@[A-Za-z]\}/, 'parameter transformation'],
    [/\b(mapfile|readarray)\b/, 'mapfile/readarray'],
    [/\blocal\s+-[a-zA-Z]*n\b/, 'local -n nameref'],
    [/\bwait\s+-n\b/, 'wait -n'],
    [/&>/, '&> redirection'],
    [/\|&/, '|& pipe'],
  ];
  for (const [pattern, label] of bash4Patterns) {
    assert.equal(pattern.test(text), false, `guide-update.sh uses Bash 4-only ${label}`);
  }
});

test('install copies guide-version file with version content', () => {
  const tmp = makeTmp();
  const res = runInstall([], {
    cwd: tmp,
    env: makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') }),
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  const target = path.join(tmp, '.opencode');
  const versionFile = path.join(target, 'guide-version');
  assert.ok(fs.existsSync(versionFile), 'guide-version file must exist in target');
  assert.equal(fs.readFileSync(versionFile, 'utf8'), '1.0.0\n');
});

test('install stdout contains Installed Guide 1.0.0', () => {
  const tmp = makeTmp();
  const res = runInstall([], {
    cwd: tmp,
    env: makeEnv({ HOME: path.join(tmp, 'home'), XDG_CONFIG_HOME: path.join(tmp, 'xdg') }),
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(
    res.stdout.includes('Installed Guide 1.0.0'),
    `stdout should contain "Installed Guide 1.0.0": ${res.stdout}`,
  );
});

function makeNonGitRepo() {
  const repo = makeTmp();
  fs.cpSync(path.join(ROOT, 'guide'), path.join(repo, 'guide'), { recursive: true });
  for (const script of ['guide-install.sh', 'guide-update.sh']) {
    const dst = path.join(repo, script);
    fs.copyFileSync(path.join(ROOT, script), dst);
    fs.chmodSync(dst, 0o755);
  }
  return repo;
}

test('update --no-pull with no installed version prints unknown', () => {
  const repo = makeNonGitRepo();
  const caller = makeTmp();
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const res = runUpdate(['--no-pull'], {
    script: path.join(repo, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(
    res.stdout.includes('Guide: installed version unknown → 1.0.0'),
    `stdout should contain version unknown message: ${res.stdout}`,
  );
});

test('update --no-pull with older installed version prints upgrade', () => {
  const repo = makeNonGitRepo();
  const caller = makeTmp();
  const target = path.join(caller, '.opencode');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'guide-version'), '0.9.0\n');
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const res = runUpdate(['--no-pull'], {
    script: path.join(repo, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(
    res.stdout.includes('Guide: installed 0.9.0 → 1.0.0'),
    `stdout should contain upgrade message: ${res.stdout}`,
  );
});

test('update --no-pull with same installed version prints up to date', () => {
  const repo = makeNonGitRepo();
  const caller = makeTmp();
  const target = path.join(caller, '.opencode');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'guide-version'), '1.0.0\n');
  const env = makeEnv({
    HOME: path.join(caller, 'home'),
    XDG_CONFIG_HOME: path.join(caller, 'xdg'),
  });
  const res = runUpdate(['--no-pull'], {
    script: path.join(repo, 'guide-update.sh'),
    cwd: caller,
    env,
  });
  assert.equal(res.status, 0, `stderr: ${res.stderr}`);
  assert.ok(
    res.stdout.includes('Guide: 1.0.0 (up to date)'),
    `stdout should contain up to date message: ${res.stdout}`,
  );
});
