# Картинки и графики (inline SVG) в экспорте PPTX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Inline SVG из колоды превращается в PNG-картинку, встроенную в `.pptx` (нативный `<p:pic>` на слайде), через опциональные системные рендереры; при их отсутствии/сбое экспорт деградирует до прежней карточки `visual` с подписью и остаётся успешным.

**Architecture:** Новый модуль `svg-render.cjs` выбирает рендерер по ОС (`sips` → Chrome/Chromium/Edge на macOS, `rsvg-convert` → Chrome-семейство на Linux, Chrome/Edge на Windows), растеризует проверенный SVG через `spawnSync` без shell во временный каталог и валидирует PNG. `pptx.cjs` несёт необязательное поле `visual.svg` в плане (схема `version: 1` сохраняется), проверяет его в `validatePlan`, охраняет через `planPreservesDraft` (мультимножество SVG, `images_changed`), готовит изображения в `buildPptx(plan, options)` с дедупликацией/лимитами и собирает OOXML с `p:pic`, media-частями и `image`-отношениями; `validatePptx` проверяет PNG, связи и целостность пакета. Промпт `buildExportPrompt` запрещает ИИ трогать `svg`; документация отражает новое поведение.

**Tech Stack:** Node.js ≥ 18 (встроенные `node:fs`, `node:os`, `node:path`, `node:url`, `node:child_process`, `node:test`), системные утилиты ОС (опциональные), vanilla Markdown, Bash 3.2.

**Spec:** `docs/superpowers/specs/2027-01-01-pptx-svg-images-design.md`

## Global Constraints

- Ноль npm-зависимостей и `package.json`; только встроенные модули Node.js ≥ 18; системные рендереры (`sips`, `rsvg-convert`, Chrome/Chromium/Edge) — **опциональные**, их отсутствие не ломает экспорт и не требует установки.
- Вызовы внешних утилит — только `child_process.spawnSync(command, args, opts)` с массивом аргументов, `shell: false`, фиксированными флагами и путями temp-файлов, созданных модулем; SVG содержимое передаётся только через temp-файл (`fs.mkdtempSync`), удаляемый в `finally`.
- Тест: `cd guide/skills/slides && node --test`; линт: `for f in guide/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh`. BUILD/E2E/OBSERVABILITY — `none`.
- Все правки — в ветке `feature/pptx-svg-images`; команды из корня репозитория; коммит после каждого зелёного шага задачи.
- Лимиты (точные значения): колода ≤ 256 КБ (`MAX_DECK_BYTES`); план ≤ 4 МБ (`MAX_PLAN_BYTES`); строка ≤ 16000 (`MAX_STRING`), **кроме `visual.svg`** ≤ 256 КБ (`MAX_SVG_BYTES = 256 * 1024` UTF-8 байт); ≤ 100 уникальных рендеров на сборку (`MAX_PPTX_IMAGES`); PNG ≤ 5 МБ (`MAX_IMAGE_BYTES`); суммарный media ≤ 12 МБ (`MAX_MEDIA_BYTES`); `timeoutMs = 10000` на попытку, общий бюджет рендера 60 с на сборку (`TOTAL_RENDER_BUDGET_MS`); PNG-стороны ≤ 4096 px, площадь ≤ 16 000 000 px; `.pptx` ≤ 20 МБ (`MAX_PPTX_BYTES`).
- Фallback-контракт не меняется: нет рендерера / сбой / таймаут / лимиты → блок остаётся карточкой `visual` с `label`, экспорт успешен; HTTP-маршруты (`POST`/`GET /api/sessions/<id>/pptx`), коды ошибок, `fallback`, статусы UI, логи — без изменений (новых строк в лог не добавляется).
- ИИ-план недоверенный: принимается только после `validatePlan` + `planPreservesDraft`; нарушение сохранности SVG → `images_changed` → прежний fallback на черновой план.
- План `version: 1` обратно совместим: старые планы без `svg` и колоды без SVG собираются как раньше; текст/списки/блоки остаются нативными и редактируемыми (растеризуется только SVG).
- Пользовательские тексты — на русском; логи/ошибки — только фиксированные безопасные коды, без сырого stdout/stderr рендереров и содержимого колоды.
- Существующие 228 тестов остаются зелёными; меняются только осознанные ожидания с сохранением покрытия.

## Review Focus

Классы входов/условий, которые спека подразумевает, но её §7 не перечисляет дословно; тест на каждый встроен в задачу-владельца (шаги с пометкой `[Review Focus N]`):

1. **Хвостовые слайды ИИ-плана с чужим SVG.** ИИ может добавить слайды после последнего чернового; если в них `visual.svg` — картинка не должна пройти серверную проверку. Глобальный инвариант: мультимножество всех `svg` кандидата == черновому. Тест — Task 3 (`[Review Focus 1]`).
2. **Зависание/отвал рендерера блокирует сборку.** `buildPptx` синхронен в event loop сервера: 100 SVG × кандидаты × 10 с могли бы блокировать его на минуты. Общий бюджет 60 с на сборку, `deadline` в опциях, отключение кандидата после таймаута/spawn-ошибки; исчерпание бюджета → подписи, сборка успешна. Тесты — Task 4 (`[Review Focus 2]`), Task 6 (`[Review Focus 2b]`).
3. **Пути с пробелами/кириллицей и Windows `file://`.** Прямой конкатенацией `file://` + путь ломается на Windows и при пробелах; аргумент браузера обязан собираться через `url.pathToFileURL(...).href`. Тест — Task 4 (`[Review Focus 3]`).
4. **Лимиты, дедупликация и подделка PNG от мока.** Одинаковые SVG → один `ppt/media/imageN.png`; 101-й уникальный SVG → подпись; превышение бюджета 12 МБ → подпись; PNG-мок с неверной сигнатурой/размером/более 5 МБ → подпись, сборка не падает. Тесты — Task 6 (`[Review Focus 4]`).
5. **Обратная совместимость.** План без `svg` даёт пакет без `ppt/media/*`, без `p:pic` и без `Default png`; невалидный `svg` в плане → `INVALID_PLAN`; без рендера сборка успешна. Тесты — Tasks 2, 5, 6 (`[Review Focus 5]`).

## File Structure

| Файл | Ответственность |
|---|---|
| `guide/skills/slides/scripts/svg-render.cjs` (create) | Растеризация SVG→PNG: `computeTargetSize`, `resolveRenderers`, `renderSvgToPng`, `parsePngSize`; бюджет/отключение рендереров; temp-файлы. Без побочных эффектов при `require`. |
| `guide/skills/slides/scripts/svg-render.test.cjs` (create) | Тесты размеров, выбора кандидатов, запуска (инъекция `run`/`env`/`existsSync`), PNG-валидации, очистки temp. |
| `guide/skills/slides/scripts/qa.cjs` (modify) | Экспорт `validateSvgFragment(svg)` (паритет правил `validateDeckHtml` для SVG) и `decodeHtmlReferences`; `validateDeckHtml` не меняется. |
| `guide/skills/slides/scripts/qa.test.cjs` (modify) | Тесты `validateSvgFragment` и экспорта декодера. |
| `guide/skills/slides/scripts/pptx.cjs` (modify) | `serializeSvgNode`, `visual.svg` в плане, `checkBlock`/`validatePlan`, `planPreservesDraft` (`images_changed`), `prepareImages`, раскладка картинок, OOXML media (`p:pic`, rels, Content_Types), `buildPptx(plan, options)`, `validatePptx` media-проверки. |
| `guide/skills/slides/scripts/pptx.test.cjs` (modify) | Тесты схемы/сериализации, сохранности SVG, валидатора media, сборки с внедрённым рендерером. |
| `guide/skills/slides/scripts/server.cjs` (modify) | Только текст `buildExportPrompt` (правило про `svg`); логика/маршруты не меняются. |
| `guide/skills/slides/scripts/server.test.cjs` (modify) | Статический контракт нового текста промпта. |
| `guide/skills/slides/scripts/export-pptx.test.cjs` (modify) | CLI-контракты: `svg` в JSON-плане, `build`/`check` с изображениями/fallback. |
| `guide/skills/slides/scripts/cli.test.cjs` (modify) | Статические контракты доков/агентов/SKILL о картинках (существующие проверки сохраняются). |
| `guide/agents/slide-pptx.md` (modify) | Запрет изменять/удалять `svg` и блоки `visual`; `label` можно уточнять. |
| `guide/agents/guide.md` (modify) | Упоминание: экспорт переносит SVG как картинки при наличии рендерера. |
| `guide/skills/slides/SKILL.md` (modify) | Раздел «Экспорт в PowerPoint»: `visual.svg`, цепочка рендереров, fallback, лимиты. |
| `manual_docs/how-to/export-pptx.md` (modify) | Что происходит с SVG, деградация без рендерера, нередактируемость картинки, проверка. |
| `manual_docs/reference/slides-qa-api.md` (modify) | Примечание: маршруты/коды прежние, `build` может встраивать PNG, fallback без рендера. |
| `docs/project-context.md` (modify на шаге 12a) | Опциональные системные рендереры, модуль `svg-render.cjs`, уточнение «ноль зависимостей» — см. `## Project Context Changes`. |
| `regression/entries/2026-12-29-pptx-export.md` (modify на шаге 12a) | Сценарий `svg-render.test.cjs:1`, расширение `[Manual]` проверкой картинок — см. `## Regression Risk + Scenarios`. |

---

### Task 1: `qa.cjs` — `validateSvgFragment` и экспорт декодера

**Files:**
- Modify: `guide/skills/slides/scripts/qa.cjs`
- Test: `guide/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- Consumes: существующие `SVG_TAGS`, `SVG_ATTRIBUTES`, `SVG_ID_RE`, `MAX_DECK_BYTES`, `validateDeckHtml`, `decodeHtmlReferences` (уже внутри `qa.cjs`).
- Produces:
  - `validateSvgFragment(svg)` → `{ok:true}` | `{ok:false, reason}`; не бросает. Причины: `not_string`, `too_large` (байты > `MAX_DECK_BYTES = 256 * 1024`, тот же лимит), `invalid_svg_root` (не ровно один корневой `<svg>…</svg>` без окружающего текста/элементов), либо причина из `validateDeckHtml` (паритет правил содержимого).
  - `decodeHtmlReferences` добавляется в `module.exports` (для `serializeSvgNode` в `pptx.cjs`; поддерживает `&colon; &sol; &lpar; &rpar; &bsol; &amp; &lt; &gt; &quot; &apos;` и числовые).
  - `validateDeckHtml` и его экспорт не меняются (поведение и существующие тесты — без изменений по смыслу).
- Реализация (обёртка, без рефакторинга сканера): (1) проверки типа/размера; (2) структурная проверка: `const t = svg.trim()` обязан удовлетворять `/^<svg(\s[^<>]*)?>[\s\S]*<\/svg>$/` (иначе `invalid_svg_root` — это отсекает текст/другие элементы до/после и второй корень); (3) `const res = validateDeckHtml('<section>' + t + '</section>'); return res.ok ? {ok:true} : res;` — все правила содержимого (теги/атрибуты/`id`/URL/баланс/self-closing/`nested_svg`) берутся из `validateDeckHtml` без дублирования.

- [ ] **Step 1: Написать падающие тесты `qa.test.cjs`**

Тесты (имена и ключевые проверки):
```js
test('validateSvgFragment: accepts valid fragments', () => {
  // viewBox + атрибуты + <text> + сущности (&#171;) + url(#g1) + id
  // самозакрывающиеся <rect/>/<path/>, вложенные <g>, <title>, без xmlns
  assert.equal(validateSvgFragment('<svg viewBox="0 0 960 420" aria-label="График"><defs><linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect x="0" y="0" width="10" height="10" fill="url(#g1)"/><text x="1" y="2">Продажи &#171;Q1&#187;</text></svg>').ok, true);
});
test('validateSvgFragment: rejects invalid fragments', () => {
  // не строка; пустая; >256*1024 байт (too_large);
  // <script>, onload, style/class, <use>, <image>, <foreignObject>, xmlns;
  // https:///data:/javascript: URL; url(не-#id); дубль id; два корня;
  // текст до/после корня; чужой тег вместо svg; несбалансированность;
  // каждый: assert.equal(validateSvgFragment(x).ok, false); reason — непустая строка /^[a-z_]+$/
});
test('validateSvgFragment: parity with validateDeckHtml svg rules', () => {
  // для списка фрагментов: validateSvgFragment(svg).ok === validateDeckHtml('<section>'+svg+'</section>').ok
  // (структурные отказы invalid_svg_root — исключение; для них wrapped deck может быть ok)
});
test('qa exports decodeHtmlReferences', () => {
  const { decodeHtmlReferences } = require('./qa.cjs');
  assert.equal(decodeHtmlReferences('a&colon;b&sol;c&lpar;d&rpar;e&bsol;f'), 'a:b/c(d)e\\f');
  assert.equal(decodeHtmlReferences('&#65;&amp;'), 'A&');
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/qa.test.cjs`
Expected: FAIL — `validateSvgFragment is not a function` / `decodeHtmlReferences is not a function`.

- [ ] **Step 3: Реализовать `validateSvgFragment` и экспорт `decodeHtmlReferences` в `qa.cjs`**

Добавить функцию по алгоритму из `Interfaces` (структурная regex-проверка + обёртка над `validateDeckHtml`) и включить `decodeHtmlReferences` в `module.exports`. `validateDeckHtml` не трогать.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/qa.test.cjs && node --check scripts/qa.cjs`
Expected: PASS (все прежние 31+ тесты `qa.test.cjs` зелёные).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/qa.cjs guide/skills/slides/scripts/qa.test.cjs
git commit -m "feat: export validateSvgFragment and entity decoder from qa"
```

---

### Task 2: `pptx.cjs` — `visual.svg`: сериализация, схема, валидация

**Files:**
- Modify: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Consumes: `validateSvgFragment`, `decodeHtmlReferences` из `./qa.cjs` (Task 1); существующие `parseHtmlTree`, `escapeXmlAttr`, `escapeXmlText`, `sanitizeXmlString`, `XML_ILLEGAL_CHARS_RE`, `truncatePlan`, `finalTrimStrings`.
- Produces:
  - Константа `MAX_SVG_BYTES = 256 * 1024`.
  - `serializeSvgNode(node)` → строка `<svg …>…</svg>`: детерминированный обход дерева; порядок атрибутов из `Map` сохраняется; значения атрибутов/текст декодируются `decodeHtmlReferences` и заново экранируются (`escapeXmlAttr`/`escapeXmlText`); control-символы XML 1.0 убираются `sanitizeXmlString`; пустые потомки — самозакрывающиеся (`<rect …/>`), корень всегда с `</svg>`; `xmlns` не добавляется. Внешний try/catch: при неожиданной ошибке — блок без `svg` (без падения).
  - `handleBlockElement` для `svg`: `{ type: 'visual', label: extractVisualLabel(node), svg: serializeSvgNode(node) }`.
  - `checkBlock` для `visual`: `label` как раньше; поле `svg` необязательно; если присутствует: не строка → `invalid_block_field`; не проходит `validateSvgFragment` → `invalid_block_field`; UTF-8 байты > `MAX_SVG_BYTES` → `string_too_long`. `MAX_STRING` (16000) на `svg` **не** распространяется.
  - `truncatePlan`/`finalTrimStrings` пропускают поле `svg` (не усекают и не обрезают).
  - `collectVisibleTexts` по-прежнему игнорирует `svg` (только `label`) — поведение уже верное, тест фиксирует.
  - Экспорт модуля не меняется (`serializeSvgNode` внутренний).

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs`**

Тесты (добавить к существующим; имена и ключевые проверки):
```js
test('deckHtmlToPlan: visual blocks carry serialized svg', () => {
  // <svg viewBox="0 0 960 420" aria-label="График"><g fill="#123456"><rect x="0" y="0" width="5" height="5"/><text>a &amp; b</text></g></svg>
  // → block = { type:'visual', label:'График', svg:'<svg viewBox="0 0 960 420">…' }
  // svg: нет xmlns; порядок атрибутов сохранён; <rect …/> самозакрывающийся;
  // текст 'a & b' экранирован как 'a &amp; b'; validateSvgFragment(svg).ok === true
});
test('deckHtmlToPlan: svg survives truncation and long strings', () => {
  // svg с текстом >16000 символов (<256КБ): plan валиден, длина svg не обрезана (не 16000);
  // секция из 31 блока, где svg-блок в середине: после усечения (30 блоков) svg-блок
  // либо сохранён как есть, либо отброшен штатным усечением — но никогда не усечён частично
});
test('deckHtmlToPlan: no svg field for non-svg visual fallbacks', () => {
  // колода без SVG: блоков visual нет; старый план без svg валиден
});
test('validatePlan: optional svg field', () => {
  // валидный svg принимается; план БЕЗ svg принимается ([Review Focus 5]);
  // svg длиннее 16000, но ≤256КБ — принимается (MAX_STRING не действует)
});
test('validatePlan: rejects invalid svg', () => {
  // svg: 42 (не строка), '', 256*1024+1 байт, '<svg><script>x</script></svg>',
  // '<div/>' → ok:false; для не-строки/пустой/контента — reason 'invalid_block_field',
  // для превышения — 'string_too_long' (оба кода зафиксированы тестом)
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — `svg` отсутствует в блоке / `validateSvgFragment is not a function`.

- [ ] **Step 3: Реализовать `serializeSvgNode`, `visual.svg`, валидацию `svg`**

Порядок: константа `MAX_SVG_BYTES`; `require('./qa.cjs')` → `{ validateSvgFragment, decodeHtmlReferences }`; `serializeSvgNode`; правка `handleBlockElement` (case `svg`); правка `checkBlock` (case `visual`, коды ошибок из `Interfaces`); пропуск `svg` в `finalTrimStrings`/`truncatePlan`. Проверить, что `deckHtmlToPlan` по-прежнему проходит `validatePlan` для всех существующих тестов.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS (все прежние тесты `pptx.test.cjs` зелёные).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: store serialized svg in plan visual blocks with validation"
```

---

### Task 3: `pptx.cjs` — `planPreservesDraft`: сохранность изображений (`images_changed`)

**Files:**
- Modify: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Consumes: `collectVisibleTexts` (уже игнорирует `svg`), жадный алгоритм `planPreservesDraft`.
- Produces:
  - Причина отказа `images_changed` в `planPreservesDraft` (расширение списка причин: `slides_removed`, `numbers_missing`, `word_coverage`, **`images_changed`**).
  - Вспомогательные (внутренние): `collectSvgMultiset(plan)` → `Map<string, number>` по всем слайдам/блокам, где `typeof block.svg === 'string'`; `multisetEqual(a, b)` → boolean.
  - Алгоритм (два уровня, оба обязательны):
    1. **Внутри жадного цикла** (после `numbersPreserved`/`wordCoverageOk`, перед `satisfied = true`): мультимножество `svg` накопленной группы `G` сравнивается с мультимножеством `svg` чернового слайда `d[i]`; несовпадение → `failure = 'images_changed'; continue` (расширение группы продолжается — при разбиении слайда SVG может прийти на следующей итерации).
    2. **Глобальный инвариант** (после успешного прохода всех черновых слайдов): `multisetEqual(collectSvgMultiset(candidatePlan), collectSvgMultiset(draftPlan))`; иначе → `{ok:false, reason:'images_changed'}`. Ловит хвостовые слайды кандидата с чужим/продублированным SVG (`[Review Focus 1]`), которые жадный цикл не потребляет.
  - Мультимножества считаются по **всем** слайдам обоих планов; блоки без строки `svg` игнорируются.

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs`**

Тесты (имена и ключевые проверки):
```js
test('planPreservesDraft: rejects svg removal/change/duplication/insertion', () => {
  // черновик со слайдом {visual svg:A}: кандидат без svg → images_changed;
  // svg:A заменён на A' → images_changed; два блока svg:A (дубль) → images_changed;
  // добавлен второй блок svg:B → images_changed
});
test('planPreservesDraft: rejects svg injected into tail candidate slides', () => {
  // [Review Focus 1] кандидат = черновик + хвостовой слайд с {visual, svg:'<svg>…чужой…</svg>'}
  // → images_changed (глобальный инвариант; текст/числа хвоста могут быть покрыты)
});
test('planPreservesDraft: accepts split slide keeping svg and reworded label', () => {
  // слайд со svg:A разбит на два последовательных; svg:A остаётся в одном из них;
  // label переформулирован → ok:true
});
test('planPreservesDraft: svg content invisible to text checks', () => {
  // svg содержит слова/числа, отсутствующие в тексте кандидата; кандидат совпадает
  // по видимому тексту и label → ok:true (svg не участвует в numbers/words)
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — причина не `images_changed` (функции нет).

- [ ] **Step 3: Реализовать `images_changed` в `planPreservesDraft`**

Добавить `collectSvgMultiset`/`multisetEqual`; встроить проверку группы внутрь `while`-цикла (см. `Interfaces`, п. 1) и глобальный инвариант после цикла (п. 2). Порядок проверок в цикле: numbers → words → images.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS (все прежние тесты, включая границу word_coverage 0.5, зелёные).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: enforce exact svg multiset preservation in planPreservesDraft"
```

---

### Task 4: `svg-render.cjs` — модуль растеризации (новый)

**Files:**
- Create: `guide/skills/slides/scripts/svg-render.cjs`
- Test: `guide/skills/slides/scripts/svg-render.test.cjs`

**Interfaces:**
- Consumes: `validateSvgFragment` из `./qa.cjs`; встроенные `fs`, `os`, `path`, `url`, `child_process`.
- Produces (экспорт ровно `{ computeTargetSize, resolveRenderers, renderSvgToPng, parsePngSize }`):
  - Константы: `MIN_RENDER_WIDTH = 640`, `MAX_RENDER_WIDTH = 2560`, `MAX_RENDER_HEIGHT = 2560`, `MAX_IMAGE_BYTES = 5 * 1024 * 1024`, `MAX_PNG_SIDE = 4096`, `DEFAULT_TIMEOUT_MS = 10000`.
  - `computeTargetSize(svg)` → `{ok:true, width, height}` | `{ok:false, reason:'invalid_dimensions'}`. Порядок (MINOR 8): источник пропорций — `viewBox` корня (4 конечных числа, w/h > 0), иначе `width`/`height` корня в px (положительные конечные, суффикс `px` допустим); базовый масштаб 2×; затем: ширина < 640 → масштаб до 640 (если высота ≤ 2560); любая сторона > 2560 → уменьшение по лимитирующей стороне; `Math.round`, затем clamp ≥ 1. Примеры: `960×420→1920×840`, `480×240→960×480`, `10×10→640×640`, `4000×1000→2560×640`.
  - `resolveRenderers(platform, env, existsSync = fs.existsSync)` → массив `{id, kind, command}` (kind: `'sips' | 'rsvg' | 'browser'`), порядок по спеке §5.4:
    - `darwin`: `/usr/bin/sips` (id `sips`), `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` (id `chrome`), `/Applications/Chromium.app/Contents/MacOS/Chromium` (id `chromium`), `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge` (id `edge`) — каждый, если `existsSync`;
    - `linux`: `rsvg-convert` (id `rsvg-convert`) в PATH из `env.PATH`; затем `google-chrome`/`google-chrome-stable` (id `chrome`), `chromium`/`chromium-browser` (id `chromium`), `microsoft-edge`/`microsoft-edge-stable` (id `edge`) — первый найденный на каждую id-группу, каждый — отдельный кандидат;
    - `win32`: Chrome по `env.PROGRAMFILES`, `env['PROGRAMFILES(X86)']`, `env.LOCALAPPDATA` + `\Google\Chrome\Application\chrome.exe`, затем `chrome.exe` в PATH; Edge — те же места `\Microsoft\Edge\Application\msedge.exe` и `msedge.exe` в PATH (PATH-поиск по `path.delimiter` из `env.PATH`/`env.Path`);
    - иная ОС → `[]`.
    Кандидаты с id, входящей в `options.disabled`, вызывающим кодом отфильтровываются.
  - `renderSvgToPng(svg, options = {})` → синхронно; **никогда не бросает**:
    - успех: `{ok:true, png: Buffer, renderer: id}` (id ∈ `sips|rsvg-convert|chrome|chromium|edge`);
    - отказ: `{ok:false, reason: 'invalid_svg' | 'invalid_dimensions' | 'unavailable' | 'failed' | 'invalid_png' | 'too_large'}`.
    - `options` (все необязательны, дефолты продуктовые): `platform` (`process.platform`), `env` (`process.env`), `timeoutMs` (10000), `run` (`child_process.spawnSync`), `existsSync` (`fs.existsSync`), `disabled` (`Set<string>` — общий на сборку, добавляется сбойный кандидат), `deadline` (epoch ms — общий бюджет сборки).
    - Порядок: валидация `validateSvgFragment` → `invalid_svg`; `computeTargetSize` → `invalid_dimensions`; `deadline` уже прошёл → `failed` (без запусков); кандидаты пусты после фильтрации → `unavailable`, иначе `failed`.
    - Temp: `fs.mkdtempSync(path.join(os.tmpdir(), 'guide-svg-'))`; `input.svg` = проверенный SVG + `xmlns="http://www.w3.org/2000/svg"` (если нет) + `width`/`height` корня = целевые W/H + первым потомком `<style>text,tspan{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style>`; для браузеров `input.html` = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:#fff}svg{display:block;width:Wpx;height:Hpx}</style></head><body>…SVG…</body></html>` и `--user-data-dir=<profile>` внутри temp; URL — `url.pathToFileURL(inputHtml).href` (`[Review Focus 3]`).
    - Аргументы: `sips` → `-s format png <input.svg> --out <output.png>`; `rsvg-convert` → `-o <output.png> <input.svg>`; браузер → `--headless=new --disable-gpu --hide-scrollbars --no-sandbox --disable-background-networking --disable-extensions --no-first-run --user-data-dir=<profile> --window-size=<W>,<H> --screenshot=<output.png> <file-url>`.
    - Запуск: `run(command, args, { timeout: effTimeout, killSignal: 'SIGKILL', stdio: 'ignore', windowsHide: true, shell: false, maxBuffer: 0 })`, где `effTimeout = max(1, min(timeoutMs, deadline - now))`; **`result.error` (таймаут/spawn-ошибка) → `disabled.add(id)` и переход к следующему**; обычный ненулевой код → только переход.
    - Успех кандидата: код 0, файл существует, размер ≤ `MAX_IMAGE_BYTES`, `parsePngSize` даёт стороны ≤ `MAX_PNG_SIDE`, положительные и **равные целевым W/H** → `{ok:true, png, renderer}`; любая проверка → следующий кандидат (причина/сырой вывод не логируются и не возвращаются).
    - `finally`: `fs.rmSync(dir, {recursive:true, force:true})` при любом исходе.
    - Исключение внутри `run`/ФС → `try/catch` → `{ok:false, reason:'failed'}`.
  - `parsePngSize(buf)` → `{ok:true, width, height}` | `{ok:false}`: сигнатура `89 50 4E 47 0D 0A 1A 0A`, чанк `IHDR` (длина 13, тип `IHDR`), `width = readUInt32BE(16)`, `height = readUInt32BE(20)` — положительные целые ≤ 4096 (без проверки площади — она в `validatePptx`).

- [ ] **Step 1: Написать падающие тесты `svg-render.test.cjs`**

Каркас: `const { test } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const { computeTargetSize, resolveRenderers, renderSvgToPng, parsePngSize } = require('./svg-render.cjs');` + локальный хелпер `makeFakePng(w, h)` (сигнатура + IHDR-чанк с w/h, ≥ 24 байт).

Тесты (имена и ключевые проверки):
```js
test('computeTargetSize: spec examples', () => {
  // '<svg viewBox="0 0 960 420">' → 1920×840; 480×240 → 960×480;
  // 10×10 → 640×640 (min width); 4000×1000 → 2560×640 (max side)
});
test('computeTargetSize: width/height fallback and invalid', () => {
  // без viewBox, width="480" height="240" → 960×480; '480px' → ок;
  // нет размеров / 0 / отрицательное / не число → invalid_dimensions
});
test('resolveRenderers: darwin order with injected existsSync', () => {
  // все пути есть → [sips, chrome, chromium, edge] (kind: sips/browser);
  // без /usr/bin/sips → начинается с chrome; ничего нет → []
});
test('resolveRenderers: linux PATH candidates', () => {
  // env.PATH с rsvg-convert + chromium → порядок [rsvg-convert, chromium];
  // google-chrome и google-chrome-stable → ровно один кандидат id 'chrome'
});
test('resolveRenderers: win32 env paths and PATH', () => {
  // PROGRAMFILES/LOCALAPPDATA chrome.exe → id 'chrome'; msedge.exe в PATH → 'edge';
  // другой Путь разделитель path.delimiter
});
test('resolveRenderers: unsupported platform → []', () => {});
test('renderSvgToPng: sips success writes png and cleans temp', () => {
  // инъекция run: фиксирует аргументы, пишет makeFakePng(целевые W,H) в --out,
  // возвращает {status:0}; → ok, renderer 'sips'; temp-каталог из args удалён после вызова
});
test('renderSvgToPng: falls back to browser when sips fails', () => {
  // [Review Focus 3] sips → {status:1}; chrome → status 0 + png;
  // аргументы chrome содержат '--headless=new', '--screenshot=', '--user-data-dir='
  // и 'file://' URL, полученный через pathToFileURL (содержит file:// и не содержит 'file:/// ' с пробелом)
});
test('renderSvgToPng: timeout disables candidate for the rest of build', () => {
  // [Review Focus 2] run возвращает {error: new Error('ETIMEDOUT')} для sips;
  // → ok:false 'failed'; opts.disabled (общий Set) содержит 'sips';
  // повторный вызов с тем же disabled больше не запускает sips (run не вызван для sips)
});
test('renderSvgToPng: invalid png or wrong dimensions → next candidate', () => {
  // первый кандидат пишет битую подпись / makeFakePng с другими размерами → второй кандидат успешен
});
test('renderSvgToPng: reasons for unavailable/failed/invalid_svg/invalid_dimensions', () => {
  // кандидатов нет → 'unavailable'; все попытки с кодом 1 → 'failed';
  // '<script>' → 'invalid_svg'; svg без размеров → 'invalid_dimensions'
});
test('renderSvgToPng: deadline exceeded skips spawn', () => {
  // deadline в прошлом → ok:false 'failed', run не вызван ни разу
});
test('renderSvgToPng: never throws and never uses shell', () => {
  // run бросает исключение → ok:false 'failed';
  // в opts каждого вызова: shell === false, stdio 'ignore', killSignal 'SIGKILL',
  // timeout число > 0; аргументы содержат только фиксированные флаги и temp-пути
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/svg-render.test.cjs`
Expected: FAIL — `Cannot find module './svg-render.cjs'`.

- [ ] **Step 3: Реализовать `svg-render.cjs`**

Структура: константы; `parsePngSize`; `computeTargetSize` (парсинг viewBox/width-height + порядок масштаба из `Interfaces`); `findInPath(name, env, existsSync)` (внутренний); `resolveRenderers`; сборка temp-файлов; `renderSvgToPng` по псевдокоду из `Interfaces` с внешним `try/catch` и `finally`-очисткой. Никаких сетевых вызовов и shell.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/svg-render.test.cjs && node --check scripts/svg-render.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/svg-render.cjs guide/skills/slides/scripts/svg-render.test.cjs
git commit -m "feat: add svg-render module with per-OS renderer chain"
```

---

### Task 5: `pptx.cjs` — `validatePptx`: проверки media/PNG/связей

**Files:**
- Modify: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Consumes: существующие `parseZip`, `validatePackage`, `parseXmlDocument`, `REL_TYPES` (+ новая запись); `parsePngSize` из `./svg-render.cjs` (Task 4); тестовые store-ZIP-writer/ZIP-reader из `pptx.test.cjs`.
- Produces:
  - `REL_TYPES.image = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'` (входит в `ALLOWED_REL_TYPES` автоматически).
  - Новая константа: `MAX_IMAGE_BYTES = 5 * 1024 * 1024` (лимит размера PNG-части в валидаторе).
  - Новые проверки в `validatePackage`/`validatePptx` (коды: `invalid_image` — PNG/имена/Content_Types/структура `p:pic`; `invalid_rel` — связи):
    1. Части `ppt/media/*` обязаны совпадать `^ppt/media/image(\d+)\.png$`, нумерация без пропусков с 1; посторонний файл → `invalid_image`.
    2. Каждый PNG: `parsePngSize` (сигнатура/IHDR, положительные стороны ≤ 4096, площадь ≤ 16 000 000) + размер ≤ `MAX_IMAGE_BYTES`; иначе `invalid_image`.
    3. `[Content_Types].xml`: при наличии media обязателен `<Default Extension="png" ContentType="image/png"/>`; media-частей без PNG быть не может (п. 1); без media пакет проходит как раньше (`[Review Focus 5]`).
    4. Связи: `Type=.../image` допустима только в `ppt/slides/_rels/slideN.xml.rels`; `Target` обязан разрешаться в существующую `ppt/media/`-часть; каждый media-файл должен быть на кого-то сослан хотя бы одним слайдом; каждое image-отношение слайда должно использоваться в `<p:pic>` этого слайда через `a:blip/@r:embed`; каждый `<p:pic>` обязан ссылаться на существующее image-отношение того же слайда; `p:pic` без `p:blipFill/a:blip/@r:embed` или с `r:embed` на не-image отношение → `invalid_image`. Нарушения связей → `invalid_rel`.
    5. Существующие запреты (`TargetMode="External"`, `a:hlinkClick`, `r:link`, `p:oleObj`) действуют на все части, включая новые.
  - Сигнатура `validatePptx(buffer)` и её экспорт не меняются.

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs`**

Хелпер теста: `makeFakePng(w, h)` (сигнатура + IHDR) и `storeZip(parts)` — уже есть/дописать по образцу существующих. Тесты (сборка пакета вручную через store-ZIP-writer: `[Content_Types].xml` + rels + слайд с `p:pic` + media):
```js
test('validatePptx: accepts hand-built package with media', () => {
  // media image1.png (валидный makeFakePng), Default png в Content_Types,
  // slide rels с image-отношением, slide.xml с <p:pic><a:blip r:embed="rId2"/>
  // → ok:true ([Review Focus 5] — позитивный контракт)
});
test('validatePptx: rejects invalid png signature/IHDR/dims/oversize', () => {
  // битая сигнатура; IHDR-длина не 13; размер0/4097; площадь >16М (например 5000×4000);
  // файл >5МБ (Buffer.alloc) → каждый ok:false, reason 'invalid_image'
});
test('validatePptx: rejects media violations', () => {
  // media без Default png; ppt/media/other.txt; image2 без image1 (пропуск);
  // orphan media (никто не ссылается); rel target в несуществующий media;
  // image-отношение в presentation rels (не в slide rels) → invalid_image/invalid_rel по таблице
});
test('validatePptx: rejects pic/rel mismatches', () => {
  // p:pic без r:embed; r:embed на несуществующий rId; r:embed на slideLayout-отношение;
  // image-отношение не использовано ни одним p:pic → по таблице из Interfaces
});
test('validatePptx: package without media still passes', () => {
  // прежний пакет без ppt/media → ok:true (обратная совместимость)
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — пакет с media отклоняется (`invalid_*` от прежнего валидатора) либо тест отсутствует.

- [ ] **Step 3: Реализовать media-проверки в `validatePackage`**

Добавить `REL_TYPES.image`, константы, блоки проверок 1–5 из `Interfaces` в `validatePackage` (после существующих проверок slides/notes, до/вместе с проверкой дерева XML — по структуре файла). Существующие проверки не ослаблять.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS (все прежние тесты зелёные — пакеты без media не задеты).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: validate media png parts, image rels and p:pic in validatePptx"
```

---

### Task 6: `pptx.cjs` — `prepareImages`, раскладка картинок, OOXML media, `buildPptx(plan, options)`

**Files:**
- Modify: `guide/skills/slides/scripts/pptx.cjs`
- Test: `guide/skills/slides/scripts/pptx.test.cjs`

**Interfaces:**
- Consumes: `svg-render.cjs` → `renderSvgToPng` (дефолтный рендерер), `parsePngSize`; `validatePptx` media-проверки (Task 5); `validateSvgFragment` (Task 1/2); существующие `buildRelsXml`, `escapeXmlAttr`, `groupShapeXml`, алгоритм подбора `scale` в `buildSlideShapes`.
- Produces:
  - Новые константы: `MAX_PPTX_IMAGES = 100`, `MAX_MEDIA_BYTES = 12 * 1024 * 1024`, `TOTAL_RENDER_BUDGET_MS = 60000`.
  - `buildPptx(plan, options = {})` → `Buffer`; `options.renderSvg` — функция `(svg, opts) => {ok, png|reason}` для тестов (дефолт — `renderSvgToPng`). Порядок: `validatePlan` → `INVALID_PLAN`; `prepareImages` (не бросает); `buildPackageParts(plan, prepared)`; размер всех частей (строки UTF-8 + буферы media) > `MAX_PPTX_BYTES` → `BUILD_FAILED 'too_large'`; ZIP; `validatePptx` → `BUILD_FAILED`. Ошибки `INVALID_PLAN`/`BUILD_FAILED` сохраняются.
  - `prepareImages(plan, renderSvg)` → `{ media, images }`:
    - `media`: массив `{ png: Buffer, widthPx, heightPx, renderer }`, индексация с 1 = `imageN.png`;
    - `images`: `Map<slideIndex0, Map<blockIndex0, { mediaIndex, widthPx, heightPx, label }>>` — только блоки с успешным изображением;
    - кэш по строке `svg` (успешный → mediaIndex, неудачный → `null`, повтор без рендера); счётчик попыток ≤ `MAX_PPTX_IMAGES = 100` (уникальные SVG, превышение → `null`); общий `deadline = Date.now() + TOTAL_RENDER_BUDGET_MS` и `disabled = new Set()` передаются в `renderSvg(svg, { deadline, disabled })`; исключение `renderSvg` → `null` (сборка не падает);
    - PNG от рендера перепроверяется: `parsePngSize` (положительные стороны) + размер ≤ `MAX_IMAGE_BYTES`; иначе `null`;
    - сумма `png.length` ≤ `MAX_MEDIA_BYTES = 12 МБ`; превышение → этот блок `null` (ранее добавленные сохраняются).
  - Контракт media/rId/id (MINOR 5), используемый всеми слоями:
    - `buildSlideRels(slideIndex, hasNotes, mediaIndexes: number[])` → `{ xml, rIdByMedia: Map<number, string> }`; `rId1` = slideLayout, `rId2` = notesSlide (если есть), изображения далее подряд: первый rId изображения = `hasNotes ? 'rId3' : 'rId2'`, `Target = '../media/imageK.png'`.
    - `buildSlideXml(slide, images, rIdByMedia)` (оба последних — `undefined` без картинок): `buildSlideShapes(slide, images)`; id фигур и картинок — сплошная нумерация с 2 (`Shape N` / `Picture N`), картинка получает `r:embed = rIdByMedia.get(mediaIndex)` и `descr = escapeXmlAttr(label)`.
    - `buildSlideShapes(slide, images)`: для `block.type === 'visual'` с записью в `images` по индексу блока — `makePicture(block, info)`, иначе прежний `makeVisual`.
    - `makePicture(block, {widthPx, heightPx, mediaIndex, label})`: `height(scale, w)` = `max(1, round(min(round(w * heightPx / widthPx), MAX_VISUAL_H) * scale))`, где `MAX_VISUAL_H = Math.round((SLIDE_H - 2 * MARGIN_Y) * 0.6)`; `emit(x, y, w, h, scale, out)` вписывает картинку: `k = min(w / widthPx, h / heightPx)`, `drawW = round(widthPx * k)`, `drawH = round(heightPx * k)`, центрирование, `out.push({ kind: 'picture', x, y, cx: drawW, cy: drawH, mediaIndex, label })` — без карточки/фона; `label` текстом не выводится.
    - `renderPicture(pic, id, rId)` → `<p:pic>` по XML из спеки §5.5 (`p:cNvPr id name="Picture <id>" descr`, `a:blip r:embed`, `a:stretch`, `a:xfrm` с `pic.x/y/cx/cy`, `prst="rect"`); никаких `hlinkClick`/`r:link`/`srcRect`.
    - `buildContentTypes(slideCount, hasNotes, notesIndexes, hasImages)` → при `hasImages` добавляет `<Default Extension="png" ContentType="image/png"/>`; без картинок — прежний XML побайтно.
    - `buildPackageParts(plan, prepared)` → `[name, string|Buffer]`: media-части `ppt/media/imageK.png` (Buffer) добавляются в конец списка после notes-частей; слайды получают `buildSlideRels` + `buildSlideXml` с картой картинок.
    - Текстовые слайды без картинок сериализуются как раньше (отсутствие PNG → пакет без `ppt/media/*`, без `p:pic`, без `Default png`).
  - Существующая раскладка `scale` (бинарный поиск) и фильтр выхода за границы слайда работают без изменений; картинки масштабируются тем же `scale`.

- [ ] **Step 1: Написать падающие тесты `pptx.test.cjs`**

Хелпер: `fakeRender(w, h)` → `renderSvg`-мок, возвращающий `{ok:true, png: makeFakePng(w, h), renderer:'sips'}`; счётчик вызовов для лимитов.
```js
test('buildPptx: embeds rendered svg as native picture', () => {
  // план со слайдами visual.svg (viewBox 0 0 960 420) → mock ok 1920×840;
  // в пакете: ppt/media/image1.png; <p:pic> с r:embed и descr = label (XML-экранирован);
  // rels слайда: Type=.../image Target=../media/image1.png; Default png;
  // validatePptx ok; label отсутствует как <a:t>текст</a:t> ([Review Focus 4])
});
test('buildPptx: dedupes identical svg to one media file', () => {
  // одна и та же строка svg на двух слайдах → ровно image1.png, два <p:pic>,
  // renderSvg вызван 1 раз; rels обоих слайдов указывают на ../media/image1.png
});
test('buildPptx: render failure or exception keeps label card', () => {
  // mock {ok:false, reason:'failed'} и mock, бросающий исключение →
  // сборка успешна, p:pic нет, карточка с label на месте (validatePptx ok)
});
test('buildPptx: partial rendering mixes pictures and cards', () => {
  // первый svg — ok, второй — fail → первый слайд с картинкой, второй с карточкой
});
test('buildPptx: oversized or invalid png from renderer → label card', () => {
  // [Review Focus 4] mock возвращает Buffer >5МБ и битую подпись → подпись, сборка ok
});
test('buildPptx: media budget and render cap degrade to labels', () => {
  // [Review Focus 4] mock, чей png 7МБ: первый блок ок (7МБ ≤12МБ), второй превысил бы
  // → подпись, media только image1; 101 уникальный svg (mock ok) → с 101-го подпись,
  // renderSvg вызван ровно 100 раз
});
test('buildPptx passes shared deadline and disabled set to renderer', () => {
  // [Review Focus 2b] mock фиксирует opts: deadline ≈ now+60000 (число), disabled — Set;
  // после {error} в opts.disabled mock добавляет id — сборка не падает
});
test('buildPptx: picture layout stays in bounds with preserved aspect', () => {
  // [Review Focus 4] картинка 1920×840 в блоке: из slide.xml координаты x,y,cx,cy —
  // целые, x≥0, y≥0, x+cx ≤ 12192000, y+cy ≤ 6858000, cx/cy ≈ 1920/840 (±1 EMU-округление)
});
test('buildPptx: plan without svg produces package without media', () => {
  // [Review Focus 5] старый план: нет ppt/media/*, нет <p:pic>, нет Default png;
  // валидация ok; svg-невалидный план → INVALID_PLAN
});
```

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs`
Expected: FAIL — `buildPptx(plan, options)` игнорирует options / нет `ppt/media`.

- [ ] **Step 3: Реализовать `prepareImages`, раскладку и media-OOXML**

Порядок: `require('./svg-render.cjs')`; константы лимитов; `prepareImages`; `makePicture`/`renderPicture`; правки `makeBlockItems`/`buildSlideShapes`/`buildSlideXml`/`renderShape`-диспетчеризации/`buildSlideRels` (возврат `{xml, rIdByMedia}`)/`buildContentTypes`/`buildPackageParts`; новый `buildPptx(plan, options)` с общим `deadline`/`disabled`. Старые пути без картинок не меняются.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/pptx.test.cjs && node --check scripts/pptx.cjs`
Expected: PASS (все прежние тесты зелёные — включая побайтовые проверки структуры пакета).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/pptx.cjs guide/skills/slides/scripts/pptx.test.cjs
git commit -m "feat: render svg to png and embed native pictures in pptx build"
```

---

### Task 7: `server.cjs` — промпт экспорта и CLI-контракты

**Files:**
- Modify: `guide/skills/slides/scripts/server.cjs` (только строка `buildExportPrompt`, ~строка 830)
- Test: `guide/skills/slides/scripts/server.test.cjs`, `guide/skills/slides/scripts/export-pptx.test.cjs`

**Interfaces:**
- Consumes: `buildPptx` с дефолтным рендерером (Task 6) — маршруты/логика сервера не меняются.
- Produces:
  - `buildExportPrompt`: фраза «блок visual — подпись/описание вместо SVG» заменяется на дословное правило: «блоки visual с полем svg не изменяй, не удаляй и не добавляй; подпись label можно уточнять, если это не искажает смысл»; в предложении про принятие плана добавляется «и все изображения (svg)» к списку сохраняемого («сохранены все слайды, их порядок, все числа, ключевые слова и все изображения (svg) исходного плана»).
  - `server.test.cjs`: новый статический тест читает исходник `server.cjs` и проверяет: новая фраза присутствует, старая «подпись/описание вместо SVG» отсутствует.
  - `export-pptx.test.cjs`: CLI без новых флагов; добавляются контракты: `plan` кладёт `svg` в JSON-план колоды с SVG; `build` плана с `svg` завершается `{"ok":true}` и `check` принимает результат (на macOS рендерер может сработать — media, может деградировать — карточка; тест принимает оба исхода, проверяя только exit 0 и `check` ok); `check` принимает пакет с media (собранный `build`).

- [ ] **Step 1: Написать падающие тесты**

`server.test.cjs`:
```js
test('static: export prompt protects visual svg field', () => {
  const src = fs.readFileSync(path.join(ROOT, 'guide/skills/slides/scripts/server.cjs'), 'utf8');
  assert.ok(src.includes('не изменяй, не удаляй и не добавляй'), 'prompt should protect svg');
  assert.ok(src.includes('изображения (svg)'), 'prompt should mention svg preservation');
  assert.equal(src.includes('подпись/описание вместо SVG'), false, 'old phrase removed');
});
```
`export-pptx.test.cjs`: тесты `plan: visual svg present in json plan` (мини-колода с `<svg viewBox="0 0 10 10"><rect …/></svg>` → в JSON `blocks[0].type === 'visual'` и `typeof svg === 'string'`) и `build: plan with svg builds and check accepts` (см. `Interfaces`).

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs scripts/export-pptx.test.cjs`
Expected: FAIL — старая фраза ещё в промпте / `svg` нет в плане CLI.

- [ ] **Step 3: Обновить `buildExportPrompt`**

Заменить фразы по `Interfaces` (только текст, ничего больше в `server.cjs` не менять).

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/server.test.cjs scripts/export-pptx.test.cjs && node --check scripts/server.cjs`
Expected: PASS (прежние тесты сервера и CLI зелёные).

- [ ] **Step 5: Коммит**

```bash
git add guide/skills/slides/scripts/server.cjs guide/skills/slides/scripts/server.test.cjs guide/skills/slides/scripts/export-pptx.test.cjs
git commit -m "feat: protect visual svg in export prompt and pin cli contracts"
```

---

### Task 8: Документация и статические контракты

**Files:**
- Modify: `guide/agents/slide-pptx.md`, `guide/agents/guide.md`, `guide/skills/slides/SKILL.md`, `manual_docs/how-to/export-pptx.md`, `manual_docs/reference/slides-qa-api.md`
- Test: `guide/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: поведение Tasks 1–7 (цепочка рендереров, fallback, лимиты).
- Produces (формулировки фиксируются, статические тесты проверяют токены дословно):
  - `slide-pptx.md`: правило — блоки `visual` и поле `svg` не изменять и не удалять; `label` можно уточнять; не выдумывать описания картинок сверх `label`. Токены для `cli.test.cjs`: `visual`, `svg`, `не удаляй` (тело агента; прежние токены контракта сохраняются).
  - `guide.md`: в разделе экспорта — SVG переносится как картинка, если в системе есть рендерер, иначе подпись. Токен: `рендерер`.
  - `SKILL.md`: правило «SVG → visual» (строки ~225, ~243) переписывается: `visual` может содержать `svg`; `build` пытается встроить PNG через системную цепочку (`sips`/`rsvg-convert`/Chrome/Edge), при недоступности — карточка с `label`; картинка не редактируется в PowerPoint; лимиты (≤100 рендеров, PNG ≤5 МБ, media ≤12 МБ, бюджет 60 с). Токены: `sips`, `rsvg-convert`, `visual.svg`. Заголовок `### Субагенты и inline SVG` и его проверки не трогаются.
  - `export-pptx.md`: раздел про SVG — картинка/график становится изображением при наличии поддерживаемого рендерера; иначе подпись; картинка не редактируется; инструкция проверки (открыть `.pptx`, картинка на месте, текст редактируется, `ppt/media/*.png` в ZIP). Токен: `рендерер`.
  - `slides-qa-api.md`: примечание — `POST`/`GET /pptx` и коды ошибок прежние; `build` может встраивать PNG; без рендерера экспорт не падает (подписи). Токен: `PNG`.
  - `cli.test.cjs`: расширить существующий `test('static: slide-pptx agent, guide and skill export contract', …)` и связанные проверки токенами из этого списка; **прежние токены/проверки не удалять** (все существующие тесты `cli.test.cjs` остаются зелёными).

- [ ] **Step 1: Написать/обновить статические тесты `cli.test.cjs`**

Добавить токены из `Produces` в соответствующие проверки (slide-pptx, guide.md, SKILL.md, manual_docs); для новых файлов — проверка присутствия фраз; для старых формулировок («Правило `SVG → visual`: при экспорте inline SVG не переносится») — проверка отсутствия.

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — токены отсутствуют в доках.

- [ ] **Step 3: Обновить документы**

Правки строго по `Produces`; не трогать frontmatter агентов, маршруты/коды в API-справочнике и разделы, не связанные с экспортом.

- [ ] **Step 4: Запустить тесты и линт**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs && node --check scripts/server.cjs`
Expected: PASS.

- [ ] **Step 5: Коммит**

```bash
git add guide/agents/slide-pptx.md guide/agents/guide.md guide/skills/slides/SKILL.md manual_docs/how-to/export-pptx.md manual_docs/reference/slides-qa-api.md guide/skills/slides/scripts/cli.test.cjs
git commit -m "docs: document svg image export and renderer fallback"
```

---

## Project Context Changes

На шаге 12a (после approve плана) обновляется `docs/project-context.md`:

- §5 «Домены / модули»: добавить пункт `svg-render.cjs` (растеризация SVG→PNG через опциональные системные рендереры, бюджет/лимиты, без npm-зависимостей); в пункте `pptx.cjs` упомянуть `visual.svg`, `prepareImages`, media-части и `p:pic`; в пункте `qa.cjs` — `validateSvgFragment`.
- Раздел стека/ограничений («ноль зависимостей»): уточнить — npm-зависимостей нет, но для SVG-картинок опционально используются системные `sips` (macOS), `rsvg-convert`/Chrome/Chromium/Edge (Linux), Chrome/Edge (Windows), с деградацией до текстовой подписи; новых env/настроек нет.
- §10 «Тестирование»: добавить `svg-render.test.cjs` в список unit-тестов; `qa.test.cjs`/`pptx.test.cjs` упомянуть в существующих пунктах с новым покрытием.
- §12 «Безопасность»: дополнить — SVG из плана повторно проходит `validateSvgFragment`; запуск рендереров только `spawnSync` без shell через temp-файлы; лимиты рендера (100/5 МБ/12 МБ/10 с/60 с) с деградацией до подписи.

## Cross-Entry Reconciliation

File-set плана (`qa.cjs`, `qa.test.cjs`, `pptx.cjs`, `pptx.test.cjs`, `server.cjs`, `server.test.cjs`, `export-pptx.test.cjs`, `cli.test.cjs`, `SKILL.md`, `guide.md`, `slide-pptx.md`, доки) пересекается с active-entries по сценариям `qa.test.cjs:1`, `pptx.test.cjs:1`, `server.test.cjs:1`, `cli.test.cjs:1`, `export-pptx.test.cjs:1` (`svg-render.test.cjs:1` — новый файл, пересечений нет). Пересечения по числу сценариев:

- `2026-12-29-pptx-export.md` — 4 (`pptx`, `export-pptx`, `server`, `cli`);
- `2026-12-21-guide-subagents.md` — 3 (`qa`, `server`, `cli`);
- `2026-12-21-slide-groups.md` — 3 (`qa`, `server`, `cli`);
- `2026-12-19-slides-qa-chat.md` — 3 (`qa`, `server`, `cli`);
- `2026-12-18-slides-qa.md` — 3 (`qa`, `server`, `cli`);
- вне cap: `2026-12-20-guide-topics-isolation.md` (2), `2026-12-20-home-new-topic-button.md` (2), `2026-12-25-guide-test-agents.md` (2), `2026-12-26-github-publication.md` (1).

Cap ≤ 5, порядок: число пересекающихся сценариев desc, затем `added` desc → в отчёт 13f: `2026-12-29-pptx-export`, `2026-12-21-guide-subagents`, `2026-12-21-slide-groups`, `2026-12-19-slides-qa-chat`, `2026-12-18-slides-qa`.

На шаге 13f: для выбранных entries — existence их сценариев (`test -f`); наши правки дописывают новые тесты в конец `qa.test.cjs`/`pptx.test.cjs`/`server.test.cjs`/`cli.test.cjs`/`export-pptx.test.cjs`, существующие тесты и их имена не меняются (меняются только осознанные ожидания в `pptx.test.cjs`); `svg-render.test.cjs` — новый; перепроверка — полным `cd guide/skills/slides && node --test`.

## Regression Risk + Scenarios (entry на шаге 12a)

Сигналы матрицы: изменение существующей библиотеки с публичным контрактом (`pptx.cjs`/`qa.cjs`) + новый модуль рендера процессов + cross-layer (сервер/агенты/доки, ≥3) → `MEDIUM`. На шаге 12a обновляется `regression/entries/2026-12-29-pptx-export.md`:

- в `risk` добавить `slides-svg-render: MEDIUM`;
- добавить сценарий:
  ```md
  - `guide/skills/slides/scripts/svg-render.test.cjs:1` — computeTargetSize/resolveRenderers/renderSvgToPng, бюджет и очистка temp
    run: cd guide/skills/slides && node --test scripts/svg-render.test.cjs
    workdir: .
  ```
- расширить `[Manual]`: после экспорта демо-колоды с SVG-пейзажем и SVG-графиком убедиться, что `ppt/media/*.png` присутствуют, картинки видны на слайдах, текст редактируется, файл открывается без восстановления; отдельно — при отсутствии рендера (юнит-тест с инъекцией) сборка даёт подписи и `ok: true`.

## Spec Coverage Matrix

| Требование спеки | Задача |
|---|---|
| §1 «Зачем», §2 «Цели» (SVG→PNG-картинка, только SVG растрируется, цепочка по ОС, fallback успешен, ноль npm, план v1 обратно совместим, валидный OOXML, доки) | Tasks 1–8; Project Context Changes |
| §3 «Не-цели и анти-цели» (без растризации слайда/DrawingML/новых deps/настроек/маршрутов; без падений, повреждений, инъекций, утечек temp) | Global Constraints; Tasks 4–6 (security-тесты) |
| §4 «Принятые решения» (per-OS цепочки, fallback-подпись, `visual.svg`, `planPreservesDraft`, 2×/640…2560, шрифт в temp-копии, PNG в media + dedupe + alt=`label`) | Tasks 2–6 |
| §5.1 «Компоненты и файлы» (новые/изменяемые файлы) | File Structure |
| §5.2 поток экспорта (черновой план с `svg`, атомарная запись, приём ИИ после двух проверок, fallback на черновой, сборка сервером, HTTP-контракт без изменений, деградация без рендера) | Tasks 2, 3, 6; server-логика не меняется (Task 7 — только текст промпта) |
| §5.3 формат плана (`visual.svg`, лимит 256 КБ вместо MAX_STRING, `validateSvgFragment`, без `xmlns`, `svg` вне видимого текста, коды ошибок, `MAX_PLAN_BYTES` прежний) | Task 2 |
| §5.3 `serializeSvgNode` (детерминизм, сущности→XML-экранирование, control-символы, порядок атрибутов, без `xmlns`, самозакрывающиеся, результат валиден, усечение не трогает `svg`) | Task 2 |
| §5.3 `planPreservesDraft` (мультимножество per-group, `images_changed`, `label` в тексте, `svg` — нет) | Task 3 |
| §5.3 `validateSvgFragment` (паритет правил, один корень, лимит, без исключений) | Task 1 |
| §5.4 `svg-render.cjs`: экспорты, опции/дефолты, «никогда не бросает» | Task 4 |
| §5.4 целевой размер (viewBox→width/height, 2×, 640/2560, примеры) | Task 4 |
| §5.4 temp-файлы (mkdtemp, xmlns/width/height/`<style>`, HTML-обёртка, `--user-data-dir`, `finally`-очистка) | Task 4 |
| §5.4 `resolveRenderers` (таблица darwin/linux/win32/другие, PATH-поиск, `path.delimiter`) | Task 4 |
| §5.4 запуск (spawnSync без shell, флаги sips/rsvg/браузеров, проверки кода/PNG/размеров, `stdio:'ignore'`, переход по кандидатам, безопасные логи) | Task 4 |
| §5.5 `buildPptx(plan, options)` (`renderSvg`, порядок шагов, лимиты 100/5 МБ/12 МБ, дедупликация, бюджет 20 МБ, `validatePptx`) | Task 6 |
| §5.5 раскладка (`MAX_VISUAL_H` 60%, `emit`-вписывание, без карточки, `label`→`descr`, общий `scale`) | Task 6 |
| §5.5 OOXML (`REL_TYPES.image`, `Default png`, `ppt/media/imageN.png`, rId после layout/notes, `<p:pic>` c `id`/`descr`/`r:embed`, без внешних ссылок, побайтовая идентичность без PNG) | Tasks 5, 6 |
| §5.5 `validatePptx` (имена/numpng, PNG-проверки, Content_Types, связи в обе стороны, `p:pic`, запреты, обратная совместимость) | Task 5 |
| §5.6 CLI (`plan`/`build`/`check` без новых флагов, stdout/коды прежние, `check` проверяет media) | Task 7 |
| §5.7 `buildExportPrompt` (правило про `svg`, актуализация текста; маршруты/логика не меняются) | Task 7 |
| §5.7 `slide-pptx.md`, `guide.md`, `SKILL.md`, `export-pptx.md`, `slides-qa-api.md`, `project-context.md`, regression entry | Task 8; Project Context Changes; Regression Risk |
| §6 «Безопасность» (недоверенный SVG/план, spawnSync без shell, temp-only, лимиты/деградация, headless-флаги, проверка вывода, приватность логов, DoS) | Tasks 1–6 (тесты в Steps), Global Constraints |
| §7 `qa.test.cjs` (приём/отклонение/паритет) | Task 1 |
| §7 `pptx.test.cjs` (deckHtmlToPlan/validatePlan/planPreservesDraft/buildPptx/validatePptx — все перечисленные сценарии; 228 прежних зелёные) | Tasks 2, 3, 5, 6 |
| §7 `svg-render.test.cjs` (размеры, кандидаты, запуск/таймаут/очистка, аргументы/без shell) | Task 4 |
| §7 `cli.test.cjs`/`server.test.cjs` (статические контракты, маршруты/коды не изменились) | Tasks 7, 8 |
| §7 ручная проверка macOS (демо-колода, `ppt/media/*.png`, Keynote/PowerPoint, текст редактируется) | Regression entry `[Manual]` (шаг 12a) + шаг 15/16 |
| §7 команды проверки (TEST/LINT, BUILD/E2E/OBSERVABILITY `none`) | Global Constraints; шаг 15 |
| §8 «Риски» (точность рендера, Windows/Linux не вживую, Chrome-версии, нередактируемость, стек веток, `MIN_RENDER_WIDTH`) | Task 4 (деградация), Tasks 6–7 (fallback), Execution Handoff |

## Spec Follow-Up (не блокирует Approve)

Находки Spec Review round 1 (`revise`, 1 Critical / 4 Important / 5 Minor) транслированы в план; spec-файл не переписывается (подписан на гейте 10):

| # | Находка | Где реализовано |
|---|---|---|
| C1 | Хвостовые слайды кандидата не проверяются на SVG (инъекция) | Task 3: глобальный инвариант мультимножества после жадного цикла; тест `rejects svg injected into tail candidate slides` `[Review Focus 1]` |
| I2 | SVG-проверка должна быть внутри жадного цикла (`failure='images_changed'`, `continue`) | Task 3: шаг 3 (порядок checks numbers→words→images); тест `rejects svg removal/change/duplication/insertion` |
| I3 | Нет общего бюджета рендера; сбойный рендерер не отключается (блокировка event loop) | Task 4: `deadline`/`disabled`/`effTimeout` в `renderSvgToPng`, тесты `timeout disables candidate…`/`deadline exceeded…` `[Review Focus 2]`; Task 6: общий deadline/disabled в `buildPptx`, тест `passes shared deadline and disabled set…` `[Review Focus 2b]` |
| I4 | `file://` конкатенация ломается на Windows/пробелах | Task 4: `url.pathToFileURL(...).href`, тест `falls back to browser…` `[Review Focus 3]` |
| I5 | Не зафиксирован интерфейс media/rId/id между подготовкой и OOXML | Task 6 `Interfaces` (контракт `prepareImages` → `buildSlideRels`/`buildSlideXml`/`renderPicture`, формула rId) |
| m6 | Единый код ошибки невалидного `svg` | Task 2: `invalid_block_field` (контент/тип) + `string_too_long` (только лимит), зафиксировано тестом `rejects invalid svg` |
| m7 | Переиспользовать декодер `qa.cjs` (colon/sol/lpar/rpar/bsol) в `serializeSvgNode` | Task 1 (экспорт `decodeHtmlReferences`) + Task 2 (`serializeSvgNode` декодирует им); тест `qa exports decodeHtmlReferences` |
| m8 | Порядок `computeTargetSize` (2× → min 640 → cap 2560 → clamp ≥1) | Task 4 `Interfaces` (явный порядок) + тесты `spec examples`/`width/height fallback…` |
| m9 | Формулировка счётчика рендеров (уникальные SVG с кэшем) | Task 6: `MAX_PPTX_IMAGES` считает попытки по кэшу уникальных строк; тест `media budget and render cap…` (ровно 100 вызовов при 101 SVG) |
| m10 | `qa.test.cjs`/`export-pptx.test.cjs` в список файлов | File Structure; Tasks 1, 7 |

## Self-Check

Проверки выполнены после написания плана (перед гейтом 12); команды — из корня репозитория.

1. **Покрытие спеки.** Каждый раздел §1–§8 и каждый пункт §7 имеют строку в `## Spec Coverage Matrix` с задачей-владельцем; 10 находок ревью — в `## Spec Follow-Up` с задачей/тестом. Проверка: `grep -c '^| §' docs/superpowers/plans/2027-01-01-pptx-svg-images-plan.md` и сверка заголовков спеки (`grep -n '^#' docs/superpowers/specs/2027-01-01-pptx-svg-images-design.md`).
2. **Непротиворечие follow-up и кодов.** Коды ошибок согласованы между задачами: `invalid_block_field`/`string_too_long` (Task 2), `images_changed` (Task 3), `invalid_svg|invalid_dimensions|unavailable|failed|invalid_png|too_large` (Task 4), `invalid_image`/`invalid_rel` (Task 5), `INVALID_PLAN`/`BUILD_FAILED` (Task 6). Проверка: `grep -n 'invalid_block_field\|images_changed\|invalid_image\|invalid_rel' docs/superpowers/plans/2027-01-01-pptx-svg-images-plan.md`.
3. **Файлы Modify существуют, Create — отсутствуют.** `test -f` для `qa.cjs`, `qa.test.cjs`, `pptx.cjs`, `pptx.test.cjs`, `server.cjs`, `server.test.cjs`, `export-pptx.test.cjs`, `cli.test.cjs`, `guide/agents/slide-pptx.md`, `guide/agents/guide.md`, `guide/skills/slides/SKILL.md`, `manual_docs/how-to/export-pptx.md`, `manual_docs/reference/slides-qa-api.md`, `docs/project-context.md`, `regression/entries/2026-12-29-pptx-export.md`; `test ! -e` для `svg-render.cjs`, `svg-render.test.cjs` (спека/план — уже созданы на шагах 8/11).
4. **Dry-run сверки с кодовой базой.** `grep`: `validateDeckHtml`/`decodeHtmlReferences` экспортируются из `qa.cjs` (после Task 1 — `validateSvgFragment`); `handleBlockElement`/`extractVisualLabel`/`makeVisual`/`buildSlideShapes`/`buildSlideXml`/`buildSlideRels`/`buildContentTypes`/`buildPackageParts`/`buildPptx`/`validatePackage` есть в `pptx.cjs`; `buildExportPrompt` в `server.cjs` (~строка 830); `buildPptx` импортируется в `export-pptx.cjs`; `node --check` всех `scripts/*.cjs` и `bash -n` скриптов — зелёные; baseline до изменений — 228/228.
5. **Тесты публичных швов.** Тесты вызывают только экспортируемые функции (`qa.cjs`, `pptx.cjs`, `svg-render.cjs`); рендерер инжектируется через `options.renderSvg`/`options.run` — без подмены приватных хелперов; статические контракты читают реальные файлы; CLI-тесты — реальный процесс `export-pptx.cjs`.

## Execution Handoff

План сохранён: `docs/superpowers/plans/2027-01-01-pptx-svg-images-plan.md`. После approve на гейте 12 и шага 12a (Project Context Changes + regression entry + коммит `docs: ...`) выполнение — через `superpowers:subagent-driven-development` (рекомендуется для 8 задач с общими интерфейсами `qa.cjs`/`pptx.cjs`/`svg-render.cjs`: свежий implementer + reviewer на задачу, перед каждым диспатчем untrusted-субагента — sanitizer по Точке 2).
