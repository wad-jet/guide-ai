'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateDeckHtml,
  validateSvgFragment,
  parseAssistantEvents,
  buildPrompt,
  compactTitle,
  createQaService,
} = require('./qa.cjs');

const tempDirs = [];

function makeTmp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')));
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

async function waitFor(predicate, message, timeoutMs = 5000, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(intervalMs);
  }
  assert.ok(predicate(), message);
}

test('validateDeckHtml accepts canonical SKILL.md blocks including bar-fill width', () => {
  const html = `<section><h2>Цифры</h2><div class="stats"><div class="stat"><div class="stat-num">3</div><div class="stat-label">файла</div></div></div></section>
<section><h2>Сравнение</h2><div class="bars"><div class="bar-row"><div class="bar-label">A</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div></section>`;
  assert.deepEqual(validateDeckHtml(html), { ok: true });
});

test('validateDeckHtml accepts group-intro divider section', () => {
  const html = '<section class="group-intro"><p class="note">Новый вопрос</p><h1>Сколько стоит запуск?</h1><p class="lead">Коротко о группе.</p></section>';
  assert.deepEqual(validateDeckHtml(html), { ok: true });
});

test('validateDeckHtml accepts safe inline SVG subset', () => {
  const html = `<section><h2>График</h2><div><svg viewBox="0 0 960 480" role="img" aria-label="Продажи https://example.test">
<defs><linearGradient id="g1"><stop offset="0%" stop-color="#2563eb"></stop></linearGradient></defs>
<g fill="url(#g1)"><rect x="10" y="10" width="80" height="40"></rect><path d="M0 0 L10 10" stroke="#111827" stroke-width="2" /></g>
<circle cx="5" cy="5" r="3"></circle><line x1="0" y1="0" x2="10" y2="10"></line>
<polyline points="0,0 10,10"></polyline><polygon points="0,0 10,0 5,5"></polygon>
<text x="10" y="20" font-size="16" text-anchor="middle">Итого<tspan font-weight="700">1</tspan></text>
<clipPath id="c1" clipPathUnits="userSpaceOnUse"><rect x="0" y="0" width="10" height="10"></rect></clipPath>
<mask id="m1" maskUnits="userSpaceOnUse"><rect x="0" y="0" width="10" height="10"></rect></mask>
<rect x="0" y="0" width="5" height="5" fill="url(#missing)"></rect>
</svg></div></section>`;
  assert.deepEqual(validateDeckHtml(html), { ok: true });
});

test('validateDeckHtml rejects unsafe SVG and misplaced elements', () => {
  const unsafe = [
    '<section><svg viewBox="0 0 10 10"><script>alert(1)</script></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect onclick="x()" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect style="fill:red" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect class="x" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><use href="#a"></use></svg></section>',
    '<section><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect fill="http://evil.test/x" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect fill="url(http://evil.test/x)" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect fill="javascript:alert(1)" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect fill="data:image/png;base64,AA" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><foreignObject></foreignObject></svg></section>',
    '<section><svg viewBox="0 0 10 10"><style>rect{fill:red}</style></svg></section>',
    '<section><svg viewBox="0 0 10 10"><image></image></svg></section>',
    '<section><svg viewBox="0 0 10 10"><a>link</a></svg></section>',
    '<section><svg viewBox="0 0 10 10"><lineargradient id="g"></lineargradient></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect bogus="1" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect id="1bad" x="0" y="0"></rect></svg></section>',
    '<section><svg viewBox="0 0 10 10"><rect id="dup" x="0" y="0"></rect><circle id="dup" cx="1" cy="1" r="1"></circle></svg></section>',
    '<section><svg viewBox="0 0 10 10"><g></g></svg><rect x="0" y="0" width="1" height="1"></rect></section>',
    '<section><svg viewBox="0 0 10 10"><svg viewBox="0 0 1 1"></svg></svg></section>',
    '<section><svg viewBox="0 0 10 10"><div>x</div></svg></section>',
    '<section><svg viewBox="0 0 10 10" /></section>',
    '<section><div /></section>',
    '<svg viewBox="0 0 10 10"><rect x="0" y="0"></rect></svg>',
  ];
  for (const html of unsafe) assert.equal(validateDeckHtml(html).ok, false, html);
  assert.equal(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect id="x" x="0" y="0"></rect></svg><svg viewBox="0 0 10 10"><circle id="x" cx="1" cy="1" r="1"></circle></svg></section>').ok,
    false,
    'duplicate id across two svg blocks'
  );
});

test('validateDeckHtml decodes references and rejects escapes in SVG attribute values', () => {
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect fill="&#117;rl(&#104;ttp&#58;&#47;&#47;evil.test/x)" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'unsafe_attribute_value' }
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect fill="\\75 rl(http://evil.test/x)" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'unsafe_attribute_value' }
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect fill="&amp;#117;rl(&amp;#104;ttp&amp;#58;&amp;#47;&amp;#47;evil.test/x)" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'unsafe_attribute_value' }
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect fill="javascript&colon;alert(1)" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'unsafe_attribute_value' }
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect fill="//evil.test/x" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'unsafe_attribute_value' }
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect href="#a" x="0" y="0"></rect></svg></section>'),
    { ok: false, reason: 'svg_attribute_not_allowed' }
  );
  assert.equal(
    validateDeckHtml('<section><svg viewBox="0 0 10 10"><rect xlink:href="#a" x="0" y="0"></rect></svg></section>').ok,
    false,
    'xlink:href rejected'
  );
  assert.deepEqual(
    validateDeckHtml('<section><svg viewBox="0 0 10 10" aria-label="Продажи https://example.test"><rect x="0" y="0" width="1" height="1"></rect></svg></section>'),
    { ok: true }
  );
});

test('validateDeckHtml rejects unsafe or oversized content', () => {
  for (const html of [
    '<section><script>alert(1)</script></section>',
    '<section><div onclick="x()">x</div></section>',
    '<section><img src="https://evil.test/x.png"></section>',
    '<section><div class="unknown">x</div></section>',
    '<section><div class="bar-fill" style="width:100%;color:red"></div></section>',
    '<section><div class="bar-fill" style="width: 101%"></div></section>',
    '<section><section><p>nested</p></section></section>',
    '<section><p>unbalanced</section>',
    'plain text',
  ]) assert.equal(validateDeckHtml(html).ok, false, html);
  assert.equal(validateDeckHtml('<section><p>' + 'x'.repeat(257 * 1024) + '</p></section>').ok, false);
});

test('validateSvgFragment: accepts valid fragments', () => {
  assert.equal(validateSvgFragment('<svg viewBox="0 0 960 420" aria-label="График"><defs><linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect x="0" y="0" width="10" height="10" fill="url(#g1)"/><text x="1" y="2">Продажи &#171;Q1&#187;</text></svg>').ok, true);
  assert.deepEqual(
    validateSvgFragment('  \n<svg viewBox="0 0 10 10"><title>Заголовок</title><g><path d="M0 0 L1 1"/><g><circle cx="1" cy="1" r="1"/></g></g></svg>\n'),
    { ok: true }
  );
});

test('validateSvgFragment: rejects invalid fragments', () => {
  for (const nonString of [null, undefined, 123, {}, [], Buffer.from('<svg></svg>')]) {
    assert.deepEqual(validateSvgFragment(nonString), { ok: false, reason: 'not_string' });
  }
  const tooLarge = '<svg viewBox="0 0 1 1">' + 'x'.repeat(256 * 1024) + '</svg>';
  assert.deepEqual(validateSvgFragment(tooLarge), { ok: false, reason: 'too_large' });

  const structural = [
    '',
    '   ',
    '<svg viewBox="0 0 10 10"></svg><svg viewBox="0 0 10 10"></svg>',
    'before<svg viewBox="0 0 10 10"></svg>',
    '<svg viewBox="0 0 10 10"></svg>after',
    '<div><svg viewBox="0 0 10 10"></svg></div>',
    '<rect x="0" y="0" width="1" height="1"/>',
    '<svg viewBox="0 0 10 10"><rect x="0" y="0"/>',
    '<svg viewBox="0 0 10 10" />',
  ];
  for (const fragment of structural) {
    assert.deepEqual(validateSvgFragment(fragment), { ok: false, reason: 'invalid_svg_root' }, fragment);
  }

  const content = [
    '<svg><script>alert(1)</script></svg>',
    '<svg><rect onload="x()" x="0" y="0"/></svg>',
    '<svg><rect style="fill:red" x="0" y="0"/></svg>',
    '<svg><rect class="x" x="0" y="0"/></svg>',
    '<svg><use href="#a"/></svg>',
    '<svg><image href="#a"/></svg>',
    '<svg><foreignObject></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
    '<svg><rect fill="https://evil.test/x" x="0" y="0"/></svg>',
    '<svg><rect fill="data:image/png;base64,AA" x="0" y="0"/></svg>',
    '<svg><rect fill="javascript:alert(1)" x="0" y="0"/></svg>',
    '<svg><rect fill="url(http://evil.test/x)" x="0" y="0"/></svg>',
    '<svg><rect fill="url(something)" x="0" y="0"/></svg>',
    '<svg><rect id="dup" x="0" y="0"/><circle id="dup" cx="1" cy="1" r="1"/></svg>',
    '<svg viewBox="0 0 10 10"><svg viewBox="0 0 1 1"></svg></svg>',
    '<svg viewBox="0 0 10 10"><g></svg>',
  ];
  for (const fragment of content) {
    const result = validateSvgFragment(fragment);
    assert.equal(result.ok, false, fragment);
    assert.equal(typeof result.reason, 'string', fragment);
    assert.match(result.reason, /^[a-z_]+$/, fragment);
  }
  assert.equal(validateSvgFragment('<svg viewBox="0 0 10 10"><svg viewBox="0 0 1 1"></svg></svg>').reason, 'nested_svg');
});

test('validateSvgFragment: parity with validateDeckHtml svg rules', () => {
  const fragments = [
    '<svg viewBox="0 0 960 420" aria-label="График"><defs><linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect x="0" y="0" width="10" height="10" fill="url(#g1)"/><text x="1" y="2">Продажи &#171;Q1&#187;</text></svg>',
    '<svg viewBox="0 0 10 10"><title>Заголовок</title><g><path d="M0 0 L1 1"/></g></svg>',
    '<svg><script>alert(1)</script></svg>',
    '<svg><rect onload="x()" x="0" y="0"/></svg>',
    '<svg><rect style="fill:red" x="0" y="0"/></svg>',
    '<svg><rect class="x" x="0" y="0"/></svg>',
    '<svg><use href="#a"/></svg>',
    '<svg><image href="#a"/></svg>',
    '<svg><foreignObject></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
    '<svg><rect fill="https://evil.test/x" x="0" y="0"/></svg>',
    '<svg><rect fill="data:image/png;base64,AA" x="0" y="0"/></svg>',
    '<svg><rect fill="javascript:alert(1)" x="0" y="0"/></svg>',
    '<svg><rect fill="url(http://evil.test/x)" x="0" y="0"/></svg>',
    '<svg><rect id="dup" x="0" y="0"/><circle id="dup" cx="1" cy="1" r="1"/></svg>',
    '<svg viewBox="0 0 10 10"><svg viewBox="0 0 1 1"></svg></svg>',
    '<svg viewBox="0 0 10 10"><g></svg>',
    '<svg viewBox="0 0 10 10"><rect bogus="1" x="0" y="0"/></svg>',
  ];
  let compared = 0;
  for (const svg of fragments) {
    const fragment = validateSvgFragment(svg);
    const wrapped = validateDeckHtml('<section>' + svg + '</section>');
    if (fragment.reason === 'invalid_svg_root') {
      assert.equal(fragment.ok, false, svg);
      continue;
    }
    compared += 1;
    assert.equal(fragment.ok, wrapped.ok, svg);
    if (!wrapped.ok) assert.equal(fragment.reason, wrapped.reason, svg);
  }
  assert.equal(compared, fragments.length);
});

test('qa exports decodeHtmlReferences', () => {
  const { decodeHtmlReferences } = require('./qa.cjs');
  assert.equal(decodeHtmlReferences('a&colon;b&sol;c&lpar;d&rpar;e&bsol;f'), 'a:b/c(d)e\\f');
  assert.equal(decodeHtmlReferences('&#65;&amp;'), 'A&');
  assert.equal(decodeHtmlReferences('&lt;&gt;&quot;&apos;'), '<>"\'');
  assert.equal(decodeHtmlReferences('&#x41;&#66;'), 'AB');
  assert.equal(decodeHtmlReferences('1&nbsp;000 &mdash; &laquo;x&raquo;'), '1\u00a0000 \u2014 \u00abx\u00bb');
  assert.equal(decodeHtmlReferences('&ndash;&hellip;&times;&minus;&rarr;&larr;&deg;'), '\u2013\u2026\u00d7\u2212\u2192\u2190\u00b0');
});

test('parseAssistantEvents takes last non-empty text message and ignores tool/step', () => {
  const stdout = [
    '{"type":"step_start","sessionID":"ses_smoke","part":{"messageID":"m1","type":"step-start"}}',
    '{"type":"tool_use","part":{"messageID":"m1","type":"tool","tool":"shell"}}',
    '{"type":"text","part":{"messageID":"m1","type":"text","text":"first"}}',
    '{"type":"step_finish","part":{"messageID":"m1","type":"step-finish"}}',
    '{"type":"text","part":{"messageID":"m2","type":"text","text":"final"}}',
  ].join('\n') + '\n';
  assert.deepEqual(parseAssistantEvents(stdout), { ok: true, text: 'final' });
});

test('parseAssistantEvents maps empty and malformed streams', () => {
  assert.deepEqual(parseAssistantEvents('{"type":"step_start","part":{"messageID":"m1","type":"step-start"}}\n'), { ok: false, code: 'EMPTY_RESPONSE' });
  assert.deepEqual(parseAssistantEvents('not-json\n'), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(parseAssistantEvents(''), { ok: false, code: 'PARSE_ERROR' });
});

test('buildPrompt includes scope/path/session and never injects HTML', () => {
  const p = buildPrompt({ sessionId: 'ses_a', deckPath: '/tmp/x/.slides/ses_a.html', scope: 'slide', slide: 2, text: 'вопрос' });
  for (const token of ['Сессия: ses_a', 'Файл колоды: /tmp/x/.slides/ses_a.html', 'слайд 2', 'вопрос', 'только итоговый ответ']) assert.ok(p.includes(token), token);
  assert.ok(!p.includes('<section>'));
  const general = buildPrompt({ sessionId: 'ses_a', deckPath: '/tmp/x/.slides/ses_a.html', scope: 'general', slide: null, text: 'Привет' });
  assert.ok(general.includes('общий запрос'));
  assert.ok(general.includes('/tmp/x/.slides/ses_a.html'));
  const fallback = buildPrompt({ sessionId: 'ses_a', deckPath: '/tmp/x/.slides/ses_a.html', scope: 'unknown', slide: null, text: 'Привет' });
  assert.ok(fallback.includes('общий запрос'));
});

test('buildPrompt reminds about group-intro divider for new question slides', () => {
  const p = buildPrompt({ sessionId: 'ses_a', deckPath: '/tmp/x/.slides/ses_a.html', scope: 'deck', slide: null, text: 'А что с рисками?' });
  assert.ok(p.includes('group-intro'));
  assert.ok(p.includes('разделител'));
  assert.ok(!p.includes('<section>'));
});

test('compactTitle normalizes whitespace', () => {
  assert.equal(compactTitle('  a\n\nb  '), 'a b');
});

const FAKE_OPENCODE = `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const stateDir = process.env.FAKE_STATE_DIR;
if (!stateDir) process.exit(2);
const activeFile = path.join(stateDir, 'active.json');
const activeLog = path.join(stateDir, 'active.log');
const runLog = path.join(stateDir, 'run.log');
const interruptLog = path.join(stateDir, 'interrupt.log');

function readActive() {
  try {
    const parsed = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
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
    append(activeLog, 'GET /api/session/active');
    if (process.env.FAKE_ACTIVE_ERROR === '1' || fs.existsSync(path.join(stateDir, 'active.error'))) {
      process.stderr.write('FAKE_RAW_STDERR active error\\n');
      process.exit(1);
    }
    const respond = () => {
      process.stdout.write(JSON.stringify({ data: readActive() }) + '\\n');
      process.exit(0);
    };
    const delay = Number(readControl('active.delay') || process.env.FAKE_ACTIVE_DELAY_MS || '0');
    if (delay > 0) {
      fs.writeFileSync(path.join(stateDir, 'active.pending'), String(process.pid));
      setTimeout(respond, delay);
      return;
    }
    respond();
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
    process.stdout.write(JSON.stringify({ data: { id } }) + '\\n');
    process.exit(0);
  }

  if (method === 'post' && url.startsWith('/api/session/') && url.endsWith('/interrupt')) {
    const id = decodeURIComponent(url.slice('/api/session/'.length, -'/interrupt'.length));
    if (process.env.FAKE_INTERRUPT_FAIL === '1') {
      process.stderr.write('FAKE_RAW_STDERR interrupt failed\\n');
      process.exit(1);
    }
    const complete = () => {
      append(interruptLog, id);
      removeActive(id);
      process.stdout.write(JSON.stringify({ interrupted: true }) + '\\n');
      process.exit(0);
    };
    const delay = Number(readControl('interrupt.delay') || process.env.FAKE_INTERRUPT_DELAY_MS || '0');
    if (delay > 0) {
      fs.writeFileSync(path.join(stateDir, 'interrupt.pending'), String(process.pid));
      setTimeout(complete, delay);
      return;
    }
    complete();
    return;
  }

  process.stderr.write('unknown api\\n');
  process.exit(1);
}

if (args[0] === 'run') {
  const sessionIdx = args.indexOf('--session');
  const id = sessionIdx >= 0 ? args[sessionIdx + 1] : '';
  append(runLog, id);

  const active = readActive();
  active[id] = { type: 'running' };
  writeActive(active);

  let cleaned = false;
  const keepActive = process.env.FAKE_KEEP_ACTIVE === '1';
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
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
  let deckFile = process.env.FAKE_DECK_FILE || null;
  for (const line of prompt.split('\\n')) {
    if (line.startsWith('Файл колоды: ')) {
      deckFile = path.resolve(process.cwd(), line.slice('Файл колоды: '.length).trim());
      break;
    }
  }
  const editMode = process.env.FAKE_EDIT;
  if (editMode && deckFile) {
    if (editMode === 'valid') {
      fs.writeFileSync(deckFile, '<section><h2>Изменено</h2><p>Новое</p></section>\\n');
    } else if (editMode === 'invalid') {
      fs.writeFileSync(deckFile, '<section><script>alert(1)</script></section>\\n');
    }
  }

  function finish() {
    const answer = process.env.FAKE_ANSWER || 'ok';
    const events = [
      { type: 'step_start', sessionID: id, part: { messageID: 'm1', type: 'step-start' } },
    ];
    if (process.env.FAKE_EMPTY_RESPONSE !== '1') {
      events.push({ type: 'text', part: { messageID: 'm1', type: 'text', text: answer } });
    }
    for (const event of events) {
      process.stdout.write(JSON.stringify(event) + '\\n');
    }
    const code = Number(process.env.FAKE_EXIT_CODE || '0');
    if (process.env.FAKE_BUFFER_EXCEED === '1') {
      process.stdout.write('x'.repeat(2 * 1024 * 1024 + 1024), () => {
        cleanup();
        process.exit(code);
      });
      return;
    }
    cleanup();
    process.exit(code);
  }

  let delay = Number(process.env.FAKE_DELAY_MS || '0');
  try {
    const dynamic = Number(fs.readFileSync(path.join(stateDir, 'delay'), 'utf8').trim());
    if (Number.isFinite(dynamic) && dynamic >= 0) delay = dynamic;
  } catch {}
  if (delay > 0) setTimeout(finish, delay);
  else finish();
  return;
}

process.exit(1);
`;

const DECK_ORIGINAL = '<section><h2>Оригинал</h2><p>Текст слайда</p></section>\n';

function makeWorkspace(options = {}) {
  const root = makeTmp();
  const slidesDir = path.join(root, '.slides');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(slidesDir, '.server'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const fakeBin = path.join(root, 'fake-opencode');
  fs.writeFileSync(fakeBin, FAKE_OPENCODE, { mode: 0o755 });
  fs.chmodSync(fakeBin, 0o755);
  const ws = { root, slidesDir, stateDir, fakeBin };
  const decks = options.decks || { a: DECK_ORIGINAL };
  for (const [topic, content] of Object.entries(decks)) {
    fs.writeFileSync(path.join(slidesDir, topic + '.html'), content);
  }
  return ws;
}

function readDeck(ws, topic) {
  return fs.readFileSync(path.join(ws.slidesDir, topic + '.html'), 'utf8');
}

function writeDeck(ws, topic, content) {
  fs.writeFileSync(path.join(ws.slidesDir, topic + '.html'), content);
}

function readActive(ws) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(ws.stateDir, 'active.json'), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  return {};
}

function writeActive(ws, map) {
  fs.mkdirSync(ws.stateDir, { recursive: true });
  fs.writeFileSync(path.join(ws.stateDir, 'active.json'), JSON.stringify(map));
}

function fakeLog(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function makeQa(ws, options = {}) {
  const reloads = [];
  const qa = createQaService({
    slidesDir: ws.slidesDir,
    opencodeBin: ws.fakeBin,
    env: { ...process.env, FAKE_STATE_DIR: ws.stateDir, ...(options.env || {}) },
    onReload: (topic) => reloads.push(topic),
    timeoutMs: options.timeoutMs,
    holdTimeoutMs: options.holdTimeoutMs,
    pollIntervalMs: options.pollIntervalMs,
    busyTtlMs: options.busyTtlMs,
    busyTimeoutMs: options.busyTimeoutMs,
    spawn: options.spawn,
    execFile: options.execFile,
    deckPathFor: options.deckPathFor,
  });
  return { qa, reloads };
}

function assertFailure(result, status, code) {
  assert.equal(result.ok, false);
  assert.equal(result.status, status);
  assert.equal(result.code, code);
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0);
}

function askQuestion(qa, topic, payload) {
  const result = qa.ask(topic, payload);
  assert.equal(result.ok, true);
  assert.equal(result.status, 202);
  assert.match(result.task_id, /^q_/);
  return result.task_id;
}

function findTask(qa, topic, taskId) {
  return qa.getState(topic).tasks.find((task) => task.id === taskId);
}

async function waitTaskTerminal(qa, topic, taskId) {
  await waitFor(() => {
    const task = findTask(qa, topic, taskId);
    return task && task.status !== 'running';
  }, 'task must reach terminal state');
  const state = qa.getState(topic);
  return {
    state,
    task: state.tasks.find((task) => task.id === taskId),
  };
}

async function setupUndo(qa, ws, topic) {
  const taskId = askQuestion(qa, topic, { text: 'Поправь колоду', scope: 'deck' });
  const { task, state } = await waitTaskTerminal(qa, topic, taskId);
  assert.equal(task.status, 'done');
  const system = state.messages.find((message) => message.role === 'system' && message.undo_id);
  assert.ok(system, 'accepted edit must add system message with undo_id');
  return { undo_id: system.undo_id, task_id: taskId, message: system };
}

async function startDelayedQuestion(qa, ws, topic) {
  const taskId = askQuestion(qa, topic, { text: 'Долгий вопрос', scope: 'deck' });
  await waitFor(() => {
    const active = readActive(ws);
    return Object.prototype.hasOwnProperty.call(active, topic);
  }, 'fake run must become active');
  return taskId;
}

test('ask works without bindings and rejects busy; success returns 202 and one final answer', async (t) => {
  const ws = makeWorkspace();
  const { qa } = makeQa(ws, { env: { FAKE_ANSWER: 'ok' } });
  t.after(() => qa.shutdown());

  assert.equal(fs.existsSync(path.join(ws.slidesDir, '.server', 'sessions.json')), false);
  assertFailure(qa.ask('missing', { text: 'Почему?', scope: 'slide', slide: 1 }), 404, 'NOT_FOUND');
  const emptyState = qa.getState('a');
  assert.deepEqual(emptyState.session, { suffix: 'a'.slice(-4), busy: false });
  assert.equal(emptyState.running, null);
  assert.deepEqual(emptyState.messages, []);
  assert.deepEqual(emptyState.tasks, []);

  const taskId = askQuestion(qa, 'a', { text: '  Расскажи\n подробнее  ', scope: 'slide', slide: 2 });
  assert.equal(qa.isGuardActive('a'), true);
  const runningState = qa.getState('a');
  assert.deepEqual(runningState.running, { task_id: taskId, deck: 'a', stopping: false });
  const runningTask = runningState.tasks.find((task) => task.id === taskId);
  assert.equal(runningTask.status, 'running');
  assert.equal(runningTask.title, 'Расскажи подробнее');
  assert.equal(runningTask.scope, 'slide');
  assert.equal(runningTask.slide, 2);
  assert.equal(runningTask.error_code, null);
  assert.equal(runningState.messages[0].role, 'user');
  assert.equal(runningState.messages[0].text, '  Расскажи\n подробнее  ');

  assertFailure(qa.ask('a', { text: 'Ещё?', scope: 'deck' }), 409, 'BUSY');

  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear');
  assert.equal(task.status, 'done');
  assert.equal(task.error_code, null);
  assert.ok(task.finished_at);
  const assistant = state.messages.filter((message) => message.role === 'assistant');
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0].text, 'ok');
  assert.equal(assistant[0].task_id, taskId);
  assert.equal(state.messages.filter((message) => message.role === 'system').length, 0);
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')).trim(), 'a');
  assert.equal(qa.isGuardActive('a'), false);
  assertFailure(qa.cancel('a', taskId), 409, 'NOT_RUNNING');
});

test('preflight maps missing session and active session without spawning run', async (t) => {
  const missingWs = makeWorkspace();
  const missingQa = makeQa(missingWs, { env: { FAKE_MISSING_SESSION: '1' } });
  t.after(() => missingQa.qa.shutdown());
  const missingTaskId = askQuestion(missingQa.qa, 'a', { text: 'Вопрос', scope: 'deck' });
  const missingResult = await waitTaskTerminal(missingQa.qa, 'a', missingTaskId);
  assert.equal(missingResult.task.status, 'error');
  assert.equal(missingResult.task.error_code, 'SESSION_NOT_FOUND');
  assert.ok(missingResult.task.finished_at);
  assert.equal(missingQa.qa.getState('a').running, null);
  assert.equal(fakeLog(path.join(missingWs.stateDir, 'run.log')), '');
  assert.equal(readDeck(missingWs, 'a'), DECK_ORIGINAL);
  assert.ok(!JSON.stringify(missingQa.qa.getState('a')).includes('FAKE_RAW_STDERR'));

  const busyWs = makeWorkspace();
  writeActive(busyWs, { a: { type: 'running' } });
  const busyQa = makeQa(busyWs);
  t.after(() => busyQa.qa.shutdown());
  const busyTaskId = askQuestion(busyQa.qa, 'a', { text: 'Вопрос', scope: 'deck' });
  const busyResult = await waitTaskTerminal(busyQa.qa, 'a', busyTaskId);
  assert.equal(busyResult.task.status, 'error');
  assert.equal(busyResult.task.error_code, 'SESSION_BUSY');
  assert.equal(busyQa.qa.getState('a').running, null);
  assert.equal(fakeLog(path.join(busyWs.stateDir, 'run.log')), '');
  const busySystem = busyResult.state.messages.find((message) => message.role === 'system');
  assert.ok(busySystem);
  assert.ok(busySystem.text.includes('занята'));
  assert.ok(!JSON.stringify(busyResult.state).includes('FAKE_RAW_STDERR'));

  const errorWs = makeWorkspace();
  const errorQa = makeQa(errorWs, { env: { FAKE_ACTIVE_ERROR: '1' } });
  t.after(() => errorQa.qa.shutdown());
  const errorTaskId = askQuestion(errorQa.qa, 'a', { text: 'Вопрос', scope: 'deck' });
  const errorResult = await waitTaskTerminal(errorQa.qa, 'a', errorTaskId);
  assert.equal(errorResult.task.status, 'error');
  assert.equal(errorResult.task.error_code, 'CLI_ERROR');
  assert.equal(fakeLog(path.join(errorWs.stateDir, 'run.log')), '');
  assert.ok(!JSON.stringify(errorResult.state).includes('FAKE_RAW_STDERR'));
});

test('createQaService requires slidesDir unless deckPathFor is provided', () => {
  assert.throws(() => createQaService({}), /slidesDir/);
  const qa = createQaService({ deckPathFor: (id) => `/tmp/x/${id}.html` });
  assert.deepEqual(qa.getState('ses_1234').session, { suffix: '1234', busy: false });
});

test('ask and undo resolve deckPathFor, deckPath and cwd options without bindings', async (t) => {
  const ws = makeWorkspace();
  const otherRoot = path.join(ws.root, 'other');
  fs.mkdirSync(otherRoot, { recursive: true });
  const customDeck = path.join(otherRoot, 'custom.html');
  fs.writeFileSync(customDeck, DECK_ORIGINAL);
  const { qa } = makeQa(ws, {
    env: { FAKE_EDIT: 'valid' },
    deckPathFor: (id) => (id === 'custom' ? customDeck : null),
  });
  t.after(() => qa.shutdown());

  assertFailure(qa.ask('a', { text: 'Нет колоды', scope: 'deck' }), 404, 'NOT_FOUND');
  const customTaskId = askQuestion(qa, 'custom', { text: 'Поправь', scope: 'deck' });
  const customResult = await waitTaskTerminal(qa, 'custom', customTaskId);
  await waitFor(() => qa.getState('custom').running === null, 'running must clear after custom edit');
  assert.equal(customResult.task.status, 'done');
  assert.match(fs.readFileSync(customDeck, 'utf8'), /Изменено/);

  const ws2 = makeWorkspace({ decks: {} });
  const externalRoot = path.join(ws2.root, 'external');
  fs.mkdirSync(externalRoot, { recursive: true });
  const externalDeck = path.join(externalRoot, 'ses_x.html');
  fs.writeFileSync(externalDeck, DECK_ORIGINAL);
  const { qa: qa2 } = makeQa(ws2, { env: { FAKE_EDIT: 'valid' } });
  t.after(() => qa2.shutdown());

  const asked = qa2.ask(
    'ses_x',
    { text: 'Правка', scope: 'deck' },
    { deckPath: externalDeck, cwd: externalRoot }
  );
  assert.equal(asked.ok, true);
  assert.equal(asked.status, 202);
  const result = await waitTaskTerminal(qa2, 'ses_x', asked.task_id);
  await waitFor(() => qa2.getState('ses_x').running === null, 'running must clear after external edit');
  assert.equal(result.task.status, 'done');
  assert.match(fs.readFileSync(externalDeck, 'utf8'), /Изменено/);
  const system = result.state.messages.find((message) => message.role === 'system' && message.undo_id);
  assert.ok(system);
  assert.deepEqual(qa2.undo('ses_x', system.undo_id, { deckPath: externalDeck }), {
    ok: true,
    status: 200,
  });
  assert.equal(fs.readFileSync(externalDeck, 'utf8'), DECK_ORIGINAL);
  assert.equal(fakeLog(path.join(ws2.stateDir, 'run.log')).trim(), 'ses_x');
});

test('accepted edit keeps file, sets undo_id, and undo restores; stale undo -> 409', async (t) => {
  const ws = makeWorkspace();
  const { qa, reloads } = makeQa(ws, { env: { FAKE_EDIT: 'valid' } });
  t.after(() => qa.shutdown());

  const taskId = askQuestion(qa, 'a', { text: 'Поправь', scope: 'slide', slide: 1 });
  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear');
  assert.equal(task.status, 'done');
  assert.match(readDeck(ws, 'a'), /Изменено/);
  assert.equal(validateDeckHtml(readDeck(ws, 'a')).ok, true);
  const system = state.messages.find((message) => message.role === 'system' && message.undo_id);
  assert.ok(system);
  assert.equal(system.text, 'Слайд 1 изменён');
  assert.equal(system.scope, 'slide');
  assert.equal(system.slide, 1);
  assert.equal(system.task_id, taskId);
  assert.deepEqual(reloads, ['a']);

  assert.deepEqual(qa.undo('a', system.undo_id), { ok: true, status: 200 });
  assert.equal(readDeck(ws, 'a'), DECK_ORIGINAL);
  assert.deepEqual(reloads, ['a', 'a']);
  const undoMessage = qa.getState('a').messages.find((message) => message.role === 'system' && message.text === 'Правка отменена');
  assert.ok(undoMessage);

  assertFailure(qa.undo('a', system.undo_id), 409, 'STALE_UNDO');
  assert.equal(readDeck(ws, 'a'), DECK_ORIGINAL);
  assert.deepEqual(reloads, ['a', 'a']);

  // Fingerprint mismatch: external edit between accepted edit and undo.
  const secondTaskId = askQuestion(qa, 'a', { text: 'Ещё правка', scope: 'deck' });
  const secondResult = await waitTaskTerminal(qa, 'a', secondTaskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after second edit');
  const secondSystem = secondResult.state.messages.find((message) => message.role === 'system' && message.undo_id);
  assert.ok(secondSystem);
  const external = '<section><h2>Внешнее изменение</h2></section>\n';
  writeDeck(ws, 'a', external);
  assertFailure(qa.undo('a', secondSystem.undo_id), 409, 'STALE_UNDO');
  assert.equal(readDeck(ws, 'a'), external);
});

test('unsafe edit is rolled back; error/cancel/timeout restore snapshot and never reload', async (t) => {
  // Unsafe edit.
  const invalidWs = makeWorkspace();
  const invalidQa = makeQa(invalidWs, { env: { FAKE_EDIT: 'invalid' } });
  t.after(() => invalidQa.qa.shutdown());
  const invalidTaskId = askQuestion(invalidQa.qa, 'a', { text: 'Сломай', scope: 'slide', slide: 1 });
  const invalidResult = await waitTaskTerminal(invalidQa.qa, 'a', invalidTaskId);
  await waitFor(() => invalidQa.qa.getState('a').running === null, 'running must clear after invalid edit');
  assert.equal(invalidResult.task.status, 'done');
  assert.equal(readDeck(invalidWs, 'a'), DECK_ORIGINAL);
  const rejection = invalidResult.state.messages.find((message) => message.text === 'Правка отклонена проверкой разметки');
  assert.ok(rejection);
  assert.equal(rejection.role, 'system');
  assert.deepEqual(invalidQa.reloads, []);
  assert.equal(invalidResult.state.messages.filter((message) => message.role === 'assistant').length, 1);

  // Process error (non-zero exit) with changed file.
  const errorWs = makeWorkspace();
  const errorQa = makeQa(errorWs, { env: { FAKE_EDIT: 'valid', FAKE_EXIT_CODE: '1' } });
  t.after(() => errorQa.qa.shutdown());
  const errorTaskId = askQuestion(errorQa.qa, 'a', { text: 'Ошибка', scope: 'deck' });
  const errorResult = await waitTaskTerminal(errorQa.qa, 'a', errorTaskId);
  await waitFor(() => errorQa.qa.getState('a').running === null, 'running must clear after error');
  assert.equal(errorResult.task.status, 'error');
  assert.equal(errorResult.task.error_code, 'CLI_ERROR');
  assert.equal(readDeck(errorWs, 'a'), DECK_ORIGINAL);
  assert.deepEqual(errorQa.reloads, []);
  assert.ok(!JSON.stringify(errorResult.state).includes('FAKE_RAW_STDERR'));

  // Cancel restores snapshot.
  const cancelWs = makeWorkspace();
  const cancelQa = makeQa(cancelWs, {
    env: { FAKE_EDIT: 'valid', FAKE_DELAY_MS: '1000' },
    pollIntervalMs: 20,
    holdTimeoutMs: 2000,
  });
  t.after(() => cancelQa.qa.shutdown());
  const cancelTaskId = await startDelayedQuestion(cancelQa.qa, cancelWs, 'a');
  await waitFor(() => readDeck(cancelWs, 'a') !== DECK_ORIGINAL, 'fake edit must happen before cancel');
  assert.deepEqual(cancelQa.qa.cancel('a', cancelTaskId), { ok: true, status: 200 });
  const cancelResult = await waitTaskTerminal(cancelQa.qa, 'a', cancelTaskId);
  await waitFor(() => cancelQa.qa.getState('a').running === null, 'running must clear after cancel');
  assert.equal(cancelResult.task.status, 'cancelled');
  assert.equal(readDeck(cancelWs, 'a'), DECK_ORIGINAL);
  assert.ok(fakeLog(path.join(cancelWs.stateDir, 'interrupt.log')).includes('a'));
  assert.ok(!Object.prototype.hasOwnProperty.call(readActive(cancelWs), 'a'));
  assert.deepEqual(cancelQa.reloads, []);
  assert.equal(cancelResult.state.messages.filter((message) => message.role === 'assistant').length, 0);

  // Timeout restores snapshot and maps to error TIMEOUT.
  const timeoutWs = makeWorkspace();
  const timeoutQa = makeQa(timeoutWs, {
    env: { FAKE_EDIT: 'valid', FAKE_DELAY_MS: '2000' },
    timeoutMs: 120,
    pollIntervalMs: 20,
    holdTimeoutMs: 2000,
  });
  t.after(() => timeoutQa.qa.shutdown());
  const timeoutTaskId = askQuestion(timeoutQa.qa, 'a', { text: 'Долго', scope: 'deck' });
  const timeoutResult = await waitTaskTerminal(timeoutQa.qa, 'a', timeoutTaskId);
  await waitFor(() => timeoutQa.qa.getState('a').running === null, 'running must clear after timeout');
  assert.equal(timeoutResult.task.status, 'error');
  assert.equal(timeoutResult.task.error_code, 'TIMEOUT');
  assert.equal(readDeck(timeoutWs, 'a'), DECK_ORIGINAL);
  assert.ok(fakeLog(path.join(timeoutWs.stateDir, 'interrupt.log')).includes('a'));
  assert.ok(!Object.prototype.hasOwnProperty.call(readActive(timeoutWs), 'a'));
  assert.deepEqual(timeoutQa.reloads, []);
  assert.equal(timeoutResult.state.messages.filter((message) => message.role === 'assistant').length, 0);
});

test('cancel is idempotent while stopping and holds new questions until idle', async (t) => {
  const ws = makeWorkspace();
  const { qa, reloads } = makeQa(ws, {
    env: { FAKE_DELAY_MS: '1000' },
    pollIntervalMs: 25,
    holdTimeoutMs: 2000,
  });
  t.after(() => qa.shutdown());

  const taskId = await startDelayedQuestion(qa, ws, 'a');
  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });
  const stoppingState = qa.getState('a');
  assert.deepEqual(stoppingState.running, { task_id: taskId, deck: 'a', stopping: true });
  assert.equal(findTask(qa, 'a', taskId).status, 'running');

  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });
  assertFailure(qa.ask('a', { text: 'Новый вопрос', scope: 'deck' }), 409, 'BUSY');
  assertFailure(qa.ask('b', { text: 'Другая колода', scope: 'deck' }), 404, 'NOT_FOUND');

  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after stop');
  assert.equal(task.status, 'cancelled');
  assert.equal(qa.getState('a').running, null);
  const interruptCalls = fakeLog(path.join(ws.stateDir, 'interrupt.log')).trim().split('\n').filter(Boolean);
  assert.equal(interruptCalls.length, 1);
  assert.ok(!Object.prototype.hasOwnProperty.call(readActive(ws), 'a'));
  assert.deepEqual(reloads, []);
  assert.equal(state.messages.filter((message) => message.role === 'assistant').length, 0);
});

test('hold timeout fallback does not rollback, reloads, and exposes snapshot undo', async (t) => {
  const ws = makeWorkspace();
  const { qa, reloads } = makeQa(ws, {
    env: {
      FAKE_EDIT: 'valid',
      FAKE_DELAY_MS: '1000',
      FAKE_INTERRUPT_FAIL: '1',
      FAKE_KEEP_ACTIVE: '1',
    },
    holdTimeoutMs: 120,
    pollIntervalMs: 20,
  });
  t.after(() => qa.shutdown());

  const taskId = await startDelayedQuestion(qa, ws, 'a');
  await waitFor(() => readDeck(ws, 'a') !== DECK_ORIGINAL, 'fake edit must happen before cancel');
  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });
  assert.equal(qa.getState('a').running.stopping, true);

  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after fallback');
  assert.equal(task.status, 'cancelled');
  assert.notEqual(readDeck(ws, 'a'), DECK_ORIGINAL);
  assert.deepEqual(reloads, ['a']);
  const warning = state.messages.find((message) => message.role === 'system' && message.text === 'Не удалось подтвердить остановку агента — проверьте файл вручную');
  assert.ok(warning);
  assert.match(warning.undo_id, /^u_/);
  assert.ok(Object.prototype.hasOwnProperty.call(readActive(ws), 'a'));

  assert.deepEqual(qa.undo('a', warning.undo_id), { ok: true, status: 200 });
  assert.equal(readDeck(ws, 'a'), DECK_ORIGINAL);
  assert.deepEqual(reloads, ['a', 'a']);
});

test('three consecutive active poll errors trigger fallback', async (t) => {
  const ws = makeWorkspace();
  const { qa, reloads } = makeQa(ws, {
    env: { FAKE_EDIT: 'valid', FAKE_DELAY_MS: '1000' },
    holdTimeoutMs: 5000,
    pollIntervalMs: 20,
  });
  t.after(() => qa.shutdown());

  const taskId = await startDelayedQuestion(qa, ws, 'a');
  await waitFor(() => readDeck(ws, 'a') !== DECK_ORIGINAL, 'fake edit must happen before cancel');
  fs.writeFileSync(path.join(ws.stateDir, 'active.error'), '1');
  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });
  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after poll-error fallback');
  assert.equal(task.status, 'cancelled');
  assert.notEqual(readDeck(ws, 'a'), DECK_ORIGINAL);
  assert.deepEqual(reloads, ['a']);
  const warning = state.messages.find((message) => message.role === 'system' && message.text === 'Не удалось подтвердить остановку агента — проверьте файл вручную');
  assert.ok(warning);
  assert.match(warning.undo_id, /^u_/);
  assert.ok(!JSON.stringify(state).includes('FAKE_RAW_STDERR'));
});

test('undo on another deck is allowed while question runs; same deck is BUSY', async (t) => {
  const ws = makeWorkspace({ decks: { a: DECK_ORIGINAL, b: DECK_ORIGINAL } });
  const { qa } = makeQa(ws, { env: { FAKE_EDIT: 'valid' }, timeoutMs: 5000, pollIntervalMs: 20 });
  t.after(() => qa.shutdown());

  const undoA = await setupUndo(qa, ws, 'a');
  const undoB = await setupUndo(qa, ws, 'b');
  assert.match(readDeck(ws, 'a'), /Изменено/);
  assert.match(readDeck(ws, 'b'), /Изменено/);

  fs.writeFileSync(path.join(ws.stateDir, 'delay'), '600');
  await startDelayedQuestion(qa, ws, 'a');
  assertFailure(qa.undo('a', undoA.undo_id), 409, 'BUSY');
  assert.deepEqual(qa.undo('b', undoB.undo_id), { ok: true, status: 200 });
  assert.equal(readDeck(ws, 'b'), DECK_ORIGINAL);
  assert.equal(qa.getState('a').running.deck, 'a');
});

test('shutdown kills/interrupts active question and never exposes raw stdout/stderr', async (t) => {
  const ws = makeWorkspace();
  const { qa } = makeQa(ws, {
    env: { FAKE_DELAY_MS: '1000' },
    pollIntervalMs: 20,
  });
  t.after(() => qa.shutdown());

  await startDelayedQuestion(qa, ws, 'a');
  qa.shutdown();
  const state = qa.getState('a');
  assert.equal(state.running, null);
  assert.ok(fakeLog(path.join(ws.stateDir, 'interrupt.log')).length > 0);
  const serialized = JSON.stringify(state);
  assert.ok(!serialized.includes('FAKE_RAW_STDERR'));
  assert.ok(!Object.prototype.hasOwnProperty.call(readActive(ws), 'a'));
});

test('preflight SESSION_BUSY preserves external deck edit made during delayed preflight', async (t) => {
  const ws = makeWorkspace();
  writeActive(ws, { a: { type: 'running' } });
  fs.writeFileSync(path.join(ws.stateDir, 'active.delay'), '250');
  const { qa } = makeQa(ws, { pollIntervalMs: 20, holdTimeoutMs: 2000 });
  t.after(() => qa.shutdown());

  const taskId = askQuestion(qa, 'a', { text: 'Вопрос', scope: 'deck' });
  await waitFor(
    () => fs.existsSync(path.join(ws.stateDir, 'active.pending')),
    'delayed active preflight must start'
  );
  const external = '<section><h2>Внешнее изменение</h2></section>\n';
  writeDeck(ws, 'a', external);

  const { task } = await waitTaskTerminal(qa, 'a', taskId);
  assert.equal(task.status, 'error');
  assert.equal(task.error_code, 'SESSION_BUSY');
  assert.equal(readDeck(ws, 'a'), external);
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')), '');
  assert.equal(fakeLog(path.join(ws.stateDir, 'interrupt.log')), '');
});

test('cancel during preflight leaves deck untouched with zero run/interrupt calls', async (t) => {
  const ws = makeWorkspace();
  fs.writeFileSync(path.join(ws.stateDir, 'active.delay'), '250');
  const { qa } = makeQa(ws, { pollIntervalMs: 20, holdTimeoutMs: 2000 });
  t.after(() => qa.shutdown());

  const taskId = askQuestion(qa, 'a', { text: 'Вопрос', scope: 'deck' });
  await waitFor(
    () => fs.existsSync(path.join(ws.stateDir, 'active.pending')),
    'delayed active preflight must start'
  );
  const external = '<section><h2>Внешнее изменение</h2></section>\n';
  writeDeck(ws, 'a', external);
  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });

  const { task } = await waitTaskTerminal(qa, 'a', taskId);
  assert.equal(task.status, 'cancelled');
  assert.equal(task.error_code, 'CANCELLED');
  assert.equal(readDeck(ws, 'a'), external);
  await sleep(350);
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')), '');
  assert.equal(fakeLog(path.join(ws.stateDir, 'interrupt.log')), '');
  assert.equal(qa.getState('a').running, null);
});

test('re-ask after cancel waits for delayed interrupt settlement and does not interrupt new question', async (t) => {
  const ws = makeWorkspace();
  const { qa } = makeQa(ws, {
    env: { FAKE_DELAY_MS: '5000' },
    pollIntervalMs: 20,
    holdTimeoutMs: 2000,
  });
  t.after(() => qa.shutdown());

  const taskA = await startDelayedQuestion(qa, ws, 'a');
  fs.writeFileSync(path.join(ws.stateDir, 'interrupt.delay'), '500');
  assert.deepEqual(qa.cancel('a', taskA), { ok: true, status: 200 });
  await waitFor(
    () => fs.existsSync(path.join(ws.stateDir, 'interrupt.pending')),
    'delayed interrupt must start'
  );

  // The child exits on SIGTERM and active is cleared, but interrupt is still pending.
  await sleep(150);
  assert.equal(fakeLog(path.join(ws.stateDir, 'interrupt.log')), '');
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')).trim().split('\n').filter(Boolean).length, 1);
  assert.equal(findTask(qa, 'a', taskA).status, 'running');
  assert.equal(qa.getState('a').running.stopping, true);
  assertFailure(qa.ask('a', { text: 'Вопрос B', scope: 'deck' }), 409, 'BUSY');

  const { task } = await waitTaskTerminal(qa, 'a', taskA);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after A stops');
  assert.equal(task.status, 'cancelled');
  assert.ok(fakeLog(path.join(ws.stateDir, 'interrupt.log')).includes('a'));

  fs.writeFileSync(path.join(ws.stateDir, 'delay'), '100');
  const taskB = askQuestion(qa, 'a', { text: 'Вопрос B', scope: 'deck' });
  const resultB = await waitTaskTerminal(qa, 'a', taskB);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after B stops');
  assert.equal(resultB.task.status, 'done');
  const interrupts = fakeLog(path.join(ws.stateDir, 'interrupt.log')).trim().split('\n').filter(Boolean);
  assert.deepEqual(interrupts, ['a']);
  const runs = fakeLog(path.join(ws.stateDir, 'run.log')).trim().split('\n').filter(Boolean);
  assert.equal(runs.length, 2);
});

function makeFakeChild() {
  const { EventEmitter } = require('node:events');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr.setEncoding = () => {};
  child.kill = () => {};
  return child;
}

test('pre-spawn spawn error finishes CLI_ERROR without restoring deck or interrupting', async (t) => {
  const ws = makeWorkspace();
  let spawnCalls = 0;
  const { qa } = makeQa(ws, {
    spawn: () => {
      spawnCalls += 1;
      const child = makeFakeChild();
      process.nextTick(() => {
        const err = new Error('spawn ENOENT');
        err.code = 'ENOENT';
        child.emit('error', err);
      });
      return child;
    },
  });
  t.after(() => qa.shutdown());

  const taskId = askQuestion(qa, 'a', { text: 'Вопрос', scope: 'deck' });
  const external = '<section><h2>Внешнее изменение</h2></section>\n';
  writeDeck(ws, 'a', external);

  const { task, state } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after spawn error');
  assert.equal(spawnCalls, 1);
  assert.equal(task.status, 'error');
  assert.equal(task.error_code, 'CLI_ERROR');
  assert.equal(readDeck(ws, 'a'), external);
  assert.equal(fakeLog(path.join(ws.stateDir, 'interrupt.log')), '');
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')), '');
  assert.equal(qa.isGuardActive('a'), false);
  assert.ok(!JSON.stringify(state).includes('FAKE_RAW_STDERR'));
});

test('cancel racing before spawn event resolves cancelled without interrupt on pre-spawn error', async (t) => {
  const ws = makeWorkspace();
  let fakeChild = null;
  let readyResolve = null;
  const childReady = new Promise((resolve) => {
    readyResolve = resolve;
  });
  const { qa } = makeQa(ws, {
    spawn: () => {
      fakeChild = makeFakeChild();
      readyResolve();
      return fakeChild;
    },
    pollIntervalMs: 20,
    holdTimeoutMs: 2000,
  });
  t.after(() => qa.shutdown());

  const taskId = askQuestion(qa, 'a', { text: 'Вопрос', scope: 'deck' });
  const external = '<section><h2>Внешнее изменение</h2></section>\n';
  writeDeck(ws, 'a', external);
  await childReady;
  assert.deepEqual(qa.cancel('a', taskId), { ok: true, status: 200 });
  assert.equal(qa.getState('a').running.stopping, true);

  const err = new Error('spawn EACCES');
  err.code = 'EACCES';
  fakeChild.emit('error', err);

  const { task } = await waitTaskTerminal(qa, 'a', taskId);
  await waitFor(() => qa.getState('a').running === null, 'running must clear after cancel/error');
  assert.equal(task.status, 'cancelled');
  assert.equal(task.error_code, 'CANCELLED');
  assert.equal(readDeck(ws, 'a'), external);
  assert.equal(fakeLog(path.join(ws.stateDir, 'interrupt.log')), '');
  assert.equal(fakeLog(path.join(ws.stateDir, 'run.log')), '');
});

test('empty response restores snapshot; oversized output maps to CLI_ERROR', async (t) => {
  const emptyWs = makeWorkspace();
  const emptyQa = makeQa(emptyWs, {
    env: { FAKE_EDIT: 'valid', FAKE_EMPTY_RESPONSE: '1' },
  });
  t.after(() => emptyQa.qa.shutdown());
  const emptyTaskId = askQuestion(emptyQa.qa, 'a', { text: 'Пусто', scope: 'deck' });
  const emptyResult = await waitTaskTerminal(emptyQa.qa, 'a', emptyTaskId);
  await waitFor(() => emptyQa.qa.getState('a').running === null, 'running must clear after empty response');
  assert.equal(emptyResult.task.status, 'error');
  assert.equal(emptyResult.task.error_code, 'EMPTY_RESPONSE');
  assert.equal(readDeck(emptyWs, 'a'), DECK_ORIGINAL);
  assert.deepEqual(emptyQa.reloads, []);

  const bufferWs = makeWorkspace();
  const bufferQa = makeQa(bufferWs, {
    env: { FAKE_EDIT: 'valid', FAKE_BUFFER_EXCEED: '1' },
    timeoutMs: 5000,
  });
  t.after(() => bufferQa.qa.shutdown());
  const bufferTaskId = askQuestion(bufferQa.qa, 'a', { text: 'Много', scope: 'deck' });
  const bufferResult = await waitTaskTerminal(bufferQa.qa, 'a', bufferTaskId);
  await waitFor(() => bufferQa.qa.getState('a').running === null, 'running must clear after buffer limit');
  assert.equal(bufferResult.task.status, 'error');
  assert.equal(bufferResult.task.error_code, 'CLI_ERROR');
  assert.equal(readDeck(bufferWs, 'a'), DECK_ORIGINAL);
  assert.deepEqual(bufferQa.reloads, []);
});

test('getStateForUi returns cached busy without awaiting CLI', async (t) => {
  const ws = makeWorkspace();
  writeActive(ws, { a: { type: 'running' } });
  fs.writeFileSync(path.join(ws.stateDir, 'active.delay'), '300');
  const { qa } = makeQa(ws, { busyTtlMs: 60000, busyTimeoutMs: 2000 });
  t.after(() => qa.shutdown());
  const started = Date.now();
  const first = qa.getStateForUi('a'); // cached false initially, refresh in background
  assert.ok(Date.now() - started < 100, 'getStateForUi must not await CLI');
  assert.equal(first.session.busy, false);
  await waitFor(() => qa.getStateForUi('a').session.busy === true, 'busy updates after background probe', 10000);
  assert.equal(fakeLog(path.join(ws.stateDir, 'active.log')).trim().split('\n').filter(Boolean).length, 1);
});

test('getStateForUi single-flight deduplicates parallel refreshes', async (t) => {
  const ws = makeWorkspace();
  writeActive(ws, { a: { type: 'running' } });
  fs.writeFileSync(path.join(ws.stateDir, 'active.delay'), '150');
  const { qa } = makeQa(ws, { busyTtlMs: 60000, busyTimeoutMs: 2000 });
  t.after(() => qa.shutdown());
  const first = qa.getStateForUi('a');
  const second = qa.getStateForUi('a');
  const third = qa.getStateForUi('a');
  assert.equal(first.session.busy, false);
  assert.equal(second.session.busy, false);
  assert.equal(third.session.busy, false);
  await waitFor(() => qa.getStateForUi('a').session.busy === true, 'busy updates after background probe', 10000);
  assert.equal(fakeLog(path.join(ws.stateDir, 'active.log')).trim().split('\n').filter(Boolean).length, 1);
});

test('busy probe failure keeps last value and skip-if-running avoids CLI', async (t) => {
  // Own active question: busy true without active probe growth.
  const runWs = makeWorkspace();
  const runQa = makeQa(runWs, {
    env: { FAKE_DELAY_MS: '1000' },
    pollIntervalMs: 20,
    holdTimeoutMs: 2000,
    busyTtlMs: 60000,
    busyTimeoutMs: 500,
  });
  t.after(() => runQa.qa.shutdown());
  const runTaskId = await startDelayedQuestion(runQa.qa, runWs, 'a');
  const activeLogFile = path.join(runWs.stateDir, 'active.log');
  const callsBefore = fakeLog(activeLogFile).trim().split('\n').filter(Boolean).length;
  const ownStarted = Date.now();
  const ownState = runQa.qa.getStateForUi('a');
  assert.ok(Date.now() - ownStarted < 100, 'running getStateForUi must not await CLI');
  assert.equal(ownState.session.busy, true);
  assert.equal(ownState.running.deck, 'a');
  await sleep(100);
  assert.equal(fakeLog(activeLogFile).trim().split('\n').filter(Boolean).length, callsBefore);
  assert.deepEqual(runQa.qa.cancel('a', runTaskId), { ok: true, status: 200 });
  await waitTaskTerminal(runQa.qa, 'a', runTaskId);
  await waitFor(() => runQa.qa.getState('a').running === null, 'running must clear after own question');

  // Failure with empty cache: busy false and retries throttled until TTL elapses.
  const emptyWs = makeWorkspace();
  const emptyQa = makeQa(emptyWs, {
    env: { FAKE_ACTIVE_ERROR: '1' },
    busyTtlMs: 2000,
    busyTimeoutMs: 500,
  });
  t.after(() => emptyQa.qa.shutdown());
  const emptyLog = path.join(emptyWs.stateDir, 'active.log');
  const emptyLines = () => fakeLog(emptyLog).trim().split('\n').filter(Boolean).length;
  const emptyStarted = Date.now();
  const emptyFirst = emptyQa.qa.getStateForUi('a');
  assert.ok(Date.now() - emptyStarted < 100, 'failing probe must not block getStateForUi');
  assert.equal(emptyFirst.session.busy, false);
  await waitFor(() => emptyLines() === 1, 'failed probe must run once');
  await sleep(100);
  const emptyPollEnd = Date.now() + 300;
  while (Date.now() < emptyPollEnd) {
    const polled = emptyQa.qa.getStateForUi('a');
    assert.equal(polled.session.busy, false);
    await sleep(25);
  }
  await sleep(200);
  assert.equal(emptyLines(), 1, 'failed empty-cache probe must be throttled by TTL');

  // Failure with warm cache: keeps last busy value and throttles retry.
  const keepWs = makeWorkspace();
  writeActive(keepWs, { a: { type: 'running' } });
  const keepQa = makeQa(keepWs, { busyTtlMs: 500, busyTimeoutMs: 2000 });
  t.after(() => keepQa.qa.shutdown());
  assert.equal(keepQa.qa.getStateForUi('a').session.busy, false);
  await waitFor(() => keepQa.qa.getStateForUi('a').session.busy === true, 'busy cache must fill', 10000);
  const keepLog = path.join(keepWs.stateDir, 'active.log');
  const keepLines = () => fakeLog(keepLog).trim().split('\n').filter(Boolean).length;
  assert.equal(keepLines(), 1);
  fs.writeFileSync(path.join(keepWs.stateDir, 'active.error'), '1');
  await sleep(650);
  const staleState = keepQa.qa.getStateForUi('a');
  assert.equal(staleState.session.busy, true);
  await waitFor(() => keepLines() === 2, 'stale cache must probe again');
  await sleep(150);
  const keptState = keepQa.qa.getStateForUi('a');
  assert.equal(keptState.session.busy, true);
  await sleep(150);
  assert.equal(keepLines(), 2, 'failed warm-cache probe must be throttled by TTL');
});
