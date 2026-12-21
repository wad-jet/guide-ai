# Slide Groups and Dividers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guide отделяет новые группы слайдов выделенным слайдом-разделителем с классом `group-intro`, а страница колоды показывает кнопки всех групп («Начало» + заголовки разделителей) с переходом по клику и `Shift+←/→`.

**Architecture:** Группы вычисляются на клиенте в `template.html` по корневым `section.group-intro` без изменений API и хранилища. `qa.cjs` разрешает новый класс в `validateDeckHtml` и напоминает о разделителе в `buildPrompt`; правила агента и пользовательская документация описывают поведение.

**Tech Stack:** Node.js ≥ 18 (встроенные модули, ноль npm-зависимостей), inline HTML/CSS/JS в `template.html`, `node:test`, Markdown-правила `.opencode/skills/slides/SKILL.md` и `.opencode/agents/guide.md`, `manual_docs/`.

**Spec:** `docs/superpowers/specs/2026-12-21-slide-groups-design.md`

## Global Constraints

- Node.js ≥ 18, ноль npm-зависимостей; внешних шрифтов/стилей/скриптов/картинок нет.
- `template.html`: только inline CSS и один inline `<script>`; без `<link>`, `<script src>`, `http://`, `https://`.
- HTTP API, `sessions.json`, `bind.sh`, SSE, панель «Чат» и её API не меняются.
- Существующая навигация ‹/›, счётчик `N / M`, `Home`/`End`, `#N`, подсказка `← → / пробел · Home / End` и её `title` сохраняются без изменений.
- Панель групп видна только при 2+ группах (слайд 1 «Начало» + хотя бы один `section.group-intro` с индексом > 0); для старых колод она скрыта.
- Класс `group-intro` ставится только на корневую `<section>`; название группы берётся из первого `h1`/`h2` (trim + схлопывание пробелов) через `textContent`, fallback — `Группа N` (N — номер якоря, 1-based).
- Кнопки групп создаются через DOM API (`createElement`/`textContent`); никакой заголовок слайда не вставляется как HTML.
- `Shift+←/→` работают только при видимой панели групп и фокусе не в поле ввода; на краях групп комбинация гасится (`preventDefault`) без перехода; при скрытой панели поведение Shift+стрелок прежнее (обычный шаг слайда).
- Документация: `manual_docs/how-to/navigate-slides.md` и строка в `manual_docs/index.md`; упомянуть, что `Shift+←/→` работают только при видимой полосе групп, и что без заголовка группа называется порядковым номером якоря (например, «Группа 2»).
- TDD: тест → убедиться, что падает → минимальная реализация → зелёные → commit.

## Review Focus

- Колода без разделителей или с 0/1 слайдом → панель групп скрыта, `groupNav.hidden = true`, класс `has-groups` не ставится, старая навигация работает как раньше. (Статические проверки — Task 2; существующий `template slide navigation static contract` + полный `node --test`.)
- Разделитель с пустым/отсутствующим `h1`/`h2` → кнопка называется «Группа N», а заголовок не вставляется как HTML (`textContent`, без `innerHTML`). (Токены-контракт — Task 2.)
- `Shift+←/→` на первой/последней группе или при фокусе в поле ввода → нет циклического перехода и конфликта с вводом; при скрытой панели Shift+стрелка шагает на один слайд как раньше. (Токены-контракт — Task 2.)
- `group-intro` на слайде 1 → нет дублирующей группы «Начало»; активная группа определяется последним якорем с `index <= n - 1`. (Токены-контракт — Task 2.)
- Открытие колоды по глубокой ссылке `#N` внутри группы → активная кнопка группы подсвечена (`aria-current`); при переносе кнопок на несколько строк верхний отступ секций `has-groups` не перекрывает контент. (Ручной чек-лист в конце плана + статические токены — Task 2.)

## Spec Coverage Matrix

| Требование спеки | Task |
|---|---|
| §5.1 `group-intro` в `ALLOWED_CLASSES`, валидатор принимает разделитель, неизвестные классы отклоняются | Task 1 |
| §5.1 Класс только на корневой `<section>`, пример разделителя | Task 3 (`SKILL.md`) |
| §5.2 Правила Guide: новый вопрос/уточнение + новые слайды → первым разделитель; правка без новых слайдов / первая группа — без разделителя; одна группа = один разделитель, старые не переписываются | Task 3 (`guide.md`) |
| §5.2 Reference `SKILL.md`: `group-intro`, пример, «Начало», правило групп | Task 3 |
| §5.2 Напоминание о `group-intro` в `qa.cjs#buildPrompt` без HTML-примера | Task 1 |
| §5.3 Разметка `groupNav`, якоря «Начало» + разделители, заголовок/fallback, `textContent` | Task 2 |
| §5.3 Видимость при 2+ группах, `has-groups`, скрытие для старых колод | Task 2 |
| §5.3 Кнопки групп: `type=button`, `group-btn`, `title`, `aria-label`, `active`, `aria-current`, клик → `show(anchor.index + 1)` | Task 2 |
| §5.3 Активная группа при `show(n)`, подсветка | Task 2 |
| §5.3 Подсказка `Shift+←→ · группы` + `title`, сохранение старой подсказки | Task 2 |
| §5.3 Клавиатура `Shift+←/→`: соседние якоря, края, `preventDefault`, typing guard, скрытая панель | Task 2 |
| §5.3 Стили `.stage > section.group-intro`, `.stage.has-groups > section`, `.group-nav`, `.group-btn`, `.group-btn.active`, `.group-hint` | Task 2 |
| §5.3 Совместимость 0/1 слайд, `#N`, `body.qa-open`, панель «Чат» | Task 2 (существующие тесты + полный прогон) |
| §5.4 `manual_docs/how-to/navigate-slides.md` (группы, кнопки, клавиши, ограничения) и `manual_docs/index.md` | Task 3 |
| §7 Тест-матрица: `qa.test.cjs`, `server.test.cjs`, `cli.test.cjs`, полный `node --test` | Tasks 1–3 + финальная проверка |

## Cross-Entry Reconciliation

Selection (шаг 11): file-set плана пересекается с целями сценариев всех 4 активных entries (cap ≤ 5; `path:1` в `run: node --test scripts/<file>.test.cjs`, числовых ожиданий нет):

- `regression/entries/2026-12-20-home-new-topic-button.md`
- `regression/entries/2026-12-20-guide-topics-isolation.md`
- `regression/entries/2026-12-19-slides-qa-chat.md`
- `regression/entries/2026-12-18-slides-qa.md`

Сверка на шаге 13f: `test -f` для `server.test.cjs`, `qa.test.cjs`, `cli.test.cjs`; проверка, что локаторы `path:1` не дрейфуют; чужие тесты не запускаются (read-only, 0 запусков).

Собственный entry (создаётся на шаге 12a): `regression/entries/2026-12-21-slide-groups.md`, risk — `slides-template: MEDIUM`, `slides-qa: MEDIUM`, `guide-rules: MEDIUM`; сценарии: `server.test.cjs`, `qa.test.cjs`, `cli.test.cjs` + `[Manual]` групповая навигация в браузере.

## Spec Follow-ups (Minor Spec Review, не блокируют Approve)

- Границы `Shift+←/→` и поведение при скрытой панели зафиксированы в Global Constraints и реализуются в Task 2.
- Требование «только на корневой `<section>`» — в Task 3 (`SKILL.md`).
- Оговорка «Shift+←/→ только при видимой полосе групп» и «Группа N» — в Task 3 (`manual_docs`).
- Ручной чек-лист браузерной проверки — в конце плана.
- Риск роста полосы при многих группах принят в спеке §8; `flex-wrap` + обрезка названий `max-width`/`ellipsis` — Task 2.

---

### Task 1: `qa.cjs` — класс `group-intro` в валидаторе и напоминание в prompt

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs` (`ALLOWED_CLASSES`, `buildPrompt`)
- Test: `.opencode/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- Consumes: существующие `validateDeckHtml(html)` → `{ ok: true } | { ok: false, reason }`, `buildPrompt({ topic, deckRelPath, scope, slide, text })` → `string`.
- Produces: `validateDeckHtml` принимает `<section class="group-intro">…</section>`; `buildPrompt` возвращает строку с напоминанием про `group-intro` (без подстроки `<section>`).

- [ ] **Step 1: Добавить падающие тесты в `qa.test.cjs`**

После теста `validateDeckHtml accepts canonical SKILL.md blocks including bar-fill width` добавить:

```js
test('validateDeckHtml accepts group-intro divider section', () => {
  const html = '<section class="group-intro"><p class="note">Новый вопрос</p><h1>Сколько стоит запуск?</h1><p class="lead">Коротко о группе.</p></section>';
  assert.deepEqual(validateDeckHtml(html), { ok: true });
});
```

После теста `buildPrompt includes scope/path/text and never injects HTML` добавить:

```js
test('buildPrompt reminds about group-intro divider for new question slides', () => {
  const p = buildPrompt({ topic: 'segments', deckRelPath: '.slides/segments.html', scope: 'deck', slide: null, text: 'А что с рисками?' });
  assert.ok(p.includes('group-intro'));
  assert.ok(p.includes('разделител'));
  assert.ok(!p.includes('<section>'));
});
```

- [ ] **Step 2: Убедиться, что новые тесты падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="group-intro divider" scripts/qa.test.cjs`
Expected: FAIL — оба теста падают (`unknown_class` / в prompt нет `group-intro`).

- [ ] **Step 3: Реализовать в `qa.cjs`**

В `ALLOWED_CLASSES` добавить `'group-intro'` (рядом с остальными классами). В массив `Правила:` функции `buildPrompt` добавить строку:

```js
'- Если добавляешь новые слайды в ответ на новый вопрос или уточнение, первым добавь слайд-разделитель с классом group-intro (см. SKILL.md).',
```

Строка не должна содержать `<section>` (существующий тест `never injects HTML`).

- [ ] **Step 4: Запустить тесты `qa.test.cjs` и убедиться, что зелёные**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`
Expected: PASS — все тесты файла зелёные.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs
git commit -m "feat(slides): allow group-intro divider in QA validation and prompt"
```

---

### Task 2: `template.html` — панель групп, выделенный разделитель и `Shift+←/→`

**Files:**
- Modify: `.opencode/skills/slides/scripts/template.html`
- Test: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes: существующие `sections = Array.from(stage.querySelectorAll(':scope > section'))`, `show(n)`, `current`, `isTypingTarget(target)`.
- Produces: в `template.html` — `<nav class="group-nav" id="groupNav" aria-label="Группы слайдов" hidden></nav>` внутри `main.stage`; CSS-классы `.group-nav`, `.group-btn`, `.group-btn.active`, `.group-hint`, `.stage > section.group-intro`, `.stage.has-groups > section`; JS-функции `activeGroupIndex(n)`, `renderGroupNav()`, `updateGroupNav(n)`; массив `groupAnchors` (первый элемент `{ index: 0, title: 'Начало' }`).

- [ ] **Step 1: Добавить падающий static-contract тест в `server.test.cjs`**

После существующего теста `template slide navigation static contract` добавить:

```js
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
```

- [ ] **Step 2: Убедиться, что тест падает**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="group navigation static contract" scripts/server.test.cjs`
Expected: FAIL — в шаблоне нет `id="groupNav"` и остальных токенов.

- [ ] **Step 3: Реализовать разметку, стили и скрипт в `template.html`**

**3a. Разметка.** Внутри `<main class="stage" id="stage">` после `<!-- CONTENT -->` и до `<nav class="slide-nav" id="slideNav">` добавить:

```html
<nav class="group-nav" id="groupNav" aria-label="Группы слайдов" hidden></nav>
```

**3b. CSS.** Добавить после блока `.slide-hint` (перед `.overlay`) стили:

```css
  .stage > section.group-intro {
    border-left: max(6px, 0.7cqw) solid #2563eb;
    background: linear-gradient(135deg, #eff6ff 0%, #ffffff 70%);
  }
  .stage.has-groups > section {
    padding-top: max(56px, 7cqw);
  }
  .group-nav {
    position: absolute;
    top: max(12px, 1.4cqw);
    left: max(16px, 1.8cqw);
    right: max(16px, 1.8cqw);
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: max(6px, 0.6cqw);
  }
  .group-btn {
    max-width: max(140px, 22ch);
    padding: max(4px, 0.4cqw) max(10px, 0.9cqw);
    border: 1px solid #cbd5e1;
    border-radius: 999px;
    background: #ffffff;
    color: #111827;
    font: inherit;
    font-size: max(11px, 1.05cqw);
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }
  .group-btn:hover {
    border-color: #2563eb;
    color: #2563eb;
  }
  .group-btn.active {
    background: #2563eb;
    border-color: #2563eb;
    color: #ffffff;
  }
  .group-hint {
    font-size: max(11px, 1cqw);
    color: #9ca3af;
    white-space: nowrap;
  }
```

**3c. Скрипт — вычисление групп и отрисовка.** После строк `const sections = Array.from(...); let current = 1;` добавить:

```js
  const groupNav = document.getElementById('groupNav');
  const groupAnchors = [{ index: 0, title: 'Начало' }];
  const groupButtons = [];
  sections.forEach(function (section, index) {
    if (index > 0 && section.classList.contains('group-intro')) {
      const heading = section.querySelector('h1, h2');
      const raw = heading ? heading.textContent.replace(/\s+/g, ' ').trim() : '';
      groupAnchors.push({
        index: index,
        title: raw || 'Группа ' + (groupAnchors.length + 1),
      });
    }
  });

  function activeGroupIndex(n) {
    let active = 0;
    for (let i = 0; i < groupAnchors.length; i += 1) {
      if (groupAnchors[i].index <= n - 1) active = i;
    }
    return active;
  }

  function renderGroupNav() {
    const visible = groupAnchors.length >= 2;
    groupNav.hidden = !visible;
    stage.classList.toggle('has-groups', visible);
    if (!visible) return;
    groupAnchors.forEach(function (anchor) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'group-btn';
      btn.textContent = anchor.title;
      btn.title = 'Перейти к группе: ' + anchor.title;
      btn.setAttribute('aria-label', 'Перейти к группе «' + anchor.title + '»');
      btn.addEventListener('click', function () {
        show(anchor.index + 1);
      });
      groupNav.appendChild(btn);
      groupButtons.push(btn);
    });
    const hint = document.createElement('span');
    hint.className = 'group-hint';
    hint.textContent = 'Shift+←→ · группы';
    hint.title = 'Переход по группам: Shift+← и Shift+→';
    groupNav.appendChild(hint);
  }

  function updateGroupNav(n) {
    const active = activeGroupIndex(n);
    groupButtons.forEach(function (btn, index) {
      const isActive = index === active;
      btn.classList.toggle('active', isActive);
      if (isActive) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
  }
```

**3d. Вызвать `renderGroupNav()` и обновление в `show(n)`.** Перед строкой `const hashMatch = /^#(\d+)$/.exec(location.hash);` добавить `renderGroupNav();`. В `show(n)` после строки `history.replaceState(null, '', location.pathname + location.search + '#' + n);` (в конце тела `show`, до `}`) добавить `updateGroupNav(n);`.

**3e. Клавиатура.** В обработчике `document.addEventListener('keydown', function (event) { ... })` после строки `if (isTypingTarget(event.target)) return;` и до существующего `if (event.key === 'ArrowRight' || ...)` добавить:

```js
    if (
      event.shiftKey &&
      groupAnchors.length >= 2 &&
      (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
    ) {
      event.preventDefault();
      const active = activeGroupIndex(current);
      const target = event.key === 'ArrowRight' ? active + 1 : active - 1;
      if (target >= 0 && target < groupAnchors.length) {
        show(groupAnchors[target].index + 1);
      }
      return;
    }
```

- [ ] **Step 4: Запустить контрактные тесты шаблона**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="template" scripts/server.test.cjs`
Expected: PASS — все `template …` тесты, включая новый `template group navigation static contract` и старый `template slide navigation static contract`.

- [ ] **Step 5: Запустить полный прогон `server.test.cjs`**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`
Expected: PASS — все тесты файла зелёные (если единичный тайминг-тест флейкнет под нагрузкой, перезапустить; новые тесты статические и не флейкают).

- [ ] **Step 6: Commit**

```bash
git add .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): add group divider navigation to deck template"
```

---

### Task 3: Правила Guide, reference `SKILL.md` и пользовательская документация

**Files:**
- Modify: `.opencode/agents/guide.md`
- Modify: `.opencode/skills/slides/SKILL.md`
- Modify: `manual_docs/how-to/navigate-slides.md`
- Modify: `manual_docs/index.md`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: существующие документы и их структуру (frontmatter `guide.md`/`SKILL.md`, разделы `manual_docs`).
- Produces: `guide.md` — раздел правил о разделителях/группах; `SKILL.md` — reference-описание `group-intro`; `manual_docs/how-to/navigate-slides.md` — раздел о группах и строка `Shift+←/→` в таблице клавиш; `manual_docs/index.md` — обновлённое описание страницы навигации.

- [ ] **Step 1: Добавить падающие static docs-тесты в `cli.test.cjs`**

После теста `static: guide topics sync, slug and workspace rules contract` добавить:

```js
test('static: slide groups guide and skill contract', () => {
  const skillBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, '.opencode/skills/slides/SKILL.md'), 'utf8'),
  ).body;
  const guideBody = splitFrontmatter(
    fs.readFileSync(path.join(ROOT, '.opencode/agents/guide.md'), 'utf8'),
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
```

- [ ] **Step 2: Убедиться, что новые тесты падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="slide groups" scripts/cli.test.cjs`
Expected: FAIL — в документах ещё нет `group-intro`, групп и новых токенов.

- [ ] **Step 3: Обновить `.opencode/agents/guide.md`**

Добавить раздел `## Группы слайдов` (например, после раздела `## Начало новой темы`) со следующими пунктами (сохранить точные токены для теста):

- Новый вопрос или уточнение → если Guide добавляет новые слайды в уже существующую колоду (из терминала или панели «Чат»), то **первым новым слайдом** добавляется **слайд-разделитель** `<section class="group-intro">` с сутью вопроса; далее идут слайды ответа этой группы.
- Разделитель содержит рекомендуемую подпись `<p class="note">Новый вопрос</p>`, заголовок `h1`/`h2` с сутью вопроса (он станет названием группы) и при желании короткий `.lead`.
- Если Guide только правит существующие слайды или отвечает без добавления новых слайдов — разделитель **не добавляется**. Если колода новая / это первый содержательный ответ — **первая группа** начинается со слайда 1 (называется «Начало») и разделитель не обязателен. Одна новая группа = один разделитель; предыдущие группы не переписываются.
- Класс `group-intro` ставится только на корневую `<section>`.

- [ ] **Step 4: Обновить `.opencode/skills/slides/SKILL.md`**

В reference-раздел разметки (после примера колоды или перед `### Базовые элементы`) добавить подраздел `### Группы слайдов и разделитель`:

- Описать: `group-intro` — класс только на корневой `<section>`; такой слайд начинает новую группу; слайд 1 — неявная первая группа «Начало»; навигация по группам строится по этим меткам.
- Дать пример разметки:

```html
<section class="group-intro">
  <p class="note">Новый вопрос</p>
  <h1>Сколько стоит запуск?</h1>
  <p class="lead">Коротко: что разбираем в этой группе.</p>
</section>
```

- Упомянуть правило: при добавлении слайдов по новому вопросу/уточнению первым новым слайдом ставится **слайд-разделитель** с `group-intro`; при правке существующих слайдов без новых разделитель не нужен.

- [ ] **Step 5: Обновить `manual_docs/how-to/navigate-slides.md` и `manual_docs/index.md`**

В `navigate-slides.md`:
- В `## 🎯 Назначение` добавить упоминание групп слайдов и перехода к вводным слайдам.
- Добавить раздел `## 🗂️ Группы слайдов` (или `### Шаг 5: переходите по группам`) с подзаголовком `### Группы слайдов`:
  - Что такое **слайд-разделитель** (`group-intro`) и группы: когда Guide добавляет новые слайды по новому вопросу, он начинает группу с разделителя; первая группа — «Начало» (слайд 1).
  - На странице сверху слева — полоса кнопок групп: «Начало» и заголовки разделителей; активная группа подсвечена; клик ведёт на вводный слайд группы.
  - Если в колоде нет разделителей (или группа одна) — **полоса групп скрыта**, и колода выглядит как раньше.
  - Если у разделителя нет заголовка, кнопка называется по номеру якоря, например «Группа 2» (первый якорь — «Начало»).
- В таблицу клавиш `## Шаг 4` добавить строку: `Shift+→` / `Shift+←` — следующая / предыдущая группа; оговорить, что эти клавиши работают **только при видимой** полосе групп и не срабатывают в поле ввода.
- В `## ⚠️ Известные ограничения` добавить: без разделителей полоса групп скрыта; `Shift+←/→` работают только при видимой полосе групп; названия длинных групп обрезаются многоточием, кнопки переносятся на несколько строк.
- В `## 💡 Примеры` по желанию добавить короткий пример перехода по группе (не обязательно для теста).

В `manual_docs/index.md`: обновить строку про `navigate-slides.md`, добавив упоминание групп (например, «кнопки навигации, счётчик, подсказки, группы слайдов и управление клавиатурой»).

- [ ] **Step 6: Запустить docs-тесты и полный `cli.test.cjs`**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="slide groups" scripts/cli.test.cjs`
Expected: PASS.

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: PASS — все тесты файла зелёные.

- [ ] **Step 7: Commit**

```bash
git add .opencode/agents/guide.md .opencode/skills/slides/SKILL.md manual_docs/how-to/navigate-slides.md manual_docs/index.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(slides): document slide groups and divider rules"
```

---

## Финальная проверка после всех задач (для оркестратора)

- [ ] Полный прогон: `cd .opencode/skills/slides && node --test` — 0 fail (учесть известную флейковость асинхронных тестов под нагрузкой: перезапустить упавший изолированно; статические новые тесты всегда зелёные).
- [ ] Линт: `for f in .opencode/skills/slides/scripts/*.cjs; do node --check $f || exit 1; done; bash -n .opencode/skills/slides/scripts/bind.sh .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh` — exit 0.
- [ ] Ручной чек-лист в браузере (на временной колоде или существующей теме; не коммитить `.slides`):
  - [ ] Колода без `group-intro`: полоса групп не видна, ‹/› и счётчик работают как раньше.
  - [ ] Колода: слайд 1 + `<section class="group-intro">` с заголовком → видны кнопки «Начало» и заголовок группы; клик по второй кнопке переходит к разделителю, `#N` и счётчик обновляются; активная кнопка подсвечена (`aria-current`).
  - [ ] Разделитель с пустым/отсутствующим заголовком → кнопка «Группа 2» (без HTML-инъекции).
  - [ ] `Shift+→` с первого слайда → на якорь следующей группы; `Shift+←` на первой группе → без изменений; `Shift+→` на последней группе → без изменений; при фокусе в поле чата `Shift+←/→` не переключают группы.
  - [ ] Разделитель визуально выделен (левая синяя полоса + светлый фон); группа кнопок не перекрывает контент (класс `has-groups`).
  - [ ] Старое поведение: `←/→/Space/PageUp/PageDown/Home/End`, подсказки и `#N` работают.
- [ ] 13f: own-entry создать и сверить; cross-entry read-only проверка 4 entries (existence/локаторы).
- [ ] Шаг 14: `manual_docs` diff-сверка — документация групп соответствует поведению; расхождений нет.
