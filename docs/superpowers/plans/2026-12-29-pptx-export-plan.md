# Экспорт колоды в PowerPoint (pptx) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Кнопка «Экспорт в PowerPoint» на странице колоды `/d/<session_id>` собирает всю колоду в валидный `.pptx` через ИИ-шаг в текущей сессии OpenCode (субагент `slide-pptx` + встроенный Node-скрипт), с серверным fallback на детерминированный черновой план.

**Architecture:** `pptx.cjs` — библиотека без зависимостей (HTML-колода → черновой план JSON → проверка сохранения содержания → OOXML/ZIP-сборка → `validatePptx` → атомарная запись). CLI `export-pptx.cjs` (`plan`/`build`/`check`) использует модель в сессии и субагент `slide-pptx`. `server.cjs` запускает `opencode run` с самодостаточным промптом, принимает план ИИ только после `validatePlan` + `planPreservesDraft`, всегда сам пересобирает `.pptx` из принятого плана и отдаёт его `GET /api/sessions/<id>/pptx`. `template.html` добавляет кнопку, статус, скачивание и защиту клавиш навигации.

**Tech Stack:** Node.js ≥ 18 (встроенные `node:fs`, `node:path`, `node:zlib`, `node:crypto`, `node:child_process`, `node:test`), vanilla HTML/CSS/JS в `template.html`, Bash 3.2, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-29-pptx-export-design.md`

## Global Constraints

- Ноль npm-зависимостей и `package.json`; только встроенные модули Node.js ≥ 18; никаких внешних утилит (LibreOffice, pandoc, python-pptx, браузер) в продуктовом пути.
- Тест: `cd guide/skills/slides && node --test`; линт: `for f in guide/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh`.
- Все правки — в ветке `feature/pptx-export`; команды запускать из корня репозитория. Коммиты — после каждого зелёного шага задачи.
- Пользовательские тексты в UI/HTTP — на русском; коды ошибок и логи — только фиксированные безопасные строки (`deck=<id>`, `reason=<safe-code>`), без сырого stdout/stderr OpenCode, текста колоды/плана и сообщений исключений.
- Колода ≤ 256 КБ (существующий `validateDeckHtml`), план JSON ≤ 4 МБ, ≤ 1000 слайдов, ≤ 30 блоков на слайд, ≤ 50 элементов в блоке (`items`), ≤ 16000 символов в строке, вывод процесса ИИ ≤ 2 МБ (сумма stdout+stderr), таймаут 180 с (env), `.pptx` ≤ 20 МБ.
- Итоговый `.pptx` всегда собирается сервером из принятого плана (`buildPptx` → `validatePptx` → `writePptxAtomic`); файл ИИ не принимается «как есть». План ИИ — недоверенный: принимается только после `validatePlan` и `planPreservesDraft`.
- `/guide-models` и `/guide-test-agents` не расширяются: `guide-models.cjs` (`AGENT_IDS` = 3), `guide/commands/guide-models.md`, `guide/commands/guide-test-agents.md`, `guide/opencode.example.json` не меняются. `slide-pptx` — служебный субагент с моделью сессии.
- Агент `guide/agents/slide-pptx.md`: V2-frontmatter как `slide-designer`, без `model:`, allow только `edit .slides/**`; в теле `{{OPENCODE_DIR}}`, без литерала `.opencode/`.
- CSS-значения UI проверяются статическим контрактом дословно: `.pptx-export { position: fixed; top: 12px; right: 84px; z-index: 30; }`, `body.qa-open .pptx-export { right: 12px; }`, `.qa-header { ... padding-right: 230px; }`, `.stage.has-groups .group-nav { left: max(16px, 1.8cqw); right: max(300px, 25cqw); }`, `.pptx-status { position: fixed; top: 52px; right: 12px; z-index: 30; }`, `body.qa-open .pptx-status { right: 392px; max-width: 280px; }`.

## Review Focus

Классы входов/условий, которые спека подразумевает, но её §7 не перечисляет дословно; тест на каждый встроен в задачу-владельца (см. шаги с пометкой `[Review Focus N]`):

1. **SVG/разметка с вложенным текстом, сущностями и пустыми элементами.** `<svg><text>…</text></svg>`, `&amp;`/`&#171;` в тексте, пустой `<li></li>` и неподдерживаемый тег в секции не должны давать `paragraph` из `<text>` или падать: `deckHtmlToPlan` даёт ровно один `visual` на SVG, декодирует сущности, пустые пункты пропускает, неизвестные теги разворачивает в текст. Тест — Task 1 (`[Review Focus 1]`).
2. **Unicode и кратность чисел в `planPreservesDraft`.** Слова из 4+ букв кириллицы/`ё`/латиницы с флагом `u`, короткие слова (<4) и знаки не считаются; повтор числа в черновом слайде требует той же кратности в кандидате; план без значимых слов не делится на ноль. Тест — Task 1 (`[Review Focus 2]`).
3. **Пути с пробелами и кириллицей.** CLI `plan`/`build`/`check` и атомарная запись работают в каталоге с пробелами/кириллицей; сервер передаёт пути в `spawn` массивом argv без shell. Тест — Task 3 (`[Review Focus 3]`).
4. **Аномалии файловой системы.** `outPath`/`planPath` — существующая директория, несуществующий каталог, ошибка `rename`, прежний файл при ошибке: атомарная запись не оставляет временных файлов, не портит прежний файл, отдаёт `WRITE_ERROR` (CLI) / `EXPORT_FAILED` (HTTP) и не запускает ИИ при сбое подготовки. Тесты — Task 2, Task 3, Task 4 (`[Review Focus 4]`).
5. **Запоздалые/повторные события процесса и сетевые аномалии.** Повторный/поздний `close`/`error` после `killChildGroup` не вызывает двойной `resolve` и не затирает результат; битый JSON в `POST /pptx` → `400 BAD_REQUEST`; повторный `POST` во время экспорта → `409 BUSY`; `GET /pptx` с битым/пустым файлом → `404 NOT_FOUND`. Тесты — Task 4, Task 5 (`[Review Focus 5]`).

## File Structure

| Файл | Ответственность |
|---|---|
| `guide/skills/slides/scripts/pptx.cjs` (create) | Схема/лимиты плана, `deckHtmlToPlan`, `validatePlan`, `planPreservesDraft`, ZIP-writer + OOXML-пакет, `buildPptx`, `validatePptx` (собственный ZIP/XML-сканер), `writePptxAtomic`, `PptxError`. Без побочных эффектов при `require`. |
| `guide/skills/slides/scripts/pptx.test.cjs` (create) | Unit-тесты библиотеки; собственные ZIP-reader и store-ZIP-writer в тесте. |
| `guide/skills/slides/scripts/export-pptx.cjs` (create) | CLI `plan`/`build`/`check`: парсинг argv, JSON stdout/stderr, коды выхода, атомарная запись. |
| `guide/skills/slides/scripts/export-pptx.test.cjs` (create) | CLI-тесты через `spawnSync(process.execPath, …)`. |
| `guide/skills/slides/scripts/server.cjs` (modify) | `API_PPTX_PATH`, `POST`/`GET`, `buildExportPrompt`, запуск ИИ, fallback, серверная пересборка, занятость, `/state`, idle/shutdown. |
| `guide/skills/slides/scripts/server.test.cjs` (modify) | Fake OpenCode экспорт-режимы, HTTP/fallback/конкурентность/UI-контракт. |
| `guide/skills/slides/scripts/template.html` (modify) | Кнопка/статус/CSS, JS экспорта и скачивания, защита клавиш при фокусе на интерактивных элементах. |
| `guide/agents/slide-pptx.md` (create) | Служебный субагент подготовки/улучшения плана презентации. |
| `guide/agents/guide.md` (modify) | Раздел о `slide-pptx` и порядке экспорта. |
| `guide/skills/slides/SKILL.md` (modify) | Reference-раздел «Экспорт в PowerPoint». |
| `guide/skills/slides/scripts/cli.test.cjs` (modify) | Статические контракты агента/Guide/SKILL/доков; `AGENT_IDS`/пример не расширены. |
| `manual_docs/how-to/export-pptx.md` (create) | Пользовательская инструкция по экспорту. |
| `manual_docs/reference/slides-qa-api.md` (modify) | Маршруты `/pptx`, коды, заголовки, env. |
| `manual_docs/how-to/guide-subagents.md` (modify) | Заметка о служебном `slide-pptx` и ссылка на экспорт. |
| `manual_docs/index.md` (modify) | Ссылка на `how-to/export-pptx.md`. |
| `docs/project-context.md` (modify на шаге 12a) | Env, маршруты, субагент, модули — см. `## Project Context Changes`. |

---

### Task 1: `pptx.cjs` — черновой план из колоды, схема, `planPreservesDraft`

**Files:**
- Create: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Consumes: `validateDeckHtml(html)` из `./qa.cjs` (уже экспортируется; возвращает `{ok:true}` / `{ok:false, reason}`).
- Produces:
  - `class PptxError extends Error` с `constructor(code, message)`, `this.name = 'PptxError'`, `this.code = code`.
  - `deckHtmlToPlan(html)` → план `{version:1, slides:[…]}` по схеме spec §5.3; бросает `PptxError('INVALID_DECK', reason)` для нестроки или невалидной колоды (`validateDeckHtml`).
  - `validatePlan(plan)` → `{ok:true}` или `{ok:false, reason}`; причины: `not_object`, `invalid_version`, `invalid_slides`, `too_many_slides`, `invalid_slide`, `invalid_kind`, `invalid_title`, `empty_title`, `invalid_optional_string`, `too_many_blocks`, `invalid_block`, `invalid_block_type`, `invalid_block_field`, `too_many_items`, `string_too_long`, `plan_too_large`.
  - `planPreservesDraft(draftPlan, candidatePlan)` → `{ok:true}` или `{ok:false, reason}`; причины: `slides_removed`, `numbers_missing`, `word_coverage`. Оба плана уже прошли `validatePlan`; функция не бросает на валидных планах.
- Лимиты (константы модуля): `MAX_PLAN_BYTES = 4 * 1024 * 1024`, `MAX_SLIDES = 1000`, `MAX_BLOCKS = 30`, `MAX_ITEMS = 50`, `MAX_STRING = 16000`.
- Схема блока (ровно 7 типов; `note` запрещён): `paragraph {text}`, `bullets {ordered?, items}`, `stats {items:[{value,label}]}`, `bars {items:[{label,value,percent}]}` (`percent` — конечное число 0..100), `pros-cons {pros,cons}` (у каждого `title` и `items` 1..50), `steps {items:[{num,text}]}`, `visual {label}`. Лишние поля игнорируются; обязательные строки непустые после `typeof === 'string' && trim() !== ''` (значения не обрезаются при валидации). `kind` по умолчанию `"content"`, допустим `"group-intro"`. `blocks` по умолчанию `[]`. `validatePlan` проверяет `Buffer.byteLength(JSON.stringify(plan), 'utf8') <= MAX_PLAN_BYTES` (при ошибке `JSON.stringify`, например циклических данных, вернуть `{ok:false, reason:'not_object'}`).
- `deckHtmlToPlan`: см. spec §5.3 «Черновой план из HTML-колоды» и порядок усечения 1–4. Дополнительные решения:
  - Сначала `validateDeckHtml(html)`; при отказе — `PptxError('INVALID_DECK', reason)`.
  - Собственный потоковый сканер тегов (открывающий/закрывающий/текст/комментарий), декодирование сущностей (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&apos;`, `&nbsp;` → пробел, числовые `&#NNN;`/`&#xHH;`); схлопывание пробельных последовательностей в тексте (`/\s+/g` → `' '`) и trim; пустые после trim пункты `li` пропускаются; пустой `ul/ol` после этого не создаёт блок.
  - Контейнеры `.pros`/`.cons` без `h4` получают заголовки «За»/«Против».
  - SVG: один блок `visual`; `label` = `aria-label` → первый `<title>` → `«Иллюстрация»`; содержимое `<svg>` (включая `<text>`) не обходится как текст.
  - Усечение: 1000-й слайд при >1000 секциях — `{kind:'content', title:'Продолжение в исходной колоде', blocks:[{type:'paragraph', text:'Ещё N слайдов не вошло в экспорт'}]}`, где `N = sections.length - 999`; 30-й блок при >30 — `{type:'paragraph', text:'… (сокращено)'}`; суффикс 50-го элемента — строка `' … (сокращено)'`: `bullets.items[49]`, `stats.items[49].label`, `bars.items[49].label`, `steps.items[49].text`, `pros-cons`: если превышен `pros.items` (вход >50) — `pros.items[49]`, если `cons.items` — `cons.items[49]`; при превышении обоих — в оба списка; финальная обрезка любой строки длиннее `MAX_STRING`: `value.slice(0, MAX_STRING - 1) + '…'`.
- `planPreservesDraft`: строго по spec §5.4 пп. 1–5. Числа: `text.match(/\d+(?:[.,]\d+)?/g) || []`. Слова: `text.toLowerCase().match(/[\p{L}]{4,}/gu) || []` (флаг `u` обязателен — Follow-up 5). Видимый текст слайда: `title`, `lead`, `note`, `title`/`label`/`value`/`num`/`text`/`items` всех блоков и `pros/cons.title`; `notes` и `percent` не включаются. Жадная группа `G`: добавляй слайды кандидата по одному, пока `G.length < candidate.slides.length - j - (draft.slides.length - i - 1)` и группа не удовлетворяет пп. 3–4; `j += G.length`. Покрытие слов: `sum(min(countDraft(w), countGroup(w))) / totalDraftWords`; пустой набор слов → 1; порог `< 0.5` → отказ `word_coverage`. Все числа чернового слайда с кратностью должны быть в группе (`numbers_missing`). Не ловит (осознанно, Follow-up 3): короткие отрицания, добавленные слова/факты без цифр, смену `kind`, «хвостовые» слайды кандидата после последнего чернового и дублирование слайдов.
- Файл не должен иметь побочных эффектов при `require`; экспорт: `{ PptxError, deckHtmlToPlan, validatePlan, planPreservesDraft }` (Task 2 дополнит экспорт).

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs` для разбора, схемы и `planPreservesDraft`**

Каркас: `const { test } = require('node:test'); const assert = require('node:assert/strict'); const { PptxError, deckHtmlToPlan, validatePlan, planPreservesDraft } = require('./pptx.cjs');`

Тесты (имена и ключевые проверки):
```js
test('deckHtmlToPlan: canonical deck with all blocks', () => {
  const html = [
    '<section class="group-intro"><h1>Группа</h1><p class="lead">Введение</p></section>',
    '<section><h2>Итоги</h2><p class="lead">Мысль</p><p>Абзац <strong>жирный</strong> &amp; <code>x &lt; y</code></p>',
    '<ul><li>Пункт</li></ul><ol><li>Первый</li></ol>',
    '<div class="stats"><div class="stat"><div class="stat-num">3</div><div class="stat-label">файла</div></div></div>',
    '<div class="bars"><div class="bar-row"><div class="bar-label">Node</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div>',
    '<div class="steps"><div class="step"><div class="step-num">1</div><div class="step-text">Шаг</div></div></div>',
    '<div class="pros-cons"><div class="pros"><h4>За</h4><ul><li>Плюс</li></ul></div><div class="cons"><h4>Против</h4><ul><li>Минус</li></ul></div></div>',
    '<svg viewBox="0 0 10 10" aria-label="График"><text>внутри</text></svg>',
    '<p class="note">Сноска</p></section>',
  ].join('');
  const plan = deckHtmlToPlan(html);
  assert.equal(plan.version, 1);
  assert.equal(plan.slides.length, 2);
  assert.deepEqual(plan.slides[0], { kind: 'group-intro', title: 'Группа', lead: 'Введение', blocks: [] });
  // слайд 2: title 'Итоги', lead 'Мысль', blocks в порядке документа,
  // paragraph 'Абзац жирный & x < y', bullets ordered:false/true,
  // stats/bars(percent 18)/steps/pros-cons('За'/'Против')/visual('График'), note 'Сноска';
  // внутри visual нет абзаца 'внутри' ([Review Focus 1]).
});

test('deckHtmlToPlan: fallbacks, entities, inline tags, nested div, empty items', () => {
  // <section></section> -> {kind:'content', title:'Слайд 2', blocks:[]} (номер секции с 1)
  // <section><ul><li>  </li><li>&#171;Цитата&#187; &lt;b&gt;</li></ul></section>
  //   -> title 'Слайд N', blocks:[{type:'bullets', ordered:false, items:['«Цитата» <b>']}]
  // <svg><title>Диаграмма</title><text>т</text></svg> -> visual 'Диаграмма'
  // <svg viewBox="0 0 1 1"></svg> -> visual 'Иллюстрация'
  // h4 вне pros-cons -> paragraph; второй h1/h2 -> paragraph; nested div раскрывается;
  // второй p.lead и второй p.note -> paragraph.
});
```
- `test('deckHtmlToPlan: deterministic truncation by limits', …)` — отдельные подкейсы: 1001 секция → 1000 слайдов, последний ровно `{kind:'content', title:'Продолжение в исходной колоде', blocks:[{type:'paragraph', text:'Ещё 2 слайдов не вошло в экспорт'}]}`; 31 блок → 30-й `{type:'paragraph', text:'… (сокращено)'}`; 51 пункт `ul` → 50-й `'Пункт 50 … (сокращено)'`; 51 элемент `stats` → `stats.items[49].label` оканчивается на `' … (сокращено)'`; то же для `steps.items[49].text`; `pros-cons` с 51 пунктами в `pros` → суффикс в `pros.items[49]`, `cons` не тронут; с 51 в `cons` → суффикс в `cons.items[49]`; строка из 16000 символов и 16001 символа → длина ровно 16000, последний символ `'…'`, прежний суффикс может быть срезан; результат каждого кейса проходит `validatePlan(plan).ok === true`.
- `test('deckHtmlToPlan: invalid input throws INVALID_DECK', …)` — `null`, `42`, `'<section><script>x</script></section>'`, текст вне секции → `assert.throws(..., (e) => e instanceof PptxError && e.code === 'INVALID_DECK')`.
- `test('validatePlan: valid minimal and full plans', …)` — `{version:1,slides:[{title:'T',blocks:[]}]}` (kind по умолчанию), полный план со всеми 7 типами; лишние поля `{extra:1}` игнорируются; `ordered` отсутствует = false; `notes`/`lead`/`note` необязательны, но если заданы — непустые строки.
- `test('validatePlan: rejects schema violations and limits', …)` — по одному `assert.equal(validatePlan(bad).ok, false)` и `assert.match(validatePlan(bad).reason, /^[a-z_]+$/)` для: `version:2`; `slides:[]`; 1001 слайд; `title:''`; `title:'   '`; `title:1`; `kind:'cover'`; `lead:''`; `blocks:'x'`; блок `type:'note'`; `type:'unknown'`; `paragraph.text:''`; `bullets.items:[]`; 51 пункт; пустой пункт; `stats.items[0].value:''`; `bars` с `percent:101`, `-1`, `NaN`, `'18'`; `pros-cons` без `cons`; `steps` без `num`; `visual.label:''`; строка 16001 символ; план с JSON > 4 МБ (строка из 16000 `'&'` × 30 блоков × 10 пунктов, сериализованный JSON > 4 МБ — построить программно).
- `test('planPreservesDraft: accepts unchanged and split slides', …)` — неизменный план ok; разбиение одного слайда на два последовательных (числа и слова распределены, заголовок переформулирован, `notes` добавлены) ok; одинаковый набор слов даёт покрытие ровно около порога — тест границы: 2 значимых слова в черновом, 1 из 2 в кандидате → `ok:true` (0.5), 0 из 2 → `ok:false, reason:'word_coverage'`.
- `test('planPreservesDraft: rejects removed/reordered/lost numbers', …)` — меньше слайдов → `slides_removed`; перестановка двух слайдов с разными числами → `numbers_missing` (жадная группа не находит числа); потеря числа → `numbers_missing`; дубль `2026 2026` в черновом и один `2026` в кандидате → `numbers_missing`; число `18,5` и `18.5` — разные токены, оба должны присутствовать; `percent` исключён: изменение `percent:18` → `percent:90` не ломает проверку, если `value:'18%'` сохранён; `notes` ИИ не участвуют в покрытии (добавление слов в `notes` не спасает низкое покрытие).
- `test('planPreservesDraft: unicode words and zero significant words', …)` `[Review Focus 2]` — черновой слайд `{title:'Ёлка 2026 2026', blocks:[{type:'paragraph', text:'Код 1 и 1'}]}`: слово `'Код'` короче 4 букв и не считается, `'Ёлка'` считается; кандидат с `'ёлка'` (нижний регистр) и числами `2026 2026 1 1` → ok; без `'ёлка'` (0 слов из 1) → `word_coverage`; слайд только из чисел/коротких слов (`'Шаг 1, 2'`) с другим текстом → ok (покрытие = 1, деления на ноль нет).

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — `Cannot find module './pptx.cjs'`.

- [ ] **Step 3: Реализовать `pptx.cjs` (только Task 1-часть)**

Структура: константы, `PptxError`, `validatePlan` (+ вспомогательные `isNonEmptyString`, `hasOnlyFinitePercent`, `checkBlocks`), сканер HTML и `deckHtmlToPlan` (+ `decodeEntities`, `collapseText`, `truncatePlan`, `finalTrimStrings`), `planPreservesDraft` (+ `collectTextTokens`, `collectNumbers`, `collectWords`, `groupSatisfies`). Экспорт ровно `{ PptxError, deckHtmlToPlan, validatePlan, planPreservesDraft }`.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: add deck-to-plan parsing and draft content preservation checks"
```

---

### Task 2: `pptx.cjs` — ZIP/OOXML-сборка, `validatePptx`, `writePptxAtomic`

**Files:**
- Modify: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Produces (дополняет экспорт Task 1): `buildPptx(plan)` → `Buffer`; `validatePptx(buffer)` → `{ok:true}` / `{ok:false, reason}`; `writePptxAtomic(outPath, buffer)` → `undefined` (бросает при ошибке ФС, временный файл удаляется). Итоговый экспорт модуля: `{ PptxError, deckHtmlToPlan, validatePlan, planPreservesDraft, buildPptx, validatePptx, writePptxAtomic }`.
- `buildPptx`: сначала `validatePlan` → `PptxError('INVALID_PLAN', reason)`. Собирает XML-части, суммарный размер XML-частей (UTF-8) > `MAX_PPTX_BYTES = 20 * 1024 * 1024` → `PptxError('BUILD_FAILED', 'too_large')` **до** ZIP-сборки; после ZIP-сборки размер буфера > 20 МБ → `BUILD_FAILED`; результат прогоняется `validatePptx`, при отказе → `PptxError('BUILD_FAILED', reason)`.
- ZIP-writer (собственный): локальные заголовки + central directory + EOCD; `zlib.deflateRawSync` (method 8) для всех записей; CRC32 (таблица, полином `0xEDB88320`); фиксированные DOS time/date (`0`, `0x0021`), без extra/comment/флагов; имена только ASCII; порядок записей фиксирован (см. ниже); версия 20. Детерминизм: одинаковый план → одинаковые байты.
- `validatePptx`: без исключений; размер буфера > 20 МБ → `{ok:false, reason:'too_large'}`. Собственный ZIP-reader по EOCD (`0x06054b50` в последних 65557 байтах): central directory (`0x02014b50`), local header (`0x04034b50`), method 0/8, sizes, CRC32 каждой записи, отсутствие шифрования/`..`/ведущего `/`/`\` в именах; ошибки → `invalid_zip`, `crc_mismatch`. Затем:
  - обязательные части по списку ниже; `[Content_Types].xml`: `Default` для `rels` и `xml` + точный `Override` для каждой XML-части (кроме `.rels`); missing/лишний тип → `missing_override`/`missing_part`;
  - собственный минимальный XML-сканер: `<?xml …?>` в начале, один корень, баланс тегов, атрибуты в кавычках, нет сырых `<`/`&` в тексте, сущности только `amp|lt|gt|quot|apos|#…`; ошибка → `invalid_xml`. Строит лёгкое дерево `{name, attrs, children, text}` для проверок элементов;
  - обязательные элементы/атрибуты (spec §5.4): `p:presentation` → `p:sldMasterIdLst`, `p:sldIdLst`, `p:sldSz` (`cx="12192000"`, `cy="6858000"`, `type="screen16x9"`), `p:notesSz`, `p:defaultTextStyle`; порядок дочерних элементов `p:presentation`: `p:sldMasterIdLst`, затем при наличии заметок `p:notesMasterIdLst`, затем `p:sldIdLst`, `p:sldSz`, `p:notesSz`, `p:defaultTextStyle` (Follow-up 2); слайды: `p:cSld`, `p:spTree`; мастер: `p:cSld`, `p:clrMap`, `p:sldLayoutIdLst`, `p:txStyles`; layout: `p:cSld`, `p:clrMapOvr`; notesSlide: `p:ph type="body"`; темы: `a:theme/@name`, `a:clrScheme/@name` с ровно 12 слотами в порядке `dk1, lt1, dk2, lt2, accent1..accent6, hlink, folHlink` (каждый `a:sysClr` или `a:srgbClr`), `a:fontScheme/@name`, `a:majorFont`/`a:minorFont` с `a:latin`/`a:ea`/`a:cs` (`typeface="Calibri"`), `a:fmtScheme/@name` с `a:fillStyleLst`/`a:lnStyleLst`/`a:effectStyleLst`/`a:bgFillStyleLst` (≥3 дочерних элемента в каждом);
  - связность `.rels`: каждая цель существует в пакете (относительно каталога части; для `_rels/.rels` — от корня), тип отношения из разрешённого набора ниже, `TargetMode="External"` запрещён, `.rels` каждой части с отношениями присутствует; у каждого `slideN.xml` ровно одна связь `slideLayout`, при `notesSlide` — связь `notesSlide`; у notesSlide — связи `notesMaster` и обратная `slide` на свой `slideN.xml`; у notesMaster — `theme` (theme2); у мастера — `slideLayout` + `theme` (theme1); у layout — `slideMaster`; у presentation — каждый слайд, `slideMaster`, при наличии мастер заметок `notesMaster`, `presProps`, `viewProps`, `tableStyles`, `theme`;
  - число `p:sldId` = числу `ppt/slides/slide<i>.xml` (нумерация 1..N без пропусков), `p:sldId/@id >= 256`; notesSlide есть только для слайдов с notes (в `slideN.xml.rels`); если есть notesSlide → есть `ppt/notesMasters/notesMaster1.xml`, `p:notesMasterIdLst` и `ppt/theme/theme2.xml`; при отсутствии notes частей notesMaster/notesSlides/theme2 быть не должно (`invalid_notes`, `missing_part`);
  - запрещено: `a:hlinkClick`, `r:link`, `p:oleObj` → `forbidden_element`.
- Точный список частей (Follow-up 1). **Всегда:** `[Content_Types].xml`, `_rels/.rels`, `docProps/core.xml`, `docProps/app.xml`, `ppt/presentation.xml`, `ppt/_rels/presentation.xml.rels`, `ppt/presProps.xml`, `ppt/viewProps.xml`, `ppt/tableStyles.xml`, `ppt/theme/theme1.xml`, `ppt/slideMasters/slideMaster1.xml`, `ppt/slideMasters/_rels/slideMaster1.xml.rels`, `ppt/slideLayouts/slideLayout1.xml`, `ppt/slideLayouts/_rels/slideLayout1.xml.rels`, для каждого слайда `ppt/slides/slide<i>.xml` и `ppt/slides/_rels/slide<i>.xml.rels`. **Только при наличии хотя бы одного слайда с непустым `notes`:** `ppt/notesMasters/notesMaster1.xml`, `ppt/notesMasters/_rels/notesMaster1.xml.rels`, `ppt/theme/theme2.xml`, для каждого слайда с `notes` — `ppt/notesSlides/notesSlide<i>.xml` и `ppt/notesSlides/_rels/notesSlide<i>.xml.rels`; в `presentation.xml` добавляется `p:notesMasterIdLst`, в `presentation.xml.rels` — связь `notesMaster`, в `[Content_Types].xml` — Override для `notesMaster1.xml`, `theme2.xml`, каждого `notesSlide<i>.xml`.
- Порядок записей ZIP: `[Content_Types].xml`, `_rels/.rels`, `docProps/core.xml`, `docProps/app.xml`, `ppt/presentation.xml`, `ppt/_rels/presentation.xml.rels`, `ppt/presProps.xml`, `ppt/viewProps.xml`, `ppt/tableStyles.xml`, `ppt/theme/theme1.xml`, `ppt/slideMasters/slideMaster1.xml`, `ppt/slideMasters/_rels/slideMaster1.xml.rels`, `ppt/slideLayouts/slideLayout1.xml`, `ppt/slideLayouts/_rels/slideLayout1.xml.rels`, `ppt/slides/slide1.xml`, `ppt/slides/_rels/slide1.xml.rels`, …, затем notes-части: `ppt/notesMasters/notesMaster1.xml`, `ppt/notesMasters/_rels/notesMaster1.xml.rels`, `ppt/theme/theme2.xml`, `ppt/notesSlides/notesSlide<i>.xml`, `ppt/notesSlides/_rels/notesSlide<i>.xml.rels` (i по возрастанию).
- Типы отношений (`http://schemas.openxmlformats.org/officeDocument/2006/relationships/…`, если не указано иное): `officeDocument`, `extended-properties`, `slide`, `slideMaster`, `slideLayout`, `notesMaster`, `notesSlide`, `theme`, `presProps`, `viewProps`, `tableStyles`; из пакета `http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties` для core. Относительные `Target` (правила выше): package: `ppt/presentation.xml`, `docProps/core.xml`, `docProps/app.xml`; presentation: `slides/slide<i>.xml`, `slideMasters/slideMaster1.xml`, `notesMasters/notesMaster1.xml`, `presProps.xml`, `viewProps.xml`, `tableStyles.xml`, `theme/theme1.xml`; master: `../slideLayouts/slideLayout1.xml`, `../theme/theme1.xml`; layout: `../slideMasters/slideMaster1.xml`; slide: `../slideLayouts/slideLayout1.xml`, `../notesSlides/notesSlide<i>.xml`; notesSlide: `../notesMasters/notesMaster1.xml`, `slide<i>.xml`; notesMaster: `../theme/theme2.xml`.
- OOXML-константы: namespace `p=http://schemas.openxmlformats.org/presentationml/2006/main`, `a=http://schemas.openxmlformats.org/drawingml/2006/main`, `r=http://schemas.openxmlformats.org/officeDocument/2006/relationships`; типы `[Content_Types].xml` — ровно как в spec §5.4 (main+xml, slideMaster+xml, slideLayout+xml, slide+xml, notesMaster+xml, notesSlide+xml, theme+xml, presProps+xml, viewProps+xml, tableStyles+xml, core-properties+xml, extended-properties+xml; `Default Extension="rels"` и `Default Extension="xml"`).
- Оформление (spec §5.4): палитра `#2563EB` (акцент), `#111827` (текст), `#6B7280` (вторичный), `#F8FAFC` (карточки), `#E2E8F0` (рамки), `#FFFFFF`; поля 0.6"/0.5"; размеры шрифтов (в сотых пункта): title 2800 bold, lead 1800, основной текст 1600–1800, note 1100 вторичным. Каждый блок/пункт — отдельная текстовая рамка/фигура (`<p:sp>` с `<a:off x y>`/`<a:ext cx cy>` и `wrap="square"`), координаты не выходят за 12192000×6858000. `note` рисуется последним и **для всех `kind`** в нижней зоне слайда (`y` больше `y` всех блоков и `lead`); `notes` на слайд не выводятся. `group-intro`: вертикальная акцентная полоса слева, крупный заголовок, затем `lead`/блоки/`note` в том же порядке. `visual`: светлая карточка (`#F8FAFC` + рамка `#E2E8F0`) с подписью по центру. `stats`: до 4 карточек в ряд; `bars`: подпись — дорожка — значение, заполнение пропорционально `percent`; `steps`: акцентный кружок/квадрат с `num` и текст; `pros-cons`: две колонки-карточки. Экранирование текста: `& < >` (и кавычки в атрибутах), удаление нелегальных для XML 1.0 управляющих символов (`\u0000-\u0008`, `\u000B`, `\u000C`, `\u000E-\u001F`). Никаких `a:hlinkClick`, `r:link`, изображений, `p:oleObj`, макросов, полей.
- `writePptxAtomic(outPath, buffer)`: временный файл `${outPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}` в том же каталоге, `fs.writeFileSync(temp, buffer)`, `fs.renameSync(temp, outPath)`; при любой ошибке `fs.rmSync(temp, { force: true })` (игнорируя ошибки удаления) и проброс ошибки. Каталог не создаёт.

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs` для сборки/валидации/записи**

Добавить тестовые хелперы (без внешних зависимостей): `crc32(buf)`, `readZip(buffer)` (парсер EOCD/central directory/local headers с распаковкой `zlib.inflateRawSync` при method 8, возвращает `Map name → { data, method, crc }`), `makeZip(entries, { method = 0 } = {})` (store/deflate writer для мутаций), `validParts()` (собирает пакет из `buildPptx(plan)`, затем `readZip` → объект имя→Buffer для пересборки), `slideXml(parts, i)` / `notesXml(parts, i)`.

Тесты:
- `test('buildPptx: minimal plan yields valid package without notes parts', …)` — план из 2 слайдов без `notes`; `const buf = buildPptx(plan); assert.equal(buf[0], 0x50); assert.deepEqual(validatePptx(buf), {ok:true});` в `readZip(buf)` нет `ppt/notesSlides/*`, `ppt/notesMasters/*`, `ppt/theme/theme2.xml`, `p:notesMasterIdLst`; есть все «всегда»-части; в `presentation.xml` `sldSz` 12192000×6858000, `p:sldId` 2 шт., `p:defaultTextStyle`; в `app.xml` `<Slides>2</Slides>`; в `presentation.xml.rels` типы `slide`/`slideMaster`/`presProps`/`viewProps`/`tableStyles`/`theme`; `slide1.xml` содержит текст заголовка/блоков; нет `hlinkClick`/`oleObj`/`TargetMode="External"`; `validatePptx` принимает пакет, пересобранный `makeZip` в store (method 0).
- `test('buildPptx: notes only for slides with notes, note at bottom, presentation order', …)` — 2 слайда: `content` с `note` и `notes`, `group-intro` с `note` без `notes`; есть `notesSlide1.xml` и его rels (`notesMaster`, обратная `slide` на `../slides/slide1.xml`), нет `notesSlide2.xml`; `notesMaster1.xml` содержит `p:ph type="body"`, rel `../theme/theme2.xml`; `presentation.xml` содержит `p:notesMasterIdLst`, индексы элементов: `sldMasterIdLst < notesMasterIdLst < sldIdLst < sldSz < notesSz < defaultTextStyle` (Follow-up 2); текст `notes` есть в `notesSlide1.xml` и отсутствует в `slide1.xml`; текст `note` есть в `slide1.xml` и `slide2.xml`, и его `<a:off y="…">` больше максимального `y` текстовых рамок `lead`/блоков на обоих `kind`; `[Content_Types].xml` содержит Override для `notesMaster1.xml`, `theme2.xml`, `notesSlide1.xml`.
- `test('buildPptx: escapes xml text and strips illegal control characters', …)` — план с `title: 'A & B <x> "q" \'s\'\u0001\u000b'` и блоком `paragraph` с `&`; `validatePptx` ok; в `slide1.xml` есть `&amp;`, `&lt;`, `&gt;`, нет `\u0001`/`\u000b` и сырых `<x>`; после декодирования сущностей присутствуют все безопасные символы.
- `test('buildPptx: deterministic bytes', …)` — `assert.deepEqual(buildPptx(plan), buildPptx(plan))` (план с notes и всеми типами блоков).
- `test('buildPptx: invalid plan throws INVALID_PLAN', …)` — `assert.throws(() => buildPptx({version:2, slides:[]}), (e) => e instanceof PptxError && e.code === 'INVALID_PLAN')`.
- `test('buildPptx: oversized xml throws BUILD_FAILED before zip', …)` — план: 1 слайд, 30 блоков `bullets` по 50 пунктов, каждый пункт `'&'.repeat(2790)` (сериализованный JSON ≈ 4 190 620 байт ≤ 4 194 304; XML после экранирования ≈ 30×50×2790×5 = 20 925 000 + разметка > 20 971 520); `validatePlan(plan).ok === true`; `assert.throws(..., (e) => e instanceof PptxError && e.code === 'BUILD_FAILED')`.
- `test('validatePptx: rejects empty, non-zip, truncated and oversized buffers', …)` — `Buffer.alloc(0)`, `Buffer.from('not a zip')`, `valid.slice(0, valid.length - 12)` → `{ok:false, reason}`; `Buffer.alloc(20 * 1024 * 1024 + 1)` → `reason:'too_large'`.
- `test('validatePptx: rejects corrupted crc and malformed zip names', …)` — взять `makeZip` store-пакет и испортить байт данных одной записи (CRC не сойдётся) → `crc_mismatch`; `makeZip({...parts, '../evil.xml': Buffer.from('<x/>')})` → `invalid_zip`.
- `test('validatePptx: rejects missing parts and overrides', …)` — через `makeZip` из `validParts()`: удалить `[Content_Types].xml`; удалить `ppt/presentation.xml`; удалить `ppt/slides/slide1.xml`; удалить `ppt/slides/_rels/slide1.xml.rels`; убрать `<Override PartName="/ppt/slides/slide1.xml" …/>`; заменить тип Override слайда на неверный; удалить `Default Extension="rels"`. Каждый → `{ok:false}`.
- `test('validatePptx: rejects bad xml and missing required elements', …)` — мутации XML-строк: `presentation.xml` без `p:sldSz`; `sldSz` `cx="1000"`; без `p:defaultTextStyle`; без `p:notesSz`; переставить `p:sldIdLst` перед `p:sldMasterIdLst`; удалить `p:clrMap`/`p:sldLayoutIdLst`/`p:txStyles` из мастера; в `theme1.xml` убрать `a:theme/@name`, убрать слот `accent3`, убрать `a:ea` у `a:minorFont`, оставить 2 элемента в `a:lnStyleLst`; сломать XML (`</p:sld>` → `</p:sld`; сырой `&` в тексте; сырой `<` в тексте). Каждый → `{ok:false}`, `reason` строка.
- `test('validatePptx: rejects broken rels, external targets, notes links and forbidden elements', …)` — rels с целью на несуществующий файл; неверный тип отношения (slide → type `.../theme`); `<Relationship ... TargetMode="External" Target="https://example.com"/>`; число `sldId` на 1 больше, чем `slideN.xml`; `notesSlide1` без связи `notesMaster`; `notesSlide1` без обратной связи `slide`; `notesSlide1` без `notesMaster1.xml` (и без `p:notesMasterIdLst`); добавить `<a:hlinkClick/>` в `slide1.xml`; добавить `<p:oleObj/>` в `slide1.xml`. Каждый → `{ok:false}`.
- `test('writePptxAtomic: writes file and leaves no temp files', …)` — temp-каталог, записать `buildPptx(plan)`, файл совпадает, в каталоге ровно один файл; повторная запись перезаписывает.
- `test('writePptxAtomic: directory target fails, preserves target and removes temp', …)` `[Review Focus 4]` — `outPath` — существующий каталог: `assert.throws(() => writePptxAtomic(outPath, buf))`, каталог на месте, в родителе нет файлов с именем `path.basename(outPath) + '.tmp-'`; затем каталог `chmod 0555` с лежащим в нём файлом-целью: `writePptxAtomic(fileInReadonlyDir, buf)` бросает, прежний файл не изменился, временных файлов нет (в `finally` вернуть права).

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — `buildPptx is not a function` / `Cannot find module`.

- [ ] **Step 3: Реализовать ZIP-writer/reader, XML-сканер, OOXML-шаблоны и `writePptxAtomic` в `pptx.cjs`**

Рекомендуемая декомпозиция внутри файла: `crc32` + `buildZip(entries)`; `parseZip(buffer)` (для `validatePptx`, возвращает `{ok, entries}` или `{ok:false, reason}`); `escapeXmlText`/`escapeXmlAttr`/`sanitizeXmlString`; `buildXmlTree(xml)`; функции-генераторы XML-частей (`buildPresentationXml`, `buildContentTypes`, `buildRels`, `buildThemeXml`, `buildSlideMasterXml`, `buildSlideLayoutXml`, `buildNotesMasterXml`, `buildSlideXml`, `buildNotesSlideXml`, `buildCoreXml`, `buildAppXml`, `buildPropsXml`) и `validatePptx` с проверками по списку выше. Слайд-раскладка: курсор `y` сверху вниз (title → lead → блоки), `note` в нижней зоне; высоты рамок вычисляются из числа строк с запасом, чтобы `y+cy` не превышал высоту слайда (при переполнении уменьшать межстрочный шаг/кегль в пределах 12pt, но не выходить за границы). `buildPptx` экспортируется вместе с `validatePptx`, `writePptxAtomic`.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: build and validate pptx packages with built-in zip writer"
```

---

### Task 3: CLI `export-pptx.cjs` (`plan` / `build` / `check`)

**Files:**
- Create: `guide/skills/slides/scripts/export-pptx.cjs`
- Test: `guide/skills/slides/scripts/export-pptx.test.cjs`

**Interfaces:**
- Consumes: `./pptx.cjs` (`PptxError`, `deckHtmlToPlan`, `validatePlan`, `buildPptx`, `validatePptx`, `writePptxAtomic`).
- CLI-контракт (spec §5.5):
  - `node export-pptx.cjs plan --deck <html> --out <json>` → читает колоду (`READ_ERROR`), `deckHtmlToPlan` (`INVALID_DECK`), атомарно пишет JSON `JSON.stringify(plan, null, 2) + '\n'` (`WRITE_ERROR`), stdout `{"ok":true,"out":"<out>","slides":N}`, exit 0.
  - `node export-pptx.cjs build --plan <json> --out <pptx>` → читает план (`READ_ERROR`), `JSON.parse` + `validatePlan` (`INVALID_PLAN`), `buildPptx` (`INVALID_PLAN`/`BUILD_FAILED`), `writePptxAtomic` (`WRITE_ERROR`), stdout `{"ok":true,"out":"<out>","slides":N}`, exit 0.
  - `node export-pptx.cjs check --file <pptx>` → читает файл (`READ_ERROR`), `validatePptx` (`INVALID_PPTX`), stdout `{"ok":true}`, exit 0.
  - Ошибки: только `stderr` одной строкой `{"error":"<CODE>"}` + `\n`, `process.exitCode = 1`, `stdout` пуст. Коды: `USAGE`, `READ_ERROR`, `INVALID_DECK`, `INVALID_PLAN`, `WRITE_ERROR`, `INVALID_PPTX`, `BUILD_FAILED`. `BUILD_FAILED` — только CLI-код переполнения 20 МБ (в HTTP его нет, см. Task 8). Неизвестная команда/флаг/нехватка аргумента/лишний аргумент → `USAGE`.
  - Парсер argv: `args = process.argv.slice(2)`; `command = args[0]`; пары `--key value` (порядок ключей любой; flag без значения, повтор ключа, нечётное число аргументов → `USAGE`); допустимые наборы: `plan: {--deck, --out}`, `build: {--plan, --out}`, `check: {--file}` — ровно эти ключи.
  - Никаких сетевых вызовов, дочерних процессов и внешних зависимостей; `require` только `node:fs`, `node:path`, `node:crypto`, `./pptx.cjs`.
  - Атомарная запись JSON плана в CLI: temp `${out}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}` в каталоге `out`, `writeFileSync`, `renameSync`; при ошибке удалить temp и выдать `WRITE_ERROR`. Каталог не создавать.
  - `main(argv)` возвращает код выхода или вызывает `process.exitCode = code`; запускать при `require.main === module`. `module.exports = { main }` (для возможных unit-проверок; тесты гоняют процесс).

- [ ] **Step 1: Написать падающие тесты `export-pptx.test.cjs`**

Каркас: `spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' })`; `makeTmp()` с `fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-cli-'))` и уборкой в `after`; валидная колода из 2 секций (content + group-intro) с числом, списком и notes-кандидатом.

```js
function runCli(args) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}
```

Тесты:
- `test('plan: valid deck writes atomic json plan and prints result', …)` — exit 0, `stderr === ''`, `JSON.parse(stdout)` deepEqual `{ok:true, out: outPath, slides: 2}`, файл на диске — валидный JSON, `JSON.parse` deepEqual `deckHtmlToPlan(deckText)`, в каталоге только `deck.html` и `plan.json` (никаких `.tmp-`).
- `test('plan: missing deck, invalid deck and bad args', …)` — отсутствующий deck → `{error:'READ_ERROR'}` exit 1, stdout `''`; колода `<section><script>alert(1)</script></section>` → `INVALID_DECK`; нет `--deck`; лишний `--x 1`; неизвестная команда `nope`; повтор `--deck`; `--out` без значения → все `USAGE`; при ошибках файл `out` не создан; временных файлов нет.
- `test('plan: write error when out directory is missing', …)` — существующая колода, `--out <tmp>/missing-dir/plan.json` → `{error:'WRITE_ERROR'}` exit 1, stdout `''`, каталог `missing-dir` не создан.
- `test('plan/build/check: paths with spaces and Cyrillic', …)` `[Review Focus 3]` — `dir = path.join(makeTmp(), 'папка с пробелом')`, `mkdirSync`; `deckPath` = `Колода дня.html`, `planPath` = `план презентации.json`, `outPath` = `готовая презентация.pptx`; прогнать `plan` → `build` → `check`: все exit 0, `stderr === ''`, `outPath` валиден (`validatePptx`/`check`).
- `test('build: valid plan builds pptx, output is valid', …)` — собрать план командой `plan` из теста (или `JSON.stringify`), затем `build`: exit 0, stdout `{ok:true, out: outPath, slides: 2}`, файл существует, `validatePptx(fs.readFileSync(outPath)).ok === true`; в каталоге нет `.tmp-`.
- `test('build: missing plan, broken json and invalid plan', …)` — отсутствующий файл → `READ_ERROR`; `'{broken'` → `INVALID_PLAN`; `{"version":9,"slides":[]}` → `INVALID_PLAN`; выходной файл не создан.
- `test('build: out path is a directory -> WRITE_ERROR without temp files', …)` `[Review Focus 4]` — `outPath = mkdirSync(path.join(tmp, 'out.pptx'))` (каталог); корректный план; exit 1, stderr `{"error":"WRITE_ERROR"}`, каталог существует, в родителе нет файлов с префиксом `out.pptx.tmp-` и посторонних файлов.
- `test('build: oversized plan -> BUILD_FAILED and existing target intact', …)` — `outPath` заранее существует с содержимым `'OLD-BYTES'`; план-файл записать напрямую (1 слайд, 30 блоков `bullets` по 50 пунктов `'&'.repeat(2790)`, как в Task 2); `build` → exit 1, stderr `{"error":"BUILD_FAILED"}`, stdout `''`, содержимое `outPath` равно `'OLD-BYTES'`, временных файлов нет.
- `test('check: valid pptx ok, broken or missing file fails', …)` — валидный `.pptx` из `build` → exit 0, stdout `{"ok":true}`, stderr `''`; файл `'garbage'` → `INVALID_PPTX` exit 1; отсутствующий → `READ_ERROR` exit 1; недопустимые аргументы (`check --file a --x b`, `check`) → `USAGE`.

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/export-pptx.test.cjs`
Expected: FAIL — `Cannot find module '…/export-pptx.cjs'` (spawn вернёт код 1 без JSON).

- [ ] **Step 3: Реализовать `export-pptx.cjs`**

Функции: `parseArgs(args)` → `{command, options}` или `null`; `fail(code)` (пишет `JSON.stringify({error: code}) + '\n'` в `process.stderr`, ставит `process.exitCode = 1`, возвращает 1); `readFileSafe(p)`; `writeJsonAtomic(p, data)`; `runPlan(opts)`, `runBuild(opts)`, `runCheck(opts)`, `main`. В `runPlan` исключения `deckHtmlToPlan` с `err.code === 'INVALID_DECK'` → `INVALID_DECK`, остальные ошибки чтения → `READ_ERROR`; ошибка записи/temp → `WRITE_ERROR`. В `runBuild`: `JSON.parse` try/catch → `INVALID_PLAN`; `validatePlan` false → `INVALID_PLAN`; `PptxError` с `code` `INVALID_PLAN`/`BUILD_FAILED` пробрасывается как код; `writePptxAtomic` исключение → `WRITE_ERROR`. В `runCheck`: `validatePptx` false → `INVALID_PPTX`. В `main` ловить неожиданные исключения и возвращать `USAGE` (без стека и сырых сообщений).

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/export-pptx.test.cjs scripts/pptx.test.cjs && node --check scripts/export-pptx.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/export-pptx.cjs guide/skills/slides/scripts/export-pptx.test.cjs
git commit -m "feat: add export-pptx cli for plan, build and check"
```

---

### Task 4: `server.cjs` — поток экспорта, `POST`/`GET /api/sessions/<id>/pptx`, fallback

**Files:**
- Modify: `guide/skills/slides/scripts/server.cjs`
- Test: `guide/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes: `./pptx.cjs` (`deckHtmlToPlan`, `validatePlan`, `planPreservesDraft`, `buildPptx`, `validatePptx`, `writePptxAtomic`), `validateDeckHtml` из `./qa.cjs`, существующие `readPostJson`, `sendJson`, `sendApiError`, `sendResponse`, `safeLog`, `resolveSessionTarget`, `resolveDeckTarget`, `isSessionActive`, `killChildGroup`, `parsePositiveNumberEnv`.
- Константы:
  - `API_PPTX_PATH = /^\/api\/sessions\/([^/]+)\/pptx$/`
  - `DEFAULT_EXPORT_TIMEOUT_MS = 180000`, `EXPORT_MAX_BUFFER_BYTES = 2 * 1024 * 1024` (сумма байт stdout+stderr), `MAX_EXPORT_PLAN_BYTES = 4 * 1024 * 1024`, `EXPORT_ACTIVE_RELEASE_WAIT_MS = 2000`, `EXPORT_ACTIVE_RELEASE_POLL_MS = 50`.
  - `PPTX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'`, `PPTX_NOT_READY_MESSAGE = 'Презентация ещё не собрана'`.
  - `EXPORT_ERROR_MESSAGES` (фиксированные русские строки): `SESSION_NOT_FOUND: 'Сессия не найдена'`, `NO_PROJECT: 'Не удалось определить корень проекта'`, `NOT_FOUND: 'Колода для этой сессии не найдена'`, `INVALID_DECK: 'Колода не прошла проверку'`, `BUSY: 'Уже идёт экспорт или генерация слайдов — дождитесь завершения'`, `SESSION_BUSY: 'Сессия занята другим запросом — повторите после завершения'`, `EXPORT_FAILED: 'Не удалось экспортировать презентацию'`, `INVALID_PPTX: 'Собранная презентация не прошла проверку'`. `exportErrorMessage(code)` → строка или `EXPORT_ERROR_MESSAGES.EXPORT_FAILED`.
- `state` в `main()`: добавить поля `exportBusy: false, exportChild: null, exportDeckId: null`.
- `buildExportPrompt({ deckPath, planPath, outPath, scriptPath, skillPath })` → строка **дословно** по spec §5.8 (блок `text`), подставляются переданные пути; фиксированные строки-якоря для fake opencode: `Файл колоды: <deckPath>`, `Черновой план презентации: <planPath>`, `Готовый файл: <outPath>`, `node "<scriptPath>" build --plan "<planPath>" --out "<outPath>"`, `node "<scriptPath>" check --file "<outPath>"`, `Правила формата плана и экспорта смотри в <skillPath>.`.
- `runExportAi(state, sessionId, target, paths)` → `Promise<{ ok: boolean, reason: 'exit'|'timeout'|'buffer'|'spawn' }>`:
  - `paths = { deckPath, planPath, outPath, scriptPath, skillPath }`; `scriptPath = path.join(__dirname, 'export-pptx.cjs')`, `skillPath = path.join(__dirname, '..', 'SKILL.md')`.
  - `spawn(state.opencodeBin || process.env.SLIDES_QA_OPENCODE_BIN || 'opencode', ['run','--session',sessionId,'--format','json','--auto',prompt], { cwd: target.root, env: { ...process.env }, detached: true, stdio: ['ignore','pipe','pipe'] })`; `state.exportChild = child`.
  - Таймаут `SLIDES_EXPORT_TIMEOUT_MS` (default `DEFAULT_EXPORT_TIMEOUT_MS`); при таймауте/превышении `EXPORT_MAX_BUFFER_BYTES` (два потока суммарно) — `killChildGroup(child)` и одноразовый `settle({ok:false, reason:'timeout'|'buffer'})`; `error`/throw/отсутствие потоков → `settle({ok:false, reason:'spawn'})`; `close(code, signal)` → `ok: code === 0 && !signal`, иначе `reason:'exit'`. `settled`-флаг защищает от повторного/позднего `close`/`error`; `cleanup` очищает таймер и `state.exportChild` (только если это тот же child). Вывод процесса не логируется и не возвращается.
- `readExportPlan(planPath)` → `{ok:true, plan}` | `{ok:false, reason}`: `plan_read_error` (файл не читается/не файл), `plan_too_large` (`stat.size > 4 МБ` или `Buffer.byteLength > 4 МБ`), `invalid_plan` (`JSON.parse` или `validatePlan` не ok).
- `writePlanAtomic(planPath, text)` — temp `${planPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}` в каталоге `planPath`, `fs.writeFileSync(temp, text, 'utf8')`, `fs.renameSync(temp, planPath)`, при ошибке удалить temp и бросить; `mkdirSync(path.dirname(planPath), { recursive: true })` до записи (ошибка → EXPORT_FAILED).
- `finalizePptx(outPath, plan)` → `{ok:true}` | `{ok:false, code:'EXPORT_FAILED'|'INVALID_PPTX'}`: `pptx.buildPptx(plan)` (любая ошибка → `EXPORT_FAILED`), `pptx.validatePptx(buffer)` (не ok → `INVALID_PPTX`), `pptx.writePptxAtomic(outPath, buffer)` (ошибка → `EXPORT_FAILED`). Ничего не бросает.
- `readDeckForExport(deckPath)` → `{ok:true, html}` | `{ok:false, code:'NOT_FOUND'|'INVALID_DECK'}`: `statSync`/`readFileSync('utf8')` ошибка/не файл → `NOT_FOUND`; `validateDeckHtml(html)` не ok → `INVALID_DECK`.
- `exportDeck(state, sessionId, target, html)` → `{ok:true, fallback:boolean}` | `{ok:false, status:502, code:'EXPORT_FAILED'|'INVALID_PPTX'}` (всегда оборачивать в `try/finally`, где снимаются флаги Task 5; в Task 4 — базово без флагов, но структурой под них):
  1. `slidesDir = path.dirname(target.deckPath)`, `planPath = path.join(slidesDir, `${sessionId}.pptx.plan.json`)`, `outPath = path.join(slidesDir, `${sessionId}.pptx`)`.
  2. Удалить прежний `outPath`: `fs.unlinkSync`; `ENOENT` игнорировать; другая ошибка (например, каталог) → `{ok:false, status:502, code:'EXPORT_FAILED'}` **без запуска ИИ**.
  3. `draftPlan = pptx.deckHtmlToPlan(html)`; ошибка → `EXPORT_FAILED`. `mkdirSync(slidesDir, {recursive:true})`, `writePlanAtomic(planPath, JSON.stringify(draftPlan, null, 2) + '\n')`; ошибка → `EXPORT_FAILED` **без запуска ИИ** (temp удалён, `outPath` уже удалён).
  4. `ai = await runExportAi(...)`. Решение о плане: `accepted = draftPlan`, `fallback = true`, `fallbackReason = null`. Если `ai.ok`: `candidate = readExportPlan(planPath)`; если `!candidate.ok` → `fallbackReason = candidate.reason`; иначе `preserves = pptx.planPreservesDraft(draftPlan, candidate.plan)`; если `preserves.ok` → `accepted = candidate.plan; fallback = false`; иначе `fallbackReason = 'content_changed'`. Если `!ai.ok` → `fallbackReason = ai.reason === 'timeout' ? 'ai_timeout' : ai.reason === 'buffer' ? 'ai_buffer' : 'ai_failed'`. (Если процесс ИИ упал/таймаутнул — план ИИ не принимается, даже если файл плана изменился.)
  5. Перед финальной сборкой удалить любой `outPath`, появившийся от ИИ: `fs.unlinkSync(outPath)`, `ENOENT` игнорировать; другая ошибка → `{ok:false, status:502, code:'EXPORT_FAILED'}`.
  6. `final = finalizePptx(outPath, accepted)`. Если `!final.ok && !fallback`: `fallback = true; fallbackReason = 'ai_build_failed'; accepted = draftPlan; final = finalizePptx(outPath, draftPlan)`. Если `!final.ok`: `safeLog('export failed deck=' + sessionId + ' code=' + final.code)`; вернуть `{ok:false, status:502, code:final.code}`.
  7. Если `fallback`: `safeLog('export fallback deck=' + sessionId + ' reason=' + fallbackReason)`. Вернуть `{ok:true, fallback}`.
- Маршруты в `handleApiRequest` (добавить ветку `API_PPTX_PATH` до/после существующих; порядок внутри ветки):
  - `const id = decodeSegment(match[1])`.
  - `GET` → `handlePptxDownload(state, res, id)`:
    - невалидный `id` → `sendApiError(res, 404, 'NOT_FOUND', PPTX_NOT_READY_MESSAGE)`.
    - `const target = await resolveDeckTarget(state, id)`; `pptxPath = path.join(path.dirname(target.path), `${id}.pptx`)`; `statSync`/`isFile`/размер ≤ 20 МБ/`readFileSync`/`pptx.validatePptx(buffer).ok` — при любом отказе `404 NOT_FOUND` с `PPTX_NOT_READY_MESSAGE`.
    - успех: `sendResponse(res, 200, PPTX_CONTENT_TYPE, buffer, { 'Content-Disposition': `attachment; filename="${id}.pptx"`, 'X-Content-Type-Options': 'nosniff' })` (`Cache-Control: no-store` и `Content-Length` уже ставит `sendResponse`).
  - `POST` → `readPostJson(req, res, state)`; `null` → выход; невалидный `id` → `404 SESSION_NOT_FOUND`; `resolveSessionTarget(state, id)` → при `!ok` `sendApiError(res, target.status, target.code, exportErrorMessage(target.code))`; `readDeckForExport(target.deckPath)` → при `!ok` `sendApiError(res, 404|409, code, exportErrorMessage(code))`; иначе `result = await exportDeck(state, id, target, deck.html)`; успех → `sendJson(res, 200, { ok: true, session_id: id, fallback: result.fallback })`; ошибка → `sendApiError(res, 502, result.code, exportErrorMessage(result.code))`; логи: `export succeeded deck=<id> fallback=<bool>` / `export failed deck=<id> code=<code>`.
  - Любой другой метод → `sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Метод не разрешён', { Allow: 'GET, POST' })`.
  - Запрет запуска второго экспорта/генерации, `SESSION_BUSY`, `/state`, `undo/questions` guard, таймаут active-map, idle/shutdown — Task 5.
- `module.exports` в `server.cjs` не расширять (`createDeckWatcher` остаётся).

- [ ] **Step 1: Расширить fake OpenCode и написать падающие HTTP-тесты**

В `FAKE_OPENCODE` (ветка `args[0] === 'run'`, после записи `run.args.json`/`run.prompt` и до legacy-`editMode`): определить экспортный промпт по наличию строки `'Черновой план презентации: '`. Если это экспорт-промпт:
- извлечь `deckFile`, `planFile`, `outFile` из строк `Файл колоды: `, `Черновой план презентации: `, `Готовый файл: `; `scriptFile` — первое совпадение `/\"([^\"]*export-pptx\\.cjs)\"/` в промпте; `skillPath` — строка после `Правила формата плана и экспорта смотри в ` до конца строки;
- записать `export.args.json` = `{ args, cwd }` (или те же `run.args.json`), `run.prompt` уже пишется;
- `mode = readControl('export.mode')`; `edit = readControl('export.edit')`;
- `mode === 'error'` → `cleanup(); process.exit(1)`; `mode === 'hang'` → `setTimeout(() => { cleanup(); process.exit(0); }, 5000)`; `mode === 'spam'` → записать 3 МБ `'X'` в stdout и завершиться 0;
- иначе при `edit`: прочитать `planFile` JSON (если не `bad-json`), изменить: `notes` — каждому слайду `notes = 'Заметки ИИ'`; `split` — первый слайд разбить на два последовательных (первый: title/lead/note + первый блок, второй: title/lead/note + остальные блоки, обоим `notes: 'Заметки ИИ'`; пустой `blocks` допустим), вставить оба вместо первого; `drop` — удалить первый слайд; `reorder` — поменять первые два слайда местами; `lose-number` — в JSON-строке плана заменить первое вхождение `18` на `19`; `bad-json` — записать `{broken`; `invalid-schema` — записать `{"version":1,"slides":[]}`; `recreate` — `execFileSync(process.execPath, [scriptFile, 'plan', '--deck', deckFile, '--out', planFile])`; иначе — записать изменённый JSON обратно в `planFile`;
- `mode === 'bad-plan-and-pptx'` — записать `{broken` в `planFile` и `'not-a-zip'` в `outFile`, exit 0; иначе запустить `execFileSync(process.execPath, [scriptFile, 'build', '--plan', planFile, '--out', outFile])` (игнорировать ошибку выхода), затем `execFileSync(process.execPath, [scriptFile, 'check', '--file', outFile])` (ошибку игнорировать); при `mode === 'bad-pptx'` после build записать `'not-a-zip'` в `outFile`; при `mode === 'mkdir-out'` после build/check удалить `outFile` и `mkdirSync(outFile)`; `finish()` (существующий выход 0);
- `readActive()` в fake: если задан env `FAKE_ACTIVE_TTL_MS`, при чтении отфильтровать записи с `expiresAt <= Date.now()` (поле `expiresAt` пишется в active при старте run как `Date.now() + Number(env)`); без env поведение прежнее.

Хелперы тестов (в `server.test.cjs`, рядом с `httpRequest`):
- `httpRequestBuffer(port, reqPath, options)` — копия `httpRequest`, собирает тело массивом Buffer и возвращает `{status, headers, body: Buffer.concat(chunks)}`.
- `zipEntryNames(buffer)`/`readZipEntry(buffer, name)` — минимальный парсер EOCD/central directory/local header + `zlib.inflateRawSync` (импортировать `node:zlib` и `./pptx.cjs`); нужны для проверки notes/слайдов в скачанном `.pptx`.
- Константа `DECK_EXPORT = '<section><h2>Итоги 2026</h2><p class="lead">Рост 18%</p><p>Планы 2027</p><p class="note">Источник</p></section>\n<section><h2>Бюджет</h2><ul><li>10 млн</li><li>20 млн</li></ul></section>\n'`.
- `waitForRunLog(ws, count)` — опционально; `fs.existsSync(path.join(ws.stateDir, 'run.log'))` после ответа.

Тесты:
- `test('POST /pptx: success accepts AI plan, includes notes and self-contained prompt', …)` — ws с `decks: {a: DECK_EXPORT}`, `setControl(ws, 'export.edit', 'notes')`; `postJson(port, '/api/sessions/a/pptx', {})` → 200, deepEqual `{ok:true, session_id:'a', fallback:false}`; `.slides/a.pptx` существует, `validatePptx(fs.readFileSync(...))` ok, `zipEntryNames` содержит `ppt/notesSlides/notesSlide1.xml`, `readZipEntry(buf,'ppt/notesSlides/notesSlide1.xml').includes('Заметки ИИ')`; `.slides/a.pptx.plan.json` валиден; `.slides/a.html` не изменён; `run.prompt` содержит пути колоды/плана/выхода/скрипта, `SKILL.md`, `slide-pptx`, `subagent`, `export-pptx.cjs`, `Не редактируй файл колоды .html`, `Правила переработки плана`; `run.args.json.args` = `['run','--session','a','--format','json','--auto', prompt]` (без `--agent`), `cwd === ws.root`.
- `test('POST /pptx: AI error fallback replaces stale file with fresh deck content (CRITICAL)', …)` — `DECK_EXPORT`, заранее записать `.slides/a.pptx` валидным `buildPptx(deckHtmlToPlan('<section><h2>Старое</h2></section>'))`; `setControl(ws,'export.mode','error')`; POST → 200 `{ok:true, session_id:'a', fallback:true}`; `run.log` содержит `a`; новый `.slides/a.pptx` валиден, `readZipEntry(slide1.xml)` содержит `'Итоги 2026'` и не содержит `'Старое'`; в `server.stderr` есть `export fallback deck=a reason=ai_failed`, нет `FAKE_RAW_STDERR` и сырого промпта.
- `test('POST /pptx: rejects invalid or content-changing AI plans with fallback', …)` — для каждого `edit` из `['bad-json','invalid-schema','drop','reorder','lose-number']` отдельный ws: POST → 200 `fallback:true`; `.pptx` валиден; `slide1.xml` содержит `'Итоги 2026'`; `stderr` содержит `export fallback deck=a reason=` (`content_changed` для drop/reorder/lose-number, `invalid_plan` для bad-json/invalid-schema), без сырых данных.
- `test('POST /pptx: accepts valid split plan and server rebuilds AI-written pptx', …)` — ws1 `edit=split`: POST → 200 `fallback:false`; `zipEntryNames` содержит `slide1.xml`, `slide2.xml`, `slide3.xml`, `notesSlide1.xml`, `notesSlide2.xml`; `slide3.xml` — второй исходный слайд; ws2 `edit=notes`, `mode=bad-pptx`: AI пишет `not-a-zip` в `outPath`, POST → 200 `fallback:false`, итоговый `.pptx` валиден (`validatePptx ok`) и содержит `Заметки ИИ` (сервер пересобрал из принятого плана, файл ИИ перезаписан).
- `test('POST /pptx: AI recreating draft via plan command yields fallback false', …)` (Follow-up 4) — `edit=recreate`: POST → 200 `fallback:false`; `.pptx` валиден, `slide1.xml` содержит `'Итоги 2026'`.
- `test('POST /pptx: 502 EXPORT_FAILED for outPath directory and planPath directory, AI not started', …)` `[Review Focus 4]` — кейс 1: `.slides/a.pptx` — непустой каталог; POST → 502 `{code:'EXPORT_FAILED', error:'Не удалось экспортировать презентацию'}`; `run.log` отсутствует/пуст; каталог на месте; в `.slides` нет `.tmp-`. Кейс 2 (новый ws): `.slides/a.pptx.plan.json` — каталог; заранее создан старый `.slides/a.pptx`; POST → 502 `EXPORT_FAILED`; `run.log` отсутствует; старый `a.pptx` удалён; `.slides/a.pptx.plan.json` остался каталогом; temp-файлов нет.
- `test('POST /pptx: 502 EXPORT_FAILED when final write fails, 502 INVALID_PPTX when validation fails', …)` — ws1 `export.mode=mkdir-out` → 502 `{code:'EXPORT_FAILED'}`; temp-файлов нет; AI-директория `outPath` осталась (удалить её нельзя — фиксируется поведение). ws2: тест пишет в tmp preload-файл, патчащий `Module._load` для `./pptx.cjs` из `server.cjs` (заменяет только `validatePptx` на `() => ({ok:false, reason:'forced'})` при env `FAKE_FORCE_INVALID_PPTX=1`), спавнит сервер с `NODE_OPTIONS='--require <preload>'`, `FAKE_FORCE_INVALID_PPTX='1'`, `export.edit=notes`; POST → 502 `{code:'INVALID_PPTX', error:'Собранная презентация не прошла проверку'}`; `.slides/a.pptx` отсутствует (файл ИИ удалён/не записан); temp-файлов нет.
- `test('POST /pptx: bad request, missing deck, invalid deck, session errors', …)` — invalid JSON body `'{'` → 400 `BAD_REQUEST`; `Content-Type: text/plain` → 400 `BAD_REQUEST`; чужой Origin → 403 `FORBIDDEN`; тело > 64 КБ → 413 `PAYLOAD_TOO_LARGE`; нет колоды → 404 `NOT_FOUND`; колода `<section><script>x</script></section>` → 409 `INVALID_DECK`; `FAKE_MISSING_SESSION='zzz'` и POST для `zzz` → 404 `SESSION_NOT_FOUND`; `NO_PROJECT` — как в существующих тестах генерации (сессия без projectID/канонического корня) → 409 `NO_PROJECT`; невалидный id `%20` → 404 `SESSION_NOT_FOUND`.
- `test('GET /pptx: downloads built pptx with required headers and errors', …)` — после успешного POST (или прямым `buildPptx` + записью `.slides/a.pptx`): `httpRequestBuffer(port, '/api/sessions/a/pptx')` → 200; headers: `content-type` = `PPTX_CONTENT_TYPE`, `content-disposition` = `attachment; filename="a.pptx"`, `content-length` = `String(bytes.length)`, `cache-control` = `no-store`, `x-content-type-options` = `nosniff`; тело побайтово равно файлу; без файла → 404 `{error:'Презентация ещё не собрана', code:'NOT_FOUND'}`; файл `'garbage'` → 404 `NOT_FOUND`; `PUT` → 405 `METHOD_NOT_ALLOWED` + `Allow: GET, POST`; `GET /api/sessions/%20/pptx` → 404 `NOT_FOUND`.

- [ ] **Step 2: Запустить новые тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs`
Expected: новые тесты FAIL (`POST /pptx` → 404 `NOT_FOUND`/нет `.pptx`).

- [ ] **Step 3: Реализовать поток экспорта и маршруты в `server.cjs`**

Добавить константы/функции по `Interfaces`; подключить `const pptx = require('./pptx.cjs')` вверху; расширить `state` полями экспорта; ветку `API_PPTX_PATH` в `handleApiRequest`. В `main()` (Task 5) добавить учёт экспорта в idle/shutdown; в Task 4 достаточно `runExportAi`/`exportDeck`/`handlePptxDownload` и маршрутов.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs scripts/pptx.test.cjs scripts/export-pptx.test.cjs && node --check scripts/server.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/server.cjs guide/skills/slides/scripts/server.test.cjs
git commit -m "feat: add server pptx export flow with ai plan validation and fallback"
```

---

### Task 5: `server.cjs` — занятость, гонки, `/state`, active-map, idle и shutdown

**Files:**
- Modify: `guide/skills/slides/scripts/server.cjs`
- Test: `guide/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- `state.exportBusy` / `state.exportDeckId`: выставляются в начале `POST /pptx` (`state.exportBusy = true; state.exportDeckId = id;`) **до** `await resolveSessionTarget` и снимаются в `finally` (`exportBusy = false; exportDeckId = null; exportChild = null`); `state.exportChild` ведёт `runExportAi` (уже из Task 4).
- `POST /pptx` проверки после id и до удаления `outPath`/запуска ИИ:
  1. `if (state.exportBusy || state.exportChild || state.generationBusy || state.generationChild)` → `409 BUSY` (`exportErrorMessage('BUSY')`); лог `export rejected deck=<id> code=BUSY`.
  2. `resolveSessionTarget` → `SESSION_NOT_FOUND`/`NO_PROJECT`; `readDeckForExport` → `NOT_FOUND`/`INVALID_DECK`.
  3. `if (await isSessionActive(state, id))` → `409 SESSION_BUSY` (`exportErrorMessage('SESSION_BUSY')`).
  4. `const qaUi = state.qa.getStateForUi(id); if (qaUi.running && qaUi.running.deck === id)` → `409 SESSION_BUSY`.
- `POST .../slides` (генерация): добавить отказ `409 BUSY` (`generateErrorMessage('BUSY')`), если `state.exportBusy || state.exportChild` (до существующей проверки generation-флагов или вместе с ней).
- `POST .../questions`: после валидации id и до `state.qa.ask(...)` (после `resolveDeckTarget` или до — главное до `ask`): `if (state.exportDeckId === id) { sendApiError(res, 409, 'SESSION_BUSY', exportErrorMessage('SESSION_BUSY')); return; }`.
- `POST .../undo-slide`: после валидации id и **до** вызова `state.qa.undo(...)`: `if (state.exportDeckId === id) { sendApiError(res, 409, 'SESSION_BUSY', exportErrorMessage('SESSION_BUSY')); return; }`.
- `GET .../state`: `const uiState = state.qa.getStateForUi(id); if (state.exportDeckId === id) uiState.session.busy = true; sendJson(res, 200, uiState);`.
- Ожидание снятия active-map после `killChildGroup` (таймаут/переполнение): функция `waitForExportRelease(state, sessionId)`:
  - лимит `Math.min(parsePositiveNumberEnv('SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS', EXPORT_ACTIVE_RELEASE_WAIT_MS), EXPORT_ACTIVE_RELEASE_WAIT_MS)` (дефолт и потолок 2000 мс, env нужен для тестов), шаг `EXPORT_ACTIVE_RELEASE_POLL_MS = 50`; цикл `while (Date.now() < deadline) { if (!(await isSessionActive(state, sessionId))) return; await sleep(50 мс); }` (ошибки `isSessionActive` уже трактуются как `false`).
  - вызывать в `exportDeck` после `runExportAi`, если `ai.reason === 'timeout' || ai.reason === 'buffer'` (к моменту ожидания `state.exportChild` уже снят `cleanup`), **до** финальной сборки/ответа.
- Idle-timer (`main()`): в проверке перед `shutdown()` добавить `if (state.exportChild) return; if (state.exportBusy) return;` (рядом с generation-проверками).
- Shutdown (`main()`): перед `state.qa.shutdown()` добавить `if (state.exportChild) { killChildGroup(state.exportChild); state.exportChild = null; }`; временные файлы не создаются после shutdown (все записи атомарны и уже завершены/удалены в `finally`).
- Fake OpenCode (тест): поддержать `export.delay` (мс, до `finish()` в экспортной ветке) и `FAKE_ACTIVE_TTL_MS` (поле `expiresAt` в active-записи и фильтрация в `readActive`). Эти правки добавить в тот же шаг тестов, если ещё не сделаны в Task 4.

- [ ] **Step 1: Написать падающие тесты `server.test.cjs`**

- `test('POST /pptx: second export and generation rejected with BUSY during export', …)` — `setControl(ws, 'export.delay', '400')`; запустить `const first = postJson(port, '/api/sessions/a/pptx', {});` без await; дождаться `pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'run.pid')))`; `POST /pptx` для `a` → 409 `{code:'BUSY'}`; `POST /slides` `{}` для `a` → 409 `{code:'BUSY'}`; `await first` → 200.
- `test('POST /pptx: SESSION_BUSY on active session and on active chat question', …)` — кейс 1: `active.json` = `{"a":{"type":"running"}}`; POST `/pptx` → 409 `{code:'SESSION_BUSY'}`; `run.log` не существует; `.slides/a.pptx.plan.json` не создан; очистить `active.json` `{}` → POST → 200. Кейс 2 (новый ws): `setControl(ws,'delay','400')`; `POST /questions` `{text:'Проверка', scope:'deck'}` → 202; `waitForServerState(port,'a', s => Boolean(s.running))`; POST `/pptx` → 409 `SESSION_BUSY`; `waitForServerState(port,'a', s => !s.running)`; `setControl(ws,'delay','0')`; POST `/pptx` → 200.
- `test('POST /pptx: chat question and undo-slide rejected with SESSION_BUSY during export', …)` — `export.delay=400`; запустить экспорт без await; дождаться `run.pid`; `POST /questions` `{text:'x', scope:'deck'}` → 409 `{code:'SESSION_BUSY'}`; `POST /undo-slide` `{}` → 409 `{code:'SESSION_BUSY'}`; `waitForServerState(port,'a', s => s.session.busy === true)`; `await export` → 200; `waitForServerState(port,'a', s => s.session.busy === false)`.
- `test('export: timeout kills child, waits for active-map release and falls back', …)` — env `SLIDES_EXPORT_TIMEOUT_MS:'120'`, `FAKE_ACTIVE_TTL_MS:'180'`, `export.mode='hang'`; POST → 200 `{ok:true, session_id:'a', fallback:true}`; `.pptx` валиден, содержит `'Итоги 2026'`; pid из `run.pid` мёртв (`assert.throws(() => process.kill(pid, 0))`); `srv.stderr` содержит `export fallback deck=a reason=ai_timeout` и не содержит `FAKE_RAW_STDERR`; второй POST (сначала `setControl(ws,'export.mode','error')`) → 200 `fallback:true`, не 409.
- `test('export: buffer overflow kills child and falls back without leaking output', …)` — env `FAKE_ACTIVE_TTL_MS:'60'`, `export.mode='spam'`; POST → 200 `fallback:true`; `.pptx` валиден; pid мёртв; `srv.stderr` содержит `reason=ai_buffer` и не содержит `XXXX`; temp-файлов в `.slides` нет.
- `test('export: 2000ms cap on active-map wait and documented SESSION_BUSY window', …)` — env `FAKE_ACTIVE_TTL_MS:'10000'`, `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS:'100'`, `SLIDES_EXPORT_TIMEOUT_MS:'100'`, `export.mode='hang'`; POST → 200 `fallback:true`; замерить время (≥ 100 мс, < 1500 мс); немедленный второй POST → 409 `SESSION_BUSY`; `fs.writeFileSync(path.join(ws.stateDir,'active.json'),'{}')`; `setControl(ws,'export.mode','error')`; третий POST → 200.
- `test('export: idle timer does not stop server during export', …)` — env `SLIDES_IDLE_TIMEOUT_MS:'80'`, `SLIDES_IDLE_CHECK_MS:'20'`, `export.delay='300'`; запустить экспорт без await; подождать 150 мс; `GET /api/sessions/a/state` → 200; `srv.exitInfo === null`; дождаться 200 экспорта; сервер ещё отвечает на `/state`.
- `test('export: shutdown kills export child and leaves no temp files', …)` — `export.delay='2000'`; запустить POST без await; дождаться `run.pid`; `srv.kill()`; `await srv.exited`; pid ребёнка мёртв (poll до 1 с); в `.slides` нет файлов, содержащих `.tmp-`; план `.slides/a.pptx.plan.json` существует (создан до ИИ), `.slides/a.pptx` отсутствует (сборка не дошла).
- `test('export: late child events after kill do not break server', …)` — env `SLIDES_EXPORT_TIMEOUT_MS:'100'`, `FAKE_ACTIVE_TTL_MS:'50'`, `export.mode='hang'`; POST → 200 `fallback:true`; затем `GET /state` → 200; `setControl(ws,'export.mode','error')`; второй POST → 200; `srv.stderr` не содержит `UnhandledPromiseRejection`.

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs`
Expected: новые тесты FAIL (нет `BUSY`/`SESSION_BUSY`/`session.busy`, сервер завершается idle-timer во время экспорта).

- [ ] **Step 3: Реализовать флаги, guard-проверки, `/state`, ожидание active-map, idle/shutdown в `server.cjs`**

Точные правила — в `Interfaces` выше. Проверить, что `finally` снимает `exportBusy`/`exportDeckId`/`exportChild` при любом исходе `POST` (включая ошибки `resolveSessionTarget`, `NOT_FOUND`, `SESSION_BUSY`, `EXPORT_FAILED`, `INVALID_PPTX`), а `waitForExportRelease` вызывается только после `killChildGroup` и не держит `exportBusy` дольше, чем нужно.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs && node --check scripts/server.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/server.cjs guide/skills/slides/scripts/server.test.cjs
git commit -m "feat: guard pptx export concurrency, state and shutdown"
```

---

### Task 6: `template.html` — кнопка «Экспорт в PowerPoint», статус, скачивание, клавиатура

**Files:**
- Modify: `guide/skills/slides/scripts/template.html`
- Test: `guide/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Разметка (рядом с `.qa-toggle`, после `</main>`):
  ```html
  <button class="pptx-export" id="exportPptx" type="button" aria-label="Экспортировать колоду в PowerPoint" title="Собрать .pptx из всех слайдов колоды">Экспорт в PowerPoint</button>
  <div class="pptx-status" id="exportStatus" role="status" aria-live="polite" hidden></div>
  ```
- CSS (рядом с `.qa-toggle`/`body.qa-open`, точные значения обязательны):
  - `.pptx-export { position: fixed; top: 12px; right: 84px; z-index: 30; border: 1px solid #cbd5e1; border-radius: 10px; background: #ffffff; color: #111827; font: inherit; font-size: 14px; font-weight: 600; padding: 8px 14px; cursor: pointer; box-shadow: 0 4px 16px rgba(17, 24, 39, 0.12); }`; `.pptx-export:hover:not(:disabled) { border-color: #2563eb; color: #2563eb; }`; `.pptx-export:disabled { opacity: 0.6; cursor: default; }`.
  - `body.qa-open .pptx-export { right: 12px; }`.
  - `.pptx-status { position: fixed; top: 52px; right: 12px; z-index: 30; max-width: min(360px, calc(100vw - 24px)); padding: 6px 10px; border: 1px solid #e2e8f0; border-radius: 8px; background: #ffffff; color: #374151; font-size: 13px; box-shadow: 0 4px 16px rgba(17, 24, 39, 0.12); }`; `.pptx-status.error { color: #b91c1c; }`.
  - `body.qa-open .pptx-status { right: 392px; max-width: 280px; }`.
  - `.stage.has-groups .group-nav { left: max(16px, 1.8cqw); right: max(300px, 25cqw); }` (добавить переопределение после базового `.group-nav`).
  - `.qa-header`: добавить `padding-right: 230px;` (базовый `padding: 10px 12px;` сохранить).
  - Геометрия статуса (Follow-up 6): `.pptx-status` (`top: 52px`, высота ~30px) не пересекает контент при `has-groups`, так как `.stage.has-groups > section` сохраняет `padding-top: max(56px, 7cqw)` (на 1280×720 `7cqw = 89.6px > 52+30`), а в `body.qa-open` ширина статуса ≤ 280px помещается в правый резерв `.group-nav` (`max(300px, 25cqw)`). Базовый `.stage.has-groups > section { padding-top: max(56px, 7cqw); }` не менять.
- JS (внутри существующего IIFE, vanilla):
  - DOM-ссылки рядом с `sendBtn`: `const exportBtn = document.getElementById('exportPptx'); const exportStatusBox = document.getElementById('exportStatus');`.
  - `isTypingTarget(target)` расширить: возвращать `true` для `INPUT`, `TEXTAREA`, `SELECT`, `BUTTON`, `A`, а также если `typeof target.closest === 'function' && target.closest('button, a, input, textarea, select')` (фокус на потомке кнопки/ссылки). Обработчик `keydown` остаётся с `if (isTypingTarget(event.target)) return;` — `Space`/`Enter` на кнопке экспорта не листают слайды.
  - Константы текстов: `PPTX_ERROR_FALLBACK = 'Не удалось экспортировать презентацию'`, `PPTX_NETWORK_ERROR = 'Не удалось связаться с сервером слайдов'`; тексты: «Готовим PowerPoint…», «Готово — скачивание началось», «ИИ-переработка недоступна — собрано из чернового плана».
  - `setExportStatus(text, isError)`: `exportStatusBox.textContent = text || ''`, `hidden = !text`, `classList.toggle('error', Boolean(isError))`.
  - `triggerPptxDownload()`: создать `document.createElement('a')`, `href = '/api/sessions/' + encodeURIComponent(DECK) + '/pptx'`, `download = DECK + '.pptx'`, `hidden = true`, `document.body.appendChild(link)`, `link.click()`, `link.remove()`; `location` не менять.
  - `exportPptx()` (async): если `exportBtn.disabled` — выйти; `exportBtn.disabled = true`; текст кнопки «Готовим PowerPoint…»; `setExportStatus('Готовим PowerPoint…', false)` (очищает прошлую ошибку); `fetch('/api/sessions/' + encodeURIComponent(DECK) + '/pptx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })`; разобрать `response.json().catch(function () { return {}; })`; если `response.ok && data && data.ok === true`: `triggerPptxDownload()`; при `data.fallback === true` — статус «ИИ-переработка недоступна — собрано из чернового плана», иначе «Готово — скачивание началось»; иначе статус ошибки = `typeof data.error === 'string' && data.error ? data.error : PPTX_ERROR_FALLBACK`; сетевой `catch` → `PPTX_NETWORK_ERROR`; в `finally` (или после try/catch) `exportBtn.disabled = false` и вернуть исходный текст кнопки «Экспорт в PowerPoint».
  - `exportBtn.addEventListener('click', exportPptx)`; запрос не блокирует навигацию/слайды; панель чата сама видит занятость через `/state` (`session.busy`).
  - Внешние библиотеки/URL не добавлять (`http://`/`https://`/`<link`/`<script src` в шаблоне запрещены существующим тестом).

- [ ] **Step 1: Написать падающий статический тест в `server.test.cjs`**

`test('template export pptx static contract', () => { const html = fs.readFileSync(TEMPLATE_PATH, 'utf8'); ... })` с хелпером `cssBlock(selector)` (найти строку `selector + ' {'` и вернуть содержимое до `}`):
- `cssBlock('.pptx-export')` содержит `position: fixed;`, `top: 12px;`, `right: 84px;`, `z-index: 30;`; `cssBlock('body.qa-open .pptx-export')` содержит `right: 12px;`.
- `cssBlock('.pptx-status')` содержит `position: fixed;`, `top: 52px;`, `right: 12px;`, `z-index: 30;`; `cssBlock('body.qa-open .pptx-status')` содержит `right: 392px;`, `max-width: 280px;`.
- `cssBlock('.stage.has-groups .group-nav')` содержит `left: max(16px, 1.8cqw);`, `right: max(300px, 25cqw);`; `cssBlock('.stage.has-groups > section')` содержит `padding-top: max(56px, 7cqw);` `[Follow-up 6]`; `cssBlock('.qa-header')` содержит `padding-right: 230px;`.
- Разметка: `id="exportPptx"`, `class="pptx-export"`, `type="button"`, `aria-label="Экспортировать колоду в PowerPoint"`, `title="Собрать .pptx из всех слайдов колоды"`, `>Экспорт в PowerPoint</button>`, `id="exportStatus"`, `role="status"`, `aria-live="polite"`, `hidden`.
- JS/тексты: `'/' + 'api'`? нет — проверять `'/pptx'`, `method: 'POST'`, `'Content-Type': 'application/json'`, `body: '{}'`, `fetch(`, `download`, `exportStatus`, `setExportStatus`, `triggerPptxDownload`, `'Готовим PowerPoint…'`, `'Готово — скачивание началось'`, `'ИИ-переработка недоступна — собрано из чернового плана'`, `'Не удалось экспортировать презентацию'`, `'Не удалось связаться с сервером слайдов'`; `html` не содержит `location.href =`.
- Клавиатура: в тексте есть `function isTypingTarget`, внутри неё `BUTTON` и `'A'` (или селектор `button, a`), и `if (isTypingTarget(event.target)) return;` остаётся в обработчике `keydown`.
- Существующий `template static contract` остаётся зелёным.

- [ ] **Step 2: Запустить тест и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs`
Expected: FAIL — новый контракт отсутствует.

- [ ] **Step 3: Внести CSS, разметку, JS и защиту навигации в `template.html`**

Точные значения — в `Interfaces`. Порядок: CSS рядом с `.qa-toggle`/`body.qa-open`; разметка после `</main>` перед `.qa-toggle`; DOM-ссылки и функции рядом с панелью чата; расширить `isTypingTarget`; listener кнопки до `keydown`.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs && node --check scripts/server.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/template.html guide/skills/slides/scripts/server.test.cjs
git commit -m "feat: add pptx export button, status and download to deck page"
```

---

### Task 7: Субагент `slide-pptx`, правила Guide и reference в SKILL.md

**Files:**
- Create: `guide/agents/slide-pptx.md`
- Modify: `guide/agents/guide.md`
- Modify: `guide/skills/slides/SKILL.md`
- Test: `guide/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- `guide/agents/slide-pptx.md` — frontmatter **точно** в формате V2 как у `slide-designer`:
  ```yaml
  ---
  description: Подготовка плана презентации PowerPoint для экспорта колоды Guide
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
  Тело (русский, 1–5 строк отчёта требовать): роль — подготовка плана презентации PowerPoint; вход от Guide — путь к плану `.slides/<id>.pptx.plan.json` и путь к колоде `.slides/<id>.html`; правила: читать колоду и план, править **только** переданный файл плана; сохранить все слайды, их порядок и смысл, не удалять слайды, можно разбивать перегруженный слайд на несколько последовательных и улучшать формулировки/заголовки; не придумывать факты, числа, имена и источники, сохранять числа и цитаты, язык — язык обсуждения; добавлять/уточнять `notes` (заметки докладчика, 1–3 предложения) для содержательных слайдов; блок `visual` (замена SVG) — оставить подпись, заменить описанием по тексту SVG или перенести в `notes`/`bullets`, не выдумывая данных; соблюдать схему плана из `{{OPENCODE_DIR}}/skills/slides/SKILL.md` (типы блоков, обязательные поля, лимиты); не трогать `.html`-колоду, `.pptx` и другие файлы; не запускать команды и не вызывать субагентов; вернуть короткий отчёт на русском (1–5 строк: что изменено/добавлено, число слайдов, предупреждения). Обязательные токены тела для теста: `.slides/<id>.pptx.plan.json`, `.slides/<id>.html`, `SKILL.md`, `{{OPENCODE_DIR}}`, `notes`, `visual`, `SVG`, `не трогает другие файлы`, `не запускает команды`, `не вызывает субагентов`, `1–5 строк`; литерал `.opencode/` запрещён. Без `model:`.
- `guide/agents/guide.md`: в раздел о субагентах (после списка `slide-designer`/`slide-charts`/`slide-images`) добавить абзац: «Экспорт в PowerPoint — служебный субагент `slide-pptx` (только для экспорта). Получив задачу экспорта, вызови `slide-pptx` инструментом `subagent`, передай пути к плану `.slides/<session_id>.pptx.plan.json` и колоде `.slides/<session_id>.html`, дождись отчёта; собери `.pptx` и проверь его командами `export-pptx.cjs` (`build`, затем `check`); при сбое субагента собери из чернового плана (fallback); не меняет файл колоды `.html`; верни короткое подтверждение.» Токены для теста: `slide-pptx`, `subagent`, `export-pptx.cjs`, `build`, `check`, `fallback`, `не меняет файл колоды`. Не ломать существующие токены теста `guide subagent delegation and inline svg skill contract`.
- `guide/skills/slides/SKILL.md`: добавить раздел `## Reference: экспорт в PowerPoint` (после существующих reference-разделов) с подразделами: назначение (кнопка → сервер → ИИ/субагент → скрипт собирает `.pptx` из всех слайдов вкл. `group-intro`); схема плана (JSON `version: 1`, `slides`, `kind: content|group-intro`, поля `title`/`lead`/`note`/`notes`/`blocks`, типы блоков `paragraph`, `bullets`, `stats`, `bars`, `pros-cons`, `steps`, `visual`; лимиты 4 МБ / 1000 слайдов / 30 блоков / 50 элементов / 16000 символов); команды `export-pptx.cjs`: `plan --deck <html> --out <json>`, `build --plan <json> --out <pptx>`, `check --file <pptx>` (JSON stdout, коды ошибок); `planPreservesDraft` (нельзя удалять слайды, менять порядок, терять числа, покрытие значимых слов ≥ 0.5; разбиение и переформулировка заголовков допустимы); серверная пересборка `.pptx` и fallback на черновой план; правило `SVG → visual` (подпись/описание, вложенный текст не переносится); ограничение прав субагента `slide-pptx` (только `.slides/**`, без shell/субагентов); `.pptx` собирается только скриптом `export-pptx.cjs` (вручную OOXML не писать). Токены для теста: `## Reference: экспорт в PowerPoint`, `export-pptx.cjs`, `plan --deck`, `build --plan`, `check --file`, `version`, `slides`, `content`, `group-intro`, `paragraph`, `bullets`, `stats`, `bars`, `pros-cons`, `steps`, `visual`, `notes`, `note`, `planPreservesDraft`, `fallback`, `slide-pptx`, `SVG`, `.pptx`, `не удаляет слайды`, `только скриптом`.
- Регистрация не расширяется: `guide-models.cjs` (`AGENT_IDS` = 3), `guide/commands/guide-models.md`, `guide/commands/guide-test-agents.md`, `guide/opencode.example.json`, `guide-test-agents.cjs` не содержат `slide-pptx` и не меняются.

- [ ] **Step 1: Написать падающий статический тест в `cli.test.cjs`**

Добавить тест `test('static: slide-pptx agent, guide and skill export contract', () => { ... })` (в конец файла, существующие тесты не менять):
- `guide/agents/slide-pptx.md` существует; `splitFrontmatter`; frontmatter: `/^description: .+/m`, `/^mode: subagent$/m`, `/^hidden: true$/m`, запрещены `/^model:/m`, `/^permission:/m`, `/^bash:/m`, `/^task:/m`, `/^tools:/m`; содержит `permissions:`, все строки `action: shell|subagent|question|webfetch|websearch|browser|generate_image|execute|"*_*"|external_directory|edit` и `effect: deny`, а также `resource: ".slides/**"`, `effect: allow`; тело содержит токены из `Interfaces` (кроме запрещённых); в файле есть `{{OPENCODE_DIR}}` и нет `.opencode/`.
- `guide/agents/guide.md` (body после frontmatter) содержит `slide-pptx`, `subagent`, `export-pptx.cjs`, `build`, `check`, `fallback`, `не меняет файл колоды`, `.html`.
- `guide/skills/slides/SKILL.md` (body) матчит `/^##\s+Reference:\s+экспорт в PowerPoint\s*$/m` и содержит токены из `Interfaces`.
- Не расширены: `guide/skills/slides/scripts/guide-models.cjs`, `guide/commands/guide-models.md`, `guide/commands/guide-test-agents.md`, `guide/skills/slides/scripts/guide-test-agents.cjs` не содержат `slide-pptx`; `JSON.parse(guide/opencode.example.json).agents` имеет ровно ключи `['slide-designer','slide-charts','slide-images']`.
- Добавить `'guide/agents/slide-pptx.md'` в список `files` существующего теста `static: guide sources use OPENCODE_DIR token and no literal .opencode paths` (он проверит токен и отсутствие `.opencode/`).

- [ ] **Step 2: Запустить тест и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — `slide-pptx.md` не существует / в тесте `OPENCODE_DIR` нет файла.

- [ ] **Step 3: Создать `guide/agents/slide-pptx.md` и дополнить `guide.md` и `SKILL.md`**

Текст по `Interfaces`. Проверить, что `guide-install.sh` уже копирует `guide/agents/*.md` (правок не требует).

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs && for f in scripts/*.cjs; do node --check "$f" || exit 1; done`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/agents/slide-pptx.md guide/agents/guide.md guide/skills/slides/SKILL.md guide/skills/slides/scripts/cli.test.cjs
git commit -m "feat: add slide-pptx subagent and pptx export guidance"
```

---

### Task 8: Пользовательская документация (`manual_docs`)

**Files:**
- Create: `manual_docs/how-to/export-pptx.md`
- Modify: `manual_docs/reference/slides-qa-api.md`
- Modify: `manual_docs/how-to/guide-subagents.md`
- Modify: `manual_docs/index.md`
- Test: `guide/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- `manual_docs/how-to/export-pptx.md` (новая, русский, Diátaxis how-to): как нажать кнопку «Экспорт в PowerPoint» на странице колоды `/d/<session_id>`; что происходит (POST → ИИ-переработка плана в сессии OpenCode + субагент `slide-pptx`, если доступен → сборка `.pptx` встроенным скриптом); где лежат файлы `.slides/<session_id>.pptx` и `.slides/<session_id>.pptx.plan.json`; что переносится (заголовки, `lead`, абзацы, списки, `stats`, `bars`, `steps`, `pros-cons`, сноска `note`, заметки докладчика `notes`); что происходит с SVG (подпись/описание в блоке `visual`, вложенный текст не переносится); поведение при сбое/таймауте ИИ — откат на черновой план (`fallback`), статус «ИИ-переработка недоступна — собрано из чернового плана»; ограничения (нет изображений, анимаций, макросов, внешних ссылок; только текст и простые фигуры); как скачать повторно (кнопка пересобирает файл заново из текущей колоды; готовый файл лежит в `.slides/`; старый файл удаляется до запуска ИИ); где искать ошибки (статус под кнопкой и текст ошибки; типовые: «Колода не прошла проверку», «Сессия занята другим запросом…», «Не удалось экспортировать презентацию»); ссылки на справочник API и `guide-subagents.md`. Токены для теста: `Экспорт в PowerPoint`, `.slides/<session_id>.pptx`, `.slides/<session_id>.pptx.plan.json`, `slide-pptx`, `SVG`, `visual`, `заметк`, `notes`, `изображен`, `анимац`, `макрос`, `чернов`, `fallback`, `пересобирает`, `Статус`, `slides-qa-api.md`, `guide-subagents.md`.
- `manual_docs/reference/slides-qa-api.md`: в «Маршруты» добавить `POST /api/sessions/<session_id>/pptx` и `GET /api/sessions/<session_id>/pptx`; новый раздел «Экспорт колоды в PowerPoint»: тело `{}`, проверки Origin/JSON/лимит 64 КБ, успех `200 {"ok":true,"session_id":"…","fallback":false|true}` (семантика `fallback`; `fallback:false` и при восстановлении плана командой `plan`, если план прошёл проверки), таймаут `SLIDES_EXPORT_TIMEOUT_MS` (default 180000), лимит вывода 2 МБ, файлы `.pptx.plan.json`/`.pptx`, серверная пересборка `.pptx` (`buildPptx` → `validatePptx` → `writePptxAtomic`), удаление прежнего `.pptx` до запуска ИИ, `fallback`-лог `export fallback deck=<id> reason=<safe-code>`; `GET`: заголовки `Content-Type: application/vnd.openxmlformats-officedocument.presentationml.presentation`, `Content-Disposition: attachment; filename="<session_id>.pptx"`, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `404 NOT_FOUND` «Презентация ещё не собрана», `405 METHOD_NOT_ALLOWED`. В «HTTP-коды ошибок API» добавить `EXPORT_FAILED` (502) и `INVALID_PPTX` (502) с точным уточнением (Follow-up 7): `EXPORT_FAILED` — не удалось удалить прежний `.pptx`, построить/записать черновой план **до запуска ИИ** (ИИ не запускается, прежний `.pptx` уже удалён) либо собрать/записать итоговый `.pptx` **после ИИ**; `INVALID_PPTX` — собранный сервером файл не прошёл `validatePptx`; отдельного `TIMEOUT` нет (таймаут ИИ → fallback); `BUILD_FAILED` — код CLI `export-pptx.cjs build` (переполнение 20 МБ), в HTTP-ответах не используется. В «Переменные окружения» добавить `SLIDES_EXPORT_TIMEOUT_MS` (180000), `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` (по умолчанию и максимум 2000); отдельным абзацем: экспорт и вопрос/правка по **другой** колоде идут параллельно, а при истечении ожидания снятия active-map следующий запрос к той же колоде может кратковременно получить `409 SESSION_BUSY`; во время экспорта той же колоды `POST /questions` и `POST /undo-slide` получают `409 SESSION_BUSY`, `/state` отдаёт `session.busy: true`. Токены теста: `/pptx`, `POST /api/sessions/<session_id>/pptx`, `GET /api/sessions/<session_id>/pptx`, `fallback`, `Content-Disposition`, `attachment; filename="<session_id>.pptx"`, `application/vnd.openxmlformats-officedocument.presentationml.presentation`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `EXPORT_FAILED`, `INVALID_PPTX`, `BUILD_FAILED`, `SLIDES_EXPORT_TIMEOUT_MS`, `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS`, `SESSION_BUSY`, `session.busy`, `Презентация ещё не собрана`, `кратковременно`.
- `manual_docs/how-to/guide-subagents.md`: добавить короткий раздел/абзац «Служебный субагент `slide-pptx`»: только для экспорта в PowerPoint, модель сессии, права только на редактирование `.slides/**`, не входит в `/guide-models` и `/guide-test-agents`, ссылка на `export-pptx.md` (относительная, файл в том же каталоге `how-to/`). Токены теста: `slide-pptx`, `модель сессии`, `не входит в /guide-models`, `export-pptx.md`.
- `manual_docs/index.md`: в список «Документация» добавить `- [Экспорт колоды в PowerPoint](how-to/export-pptx.md) — кнопка экспорта, ...`; ссылка `how-to/export-pptx.md` должна быть относительной (как остальные).
- `docs/project-context.md` **не редактируется в этом task** — обновляется на шаге 12a по `## Project Context Changes`; тест на него опирается на результат шага 12a.

- [ ] **Step 1: Написать падающий статический тест в `cli.test.cjs`**

Добавить тест `test('static: pptx export docs contract', () => { ... })`:
- `manual_docs/how-to/export-pptx.md` существует и содержит токены из `Interfaces`; `manual_docs/index.md` содержит `(how-to/export-pptx.md)`.
- `manual_docs/reference/slides-qa-api.md` содержит все токены из `Interfaces` (включая `SLIDES_EXPORT_TIMEOUT_MS`, `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS`, `EXPORT_FAILED`, `INVALID_PPTX`, `BUILD_FAILED`, `session.busy`, `кратковременно`).
- `manual_docs/how-to/guide-subagents.md` содержит `slide-pptx`, `модель сессии`, `не входит в /guide-models`, `export-pptx.md`; относительная ссылка `export-pptx.md` резолвится из каталога `manual_docs/how-to/`.
- `docs/project-context.md` содержит `SLIDES_EXPORT_TIMEOUT_MS`, `/pptx`, `slide-pptx` (после шага 12a).
- Существующие тесты `static: guide subagents docs contract`, `static: publication docs...` остаются зелёными (в частности, нет запрещённых тем/`.opencode/`).

- [ ] **Step 2: Запустить тест и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — `manual_docs/how-to/export-pptx.md` не существует, токенов в документации нет.

- [ ] **Step 3: Написать/обновить документацию**

Файлы и содержимое — по `Interfaces` (Follow-up 7 учтён в `slides-qa-api.md`).

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs && node --check scripts/server.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add manual_docs/how-to/export-pptx.md manual_docs/reference/slides-qa-api.md manual_docs/how-to/guide-subagents.md manual_docs/index.md guide/skills/slides/scripts/cli.test.cjs
git commit -m "docs: document pptx export button and API"
```

---

## Project Context Changes

На шаге 12a (после approve плана) оркестратор обновляет `docs/project-context.md`:

- §1 «Название и назначение»: в перечень возможностей страницы колоды добавить кнопку «Экспорт в PowerPoint» (`.pptx` через ИИ-переработку плана и fallback на черновой план).
- §4 «Архитектура → Ключевые потоки»: добавить пункт: экспорт в PowerPoint — браузер → `POST /api/sessions/<session_id>/pptx` → `opencode run --session <session_id> --format json --auto <промпт>` (без `--agent`, субагент `slide-pptx` опционален) → `pptx.cjs` собирает черновой план и всегда сам пересобирает `.pptx` из принятого плана (`validatePlan` + `planPreservesDraft`), при сбое ИИ — fallback; скачивание — `GET /api/sessions/<session_id>/pptx`.
- §5 «Домены / модули»: в пункте `server.cjs` к маршрутам добавить `|pptx`; добавить пункты `pptx.cjs` (план/валидация/OOXML/ZIP/`validatePptx`/`writePptxAtomic`), `export-pptx.cjs` (CLI `plan`/`build`/`check`), `guide/agents/slide-pptx.md` (служебный субагент экспорта, модель сессии, права только `.slides/**`, не входит в `/guide-models` и `/guide-test-agents`); в пункт `template.html` — кнопка/статус экспорта; в пункт `manual_docs/` — `how-to/export-pptx.md`.
- §10 «Тестирование»: добавить `pptx.test.cjs` и `export-pptx.test.cjs` в список unit-тестов; расширение `server.test.cjs` (fake OpenCode экспорт-режимы) и `cli.test.cjs` (статические контракты) упомянуть в существующих пунктах.
- §11 «Переменные окружения»: добавить `SLIDES_EXPORT_TIMEOUT_MS` (таймаут экспорта, default 180000) и `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` (ожидание снятия active-map после kill, default/максимум 2000).
- §12 «Безопасность»: добавить пункт: план ИИ недоверенный — только `validatePlan` + `planPreservesDraft`, итоговый `.pptx` всегда пересобирается сервером и валидируется; OOXML без ссылок/изображений/OLE/макросов, текст экранируется; `Content-Disposition` с валидированным id, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.

## Cross-Entry Reconciliation

Выборка по пересечению file-set плана (`server.cjs`, `template.html`, `server.test.cjs`, `cli.test.cjs`, `docs/project-context.md`, новые `pptx.cjs`/`export-pptx.cjs`/`slide-pptx.md`/доки) с active-entries. Сценарии новой записи: `pptx.test.cjs:1`, `export-pptx.test.cjs:1`, `server.test.cjs:1`, `cli.test.cjs:1`, `[Manual]` (не сценарный файл). Пересечения:
- 2 сценария (`server.test.cjs:1` + `cli.test.cjs:1`): `2026-12-21-slide-groups.md`, `2026-12-21-guide-subagents.md`, `2026-12-20-home-new-topic-button.md`, `2026-12-20-guide-topics-isolation.md`, `2026-12-19-slides-qa-chat.md`, `2026-12-18-slides-qa.md`;
- 1 сценарий (`cli.test.cjs:1`): `2026-12-25-guide-test-agents.md`, `2026-12-26-github-publication.md`.

Cap ≤ 5, порядок: число пересекающихся сценариев desc (2 раньше 1), затем `added` desc:
- `2026-12-21-slide-groups.md` (2 сценария)
- `2026-12-21-guide-subagents.md` (2)
- `2026-12-20-home-new-topic-button.md` (2)
- `2026-12-20-guide-topics-isolation.md` (2)
- `2026-12-19-slides-qa-chat.md` (2)

Вне cap (в отчёт 13f): `2026-12-18-slides-qa.md` (2 сценария), `2026-12-25-guide-test-agents.md` (1), `2026-12-26-github-publication.md` (1) — не блокируют.

На шаге 13f: для выбранных entries проверить existence `test -f` их сценариев; наши изменения не переписывают их тесты: новые тесты дописываются в конец `server.test.cjs`/`cli.test.cjs`, существующие тесты и их имена не меняются; `pptx.test.cjs`/`export-pptx.test.cjs` — новые файлы; перепроверка — полным `cd guide/skills/slides && node --test`.

## Regression Risk + Scenarios (entry на шаге 12a)

Сигналы матрицы: новая библиотека с публичным контрактом (`pptx.cjs`) + новый CLI JSON/exit codes + новый HTTP API + интерактивный UI и cross-layer (сервер/шаблон/агент/доки, ≥3) → `MEDIUM`. Файл `regression/entries/2026-12-29-pptx-export.md` (создаётся на шаге 12a):

```md
# version: 1
- feature: pptx-export
- added: 2026-12-29
- status: active
- last_full_pass:
- released:
- risk:
  - slides-pptx-library: MEDIUM
  - slides-export-cli: MEDIUM
  - slides-export-api: MEDIUM
  - slides-export-ui: MEDIUM
  - guide-pptx-docs: LOW
- scenarios:
  - `guide/skills/slides/scripts/pptx.test.cjs:1` — план/валидация/planPreservesDraft/ZIP/OOXML/validatePptx/writePptxAtomic
    run: cd guide/skills/slides && node --test scripts/pptx.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/export-pptx.test.cjs:1` — CLI plan/build/check, коды, атомарность
    run: cd guide/skills/slides && node --test scripts/export-pptx.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/server.test.cjs:1` — POST/GET /pptx, fallback, stale, занятость, shutdown, static UI contract
    run: cd guide/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/cli.test.cjs:1` — статические контракты slide-pptx/Guide/SKILL/доков
    run: cd guide/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] В реальном OpenCode: кнопка «Экспорт в PowerPoint» на `/d/<session_id>` → субагент `slide-pptx` (если установлен) → скачивание валидного `.pptx`; открыть в Keynote/PowerPoint/Quick Look без предупреждения о восстановлении; проверить текст, списки, числа, `note`, `notes`; повторный экспорт после правки колоды скачивает новый текст; сбой ИИ → статус «ИИ-переработка недоступна — собрано из чернового плана»; визуальная проверка 1280×720 и 1440×900 при открытой/закрытой панели чата и наличии `.group-nav` (кнопка, «Чат», статус, `.qa-close` не перекрывают друг друга и `.stage`).
```

## Spec Coverage Matrix

| Требование спеки | Задача |
|---|---|
| §1 «Зачем», §2 «Цели», §3 «Не-цели» (кнопка, ИИ-переработка, fallback, без изображений/анимаций/макросов, без расширения `/guide-models`) | Tasks 1–8; Project Context Changes |
| §4 «Принятые решения» (все слайды вкл. `group-intro`, SVG → `visual`, `slide-pptx` на модели сессии, серверная пересборка) | Task 1 (разбор), Task 4 (пересборка), Task 7 (агент/правила) |
| §5.1 «Компоненты и файлы» (новые/изменяемые файлы, `guide-install.sh` без изменений) | File Structure; Tasks 1–8 |
| §5.2 шаг 1–2 (кнопка → `POST` с `{}` → блокировка/текст) | Task 6 |
| §5.2 шаг 3 (валидация колоды, удаление старого `outPath` до ИИ, черновой план атомарно, `502 EXPORT_FAILED` до ИИ без запуска) | Task 4 |
| §5.2 шаг 4 (промпт с `slide-pptx`, `build`/`check`, восстановление плана `plan`) | Task 4 (промпт/fake), Task 7 (`guide.md`, `SKILL.md`) |
| §5.2 шаг 5 (принятие плана ИИ, серверная пересборка, `fallback` false/true, лог, `200 {ok, session_id, fallback}`) | Task 4, Task 5 |
| §5.2 шаг 6 (скачивание скрытой ссылкой, статусы/ошибки, разблокировка кнопки) | Task 6 |
| §5.2 инвариант «свежий валидный файл текущего запуска» | Task 4 (stale), Task 5 |
| §5.3 схема плана, 7 типов блоков, лимиты 4 МБ / 1000 / 30 / 50 / 16000, `note` запрещён как блок, лишние поля | Task 1 |
| §5.3 `deckHtmlToPlan` (секции, `group-intro`, порядок title/lead/blocks/note, `h4`, вложенные div, `ul/ol`, `stats`, `bars` `width:N%`, `steps`, `pros-cons`, SVG `aria-label`/`title`/«Иллюстрация», сущности, инлайн-теги, fallback-заголовок/пустая секция) | Task 1 |
| §5.3 детерминированное усечение (слайды → блоки → элементы → строки 16000; суффиксы) | Task 1 |
| §5.4 экспорты `pptx.cjs`: `PptxError`, `deckHtmlToPlan`, `validatePlan`, `planPreservesDraft`, `buildPptx`, `validatePptx`, `writePptxAtomic` | Task 1, Task 2 |
| §5.4 `validatePlan` (схема, лимиты, сериализованный JSON ≤ 4 МБ) | Task 1 |
| §5.4 `planPreservesDraft` (число слайдов, жадные группы с границей, числа с кратностью, слова `\p{L}{4,}`/флаг `u`, порог 0.5, пустой набор = 1, `notes`/`percent` исключены) | Task 1; Follow-up 3, 5 |
| §5.4 `buildPptx` (валидация, лимит 20 МБ до ZIP, `validatePptx`, `BUILD_FAILED`) | Task 2 |
| §5.4 ZIP-контейнер (собственный writer, deflate/store, CRC32, фиксированный порядок, ASCII, детерминизм) | Task 2 |
| §5.4 OOXML-пакет: `[Content_Types].xml`, `_rels/.rels`, `docProps`, `presentation.xml`, `presentation.xml.rels`, `presProps`/`viewProps`/`tableStyles`, `theme1`/`theme2`, `slideMaster`+rels, `slideLayout`+rels, `slideN`+rels, `notesMaster`+rels, `notesSlideN`+rels | Task 2; Follow-up 1, 2 |
| §5.4 темы (12 слотов `clrScheme`, `majorFont`/`minorFont` с `latin/ea/cs`, 4 списка `fmtScheme` ≥3) | Task 2 |
| §5.4 оформление слайдов (палитра, шрифты, блоки, `note` внизу всех `kind`, `group-intro`, `visual`, `notes` только в notesSlide) | Task 2 |
| §5.4 `validatePptx` (размер, ZIP/CRC, обязательные части и Override, XML well-formedness, элементы/атрибуты, темы, rels-связность, счётчики `sldId`, notes-связи, запреты `hlinkClick`/`r:link`/`p:oleObj`) | Task 2 |
| §5.5 CLI `plan`/`build`/`check`, stdout JSON, ошибки stderr JSON + exit 1, коды `USAGE`/`READ_ERROR`/`INVALID_DECK`/`INVALID_PLAN`/`WRITE_ERROR`/`INVALID_PPTX`/`BUILD_FAILED`, атомарность | Task 3 |
| §5.6 маршрут `API_PPTX_PATH`, `POST` (Origin/JSON/64 КБ, id, стол ошибок 404/409/502, фиксированные сообщения, таймаут `SLIDES_EXPORT_TIMEOUT_MS`, буфер 2 МБ сумма, busy-флаги, `SESSION_BUSY` при active/вопросе, `/state` busy, запрет `questions`/`undo-slide`, `export fallback` лог, активная карта ≤2 с, параллельность другой колоды, idle/shutdown) | Task 4, Task 5; Follow-up 7 |
| §5.6 `GET` (заголовки `Content-Type`/`Content-Disposition`/`Content-Length`/`Cache-Control`/`X-Content-Type-Options`, 404/405, невалидный id) | Task 4 |
| §5.6 семантика `fallback` (включая восстановление плана `plan` → `fallback:false`) | Task 4; Follow-up 4 |
| §5.7 UI (кнопка `exportPptx`, `exportStatus`, CSS-значения, `qa-open`, резерв `group-nav`, `.qa-header`, JS fetch/download/тексты/ошибки, защита `Space`/`Enter` на `BUTTON`/`A`, доступность) | Task 6; Follow-up 6 |
| §5.8 агент `slide-pptx` (V2-frontmatter, права, без `model:`, роль/правила/отчёт) | Task 7 |
| §5.8 `buildExportPrompt` самодостаточный (дословно spec §5.8), без `--agent`, без обязательного субагента | Task 4 |
| §5.8 `guide.md` (порядок экспорта, `slide-pptx`, `export-pptx.cjs`, fallback, запрет правки `.html`) | Task 7 |
| §5.8 `SKILL.md` reference «Экспорт в PowerPoint» (схема, команды, `planPreservesDraft`, SVG→`visual`, fallback, права, «только скриптом») | Task 7 |
| §5.9 `manual_docs/how-to/export-pptx.md` | Task 8 |
| §5.9 `manual_docs/reference/slides-qa-api.md` (`POST`/`GET /pptx`, `fallback`, `EXPORT_FAILED`/`INVALID_PPTX`/`BUILD_FAILED`, заголовки, `SLIDES_EXPORT_TIMEOUT_MS`, `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS`, файлы, параллельность/окно `SESSION_BUSY`) | Task 8; Follow-up 7 |
| §5.9 `manual_docs/how-to/guide-subagents.md`, `manual_docs/index.md` | Task 8 |
| §5.9 `docs/project-context.md` (env, маршруты, `slide-pptx`) | Project Context Changes (шаг 12a); тест Task 8 |
| §6 «Безопасность» (loopback/Host/Origin/JSON/64 КБ, argv без shell, недоверенный план, экранирование/удаление control-символов, запреты ссылок/изображений/OLE/макросов, лимиты, безопасные логи/ошибки, временные файлы/атомарный rename, заголовки скачивания) | Tasks 1–8 |
| §7.1 `pptx.test.cjs` (все перечисленные сценарии library + ZIP-reader + Follow-up 5) | Task 1, Task 2 |
| §7.2 `export-pptx.test.cjs` (plan/build/check, коды, атомарность, temp) | Task 3 |
| §7.3 `server.test.cjs` (fake export-режимы, успех/промпт/notes, stale-регрессия, fallback/таймаут/buffer, сохранение содержания, разбиение, перезапись файла ИИ, ошибки/методы/лимит, `/state`, active-map, GET-заголовки, idle/shutdown, static UI) | Task 4, Task 5, Task 6; Follow-up 7, 8 |
| §7.4 `cli.test.cjs` (агент, `guide.md`, `SKILL.md`, доки, `project-context`, `/guide-models`/`/guide-test-agents` не расширены) | Task 7, Task 8 |
| §7.5 шаг 15 (полный `node --test` + линтер) | Финальная проверка после Tasks 1–8 |
| §7.6 `[Manual]` (Keynote/PowerPoint/Quick Look, реальная сессия, визуальная проверка 1280×720/1440×900) | Regression entry `[Manual]` (шаг 12a) |
| §8 «Риски и меры» (невалидный OOXML, сбой ИИ, чужая сессия, stale, искажение фактов, промпт-инъекция, длинный текст, долгий экспорт, утечка логов, гонки, раздувание объёма) | Tasks 1, 2, 4, 5, 7; Project Context Changes |
| §9 «DoD» (кнопка→валидный `.pptx`, ИИ+fallback, `planPreservesDraft` + серверная пересборка, открывается без восстановления, маршруты/ошибки/занятость/shutdown, тесты+линт+ноль зависимостей, доки+статические тесты, `/guide-models` не тронут) | Tasks 1–8; `[Manual]` |

## Spec Follow-Up (не блокирует Approve)

Восемь Minor из контрольного ревью №2 (fast-path spec-follow-up) транслированы в план; spec-файл не переписывается (подписан на гейте 10):

| # | Minor | Где реализовано |
|---|---|---|
| 1 | Разделить «всегда присутствующие части ZIP» и «части при наличии `notes`» в §5.4 | Task 2 `Interfaces` (точные два списка), тесты `minimal plan yields valid package without notes parts` и `notes only for slides with notes…` |
| 2 | Зафиксировать порядок `p:presentation`: `p:notesMasterIdLst` между `p:sldMasterIdLst` и `p:sldIdLst` | Task 2 `buildPresentationXml`/`validatePptx` (порядок детей), тест `presentation order` в `notes only for slides with notes…` |
| 3 | Явно записать ограничения эвристики `planPreservesDraft` в §8 (короткие отрицания, добавленные слова/факты, смена `kind`, хвостовые слайды) | Task 1 `Interfaces` (список «Не ловит (осознанно)»), Review Focus; раздел Project Context Changes §12 не обещает большего |
| 4 | Семантика `fallback:false` при восстановлении плана командой `plan` | Task 4 `Interfaces` (принятие плана, прошедшего `validatePlan` + `planPreservesDraft`, независимо от того, создан он ИИ или `plan`), тест `AI recreating draft via plan command yields fallback false`; Task 8 (`slides-qa-api.md`) |
| 5 | Усечение `pros-cons`: суффикс в тот список, где превышен лимит; флаг `u` у `\p{L}` | Task 1: `deckHtmlToPlan` (суффикс в `pros.items[49]`/`cons.items[49]` соответственно), `planPreservesDraft` (`/[\p{L}]{4,}/gu`), тесты truncation (`pros`/`cons`) и `unicode words…` |
| 6 | Геометрия `.pptx-status` относительно `padding-top: max(56px, 7cqw)` | Task 6 `Interfaces` (расчёт 7cqw ≥ 89.6px на 1280×720 vs `top: 52px` + высота ~30px; статус в резерве `group-nav` при `qa-open`), статический тест проверяет `.stage.has-groups > section` padding и `.pptx-status` |
| 7 | Развести CLI `BUILD_FAILED` и HTTP `EXPORT_FAILED`/`INVALID_PPTX` в §5.9, уточнить `EXPORT_FAILED` (до/после ИИ), добавить HTTP-тесты 502 `EXPORT_FAILED`/`INVALID_PPTX` | Task 8 `slides-qa-api.md` (таблица кодов и пояснение), Task 4 тесты `502 EXPORT_FAILED for outPath directory and planPath directory…`, `502 EXPORT_FAILED when final write fails, 502 INVALID_PPTX when validation fails` (preload-стаб `validatePptx`) |
| 8 | Уточнить формулировку теста про снятие active-map (своевременное снятие в fake opencode) | Task 4 fake: `FAKE_ACTIVE_TTL_MS` (`expiresAt` + фильтрация в `readActive`); Task 5 тесты `timeout kills child, waits for active-map release…` (TTL 180 мс < ожидание) и `2000ms cap…` (TTL 10 с > ожидание → короткое окно `SESSION_BUSY`) |

## Self-Check

Проверки выполнены после написания плана (перед гейтом 12); команды — из корня репозитория.

1. **Покрытие спеки.** Каждый раздел §1–§9 и каждый пункт §7.1–§7.6 имеют строку в `## Spec Coverage Matrix` и задачу-владельца; 8 Minor — в `## Spec Follow-Up` с задачей. Проверка: `grep -c '^| §' docs/superpowers/plans/2026-12-29-pptx-export-plan.md` и сверка списка заголовков спеки (`grep -n '^#' docs/superpowers/specs/2026-12-29-pptx-export-design.md`): каждый `### 5.x` и `§7.x` присутствует в матрице.
2. **Непротиворечие follow-up.** Для каждого пункта таблицы Follow-Up указан конкретный тест/функция в задаче; имена/коды не расходятся с `Interfaces` задач (`BUILD_FAILED` только CLI; HTTP только `EXPORT_FAILED`/`INVALID_PPTX`; `fallback:false` при `recreate`; суффиксы `pros`/`cons`; `\p{L}` с `u`). Проверка: `grep -n 'Follow-up' docs/superpowers/plans/2026-12-29-pptx-export-plan.md`.
3. **Файлы Modify существуют, Create — отсутствуют.** `test -f` для `server.cjs`, `template.html`, `server.test.cjs`, `cli.test.cjs`, `guide/agents/slide-designer.md` (образец), `guide/agents/guide.md`, `guide/skills/slides/SKILL.md`, `manual_docs/reference/slides-qa-api.md`, `manual_docs/how-to/guide-subagents.md`, `manual_docs/index.md`, `docs/project-context.md`; `test ! -e` для `pptx.cjs`, `export-pptx.cjs`, `pptx.test.cjs`, `export-pptx.test.cjs`, `guide/agents/slide-pptx.md`, `manual_docs/how-to/export-pptx.md` (спека/план — новые файлы, созданы на шагах 9/11).
4. **Dry-run сверки с кодовой базой.** `grep`/`node --check` по существующим файлам: `validateDeckHtml` экспортируется из `qa.cjs` и импортируется в `server.cjs`; `readPostJson`/`sendApiError`/`sendResponse`/`resolveSessionTarget`/`resolveDeckTarget`/`isSessionActive`/`killChildGroup`/`parsePositiveNumberEnv` есть в `server.cjs`; `isTypingTarget`/`keydown`/`.qa-header`/`.group-nav`/`body.qa-open` есть в `template.html`; `FAKE_OPENCODE`/`makeQaWorkspace`/`spawnQaServer`/`postJson`/`waitForServerState` есть в `server.test.cjs`; `splitFrontmatter`/`OPENCODE_DIR`-тест есть в `cli.test.cjs`; `AGENT_IDS` в `guide-models.cjs` = 3; `node --check` всех `scripts/*.cjs` и `bash -n` скриптов — зелёные; baseline тестов до изменений — 173/173.
5. **Тесты публичных швов через production-конструктор.** `pptx.test.cjs` вызывает только экспортируемые функции `pptx.cjs`; `export-pptx.test.cjs` — реальный процесс `export-pptx.cjs` через `spawnSync`; `server.test.cjs` — реальный `server.cjs` (`spawnQaServer`/`spawnServer`) и реальный HTTP (`httpRequest`/`httpRequestBuffer`/`postJson`), fake подменяет только `opencode`; UI-контракт — чтение реального `template.html`; статические контракты — реальные файлы `guide/**`, `manual_docs/**`, `docs/project-context.md`. Приватные хелперы модулей тестами напрямую не вызываются.

## Execution Handoff

План сохранён: `docs/superpowers/plans/2026-12-29-pptx-export-plan.md`. После approve на гейте 12 и шага 12a (Project Context Changes + regression entry + коммит `docs: design + plan for pptx-export`) выполнение — через `superpowers:subagent-driven-development` (рекомендуется для 8 задач с общими интерфейсами `pptx.cjs`/`server.cjs`: свежий implementer + reviewer на задачу, после каждой задачи санитизация промптов untrusted-субагентов).

