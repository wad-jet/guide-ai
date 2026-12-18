# slides-qa Chat UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Упростить панель slides-qa до единого чата с агентом: показывать статусы и отмену прямо в ленте сообщений и блокировать ввод, когда привязанная OpenCode-сессия занята.

**Architecture:** `QaService.getStateForUi(topic)` синхронно добавляет `session.busy` из фонового кэша active-map (single-flight, TTL, короткий timeout, без блокировки ответа). `GET /api/decks/<topic>/state` использует этот метод. `template.html` теряет вкладки/список задач и рисует статусы сообщений в чате; composer блокируется при `running`/`stopping`/`session.busy`.

**Tech Stack:** Node.js >=18 (`node:test`, `node:child_process`), inline HTML/CSS/JS, zero npm deps, Bash 3.2 unaffected.

**Spec:** `docs/superpowers/specs/2026-12-19-slides-qa-chat-design.md`

## Global Constraints

- Node.js >= 18, никаких npm-зависимостей; сервер только `127.0.0.1`; существующие API-маршруты/коды ошибок/SSE/idle/undo не ломаются.
- В `GET state` добавляется только `session.busy: boolean`; внутренний `tasks` остаётся для статусов/отмены.
- Busy-проверка: одна фоновая проверка active-map на процесс (single-flight), TTL `SLIDES_QA_BUSY_TTL_MS` default 1000, timeout `SLIDES_QA_BUSY_TIMEOUT_MS` default 2000; при `running` любой колоды CLI-проверка не запускается; ошибка сохраняет последнее значение (или `false` без кэша); сырой stdout/stderr не логируется.
- `getStateForUi` не ждёт CLI; preflight `ask()` и hold-polling по-прежнему используют свежий `getActiveMap()` без TTL.
- UI: единый чат «Чат с агентом»; нет вкладки «Задачи», `#qaTasks`, `#qaCancel`, `activeTab`, `slidesQaTab`; статусы `выполняется…/останавливается…/готово/ошибка/отменено` в строке у сообщения пользователя; кнопка «Отменить» в строке статуса; `session.busy` и `running` блокируют textarea/select/send; `fetchState` с in-flight guard; `renderKey` включает `messages/tasks/running/session/stale`.
- Без внешних ресурсов; текст только через `textContent`/DOM; SSE остаётся только `reload`.
- Не трогать `.opencode/opencode.json` и `.opencode/opencode.free.json`.

## Review Focus

- **Busy cache race:** холодный `GET state` не должен ждать CLI и зависать; параллельные poll'ы не должны плодить процессы; ошибка/таймаут не должны осциллировать `busy`.
- **Skip while running:** при активном `running` (в т.ч. другой колоды) новая CLI-проверка не запускается, но UI всё равно заблокирован.
- **Busy в renderKey:** смена `session.busy` обязана перерисовать composer; иначе кнопка останется активной/заблокированной неверно.
- **Инлайн-статусы:** каждый `task_id` из сообщения пользователя сопоставляется с задачей; при `running` показывается отмена; при остановке — неактивная кнопка; ошибки остаются системными сообщениями.
- **Старые ключи/вкладки:** в шаблоне не остаётся `Задачи`, `qaTasks`, `qaCancel`, `slidesQaTab`, `activeTab`, `renderTasks`.

---

### Task 1: Busy cache + `getStateForUi` in `qa.cjs`

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs`
- Modify: `.opencode/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- `createQaService(options)` accepts optional `busyTtlMs`, `busyTimeoutMs`; reads env `SLIDES_QA_BUSY_TTL_MS` (default 1000) and `SLIDES_QA_BUSY_TIMEOUT_MS` (default 2000).
- New exported method `qa.getStateForUi(topic)` — synchronous: returns `{...getState(topic), session: {bound, suffix, busy}}`; starts background refresh when bound, no `running`, cache empty/stale; never awaits CLI.
- `getActiveMap(timeoutMs?)` uses provided timeout (default preflight 15000); preflight/hold call with default unchanged.
- Background cache is global to the service (one active-map per process), single-flight, keeps previous map on failure and updates `at` to throttle retries.

- [ ] **Step 1: Write failing tests in `qa.test.cjs`**

Extend `makeQa` options to forward `busyTtlMs`/`busyTimeoutMs`. Add fake `active.log` append for each `/api/session/active` call (in `FAKE_OPENCODE`). Tests:
```js
test('getStateForUi returns cached busy without awaiting CLI', async (t) => {
  const ws = makeWorkspace();
  writeBinding(ws, 'a', 'ses_ui_busy_1');
  writeActive(ws, { ses_ui_busy_1: { type: 'running' } });
  fs.writeFileSync(path.join(ws.stateDir, 'active.delay'), '300');
  const { qa } = makeQa(ws, { busyTtlMs: 60000, busyTimeoutMs: 500 });
  t.after(() => qa.shutdown());
  const started = Date.now();
  const first = qa.getStateForUi('a'); // cached false initially, refresh in background
  assert.ok(Date.now() - started < 100, 'getStateForUi must not await CLI');
  assert.equal(first.session.busy, false);
  await waitFor(() => qa.getStateForUi('a').session.busy === true, 'busy updates after background probe');
  assert.equal(fakeLog(path.join(ws.stateDir, 'active.log')).trim().split('\n').length, 1);
});

test('getStateForUi single-flight deduplicates parallel refreshes', async (t) => {
  // active.delay=150; call qa.getStateForUi('a') 3 times synchronously;
  // wait for busy true; active.log must have exactly 1 call.
});

test('busy probe failure keeps last value and skip-if-running avoids CLI', async (t) => {
  // set active.delay slow; assert getStateForUi returns immediately;
  // unbound session busy false; own active question returns busy true without active.log growth;
  // failure path (FAKE_ACTIVE_ERROR=1) keeps previous busy value / false when cache empty.
});
```

- [ ] **Step 2: Run failing tests**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: FAIL — `getStateForUi` missing / options ignored.

- [ ] **Step 3: Implement**

Add constants/defaults:
```js
const DEFAULT_QA_BUSY_TTL_MS = 1000;
const DEFAULT_QA_BUSY_TIMEOUT_MS = 2000;
```
In `createQaService`: resolve `busyTtlMs`/`busyTimeoutMs`; add `activeCache = { map: null, at: 0, inFlight: null }`. Change `getActiveMap(timeoutMs = QA_PREFLIGHT_TIMEOUT_MS)` to use passed timeout. Implement `refreshActiveCacheIfStale()`:
- return if `running` or `activeCache.inFlight`;
- return if `activeCache.map` fresh (`Date.now() - at < busyTtlMs`);
- set `activeCache.inFlight = getActiveMap(busyTimeoutMs).then(res => { if (res.ok) { map=res.map; at=Date.now(); } else { at=Date.now(); } }).then(cleanup, cleanup)`;
- never log output.

Implement `getStateForUi(topic)` sync:
- `state = getState(topic)`; if not bound → `busy:false`;
- if `running && running.deck === topic` → `busy:true`;
- else if `!running` call `refreshActiveCacheIfStale()`;
- lookup bound id via `readBinding` and `hasOwnProperty(activeCache.map, session_id)` → `busy` boolean;
- return new state with `session` copy + `busy`.
- expose `getStateForUi` in returned object; shutdown clears `activeCache`.

- [ ] **Step 4: Run tests**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs
git commit -m "feat(slides): expose cached busy state for QA UI"
```

---

### Task 2: Server `GET state` uses `getStateForUi` + HTTP tests

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes `state.qa.getStateForUi(topic)` from Task 1.
- `GET /api/decks/<topic>/state` returns state with `session.busy` (no waiting on CLI).

- [ ] **Step 1: Write failing tests in `server.test.cjs`**

Update existing deepEqual state expectation to include `busy:false`. Add HTTP test:
```js
test('state returns cached session.busy and does not wait for slow active probe', async () => {
  // spawn server with fake, binding a -> ses_busy_http_1, active.delay=500
  // first GET state returns quickly (<300ms) with session.busy false;
  // poll GET state until session.busy true (after background probe);
  // while question running on a, state.session.busy true and active.log does not grow for a second poll
  // clear active.json, poll until busy false.
});
```
Also assert existing question test `stateA.session.busy === true` while question is running.

- [ ] **Step 2: Run failing tests**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: FAIL — `session.busy` missing.

- [ ] **Step 3: Implement**

Change `GET /api/decks/<topic>/state` route to `sendJson(res, 200, state.qa.getStateForUi(topic))`. Keep `GET state` excluded from `touchActivity`; no other server route changes.

- [ ] **Step 4: Run tests**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): add session busy flag to state API"
```

---

### Task 3: Unified chat panel in `template.html`

**Files:**
- Modify: `.opencode/skills/slides/scripts/template.html`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs` (template static contract)

**Interfaces:**
- Consumes `GET state` with `session.busy`, `running`, `messages`, `tasks`.
- UI details from spec §3.2/§3.3.

- [ ] **Step 1: Write failing static contract updates in `server.test.cjs`**

Replace old tab/task/cancel tokens with:
```js
// required:
'Чат', 'Чат с агентом', 'Сообщение агенту…', 'Сообщений пока нет',
'Контекст сообщения', 'id="qaChat"', 'qa-msg-status', 'qa-msg-status-label',
'session.busy', 'Сессия занята другим запросом — ввод заблокирован',
'state.session.busy', "if (state.session && state.session.busy) return;",
'sendBtn.disabled = blocked || !bound;',
'input.disabled = blocked;',
'statusKey === \'running\'', 'cancelTask(task.id)', 'выполняется…',
'Запрос выполняется в колоде ', 'Запрос останавливается…',
'fetchStateInFlight', 'renderKey', 'session: state.session || null',
// absent:
'Задачи', 'id="qaTasks"', 'id="qaCancel"', 'slidesQaTab', 'activeTab',
'renderTasks', 'qa-tab', 'qa-task-status'
```
Keep existing safety/ES/sessionStorage/polling/SSE/no-external-resource assertions.

- [ ] **Step 2: Run failing tests**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: FAIL — old tokens or new tokens mismatch.

- [ ] **Step 3: Implement template**

- HTML: button «Чат»; panel title/aria «Чат с агентом»; remove tabs/badge/tasks section/composer cancel; textarea placeholder «Сообщение агенту…»; select aria «Контекст сообщения».
- CSS: remove `.qa-tabs/.qa-tab/.qa-badge/.qa-tasks/.qa-task*`; add `.qa-title`, `.qa-msg-status*`; `.qa-chat` single scroll area.
- JS remove tab/task/renderTasks/activeTab/savedChatScroll/cancelBtn logic and `slidesQaTab`; update `TASK_STATUS_TEXT`, `ERROR_TEXT` labels per spec §3.3.
- `fetchState` adds `stateFetchInFlight` guard: skip while pending, reset in both success/failure.
- `renderMessages(messages, tasks, running)`:
  - map `tasks` by id; draw status row under each `role:'user'` message with `task_id`;
  - status labels: running → `выполняется…` (if stopping → `останавливается…`), done → `готово`, error → `ошибка`, cancelled → `отменено`;
  - if running task is current deck and active, render cancel button (`Отменить` / `Останавливается…`), call `cancelTask(task.id)`;
  - preserve undo buttons/`deriveCurrentUndoId`/`STALE_UNDO`.
- `renderComposer`: `sessionBusy` + `running` block textarea/select/send; status texts: running stopping/other-deck/own; else `session.busy` → `Сессия занята другим запросом — ввод заблокирован`; keep bind hint.
- `renderKey` includes `messages`, `tasks`, `running`, `session`, `stale`; no badge/tasks tab.
- Remove `applyTab/setActiveTab`; keep panel open/closed `slidesQaPanel`; polling only while open; `Enter`/`Shift+Enter` remains; keyboard nav guards remain.
- `sendQuestion` checks `state.running` and `state.session.busy`; errors say message, not question.

- [ ] **Step 4: Run tests**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): replace QA tabs with unified chat and busy lock"
```

---

### Task 4: Docs and final verification

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs` (user-facing message/request wording per spec §3.3)
- Modify: `manual_docs/how-to/use-slides-qa.md`
- Modify: `manual_docs/reference/slides-qa-api.md`
- Modify: `.opencode/skills/slides/SKILL.md`
- Modify: `.opencode/agents/guide.md`
- Verify: all tests

**Interfaces:**
- Docs must match UI: single chat, inline status/cancel, session busy lock, `session.busy`, env vars.
- Preserve existing static contract words (`вопрос`, `останов`, `stopping`, `bind.sh`, `"$OPENCODE_SESSION_ID"`).

- [ ] **Step 1: Update docs and server wording**

In `.opencode/skills/slides/scripts/qa.cjs`, replace user-facing «Вопрос…» texts with «Сообщение…» / «Запрос…» per spec §3.3: `SAFE_ERROR_TEXT.CANCELLED` → «Запрос отменён»; `BAD_REQUEST` text → «Некорректный текст сообщения»; context → «Некорректный контекст сообщения»; BUSY own → «Сообщение уже выполняется»; other deck → «Запрос выполняется в колоде <deck>»; undo BUSY → «Запрос выполняется — отмена правки недоступна». Keep error codes and API routes unchanged.

Edit `manual_docs/how-to/use-slides-qa.md`: button «Чат», header «Чат с агентом», no tabs/tasks; status/progress and «Отменить» in chat; description that input is blocked while request runs or bound session is busy; history text.
Edit `manual_docs/reference/slides-qa-api.md`: add `session.busy` to state example/explanation; add `SLIDES_QA_BUSY_TTL_MS` (1000) and `SLIDES_QA_BUSY_TIMEOUT_MS` (2000); keep HTTP/task code tables.
Edit `SKILL.md` and `guide.md`: name panel «Чат»/«Чат с агентом» while keeping the word «вопрос» in explanatory/API sentences so existing CLI static contract passes.

- [ ] **Step 2: Run full suite**

Run: `cd .opencode/skills/slides && node --test`  
Expected: all existing + new tests pass (>= 64).

- [ ] **Step 3: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs manual_docs/how-to/use-slides-qa.md manual_docs/reference/slides-qa-api.md .opencode/skills/slides/SKILL.md .opencode/agents/guide.md docs/superpowers/plans/2026-12-19-slides-qa-chat-plan.md
git commit -m "docs: update slides-qa docs for chat panel and busy lock"
```

---

## Spec Coverage Matrix

| Requirement | Task |
|---|---|
| §2.1 / §3.1 block input when session busy via `session.busy` cache | Task 1 (service/cache), Task 2 (HTTP), Task 3 (composer) |
| §3.1 background single-flight/TTL/short timeout/skip-if-running, no CLI wait | Task 1, Task 2 (HTTP latency test) |
| §2.2 / §3.2 remove tasks tab, unified chat, inline status + inline cancel, no `#qaTasks/#qaCancel` | Task 3 |
| §2.3 / §3.3 rename Questions to Chat/agent copy, no `slidesQaTab/activeTab` | Task 3, Task 4 (docs) |
| §3.2 fetchState in-flight guard, renderKey includes session/busy, scroll/reload intact | Task 3 |
| §4 qa/server/template tests + 64-test regression | Tasks 1–4 |
| §5 no API change except `session.busy`; no deps/SSE/resources; config untouched | Global constraints + Tasks 1–4 |

## Spec Follow-ups (не блокируют Approve)

- Явно зафиксировать глобальность кэша active-map и single-flight на процесс — Task 1 (реализация уже одна на сервис).
- TTL по умолчанию 1000 мс и отдельный `SLIDES_QA_BUSY_TIMEOUT_MS` 2000 мс — Task 1, env vars описаны в Task 4.
- Явный тест skip-if-running для чужой колоды — Task 1 (через `active.log`).
- `busy` в `renderKey` — Task 3.
- Политика устаревшего `busy` при постоянной ошибке: сохранять последнее значение, повтор через TTL; риск принят, тест failure-path в Task 1.

## Regression Risk & Scenarios

- **Risk:** `slides-server` — MEDIUM (публичный локальный API `GET state` + cross-layer UI/сервер).
- **Scenarios:**
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — `run: cd .opencode/skills/slides && node --test scripts/server.test.cjs`, `workdir: .`
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — `run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs`, `workdir: .`
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — `run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs`, `workdir: .`
  - [Manual] открыть `/d/simple-case`, проверить единый чат, статусы и блокировку при занятой сессии.

## Cross-Entry Reconciliation

Существующий entry `regression/entries/2026-12-18-slides-qa.md` пересекается по файлам `qa.cjs/server.cjs/template.html/tests`; новый entry `2026-12-19-slides-qa-chat.md` добавляет сценарии этого изменения; ручная сверка локаций выполняется на шаге 13f/16.

## Plan Self-Review

- Coverage: все требования спеки отражены в матрице; документы и тесты включены.
- Follow-ups из gate 10 перенесены в Task 1/3/4.
- File targets: Modify paths существуют; новых файлов кода нет.
- Public seams: `getStateForUi` тестируется через production `createQaService`, HTTP через серверный child, шаблон через статический контракт.
- Тесты соответствуют спеке: busy-кэш не блокирует state, single-flight, skip-if-running, in-flight guard, renderKey с session.
