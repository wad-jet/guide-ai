# Home New-Topic Button Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Кнопка «+ Новая тема» на главной странице сервера слайдов: встроенная форма с необязательным названием → `POST /api/topics` запускает новую сессию агента Guide (`opencode run` без `--session`) и возвращает `topic`, браузер переходит на `/d/<topic>#1`.

**Architecture:** `server.cjs` рендерит главную как раньше (группы «проект → тема → колода»), добавляя резолв текущего проекта по `projectId`, блок «+ Новая тема» (HTML + inline CSS/JS) в группе текущего проекта. Новый маршрут `POST /api/topics` в `handleApiRequest` валидирует тело, под флагом занятости запускает `opencode run --agent guide --format json --auto [--title …] <prompt>` в `projectCwd`, сравнивает `sessions.json` со снимком до запуска и возвращает новую привязку.

**Tech Stack:** Node.js ≥ 18 (встроенные модули, ноль npm-зависимостей), inline HTML/CSS/JS, `node:test` + fake-opencode CLI.

**Spec:** `docs/superpowers/specs/2026-12-20-home-new-topic-button-design.md`

## Global Constraints

- Node.js ≥ 18, ноль npm-зависимостей, `template.html`, `qa.cjs`, `bind.sh`, `sessions.json`, `.opencode/agents/guide.md` не меняются.
- Сервер только `127.0.0.1`; существующие маршруты `/api/decks/...`, `/d/<topic>`, `/events`, `/health` и их коды/контракты не меняются.
- Внешних ресурсов на главной нет: только inline CSS и один inline `<script>` (без `<script src>`/`<link>`).
- Название темы: trim, внутренние пробельные/управляющие последовательности → один пробел, пусто → без названия, длина > 200 символов → `400 BAD_REQUEST`.
- `topic` валиден только по `^[A-Za-z0-9_-]+$`; в URL перехода — только валидный `topic`.
- Одна создаваемая тема за раз (`409 BUSY`); флаг занятости снимается в любом исходе.
- Таймаут создания: env `SLIDES_NEW_TOPIC_TIMEOUT_MS`, по умолчанию `180000`; лимит буфера вывода `2 МБ`; по таймауту/переполнению процесс убивается.
- Сырой stdout/stderr CLI и название темы не возвращаются в ответах и не логируются; лог маршрута — короткие `safeLog`-строки без названия/вывода CLI.
- Ошибки API — формат `{ "error": "...", "code": "..." }`; проверки Origin (`403 FORBIDDEN`), `Content-Type: application/json` (`400 BAD_REQUEST`), JSON-объект, лимит 64 КБ (`413 PAYLOAD_TOO_LARGE`), неверный метод (`405 METHOD_NOT_ALLOWED`, `Allow: POST`).
- `.gitignore` (`TODO.md`) — отдельный коммит, вне diff функциональности.
- TDD: тест → убедиться, что падает → минимальная реализация → зелёные → commit.

## Review Focus

- Название с кавычками, обратными слэшами и ведущими `--` → передаётся отдельным argv-элементом после `--title` и дословно в prompt, не интерпретируется как флаг CLI; в URL/HTML не подставляется без валидации/экранирования. (Тест — Task 2, title-кейс в тесте создания и валидации.)
- Повторный POST (двойной клик) во время создания → `409 BUSY`, после завершения/ошибки замок снят и создание снова проходит. (Тесты — Task 2, BUSY-тест.)
- Отсутствующий/невалидный `sessions.json` до и/или после запуска CLI → не падаем и не считаем чужие привязки новыми; результат — `502 CREATION_FAILED`. (Тест — Task 2, тест unreadable sessions.json.)
- Переполнение буфера вывода CLI (болтливый процесс) → процесс убит, `502 CREATION_FAILED`, сырой вывод не в ответе/логе. (Тест — Task 2, buffer-overflow кейс.)
- Таймер idle-shutdown во время создания → сервер не завершается; штатный SIGTERM убивает дочерний процесс создания. (Тест — Task 2, idle/shutdown тест.)

## Spec Coverage Matrix

| Требование спеки | Task |
|---|---|
| §5.1 Группа текущего проекта (резолв по canonical/worktree), показ при 0 тем, пустой `.slides`, деградация | Task 1 |
| §5.1 Блок «+ Новая тема»: кнопка, скрытая форма, поле `title`, «Создать»/«Отмена», статус; не в «Без проекта»/чужих группах | Task 1 |
| §5.1 Inline-скрипт: toggle/отмена/submit, fetch `/api/topics`, статус «Создаём тему…», переход `/d/<topic>#1`, ошибка и разблокировка формы | Task 1 |
| §5.1 Сортировка/экранирование/существующая разметка и `Колод пока нет` | Task 1 |
| §5.2 `POST /api/topics`: метод, Origin/Content-Type/JSON/64 КБ, валидация/нормализация `title`, ответы `200`/ошибки | Task 2 |
| §5.2 `409 BUSY`, снятие замка в любом исходе, неблокирующие GET | Task 2 |
| §5.3 Запуск CLI (argv, `cwd=projectCwd`, `--agent guide --format json --auto [--title] <prompt>`, без `--session`), снимок/diff `sessions.json` | Task 2 |
| §5.3 Таймаут `SLIDES_NEW_TOPIC_TIMEOUT_MS`, буфер 2 МБ, kill, `502`/`504`, безопасные ошибки/логи | Task 2 |
| §5.3 Idle-shutdown и shutdown с kill дочернего процесса | Task 2 |
| §5.4 Неизменные контракты (старые тесты зелёные) | Tasks 1–2 (прогон всех тестов) |
| §5.5 `manual_docs`: reference `POST /api/topics`, how-to кнопка | Task 3 |
| §6 `.gitignore` — `TODO.md` (отдельный коммит) | Task 4 |
| §7 Тестовая приёмка (home, API, docs, gitignore, полный прогон) | Tasks 1–4 + финальная проверка |
| §8 Безопасность и совместимость | Tasks 1–2 (валидация/argv/логи/экранирование), Review Focus |

## Cross-Entry Reconciliation

Selection (шаг 11): file-set плана содержит `.opencode/skills/slides/scripts/server.test.cjs` → пересекаются сценарии с `run: node --test scripts/server.test.cjs` у 3 entries (cap ≤ 5; все с одним пересекающимся сценарием; порядок — `added` desc):

- `regression/entries/2026-12-20-guide-topics-isolation.md`
- `regression/entries/2026-12-19-slides-qa-chat.md`
- `regression/entries/2026-12-18-slides-qa.md`

Сверка на шаге 13f (после реализации): existence целей `server.test.cjs`, `qa.test.cjs`, `cli.test.cjs` — `test -f`; `path:1` описания не дрейфуют (локаторы на строку 1); числовых ожиданий (`→ N pass`) в сценариях нет. Чужие тесты не запускаются (0 запусков, граница M6), кроме bounded-запуска при решении (a).

Собственный entry: `regression/entries/2026-12-20-home-new-topic-button.md` (создаётся на шаге 12a, см. финальный раздел).

## Открытые находки ревью (не блокируют Approve; гейт 10 — Approve)

Решение гейта 10: спека утверждена как есть. Не входит в задачи плана (вне scope утверждённой спеки), фиксируется как follow-up:

- **Important (Spec Review):** успех-детект (diff `sessions.json`) не выполняется при ненулевом коде/таймауте, хотя Guide мог уже записать привязку → возможна ложная ошибка для созданной темы. Реализация следует утверждённой спеке (§5.3: diff только после кода 0).
- **Minor:** уточнение разметки пустого случая, привязка по `id` проекта, комментарий о дублировании spawn-механики, safe-лог-строки, отдельный коммит `.gitignore` — учтены в задачах 1–4 как детали реализации; regression entry — финальный раздел.

---

### Task 1: Главная `/` — группа текущего проекта, блок «+ Новая тема» с inline-скриптом

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs` (`loadOpenCodeLookup`, `resolveDeckGroups`, `renderDeckList`, `renderHomePage`)
- Test: `.opencode/skills/slides/scripts/server.test.cjs` (новые тесты рядом с home-page тестами)

**Interfaces:**
- Consumes: существующие `loadOpenCodeLookup({opencodeBin,cwd,timeoutMs})`, `resolveDeckGroups(decks, bindings, lookup)`, `renderDeckList(groups)`, `renderHomePage(state)`, `UNBOUND_PROJECT_TITLE`, `VALID_TOPIC`, `escapeHtml`.
- Produces (для Task 2 и тестов):
  - `loadOpenCodeLookup(...)` → `{ sessions, projects, projectDirs }`, где `projectDirs: Map<string, string[]>` (id проекта → непустые строки `canonical` и/или `worktree`).
  - `resolveCurrentProject(lookup, projectCwd)` → `{ id, name } | null` (совпадение `realpath`/`path.resolve` с `canonical`/`worktree`; `name` = `lookup.projects.get(id)`).
  - `resolveDeckGroups(decks, bindings, lookup, currentProject)` → массив `{ project, topics: [{topic,title}], canCreate: boolean }`; группа текущего проекта присутствует всегда (при `currentProject`), даже с `topics: []`, и только у неё `canCreate: true`; «Без проекта» — `canCreate: false`.
  - `renderDeckList(groups)` → HTML: блок новой темы (`NEW_TOPIC_BLOCK`) только у групп с `canCreate`; inline CSS/скрипт (`HOME_SCRIPT`) внизу страницы.
  - Константы в `server.cjs`: `NEW_TOPIC_BLOCK` (статическая разметка), `HOME_SCRIPT` (inline-JS строка).

- [ ] **Step 1: Добавить падающие тесты в `server.test.cjs`**

Добавить helper рядом с `writeBinding`:

```js
function writeLookup(ws, projects, sessions) {
  fs.writeFileSync(path.join(ws.stateDir, 'lookup-projects.json'), JSON.stringify(projects));
  fs.writeFileSync(path.join(ws.stateDir, 'lookup-sessions.json'), JSON.stringify(sessions));
}
```

Тесты (после существующих home-page тестов):

```js
test('home page shows new-topic control in current project group, not in Без проекта', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL, d: DECK_ORIGINAL } });
  writeBinding(ws, 'a', 'ses_a');
  writeLookup(ws, [{ id: 'p1', canonical: ws.root }], [
    { id: 'ses_a', title: 'Тема A', projectId: 'p1' },
  ]);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const page = await httpRequest(json.port, '/');
    assert.equal(page.status, 200);
    const body = page.body;
    assert.ok(body.includes(`<h2>${path.basename(ws.root)}</h2>`));
    for (const token of [
      '+ Новая тема', 'class="new-topic-toggle"', 'name="title"',
      'maxlength="200"', 'placeholder="Название темы (необязательно)"',
      'Создать', 'Отмена', 'role="status"',
    ]) {
      assert.ok(body.includes(token), `home page must include ${token}`);
    }
    const idxButton = body.indexOf('new-topic-toggle');
    const idxUnbound = body.indexOf('<h2>Без проекта</h2>');
    assert.ok(idxButton > 0 && idxUnbound > idxButton, 'button must be inside current project group');
    assert.ok(
      !body.slice(idxUnbound).includes('new-topic-toggle'),
      'Без проекта must not have new-topic control'
    );
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home page renders current project group with new-topic control when there are no decks', async () => {
  const ws = makeQaWorkspace({ decks: {} });
  writeLookup(ws, [{ id: 'p1', worktree: ws.root }], []);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const body = (await httpRequest(json.port, '/')).body;
    assert.ok(body.includes('<p>Колод пока нет</p>'));
    assert.ok(body.includes(`<h2>${path.basename(ws.root)}</h2>`));
    assert.ok(body.includes('new-topic-toggle'));
    assert.ok(body.includes('+ Новая тема'));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home page attaches new-topic control only to the current project group', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL, b: DECK_ORIGINAL_B } });
  writeBinding(ws, 'a', 'ses_a');
  writeBinding(ws, 'b', 'ses_b');
  writeLookup(
    ws,
    [
      { id: 'p1', canonical: ws.root },
      { id: 'p2', canonical: '/tmp/other-project' },
    ],
    [
      { id: 'ses_a', title: 'Тема A', projectId: 'p1' },
      { id: 'ses_b', title: 'Тема B', projectId: 'p2' },
    ]
  );
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const body = (await httpRequest(json.port, '/')).body;
    assert.equal(body.split('class="new-topic-toggle"').length - 1, 1);
    const sections = body.split('<section class="project">').slice(1);
    const current = sections.find((s) => s.includes(`<h2>${path.basename(ws.root)}</h2>`));
    assert.ok(current && current.includes('new-topic-toggle'));
    for (const section of sections.filter((s) => s !== current)) {
      assert.ok(!section.includes('new-topic-toggle'), 'other groups must not have the control');
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('home page new-topic inline script static contract', async () => {
  const ws = makeQaWorkspace();
  writeLookup(ws, [{ id: 'p1', canonical: ws.root }], []);
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const body = (await httpRequest(json.port, '/')).body;
    for (const token of [
      "fetch('/api/topics'", "'Content-Type': 'application/json'", 'Создаём тему…',
      'Не удалось создать тему', "'/d/'", "'#1'", 'encodeURIComponent',
      'textContent', 'new-topic-status',
    ]) {
      assert.ok(body.includes(token), `home script must include ${token}`);
    }
    assert.ok(/\/\^\[A-Za-z0-9_-\]\+\$\//.test(body), 'home script must validate topic');
    assert.ok(!/<script[^>]+src=/.test(body));
    assert.ok(!/<link[^>]+href=/.test(body));
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});
```

- [ ] **Step 2: Запустить тесты — убедиться, что новые падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="new-topic" scripts/server.test.cjs`
Expected: новые 4 теста FAIL (нет `new-topic-toggle`/`new-topic-title` разметки), остальные проходят.

- [ ] **Step 3: Реализовать в `server.cjs`**

1) `loadOpenCodeLookup`: при разборе `projectList` дополнительно строить `projectDirs = new Map()`: для записи с валидным `id` собрать `[entry.canonical, entry.worktree].filter((v) => typeof v === 'string' && v !== '')`; если массив непуст — `projectDirs.set(id, dirs)`. Вернуть `{ sessions, projects, projectDirs }` (при сбое/невалидном JSON `projectList` — пустая Map).

2) Helper:

```js
function normalizeRealPath(value) {
  try { return fs.realpathSync(value); } catch { return path.resolve(value); }
}

function resolveCurrentProject(lookup, projectCwd) {
  const target = normalizeRealPath(projectCwd);
  for (const [id, dirs] of lookup.projectDirs) {
    if (!lookup.projects.has(id)) continue;
    if (dirs.some((dir) => normalizeRealPath(dir) === target)) {
      return { id, name: lookup.projects.get(id) };
    }
  }
  return null;
}
```

3) `resolveDeckGroups(decks, bindings, lookup, currentProject)`: те же группы/сортировка, но у группы дополнительно `projectIds: Set` (добавлять `session.projectId`, если есть); после группировки:
   - найти группу с `projectIds.has(currentProject.id)` (если `currentProject`) → `canCreate: true`;
   - если такой нет и `currentProject` есть → добавить в выходной массив отдельную группу `{ project: currentProject.name, topics: [], canCreate: true }` (не сливать по имени с чужой группой);
   - у остальных `canCreate: false`; `«Без проекта»` — `canCreate: false`; сортировка групп/тем прежняя.
   `renderHomePage` вызывает `resolveDeckGroups(decks, bindings, lookup, currentProject)`; при `catch` — прежний fallback (объекты без `canCreate`).

4) `renderHomePage`: убрать ранний `if (decks.length === 0) return renderDeckList([])`. В `try` после `loadOpenCodeLookup` вычислить `currentProject = resolveCurrentProject(lookup, cwd)` и вызвать `resolveDeckGroups(..., currentProject)`. При `decks.length === 0` и `currentProject === null` итог — `renderDeckList([])` (как раньше).

5) `renderDeckList(groups)`:
   - `visibleGroups = groups.filter((g) => g && Array.isArray(g.topics) && (g.topics.length > 0 || g.canCreate))`;
   - у группы: `<section class="project">\n<h2>${escapeHtml(group.project)}</h2>\n` + (`<ul class="topics">\n${entries}\n</ul>\n` только если `topics.length > 0`) + (`${NEW_TOPIC_BLOCK}\n` если `group.canCreate`) + `</section>`;
   - `hasTopics = visibleGroups.some((g) => g.topics.length > 0)`; `items = (hasTopics ? '' : '<p>Колод пока нет</p>\n') + sections.join('\n')` (если `sections` пусто — только абзац);
   - в `<style>` добавить `.new-topic { margin-top: 12px; } .new-topic-form { display: grid; gap: 8px; margin-top: 8px; } .new-topic-form[hidden] { display: none; } .new-topic input { padding: 10px 12px; font-size: 16px; border: 1px solid #cbd5e1; border-radius: 8px; } .new-topic-status { margin: 0; min-height: 1.2em; font-size: 14px; color: #475569; }`;
   - добавить `${HOME_SCRIPT}` перед `</body>`.

6) Константы:

```js
const NEW_TOPIC_BLOCK = `<div class="new-topic">
<button type="button" class="new-topic-toggle">+ Новая тема</button>
<form class="new-topic-form" hidden>
<input type="text" name="title" maxlength="200" placeholder="Название темы (необязательно)" autocomplete="off">
<button type="submit">Создать</button>
<button type="button" class="new-topic-cancel">Отмена</button>
<p class="new-topic-status" role="status"></p>
</form>
</div>`;
```

`HOME_SCRIPT` — `<script>` с IIFE: взять `.new-topic-toggle`, `.new-topic-form`, `.new-topic-status`, `input[name="title"]`, `button[type="submit"]`, `.new-topic-cancel`; toggle click → скрыть кнопку, показать форму, focus; cancel → если не busy: скрыть форму, показать кнопку, очистить `textContent` статуса и `value` поля; submit → `preventDefault`, если busy — выйти, `title = input.value.trim()`, заблокировать `input`/`submit`/`cancel`, `statusEl.textContent = 'Создаём тему…'`, `fetch('/api/topics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(title ? { title } : {}) })`; затем `response.json().catch(() => null)`: если `response.ok && data && data.ok === true && typeof data.topic === 'string' && /^[A-Za-z0-9_-]+$/.test(data.topic)` → `window.location.href = '/d/' + encodeURIComponent(data.topic) + '#1'`; иначе `statusEl.textContent = data && typeof data.error === 'string' && data.error ? data.error : 'Не удалось создать тему'` и разблокировать; `.catch` → тот же общий текст ошибки и разблокировка. Только `textContent` (без `innerHTML`).

- [ ] **Step 4: Прогнать тесты**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="home page" scripts/server.test.cjs`
Expected: все home-page тесты (старые + 4 новых) PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat: add new-topic control to home page current project group"
```

---

### Task 2: `POST /api/topics` — создание новой темы через новую сессию Guide

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs` (константы, `handleApiRequest`, `state`, `shutdown`, idle-check, helpers создания)
- Test: `.opencode/skills/slides/scripts/server.test.cjs` (`FAKE_OPENCODE`, `spawnQaServer`, новые API-тесты)

**Interfaces:**
- Consumes: `readBindingsMap(slidesDir)`, `readPostJson(req,res,state)`, `sendApiError`, `sendJson`, `safeLog`, `parsePositiveNumberEnv`, `VALID_TOPIC`; state полей `opencodeBin`, `projectCwd`, `slidesDir` (уже есть).
- Produces:
  - константы: `API_TOPICS_PATH = /^\/api\/topics$/`, `NEW_TOPIC_MAX_TITLE_CHARS = 200`, `DEFAULT_NEW_TOPIC_TIMEOUT_MS = 180000`, `NEW_TOPIC_MAX_BUFFER_BYTES = 2 * 1024 * 1024`;
  - `normalizeTopicTitle(raw)` → `{ ok: true, title: string|null } | { ok: false }`;
  - `buildNewTopicArgs(title)` → массив argv: `['run','--agent','guide','--format','json','--auto', ...(title ? ['--title', title] : []), title ? `новая тема: ${title}` : 'новая тема']`;
  - `readSessionIdSnapshot(slidesDir)` → `Set<string>` (все непустые `session_id` из `sessions.json`; файла нет/невалиден → пустой Set);
  - `findNewTopic(slidesDir, snapshot)` → `string | null` (ровно одна новая запись `!snapshot.has(session_id)` с валидным `topic`; иначе `null`);
  - `createNewTopic(state, title)` → `Promise<{ ok: true, topic } | { ok: false, status, code, error }>`; state-поля `newTopicBusy: boolean` (инициализируется `false` в `state` в `main()`), `newTopicChild: ChildProcess | null` (для shutdown).

- [ ] **Step 1: Расширить `FAKE_OPENCODE` и `spawnQaServer`, добавить падающие тесты**

1) В `spawnQaServer` (helper тестов) добавить в `env` по умолчанию `FAKE_SLIDES_DIR: ws.slidesDir` (мерж с `...options.env`).

2) В `FAKE_OPENCODE` в ветке `if (args[0] === 'run')` сразу после вычисления `sessionIdx`:

```js
if (sessionIdx < 0) {
  append(newTopicLog, JSON.stringify({ args, cwd: process.cwd() }));
  fs.writeFileSync(path.join(stateDir, 'new-topic.pid'), String(process.pid));
  const topic = readControl('new-topic.topic') || process.env.FAKE_NEW_TOPIC_TOPIC || '';
  const sessionId = readControl('new-topic.session') || process.env.FAKE_NEW_SESSION_ID || ('ses_fake_new_' + process.pid);
  const exitCode = Number(readControl('new-topic.exit') || process.env.FAKE_NEW_TOPIC_EXIT_CODE || '0');
  const spam = readControl('new-topic.spam') === '1' || process.env.FAKE_NEW_TOPIC_SPAM === '1';
  process.stderr.write('FAKE_RAW_STDERR\\n');
  if (spam) {
    const chunk = 'X'.repeat(64 * 1024);
    for (let i = 0; i < 40; i += 1) process.stdout.write(chunk);
  }
  function finishNewTopic() {
    if (topic) {
      const slidesDir = process.env.FAKE_SLIDES_DIR || '';
      if (slidesDir) {
        const file = path.join(slidesDir, '.server', 'sessions.json');
        let current = {};
        let canWrite = true;
        let raw = null;
        try {
          raw = fs.readFileSync(file, 'utf8');
        } catch {
          raw = null;
        }
        if (raw !== null) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
            else canWrite = false;
          } catch {
            canWrite = false;
          }
        }
        if (canWrite) {
          current[topic] = { session_id: sessionId, updated_at: new Date().toISOString() };
          fs.writeFileSync(file, JSON.stringify(current));
        }
      }
    }
    process.exit(exitCode);
  }
  const ntDelayRaw = readControl('new-topic.delay') || process.env.FAKE_NEW_TOPIC_DELAY_MS || '';
  const ntDelay = Number(ntDelayRaw);
  if (Number.isFinite(ntDelay) && ntDelay > 0) setTimeout(finishNewTopic, ntDelay);
  else finishNewTopic();
  return;
}
```

где вверху fake-скрипта рядом с другими логами: `const newTopicLog = path.join(stateDir, 'new-topic.log');`.

3) Новые тесты в `server.test.cjs`:

```js
test('POST /api/topics starts a new Guide session, passes normalized title and returns new topic', async () => {
  const ws = makeQaWorkspace({ decks: { a: DECK_ORIGINAL } });
  writeBinding(ws, 'a', 'ses_a');
  setControl(ws, 'new-topic.topic', 'novaya-tema');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const res = await postJson(port, '/api/topics', { title: '  Моя \n тема  \t "А" --test  ' });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, topic: 'novaya-tema' });
    const logged = JSON.parse(fs.readFileSync(path.join(ws.stateDir, 'new-topic.log'), 'utf8').trim().split('\n')[0]);
    assert.equal(logged.cwd, ws.root);
    assert.deepEqual(logged.args, [
      'run', '--agent', 'guide', '--format', 'json', '--auto',
      '--title', 'Моя тема "А" --test',
      'новая тема: Моя тема "А" --test',
    ]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ws.slidesDir, '.server', 'sessions.json'), 'utf8')).a.session_id, 'ses_a');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/topics without title sends bare prompt and omits --title', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'new-topic.topic', 'novaya-bez-nazvaniya');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const first = await postJson(port, '/api/topics', {});
    assert.equal(first.status, 200);
    const second = await postJson(port, '/api/topics', { title: '   ' });
    assert.equal(second.status, 200);
    const lines = fs.readFileSync(path.join(ws.stateDir, 'new-topic.log'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    for (const line of lines) {
      const args = JSON.parse(line).args;
      assert.deepEqual(args, ['run', '--agent', 'guide', '--format', 'json', '--auto', 'новая тема']);
    }
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/topics validates title, body and envelope', async () => {
  const ws = makeQaWorkspace();
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const bad = await postJson(port, '/api/topics', { title: 123 });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).code, 'BAD_REQUEST');
    const long = await postJson(port, '/api/topics', { title: 'x'.repeat(201) });
    assert.equal(long.status, 400);
    assert.equal(JSON.parse(long.body).code, 'BAD_REQUEST');
    const noJson = await postJson(port, '/api/topics', {}, { headers: { 'Content-Type': 'text/plain' } });
    assert.equal(noJson.status, 400);
    const forbidden = await postJson(port, '/api/topics', {}, { origin: 'http://evil.test' });
    assert.equal(forbidden.status, 403);
    const big = await postJson(port, '/api/topics', { title: 'x'.repeat(70 * 1024) });
    assert.equal(big.status, 413);
    const get = await httpRequest(port, '/api/topics');
    assert.equal(get.status, 405);
    assert.equal(get.headers.allow, 'POST');
    assert.equal(fs.existsSync(path.join(ws.stateDir, 'new-topic.log')), false);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/topics rejects concurrent creation with 409 BUSY and releases lock', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'new-topic.topic', 'tema-busy');
  setControl(ws, 'new-topic.delay', '500');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const first = postJson(port, '/api/topics', { title: 'Первая' });
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'new-topic.pid')), 2000, 10),
      'fake creation did not start'
    );
    const second = await postJson(port, '/api/topics', { title: 'Вторая' });
    assert.equal(second.status, 409);
    assert.equal(JSON.parse(second.body).code, 'BUSY');
    assert.equal((await first).status, 200);
    fs.unlinkSync(path.join(ws.stateDir, 'new-topic.delay'));
    fs.unlinkSync(path.join(ws.stateDir, 'new-topic.pid'));
    const third = await postJson(port, '/api/topics', { title: 'Третья' });
    assert.equal(third.status, 200);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});

test('POST /api/topics maps CLI failures, missing binding, invalid topic and timeout to safe errors', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'new-topic.exit', '1');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const failed = await postJson(port, '/api/topics', { title: 'Секретное название' });
    assert.equal(failed.status, 502);
    assert.equal(JSON.parse(failed.body).code, 'CREATION_FAILED');
    assert.ok(!failed.body.includes('FAKE_RAW_STDERR'));
    assert.ok(!failed.body.includes('Секретное название'));
    // busy released after failure:
    fs.unlinkSync(path.join(ws.stateDir, 'new-topic.exit'));
    const noBinding = await postJson(port, '/api/topics', {});
    assert.equal(noBinding.status, 502);
    assert.equal(JSON.parse(noBinding.body).code, 'CREATION_FAILED');
    setControl(ws, 'new-topic.topic', 'bad.topic');
    const invalidTopic = await postJson(port, '/api/topics', {});
    assert.equal(invalidTopic.status, 502);
    assert.equal(JSON.parse(invalidTopic.body).code, 'CREATION_FAILED');
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
  for (const text of ['FAKE_RAW_STDERR', 'Секретное название']) {
    assert.ok(!srv.stderr.includes(text), `stderr leaked ${text}`);
  }

  const wsTimeout = makeQaWorkspace();
  setControl(wsTimeout, 'new-topic.topic', 'tema-timeout');
  setControl(wsTimeout, 'new-topic.delay', '5000');
  const srvTimeout = spawnQaServer(wsTimeout, { env: { SLIDES_NEW_TOPIC_TIMEOUT_MS: '150' } });
  try {
    const { json } = await srvTimeout.waitStarted();
    const res = await postJson(json.port, '/api/topics', {});
    assert.equal(res.status, 504);
    assert.equal(JSON.parse(res.body).code, 'TIMEOUT');
    const pid = Number(fs.readFileSync(path.join(wsTimeout.stateDir, 'new-topic.pid'), 'utf8').trim());
    assert.ok(
      await pollUntil(() => {
        try { process.kill(pid, 0); return false; } catch { return true; }
      }, 2000, 20),
      'timed out creation process must be killed'
    );
  } finally {
    if (!srvTimeout.exitInfo) await srvTimeout.kill();
  }

  const wsMissing = makeQaWorkspace();
  const srvMissing = spawnQaServer(wsMissing, {
    env: { SLIDES_QA_OPENCODE_BIN: path.join(wsMissing.root, 'missing-opencode') },
  });
  try {
    const { json } = await srvMissing.waitStarted();
    const res = await postJson(json.port, '/api/topics', {});
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).code, 'CREATION_FAILED');
  } finally {
    if (!srvMissing.exitInfo) await srvMissing.kill();
  }
});

test('POST /api/topics handles broken sessions.json and buffer overflow safely', async () => {
  const ws = makeQaWorkspace();
  fs.mkdirSync(path.join(ws.slidesDir, '.server'), { recursive: true });
  fs.writeFileSync(path.join(ws.slidesDir, '.server', 'sessions.json'), '{broken');
  setControl(ws, 'new-topic.topic', 'tema-broken');
  const srv = spawnQaServer(ws);
  try {
    const { json } = await srv.waitStarted();
    const res = await postJson(json.port, '/api/topics', {});
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).code, 'CREATION_FAILED');
    // after invalid file replaced by valid one, creation works:
    fs.unlinkSync(path.join(ws.slidesDir, '.server', 'sessions.json'));
    const okRes = await postJson(json.port, '/api/topics', {});
    assert.equal(okRes.status, 200);
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
  const wsSpam = makeQaWorkspace();
  setControl(wsSpam, 'new-topic.topic', 'tema-spam');
  setControl(wsSpam, 'new-topic.spam', '1');
  const srvSpam = spawnQaServer(wsSpam);
  try {
    const { json } = await srvSpam.waitStarted();
    const res = await postJson(json.port, '/api/topics', {});
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body).code, 'CREATION_FAILED');
    assert.ok(!res.body.includes('XXXXXXXX'));
  } finally {
    if (!srvSpam.exitInfo) await srvSpam.kill();
  }
  assert.ok(!srvSpam.stdout.includes('XXXXXXXX'));
});

test('new topic creation blocks idle shutdown and is killed on shutdown', async () => {
  const ws = makeQaWorkspace();
  setControl(ws, 'new-topic.topic', 'tema-idle');
  setControl(ws, 'new-topic.delay', '10000');
  const srv = spawnQaServer(ws, {
    env: { SLIDES_IDLE_TIMEOUT_MS: '200', SLIDES_IDLE_CHECK_MS: '20' },
  });
  try {
    const { json } = await srv.waitStarted();
    const port = json.port;
    const pending = postJson(port, '/api/topics', {});
    pending.catch(() => {});
    assert.ok(
      await pollUntil(() => fs.existsSync(path.join(ws.stateDir, 'new-topic.pid')), 2000, 10),
      'fake creation did not start'
    );
    await sleep(350);
    assert.equal(srv.exitInfo, null, 'server shut down while creation active');
    const health = await httpRequest(port, '/health');
    assert.equal(health.status, 200);
    const pid = Number(fs.readFileSync(path.join(ws.stateDir, 'new-topic.pid'), 'utf8').trim());
    srv.child.kill('SIGTERM');
    const exit = await srv.waitExit(4000);
    assert.equal(exit.code, 0);
    assert.ok(
      await pollUntil(() => {
        try { process.kill(pid, 0); return false; } catch { return true; }
      }, 2000, 20),
      'creation child must be killed on shutdown'
    );
  } finally {
    if (!srv.exitInfo) await srv.kill();
  }
});
```

- [ ] **Step 2: Запустить тесты — убедиться, что новые падают**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="POST /api/topics|new topic creation" scripts/server.test.cjs`
Expected: новые 7 тестов FAIL (маршрут `/api/topics` сейчас → 404).

- [ ] **Step 3: Реализовать в `server.cjs`**

1) Константы (рядом с `API_*`): `API_TOPICS_PATH`, `NEW_TOPIC_MAX_TITLE_CHARS`, `DEFAULT_NEW_TOPIC_TIMEOUT_MS`, `NEW_TOPIC_MAX_BUFFER_BYTES`.

2) `normalizeTopicTitle(raw)`: `undefined`/`null` → `{ok:true,title:null}`; не `string` → `{ok:false}`; `const norm = raw.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();` пусто → `{ok:true,title:null}`; `norm.length > NEW_TOPIC_MAX_TITLE_CHARS` → `{ok:false}`; иначе `{ok:true,title:norm}`.

3) `buildNewTopicArgs(title)` — как в Interfaces (без `--session`).

4) `readSessionIdSnapshot(slidesDir)`: `new Set(readBindingsMap(slidesDir).values())`.

5) `findNewTopic(slidesDir, snapshot)`: по `readBindingsMap(slidesDir)` собрать `[topic, sessionId]` с `!snapshot.has(sessionId)` и `VALID_TOPIC.test(topic)`; ровно один → `topic`, иначе `null`.

6) `killChildGroup(child, signal = 'SIGKILL')` по образцу `qa.cjs killGroup` (`process.kill(-child.pid, signal)` → fallback `child.kill(signal)`).

7) `createNewTopic(state, title)`:
   - `const snapshot = readSessionIdSnapshot(state.slidesDir);`
   - `const timeoutMs = parsePositiveNumberEnv('SLIDES_NEW_TOPIC_TIMEOUT_MS', DEFAULT_NEW_TOPIC_TIMEOUT_MS);`
   - `spawn(opencodeBin, buildNewTopicArgs(title), { cwd: projectCwd, env: childEnv, detached: true, stdio: ['ignore','pipe','pipe'] })` (`require('node:child_process')` — импортировать `spawn`/`execFile` из `node:child_process` в `server.cjs`); `opencodeBin = state.opencodeBin || process.env.SLIDES_QA_OPENCODE_BIN || 'opencode'`; `childEnv = { ...process.env }`; `projectCwd = state.projectCwd || path.dirname(path.resolve(state.slidesDir))`.
   - `state.newTopicChild = child`; счётчики bytes stdout/stderr (лимит `NEW_TOPIC_MAX_BUFFER_BYTES`); при превышении → `killChildGroup(child)` → fail `CREATION_FAILED`; `timer = setTimeout(...timeoutMs)` (не unref) → `killChildGroup(child)` → fail `TIMEOUT` (status 504, error «Превышено время ожидания создания темы»).
   - `child.on('error')` → fail `CREATION_FAILED`; `child.on('close', (code) => { если settled — return; если code !== 0 → fail CREATION_FAILED; иначе const topic = findNewTopic(state.slidesDir, snapshot); topic ? ok({ok:true,topic}) : fail CREATION_FAILED; })`.
   - В любом завершении: `clearTimeout(timer); state.newTopicChild = null;`; fail/ok объекты: `{ ok:false, status:502, code:'CREATION_FAILED', error:'Не удалось создать тему' }` / `{ ok:false, status:504, code:'TIMEOUT', error:'Превышено время ожидания создания темы' }`; снять busy в вызывающем `handleApiRequest` (finally), не внутри.
   - stdout/stderr не логировать и не возвращать.

8) `handleApiRequest`: в начале (до `API_STATE_PATH`) обработать `API_TOPICS_PATH.exec(pathname)`:
   - не POST → `405 METHOD_NOT_ALLOWED` с `{ Allow: 'POST' }`; вернуть.
   - `const body = await readPostJson(req, res, state); if (body === null) return;`
   - `const parsed = normalizeTopicTitle(body.title); if (!parsed.ok) { safeLog('new topic rejected'); sendApiError(res, 400, 'BAD_REQUEST', 'Некорректное название темы'); return; }`
   - если `state.newTopicBusy` → `safeLog('new topic rejected code=BUSY'); sendApiError(res, 409, 'BUSY', 'Уже создаётся другая тема — дождитесь завершения'); return;`
   - `state.newTopicBusy = true; safeLog('new topic started'); let result; try { result = await createNewTopic(state, parsed.title); } finally { state.newTopicBusy = false; }`
   - успех → `safeLog('new topic created'); sendJson(res, 200, { ok: true, topic: result.topic });`
   - ошибка → `safeLog(\`new topic failed code=${result.code}\`); sendApiError(res, result.status, result.code, result.error);`
   - (в логах нет названия и сырого вывода CLI).

9) `state` в `main()`: добавить `newTopicBusy: false`, `newTopicChild: null`; в `shutdown()`: если `state.newTopicChild` — `killChildGroup(state.newTopicChild)`; в idle-timer проверке после `state.qa.getRunning()` добавить `if (state.newTopicBusy) return;`.

- [ ] **Step 4: Прогнать тесты**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="POST /api/topics|new topic creation" scripts/server.test.cjs`
Expected: все новые тесты PASS; затем полный `node --test scripts/server.test.cjs` — PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat: add POST /api/topics to start a new Guide topic from home page"
```

---

### Task 3: `manual_docs` — справочник API и how-to кнопки

**Files:**
- Modify: `manual_docs/reference/slides-qa-api.md`
- Modify: `manual_docs/how-to/topic-workspace.md`
- Modify: `manual_docs/how-to/start-new-topic.md`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: контракт API из Task 2 (`POST /api/topics`, коды, `SLIDES_NEW_TOPIC_TIMEOUT_MS`); UI из Task 1 («+ Новая тема», «Создаём тему…», `/d/<topic>#1`).
- Produces: документация, проверяемая статическим тестом.

- [ ] **Step 1: Добавить падающий docs-контракт в `cli.test.cjs`**

```js
test('static: home new-topic docs contract', () => {
  const apiText = fs.readFileSync(path.join(ROOT, 'manual_docs/reference/slides-qa-api.md'), 'utf8');
  for (const token of [
    'POST /api/topics', 'SLIDES_NEW_TOPIC_TIMEOUT_MS', 'CREATION_FAILED', 'TIMEOUT', 'BUSY', '200',
  ]) {
    assert.ok(apiText.includes(token), `slides-qa-api.md should include ${token}`);
  }
  const workspaceText = fs.readFileSync(path.join(ROOT, 'manual_docs/how-to/topic-workspace.md'), 'utf8');
  for (const token of ['+ Новая тема', 'Создаём тему…', 'POST /api/topics', 'Без проекта']) {
    assert.ok(workspaceText.includes(token), `topic-workspace.md should include ${token}`);
  }
  const startText = fs.readFileSync(path.join(ROOT, 'manual_docs/how-to/start-new-topic.md'), 'utf8');
  assert.ok(startText.includes('+ Новая тема'), 'start-new-topic.md should mention the home button');
});
```

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="home new-topic docs" scripts/cli.test.cjs`
Expected: FAIL (токенов в доках нет).

- [ ] **Step 3: Обновить документацию**

1) `manual_docs/reference/slides-qa-api.md`:
   - в таблицу «Маршруты» добавить строку: `| POST /api/topics | Начать новую тему (новая сессия Guide); тело {title?} | 200 {ok, topic} |`
   - добавить раздел `## Новая тема: \`POST /api/topics\``: тело `{ "title"?: string }` (необязательное название; trim/пробелы/управляющие → один пробел; пусто → без названия; не строка или > 200 символов → `400 BAD_REQUEST`), ответ `200 { "ok": true, "topic": "<topic>" }` (`^[A-Za-z0-9_-]+$`), правило «одна создаваемая тема за раз» → `409 BUSY`, сервер запускает `opencode run --agent guide --format json --auto [--title …] «новая тема: <название>»` / «новая тема» в каталоге проекта без `--session` и ищет новую привязку в `sessions.json`; таймаут `SLIDES_NEW_TOPIC_TIMEOUT_MS`; ошибки `502 CREATION_FAILED` / `504 TIMEOUT`; в ответах/логах нет сырого вывода CLI.
   - в таблицу «HTTP-коды ошибок API» добавить строки: `502 CREATION_FAILED` (ошибка запуска/кода CLI, переполнение буфера или новая привязка не найдена) и `504 TIMEOUT` (превышен таймаут создания темы).
   - в таблицу «Переменные окружения» добавить `SLIDES_NEW_TOPIC_TIMEOUT_MS` | `180000` | «Таймаут создания новой темы».
2) `manual_docs/how-to/topic-workspace.md` — в разделе «Главная страница `/`» добавить абзац: в группе текущего проекта внизу есть «+ Новая тема» (в «Без проекта» кнопки нет); по клику — форма с полем «Название темы (необязательно)», кнопки «Создать»/«Отмена»; пока Guide создаёт новую сессию, показывается «Создаём тему…», затем переход на `/d/<topic>#1`; без названия — колода-приглашение «О чём поговорим?»; при ошибке — сообщение на главной; одновременно создаётся одна тема; запрос идёт через `POST /api/topics`; группа текущего проекта видна и без тем.
3) `manual_docs/how-to/start-new-topic.md` — в «Шаг 1: начните новую тему» добавить способ с главной: откройте главную `/` и нажмите «+ Новая тема» в группе проекта (название можно не указывать), дождитесь перехода на новую колоду.

- [ ] **Step 4: Прогнать docs-тесты и commit**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="static" scripts/cli.test.cjs`
Expected: PASS (новый и старые статические контракты).

```bash
git add manual_docs/reference/slides-qa-api.md manual_docs/how-to/topic-workspace.md manual_docs/how-to/start-new-topic.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "docs: document new-topic button on home page and POST /api/topics"
```

---

### Task 4: `.gitignore` — `TODO.md` (отдельный коммит)

**Files:**
- Modify: `.gitignore`
- Test: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: `ROOT`, `gitCheckIgnoreStatus(relPath)` в `cli.test.cjs`.
- Produces: `.gitignore` с записью `/TODO.md`.

- [ ] **Step 1: Добавить падающий тест в `cli.test.cjs`**

```js
test('static: TODO.md is ignored', () => {
  const ignoreText = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.ok(ignoreText.split('\n').map((l) => l.trim()).includes('/TODO.md'));
  assert.equal(gitCheckIgnoreStatus('TODO.md'), 0);
});
```

- [ ] **Step 2: Запустить — убедиться, что падает**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="TODO.md is ignored" scripts/cli.test.cjs`
Expected: FAIL (в `.gitignore` нет `/TODO.md`, `git check-ignore` → 1).

- [ ] **Step 3: Изменить `.gitignore`**

Добавить строку `/TODO.md` (в конец файла).

- [ ] **Step 4: Прогнать тест и commit**

Run: `cd .opencode/skills/slides && node --test --test-name-pattern="TODO.md is ignored" scripts/cli.test.cjs`
Expected: PASS.

```bash
git add .gitignore .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "chore: ignore local TODO.md"
```

---

## Финальная проверка после всех задач (для оркестратора)

- `cd .opencode/skills/slides && node --test` — все тесты зелёные (baseline 80 + новые).
- `LINT_COMMAND` из `docs/project-context.md` — `node --check` для `.cjs` и `bash -n` для скриптов.
- `BUILD_COMMAND` = `none`.
- Шаг 12a: создать `regression/entries/2026-12-20-home-new-topic-button.md`:

```md
# version: 1
- feature: home-new-topic-button
- added: 2026-12-20
- status: active
- last_full_pass:
- released:
- risk:
  - slides-server: MEDIUM
  - slides-home-ui: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — кнопка «+ Новая тема» на главной и POST /api/topics (создание, валидация, busy, ошибки, таймаут, shutdown)
    run: cd .opencode/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты документации новой темы и .gitignore TODO.md
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] Кнопка «+ Новая тема» на реальной главной (порт 4517): создание с названием и без, переход /d/<topic>#1, сообщение при недоступном CLI
```

- Шаг 13f: cross-entry reconciliation по 3 выбранным entries (existence `server.test.cjs`, `qa.test.cjs`, `cli.test.cjs`; дрейф `path:1`/чисел нет) — мутаций не требуется.
- Шаг 16: финальное ревью ветки; шаг 17: HITL merge-gate; шаг 18: merge + уборка worktree.
