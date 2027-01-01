'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPTS_DIR = __dirname;
const ROOT = path.resolve(SCRIPTS_DIR, '../../../..');
const START_SH = path.join(SCRIPTS_DIR, 'start.sh');
const STOP_SH = path.join(SCRIPTS_DIR, 'stop.sh');
const SERVER_CJS = path.join(SCRIPTS_DIR, 'server.cjs');

// Confidential topic guard encoded as char codes so no plaintext identifiers
// live in the published source. Keep in sync with docs/superpowers plan snippet.
const CONFIDENTIAL_TOPIC_PATTERN = new RegExp(
  [
    String.fromCharCode(
      0x7a, 0x61, 0x70, 0x75, 0x73, 0x6b, 0x2d,
      0x6d, 0x61, 0x72, 0x6b, 0x65, 0x74, 0x70, 0x6c, 0x65, 0x6a, 0x73, 0x61, 0x2d,
      0x68, 0x65, 0x6e, 0x64, 0x6d, 0x65, 0x6a, 0x64, 0x61
    ),
    String.fromCharCode(0x43c, 0x430, 0x440, 0x43a, 0x435, 0x442, 0x43f, 0x43b, 0x435, 0x439, 0x441),
    String.fromCharCode(0x445, 0x435, 0x43d, 0x434, 0x43c, 0x435, 0x439, 0x434),
  ].join('|'),
  'i'
);

const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-cli-')));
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readOpenLog(openLog) {
  try {
    return fs
      .readFileSync(openLog, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

function makeOpenStub(tmp) {
  const binDir = path.join(tmp, 'bin');
  const openLog = path.join(tmp, 'open.log');
  fs.mkdirSync(binDir, { recursive: true });
  const openPath = path.join(binDir, 'open');
  fs.writeFileSync(
    openPath,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${openLog}'\n`,
    { mode: 0o755 }
  );
  fs.chmodSync(openPath, 0o755);
  return { binDir, openLog };
}

function makeEnv(stub) {
  return {
    ...process.env,
    PATH: `${stub.binDir}:${process.env.PATH}`,
  };
}

function runScript(script, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, ...args], {
      cwd: opts.cwd || ROOT,
      env: opts.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = opts.timeoutMs || 40000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`timeout running ${path.basename(script)} (${args.join(' ')}); stderr=${stderr}`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

function stopDir(dir, env, cwd, extraArgs = []) {
  return runScript(STOP_SH, ['--dir', dir, ...extraArgs], { cwd: cwd || ROOT, env });
}

function killPid(pid, signal = 'SIGKILL') {
  try {
    process.kill(pid, signal);
  } catch {
    // ignore
  }
}

async function waitDead(pid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') return true;
    }
    await sleep(25);
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return Boolean(err && err.code === 'ESRCH');
  }
}

async function waitUntil(check, timeoutMs = 2000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(intervalMs);
  }
  return Boolean(await check());
}

function getHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: '/health', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(body);
          } catch {
            // ignore
          }
          finish({ status: res.statusCode, json, body });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

async function assertHealthDown(port) {
  const down = await waitUntil(async () => (await getHealth(port)) === null, 1500);
  const last = await getHealth(port);
  assert.ok(down && last === null, `expected /health on port ${port} to be unavailable, got ${JSON.stringify(last)}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function spawnServerProcess(serverPath, args, opts = {}) {
  const child = spawn(process.execPath, [serverPath, ...args], {
    cwd: opts.cwd || ROOT,
    env: opts.env || process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const started = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`timeout waiting for server-started; stderr=${stderr}`));
    }, 5000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (settled) return;
      const idx = stdout.indexOf('\n');
      if (idx === -1) return;
      settled = true;
      clearTimeout(timer);
      try {
        resolve(JSON.parse(stdout.slice(0, idx)));
      } catch (err) {
        reject(new Error(`invalid JSON on stdout: ${stdout.slice(0, idx)}`));
      }
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited early (code=${code}, signal=${signal}); stderr=${stderr}`));
    });
  });
  return { child, started };
}

async function terminateChild(child, signal = 'SIGTERM', waitMs = 2000) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
  const exited = await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), waitMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!exited) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

function splitFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(match, 'frontmatter delimiters present');
  return { frontmatter: match[1], body: match[2] };
}

function gitCheckIgnoreStatus(relPath) {
  const res = spawnSync('git', ['check-ignore', '-q', relPath], { cwd: ROOT });
  if (res.error) throw res.error;
  return res.status;
}

function parseSingleJsonLine(stdout) {
  const lines = stdout.split('\n').filter((line) => line.length > 0);
  assert.equal(lines.length, 1, `expected one stdout line, got: ${JSON.stringify(stdout)}`);
  return JSON.parse(lines[0]);
}

function writeInfo(dir, info) {
  const stateDir = path.join(dir, '.server');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'info.json'), JSON.stringify(info), { mode: 0o600 });
  return path.join(stateDir, 'info.json');
}

test('static: skill, agent and gitignore contract', () => {
  const skillPath = path.join(ROOT, 'guide/skills/slides/SKILL.md');
  const guidePath = path.join(ROOT, 'guide/agents/guide.md');
  const skillText = fs.readFileSync(skillPath, 'utf8');
  const guideText = fs.readFileSync(guidePath, 'utf8');

  const skill = splitFrontmatter(skillText);
  assert.match(skill.frontmatter, /^name: slides$/m);
  assert.match(skill.frontmatter, /^description: .*слайд/m);
  const skillBody = skill.body;
  for (const token of [
    'start.sh',
    'start.sh" --open',
    'stop.sh',
    '.slides/<session_id>.html',
    'http://127.0.0.1:<port>/d/<session_id>#<N>',
    '$OPENCODE_SESSION_ID',
    '[a-z0-9-]+',
    '.stats',
    '.bars',
    '.pros-cons',
    '.steps',
    '.lead',
  ]) {
    assert.ok(skillBody.includes(token), `SKILL.md body should include ${token}`);
  }
  assert.match(skillBody, /один слайд\s*[—–-]\s*одна мысль/i);
  assert.match(skillBody, /≤\s*5\s*строк/);
  assert.match(skillBody, /язык[^\n]*обсужден/i);
  assert.match(skillBody, /brainstorming[^\n]*не (используется|предлагается)/i);

  const guide = splitFrontmatter(guideText);
  assert.match(guide.frontmatter, /^mode: primary$/m);
  assert.match(guide.frontmatter, /^description: .*слайд/m);
  const guideBody = guide.body;
  for (const token of [
    'slides',
    'skill',
    'start.sh',
    '.slides/<session_id>.html',
    'http://127.0.0.1:<port>/d/<session_id>#<N>',
    '$OPENCODE_SESSION_ID',
    'без слайдов',
    'brainstorming',
  ]) {
    assert.ok(guideBody.includes(token), `guide.md body should include ${token}`);
  }
  assert.match(guideBody, /коротк/i);

  assert.equal(gitCheckIgnoreStatus('.opencode/skills/slides/SKILL.md'), 0);
  assert.equal(gitCheckIgnoreStatus('guide/skills/slides/SKILL.md'), 1);
  assert.equal(gitCheckIgnoreStatus('.opencode/skills/slides/scripts/server.cjs'), 0);
  assert.equal(gitCheckIgnoreStatus('.opencode/agents/guide.md'), 0);
  assert.equal(gitCheckIgnoreStatus('.slides/x.html'), 0);
});

test('static: TODO.md is ignored', () => {
  const ignoreText = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.ok(ignoreText.split('\n').map((l) => l.trim()).includes('/TODO.md'));
  assert.equal(gitCheckIgnoreStatus('TODO.md'), 0);
});

test('static: guide session-slides and no-topic-creation contract', () => {
  for (const relPath of ['guide/agents/guide.md', 'guide/skills/slides/SKILL.md']) {
    const body = splitFrontmatter(fs.readFileSync(path.join(ROOT, relPath), 'utf8')).body;
    for (const token of [
      '.slides/<session_id>.html',
      '$OPENCODE_SESSION_ID',
      'group-intro',
      '«Чат»',
      'второй интерфейс',
      'не редактируй колоду вручную',
      'stopping',
    ]) {
      assert.ok(body.includes(token), `${relPath} should include ${token}`);
    }
    for (const forbidden of [
      'bind.sh',
      'sessions.json',
      '/guide-new-topic',
      'new-topic-',
      'topics/<topic>/',
      '.slides/<topic>.html',
    ]) {
      assert.equal(body.includes(forbidden), false, `${relPath} must not include ${forbidden}`);
    }
    assert.equal(/slug/i.test(body), false, `${relPath} must not mention slug`);
  }
  assert.equal(
    fs.existsSync(path.join(ROOT, 'guide/commands/guide-new-topic.md')),
    false,
    'guide-new-topic command should be deleted',
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, 'guide/skills/slides/scripts/bind.sh')),
    false,
    'bind.sh should be deleted',
  );
});

test('static: slide groups guide and skill contract', () => {
  const skillBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/skills/slides/SKILL.md'), 'utf8'),
  ).body;
  const guideBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8'),
  ).body;

  for (const token of [
    'group-intro',
    'слайд-разделитель',
    '<section class="group-intro">',
    'Начало',
    'корневой',
  ]) {
    assert.ok(skillBody.includes(token), `SKILL.md should include ${token}`);
  }
  for (const token of [
    'group-intro',
    'слайд-разделитель',
    'Новый вопрос',
    'новый вопрос',
    'уточнение',
    'первым новым слайдом',
    'первая группа',
    'не добавляется',
    '<section class="group-intro">',
  ]) {
    assert.ok(guideBody.includes(token), `guide.md should include ${token}`);
  }
});

test('static: slide groups docs contract', () => {
  const docText = fs.readFileSync(path.join(ROOT, 'manual_docs/how-to/navigate-slides.md'), 'utf8');
  for (const token of [
    'Группы слайдов',
    'Начало',
    'слайд-разделитель',
    'Shift+←',
    'Shift+→',
    'полоса групп скрыта',
    'только при видимой',
    'Группа 2',
  ]) {
    assert.ok(docText.includes(token), `navigate-slides.md should include ${token}`);
  }
  const indexText = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  assert.match(indexText, /групп/i);
});

test('static: projects-and-sessions docs contract', () => {
  const docPath = path.join(ROOT, 'manual_docs/how-to/projects-and-sessions.md');
  assert.ok(fs.existsSync(docPath), 'manual_docs/how-to/projects-and-sessions.md should exist');
  const docText = fs.readFileSync(docPath, 'utf8');
  for (const token of [
    'проект',
    'сесси',
    'слайды',
    'Сгенерировать слайды',
    'О чём поговорим?',
    '/d/',
    'migrate-decks',
    'use-slides-qa.md',
    '../../guide/skills/slides/SKILL.md',
  ]) {
    assert.ok(docText.includes(token), `projects-and-sessions.md should include ${token}`);
  }
  const docDir = path.dirname(docPath);
  assert.ok(
    fs.existsSync(path.join(docDir, '../../guide/skills/slides/SKILL.md')),
    'relative link to slides SKILL.md should resolve from projects-and-sessions.md',
  );
  assert.ok(
    fs.existsSync(path.join(docDir, 'use-slides-qa.md')),
    'relative link to use-slides-qa.md should resolve from projects-and-sessions.md',
  );

  const indexText = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  for (const link of [
    '(how-to/projects-and-sessions.md)',
    '(how-to/use-slides-qa.md)',
    '(reference/slides-qa-api.md)',
  ]) {
    assert.ok(indexText.includes(link), `manual_docs index should link ${link}`);
  }
  for (const removed of ['(how-to/topic-workspace.md)', '(how-to/start-new-topic.md)']) {
    assert.equal(
      indexText.includes(removed),
      false,
      `manual_docs index must not link removed page ${removed}`,
    );
  }

  assert.equal(
    fs.existsSync(path.join(ROOT, 'manual_docs/how-to/topic-workspace.md')),
    false,
    'topic-workspace.md should be deleted',
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, 'manual_docs/how-to/start-new-topic.md')),
    false,
    'start-new-topic.md should be deleted',
  );

  const apiText = fs.readFileSync(path.join(ROOT, 'manual_docs/reference/slides-qa-api.md'), 'utf8');
  for (const token of [
    '/api/sessions/<session_id>/slides',
    'GENERATION_FAILED',
    'INVALID_DECK',
    'SLIDES_GENERATE_TIMEOUT_MS',
    '/api/sessions/<session_id>/state',
  ]) {
    assert.ok(apiText.includes(token), `slides-qa-api.md should include ${token}`);
  }
  for (const forbidden of ['POST /api/topics', 'NO_SESSION', 'bind.sh']) {
    assert.equal(
      apiText.includes(forbidden),
      false,
      `slides-qa-api.md must not include ${forbidden}`,
    );
  }

  const qaDocText = fs.readFileSync(path.join(ROOT, 'manual_docs/how-to/use-slides-qa.md'), 'utf8');
  for (const forbidden of ['bind.sh', 'sessions.json']) {
    assert.equal(
      qaDocText.includes(forbidden),
      false,
      `use-slides-qa.md must not include ${forbidden}`,
    );
  }

  for (const rel of [
    'manual_docs/how-to/guide-subagents.md',
    'manual_docs/how-to/navigate-slides.md',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const removed of ['topic-workspace.md', 'start-new-topic.md']) {
      assert.equal(
        text.includes(removed),
        false,
        `${rel} must not link removed page ${removed}`,
      );
    }
  }
});

test('start prints JSON, opens once; repeat does not reopen; stop stops; saved port reused', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(tmp);
  const infoFile = path.join(target, '.server', 'info.json');
  const portFile = path.join(target, '.server', 'port');
  let serverPid = null;
  try {
    const first = await runScript(START_SH, ['--dir', tmp, '--port', '0'], { cwd: ROOT, env });
    assert.equal(first.code, 0, `stderr: ${first.stderr}`);
    const info = parseSingleJsonLine(first.stdout);
    assert.deepEqual(Object.keys(info).sort(), ['pid', 'port', 'slides_dir', 'url']);
    assert.equal(info.slides_dir, target);
    assert.equal(info.url, `http://127.0.0.1:${info.port}/`);
    assert.equal(typeof info.port, 'number');
    assert.equal(typeof info.pid, 'number');
    serverPid = info.pid;

    const health = await getHealth(info.port);
    assert.ok(health && health.status === 200, `health: ${JSON.stringify(health)}`);
    assert.equal(health.json.slides_dir, target);

    const initialLog = readOpenLog(stub.openLog);
    assert.deepEqual(initialLog, [info.url]);

    const repeat = await runScript(START_SH, ['--dir', tmp, '--port', '0'], { cwd: ROOT, env });
    assert.equal(repeat.code, 0, `stderr: ${repeat.stderr}`);
    const repeatInfo = parseSingleJsonLine(repeat.stdout);
    assert.equal(repeatInfo.pid, info.pid);
    assert.equal(repeatInfo.port, info.port);
    assert.deepEqual(readOpenLog(stub.openLog), initialLog);

    const repeatNoOpen = await runScript(START_SH, ['--dir', tmp, '--no-open'], { cwd: ROOT, env });
    assert.equal(repeatNoOpen.code, 0, `stderr: ${repeatNoOpen.stderr}`);
    const repeatNoOpenInfo = parseSingleJsonLine(repeatNoOpen.stdout);
    assert.equal(repeatNoOpenInfo.pid, info.pid);
    assert.deepEqual(readOpenLog(stub.openLog), initialLog);

    const stopped = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    await assertHealthDown(info.port);
    assert.equal(fs.existsSync(infoFile), false);
    assert.equal(fs.readFileSync(portFile, 'utf8').trim(), String(info.port));

    const restarted = await runScript(START_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(restarted.code, 0, `stderr: ${restarted.stderr}`);
    const restartedInfo = parseSingleJsonLine(restarted.stdout);
    assert.equal(restartedInfo.port, info.port);
    serverPid = restartedInfo.pid;
    const logAfterRestart = readOpenLog(stub.openLog);
    assert.equal(logAfterRestart.length, initialLog.length + 1);
    assert.equal(logAfterRestart[logAfterRestart.length - 1], restartedInfo.url);

    const stopped2 = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped2.code, 0, `stderr: ${stopped2.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped2.stdout), { stopped: true, port: info.port });

    const restartedNoOpen = await runScript(START_SH, ['--dir', tmp, '--no-open'], { cwd: ROOT, env });
    assert.equal(restartedNoOpen.code, 0, `stderr: ${restartedNoOpen.stderr}`);
    const restartedNoOpenInfo = parseSingleJsonLine(restartedNoOpen.stdout);
    assert.equal(restartedNoOpenInfo.port, info.port);
    serverPid = restartedNoOpenInfo.pid;
    assert.deepEqual(readOpenLog(stub.openLog), logAfterRestart);

    const stopped3 = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped3.code, 0, `stderr: ${stopped3.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped3.stdout), { stopped: true, port: info.port });
    serverPid = null;
  } finally {
    await stopDir(tmp, env, ROOT).catch(() => {});
    if (serverPid) killPid(serverPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('start uses <cwd>/.slides by default', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const expectedDir = path.resolve(tmp, '.slides');
  let serverPid = null;
  try {
    const res = await runScript(START_SH, ['--no-open', '--port', '0'], { cwd: tmp, env });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    serverPid = info.pid;
    assert.equal(info.slides_dir, expectedDir);
    assert.ok(fs.statSync(expectedDir).isDirectory());
    assert.ok(fs.statSync(path.join(expectedDir, '.server')).isDirectory());
    assert.deepEqual(readOpenLog(stub.openLog), []);

    const stopped = await runScript(STOP_SH, [], { cwd: tmp, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    await assertHealthDown(info.port);
    serverPid = null;
  } finally {
    await stopDir(path.join(tmp, '.slides'), env, ROOT).catch(() => {});
    if (serverPid) killPid(serverPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parallel start launches one server and opens once', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  let serverPid = null;
  try {
    const results = await Promise.all([
      runScript(START_SH, ['--dir', tmp, '--port', '0'], { cwd: ROOT, env }),
      runScript(START_SH, ['--dir', tmp, '--port', '0'], { cwd: ROOT, env }),
      runScript(START_SH, ['--dir', tmp, '--port', '0'], { cwd: ROOT, env }),
    ]);
    for (const res of results) {
      assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    }
    const infos = results.map((res) => parseSingleJsonLine(res.stdout));
    serverPid = infos[0].pid;
    assert.equal(new Set(infos.map((i) => i.pid)).size, 1);
    assert.equal(new Set(infos.map((i) => i.port)).size, 1);
    assert.equal(new Set(infos.map((i) => i.slides_dir)).size, 1);
    assert.equal(new Set(infos.map((i) => i.url)).size, 1);

    const openLog = readOpenLog(stub.openLog);
    assert.deepEqual(openLog, [infos[0].url]);

    const health = await getHealth(infos[0].port);
    assert.ok(health && health.status === 200);
    assert.equal(health.json.slides_dir, path.resolve(tmp));

    const stopped = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: infos[0].port });
    await assertHealthDown(infos[0].port);
    serverPid = null;
  } finally {
    await stopDir(tmp, env, ROOT).catch(() => {});
    if (serverPid) killPid(serverPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stale info.json and dead lock do not block start', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(tmp);
  let serverPid = null;
  try {
    const stateDir = path.join(target, '.server');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'info.json'),
      JSON.stringify({
        url: 'http://127.0.0.1:1/',
        slides_dir: target,
        port: 1,
        pid: 999999,
      })
    );
    const lockDir = path.join(stateDir, 'lock');
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'pid'), '999999\n');

    const res = await runScript(START_SH, ['--dir', tmp, '--no-open', '--port', '0'], {
      cwd: ROOT,
      env,
    });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    serverPid = info.pid;
    assert.equal(info.slides_dir, target);
    assert.notEqual(info.pid, 999999);
    assert.doesNotThrow(() => process.kill(info.pid, 0));
    const health = await getHealth(info.port);
    assert.ok(health && health.status === 200);
    assert.equal(health.json.slides_dir, target);
    assert.equal(fs.existsSync(lockDir), false);

    const stopped = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    serverPid = null;
  } finally {
    await stopDir(tmp, env, ROOT).catch(() => {});
    if (serverPid) killPid(serverPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('foreign server on saved port is not killed or reused', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const otherTmp = makeTmp();
  const target = path.resolve(tmp);
  const otherTarget = path.resolve(otherTmp);
  let foreignChild = null;
  let foreignPid = null;
  let newPid = null;
  try {
    const foreign = spawnServerProcess(SERVER_CJS, ['--dir', otherTmp, '--port', '0']);
    foreignChild = foreign.child;
    const foreignInfo = await foreign.started;
    foreignPid = foreignInfo.pid;

    const stateDir = path.join(target, '.server');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'info.json'), JSON.stringify(foreignInfo), { mode: 0o600 });
    fs.writeFileSync(path.join(stateDir, 'port'), String(foreignInfo.port), { mode: 0o600 });

    const res = await runScript(START_SH, ['--dir', tmp, '--no-open'], { cwd: ROOT, env });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    newPid = info.pid;
    assert.equal(info.slides_dir, target);
    assert.notEqual(info.port, foreignInfo.port);
    assert.notEqual(info.pid, foreignInfo.pid);

    const foreignHealth = await getHealth(foreignInfo.port);
    assert.ok(foreignHealth && foreignHealth.status === 200);
    assert.equal(foreignHealth.json.slides_dir, otherTarget);
    assert.doesNotThrow(() => process.kill(foreignPid, 0));

    const stopped = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    await assertHealthDown(info.port);
    newPid = null;

    assert.doesNotThrow(() => process.kill(foreignPid, 0));
    const foreignHealthAfter = await getHealth(foreignInfo.port);
    assert.ok(foreignHealthAfter && foreignHealthAfter.status === 200);
    assert.equal(foreignHealthAfter.json.slides_dir, otherTarget);
  } finally {
    await stopDir(tmp, env, ROOT).catch(() => {});
    if (newPid) killPid(newPid);
    if (foreignChild) await terminateChild(foreignChild);
    else if (foreignPid) killPid(foreignPid);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(otherTmp, { recursive: true, force: true });
  }
});

test('hung own server with matching command line is replaced', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(path.join(tmp, 'target'));
  const hungDir = path.join(tmp, 'hung');
  fs.mkdirSync(hungDir, { recursive: true });
  const hungScript = path.join(hungDir, 'server.cjs');
  fs.writeFileSync(hungScript, 'setInterval(() => {}, 1000);\n');
  let hungChild = null;
  let hungPid = null;
  let newPid = null;
  try {
    hungChild = spawn(process.execPath, [hungScript, '--dir', target], { stdio: 'ignore' });
    hungPid = hungChild.pid;
    const port = await getFreePort();
    writeInfo(target, {
      url: `http://127.0.0.1:${port}/`,
      slides_dir: target,
      port,
      pid: hungPid,
    });

    const res = await runScript(START_SH, ['--dir', target, '--no-open', '--port', '0'], {
      cwd: ROOT,
      env,
    });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    newPid = info.pid;
    assert.equal(info.slides_dir, target);
    assert.notEqual(info.pid, hungPid);

    const health = await getHealth(info.port);
    assert.ok(health && health.status === 200);
    assert.equal(health.json.slides_dir, target);
    assert.ok(await waitDead(hungPid, 1500), 'old hung pid should be dead');
    hungPid = null;

    const stopped = await runScript(STOP_SH, ['--dir', target], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    await assertHealthDown(info.port);
    newPid = null;
  } finally {
    await stopDir(target, env, ROOT).catch(() => {});
    if (newPid) killPid(newPid);
    if (hungChild) await terminateChild(hungChild);
    else if (hungPid) killPid(hungPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('live pid with foreign command line is not signalled', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(path.join(tmp, 'target'));
  let sleepChild = null;
  let newPid = null;
  try {
    sleepChild = spawn('sleep', ['30'], { stdio: 'ignore' });
    const sleepPid = sleepChild.pid;
    const port = await getFreePort();
    writeInfo(target, {
      url: `http://127.0.0.1:${port}/`,
      slides_dir: target,
      port,
      pid: sleepPid,
    });

    const res = await runScript(START_SH, ['--dir', target, '--no-open', '--port', '0'], {
      cwd: ROOT,
      env,
    });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    newPid = info.pid;
    assert.equal(info.slides_dir, target);
    assert.notEqual(info.pid, sleepPid);
    assert.doesNotThrow(() => process.kill(sleepPid, 0));
    assert.equal(sleepChild.exitCode, null);

    const health = await getHealth(info.port);
    assert.ok(health && health.status === 200);
    assert.equal(health.json.slides_dir, target);

    const stopped = await runScript(STOP_SH, ['--dir', target], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    newPid = null;
  } finally {
    await stopDir(target, env, ROOT).catch(() => {});
    if (newPid) killPid(newPid);
    if (sleepChild) await terminateChild(sleepChild);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stop does not touch foreign pid; cleans stale info', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const otherTmp = makeTmp();
  const target = path.resolve(path.join(tmp, 'target'));
  const otherTarget = path.resolve(otherTmp);
  let foreignChild = null;
  let foreignPid = null;
  try {
    const foreign = spawnServerProcess(SERVER_CJS, ['--dir', otherTmp, '--port', '0']);
    foreignChild = foreign.child;
    const foreignInfo = await foreign.started;
    foreignPid = foreignInfo.pid;

    const infoFile = writeInfo(target, foreignInfo);
    const stopped = await runScript(STOP_SH, ['--dir', target], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: false });
    assert.doesNotThrow(() => process.kill(foreignPid, 0));
    const foreignHealth = await getHealth(foreignInfo.port);
    assert.ok(foreignHealth && foreignHealth.status === 200);
    assert.equal(foreignHealth.json.slides_dir, otherTarget);
    assert.equal(fs.existsSync(infoFile), false);

    writeInfo(target, {
      url: 'http://127.0.0.1:1/',
      slides_dir: target,
      port: 1,
      pid: 999999,
    });
    const stoppedStale = await runScript(STOP_SH, ['--dir', target], { cwd: ROOT, env });
    assert.equal(stoppedStale.code, 0, `stderr: ${stoppedStale.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stoppedStale.stdout), { stopped: false });
    assert.equal(fs.existsSync(infoFile), false);
  } finally {
    if (foreignChild) await terminateChild(foreignChild);
    else if (foreignPid) killPid(foreignPid);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(otherTmp, { recursive: true, force: true });
  }
});

test('stop stops own hung server: SIGTERM ignored then SIGKILL', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(path.join(tmp, 'target'));
  const hungDir = path.join(tmp, 'hung');
  fs.mkdirSync(hungDir, { recursive: true });
  const hungScript = path.join(hungDir, 'server.cjs');
  fs.writeFileSync(
    hungScript,
    "process.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\n"
  );
  let hungChild = null;
  let hungPid = null;
  try {
    hungChild = spawn(process.execPath, [hungScript, '--dir', target], { stdio: 'ignore' });
    hungPid = hungChild.pid;
    const port = await getFreePort();
    const infoFile = writeInfo(target, {
      url: `http://127.0.0.1:${port}/`,
      slides_dir: target,
      port,
      pid: hungPid,
    });

    const startedAt = Date.now();
    const stopped = await runScript(STOP_SH, ['--dir', target], { cwd: ROOT, env });
    const elapsed = Date.now() - startedAt;
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port });
    assert.ok(elapsed <= 5000, `stop took ${elapsed}ms, expected <= 5000ms`);
    assert.ok(await waitDead(hungPid, 1500), 'hung pid should be dead after stop');
    assert.throws(
      () => process.kill(hungPid, 0),
      (err) => err && err.code === 'ESRCH'
    );
    hungPid = null;
    assert.equal(fs.existsSync(infoFile), false);
  } finally {
    if (hungChild) await terminateChild(hungChild);
    else if (hungPid) killPid(hungPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('--open on live server opens; conflicting flags fail', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  let serverPid = null;
  try {
    const res = await runScript(START_SH, ['--dir', tmp, '--no-open', '--port', '0'], {
      cwd: ROOT,
      env,
    });
    assert.equal(res.code, 0, `stderr: ${res.stderr}`);
    const info = parseSingleJsonLine(res.stdout);
    serverPid = info.pid;
    assert.deepEqual(readOpenLog(stub.openLog), []);

    const opened = await runScript(START_SH, ['--dir', tmp, '--open'], { cwd: ROOT, env });
    assert.equal(opened.code, 0, `stderr: ${opened.stderr}`);
    const openedInfo = parseSingleJsonLine(opened.stdout);
    assert.equal(openedInfo.pid, info.pid);
    assert.deepEqual(readOpenLog(stub.openLog), [info.url]);

    const conflict = await runScript(START_SH, ['--dir', tmp, '--open', '--no-open'], {
      cwd: ROOT,
      env,
    });
    assert.equal(conflict.code, 1);
    assert.equal(conflict.stdout, '');
    assert.deepEqual(JSON.parse(conflict.stderr.trim()), {
      error: '--open and --no-open are mutually exclusive',
    });
    assert.deepEqual(readOpenLog(stub.openLog), [info.url]);

    const stopped = await runScript(STOP_SH, ['--dir', tmp], { cwd: ROOT, env });
    assert.equal(stopped.code, 0, `stderr: ${stopped.stderr}`);
    assert.deepEqual(parseSingleJsonLine(stopped.stdout), { stopped: true, port: info.port });
    serverPid = null;
  } finally {
    await stopDir(tmp, env, ROOT).catch(() => {});
    if (serverPid) killPid(serverPid);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('lock busy after 20s returns JSON error', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const target = path.resolve(tmp);
  let sleepChild = null;
  let sleepPid = null;
  try {
    sleepChild = spawn('sleep', ['30'], { stdio: 'ignore' });
    sleepPid = sleepChild.pid;
    const lockDir = path.join(target, '.server', 'lock');
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'pid'), `${sleepPid}\n`);

    const startedAt = Date.now();
    const res = await runScript(START_SH, ['--dir', tmp, '--no-open', '--port', '0'], {
      cwd: ROOT,
      env,
      timeoutMs: 35000,
    });
    const elapsed = Date.now() - startedAt;
    assert.equal(res.code, 1);
    assert.equal(res.stdout, '');
    assert.deepEqual(JSON.parse(res.stderr.trim()), {
      error: `lock busy: ${target}`,
    });
    assert.ok(elapsed >= 19000, `lock wait too short: ${elapsed}ms`);
    assert.equal(fs.existsSync(lockDir), true);
    assert.equal(
      fs.readFileSync(path.join(lockDir, 'pid'), 'utf8').trim(),
      String(sleepPid)
    );
    assert.equal(fs.existsSync(path.join(target, '.server', 'info.json')), false);
  } finally {
    if (sleepChild) await terminateChild(sleepChild);
    else if (sleepPid) killPid(sleepPid);
    await stopDir(tmp, env, ROOT).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('start failure prints JSON error', async () => {
  const tmp = makeTmp();
  const stub = makeOpenStub(tmp);
  const env = makeEnv(stub);
  const busy = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      busy.once('error', reject);
      busy.listen(0, '127.0.0.1', resolve);
    });
    const busyPort = busy.address().port;

    const res = await runScript(
      START_SH,
      ['--dir', tmp, '--no-open', '--port', String(busyPort)],
      { cwd: ROOT, env }
    );
    assert.equal(res.code, 1);
    assert.equal(res.stdout, '');
    let parsed;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(res.stderr.trim());
    });
    assert.ok(parsed && typeof parsed.error === 'string' && parsed.error.length > 0);
    assert.equal(fs.existsSync(path.join(tmp, '.server', 'info.json')), false);
  } finally {
    await new Promise((resolve) => busy.close(resolve));
    await stopDir(tmp, env, ROOT).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('static: guide subagents, models command and config policy', () => {
  const agentIds = ['slide-designer', 'slide-charts', 'slide-images'];
  const sharedRules = [
    'action: shell',
    'action: subagent',
    'action: question',
    'action: webfetch',
    'action: websearch',
    'action: browser',
    'action: generate_image',
    'action: execute',
    'action: "*_*"',
    'action: external_directory',
    'effect: deny',
  ];

  for (const id of agentIds) {
    const text = fs.readFileSync(path.join(ROOT, 'guide/agents', `${id}.md`), 'utf8');
    const { frontmatter, body } = splitFrontmatter(text);

    assert.match(frontmatter, /^description: .+/m, `${id}: description`);
    assert.match(frontmatter, /^mode: subagent$/m, `${id}: mode subagent`);
    assert.match(frontmatter, /^hidden: true$/m, `${id}: hidden true`);

    for (const forbidden of [/^model:/m, /^permission:/m, /^bash:/m, /^task:/m, /^tools:/m]) {
      assert.equal(forbidden.test(frontmatter), false, `${id}: forbidden field ${forbidden}`);
    }

    assert.ok(frontmatter.includes('permissions:'), `${id}: permissions list`);
    for (const rule of sharedRules) {
      assert.ok(frontmatter.includes(rule), `${id}: should include rule ${rule}`);
    }

    if (id === 'slide-designer') {
      assert.ok(frontmatter.includes('resource: "*"'), 'slide-designer: edit deny resource *');
      assert.ok(frontmatter.includes('action: edit'), 'slide-designer: edit action');
      assert.ok(frontmatter.includes('resource: ".slides/**"'), 'slide-designer: .slides/** resource');
      assert.ok(frontmatter.includes('effect: allow'), 'slide-designer: allow rule');
      assert.ok(frontmatter.includes('effect: deny'), 'slide-designer: deny rule');
      assert.ok(body.includes('.slides/<session_id>.html'), 'slide-designer: deck path in body');
      assert.ok(body.includes('SKILL.md'), 'slide-designer: SKILL.md in body');
      assert.ok(body.includes('не трогает другие файлы'), 'slide-designer: other files rule');
      assert.ok(body.includes('не запускает команды'), 'slide-designer: no shell rule');
    } else {
      assert.ok(frontmatter.includes('resource: "*"'), `${id}: edit deny resource *`);
      assert.ok(frontmatter.includes('action: edit'), `${id}: edit action`);
      assert.ok(frontmatter.includes('effect: deny'), `${id}: edit deny effect`);
      assert.equal(frontmatter.includes('.slides/**'), false, `${id}: must not allow .slides/**`);
      assert.ok(body.includes('<svg>'), `${id}: svg output contract in body`);
      assert.ok(body.includes('viewBox'), `${id}: viewBox in body`);
      assert.ok(body.includes('не редактирует файлы'), `${id}: no file edits rule`);
      assert.ok(body.includes('не запускает команды'), `${id}: no shell rule`);
    }
  }

  const commandPath = path.join(ROOT, 'guide/commands/guide-models.md');
  const commandText = fs.readFileSync(commandPath, 'utf8');
  const command = splitFrontmatter(commandText);
  assert.match(command.frontmatter, /^description: .+$/m);
  for (const token of [
    'guide-models.cjs',
    'current',
    'list',
    'set',
    'unset',
    'opencode reload',
    'slide-designer',
    'slide-charts',
    'slide-images',
    'question',
    '{{OPENCODE_DIR}}/opencode.json',
    '{{OPENCODE_DIR}}/opencode.example.json',
    'CONFIG_NOT_FOUND',
  ]) {
    assert.ok(command.body.includes(token), `guide-models command should include ${token}`);
  }

  assert.equal(gitCheckIgnoreStatus('.opencode/opencode.json'), 0);

  const exampleText = fs.readFileSync(path.join(ROOT, 'guide/opencode.example.json'), 'utf8');
  const example = JSON.parse(exampleText);
  assert.ok(example.agents && typeof example.agents === 'object', 'example has agents object');
  for (const id of agentIds) {
    assert.ok(Object.prototype.hasOwnProperty.call(example.agents, id), `example agents.${id}`);
  }
});

test('static: start/stop scripts and Bash 3.2 compatibility', () => {
  const scripts = [START_SH, STOP_SH, path.join(ROOT, 'guide-install.sh'), path.join(ROOT, 'guide-update.sh')];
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
  for (const script of scripts) {
    const text = fs.readFileSync(script, 'utf8');
    assert.ok(text.startsWith('#!/usr/bin/env bash\n'), `${path.basename(script)} shebang`);
    assert.match(text, /^set -u$/m, `${path.basename(script)} should set -u`);
    for (const [pattern, label] of bash4Patterns) {
      assert.equal(pattern.test(text), false, `${path.basename(script)} uses Bash 4-only ${label}`);
    }
  }
});

test('static: guide subagent delegation and inline svg skill contract', () => {
  const guideBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8'),
  ).body;
  for (const token of [
    'slide-designer',
    'slide-charts',
    'slide-images',
    'после любого изменения слайдов',
    'правит файл колоды сам',
    'фрагмент `<svg>…</svg>`',
    'дождись отчёта',
    'markdown-обёртки',
    'HTML-блоки',
    'validate-deck.cjs',
    '/guide-models',
    'subagent',
  ]) {
    assert.ok(guideBody.includes(token), `guide.md should include ${token}`);
  }

  const skillBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/skills/slides/SKILL.md'), 'utf8'),
  ).body;
  assert.match(skillBody, /^###\s+Субагенты и inline SVG\s*$/m, 'SKILL.md should have inline SVG heading');
  for (const token of [
    'slide-designer',
    'slide-charts',
    'slide-images',
    '<svg>',
    'viewBox',
    'linearGradient',
    'clipPath',
    'aria-label',
    '#2563eb',
    '#111827',
    '#6b7280',
    '#e2e8f0',
    '#f8fafc',
    '#ffffff',
    'validate-deck.cjs',
    'url(#',
  ]) {
    assert.ok(skillBody.includes(token), `SKILL.md should include ${token}`);
  }
  assert.equal(
    skillBody.includes('Без картинок, иконок, внешних библиотек, шрифтов и стилей'),
    false,
    'SKILL.md must not contain the old no-images phrase',
  );
});

test('static: guide subagents docs contract', () => {
  const docPath = path.join(ROOT, 'manual_docs/how-to/guide-subagents.md');
  assert.ok(fs.existsSync(docPath), 'manual_docs/how-to/guide-subagents.md should exist');
  const docText = fs.readFileSync(docPath, 'utf8');
  for (const token of [
    '/guide-models',
    'slide-designer',
    'slide-charts',
    'slide-images',
    'opencode.json',
    'opencode.example.json',
    'inline SVG',
    'opencode reload',
    'unset',
    'validate-deck.cjs',
    'agents.<id>.model',
    'локальн',
  ]) {
    assert.ok(docText.includes(token), `guide-subagents.md should include ${token}`);
  }
  assert.ok(docText.includes('../index.md'), 'guide-subagents.md should link back to index.md');
  assert.ok(docText.includes('use-slides-qa.md'), 'guide-subagents.md should link use-slides-qa.md');
  assert.ok(docText.includes('navigate-slides.md'), 'guide-subagents.md should link navigate-slides.md');
  assert.ok(
    docText.includes('../../guide/skills/slides/SKILL.md'),
    'guide-subagents.md should link slides SKILL.md',
  );
  const docDir = path.dirname(docPath);
  assert.ok(
    fs.existsSync(path.join(docDir, '../../guide/skills/slides/SKILL.md')),
    'relative link to slides SKILL.md should resolve from guide-subagents.md',
  );
  assert.ok(
    fs.existsSync(path.join(docDir, 'use-slides-qa.md')),
    'relative link to use-slides-qa.md should resolve from guide-subagents.md',
  );
  assert.ok(
    fs.existsSync(path.join(docDir, 'navigate-slides.md')),
    'relative link to navigate-slides.md should resolve from guide-subagents.md',
  );

  const indexText = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  assert.ok(
    indexText.includes('(how-to/guide-subagents.md)'),
    'manual_docs index should link guide-subagents how-to',
  );
});

test('static: guide-test-agents command contract', () => {
  const commandPath = path.join(ROOT, 'guide/commands/guide-test-agents.md');
  assert.ok(fs.existsSync(commandPath), 'guide/commands/guide-test-agents.md should exist');
  const command = splitFrontmatter(fs.readFileSync(commandPath, 'utf8'));
  assert.match(command.frontmatter, /^description: .+$/m);
  for (const token of [
    'slide-designer',
    'slide-charts',
    'slide-images',
    'guide-test-agents.cjs',
    'prep',
    'check-designer',
    'check-svg --stdin',
    'cleanup',
    'subagent',
    'opencode session export',
    'opencode export',
    'info.model',
    'providerID',
    'variant',
    'не получено',
    '`—` / `—`',
    '`не получено` / `не получено`',
    '`<providerID>/<id>` / `—`',
    'dispatch_failed',
    'timeout',
    'empty_response',
    'prep_failed',
    'GUIDE_SVG_EOF',
    'перейди к следующему агенту',
    'до вывода любой таблицы',
    'Верни ТОЛЬКО сводную таблицу',
    'Модель (факт)',
    'Причина',
    'Не читай конфиги',
  ]) {
    assert.ok(command.body.includes(token), `guide-test-agents command should include ${token}`);
  }
  assert.ok(command.body.includes('<<\'GUIDE_SVG_EOF\''), 'command should use quoted heredoc for raw SVG');
});

test('static: guide-test-agents docs contract', () => {
  const docPath = path.join(ROOT, 'manual_docs/how-to/guide-subagents.md');
  const docText = fs.readFileSync(docPath, 'utf8');
  for (const token of [
    '/guide-test-agents',
    'guide-test-agents.cjs',
    'slide-designer',
    'slide-charts',
    'slide-images',
    'Модель (факт)',
    'Variant',
    'Причина',
    'opencode session export',
    'opencode export',
    'не получено',
    'dispatch_failed',
    'prep_failed',
    '.slides/.server/guide-test-agents/',
    'очист',
    'не меняет',
  ]) {
    assert.ok(docText.includes(token), `guide-subagents.md should include ${token}`);
  }
  const indexText = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  assert.ok(indexText.includes('/guide-test-agents'), 'manual_docs/index.md should mention /guide-test-agents');
  const guideText = fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8');
  assert.ok(
    guideText.split('\n').some((line) => line.includes('/guide-models') && line.includes('/guide-test-agents')),
    'guide.md should mention /guide-test-agents alongside /guide-models',
  );
});

test('static: guide sources use OPENCODE_DIR token and no literal .opencode paths', () => {
  const files = [
    'guide/agents/guide.md',
    'guide/agents/slide-designer.md',
    'guide/agents/slide-charts.md',
    'guide/agents/slide-images.md',
    'guide/agents/slide-pptx.md',
    'guide/commands/guide-models.md',
    'guide/commands/guide-test-agents.md',
    'guide/skills/slides/SKILL.md',
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(text.includes('{{OPENCODE_DIR}}'), `${rel} should include {{OPENCODE_DIR}}`);
    assert.equal(text.includes('.opencode/'), false, `${rel} must not contain literal .opencode/`);
  }
});

test('static: publication docs, license, gitignore and privacy contract', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const readmeRu = fs.readFileSync(path.join(ROOT, 'README.ru.md'), 'utf8');
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  for (const [name, text] of [['README.md', readme], ['README.ru.md', readmeRu]]) {
    for (const token of [
      'guide-install.sh',
      'guide-update.sh',
      '--global',
      '--no-pull',
      'opencode reload',
      'manual_docs/index.md',
      'curl',
      'https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz',
      'https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-install.sh',
      'https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-update.sh',
      '/path/to/guide-ai-main/guide-install.sh',
      '/path/to/guide-ai-main/guide-update.sh --no-pull',
      'chmod +x guide-install.sh guide-update.sh',
      'cd guide-ai-main\n./guide-update.sh --global --no-pull',
    ]) {
      assert.ok(text.includes(token), `${name} should include ${token}`);
    }
    assert.equal(
      text.includes('cd guide-ai-main\n./guide-update.sh --no-pull'),
      false,
      `${name} must not run curl update without --global from the archive`,
    );
  }
  const manualIndex = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  for (const token of ['guide-ai-main', '/path/to/guide-ai-main/guide-install.sh', './guide-install.sh --global']) {
    assert.ok(manualIndex.includes(token), `manual_docs/index.md should include ${token}`);
  }
  assert.ok(readme.includes('README.ru.md'), 'README.md links README.ru.md');
  assert.ok(readmeRu.includes('README.md'), 'README.ru.md links README.md');
  assert.match(license, /MIT License/);
  assert.match(license, /2026/);
  assert.match(license, /Oleg Demidov/);
  const ignoreLines = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.equal(ignoreLines.includes('/.opencode/opencode.json'), false, 'duplicate opencode.json ignore removed');
  for (const requiredIgnore of ['/.maestro/', '/.slides/', '/.opencode/', '/topics/', '/TODO.md']) {
    assert.ok(ignoreLines.includes(requiredIgnore), `.gitignore should keep ${requiredIgnore}`);
  }
  const publicFiles = [];
  for (const dir of ['docs/superpowers', 'manual_docs', 'regression', 'guide']) {
    const walk = (d) => {
      for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
        const rel = path.join(d, e.name);
        if (e.isDirectory()) walk(rel);
        else if (e.name.endsWith('.md')) publicFiles.push(rel);
      }
    };
    walk(dir);
  }
  publicFiles.push('README.md', 'README.ru.md', 'docs/project-context.md', 'LICENSE');
  for (const rel of publicFiles) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(CONFIDENTIAL_TOPIC_PATTERN.test(text), false, `${rel} mentions confidential topic`);
  }
});

test('static: slide-pptx agent, guide and skill export contract', () => {
  const agentPath = path.join(ROOT, 'guide/agents/slide-pptx.md');
  assert.ok(fs.existsSync(agentPath), 'guide/agents/slide-pptx.md should exist');
  const agentText = fs.readFileSync(agentPath, 'utf8');
  const agent = splitFrontmatter(agentText);

  assert.match(agent.frontmatter, /^description: .+/m, 'slide-pptx: description');
  assert.match(agent.frontmatter, /^mode: subagent$/m, 'slide-pptx: mode subagent');
  assert.match(agent.frontmatter, /^hidden: true$/m, 'slide-pptx: hidden true');
  for (const forbidden of [/^model:/m, /^permission:/m, /^bash:/m, /^task:/m, /^tools:/m]) {
    assert.equal(forbidden.test(agent.frontmatter), false, `slide-pptx: forbidden field ${forbidden}`);
  }
  assert.ok(agent.frontmatter.includes('permissions:'), 'slide-pptx: permissions list');
  for (const rule of [
    'action: shell',
    'action: subagent',
    'action: question',
    'action: webfetch',
    'action: websearch',
    'action: browser',
    'action: generate_image',
    'action: execute',
    'action: "*_*"',
    'action: external_directory',
    'action: edit',
  ]) {
    assert.ok(agent.frontmatter.includes(rule), `slide-pptx: should include rule ${rule}`);
  }
  assert.ok(agent.frontmatter.includes('resource: "*"'), 'slide-pptx: deny resource *');
  assert.ok(agent.frontmatter.includes('resource: ".slides/**"'), 'slide-pptx: .slides/** resource');
  assert.ok(agent.frontmatter.includes('effect: deny'), 'slide-pptx: deny effect');
  assert.ok(agent.frontmatter.includes('effect: allow'), 'slide-pptx: allow effect');

  for (const token of [
    '.slides/<id>.pptx.plan.json',
    '.slides/<id>.html',
    'SKILL.md',
    '{{OPENCODE_DIR}}',
    'notes',
    'visual',
    'svg',
    'не удаляй',
    'SVG',
    'не трогает другие файлы',
    'не запускает команды',
    'не вызывает субагентов',
    '1–5 строк',
  ]) {
    assert.ok(agent.body.includes(token), `slide-pptx body should include ${token}`);
  }
  assert.ok(agentText.includes('{{OPENCODE_DIR}}'), 'slide-pptx should include {{OPENCODE_DIR}}');
  assert.equal(agentText.includes('.opencode/'), false, 'slide-pptx must not contain literal .opencode/');

  const guideBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/agents/guide.md'), 'utf8'),
  ).body;
  for (const token of [
    'slide-pptx',
    'subagent',
    'export-pptx.cjs',
    'build',
    'check',
    'fallback',
    'не меняет файл колоды',
    '.html',
    'рендерер',
  ]) {
    assert.ok(guideBody.includes(token), `guide.md should include ${token}`);
  }

  const skillBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, 'guide/skills/slides/SKILL.md'), 'utf8'),
  ).body;
  assert.match(skillBody, /^##\s+Reference:\s+экспорт в PowerPoint\s*$/m, 'SKILL.md should have export reference heading');
  for (const token of [
    'export-pptx.cjs',
    'plan --deck',
    'build --plan',
    'check --file',
    'version',
    'slides',
    'content',
    'group-intro',
    'paragraph',
    'bullets',
    'stats',
    'bars',
    'pros-cons',
    'steps',
    'visual',
    'notes',
    'note',
    'planPreservesDraft',
    'fallback',
    'slide-pptx',
    'SVG',
    '.pptx',
    'sips',
    'rsvg-convert',
    'visual.svg',
    'не удаляет слайды',
    'только скриптом',
  ]) {
    assert.ok(skillBody.includes(token), `SKILL.md should include ${token}`);
  }
  assert.equal(
    skillBody.includes('Правило `SVG → visual`: при экспорте inline SVG не переносится'),
    false,
    'SKILL.md must not contain the old SVG → visual rule wording',
  );

  for (const rel of [
    'guide/skills/slides/scripts/guide-models.cjs',
    'guide/commands/guide-models.md',
    'guide/commands/guide-test-agents.md',
    'guide/skills/slides/scripts/guide-test-agents.cjs',
  ]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(text.includes('slide-pptx'), false, `${rel} must not register slide-pptx`);
  }
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'guide/opencode.example.json'), 'utf8'));
  assert.deepEqual(
    Object.keys(example.agents || {}),
    ['slide-designer', 'slide-charts', 'slide-images'],
    'opencode.example.json agents keys unchanged',
  );
});

test('static: pptx export docs contract', () => {
  const exportDocPath = path.join(ROOT, 'manual_docs/how-to/export-pptx.md');
  assert.ok(fs.existsSync(exportDocPath), 'manual_docs/how-to/export-pptx.md should exist');
  const exportDoc = fs.readFileSync(exportDocPath, 'utf8');
  for (const token of [
    'Экспорт в PowerPoint',
    '.slides/<session_id>.pptx',
    '.slides/<session_id>.pptx.plan.json',
    'slide-pptx',
    'SVG',
    'visual',
    'рендерер',
    'заметк',
    'notes',
    'изображен',
    'анимац',
    'макрос',
    'чернов',
    'fallback',
    'пересобирает',
    'Статус',
    'slides-qa-api.md',
    'guide-subagents.md',
  ]) {
    assert.ok(exportDoc.includes(token), `export-pptx.md should include ${token}`);
  }

  const indexText = fs.readFileSync(path.join(ROOT, 'manual_docs/index.md'), 'utf8');
  assert.ok(
    indexText.includes('(how-to/export-pptx.md)'),
    'manual_docs index should link export-pptx how-to',
  );

  const apiText = fs.readFileSync(path.join(ROOT, 'manual_docs/reference/slides-qa-api.md'), 'utf8');
  for (const token of [
    '/pptx',
    'POST /api/sessions/<session_id>/pptx',
    'GET /api/sessions/<session_id>/pptx',
    'fallback',
    'PNG',
    'Content-Disposition',
    'attachment; filename="<session_id>.pptx"',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'Cache-Control: no-store',
    'X-Content-Type-Options: nosniff',
    'EXPORT_FAILED',
    'INVALID_PPTX',
    'BUILD_FAILED',
    'SLIDES_EXPORT_TIMEOUT_MS',
    'SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS',
    'SESSION_BUSY',
    'session.busy',
    'Презентация ещё не собрана',
    'кратковременно',
  ]) {
    assert.ok(apiText.includes(token), `slides-qa-api.md should include ${token}`);
  }

  const subagentsPath = path.join(ROOT, 'manual_docs/how-to/guide-subagents.md');
  const subagentsText = fs.readFileSync(subagentsPath, 'utf8');
  for (const token of [
    'slide-pptx',
    'модель сессии',
    'не входит в /guide-models',
    'export-pptx.md',
  ]) {
    assert.ok(subagentsText.includes(token), `guide-subagents.md should include ${token}`);
  }
  const subagentsDir = path.dirname(subagentsPath);
  assert.ok(
    fs.existsSync(path.join(subagentsDir, 'export-pptx.md')),
    'relative link export-pptx.md should resolve from guide-subagents.md',
  );

  const contextText = fs.readFileSync(path.join(ROOT, 'docs/project-context.md'), 'utf8');
  for (const token of ['SLIDES_EXPORT_TIMEOUT_MS', '/pptx', 'slide-pptx']) {
    assert.ok(contextText.includes(token), `docs/project-context.md should include ${token}`);
  }
});
