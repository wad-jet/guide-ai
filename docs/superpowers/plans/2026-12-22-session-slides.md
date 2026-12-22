# Session Slides Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Слайды принадлежат сессии OpenCode (`.slides/<session_id>.html` в проекте сессии), топик Guide = проект OpenCode, главная — дерево проектов → все корневые сессии с пометками и кнопкой генерации; создание тем/сессий и привязка через bind.sh убираются.

**Architecture:** Чистые помощники разбора и группировки OpenCode-данных в новом `sessions.cjs`; `server.cjs` строит главную по `GET /api/project` + `GET /api/session?parentID=null` (с курсорами), разрешает путь колоды по проекту сессии (`canonical` → `location.directory` → fallback `.slides` сервера), отдаёт `/d/<id>` и API `/api/sessions/<id>/...`, запускает генерацию `opencode run --session <id>` по кнопке. `qa.cjs` работает по `session_id` без `sessions.json`; `bind.sh` и `POST /api/topics` удаляются; миграция — отдельный односторонний скрипт.

**Tech Stack:** Node.js ≥ 18 (встроенные модули), HTML/vanilla JS, `node --test`, zero npm deps.

**Spec:** `docs/superpowers/specs/2026-12-22-session-slides-design.md`

## Global Constraints

- Node.js ≥ 18; только встроенные модули (`node:http`, `node:fs`, `node:path`, `node:child_process`, `node:test`), ноль npm-зависимостей.
- Loopback-only (`127.0.0.1`), проверка `Host: localhost|127.0.0.1`; POST API — `Origin` + `Content-Type: application/json` + тело ≤ 64 КБ.
- Никакого сырого вывода OpenCode CLI в ответах и логах (только безопасные сообщения/коды).
- Все HTML-значения (заголовки сессий/проектов, тексты ошибок) экранируются.
- Валидный id колоды/сессии — `^[A-Za-z0-9_-]+$`; реальные id OpenCode (`ses_…`) ей соответствуют; «слайды есть» = файл существует и `validateDeckHtml(content).ok`.
- Колода сессии: `<корень>/.slides/<session_id>.html`; корень = `canonical` проекта из `/api/project`, иначе абсолютный `location.directory` сессии, иначе fallback `.slides` сервера (`state.slidesDir`).
- Дочерние сессии (`parentID`) не показываются и не обслуживаются как сессии.
- Команды продолжения не добавляются; `bind.sh`, `sessions.json`, `POST /api/topics`, `/guide-new-topic`, кнопка «+ Новая тема» удаляются.
- Тесты: `cd .opencode/skills/slides && node --test`; линтер — `node --check` для `.cjs` + `bash -n` для `start.sh`/`stop.sh` (после удаления `bind.sh` — без него).
- `manual_docs/` и `docs/project-context.md` синхронизируются с поведением; `.slides/` и `.opencode/opencode.json` вне git.
- Ветка: `feature/session-slides` (от `main`); коммиты per-task.

## Review Focus

Наиболее вероятные не-тестируемые прямыми требованиями ситуации — каждая получает тест в задаче-владельце:

1. Сессия с `projectID`, которого нет в `/api/project`: группа по `location.directory`, генерация пишет в `<directory>/.slides/<id>.html`; без абсолютного каталога — «Без проекта» без кнопки (Task 4a/4b/5).
2. Пустой/невалидный файл колоды: главная показывает «без слайдов», `/d/<id>` не падает, генерация перезаписывает файл и удаляет невалидный результат (Task 4a, Task 5).
3. Параллельные клики/занятая сессия/повтор после ошибки: `409 BUSY`/`409 SESSION_BUSY`, кнопка восстанавливается, файл не остаётся (Task 5).
4. HTML/кавычки/`<` в заголовках сессий и проектов, ошибки OpenCode: экранирование, безопасные сообщения, нет сырого CLI (Task 4a, Task 4b).
5. OpenCode CLI/API недоступен, таймаут, >200 сессий (курсоры): главная не падает, сообщение об ошибке, `/health` отвечает, пагинация дочитывается (Task 4a).

## Spec Coverage Matrix

| Спека | Задача |
|---|---|
| 7.1 данные/пути, `.slides/<session_id>.html`, материалы=проект | 1, 4b, 6, 7 |
| 7.2 источник проектов/сессий, `parentID=null`, курсоры, неизвестный projectID | 1, 4a |
| 7.3 главная: дерево, пометки, кнопка, без «Новой темы», ошибки | 4a, 5 |
| 7.4 генерация: endpoint, промпт, busy/таймаут/валидация | 5 |
| 7.5 `/d/<id>`, панель «Чат», API `/api/sessions/<id>/…`, watcher | 3, 4b |
| 7.6 API-сводка (удаление `/api/topics`) | 4a, 4b, 5 |
| 7.7 правила Guide/SKILL, удаление команды | 6 |
| 7.8 шаблон (bind-подсказки) | 3 |
| 7.9 миграция, удаление `bind.sh`/`sessions.json`, документация | 2, 6, 7 |
| 10 тесты/критерии приёмки | 1–7 + финальная проверка |

---

### Task 1: `sessions.cjs` — разбор OpenCode-данных и дерево

**Files:**
- Create: `.opencode/skills/slides/scripts/sessions.cjs`
- Test: `.opencode/skills/slides/scripts/sessions.test.cjs`

**Interfaces:**
- Produces (exports `sessions.cjs`):
  - `VALID_DECK_ID = /^[A-Za-z0-9_-]+$/`
  - `isValidDeckId(id: string): boolean`
  - `parseProjects(raw: string): Array<{id, canonical, name}> | null`
  - `parseSessionsPage(raw: string): {ok: true, sessions: Array<{id,title,projectId,updated,directory}>, next: string|null} | {ok: false}`
  - `projectRootFor(session, projectsById: Map): string|null`
  - `buildHomeTree(projects: Array, sessions: Array): Array<{key, name, sessions: Array<{id, title, updated, root}>}>`
  - `deckPath(root: string|null, deckId: string): string|null`

- [ ] **Step 1: Write failing tests `sessions.test.cjs`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  VALID_DECK_ID, isValidDeckId, parseProjects, parseSessionsPage,
  projectRootFor, buildHomeTree, deckPath,
} = require('./sessions.cjs');

test('parseProjects accepts array/data wrapper, derives name, drops invalid', () => {
  const arr = parseProjects(JSON.stringify([{ id: 'p1', canonical: '/tmp/proj-a' }]));
  assert.deepEqual(arr, [{ id: 'p1', canonical: '/tmp/proj-a', name: 'proj-a' }]);
  const wrapped = parseProjects(JSON.stringify({ data: [{ id: 'p2', canonical: '/tmp/proj-b' }] }));
  assert.equal(wrapped[0].name, 'proj-b');
  assert.equal(parseProjects('{bad'), null);
  assert.equal(parseProjects(JSON.stringify([{ canonical: '/x' }]))[0], undefined);
  assert.equal(parseProjects('[]').length, 0);
});

test('parseSessionsPage returns roots only, extracts fields and cursor', () => {
  const raw = JSON.stringify({
    data: [
      { id: 'ses_a', title: '  Тема A  ', projectID: 'p1', time: { updated: 20 }, location: { directory: '/tmp/a' } },
      { id: 'ses_child', title: 'child', projectID: 'p1', parentID: 'ses_a', time: { updated: 30 } },
      { id: 'bad id', title: 'x' },
      { id: 42 },
    ],
    cursor: { next: 'CUR1' },
  });
  const page = parseSessionsPage(raw);
  assert.equal(page.ok, true);
  assert.deepEqual(page.sessions, [{ id: 'ses_a', title: 'Тема A', projectId: 'p1', updated: 20, directory: '/tmp/a' }]);
  assert.equal(page.next, 'CUR1');
  assert.equal(parseSessionsPage(JSON.stringify([{ id: 'ses_b' }])).next, null);
  assert.equal(parseSessionsPage('{bad').ok, false);
});

test('projectRootFor prefers project canonical, falls back to absolute directory, else null', () => {
  const projects = new Map([['p1', { canonical: '/tmp/proj-a' }]]);
  assert.equal(projectRootFor({ projectId: 'p1', directory: '/tmp/other' }, projects), '/tmp/proj-a');
  assert.equal(projectRootFor({ projectId: 'pX', directory: '/tmp/dir' }, projects), '/tmp/dir');
  assert.equal(projectRootFor({ projectId: 'pX', directory: 'relative/dir' }, projects), null);
  assert.equal(projectRootFor({ projectId: '', directory: '' }, projects), null);
});

test('buildHomeTree groups, sorts sessions newest first, projects by name with Без проекта last', () => {
  const projects = [
    { id: 'p1', canonical: '/tmp/beta', name: 'beta' },
    { id: 'p2', canonical: '/tmp/alpha', name: 'alpha' },
  ];
  const sessions = [
    { id: 'ses_1', title: 'old', projectId: 'p1', updated: 10, directory: '/tmp/beta' },
    { id: 'ses_2', title: 'new', projectId: 'p1', updated: 20, directory: '/tmp/beta' },
    { id: 'ses_3', title: 'unknown proj', projectId: 'pX', updated: 30, directory: '/tmp/gamma' },
    { id: 'ses_4', title: 'nowhere', projectId: 'pY', updated: 40, directory: '' },
  ];
  const tree = buildHomeTree(projects, sessions);
  assert.deepEqual(tree.map((g) => g.name), ['alpha', 'beta', 'gamma', 'Без проекта']);
  assert.deepEqual(tree[1].sessions.map((s) => s.id), ['ses_2', 'ses_1']);
  assert.equal(tree[1].sessions[0].root, '/tmp/beta');
  assert.equal(tree[2].sessions[0].root, '/tmp/gamma');
  assert.equal(tree[3].sessions[0].root, null);
});

test('deckPath and isValidDeckId', () => {
  assert.equal(deckPath('/tmp/proj', 'ses_1'), path.join('/tmp/proj', '.slides', 'ses_1.html'));
  assert.equal(deckPath(null, 'ses_1'), null);
  assert.equal(isValidDeckId('ses_AbC-1_2'), true);
  assert.equal(isValidDeckId('bad.name'), false);
  assert.equal(isValidDeckId(''), false);
  assert.ok(VALID_DECK_ID instanceof RegExp);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd .opencode/skills/slides && node --test sessions.test.cjs`
Expected: FAIL — `Cannot find module './sessions.cjs'`.

- [ ] **Step 3: Implement `sessions.cjs`**

Поведение:
- `parseProjects`: `JSON.parse`; принять массив или `{data:[...]}`; иначе `null`. Оставить объекты с непустым строковым `id`; `canonical` = строка `canonical` или `''`; `name` = `path.basename(canonical)`, если не `.`/`..`/пусто, иначе `id`.
- `parseSessionsPage`: `JSON.parse`; принять массив (next=null) или `{data:[...], cursor}`; при ошибке `{ok:false}`. Для каждого объекта: `id` проходит `isValidDeckId`, `parentID` ложный; вернуть `{id, title: trim()||'', projectId: строковый projectID||'', updated: число (time.updated/updated)||0, directory: строковый location.directory/directory||''}`. `next` — непустая строка `cursor.next`, иначе null.
- `projectRootFor(session, projectsById)`: проект по `session.projectId` с непустым `canonical` → он; иначе если `session.directory` абсолютный (`path.isAbsolute`) → он; иначе null.
- `buildHomeTree(projects, sessions)`: карта проектов; группы: известный проект → `key='project:'+id`, `name=project.name`; иначе `root=projectRootFor`, `key=root?'dir:'+root:'unbound'`, `name=root?path.basename(root):'Без проекта'`; сессии в группе `{id,title:title||'Без названия',updated,root}`; сортировка сессий `updated` desc, затем `id`; группы: `'Без проекта'` (key `unbound`) последняя, остальные `name.localeCompare(b,'ru')`, затем `key`.
- `deckPath(root,id)`: `root ? path.join(root,'.slides', `${id}.html`) : null`.
- `module.exports = { VALID_DECK_ID, isValidDeckId, parseProjects, parseSessionsPage, projectRootFor, buildHomeTree, deckPath }`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd .opencode/skills/slides && node --test sessions.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/sessions.cjs .opencode/skills/slides/scripts/sessions.test.cjs
git commit -m "feat(slides): add session/project model helpers"
```

---

### Task 2: `migrate-decks.cjs` — односторонняя миграция колод

**Files:**
- Create: `.opencode/skills/slides/scripts/migrate-decks.cjs`
- Test: `.opencode/skills/slides/scripts/migrate-decks.test.cjs`

**Interfaces:**
- CLI: `node migrate-decks.cjs [--dir <slidesDir>]`; читает `<slidesDir>/.server/sessions.json`, переименовывает `<slidesDir>/<topic>.html` → `<slidesDir>/<session_id>.html`.
- Вывод: одна JSON-строка `{ok:true, moved:[{topic,session_id}], skipped:[{topic,session_id,reason}], backup:"<path>"|null}`; ошибка — JSON в stderr, код 1.
- Идемпотентность: повторный запуск ничего не ломает (`source_missing`); целевой файл не перезаписывается (`target_exists`); невалидный JSON → ошибка без изменений.

- [ ] **Step 1: Write failing tests `migrate-decks.test.cjs`**

```js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'migrate-decks.cjs');

function run(dir, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, '--dir', dir, ...extra], { encoding: 'utf8' });
}
function ws() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  fs.mkdirSync(path.join(dir, '.server'), { recursive: true });
  return dir;
}

test('migrates bound decks, keeps unbound, writes backup, idempotent', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({
    a: { session_id: 'ses_a' }, b: { session_id: 'ses_b' },
  }));
  fs.writeFileSync(path.join(dir, 'a.html'), '<section><h1>A</h1></section>');
  fs.writeFileSync(path.join(dir, 'b.html'), '<section><h1>B</h1></section>');
  fs.writeFileSync(path.join(dir, 'segments.html'), '<section><h1>S</h1></section>');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.ok, true);
  assert.equal(out.moved.length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'ses_a.html')));
  assert.ok(fs.existsSync(path.join(dir, 'ses_b.html')));
  assert.ok(!fs.existsSync(path.join(dir, 'a.html')));
  assert.ok(fs.existsSync(path.join(dir, 'segments.html')));
  assert.ok(fs.existsSync(out.backup));
  const r2 = run(dir);
  assert.equal(r2.status, 0, r2.stderr);
  const out2 = JSON.parse(r2.stdout.trim());
  assert.equal(out2.moved.length, 0);
  assert.equal(out2.skipped.length, 2);
  assert.ok(out2.skipped.every((s) => s.reason === 'source_missing'));
});

test('does not overwrite existing target and rejects invalid sessions file', () => {
  const dir = ws();
  fs.writeFileSync(path.join(dir, '.server/sessions.json'), JSON.stringify({ a: { session_id: 'ses_a' } }));
  fs.writeFileSync(path.join(dir, 'a.html'), '<section><h1>A</h1></section>');
  fs.writeFileSync(path.join(dir, 'ses_a.html'), '<section><h1>existing</h1></section>');
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.moved.length, 0);
  assert.equal(out.skipped[0].reason, 'target_exists');
  assert.match(fs.readFileSync(path.join(dir, 'ses_a.html'), 'utf8'), /existing/);
  assert.ok(fs.existsSync(path.join(dir, 'a.html')));

  const dir2 = ws();
  fs.writeFileSync(path.join(dir2, '.server/sessions.json'), '{bad');
  const r2 = run(dir2);
  assert.equal(r2.status, 1);
  assert.ok(r2.stderr.includes('error'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd .opencode/skills/slides && node --test migrate-decks.test.cjs`
Expected: FAIL — script missing.

- [ ] **Step 3: Implement `migrate-decks.cjs`**

Разбор `--dir` (по умолчанию `$(pwd)/.slides`), чтение/валидация `sessions.json` (объект; у каждой записи строковый непустой `session_id`; `topic` проходит `isValidDeckId` из `sessions.cjs`), `fs.copyFileSync` в `sessions.json.bak` (если есть что переносить/файл есть), `fs.renameSync` для source→target, `skipped` причины `source_missing`, `target_exists`, `invalid_topic`; JSON-вывод; ошибки в stderr `{"error":"…"}`, код 1. Никаких записей в файлы кроме rename/backup.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd .opencode/skills/slides && node --test migrate-decks.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/migrate-decks.cjs .opencode/skills/slides/scripts/migrate-decks.test.cjs
git commit -m "feat(slides): add one-way deck migration script"
```

---

### Task 3: `qa.cjs` и шаблон — работа по `session_id` без привязки

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs`
- Modify: `.opencode/skills/slides/scripts/qa.test.cjs`
- Modify: `.opencode/skills/slides/scripts/template.html`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs` (тесты NO_SESSION/state.session.bound/template contract)
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` (импорт `readBinding` и зависящие от него bind-тесты)

**Interfaces:**
- `createQaService(options)`: `slidesDir` остаётся обязательным для юнит-тестов; опция `deckPathFor?: (sessionId) => string|null` (по умолчанию `path.join(slidesDir, id + '.html')`). Опции `cwdFor?: (sessionId) => string` пока не обязательна (Task 4b добавит использование `options.cwd` в `ask`).
- `ask(sessionId, input, options?) -> result`: без `readBinding`/`NO_SESSION`; путь колоды — `options.deckPath || deckPathFor(sessionId)`; сессия для запуска — сам `sessionId`; `preflight(sessionId)` как раньше.
- `undo(sessionId, undoId, options?) -> result`: путь колоды — `options.deckPath || deckPathFor(sessionId)`; guard/undo ключуются `sessionId`.
- `getState(sessionId)` / `getStateForUi(sessionId)`: `session = { suffix: sessionId.slice(-4), busy }` (без `bound`).
- `buildPrompt({ sessionId, deckPath, scope, slide, text })` — строки `Сессия: ${sessionId}`, `Файл колоды: ${deckPath}`, остальные правила как раньше (с group-intro).
- `readBinding` удаляется из экспорта и кода.

- [ ] **Step 1: Update `qa.test.cjs` first (failing)**

- Удалить тест `readBinding rereads sessions.json…` (оставить проверку `compactTitle`) и хелперы `writeBinding`.
- В `cli.test.cjs` удалить `const { readBinding } = require('./qa.cjs');` и тесты `bind.sh`, которые используют `readBinding` (все bind-тесты будут удалены/заменены в Task 6 вместе с `bind.sh`; на этом шаге достаточно убрать падающий импорт и зависимые проверки — константу `BIND_SH` не трогать до Task 6).
- В тестах, где `ask` ожидал `409 NO_SESSION` без привязки: заменить на проверку `404 NOT_FOUND` для отсутствующей колоды / успешный запуск без `sessions.json` (см. тест `ask rejects busy…` — убедиться, что при наличии файла колоды `a.html` и отсутствии `sessions.json` вопрос принимается 202, а `preflight` получает `session_id = deckId`).
- Заменить `startDelayedQuestion(qa, ws, topic, sessionId)`: сессия = `topic` (deck id), проверять активность в `readActive(ws)` по `topic`.
- Ожидания `getState(topic).session` → `{ suffix: topic.slice(-4), busy: false }`.
- `buildPrompt` тесты: передавать `{ sessionId: 'ses_a', deckPath: '/tmp/x/.slides/ses_a.html', scope: 'slide', slide: 2, text: 'вопрос' }`, проверять `Файл колоды: /tmp/x/.slides/ses_a.html`, `Сессия: ses_a`, отсутствие HTML-инъекции и напоминание `group-intro`.

Run: `cd .opencode/skills/slides && node --test qa.test.cjs`
Expected: FAIL (старый код требует binding / другую сигнатуру).

- [ ] **Step 2: Implement `qa.cjs` changes**

- Убрать `readBinding` и `SAFE_ERROR_TEXT` упоминание bind.sh (текст `SESSION_NOT_FOUND`: «Сессия не найдена в OpenCode»).
- В `createQaService`: `const deckPathFor = typeof opts.deckPathFor === 'function' ? opts.deckPathFor : (id) => path.join(slidesDir, `${id}.html`);` (если нет `slidesDir` и нет `deckPathFor` — throw).
- `ask(sessionId, input, options)`: `const deckPath = options && typeof options.deckPath === 'string' ? options.deckPath : deckPathFor(sessionId);` (если null → 404 NOT_FOUND). Убрать блок `if (!binding) return NO_SESSION`; `run.sessionId = sessionId`. `run.cwd = options && typeof options.cwd === 'string' ? options.cwd : undefined` (использовать в `spawnRun`: `cwd: run.cwd || projectCwd`).
- `undo(sessionId, undoId, options)`: аналогично `deckPath`; `guards`/`undoByTopic` работают по `sessionId`.
- `buildPrompt` на параметры `{ sessionId, deckPath, scope, slide, text }`.
- `buildState(sessionId)`: `session: { suffix: sessionId.slice(-4), busy }`; `getStateForUi` без readBinding; busy: если `running?.deck === sessionId` → true; иначе `activeCache.map` содержит `sessionId`.
- `getState`/`getStateForUi`: без чтения `sessions.json`.
- Экспорт: без `readBinding`.

- [ ] **Step 3: Update `template.html`**

- Убрать `bound`-логику (`!bound` блокировка, сообщение «Сессия не привязана — выполните bind.sh», подсказку с `bind.sh`); оставить блокировку по `state.session.busy` и `running`; тексты ошибок без `bind.sh`.
- `NO_SESSION`/`SESSION_NOT_FOUND` сообщения → «Сессия не найдена в OpenCode».

- [ ] **Step 4: Update affected `server.test.cjs` tests**

- `'health reports qa; GET state without binding and missing deck 404'`: для колоды без `sessions.json` state отвечает `session: { suffix, busy: false }`; отсутствующая колода — 404.
- `'POST API enforces Origin, JSON content type, 64KB body limit and NO_SESSION'`: удалить NO_SESSION-часть (без привязки не 409 NO_SESSION), оставить envelope/limits и 404 для несуществующей колоды.
- `'template QA panel static contract'`: убрать проверки `bind.sh`/«Сессия не привязана», оставить `session.busy`, `running`, `stopping`.
- При необходимости поправить ожидания `state.session` в интеграционных тестах (поле `bound` больше не возвращается).

- [ ] **Step 5: Run tests**

Run: `cd .opencode/skills/slides && node --test qa.test.cjs` — PASS.
Run: `cd .opencode/skills/slides && node --test server.test.cjs` — PASS (до изменения путей API в Task 4b).

- [ ] **Step 6: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/server.test.cjs
git commit -m "refactor(slides): bind qa service to session id without bindings"
```

---

### Task 4a: Главная — дерево проектов OpenCode и сессий; удаление создания темы

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- `loadOpenCodeLookup({opencodeBin, cwd, timeoutMs})` → `{projects: Map<id,{id,canonical,name}>, sessions: Map<id,{id,title,projectId,updated,directory}>, projectsOk, sessionsOk}`:
  - проекты — `opencode api get /api/project` → `parseProjects`;
  - сессии — `opencode api get '/api/session?parentID=null&limit=200'` и далее `&cursor=<encodeURIComponent(next)>`, пока `next` не null, не более 5 страниц/1000 сессий; каждая страница → `parseSessionsPage`; ошибка любой страницы → `sessionsOk=false`.
- Удаляются: `NEW_TOPIC_BLOCK`, старый `HOME_SCRIPT`, `normalizeTopicTitle`, `buildNewTopicArgs`, `readSessionIdSnapshot`, `findNewTopic`, `createNewTopic`, `API_TOPICS_PATH`, ветка `POST /api/topics`, поля `state.newTopicBusy/newTopicChild` и связанные проверки idle/shutdown.
- Главная: `renderHomePage` → `{ok:false}`-фолбэк с `<p class="home-error">Не удалось получить проекты и сессии OpenCode</p>`; иначе группы `buildHomeTree([...lookup.projects.values()], [...lookup.sessions.values()])`; для сессии с `root` проверять `<root>/.slides/<id>.html` через `validateDeckHtml`: валиден → ссылка; нет/невалиден → без слайдов; `root=null` → «Без проекта» без кнопки.
- Разметка (контракт для тестов):
  - `<section class="project">` → `<h2>Имя</h2>` → `<ul class="sessions">`;
  - со слайдами: `<li class="session has-slides"><a href="/d/<id>">title</a> <span class="marker">слайды</span></li>`;
  - без слайдов: `<li class="session no-slides" data-session-id="<id>"><span class="session-title">title</span> <span class="marker">без слайдов</span> <button type="button" class="generate-slides" data-session-id="<id>">Сгенерировать слайды</button> <span class="generate-status" role="status"></span></li>`;
  - без корня: `<li class="session no-slides no-root">…</li>` без кнопки.
- `HOME_SCRIPT`: по клику `.generate-slides` — `POST /api/sessions/<id>/slides` с `Content-Type: application/json`, телом `{}`; кнопка `disabled`, текст `Генерируем…`; при `ok:true` — `window.location.href='/d/'+encodeURIComponent(id)+'#1'`; при ошибке — текст из `data.error` (или «Не удалось сгенерировать слайды») в `.generate-status`, кнопка снова активна и текст `Сгенерировать слайды`.

- [ ] **Step 1: Update fake-opencode in `server.test.cjs`**

- Добавить обработку `method==='get' && url.startsWith('/api/session?')` ДО `/api/session/`: читать `lookup-sessions.json` (или `lookup-sessions-page2.json`, если `url` содержит `cursor=`); поддержать `lookup-sessions.error`/`lookup-sessions.invalid`/`lookup-sessions.delay`; писать в `lookupLog` `sessions-api <url>`.
- Оставить `api/session/<id>` и `api/session/active` как есть; убрать new-topic ветку в `run` (без `--session`) или оставить недостижимой.

- [ ] **Step 2: Add/replace home tests (failing)**

Удалить старые home-тесты: `'home page groups decks by OpenCode project and topic with escaping'`, `'home page accepts raw project list and data wrapper for sessions'`, `'home page degrades to Без проекта on CLI errors…'`, `'home page escapes project names…'`, `'home page falls back to Без проекта when OpenCode CLI binary is missing'`, `'home page keeps session titles under Без проекта when projects JSON is invalid'`, `'home page treats broken sessions.json as unbound…'`, `'home page does not block /health…'` (перенести проверку медленного lookup), все `new-topic` home-тесты, `'POST /api/topics…'` тесты.

Добавить (имена и ключевые ассерты):
- `test('home renders project tree with root sessions, slide marks and generate buttons')`:
  - lookup: project `{id:'p1', canonical: ws.root}`; sessions: `ses_a` (title `'Alpha <b>'`, deck `ws.slidesDir/ses_a.html` валидный), `ses_b` (без файла), `ses_child` (`parentID:'ses_a'`).
  - ответ `/` (200): есть `<h2>` с экранированным именем проекта (`path.basename(ws.root)`), `<a href="/d/ses_a">`, `слайды`, `без слайдов`, `data-session-id="ses_b"`, `Сгенерировать слайды`, заголовок `Alpha &lt;b&gt;`; нет `ses_child`, нет `Новая тема`, нет `/api/topics`; HTML экранирован.
- `test('home treats empty/invalid deck as no slides')`: файл `ses_b.html` с `<section><script>…` или пустой → `<li … no-slides … data-session-id="ses_b">`, не `has-slides`.
- `test('home handles unknown projectID via location.directory and no-root sessions without button')`: проект `p1`; сессия `ses_x` с `projectID:'pZ'`, `location.directory:'/tmp/gamma'` → группа `gamma` (кнопка есть; файл `/tmp/gamma/.slides/ses_x.html` не нужен); сессия без каталога → группа `Без проекта`, `no-root`, нет кнопки.
- `test('home shows error message when OpenCode lookup fails and keeps health')`: `lookup-sessions.error` → 200, `home-error`, `Не удалось получить проекты и сессии OpenCode`; `/health` 200.
- `test('home follows sessions cursor pages')`: `lookup-sessions.json` = `{data:[ses_a], cursor:{next:'C1'}}`, `lookup-sessions-page2.json` = `{data:[ses_b]}`; на главной обе сессии; в `lookup.log` есть `cursor=C1`.
- `test('POST /api/topics is removed')`: POST → 404 NOT_FOUND.
- Перенести/адаптировать `'home page does not block /health while OpenCode lookup is slow'` (delay control), `'home page escapes project names with HTML special characters'` (проект/сессии с `<>&"`).

Run: `cd .opencode/skills/slides && node --test server.test.cjs`
Expected: новые home-тесты FAIL.

- [ ] **Step 3: Implement `server.cjs` home/lookup changes**

- `require('./sessions.cjs')`; `require('./qa.cjs')` уже даёт `validateDeckHtml` (уже экспортируется).
- `loadOpenCodeLookup`: `runOpencodeCli(opencodeBin, ['api','get','/api/project'], cwd, timeoutMs)` → `parseProjects`; sessions loop: `api get /api/session?parentID=null&limit=200`, затем `&cursor=…` по `page.next`; все корневые сессии в `Map`; `sessionsOk=false` при ошибке/невалидном ответе любой страницы.
- `renderHomePage`: загрузить lookup; при `!sessionsOk || !projectsOk` → HTML с `home-error`; иначе дерево из `buildHomeTree`; статус колоды: `const p = deckPath(session.root, session.id); content = p ? readFile : null; hasSlides = content !== null && validateDeckHtml(content).ok;`
- Рендер по разметке выше; `escapeHtml` для всех значений; `HOME_SCRIPT` новый (inline `<script>`).
- Удалить new-topic код/константы и ветку `/api/topics`; в `state` убрать `newTopicBusy/newTopicChild`, в `idleTimer`/`shutdown` убрать ссылки на них.
- Заголовок `<title>`/`<h1>` можно оставить «Колоды»/«Guide» — не критично; главное — нет кнопки создания.

- [ ] **Step 4: Run tests**

Run: `cd .opencode/skills/slides && node --test server.test.cjs` — home-тесты PASS; прочие тесты, затронутые удалением `/api/topics`, обновлены на 404/удалены.
Run: `cd .opencode/skills/slides && node --test` — все файлы зелёные.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): render OpenCode project/session tree on home and remove topic creation"
```

---

### Task 4b: Маршруты по `session_id`, разрешение колоды проекта, watcher

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs`
- Modify: `.opencode/skills/slides/scripts/qa.cjs` (если нужно: использование `options.cwd`)
- Modify: `.opencode/skills/slides/scripts/template.html` (fetch-пути `/api/decks/` → `/api/sessions/`)

**Interfaces:**
- `resolveDeckTarget(state, sessionId): Promise<{path: string, root: string|null}>`:
  - `lookup = await loadOpenCodeLookup(...)`;
  - если `lookup.sessionsOk && lookup.projectsOk`, `session = lookup.sessions.get(sessionId)`: при найденной сессии `root = projectRootFor(session, projectsById)`; если `root` → `{path: deckPath(root, sessionId), root}`;
  - во всех остальных случаях (lookup недоступен / сессия не найдена / root null) → `{path: path.join(state.slidesDir, sessionId + '.html'), root: null}`.
- `state.ensureWatcherForRoot(root)`: создать (один раз на каталог `path.join(root, '.slides')`) `createDeckWatcher` с `onReload: (id) => broadcastReload(state, id)`; `state` хранит `watchers: Map<dir, watcher>`; собственный `slidesDir` watcher создаётся при старте; `shutdown` закрывает все; qa `onReload` синхронизирует `syncTopic(id)` по всем watcher'ам.
- Маршруты:
  - `API_STATE_PATH = /^\/api\/sessions\/([^/]+)\/state$/`, `API_QUESTIONS_PATH = /^\/api\/sessions\/([^/]+)\/questions$/`, `API_CANCEL_PATH = /^\/api\/sessions\/([^/]+)\/tasks\/([^/]+)\/cancel$/`, `API_UNDO_PATH = /^\/api\/sessions\/([^/]+)\/undo-slide$/`.
  - `/events?deck=<id>` и `/d/<id>` — без изменений имени параметра; id проверяется `isValidDeckId`.
  - `GET /api/sessions/<id>/state`: `await resolveDeckTarget`; файл не существует → 404 NOT_FOUND; иначе `state.qa.getStateForUi(id)`.
  - `POST .../questions`: `await resolveDeckTarget`; `state.qa.ask(id, body, { deckPath: target.path, cwd: target.root || undefined })`.
  - `POST .../undo-slide`: `await resolveDeckTarget`; `state.qa.undo(id, body.undo_id, { deckPath: target.path })`.
  - `POST .../cancel`: `state.qa.cancel(id, taskId)` (без изменений).
  - `/d/<id>`: валидный id; `target = await resolveDeckTarget`; guard snapshot по id; иначе `fs.readFileSync(target.path)`; 404 если нет; рендер `renderDeck(template, fragment, id)`.
  - `resolveDeckTarget` при `root` вызывает `state.ensureWatcherForRoot(root)`.
- Удалить `deckExists` (или заменить использованием `resolveDeckTarget`).

- [ ] **Step 1: Update tests (failing)**

- Механически заменить все `/api/decks/` на `/api/sessions/` в `server.test.cjs` (включая `waitForServerState`, `postJson`, SSE `/events` не меняется) и в `template.html` (fetch state/questions/undo-slide).
- В `server.test.cjs` обновить `template QA panel static contract` (и другие template-контракты), если они проверяют `/api/decks/` — ожидать `/api/sessions/`.
- В `makeQaWorkspace`/`spawnQaServer` по умолчанию писать lookup-файлы: проект `{id:'p1', canonical: ws.root}` и сессии для колод по умолчанию (`a` → `ses_a`? если колоды называются `a`, ключ сессии `a`; для новых тестов использовать `ses_*`). Настроить так, чтобы существующие тесты с `a`/`b` продолжали работать: сессии `a`, `b` с `projectID:'p1'`, `title` = id, `location.directory: ws.root`; `writeLookup` оставить для переопределений. Если тесты не пишут lookup — `/d/a` и API работают через fallback `state.slidesDir`; этого достаточно; в новых тестах lookup пишется явно.
- Добавить/обновить тесты:
  - `test('deck route resolves foreign project deck by session id')`: temp `root2` с `.slides/ses_foreign.html`; lookup: проект `p2` canonical=`root2`, сессия `ses_foreign` (`projectID:'p2'`); `/d/ses_foreign` → 200 и содержит слайд; API state/questions/undo работают по `/api/sessions/ses_foreign/...`.
  - `test('deck route falls back to server slidesDir when lookup is unavailable')`: текущий `ws.slidesDir/a.html`; lookup error → `/d/a` 200.
  - `test('session API returns 404 for missing deck and invalid id')`: `/api/sessions/missing/state` 404; `/api/sessions/bad.name/state` 404; `POST /api/sessions/missing/questions` → 404 NOT_FOUND.
  - `test('watcher reloads deck from a foreign project .slides')`: `root2/.slides/ses_foreign.html`, lookup project/session; открыть SSE `/events?deck=ses_foreign`; изменить `root2/.slides/ses_foreign.html` → `event: reload`.
  - Обновить тесты, где в ответе state/логах/текстах ожидались `deck=`/`topic`? Логи не проверяются строго, кроме безопасных строк; проверить поиском `api/decks` в `server.test.cjs`.

Run: `cd .opencode/skills/slides && node --test server.test.cjs`
Expected: FAIL (маршруты ещё старые).

- [ ] **Step 2: Implement server.cjs changes**

- Новые `API_*_PATH`; обработчики по интерфейсу выше; в `handleApiRequest` для questions/undo/state использовать `await resolveDeckTarget(state, id)` (обработчик уже async).
- В вопросе к `state.qa.ask` передавать `{ deckPath, cwd }`; `qa.cjs` уже читает `options.deckPath`; добавить в `spawnRun` использование `run.cwd || projectCwd`.
- `createRequestHandler` `/d/<id>` сделать асинхронным внутри обработки (сейчас sync-часть; вернуть промис через `.then` или `async function` — обработчик уже возвращает внутри `handleRequest`; заменить блок на `resolveDeckTarget(...).then(...)` с проверкой `res.writableEnded`).
- Watcher: заменить одиночный `watcher` на `state.watchers = new Map()`; функция `ensureWatcher(dir)`; синхронизация в `state.qa` onReload; закрытие в `shutdown`; `createDeckWatcher` export оставить.
- `broadcastReload` без изменений.
- Убедиться, что `VALID_TOPIC` заменён на `VALID_DECK_ID`/`isValidDeckId` из `sessions.cjs` (удалить дубликат).

- [ ] **Step 3: Run tests**

Run: `cd .opencode/skills/slides && node --test` — все PASS.

- [ ] **Step 4: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs .opencode/skills/slides/scripts/qa.cjs
git commit -m "feat(slides): session-id routes, per-project deck resolution and watchers"
```

---

### Task 5: Генерация колоды по кнопке (`POST /api/sessions/<id>/slides`)

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- `POST /api/sessions/<id>/slides` (JSON-объект, тело может быть `{}`):
  - id невалиден/не существует → `404 SESSION_NOT_FOUND`;
  - корень проекта не определён (сессия найдена, но нет canonical и нет абсолютного `location.directory`) → `409 NO_PROJECT`;
  - валидная колода уже есть → `409 ALREADY_EXISTS`;
  - идёт другая генерация (`state.generationChild`) → `409 BUSY`;
  - сессия активна по `GET /api/session/active` → `409 SESSION_BUSY`;
  - успех → `200 {ok:true, session_id}`;
  - ошибки → `502 GENERATION_FAILED`, `504 TIMEOUT`, `502 INVALID_DECK` (с безопасным `error`, без сырого CLI).
- `buildGeneratePrompt({deckPath, skillPath})`: русский текст; обязательно строка `Файл колоды: <абсолютный путь>`; «Используй уже накопленный контекст этой сессии; если содержательного контекста нет — один вводный слайд «О чём поговорим?»»; перечень блоков (`h1`/`h2`, `.lead`, `ul`/`ol`, `.note`, `.stats`/`.bars`/`.steps`/`.pros-cons`), `group-intro` для новых групп; «не трогай другие файлы»; `skillPath = path.join(__dirname, '..', 'SKILL.md')`.
- Запуск: `spawn(opencodeBin, ['run','--session',sessionId,'--format','json','--auto', prompt], { cwd: root, env: {...process.env}, detached: true, stdio: ['ignore','pipe','pipe'] })` — **без `--agent`**.
- Константы: `DEFAULT_GENERATE_TIMEOUT_MS = 180000`, env `SLIDES_GENERATE_TIMEOUT_MS`; `GENERATE_MAX_BUFFER_BYTES = 2 * 1024 * 1024`; `state.generationChild` + таймер; `shutdown` убивает группу; idle-таймер не выключает сервер при `state.generationChild`.
- Секвенция по завершении: `code === 0` → файл существует и `validateDeckHtml(content).ok` → 200; иначе удалить файл (если есть) и вернуть `502 INVALID_DECK` (или `GENERATION_FAILED` при `code !== 0` / `error` / переполнении буфера / таймауте).
- `mkdirSync(path.dirname(deckPath), {recursive:true})` перед запуском; файл до запуска (невалидный) допустим и перезаписывается.

- [ ] **Step 1: Extend fake-opencode and write failing tests**

Fake:
- в `run` (ветка с `--session`) писать в `stateDir/run.args.json` `{args, cwd: process.cwd()}`; писать `prompt` в `stateDir/run.prompt`;
- поддержать `run.exit` control (код выхода) и существующие `edit`/`delay` controls; «`Файл колоды: `» уже парсится; для генерации `edit=valid` создаёт валидную колоду по абсолютному пути.

Тесты (имена + ключевые ассерты):
- `test('POST /api/sessions/<id>/slides generates deck from session context and opens it')`:
  - ws: project `p1` canonical `ws.root`, сессия `ses_gen` (в lookup); active map пуст; control `edit=valid`; POST с Origin/JSON `{}`.
  - 200 `{ok:true, session_id:'ses_gen'}`; файл `ws.slidesDir/ses_gen.html` существует и валиден; `run.args.json` — args содержат `['run','--session','ses_gen','--format','json','--auto', prompt]`, нет `'--agent'`; `cwd` = `ws.root`; `run.prompt` содержит абсолютный путь колоды и `О чём поговорим`.
- `test('POST slides rejects existing valid deck with ALREADY_EXISTS and overwrites invalid one')`: валидный `ses_a.html` → 409 ALREADY_EXISTS (файл не тронут); невалидный `<section><script>` → 200 после `edit=valid` (файл перезаписан).
- `test('POST slides validates session, project root and busy states')`: `FAKE_MISSING_SESSION` / отсутствие сессии → 404 SESSION_NOT_FOUND; сессия без root (projectID unknown, directory '') → 409 NO_PROJECT; активная сессия (`active.json` содержит id) → 409 SESSION_BUSY; параллельный запрос с `delay` → второй 409 BUSY, после завершения первого — повтор возможен.
- `test('POST slides maps failures safely')`: `run.exit=1` → 502 GENERATION_FAILED (нет сырого stderr в ответе); `edit=invalid` → 502 INVALID_DECK и файл удалён; `delay` > `SLIDES_GENERATE_TIMEOUT_MS` → 504 TIMEOUT и процесс убит; буфер overflow (spam control) → безопасная ошибка.
- `test('home generate button script static contract')`: HTML главной содержит `class="generate-slides"`, `data-session-id`, `fetch('/api/sessions/' + encodeURIComponent(id) + '/slides'` (или эквивалент), `Генерируем…`, `Сгенерировать слайды`, `window.location.href = '/d/' + encodeURIComponent(id) + '#1'`; нет `/api/topics`, нет `Новая тема`.
- `test('generation blocks idle shutdown and is killed on shutdown')`: как old new-topic idle-тест: `delay` + `SLIDES_IDLE_TIMEOUT_MS` → сервер жив; SIGTERM → дочерний процесс убит.

Run: `cd .opencode/skills/slides && node --test server.test.cjs`
Expected: FAIL.

- [ ] **Step 2: Implement generation in `server.cjs`**

- `API_SLIDES_PATH = /^\/api\/sessions\/([^/]+)\/slides$/`; ветка в `handleApiRequest` (POST; иначе 405; id `isValidDeckId`; тело через `readPostJson`).
- `resolveSessionTarget(state, sessionId)` (async): lookup + direct fallback:
  - `lookup = await loadOpenCodeLookup`; если `lookup.sessionsOk && lookup.projectsOk`: `session = lookup.sessions.get(id)`; если найден → `root = projectRootFor(session, map)`; если root → `{ok:true, root, deckPath: deckPath(root, id)}`; если не найден → direct check ниже; если найден без root → `{ok:false, code:'NO_PROJECT', status:409}`;
  - direct: `opencode api get /api/session/<id>` (timeout 2000); ошибка/404/SessionNotFoundError → `{ok:false, code:'SESSION_NOT_FOUND', status:404}`; успех → `directory` из `data.location.directory` если абсолютный, иначе `state.projectCwd` (dirname `slidesDir`); `{ok:true, root, deckPath: deckPath(root, id)}`.
- `isSessionActive(state, sessionId)`: `api get /api/session/active` (timeout 2000); ошибка/невалидный ответ → `false`; `data[sessionId]` есть → `true`.
- `buildGeneratePrompt` и запуск по интерфейсу; буфер — считать байты, содержимое не хранить; таймер; `state.generationChild = child`; в `finish` очищать; ответы через `sendApiError`/`sendJson`.
- `HOME_SCRIPT` уже содержит fetch (Task 4a); если нет — добавить в этой задаче.
- idle/shutdown: условие `if (state.generationChild) return;` в idle-таймере; в `shutdown` убить `state.generationChild` через `killChildGroup`.
- Убедиться, что `sendApiError` не отдаёт сырой вывод.

- [ ] **Step 3: Run tests**

Run: `cd .opencode/skills/slides && node --test server.test.cjs` — PASS.
Run: `cd .opencode/skills/slides && node --test` — PASS.

- [ ] **Step 4: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): generate session deck from accumulated context by button"
```

---

### Task 6: Правила Guide, SKILL.md, удаление команды и `bind.sh`

**Files:**
- Modify: `.opencode/agents/guide.md`
- Modify: `.opencode/skills/slides/SKILL.md`
- Delete: `.opencode/commands/guide-new-topic.md`
- Delete: `.opencode/skills/slides/scripts/bind.sh`
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` (статические контракты и bind-тесты)

**Interfaces / content:**
- `guide.md`:
  - «Порядок работы»: пп. 1–2 без «синхронизации темы»; колода — `.slides/<session_id>.html`, `session_id = $OPENCODE_SESSION_ID`; тот же файл для продолжения; `slide-designer`/`validate-deck.cjs` без изменений; удалить шаг `bind.sh`.
  - Вместо «Начало новой темы»: короткое правило — проекты и сессии создаются в OpenCode; Guide не создаёт темы/сессии; если просят «новую тему» — объяснить, что сессию создают в OpenCode. Удалить `/guide-new-topic`, стартовые фразы, `new-topic-…`, «О чём поговорим?» как Guide-сценарий.
  - Вместо «Тема, проект и рабочая папка»: тема = проект OpenCode; материалы — файлы проекта (`topics/<topic>/` не создаётся); нет slug, синхронизации, переименования, `sessions.json`, `bind.sh`, «Отложенного переименования», «Привязки до папки».
  - Сохранить: «Группы слайдов» (`group-intro`), «Субагенты», «Правила», панель «Чат» (убрать упоминания bind.sh).
- `SKILL.md`: заменить `<topic>`/slug/`bind.sh`/`topics/<topic>/` на `<session_id>`/`.slides/<session_id>.html`; порядок действий без привязки; пример ссылки `http://127.0.0.1:<port>/d/<session_id>#<N>`; сохранить разметку, группы, субагентов; убрать шаги/фразы про `bind.sh` и «привязку сессии».
- `template.html` уже обновлён в Task 3; проверить `grep bind.sh` по `.opencode` — не должно остаться.

- [ ] **Step 1: Update `cli.test.cjs` static contracts (failing)**

- В `'static: skill, agent and gitignore contract'` заменить токены: `.slides/<session_id>.html`, `http://127.0.0.1:<port>/d/<session_id>#<N>`, `$OPENCODE_SESSION_ID`; убрать `topics/<topic>/`, `slug`, `заголовк`, `bind.sh`; сохранить остальные токены (`.stats`…).
- Удалить тесты: `'static: guide new-topic command and rules contract'`, `'static: guide topics sync, slug and workspace rules contract'`, оставшиеся bind-тесты (`bind.sh` * — 5 шт.; тесты с `readBinding` удалены в Task 3), `'static: bind.sh docs contract and Bash 3.2 compatibility'` (заменить новым контрактом на `start.sh`/`stop.sh` без bind); убрать неиспользуемую константу `BIND_SH`.
- Добавить `'static: guide session-slides and no-topic-creation contract'`:
  - `guide.md`/`SKILL.md` включают `.slides/<session_id>.html`, `$OPENCODE_SESSION_ID`, `group-intro`, «Панель «Чат»»/второй интерфейс, «не редактируй колоду вручную» (или эквивалент), `stopping`;
  - НЕ включают `bind.sh`, `sessions.json`, `/guide-new-topic`, `new-topic-`, `topics/<topic>/`, `.slides/<topic>.html`, `slug`;
  - файла `.opencode/commands/guide-new-topic.md` и `.opencode/skills/slides/scripts/bind.sh` не существует.
- Заменить статический bash-контракт: проверить shebang/`set -u`/Bash-4 паттерны только для `start.sh`, `stop.sh` (BIND_SH не читать).
- Учесть константу `BIND_SH` в `cli.test.cjs` — удалить использование.

Run: `cd .opencode/skills/slides && node --test cli.test.cjs`
Expected: FAIL.

- [ ] **Step 2: Update `guide.md` and `SKILL.md`, delete command and `bind.sh`**

- Переписать указанные разделы по интерфейсу выше; удалить файлы `git rm` (или `rm` + git add -A).
- Проверить `grep -rn "bind\\.sh\\|sessions\\.json\\|guide-new-topic\\|Новая тема" .opencode` — пусто.

- [ ] **Step 3: Run tests**

Run: `cd .opencode/skills/slides && node --test` — PASS (кроме docs-тестов, которые обновит Task 7; при необходимости удалить/временно пометить только те, что зависят от новых docs, не пропуская их молча — они должны быть переписаны в Task 7).

- [ ] **Step 4: Commit**

```bash
git add -A .opencode/agents/guide.md .opencode/skills/slides/SKILL.md .opencode/commands/guide-new-topic.md .opencode/skills/slides/scripts/bind.sh .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(guide): session-bound decks, drop topic creation and bind.sh"
```

---

### Task 7: Документация (`manual_docs/`) и `docs/project-context.md`

**Files:**
- Create: `manual_docs/how-to/projects-and-sessions.md`
- Delete: `manual_docs/how-to/topic-workspace.md`, `manual_docs/how-to/start-new-topic.md`
- Modify: `manual_docs/how-to/use-slides-qa.md`
- Modify: `manual_docs/reference/slides-qa-api.md`
- Modify: `manual_docs/how-to/guide-subagents.md` (если упоминает topic/bind — grep)
- Modify: `manual_docs/index.md`
- Modify: `docs/project-context.md`
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs` (docs contract tests)

**Content:**
- `projects-and-sessions.md`: топик = проект OpenCode; сессии создаются/живут в OpenCode; главная — дерево проект → сессии; пометки «слайды»/«без слайдов»; кнопка «Сгенерировать слайды» (по накопленному контексту или «О чём поговорим?»); открытие колоды `/d/<session_id>`; как продолжить работу — та же сессия (панель «Чат» на колоде или сессия в OpenCode); история панели в памяти; старые непривязанные колоды не показываются; миграция `migrate-decks.cjs`; ссылки на `use-slides-qa.md`, `../../.opencode/skills/slides/SKILL.md`.
- `use-slides-qa.md`: убрать шаги `bind.sh`/привязки и `sessions.json`; «Чат» на странице колоды продолжает сессию, к которой принадлежит колода; пример — существующая сессия/колода; ограничения обновить (сессия не найдена; история панели в памяти; занятость сессии).
- `slides-qa-api.md`: маршруты `/api/sessions/<session_id>/state|questions|tasks/<id>/cancel|undo-slide`, новый `POST /api/sessions/<session_id>/slides` (тело `{}`, ответ `200 {ok:true, session_id}`, ошибки `SESSION_NOT_FOUND 404`, `NO_PROJECT 409`, `ALREADY_EXISTS 409`, `BUSY 409`, `SESSION_BUSY 409`, `GENERATION_FAILED 502`, `INVALID_DECK 502`, `TIMEOUT 504`, переменная `SLIDES_GENERATE_TIMEOUT_MS`); убрать `POST /api/topics`/`SLIDES_NEW_TOPIC_TIMEOUT_MS`/`NO_SESSION`; `state.session` = `{suffix, busy}`; описать «слайды есть» = валидный файл.
- `index.md`: заменить ссылки на новые страницы; убрать `topic-workspace.md`, `start-new-topic.md`.
- `docs/project-context.md`: §1/§2 (тема=проект, сессия=колода, главная-дерево), §4/§5 (модули: `sessions.cjs`, `migrate-decks.cjs`, новые маршруты, нет bind/sessions.json/новой темы), §6 (границы: один сервер, проекты/сессии OpenCode), §7 риски (удалённая сессия, недоступный OpenCode), §12 (без изменений security), §14 `LINT_COMMAND` — убрать `bind.sh` из `bash -n`; упомянуть `sessions.cjs`/`migrate-decks.cjs`.
- `guide-subagents.md`/другие: `grep -rn "bind\\.sh\\|sessions\\.json\\|topics/<topic>\\|guide-new-topic\\|Новая тема" manual_docs` и поправить все вхождения.

- [ ] **Step 1: Update `cli.test.cjs` docs contract tests (failing)**

- Удалить `'static: guide new-topic docs contract'`, `'static: home new-topic docs contract'`.
- Добавить `'static: projects-and-sessions docs contract'`:
  - существует `manual_docs/how-to/projects-and-sessions.md`, содержит: `проект`, `сесси`, `слайды`, `Сгенерировать слайды`, `О чём поговорим?`, `/d/`, `migrate-decks`, `use-slides-qa.md`, `../../.opencode/skills/slides/SKILL.md`;
  - `index.md` ссылается на `(how-to/projects-and-sessions.md)`, `(how-to/use-slides-qa.md)`, `(reference/slides-qa-api.md)`; не ссылается на удалённые страницы;
  - файлов `topic-workspace.md`/`start-new-topic.md` нет;
  - `slides-qa-api.md` содержит `/api/sessions/<session_id>/slides`, `GENERATION_FAILED`, `INVALID_DECK`, `SLIDES_GENERATE_TIMEOUT_MS`, `/api/sessions/<session_id>/state`, не содержит `POST /api/topics`, `NO_SESSION`, `bind.sh`;
  - `use-slides-qa.md` не содержит `bind.sh`/`sessions.json`.
- Проверить, что `guide-subagents.md`/`navigate-slides.md` не ссылаются на удалённые страницы.

- [ ] **Step 2: Write docs and project-context**

- Создать/переписать/удалить файлы по списку; пройтись `grep` по `manual_docs` на старые токены.

- [ ] **Step 3: Run tests and lint**

Run: `cd .opencode/skills/slides && node --test` — все PASS.
Run: `for f in .opencode/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add -A manual_docs docs/project-context.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs: session-bound slides, projects tree and generation"
```

---

### Task 8: Финальная проверка (после задач 1–7)

- [ ] Запустить полный набор: `cd .opencode/skills/slides && node --test` — все зелёные.
- [ ] Линтер: команда из `docs/project-context.md` §14 (без `bind.sh`).
- [ ] `grep -rn "bind\\.sh\\|sessions\\.json\\|/api/topics\\|/api/decks/\\|guide-new-topic\\|Новая тема"` по `.opencode/`, `manual_docs/`, `docs/project-context.md` — пусто (кроме описания миграции `sessions.json` в `migrate-decks.cjs`/доке миграции и исторических спек/планов в `docs/superpowers/`).
- [ ] Ручная проверка `[Manual]` на реальном OpenCode (после merge/на ветке): дерево проектов/сессий, пометки, генерация для сессии с контекстом и для пустой, открытие `/d/<id>`, панель «Чат», SSE reload; при необходимости — миграция:
  `node .opencode/skills/slides/scripts/migrate-decks.cjs` (сделать бэкап `sessions.json`, проверить перенос 12 колод; непривязанные `segments`/`varianty-…` остаются файлами).
- [ ] Проверить, что старые ссылки `/d/<slug>` дают 404 (осознанно, подход A).
