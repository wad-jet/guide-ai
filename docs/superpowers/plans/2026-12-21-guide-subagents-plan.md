# Guide Subagents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить трём субагентам Guide (оформление `slide-designer`, графики/схемы `slide-charts`, иллюстрации `slide-images`) безопасный inline SVG в колодах, команду `/guide-models` с детерминированным скриптом и CLI-проверку колоды в терминале.

**Architecture:** Три markdown-агента OpenCode V2 (`mode: subagent`, `permissions`-список) вызываются Guide'ом по правилам из `guide.md`/`SKILL.md`; дизайнер правит файл колоды сам, charts/images возвращают фрагмент `<svg>…</svg>`. Валидатор `qa.cjs` расширяется безопасным подмножеством SVG; `validate-deck.cjs` даёт к нему CLI; `template.html` получает CSS для SVG. `/guide-models` — команда-инструкция + Node-скрипт `guide-models.cjs` (`list`/`current`/`set`/`unset`) с атомарной записью в локальный `.opencode/opencode.json`; конфиг выводится из git, в репо — `.opencode/opencode.example.json`.

**Tech Stack:** Node.js ≥ 18 (встроенные модули, `node:test`, без npm-зависимостей), vanilla HTML/CSS, OpenCode V2 agent markdown/commands, Bash 3.2 не меняется.

**Spec:** `docs/superpowers/specs/2026-12-21-guide-subagents-design.md`

## Global Constraints

- Ноль npm-зависимостей; Node.js ≥ 18; тест-раннер `node --test`; линтер — `node --check` для `.cjs` и `bash -n` для `.sh`.
- Колода `.slides/<topic>.html` — только `<section>`; предел `MAX_DECK_BYTES` = 256 КБ сохраняется.
- Только inline SVG: без `<img>`, растровых файлов, внешних ссылок, `<foreignObject>`, `<script>`, `<style>`, событий `on*`, `href`/`xmlns`/`class`/`style` внутри SVG.
- Агенты OpenCode V2: frontmatter `description`, `mode: subagent`, `hidden: true`, `permissions:` (список `{action, resource, effect}`); V1-поля `permission`, `bash`, `task`, `tools` запрещены; `model:` во frontmatter агентов не пишется.
- Общий deny-набор всех трёх агентов: `shell`, `subagent`, `question`, `webfetch`, `websearch`, `browser`, `generate_image`, `execute`, `*_*`, `external_directory` → `effect: deny`; у charts/images `edit` deny `*`; у designer `edit` deny `*`, затем `edit` allow `.slides/**` (последнее правило выигрывает).
- Модели субагентов в git не коммитятся: `.opencode/opencode.json` в `.gitignore` + `git rm --cached`; в репо `.opencode/opencode.example.json`; локальный файл пользователя на диске не перезаписывать.
- Не трогать `.opencode/opencode.free.json` (локальный файл пользователя), `server.cjs`, `bind.sh`, `start.sh`, `stop.sh`, `qa.cjs:buildPrompt`.
- Все пользовательские тексты/промпты/документация — на русском.
- Имена агентов: `slide-designer`, `slide-charts`, `slide-images`.
- `set`-regex модели: `^[A-Za-z0-9][A-Za-z0-9._/:+#@-]*$`. Парсинг `opencode models`: trim, пустые пропустить, `^[^\s/]+/\S+$`, дубликаты схлопнуть с сохранением порядка.
- Ошибки скриптов — безопасный JSON (`{"error":"CODE"}` в stderr / `{"ok":false,"reason":"CODE"}` в stdout), без содержимого файлов и сырого вывода CLI; код выхода 1.

## Review Focus

1. **XSS через SVG-атрибуты/значения:** `fill="url(http://evil)"`, `fill="javascript:alert(1)"`, `aria-label` с URL vs прочие атрибуты, `id="x"` повторно в разных `<svg>` — валидатор должен отклонять/принимать строго по спеке §6.3.
2. **Самозакрывающиеся теги и регистр:** `<path d="M0 0"/>` внутри `<svg>` допустим; `<div/>` или `<svg/>` — `self_closing_tags`; lowercase `lineargradient` — отказ; HTML-тег внутри `<svg>` — отказ.
3. **Сохранность локального `opencode.json`:** `/guide-models` и `git rm --cached` не должны потерять или перезаписать локальный файл пользователя с `opencode-go/*`; ошибки конфига не должны порождать частичную запись.
4. **Отсутствие модели vs снятая модель:** после `unset` субагент работает на модели сессии; `current` возвращает `null`; идемпотентность при отсутствии ключа.
5. **Реальная валидность выхода субагентов:** правила в `guide.md`/`SKILL.md` требуют извлекать только `<svg>…</svg>`, проверять колоду `validate-deck.cjs` до ответа и не отдавать ссылку при `ok:false`.

---

## File Structure

- Modify: `.opencode/skills/slides/scripts/qa.cjs` — безопасный inline SVG в `validateDeckHtml`.
- Modify: `.opencode/skills/slides/scripts/qa.test.cjs` — тесты SVG-валидатора.
- Create: `.opencode/skills/slides/scripts/validate-deck.cjs` — CLI-проверка файла колоды.
- Create: `.opencode/skills/slides/scripts/validate-deck.test.cjs` — тесты CLI.
- Create: `.opencode/skills/slides/scripts/guide-models.cjs` — CLI выбора моделей (`list`/`current`/`set`/`unset`).
- Create: `.opencode/skills/slides/scripts/guide-models.test.cjs` — тесты скрипта.
- Create: `.opencode/agents/slide-designer.md`, `.opencode/agents/slide-charts.md`, `.opencode/agents/slide-images.md`.
- Create: `.opencode/commands/guide-models.md`; `.opencode/opencode.example.json`.
- Modify: `.gitignore`; `git rm --cached .opencode/opencode.json`.
- Modify: `.opencode/agents/guide.md`, `.opencode/skills/slides/SKILL.md`, `.opencode/skills/slides/scripts/template.html`.
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs`, `.opencode/skills/slides/scripts/server.test.cjs` — статические контракты.
- Create: `manual_docs/how-to/guide-subagents.md`; modify `manual_docs/index.md`.

---

### Task 1: Safe inline SVG validator (`qa.cjs`)

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs`
- Test: `.opencode/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- Produces: расширенный `validateDeckHtml(html)` (тот же контракт `{ ok: true } | { ok: false, reason }`); новые reason-коды: `svg_element_outside_svg`, `nested_svg`, `svg_tag_not_allowed`, `svg_attribute_not_allowed`, `invalid_svg_id`, `duplicate_svg_id`, `unsafe_attribute_value`.

- [ ] **Step 1: Write failing tests in `qa.test.cjs`**

Add two tests after the existing `validateDeckHtml accepts group-intro divider section` test:

```js
test('validateDeckHtml accepts safe inline SVG subset', () => {
  const html = `<section><h2>График</h2><div class="diagram"><svg viewBox="0 0 960 480" role="img" aria-label="Продажи https://example.test">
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`
Expected: new tests FAIL (`ok` false for safe SVG / true for unsafe SVG), existing tests PASS.

- [ ] **Step 3: Implement SVG subset in `qa.cjs` `validateDeckHtml`**

Add constants near `ALLOWED_TAGS`/`ALLOWED_CLASSES`:

```js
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
```

Implementation rules inside the tag loop of `validateDeckHtml`:
- Change tag regex to `/^<(\/?)([A-Za-z][A-Za-z0-9-]*)([^<>]*)>/` and attribute regex in `parseAttributes` to `/^([A-Za-z][A-Za-z0-9-]*)\s*=\s*"([^"]*)"/`.
- Track `const svgIds = new Set();` and `let openSvg = false;` or use `stack.includes('svg')` before push/pop (`const inSvg = stack.includes('svg')`).
- Closing tag: existing stack matching; for `svg` popping works as before; if stack ends etc. unchanged.
- Self-closing detection: `const selfClosing = /\/\s*$/.test(rawAttrs); const attrsRaw = selfClosing ? rawAttrs.replace(/\/\s*$/, '') : rawAttrs;`
  - If `selfClosing`: allow only when `inSvg && tag !== 'svg' && SVG_TAGS.has(tag)`; otherwise return `{ ok: false, reason: 'self_closing_tags' }`; after attribute validation `continue` without pushing.
- Context checks for opening tag:
  - If `inSvg`: if `tag === 'svg'` → `nested_svg`; if `!SVG_TAGS.has(tag)` → `svg_tag_not_allowed` (do not fall through to HTML allowlist; HTML tags inside svg rejected).
  - If `!inSvg`: if `tag !== 'svg' && SVG_TAGS.has(tag)` → `svg_element_outside_svg`; if `tag !== 'svg' && !ALLOWED_TAGS.has(tag)` → `unknown_tag`; if `tag === 'svg'` allowed only when `stack.length > 0` and `stack[0] === 'section'`/inside a section (stack includes 'section'; root `<section>` is stack empty when opening section; for `<svg>` as root `stack.length === 0` → existing `root_not_section` or dedicated reject — ensure `<svg>` as root rejected with `root_not_section`). Inside section any depth is fine.
- Attribute validation:
  - For HTML tags (`!SVG_TAGS.has(tag)`): keep existing class/style/unknown logic untouched, but use `attrsRaw` (usually same).
  - For SVG tags (`SVG_TAGS.has(tag)`): parse attrs via `parseAttributes(attrsRaw)` (duplicate attribute/invalid attributes same as before); for each `[name, value]`:
    - `!SVG_ATTRIBUTES.has(name)` → `svg_attribute_not_allowed`;
    - `name === 'id'`: `!SVG_ID_RE.test(value)` → `invalid_svg_id`; `svgIds.has(value)` → `duplicate_svg_id`; else `svgIds.add(value)`;
    - `name !== 'aria-label'`: reject if `/javascript:|data:|vbscript:|https?:|\/\//i.test(value)`. Then if `/url\s*\(/i.test(value)`: strip valid occurrences `/url\(#[A-Za-z][A-Za-z0-9_-]{0,63}\)/gi`; if remaining string still matches `/url\s*\(/i` → `unsafe_attribute_value`.
  - No `class`/`style` allow in SVG (`style`/`class` are not in `SVG_ATTRIBUTES` → `svg_attribute_not_allowed`).
- `style` on HTML `.bar-fill` unchanged.
- Keep existing `ALLOWED_TAGS`/`ALLOWED_CLASSES` checks for HTML; ensure `<title>`/`<desc>` outside svg remain unknown tags.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`
Expected: all tests PASS (including 2 new, existing validator tests unchanged).

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs
git commit -m "feat(slides): allow safe inline SVG in deck validator"
```

---

### Task 2: `validate-deck.cjs` CLI

**Files:**
- Create: `.opencode/skills/slides/scripts/validate-deck.cjs`
- Test: `.opencode/skills/slides/scripts/validate-deck.test.cjs`

**Interfaces:**
- Consumes: `validateDeckHtml(html)` from `./qa.cjs`.
- Produces: CLI `node validate-deck.cjs <deck-path>` → stdout `{"ok":true}` (exit 0) | `{"ok":false,"reason":"<code>"}` (exit 1); `usage` at wrong arg count; `read_error` if file unreadable.

- [ ] **Step 1: Write failing test `validate-deck.test.cjs`**

Create file using `node:test`, `assert`, `spawnSync`, `fs`, `os`, `path`; helper `run(args)` calls `spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })`; temp dirs via `fs.mkdtempSync(path.join(os.tmpdir(), 'validate-deck-'))`, cleaned in `after`.
Assertions:
- valid deck `<section><h1>Тема</h1></section>` → exit 0, stdout JSON exactly `{ ok: true }`.
- invalid deck `<section><p>unbalanced</section>` → exit 1, stdout `{ ok: false, reason: 'unbalanced_tags' }`.
- unsafe SVG `<section><svg viewBox="0 0 1 1"><script>alert(1)</script></svg></section>` → exit 1, `ok:false`.
- no args / two args → exit 1, `{ ok: false, reason: 'usage' }`.
- missing file → exit 1, `{ ok: false, reason: 'read_error' }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd .opencode/skills/slides && node --test scripts/validate-deck.test.cjs`
Expected: FAIL — script not found.

- [ ] **Step 3: Implement `validate-deck.cjs`**

```js
#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { validateDeckHtml } = require('./qa.cjs');

function run(argv) {
  if (argv.length !== 1) return { code: 1, out: { ok: false, reason: 'usage' } };
  let html;
  try {
    html = fs.readFileSync(argv[0], 'utf8');
  } catch {
    return { code: 1, out: { ok: false, reason: 'read_error' } };
  }
  const res = validateDeckHtml(html);
  if (res.ok) return { code: 0, out: { ok: true } };
  return { code: 1, out: { ok: false, reason: res.reason } };
}

const result = run(process.argv.slice(2));
process.stdout.write(JSON.stringify(result.out) + '\n');
process.exitCode = result.code;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd .opencode/skills/slides && node --test scripts/validate-deck.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/validate-deck.cjs .opencode/skills/slides/scripts/validate-deck.test.cjs
git commit -m "feat(slides): add validate-deck CLI for terminal flow"
```

---

### Task 3: `guide-models.cjs` CLI

**Files:**
- Create: `.opencode/skills/slides/scripts/guide-models.cjs`
- Test: `.opencode/skills/slides/scripts/guide-models.test.cjs`

**Interfaces:**
- `AGENT_IDS = ['slide-designer', 'slide-charts', 'slide-images']`.
- CLI: `node guide-models.cjs [--config <path>] [--opencode-bin <path>] [--force] <list|current|set <id> <model>|unset <id>>`.
- Env: `GUIDE_MODELS_CONFIG`, `GUIDE_OPENCODE_BIN`; default config `path.resolve(__dirname, '../../../..', '.opencode/opencode.json')`.
- Errors: stderr `{"error":"<CODE>"}\n`, exit 1; codes: `USAGE`, `UNKNOWN_AGENT`, `INVALID_MODEL`, `MODEL_NOT_FOUND`, `MODELS_UNAVAILABLE`, `CONFIG_NOT_FOUND`, `CONFIG_INVALID`.
- Success stdout JSON line: `list` — lines of models; `current` — `{"config":"<abs path>","agents":{"slide-designer":...|null,"slide-charts":...|null,"slide-images":...|null}}`; `set` — `{"ok":true,"agent":"<id>","model":"<model>"}`; `unset` — `{"ok":true,"agent":"<id>","model":null}`.

- [ ] **Step 1: Write failing test `guide-models.test.cjs`**

Helpers: temp dir; `makeFakeOpencode(dir, body)` writes executable `bin/opencode` shell script (`chmod 0o755`) printing passed lines; `writeConfig(dir, obj)`; `run(args, env)` spawns `process.execPath [SCRIPT, ...args]` with `GUIDE_OPENCODE_BIN` pointing to fake and `--config` temp path. Tests:
1. `list` parses lines: stub prints `anthropic/claude-sonnet\n nano-gpt/anthropic/claude-opus-4.5 \n\nbad line\n` → stdout lines exactly `['anthropic/claude-sonnet','nano-gpt/anthropic/claude-opus-4.5']`; duplicate collapses.
2. `list` CLI failure (stub `exit 1`) and empty output → exit 1, stderr JSON `{"error":"MODELS_UNAVAILABLE"}`.
3. `current` with config `{model:"keep", agents:{"slide-designer":{model:"p/m",temperature:0.2},"slide-charts":{}}}` → exit 0, JSON agents `slide-designer:"p/m"`, `slide-charts:null`, `slide-images:null`; other top-level keys not printed.
4. `current` missing config → `CONFIG_NOT_FOUND`; invalid JSON / array → `CONFIG_INVALID`.
5. `set slide-designer p/m --force` on config with existing `model` top-level and `agents.haiku` preserves all; sets `agents['slide-designer'].model`; preserves sibling `temperature`.
6. `set` validates: unknown agent → `UNKNOWN_AGENT`; model with space → `INVALID_MODEL`; `p/m#high` and `p/m:thinking` accepted with `--force`; model not in fake list without `--force` → `MODEL_NOT_FOUND`; fake list includes model → ok; creates `agents` section if absent; file formatted with 2 spaces + trailing `\n`, content intact, mode preserved when possible.
7. `unset slide-designer` removes only `model`, preserves `temperature`, other agents, top-level keys; second `unset` idempotent exit 0 `model:null`; no config write on idempotent path (mtime/content same); unknown agent → `UNKNOWN_AGENT`; config missing/invalid → errors.
8. Usage errors: no subcommand, unknown subcommand, `set` with 1 arg or 3 args, `unset` with extra arg → exit 1 `{"error":"USAGE"}`.
9. Error paths don't corrupt config: invalid config never rewritten; failed validation leaves bytes unchanged.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd .opencode/skills/slides && node --test scripts/guide-models.test.cjs`
Expected: FAIL — script not found.

- [ ] **Step 3: Implement `guide-models.cjs`**

Structure:
- `parseCli(argv)`: extract `--config <v>`, `--opencode-bin <v>`, `--force`; unknown `-` options or missing option value → throw `USAGE`; return `{ configPath: envConfig || flagConfig || defaultPath, opencodeBin: envBin || flagBin || 'opencode', force, positional }`.
- `parseModels(stdout)`: split `/r?\n/` → `trim()` → filter nonempty → filter `/^[^\s/]+\/\S+$/` → dedupe preserving order.
- `loadModels(opencodeBin)`: `spawnSync(opencodeBin, ['models'], { encoding: 'utf8', timeout: 15000, maxBuffer: 2*1024*1024 })`; error/status!==0 or throw → `MODELS_UNAVAILABLE`; `parseModels(stdout)`; empty → `MODELS_UNAVAILABLE`.
- `readConfig(configPath)`: read file (ENOENT → `CONFIG_NOT_FOUND`; other errors → `CONFIG_INVALID`); `JSON.parse` catch → `CONFIG_INVALID`; reject null/array/non-object → `CONFIG_INVALID`.
- `writeConfigAtomic(configPath, data)`: compute mode from `statSync(configPath).mode` if exists; write `${configPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}` with `JSON.stringify(data, null, 2) + '\n'`, `{ mode: mode & 0o777 }`; `renameSync(tmp, configPath)`; cleanup tmp on failure.
- `setModel(configPath, agent, model, { force, opencodeBin })`: validate id in `AGENT_IDS`, model regex `/^[A-Za-z0-9][A-Za-z0-9._/:+#@-]*$/`; if !force check `loadModels(opencodeBin).includes(model)` else `MODEL_NOT_FOUND`; read config; ensure `agents` plain object; ensure `agents[agent]` plain object; set `model`; write; return.
- `unsetModel(configPath, agent)`: validate id; read config; if `agents` object and `agents[agent]` object and has own `model` → delete and write; return ok either way.
- `current(configPath)`: read config; for each id, `typeof agents?.[id]?.model === 'string' && agents[id].model !== '' ? agents[id].model : null`.
- `main`: try dispatch; on known error write stderr JSON `{"error": code}\n`, set `process.exitCode = 1`; success write stdout line(s), exit 0.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd .opencode/skills/slides && node --test scripts/guide-models.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/guide-models.cjs .opencode/skills/slides/scripts/guide-models.test.cjs
git commit -m "feat(slides): add guide-models CLI for subagent model selection"
```

---

### Task 4: Subagent definitions, `/guide-models` command, config policy

**Files:**
- Create: `.opencode/agents/slide-designer.md`, `.opencode/agents/slide-charts.md`, `.opencode/agents/slide-images.md`
- Create: `.opencode/commands/guide-models.md`, `.opencode/opencode.example.json`
- Modify: `.gitignore`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Produces: agent IDs `slide-designer`/`slide-charts`/`slide-images`; command `/guide-models`; ignored local `.opencode/opencode.json`; committed example.

- [ ] **Step 1: Write failing static contract test in `cli.test.cjs`**

Add `test('static: guide subagents, models command and config policy', ...)`:
- For each agent file splitFrontmatter:
  - frontmatter matches `/^description: .+/m`, `/^mode: subagent$/m`, `/^hidden: true$/m`;
  - does NOT match `/^model:/m`, `/^permission:/m`, `/^bash:/m`, `/^task:/m`, `/^tools:/m`;
  - contains `permissions:` and each of these rules tokens: `action: shell`, `action: subagent`, `action: question`, `action: webfetch`, `action: websearch`, `action: browser`, `action: generate_image`, `action: execute`, `action: "*_*"`, `action: external_directory`, `effect: deny`;
  - charts/images contain `resource: "*"` + `action: edit` + `effect: deny` and do NOT contain `.slides/**`; designer contains `resource: ".slides/**"` and `effect: allow` and body mentions `.slides/<topic>.html` and `SKILL.md`;
  - charts/images body mentions `<svg>` и `viewBox`; designer body includes `не трогает другие файлы` и `не запускает команды`; charts/images bodies include `не редактирует файлы` и `не запускает команды`
- Command file: splitFrontmatter → `description` present; body includes `guide-models.cjs`, `current`, `list`, `set`, `unset`, `opencode reload`, `slide-designer`, `slide-charts`, `slide-images`, `question`, `.opencode/opencode.json`, `.opencode/opencode.example.json`, `CONFIG_NOT_FOUND`.
- `.gitignore` includes `.opencode/opencode.json`; `gitCheckIgnoreStatus('.opencode/opencode.json') === 0`; `.opencode/opencode.example.json` exists, `JSON.parse` succeeds, has `agents` with the 3 ids.
- (Note: this test only passes after `git rm --cached`? `git check-ignore` works if file still tracked? `git check-ignore` returns 1 for tracked files even if ignored; so do `git rm --cached` in Step 4 before running test.)

- [ ] **Step 2: Run test to verify it fails**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — agent files/command missing.

- [ ] **Step 3: Create agents, command, example, `.gitignore` line**

Agents frontmatter (exact V2 shape; designer shown; charts/images same minus `.slides/**` + with `edit` deny `*`):

```yaml
---
description: Финальное оформление слайдов Guide по правилам скилла slides
mode: subagent
hidden: true
permissions:
  - action: shell
    resource: "*"
    effect: deny
  - action: subagent
    resource: "*"
    effect: deny
  - action: question
    resource: "*"
    effect: deny
  - action: webfetch
    resource: "*"
    effect: deny
  - action: websearch
    resource: "*"
    effect: deny
  - action: browser
    resource: "*"
    effect: deny
  - action: generate_image
    resource: "*"
    effect: deny
  - action: execute
    resource: "*"
    effect: deny
  - action: "*_*"
    resource: "*"
    effect: deny
  - action: external_directory
    resource: "*"
    effect: deny
  - action: edit
    resource: "*"
    effect: deny
  - action: edit
    resource: ".slides/**"
    effect: allow
---
```

Charts/images frontmatter: same through `external_directory`, then only `{action: edit, resource: "*", effect: deny}`.

Bodies (Russian, self-contained, refer to `.opencode/skills/slides/SKILL.md`):
- `slide-designer`: финальное оформление колоды по пути `.slides/<topic>.html`; читает SKILL.md; правит только указанный файл; сохраняет число/порядок/смысл слайдов, `group-intro` и заголовки; можно опечатки/регистр/пунктуация/оформление заголовков, нельзя перефразировать факты/цифры; не генерирует новые графики/картинки (зоны `slide-charts`/`slide-images`), может поправить размер/размещение `<svg>`; не трогает другие файлы, не меняет сессию/worktree, не запускает команды; возвращает короткий отчёт 1–5 строк без HTML-дампа.
- `slide-charts`: получает данные/идею; возвращает **только** `<svg>…</svg>` (без markdown-обёрток и текста) с подписями на языке обсуждения; `viewBox` (например `0 0 960 480`); палитра `#2563eb`, `#111827`, `#6b7280`, `#e2e8f0`, `#f8fafc`, `#ffffff`; безопасное подмножество из SKILL.md; без внешних ресурсов/скриптов/стилей; уникальные `id`; не меняет файлы, не запускает команды.
- `slide-images`: векторные иллюстрации/иконки; тот же контракт «только `<svg>…</svg>`», палитра/безопасность/`viewBox`; плоский минималистичный стиль; не меняет файлы, не запускает команды.

Command `.opencode/commands/guide-models.md`:
```markdown
---
description: Выбрать модели для субагентов Guide — оформление, графики, картинки
---

Выбери модели для субагентов Guide: `slide-designer` (оформление), `slide-charts` (графики и схемы), `slide-images` (иллюстрации).

1. Выполни `node .opencode/skills/slides/scripts/guide-models.cjs current` и `node .opencode/skills/slides/scripts/guide-models.cjs list`.
   - Если `current` вернул `CONFIG_NOT_FOUND` — скопируй `.opencode/opencode.example.json` в `.opencode/opencode.json`, сообщи пользователю и повтори `current`.
2. Покажи текущие модели трёх агентов. Для каждого агента задай вопрос инструментом `question`: «Какую модель назначить субагенту `<id>` (`<роль>`)» с вариантами «Оставить текущую» (если задана), «Не задавать (модель сессии)»; пользователь может ввести `provider/model` из списка `list` свободным ответом.
3. Примени ответы: выбранная модель → `node .opencode/skills/slides/scripts/guide-models.cjs set <id> <model>`, «не задавать» → `node .opencode/skills/slides/scripts/guide-models.cjs unset <id>`. Не правь `.opencode/opencode.json` в обход скрипта; при ошибке покажи понятную причину по коду.
4. Если конфиг изменился — выполни `opencode reload` (при ошибке предупреди, что нужна ручная перезагрузка).
5. Сообщи итог: какие модели записаны/сняты; правка локальная (`.opencode/opencode.json` вне git и не коммитится); значения подхватятся после `opencode reload`.
```

`.opencode/opencode.example.json`:
```json
{
  "$schema": "https://opencode.ai/config.json",
  "agents": {
    "slide-designer": { "model": "<provider/model>" },
    "slide-charts": { "model": "<provider/model>" },
    "slide-images": { "model": "<provider/model>" }
  }
}
```

`.gitignore`: добавить строку `/.opencode/opencode.json`.

- [ ] **Step 4: Untrack local config safely and run tests**

```bash
git rm --cached .opencode/opencode.json
git check-ignore -q .opencode/opencode.json && echo ignored
cd .opencode/skills/slides && node --test scripts/cli.test.cjs
```
Expected: `ignored`; cli.test.cjs PASS (new static test + all existing). Confirm `.opencode/opencode.json` still exists on disk with local `opencode-go/*` models (`cat .opencode/opencode.json`).

- [ ] **Step 5: Commit**

```bash
git add .opencode/agents/slide-designer.md .opencode/agents/slide-charts.md .opencode/agents/slide-images.md .opencode/commands/guide-models.md .opencode/opencode.example.json .gitignore .opencode/skills/slides/scripts/cli.test.cjs
git diff --cached --stat
git commit -m "feat(guide): add slide subagents and /guide-models command"
```
(Verify staging includes deletion of `.opencode/opencode.json` from index — staged by `git rm --cached` in Step 4, but NOT its local content nor `.opencode/opencode.free.json`.)

---

### Task 5: Guide/SKILL delegation rules + template SVG CSS

**Files:**
- Modify: `.opencode/agents/guide.md`, `.opencode/skills/slides/SKILL.md`, `.opencode/skills/slides/scripts/template.html`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`, `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes: agent ids/command from Task 4, `validate-deck.cjs` from Task 2.
- Produces: правила делегирования Guide, reference-раздел inline SVG в SKILL.md, CSS для `<svg>` в шаблоне.

- [ ] **Step 1: Write failing static tests**

In `cli.test.cjs` add `test('static: guide subagent delegation and inline svg skill contract', ...)`:
- guide body includes: `slide-designer`, `slide-charts`, `slide-images`, `после любого изменения слайдов`, `правит файл колоды сам`, `фрагмент \`<svg>…</svg>\``, `дождись отчёта`, `markdown-обёртки`, `HTML-блоки`, `validate-deck.cjs`, `/guide-models`, `subagent`.
- SKILL body includes: `Субагенты и inline SVG` (heading), `slide-designer`, `slide-charts`, `slide-images`, `<svg>`, `viewBox`, `linearGradient`, `clipPath`, `aria-label`, `#2563eb`, `#111827`, `#6b7280`, `#e2e8f0`, `#f8fafc`, `#ffffff`, `validate-deck.cjs`, `url(#`; and does NOT include old phrase `Без картинок, иконок, внешних библиотек, шрифтов и стилей`.

In `server.test.cjs` add `test('template inline svg static contract', ...)`:
- template contains `svg {`, `max-width: 100%`, `height: auto`, `display: block`, `svg text`, `font-family: inherit`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs scripts/server.test.cjs`
Expected: new tests FAIL (tokens missing); existing template/QA/group tests PASS.

- [ ] **Step 3: Update guide.md, SKILL.md, template.html**

`guide.md`: add section `## Субагенты: оформление, графики, иллюстрации` (и сослаться на него в «Порядок работы» перед `bind.sh`):
- role descriptions & contracts (`slide-charts`/`slide-images` → фрагмент `<svg>…</svg>`, дизайнер правит файл колоды сам);
- flow: черновик Guide → (при необходимости) `slide-charts`/`slide-images` через инструмент `subagent` → **дождись отчёта** → извлеки только фрагмент `<svg>…</svg>`, отбрасывая markdown-обёртки и пояснения → вставь в слайд → **после любого изменения слайдов** вызови `slide-designer` с путём к колоде → дождись отчёта → `node .opencode/skills/slides/scripts/validate-deck.cjs .slides/<topic>.html` (при `ok:false` исправь/переспроси/убери фрагмент и повтори; ссылку отдавай только после `ok:true`) → `bind.sh` → ответ;
- fallback: сбой субагента не блокирует ответ; графики/иллюстрации при необходимости заменяются на HTML-блоки (`bars`, `stats`, `steps`, `pros-cons`); при ошибке модели/конфигурации посоветуй `/guide-models`; при сбое дизайнера заверши с валидной колодой и предупреди;
- `group-intro` правила и синхронизация темы не меняются.

`SKILL.md`: заменить строку 165 «Без картинок, иконок, внешних библиотек, шрифтов и стилей…» на правило: без растровых картинок, внешних библиотек, шрифтов и стилей; inline SVG допускается только от `slide-charts`/`slide-images` по разделу ниже. Add section `### Субагенты и inline SVG` (reference): id агентов и роли; порядок вызова (черновик → charts/images → designer → `validate-deck.cjs`); `<svg>` контракт (только фрагмент, `viewBox`, единый стиль); палитра (`#2563eb` акцент, `#111827` текст, `#6b7280` вторичный, `#e2e8f0` сетка, `#f8fafc` фон карточек, `#ffffff` белый); безопасное подмножество: теги `svg, g, title, desc, defs, linearGradient, radialGradient, stop, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, clipPath, mask, marker`; атрибуты из спеки §6.3; самозакрывающиеся SVG-теги допустимы; уникальные `id` (`^[A-Za-z][A-Za-z0-9_-]{0,63}$`), ссылки `url(#id)`; запрещены `<script>`, `<style>`, `<foreignObject>`, `<image>`, `<a>`, `<use>`, `href`, `xmlns`, `class`, `style`, события `on*`, внешние URL/`data:`/`javascript:`; `aria-label` — свободный текст; пример минимального SVG-графика с `viewBox`, `rect`, `text`, `viewBox`-палитрой; fallback на HTML-блоки; `/guide-models`.

`template.html`: в CSS перед `.slide-nav` добавить:
```css
  svg {
    max-width: 100%;
    height: auto;
    display: block;
    align-self: center;
  }
  svg text {
    font-family: inherit;
  }
```
No markup/JS changes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs scripts/server.test.cjs`
Expected: PASS (new static tests + existing).

- [ ] **Step 5: Commit**

```bash
git add .opencode/agents/guide.md .opencode/skills/slides/SKILL.md .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/cli.test.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "docs(slides): document subagents and inline SVG rules"
```

---

### Task 6: User documentation (`manual_docs/`)

**Files:**
- Create: `manual_docs/how-to/guide-subagents.md`
- Modify: `manual_docs/index.md`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: behavior from Tasks 1–5.
- Produces: пользовательская how-to страница + ссылка в оглавлении.

- [ ] **Step 1: Write failing docs static test in `cli.test.cjs`**

Add `test('static: guide subagents docs contract', ...)`:
- file exists; tokens: `/guide-models`, `slide-designer`, `slide-charts`, `slide-images`, `opencode.json`, `opencode.example.json`, `inline SVG`, `opencode reload`, `unset`, `validate-deck.cjs`, `agents.<id>.model`, `локальн`, `Без проекта`? (no — not needed), link back to `../index.md`, relative link `../../.opencode/skills/slides/SKILL.md` resolves.
- `manual_docs/index.md` includes `(how-to/guide-subagents.md)`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — docs file missing.

- [ ] **Step 3: Write `manual_docs/how-to/guide-subagents.md` and index link**

Page structure (Russian, style like `navigate-slides.md`):
- `[Назад к оглавлению](../index.md)`, `## 🎯 Назначение`.
- Роли трёх субагентов (таблица: id, что делает, правит ли файл колоды): `slide-designer` (финал после каждого изменения слайдов, правит файл колоды сам), `slide-charts` (графики/схемы inline SVG, возвращает фрагмент), `slide-images` (векторные иллюстрации inline SVG, возвращает фрагмент).
- Как Guide их вызывает: черновик → charts/images при необходимости → дизайнер после любого изменения слайдов → проверка `validate-deck.cjs` (`ok:true`/`ok:false`) → ответ; `group-intro` и темы не меняются.
- Inline SVG на слайдах: что поддерживается (векторные графики/схемы/иллюстрации, только inline SVG, без растровых картинок и внешних ресурсов), палитра/ограничения, fallback на HTML-блоки.
- `## 🎛️ Как выбрать модели: /guide-models`: шаги (`current`/`list` → вопросы по трём агентам → `set`/`unset` → `opencode reload`); где хранится (локальный `.opencode/opencode.json`, секция `agents.<id>.model`, вне git; пример `.opencode/opencode.example.json`); без модели субагент работает на модели сессии; `unset` снимает модель; правка локальная и не коммитится.
- `## ⚠️ Известные ограничения`: нет растровых картинок/`<img>`, при недоступном субагенте Guide не блокирует ответ и советует `/guide-models` при ошибке модели, невалидный SVG не попадёт в колоду (валидатор панели «Чат» и `validate-deck.cjs`).
- `## 🔗 Связанные разделы`: `use-slides-qa.md`, `navigate-slides.md`, `../../.opencode/skills/slides/SKILL.md`.

`manual_docs/index.md`: добавить пункт `- [Субагенты Guide и выбор моделей](how-to/guide-subagents.md) — ...`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add manual_docs/how-to/guide-subagents.md manual_docs/index.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(manual): describe guide subagents and model selection"
```

---

## Project Context Changes

После approve плана (шаг 12a) оркестратор обновляет `docs/project-context.md`:
- §5 «Домены / модули»: добавить `.opencode/agents/slide-designer.md`, `slide-charts.md`, `slide-images.md`; `.opencode/commands/guide-models.md`; `.opencode/skills/slides/scripts/guide-models.cjs`, `validate-deck.cjs`; `.opencode/opencode.example.json`.
- §4 «Архитектура» / §5: поток делегирования Guide (черновик → charts/images → designer → `validate-deck.cjs`), inline SVG в валидаторе; локальный `.opencode/opencode.json` вне git (пример в репо).
- §6 / §12: `validateDeckHtml` допускает безопасное подмножество inline SVG (whitelist тегов/атрибутов, запрет скриптов/событий/внешних ссылок/`style`/`class`/`href`); `opencode.json` — локальная конфигурация, не коммитится.
- §10 «Тестирование»: новые файлы `guide-models.test.cjs`, `validate-deck.test.cjs`; статические контракты в `cli.test.cjs`/`server.test.cjs`.

## Cross-Entry Reconciliation

Выборка по пересечению file-set плана (qa.cjs, qa.test.cjs, cli.test.cjs, server.test.cjs, template.html, guide.md, SKILL.md, manual_docs) с active-entries (`cap ≤ 5` — ровно 5):
- `2026-12-18-slides-qa.md` (active) — сценарии `server.test.cjs:1`, `qa.test.cjs:1`, `cli.test.cjs:1` пересекаются; existence проверена.
- `2026-12-19-slides-qa-chat.md` (active) — `server.test.cjs:1`, `qa.test.cjs:1`, `cli.test.cjs:1` пересекаются.
- `2026-12-20-guide-topics-isolation.md` (active) — `server.test.cjs:1`, `cli.test.cjs:1` пересекаются.
- `2026-12-20-home-new-topic-button.md` (active) — `server.test.cjs:1`, `cli.test.cjs:1` пересекаются.
- `2026-12-21-slide-groups.md` (active) — `server.test.cjs:1`, `qa.test.cjs:1`, `cli.test.cjs:1` пересекаются.
Все сценарии — запуск полного файла тестов (`node --test scripts/<file>`); на шаге 13f: existence `test -f`, сверка `path:line`, изменений старых выполненных тестов не требуется (будут перепроверены через полный прогон файлов), мутаций не планируется.

## Regression Risk + Scenarios (entry на шаге 12a)

`regression/entries/2026-12-21-guide-subagents.md`:
- feature: guide-subagents, added: 2026-12-21, status: active, risk:
  - slides-qa: MEDIUM (SVG-валидатор)
  - slides-template: MEDIUM (SVG-CSS)
  - guide-rules: MEDIUM (агенты, делегирование, команда)
  - guide-models-cli: MEDIUM (новый скрипт)
- scenarios:
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — безопасный inline SVG validator
    run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`
    workdir: `.`
  - `.opencode/skills/slides/scripts/guide-models.test.cjs:1` — guide-models CLI list/current/set/unset
    run: `cd .opencode/skills/slides && node --test scripts/guide-models.test.cjs`
    workdir: `.`
  - `.opencode/skills/slides/scripts/validate-deck.test.cjs:1` — validate-deck CLI
    run: `cd .opencode/skills/slides && node --test scripts/validate-deck.test.cjs`
    workdir: `.`
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты агентов/команды/правил/доков
    run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
    workdir: `.`
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — template inline SVG static contract
    run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`
    workdir: `.`
  - `[Manual]` Проверка в реальном OpenCode: `/guide-models` (выбор/снятие модели, `opencode reload`), вызов Guide → `slide-charts`/`slide-images`/`slide-designer`, отображение inline SVG в браузере, `validate-deck.cjs` при невалидном SVG

## Spec Coverage Matrix

| Требование спеки | Задача |
|---|---|
| §2.1 `slide-designer` — финал, правит файл | Task 4 (агент), Task 5 (правила guide/SKILL) |
| §2.2 `slide-charts` — inline SVG, возвращает фрагмент | Task 4, Task 5 |
| §2.3 `slide-images` — векторные SVG-иллюстрации | Task 4, Task 5 |
| §2.4 Безопасный SVG в `qa.cjs` + стили `template.html` | Task 1 (валидатор), Task 5 (CSS) |
| §2.5 `/guide-models` + `guide-models.cjs` (`set`/`unset`/reload) | Task 3 (скрипт), Task 4 (команда), Task 6 (доки) |
| §2.6 `validate-deck.cjs` | Task 2, Task 5 (правило Guide) |
| §2.7 `.opencode/opencode.json` вне git + example | Task 4 |
| §2.8 Правила/доки/тесты | Task 4, 5, 6, 1, 2, 3 |
| §6.1 V2 `permissions` субагентов, отсутствие `model:` | Task 4 |
| §6.1.1 требования дизайнера | Task 4 |
| §6.1.2 требования charts | Task 4 |
| §6.1.3 требования images | Task 4 |
| §6.2 делегирование Guide: ожидание отчёта, извлечение SVG, fallback, `validate-deck.cjs`, `/guide-models` | Task 5 |
| §6.2 SKILL: inline SVG раздел/палитра/whitelist/fallback | Task 5 |
| §6.3 SVG-whitelist тегов/атрибутов/значений, id, контекст, самозакрытие | Task 1 |
| §6.4 CSS для `<svg>` в `template.html` | Task 5 |
| §6.4.1 CLI `validate-deck.cjs` (usage/read_error/exit codes) | Task 2 |
| §6.5 `guide-models.cjs`: `list`/`current`/`set`/`unset`, `--force`, `USAGE`, атомарная запись, regex | Task 3 |
| §6.5 команда `/guide-models`: вопросы, `CONFIG_NOT_FOUND` recovery, `opencode reload` | Task 4 |
| §6.5 политика `.opencode/opencode.json` (`.gitignore` + `git rm --cached` + example) | Task 4 |
| §6.6 `manual_docs/how-to/guide-subagents.md` + index | Task 6 |
| §7 влияние на контракты (qa.cjs/template/server/etc.) | Task 1, 2, 5 |
| §8 тесты (qa/guide-models/validate-deck/cli/server) | Task 1, 2, 3, 4, 5, 6 |
| §9 риски (XSS, размер, reload, конфиг, fallback) | Task 1, 2, 3, 4, 5 |
| §3/§4 constraints (без зависимостей, 256 КБ, без `.free.json` изменений) | Все задачи |
