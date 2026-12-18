# slides-qa Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить второй локальный браузерный интерфейс к активной OpenCode-сессии: один вопрос за раз, финальный ответ, прямые правки колоды с проверкой HTML и отменой последней правки.

**Architecture:** Node-сервер слайдов получает in-memory QA-сервис (`qa.cjs`), который делает read-only preflight через `opencode api get`, запускает `opencode run --session <id> --format json --auto <prompt>`, парсит только финальный текст и хранит снимок/undo. Браузер опрашивает `GET /api/decks/<topic>/state`; существующий SSE остаётся только для `reload` слайда. Новых npm-зависимостей нет.

**Tech Stack:** Node.js ≥18 (`node:test`, `node:http`, `node:child_process`), Bash 3.2, инлайн HTML/CSS/JS в `template.html`, без сторонних библиотек.

**Spec:** `docs/superpowers/specs/2026-12-18-slides-qa-design.md`

## Global Constraints

- Node.js ≥ 18; никаких npm-зависимостей.
- Сервер слушает только `127.0.0.1`; внешняя сеть не требуется.
- Bash-скрипты совместимы с Bash 3.2 (macOS).
- Колоды: `.slides/<topic>.html`, имена `^[A-Za-z0-9_-]+$`; только `<section>…</section>`.
- Существующие 23 теста `cd .opencode/skills/slides && node --test` должны оставаться зелёными (допустимо обновить ожидание `/health`, добавив `qa: true`).
- Наружу только финальный ответ и системные уведомления; reasoning/tool/сырой stdout/stderr/промпты не показывать и не логировать; полный `session_id` не отдавать (только суффикс).
- Preflight `opencode api get`: `/api/session/{id}` (404 → `SESSION_NOT_FOUND`), `/api/session/active` (map `{"ses_*":{"type":"running"}}`; наличие id → `SESSION_BUSY`).
- CLI: `opencode run --session <id> --format json --auto <prompt>`; `cwd = path.dirname(path.resolve(slidesDir))`.
- Фикстуры smoke-check: `type:"text"`, `part.messageID`, `part.text`; параллельный `run` не даёт маркера занятости; несуществующий ID молча создаёт сессию — полагаться на CLI-ошибки нельзя.
- Отмена/таймаут: `interrupt` + SIGTERM→2 с→SIGKILL группы, `stopping: true`, холд до ухода из `active` с лимитом `SLIDES_QA_HOLD_TIMEOUT_MS` (default 30000; polling `SLIDES_QA_POLL_INTERVAL_MS` default 250; 3 подряд ошибки polling → fallback).
- Новый вопрос во время `running`/`stopping` → `409 BUSY`; `undo-slide` по колоде с активным/останавливающимся вопросом → `409 BUSY`; `undo-slide` на другой колоде разрешён.
- HTML whitelist — из reference `SKILL.md`: теги `section,h1,h2,h4,p,ul,ol,li,strong,em,code,div`; классы `lead,note,stats,stat,stat-num,stat-label,bars,bar-row,bar-label,bar-track,bar-fill,bar-value,pros-cons,pros,cons,steps,step,step-num,step-text`; `style` только `width: N%` (0–100) на `.bar-fill`; размер ≤ 256 КБ.
- `POST` требует `Content-Type: application/json`, тело ≤ 64 КБ, `Origin` строго `http://127.0.0.1:<port>` или `http://localhost:<port>` (отсутствие → 403).
- Тестовый seam: `SLIDES_QA_OPENCODE_BIN` (default `opencode`) — путь к фейковому/реальному исполняемому `opencode` в тестах.

## Review Focus

- **Fake CLI vs real contract:** фейковый процесс должен отвечать на `api get`/`api post`/`run`, а парсер — на fixture реального JSON-потока; иначе тесты зелёные при сломанном контракте.
- **Watcher/reload:** во время вопроса и остановки не должно быть `reload` до проверки/после отката; принятая правка или undo дают ровно один `reload`.
- **Late writes after cancel/timeout:** после убийства CLI агент может продолжить работу; без `interrupt` + удержания гарда поздняя запись уйдёт в браузер без whitelist.
- **Task scoping/cancel→re-ask:** новый вопрос B после отмены A не должен стартовать до конца остановки A и не должен получить отложенный откат A поверх своей правки.
- **State/UI при другой колоде:** `running` глобальный; composer во всех колодах заблокирован, пока вопрос выполняется/останавливается.

---

### Task 1: Pure QA helpers (`qa.cjs`) — validation, parser, prompt, binding

**Files:**
- Create: `.opencode/skills/slides/scripts/qa.cjs`
- Create: `.opencode/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- Produces:
  - `validateDeckHtml(html: string): {ok:true} | {ok:false, reason:string}`
  - `parseAssistantEvents(stdout: string): {ok:true, text:string} | {ok:false, code:'PARSE_ERROR'|'EMPTY_RESPONSE'}`
  - `buildPrompt({topic:string, deckRelPath:string, scope:'slide'|'deck'|'general', slide:number|null, text:string}): string`
  - `readBinding(slidesDir:string, topic:string): {session_id:string} | null`
  - `compactTitle(text:string): string` (первые 80 символов, переносы → пробел, trim)

- [ ] **Step 1: Write failing tests in `qa.test.cjs`**

Use `node:test`/`node:assert/strict`; add these cases (can be separate `test(...)` blocks):

```js
const { validateDeckHtml, parseAssistantEvents, buildPrompt, readBinding, compactTitle } = require('./qa.cjs');

test('validateDeckHtml accepts canonical SKILL.md blocks including bar-fill width', () => {
  const html = `<section><h2>Цифры</h2><div class="stats"><div class="stat"><div class="stat-num">3</div><div class="stat-label">файла</div></div></div></section>
<section><h2>Сравнение</h2><div class="bars"><div class="bar-row"><div class="bar-label">A</div><div class="bar-track"><div class="bar-fill" style="width: 18%"></div></div><div class="bar-value">18%</div></div></div></section>`;
  assert.deepEqual(validateDeckHtml(html), { ok: true });
});

test('validateDeckHtml rejects unsafe or oversized content', () => {
  for (const html of [
    '<section><script>alert(1)</script></section>',
    '<section><div onclick="x()">x</div></section>',
    '<section><img src="https://evil.test/x.png"></section>',
    '<section><div class="unknown">x</div></section>',
    '<section><div class="bar-fill" style="width:100%;color:red"></div></section>',
    '<section><div class="bar-fill" style="width: 101%"></div></section>',
    '<section><p>unbalanced</section>',
    'plain text',
  ]) assert.equal(validateDeckHtml(html).ok, false, html);
  assert.equal(validateDeckHtml('<section><p>' + 'x'.repeat(257 * 1024) + '</p></section>').ok, false);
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

test('buildPrompt includes scope/path/text and never injects HTML', () => {
  const p = buildPrompt({ topic: 'segments', deckRelPath: '.slides/segments.html', scope: 'slide', slide: 3, text: 'Почему так?' });
  for (const token of ['segments', '.slides/segments.html', 'слайд 3', 'Почему так?', 'только итоговый ответ']) assert.ok(p.includes(token), token);
  assert.ok(!p.includes('<section>'));
  const general = buildPrompt({ topic: 'segments', deckRelPath: '.slides/segments.html', scope: 'general', slide: null, text: 'Привет' });
  assert.ok(general.includes('общий запрос'));
  assert.ok(general.includes('.slides/segments.html'));
});

test('readBinding rereads sessions.json and validates topic/file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-binding-'));
  fs.mkdirSync(path.join(dir, '.server'), { recursive: true });
  const file = path.join(dir, '.server', 'sessions.json');
  fs.writeFileSync(file, JSON.stringify({ a: { session_id: 'ses_a' } }));
  assert.deepEqual(readBinding(dir, 'a'), { session_id: 'ses_a' });
  fs.writeFileSync(file, JSON.stringify({ a: { session_id: 'ses_new' } }));
  assert.deepEqual(readBinding(dir, 'a'), { session_id: 'ses_new' });
  assert.equal(readBinding(dir, 'Bad.Name'), null);
  assert.equal(readBinding(dir, 'missing'), null);
  assert.equal(compactTitle('  a\n\nb  '), 'a b');
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: FAIL — `qa.cjs` / functions missing.

- [ ] **Step 3: Implement helpers in `qa.cjs`**

Implement deterministic whitelist validator (tag stack; reject comments/doctype/`<`-constructs, unknown tags/attrs/classes, invalid `style`, unbalanced tags, >256 КБ), JSONL parser grouped by `part.messageID`, prompt builder (Russian role/rules; no HTML), binding reader (fresh read, invalid JSON → null), `compactTitle`. No dependencies, no logging of content.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs
git commit -m "feat(slides): add QA validation, parser and prompt helpers"
```

---

### Task 2: Active-question service (`QaService`) — preflight, run, stop/hold/fallback, snapshot/undo

**Files:**
- Modify: `.opencode/skills/slides/scripts/qa.cjs`
- Modify: `.opencode/skills/slides/scripts/qa.test.cjs`

**Interfaces:**
- Produces `createQaService(options)` where `options = {slidesDir, opencodeBin, onReload, timeoutMs?, holdTimeoutMs?, pollIntervalMs?, env?, spawn?, execFile?}`; methods:
  - `getState(topic): {deck, session:{bound,suffix}, running:{task_id,deck,stopping}|null, messages, tasks}`
  - `ask(topic, {text,scope,slide}): {ok:true,status:202,task_id} | {ok:false,status,code,error}`
  - `cancel(topic, taskId): {ok:true,status:200} | {ok:false,status,code,error}`
  - `undo(topic, undoId): {ok:true,status:200} | {ok:false,status,code,error}`
  - `isGuardActive(topic): boolean`
  - `shutdown(): void`
- Consumes Task 1 helpers.

**Behaviour pinned here:** one active question globally; `state.running` includes `stopping`; per-deck snapshot; accepted edit sets one-level undo; cancel/timeout interrupt + SIGTERM→2s→SIGKILL + hold until `/api/session/active` excludes id (250 ms poll, 3 consecutive errors or hold timeout → fallback without rollback, one reload, warning + undo snapshot); poll interval/limits env-configurable; undo checks active deck BUSY, `undo_id`, fingerprint; `getState` returns only suffix of session id.

- [ ] **Step 1: Write failing `QaService` tests with a fake executable**

Create a fake `opencode` JS executable in a temp dir (env vars point it at a state dir). It must support:
- `api get /api/session/<id>` → `{"data":{"id":"<id>"}}` or exit 1 + `{"_tag":"SessionNotFoundError",...}`;
- `api get /api/session/active` → `{"data":{...}}` from state file (map);
- `api post /api/session/<id>/interrupt` → remove id from active file, touch `interrupt.log`, output `{"interrupted":true}`;
- `run --session <id> --format json --auto <prompt>` → write active id; emit `step_start` + `text` JSON lines; optionally write deck file (`FAKE_DECK_FILE`, `FAKE_EDIT` modes valid/invalid/unchanged) and/or sleep (`FAKE_DELAY_MS`); remove active id at exit.

Write tests (separate `test(...)` blocks):

```js
test('ask rejects no binding and busy; success returns 202 and one final answer', async () => {
  // state: no binding -> 409 NO_SESSION; write sessions.json; fake run answers "ok"
  // ask -> {ok:true,status:202}; getState has running {stopping:false}, task running;
  // poll until task done; assistant/system message final "ok"; running null
});

test('preflight maps missing session and active session without spawning run', async () => {
  // missing id -> task error SESSION_NOT_FOUND, fake run never called
  // active map contains id -> task error SESSION_BUSY, fake run never called
});

test('accepted edit keeps file, sets undo_id, and undo restores; stale undo -> 409', async () => {
  // fake run writes valid deck; after done file changed, system message has undo_id;
  // undo restores original and calls onReload once; second undo -> STALE_UNDO
});

test('unsafe edit is rolled back; error/cancel/timeout restore snapshot and never reload', async () => {
  // invalid edit -> original content restored, message "Правка отклонена проверкой разметки";
  // cancel/timeout -> fake interrupt called, active cleared, status cancelled/error TIMEOUT,
  // snapshot restored, no onReload
});

test('cancel is idempotent while stopping and holds new questions until idle', async () => {
  // fake run with FAKE_DELAY_MS; ask -> cancel -> state.running.stopping true;
  // second cancel -> 200; second ask -> 409 BUSY; after interrupt/active clear -> status cancelled
});

test('hold timeout fallback does not rollback, reloads, and exposes snapshot undo', async () => {
  // interrupt disabled/fails + active stays; holdTimeoutMs short -> fallback message,
  // one onReload, undo_id restores snapshot; running null; task cancelled
});

test('undo on another deck is allowed while question runs; same deck is BUSY', async () => {
  const qa = makeQa({ slidesDir });
  const undoA = await setupUndo(qa, 'a');
  const undoB = await setupUndo(qa, 'b');
  await startDelayedQuestion(qa, 'a');
  assert.equal(qa.undo('a', undoA.undo_id).code, 'BUSY');
  assert.deepEqual(qa.undo('b', undoB.undo_id), { ok: true, status: 200 });
});

test('shutdown kills/interrupts active question and never exposes raw stdout/stderr', async () => {
  const qa = makeQa({ slidesDir });
  await startDelayedQuestion(qa, 'a');
  qa.shutdown();
  assert.equal(qa.getState('a').running, null);
  assert.ok(fakeLog(`${stateDir}/interrupt.log`));
  assert.ok(!JSON.stringify(qa.getState('a')).includes('FAKE_RAW_STDERR'));
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: FAIL — `createQaService` missing.

- [ ] **Step 3: Implement `createQaService` in `qa.cjs`**

Pin exact behaviours:
- `ask` validates topic/deck file/binding, creates `q_<uuid>` task with compact title, user message, snapshot `{before, fingerprint}`, `guards.add(topic)`; returns 202 and runs async.
- Preflight uses `opencode api get`; `404`/`SessionNotFoundError` → `SESSION_NOT_FOUND`; active map containing id → `SESSION_BUSY`; other errors → `CLI_ERROR`; never spawn `run` if preflight fails.
- `run` spawn `opencode run --session id --format json --auto prompt` (detached, stdio pipes, 2 MB buffer limit); timeout via `SLIDES_QA_TIMEOUT_MS`.
- On successful text: if deck changed, validate; valid → keep, create undo entry `{undo_id, before, after_fingerprint}`, system message by scope, one `onReload`; invalid → restore only if current fingerprint still matches after-task content, otherwise leave and warn; no reload. On error/parse/empty → restore snapshot if safe, no reload.
- On cancel/timeout: interrupt immediately, SIGTERM group/2s/SIGKILL, set `stopping:true`; poll active every `pollIntervalMs`; 3 consecutive errors or `holdTimeoutMs` → fallback; after idle → restore snapshot if safe, task terminal, clear running; fallback → no rollback, one reload, system message with undo_id (snapshot) if changed; never expose raw output; log only safe codes.
- `undo` rejects `409 BUSY` when `running && running.deck === topic`; validates undo id/fingerprint; writes before; clears undo; one `onReload`; system message.
- `shutdown` kills group and best-effort `interrupt`, clears timers.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd .opencode/skills/slides && node --test scripts/qa.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/qa.cjs .opencode/skills/slides/scripts/qa.test.cjs
git commit -m "feat(slides): add active question service with preflight and safe edits"
```

---

### Task 3: Server API, watcher guard, idle/shutdown integration

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.cjs`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes `createQaService` from Task 2.
- Adds `GET /api/decks/<topic>/state`, `POST /api/decks/<topic>/questions`, `POST /api/decks/<topic>/tasks/<id>/cancel`, `POST /api/decks/<topic>/undo-slide`; `GET /health` gains `qa: true`.
- Watcher returned object gains `syncTopic(topic)`; watcher `onReload` suppresses topics with `state.qa.isGuardActive(topic)`; QA `onReload` calls `watcher.syncTopic(topic)` then `broadcastReload(state, topic)`.
- `state.qa = createQaService({slidesDir, opencodeBin: process.env.SLIDES_QA_OPENCODE_BIN || 'opencode', onReload, timeoutMs, holdTimeoutMs, pollIntervalMs})`.

- [ ] **Step 1: Write failing server tests in `server.test.cjs`**

Add a fake `opencode` executable (reuse pattern from Task 2) and tests:
- Update existing `/health` deepEqual to include `qa: true`.
- `GET state` without binding returns `session.bound=false`, empty arrays, `running:null`; missing deck → 404 JSON.
- POST questions: missing Origin → 403; wrong Content-Type → 400; >64KB → 413; without binding → 409 `NO_SESSION`; fake run valid flow → 202, polling state eventually `done` + final assistant message; while running second POST → 409 `BUSY`; state on another deck shows global `running: {task_id, deck, stopping:false}`.
- cancel: active cancel returns 200; state shows `stopping: true` until interrupt clears active; new question during stopping → 409 `BUSY`; finished cancel → 409 `NOT_RUNNING`.
- undo: accepted edit with `undo_id`; undo returns 200 and restores; stale/other deck → 409/404.
- watcher/reload integration: open SSE for deck; fake valid edit → no reload before completion, exactly one reload after; invalid edit → no reload and file restored; undo → exactly one reload.
- idle: with tiny idle timeout, polling `GET state` does not keep server alive; active question prevents idle shutdown; shutdown kills/interrupts fake active run.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: FAIL — routes/qa field missing.

- [ ] **Step 3: Implement in `server.cjs`**

Add `syncTopic` to `createDeckWatcher`; add JSON body reader (≤64KB), Origin check, API route dispatch before non-GET 405; map QA results to JSON responses (`202 {task_id}`, `200`, errors `{error, code}`); keep existing routes/text 405 behavior for non-API paths; `GET /api/decks/<topic>/state` не считается activity (`touchActivity` не вызывается); idle timer skips shutdown while `state.qa.getRunning()`; shutdown calls `state.qa.shutdown()`; log only lifecycle/safe codes (no prompts/answers/stdout/stderr/full session id).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): expose QA state API and guard reload while editing"
```

---

### Task 4: `bind.sh`, docs (`SKILL.md`, `guide.md`), CLI tests

**Files:**
- Create: `.opencode/skills/slides/scripts/bind.sh`
- Modify: `.opencode/skills/slides/SKILL.md`
- Modify: `.opencode/agents/guide.md`
- Modify: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- `bash .opencode/skills/slides/scripts/bind.sh [--dir <slidesDir>] <topic> [session_id]`
- Writes `{"<topic>":{"session_id":"<id>","updated_at":"<ISO>"}}` atomically to `<slidesDir>/.server/sessions.json`, mode 600; `mkdir -p`; preserves other topics; output one JSON line; exits non-zero with safe usage on missing/invalid args.

- [ ] **Step 1: Write failing CLI tests in `cli.test.cjs`**

Add tests:
- `bind.sh` explicit id writes sessions.json with mode 600, creates missing `.server`, preserves existing `b` entry, stdout is one JSON line; second call updates `updated_at` and is otherwise idempotent.
- env fallback `OPENCODE_SESSION_ID=ses_env` with one arg; missing both args → non-zero + usage; invalid topic `Bad.Name` and empty session → non-zero; `--dir <dir>` works; concurrent/unrelated topic preserved; output contains no full session id? (binding file contains it; stdout may include topic/id? spec says one JSON line; keep safe—return topic/updated_at only, not full id; test asserts stdout does not include `session_id` value).
- static contract: `SKILL.md` includes `bind.sh` step + rule not to edit deck manually during question/hold; `guide.md` includes `bind.sh` step; scripts have no Bash 4-only syntax.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`  
Expected: FAIL — `bind.sh` missing / docs tokens missing.

- [ ] **Step 3: Implement `bind.sh` and update docs**

Implement Bash 3.2 script with `set -u`, argument parsing for `--dir`, resolve `$(pwd)/.slides` default, `mkdir -p "$SLIDES_DIR/.server"`, validate topic/session, use `node -e` read/modify/write existing JSON (invalid existing file → error, do not silently wipe), temp file + `chmod 600` + `mv`, print safe JSON line. Update `SKILL.md` workflow after deck write/update:
```bash
bash .opencode/skills/slides/scripts/bind.sh <topic> "$OPENCODE_SESSION_ID"
```
Add note about second interface and not editing the deck manually while a question is running/stopping. Mirror in `guide.md` (after step 3 or 4) with same command.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/bind.sh .opencode/skills/slides/SKILL.md .opencode/agents/guide.md .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "feat(slides): bind deck to OpenCode session"
```

---

### Task 5: Right panel UI, polling, composer/tasks/undo in `template.html`

**Files:**
- Modify: `.opencode/skills/slides/scripts/template.html`
- Modify: `.opencode/skills/slides/scripts/server.test.cjs` (static template contract)

**Interfaces:**
- Browser polls `GET /api/decks/<topic>/state` every 1000 ms while panel open; no new SSE events; existing `reload` listener remains.
- Reads/writes `sessionStorage` keys `slidesQaPanel=open|closed`, `slidesQaTab=questions|tasks`; hash `#N` remains slide source.
- POST questions `{text, scope, slide}`; cancel `POST /tasks/<id>/cancel`; undo `POST /undo-slide {undo_id}`; displays errors safely; disables composer when `state.running` (stopping text/other-deck text).

- [ ] **Step 1: Write failing static/contract tests in `server.test.cjs`**

Assert rendered `/d/<topic>` template includes:
- right-side toggle/panel and tabs «Вопросы»/«Задачи», composer textarea, context select with `slide|deck|general`, send/cancel/undo controls;
- `fetch('/api/decks/' + encodeURIComponent(DECK) + '/state')` polling and `setInterval` 1000, cleared when panel closed;
- `sessionStorage` panel/tab persistence and hash-preserving current slide;
- no new `EventSource.addEventListener('message'|'task'|'proposal')`; only existing `reload`;
- renders message text via `textContent` / no `innerHTML` with state text; no external scripts/fonts/styles; keyboard handler ignores arrows/space when target is input/textarea/select; `Enter` submit / `Shift+Enter` newline; disabled send when `state.running` and labels for `stopping` and other deck.
- existing slide template tests in `server.test.cjs` remain green.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: FAIL — panel/markup/polling tokens absent.

- [ ] **Step 3: Implement template changes**

Add inline CSS for right panel (360–400px), scale `.stage` into remaining area when `body.qa-open`; add button/panel markup and JS state (`panelOpen`, `activeTab`, `state`, `pollTimer`); render safe DOM nodes (`textContent`, `createElement`), context chip, task statuses/cancel, undo buttons with stale handling on 409, bind hint when `!state.session.bound`, error banner; preserve existing slide keyboard navigation and SSE reload/overlay behavior; no external resources.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): add collapsible QA panel with polling, tasks and undo"
```

---

### Task 6: End-to-end integration and final verification

**Files:**
- Modify: `.opencode/skills/slides/scripts/server.test.cjs` (integration test)
- Verify: all files above; no dependency changes.

**Interfaces:**
- Consumes all prior tasks; fake `opencode` script + real server child + HTTP + SSE.

- [ ] **Step 1: Add integration test**

With fake `opencode` binary and temp deck/binding:
1. Start server with `SLIDES_QA_OPENCODE_BIN=<fake>`.
2. `GET /d/<topic>` returns template with panel markers.
3. `POST /questions` with Origin/JSON returns 202; `GET state` shows running; wait done; final answer present.
4. Fake run writes valid canonical `<section>` with `.bar-fill[style="width: 18%"]`; SSE receives exactly one `reload` after completion; state has system message + `undo_id`.
5. `POST /undo-slide` restores original; SSE receives one reload; second undo → 409.
6. Fake run writes `<script>`; file restored, no reload; task done + rejection message.
7. Cancel with fake delayed run: interrupt logged, state shows `stopping: true`, new question 409, then task cancelled; fallback path with short hold timeout returns one reload + warning and undo snapshot.

- [ ] **Step 2: Run full suite**

Run: `cd .opencode/skills/slides && node --test`  
Expected: PASS — all existing 23 tests plus new tests green; no hidden failures.

- [ ] **Step 3: Manual smoke on real CLI (repeatable)**

Run from repo root with a disposable session/deck:
```bash
opencode run --format json --auto "Ответь ровно: ok"
```
Verify parser fixture matches `type:"text"`/`part.text`; verify `opencode api get /api/session/<missing>` returns 404 exit 1; verify `opencode api get /api/session/active` is a map; verify `opencode api post /api/session/<id>/interrupt` returns `{"interrupted":true}`. Do not log prompts/answers/session ids into repo.

- [ ] **Step 4: Commit**

```bash
git add .opencode/skills/slides/scripts/server.test.cjs
git commit -m "test(slides): cover QA end-to-end flow"
```

---

## Spec Coverage Matrix

| Spec requirement / section | Plan task |
|---|---|
| §6.1 bind.sh, env/--dir, atomic sessions.json, re-read, docs SKILL/guide | Task 4 (bind.sh/docs/tests), Task 2/3 (binding read/409) |
| §6.2 scopes slide/deck/general, no HTML context, chip, final answer only, in-memory history, input limits | Task 1 (prompt), Task 2 (state/messages), Task 5 (UI composer/chip) |
| §6.3 one active question, statuses/stopping, task fields, cancel/timeout/interrupt/hold/fallback, error codes, idle/shutdown | Task 2 (service), Task 3 (idle/shutdown) |
| §6.4 CLI smoke facts, preflight session/active, cwd/prompt, parser, timeout/buffer, process group | Task 1 (parser/prompt), Task 2 (preflight/run), Task 6 (fixture check) |
| §6.5 snapshot/guard, validated direct edits, one reload, undo/TOCTOU, whitelist/256KB, fallback | Task 1 (validator), Task 2 (edit/undo/hold), Task 3 (watcher guard) |
| §6.6 API endpoints: state/questions/cancel/undo-slide, Origin/body/errors, health qa:true | Task 3 (HTTP routes), Task 2 (service results) |
| §6.7 SSE reload only, polling state 1s, state source of truth, idle not activity | Task 3 (SSE/idle), Task 5 (polling) |
| §6.8 right panel, tabs/badge, chat/tasks/undo, stopping/other-deck composer, sessionStorage/hash | Task 5 (template + static tests) |
| §6.9 logs/privacy: no reasoning/tool/raw output/full session id; ps limitation documented | Task 2/3 (safe logging/state), Task 4 (docs) |
| §6.10 files and tests (server/qa/cli/template) | Tasks 1–6 |
| §7.1–7.6 scenarios (question, edit/undo, one active, no binding, busy, restart) | Task 2/3/6 tests |
| §8 test matrix (task/bridge/CLI/slide edit/HTTP/CLI bind/template/integration/regression) | Tasks 1–6 |

## Spec Follow-ups (не блокируют Approve)

- §6.5 база отпечатка для отката после cancel/timeout: зафиксировать отпечаток в момент завершения холда и откатывать только при совпадении — Task 2.
- §6.3 порог «polling стабильно падает»: 3 подряд ошибки → fallback — Task 2.
- §6.6 идемпотентность повторного cancel во время `stopping` (200 без перезапуска таймера) — Task 2.
- §6.3 интервал polling 250 мс и защита от частых spawn — Task 2.
- §6.3 fallback: предложить восстановление снимка через `undo_id`/кнопку — Task 2/5.
- §8 тесты отказа `interrupt` (`INTERRUPT_FAILED`) и undo на другой колоде — Task 2/3.

## Regression Risk & Scenarios

- **Risk:** `slides-server` — MEDIUM (public HTTP API + cross-layer server/qa/template).
- **Risk:** `slides-qa` — MEDIUM (new service and polling UI).
- **Scenarios:**
  - `server.test.cjs` — `run: cd .opencode/skills/slides && node --test`, `workdir: .` (existing 23 tests + new HTTP/QA tests)
  - `cli.test.cjs` — `run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs`, `workdir: .` (bind.sh + static contract)
  - `qa.test.cjs` — `run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs`, `workdir: .` (validator/parser/service)
  - [Manual] открыть `/d/<topic>` с привязанной колодой, задать вопрос, проверить ответ/правку/отмену и отсутствие reasoning в UI/логах.

## Cross-Entry Reconciliation

`regression/entries/` отсутствует (реестр не заведён), пересечений с предыдущими entry нет — no-op.

## Plan Self-Review

- Spec coverage: см. `## Spec Coverage Matrix` выше; все разделы §6.1–§6.10, §7, §8 имеют задачи.
- Gate-10 Minor follow-ups: см. `## Spec Follow-ups`; каждый помечен как не блокирующий Approve и переведён в Task 2/3/5.
- Type/name consistency: `createQaService`, `getState`, `ask`, `cancel`, `undo`, `isGuardActive`, `shutdown`, `syncTopic`, `state.running.stopping`, `undo_id`, env names match across tasks.
- File targets: `Create` paths do not exist; `Modify` paths exist in repo.
- Public seams: QaService tested via production constructor (`createQaService`), HTTP via server child, CLI via real `bind.sh` process, template via rendered `/d/<topic>`.
- Proportion: task steps pin interfaces, exact behaviours, fixtures and tests; bodies are left to implementer; незаполненных заглушек нет.
