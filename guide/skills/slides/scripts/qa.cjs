'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const MAX_DECK_BYTES = 256 * 1024;
const VALID_TOPIC = /^[A-Za-z0-9_-]+$/;

const DEFAULT_QA_TIMEOUT_MS = 120000;
const DEFAULT_QA_HOLD_TIMEOUT_MS = 30000;
const DEFAULT_QA_POLL_INTERVAL_MS = 250;
const QA_KILL_GRACE_MS = 2000;
const QA_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const QA_PREFLIGHT_TIMEOUT_MS = 15000;
const QA_MAX_CONSECUTIVE_POLL_ERRORS = 3;
const QA_MAX_QUESTION_CHARS = 2000;
const DEFAULT_QA_BUSY_TTL_MS = 1000;
const DEFAULT_QA_BUSY_TIMEOUT_MS = 2000;

const SAFE_ERROR_TEXT = {
  SESSION_NOT_FOUND: 'Сессия не найдена в OpenCode',
  SESSION_BUSY: 'Сессия занята другим запросом — повторите после завершения',
  TIMEOUT: 'Превышено время ожидания ответа',
  PARSE_ERROR: 'Не удалось разобрать ответ OpenCode',
  EMPTY_RESPONSE: 'Пустой ответ OpenCode',
  CLI_ERROR: 'Ошибка запуска OpenCode',
  CANCELLED: 'Запрос отменён',
};

const QA_FALLBACK_WARNING =
  'Не удалось подтвердить остановку агента — проверьте файл вручную';

const ALLOWED_TAGS = new Set([
  'section',
  'h1',
  'h2',
  'h4',
  'p',
  'ul',
  'ol',
  'li',
  'strong',
  'em',
  'code',
  'div',
]);

const ALLOWED_CLASSES = new Set([
  'lead',
  'note',
  'stats',
  'stat',
  'stat-num',
  'stat-label',
  'bars',
  'bar-row',
  'bar-label',
  'bar-track',
  'bar-fill',
  'bar-value',
  'pros-cons',
  'pros',
  'cons',
  'steps',
  'step',
  'step-num',
  'step-text',
  'group-intro',
]);

const SVG_TAGS = new Set([
  'svg', 'g', 'title', 'desc', 'defs', 'linearGradient', 'radialGradient',
  'stop', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'clipPath', 'mask', 'marker',
]);

const SVG_ATTRIBUTES = new Set([
  'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy',
  'r', 'rx', 'ry', 'd', 'points', 'transform', 'preserveAspectRatio', 'dx', 'dy',
  'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-miterlimit', 'fill-opacity', 'stroke-opacity',
  'opacity', 'fill-rule', 'clip-rule', 'text-anchor', 'dominant-baseline',
  'font-size', 'font-weight', 'id', 'clip-path', 'mask', 'marker-start',
  'marker-mid', 'marker-end', 'offset', 'stop-color', 'stop-opacity',
  'gradientUnits', 'gradientTransform', 'markerWidth', 'markerHeight',
  'markerUnits', 'refX', 'refY', 'orient', 'fx', 'fy', 'clipPathUnits',
  'maskUnits', 'maskContentUnits', 'role', 'aria-label', 'aria-hidden',
]);

const SVG_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const SVG_NAMED_ENTITIES = {
  colon: ':',
  sol: '/',
  lpar: '(',
  rpar: ')',
  bsol: '\\',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '\u2014',
  ndash: '\u2013',
  laquo: '\u00ab',
  raquo: '\u00bb',
  hellip: '\u2026',
  times: '\u00d7',
  minus: '\u2212',
  rarr: '\u2192',
  larr: '\u2190',
  deg: '\u00b0',
};

function decodeHtmlReferences(value) {
  let current = value;
  for (let pass = 0; pass < 10; pass += 1) {
    const next = current.replace(
      /&(?:#(\d+)|#x([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));?/g,
      (whole, dec, hex, name) => {
        if (dec !== undefined) {
          const code = Number(dec);
          return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : whole;
        }
        if (hex !== undefined) {
          const code = parseInt(hex, 16);
          return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : whole;
        }
        if (Object.prototype.hasOwnProperty.call(SVG_NAMED_ENTITIES, name)) {
          return SVG_NAMED_ENTITIES[name];
        }
        return whole;
      }
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

function parseAttributes(raw) {
  const attrs = new Map();
  let pos = 0;
  while (pos < raw.length) {
    while (pos < raw.length && /\s/.test(raw[pos])) pos += 1;
    if (pos >= raw.length) break;
    const rest = raw.slice(pos);
    const match = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*"([^"]*)"/.exec(rest);
    if (!match) return { ok: false, reason: 'invalid_attributes' };
    const name = match[1];
    const value = match[2];
    if (attrs.has(name)) return { ok: false, reason: 'duplicate_attribute' };
    attrs.set(name, value);
    pos += match[0].length;
  }
  return { ok: true, attrs };
}

function validateDeckHtml(html) {
  if (typeof html !== 'string') return { ok: false, reason: 'not_string' };
  if (Buffer.byteLength(html, 'utf8') > MAX_DECK_BYTES) {
    return { ok: false, reason: 'too_large' };
  }

  const stack = [];
  const svgIds = new Set();
  let sections = 0;
  let i = 0;
  const n = html.length;

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      const text = html.slice(i);
      if (stack.length === 0 && text.trim() !== '') {
        return { ok: false, reason: 'text_outside_section' };
      }
      break;
    }
    if (lt > i) {
      const text = html.slice(i, lt);
      if (stack.length === 0 && text.trim() !== '') {
        return { ok: false, reason: 'text_outside_section' };
      }
    }

    const rest = html.slice(lt);
    const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)([^<>]*)>/.exec(rest);
    if (!match) return { ok: false, reason: 'invalid_markup' };

    const isClose = match[1] === '/';
    const tag = match[2];
    const rawAttrs = match[3];
    const isSvgTag = SVG_TAGS.has(tag);
    const inSvg = stack.includes('svg');

    if (isClose) {
      if (inSvg) {
        if (!isSvgTag) return { ok: false, reason: 'svg_tag_not_allowed' };
      } else {
        if (tag !== 'svg' && isSvgTag) {
          return { ok: false, reason: 'svg_element_outside_svg' };
        }
        if (tag !== 'svg' && !ALLOWED_TAGS.has(tag)) {
          return { ok: false, reason: 'unknown_tag' };
        }
      }
      if (rawAttrs.trim() !== '') return { ok: false, reason: 'invalid_close_tag' };
      if (stack.length === 0 || stack[stack.length - 1] !== tag) {
        return { ok: false, reason: 'unbalanced_tags' };
      }
      stack.pop();
      if (stack.length === 0) sections += 1;
    } else {
      const selfClosing = /\/\s*$/.test(rawAttrs);
      const attrsRaw = selfClosing ? rawAttrs.replace(/\/\s*$/, '') : rawAttrs;

      if (inSvg) {
        if (tag === 'svg') return { ok: false, reason: 'nested_svg' };
        if (!isSvgTag) return { ok: false, reason: 'svg_tag_not_allowed' };
      } else {
        if (tag !== 'svg' && isSvgTag) {
          return { ok: false, reason: 'svg_element_outside_svg' };
        }
        if (tag !== 'svg' && !ALLOWED_TAGS.has(tag)) {
          return { ok: false, reason: 'unknown_tag' };
        }
        if (stack.length === 0 && tag !== 'section') {
          return { ok: false, reason: 'root_not_section' };
        }
        if (tag === 'section' && stack.length > 0) {
          return { ok: false, reason: 'nested_section' };
        }
      }

      if (selfClosing && !(inSvg && tag !== 'svg' && isSvgTag)) {
        return { ok: false, reason: 'self_closing_tags' };
      }

      const parsed = parseAttributes(attrsRaw);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      const attrs = parsed.attrs;

      if (isSvgTag) {
        for (const [name, value] of attrs) {
          if (!SVG_ATTRIBUTES.has(name)) {
            return { ok: false, reason: 'svg_attribute_not_allowed' };
          }
          if (name === 'id') {
            if (!SVG_ID_RE.test(value)) return { ok: false, reason: 'invalid_svg_id' };
            if (svgIds.has(value)) return { ok: false, reason: 'duplicate_svg_id' };
            svgIds.add(value);
          }
          if (name !== 'aria-label') {
            const decoded = decodeHtmlReferences(value);
            if (
              decoded.includes('\\') ||
              /javascript:|data:|vbscript:|https?:|\/\//i.test(decoded)
            ) {
              return { ok: false, reason: 'unsafe_attribute_value' };
            }
            if (/url\s*\(/i.test(decoded)) {
              const stripped = decoded.replace(/url\(#[A-Za-z][A-Za-z0-9_-]{0,63}\)/gi, '');
              if (/url\s*\(/i.test(stripped)) {
                return { ok: false, reason: 'unsafe_attribute_value' };
              }
            }
          }
        }
      } else {
        let classTokens = [];
        let styleValue = null;
        for (const [name, value] of attrs) {
          if (name === 'class') {
            const trimmed = value.trim();
            if (trimmed === '') return { ok: false, reason: 'empty_class' };
            classTokens = trimmed.split(/\s+/);
            for (const token of classTokens) {
              if (!ALLOWED_CLASSES.has(token)) return { ok: false, reason: 'unknown_class' };
            }
          } else if (name === 'style') {
            styleValue = value;
          } else {
            return { ok: false, reason: 'unknown_attribute' };
          }
        }
        if (styleValue !== null) {
          if (tag !== 'div' || !classTokens.includes('bar-fill')) {
            return { ok: false, reason: 'style_not_allowed' };
          }
          const styleMatch = /^width:\s*(\d{1,3})%$/.exec(styleValue);
          if (!styleMatch) return { ok: false, reason: 'invalid_style' };
          const width = Number(styleMatch[1]);
          if (!Number.isInteger(width) || width < 0 || width > 100) {
            return { ok: false, reason: 'invalid_style' };
          }
        }
      }

      if (!selfClosing) stack.push(tag);
    }

    i = lt + match[0].length;
  }

  if (stack.length !== 0) return { ok: false, reason: 'unbalanced_tags' };
  if (sections === 0) return { ok: false, reason: 'no_sections' };
  return { ok: true };
}

function validateSvgFragment(svg) {
  if (typeof svg !== 'string') return { ok: false, reason: 'not_string' };
  if (Buffer.byteLength(svg, 'utf8') > MAX_DECK_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  const t = svg.trim();
  if (!/^<svg(\s[^<>]*)?>[\s\S]*<\/svg>$/.test(t)) {
    return { ok: false, reason: 'invalid_svg_root' };
  }
  let depth = 0;
  let rootCloseEnd = -1;
  const svgTagRe = /<\/?svg(?:\s[^<>]*)?>/g;
  let match;
  while ((match = svgTagRe.exec(t)) !== null) {
    const tag = match[0];
    if (tag.startsWith('</')) {
      depth -= 1;
      if (depth < 0) return { ok: false, reason: 'invalid_svg_root' };
      if (depth === 0) {
        rootCloseEnd = match.index + tag.length;
        if (rootCloseEnd !== t.length) return { ok: false, reason: 'invalid_svg_root' };
      }
    } else if (!/\/\s*>$/.test(tag)) {
      depth += 1;
    }
  }
  if (depth !== 0 || rootCloseEnd !== t.length) {
    return { ok: false, reason: 'invalid_svg_root' };
  }
  const res = validateDeckHtml('<section>' + t + '</section>');
  return res.ok ? { ok: true } : res;
}

function parseAssistantEvents(stdout) {
  if (typeof stdout !== 'string') return { ok: false, code: 'PARSE_ERROR' };
  const lines = stdout.split(/\r?\n/);
  let validEvents = 0;
  let seq = 0;
  const messages = new Map();

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return { ok: false, code: 'PARSE_ERROR' };
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      return { ok: false, code: 'PARSE_ERROR' };
    }
    validEvents += 1;

    if (event.type !== 'text') continue;
    const part = event.part;
    if (!part || typeof part !== 'object') continue;
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    const messageID = typeof part.messageID === 'string' ? part.messageID : '';
    if (messageID === '') continue;

    let message = messages.get(messageID);
    if (!message) {
      message = { keys: [], parts: new Map(), lastSeq: -1 };
      messages.set(messageID, message);
    }
    const partId = typeof part.id === 'string' && part.id !== '' ? part.id : null;
    if (partId !== null) {
      if (!message.parts.has(partId)) message.keys.push(partId);
      message.parts.set(partId, part.text);
    } else {
      const key = `__anon_${message.keys.length}`;
      message.keys.push(key);
      message.parts.set(key, part.text);
    }
    message.lastSeq = seq;
    seq += 1;
  }

  if (validEvents === 0) return { ok: false, code: 'PARSE_ERROR' };

  let best = null;
  for (const message of messages.values()) {
    const text = message.keys.map((key) => message.parts.get(key)).join('');
    if (text.trim() === '') continue;
    if (best === null || message.lastSeq > best.lastSeq) {
      best = { text, lastSeq: message.lastSeq };
    }
  }
  if (best === null) return { ok: false, code: 'EMPTY_RESPONSE' };
  return { ok: true, text: best.text };
}

function buildPrompt({ sessionId, deckPath, scope, slide, text }) {
  let scopeLine;
  if (scope === 'slide') {
    scopeLine = `Контекст: слайд ${slide} (текущий слайд).`;
  } else if (scope === 'deck') {
    scopeLine = 'Контекст: вся колода.';
  } else {
    scopeLine = 'Контекст: общий запрос (без контекста колоды; путь колоды указан только как ограничение правок).';
  }

  return [
    'Ты продолжаешь ту же сессию, которая создала колоду.',
    `Сессия: ${sessionId}`,
    `Файл колоды: ${deckPath}`,
    scopeLine,
    `Вопрос пользователя:\n${text}`,
    'Правила:',
    '- Отвечай по-русски и верни только итоговый ответ.',
    '- Не упоминай рассуждения и инструменты.',
    `- Не трогай файлы вне файла темы (${deckPath}).`,
    '- Можно сразу вносить правки в файл темы в рамках вопроса; следуй разметке из SKILL.md.',
    '- Если правишь колоду, не добавляй скрытых блоков задач и лишних пояснений в файл.',
    '- Если добавляешь новые слайды в ответ на новый вопрос или уточнение, первым добавь слайд-разделитель с классом group-intro (см. SKILL.md).',
  ].join('\n');
}

function compactTitle(text) {
  if (typeof text !== 'string') return '';
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.slice(0, 80).trim();
}

function qaHash(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function qaReadText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function qaFileFingerprint(filePath) {
  const content = qaReadText(filePath);
  return content === null ? null : qaHash(content);
}

function qaPositiveNumber(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

function qaError(status, code, error) {
  return { ok: false, status, code, error };
}

function createQaService(options) {
  const opts = options || {};
  const hasDeckPathFor = typeof opts.deckPathFor === 'function';
  if ((typeof opts.slidesDir !== 'string' || opts.slidesDir === '') && !hasDeckPathFor) {
    throw new Error('slidesDir is required');
  }
  const slidesDir = typeof opts.slidesDir === 'string' ? opts.slidesDir : '';
  const childEnv = { ...process.env, ...(opts.env || {}) };
  const opencodeBin =
    opts.opencodeBin || childEnv.SLIDES_QA_OPENCODE_BIN || 'opencode';
  const timeoutMs = qaPositiveNumber(
    opts.timeoutMs,
    qaPositiveNumber(childEnv.SLIDES_QA_TIMEOUT_MS, DEFAULT_QA_TIMEOUT_MS)
  );
  const holdTimeoutMs = qaPositiveNumber(
    opts.holdTimeoutMs,
    qaPositiveNumber(childEnv.SLIDES_QA_HOLD_TIMEOUT_MS, DEFAULT_QA_HOLD_TIMEOUT_MS)
  );
  const pollIntervalMs = qaPositiveNumber(
    opts.pollIntervalMs,
    qaPositiveNumber(childEnv.SLIDES_QA_POLL_INTERVAL_MS, DEFAULT_QA_POLL_INTERVAL_MS)
  );
  const busyTtlMs = qaPositiveNumber(
    opts.busyTtlMs,
    qaPositiveNumber(childEnv.SLIDES_QA_BUSY_TTL_MS, DEFAULT_QA_BUSY_TTL_MS)
  );
  const busyTimeoutMs = qaPositiveNumber(
    opts.busyTimeoutMs,
    qaPositiveNumber(childEnv.SLIDES_QA_BUSY_TIMEOUT_MS, DEFAULT_QA_BUSY_TIMEOUT_MS)
  );
  const projectCwd = slidesDir !== '' ? path.dirname(path.resolve(slidesDir)) : process.cwd();
  const deckPathFor = hasDeckPathFor
    ? opts.deckPathFor
    : (id) => path.join(slidesDir, `${id}.html`);

  const guards = new Set();
  const messagesByTopic = new Map();
  const tasksByTopic = new Map();
  const undoByTopic = new Map();
  const apiChildren = new Set();
  const activeCache = { map: null, at: 0, inFlight: null };
  let running = null;
  let currentRun = null;
  let shutdownFlag = false;

  function pipelineTopic(topic) {
    return typeof topic === 'string' && VALID_TOPIC.test(topic);
  }

  function resolveDeckPath(sessionId, options) {
    const candidate =
      options && typeof options.deckPath === 'string'
        ? options.deckPath
        : deckPathFor(sessionId);
    return typeof candidate === 'string' && candidate !== '' ? candidate : null;
  }

  function pushMessage(topic, role, text, fields) {
    const msg = {
      id: `m_${crypto.randomUUID()}`,
      role,
      text,
      scope: fields && fields.scope !== undefined ? fields.scope : null,
      slide: fields && fields.slide !== undefined ? fields.slide : null,
      task_id: fields && fields.task_id !== undefined ? fields.task_id : null,
      created_at: new Date().toISOString(),
    };
    if (fields && fields.undo_id) msg.undo_id = fields.undo_id;
    let list = messagesByTopic.get(topic);
    if (!list) {
      list = [];
      messagesByTopic.set(topic, list);
    }
    list.push(msg);
    return msg;
  }

  function publicTask(task) {
    return {
      id: task.id,
      title: task.title,
      status: task.status,
      scope: task.scope,
      slide: task.slide,
      created_at: task.created_at,
      started_at: task.started_at,
      finished_at: task.finished_at,
      error_code: task.error_code,
    };
  }

  function finishTask(run, status, errorCode) {
    run.task.status = status;
    run.task.error_code = errorCode || null;
    run.task.finished_at = new Date().toISOString();
  }

  function triggerReload(topic) {
    if (typeof opts.onReload !== 'function') return;
    try {
      opts.onReload(topic);
    } catch {
      // ignore callback errors
    }
  }

  function spawnCapture(args, captureOptions) {
    const timeout = captureOptions && captureOptions.timeout ? captureOptions.timeout : QA_PREFLIGHT_TIMEOUT_MS;
    const maxBuffer = captureOptions && captureOptions.maxBuffer ? captureOptions.maxBuffer : QA_MAX_BUFFER_BYTES;
    return new Promise((resolve) => {
      if (typeof opts.execFile === 'function') {
        let settled = false;
        const done = (result) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        const callback = (err, stdout, stderr) => {
          if (err) {
            const code = err.code;
            if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
              done({ ok: false, code: null, stdout: '', stderr: '', error: 'BUFFER_LIMIT' });
            } else if (err.killed || err.signal || code === 'ETIMEDOUT') {
              done({ ok: false, code: null, stdout: '', stderr: '', error: 'TIMEOUT' });
            } else {
              done({
                ok: false,
                code: typeof code === 'number' ? code : null,
                stdout: typeof stdout === 'string' ? stdout : '',
                stderr: typeof stderr === 'string' ? stderr : '',
                error: typeof code === 'number' ? 'EXIT' : String(code || 'SPAWN_ERROR'),
              });
            }
            return;
          }
          done({ ok: true, code: 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: null });
        };
        try {
          opts.execFile(
            opencodeBin,
            args,
            { cwd: projectCwd, env: childEnv, timeout, maxBuffer, encoding: 'utf8' },
            callback
          );
        } catch {
          done({ ok: false, code: null, stdout: '', stderr: '', error: 'SPAWN_ERROR' });
        }
        return;
      }

      let child;
      try {
        child = childProcess.spawn(opencodeBin, args, {
          cwd: projectCwd,
          env: childEnv,
          detached: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        resolve({ ok: false, code: null, stdout: '', stderr: '', error: 'SPAWN_ERROR' });
        return;
      }

      apiChildren.add(child);
      let settled = false;
      let stdout = '';
      let stderr = '';
      let stdoutBytes = 0;
      let stderrBytes = 0;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        apiChildren.delete(child);
        resolve(result);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({ ok: false, code: null, stdout: '', stderr: '', error: 'TIMEOUT' });
      }, timeout);
      if (typeof timer.unref === 'function') timer.unref();

      if (child.stdout) {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          if (settled) return;
          stdoutBytes += Buffer.byteLength(chunk, 'utf8');
          if (stdoutBytes > maxBuffer) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            finish({ ok: false, code: null, stdout: '', stderr: '', error: 'BUFFER_LIMIT' });
            return;
          }
          stdout += chunk;
        });
      }
      if (child.stderr) {
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => {
          if (settled) return;
          stderrBytes += Buffer.byteLength(chunk, 'utf8');
          if (stderrBytes > maxBuffer) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
            finish({ ok: false, code: null, stdout: '', stderr: '', error: 'BUFFER_LIMIT' });
            return;
          }
          stderr += chunk;
        });
      }
      child.on('error', () => {
        finish({ ok: false, code: null, stdout: '', stderr: '', error: 'SPAWN_ERROR' });
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        if (code === 0) {
          finish({ ok: true, code: 0, stdout, stderr, error: null });
        } else {
          finish({
            ok: false,
            code: typeof code === 'number' ? code : null,
            stdout,
            stderr,
            error: signal ? 'SIGNAL' : 'EXIT',
          });
        }
      });
    });
  }

  function writeInterruptFailed() {
    try {
      process.stderr.write('slides qa: INTERRUPT_FAILED\n');
    } catch {
      // ignore log errors
    }
  }

  function sendInterrupt(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve();
    const args = ['api', 'post', `/api/session/${encodeURIComponent(sessionId)}/interrupt`];
    return spawnCapture(args, { timeout: QA_PREFLIGHT_TIMEOUT_MS, maxBuffer: 64 * 1024 })
      .then((result) => {
        if (!result.ok) writeInterruptFailed();
      })
      .catch(() => writeInterruptFailed());
  }

  function sendInterruptSync(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const args = ['api', 'post', `/api/session/${encodeURIComponent(sessionId)}/interrupt`];
    try {
      const result = childProcess.spawnSync(opencodeBin, args, {
        cwd: projectCwd,
        env: childEnv,
        timeout: 1500,
        stdio: 'ignore',
      });
      if (result.error || result.status !== 0) writeInterruptFailed();
    } catch {
      writeInterruptFailed();
    }
  }

  async function getActiveMap(timeoutMs = QA_PREFLIGHT_TIMEOUT_MS) {
    const result = await spawnCapture(['api', 'get', '/api/session/active'], {
      timeout: timeoutMs,
      maxBuffer: QA_MAX_BUFFER_BYTES,
    });
    if (!result.ok || result.code !== 0) return { ok: false };
    let parsed;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      return { ok: false };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    const data = parsed.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false };
    return { ok: true, map: data };
  }

  function refreshActiveCacheIfStale() {
    if (shutdownFlag) return;
    if (running) return;
    if (activeCache.inFlight) return;
    if (Date.now() - activeCache.at < busyTtlMs) return;
    const cleanup = () => {
      activeCache.inFlight = null;
    };
    const task = getActiveMap(busyTimeoutMs)
      .then(
        (res) => {
          if (shutdownFlag) return;
          if (res && res.ok) {
            activeCache.map = res.map;
          }
          activeCache.at = Date.now();
        },
        () => {
          if (shutdownFlag) return;
          activeCache.at = Date.now();
        }
      )
      .then(cleanup, cleanup);
    activeCache.inFlight = task;
  }

  async function preflight(sessionId) {
    const sessionResult = await spawnCapture(
      ['api', 'get', `/api/session/${encodeURIComponent(sessionId)}`],
      { timeout: QA_PREFLIGHT_TIMEOUT_MS, maxBuffer: QA_MAX_BUFFER_BYTES }
    );
    if (!sessionResult.ok || sessionResult.code !== 0) {
      const combined = `${sessionResult.stdout || ''}\n${sessionResult.stderr || ''}`;
      if (/SessionNotFoundError/.test(combined) || /\b404\b/.test(combined)) {
        return { ok: false, code: 'SESSION_NOT_FOUND' };
      }
      return { ok: false, code: 'CLI_ERROR' };
    }
    let parsed;
    try {
      parsed = JSON.parse(sessionResult.stdout);
    } catch {
      return { ok: false, code: 'CLI_ERROR' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, code: 'CLI_ERROR' };
    }
    if (parsed._tag === 'SessionNotFoundError') {
      return { ok: false, code: 'SESSION_NOT_FOUND' };
    }
    if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
      return { ok: false, code: 'CLI_ERROR' };
    }
    const active = await getActiveMap();
    if (!active.ok) return { ok: false, code: 'CLI_ERROR' };
    if (Object.prototype.hasOwnProperty.call(active.map, sessionId)) {
      return { ok: false, code: 'SESSION_BUSY' };
    }
    return { ok: true };
  }

  function killGroup(run, signal) {
    const child = run.child;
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

  function clearHoldTimers(run) {
    if (run.holdPollTimer) {
      clearTimeout(run.holdPollTimer);
      run.holdPollTimer = null;
    }
    if (run.holdTimeoutTimer) {
      clearTimeout(run.holdTimeoutTimer);
      run.holdTimeoutTimer = null;
    }
  }

  function clearRunTimers(run) {
    if (run.timeoutTimer) {
      clearTimeout(run.timeoutTimer);
      run.timeoutTimer = null;
    }
    clearHoldTimers(run);
  }

  function releaseRun(run) {
    if (run.done) return;
    run.done = true;
    clearRunTimers(run);
    if (run.childExited && run.killTimer) {
      clearTimeout(run.killTimer);
      run.killTimer = null;
    }
    if (currentRun === run) currentRun = null;
    if (running && running.task_id === run.task.id) running = null;
    guards.delete(run.topic);
  }

  function restoreSnapshot(run, expectedFingerprint) {
    const current = qaReadText(run.deckPath);
    if (current === null) return { changed: true, restored: false, concurrent: true };
    const changed = current !== run.snapshot.before;
    if (!changed) return { changed: false, restored: false, concurrent: false };
    if (expectedFingerprint !== undefined && expectedFingerprint !== null) {
      if (qaHash(current) !== expectedFingerprint) {
        return { changed: true, restored: false, concurrent: true };
      }
    }
    try {
      fs.writeFileSync(run.deckPath, run.snapshot.before, 'utf8');
      return { changed: true, restored: true, concurrent: false };
    } catch {
      return { changed: true, restored: false, concurrent: true };
    }
  }

  function finishError(run, code) {
    if (run.done) return;
    clearRunTimers(run);
    if (run.child && !run.childExited) killGroup(run, 'SIGKILL');
    if (run.started) {
      const baseFp = qaFileFingerprint(run.deckPath);
      const restore = restoreSnapshot(run, baseFp === null ? undefined : baseFp);
      if (restore.concurrent) {
        pushMessage(run.topic, 'system', 'Колода изменилась во время выполнения', {
          scope: run.task.scope,
          slide: run.task.slide,
          task_id: run.task.id,
        });
      }
    }
    const safeText = SAFE_ERROR_TEXT[code] || 'Ошибка выполнения запроса';
    pushMessage(run.topic, 'system', safeText, {
      scope: run.task.scope,
      slide: run.task.slide,
      task_id: run.task.id,
    });
    finishTask(run, 'error', code);
    releaseRun(run);
  }

  function finishSuccess(run, stdout) {
    if (run.done) return;
    const parsed = parseAssistantEvents(stdout);
    if (!parsed.ok) {
      finishError(run, parsed.code);
      return;
    }
    clearRunTimers(run);
    const answer = parsed.text;
    const current = qaReadText(run.deckPath);
    const changed = current !== null && current !== run.snapshot.before;
    pushMessage(run.topic, 'assistant', answer, {
      scope: run.task.scope,
      slide: run.task.slide,
      task_id: run.task.id,
    });
    if (!changed) {
      if (current === null) {
        pushMessage(run.topic, 'system', 'Колода изменилась во время выполнения', {
          scope: run.task.scope,
          slide: run.task.slide,
          task_id: run.task.id,
        });
      }
      finishTask(run, 'done', null);
      releaseRun(run);
      return;
    }
    const afterFp = qaHash(current);
    const validation = validateDeckHtml(current);
    if (validation.ok) {
      const undoId = `u_${crypto.randomUUID()}`;
      undoByTopic.set(run.topic, {
        undo_id: undoId,
        before: run.snapshot.before,
        after_fingerprint: afterFp,
      });
      const text =
        run.task.scope === 'slide'
          ? `Слайд ${run.task.slide} изменён`
          : 'Колода изменена';
      pushMessage(run.topic, 'system', text, {
        scope: run.task.scope,
        slide: run.task.slide,
        task_id: run.task.id,
        undo_id: undoId,
      });
      finishTask(run, 'done', null);
      triggerReload(run.topic);
      releaseRun(run);
      return;
    }
    const restore = restoreSnapshot(run, afterFp);
    if (restore.concurrent) {
      pushMessage(run.topic, 'system', 'Колода изменилась во время выполнения', {
        scope: run.task.scope,
        slide: run.task.slide,
        task_id: run.task.id,
      });
    } else {
      pushMessage(run.topic, 'system', 'Правка отклонена проверкой разметки', {
        scope: run.task.scope,
        slide: run.task.slide,
        task_id: run.task.id,
      });
    }
    finishTask(run, 'done', null);
    releaseRun(run);
  }

  function finishForStop(run) {
    if (run.stopReason === 'timeout') {
      finishTask(run, 'error', 'TIMEOUT');
    } else {
      finishTask(run, 'cancelled', 'CANCELLED');
    }
  }

  function finishStopped(run, outcome) {
    if (run.done) return;
    clearRunTimers(run);
    run.holdDone = true;
    if (outcome === 'fallback') {
      const current = qaReadText(run.deckPath);
      const changed = current !== null && current !== run.snapshot.before;
      let undoId = null;
      if (changed) {
        undoId = `u_${crypto.randomUUID()}`;
        undoByTopic.set(run.topic, {
          undo_id: undoId,
          before: run.snapshot.before,
          after_fingerprint: qaHash(current),
        });
      }
      pushMessage(run.topic, 'system', QA_FALLBACK_WARNING, {
        scope: run.task.scope,
        slide: run.task.slide,
        task_id: run.task.id,
        undo_id: undoId || undefined,
      });
      finishForStop(run);
      triggerReload(run.topic);
      releaseRun(run);
      return;
    }
    if (run.started) {
      const fpAtHoldEnd = qaFileFingerprint(run.deckPath);
      const restore = restoreSnapshot(run, fpAtHoldEnd === null ? undefined : fpAtHoldEnd);
      if (restore.concurrent) {
        pushMessage(run.topic, 'system', 'Колода изменилась во время выполнения', {
          scope: run.task.scope,
          slide: run.task.slide,
          task_id: run.task.id,
        });
      }
    }
    const text = run.stopReason === 'timeout' ? SAFE_ERROR_TEXT.TIMEOUT : SAFE_ERROR_TEXT.CANCELLED;
    pushMessage(run.topic, 'system', text, {
      scope: run.task.scope,
      slide: run.task.slide,
      task_id: run.task.id,
    });
    finishForStop(run);
    releaseRun(run);
  }

  function startHold(run) {
    run.holdDone = false;
    run.consecutiveErrors = 0;
    const deadline = Date.now() + holdTimeoutMs;

    const poll = async () => {
      run.holdPollTimer = null;
      if (run.done || run.holdDone) return;
      if (Date.now() >= deadline) {
        run.holdDone = true;
        clearHoldTimers(run);
        finishStopped(run, 'fallback');
        return;
      }
      const active = await getActiveMap();
      if (run.done || run.holdDone) return;
      if (!active.ok) {
        run.consecutiveErrors += 1;
        if (run.consecutiveErrors >= QA_MAX_CONSECUTIVE_POLL_ERRORS) {
          run.holdDone = true;
          clearHoldTimers(run);
          finishStopped(run, 'fallback');
          return;
        }
      } else {
        run.consecutiveErrors = 0;
        if (Object.prototype.hasOwnProperty.call(active.map, run.sessionId)) {
          run.sawActive = true;
        } else if (run.sawActive || run.childExited) {
          if (run.interruptSettled || !run.interruptPromise) {
            run.holdDone = true;
            clearHoldTimers(run);
            finishStopped(run, 'idle');
            return;
          }
        }
      }
      if (run.done || run.holdDone) return;
      if (Date.now() >= deadline) {
        run.holdDone = true;
        clearHoldTimers(run);
        finishStopped(run, 'fallback');
        return;
      }
      run.holdPollTimer = setTimeout(poll, pollIntervalMs);
    };

    run.holdTimeoutTimer = setTimeout(() => {
      if (run.done || run.holdDone) return;
      run.holdDone = true;
      clearHoldTimers(run);
      finishStopped(run, 'fallback');
    }, holdTimeoutMs);
    run.holdPollTimer = setTimeout(poll, pollIntervalMs);
  }

  function startStopEffects(run) {
    if (run.stopStarted || run.done) return;
    run.stopStarted = true;
    run.interruptSettled = false;
    run.interruptPromise = sendInterrupt(run.sessionId).then(
      () => {
        run.interruptSettled = true;
      },
      () => {
        run.interruptSettled = true;
      }
    );
    killGroup(run, 'SIGTERM');
    if (run.killTimer) clearTimeout(run.killTimer);
    run.killTimer = setTimeout(() => {
      run.killTimer = null;
      if (!run.childExited) killGroup(run, 'SIGKILL');
    }, QA_KILL_GRACE_MS);
    if (typeof run.killTimer.unref === 'function') run.killTimer.unref();
    startHold(run);
  }

  function beginStop(run, reason) {
    if (run.done || run.stopping) return;
    run.stopping = true;
    run.stopReason = reason;
    if (run.runningState) run.runningState.stopping = true;
    if (run.timeoutTimer) {
      clearTimeout(run.timeoutTimer);
      run.timeoutTimer = null;
    }
    if (!run.child) {
      finishStopped(run, 'idle');
      return;
    }
    if (!run.started) {
      // Process creation is still pending: wait for 'spawn' or pre-spawn 'error'.
      return;
    }
    startStopEffects(run);
  }

  function spawnRun(run) {
    const runCwd = run.cwd || projectCwd;
    const deckRelPath = path.relative(runCwd, run.deckPath).split(path.sep).join('/');
    const prompt = buildPrompt({
      sessionId: run.sessionId,
      deckPath: deckRelPath,
      scope: run.task.scope,
      slide: run.task.slide,
      text: run.task.text,
    });
    const args = [
      'run',
      '--session',
      run.sessionId,
      '--format',
      'json',
      '--auto',
      prompt,
    ];
    let child;
    try {
      const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : childProcess.spawn;
      child = spawnFn(opencodeBin, args, {
        cwd: runCwd,
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finishError(run, 'CLI_ERROR');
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
      finishError(run, 'CLI_ERROR');
      return;
    }
    run.child = child;
    run.stdout = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let bufferExceeded = false;
    let spawnFailed = false;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (run.done) return;
      stdoutBytes += Buffer.byteLength(chunk, 'utf8');
      if (stdoutBytes > QA_MAX_BUFFER_BYTES) {
        bufferExceeded = true;
        killGroup(run, 'SIGKILL');
        if (!run.stopping) finishError(run, 'CLI_ERROR');
        return;
      }
      run.stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (run.done) return;
      stderrBytes += Buffer.byteLength(chunk, 'utf8');
      if (stderrBytes > QA_MAX_BUFFER_BYTES) {
        bufferExceeded = true;
        killGroup(run, 'SIGKILL');
        if (!run.stopping) finishError(run, 'CLI_ERROR');
      }
    });
    child.on('spawn', () => {
      run.started = true;
      if (run.done) {
        killGroup(run, 'SIGKILL');
        return;
      }
      if (run.stopping) startStopEffects(run);
    });
    child.on('error', () => {
      spawnFailed = true;
      run.childExited = true;
      if (run.done) return;
      if (!run.started) {
        // Process never started: no rollback and no interrupt of the target session.
        if (run.stopping) {
          finishStopped(run, 'idle');
        } else {
          finishError(run, 'CLI_ERROR');
        }
        return;
      }
      if (run.stopping) return;
      finishError(run, 'CLI_ERROR');
    });
    child.on('close', (code, signal) => {
      run.childExited = true;
      if (run.killTimer) {
        clearTimeout(run.killTimer);
        run.killTimer = null;
      }
      if (run.done) return;
      if (run.stopping) return;
      if (bufferExceeded || spawnFailed) return;
      if (typeof code === 'number' && code !== 0) {
        finishError(run, 'CLI_ERROR');
        return;
      }
      if (signal) {
        finishError(run, 'CLI_ERROR');
        return;
      }
      finishSuccess(run, run.stdout || '');
    });
    run.timeoutTimer = setTimeout(() => {
      if (run.done || run.stopping) return;
      beginStop(run, 'timeout');
    }, timeoutMs);
  }

  async function startRun(run) {
    let pre;
    try {
      pre = await preflight(run.sessionId);
    } catch {
      pre = { ok: false, code: 'CLI_ERROR' };
    }
    if (run.done) return;
    if (shutdownFlag || run.stopping) {
      if (!run.stopping) {
        run.stopping = true;
        run.stopReason = run.stopReason || 'cancel';
        if (run.runningState) run.runningState.stopping = true;
      }
      finishStopped(run, 'idle');
      return;
    }
    if (!pre.ok) {
      finishError(run, pre.code);
      return;
    }
    spawnRun(run);
  }

  function isSessionBusy(sessionId) {
    if (running && running.deck === sessionId) return true;
    return Boolean(
      activeCache.map &&
        Object.prototype.hasOwnProperty.call(activeCache.map, sessionId)
    );
  }

  function buildState(sessionId) {
    const messages = (messagesByTopic.get(sessionId) || []).map((message) => ({ ...message }));
    const tasks = (tasksByTopic.get(sessionId) || []).map(publicTask);
    const suffix = typeof sessionId === 'string' ? sessionId.slice(-4) : null;
    return {
      deck: sessionId,
      session: { suffix, busy: isSessionBusy(sessionId) },
      running: running
        ? { task_id: running.task_id, deck: running.deck, stopping: Boolean(running.stopping) }
        : null,
      messages,
      tasks,
    };
  }

  function getState(sessionId) {
    return buildState(sessionId);
  }

  function getStateForUi(sessionId) {
    const state = buildState(sessionId);
    if (!running) refreshActiveCacheIfStale();
    return state;
  }

  function ask(sessionId, input, options) {
    if (!pipelineTopic(sessionId)) {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    const deckPath = resolveDeckPath(sessionId, options);
    if (!deckPath) {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    let stat;
    try {
      stat = fs.statSync(deckPath);
    } catch {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    if (!stat.isFile()) return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    let deckBefore;
    try {
      deckBefore = fs.readFileSync(deckPath, 'utf8');
    } catch {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }

    const payload = input && typeof input === 'object' ? input : {};
    const text = payload.text;
    if (typeof text !== 'string' || text.trim() === '' || text.length > QA_MAX_QUESTION_CHARS) {
      return qaError(400, 'BAD_REQUEST', 'Некорректный текст сообщения');
    }
    const scope = payload.scope;
    if (scope !== 'slide' && scope !== 'deck' && scope !== 'general') {
      return qaError(400, 'BAD_REQUEST', 'Некорректный контекст сообщения');
    }
    let slide = null;
    if (scope === 'slide') {
      if (!Number.isInteger(payload.slide) || payload.slide < 1) {
        return qaError(400, 'BAD_REQUEST', 'Некорректный номер слайда');
      }
      slide = payload.slide;
    }

    if (running) {
      const message =
        running.deck === sessionId
          ? 'Сообщение уже выполняется'
          : `Запрос выполняется в колоде ${running.deck}`;
      return qaError(409, 'BUSY', message);
    }

    const now = new Date().toISOString();
    const taskId = `q_${crypto.randomUUID()}`;
    const task = {
      id: taskId,
      deck: sessionId,
      title: compactTitle(text),
      text,
      status: 'running',
      scope,
      slide,
      created_at: now,
      started_at: now,
      finished_at: null,
      error_code: null,
    };
    let tasks = tasksByTopic.get(sessionId);
    if (!tasks) {
      tasks = [];
      tasksByTopic.set(sessionId, tasks);
    }
    tasks.push(task);

    pushMessage(sessionId, 'user', text, {
      scope,
      slide,
      task_id: taskId,
    });

    const runningState = { task_id: taskId, deck: sessionId, stopping: false };
    const run = {
      task,
      topic: sessionId,
      deckPath,
      sessionId,
      cwd: options && typeof options.cwd === 'string' ? options.cwd : undefined,
      snapshot: { before: deckBefore, fingerprint: qaHash(deckBefore) },
      runningState,
      child: null,
      started: false,
      stopStarted: false,
      childExited: false,
      stdout: '',
      stopping: false,
      interruptPromise: null,
      interruptSettled: true,
      stopReason: null,
      done: false,
      holdDone: false,
      consecutiveErrors: 0,
      sawActive: false,
      timeoutTimer: null,
      killTimer: null,
      holdPollTimer: null,
      holdTimeoutTimer: null,
    };
    running = runningState;
    currentRun = run;
    guards.add(sessionId);
    startRun(run).catch(() => {
      if (!run.done) finishError(run, 'CLI_ERROR');
    });
    return { ok: true, status: 202, task_id: taskId };
  }

  function cancel(topic, taskId) {
    if (!pipelineTopic(topic)) {
      return qaError(404, 'NOT_FOUND', 'Задача не найдена');
    }
    const tasks = tasksByTopic.get(topic) || [];
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return qaError(404, 'NOT_FOUND', 'Задача не найдена');
    if (task.status !== 'running') {
      return qaError(409, 'NOT_RUNNING', 'Задача уже завершена');
    }
    const run = currentRun;
    if (!run || run.task.id !== taskId || run.topic !== topic) {
      return qaError(409, 'NOT_RUNNING', 'Задача уже завершена');
    }
    if (run.stopping) return { ok: true, status: 200 };
    beginStop(run, 'cancel');
    return { ok: true, status: 200 };
  }

  function undo(sessionId, undoId, options) {
    if (!pipelineTopic(sessionId)) {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    const deckPath = resolveDeckPath(sessionId, options);
    if (!deckPath) {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    let stat;
    try {
      stat = fs.statSync(deckPath);
    } catch {
      return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    }
    if (!stat.isFile()) return qaError(404, 'NOT_FOUND', 'Колода не найдена');
    if (running && running.deck === sessionId) {
      return qaError(409, 'BUSY', 'Запрос выполняется — отмена правки недоступна');
    }
    if (typeof undoId !== 'string' || undoId === '') {
      return qaError(409, 'STALE_UNDO', 'Правка устарела');
    }
    for (const [otherSessionId, entry] of undoByTopic.entries()) {
      if (otherSessionId !== sessionId && entry.undo_id === undoId) {
        return qaError(404, 'NOT_FOUND', 'Правка не найдена');
      }
    }
    const entry = undoByTopic.get(sessionId);
    if (!entry || entry.undo_id !== undoId) {
      return qaError(409, 'STALE_UNDO', 'Правка устарела');
    }
    const current = qaReadText(deckPath);
    if (current === null || qaHash(current) !== entry.after_fingerprint) {
      return qaError(409, 'STALE_UNDO', 'Правка устарела');
    }
    try {
      fs.writeFileSync(deckPath, entry.before, 'utf8');
    } catch {
      return qaError(500, 'IO_ERROR', 'Не удалось восстановить файл');
    }
    undoByTopic.delete(sessionId);
    pushMessage(sessionId, 'system', 'Правка отменена', {
      scope: null,
      slide: null,
      task_id: null,
    });
    triggerReload(sessionId);
    return { ok: true, status: 200 };
  }

  function shutdown() {
    shutdownFlag = true;
    const run = currentRun;
    if (run) {
      run.holdDone = true;
      clearRunTimers(run);
      if (run.killTimer) {
        clearTimeout(run.killTimer);
        run.killTimer = null;
      }
      if (run.child && !run.childExited) killGroup(run, 'SIGKILL');
      if (run.sessionId && run.started) sendInterruptSync(run.sessionId);
      if (run.task && run.task.status === 'running') {
        finishTask(run, 'cancelled', 'CANCELLED');
      }
      releaseRun(run);
    }
    for (const child of Array.from(apiChildren)) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    apiChildren.clear();
    activeCache.map = null;
    activeCache.at = 0;
    activeCache.inFlight = null;
    currentRun = null;
    running = null;
    guards.clear();
  }

  return {
    getState,
    getStateForUi,
    ask,
    cancel,
    undo,
    isGuardActive(topic) {
      return guards.has(topic);
    },
    getGuardSnapshot(topic) {
      if (!guards.has(topic)) return null;
      const run = currentRun;
      if (!run || run.topic !== topic || !run.snapshot) return null;
      return run.snapshot.before;
    },
    getRunning() {
      return running
        ? { task_id: running.task_id, deck: running.deck, stopping: Boolean(running.stopping) }
        : null;
    },
    shutdown,
  };
}

module.exports = {
  validateDeckHtml,
  validateSvgFragment,
  decodeHtmlReferences,
  parseAssistantEvents,
  buildPrompt,
  compactTitle,
  createQaService,
};
