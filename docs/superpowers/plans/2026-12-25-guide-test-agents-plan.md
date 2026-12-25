# Guide Test Agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить команду `/guide-test-agents`, которая реальным диспатчем проверяет трёх субагентов Guide (`slide-designer`, `slide-charts`, `slide-images`) на мини-задачах по роли и возвращает сводную таблицу с фактическими моделями.

**Architecture:** Тонкая markdown-команда `.opencode/commands/guide-test-agents.md` диспатчит субагентов через `subagent`, а детерминированную часть делает Node-CLI `.opencode/skills/slides/scripts/guide-test-agents.cjs` (`prep` / `check-designer` / `check-svg --stdin` / `cleanup`) на базе `validateDeckHtml` из `qa.cjs`. Временные файлы — только в `.slides/.server/guide-test-agents/`.

**Tech Stack:** Node.js ≥ 18 (встроенные модули, `node:test`, ноль npm-зависимостей), OpenCode V2 command markdown, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-25-guide-test-agents-design.md`

## Global Constraints

- Node.js ≥ 18, только встроенные модули, ноль npm-зависимостей; Bash 3.2 не затрагивается.
- Валидатор разметки — существующий `validateDeckHtml` из `.opencode/skills/slides/scripts/qa.cjs`; новый валидатор не вводится.
- Временные файлы — только в `.slides/.server/guide-test-agents/` (путь по умолчанию; для тестов — `--dir` или `GUIDE_TEST_AGENTS_DIR`, env приоритетнее флага).
- Известные файлы команды: `designer.html`, `designer.baseline`, `charts.svg`, `images.svg`. `cleanup` удаляет только их (и пустой каталог), без рекурсивного удаления; чужие файлы не трогает.
- `prep` создаёт только `designer.html` и `designer.baseline`; пути `charts`, `images` в JSON-ответе зарезервированы и не создаются.
- JSON-вывод скрипта: `check-designer`/`check-svg` — в stdout `{ok:true,…}` exit 0 или `{ok:false,reason}` exit 1; ошибки аргументов/команд — stderr `{"error":"USAGE"}` exit 1; ошибка записи/удаления — stderr `{"error":"IO_ERROR"}` exit 1. Содержимое файлов/конфигов не логируется.
- Агенты `slide-designer`, `slide-charts`, `slide-images`, `/guide-models`, `.opencode/opencode.json` не меняются.
- Корневой `.gitignore` содержит `/.opencode/`; новые файлы под `.opencode/` добавляются в индекс только явным `git add -f <путь>` (поштучно, без `-A`); уже отслеживаемые файлы — обычным `git add`.
- Все пользовательские тексты, промпты и документация — на русском.
- Команда не читает конфиги (`maestro.json`, `.opencode/opencode.json`) для вердикта.

## Review Focus

1. **Ложный OK дизайнера:** валидная разметка, но слайд удалён/переставлен/изменены числа — `check-designer` должен вернуть `slide_count_changed`/`slide_content_changed`, а не `ok:true`.
2. **Markdown/текст вокруг SVG и несколько `<svg>`:** `check-svg --stdin` обязан отклонить это до обёртки в `<section>` (`not_svg_fragment`/`multiple_svg`), иначе `validateDeckHtml` пропустит текст внутри секции или два `<svg>`.
3. **Остатки прерванного прогона:** `prep` должен удалить старые `designer.*`/`charts.svg`/`images.svg` (кроме чужих файлов), иначе возможен ложный OK по чужому результату.
4. **Безопасная передача сырого SVG в shell:** в команде только heredoc с закавыченным маркером (`<<'GUIDE_SVG_EOF'`), без `$ANSWER`/интерполяции сырого ответа в shell-строку.
5. **Сбои и очистка:** ошибка/таймаут диспатча одного агента даёт FAIL с безопасной причиной и не останавливает остальных; `cleanup` вызывается всегда до вывода таблицы; при сбое `prep` дизайнер пропускается с `prep_failed`.

## File Structure

- Create: `.opencode/skills/slides/scripts/guide-test-agents.cjs` — CLI проверки субагентов.
- Create: `.opencode/skills/slides/scripts/guide-test-agents.test.cjs` — unit-тесты CLI.
- Create: `.opencode/commands/guide-test-agents.md` — пользовательская команда.
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` — статические контракты команды и доков (новые тесты в конце файла).
- Modify: `manual_docs/how-to/guide-subagents.md` — раздел про `/guide-test-agents`.
- Modify: `manual_docs/index.md:7` — упоминание `/guide-test-agents` (заменить фрагмент `inline SVG, команда \`/guide-models\` и хранение локальных моделей.` на `inline SVG, команды \`/guide-models\` и \`/guide-test-agents\`, хранение локальных моделей.`).
- Modify: `.opencode/agents/guide.md:58` — подсказка при ошибке модели/конфигурации.
- Modify (оркестратор на шаге 12a): `docs/project-context.md` — по секции `## Project Context Changes`.
- Create (оркестратор на шаге 12a): `regression/entries/2026-12-25-guide-test-agents.md`.

---

### Task 1: CLI `guide-test-agents.cjs` + unit-тесты

**Files:**
- Create: `.opencode/skills/slides/scripts/guide-test-agents.cjs`
- Test: `.opencode/skills/slides/scripts/guide-test-agents.test.cjs`

**Interfaces:**
- Consumes: `validateDeckHtml(html)` из `./qa.cjs` → `{ok:true} | {ok:false, reason}`.
- Produces: CLI `node .opencode/skills/slides/scripts/guide-test-agents.cjs <command> [--dir <path>] [--stdin] <file>`:
  - `prep` → stdout JSON `{ok:true, dir, deck, charts, images}`.
  - `check-designer` → `{ok:true, changed:true}` | `{ok:false, reason}` (`missing_file`, `missing_baseline`, `unchanged`, `slide_count_changed`, `slide_content_changed`, причина `validateDeckHtml`).
  - `check-svg <file>` | `check-svg --stdin` → `{ok:true}` | `{ok:false, reason}` (`read_error`, `not_svg_fragment`, `multiple_svg`, `missing_viewbox`, причина `validateDeckHtml`).
  - `cleanup` → `{ok:true}`.
- Константы: `KNOWN_FILES = ['designer.html', 'designer.baseline', 'charts.svg', 'images.svg']`; `DEFAULT_DIR = path.resolve(__dirname, '../../../..', '.slides/.server/guide-test-agents')`; каталог `dir = path.resolve(env.GUIDE_TEST_AGENTS_DIR || flagDir || DEFAULT_DIR)`.
- `FIXTURE_HTML` (точная строка, без классов; 2 валидных `<section>`, в каждом `<h2>`, `<p>`, список):
  ```html
  <section>
    <h2>Продажи по кварталам</h2>
    <p>Q1 — 12, Q2 — 18, Q3 — 15, Q4 — 24.</p>
    <ul>
      <li>Лучший квартал — Q4 (24).</li>
      <li>Минимум — Q1 (12).</li>
    </ul>
  </section>
  <section>
    <h2>Что дальше</h2>
    <p>Проверить оформление &amp; сохранить смысл.</p>
    <ul>
      <li>Не менять текст и числа.</li>
      <li>Не менять порядок слайдов.</li>
    </ul>
  </section>
  ```
- `designer.baseline` — JSON `{"hash":"<sha256 hex FIXTURE_HTML>","slides":["<нормализованный текст слайда 1>","<нормализованный текст слайда 2>"]}` + `\n`.
- Нормализация текста слайда (внутренние функции скрипта): из HTML слайда вырезать теги `<[^>]*>` → пробел; декодировать HTML-сущности (`&amp; &lt; &gt; &quot; &apos; &nbsp; &mdash; &ndash; &laquo; &raquo; &hellip;` и числовые `&#...;`/`&#x...;`, неизвестные оставить как есть); привести к нижнему регистру; заменить `[^\p{L}\p{N}\s]+` на пробел; схлопнуть `\s+` и trim. Слайды извлекать регуляркой `/<section(?:\s[^>]*)?>[\s\S]*?<\/section>/g` по порядку (валидность уже гарантирована `validateDeckHtml`).
- `check-svg` порядок проверок: (1) `trim()` → пусто → `not_svg_fragment`; (2) не начинается с `<svg` или не заканчивается `</svg>` → `not_svg_fragment`; (3) число вхождений `/<svg(?=[\s>])/g` > 1 → `multiple_svg`; (4) в корневом открывающем теге (до первого `>`) нет `viewBox="…"` (непустого) → `missing_viewbox`; (5) `validateDeckHtml('<section>' + raw + '</section>')` → при ошибке вернуть её `reason`; (6) `{ok:true}`.
- `check-designer` порядок: read `designer.html` (любая ошибка чтения → `missing_file`) → read/parse `designer.baseline` (нет/битый/не тот shape → `missing_baseline`) → `validateDeckHtml` (ошибка → её `reason`) → `sha256(html) === baseline.hash` → `unchanged` → `slides.length !== baseline.slides.length` → `slide_count_changed` → есть отличия по индексу → `slide_content_changed` → `{ok:true, changed:true}`.

- [ ] **Step 1: Write failing test file `guide-test-agents.test.cjs`**

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs`
Expected: tests FAIL (модуль `guide-test-agents.cjs` ещё не существует / `ENOENT`).

- [ ] **Step 3: Implement CLI skeleton, `prep`, `cleanup`**

Создать `guide-test-agents.cjs` по образцу `guide-models.cjs`: `'use strict'`, `require('node:crypto'|'node:fs'|'node:path')`, `CliError`/`fail(code)`, `parseCli(argv, env)` (флаги `--dir <path>` и `--stdin`, неизвестный флаг/пустое значение `--dir` → `USAGE`, позиционные — в `positional`), `resolveDir(flagDir, env)`, `sha256(text)`, `decodeEntities(text)`, `normalizeText(fragment)`, `extractSlideTexts(html)`, `removeKnownFiles(dir)` (для каждого `KNOWN_FILES` — `fs.unlinkSync`, игнорировать `ENOENT`), `main()` с try/catch (`CliError` → `{"error":code}`, прочие ошибки → `IO_ERROR` в stderr, exit 1).
`prep`: `mkdirSync(dir, {recursive:true})`, `removeKnownFiles(dir)`, `writeFileSync` `FIXTURE_HTML` и `designer.baseline` (`{hash: sha256(FIXTURE_HTML), slides: extractSlideTexts(FIXTURE_HTML)}`), вернуть `{ok:true, dir, deck, charts, images}` (пути `designer.html`/`charts.svg`/`images.svg`; charts/images не создавать). Любая fs-ошибка → `IO_ERROR`.
`cleanup`: `removeKnownFiles(dir)`, затем `fs.rmdirSync(dir)` с игнором `ENOENT`/`ENOTEMPTY`/`EEXIST`; вернуть `{ok:true}`.

Run: `cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs`
Expected: prep/cleanup-тесты PASS; остальные FAIL (`USAGE`/`not implemented`).

- [ ] **Step 4: Implement `check-designer`**

Команда: позиционных аргументов нет, `--stdin` запрещён (`USAGE`). Алгоритм — по блоку Interfaces (read deck/baseline с кодами `missing_file`/`missing_baseline`, `validateDeckHtml`, `unchanged`, `slide_count_changed`, `slide_content_changed`). `changed` проверять по `sha256(html) !== baseline.hash`. Вывод — JSON одной строкой в stdout; `ok:false` → exit 1.

Run: `cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs`
Expected: все тесты `check-designer` PASS; `check-svg` FAIL.

- [ ] **Step 5: Implement `check-svg`**

`check-svg` принимает ровно один источник: один позиционный аргумент ИЛИ `--stdin` (оба или ничего → `USAGE`). Для файла `fs.readFileSync(file, 'utf8')` при ошибке → `{ok:false, reason:'read_error'}` exit 1; для stdin — `fs.readFileSync(0, 'utf8')` (ошибка чтения → `read_error`). Затем проверки в порядке из блока Interfaces; обёртка `<section>${raw}</section>` + `validateDeckHtml`; при ошибке вернуть её `reason`. `ok:true` → exit 0.

Run: `cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs`
Expected: все тесты файла PASS.

- [ ] **Step 6: Implement argument validation and error handling**

Убедиться, что `prep`/`check-designer`/`cleanup` отклоняют лишние позиционные и `--stdin` (`USAGE`), неизвестная/пустая команда → `USAGE`, fs-ошибки `prep`/`cleanup` → `IO_ERROR`; успешные команды печатают ровно одну JSON-строку в stdout. При необходимости поправить `parseCli`/`main`.

Run: `cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs`
Expected: все 12 тестов PASS.

- [ ] **Step 7: Полный прогон, lint и коммит**

Run: `cd .opencode/skills/slides && node --test`
Expected: все тесты PASS (было 135 + новые).
Run: `for f in .opencode/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh`
Expected: exit 0.

```bash
git add -f .opencode/skills/slides/scripts/guide-test-agents.cjs .opencode/skills/slides/scripts/guide-test-agents.test.cjs
git commit -m "feat(slides): add guide-test-agents CLI checks"
```

---

### Task 2: Команда `/guide-test-agents` + статический контракт команды

**Files:**
- Create: `.opencode/commands/guide-test-agents.md`
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` (новый `test(...)` в конце файла)

**Interfaces:**
- Consumes: CLI из Task 1 (`prep`, `check-designer`, `check-svg --stdin`, `cleanup`); агенты `slide-designer`/`slide-charts`/`slide-images`.
- Produces: пользовательская slash-команда OpenCode с `description` во frontmatter; статический контракт в `cli.test.cjs`.

- [ ] **Step 1: Add failing static contract test in `cli.test.cjs`**

В конец `.opencode/skills/slides/scripts/cli.test.cjs` добавить:

```js
test('static: guide-test-agents command contract', () => {
  const commandPath = path.join(ROOT, '.opencode/commands/guide-test-agents.md');
  assert.ok(fs.existsSync(commandPath), '.opencode/commands/guide-test-agents.md should exist');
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
```

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: новый тест FAIL (файл команды отсутствует), существующие PASS.

- [ ] **Step 2: Create `.opencode/commands/guide-test-agents.md`**

Точный текст (frontmatter + тело; формулировки обязаны содержать токены теста, включая heredoc `<<'GUIDE_SVG_EOF'`, трёхсостоянийные ячейки `—` / `—`, `не получено` / `не получено`, `<providerID>/<id>` / `—`, `prep_failed`, `dispatch_failed`, `timeout`, `empty_response`, «перейди к следующему агенту», «до вывода любой таблицы», «Верни ТОЛЬКО сводную таблицу», «Не читай конфиги»):

````markdown
---
description: Проверить субагентов Guide реальным диспатчем — каждому даётся мини-задача по роли
---

Проверь трёх субагентов Guide **реальным диспатчем**: `slide-designer`, `slide-charts`, `slide-images`. Каждому дай мини-задачу по роли и проверь результат. Не читай конфиги (`maestro.json`, `.opencode/opencode.json`) для вердикта — проверяется только фактическая работа модели.

Скрипт: `node .opencode/skills/slides/scripts/guide-test-agents.cjs`.

1. **Подготовка.** Выполни `node .opencode/skills/slides/scripts/guide-test-agents.cjs prep`. Скрипт создаёт временный каталог `.slides/.server/guide-test-agents/` (файлы `designer.html` и `designer.baseline`), печатает JSON с путями `deck`, `charts`, `images` (пути `charts`/`images` зарезервированы, файлы не создаются). Если `prep` упал (`IO_ERROR`), запиши `slide-designer` FAIL с причиной `prep_failed` и **пропусти его диспатч**; `slide-charts`/`slide-images` проверяй как обычно.

2. **Проверяй агентов последовательно** — `slide-designer`, затем `slide-charts`, затем `slide-images`. Если диспатч `subagent` завершился ошибкой/таймаутом или агент не вернул ответ — запиши этому агенту FAIL с причиной `dispatch_failed`, `timeout` или `empty_response` и **перейди к следующему агенту**; один FAIL не останавливает остальных. `sessionID` у такого агента отсутствует.

   **`slide-designer`** (если `prep` успешен):
   - Диспатч: `subagent` с `agent="slide-designer"`.
   - Промпт: «Оформи тестовую колоду `.slides/.server/guide-test-agents/designer.html` по правилам скилла slides (заголовки, акценты, корректные классы блоков). Не меняй число слайдов, их порядок, смысл, исходный текст и числа; не добавляй и не удаляй текст. Правь только этот файл. Верни короткий отчёт.»
   - Зафиксируй `sessionID` и текст отчёта.
   - Проверка: `node .opencode/skills/slides/scripts/guide-test-agents.cjs check-designer`. Прими JSON `{ok, changed?, reason?}`.
   - OK только если `check-designer` вернул `ok:true`, отчёт непустой и ты подтверждаешь, что оформление применено, а смысл, текст, числа и порядок слайдов сохранены; иначе FAIL с причиной из `reason` или «содержимое не соответствует заданию».

   **`slide-charts`**:
   - Диспатч: `subagent` с `agent="slide-charts"`.
   - Промпт: «Построй столбчатую диаграмму „Продажи по кварталам“: Q1 — 12, Q2 — 18, Q3 — 15, Q4 — 24. Подпиши категории и значения. Верни только фрагмент `<svg>…</svg>` без markdown-обёрток и пояснений.»
   - Зафиксируй `sessionID` и сырой ответ (не переписывай и не переформатируй его).
   - Проверка: передай сырой ответ на stdin через heredoc с закавыченным маркером:

     ```bash
     node .opencode/skills/slides/scripts/guide-test-agents.cjs check-svg --stdin <<'GUIDE_SVG_EOF'
     <сырой ответ агента>
     GUIDE_SVG_EOF
     ```

     Не подставляй сырой ответ в shell-переменную/двойные кавычки и не интерполируй его. Прими JSON `{ok, reason?}`.
   - OK только если `check-svg --stdin` вернул `ok:true` и ты подтверждаешь, что диаграмма про заданные данные (четыре квартала и значения); иначе FAIL с причиной из `reason` или «содержимое не соответствует заданию».

   **`slide-images`**:
   - Диспатч: `subagent` с `agent="slide-images"`.
   - Промпт: «Нарисуй плоскую минималистичную векторную иконку „рост“: восходящий график со стрелкой вверх. Верни только фрагмент `<svg>…</svg>` без markdown-обёрток и пояснений.»
   - Зафиксируй `sessionID` и сырой ответ (не переписывай и не переформатируй его).
   - Проверка: тот же `check-svg --stdin` через heredoc `<<'GUIDE_SVG_EOF'` (без shell-интерполяции) + смысловая сверка: иконка про «рост» (восходящий график/стрелка вверх). OK — `ok:true` и соответствие сюжету; иначе FAIL с причиной.

3. **Фактическая модель.** Для каждого агента, у которого есть `sessionID`:
   - выполни `opencode session export <sessionID>` (fallback при сбое — `opencode export <sessionID>`);
   - извлеки `info.model` → `{providerID, id, variant?}`;
   - три состояния колонок:
     - нет сессии (FAIL диспатча / таймаут / пустой ответ): `—` / `—`;
     - сессия есть, экспорт (включая fallback) не удался: `не получено` / `не получено`;
     - экспорт удался, `variant` отсутствует: `<providerID>/<id>` / `—`.
   - Статус OK/FAIL от экспорта не зависит.

4. **Очистка.** Всегда, до вывода любой таблицы (в том числе при FAIL/ошибке диспатча, экспорта или проверки), выполни `node .opencode/skills/slides/scripts/guide-test-agents.cjs cleanup`. Если очистка не выполнена — таблицу не печатай.

5. **Итог.** Верни ТОЛЬКО сводную таблицу:

   | Агент | Статус | Модель (факт) | Variant | Причина |
   |---|---|---|---|---|
   | slide-designer | OK / FAIL | `<providerID>/<id>` / `не получено` / `—` | `<variant>` / `не получено` / `—` | `—` / причина |
   | slide-charts | OK / FAIL | … | … | … |
   | slide-images | OK / FAIL | … | … | … |

   - **OK** — все проверки пройдены; в «Причине» — `—`.
   - **FAIL** — проблема диспатча/проверки; в «Причине» — безопасная причина (`dispatch_failed`, `timeout`, `empty_response`, `prep_failed`, код из JSON проверки или «содержимое не соответствует заданию»).
   - Если диспатч не удался ни для одного агента — таблица с FAIL и причинами для каждого.
````

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: новый тест PASS, существующие PASS.

- [ ] **Step 3: Commit**

```bash
git add -f .opencode/commands/guide-test-agents.md
git add .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "feat(guide): add /guide-test-agents command"
```

---

### Task 3: Документация и подсказка в `guide.md` + статический контракт доков

**Files:**
- Modify: `manual_docs/how-to/guide-subagents.md` — новый раздел после раздела «Как выбрать модели: `/guide-models`» (перед «Известные ограничения»), и упоминание в «Назначении» при желании.
- Modify: `manual_docs/index.md:7` — в описании страницы добавить `/guide-test-agents`.
- Modify: `.opencode/agents/guide.md:58` — в строке с `/guide-models` добавить `/guide-test-agents`.
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` — новый `test(...)` в конце файла.

**Interfaces:**
- Consumes: команда из Task 2 (`/guide-test-agents`), документация страницы `guide-subagents.md`.
- Produces: раздел «🧪 Как проверить субагентов: /guide-test-agents» в `manual_docs/how-to/guide-subagents.md`; обновлённый `index.md`; обновлённая подсказка `guide.md`.

- [ ] **Step 1: Add failing static docs contract test in `cli.test.cjs`**

В конец `.opencode/skills/slides/scripts/cli.test.cjs` добавить:

```js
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
  const guideText = fs.readFileSync(path.join(ROOT, '.opencode/agents/guide.md'), 'utf8');
  assert.ok(
    guideText.split('\n').some((line) => line.includes('/guide-models') && line.includes('/guide-test-agents')),
    'guide.md should mention /guide-test-agents alongside /guide-models',
  );
});
```

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: новый тест FAIL (токенов нет в доках), существующие PASS.

- [ ] **Step 2: Update `manual_docs/how-to/guide-subagents.md`**

Добавить раздел после раздела «Как выбрать модели: /guide-models» и перед «Известные ограничения»:

```markdown
## 🧪 Как проверить субагентов: /guide-test-agents

После выбора моделей проверьте, что субагенты действительно работают. Команда `/guide-test-agents` запускает каждого субагента `slide-designer`, `slide-charts`, `slide-images` реальным диспатчем с мини-задачей по роли и печатает сводную таблицу.

Что проверяется:

- `slide-designer` — оформление тестовой колоды `.slides/.server/guide-test-agents/designer.html`: колода остаётся валидной, число слайдов, их порядок, текст и числа сохраняются, оформление применено; результат проверяет скрипт `guide-test-agents.cjs` (`check-designer`) и Guide.
- `slide-charts` — столбчатая диаграмма по заданным данным (Q1 — 12, Q2 — 18, Q3 — 15, Q4 — 24): ответ должен быть одним целостным фрагментом `<svg>…</svg>` с `viewBox` и соответствовать данным; проверка — `check-svg --stdin`.
- `slide-images` — простая векторная иконка «рост»: тот же строгий формат `<svg>…</svg>` с `viewBox` и соответствие сюжету; проверка — `check-svg --stdin`.

Таблица итога: `Агент | Статус | Модель (факт) | Variant | Причина`. Фактическая модель берётся из экспорта сессии субагента (`opencode session export <sessionID>`, fallback — `opencode export <sessionID>`), а не из конфигурации: если сессии нет — `—` / `—`, если оба экспорта не удались — `не получено` / `не получено`, если `variant` отсутствует — `—`. Статус OK означает, что диспатч и проверка пройдены; при FAIL в колонке «Причина» — безопасная причина (`dispatch_failed`, `timeout`, `empty_response`, `prep_failed`, код проверки или несоответствие заданию).

Команда ничего не меняет в моделях и реальных колодах пользователя. Временные файлы создаются только в `.slides/.server/guide-test-agents/` и удаляются после проверки (очистка выполняется до вывода таблицы; при сбое подготовки дизайнер пропускается с причиной `prep_failed`). Если субагент получил FAIL, проверьте выбранную модель командой `/guide-models` или у провайдера и верните рабочие модели.
```

- [ ] **Step 3: Update `manual_docs/index.md:7` and `.opencode/agents/guide.md:58`**

`manual_docs/index.md:7` — заменить фрагмент `inline SVG, команда \`/guide-models\` и хранение локальных моделей.` на `inline SVG, команды \`/guide-models\` и \`/guide-test-agents\`, хранение локальных моделей.`
`.opencode/agents/guide.md:58` — заменить `посоветуй выполнить \`/guide-models\`.` на `посоветуй выполнить \`/guide-models\` или проверить субагентов командой \`/guide-test-agents\`.`

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: новый тест PASS, существующие PASS (включая старые токены `guide-subagents.md`).

- [ ] **Step 4: Полный прогон, lint и коммит**

Run: `cd .opencode/skills/slides && node --test`
Expected: все тесты PASS.
Run: `for f in .opencode/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh`
Expected: exit 0.

```bash
git add manual_docs/how-to/guide-subagents.md manual_docs/index.md .opencode/agents/guide.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(manual): describe /guide-test-agents"
```

---

## Project Context Changes

После approve плана (шаг 12a) оркестратор обновляет `docs/project-context.md`:
- §1 «Название и назначение»: в перечне правил/команд к `.opencode/commands/guide-models.md` добавить `.opencode/commands/guide-test-agents.md`.
- §5 «Домены / модули»: после пункта `guide-models.cjs` добавить пункт `.opencode/skills/slides/scripts/guide-test-agents.cjs` — CLI проверки субагентов (`prep`/`check-designer`/`check-svg --stdin`/`cleanup`), временный каталог `.slides/.server/guide-test-agents/`; в пункте `.opencode/agents/guide.md`, `.opencode/commands/guide-models.md` добавить `.opencode/commands/guide-test-agents.md` и упомянуть `/guide-test-agents`.
- §10 «Тестирование»: добавить `guide-test-agents.test.cjs` в список unit-тестов; статические контракты команды/доков — в `cli.test.cjs` (существующий пункт).
- §12 «Безопасность»: добавить пункт: временные файлы `/guide-test-agents` — только в `.slides/.server/guide-test-agents/`; `cleanup` удаляет только известные имена без рекурсии; сырой SVG передаётся в `check-svg --stdin` через heredoc с закавыченным маркером без shell-интерполяции; конфиги для вердикта не читаются.

## Cross-Entry Reconciliation

Выборка по пересечению file-set плана (`guide-test-agents.cjs`, `guide-test-agents.test.cjs`, `guide-test-agents.md`, `cli.test.cjs`, `guide-subagents.md`, `index.md`, `guide.md`, `docs/project-context.md`) с active-entries; пересекаются все по сценарию `cli.test.cjs:1`; cap ≤ 5, порядок — число пересекающихся сценариев desc (у всех 1), затем `added` desc:

- `2026-12-21-slide-groups.md` (added 2026-12-21) — `cli.test.cjs:1` пересекается.
- `2026-12-21-guide-subagents.md` (added 2026-12-21) — `cli.test.cjs:1` пересекается.
- `2026-12-20-home-new-topic-button.md` (added 2026-12-20) — `cli.test.cjs:1` пересекается.
- `2026-12-20-guide-topics-isolation.md` (added 2026-12-20) — `cli.test.cjs:1` пересекается.
- `2026-12-19-slides-qa-chat.md` (added 2026-12-19) — `cli.test.cjs:1` пересекается.

Вне cap (в отчёт 13f): `2026-12-18-slides-qa.md` (added 2026-12-18, тоже `cli.test.cjs:1`) — 6-й по порядку, не блокирует.
На шаге 13f: existence `test -f` для сценариев выбранных entries; новые тесты дописываются в конец `cli.test.cjs`, существующие тесты не меняются; мутаций сценариев не планируется (перепроверка — полным прогоном `cli.test.cjs` и профильных файлов).

## Regression Risk + Scenarios (entry на шаге 12a)

Сигналы матрицы: новый CLI с публичным контрактом JSON/exit codes и cross-layer (команда + скрипт + тесты + доки, ≥3) → MEDIUM. Файл `regression/entries/2026-12-25-guide-test-agents.md` (создаётся на шаге 12a):

```md
# version: 1
- feature: guide-test-agents
- added: 2026-12-25
- status: active
- last_full_pass:
- released:
- risk:
  - guide-test-agents-cli: MEDIUM
  - guide-test-agents-command: MEDIUM
  - guide-subagents-docs: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/guide-test-agents.test.cjs:1` — CLI prep/check-designer/check-svg/cleanup
    run: cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты команды/доков
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — валидатор inline SVG (зависимость check-svg)
    run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs
    workdir: .
  - [Manual] В реальном OpenCode: `/guide-models` (назначить модели) → `/guide-test-agents`; таблица с фактическими моделями/статусами; временный каталог `.slides/.server/guide-test-agents/` отсутствует; реальные колоды не изменены; для FAIL — вернуть рабочие модели через `/guide-models`. Отдельно — ветка сбоя `opencode session export` → fallback `opencode export` (`не получено`/`не получено`, `<providerID>/<id>`/`—`, `—`/`—`).
```

## Spec Coverage Matrix

| Требование спеки | Задача |
|---|---|
| §2, §7.1 `slide-designer`: заготовка, мини-промпт, диспатч, `check-designer` | Task 1 (CLI), Task 2 (команда) |
| §2, §7.1 `slide-charts`/`slide-images`: мини-промпты, `check-svg --stdin`, смысловая сверка | Task 1, Task 2 |
| §2, §7.1 фактическая модель из `opencode session export`/`opencode export`, `info.model`, `variant`, 3 состояния | Task 2 |
| §2, §3, §4, §7.1 окно `.slides/.server/guide-test-agents/`, очистка, безопасные коды ошибок | Task 1, Task 2 |
| §3, §7.1 per-agent FAIL/таймаут (`dispatch_failed`/`timeout`/`empty_response`) с продолжением; `cleanup` до таблицы | Task 2 |
| §4, §7.2 `prep`: удаление известных файлов, заготовка 2 слайдов, baseline с hash+normalized slides, `--dir`/env приоритет | Task 1 |
| §7.2 `check-designer`: validate, changed, count, normalized content, коды `missing_file`/`missing_baseline`/`unchanged`/`slide_count_changed`/`slide_content_changed` | Task 1 |
| §7.2 `check-svg <file>`/`--stdin`: trim-якорь до `<section>`, `not_svg_fragment`, `multiple_svg`, `missing_viewbox`, `read_error`, `validateDeckHtml` | Task 1 |
| §7.2 `cleanup`: только известные файлы, пустой каталог, no-op при отсутствии, не удаляет непустой | Task 1 |
| §7.2 ошибки `USAGE`/`IO_ERROR`, JSON stdout/stderr, exit codes | Task 1 |
| §7.3 `manual_docs/how-to/guide-subagents.md`, `manual_docs/index.md`, `.opencode/agents/guide.md` | Task 2, Task 3 |
| §7.3 `docs/project-context.md` | Project Context Changes (шаг 12a) |
| §8 решения (changed, строгий SVG, смысловая сверка primary, окно, без колонки настроенной модели) | Task 1, Task 2 |
| §9 критерии билдера (тексты заготовки/промптов, коды причин, таблица, разбиение) | Task 1, Task 2 |
| §10 unit-тесты `guide-test-agents.test.cjs` (все сценарии, включая entity-нормализацию) | Task 1 |
| §10 статические контракты команды/доков в `cli.test.cjs` | Task 2, Task 3 |
| §10 `[Manual]` проверка `/guide-models` → `/guide-test-agents`, fallback экспорта | Regression entry (шаг 12a) |
| §11 риски (невалидный ответ, markdown-обёртка, экспорт, очистка, временный каталог вне git) | Task 1, Task 2 |
| Spec follow-up 1: безопасный канал SVG (heredoc `<<'GUIDE_SVG_EOF'`, без интерполяции) | Task 2 (команда + статический токен) |
| Spec follow-up 2: `prep_failed`, пропуск диспатча дизайнера при ошибке `prep` | Task 2 |
| Spec follow-up 3: `charts`/`images` зарезервированы, создаются только `designer.*`; `cleanup` удаляет их защитно | Task 1, Task 2 |
| Spec follow-up 4: декодирование HTML-сущностей при нормализации `check-designer` | Task 1 (тест `normalizes HTML entities and punctuation`) |
