# Guide Topics Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Изолировать контент тем Guide в `topics/<topic>/`, синхронизировать имя темы (slug) с заголовком сессии OpenCode, связать колоды с темами через `bind.sh`/`sessions.json` и показывать на главной странице сервера слайдов группы «проект OpenCode → тема → колода».

**Architecture:** Общая `.slides/` проекта остаётся единственным хранилищем колод (одна колода на тему, `.slides/<topic>.html`). `bind.sh` связывает topic с `session_id` сессии и ужесточает правила: удаляет устаревшую запись той же сессии, отклоняет перепривязку topic чужой сессии. Сервер слайдов на `GET /` асинхронно (без блокировки event loop) запрашивает `opencode session list --format json` и `opencode api get /api/project`, группирует колоды по проекту/теме и безопасно деградирует к «Без проекта». Правила Guide описывают тему/проект, slug и переименование при каждом действии (без новых скриптов/плагинов); `manual_docs` документирует поведение; материалы книжный клуба переносятся в `topics/zapusk-knizhnogo-kluba/docs/`.

**Tech Stack:** Node.js ≥ 18 (`node:test`, `node:child_process`, inline HTML/CSS), Bash 3.2 (macOS), ноль npm-зависимостей, без новых плагинов и скриптов.

**Spec:** `docs/superpowers/specs/2026-12-20-guide-topics-isolation-design.md`

## Global Constraints

- Node.js ≥ 18, никаких npm-зависимостей; сервер только `127.0.0.1`; внешние ресурсы/скрипты на страницах не добавляются.
- Без новых плагинов, без новых скриптов синхронизации, без новых исполняемых файлов; новые функции — только в существующих `server.cjs` / `bind.sh` / правилах / доках.
- `.slides/` остаётся общей папкой проекта: одна колода на тему `.slides/<topic>.html`; связь с темой — `sessions.json` (пишет `bind.sh`); `.gitignore` не меняется.
- Контент темы — `topics/<topic>/`: предоставленные материалы в `docs/`, остальные файлы/артефакты внутри папки темы; не в корне проекта и не в корневом `docs/`.
- Заголовок сессии OpenCode — источник истины: `opencode api get /api/session/$OPENCODE_SESSION_ID` (`data.title`); при явном имени темы Guide сразу делает `opencode api patch /api/session/$OPENCODE_SESSION_ID --data '{"title":"<тема>"}'`.
- Slug: `[a-z0-9-]+`, нижний регистр, транслитерация кириллицы (пример: «Запуск книжный клуба книжный клуба» → `zapusk-knizhnogo-kluba`), не-буквы/цифры → дефис, повторные/краевые дефисы схлопнуть, ≤ 64 символов, пусто → `topic`; занятое имя (`.slides/`, `topics/`, `sessions.json`) → суффикс `-2`, `-3`, … (детерминированный перебор по отсортированным именам).
- Заголовок пуст → placeholder `new-topic-<YYYYMMDD-HHMMSS>`; как только заголовок появился/изменился — переименовать папку темы и колоду и обновить привязку.
- Папка темы Guide создаётся только после привязки колоды через `bind.sh`; перенесённая вручную `topics/zapusk-knizhnogo-kluba/` без привязки/колоды автономно не переименовывается и не перезаписывается.
- `bind.sh`: `topic`, привязанный к другой сессии → ошибка (JSON в stderr, код 1) без изменения `sessions.json`; та же сессия — обновляет `updated_at`; другие записи той же сессии удаляются; записи других сессий сохраняются; невалидный существующий файл — ошибка без затирания; атомарность (temp+rename, mode 600), Bash 3.2, `__proto__` и прочие prototype-имена — own data entries.
- Главная страница `GET /`: «проект → тема → ссылка `/d/<topic>`»; проект — `basename(canonical || worktree || id)` проекта OpenCode привязанной сессии; тема — `title` сессии (trimmed) или slug; без/невалидная привязка, ошибка/таймаут/валидный JSON-сбой OpenCode → группа «Без проекта» последняя, текст ссылки = slug; HTML-экранирование `& < > " '` обязательно; группы проектов и темы сортируются регистронезависимо (`localeCompare(..., 'ru')`), «Без проекта» всегда последняя; `<section class="project">`, `<h2>`, `<ul class="topics">`, `<li><a href="/d/<topic>">`; пустое состояние `<p>Колод пока нет</p>` сохраняется.
- OpenCode CLI на главной: асинхронно (`execFile`/`spawn` + promisify, НЕ `spawnSync`), обе команды параллельно (`Promise.all`), таймаут ≤ 2000 мс на команду, `cwd = path.dirname(path.resolve(slidesDir))`, бинарь `process.env.SLIDES_QA_OPENCODE_BIN || 'opencode'`; сырой stdout/stderr не логируется; пока `/` ждёт CLI, `/health`, `/d/<topic>`, `/events`, `/api/decks/...` отвечают без задержки; `state.touchActivity()` вызывается синхронно до async-ветки.
- Контракт CLI: `opencode session list --format json` → JSON-массив `{id, title, projectId, ...}` (допустима обёртка `{"data":[...]}` — нормализовать); `opencode api get /api/project` → JSON-массив `[{id, canonical, worktree?, ...}]` (тоже нормализовать `{"data":[...]}`); связь `session.projectId → project.id`.
- HTTP API slides-qa (`/api/decks/...`, `/health`, `/d/<topic>`, `/events`), шаблон `template.html`, панель «Чат» и undo-механика не меняются; существующие тесты кроме явно перечисленных ожиданий проходят.
- Секреты/ restricted-данные не затрагиваются; `mem`/`memory_search` отключены — пропускать молча.
- Миграция: `git mv` 7 файлов `docs/*.md` темы книжный клуба и `intro.md` из корня в `topics/zapusk-knizhnogo-kluba/docs/`; `docs/superpowers/**` остаётся; внутренние ссылки в перенесённых файлах — относительные имена (`concept.md`, `status.md`, `decision-log.md`, `opus-analysis.md`, `roadmap.md`, `intro.md`); старые `.slides/*.html` не трогать.

## Review Focus

1. **HTML/XSS главной страницы:** заголовки тем и имена проектов с `<`, `&`, `"`, `'` должны экранироваться; ссылка строится только для валидного topic. — тест в Task 2.
2. **Гонка с активным вопросом «Чат»:** переименование откладывается, если `GET /api/decks/<current>/state` отдаёт `running.deck === current`; проверка повторяется прямо перед `mv`; потеря undo/старой ссылки после переименования документируется. — статический тест Task 3 + docs Task 4.
3. **Сбои/таймауты OpenCode CLI:** отсутствие CLI, ненулевой exit, невалидный JSON, таймаут > 2 с, обёртка `data` — `/` отвечает 200 за ~2 с с «Без проекта», другие маршруты не блокируются. — тесты Task 2.
4. **Коллизии и prototype-имена в `bind.sh`:** занятый чужой сессией topic → ошибка без записи; удаление старых записей той же сессии не задевает другие; `__proto__`/`constructor` остаются own entries. — тесты Task 1.
5. **Целостность миграции:** все 8 файлов на новых местах, относительные ссылки работают, `docs/superpowers/**` на месте, старые колоды не тронуты. — проверки Task 5 + docs Task 4.

## Spec Coverage Matrix

| Требование spec | Task |
|---|---|
| §5.1 структура проект → тема, `topics/<topic>/docs/`, общая `.slides/` | Task 3, Task 4, Task 5 |
| §5.2 имя темы = slug заголовка OpenCode, PATCH/POST, placeholder, правило slug | Task 3, Task 4 |
| §5.3 синхронизация при каждом действии, отложенное переименование, привязка до папки, без угадывания | Task 3, Task 4 |
| §5.4 `bind.sh`: защита коллизии, prune той же сессии, атомарность | Task 1 |
| §5.5 главная страница «проект → тема → колода», CLI-контракт, async, fallback, escaping | Task 2, Task 4 |
| §5.6 правила `guide.md` и `SKILL.md` | Task 3 |
| §5.7 миграция книжный клуба (8 файлов + ссылки) | Task 5 |
| §5.8 `manual_docs/` | Task 4 |
| §6 состав изменений (без новых скриптов/плагинов) | Task 1–5 |
| §7.1 тесты главной страницы (группировка, escaping, fallback, async, fake CLI) | Task 2 |
| §7.2 тесты `bind.sh` (prune, коллизия, idempotency, invalid, Bash 3.2) | Task 1 |
| §7.3 статические контракты Guide/SKILL/manual_docs | Task 3, Task 4 |
| §7.4 проверки миграции | Task 5 |
| §7.5 полный прогон `node --test` + `bash -n` | финал каждой задачи (шаг 15 оркестратора) |
| §7.6 ручная E2E-проверка главной страницы | `[Manual]` в regression entry + гейт 17 |
| §8 безопасность/совместимость (экранирование, таймаут, без логов, неизменность API/undo) | Task 1, Task 2 (тесты), Task 3, Task 4 |

## Cross-Entry Reconciliation

Selection (шаг 11): пересечение file-set плана (`.opencode/skills/slides/scripts/server.cjs`, `bind.sh`, `server.test.cjs`, `cli.test.cjs`, `guide.md`, `SKILL.md`, `manual_docs/**`, миграция) с сценариями активных entries:

| Entry | Пересекающиеся сценарии | Действие на 13f |
|---|---|---|
| `regression/entries/2026-12-19-slides-qa-chat.md` | `.opencode/skills/slides/scripts/server.test.cjs:1`, `.opencode/skills/slides/scripts/cli.test.cjs:1` | existence целей + проверка дрейфа `path:line` после правок тестов; мутации только через HITL |
| `regression/entries/2026-12-18-slides-qa.md` | `.opencode/skills/slides/scripts/server.test.cjs:1`, `.opencode/skills/slides/scripts/cli.test.cjs:1` | то же |

`qa.test.cjs:1` не пересекается (qa.cjs не меняется). На 13f: 0 запусков чужих тестов; пустой active-entry не ожидается; расхождения → HITL (a/b/c).

## Spec Follow-ups (не блокирует Approve)

- **Undo после переименования:** перенос undo-записей в qa.cjs не реализуется (API/механика не меняются); документировать в `manual_docs/how-to/topic-workspace.md` (Task 4), что после смены slug старая ссылка/история undo панели «Чат» не переносятся — открой новую ссылку.
- **TOCTOU перед `mv`:** в правила Guide (Task 3) добавить повторную проверку `GET /api/decks/<topic>/state` непосредственно перед перемещением.
- **Занятость slug учитывает `sessions.json`:** правило Guide (Task 3) требует проверять занятость по `.slides/`, `topics/` и записям `sessions.json` (включая устаревшие topic), затем суффикс `-2`, `-3`, ….
- **Фильтр «сессии текущего проекта»:** `opencode session list` уже скоупится текущим проектом; дополнительная фильтрация по canonical не вводится (риск ложных отсечений из-за worktree/симлинков), поведение фиксируется комментарием в `server.cjs` (Task 2) и докой (Task 4).
- **Обёртка `data` для `session list`:** нормализовать оба ответа (`массив` и `{"data":[...]}`) в `parseCliList` (Task 2), покрыть тестом.

---

### Task 1: `bind.sh` — защита коллизии topic и prune устаревшей привязки той же сессии

**Files:**
- Modify: `.opencode/skills/slides/scripts/bind.sh`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: существующий контракт `bind.sh [--dir <slidesDir>] <topic> [session_id]`: `topic` валиден `^[A-Za-z0-9_-]+$`, `session_id` непустой (явный или `OPENCODE_SESSION_ID`), stdout `{"topic","updated_at"}` (без полного `session_id`), ошибки JSON `{"error"}` в stderr + код 1, атомарная запись `sessions.json` (mode 600).
- Produces: та же команда/контракт + семантика: (1) если `sessions.json` уже содержит `topic` с другим `session_id` → `fail("topic already bound to another session")` без записи; (2) если тот же `session_id` — допустимо, `updated_at` обновляется; (3) из нового объекта записи удаляются все ключи с тем же `session_id`, кроме нового `topic`; (4) собственные data-properties `__proto__`/`constructor` сохраняются (использовать spread/computed key + `delete`, не присваивание по строковому ключу); (5) невалидный `sessions.json` → ошибка без затирания.

- [ ] **Step 1: Обновить/добавить падающие тесты в `cli.test.cjs`**

В тесте `bind.sh explicit id writes sessions.json atomically, preserves topics, is idempotent` заменить блок `rotatedId` (переназначение `alpha` чужой сессией больше запрещено) на сценарий переименования: привязка `alpha-renamed` с `firstId`; после — `alpha` удалён, `beta` сохранён, `alpha-renamed` добавлен. Добавить тест:

```js
test('bind.sh prunes same-session stale topic and rejects foreign topic collision', async () => {
  // 1) bind alpha -> ses_a; bind beta -> ses_b
  // 2) rename: bind alpha-renamed -> ses_a:
  //    code 0, sessions = { alpha-renamed: ses_a, beta: ses_b } (alpha gone, beta kept, mode 600)
  // 3) collision: bind alpha-renamed -> ses_other:
  //    code 1, stdout '', stderr JSON error (без session id), файл байт-в-байт прежний
  // 4) idempotent rebind alpha-renamed -> ses_a: code 0, updated_at не назад, ровно 2 записи
  // 5) bind beta-renamed -> ses_b: beta удалён, alpha-renamed и beta-renamed сохранены
});
```

Также убедиться, что существующий тест `__proto__`/`constructor` проходит после изменения реализации (own entries не ломаются).

- [ ] **Step 2: Запустить тесты — убедиться, что новые ожидания падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="bind.sh" scripts/cli.test.cjs`
Expected: FAIL — `bind.sh` сейчас молча переназначает topic и оставляет старую запись той же сессии.

- [ ] **Step 3: Реализовать в `bind.sh`**

В node-части после валидации `current` и до формирования `next` добавить проверку коллизии (own-property проверка, чтобы `__proto__` не читался из прототипа):

```js
  if (Object.prototype.hasOwnProperty.call(current, topic) &&
      current[topic].session_id !== sessionId) {
    fail('topic already bound to another session');
  }
  const kept = { ...current };
  for (const key of Object.keys(kept)) {
    if (kept[key].session_id === sessionId) delete kept[key];
  }
  const next = { ...kept, [topic]: { session_id: sessionId, updated_at: updatedAt } };
```

(Iteration via `Object.keys` + spread/computed key safe for `__proto__`; ошибка не содержит session id.)

- [ ] **Step 4: Прогнать тесты**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: PASS (весь файл; `bash -n` для `bind.sh`).

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/bind.sh .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "feat(slides): guard bind.sh topic collisions and prune renamed session bindings"
```

---

### Task 2: Главная страница сервера слайдов — «проект → тема → колода» (асинхронный lookup OpenCode CLI)

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Test: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes: `listDecks(slidesDir) -> [{topic, mtimeMs}]`; `state.slidesDir`; `state.opencodeBin = process.env.SLIDES_QA_OPENCODE_BIN || 'opencode'`; `state.projectCwd = path.dirname(path.resolve(slidesDir))`; `state.touchActivity()`; fake-opencode в `server.test.cjs` (`FAKE_STATE_DIR`, `SLIDES_QA_OPENCODE_BIN`).
- Produces (внутри `server.cjs`, экспорт не требуется):
  - `escapeHtml(value: string): string` — экранирует `& < > " '`.
  - `parseCliList(raw: string): unknown[] | null` — JSON.parse; принимает массив или `{data: array}`, иначе `null`.
  - `runOpencodeCli(opencodeBin: string, args: string[], cwd: string, timeoutMs = OPENCODE_LOOKUP_TIMEOUT_MS): Promise<string>` — `promisify(execFile)(bin, args, { cwd, timeout: timeoutMs, maxBuffer: 1024*1024, encoding: 'utf8' })`, резолв `stdout`; ничего не логирует.
  - `async loadOpenCodeLookup({ opencodeBin, cwd, timeoutMs = 2000 }): Promise<{ sessions: Map<string,{title:string,projectId:string}>, projects: Map<string,string> }>` — параллельно (`Promise.all`, каждый вызов с `.catch(() => null)`): `['session','list','--format','json']` и `['api','get','/api/project']`; sessions индексируются по `id` (`title` trim или `''`, `projectId` или `''`); projects: `id → basename(canonical || worktree || id)` (basename пуст/`.`/`..` → `id`); сбой/невалидный JSON → соответствующая Map пуста.
  - `readBindingsMap(slidesDir): Map<string,string>` — `sessions.json` толерантно (нет/невалидный/не объект → пустая Map; запись с непустым `session_id` → topic→sessionId).
  - `resolveDeckGroups(decks, bindings, lookup): Array<{project: string, topics: Array<{topic: string, title: string}>}>` — session = `lookup.sessions.get(sessionId)`; проект = `lookup.projects.get(session.projectId)`; группа = имя проекта или `'Без проекта'`; title = `session.title || topic`; сортировка тем и групп `localeCompare(..., 'ru')` + tiebreak по slug; «Без проекта» всегда последняя.
  - `renderDeckList(groups): string` — `<section class="project">` + `<h2>` + `<ul class="topics">` + `<li><a href="/d/<topic>">title</a></li>`; empty → `<p>Колод пока нет</p>`; inline CSS без внешних ресурсов.
  - `async renderHomePage(state): Promise<string>` — если `listDecks(...).length === 0` сразу empty (без CLI); иначе `readBindingsMap` + `loadOpenCodeLookup` + `resolveDeckGroups` + `renderDeckList`; при неожиданной ошибке — fallback-группа «Без проекта» со slug всех колод.
  - В `createRequestHandler` ветка `pathname === '/'` запускает `renderHomePage(state).then(...)` и сразу возвращает управление (не блокирует сервер; `state.touchActivity()` остаётся синхронным выше); в `main()` в `state` добавить `opencodeBin: process.env.SLIDES_QA_OPENCODE_BIN || 'opencode'`, `projectCwd: path.dirname(path.resolve(slidesDir))`.

- [ ] **Step 1: Расширить fake-opencode и добавить падающие тесты в `server.test.cjs`**

Расширить `FAKE_OPENCODE`: лог `lookup.log` (`lookupLog = path.join(stateDir, 'lookup.log')`), обработка:
- `args[0] === 'session' && args[1] === 'list'` → `append(lookupLog, 'session-list ' + process.cwd())`, ответ из `stateDir/lookup-sessions.json` (или `[]`), controls `lookup-sessions.error` (stderr `FAKE_RAW_STDERR lookup error`, exit 1), `lookup-sessions.invalid` (stdout `{not json`, exit 0), `lookup-sessions.delay` (мс, setTimeout перед ответом);
- `method === 'get' && url === '/api/project'` → `append(lookupLog, 'project-list ' + process.cwd())`, ответ из `stateDir/lookup-projects.json` (или `[]`), controls `lookup-projects.error` / `lookup-projects.invalid` / `lookup-projects.delay` по той же схеме.

Обновить существующий тест `routes, sorting, template wrapper and error bodies`: записать в `tmp` маленький исполняемый fake-opencode (`#!/usr/bin/env node` + `process.stdout.write('[]\\n')`) и передать `env: { SLIDES_QA_OPENCODE_BIN: fake }` в `spawnServer`; ожидания `GET /` заменить на группу `<section class="project">`, `<h2>Без проекта</h2>`, `<ul class="topics">`, ссылки `/d/a`, `/d/b`, `/d/c`, `/d/d`, `/d/plain` в регистронезависимом алфавитном порядке тем (`/d/a` раньше `/d/b`, `/d/c` раньше `/d/d`), игнорируемые файлы отсутствуют; `/health`, `/d/...`, 404/405 без изменений.

Добавить тесты:

```js
test('home page groups decks by OpenCode project and topic with escaping', async () => {
  // ws = makeQaWorkspace({ decks: { a, b, c, d } }); writeBinding a->ses_a, b->ses_b, c->ses_c, d unbound
  // lookup-sessions.json = [
  //   {id:'ses_a', title:'Тема A', projectId:'p1'},
  //   {id:'ses_b', title:'Тема <B> & "B" \'B\'', projectId:'p2'},
  //   {id:'ses_c', title:'Тема C', projectId:'p1'} ]
  // lookup-projects.json = { data: [ {id:'p1', canonical:'/tmp/proj-one'}, {id:'p2', canonical:'/tmp/proj-two'} ] }
  // GET / -> 200; body contains '<section class="project">', '<h2>proj-one</h2>', '<h2>proj-two</h2>',
  //   href="/d/a" text 'Тема A', href="/d/b" text 'Тема &lt;B&gt; &amp; &quot;B&quot; &#39;B&#39;',
  //   'Без проекта' heading last (indexOf('Без проекта') > indexOf('proj-one'), > indexOf('proj-two')),
  //   href="/d/d" text 'd' inside unbound group;
  // groups alphabetical: proj-one before proj-two; topics inside proj-one: 'Тема A' before 'Тема C'
  // lookup.log has 2 lines 'session-list <root>' and 'project-list <root>' (cwd = dirname(slidesDir))
});

test('home page accepts raw project list and data wrapper for sessions', async () => {
  // lookup-projects.json = [ {id:'p1', canonical:'/tmp/startup'} ] (raw array)
  // lookup-sessions.json = { data: [ {id:'ses_a', title:'Тема A', projectId:'p1'} ] }
  // GET / -> group 'startup', link /d/a 'Тема A'
  // also: project without canonical but with worktree '/tmp/wt' -> heading 'wt'; project with only id -> heading id
});

test('home page degrades to Без проекта on CLI errors, invalid JSON and timeout', async () => {
  // bound a->ses_a; valid fixtures
  // (1) write lookup-sessions.error -> GET / 200: 'Без проекта' + href="/d/a">a, no 'FAKE_RAW_STDERR'; remove file
  // (2) lookup-sessions.invalid -> GET / 200: same fallback; remove file
  // (3) lookup-projects.error -> GET / 200: heading 'Без проекта', link text 'Тема A' (title resolved); remove file
  // (4) lookup-sessions.delay = 5000 -> GET / 200: fallback, elapsed < 4500ms; remove file
  // (5) unbound workspace with no sessions.json -> GET / 200: all in 'Без проекта'
});

test('home page does not block /health while OpenCode lookup is slow', async () => {
  // bound a->ses_a, fixtures valid; lookup-sessions.delay = 1500, lookup-projects.delay = 1500
  // start home = httpRequest(port, '/'); await sleep(50);
  // t0 = Date.now(); health = await httpRequest(port, '/health');
  // assert health.status 200, Date.now() - t0 < 300;
  // home = await home; assert home.status 200 and includes href="/d/a" with title from fixture
});
```

- [ ] **Step 2: Запустить тесты — убедиться, что падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="home page|routes" scripts/server.test.cjs`
Expected: FAIL — текущая главная страница — плоский `<ul class="decks">`, нет группировки/CLI lookup.

- [ ] **Step 3: Реализовать в `server.cjs`**

Добавить `const { execFile } = require('node:child_process');` и `const { promisify } = require('node:util');`, константы `OPENCODE_LOOKUP_TIMEOUT_MS = 2000`, `UNBOUND_PROJECT_TITLE = 'Без проекта'`, функции `escapeHtml`, `parseCliList`, `runOpencodeCli`, `loadOpenCodeLookup`, `readBindingsMap`, `resolveDeckGroups`, обновить `renderDeckList`, добавить `renderHomePage` и асинхронную ветку `/` в `createRequestHandler`; в `main()` инициализировать `state.opencodeBin` и `state.projectCwd`. Комментарий у `loadOpenCodeLookup`: «session list скоупится текущим проектом OpenCode; отдельная фильтрация по canonical не вводится (worktree/симлинки могут дать ложные отсечения)». Никаких логов stdout/stderr CLI. CSS: стили `section.project`/`h2`/`ul.topics` + `a` (как у `decks`), без внешних ресурсов.

- [ ] **Step 4: Прогнать тесты**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`
Expected: PASS (включая все существующие QA/SSE/undo/idle тесты).

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): group decks by OpenCode project and topic on home page"
```

---

### Task 3: Правила Guide и скилла slides — тема, проект, slug, синхронизация, изоляция

**Files:**
- Modify: `.opencode/agents/guide.md`
- Modify: `.opencode/skills/slides/SKILL.md`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: команды/токены, проверяемые существующими тестами (`start.sh`, `start.sh --open`, `stop.sh`, `.slides/<topic>.html`, `http://127.0.0.1:<port>/d/<topic>#<N>`, `[a-z0-9-]+`, блоки `.stats/.bars/.pros-cons/.steps/.lead`, `инструментом `skill``, `без слайдов`, `brainstorming`, раздел `## Начало новой темы`, фразы-триггеры, `.slides/new-topic-<YYYYMMDD-HHMMSS>.html`, «О чём поговорим?», «Напишите тему в терминале или в панели «Чат».», «не перезаписывай существующий файл колоды», `#1`, точная строка `bash .opencode/skills/slides/scripts/bind.sh <topic> "$OPENCODE_SESSION_ID"`, «второй интерфейс», «не редактир... вручную», «вопрос», «останов», `stopping`, `OPENCODE_SESSION_ID`, `bind.sh`).
- Produces: обновлённые правила (текст), проверяемые статическими тестами; никакого исполняемого кода.

- [ ] **Step 1: Добавить падающие статические тесты в `cli.test.cjs`**

Добавить `test('static: guide topics sync, slug and workspace rules contract', ...)`, читающий `guide.md`:

```js
for (const token of [
  'topics/<topic>/docs/',
  'opencode api get /api/session/$OPENCODE_SESSION_ID',
  'opencode api patch /api/session/$OPENCODE_SESSION_ID',
  'zapusk-knizhnogo-kluba',
  'new-topic-<YYYYMMDD-HHMMSS>',
  '/api/decks/<topic>/state',
  'running.deck',
  'Папка темы создаётся только после привязки колоды',
  'не угадывай',
  '≤ 64',
  'сессий',
]) assert.ok(guideBody.includes(token), `guide.md should include ${token}`);
assert.match(guideBody, /сначала[^\n]*bind\.sh[^\n]*папк/i);
```

И расширить `static: skill, agent and gitignore contract` проверкой `SKILL.md`: `includes('topics/<topic>/')`, `/slug/i`, `/заголовк/i`, `/bind\.sh/`.

- [ ] **Step 2: Запустить статические тесты — убедиться, что падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="static:" scripts/cli.test.cjs`
Expected: FAIL — новых правил/токенов нет.

- [ ] **Step 3: Обновить `.opencode/agents/guide.md`**

1. В «Порядок работы» шаг 4 сохранить точную строку bind-команды; добавить, что `<topic>` — slug темы (заголовок сессии OpenCode) и имя колоды = имени папки темы.
2. В «Начало новой темы» сохранить существующие фразы/токены/placeholder-файл/вводный слайд; обновить: названная тема → сразу `описана тема`, Guide делает `opencode api patch /api/session/$OPENCODE_SESSION_ID --data '{"title":"<тема>"}'`, вычисляет slug по правилу, создаёт колоду `.slides/<slug>.html` с содержательным первым слайдом, привязывает через `bind.sh`, отвечает ссылкой `#1`; тема без названия → placeholder `new-topic-<YYYYMMDD-HHMMSS>` и вводный слайд, затем при появлении заголовка переименование.
3. Добавить раздел **«Тема, проект и рабочая папка»** с точными правилами:
   - проект — корень рабочего каталога OpenCode; темы принадлежат проекту; инструменты Guide остаются в корне; контент темы изолируется в `topics/<topic>/` (`docs/` — предоставленные материалы; остальные файлы/артефакты — внутри папки темы; не клади в корень проекта и корневой `docs/`).
   - колода — `.slides/<topic>.html`, связь с темой — `bind.sh`/`sessions.json`; правило slug (транслитерация а→a … я→ya, нижний регистр, `[a-z0-9-]`, дефисы, ≤ 64, пусто → `topic`; пример «Запуск книжный клуба книжный клуба» → `zapusk-knizhnogo-kluba`; занятость проверять по `.slides/*.html`, папкам `topics/*` и записям `sessions.json`, затем суффикс `-2`, `-3`, … по отсортированным именам).
   - синхронизация при каждом действии: перед работой со слайдами/файлами (и после `/guide-new-topic`) читать заголовок `opencode api get /api/session/$OPENCODE_SESSION_ID` (`data.title`); текущий topic искать в `.slides/.server/sessions.json` по `session_id`; если записи нет — новая тема (не угадывай старый slug; папки без привязки не переименовывай; перенесённую `topics/zapusk-knizhnogo-kluba/` не трогай); если файл отсутствует/невалиден — ничего не переименовывать; при изменении slug — переименовать `topics/<old>/` → `topics/<new>/` (если есть) и `.slides/<old>.html` → `.slides/<new>.html`, затем `bash .opencode/skills/slides/scripts/bind.sh <new> "$OPENCODE_SESSION_ID"`; в ответе новая ссылка.
   - отложенное переименование: перед любыми переименованиями проверить `GET /api/decks/<current>/state`; если `running` не `null` и `running.deck` равен текущей теме (включая остановку), отложить до следующего действия Guide (когда `running` станет `null`); повторить проверку непосредственно перед перемещением; если сервер не запущен/state недоступен — активного вопроса нет; пока заголовок недоступен (ошибка CLI) — не переименовывать, продолжать с текущим slug.
   - привязка до папки: **«Папка темы создаётся только после привязки колоды»** — сначала колода и `bind.sh`, затем `topics/<slug>/`; если контент нужен раньше — создать первый слайд и привязать, затем папку.
4. Сохранить все прежние правила (панель «Чат», `running`/`stopping`, запрет ручной правки, закрытая вкладка, остановка сервера, «Когда без слайдов»).

- [ ] **Step 4: Обновить `.opencode/skills/slides/SKILL.md`**

В «Порядок действий» (шаг 2–3) добавить абзац: `<topic>` — slug темы из заголовка сессии OpenCode (транслитерация, `[a-z0-9-]+`, ≤ 64; пример `zapusk-knizhnogo-kluba`); одна колода на тему, связь с темой — `bind.sh`/`sessions.json`; контент темы — в `topics/<topic>/`. Все существующие токены/разделы/разметка/панель «Чат»/stoppping-wording сохранить.

- [ ] **Step 5: Прогнать статические тесты и commit**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: PASS (все static-тесты и cli).

```bash
git add .opencode/agents/guide.md .opencode/skills/slides/SKILL.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(guide): sync topic slug with OpenCode session and isolate topic files"
```

---

### Task 4: `manual_docs` — рабочие пространства тем и группировка главной страницы

**Files:**
- Modify: `manual_docs/how-to/start-new-topic.md`
- Create: `manual_docs/how-to/topic-workspace.md`
- Modify: `manual_docs/index.md`
- Modify: `manual_docs/how-to/use-slides-qa.md`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: существующий тест `static: guide new-topic docs contract` (токены `/guide-new-topic`, `новая тема`, `О чём поговорим?`, `new-topic-<YYYYMMDD-HHMMSS>`, `http://127.0.0.1:<port>/d/<topic>#1`; ссылка `(how-to/start-new-topic.md)` в `manual_docs/index.md`).
- Produces: обновлённые/новые страницы `manual_docs` в стиле Diátaxis (заголовок, `[Назад к оглавлению](../index.md)`, разделы 🎯 Назначение / 📖 Пошаговая инструкция / 💡 Примеры / ⚠️ Примечание / 🔗 Связанные разделы), проверяемые статическим тестом.

- [ ] **Step 1: Расширить падающий docs-контракт в `cli.test.cjs`**

В `static: guide new-topic docs contract` добавить для `start-new-topic.md` токены `'topics/<topic>/'`, `'zapusk-knizhnogo-kluba'`, `/заголовк/i`, `/slug/i`; читать `manual_docs/how-to/topic-workspace.md` и проверять токены: `'topics/<topic>/docs/'`, `'.slides/<topic>.html'`, `'bind.sh'`, `'sessions.json'`, `'Без проекта'`, `'Проект'`, `'undo'`, `/заголовк/i`, `/вопрос/i`; проверить, что `manual_docs/index.md` содержит `(how-to/topic-workspace.md)`; проверить существование относительных ссылок из новой страницы (`../../.opencode/skills/slides/SKILL.md`, `use-slides-qa.md`).

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="static: guide new-topic docs" scripts/cli.test.cjs`
Expected: FAIL (нет `topic-workspace.md`, нет новых токенов).

- [ ] **Step 3: Обновить/создать документацию**

- `manual_docs/how-to/start-new-topic.md`: добавить про синхронизацию имени с заголовком сессии OpenCode (PATCH при явном имени, авто-заголовок подхватывается при следующем действии, placeholder до появления), правило slug и пример `zapusk-knizhnogo-kluba`, папку `topics/<topic>/` и перенос материалов (`docs/`), сохранить все прежние шаги/токены/примеры.
- `manual_docs/how-to/topic-workspace.md`: «Как устроены тема и проект в Guide» — проект OpenCode → темы → колода; где лежат материалы (`topics/<topic>/docs/`, артефакты внутри темы) и колода (`.slides/<topic>.html`); привязка `bind.sh`/`sessions.json` (одна сессия = одна тема = одна колода, переименование через `mv` + `bind.sh`); главная страница `/` — группы проектов, заголовки тем из OpenCode, «Без проекта»; поведение при смене заголовка/переименовании (откладывается при активном вопросе «Чат»; старая ссылка `/d/<old>` и история undo после смены slug не переносятся — используй новую ссылку из ответа); пример с `topics/zapusk-knizhnogo-kluba/docs/` (7 документов + `intro.md`, спеки/планы Guide остаются в `docs/superpowers/`); примечание, что `docs/superpowers/` и старые колоды не трогаются.
- `manual_docs/index.md`: добавить строку-ссылку на `how-to/topic-workspace.md`.
- `manual_docs/how-to/use-slides-qa.md`: короткая заметка в «Известных ограничениях»/примечании: при переименовании темы Guide обновляет привязку через `bind.sh` (устаревшая запись той же сессии удаляется); панель «Чат» работает с актуальной колодой, после переименования открой новую ссылку.

- [ ] **Step 4: Прогнать docs-тесты и commit**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: PASS; проверить вручную, что все относительные ссылки в `manual_docs` указывают на существующие файлы (`node -e` или `test -f`).

```bash
git add manual_docs/how-to/start-new-topic.md manual_docs/how-to/topic-workspace.md manual_docs/index.md manual_docs/how-to/use-slides-qa.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs(manual): document topic workspaces and project grouping"
```

---

### Task 5: Миграция материалов книжный клуба в `topics/zapusk-knizhnogo-kluba/docs/`

**Files:**
- Move (`git mv`): `docs/concept.md`, `docs/data-sources.md`, `docs/decision-log.md`, `docs/opus-analysis.md`, `docs/roadmap.md`, `docs/segment-comparison.md`, `docs/status.md`, `intro.md` → `topics/zapusk-knizhnogo-kluba/docs/`
- Modify (внутренние ссылки): `topics/zapusk-knizhnogo-kluba/docs/opus-analysis.md`, `.../roadmap.md`, `.../status.md` (и проверить остальные перенесённые файлы)

**Interfaces:**
- Consumes: сохранённые `docs/superpowers/specs/` и `docs/superpowers/plans/` (не трогать); `.slides/*.html` (не трогать).
- Produces: папка `topics/zapusk-knizhnogo-kluba/docs/` с 8 файлами (7 из `docs/` + `intro.md`); в корневом `docs/` остаётся только `superpowers/`; относительные ссылки между перенесёнными файлами корректны.

- [ ] **Step 1: Перенести файлы**

```bash
mkdir -p topics/zapusk-knizhnogo-kluba/docs
git mv docs/concept.md docs/data-sources.md docs/decision-log.md docs/opus-analysis.md \
  docs/roadmap.md docs/segment-comparison.md docs/status.md intro.md \
  topics/zapusk-knizhnogo-kluba/docs/
```

- [ ] **Step 2: Обновить внутренние ссылки**

В `topics/zapusk-knizhnogo-kluba/docs/opus-analysis.md`, `roadmap.md`, `status.md` заменить префиксы `docs/` у файлов темы на относительные имена той же папки: `docs/concept.md` → `concept.md`, `docs/status.md` → `status.md`, `docs/decision-log.md` → `decision-log.md`, `docs/opus-analysis.md` → `opus-analysis.md`, `docs/roadmap.md` → `roadmap.md`. `intro.md` оставить как есть (лежит рядом).

- [ ] **Step 3: Проверить миграцию**

```bash
test -f topics/zapusk-knizhnogo-kluba/docs/concept.md
test -f topics/zapusk-knizhnogo-kluba/docs/data-sources.md
test -f topics/zapusk-knizhnogo-kluba/docs/decision-log.md
test -f topics/zapusk-knizhnogo-kluba/docs/opus-analysis.md
test -f topics/zapusk-knizhnogo-kluba/docs/roadmap.md
test -f topics/zapusk-knizhnogo-kluba/docs/segment-comparison.md
test -f topics/zapusk-knizhnogo-kluba/docs/status.md
test -f topics/zapusk-knizhnogo-kluba/docs/intro.md
test ! -e docs/concept.md && test ! -e intro.md
test -f docs/superpowers/specs/2026-12-20-guide-topics-isolation-design.md
test -f docs/superpowers/plans/2026-12-17-slides-plan.md
! grep -rn "docs/" topics/zapusk-knizhnogo-kluba/docs
ls docs   # только superpowers
git status --short
```

Expected: все команды успешны, `git status` показывает только переименования/правки Task 5.

- [ ] **Step 4: Commit**

```bash
git add topics/zapusk-knizhnogo-kluba/docs docs intro.md
git commit -m "docs(topics): move topic materials into topic workspace"
```

---

## Финальная проверка после всех задач (для оркестратора)

- `cd .opencode/skills/slides && node --test` — все тесты зелёные (baseline 70 + новые).
- `bash -n .opencode/skills/slides/scripts/bind.sh .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh` — exit 0.
- `git status --short` — чисто; `git diff --stat <base>..HEAD` — только файлы плана (без посторонних пользовательских файлов).
- Ручная E2E (`[Manual]`): открыть главную страницу реального сервера (`.slides` проекта) — привязанные колоды в группе проекта `startup` с заголовками сессий OpenCode, непривязанные — в «Без проекта»; при недоступном CLI страница остаётся работоспособной.
