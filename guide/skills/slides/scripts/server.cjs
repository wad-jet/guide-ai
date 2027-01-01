'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const { createQaService, validateDeckHtml } = require('./qa.cjs');
const pptx = require('./pptx.cjs');
const {
  parseProjects,
  parseSessionsPage,
  buildHomeTree,
  deckPath,
  isValidDeckId,
  projectRootFor,
} = require('./sessions.cjs');

const DEFAULT_PORT = 4517;
const OPENCODE_LOOKUP_TIMEOUT_MS = 2000;
const DEFAULT_LOOKUP_CACHE_TTL_MS = 5000;
const MAX_SESSIONS_PAGES = 5;
const MAX_SESSIONS_TOTAL = 1000;
const SESSIONS_PAGE_URL = '/api/session?parentID=null&limit=200';
const execFileAsync = promisify(execFile);
const PORT_ATTEMPTS = 50;
const DEFAULT_IDLE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
const DEFAULT_IDLE_CHECK_MS = 60000;
const HEARTBEAT_MS = 15000;
const MAX_API_BODY_BYTES = 64 * 1024;
const DEFAULT_GENERATE_TIMEOUT_MS = 180000;
const GENERATE_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const DEFAULT_EXPORT_TIMEOUT_MS = 180000;
const EXPORT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_EXPORT_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_PPTX_BYTES = 20 * 1024 * 1024;
const EXPORT_ACTIVE_RELEASE_WAIT_MS = 2000;
const EXPORT_ACTIVE_RELEASE_POLL_MS = 50;
const PPTX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const PPTX_NOT_READY_MESSAGE = 'Презентация ещё не собрана';

const API_STATE_PATH = /^\/api\/sessions\/([^/]+)\/state$/;
const API_QUESTIONS_PATH = /^\/api\/sessions\/([^/]+)\/questions$/;
const API_CANCEL_PATH = /^\/api\/sessions\/([^/]+)\/tasks\/([^/]+)\/cancel$/;
const API_UNDO_PATH = /^\/api\/sessions\/([^/]+)\/undo-slide$/;
const API_SLIDES_PATH = /^\/api\/sessions\/([^/]+)\/slides$/;
const API_PPTX_PATH = /^\/api\/sessions\/([^/]+)\/pptx$/;

const HOME_SCRIPT = `<script>
(function () {
  var buttons = document.querySelectorAll('.generate-slides');
  if (!buttons || buttons.length === 0) return;
  Array.prototype.forEach.call(buttons, function (button) {
    button.addEventListener('click', function () {
      if (button.disabled) return;
      var id = button.getAttribute('data-session-id');
      if (!id) return;
      var row = button.closest ? button.closest('.session') : button.parentNode;
      var statusEl = row && row.querySelector ? row.querySelector('.generate-status') : null;
      button.disabled = true;
      button.textContent = 'Генерируем…';
      if (statusEl) statusEl.textContent = '';
      fetch('/api/sessions/' + encodeURIComponent(id) + '/slides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then(function (response) {
          return response
            .json()
            .catch(function () {
              return null;
            })
            .then(function (data) {
              if (data && data.ok === true) {
                window.location.href = '/d/' + encodeURIComponent(id) + '#1';
                return;
              }
              if (statusEl) {
                statusEl.textContent =
                  data && typeof data.error === 'string' && data.error
                    ? data.error
                    : 'Не удалось сгенерировать слайды';
              }
              button.disabled = false;
              button.textContent = 'Сгенерировать слайды';
            });
        })
        .catch(function () {
          if (statusEl) statusEl.textContent = 'Не удалось сгенерировать слайды';
          button.disabled = false;
          button.textContent = 'Сгенерировать слайды';
        });
    });
  });
})();
</script>`;

function validTopicFromFilename(name) {
  if (typeof name !== 'string' || !name.endsWith('.html')) return null;
  const topic = name.slice(0, -'.html'.length);
  return isValidDeckId(topic) ? topic : null;
}

function createDeckWatcher(options) {
  const {
    slidesDir,
    onReload,
    onActivity,
    isGuardActive,
    pollMs = 1000,
    debounceMs = 150,
    disableWatch = false,
  } = options || {};

  const snapshot = new Map();
  const debounceTimers = new Map();
  let closed = false;
  let watcher = null;
  let pollTimer = null;

  function statKey(topic) {
    try {
      const filePath = path.join(slidesDir, `${topic}.html`);
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return null;
      const content = fs.readFileSync(filePath);
      return crypto.createHash('sha256').update(content).digest('hex');
    } catch {
      return null;
    }
  }

  function guardActive(topic) {
    if (typeof isGuardActive !== 'function') return false;
    try {
      return Boolean(isGuardActive(topic));
    } catch {
      return false;
    }
  }

  function initSnapshot() {
    let names;
    try {
      names = fs.readdirSync(slidesDir);
    } catch {
      return;
    }
    for (const name of names) {
      const topic = validTopicFromFilename(name);
      if (!topic) continue;
      const key = statKey(topic);
      if (key !== null) snapshot.set(topic, key);
    }
  }

  function emitChange(topic) {
    if (closed) return;
    try {
      if (typeof onActivity === 'function') onActivity();
    } catch {
      // ignore callback errors
    }
    try {
      if (typeof onReload === 'function') onReload(topic);
    } catch {
      // ignore callback errors
    }
  }

  function checkTopic(topic) {
    if (closed) return;
    const key = statKey(topic);
    const prev = snapshot.get(topic);
    if (key === null) {
      if (prev !== undefined) snapshot.delete(topic);
      return;
    }
    if (prev === key) return;
    if (guardActive(topic)) return;
    snapshot.set(topic, key);
    emitChange(topic);
  }

  function syncTopic(topic) {
    if (closed) return;
    if (!isValidDeckId(topic)) return;
    const existing = debounceTimers.get(topic);
    if (existing) {
      clearTimeout(existing);
      debounceTimers.delete(topic);
    }
    const key = statKey(topic);
    if (key === null) snapshot.delete(topic);
    else snapshot.set(topic, key);
  }

  function scanAll() {
    if (closed) return;
    let names;
    try {
      names = fs.readdirSync(slidesDir);
    } catch {
      return;
    }
    const seen = new Set();
    for (const name of names) {
      const topic = validTopicFromFilename(name);
      if (!topic) continue;
      seen.add(topic);
      checkTopic(topic);
    }
    for (const topic of Array.from(snapshot.keys())) {
      if (!seen.has(topic)) snapshot.delete(topic);
    }
  }

  function scheduleDebounce(topic) {
    if (closed) return;
    const existing = debounceTimers.get(topic);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      debounceTimers.delete(topic);
      if (closed) return;
      if (topic === '*') scanAll();
      else checkTopic(topic);
    }, debounceMs);
    debounceTimers.set(topic, timer);
  }

  function logWatchError(err) {
    const message = err && err.message ? err.message : String(err);
    process.stderr.write(`slides server: watch error: ${message}\n`);
  }

  initSnapshot();

  if (!disableWatch) {
    try {
      watcher = fs.watch(slidesDir, (eventType, filename) => {
        if (closed) return;
        if (filename === null || filename === undefined) {
          scheduleDebounce('*');
          return;
        }
        const base = path.basename(String(filename));
        if (!base.endsWith('.html')) return;
        const topic = validTopicFromFilename(base);
        if (topic) scheduleDebounce(topic);
      });
      watcher.on('error', logWatchError);
    } catch (err) {
      logWatchError(err);
      watcher = null;
    }
  }

  pollTimer = setInterval(scanAll, pollMs);

  return {
    syncTopic,
    close() {
      if (closed) return;
      closed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      for (const timer of debounceTimers.values()) clearTimeout(timer);
      debounceTimers.clear();
      if (watcher) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        watcher = null;
      }
    },
  };
}

function sendResponse(res, status, contentType, body, extraHeaders) {
  const buf = Buffer.from(body, 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', buf.length);
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  const isHead = res.req && res.req.method === 'HEAD';
  res.end(isHead ? undefined : buf);
}

function sendText(res, status, body, extraHeaders) {
  sendResponse(res, status, 'text/plain; charset=utf-8', body, extraHeaders);
}

function sendHtml(res, status, body, extraHeaders) {
  sendResponse(res, status, 'text/html; charset=utf-8', body, extraHeaders);
}

function sendJson(res, status, value, extraHeaders) {
  sendResponse(
    res,
    status,
    'application/json; charset=utf-8',
    JSON.stringify(value),
    extraHeaders
  );
}

function sendApiError(res, status, code, error, extraHeaders) {
  if (res.writableEnded || res.destroyed) return;
  sendJson(res, status, { error, code }, extraHeaders);
}

function safeLog(message) {
  try {
    process.stderr.write(`slides qa: ${message}\n`);
  } catch {
    // ignore log errors
  }
}

function decodeSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function isAllowedOrigin(req, state) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  const port = state.port;
  return (
    origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
  );
}

function isJsonContentType(req) {
  const raw = req.headers['content-type'];
  if (typeof raw !== 'string') return false;
  return raw.split(';')[0].trim().toLowerCase() === 'application/json';
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const declared = req.headers['content-length'];
    if (declared !== undefined) {
      const length = Number(declared);
      if (Number.isFinite(length) && length > MAX_API_BODY_BYTES) {
        try {
          req.resume();
        } catch {
          // ignore
        }
        resolve({
          ok: false,
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Тело запроса слишком большое',
        });
        return;
      }
    }
    let settled = false;
    let size = 0;
    const chunks = [];
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_API_BODY_BYTES) {
        try {
          req.resume();
        } catch {
          // ignore
        }
        finish({
          ok: false,
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Тело запроса слишком большое',
        });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') {
        finish({ ok: true, value: {} });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        finish({
          ok: false,
          status: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный JSON',
        });
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish({
          ok: false,
          status: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный JSON',
        });
        return;
      }
      finish({ ok: true, value: parsed });
    });
    req.on('error', () => {
      finish({
        ok: false,
        status: 400,
        code: 'BAD_REQUEST',
        error: 'Некорректный запрос',
      });
    });
    req.on('aborted', () => {
      finish({
        ok: false,
        status: 400,
        code: 'BAD_REQUEST',
        error: 'Некорректный запрос',
      });
    });
  });
}

function sendQaResult(res, result) {
  if (res.writableEnded || res.destroyed) return;
  if (result && result.ok) {
    if (result.task_id) {
      sendJson(res, result.status || 202, { task_id: result.task_id });
    } else {
      sendJson(res, result.status || 200, { ok: true });
    }
    return;
  }
  sendJson(res, result && result.status ? result.status : 500, {
    error: result && result.error ? result.error : 'Ошибка запроса',
    code: result && result.code ? result.code : 'ERROR',
  });
}

async function readPostJson(req, res, state) {
  if (!isAllowedOrigin(req, state)) {
    sendApiError(res, 403, 'FORBIDDEN', 'Доступ запрещён');
    return null;
  }
  if (!isJsonContentType(req)) {
    sendApiError(res, 400, 'BAD_REQUEST', 'Требуется Content-Type application/json');
    return null;
  }
  const body = await readJsonBody(req);
  if (!body.ok) {
    sendApiError(res, body.status, body.code, body.error);
    return null;
  }
  return body.value;
}

function opencodeBinAndCwd(state) {
  const opencodeBin =
    state.opencodeBin || process.env.SLIDES_QA_OPENCODE_BIN || 'opencode';
  const cwd = state.projectCwd || path.dirname(path.resolve(state.slidesDir));
  return { opencodeBin, cwd };
}

// Кеш результата loadOpenCodeLookup: живёт на state (per-server-instance),
// ключируется свежими opencodeBin/cwd и протухает через TTL — частые
// state-поллы (1s) не должны спавнить `opencode api get` на каждый запрос.
async function loadLookupSafe(state) {
  const { opencodeBin, cwd } = opencodeBinAndCwd(state);
  const ttlMs = parsePositiveNumberEnv(
    'SLIDES_LOOKUP_CACHE_TTL_MS',
    DEFAULT_LOOKUP_CACHE_TTL_MS
  );
  const cached = state.lookupCache;
  if (
    cached &&
    cached.opencodeBin === opencodeBin &&
    cached.cwd === cwd &&
    Date.now() - cached.at < ttlMs
  ) {
    return { lookup: await cached.promise, opencodeBin, cwd };
  }
  const at = Date.now();
  const promise = loadOpenCodeLookup({ opencodeBin, cwd }).catch(() => null);
  state.lookupCache = { at, opencodeBin, cwd, promise };
  return { lookup: await promise, opencodeBin, cwd };
}

async function resolveDeckTarget(state, sessionId) {
  const { lookup } = await loadLookupSafe(state);
  if (lookup && lookup.sessionsOk && lookup.projectsOk) {
    const session = lookup.sessions.get(sessionId);
    if (session) {
      const root = projectRootFor(session, lookup.projects);
      if (root) {
        const filePath = deckPath(root, sessionId);
        if (filePath) {
          if (typeof state.ensureWatcherForRoot === 'function') {
            state.ensureWatcherForRoot(root);
          }
          return { path: filePath, root };
        }
      }
    }
  }
  return { path: path.join(state.slidesDir, `${sessionId}.html`), root: null };
}

const GENERATE_ERROR_MESSAGES = {
  SESSION_NOT_FOUND: 'Сессия не найдена',
  NO_PROJECT: 'Не удалось определить корень проекта',
  ALREADY_EXISTS: 'Колода для этой сессии уже существует',
  BUSY: 'Уже идёт генерация слайдов — дождитесь завершения',
  SESSION_BUSY: 'Сессия занята другим запросом — повторите после завершения',
  GENERATION_FAILED: 'Не удалось сгенерировать слайды',
  TIMEOUT: 'Превышено время ожидания генерации',
  INVALID_DECK: 'Сгенерированная колода не прошла проверку',
};

function generateErrorMessage(code) {
  return GENERATE_ERROR_MESSAGES[code] || 'Не удалось сгенерировать слайды';
}

const EXPORT_ERROR_MESSAGES = {
  SESSION_NOT_FOUND: 'Сессия не найдена',
  NO_PROJECT: 'Не удалось определить корень проекта',
  NOT_FOUND: 'Колода для этой сессии не найдена',
  INVALID_DECK: 'Колода не прошла проверку',
  BUSY: 'Уже идёт экспорт или генерация слайдов — дождитесь завершения',
  SESSION_BUSY: 'Сессия занята другим запросом — повторите после завершения',
  EXPORT_FAILED: 'Не удалось экспортировать презентацию',
  INVALID_PPTX: 'Собранная презентация не прошла проверку',
};

function exportErrorMessage(code) {
  return EXPORT_ERROR_MESSAGES[code] || EXPORT_ERROR_MESSAGES.EXPORT_FAILED;
}

function killChildGroup(child, signal = 'SIGKILL') {
  if (!child || typeof child.pid !== 'number') return;
  try {
    process.kill(-child.pid, signal);
    return;
  } catch {
    // fall back to direct child kill
  }
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

function buildGeneratePrompt({ deckPath, skillPath }) {
  return [
    'Сформируй колоду слайдов по итогам этой сессии.',
    `Файл колоды: ${deckPath}`,
    `Правила разметки и примеры смотри в ${skillPath}.`,
    'Используй уже накопленный контекст этой сессии; если содержательного контекста нет — один вводный слайд «О чём поговорим?».',
    'Пиши только в файл колоды; не трогай другие файлы.',
    'Структура колоды:',
    '- Каждый слайд — отдельный <section>…</section>; без <html>, <head>, <body> и скриптов.',
    '- Заголовки: h1/h2; ключевая мысль — p.lead.',
    '- Списки: ul/ol; пояснения — .note.',
    '- Визуальные блоки: .stats, .bars, .steps, .pros-cons.',
    '- Для новых групп слайдов первым добавь слайд-разделитель с классом group-intro.',
    'Верни только короткое подтверждение после записи файла.',
  ].join('\n');
}

async function resolveSessionTarget(state, sessionId) {
  const { lookup, opencodeBin, cwd } = await loadLookupSafe(state);
  if (lookup && lookup.sessionsOk && lookup.projectsOk) {
    const session = lookup.sessions.get(sessionId);
    if (session) {
      const root = projectRootFor(session, lookup.projects);
      if (!root) return { ok: false, code: 'NO_PROJECT', status: 409 };
      const filePath = deckPath(root, sessionId);
      if (!filePath) return { ok: false, code: 'NO_PROJECT', status: 409 };
      if (typeof state.ensureWatcherForRoot === 'function') {
        state.ensureWatcherForRoot(root);
      }
      return { ok: true, root, deckPath: filePath };
    }
  }

  const notFound = { ok: false, code: 'SESSION_NOT_FOUND', status: 404 };
  let raw;
  try {
    raw = await runOpencodeCli(
      opencodeBin,
      ['api', 'get', `/api/session/${encodeURIComponent(sessionId)}`],
      cwd,
      OPENCODE_LOOKUP_TIMEOUT_MS
    );
  } catch {
    return notFound;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return notFound;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return notFound;
  if (parsed._tag === 'SessionNotFoundError') return notFound;
  const data = parsed.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return notFound;
  const directory =
    data.location &&
    typeof data.location === 'object' &&
    typeof data.location.directory === 'string'
      ? data.location.directory
      : '';
  const fallbackRoot = state.projectCwd || cwd;
  const root = path.isAbsolute(directory) ? directory : fallbackRoot;
  if (!root) return { ok: false, code: 'NO_PROJECT', status: 409 };
  const filePath = deckPath(root, sessionId);
  if (!filePath) return { ok: false, code: 'NO_PROJECT', status: 409 };
  if (typeof state.ensureWatcherForRoot === 'function') {
    state.ensureWatcherForRoot(root);
  }
  return { ok: true, root, deckPath: filePath };
}

async function isSessionActive(state, sessionId) {
  const { opencodeBin, cwd } = opencodeBinAndCwd(state);
  let raw;
  try {
    raw = await runOpencodeCli(
      opencodeBin,
      ['api', 'get', '/api/session/active'],
      cwd,
      OPENCODE_LOOKUP_TIMEOUT_MS
    );
  } catch {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const data = parsed.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  return Object.prototype.hasOwnProperty.call(data, sessionId);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExportRelease(state, sessionId) {
  const requested = parsePositiveNumberEnv(
    'SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS',
    EXPORT_ACTIVE_RELEASE_WAIT_MS
  );
  const limitMs = Math.min(requested, EXPORT_ACTIVE_RELEASE_WAIT_MS);
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (!(await isSessionActive(state, sessionId))) return;
    await sleep(EXPORT_ACTIVE_RELEASE_POLL_MS);
  }
}

function hasValidDeck(deckFilePath) {
  try {
    const stat = fs.statSync(deckFilePath);
    if (!stat.isFile()) return false;
    const content = fs.readFileSync(deckFilePath, 'utf8');
    return validateDeckHtml(content).ok;
  } catch {
    return false;
  }
}

function removeDeckFile(deckFilePath) {
  try {
    fs.unlinkSync(deckFilePath);
  } catch {
    // ignore missing file
  }
}

function generateDeck(state, sessionId, target) {
  return new Promise((resolve) => {
    const opencodeBin =
      state.opencodeBin || process.env.SLIDES_QA_OPENCODE_BIN || 'opencode';
    const timeoutMs = parsePositiveNumberEnv(
      'SLIDES_GENERATE_TIMEOUT_MS',
      DEFAULT_GENERATE_TIMEOUT_MS
    );
    const skillPath = path.join(__dirname, '..', 'SKILL.md');
    const prompt = buildGeneratePrompt({ deckPath: target.deckPath, skillPath });
    const args = ['run', '--session', sessionId, '--format', 'json', '--auto', prompt];
    const childEnv = { ...process.env };

    let settled = false;
    let captured = 0;
    let timer = null;
    let child = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (state.generationChild === child) state.generationChild = null;
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (status, code, removeFile) => {
      if (removeFile) removeDeckFile(target.deckPath);
      finish({ ok: false, status, code, error: generateErrorMessage(code) });
    };

    try {
      child = spawn(opencodeBin, args, {
        cwd: target.root,
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      fail(502, 'GENERATION_FAILED', false);
      return;
    }

    if (!child || !child.stdout || !child.stderr) {
      if (child && typeof child.kill === 'function') {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      fail(502, 'GENERATION_FAILED', false);
      return;
    }

    state.generationChild = child;

    const onOutput = (chunk) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(String(chunk), 'utf8');
      captured += bytes;
      if (captured > GENERATE_MAX_BUFFER_BYTES) {
        killChildGroup(child);
        fail(502, 'GENERATION_FAILED', true);
      }
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);

    timer = setTimeout(() => {
      if (settled) return;
      killChildGroup(child);
      fail(504, 'TIMEOUT', true);
    }, timeoutMs);

    child.on('error', () => {
      if (settled) return;
      fail(502, 'GENERATION_FAILED', true);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      if (code !== 0 || signal) {
        fail(502, 'GENERATION_FAILED', true);
        return;
      }
      if (hasValidDeck(target.deckPath)) {
        finish({ ok: true });
      } else {
        fail(502, 'INVALID_DECK', true);
      }
    });
  });
}

function buildExportPrompt({ deckPath, planPath, outPath, scriptPath, skillPath }) {
  return [
    'Подготовь экспорт колоды слайдов в презентацию PowerPoint (.pptx).',
    `Файл колоды: ${deckPath}`,
    `Черновой план презентации: ${planPath}`,
    `Готовый файл: ${outPath}`,
    `Правила формата плана и экспорта смотри в ${skillPath}.`,
    'Порядок:',
    '1. Попробуй вызвать субагента slide-pptx инструментом subagent и передай ему пути к плану и колоде; дождись отчёта. Если субагент или инструмент subagent отсутствует/недоступен/завершился с ошибкой, сразу переходи к шагу 2 без ошибки.',
    `2. Собери презентацию командой: node "${scriptPath}" build --plan "${planPath}" --out "${outPath}"`,
    `3. Проверь файл командой: node "${scriptPath}" check --file "${outPath}"`,
    `Если сборка не удалась из-за повреждённого плана, построй его заново командой node "${scriptPath}" plan --deck "${deckPath}" --out "${planPath}" и повтори build.`,
    `Правила переработки плана: сохрани все слайды, их порядок и смысл; факты, числа, имена и цитаты не меняй и не выдумывай; можно улучшать формулировки и заголовки и разбивать перегруженный слайд на несколько последовательных; добавь заметки докладчика (поле notes, 1–3 предложения) для содержательных слайдов; блоки visual с полем svg не изменяй, не удаляй и не добавляй; подпись label можно уточнять, если это не искажает смысл; соблюдай схему плана из ${skillPath}. Сервер примет план, только если сохранены все слайды, их порядок, все числа, ключевые слова и все изображения (svg) исходного плана.`,
    'Не редактируй файл колоды .html. Верни только короткое подтверждение.',
  ].join('\n');
}

function runExportAi(state, sessionId, target, paths) {
  return new Promise((resolve) => {
    const opencodeBin =
      state.opencodeBin || process.env.SLIDES_QA_OPENCODE_BIN || 'opencode';
    const timeoutMs = parsePositiveNumberEnv(
      'SLIDES_EXPORT_TIMEOUT_MS',
      DEFAULT_EXPORT_TIMEOUT_MS
    );
    const prompt = buildExportPrompt(paths);
    const args = ['run', '--session', sessionId, '--format', 'json', '--auto', prompt];

    let settled = false;
    let captured = 0;
    let timer = null;
    let child = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (state.exportChild === child) state.exportChild = null;
    };

    const settle = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    try {
      child = spawn(opencodeBin, args, {
        cwd: target.root,
        env: { ...process.env },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      settle({ ok: false, reason: 'spawn' });
      return;
    }

    if (!child || !child.stdout || !child.stderr) {
      if (child && typeof child.kill === 'function') {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      settle({ ok: false, reason: 'spawn' });
      return;
    }

    state.exportChild = child;

    const onOutput = (chunk) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(String(chunk), 'utf8');
      captured += bytes;
      if (captured > EXPORT_MAX_BUFFER_BYTES) {
        killChildGroup(child);
        settle({ ok: false, reason: 'buffer' });
      }
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);

    timer = setTimeout(() => {
      if (settled) return;
      killChildGroup(child);
      settle({ ok: false, reason: 'timeout' });
    }, timeoutMs);

    child.on('error', () => {
      if (settled) return;
      settle({ ok: false, reason: 'spawn' });
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settle({ ok: code === 0 && !signal, reason: 'exit' });
    });
  });
}

function readExportPlan(planPath) {
  let stat;
  try {
    stat = fs.statSync(planPath);
    if (!stat.isFile()) return { ok: false, reason: 'plan_read_error' };
  } catch {
    return { ok: false, reason: 'plan_read_error' };
  }
  if (stat.size > MAX_EXPORT_PLAN_BYTES) {
    return { ok: false, reason: 'plan_too_large' };
  }
  let raw;
  try {
    raw = fs.readFileSync(planPath, 'utf8');
  } catch {
    return { ok: false, reason: 'plan_read_error' };
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_EXPORT_PLAN_BYTES) {
    return { ok: false, reason: 'plan_too_large' };
  }
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid_plan' };
  }
  if (!pptx.validatePlan(plan).ok) return { ok: false, reason: 'invalid_plan' };
  return { ok: true, plan };
}

function writePlanAtomic(planPath, text) {
  const temp = `${planPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, planPath);
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

function finalizePptx(outPath, plan) {
  let buffer;
  try {
    buffer = pptx.buildPptx(plan);
  } catch {
    return { ok: false, code: 'EXPORT_FAILED' };
  }
  let validation;
  try {
    validation = pptx.validatePptx(buffer);
  } catch {
    validation = { ok: false };
  }
  if (!validation || !validation.ok) return { ok: false, code: 'INVALID_PPTX' };
  try {
    pptx.writePptxAtomic(outPath, buffer);
  } catch {
    return { ok: false, code: 'EXPORT_FAILED' };
  }
  return { ok: true };
}

function readDeckForExport(deckPath) {
  let stat;
  try {
    stat = fs.statSync(deckPath);
    if (!stat.isFile()) return { ok: false, code: 'NOT_FOUND' };
  } catch {
    return { ok: false, code: 'NOT_FOUND' };
  }
  let html;
  try {
    html = fs.readFileSync(deckPath, 'utf8');
  } catch {
    return { ok: false, code: 'NOT_FOUND' };
  }
  if (!validateDeckHtml(html).ok) return { ok: false, code: 'INVALID_DECK' };
  return { ok: true, html };
}

async function exportDeck(state, sessionId, target, html) {
  const slidesDir = path.dirname(target.deckPath);
  const planPath = path.join(slidesDir, `${sessionId}.pptx.plan.json`);
  const outPath = path.join(slidesDir, `${sessionId}.pptx`);
  try {
    try {
      fs.unlinkSync(outPath);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        safeLog(`export failed deck=${sessionId} code=EXPORT_FAILED`);
        return { ok: false, status: 502, code: 'EXPORT_FAILED' };
      }
    }

    let draftPlan;
    try {
      draftPlan = pptx.deckHtmlToPlan(html);
    } catch {
      safeLog(`export failed deck=${sessionId} code=EXPORT_FAILED`);
      return { ok: false, status: 502, code: 'EXPORT_FAILED' };
    }

    try {
      fs.mkdirSync(slidesDir, { recursive: true });
      writePlanAtomic(planPath, `${JSON.stringify(draftPlan, null, 2)}\n`);
    } catch {
      safeLog(`export failed deck=${sessionId} code=EXPORT_FAILED`);
      return { ok: false, status: 502, code: 'EXPORT_FAILED' };
    }

    const paths = {
      deckPath: target.deckPath,
      planPath,
      outPath,
      scriptPath: path.join(__dirname, 'export-pptx.cjs'),
      skillPath: path.join(__dirname, '..', 'SKILL.md'),
    };
    const ai = await runExportAi(state, sessionId, target, paths);
    if (ai.reason === 'timeout' || ai.reason === 'buffer') {
      await waitForExportRelease(state, sessionId);
    }

    let accepted = draftPlan;
    let fallback = true;
    let fallbackReason = null;
    if (ai.ok) {
      const candidate = readExportPlan(planPath);
      if (!candidate.ok) {
        fallbackReason = candidate.reason;
      } else {
        const preserves = pptx.planPreservesDraft(draftPlan, candidate.plan);
        if (preserves && preserves.ok) {
          accepted = candidate.plan;
          fallback = false;
        } else {
          fallbackReason = 'content_changed';
        }
      }
    } else if (ai.reason === 'timeout') {
      fallbackReason = 'ai_timeout';
    } else if (ai.reason === 'buffer') {
      fallbackReason = 'ai_buffer';
    } else {
      fallbackReason = 'ai_failed';
    }

    try {
      fs.unlinkSync(outPath);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        safeLog(`export failed deck=${sessionId} code=EXPORT_FAILED`);
        return { ok: false, status: 502, code: 'EXPORT_FAILED' };
      }
    }

    let final = finalizePptx(outPath, accepted);
    if (!final.ok && !fallback) {
      fallback = true;
      fallbackReason = 'ai_build_failed';
      accepted = draftPlan;
      final = finalizePptx(outPath, draftPlan);
    }
    if (!final.ok) {
      safeLog(`export failed deck=${sessionId} code=${final.code}`);
      return { ok: false, status: 502, code: final.code };
    }
    if (fallback) {
      safeLog(`export fallback deck=${sessionId} reason=${fallbackReason}`);
    }
    return { ok: true, fallback };
  } finally {
    state.exportBusy = false;
    state.exportChild = null;
    state.exportDeckId = null;
  }
}

async function handlePptxDownload(state, res, id) {
  if (!isValidDeckId(id)) {
    sendApiError(res, 404, 'NOT_FOUND', PPTX_NOT_READY_MESSAGE);
    return;
  }
  const target = await resolveDeckTarget(state, id);
  const pptxPath = path.join(path.dirname(target.path), `${id}.pptx`);
  let buffer = null;
  try {
    const stat = fs.statSync(pptxPath);
    if (stat.isFile() && stat.size <= MAX_PPTX_BYTES) {
      const candidate = fs.readFileSync(pptxPath);
      if (candidate.length <= MAX_PPTX_BYTES && pptx.validatePptx(candidate).ok) {
        buffer = candidate;
      }
    }
  } catch {
    buffer = null;
  }
  if (!buffer) {
    sendApiError(res, 404, 'NOT_FOUND', PPTX_NOT_READY_MESSAGE);
    return;
  }
  sendResponse(res, 200, PPTX_CONTENT_TYPE, buffer, {
    'Content-Disposition': `attachment; filename="${id}.pptx"`,
    'X-Content-Type-Options': 'nosniff',
  });
}

async function handleApiRequest(req, res, state, pathname) {
  let match = API_SLIDES_PATH.exec(pathname);
  if (match) {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'POST' });
      return;
    }
    const id = decodeSegment(match[1]);
    const body = await readPostJson(req, res, state);
    if (body === null) return;
    if (!isValidDeckId(id)) {
      sendApiError(res, 404, 'SESSION_NOT_FOUND', generateErrorMessage('SESSION_NOT_FOUND'));
      return;
    }
    if (
      state.generationBusy ||
      state.generationChild ||
      state.exportBusy ||
      state.exportChild
    ) {
      safeLog(`generate rejected deck=${id} code=BUSY`);
      sendApiError(res, 409, 'BUSY', generateErrorMessage('BUSY'));
      return;
    }
    state.generationBusy = true;
    let result;
    try {
      const target = await resolveSessionTarget(state, id);
      if (!target.ok) {
        result = {
          ok: false,
          status: target.status,
          code: target.code,
          error: generateErrorMessage(target.code),
        };
      } else if (hasValidDeck(target.deckPath)) {
        result = {
          ok: false,
          status: 409,
          code: 'ALREADY_EXISTS',
          error: generateErrorMessage('ALREADY_EXISTS'),
        };
      } else if (await isSessionActive(state, id)) {
        result = {
          ok: false,
          status: 409,
          code: 'SESSION_BUSY',
          error: generateErrorMessage('SESSION_BUSY'),
        };
      } else {
        try {
          fs.mkdirSync(path.dirname(target.deckPath), { recursive: true });
        } catch {
          result = {
            ok: false,
            status: 502,
            code: 'GENERATION_FAILED',
            error: generateErrorMessage('GENERATION_FAILED'),
          };
        }
        if (!result) {
          result = await generateDeck(state, id, target);
        }
      }
    } finally {
      state.generationBusy = false;
    }
    if (result.ok) {
      safeLog(`generate succeeded deck=${id}`);
      sendJson(res, 200, { ok: true, session_id: id });
    } else {
      safeLog(`generate failed deck=${id} code=${result.code}`);
      sendApiError(res, result.status, result.code, result.error);
    }
    return;
  }

  match = API_PPTX_PATH.exec(pathname);
  if (match) {
    const id = decodeSegment(match[1]);
    if (req.method === 'GET') {
      await handlePptxDownload(state, res, id);
      return;
    }
    if (req.method === 'POST') {
      const body = await readPostJson(req, res, state);
      if (body === null) return;
      if (!isValidDeckId(id)) {
        sendApiError(res, 404, 'SESSION_NOT_FOUND', exportErrorMessage('SESSION_NOT_FOUND'));
        return;
      }
      if (
        state.exportBusy ||
        state.exportChild ||
        state.generationBusy ||
        state.generationChild
      ) {
        safeLog(`export rejected deck=${id} code=BUSY`);
        sendApiError(res, 409, 'BUSY', exportErrorMessage('BUSY'));
        return;
      }
      state.exportBusy = true;
      state.exportDeckId = id;
      let result;
      try {
        const target = await resolveSessionTarget(state, id);
        if (!target.ok) {
          safeLog(`export failed deck=${id} code=${target.code}`);
          result = {
            ok: false,
            status: target.status,
            code: target.code,
          };
        } else {
          const deck = readDeckForExport(target.deckPath);
          if (!deck.ok) {
            safeLog(`export failed deck=${id} code=${deck.code}`);
            result = {
              ok: false,
              status: deck.code === 'NOT_FOUND' ? 404 : 409,
              code: deck.code,
            };
          } else if (await isSessionActive(state, id)) {
            safeLog(`export rejected deck=${id} code=SESSION_BUSY`);
            result = { ok: false, status: 409, code: 'SESSION_BUSY' };
          } else {
            const qaUi = state.qa.getStateForUi(id);
            if (qaUi && qaUi.running && qaUi.running.deck === id) {
              safeLog(`export rejected deck=${id} code=SESSION_BUSY`);
              result = { ok: false, status: 409, code: 'SESSION_BUSY' };
            } else {
              result = await exportDeck(state, id, target, deck.html);
              if (result.ok) {
                safeLog(`export succeeded deck=${id} fallback=${result.fallback}`);
              }
            }
          }
        }
      } finally {
        state.exportBusy = false;
        state.exportDeckId = null;
        state.exportChild = null;
      }
      if (typeof state.touchActivity === 'function') state.touchActivity();
      if (result.ok) {
        sendJson(res, 200, { ok: true, session_id: id, fallback: result.fallback });
      } else {
        sendApiError(res, result.status, result.code, exportErrorMessage(result.code));
      }
      return;
    }
    sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', {
      Allow: 'GET, POST',
    });
    return;
  }

  match = API_STATE_PATH.exec(pathname);
  if (match) {
    if (req.method !== 'GET') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'GET' });
      return;
    }
    const id = decodeSegment(match[1]);
    if (!isValidDeckId(id)) {
      sendApiError(res, 404, 'NOT_FOUND', 'Колода не найдена');
      return;
    }
    const target = await resolveDeckTarget(state, id);
    let exists = false;
    try {
      exists = fs.statSync(target.path).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      sendApiError(res, 404, 'NOT_FOUND', 'Колода не найдена');
      return;
    }
    const uiState = state.qa.getStateForUi(id);
    if (state.exportDeckId === id) uiState.session.busy = true;
    sendJson(res, 200, uiState);
    return;
  }

  match = API_QUESTIONS_PATH.exec(pathname);
  if (match) {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'POST' });
      return;
    }
    const id = decodeSegment(match[1]);
    const body = await readPostJson(req, res, state);
    if (body === null) return;
    if (!isValidDeckId(id)) {
      sendApiError(res, 404, 'NOT_FOUND', 'Колода не найдена');
      return;
    }
    if (state.exportDeckId === id) {
      sendApiError(res, 409, 'SESSION_BUSY', exportErrorMessage('SESSION_BUSY'));
      return;
    }
    const target = await resolveDeckTarget(state, id);
    const result = state.qa.ask(id, body, {
      deckPath: target.path,
      cwd: target.root || undefined,
    });
    if (result.ok) {
      safeLog(`question started task=${result.task_id} deck=${id}`);
    } else {
      safeLog(`question rejected deck=${id} code=${result.code}`);
    }
    sendQaResult(res, result);
    return;
  }

  match = API_CANCEL_PATH.exec(pathname);
  if (match) {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'POST' });
      return;
    }
    const id = decodeSegment(match[1]);
    const taskId = decodeSegment(match[2]);
    const body = await readPostJson(req, res, state);
    if (body === null) return;
    const result = state.qa.cancel(id, taskId);
    if (result.ok) {
      const safeTask = isValidDeckId(taskId) ? taskId : 'unknown';
      const safeId = isValidDeckId(id) ? id : 'unknown';
      safeLog(`cancel requested deck=${safeId} task=${safeTask}`);
    } else if (isValidDeckId(id)) {
      safeLog(`cancel rejected deck=${id} code=${result.code}`);
    }
    sendQaResult(res, result);
    return;
  }

  match = API_UNDO_PATH.exec(pathname);
  if (match) {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'POST' });
      return;
    }
    const id = decodeSegment(match[1]);
    const body = await readPostJson(req, res, state);
    if (body === null) return;
    if (!isValidDeckId(id)) {
      sendApiError(res, 404, 'NOT_FOUND', 'Колода не найдена');
      return;
    }
    if (state.exportDeckId === id) {
      sendApiError(res, 409, 'SESSION_BUSY', exportErrorMessage('SESSION_BUSY'));
      return;
    }
    const target = await resolveDeckTarget(state, id);
    const result = state.qa.undo(id, body.undo_id, { deckPath: target.path });
    if (result.ok) {
      safeLog(`undo deck=${id}`);
    } else {
      safeLog(`undo rejected deck=${id} code=${result.code}`);
    }
    sendQaResult(res, result);
    return;
  }

  sendApiError(res, 404, 'NOT_FOUND', 'Не найдено');
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function runOpencodeCli(
  opencodeBin,
  args,
  cwd,
  timeoutMs = OPENCODE_LOOKUP_TIMEOUT_MS
) {
  const { stdout } = await execFileAsync(opencodeBin, args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
  });
  return typeof stdout === 'string' ? stdout : '';
}

// session list скоупится текущим проектом OpenCode; отдельная фильтрация по
// canonical не вводится (worktree/симлинки могут дать ложные отсечения).
async function loadOpenCodeLookup({
  opencodeBin,
  cwd,
  timeoutMs = OPENCODE_LOOKUP_TIMEOUT_MS,
}) {
  const projects = new Map();
  const sessions = new Map();

  const projectsPromise = runOpencodeCli(
    opencodeBin,
    ['api', 'get', '/api/project'],
    cwd,
    timeoutMs
  )
    .then((raw) => parseProjects(raw))
    .catch(() => null);

  let sessionsOk = true;
  let nextCursor = null;
  let pageIndex = 0;
  while (pageIndex < MAX_SESSIONS_PAGES && sessions.size < MAX_SESSIONS_TOTAL) {
    const url = nextCursor
      ? `${SESSIONS_PAGE_URL}&cursor=${encodeURIComponent(nextCursor)}`
      : SESSIONS_PAGE_URL;
    let raw;
    try {
      raw = await runOpencodeCli(opencodeBin, ['api', 'get', url], cwd, timeoutMs);
    } catch {
      sessionsOk = false;
      break;
    }
    const page = parseSessionsPage(raw);
    if (!page.ok) {
      sessionsOk = false;
      break;
    }
    for (const session of page.sessions) {
      if (sessions.size >= MAX_SESSIONS_TOTAL) break;
      sessions.set(session.id, session);
    }
    nextCursor = page.next;
    pageIndex += 1;
    if (!nextCursor) break;
  }

  const projectList = await projectsPromise;
  const projectsOk = projectList !== null;
  if (projectList) {
    for (const project of projectList) projects.set(project.id, project);
  }

  return { projects, sessions, projectsOk, sessionsOk };
}

function readSessionDeckContent(session) {
  const filePath = deckPath(session.root, session.id);
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function renderHomeSession(session) {
  const title = escapeHtml(session.title || 'Без названия');
  const id = escapeHtml(session.id);
  if (!session.root) {
    return `<li class="session no-slides no-root"><span class="session-title">${title}</span> <span class="marker">без слайдов</span></li>`;
  }
  const content = readSessionDeckContent(session);
  const hasSlides = content !== null && validateDeckHtml(content).ok;
  if (hasSlides) {
    return `<li class="session has-slides"><a href="/d/${id}">${title}</a> <span class="marker">слайды</span></li>`;
  }
  return `<li class="session no-slides" data-session-id="${id}"><span class="session-title">${title}</span> <span class="marker">без слайдов</span> <button type="button" class="generate-slides" data-session-id="${id}">Сгенерировать слайды</button> <span class="generate-status" role="status"></span></li>`;
}

function renderHomeGroups(groups) {
  return (groups || [])
    .map((group) => {
      const rows = (group.sessions || []).map(renderHomeSession).join('\n');
      return `<section class="project">
<h2>${escapeHtml(group.name)}</h2>
<ul class="sessions">
${rows}
</ul>
</section>`;
    })
    .join('\n');
}

function renderHomeHtml(content) {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Слайды</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 40px; background: #f1f5f9; color: #111827; }
  h1 { font-size: 32px; margin: 0 0 24px; }
  section.project { max-width: 640px; margin: 0 0 32px; }
  section.project h2 { font-size: 22px; margin: 0 0 12px; }
  ul.sessions { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
  li.session { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px; border-radius: 10px; background: #ffffff; border: 1px solid #e2e8f0; font-size: 18px; }
  li.session a { color: #111827; text-decoration: none; font-weight: 600; }
  li.session a:hover { color: #2563eb; }
  .marker { font-size: 13px; color: #475569; }
  .generate-slides { padding: 6px 10px; font-size: 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #f8fafc; cursor: pointer; }
  .generate-slides:disabled { opacity: 0.6; cursor: default; }
  .generate-status { font-size: 13px; color: #b91c1c; }
  .home-error { color: #b91c1c; font-size: 18px; }
</style>
</head>
<body>
<h1>Колоды</h1>
${content}
${HOME_SCRIPT}
</body>
</html>
`;
}

async function renderHomePage(state) {
  const { lookup } = await loadLookupSafe(state);
  if (!lookup || !lookup.sessionsOk || !lookup.projectsOk) {
    return renderHomeHtml(
      '<p class="home-error">Не удалось получить проекты и сессии OpenCode</p>'
    );
  }
  const groups = buildHomeTree(
    Array.from(lookup.projects.values()),
    Array.from(lookup.sessions.values())
  );
  return renderHomeHtml(renderHomeGroups(groups));
}

function extractFragment(raw) {
  if (!/<section\b/i.test(raw)) {
    return '<section><h1>Пустая колода</h1></section>';
  }
  const sections = raw.match(/<section\b[\s\S]*?<\/section>/gi);
  if (sections && sections.length > 0) return sections.join('\n');
  return raw.trim();
}

function renderDeck(template, fragment, topic) {
  return template
    .replace('<!-- CONTENT -->', () => fragment)
    .replace(/__DECK__/g, () => topic);
}

function createRequestHandler(state) {
  return function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      sendText(res, 400, 'Bad request: malformed url\n');
      return;
    }
    const pathname = url.pathname;

    const host = req.headers.host;
    if (typeof host !== 'string' || !/^(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) {
      sendText(res, 403, 'Forbidden\n');
      return;
    }

    const isEvents = pathname === '/events';
    const isStatePoll = req.method === 'GET' && API_STATE_PATH.test(pathname);
    if (!isEvents && !isStatePoll) {
      state.touchActivity();
      state.inflightRequests = (state.inflightRequests || 0) + 1;
      let released = false;
      const releaseRequest = () => {
        if (released) return;
        released = true;
        state.inflightRequests = Math.max(0, (state.inflightRequests || 1) - 1);
      };
      res.once('finish', releaseRequest);
      res.once('close', releaseRequest);
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      handleApiRequest(req, res, state, pathname).catch(() => {
        if (!res.headersSent) {
          sendApiError(res, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
        } else if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            // ignore
          }
        }
      });
      return;
    }

    if (req.method !== 'GET') {
      sendText(res, 405, 'Method not allowed\n', { Allow: 'GET' });
      return;
    }

    if (isEvents) {
      if (!url.searchParams.has('deck')) {
        sendText(res, 400, 'Bad request: missing deck\n');
        return;
      }
      const topic = url.searchParams.get('deck');
      if (!isValidDeckId(topic)) {
        sendText(res, 400, 'Bad request: invalid deck\n');
        return;
      }
      handleEvents(req, res, topic, state);
      return;
    }

    if (pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        slides_dir: state.slidesDir,
        port: state.port,
        qa: true,
      });
      return;
    }

    if (pathname === '/') {
      renderHomePage(state)
        .then((html) => {
          sendHtml(res, 200, html);
        })
        .catch(() => {
          if (res.writableEnded || res.destroyed) return;
          sendText(res, 500, 'Internal server error\n');
        });
      return;
    }

    const deckMatch = /^\/d\/([^/]+)$/.exec(pathname);
    if (deckMatch) {
      const sessionId = decodeSegment(deckMatch[1]);
      if (!isValidDeckId(sessionId)) {
        sendText(res, 404, 'Not found\n');
        return;
      }
      resolveDeckTarget(state, sessionId)
        .then((target) => {
          if (res.writableEnded || res.destroyed) return;
          let raw = null;
          if (
            state.qa &&
            typeof state.qa.isGuardActive === 'function' &&
            state.qa.isGuardActive(sessionId) &&
            typeof state.qa.getGuardSnapshot === 'function'
          ) {
            const snapshot = state.qa.getGuardSnapshot(sessionId);
            if (typeof snapshot === 'string') raw = snapshot;
          }
          if (raw === null) {
            try {
              raw = fs.readFileSync(target.path, 'utf8');
            } catch {
              sendText(res, 404, 'Not found\n');
              return;
            }
          }
          const fragment = extractFragment(raw);
          sendHtml(res, 200, renderDeck(state.template, fragment, sessionId));
        })
        .catch(() => {
          if (res.writableEnded || res.destroyed) return;
          sendText(res, 500, 'Internal server error\n');
        });
      return;
    }

    sendText(res, 404, 'Not found\n');
  };
}

function handleEvents(req, res, topic, state) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    Connection: 'keep-alive',
    'Cache-Control': 'no-store',
  });
  res.write(': connected\n\n');

  let set = state.hub.get(topic);
  if (!set) {
    set = new Set();
    state.hub.set(topic, set);
  }
  set.add(res);

  let cleaned = false;
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(': ping\n\n');
    } catch {
      // ignore write errors; close handler cleans up
    }
  }, HEARTBEAT_MS);

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    const subscribers = state.hub.get(topic);
    if (subscribers) {
      subscribers.delete(res);
      if (subscribers.size === 0) state.hub.delete(topic);
    }
    state.sseConnections.delete(res);
  };

  state.sseConnections.set(res, cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function broadcastReload(state, topic) {
  const subscribers = state.hub.get(topic);
  if (!subscribers) return;
  for (const res of subscribers) {
    if (res.writableEnded || res.destroyed) continue;
    try {
      res.write('event: reload\ndata: reload\n\n');
    } catch {
      // ignore write errors; close handler cleans up
    }
  }
}

function parsePositiveNumberEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parsePortValue(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error(`invalid port: ${value}`);
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid port: ${value}`);
  }
  return port;
}

function parseArgs(argv) {
  let dir = null;
  let port = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') {
      if (i + 1 >= argv.length) throw new Error('missing value for --dir');
      dir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      dir = arg.slice('--dir='.length);
    } else if (arg === '--port') {
      if (i + 1 >= argv.length) throw new Error('missing value for --port');
      port = parsePortValue(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length));
    }
  }
  return { dir, port };
}

function readSavedPort(portFile) {
  try {
    const raw = fs.readFileSync(portFile, 'utf8').trim();
    if (!/^\d+$/.test(raw)) return null;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return port;
  } catch {
    return null;
  }
}

function writeFileMode600(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function writeInfoAtomic(infoFile, stateDir, info) {
  const tmpPath = path.join(stateDir, `info.json.${process.pid}.tmp`);
  writeFileMode600(tmpPath, JSON.stringify(info));
  fs.renameSync(tmpPath, infoFile);
}

function removeOwnInfo(infoFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
    if (parsed && parsed.pid === process.pid) {
      fs.unlinkSync(infoFile);
    }
  } catch {
    // ignore missing/invalid info file
  }
}

function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`slides server: ${err.message}\n`);
    process.exit(1);
  }

  const slidesDir = path.resolve(
    args.dir || path.join(process.cwd(), '.slides')
  );
  const stateDir = path.join(slidesDir, '.server');
  const portFile = path.join(stateDir, 'port');
  const infoFile = path.join(stateDir, 'info.json');

  try {
    fs.mkdirSync(slidesDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
  } catch (err) {
    process.stderr.write(`slides server: cannot create ${stateDir}: ${err.message}\n`);
    process.exit(1);
  }

  let template;
  try {
    template = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8');
  } catch (err) {
    process.stderr.write(`slides server: cannot read template: ${err.message}\n`);
    process.exit(1);
  }

  const state = {
    slidesDir,
    port: 0,
    server: null,
    template,
    hub: new Map(),
    sseConnections: new Map(),
    watchers: new Map(),
    inflightRequests: 0,
    lastActivity: Date.now(),
    generationChild: null,
    generationBusy: false,
    exportBusy: false,
    exportChild: null,
    exportDeckId: null,
    lookupCache: null,
    opencodeBin: process.env.SLIDES_QA_OPENCODE_BIN || 'opencode',
    projectCwd: path.dirname(path.resolve(slidesDir)),
    touchActivity() {
      this.lastActivity = Date.now();
    },
  };

  function ensureWatcher(dir) {
    const key = path.resolve(dir);
    const existing = state.watchers.get(key);
    if (existing) return existing;
    try {
      if (!fs.statSync(key).isDirectory()) return null;
    } catch {
      return null;
    }
    const deckWatcher = createDeckWatcher({
      slidesDir: key,
      onReload: (id) => broadcastReload(state, id),
      isGuardActive: (id) =>
        Boolean(
          state.qa &&
            typeof state.qa.isGuardActive === 'function' &&
            state.qa.isGuardActive(id)
        ),
      onActivity: () => state.touchActivity(),
    });
    state.watchers.set(key, deckWatcher);
    return deckWatcher;
  }

  state.ensureWatcherForRoot = (root) => {
    if (typeof root !== 'string' || root === '') return;
    ensureWatcher(path.join(root, '.slides'));
  };

  const handler = createRequestHandler(state);

  async function bindServer() {
    if (args.port !== null) {
      const server = http.createServer(handler);
      try {
        await listenOnce(server, args.port);
      } catch (err) {
        if (err && err.code === 'EADDRINUSE') {
          process.stderr.write(`slides server: port ${args.port} is in use\n`);
          process.exit(1);
        }
        process.stderr.write(`slides server: cannot listen: ${err.message}\n`);
        process.exit(1);
      }
      return server;
    }

    const base = readSavedPort(portFile) || DEFAULT_PORT;
    for (let i = 0; i < PORT_ATTEMPTS; i += 1) {
      const candidate = base + i;
      if (candidate > 65535) break;
      const server = http.createServer(handler);
      try {
        await listenOnce(server, candidate);
        return server;
      } catch (err) {
        if (err && err.code === 'EADDRINUSE') continue;
        process.stderr.write(`slides server: cannot listen: ${err.message}\n`);
        process.exit(1);
      }
    }
    process.stderr.write(
      `slides server: no free port after ${PORT_ATTEMPTS} attempts (from ${base})\n`
    );
    process.exit(1);
  }

  const server = await bindServer();
  const port = server.address().port;
  state.server = server;
  state.port = port;

  let idleTimer = null;
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) clearInterval(idleTimer);
    if (state.generationChild) {
      killChildGroup(state.generationChild);
      state.generationChild = null;
    }
    if (state.exportChild) {
      killChildGroup(state.exportChild);
      state.exportChild = null;
    }
    if (state.qa) {
      try {
        state.qa.shutdown();
      } catch {
        // ignore
      }
    }
    for (const deckWatcher of state.watchers.values()) {
      try {
        deckWatcher.close();
      } catch {
        // ignore
      }
    }
    state.watchers.clear();
    for (const [res, cleanup] of Array.from(state.sseConnections.entries())) {
      try {
        cleanup();
      } catch {
        // ignore
      }
      try {
        res.end();
      } catch {
        // ignore
      }
      try {
        res.destroy();
      } catch {
        // ignore
      }
    }
    state.sseConnections.clear();
    state.hub.clear();
    try {
      server.close();
    } catch {
      // ignore
    }
    if (typeof server.closeAllConnections === 'function') {
      try {
        server.closeAllConnections();
      } catch {
        // ignore
      }
    }
    removeOwnInfo(infoFile);
    process.exit(0);
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  try {
    writeFileMode600(portFile, String(port));
  } catch (err) {
    process.stderr.write(`slides server: cannot write port file: ${err.message}\n`);
    process.exit(1);
  }

  const qaTimeoutMs = parsePositiveNumberEnv('SLIDES_QA_TIMEOUT_MS', undefined);
  const qaHoldTimeoutMs = parsePositiveNumberEnv('SLIDES_QA_HOLD_TIMEOUT_MS', undefined);
  const qaPollIntervalMs = parsePositiveNumberEnv('SLIDES_QA_POLL_INTERVAL_MS', undefined);

  state.qa = createQaService({
    slidesDir,
    opencodeBin: process.env.SLIDES_QA_OPENCODE_BIN || 'opencode',
    onReload: (topic) => {
      for (const deckWatcher of state.watchers.values()) {
        try {
          deckWatcher.syncTopic(topic);
        } catch {
          // ignore
        }
      }
      broadcastReload(state, topic);
    },
    timeoutMs: qaTimeoutMs,
    holdTimeoutMs: qaHoldTimeoutMs,
    pollIntervalMs: qaPollIntervalMs,
  });

  ensureWatcher(slidesDir);

  const idleTimeout = parsePositiveNumberEnv(
    'SLIDES_IDLE_TIMEOUT_MS',
    DEFAULT_IDLE_TIMEOUT_MS
  );
  const idleCheck = parsePositiveNumberEnv(
    'SLIDES_IDLE_CHECK_MS',
    DEFAULT_IDLE_CHECK_MS
  );
  state.lastActivity = Date.now();
  idleTimer = setInterval(() => {
    if (Date.now() - state.lastActivity < idleTimeout) return;
    if (state.inflightRequests > 0) return;
    if (state.generationChild) return;
    if (state.generationBusy) return;
    if (state.exportChild) return;
    if (state.exportBusy) return;
    if (state.qa && state.qa.getRunning()) return;
    shutdown();
  }, idleCheck);

  const info = {
    url: `http://127.0.0.1:${port}/`,
    slides_dir: slidesDir,
    port,
    pid: process.pid,
  };
  try {
    writeInfoAtomic(infoFile, stateDir, info);
  } catch (err) {
    process.stderr.write(`slides server: cannot write info file: ${err.message}\n`);
    process.exit(1);
  }

  process.stdout.write(
    `${JSON.stringify({ type: 'server-started', ...info })}\n`
  );
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`slides server: ${err && err.message ? err.message : err}\n`);
    process.exit(1);
  });
}

module.exports = { createDeckWatcher };
