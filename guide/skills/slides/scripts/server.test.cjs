'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const SCRIPTS_DIR = __dirname;
const SERVER_PATH = path.join(SCRIPTS_DIR, 'server.cjs');
const TEMPLATE_PATH = path.join(SCRIPTS_DIR, 'template.html');
const SKILL_PATH = path.join(SCRIPTS_DIR, '..', 'SKILL.md');
const { validateDeckHtml } = require('./qa.cjs');
const pptx = require('./pptx.cjs');

const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-')));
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

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function pollUntil(check, timeoutMs = 1000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(intervalMs);
  }
  return check();
}

function spawnServer(args, opts = {}) {
  const child = spawn(process.execPath, [SERVER_PATH, ...args], {
    cwd: opts.cwd || process.cwd(),
    env: { ...process.env, ...(opts.env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  let exitInfo = null;

  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const startedPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`timeout waiting for server-started; stderr=${stderr}`));
    }, 5000);

    const checkLine = () => {
      if (settled) return;
      const idx = stdout.indexOf('\n');
      if (idx === -1) return;
      settled = true;
      clearTimeout(timer);
      const line = stdout.slice(0, idx);
      try {
        resolve({ line, json: JSON.parse(line) });
      } catch (err) {
        reject(new Error(`invalid JSON on stdout: ${line}`));
      }
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      checkLine();
    });

    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited before start (code ${code}); stderr=${stderr}`));
    });
  });
  // Prevent unhandled rejection when tests intentionally wait only for exit.
  startedPromise.catch(() => {});

  return {
    child,
    exited: exitPromise,
    get exitInfo() {
      return exitInfo;
    },
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    waitStarted() {
      return startedPromise;
    },
    waitExit(timeoutMs = 3000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`timeout waiting for server exit; stderr=${stderr}`));
        }, timeoutMs);
        exitPromise.then((info) => {
          clearTimeout(timer);
          resolve(info);
        });
      });
    },
    kill(signal = 'SIGTERM') {
      if (!exitInfo) child.kill(signal);
      return exitPromise;
    },
  };
}

function httpRequest(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const method = options.method || 'GET';
    const headers = { ...(options.headers || {}) };
    if (!('Host' in headers) && !options.omitHost) {
      headers.Host = `127.0.0.1:${port}`;
    }
    let bodyBuf = null;
    if (options.body !== undefined && options.body !== null) {
      bodyBuf = Buffer.isBuffer(options.body)
        ? options.body
        : Buffer.from(String(options.body), 'utf8');
      const hasLength = Object.keys(headers).some(
        (key) => key.toLowerCase() === 'content-length'
      );
      if (!hasLength) headers['Content-Length'] = bodyBuf.length;
    }
    let settled = false;
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers, agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          settled = true;
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      }
    );
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function httpRequestBuffer(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const method = options.method || 'GET';
    const headers = { ...(options.headers || {}) };
    if (!('Host' in headers) && !options.omitHost) {
      headers.Host = `127.0.0.1:${port}`;
    }
    let bodyBuf = null;
    if (options.body !== undefined && options.body !== null) {
      bodyBuf = Buffer.isBuffer(options.body)
        ? options.body
        : Buffer.from(String(options.body), 'utf8');
      const hasLength = Object.keys(headers).some(
        (key) => key.toLowerCase() === 'content-length'
      );
      if (!hasLength) headers['Content-Length'] = bodyBuf.length;
    }
    let settled = false;
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => {
          chunks.push(chunk);
        });
        res.on('end', () => {
          settled = true;
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      }
    );
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function readZipCentralDirectory(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'zip EOCD not found');
  const count = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    assert.equal(buffer.readUInt32LE(p), 0x02014b50, 'bad central directory header');
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const uncompSize = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.subarray(p + 46, p + 46 + nameLen).toString('ascii');
    entries.set(name, { method, compSize, uncompSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.equal(p, cdOffset + cdSize, 'central directory size mismatch');
  return entries;
}

function zipEntryNames(buffer) {
  return Array.from(readZipCentralDirectory(buffer).keys());
}

function readZipEntry(buffer, name) {
  const entries = readZipCentralDirectory(buffer);
  const entry = entries.get(name);
  assert.ok(entry, `zip entry not found: ${name}`);
  const lo = entry.localOffset;
  assert.equal(buffer.readUInt32LE(lo), 0x04034b50, 'bad local header');
  const nameLen = buffer.readUInt16LE(lo + 26);
  const extraLen = buffer.readUInt16LE(lo + 28);
  const dataStart = lo + 30 + nameLen + extraLen;
  const raw = buffer.subarray(dataStart, dataStart + entry.compSize);
  const data = entry.method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
  assert.equal(data.length, entry.uncompSize);
  return data.toString('utf8');
}

function rawRequest(port, raw) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(raw);
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    socket.setTimeout(2000, () => socket.destroy(new Error('raw request timeout')));
  });
}

function parseRawResponse(raw) {
  const idx = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, idx).split('\r\n');
  const status = Number(head[0].split(' ')[1]);
  const headers = {};
  for (const line of head.slice(1)) {
    const sep = line.indexOf(':');
    if (sep === -1) continue;
    headers[line.slice(0, sep).toLowerCase()] = line.slice(sep + 1).trim();
  }
  return { status, headers, body: raw.slice(idx + 4) };
}

function openSse(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: true });
    const headers = {
      Host: `127.0.0.1:${port}`,
      Connection: 'keep-alive',
      Accept: 'text/event-stream',
      ...(options.headers || {}),
    };
    let data = '';
    let closedFlag = false;
    let closedResolve;
    const closed = new Promise((res) => {
      closedResolve = res;
    });
    const markClosed = () => {
      if (!closedFlag) {
        closedFlag = true;
        closedResolve();
      }
    };

    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', agent, headers },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', markClosed);
        res.on('close', markClosed);
        res.on('aborted', markClosed);

        const waitFor = (substr, timeoutMs = 2000) =>
          new Promise((ok, fail) => {
            if (data.includes(substr)) return ok();
            const timer = setTimeout(() => {
              cleanup();
              fail(
                new Error(
                  `timeout waiting for ${JSON.stringify(substr)}; got ${JSON.stringify(data)}`
                )
              );
            }, timeoutMs);
            const check = () => {
              if (data.includes(substr)) {
                cleanup();
                ok();
              }
            };
            const onEnd = () => check();
            function cleanup() {
              clearTimeout(timer);
              res.removeListener('data', check);
              res.removeListener('end', onEnd);
            }
            res.on('data', check);
            res.on('end', onEnd);
          });

        resolve({
          req,
          res,
          agent,
          status: res.statusCode,
          headers: res.headers,
          get data() {
            return data;
          },
          waitFor,
          closed,
          close() {
            try {
              req.destroy();
            } catch {
              // ignore
            }
            try {
              res.destroy();
            } catch {
              // ignore
            }
            try {
              agent.destroy();
            } catch {
              // ignore
            }
          },
        });
      }
    );

    req.on('error', (err) => {
      markClosed();
      if (err.code === 'ECONNRESET' || err.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      reject(err);
    });
    req.end();
  });
}

const FAKE_OPENCODE = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const stateDir = process.env.FAKE_STATE_DIR;
if (!stateDir) process.exit(2);
const activeFile = path.join(stateDir, 'active.json');
const activeLog = path.join(stateDir, 'active.log');
const runLog = path.join(stateDir, 'run.log');
const interruptLog = path.join(stateDir, 'interrupt.log');
const lookupLog = path.join(stateDir, 'lookup.log');

function readActive() {
  try {
    const parsed = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const ttlRaw = process.env.FAKE_ACTIVE_TTL_MS || '';
      const ttl = Number(ttlRaw);
      if (ttlRaw !== '' && Number.isFinite(ttl)) {
        const now = Date.now();
        const filtered = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (
            value &&
            typeof value === 'object' &&
            typeof value.expiresAt === 'number' &&
            value.expiresAt <= now
          ) {
            continue;
          }
          filtered[key] = value;
        }
        return filtered;
      }
      return parsed;
    }
  } catch {}
  return {};
}
function writeActive(map) {
  fs.writeFileSync(activeFile, JSON.stringify(map));
}
function removeActive(id) {
  const map = readActive();
  if (Object.prototype.hasOwnProperty.call(map, id)) {
    delete map[id];
    writeActive(map);
  }
}
function append(file, line) {
  fs.appendFileSync(file, line + '\\n');
}
function readControl(name) {
  try {
    return fs.readFileSync(path.join(stateDir, name), 'utf8').trim();
  } catch {
    return '';
  }
}

const args = process.argv.slice(2);

if (args[0] === 'api') {
  const method = args[1];
  const url = args[2] || '';

  if (method === 'get' && url === '/api/session/active') {
    append(activeLog, 'probe');
    const respond = () => {
      if (process.env.FAKE_ACTIVE_ERROR === '1' || fs.existsSync(path.join(stateDir, 'active.error'))) {
        process.stderr.write('FAKE_RAW_STDERR active error\\n');
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({ data: readActive() }) + '\\n');
      process.exit(0);
    };
    const delayRaw = readControl('active.delay') || process.env.FAKE_ACTIVE_DELAY_MS || '';
    const activeDelay = Number(delayRaw);
    if (Number.isFinite(activeDelay) && activeDelay > 0) setTimeout(respond, activeDelay);
    else respond();
    return;
  }

  if (method === 'get' && url === '/api/project') {
    append(lookupLog, 'project-list ' + process.cwd());
    const respond = () => {
      if (fs.existsSync(path.join(stateDir, 'lookup-projects.error'))) {
        process.stderr.write('FAKE_RAW_STDERR lookup error\\n');
        process.exit(1);
      }
      if (fs.existsSync(path.join(stateDir, 'lookup-projects.invalid'))) {
        process.stdout.write('{not json');
        process.exit(0);
      }
      let content = '[]';
      try {
        content = fs.readFileSync(path.join(stateDir, 'lookup-projects.json'), 'utf8');
      } catch {}
      process.stdout.write(content + '\\n');
      process.exit(0);
    };
    const delayRaw = readControl('lookup-projects.delay');
    const delay = Number(delayRaw);
    if (Number.isFinite(delay) && delay > 0) setTimeout(respond, delay);
    else respond();
    return;
  }

  if (method === 'get' && url.startsWith('/api/session?')) {
    append(lookupLog, 'sessions-api ' + url);
    const respond = () => {
      if (fs.existsSync(path.join(stateDir, 'lookup-sessions.error'))) {
        process.stderr.write('FAKE_RAW_STDERR lookup error\\n');
        process.exit(1);
      }
      if (fs.existsSync(path.join(stateDir, 'lookup-sessions.invalid'))) {
        process.stdout.write('{not json');
        process.exit(0);
      }
      const file = url.includes('cursor=') ? 'lookup-sessions-page2.json' : 'lookup-sessions.json';
      let content = '[]';
      try {
        content = fs.readFileSync(path.join(stateDir, file), 'utf8');
      } catch {}
      process.stdout.write(content + '\\n');
      process.exit(0);
    };
    const delayRaw = readControl('lookup-sessions.delay');
    const delay = Number(delayRaw);
    if (Number.isFinite(delay) && delay > 0) setTimeout(respond, delay);
    else respond();
    return;
  }

  if (method === 'get' && url.startsWith('/api/session/')) {
    const id = decodeURIComponent(url.slice('/api/session/'.length));
    const missing = process.env.FAKE_MISSING_SESSION || '';
    if (missing === '1' || missing === id) {
      process.stdout.write(JSON.stringify({ _tag: 'SessionNotFoundError', message: 'session not found' }) + '\\n');
      process.stderr.write('HTTP 404 Not Found\\n');
      process.exit(1);
    }
    const data = { id };
    let sessionDirectory = '';
    try {
      sessionDirectory = readControl('session.directory');
    } catch {}
    if (sessionDirectory) data.location = { directory: sessionDirectory };
    process.stdout.write(JSON.stringify({ data }) + '\\n');
    process.exit(0);
  }

  if (method === 'post' && url.startsWith('/api/session/') && url.endsWith('/interrupt')) {
    const id = decodeURIComponent(url.slice('/api/session/'.length, -'/interrupt'.length));
    if (process.env.FAKE_INTERRUPT_FAIL === '1') {
      process.stderr.write('FAKE_RAW_STDERR interrupt failed\\n');
      process.exit(1);
    }
    append(interruptLog, id);
    if (process.env.FAKE_INTERRUPT_NOOP !== '1') removeActive(id);
    process.stdout.write(JSON.stringify({ interrupted: true }) + '\\n');
    process.exit(0);
  }

  process.stderr.write('unknown api\\n');
  process.exit(1);
}

if (args[0] === 'run') {
  const sessionIdx = args.indexOf('--session');
  if (sessionIdx < 0) {
    process.stderr.write('run requires --session\\n');
    process.exit(1);
  }
  const id = args[sessionIdx + 1] || '';
  append(runLog, id);
  try {
    fs.writeFileSync(path.join(stateDir, 'run.pid'), String(process.pid));
  } catch {}
  const heartbeat = setInterval(() => {
    try {
      fs.writeFileSync(path.join(stateDir, 'heartbeat'), String(Date.now()));
    } catch {}
  }, 40);

  const active = readActive();
  const activeEntry = { type: 'running' };
  const activeTtlRaw = process.env.FAKE_ACTIVE_TTL_MS || '';
  const activeTtl = Number(activeTtlRaw);
  if (activeTtlRaw !== '' && Number.isFinite(activeTtl)) {
    activeEntry.expiresAt = Date.now() + activeTtl;
  }
  active[id] = activeEntry;
  writeActive(active);

  let cleaned = false;
  const keepActive = process.env.FAKE_KEEP_ACTIVE === '1';
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    if (!keepActive) removeActive(id);
  }
  process.on('exit', cleanup);
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });

  process.stderr.write('FAKE_RAW_STDERR\\n');

  const prompt = args[args.length - 1] || '';
  try {
    fs.writeFileSync(
      path.join(stateDir, 'run.args.json'),
      JSON.stringify({ args, cwd: process.cwd() })
    );
    fs.writeFileSync(path.join(stateDir, 'run.prompt'), prompt);
  } catch {}

  if (prompt.includes('Черновой план презентации: ')) {
    let exportDeckFile = '';
    let exportPlanFile = '';
    let exportOutFile = '';
    let exportSkillPath = '';
    for (const line of prompt.split('\\n')) {
      if (line.startsWith('Файл колоды: ')) {
        exportDeckFile = line.slice('Файл колоды: '.length).trim();
      } else if (line.startsWith('Черновой план презентации: ')) {
        exportPlanFile = line.slice('Черновой план презентации: '.length).trim();
      } else if (line.startsWith('Готовый файл: ')) {
        exportOutFile = line.slice('Готовый файл: '.length).trim();
      } else if (line.startsWith('Правила формата плана и экспорта смотри в ')) {
        exportSkillPath = line
          .slice('Правила формата плана и экспорта смотри в '.length)
          .trim();
      }
    }
    const scriptMatch = /"([^"]*export-pptx\\.cjs)"/.exec(prompt);
    const scriptFile = scriptMatch ? scriptMatch[1] : '';
    try {
      fs.writeFileSync(
        path.join(stateDir, 'export.args.json'),
        JSON.stringify({ args, cwd: process.cwd() })
      );
    } catch {}

    const exportMode = readControl('export.mode');
    const exportEdit = readControl('export.edit');

    if (exportMode === 'error') {
      cleanup();
      process.exit(1);
    }
    if (exportMode === 'hang') {
      setTimeout(() => {
        cleanup();
        process.exit(0);
      }, 5000);
      return;
    }
    if (exportMode === 'spam') {
      const chunk = 'X'.repeat(1024 * 1024);
      for (let i = 0; i < 3; i += 1) {
        try {
          fs.writeSync(1, chunk);
        } catch {}
      }
      cleanup();
      process.exit(0);
    }

    const exportDelayRaw = readControl('export.delay');
    const exportDelay = Number(exportDelayRaw);
    if (exportDelayRaw !== '' && Number.isFinite(exportDelay) && exportDelay > 0) {
      const sab = new SharedArrayBuffer(4);
      Atomics.wait(new Int32Array(sab), 0, 0, exportDelay);
    }

    if (exportEdit) {
      if (exportEdit === 'bad-json') {
        fs.writeFileSync(exportPlanFile, '{broken');
      } else if (exportEdit === 'invalid-schema') {
        fs.writeFileSync(exportPlanFile, '{"version":1,"slides":[]}');
      } else if (exportEdit === 'recreate') {
        execFileSync(process.execPath, [
          scriptFile,
          'plan',
          '--deck',
          exportDeckFile,
          '--out',
          exportPlanFile,
        ]);
      } else {
        const editedPlan = JSON.parse(fs.readFileSync(exportPlanFile, 'utf8'));
        if (exportEdit === 'notes') {
          for (const slide of editedPlan.slides) slide.notes = 'Заметки ИИ';
        } else if (exportEdit === 'split') {
          const firstSlide = editedPlan.slides[0];
          const firstBlocks = Array.isArray(firstSlide.blocks) ? firstSlide.blocks : [];
          const makePart = (partBlocks) => {
            const part = { title: firstSlide.title };
            if (firstSlide.lead !== undefined) part.lead = firstSlide.lead;
            if (firstSlide.note !== undefined) part.note = firstSlide.note;
            part.blocks = partBlocks;
            part.notes = 'Заметки ИИ';
            return part;
          };
          editedPlan.slides.splice(
            0,
            1,
            makePart(firstBlocks.slice(0, 1)),
            makePart(firstBlocks.slice(1))
          );
        } else if (exportEdit === 'drop') {
          editedPlan.slides.splice(0, 1);
        } else if (exportEdit === 'reorder' && editedPlan.slides.length >= 2) {
          const tmpSlide = editedPlan.slides[0];
          editedPlan.slides[0] = editedPlan.slides[1];
          editedPlan.slides[1] = tmpSlide;
        }
        let serialized = JSON.stringify(editedPlan, null, 2) + '\\n';
        if (exportEdit === 'lose-number') {
          serialized = serialized.replace('18', '19');
        }
        fs.writeFileSync(exportPlanFile, serialized);
      }
    }

    if (exportMode === 'bad-plan-and-pptx') {
      fs.writeFileSync(exportPlanFile, '{broken');
      fs.writeFileSync(exportOutFile, 'not-a-zip');
      cleanup();
      process.exit(0);
    }

    try {
      execFileSync(process.execPath, [
        scriptFile,
        'build',
        '--plan',
        exportPlanFile,
        '--out',
        exportOutFile,
      ]);
    } catch {}
    try {
      execFileSync(process.execPath, [scriptFile, 'check', '--file', exportOutFile]);
    } catch {}
    if (exportMode === 'bad-pptx') {
      fs.writeFileSync(exportOutFile, 'not-a-zip');
    } else if (exportMode === 'mkdir-out') {
      try {
        fs.rmSync(exportOutFile, { force: true });
      } catch {}
      fs.mkdirSync(exportOutFile);
    }
    finish();
    return;
  }

  let deckFile = process.env.FAKE_DECK_FILE || null;
  for (const line of prompt.split('\\n')) {
    if (line.startsWith('Файл колоды: ')) {
      deckFile = path.resolve(process.cwd(), line.slice('Файл колоды: '.length).trim());
      break;
    }
  }
  const editControl = readControl('edit');
  const editMode = editControl || process.env.FAKE_EDIT;
  if (editMode && deckFile) {
    if (editMode === 'valid') {
      fs.writeFileSync(deckFile, '<section><h2>Изменено</h2><p>Новое</p></section>\\n');
    } else if (editMode === 'canonical') {
      fs.writeFileSync(deckFile, '<section><h2>Сравнение</h2><div class="bars"><div class="bar-row"><div class="bar-label">A</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div></section>\\n');
    } else if (editMode === 'invalid') {
      fs.writeFileSync(deckFile, '<section><script>alert(1)</script></section>\\n');
    }
  }

  function finish() {
    const answerControl = readControl('answer');
    const answer = answerControl || process.env.FAKE_ANSWER || 'ok';
    const events = [
      { type: 'step_start', sessionID: id, part: { messageID: 'm1', type: 'step-start' } },
      { type: 'text', part: { messageID: 'm1', type: 'text', text: answer } },
    ];
    for (const event of events) {
      process.stdout.write(JSON.stringify(event) + '\\n');
    }
    let code = Number(process.env.FAKE_EXIT_CODE || '0');
    const runExitControl = readControl('run.exit');
    if (runExitControl !== '') {
      const dynamicExit = Number(runExitControl);
      if (Number.isFinite(dynamicExit)) code = dynamicExit;
    }
    cleanup();
    process.exit(code);
  }

  const spam = readControl('spam') === '1' || process.env.FAKE_RUN_SPAM === '1';
  if (spam) {
    const chunk = 'X'.repeat(64 * 1024);
    for (let i = 0; i < 40; i += 1) {
      try {
        fs.writeSync(1, chunk);
      } catch {}
    }
  }

  let delay = Number(process.env.FAKE_DELAY_MS || '0');
  const delayControl = readControl('delay');
  if (delayControl !== '') {
    const dynamic = Number(delayControl);
    if (Number.isFinite(dynamic) && dynamic >= 0) delay = dynamic;
  }
  if (delay > 0) setTimeout(finish, delay);
  else finish();
  return;
}

process.exit(1);
`;

const DECK_ORIGINAL = '<section><h2>Оригинал</h2><p>Текст слайда</p></section>\n';
const DECK_ORIGINAL_B = '<section><h2>B</h2><p>Другая колода</p></section>\n';
const DECK_CANONICAL =
  '<section><h2>Сравнение</h2><div class="bars"><div class="bar-row"><div class="bar-label">A</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div></section>\n';
const DECK_EXPORT =
  '<section><h2>Итоги 2026</h2><p class="lead">Рост 18%</p><p>Планы 2027</p><p class="note">Источник</p></section>\n<section><h2>Бюджет</h2><ul><li>10 млн</li><li>20 млн</li></ul></section>\n';

function makeQaWorkspace(options = {}) {
  const root = makeTmp();
  const slidesDir = path.join(root, '.slides');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(slidesDir, '.server'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const fakeBin = path.join(root, 'fake-opencode');
  fs.writeFileSync(fakeBin, FAKE_OPENCODE, { mode: 0o755 });
  fs.chmodSync(fakeBin, 0o755);
  const decks = options.decks || { a: DECK_ORIGINAL };
  for (const [topic, content] of Object.entries(decks)) {
    fs.writeFileSync(path.join(slidesDir, `${topic}.html`), content);
  }
  const ws = { root, slidesDir, stateDir, fakeBin };
  writeLookup(
    ws,
    [{ id: 'p1', canonical: root }],
    [
      { id: 'a', title: 'a', projectID: 'p1', location: { directory: root } },
      { id: 'b', title: 'b', projectID: 'p1', location: { directory: root } },
    ]
  );
  return ws;
}

function writeLookup(ws, projects, sessions) {
  fs.writeFileSync(path.join(ws.stateDir, 'lookup-projects.json'), JSON.stringify(projects));
  fs.writeFileSync(path.join(ws.stateDir, 'lookup-sessions.json'), JSON.stringify(sessions));
}

function readDeckFile(ws, topic) {
  return fs.readFileSync(path.join(ws.slidesDir, `${topic}.html`), 'utf8');
}

function makeGenerationWorkspace(sessionIds) {
  const ws = makeQaWorkspace({ decks: {} });
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    sessionIds.map((id) => ({
      id,
      title: id,
      projectID: 'p1',
      location: { directory: ws.root },
    }))
  );
  return ws;
}

function setControl(ws, name, value) {
  fs.writeFileSync(path.join(ws.stateDir, name), value);
}

function spawnQaServer(ws, options = {}) {
  return spawnServer(['--dir', ws.slidesDir, '--port', '0'], {
    env: {
      SLIDES_QA_OPENCODE_BIN: ws.fakeBin,
      FAKE_STATE_DIR: ws.stateDir,
      FAKE_SLIDES_DIR: ws.slidesDir,
      SLIDES_QA_POLL_INTERVAL_MS: '20',
      ...(options.env || {}),
    },
  });
}

function postJson(port, reqPath, payload, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.origin !== null) {
    headers.Origin =
      options.origin === undefined ? `http://127.0.0.1:${port}` : options.origin;
  }
  const hasContentType = Object.keys(headers).some(
    (key) => key.toLowerCase() === 'content-type'
  );
  if (!hasContentType) headers['Content-Type'] = 'application/json';
  const body =
    options.body !== undefined
      ? options.body
      : JSON.stringify(payload === undefined ? {} : payload);
  return httpRequest(port, reqPath, { method: 'POST', headers, body });
}

function reloadCount(sse) {
  return sse.data.split('event: reload').length - 1;
}

async function waitForServerState(port, topic, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const r = await httpRequest(port, `/api/sessions/${topic}/state`);
      if (r.status === 200) {
        last = JSON.parse(r.body);
        if (predicate(last)) return last;
      }
    } catch {
      // server may still be starting/stopping
    }
    await sleep(20);
  }
  assert.fail(`timeout waiting for state; last=${JSON.stringify(last)}`);
}

test('starts, writes state, health, reuses saved port, SIGTERM cleans up', async () => {
  const tmp = makeTmp();
  const srv = spawnServer(['--dir', tmp, '--port', '0']);
  let savedPort;
  let savedUrl;
  try {
    const { line, json } = await srv.waitStarted();
    assert.equal(JSON.parse(line).type, 'server-started');
    assert.equal(json.type, 'server-started');
    assert.ok(Number.isInteger(json.port) && json.port > 0);
    assert.equal(json.url, `http://127.0.0.1:${json.port}/`);
    assert.equal(json.slides_dir, path.resolve(tmp));
    assert.equal(json.pid, srv.child.pid);
    savedPort = json.port;
    savedUrl = json.url;

    const stateDir = path.join(tmp, '.server');
    const infoPath = path.join(stateDir, 'info.json');
    const portPath = path.join(stateDir, 'port');

    const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
    assert.deepEqual(info, {
      url: `http://127.0.0.1:${json.port}/`,
      slides_dir: path.resolve(tmp),
      port: json.port,
      pid: srv.child.pid,
    });
    assert.equal(fs.statSync(infoPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(portPath).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(portPath, 'utf8').trim(), String(json.port));

    const health = await httpRequest(json.port, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(health.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(health.body), {
      ok: true,
      slides_dir: path.resolve(tmp),
      port: json.port,
      qa: true,
    });

    srv.child.kill('SIGTERM');
    const exit = await srv.waitExit(3000);
    assert.equal(exit.code, 0);
    assert.equal(exit.signal, null);
    assert.equal(fs.existsSync(infoPath), false);
    assert.equal(fs.existsSync(portPath), true);
    await assert.rejects(() => httpRequest(json.port, '/health'));
    assert.equal(srv.stdout.trim().split('\n').length, 1);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }

  const srv2 = spawnServer(['--dir', tmp]);
  try {
    const { json } = await srv2.waitStarted();
    assert.equal(json.port, savedPort);
    assert.equal(json.url, savedUrl);
    srv2.child.kill('SIGTERM');
    const exit = await srv2.waitExit(3000);
    assert.equal(exit.code, 0);
  } finally {
    if (!srv2.exitInfo) await srv2.kill();
  }
});

test('creates missing dirs, default dir and Host guard', async () => {
  const tmp = makeTmp();
  const nested = path.join(tmp, 'nested', 'decks');
  const srv = spawnServer(['--dir', nested, '--port', '0']);
  const srvDefault = spawnServer(['--port', '0'], { cwd: tmp });
  try {
    const { json } = await srv.waitStarted();
    assert.equal(json.slides_dir, path.resolve(nested));
    assert.ok(fs.existsSync(nested));
    assert.ok(fs.existsSync(path.join(nested, '.server')));

    const { json: defJson } = await srvDefault.waitStarted();
    assert.equal(defJson.slides_dir, path.resolve(tmp, '.slides'));
    assert.ok(fs.existsSync(path.join(tmp, '.slides')));

    const port = json.port;
    for (const badHost of ['evil.test', 'localhost.evil.test']) {
      const r = await httpRequest(port, '/health', { headers: { Host: badHost } });
      assert.equal(r.status, 403);
      assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.body, 'Forbidden\n');

      const e = await httpRequest(port, '/events?deck=a', {
        headers: { Host: badHost },
      });
      assert.equal(e.status, 403);
      assert.equal(e.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(e.headers['cache-control'], 'no-store');
      assert.equal(e.body, 'Forbidden\n');
    }

    for (const raw of [
      'GET /health HTTP/1.0\r\nConnection: close\r\n\r\n',
      'GET /events?deck=a HTTP/1.0\r\nConnection: close\r\n\r\n',
    ]) {
      const parsed = parseRawResponse(await rawRequest(port, raw));
      assert.equal(parsed.status, 403);
      assert.equal(parsed.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(parsed.headers['cache-control'], 'no-store');
      assert.equal(parsed.body, 'Forbidden\n');
    }

    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, 'localhost']) {
      const r = await httpRequest(port, '/health', { headers: { Host: host } });
      assert.equal(r.status, 200, `Host ${host}`);
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
    if (!srvDefault.exitInfo) await srvDefault.kill();
  }
});

test('routes, template wrapper and error bodies', async () => {
  const tmp = makeTmp();
  const writeDeck = (name, content, mtime) => {
    const filePath = path.join(tmp, name);
    fs.writeFileSync(filePath, content);
    if (mtime) fs.utimesSync(filePath, mtime, mtime);
  };
  writeDeck(
    'a.html',
    '<section><h1>A</h1><p>deck-a-fragment</p></section>',
    new Date('2026-01-01T00:00:00Z')
  );
  writeDeck(
    'b.html',
    '<section><h1>B</h1></section>',
    new Date('2026-03-01T00:00:00Z')
  );
  writeDeck(
    'c.html',
    '<section><h1>C</h1></section>',
    new Date('2026-02-01T00:00:00Z')
  );
  writeDeck(
    'd.html',
    '<section><h1>D</h1></section>',
    new Date('2026-02-01T00:00:00Z')
  );
  writeDeck('plain.html', '<p>без секций</p>', new Date('2026-01-15T00:00:00Z'));
  writeDeck(
    'Bad.Name.html',
    '<section>bad</section>',
    new Date('2026-04-01T00:00:00Z')
  );
  writeDeck(
    '.hidden.html',
    '<section>hidden</section>',
    new Date('2026-04-01T00:00:00Z')
  );
  writeDeck(
    'space name.html',
    '<section>space</section>',
    new Date('2026-04-01T00:00:00Z')
  );

  const fakeBin = path.join(tmp, 'fake-opencode');
  fs.writeFileSync(fakeBin, "#!/usr/bin/env node\nprocess.stdout.write('[]\\n');\n");
  fs.chmodSync(fakeBin, 0o755);

  const emptyDir = makeTmp();
  const srv = spawnServer(['--dir', tmp, '--port', '0'], {
    env: { SLIDES_QA_OPENCODE_BIN: fakeBin },
  });
  const srvEmpty = spawnServer(['--dir', emptyDir, '--port', '0'], {
    env: { SLIDES_QA_OPENCODE_BIN: fakeBin },
  });
  try {
    const { json } = await srv.waitStarted();
    const { json: emptyJson } = await srvEmpty.waitStarted();
    const port = json.port;

    const list = await httpRequest(port, '/');
    assert.equal(list.status, 200);
    assert.equal(list.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(list.headers['cache-control'], 'no-store');
    assert.ok(!list.body.includes('<ul class="topics">'));
    assert.ok(!list.body.includes('Новая тема'));
    assert.ok(!list.body.includes('/api/topics'));
    for (const ignored of ['Bad.Name', '.hidden', 'space name', 'space%20name']) {
      assert.ok(!list.body.includes(ignored), `list must not include ${ignored}`);
    }

    const emptyList = await httpRequest(emptyJson.port, '/');
    assert.equal(emptyList.status, 200);
    assert.ok(!emptyList.body.includes('class="home-error"'));
    assert.ok(!emptyList.body.includes('Новая тема'));

    const deck = await httpRequest(port, '/d/a');
    assert.equal(deck.status, 200);
    assert.ok(deck.headers['content-type'].startsWith('text/html'));
    assert.equal(deck.headers['cache-control'], 'no-store');
    assert.ok(deck.body.includes('deck-a-fragment'));
    assert.ok(deck.body.includes('const DECK = "a";'));
    assert.ok(!deck.body.includes('__DECK__'));
    assert.ok(!deck.body.includes('<!-- CONTENT -->'));

    const plain = await httpRequest(port, '/d/plain');
    assert.equal(plain.status, 200);
    assert.ok(plain.headers['content-type'].startsWith('text/html'));
    assert.ok(plain.body.includes('<section><h1>Пустая колода</h1></section>'));
    assert.ok(plain.body.includes('const DECK = "plain";'));
    assert.ok(!plain.body.includes('без секций'));

    for (const p of ['/d/nope', '/d/Bad.Name', '/d/x/y', '/unknown']) {
      const r = await httpRequest(port, p);
      assert.equal(r.status, 404, p);
      assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.body, 'Not found\n');
    }

    for (const [method, p] of [
      ['POST', '/health'],
      ['POST', '/unknown'],
      ['HEAD', '/'],
    ]) {
      const r = await httpRequest(port, p, { method });
      assert.equal(r.status, 405, `${method} ${p}`);
      assert.equal(r.headers.allow, 'GET');
      assert.equal(r.headers['cache-control'], 'no-store');
      if (method === 'HEAD') {
        assert.equal(r.body, '');
      } else {
        assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
        assert.equal(r.body, 'Method not allowed\n');
      }
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
    if (!srvEmpty.exitInfo) await srvEmpty.kill();
  }
});

test('events validation and topic-scoped reload', async () => {
  const tmp = makeTmp();
  fs.writeFileSync(path.join(tmp, 'a.html'), '<section><h1>A</h1></section>');
  fs.writeFileSync(path.join(tmp, 'b.html'), '<section><h1>B</h1></section>');
  const srv = spawnServer(['--dir', tmp, '--port', '0']);
  let sseA = null;
  let sseB = null;
  let sseMissing = null;
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const missingDeck = await httpRequest(port, '/events');
    assert.equal(missingDeck.status, 400);
    assert.equal(missingDeck.headers['cache-control'], 'no-store');
    assert.equal(missingDeck.body, 'Bad request: missing deck\n');

    for (const query of ['bad%20name', 'bad.name']) {
      const r = await httpRequest(port, `/events?deck=${query}`);
      assert.equal(r.status, 400);
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.body, 'Bad request: invalid deck\n');
    }

    sseMissing = await openSse(port, '/events?deck=missing');
    assert.equal(sseMissing.status, 200);
    assert.equal(sseMissing.headers['content-type'], 'text/event-stream; charset=utf-8');
    assert.equal(sseMissing.headers['cache-control'], 'no-store');
    assert.equal(sseMissing.headers.connection, 'keep-alive');
    await sseMissing.waitFor(': connected\n\n');
    sseMissing.close();
    sseMissing = null;

    sseA = await openSse(port, '/events?deck=a');
    sseB = await openSse(port, '/events?deck=b');
    assert.equal(sseA.status, 200);
    assert.equal(sseB.status, 200);
    await sseA.waitFor(': connected\n\n');
    await sseB.waitFor(': connected\n\n');

    fs.writeFileSync(
      path.join(tmp, 'a.html'),
      '<section><h1>A changed</h1><p>new larger content</p></section>'
    );
    await sseA.waitFor('event: reload\ndata: reload\n\n', 2000);
    await sleep(300);
    assert.ok(!sseB.data.includes('event: reload'));

    fs.writeFileSync(
      path.join(tmp, 'b.html'),
      '<section><h1>B changed</h1><p>another content</p></section>'
    );
    await sseB.waitFor('event: reload\ndata: reload\n\n', 2000);
  } finally {
    if (sseA) sseA.close();
    if (sseB) sseB.close();
    if (sseMissing) sseMissing.close();
    if (!srv.exitInfo) await srv.kill();
  }
});

test('deck route resolves foreign project deck by session id', async () => {
  const root2 = makeTmp();
  fs.mkdirSync(path.join(root2, '.slides'), { recursive: true });
  const foreignDeck =
    '<section><h2>Чужая колода</h2><p>foreign slide</p></section>\n';
  const foreignPath = path.join(root2, '.slides', 'ses_foreign.html');
  fs.writeFileSync(foreignPath, foreignDeck);
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL } });
  writeLookup(
    ws,
    [
      { id: 'p1', canonical: ws.root },
      { id: 'p2', canonical: root2 },
    ],
    [
      { id: 'a', title: 'A', projectID: 'p1', location: { directory: ws.root } },
      { id: 'ses_foreign', title: 'Foreign', projectID: 'p2', location: { directory: root2 } },
    ]
  );
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const page = await httpRequest(port, '/d/ses_foreign');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('Чужая колода'));
    assert.ok(page.body.includes('const DECK = "ses_foreign";'));

    const stateRes = await httpRequest(port, '/api/sessions/ses_foreign/state');
    assert.equal(stateRes.status, 200);
    assert.equal(JSON.parse(stateRes.body).deck, 'ses_foreign');

    setControl(ws, 'edit', 'valid');
    setControl(ws, 'delay', '100');
    const asked = await postJson(port, '/api/sessions/ses_foreign/questions', {
      text: 'Поправь чужую колоду',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const done = await waitForServerState(
      port,
      'ses_foreign',
      (s) =>
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => typeof m.undo_id === 'string')
    );
    assert.ok(fs.readFileSync(foreignPath, 'utf8').includes('Изменено'));
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);

    const undoId = done.messages.find((m) => typeof m.undo_id === 'string').undo_id;
    const undoRes = await postJson(port, '/api/sessions/ses_foreign/undo-slide', {
      undo_id: undoId,
    });
    assert.equal(undoRes.status, 200);
    assert.equal(fs.readFileSync(foreignPath, 'utf8'), foreignDeck);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('deck route falls back to server slidesDir when lookup is unavailable', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'lookup-projects.error', '1');
  setControl(ws, 'lookup-sessions.error', '1');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const page = await httpRequest(port, '/d/a');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('Оригинал'));

    const stateRes = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(stateRes.status, 200);
    assert.equal(JSON.parse(stateRes.body).deck, 'a');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('session API returns 404 for missing deck and invalid id', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const missingState = await httpRequest(port, '/api/sessions/missing/state');
    assert.equal(missingState.status, 404);
    assert.equal(JSON.parse(missingState.body).code, 'NOT_FOUND');

    const invalidState = await httpRequest(port, '/api/sessions/bad.name/state');
    assert.equal(invalidState.status, 404);
    assert.equal(JSON.parse(invalidState.body).code, 'NOT_FOUND');

    const missingQuestions = await postJson(port, '/api/sessions/missing/questions', {
      text: 'q',
      scope: 'deck',
    });
    assert.equal(missingQuestions.status, 404);
    assert.equal(JSON.parse(missingQuestions.body).code, 'NOT_FOUND');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('watcher reloads deck from a foreign project .slides', async () => {
  const root2 = makeTmp();
  const foreignSlidesDir = path.join(root2, '.slides');
  fs.mkdirSync(foreignSlidesDir, { recursive: true });
  const foreignPath = path.join(foreignSlidesDir, 'ses_foreign.html');
  fs.writeFileSync(foreignPath, '<section><h2>Чужая</h2><p>one</p></section>\n');
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL } });
  writeLookup(
    ws,
    [{ id: 'p2', canonical: root2 }],
    [{ id: 'ses_foreign', title: 'Foreign', projectID: 'p2', location: { directory: root2 } }]
  );
  const srv = spawnQaServer(ws);
  let sse = null;
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    sse = await openSse(port, '/events?deck=ses_foreign');
    await sse.waitFor(': connected\n\n');

    const page = await httpRequest(port, '/d/ses_foreign');
    assert.equal(page.status, 200);

    fs.writeFileSync(
      foreignPath,
      '<section><h2>Чужая</h2><p>two changed content</p></section>\n'
    );
    await sse.waitFor('event: reload\ndata: reload\n\n', 3000);
  } finally {
    if (sse) sse.close();
    if (!srv.exitInfo) await srv.kill();
  }
});

test('polling fallback reloads without fs.watch', async () => {
  const { createDeckWatcher } = require('./server.cjs');
  const tmp = makeTmp();
  const deckPath = path.join(tmp, 'a.html');
  fs.writeFileSync(deckPath, '<section><h1>A</h1></section>');
  const reloaded = [];
  let activity = 0;
  const watcher = createDeckWatcher({
    slidesDir: tmp,
    pollMs: 25,
    debounceMs: 10,
    disableWatch: true,
    onReload: (topic) => reloaded.push(topic),
    onActivity: () => {
      activity += 1;
    },
  });
  try {
    await sleep(80);
    fs.writeFileSync(deckPath, '<section><h1>A changed longer</h1></section>');
    const ok = await pollUntil(
      () => reloaded.includes('a') && activity >= 1,
      500,
      10
    );
    assert.ok(ok, `expected reload for a; reloaded=${JSON.stringify(reloaded)} activity=${activity}`);
    assert.ok(reloaded.includes('a'));
    assert.ok(activity >= 1);
  } finally {
    watcher.close();
  }
});

test('explicit busy port fails without fallback', async () => {
  const busy = net.createServer();
  await new Promise((resolve, reject) => {
    busy.once('error', reject);
    busy.listen(0, '127.0.0.1', resolve);
  });
  const busyPort = busy.address().port;
  const tmp = makeTmp();
  const srv = spawnServer(['--dir', tmp, '--port', String(busyPort)]);
  try {
    const exit = await srv.waitExit(2000);
    assert.equal(exit.code, 1);
    assert.equal(srv.stdout, '');
    assert.equal(srv.stderr, `slides server: port ${busyPort} is in use\n`);
    assert.equal(fs.existsSync(path.join(tmp, '.server', 'info.json')), false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
    await new Promise((resolve) => busy.close(resolve));
  }
});

test('no free port after 50 attempts', async () => {
  const sockets = [];
  try {
    for (let port = 4517; port <= 4567; port += 1) {
      const sock = net.createServer();
      try {
        await new Promise((resolve, reject) => {
          sock.once('error', reject);
          sock.listen(port, '127.0.0.1', resolve);
        });
        sockets.push(sock);
      } catch (err) {
        if (err.code === 'EADDRINUSE') {
          try {
            sock.close();
          } catch {
            // ignore
          }
        } else {
          throw err;
        }
      }
    }

    const tmp = makeTmp();
    const srv = spawnServer(['--dir', tmp]);
    try {
      const exit = await srv.waitExit(3000);
      assert.equal(exit.code, 1);
      assert.equal(srv.stderr, 'slides server: no free port after 50 attempts (from 4517)\n');
      assert.equal(srv.stdout, '');
    } finally {
      if (!srv.exitInfo) await srv.kill();
    }
  } finally {
    await Promise.all(
      sockets.map(
        (sock) =>
          new Promise((resolve) => {
            try {
              sock.close(resolve);
            } catch {
              resolve();
            }
          })
      )
    );
  }
});

test('idle timeout shuts down; SSE is not activity', async () => {
  const tmp = makeTmp();
  const srv = spawnServer(['--dir', tmp, '--port', '0'], {
    env: { SLIDES_IDLE_TIMEOUT_MS: '350', SLIDES_IDLE_CHECK_MS: '40' },
  });
  let sse = null;
  try {
    const { json } = await srv.waitStarted();
    const stateDir = path.join(tmp, '.server');
    const infoPath = path.join(stateDir, 'info.json');
    const portPath = path.join(stateDir, 'port');
    assert.equal(fs.existsSync(infoPath), true);

    sse = await openSse(json.port, '/events?deck=missing');
    await sse.waitFor(': connected\n\n');

    const exit = await srv.waitExit(1500);
    assert.equal(exit.code, 0);
    assert.equal(fs.existsSync(infoPath), false);
    assert.equal(fs.existsSync(portPath), true);
    await withTimeout(sse.closed, 500, 'SSE connection was not closed on idle shutdown');
  } finally {
    if (sse) sse.close();
    if (!srv.exitInfo) await srv.kill();
  }
});

test('non-events HTTP request is activity', async () => {
  const tmp = makeTmp();
  const srv = spawnServer(['--dir', tmp, '--port', '0'], {
    env: { SLIDES_IDLE_TIMEOUT_MS: '350', SLIDES_IDLE_CHECK_MS: '40' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const deadline = Date.now() + 600;
    while (Date.now() < deadline) {
      const r = await httpRequest(port, '/health');
      assert.equal(r.status, 200);
      await sleep(100);
    }
    assert.equal(srv.exitInfo, null);
    assert.equal(srv.child.exitCode, null);

    srv.child.kill('SIGTERM');
    const exit = await srv.waitExit(2000);
    assert.equal(exit.code, 0);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('health reports qa; GET state for deck without sessions.json and missing deck 404', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const health = await httpRequest(port, '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), {
      ok: true,
      slides_dir: ws.slidesDir,
      port,
      qa: true,
    });

    const state = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(state.status, 200);
    assert.equal(state.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(state.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(state.body), {
      deck: 'a',
      session: { suffix: 'a', busy: false },
      running: null,
      messages: [],
      tasks: [],
    });
    assert.equal(fs.existsSync(path.join(ws.slidesDir, '.server', 'sessions.json')), false);

    for (const bad of ['nope', 'Bad.Name']) {
      const missing = await httpRequest(port, `/api/sessions/${bad}/state`);
      assert.equal(missing.status, 404, bad);
      assert.equal(missing.headers['content-type'], 'application/json; charset=utf-8');
      const parsed = JSON.parse(missing.body);
      assert.deepEqual(Object.keys(parsed).sort(), ['code', 'error']);
      assert.equal(parsed.code, 'NOT_FOUND');
      assert.equal(typeof parsed.error, 'string');
    }

    const statePost = await httpRequest(port, '/api/sessions/a/state', {
      method: 'POST',
      headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(statePost.status, 405);
    assert.equal(statePost.headers.allow, 'GET');
    assert.equal(JSON.parse(statePost.body).code, 'METHOD_NOT_ALLOWED');

    const questionsGet = await httpRequest(port, '/api/sessions/a/questions');
    assert.equal(questionsGet.status, 405);
    assert.equal(questionsGet.headers.allow, 'POST');
    assert.equal(JSON.parse(questionsGet.body).code, 'METHOD_NOT_ALLOWED');

    const unknown = await httpRequest(port, '/api/unknown');
    assert.equal(unknown.status, 404);
    assert.equal(JSON.parse(unknown.body).code, 'NOT_FOUND');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('state returns cached session.busy and does not wait for slow active probe', async () => {
  const ws = makeQaWorkspace();
  const sessionId = 'a';
  fs.writeFileSync(
    path.join(ws.stateDir, 'active.json'),
    JSON.stringify({ [sessionId]: { type: 'running' } })
  );
  setControl(ws, 'active.delay', '1500');
  setControl(ws, 'delay', '1500');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const startedAt = Date.now();
    const first = await httpRequest(port, '/api/sessions/a/state');
    const firstElapsed = Date.now() - startedAt;
    assert.equal(first.status, 200);
    assert.ok(firstElapsed < 1000, `first state request took ${firstElapsed}ms`);
    assert.equal(JSON.parse(first.body).session.busy, false);

    const busyState = await waitForServerState(
      port,
      'a',
      (s) => s.session.busy === true,
      5000
    );
    assert.equal(busyState.session.busy, true);

    fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Проверка занятости',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);

    const runningState = await waitForServerState(
      port,
      'a',
      (s) => s.running !== null && s.session.busy === true,
      3000
    );
    assert.equal(runningState.session.busy, true);
    assert.ok(
      await pollUntil(() => {
        try {
          const active = JSON.parse(
            fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8')
          );
          return Object.prototype.hasOwnProperty.call(active, sessionId);
        } catch {
          return false;
        }
      }, 5000, 10),
      'fake run did not become active'
    );

    const activeLogPath = path.join(ws.stateDir, 'active.log');
    const countProbes = () =>
      fs.existsSync(activeLogPath)
        ? fs
            .readFileSync(activeLogPath, 'utf8')
            .split('\n')
            .filter((line) => line !== '').length
        : 0;
    const probesBefore = countProbes();
    const duringRun = JSON.parse((await httpRequest(port, '/api/sessions/a/state')).body);
    assert.equal(duringRun.session.busy, true);
    assert.equal(
      countProbes(),
      probesBefore,
      'state poll while running must not probe active sessions'
    );

    await waitForServerState(
      port,
      'a',
      (s) =>
        s.running === null &&
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => m.role === 'assistant'),
      4000
    );

    fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
    const idleState = await waitForServerState(
      port,
      'a',
      (s) => s.session.busy === false,
      5000
    );
    assert.equal(idleState.session.busy, false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST API enforces Origin, JSON content type and 64KB body limit', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const qPath = '/api/sessions/a/questions';

    const noOrigin = await postJson(port, qPath, { text: 'q', scope: 'deck' }, { origin: null });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(JSON.parse(noOrigin.body).code, 'FORBIDDEN');

    const wrongOrigin = await postJson(
      port,
      qPath,
      { text: 'q', scope: 'deck' },
      { origin: 'http://evil.test' }
    );
    assert.equal(wrongOrigin.status, 403);
    assert.equal(JSON.parse(wrongOrigin.body).code, 'FORBIDDEN');

    const wrongPort = await postJson(
      port,
      qPath,
      { text: 'q', scope: 'deck' },
      { origin: `http://127.0.0.1:${port + 1}` }
    );
    assert.equal(wrongPort.status, 403);
    assert.equal(JSON.parse(wrongPort.body).code, 'FORBIDDEN');

    const wrongType = await postJson(port, qPath, null, {
      body: JSON.stringify({ text: 'q', scope: 'deck' }),
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(wrongType.status, 400);
    assert.equal(JSON.parse(wrongType.body).code, 'BAD_REQUEST');

    const tooBig = await postJson(port, qPath, null, {
      body: JSON.stringify({ text: 'x'.repeat(70 * 1024), scope: 'deck' }),
    });
    assert.equal(tooBig.status, 413);
    assert.equal(JSON.parse(tooBig.body).code, 'PAYLOAD_TOO_LARGE');

    const badJson = await postJson(port, qPath, null, { body: '{not json' });
    assert.equal(badJson.status, 400);
    assert.equal(JSON.parse(badJson.body).code, 'BAD_REQUEST');

    const missingDeck = await postJson(port, '/api/sessions/nope/questions', {
      text: 'q',
      scope: 'deck',
    });
    assert.equal(missingDeck.status, 404);
    assert.equal(JSON.parse(missingDeck.body).code, 'NOT_FOUND');

    const viaLocalhost = await postJson(
      port,
      qPath,
      { text: '', scope: 'deck' },
      { origin: `http://localhost:${port}` }
    );
    assert.equal(viaLocalhost.status, 400);
    assert.equal(JSON.parse(viaLocalhost.body).code, 'BAD_REQUEST');

    for (const invalid of [
      { text: 'q', scope: 'bogus' },
      { text: 'q', scope: 'slide' },
      { text: 'q', scope: 'slide', slide: 0 },
      { text: 'q', scope: 'slide', slide: -1 },
      { text: 'q', scope: 'slide', slide: 1.5 },
      { text: 'q', scope: 'slide', slide: '1' },
    ]) {
      const res = await postJson(port, qPath, invalid);
      assert.equal(res.status, 400, JSON.stringify(invalid));
      assert.equal(JSON.parse(res.body).code, 'BAD_REQUEST', JSON.stringify(invalid));
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('question API returns 202, state updates, busy and global running', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL, b: DECK_ORIGINAL_B } });
  setControl(ws, 'delay', '400');
  setControl(ws, 'answer', 'Финальный ответ');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Секретный вопрос',
      scope: 'slide',
      slide: 1,
    });
    assert.equal(asked.status, 202);
    assert.equal(asked.headers['content-type'], 'application/json; charset=utf-8');
    const askedJson = JSON.parse(asked.body);
    assert.deepEqual(Object.keys(askedJson), ['task_id']);
    assert.equal(typeof askedJson.task_id, 'string');

    const stateA = JSON.parse((await httpRequest(port, '/api/sessions/a/state')).body);
    assert.deepEqual(stateA.session, { suffix: 'a', busy: true });
    assert.deepEqual(stateA.running, {
      task_id: askedJson.task_id,
      deck: 'a',
      stopping: false,
    });
    assert.equal(stateA.tasks.length, 1);
    assert.equal(stateA.tasks[0].status, 'running');
    assert.equal(stateA.tasks[0].text, undefined);
    assert.equal(stateA.messages.length, 1);
    assert.equal(stateA.messages[0].role, 'user');

    const stateB = JSON.parse((await httpRequest(port, '/api/sessions/b/state')).body);
    assert.deepEqual(stateB.running, {
      task_id: askedJson.task_id,
      deck: 'a',
      stopping: false,
    });
    assert.deepEqual(stateB.messages, []);

    const busy = await postJson(port, '/api/sessions/b/questions', {
      text: 'Другой',
      scope: 'deck',
    });
    assert.equal(busy.status, 409);
    assert.equal(JSON.parse(busy.body).code, 'BUSY');

    const doneState = await waitForServerState(
      port,
      'a',
      (s) => s.tasks.length === 1 && s.tasks[0].status === 'done' && s.messages.some((m) => m.role === 'assistant')
    );
    assert.equal(doneState.running, null);
    const assistant = doneState.messages.find((m) => m.role === 'assistant');
    assert.equal(assistant.text, 'Финальный ответ');
    assert.equal(doneState.tasks[0].error_code, null);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }

  for (const text of ['Секретный вопрос', 'Финальный ответ', 'FAKE_RAW_STDERR']) {
    assert.ok(!srv.stdout.includes(text), `stdout leaked ${text}`);
    assert.ok(!srv.stderr.includes(text), `stderr leaked ${text}`);
  }
  assert.equal(srv.stdout.trim().split('\n').length, 1);
});

test('cancel API shows stopping, blocks new questions, ends with NOT_RUNNING', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'delay', '5000');
  const srv = spawnQaServer(ws, {
    env: { FAKE_KEEP_ACTIVE: '1', FAKE_INTERRUPT_NOOP: '1' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Долгий вопрос',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const taskId = JSON.parse(asked.body).task_id;

    assert.ok(
      await pollUntil(
        () => {
          try {
            const active = JSON.parse(fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8'));
            return Object.prototype.hasOwnProperty.call(active, 'a');
          } catch {
            return false;
          }
        },
        2000,
        10
      ),
      'fake run did not become active'
    );

    const cancelRes = await postJson(
      port,
      `/api/sessions/a/tasks/${encodeURIComponent(taskId)}/cancel`,
      {}
    );
    assert.equal(cancelRes.status, 200);

    const stoppingState = await waitForServerState(
      port,
      'a',
      (s) => s.running && s.running.stopping === true
    );
    assert.deepEqual(stoppingState.running, {
      task_id: taskId,
      deck: 'a',
      stopping: true,
    });
    assert.equal(stoppingState.tasks[0].status, 'running');

    const during = await postJson(port, '/api/sessions/a/questions', {
      text: 'Второй',
      scope: 'deck',
    });
    assert.equal(during.status, 409);
    assert.equal(JSON.parse(during.body).code, 'BUSY');

    fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
    const stoppedState = await waitForServerState(
      port,
      'a',
      (s) => s.running === null && s.tasks[0].status === 'cancelled'
    );
    assert.equal(stoppedState.running, null);
    assert.equal(stoppedState.tasks[0].status, 'cancelled');
    assert.equal(stoppedState.tasks[0].error_code, 'CANCELLED');

    const finishedCancel = await postJson(
      port,
      `/api/sessions/a/tasks/${encodeURIComponent(taskId)}/cancel`,
      {}
    );
    assert.equal(finishedCancel.status, 409);
    assert.equal(JSON.parse(finishedCancel.body).code, 'NOT_RUNNING');

    const unknownCancel = await postJson(port, '/api/sessions/a/tasks/q_missing/cancel', {});
    assert.equal(unknownCancel.status, 404);
    assert.equal(JSON.parse(unknownCancel.body).code, 'NOT_FOUND');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('watcher guard and reload: valid edit one reload, undo one reload, invalid no reload', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL, b: DECK_ORIGINAL_B } });
  setControl(ws, 'edit', 'valid');
  setControl(ws, 'delay', '800');
  setControl(ws, 'answer', 'Ответ');
  const srv = spawnQaServer(ws);
  let sseA = null;
  let sseB = null;
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    sseA = await openSse(port, '/events?deck=a');
    sseB = await openSse(port, '/events?deck=b');
    await sseA.waitFor(': connected\n\n');
    await sseB.waitFor(': connected\n\n');

    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Поправь слайд',
      scope: 'slide',
      slide: 1,
    });
    assert.equal(asked.status, 202);

    assert.ok(
      await pollUntil(() => readDeckFile(ws, 'a').includes('Изменено'), 2000, 10),
      'fake valid edit did not happen'
    );
    await sleep(350);
    assert.equal(reloadCount(sseA), 0, 'reload leaked before validation completed');
    assert.equal(reloadCount(sseB), 0);

    const doneState = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => typeof m.undo_id === 'string')
    );
    assert.equal(doneState.running, null);
    assert.ok(await pollUntil(() => reloadCount(sseA) === 1, 2000, 20), 'missing accepted-edit reload');
    await sleep(300);
    assert.equal(reloadCount(sseA), 1);
    assert.equal(reloadCount(sseB), 0);

    const undoId = doneState.messages.find((m) => typeof m.undo_id === 'string').undo_id;
    const undoRes = await postJson(port, '/api/sessions/a/undo-slide', { undo_id: undoId });
    assert.equal(undoRes.status, 200);
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    assert.ok(await pollUntil(() => reloadCount(sseA) === 2, 2000, 20), 'missing undo reload');
    await sleep(300);
    assert.equal(reloadCount(sseA), 2);

    const staleUndo = await postJson(port, '/api/sessions/a/undo-slide', { undo_id: undoId });
    assert.equal(staleUndo.status, 409);
    assert.equal(JSON.parse(staleUndo.body).code, 'STALE_UNDO');

    const missingUndo = await postJson(port, '/api/sessions/nope/undo-slide', { undo_id: undoId });
    assert.equal(missingUndo.status, 404);
    assert.equal(JSON.parse(missingUndo.body).code, 'NOT_FOUND');

    setControl(ws, 'delay', '0');
    const askedB = await postJson(port, '/api/sessions/b/questions', {
      text: 'Поправь B',
      scope: 'deck',
    });
    assert.equal(askedB.status, 202);
    const doneB = await waitForServerState(
      port,
      'b',
      (s) =>
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => typeof m.undo_id === 'string')
    );
    await sleep(250);
    assert.equal(reloadCount(sseA), 2);
    const undoIdB = doneB.messages.find((m) => typeof m.undo_id === 'string').undo_id;

    const foreignUndo = await postJson(port, '/api/sessions/a/undo-slide', { undo_id: undoIdB });
    assert.equal(foreignUndo.status, 404);
    assert.equal(JSON.parse(foreignUndo.body).code, 'NOT_FOUND');

    const undoB = await postJson(port, '/api/sessions/b/undo-slide', { undo_id: undoIdB });
    assert.equal(undoB.status, 200);
    assert.equal(readDeckFile(ws, 'b'), DECK_ORIGINAL_B);

    setControl(ws, 'edit', 'invalid');
    const askedInvalid = await postJson(port, '/api/sessions/a/questions', {
      text: 'Сломай разметку',
      scope: 'deck',
    });
    assert.equal(askedInvalid.status, 202);
    const invalidDone = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 2 &&
        s.tasks[1].status === 'done' &&
        s.messages.some((m) => m.text === 'Правка отклонена проверкой разметки')
    );
    assert.equal(invalidDone.running, null);
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    assert.ok(!invalidDone.messages.some((m) => m.task_id === invalidDone.tasks[1].id && typeof m.undo_id === 'string'));
    await sleep(400);
    assert.equal(reloadCount(sseA), 2, 'invalid edit must not reload');
    assert.equal(reloadCount(sseB), 2, 'B has its own reloads only');
  } finally {
    if (sseA) sseA.close();
    if (sseB) sseB.close();
    if (!srv.exitInfo) await srv.kill();
  }
});

test('deck route serves snapshot instead of in-flight invalid HTML while guard active', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'edit', 'invalid');
  setControl(ws, 'delay', '800');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Сломай разметку',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const taskId = JSON.parse(asked.body).task_id;

    assert.ok(
      await pollUntil(() => readDeckFile(ws, 'a').includes('<script>'), 2000, 10),
      'fake invalid edit did not happen'
    );
    const state = await waitForServerState(
      port,
      'a',
      (s) => s.tasks.length === 1 && s.tasks[0].status === 'running'
    );
    assert.deepEqual(state.running, { task_id: taskId, deck: 'a', stopping: false });

    const midRun = await httpRequest(port, '/d/a');
    assert.equal(midRun.status, 200);
    assert.ok(midRun.body.includes('Оригинал'));
    assert.ok(!midRun.body.includes('<script>alert(1)</script>'));
    assert.ok(!midRun.body.includes('<script>alert(1)'));

    const done = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => m.text === 'Правка отклонена проверкой разметки')
    );
    assert.equal(done.running, null);
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    const after = await httpRequest(port, '/d/a');
    assert.equal(after.status, 200);
    assert.ok(after.body.includes('Оригинал'));
    assert.ok(!after.body.includes('<script>alert'));
    assert.ok(!after.body.includes('alert(1)'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('GET state polling does not reset idle timeout', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws, {
    env: { SLIDES_IDLE_TIMEOUT_MS: '300', SLIDES_IDLE_CHECK_MS: '30' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const started = Date.now();
    let successes = 0;
    while (Date.now() - started < 1400) {
      if (srv.exitInfo) break;
      try {
        const r = await httpRequest(port, '/api/sessions/a/state');
        if (r.status === 200) successes += 1;
      } catch {
        // server exited
      }
      await sleep(40);
    }
    const exit = srv.exitInfo || (await srv.waitExit(1000));
    assert.equal(exit.code, 0);
    assert.ok(successes >= 2, `expected successful state polls, got ${successes}`);
    assert.ok(Date.now() - started < 1200, 'state polling kept server alive');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('active question prevents idle shutdown, then server exits when done', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'delay', '700');
  const srv = spawnQaServer(ws, {
    env: { SLIDES_IDLE_TIMEOUT_MS: '200', SLIDES_IDLE_CHECK_MS: '20' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Вопрос',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    await waitForServerState(port, 'a', (s) => s.running !== null);
    assert.equal(srv.exitInfo, null);
    await sleep(350);
    assert.equal(srv.exitInfo, null, 'server shut down while question active');
    assert.equal(srv.child.exitCode, null);
    const midState = JSON.parse((await httpRequest(port, '/api/sessions/a/state')).body);
    assert.equal(midState.running.deck, 'a');

    const exit = await srv.waitExit(3000);
    assert.equal(exit.code, 0);
    assert.equal(fs.existsSync(path.join(ws.slidesDir, '.server', 'info.json')), false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('shutdown kills active run and interrupts session without leaking output', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'delay', '10000');
  setControl(ws, 'answer', 'SECRET_ANSWER_XYZ');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'SECRET_QUESTION_XYZ',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    assert.ok(
      await pollUntil(
        () => {
          try {
            const active = JSON.parse(fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8'));
            return (
              Object.prototype.hasOwnProperty.call(active, 'a') &&
              fs.existsSync(path.join(ws.stateDir, 'heartbeat'))
            );
          } catch {
            return false;
          }
        },
        2000,
        10
      ),
      'fake run did not start'
    );

    srv.child.kill('SIGTERM');
    const exit = await srv.waitExit(4000);
    assert.equal(exit.code, 0);

    assert.ok(
      fs.readFileSync(path.join(ws.stateDir, 'interrupt.log'), 'utf8').includes('a'),
      'interrupt was not sent on shutdown'
    );
    const active = JSON.parse(fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8'));
    assert.equal(Object.prototype.hasOwnProperty.call(active, 'a'), false);

    const beat1 = fs.readFileSync(path.join(ws.stateDir, 'heartbeat'), 'utf8').trim();
    await sleep(250);
    const beat2 = fs.readFileSync(path.join(ws.stateDir, 'heartbeat'), 'utf8').trim();
    assert.equal(beat2, beat1, 'fake run process survived server shutdown');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }

  for (const text of [
    'SECRET_QUESTION_XYZ',
    'SECRET_ANSWER_XYZ',
    'FAKE_RAW_STDERR',
  ]) {
    assert.ok(!srv.stdout.includes(text), `stdout leaked ${text}`);
    assert.ok(!srv.stderr.includes(text), `stderr leaked ${text}`);
  }
});

test('integration: question, canonical edit reload and undo, invalid rollback', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws);
  let sse = null;
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const page = await httpRequest(port, '/d/a');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('id="qaPanel"'));
    assert.ok(page.body.includes('qa-panel'));
    assert.ok(page.body.includes('id="qaInput"'));
    assert.ok(page.body.includes('Оригинал'));
    assert.ok(page.body.includes('const DECK = "a";'));
    assert.ok(!page.body.includes('<!-- CONTENT -->'));

    sse = await openSse(port, '/events?deck=a');
    await sse.waitFor(': connected\n\n');

    setControl(ws, 'delay', '200');
    setControl(ws, 'answer', 'Финальный ответ');
    const q1 = await postJson(port, '/api/sessions/a/questions', {
      text: 'Секретный вопрос',
      scope: 'slide',
      slide: 1,
    });
    assert.equal(q1.status, 202);
    const task1 = JSON.parse(q1.body).task_id;
    assert.match(task1, /^q_/);

    const running1 = JSON.parse((await httpRequest(port, '/api/sessions/a/state')).body);
    assert.deepEqual(running1.running, { task_id: task1, deck: 'a', stopping: false });
    assert.equal(running1.tasks[0].status, 'running');

    const done1 = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 1 &&
        s.tasks[0].status === 'done' &&
        s.messages.some((m) => m.role === 'assistant' && m.task_id === task1)
    );
    assert.equal(done1.running, null);
    const answer1 = done1.messages.find((m) => m.role === 'assistant' && m.task_id === task1);
    assert.equal(answer1.text, 'Финальный ответ');
    assert.equal(reloadCount(sse), 0);
    assert.equal(done1.session.suffix, 'a');

    setControl(ws, 'edit', 'canonical');
    setControl(ws, 'delay', '400');
    const q2 = await postJson(port, '/api/sessions/a/questions', {
      text: 'Обнови график',
      scope: 'deck',
    });
    assert.equal(q2.status, 202);
    const task2 = JSON.parse(q2.body).task_id;

    assert.ok(
      await pollUntil(() => readDeckFile(ws, 'a').includes('width: 18%'), 2000, 10),
      'fake canonical edit did not happen'
    );
    assert.equal(reloadCount(sse), 0, 'canonical edit reloaded before validation');
    const done2 = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 2 &&
        s.tasks[1].status === 'done' &&
        s.messages.some(
          (m) => m.role === 'system' && m.task_id === task2 && typeof m.undo_id === 'string'
        )
    );
    assert.equal(done2.running, null);
    assert.equal(readDeckFile(ws, 'a'), DECK_CANONICAL);
    const editSystem = done2.messages.find(
      (m) => m.role === 'system' && m.task_id === task2 && typeof m.undo_id === 'string'
    );
    assert.equal(editSystem.text, 'Колода изменена');
    assert.match(editSystem.undo_id, /^u_/);
    assert.ok(
      await pollUntil(() => reloadCount(sse) === 1, 2000, 20),
      'missing canonical edit reload'
    );
    await sleep(300);
    assert.equal(reloadCount(sse), 1);

    const undoRes = await postJson(port, '/api/sessions/a/undo-slide', {
      undo_id: editSystem.undo_id,
    });
    assert.equal(undoRes.status, 200);
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    assert.ok(
      await pollUntil(() => reloadCount(sse) === 2, 2000, 20),
      'missing undo reload'
    );
    await sleep(300);
    assert.equal(reloadCount(sse), 2);

    const stale = await postJson(port, '/api/sessions/a/undo-slide', {
      undo_id: editSystem.undo_id,
    });
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse(stale.body).code, 'STALE_UNDO');
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);

    setControl(ws, 'edit', 'invalid');
    setControl(ws, 'delay', '0');
    const q3 = await postJson(port, '/api/sessions/a/questions', {
      text: 'Сломай разметку',
      scope: 'deck',
    });
    assert.equal(q3.status, 202);
    const task3 = JSON.parse(q3.body).task_id;
    const done3 = await waitForServerState(
      port,
      'a',
      (s) =>
        s.tasks.length === 3 &&
        s.tasks[2].status === 'done' &&
        s.messages.some(
          (m) =>
            m.role === 'system' &&
            m.task_id === task3 &&
            m.text === 'Правка отклонена проверкой разметки'
        )
    );
    assert.equal(done3.running, null);
    assert.equal(done3.tasks[2].status, 'done');
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    assert.ok(
      !done3.messages.some((m) => m.task_id === task3 && typeof m.undo_id === 'string')
    );
    await sleep(400);
    assert.equal(reloadCount(sse), 2, 'invalid edit must not reload');
  } finally {
    if (sse) sse.close();
    if (!srv.exitInfo) await srv.kill();
  }

  for (const text of [
    'Секретный вопрос',
    'Финальный ответ',
    'FAKE_RAW_STDERR',
  ]) {
    assert.ok(!srv.stdout.includes(text), `stdout leaked ${text}`);
    assert.ok(!srv.stderr.includes(text), `stderr leaked ${text}`);
  }
  assert.equal(srv.stdout.trim().split('\n').length, 1);
});

test('integration: cancel interrupts, reports stopping, blocks new question, ends cancelled', async () => {
  const ws = makeQaWorkspace();
  const sessionId = 'a';
  setControl(ws, 'delay', '5000');
  const srv = spawnQaServer(ws, { env: { SLIDES_QA_POLL_INTERVAL_MS: '300' } });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Долгий вопрос',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const taskId = JSON.parse(asked.body).task_id;
    assert.ok(
      await pollUntil(
        () => {
          try {
            const active = JSON.parse(
              fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8')
            );
            return Object.prototype.hasOwnProperty.call(active, sessionId);
          } catch {
            return false;
          }
        },
        2000,
        10
      ),
      'fake run did not become active'
    );

    const cancelRes = await postJson(
      port,
      `/api/sessions/a/tasks/${encodeURIComponent(taskId)}/cancel`,
      {}
    );
    assert.equal(cancelRes.status, 200);

    const stoppingState = await waitForServerState(
      port,
      'a',
      (s) => s.running && s.running.stopping === true
    );
    assert.deepEqual(stoppingState.running, { task_id: taskId, deck: 'a', stopping: true });
    assert.equal(stoppingState.tasks[0].status, 'running');

    const during = await postJson(port, '/api/sessions/a/questions', {
      text: 'Второй',
      scope: 'deck',
    });
    assert.equal(during.status, 409);
    assert.equal(JSON.parse(during.body).code, 'BUSY');

    const cancelled = await waitForServerState(
      port,
      'a',
      (s) => s.running === null && s.tasks[0].status === 'cancelled'
    );
    assert.equal(cancelled.tasks[0].error_code, 'CANCELLED');
    assert.ok(
      fs.readFileSync(path.join(ws.stateDir, 'interrupt.log'), 'utf8').includes(sessionId),
      'interrupt was not logged'
    );
    assert.ok(!JSON.stringify(cancelled).includes('FAKE_RAW_STDERR'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('failing interrupt logs only INTERRUPT_FAILED without raw CLI output', async () => {
  const ws = makeQaWorkspace();
  const sessionId = 'a';
  setControl(ws, 'delay', '5000');
  const srv = spawnQaServer(ws, { env: { FAKE_INTERRUPT_FAIL: '1' } });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Долгий вопрос',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const taskId = JSON.parse(asked.body).task_id;
    assert.ok(
      await pollUntil(
        () => {
          try {
            const active = JSON.parse(
              fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8')
            );
            return Object.prototype.hasOwnProperty.call(active, sessionId);
          } catch {
            return false;
          }
        },
        2000,
        10
      ),
      'fake run did not become active'
    );

    const cancelRes = await postJson(
      port,
      `/api/sessions/a/tasks/${encodeURIComponent(taskId)}/cancel`,
      {}
    );
    assert.equal(cancelRes.status, 200);
    const cancelled = await waitForServerState(
      port,
      'a',
      (s) => s.running === null && s.tasks[0] && s.tasks[0].status === 'cancelled'
    );
    assert.equal(cancelled.tasks[0].error_code, 'CANCELLED');
    await sleep(50);
    assert.ok(srv.stderr.includes('slides qa: INTERRUPT_FAILED'));
    assert.ok(!srv.stderr.includes('FAKE_RAW_STDERR'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('integration: fallback on short hold timeout reloads once, warns, and offers undo snapshot', async () => {
  const ws = makeQaWorkspace();
  const sessionId = 'a';
  setControl(ws, 'edit', 'canonical');
  setControl(ws, 'delay', '5000');
  const srv = spawnQaServer(ws, {
    env: {
      SLIDES_QA_HOLD_TIMEOUT_MS: '150',
      FAKE_KEEP_ACTIVE: '1',
      FAKE_INTERRUPT_NOOP: '1',
    },
  });
  let sse = null;
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    sse = await openSse(port, '/events?deck=a');
    await sse.waitFor(': connected\n\n');

    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Долгая правка',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    const taskId = JSON.parse(asked.body).task_id;
    assert.ok(
      await pollUntil(
        () => {
          try {
            const active = JSON.parse(
              fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8')
            );
            return Object.prototype.hasOwnProperty.call(active, sessionId);
          } catch {
            return false;
          }
        },
        2000,
        10
      ),
      'fake run did not become active'
    );
    assert.ok(
      await pollUntil(() => readDeckFile(ws, 'a') === DECK_CANONICAL, 2000, 10),
      'fake canonical edit did not happen'
    );

    const cancelRes = await postJson(
      port,
      `/api/sessions/a/tasks/${encodeURIComponent(taskId)}/cancel`,
      {}
    );
    assert.equal(cancelRes.status, 200);

    const warningText = 'Не удалось подтвердить остановку агента — проверьте файл вручную';
    const stopped = await waitForServerState(
      port,
      'a',
      (s) =>
        s.running === null &&
        s.tasks[0].status === 'cancelled' &&
        s.messages.some((m) => m.role === 'system' && m.text === warningText)
    );
    assert.equal(stopped.tasks[0].error_code, 'CANCELLED');
    assert.equal(readDeckFile(ws, 'a'), DECK_CANONICAL);
    const warning = stopped.messages.find(
      (m) => m.role === 'system' && m.text === warningText
    );
    assert.ok(warning);
    assert.match(warning.undo_id, /^u_/);
    assert.ok(
      await pollUntil(() => reloadCount(sse) === 1, 2000, 20),
      'missing fallback reload'
    );
    await sleep(300);
    assert.equal(reloadCount(sse), 1);
    assert.ok(
      fs.readFileSync(path.join(ws.stateDir, 'interrupt.log'), 'utf8').includes(sessionId),
      'interrupt was not logged'
    );

    const undoRes = await postJson(port, '/api/sessions/a/undo-slide', {
      undo_id: warning.undo_id,
    });
    assert.equal(undoRes.status, 200);
    assert.equal(readDeckFile(ws, 'a'), DECK_ORIGINAL);
    assert.ok(
      await pollUntil(() => reloadCount(sse) === 2, 2000, 20),
      'missing fallback undo reload'
    );
  } finally {
    if (sse) sse.close();
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home renders project tree with root sessions, slide marks and generate buttons', async () => {
  const ws = makeQaWorkspace({ decks: { ses_a: DECK_ORIGINAL } });
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    [
      { id: 'ses_a', title: 'Alpha <b>', projectID: 'p1', time: { updated: 200 } },
      { id: 'ses_b', title: 'Beta', projectID: 'p1', time: { updated: 100 } },
      { id: 'ses_child', title: 'Child', projectID: 'p1', parentID: 'ses_a' },
    ]
  );
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(page.headers['cache-control'], 'no-store');
    const body = page.body;

    assert.ok(body.includes('<section class="project">'));
    assert.ok(body.includes(`<h2>${path.basename(ws.root)}</h2>`));
    assert.ok(body.includes('<ul class="sessions">'));
    assert.ok(
      body.includes(
        '<li class="session has-slides"><a href="/d/ses_a">Alpha &lt;b&gt;</a> <span class="marker">слайды</span></li>'
      )
    );
    assert.ok(body.includes('слайды'));
    assert.ok(body.includes('без слайдов'));
    assert.ok(body.includes('data-session-id="ses_b"'));
    assert.ok(body.includes('Сгенерировать слайды'));
    assert.ok(
      body.includes(
        '<li class="session no-slides" data-session-id="ses_b"><span class="session-title">Beta</span> <span class="marker">без слайдов</span> <button type="button" class="generate-slides" data-session-id="ses_b">Сгенерировать слайды</button> <span class="generate-status" role="status"></span></li>'
      )
    );
    assert.ok(body.includes('Alpha &lt;b&gt;'));
    assert.ok(!body.includes('Alpha <b>'));
    assert.ok(!body.includes('ses_child'));
    assert.ok(!body.includes('Новая тема'));
    assert.ok(!body.includes('/api/topics'));
    for (const token of [
      "fetch('/api/sessions/' + encodeURIComponent(id) + '/slides'",
      "'Content-Type': 'application/json'",
      "body: '{}'",
      'Генерируем…',
      'Не удалось сгенерировать слайды',
      "window.location.href = '/d/' + encodeURIComponent(id) + '#1'",
      'generate-status',
      'button.disabled',
    ]) {
      assert.ok(body.includes(token), `home script must include ${token}`);
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home treats empty/invalid deck as no slides', async () => {
  const ws = makeQaWorkspace({ decks: {} });
  fs.writeFileSync(
    path.join(ws.slidesDir, 'ses_b.html'),
    '<section><script>alert(1)</script></section>\n'
  );
  fs.writeFileSync(path.join(ws.slidesDir, 'ses_c.html'), '');
  writeLookup(ws, [{ id: 'p1', canonical: ws.root }], [
    { id: 'ses_b', title: 'Broken', projectID: 'p1' },
    { id: 'ses_c', title: 'Empty', projectID: 'p1' },
  ]);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    const body = page.body;
    assert.ok(body.includes('<li class="session no-slides" data-session-id="ses_b">'));
    assert.ok(body.includes('<li class="session no-slides" data-session-id="ses_c">'));
    assert.ok(!body.includes('has-slides'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home handles unknown projectID via location.directory and no-root sessions without button', async () => {
  const ws = makeQaWorkspace({ decks: {} });
  writeLookup(ws, [{ id: 'p1', canonical: ws.root }], [
    { id: 'ses_x', title: 'Brainstorm', projectID: 'pZ', location: { directory: '/tmp/gamma' } },
    { id: 'ses_y', title: 'Orphan', projectID: 'pZ' },
  ]);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    const body = page.body;
    const sections = body
      .split('<section class="project">')
      .slice(1)
      .map((section) => section.slice(0, section.indexOf('</section>')));
    const gamma = sections.find((section) => section.includes('<h2>gamma</h2>'));
    const unbound = sections.find((section) => section.includes('<h2>Без проекта</h2>'));
    assert.ok(gamma, 'gamma group must be rendered');
    assert.ok(unbound, 'unbound group must be rendered');
    assert.ok(gamma.includes('data-session-id="ses_x"'));
    assert.ok(gamma.includes('class="generate-slides"'));
    assert.ok(gamma.includes('Сгенерировать слайды'));
    assert.ok(unbound.includes('<li class="session no-slides no-root">'));
    assert.ok(!unbound.includes('generate-slides'));
    assert.ok(!unbound.includes('Сгенерировать слайды'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home shows error message when OpenCode lookup fails and keeps health', async () => {
  const ws = makeQaWorkspace();
  writeLookup(ws, [{ id: 'p1', canonical: ws.root }], [
    { id: 'ses_a', title: 'Тема A', projectID: 'p1' },
  ]);
  setControl(ws, 'lookup-sessions.error', '1');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const page = await httpRequest(port, '/');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('class="home-error"'));
    assert.ok(page.body.includes('Не удалось получить проекты и сессии OpenCode'));
    assert.ok(!page.body.includes('FAKE_RAW_STDERR'));
    assert.ok(!srv.stderr.includes('FAKE_RAW_STDERR'));
    const health = await httpRequest(port, '/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home follows sessions cursor pages', async () => {
  const ws = makeQaWorkspace({ decks: {} });
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    { data: [{ id: 'ses_a', title: 'First', projectID: 'p1' }], cursor: { next: 'C1' } }
  );
  fs.writeFileSync(
    path.join(ws.stateDir, 'lookup-sessions-page2.json'),
    JSON.stringify({ data: [{ id: 'ses_b', title: 'Second', projectID: 'p1' }] })
  );
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    const body = page.body;
    assert.ok(body.includes('data-session-id="ses_a"'));
    assert.ok(body.includes('data-session-id="ses_b"'));
    const log = fs.readFileSync(path.join(ws.stateDir, 'lookup.log'), 'utf8');
    assert.ok(log.includes('cursor=C1'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('state polls reuse a cached OpenCode lookup within TTL', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws, { env: { SLIDES_LOOKUP_CACHE_TTL_MS: '2000' } });
  const lookupCount = () => {
    try {
      return fs
        .readFileSync(path.join(ws.stateDir, 'lookup.log'), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('project-list ')).length;
    } catch {
      return 0;
    }
  };
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const first = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(first.status, 200);
    const second = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(second.status, 200);
    assert.equal(lookupCount(), 1, 'repeated state poll within TTL must reuse cached lookup');
    await sleep(2200);
    const third = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(third.status, 200);
    assert.equal(lookupCount(), 2, 'state poll after TTL must refresh lookup');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/topics is removed', async () => {
  const ws = makeQaWorkspace();
  writeLookup(ws, [], []);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/topics', { title: 'Тема' });
    assert.equal(res.status, 404);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(JSON.parse(res.body).code, 'NOT_FOUND');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home page does not block /health while OpenCode lookup is slow', async () => {
  const ws = makeQaWorkspace();
  writeLookup(ws, [{ id: 'p1', canonical: '/tmp/proj' }], [
    { id: 'ses_a', title: 'Тема A', projectID: 'p1' },
  ]);
  setControl(ws, 'lookup-sessions.delay', '1500');
  setControl(ws, 'lookup-projects.delay', '1500');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const home = httpRequest(port, '/');
    await sleep(50);
    const t0 = Date.now();
    const health = await httpRequest(port, '/health');
    assert.equal(health.status, 200);
    const healthElapsed = Date.now() - t0;
    assert.ok(healthElapsed < 300, `health blocked for ${healthElapsed}ms`);
    const homeRes = await home;
    assert.equal(homeRes.status, 200);
    assert.ok(homeRes.body.includes('Тема A'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home page escapes project names with HTML special characters', async () => {
  const ws = makeQaWorkspace();
  const projectName = `proj<&>"'`;
  const sessionTitle = `Тема <A> & "A" 'A'`;
  writeLookup(ws, [{ id: 'p1', canonical: `/tmp/${projectName}` }], [
    { id: 'ses_a', title: sessionTitle, projectID: 'p1' },
  ]);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('<h2>proj&lt;&amp;&gt;&quot;&#39;</h2>'));
    assert.ok(!page.body.includes(`<h2>${projectName}</h2>`));
    assert.ok(
      page.body.includes(
        '<span class="session-title">Тема &lt;A&gt; &amp; &quot;A&quot; &#39;A&#39;</span>'
      )
    );
    assert.ok(!page.body.includes('<span class="session-title">Тема <A>'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/sessions/<id>/slides generates deck from session context and opens it', async () => {
  const ws = makeQaWorkspace({ decks: {} });
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    [
      {
        id: 'ses_gen',
        title: 'Generate',
        projectID: 'p1',
        location: { directory: ws.root },
      },
    ]
  );
  fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
  setControl(ws, 'edit', 'valid');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const res = await postJson(port, '/api/sessions/ses_gen/slides', {});
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'ses_gen' });

    const deckFile = path.join(ws.slidesDir, 'ses_gen.html');
    assert.ok(fs.existsSync(deckFile), 'generated deck file must exist');
    const deckContent = fs.readFileSync(deckFile, 'utf8');
    assert.ok(validateDeckHtml(deckContent).ok, 'generated deck must be valid');

    const recorded = JSON.parse(
      fs.readFileSync(path.join(ws.stateDir, 'run.args.json'), 'utf8')
    );
    const prompt = fs.readFileSync(path.join(ws.stateDir, 'run.prompt'), 'utf8');
    assert.deepEqual(recorded.args, [
      'run',
      '--session',
      'ses_gen',
      '--format',
      'json',
      '--auto',
      prompt,
    ]);
    assert.ok(!recorded.args.includes('--agent'));
    assert.equal(recorded.cwd, ws.root);
    assert.ok(prompt.includes(`Файл колоды: ${deckFile}`));
    assert.ok(prompt.includes('О чём поговорим'));
    for (const token of [
      'h1',
      'h2',
      '.lead',
      'ul',
      'ol',
      '.note',
      '.stats',
      '.bars',
      '.steps',
      '.pros-cons',
      'group-intro',
      'не трогай другие файлы',
      SKILL_PATH,
    ]) {
      assert.ok(prompt.includes(token), `generation prompt must include ${token}`);
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST slides resolves session root via direct session API when lookup fails', async () => {
  const ws = makeGenerationWorkspace([]);
  const foreignRoot = makeTmp();
  setControl(ws, 'lookup-projects.error', '1');
  setControl(ws, 'lookup-sessions.error', '1');
  setControl(ws, 'session.directory', foreignRoot);
  setControl(ws, 'edit', 'valid');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/sessions/ses_direct/slides', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'ses_direct' });
    const deckFile = path.join(foreignRoot, '.slides', 'ses_direct.html');
    assert.ok(fs.existsSync(deckFile), 'direct fallback must write deck under session directory');
    assert.ok(validateDeckHtml(fs.readFileSync(deckFile, 'utf8')).ok);
    const recorded = JSON.parse(
      fs.readFileSync(path.join(ws.stateDir, 'run.args.json'), 'utf8')
    );
    assert.equal(recorded.cwd, foreignRoot);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST slides rejects existing valid deck with ALREADY_EXISTS and overwrites invalid one', async () => {
  const ws = makeGenerationWorkspace(['ses_a', 'ses_bad']);
  fs.writeFileSync(path.join(ws.slidesDir, 'ses_a.html'), DECK_ORIGINAL);
  fs.writeFileSync(
    path.join(ws.slidesDir, 'ses_bad.html'),
    '<section><script>alert(1)</script></section>\n'
  );
  setControl(ws, 'edit', 'valid');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const existing = await postJson(port, '/api/sessions/ses_a/slides', {});
    assert.equal(existing.status, 409);
    assert.equal(JSON.parse(existing.body).code, 'ALREADY_EXISTS');
    assert.equal(readDeckFile(ws, 'ses_a'), DECK_ORIGINAL);
    assert.equal(fs.existsSync(path.join(ws.stateDir, 'run.args.json')), false);

    const overwritten = await postJson(port, '/api/sessions/ses_bad/slides', {});
    assert.equal(overwritten.status, 200);
    assert.deepEqual(JSON.parse(overwritten.body), {
      ok: true,
      session_id: 'ses_bad',
    });
    const content = readDeckFile(ws, 'ses_bad');
    assert.ok(validateDeckHtml(content).ok);
    assert.ok(!content.includes('<script>'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST slides validates session, project root and busy states', async () => {
  const ws = makeGenerationWorkspace([]);
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    [
      { id: 'ses_noroot', title: 'Orphan', projectID: 'pZ', location: { directory: '' } },
      { id: 'ses_active', title: 'Active', projectID: 'p1', location: { directory: ws.root } },
      { id: 'ses_par', title: 'Parallel', projectID: 'p1', location: { directory: ws.root } },
    ]
  );
  fs.writeFileSync(
    path.join(ws.stateDir, 'active.json'),
    JSON.stringify({ ses_active: { type: 'running' } })
  );
  const srv = spawnQaServer(ws, { env: { FAKE_MISSING_SESSION: '1' } });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const invalidId = await postJson(port, '/api/sessions/bad.name/slides', {});
    assert.equal(invalidId.status, 404);
    assert.equal(JSON.parse(invalidId.body).code, 'SESSION_NOT_FOUND');

    const missing = await postJson(port, '/api/sessions/ses_missing/slides', {});
    assert.equal(missing.status, 404);
    assert.equal(JSON.parse(missing.body).code, 'SESSION_NOT_FOUND');

    const noProject = await postJson(port, '/api/sessions/ses_noroot/slides', {});
    assert.equal(noProject.status, 409);
    assert.equal(JSON.parse(noProject.body).code, 'NO_PROJECT');
    assert.equal(fs.existsSync(path.join(ws.stateDir, 'run.args.json')), false);

    const active = await postJson(port, '/api/sessions/ses_active/slides', {});
    assert.equal(active.status, 409);
    assert.equal(JSON.parse(active.body).code, 'SESSION_BUSY');
    assert.equal(fs.existsSync(path.join(ws.stateDir, 'run.args.json')), false);

    setControl(ws, 'delay', '600');
    setControl(ws, 'edit', 'valid');
    const first = postJson(port, '/api/sessions/ses_par/slides', {});
    first.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.args.json')), 3000, 10),
      'fake generation did not start'
    );
    const second = await postJson(port, '/api/sessions/ses_par/slides', {});
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(second.body).code, 'BUSY');

    const firstRes = await first;
    assert.equal(firstRes.status, 200);
    assert.deepEqual(JSON.parse(firstRes.body), { ok: true, session_id: 'ses_par' });

    fs.unlinkSync(path.join(ws.slidesDir, 'ses_par.html'));
    setControl(ws, 'delay', '0');
    const repeat = await postJson(port, '/api/sessions/ses_par/slides', {});
    assert.equal(repeat.status, 200);
    assert.deepEqual(JSON.parse(repeat.body), { ok: true, session_id: 'ses_par' });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST slides maps failures safely', async () => {
  const ws = makeGenerationWorkspace(['ses_exit', 'ses_invalid', 'ses_spam']);
  setControl(ws, 'run.exit', '1');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const exitRes = await postJson(port, '/api/sessions/ses_exit/slides', {});
    assert.equal(exitRes.status, 502);
    assert.equal(JSON.parse(exitRes.body).code, 'GENERATION_FAILED');
    assert.ok(!exitRes.body.includes('FAKE_RAW_STDERR'));

    setControl(ws, 'run.exit', '0');
    setControl(ws, 'edit', 'invalid');
    const invalidRes = await postJson(port, '/api/sessions/ses_invalid/slides', {});
    assert.equal(invalidRes.status, 502);
    assert.equal(JSON.parse(invalidRes.body).code, 'INVALID_DECK');
    assert.equal(fs.existsSync(path.join(ws.slidesDir, 'ses_invalid.html')), false);

    setControl(ws, 'edit', '');
    setControl(ws, 'spam', '1');
    const spamRes = await postJson(port, '/api/sessions/ses_spam/slides', {});
    assert.equal(spamRes.status, 502);
    assert.equal(JSON.parse(spamRes.body).code, 'GENERATION_FAILED');
    assert.ok(!spamRes.body.includes('XXXXXXXX'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
  for (const text of ['FAKE_RAW_STDERR', 'XXXXXXXX']) {
    assert.ok(!srv.stdout.includes(text), `stdout leaked ${text}`);
    assert.ok(!srv.stderr.includes(text), `stderr leaked ${text}`);
  }

  const wsTimeout = makeGenerationWorkspace(['ses_timeout']);
  setControl(wsTimeout, 'delay', '5000');
  setControl(wsTimeout, 'edit', 'invalid');
  const srvTimeout = spawnQaServer(wsTimeout, {
    env: { SLIDES_GENERATE_TIMEOUT_MS: '1000' },
  });
  try {
    const { json } = await srvTimeout.waitStarted();
    const res = await postJson(json.port, '/api/sessions/ses_timeout/slides', {});
    assert.equal(res.status, 504);
    assert.equal(JSON.parse(res.body).code, 'TIMEOUT');
    assert.ok(!res.body.includes('FAKE_RAW_STDERR'));
    assert.equal(
      fs.existsSync(path.join(wsTimeout.slidesDir, 'ses_timeout.html')),
      false,
      'partial deck file must be removed after timeout'
    );
    const pid = Number(
      fs.readFileSync(path.join(wsTimeout.stateDir, 'run.pid'), 'utf8').trim()
    );
    assert.ok(
      await pollUntil(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        2000,
        20
      ),
      'timed out generation process must be killed'
    );
  } finally {
    if (!srvTimeout.exitInfo) await srvTimeout.kill();
  }
});

test('home generate button script static contract', async () => {
  const ws = makeGenerationWorkspace(['ses_home']);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    const body = page.body;
    for (const token of [
      'class="generate-slides"',
      'data-session-id="ses_home"',
      "fetch('/api/sessions/' + encodeURIComponent(id) + '/slides'",
      'Генерируем…',
      'Сгенерировать слайды',
      "window.location.href = '/d/' + encodeURIComponent(id) + '#1'",
    ]) {
      assert.ok(body.includes(token), `home script must include ${token}`);
    }
    assert.ok(!body.includes('/api/topics'));
    assert.ok(!body.includes('Новая тема'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('generation blocks idle shutdown and is killed on shutdown', async () => {
  const ws = makeGenerationWorkspace(['ses_idle']);
  setControl(ws, 'delay', '10000');
  const srv = spawnQaServer(ws, {
    env: { SLIDES_IDLE_TIMEOUT_MS: '200', SLIDES_IDLE_CHECK_MS: '20' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const pending = postJson(port, '/api/sessions/ses_idle/slides', {});
    pending.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')), 3000, 10),
      'fake generation did not start'
    );
    await sleep(350);
    assert.equal(srv.exitInfo, null, 'server shut down while generation active');
    const health = await httpRequest(port, '/health');
    assert.equal(health.status, 200);
    const pid = Number(fs.readFileSync(path.join(ws.stateDir, 'run.pid'), 'utf8').trim());
    srv.child.kill('SIGTERM');
    const exit = await srv.waitExit(4000);
    assert.equal(exit.code, 0);
    assert.ok(
      await pollUntil(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        2000,
        20
      ),
      'generation child must be killed on shutdown'
    );
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('template static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const required = [
    '<!-- CONTENT -->',
    'const DECK = "__DECK__";',
    'main class="stage" id="stage"',
    'min(100vw, calc(100vh * 16 / 9))',
    'min(100vh, calc(100vw * 9 / 16))',
    'container-type: size',
    'max(',
    'cqw',
    '#2563eb',
    '.stats',
    '.stat-num',
    '.stat-label',
    '.bars',
    '.bar-row',
    '.bar-label',
    '.bar-track',
    '.bar-fill',
    '.bar-value',
    '.pros-cons',
    '.pros',
    '.cons',
    '.steps',
    '.step-num',
    '.step-text',
    '.lead',
    'ArrowRight',
    'ArrowLeft',
    'PageDown',
    'PageUp',
    'Home',
    'End',
    "replaceState(null, '', location.pathname + location.search + '#' + n)",
    "new EventSource('/events?deck=' + encodeURIComponent(DECK))",
    'location.reload()',
    'Сервер слайдов остановлен — переподключаюсь…',
    'disconnected',
  ];
  for (const needle of required) {
    assert.ok(html.includes(needle), `template missing: ${needle}`);
  }
  const forbidden = ['transform: scale', '<link', '<script src', 'http://', 'https://'];
  for (const needle of forbidden) {
    assert.ok(!html.includes(needle), `template must not contain: ${needle}`);
  }
});

function loadDeckStateLogic() {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const match = /<script id="deck-state-logic">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match, 'template must contain <script id="deck-state-logic">');
  const sandbox = { window: {} };
  vm.runInNewContext(match[1], sandbox);
  const api = sandbox.window.SlidesDeckState;
  assert.ok(api, 'deck-state-logic must define window.SlidesDeckState');
  return {
    serialize: api.serialize,
    parse(raw) {
      const parsed = api.parse(raw);
      if (parsed === null) return null;
      return { slideCount: parsed.slideCount, groupIndices: Array.from(parsed.groupIndices) };
    },
    resolveInitialSlide: api.resolveInitialSlide,
  };
}

test('template deck state logic parse', () => {
  const deckState = loadDeckStateLogic();
  assert.deepEqual(deckState.parse('{"slideCount":5,"groupIndices":[0,2]}'), {
    slideCount: 5,
    groupIndices: [0, 2],
  });
  assert.deepEqual(deckState.parse('{"slideCount":0,"groupIndices":[]}'), {
    slideCount: 0,
    groupIndices: [],
  });
  assert.deepEqual(deckState.parse('{"slideCount":3,"groupIndices":[0],"extra":1}'), {
    slideCount: 3,
    groupIndices: [0],
  });
  for (const raw of [
    '',
    '{broken',
    '[]',
    'null',
    '"text"',
    '42',
    '{"slideCount":1.5,"groupIndices":[0]}',
    '{"slideCount":-1,"groupIndices":[0]}',
    '{"slideCount":0,"groupIndices":[-1]}',
    '{"slideCount":0,"groupIndices":[1.5]}',
    '{"slideCount":0,"groupIndices":["0"]}',
    '{"slideCount":0,"groupIndices":[null]}',
    '{"slideCount":0,"groupIndices":null}',
    '{"slideCount":0}',
    '{"groupIndices":[0]}',
    '{"slideCount":"5","groupIndices":[0]}',
  ]) {
    assert.equal(deckState.parse(raw), null, JSON.stringify(raw));
  }
  assert.equal(deckState.parse(null), null);
  assert.equal(deckState.parse(undefined), null);
});

test('template deck state logic serialize', () => {
  const deckState = loadDeckStateLogic();
  const raw = deckState.serialize(8, [0, 5]);
  assert.equal(raw, '{"slideCount":8,"groupIndices":[0,5]}');
  assert.deepEqual(deckState.parse(raw), { slideCount: 8, groupIndices: [0, 5] });
  const zero = deckState.serialize(0, []);
  assert.equal(zero, '{"slideCount":0,"groupIndices":[]}');
  assert.deepEqual(deckState.parse(zero), { slideCount: 0, groupIndices: [] });
});

test('template deck state logic resolveInitialSlide', () => {
  const deckState = loadDeckStateLogic();
  // нет previous → hash или 1 при невалидном hash
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], null, 2), 2);
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], undefined, 2), 2);
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], null, 0), 1);
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], null, -1), 1);
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], null, NaN), 1);
  // новый блок в конце
  assert.equal(
    deckState.resolveInitialSlide(8, [0, 5], { slideCount: 5, groupIndices: [0] }, 2),
    6
  );
  // несколько новых групп сразу → первая новая
  assert.equal(
    deckState.resolveInitialSlide(9, [0, 5, 7], { slideCount: 5, groupIndices: [0] }, 2),
    6
  );
  // группа с индексом из previous.groupIndices пропускается
  assert.equal(
    deckState.resolveInitialSlide(9, [0, 5, 7], { slideCount: 5, groupIndices: [0, 5] }, 2),
    8
  );
  // слайды добавлены без новой группы → hash
  assert.equal(
    deckState.resolveInitialSlide(8, [0], { slideCount: 5, groupIndices: [0] }, 2),
    2
  );
  // группа была раньше (индекс < previous.slideCount) → hash
  assert.equal(
    deckState.resolveInitialSlide(8, [0, 3], { slideCount: 5, groupIndices: [0] }, 2),
    2
  );
  // тот же размер → hash
  assert.equal(
    deckState.resolveInitialSlide(5, [0, 5], { slideCount: 5, groupIndices: [0] }, 2),
    2
  );
  // previous с битыми данными → parse даёт null → hash
  const broken = deckState.parse('{broken');
  assert.equal(broken, null);
  assert.equal(deckState.resolveInitialSlide(8, [0, 5], broken, 2), 2);
});

test('template deck state static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  for (const needle of [
    '<script id="deck-state-logic">',
    'SlidesDeckState',
    'slidesDeckState:',
    'resolveInitialSlide',
    'sessionStorage.getItem',
    'sessionStorage.setItem',
    'DECK_STATE_KEY',
    'saveDeckState',
  ]) {
    assert.ok(html.includes(needle), `template missing deck state token: ${needle}`);
  }
  assert.match(html, /<script id="deck-state-logic">[\s\S]*SlidesDeckState[\s\S]*<\/script>/);
  assert.match(html, /show\(initial\)[\s\S]{0,120}saveDeckState\(\)/);

  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 2, 'template must contain deck-state-logic and main scripts');
  for (const [, code] of scripts) {
    assert.doesNotThrow(() => new Function(code), 'inline template script must be syntactically valid');
  }
});

test('template inline svg static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  for (const needle of [
    'svg {',
    'max-width: 100%',
    'height: auto',
    'display: block',
    'svg text',
    'font-family: inherit',
  ]) {
    assert.ok(html.includes(needle), `template missing inline svg token: ${needle}`);
  }
});

test('template slide navigation static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const required = [
    'id="slideNav"',
    'aria-label="Навигация по слайдам"',
    'id="prevSlide"',
    'aria-label="Предыдущий слайд"',
    'title="Предыдущий слайд (←, PageUp)"',
    'id="nextSlide"',
    'aria-label="Следующий слайд"',
    'title="Следующий слайд (→, Пробел, PageDown)"',
    'id="slideHint"',
    '← → / пробел · Home / End',
    'title="Управление слайдами: кнопки, стрелки ← →, пробел, Home и End"',
    'id="counter"',
    'aria-live="polite"',
    '‹',
    '›',
    'type="button"',
    "document.getElementById('slideNav')",
    "document.getElementById('prevSlide')",
    "document.getElementById('nextSlide')",
    "prevSlide.addEventListener('click'",
    "nextSlide.addEventListener('click'",
    'show(current - 1)',
    'show(current + 1)',
    'prevSlide.disabled = n <= 1',
    'nextSlide.disabled = n >= total',
    'slideNav.hidden = total < 2',
    '.slide-nav',
    '.slide-nav-btn',
    'cursor: pointer',
    'cursor: not-allowed',
  ];
  for (const needle of required) {
    assert.ok(html.includes(needle), `template missing slide nav token: ${needle}`);
  }
  assert.match(html, /<main class="stage" id="stage">[\s\S]*<nav class="slide-nav" id="slideNav"/);
  assert.match(
    html,
    /<button type="button"[^>]*id="prevSlide"[^>]*aria-label="Предыдущий слайд"[^>]*title="Предыдущий слайд \(←, PageUp\)"/
  );
  assert.match(
    html,
    /<button type="button"[^>]*id="nextSlide"[^>]*aria-label="Следующий слайд"[^>]*title="Следующий слайд \(→, Пробел, PageDown\)"/
  );
  const navStart = html.indexOf('id="slideNav"');
  const navEnd = html.indexOf('</nav>', navStart);
  assert.ok(navStart > 0 && navEnd > navStart, 'slideNav nav element must be closed');
  const navHtml = html.slice(navStart, navEnd);
  for (const token of ['id="counter"', 'id="prevSlide"', 'id="nextSlide"', 'id="slideHint"']) {
    assert.ok(navHtml.includes(token), `slideNav must contain ${token}`);
  }
});

test('template group navigation static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const required = [
    'id="groupNav"',
    'aria-label="Группы слайдов"',
    'class="group-nav"',
    'groupNav.hidden = !visible',
    "getElementById('groupNav')",
    "classList.contains('group-intro')",
    "querySelector('h1, h2')",
    "'Начало'",
    "'Группа '",
    "classList.toggle('has-groups'",
    'groupAnchors.length >= 2',
    "createElement('button')",
    "btn.type = 'button'",
    "btn.className = 'group-btn'",
    'btn.textContent = anchor.title',
    "btn.title = 'Перейти к группе: '",
    'aria-label',
    'Перейти к группе «',
    "btn.addEventListener('click'",
    "show(anchor.index + 1)",
    "aria-current",
    "'Shift+←→ · группы'",
    "'Переход по группам: Shift+← и Shift+→'",
    'updateGroupNav(n)',
    'activeGroupIndex',
    'event.shiftKey',
    "event.key === 'ArrowRight' || event.key === 'ArrowLeft'",
    'show(groupAnchors[target].index + 1)',
    '.stage > section.group-intro',
    '.stage.has-groups > section',
    '.group-nav',
    '.group-btn',
    '.group-btn.active',
    '.group-hint',
    'linear-gradient',
    '#eff6ff',
    'text-overflow: ellipsis',
  ];
  for (const needle of required) {
    assert.ok(html.includes(needle), `template missing group nav token: ${needle}`);
  }
  assert.match(html, /<main class="stage" id="stage">[\s\S]*<nav class="group-nav" id="groupNav" aria-label="Группы слайдов" hidden><\/nav>/);
  assert.ok(!html.includes('innerHTML'), 'group titles must use textContent, not innerHTML');
});

test('template QA panel static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const required = [
    'id="qaPanel"',
    'id="qaToggle"',
    'qa-panel',
    'body.qa-open',
    'Чат',
    'Чат с агентом',
    'Сообщение агенту…',
    'Сообщений пока нет',
    'Контекст сообщения',
    'id="qaChat"',
    'qa-msg-status',
    'qa-msg-status-label',
    'value="slide"',
    'value="deck"',
    'value="general"',
    'type="radio"',
    'name="qaScope"',
    '<fieldset class="qa-scope" id="qaScope"',
    '<legend>Контекст сообщения</legend>',
    'Текущий слайд',
    '<textarea',
    'id="qaInput"',
    'id="qaScope"',
    'id="qaSend"',
    'scopeGroup.disabled = true',
    'scopeGroup.disabled = blocked',
    ':checked',
    'checked ? checked.value : \'slide\'',
    'qa-undo',
    'Отменить',
    "fetch('/api/sessions/' + encodeURIComponent(DECK) + '/state')",
    'setInterval',
    '1000',
    'clearInterval',
    'pollTimer',
    'panelOpen',
    "'slidesQaPanel'",
    'sessionStorage',
    'location.hash',
    'session.busy',
    'Сессия занята другим запросом — ввод заблокирован',
    'state.session.busy',
    'if (state.session && state.session.busy) return;',
    'input.disabled = blocked;',
    'sendBtn.disabled = blocked;',
    "statusKey === 'running'",
    'cancelTask(task.id)',
    'выполняется…',
    'Запрос выполняется в колоде ',
    'Запрос останавливается…',
    'fetchStateInFlight',
    'renderKey',
    'session: state.session || null',
    'state.running',
    'stopping',
    'останавливается…',
    'sendBtn.disabled',
    'if (sending) return;',
    'sending = true;',
    'sending = false;',
    'lastRenderKey',
    'staleVersion',
    'if (renderKey === lastRenderKey) return;',
    'chat.scrollTop = prevScrollTop',
    'STALE_UNDO',
    'undo_id',
    '/undo-slide',
    '/tasks/',
    '/cancel',
    'deriveCurrentUndoId',
    'message.undo_id !== currentUndoId',
    'qaError',
    'textContent',
    'createElement',
    'event.target',
    "'INPUT'",
    "'TEXTAREA'",
    "'SELECT'",
    "event.key === 'Enter'",
    '!event.shiftKey',
    "addEventListener('reload'",
  ];
  for (const needle of required) {
    assert.ok(html.includes(needle), `template missing QA panel token: ${needle}`);
  }
  for (const needle of ['bind.sh', 'session.bound', 'Сессия не привязана']) {
    assert.ok(!html.includes(needle), `template must not contain binding token: ${needle}`);
  }
  for (const needle of [
    'Задачи',
    'id="qaTasks"',
    'id="qaCancel"',
    'slidesQaTab',
    'activeTab',
    'renderTasks',
    'qa-tab',
    'qa-task-status',
  ]) {
    assert.ok(!html.includes(needle), `template must not contain QA panel token: ${needle}`);
  }

  assert.match(html, /body\.qa-open\s+\.stage\s*\{[^}]*width:\s*min\(/);
  assert.match(html, /\.qa-panel\s*\{[^}]*width:\s*(?:3[6-9]\d|400)px/);
  assert.ok(html.includes("'slide'") && html.includes("'deck'") && html.includes("'general'"));
  assert.ok(html.includes("location.pathname + location.search + '#' + n"));
  assert.equal((html.match(/new EventSource/g) || []).length, 1);
  assert.ok(!/addEventListener\(\s*['"](?:message|task|proposal)['"]/.test(html));
  assert.ok(!/\bonmessage\b/.test(html));
  for (const bad of [
    'innerHTML',
    'outerHTML',
    'insertAdjacentHTML',
    'document.write',
    '<link',
    '<script src',
    '@import',
    'url(',
    'http://',
    'https://',
  ]) {
    assert.ok(!html.includes(bad), `template must not contain: ${bad}`);
  }

  assert.ok(!html.includes('<select id="qaScope"'), 'qaScope must not be a select');
  assert.ok(!html.includes('<option'), 'template must not contain option elements');
  assert.ok(!html.includes('scopeSelect'), 'template must not reference scopeSelect');
  const panelStart = html.indexOf('id="qaPanel"');
  const panelEnd = html.indexOf('</aside>', panelStart);
  assert.ok(panelStart > 0 && panelEnd > panelStart, 'qaPanel aside must be closed');
  const panelHtml = html.slice(panelStart, panelEnd);
  assert.ok(!panelHtml.includes('<select'), 'QA panel must not contain select');
  assert.ok(!panelHtml.includes('<option'), 'QA panel must not contain option');

  const scopeStart = html.indexOf('id="qaScope"');
  const scopeEnd = html.indexOf('</fieldset>', scopeStart);
  assert.ok(scopeStart > 0 && scopeEnd > scopeStart, 'qaScope fieldset must be closed');
  const scopeHtml = html.slice(scopeStart, scopeEnd);
  assert.ok(scopeHtml.includes('<legend>Контекст сообщения</legend>'));
  assert.ok(html.includes('aria-label="Контекст сообщения"'));
  const radioTags = {};
  for (const tag of scopeHtml.match(/<input\b[^>]*>/g) || []) {
    const valueMatch = /value="(slide|deck|general)"/.exec(tag);
    if (valueMatch) radioTags[valueMatch[1]] = tag;
  }
  assert.deepEqual(Object.keys(radioTags).sort(), ['deck', 'general', 'slide']);
  for (const value of ['slide', 'deck', 'general']) {
    assert.ok(radioTags[value].includes('type="radio"'), `${value} radio needs type=radio`);
    assert.ok(radioTags[value].includes('name="qaScope"'), `${value} radio needs name=qaScope`);
  }
  assert.match(radioTags.slide, /\schecked(?:\s|>)/);
  assert.doesNotMatch(radioTags.deck, /\schecked(?:\s|>)/);
  assert.doesNotMatch(radioTags.general, /\schecked(?:\s|>)/);
  for (const labelText of ['Текущий слайд', 'Вся колода', 'Общий запрос']) {
    assert.match(
      scopeHtml,
      new RegExp(`<label\\b[^>]*>[\\s\\S]*?<input\\b[^>]*>[\\s\\S]*?${labelText}[\\s\\S]*?</label>`),
      `radio label missing: ${labelText}`
    );
  }
  assert.ok(html.includes("document.getElementById('qaScope')"));
  assert.ok(html.includes('input[name="qaScope"]:checked'));
  assert.ok(html.includes("checked ? checked.value : 'slide'"));
  assert.ok(html.includes('scopeGroup.disabled = true'));
  assert.ok(html.includes('scopeGroup.disabled = blocked'));
  assert.ok(html.includes('.qa-scope'));
});

test('POST /pptx: success accepts AI plan, includes notes and self-contained prompt', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.edit', 'notes');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const res = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'a', fallback: false });

    const pptxPath = path.join(ws.slidesDir, 'a.pptx');
    assert.ok(fs.existsSync(pptxPath), 'exported pptx must exist');
    const buf = fs.readFileSync(pptxPath);
    assert.ok(pptx.validatePptx(buf).ok, 'exported pptx must be valid');
    const names = zipEntryNames(buf);
    assert.ok(names.includes('ppt/notesSlides/notesSlide1.xml'));
    assert.ok(names.includes('ppt/notesSlides/notesSlide2.xml'));
    assert.ok(
      readZipEntry(buf, 'ppt/notesSlides/notesSlide1.xml').includes('Заметки ИИ')
    );
    const planPath = path.join(ws.slidesDir, 'a.pptx.plan.json');
    assert.ok(pptx.validatePlan(JSON.parse(fs.readFileSync(planPath, 'utf8'))).ok);
    assert.equal(readDeckFile(ws, 'a'), DECK_EXPORT);

    const runArgs = JSON.parse(
      fs.readFileSync(path.join(ws.stateDir, 'run.args.json'), 'utf8')
    );
    const prompt = fs.readFileSync(path.join(ws.stateDir, 'run.prompt'), 'utf8');
    const deckPath = path.join(ws.slidesDir, 'a.html');
    const outPath = path.join(ws.slidesDir, 'a.pptx');
    const scriptPath = path.join(SCRIPTS_DIR, 'export-pptx.cjs');
    const skillPath = path.join(SCRIPTS_DIR, '..', 'SKILL.md');
    assert.ok(prompt.includes(`Файл колоды: ${deckPath}`));
    assert.ok(prompt.includes(`Черновой план презентации: ${planPath}`));
    assert.ok(prompt.includes(`Готовый файл: ${outPath}`));
    assert.ok(
      prompt.includes(`node "${scriptPath}" build --plan "${planPath}" --out "${outPath}"`)
    );
    assert.ok(prompt.includes(`node "${scriptPath}" check --file "${outPath}"`));
    assert.ok(prompt.includes(`Правила формата плана и экспорта смотри в ${skillPath}.`));
    for (const token of [
      'slide-pptx',
      'subagent',
      'export-pptx.cjs',
      'SKILL.md',
      'Не редактируй файл колоды .html',
      'Правила переработки плана',
    ]) {
      assert.ok(prompt.includes(token), `export prompt must include ${token}`);
    }
    assert.deepEqual(runArgs.args, [
      'run',
      '--session',
      'a',
      '--format',
      'json',
      '--auto',
      prompt,
    ]);
    assert.ok(!runArgs.args.includes('--agent'));
    assert.equal(runArgs.cwd, ws.root);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /pptx: AI error fallback replaces stale file with fresh deck content', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  const stalePlan = pptx.deckHtmlToPlan('<section><h2>Старое</h2></section>');
  fs.writeFileSync(path.join(ws.slidesDir, 'a.pptx'), pptx.buildPptx(stalePlan));
  setControl(ws, 'export.mode', 'error');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'a', fallback: true });
    const runLog = fs.readFileSync(path.join(ws.stateDir, 'run.log'), 'utf8');
    assert.ok(runLog.includes('a'));
    const buf = fs.readFileSync(path.join(ws.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok, 'fallback pptx must be valid');
    const slide1 = readZipEntry(buf, 'ppt/slides/slide1.xml');
    assert.ok(slide1.includes('Итоги 2026'), 'fresh deck content must replace stale');
    assert.ok(!slide1.includes('Старое'), 'stale content must be gone');
    assert.ok(
      await pollUntil(
        () => srv.stderr.includes('export fallback deck=a reason=ai_failed'),
        1000,
        10
      ),
      `missing fallback log; stderr=${srv.stderr}`
    );
    assert.ok(!srv.stderr.includes('FAKE_RAW_STDERR'));
    assert.ok(!srv.stderr.includes('Подготовь экспорт колоды'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /pptx: rejects invalid or content-changing AI plans with fallback', async () => {
  const cases = [
    ['bad-json', 'invalid_plan'],
    ['invalid-schema', 'invalid_plan'],
    ['drop', 'content_changed'],
    ['reorder', 'content_changed'],
    ['lose-number', 'content_changed'],
  ];
  for (const [editMode, reason] of cases) {
    const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
    setControl(ws, 'export.edit', editMode);
    const srv = spawnQaServer(ws);
    try {
      const { json } = await srv.waitStarted();
      const res = await postJson(json.port, '/api/sessions/a/pptx', {});
      assert.equal(res.status, 200, `mode ${editMode}`);
      assert.deepEqual(
        JSON.parse(res.body),
        { ok: true, session_id: 'a', fallback: true },
        `mode ${editMode}`
      );
      const buf = fs.readFileSync(path.join(ws.slidesDir, 'a.pptx'));
      assert.ok(pptx.validatePptx(buf).ok, `mode ${editMode}: pptx must be valid`);
      const slide1 = readZipEntry(buf, 'ppt/slides/slide1.xml');
      assert.ok(slide1.includes('Итоги 2026'), `mode ${editMode}: slide1 content`);
      assert.ok(
        await pollUntil(
          () => srv.stderr.includes(`export fallback deck=a reason=${reason}`),
          1000,
          10
        ),
        `mode ${editMode}: missing reason ${reason}; stderr=${srv.stderr}`
      );
      assert.ok(!srv.stderr.includes('{broken'), `mode ${editMode}: leaked raw plan`);
      assert.ok(!srv.stderr.includes('"version"'), `mode ${editMode}: leaked raw JSON`);
    } finally {
      if (!srv.exitInfo) await srv.kill();
    }
  }
});

test('POST /pptx: accepts valid split plan and server rebuilds AI-written pptx', async () => {
  const wsSplit = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(wsSplit, 'export.edit', 'split');
  const srvSplit = spawnQaServer(wsSplit);
  try {
    const { json } = await srvSplit.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'a', fallback: false });
    const buf = fs.readFileSync(path.join(wsSplit.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok);
    const names = zipEntryNames(buf);
    for (const name of [
      'ppt/slides/slide1.xml',
      'ppt/slides/slide2.xml',
      'ppt/slides/slide3.xml',
      'ppt/notesSlides/notesSlide1.xml',
      'ppt/notesSlides/notesSlide2.xml',
    ]) {
      assert.ok(names.includes(name), `split pptx must include ${name}`);
    }
    assert.ok(
      readZipEntry(buf, 'ppt/slides/slide3.xml').includes('Бюджет'),
      'slide3 must be the second original slide'
    );
  } finally {
    if (!srvSplit.exitInfo) await srvSplit.kill();
  }

  const wsBadPptx = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(wsBadPptx, 'export.edit', 'notes');
  setControl(wsBadPptx, 'export.mode', 'bad-pptx');
  const srvBadPptx = spawnQaServer(wsBadPptx);
  try {
    const { json } = await srvBadPptx.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'a', fallback: false });
    const buf = fs.readFileSync(path.join(wsBadPptx.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok, 'server must rebuild AI-written pptx');
    assert.ok(
      readZipEntry(buf, 'ppt/slides/slide1.xml').includes('Заметки ИИ') ||
        readZipEntry(buf, 'ppt/notesSlides/notesSlide1.xml').includes('Заметки ИИ'),
      'accepted plan notes must be present after rebuild'
    );
  } finally {
    if (!srvBadPptx.exitInfo) await srvBadPptx.kill();
  }
});

test('POST /pptx: AI recreating draft via plan command yields fallback false', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.edit', 'recreate');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, session_id: 'a', fallback: false });
    const buf = fs.readFileSync(path.join(ws.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok);
    assert.ok(readZipEntry(buf, 'ppt/slides/slide1.xml').includes('Итоги 2026'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /pptx: 502 EXPORT_FAILED for outPath directory and planPath directory, AI not started', async () => {
  const wsOut = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  const outDir = path.join(wsOut.slidesDir, 'a.pptx');
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, 'keep.txt'), 'x');
  const srvOut = spawnQaServer(wsOut);
  try {
    const { json } = await srvOut.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 502);
    assert.deepEqual(JSON.parse(res.body), {
      error: 'Не удалось экспортировать презентацию',
      code: 'EXPORT_FAILED',
    });
    const runLogPath = path.join(wsOut.stateDir, 'run.log');
    assert.ok(
      !fs.existsSync(runLogPath) || fs.readFileSync(runLogPath, 'utf8').trim() === '',
      'AI must not start when outPath is a directory'
    );
    assert.ok(fs.statSync(outDir).isDirectory(), 'directory outPath must remain');
    assert.deepEqual(
      fs.readdirSync(wsOut.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
  } finally {
    if (!srvOut.exitInfo) await srvOut.kill();
  }

  const wsPlan = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  const planDir = path.join(wsPlan.slidesDir, 'a.pptx.plan.json');
  fs.mkdirSync(planDir);
  const oldOutPath = path.join(wsPlan.slidesDir, 'a.pptx');
  fs.writeFileSync(
    oldOutPath,
    pptx.buildPptx(pptx.deckHtmlToPlan('<section><h2>Старое</h2></section>'))
  );
  const srvPlan = spawnQaServer(wsPlan);
  try {
    const { json } = await srvPlan.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 502);
    assert.deepEqual(JSON.parse(res.body), {
      error: 'Не удалось экспортировать презентацию',
      code: 'EXPORT_FAILED',
    });
    assert.equal(
      fs.existsSync(path.join(wsPlan.stateDir, 'run.log')),
      false,
      'AI must not start when planPath is a directory'
    );
    assert.equal(fs.existsSync(oldOutPath), false, 'stale pptx must be removed');
    assert.ok(fs.statSync(planDir).isDirectory(), 'planPath directory must remain');
    assert.deepEqual(
      fs.readdirSync(wsPlan.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
  } finally {
    if (!srvPlan.exitInfo) await srvPlan.kill();
  }
});

test('POST /pptx: 502 EXPORT_FAILED when final write fails, 502 INVALID_PPTX when validation fails', async () => {
  const wsMkdir = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(wsMkdir, 'export.mode', 'mkdir-out');
  const srvMkdir = spawnQaServer(wsMkdir);
  try {
    const { json } = await srvMkdir.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 502);
    assert.deepEqual(JSON.parse(res.body), {
      error: 'Не удалось экспортировать презентацию',
      code: 'EXPORT_FAILED',
    });
    assert.ok(
      fs.statSync(path.join(wsMkdir.slidesDir, 'a.pptx')).isDirectory(),
      'AI-created directory at outPath remains'
    );
    assert.deepEqual(
      fs.readdirSync(wsMkdir.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
  } finally {
    if (!srvMkdir.exitInfo) await srvMkdir.kill();
  }

  const preloadDir = makeTmp();
  const preloadPath = path.join(preloadDir, 'force-invalid-pptx.cjs');
  fs.writeFileSync(
    preloadPath,
    [
      "'use strict';",
      "const Module = require('node:module');",
      'const originalLoad = Module._load;',
      `const target = ${JSON.stringify(SERVER_PATH)};`,
      'Module._load = function (request, parent, isMain) {',
      '  const loaded = originalLoad.apply(this, arguments);',
      "  if (process.env.FAKE_FORCE_INVALID_PPTX === '1' && request === './pptx.cjs' && parent && parent.filename === target) {",
      "    return Object.assign({}, loaded, { validatePptx: function () { return { ok: false, reason: 'forced' }; } });",
      '  }',
      '  return loaded;',
      '};',
      '',
    ].join('\n')
  );
  const wsInvalid = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(wsInvalid, 'export.edit', 'notes');
  const srvInvalid = spawnQaServer(wsInvalid, {
    env: {
      NODE_OPTIONS: `--require ${preloadPath}`,
      FAKE_FORCE_INVALID_PPTX: '1',
    },
  });
  try {
    const { json } = await srvInvalid.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 502);
    assert.deepEqual(JSON.parse(res.body), {
      error: 'Собранная презентация не прошла проверку',
      code: 'INVALID_PPTX',
    });
    assert.equal(
      fs.existsSync(path.join(wsInvalid.slidesDir, 'a.pptx')),
      false,
      'invalid pptx must not be written'
    );
    assert.deepEqual(
      fs.readdirSync(wsInvalid.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
  } finally {
    if (!srvInvalid.exitInfo) await srvInvalid.kill();
  }
});

test('POST /pptx: bad request, missing deck, invalid deck, session errors', async () => {
  const ws = makeQaWorkspace({
    decks: { a: DECK_EXPORT, bad: '<section><script>x</script></section>' },
  });
  writeLookup(
    ws,
    [{ id: 'p1', canonical: ws.root }],
    [
      { id: 'a', title: 'a', projectID: 'p1', location: { directory: ws.root } },
      { id: 'b', title: 'b', projectID: 'p1', location: { directory: ws.root } },
      { id: 'bad', title: 'bad', projectID: 'p1', location: { directory: ws.root } },
      { id: 'ses_noroot', title: 'Orphan', projectID: 'pZ', location: { directory: '' } },
    ]
  );
  const srv = spawnQaServer(ws, { env: { FAKE_MISSING_SESSION: 'zzz' } });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const badJson = await postJson(port, '/api/sessions/a/pptx', {}, { body: '{' });
    assert.equal(badJson.status, 400);
    assert.equal(JSON.parse(badJson.body).code, 'BAD_REQUEST');

    const badType = await postJson(
      port,
      '/api/sessions/a/pptx',
      {},
      { headers: { 'Content-Type': 'text/plain' } }
    );
    assert.equal(badType.status, 400);
    assert.equal(JSON.parse(badType.body).code, 'BAD_REQUEST');

    const badOrigin = await postJson(
      port,
      '/api/sessions/a/pptx',
      {},
      { origin: 'http://evil.example' }
    );
    assert.equal(badOrigin.status, 403);
    assert.equal(JSON.parse(badOrigin.body).code, 'FORBIDDEN');

    const tooLarge = await postJson(
      port,
      '/api/sessions/a/pptx',
      undefined,
      { body: JSON.stringify({ x: 'a'.repeat(70 * 1024) }) }
    );
    assert.equal(tooLarge.status, 413);
    assert.equal(JSON.parse(tooLarge.body).code, 'PAYLOAD_TOO_LARGE');

    const missingDeck = await postJson(port, '/api/sessions/b/pptx', {});
    assert.equal(missingDeck.status, 404);
    assert.deepEqual(JSON.parse(missingDeck.body), {
      error: 'Колода для этой сессии не найдена',
      code: 'NOT_FOUND',
    });

    const invalidDeck = await postJson(port, '/api/sessions/bad/pptx', {});
    assert.equal(invalidDeck.status, 409);
    assert.deepEqual(JSON.parse(invalidDeck.body), {
      error: 'Колода не прошла проверку',
      code: 'INVALID_DECK',
    });

    const missingSession = await postJson(port, '/api/sessions/zzz/pptx', {});
    assert.equal(missingSession.status, 404);
    assert.deepEqual(JSON.parse(missingSession.body), {
      error: 'Сессия не найдена',
      code: 'SESSION_NOT_FOUND',
    });

    const noProject = await postJson(port, '/api/sessions/ses_noroot/pptx', {});
    assert.equal(noProject.status, 409);
    assert.deepEqual(JSON.parse(noProject.body), {
      error: 'Не удалось определить корень проекта',
      code: 'NO_PROJECT',
    });

    const invalidId = await postJson(port, '/api/sessions/%20/pptx', {});
    assert.equal(invalidId.status, 404);
    assert.deepEqual(JSON.parse(invalidId.body), {
      error: 'Сессия не найдена',
      code: 'SESSION_NOT_FOUND',
    });

    assert.equal(fs.existsSync(path.join(ws.stateDir, 'run.args.json')), false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('GET /pptx: downloads built pptx with required headers and errors', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  const pptxPath = path.join(ws.slidesDir, 'a.pptx');
  const built = pptx.buildPptx(pptx.deckHtmlToPlan(DECK_EXPORT));
  fs.writeFileSync(pptxPath, built);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;

    const dl = await httpRequestBuffer(port, '/api/sessions/a/pptx');
    assert.equal(dl.status, 200);
    assert.equal(
      dl.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    assert.equal(dl.headers['content-disposition'], 'attachment; filename="a.pptx"');
    assert.equal(dl.headers['content-length'], String(built.length));
    assert.equal(dl.headers['cache-control'], 'no-store');
    assert.equal(dl.headers['x-content-type-options'], 'nosniff');
    assert.ok(dl.body.equals(built), 'downloaded body must match file bytes');

    fs.unlinkSync(pptxPath);
    const missing = await httpRequest(port, '/api/sessions/a/pptx');
    assert.equal(missing.status, 404);
    assert.deepEqual(JSON.parse(missing.body), {
      error: 'Презентация ещё не собрана',
      code: 'NOT_FOUND',
    });

    fs.writeFileSync(pptxPath, 'garbage');
    const garbage = await httpRequest(port, '/api/sessions/a/pptx');
    assert.equal(garbage.status, 404);
    assert.deepEqual(JSON.parse(garbage.body), {
      error: 'Презентация ещё не собрана',
      code: 'NOT_FOUND',
    });

    const put = await httpRequest(port, '/api/sessions/a/pptx', { method: 'PUT' });
    assert.equal(put.status, 405);
    assert.equal(put.headers.allow, 'GET, POST');
    assert.deepEqual(JSON.parse(put.body), {
      error: 'Метод не разрешён',
      code: 'METHOD_NOT_ALLOWED',
    });

    const badId = await httpRequest(port, '/api/sessions/%20/pptx');
    assert.equal(badId.status, 404);
    assert.deepEqual(JSON.parse(badId.body), {
      error: 'Презентация ещё не собрана',
      code: 'NOT_FOUND',
    });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /pptx: second export and generation rejected with BUSY during export', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.delay', '400');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const first = postJson(port, '/api/sessions/a/pptx', {});
    first.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')), 3000, 10),
      'fake export did not start'
    );
    const secondPptx = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(secondPptx.status, 409);
    assert.deepEqual(JSON.parse(secondPptx.body), {
      error: 'Уже идёт экспорт или генерация слайдов — дождитесь завершения',
      code: 'BUSY',
    });
    const secondSlides = await postJson(port, '/api/sessions/a/slides', {});
    assert.equal(secondSlides.status, 409);
    assert.deepEqual(JSON.parse(secondSlides.body), {
      error: 'Уже идёт генерация слайдов — дождитесь завершения',
      code: 'BUSY',
    });
    const firstRes = await first;
    assert.equal(firstRes.status, 200);
    assert.deepEqual(JSON.parse(firstRes.body), {
      ok: true,
      session_id: 'a',
      fallback: false,
    });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /pptx: SESSION_BUSY on active session and on active chat question', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  fs.writeFileSync(
    path.join(ws.stateDir, 'active.json'),
    JSON.stringify({ a: { type: 'running' } })
  );
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const active = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(active.status, 409);
    assert.deepEqual(JSON.parse(active.body), {
      error: 'Сессия занята другим запросом — повторите после завершения',
      code: 'SESSION_BUSY',
    });
    assert.equal(fs.existsSync(path.join(ws.stateDir, 'run.log')), false);
    assert.equal(
      fs.existsSync(path.join(ws.slidesDir, 'a.pptx.plan.json')),
      false,
      'plan must not be written when session is active'
    );

    fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
    const free = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(free.status, 200);
    assert.deepEqual(JSON.parse(free.body), {
      ok: true,
      session_id: 'a',
      fallback: false,
    });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }

  const wsChat = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(wsChat, 'delay', '400');
  const srvChat = spawnQaServer(wsChat);
  try {
    const { json } = await srvChat.waitStarted();
    const port = json.port;
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'Проверка',
      scope: 'deck',
    });
    assert.equal(asked.status, 202);
    await waitForServerState(port, 'a', (s) => Boolean(s.running));
    const busy = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(busy.status, 409);
    assert.deepEqual(JSON.parse(busy.body), {
      error: 'Сессия занята другим запросом — повторите после завершения',
      code: 'SESSION_BUSY',
    });
    await waitForServerState(port, 'a', (s) => !s.running);
    setControl(wsChat, 'delay', '0');
    const free = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(free.status, 200);
    assert.deepEqual(JSON.parse(free.body), {
      ok: true,
      session_id: 'a',
      fallback: false,
    });
  } finally {
    if (!srvChat.exitInfo) await srvChat.kill();
  }
});

test('POST /pptx: chat question and undo-slide rejected with SESSION_BUSY during export', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.delay', '400');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const pending = postJson(port, '/api/sessions/a/pptx', {});
    pending.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')), 3000, 10),
      'fake export did not start'
    );
    const asked = await postJson(port, '/api/sessions/a/questions', {
      text: 'x',
      scope: 'deck',
    });
    assert.equal(asked.status, 409);
    assert.deepEqual(JSON.parse(asked.body), {
      error: 'Сессия занята другим запросом — повторите после завершения',
      code: 'SESSION_BUSY',
    });
    const undone = await postJson(port, '/api/sessions/a/undo-slide', {});
    assert.equal(undone.status, 409);
    assert.deepEqual(JSON.parse(undone.body), {
      error: 'Сессия занята другим запросом — повторите после завершения',
      code: 'SESSION_BUSY',
    });
    await waitForServerState(port, 'a', (s) => s.session.busy === true);
    const res = await pending;
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      session_id: 'a',
      fallback: false,
    });
    await waitForServerState(port, 'a', (s) => s.session.busy === false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: timeout kills child, waits for active-map release and falls back', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.mode', 'hang');
  const srv = spawnQaServer(ws, {
    env: {
      SLIDES_EXPORT_TIMEOUT_MS: '120',
      FAKE_ACTIVE_TTL_MS: '180',
    },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const res = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
    const buf = fs.readFileSync(path.join(ws.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok, 'fallback pptx must be valid');
    assert.ok(readZipEntry(buf, 'ppt/slides/slide1.xml').includes('Итоги 2026'));
    const pid = Number(
      fs.readFileSync(path.join(ws.stateDir, 'run.pid'), 'utf8').trim()
    );
    assert.ok(
      await pollUntil(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        1000,
        20
      ),
      'timed out export child must be killed'
    );
    assert.throws(() => process.kill(pid, 0));
    assert.ok(
      await pollUntil(
        () => srv.stderr.includes('export fallback deck=a reason=ai_timeout'),
        1000,
        10
      ),
      `missing timeout fallback log; stderr=${srv.stderr}`
    );
    assert.ok(!srv.stderr.includes('FAKE_RAW_STDERR'));

    setControl(ws, 'export.mode', 'error');
    const second = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(second.status, 200);
    assert.deepEqual(JSON.parse(second.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: buffer overflow kills child and falls back without leaking output', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.mode', 'spam');
  const srv = spawnQaServer(ws, {
    env: { FAKE_ACTIVE_TTL_MS: '60' },
  });
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
    const buf = fs.readFileSync(path.join(ws.slidesDir, 'a.pptx'));
    assert.ok(pptx.validatePptx(buf).ok, 'fallback pptx must be valid');
    const pid = Number(
      fs.readFileSync(path.join(ws.stateDir, 'run.pid'), 'utf8').trim()
    );
    assert.ok(
      await pollUntil(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        1000,
        20
      ),
      'overflowing export child must be killed'
    );
    assert.ok(
      await pollUntil(
        () => srv.stderr.includes('export fallback deck=a reason=ai_buffer'),
        1000,
        10
      ),
      `missing buffer fallback log; stderr=${srv.stderr}`
    );
    assert.ok(!srv.stderr.includes('XXXX'), `stderr leaked output: ${srv.stderr}`);
    assert.deepEqual(
      fs.readdirSync(ws.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: 2000ms cap on active-map wait and documented SESSION_BUSY window', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.mode', 'hang');
  const srv = spawnQaServer(ws, {
    env: {
      FAKE_ACTIVE_TTL_MS: '10000',
      SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS: '100',
      SLIDES_EXPORT_TIMEOUT_MS: '100',
    },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const startedAt = Date.now();
    const first = await postJson(port, '/api/sessions/a/pptx', {});
    const elapsed = Date.now() - startedAt;
    assert.equal(first.status, 200);
    assert.deepEqual(JSON.parse(first.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
    assert.ok(elapsed >= 100, `export took ${elapsed}ms, expected >= 100ms`);
    assert.ok(elapsed < 1500, `export took ${elapsed}ms, expected < 1500ms`);

    const second = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(second.status, 409);
    assert.deepEqual(JSON.parse(second.body), {
      error: 'Сессия занята другим запросом — повторите после завершения',
      code: 'SESSION_BUSY',
    });

    fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify({}));
    setControl(ws, 'export.mode', 'error');
    const third = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(third.status, 200);
    assert.deepEqual(JSON.parse(third.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: idle timer does not stop server during export', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.delay', '300');
  const srv = spawnQaServer(ws, {
    env: { SLIDES_IDLE_TIMEOUT_MS: '80', SLIDES_IDLE_CHECK_MS: '20' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const pending = postJson(port, '/api/sessions/a/pptx', {});
    pending.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')), 3000, 10),
      'fake export did not start'
    );
    await sleep(150);
    const during = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(during.status, 200);
    assert.equal(srv.exitInfo, null, 'server shut down while export active');
    const res = await pending;
    const after = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      session_id: 'a',
      fallback: false,
    });
    assert.equal(after.status, 200);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: shutdown kills export child and leaves no temp files', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.delay', '2000');
  const srv = spawnQaServer(ws);
  let pid = null;
  try {
    const { json } = await srv.waitStarted();
    const pending = postJson(json.port, '/api/sessions/a/pptx', {});
    pending.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')), 3000, 10),
      'fake export did not start'
    );
    pid = Number(fs.readFileSync(path.join(ws.stateDir, 'run.pid'), 'utf8').trim());
    srv.kill();
    await srv.exited;
    assert.ok(
      await pollUntil(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        1000,
        20
      ),
      'export child must be killed on shutdown'
    );
    assert.deepEqual(
      fs.readdirSync(ws.slidesDir).filter((name) => name.includes('.tmp-')),
      []
    );
    assert.equal(
      fs.existsSync(path.join(ws.slidesDir, 'a.pptx.plan.json')),
      true,
      'plan must be written before AI starts'
    );
    assert.equal(
      fs.existsSync(path.join(ws.slidesDir, 'a.pptx')),
      false,
      'pptx must not be built while AI is delayed'
    );
  } finally {
    if (pid !== null) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {
        // already dead
      }
    }
    if (!srv.exitInfo) await srv.kill();
  }
});

test('export: late child events after kill do not break server', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_EXPORT } });
  setControl(ws, 'export.mode', 'hang');
  const srv = spawnQaServer(ws, {
    env: { SLIDES_EXPORT_TIMEOUT_MS: '100', FAKE_ACTIVE_TTL_MS: '50' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const res = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
    const state = await httpRequest(port, '/api/sessions/a/state');
    assert.equal(state.status, 200);
    setControl(ws, 'export.mode', 'error');
    const second = await postJson(port, '/api/sessions/a/pptx', {});
    assert.equal(second.status, 200);
    assert.deepEqual(JSON.parse(second.body), {
      ok: true,
      session_id: 'a',
      fallback: true,
    });
    assert.ok(!srv.stderr.includes('UnhandledPromiseRejection'));
    assert.equal(srv.exitInfo, null);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('template export pptx static contract', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  function cssBlock(selector) {
    const start = html.indexOf(selector + ' {');
    assert.ok(start !== -1, `template missing CSS selector: ${selector}`);
    const open = html.indexOf('{', start);
    const end = html.indexOf('}', open);
    assert.ok(end !== -1, `unterminated CSS block: ${selector}`);
    return html.slice(open + 1, end);
  }

  const exportBlock = cssBlock('.pptx-export');
  for (const needle of ['position: fixed;', 'top: 12px;', 'right: 84px;', 'z-index: 30;']) {
    assert.ok(exportBlock.includes(needle), `.pptx-export missing: ${needle}`);
  }
  assert.ok(
    cssBlock('body.qa-open .pptx-export').includes('right: 12px;'),
    'body.qa-open .pptx-export must set right: 12px;'
  );

  const statusBlock = cssBlock('.pptx-status');
  for (const needle of ['position: fixed;', 'top: 52px;', 'right: 12px;', 'z-index: 30;']) {
    assert.ok(statusBlock.includes(needle), `.pptx-status missing: ${needle}`);
  }
  assert.ok(
    cssBlock('.pptx-status.error').includes('color: #b91c1c;'),
    '.pptx-status.error must use color: #b91c1c;'
  );
  const qaOpenStatus = cssBlock('body.qa-open .pptx-status');
  for (const needle of ['right: 392px;', 'max-width: 280px;']) {
    assert.ok(qaOpenStatus.includes(needle), `body.qa-open .pptx-status missing: ${needle}`);
  }

  const groupNavReserve = cssBlock('.stage.has-groups .group-nav');
  for (const needle of ['left: max(16px, 1.8cqw);', 'right: max(300px, 25cqw);']) {
    assert.ok(groupNavReserve.includes(needle), `.stage.has-groups .group-nav missing: ${needle}`);
  }
  assert.ok(
    cssBlock('.stage.has-groups > section').includes('padding-top: max(56px, 7cqw);'),
    '.stage.has-groups > section must keep padding-top: max(56px, 7cqw);'
  );
  assert.ok(
    cssBlock('.qa-header').includes('padding-right: 230px;'),
    '.qa-header must include padding-right: 230px;'
  );

  for (const needle of [
    'id="exportPptx"',
    'class="pptx-export"',
    'type="button"',
    'aria-label="Экспортировать колоду в PowerPoint"',
    'title="Собрать .pptx из всех слайдов колоды"',
    '>Экспорт в PowerPoint</button>',
    'id="exportStatus"',
    'role="status"',
    'aria-live="polite"',
    'hidden',
  ]) {
    assert.ok(html.includes(needle), `template missing markup: ${needle}`);
  }

  for (const needle of [
    "'/pptx'",
    "method: 'POST'",
    "'Content-Type': 'application/json'",
    "body: '{}'",
    'fetch(',
    'download',
    'exportStatus',
    'setExportStatus',
    'triggerPptxDownload',
    'Готовим PowerPoint…',
    'Готово — скачивание началось',
    'ИИ-переработка недоступна — собрано из чернового плана',
    'Не удалось экспортировать презентацию',
    'Не удалось связаться с сервером слайдов',
  ]) {
    assert.ok(html.includes(needle), `template missing JS/text: ${needle}`);
  }
  assert.ok(!html.includes('location.href ='), 'template must not set location.href');

  const isTypingMatch = /function isTypingTarget\(target\) \{([\s\S]*?)\n  \}/.exec(html);
  assert.ok(isTypingMatch, 'template must define function isTypingTarget');
  const isTypingBody = isTypingMatch[1];
  assert.ok(isTypingBody.includes('BUTTON'), 'isTypingTarget must guard BUTTON');
  assert.ok(
    isTypingBody.includes("'A'") || isTypingBody.includes('button, a'),
    'isTypingTarget must guard A / button, a'
  );
  assert.ok(
    html.includes('if (isTypingTarget(event.target)) return;'),
    'keydown handler must keep isTypingTarget guard'
  );
});

test('static: export prompt protects visual svg field', () => {
  const src = fs.readFileSync(SERVER_PATH, 'utf8');
  assert.ok(src.includes('не изменяй, не удаляй и не добавляй'), 'prompt should protect svg');
  assert.ok(src.includes('изображения (svg)'), 'prompt should mention svg preservation');
  assert.equal(src.includes('подпись/описание вместо SVG'), false, 'old phrase removed');
});
