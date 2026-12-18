# Slides Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Локальный для проекта набор `slides`: HTTP-сервер на Node без зависимостей, шаблон колоды в браузере, скилл `.opencode/skills/slides/` и агент `.opencode/agents/guide.md`.

**Architecture:** Один процесс `server.cjs` слушает только `127.0.0.1`, отдаёт HTML-страницы и SSE (`/events`), хранит состояние в `<slidesDir>/.server/` и следит за `*.html` через `fs.watch` + polling. Шаблон `template.html` содержит inline CSS/JS и получает фрагмент колоды подстановкой. Bash-скрипты `start.sh`/`stop.sh` идемпотентно управляют процессом через lock, `info.json` и `/health`.

**Tech Stack:** Node.js ≥ 18 (в окружении v24), `node:http`/`node:fs`/`node:test`, без npm-зависимостей; HTML + inline CSS/JS; Bash 3.2 (macOS), системные `curl`, `ps`, `open`, `node`.

**Spec:** `docs/superpowers/specs/2026-12-17-slides-design.md`

## Global Constraints

- Всё только локально в проекте: скилл `.opencode/skills/slides/`, агент `.opencode/agents/guide.md`, колоды `<project>/.slides/<topic>.html`; глобально (`~/.config/opencode/`) ничего не создаётся.
- Node.js ≥ 18, никаких npm-зависимостей; сервер слушает только `127.0.0.1`; `Cache-Control: no-store` на всех ответах.
- Порт: без `--port` — сохранённый из `.server/port` (валидный) иначе `4517`, затем следующие свободные (всего до +50 попыток, диапазон `[base, base+50]` в пределах 1..65535); явный `--port N>0` занят → ошибка без фолбэка; `--port 0` → порт ОС; успешный порт пишется в `.server/port` (mode `600`).
- `info.json` (mode `600`, атомарно через temp+rename в `.server/`): `{"url":"http://127.0.0.1:<port>/","slides_dir":"<abs>","port":<port>,"pid":<pid>}`; stdout `server.cjs` — одна строка `{"type":"server-started",...}`; `slidesDir` и `.server/` создаются рекурсивно.
- Проверка `Host` для всех запросов: допустим только хост `localhost` или `127.0.0.1` (с портом или без, регистр хоста не важен), иначе `403`; порядок: Host → метод → путь.
- Ответы-ошибки: `Content-Type: text/plain; charset=utf-8`; `403` тело `Forbidden\n`; `404` тело `Not found\n`; `405` тело `Method not allowed\n` и `Allow: GET`; `400` для `/events`: без `deck` — `Bad request: missing deck\n`, невалидный `deck` — `Bad request: invalid deck\n`. Пустой список колод — HTML с `<p>Колод пока нет</p>`. `/health` — `application/json; charset=utf-8`, `{"ok":true,"slides_dir":"<abs>","port":<port>}`; успешные `/` и `/d/<topic>` — `text/html; charset=utf-8`.
- Точные тексты ошибок `server.cjs`: занятый явный порт — stderr `slides server: port <n> is in use\n`, код 1; исчерпание портов — stderr `slides server: no free port after 50 attempts (from <base>)\n`, код 1.
- Idle timeout: по умолчанию `28800000` мс (8 ч), env `SLIDES_IDLE_TIMEOUT_MS`; проверка каждые `60000` мс, env `SLIDES_IDLE_CHECK_MS`; активность — любые HTTP-запросы с путём ≠ `/events` и изменения файлов колод; SSE и heartbeat активностью не считаются; штатное завершение по `SIGTERM`/`SIGINT`/idle: закрыть SSE, удалить свой `info.json`, сохранить `.server/port`, код выхода `0`.
- Шаблон: полный HTML, inline CSS/JS, без внешних ресурсов; `.stage` 16:9 (`container-type: size`, `max(px, cqw)`, без `transform: scale`), секции — прямые дети `.stage`, показ через `.active`; счётчик `N / M`; хеш `#N` через `history.replaceState(null, '', location.pathname + location.search + '#' + n)`; клавиши `ArrowRight`/`PageDown`/`' '`/`ArrowLeft`/`PageUp`/`Home`/`End`; цвета — тёмный текст, светло-серый фон, серый второстепенный, один акцент `#2563eb`.
- Плейсхолдеры шаблона: `<!-- CONTENT -->` и `const DECK = "__DECK__";`; фрагмент колоды без `<section>` заменяется на `<section><h1>Пустая колода</h1></section>`.
- `guide`: `.opencode/agents/guide.md`, `mode: primary`, без переопределения модели и без явных permissions (права по умолчанию); правила содержимого не дублируются в промпте — ссылка на reference `SKILL.md`.
- `.gitignore`: `/.maestro/` и `/.slides/` (уже закоммичено); `.opencode/skills/slides/**` и `.opencode/agents/guide.md` не игнорируются.
- Секретов, внешних URL и сетевых вызовов кроме `127.0.0.1` нет.

## Review Focus

1. **Враждебный/некорректный HTTP-вход:** чужой `Host` (включая `/events` и не-GET) должен давать `403` раньше любых действий; не-GET на несуществующем пути — `405`, а не `404`; `/events` без/с невалидным `deck` — `400`; валидный `deck` без файла всё равно открывает SSE.
2. **Жизненный цикл и чужие процессы:** параллельные `start.sh` дают один процесс; чужой сервер на порту/чужой PID не убиваются и не переиспользуются; зависший свой сервер (совпала командная строка) заменяется; lock старше 20 с даёт JSON-ошибку; явный занятый `--port` и исчерпание +50 портов дают точные сообщения и код 1.
3. **Изменения файлов и SSE:** атомарная замена/изменение размера доставляет `reload` даже без события `fs.watch` (polling), правка другой колоды не шлёт `reload` подписчику, `#N` сохраняется при перезагрузке, первый `open` EventSource не вызывает перезагрузку.
4. **Простой и активность:** открытый SSE и heartbeat не мешают idle-остановке; обычный запрос `/health` продлевает жизнь; после остановки `info.json` удалён, `.server/port` сохранён, `exit 0`.
5. **Флаги и браузер:** `--open` + `--no-open` — ошибка usage; `--no-open` на новом запуске и живой сервер без `--open` не открывают браузер; `--open` при живом сервере открывает; колода без `<section>` показывает «Пустая колода».

## Tasks

### Task 1: HTTP-сервер и шаблон колоды

**Files:**
- Create: `.opencode/skills/slides/scripts/server.cjs`
- Create: `.opencode/skills/slides/scripts/template.html`
- Create: `.opencode/skills/slides/scripts/server.test.cjs`

**Interfaces:**
- Consumes: ничего (первый модуль фичи).
- Produces:
  - CLI `node .opencode/skills/slides/scripts/server.cjs [--dir <slidesDir>] [--port <n>]`; `--dir` по умолчанию `<cwd>/.slides`, путь резолвится в абсолютный; `n` — целое `0..65535`.
  - Модуль экспортирует `createDeckWatcher({ slidesDir, onReload, onActivity, pollMs = 1000, debounceMs = 150, disableWatch = false }) -> { close() }`; при `disableWatch: true` `fs.watch` не создаётся (тестовый хук для polling).
  - HTTP-контракт из Global Constraints; SSE `GET /events?deck=<topic>`: заголовки `Content-Type: text/event-stream; charset=utf-8`, `Connection: keep-alive`, `Cache-Control: no-store`, первая запись `: connected\n\n`, heartbeat `: ping\n\n` каждые 15 с, при изменении темы — `event: reload\ndata: reload\n\n` только подписчикам этой темы.
  - Наблюдатель: начальный снимок `(mtimeMs,size)` по валидным `*.html` без эмита; `fs.watch` + polling; debounce 150 мс на файл; дедупликация по паре `mtimeMs+size`; ошибка `fs.watch` пишется в stderr и не роняет сервер; `onReload(topic)` и `onActivity()` вызываются при реальном изменении.
  - Шаблон: плейсхолдеры `<!-- CONTENT -->` и `const DECK = "__DECK__";`; сервер заменяет `<!-- CONTENT -->` на фрагмент (секции из файла; если нет ни одной `<section` — на `<section><h1>Пустая колода</h1></section>`) и `__DECK__` на имя темы.

**Шаги:**

- [ ] **Step 1: Написать падающие тесты `scripts/server.test.cjs`**

Использовать `node:test`, `node:assert/strict`, `node:child_process`, `node:http`, `node:net`, временные каталоги `fs.mkdtempSync(path.join(os.tmpdir(), 'slides-'))` и очистку в `after`. Хелперы: запуск `node <scripts>/server.cjs` с ожиданием первой JSON-строки stdout; HTTP-запрос с возвратом `{status, headers, body}`; чтение SSE-потока с накоплением чанков. Тесты (имена и обязательные проверки):

1. `starts, writes state, health, reuses saved port, SIGTERM cleans up`:
   - запуск `--dir <tmp> --port 0`; stdout — ровно одна строка JSON: `type === 'server-started'`, `url === 'http://127.0.0.1:' + port + '/'`, `slides_dir === path.resolve(tmp)`, `port > 0`, `pid === child.pid`;
   - `.server/info.json` совпадает с объектом без `type`; режимы `info.json` и `.server/port` — `0o600` (`stat.mode & 0o777`); `.server/port` содержит тот же порт;
   - `GET /health` → `200`, `content-type: application/json; charset=utf-8`, `cache-control: no-store`, JSON `{ok:true, slides_dir, port}`;
   - `SIGTERM` → выход с кодом `0`, `info.json` отсутствует, `.server/port` остался; `/health` больше не отвечает;
   - повторный запуск того же `--dir` без `--port` использует тот же сохранённый порт.
2. `creates missing dirs, default dir and Host guard`:
   - `--dir <tmp>/nested/decks --port 0` создаёт отсутствующие каталоги; запуск из `cwd=<tmp>` без `--dir` даёт `slides_dir === path.resolve(tmp, '.slides')`;
   - `Host: evil.test`, `Host: localhost.evil.test` и отсутствующий `Host` → `403`, `content-type: text/plain; charset=utf-8`, тело `Forbidden\n`; то же для `GET /events?deck=a`;
   - `Host: localhost:<port>`, `Host: 127.0.0.1:<port>`, `Host: localhost` → `/health` `200`.
3. `routes, sorting, template wrapper and error bodies`:
   - колоды: `a.html` (mtime старее), `b.html` (новее), `c.html` и `d.html` с одинаковым mtime; файлы `Bad.Name.html`, `.hidden.html`, `space name.html` игнорируются;
   - `GET /` → `200`, `text/html; charset=utf-8`, ссылки `/d/b` раньше `/d/a`, при равном mtime `/d/c` раньше `/d/d`; пустой каталог → тело содержит `<p>Колод пока нет</p>`;
   - `GET /d/a` → `200`, `text/html`, содержит фрагмент колоды и `const DECK = "a";`, не содержит `__DECK__` и `<!-- CONTENT -->`;
   - файл без `<section>` (`plain.html` с `<p>без секций</p>`) → `200`, содержит `<section><h1>Пустая колода</h1></section>` и `const DECK = "plain";`;
   - `GET /d/nope`, `GET /d/Bad.Name`, `GET /d/x/y`, `GET /unknown` → `404`, `text/plain; charset=utf-8`, тело `Not found\n`;
   - `POST /health`, `POST /unknown`, `HEAD /` → `405`, `Allow: GET`, тело `Method not allowed\n` (для HEAD тело пустое по HTTP, статус/заголовок `Allow` проверяются);
   - у ответов `403`/`404`/`405`/`400` присутствует `cache-control: no-store`.
4. `events validation and topic-scoped reload`:
   - `GET /events` → `400` тело `Bad request: missing deck\n`; `GET /events?deck=bad%20name` и `?deck=bad.name` → `400` тело `Bad request: invalid deck\n`;
   - `GET /events?deck=missing` без файла → `200`, `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store`, первый чанк содержит `: connected\n\n`;
   - открыть SSE для `a` и `b`; перезаписать `a.html` другим по размеру содержимым → поток `a` получает `event: reload\ndata: reload\n\n` в пределах 2 с; подождать 300 мс и убедиться, что в потоке `b` нет `event: reload`; перезаписать `b.html` → `b` получает `reload`; закрыть потоки.
5. `polling fallback reloads without fs.watch`:
   - `const { createDeckWatcher } = require('./server.cjs')`; watcher с `{slidesDir, pollMs:25, debounceMs:10, disableWatch:true, onReload, onActivity}`; подождать 80 мс; записать изменённый `a.html`; в пределах 500 мс `reloaded` содержит `['a']`, `activity >= 1`; `close()` в `finally`.
6. `explicit busy port fails without fallback`:
   - занять свободный порт `net.createServer().listen(0, '127.0.0.1')`; запустить сервер с `--dir <fresh> --port <busy>`; выход с кодом `1` в пределах 2 с, stdout пуст, stderr ровно `slides server: port <busy> is in use\n`; `info.json` не создан.
7. `no free port after 50 attempts`:
   - занять порты `4517..4567` на `127.0.0.1` (игнорировать `EADDRINUSE` для уже занятых, держать свои сокеты); запустить сервер `--dir <freshTmp>` без `--port` и без `.server/port`; выход с кодом `1`, stderr ровно `slides server: no free port after 50 attempts (from 4517)\n`; закрыть сокеты в `finally`.
8. `idle timeout shuts down; SSE is not activity`:
   - env `SLIDES_IDLE_TIMEOUT_MS=350`, `SLIDES_IDLE_CHECK_MS=40`; открыть SSE `/events?deck=missing` и не закрывать; дождаться выхода процесса в пределах 1.5 с: код `0`, `info.json` удалён, `.server/port` есть; SSE-соединение закрыто.
9. `non-events HTTP request is activity`:
   - те же env; каждые 100 мс слать `GET /health` в течение 600 мс; процесс жив; затем `SIGTERM` → код `0`.
10. `template static contract`:
    - файл `template.html` содержит `<!-- CONTENT -->`, `const DECK = "__DECK__";`, `main class="stage" id="stage"`, `min(100vw, calc(100vh * 16 / 9))`, `min(100vh, calc(100vw * 9 / 16))`, `container-type: size`, `max(` и `cqw`, `#2563eb`, селекторы `.stats`, `.stat-num`, `.stat-label`, `.bars`, `.bar-row`, `.bar-label`, `.bar-track`, `.bar-fill`, `.bar-value`, `.pros-cons`, `.pros`, `.cons`, `.steps`, `.step-num`, `.step-text`, `.lead`;
    - не содержит `transform: scale`, `<link`, `<script src`, `http://`, `https://`;
    - JS содержит `ArrowRight`, `ArrowLeft`, `PageDown`, `PageUp`, `Home`, `End`, `replaceState(null, '', location.pathname + location.search + '#' + n)`, `new EventSource('/events?deck=' + encodeURIComponent(DECK))`, `location.reload()`, текст `Сервер слайдов остановлен — переподключаюсь…` и флаг `disconnected`.

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd .opencode/skills/slides && node --test scripts/server.test.cjs`
Expected: FAIL — `server.cjs`/`template.html` отсутствуют (`ERR_MODULE_NOT_FOUND`/`ENOENT` или падение запуска).

- [ ] **Step 3: Реализовать `scripts/server.cjs`**

Функции по ответственностям (имена внутренних функций на выбор реализатора, кроме экспорта `createDeckWatcher`):
- разбор `--dir`/`--port`, создание каталогов, выбор порта по правилам Global Constraints, запись `.server/port` и атомарного `info.json`, вывод `server-started`;
- HTTP-обработчик: `Host`-guard → метод → маршруты `/`, `/d/<topic>`, `/events`, `/health`, иначе `404`; тела и заголовки строго по Global Constraints; HTML-список колод с сортировкой `mtime` desc, имя asc; оборачивание фрагмента в `template.html`; подстановка `DECK`;
- SSE-хаб по темам (`Map<topic, Set<res>>`), начальный `: connected\n\n`, heartbeat 15 с, очистка на `close`, `onReload` пишет событие только своей теме;
- `createDeckWatcher` (см. Interfaces), передача `onActivity` при изменении файла;
- idle-таймер и `shutdown()`: идемпотентно закрыть watcher/SSE/сервер/таймеры, удалить `info.json` только если его `pid === process.pid`, сохранить `.server/port`, выйти с кодом `0`; `SIGTERM`/`SIGINT` вызывают `shutdown()`;
- обработка ошибок bind: явный `--port N>0` без фолбэка с точным stderr; при переборе `[base..base+50]` — точный stderr после исчерпания; `EADDRINUSE` на промежуточном порту — следующая попытка.

- [ ] **Step 4: Реализовать `scripts/template.html`**

Разметка: `<main class="stage" id="stage"><!-- CONTENT --><div class="counter" id="counter" aria-live="polite"></div><div class="overlay" id="overlay" hidden>Сервер слайдов остановлен — переподключаюсь…</div></main>`. Секции — прямые дети `.stage`; CSS `.stage` с точными размерами и `container-type: size`, `.stage > section` скрыты, `.stage > section.active` показывается; размеры шрифтов через `max(<минимум>px, <N>cqw)`; один акцент `#2563eb`, серый для второстепенного; без внешних ресурсов. JS: `const DECK = "__DECK__";`, `sections = Array.from(stage.querySelectorAll(':scope > section'))`, чтение `#N` с зажимом в `1..N`, `show(n)` переключает `.active`, обновляет счётчик `N / M` и вызывает `history.replaceState(null, '', location.pathname + location.search + '#' + n)`; обработчик `keydown` для клавиш из Global Constraints с `preventDefault`; EventSource с флагом `disconnected` (первый `open` не перезагружает, `error` показывает оверлей и ставит флаг, повторный `open` после ошибки сбрасывает флаг и делает `location.reload()`, `reload` — `location.reload()`).

- [ ] **Step 5: Прогнать тесты и синтаксическую проверку**

Run: `cd .opencode/skills/slides && node --check scripts/server.cjs && node --check scripts/server.test.cjs && node --test scripts/server.test.cjs`
Expected: PASS (все тесты, 0 fail).

- [ ] **Step 6: Закоммитить**

```bash
git add .opencode/skills/slides/scripts/server.cjs .opencode/skills/slides/scripts/template.html .opencode/skills/slides/scripts/server.test.cjs
git commit -m "feat(slides): add local HTTP server and deck template"
```

### Task 2: Скилл `SKILL.md` и агент `guide`

**Files:**
- Create: `.opencode/skills/slides/SKILL.md`
- Create: `.opencode/agents/guide.md`

**Interfaces:**
- Consumes: контракт команд `start.sh`, `start.sh --open`, `stop.sh` и разметки из spec §6.10–§6.11 (скрипты появятся в Task 3).
- Produces: `SKILL.md` с frontmatter `name: slides` и русским `description`-триггером; `guide.md` с `description`, `mode: primary` и системным промптом.

**Шаги:**

- [ ] **Step 1: Создать `.opencode/skills/slides/SKILL.md`**

Frontmatter:
```markdown
---
name: slides
description: Показывать наглядные слайды в браузере во время обсуждения — объяснений, сравнений вариантов, расчётов, планов и выбора. Использовать, когда ответ длиннее абзаца и материал структурно визуален (варианты, шаги, цифры, сравнение). Не использовать для коротких ответов (да/нет, уточнения, мелкие правки) и чисто текстовых вопросов.
---
```

Тело (на русском) обязано содержать:
- Когда использовать / когда не использовать (в т.ч. «slides — единственный визуальный канал; визуальный компаньон `brainstorming` не используется»).
- Порядок из корня проекта: `bash .opencode/skills/slides/scripts/start.sh`; повторный запуск безопасен; писать/обновлять `.slides/<topic>.html` (только `<section>`, имя `<topic>` рекомендуется `[a-z0-9-]+`; сервер принимает `^[A-Za-z0-9_-]+$`); ответ — 1–3 предложения, ссылка `http://127.0.0.1:<port>/d/<topic>#<N>` и что показано.
- Новая тема — новая колода; продолжение темы — обновлять тот же файл.
- Reference-раздел: пример колоды и разметка всех пяти блоков (`h1`/`h2` + `.lead`; `.stats > .stat > .stat-num + .stat-label`; `.bars > .bar-row > .bar-label + .bar-track > .bar-fill[style="width: N%"] + .bar-value`; `.pros-cons > .pros/.cons > h4 + ul`; `.steps > .step > .step-num + .step-text`) и правила содержимого: один слайд — одна мысль, ≤ 5 строк, цифры крупно, без картинок/иконок/внешних библиотек.
- Закрытая вкладка: `bash .opencode/skills/slides/scripts/start.sh --open`; остановка: `bash .opencode/skills/slides/scripts/stop.sh` (опционально).
- Язык слайдов — язык обсуждения.

- [ ] **Step 2: Создать `.opencode/agents/guide.md`**

Frontmatter:
```markdown
---
description: Гид по обсуждению — сопровождает объяснения, сравнения, расчёты, планы и выбор наглядными слайдами в браузере (скилл slides)
mode: primary
---
```

Тело — системный промпт на русском; `model` и permissions не задавать (права OpenCode по умолчанию, см. Spec Follow-ups N1). Обязательные элементы:
- роль: «Ты — guide, собеседник-гид. Ведёшь обсуждение наглядно: объяснения, сравнения вариантов, расчёты, планы и выбор сопровождаешь небольшими слайдами в браузере».
- загрузить скилл `slides` инструментом `skill` и следовать его `SKILL.md`; запустить `bash .opencode/skills/slides/scripts/start.sh` из корня проекта; написать или обновить `.slides/<topic>.html` (только `<section>`); в ответе — короткий текст (1–3 предложения), ссылка `http://127.0.0.1:<port>/d/<topic>#<N>` и что показано.
- короткие ответы (да/нет, уточнение, мелкая правка) и чисто текстовые вопросы — без слайдов.
- правила содержимого, разметку и язык брать из reference-раздела скилла `slides`; не дублировать их в промпте.
- `slides` — единственный визуальный канал; визуальный компаньон `brainstorming` не используется; `stop.sh` — опционально.

- [ ] **Step 3: Проверить файлы**

Run:
```bash
test -f .opencode/skills/slides/SKILL.md
test -f .opencode/agents/guide.md
grep -q '^name: slides$' .opencode/skills/slides/SKILL.md
grep -q '^mode: primary$' .opencode/agents/guide.md
grep -q '^description: ' .opencode/skills/slides/SKILL.md
grep -q '^description: ' .opencode/agents/guide.md
grep -Fq 'bash .opencode/skills/slides/scripts/start.sh' .opencode/skills/slides/SKILL.md
grep -Fq 'bash .opencode/skills/slides/scripts/start.sh --open' .opencode/skills/slides/SKILL.md
grep -Fq 'http://127.0.0.1:<port>/d/<topic>#<N>' .opencode/skills/slides/SKILL.md
grep -Fq 'http://127.0.0.1:<port>/d/<topic>#<N>' .opencode/agents/guide.md
grep -Fq '.pros-cons' .opencode/skills/slides/SKILL.md
grep -Fq '.steps' .opencode/skills/slides/SKILL.md
! git check-ignore -q .opencode/skills/slides/SKILL.md
! git check-ignore -q .opencode/agents/guide.md
```
Expected: все команды завершаются с кодом `0`.

- [ ] **Step 4: Закоммитить**

```bash
git add .opencode/skills/slides/SKILL.md .opencode/agents/guide.md
git commit -m "docs(slides): add slides skill and guide agent"
```

### Task 3: Скрипты запуска/остановки и CLI-тесты

**Files:**
- Create: `.opencode/skills/slides/scripts/start.sh`
- Create: `.opencode/skills/slides/scripts/stop.sh`
- Create: `.opencode/skills/slides/scripts/cli.test.cjs`

**Interfaces:**
- Consumes: CLI/состояние/`health` из Task 1; статические артефакты Task 2 для проверок в `cli.test.cjs`.
- Produces:
  - `bash .opencode/skills/slides/scripts/start.sh [--dir <slidesDir>] [--no-open] [--open] [--port <n>]`; `--dir` относительно `cwd` резолвится в абсолютный, по умолчанию `<cwd>/.slides`; stdout — одна строка `{"url":"http://127.0.0.1:<port>/","slides_dir":"<abs>","port":<port>,"pid":<pid>}`; ошибки — stderr JSON `{"error":"<reason>"}` и код `1`.
  - Точные reason: `--open and --no-open are mutually exclusive`; `lock busy: <slidesDir>`; `unknown argument: <arg>`; `--dir requires a value`; `--port requires a value`; `--port must be 0..65535`; `server failed to start`.
  - `bash .opencode/skills/slides/scripts/stop.sh [--dir <slidesDir>]`; stdout `{"stopped":true,"port":<port>}` для своего сервера или `{"stopped":false}`; ошибки аргументов — stderr JSON и код `1`.

**Шаги:**

- [ ] **Step 1: Написать падающие тесты `scripts/cli.test.cjs`**

Использовать `node:test`, `node:assert/strict`, `node:child_process`, `node:http`, `node:fs`, `node:os`, `node:path`. В каждом тесте — временный каталог и `finally`-очистка (остановить запущенные процессы, удалить tmp). Для браузера создавать исполняемый stub `<tmp>/bin/open`, который дописывает аргументы в `<tmp>/open.log`, и запускать скрипты с `PATH=<tmp>/bin:$PATH`; реальный `open` не вызывать. Запускать скрипты через `bash <repo>/.opencode/skills/slides/scripts/start.sh` из корня проекта (или заданного `cwd`). Обязательные тесты:

1. `static: skill, agent and gitignore contract`:
   - `SKILL.md`: `^name: slides$`, `^description: .*слайд`, команды `start.sh`, `start.sh --open`, `stop.sh`, `http://127.0.0.1:<port>/d/<topic>#<N>`, `[a-z0-9-]+`, маркеры `.stats`, `.bars`, `.pros-cons`, `.steps`, `.lead`, фразы про один слайд/одну мысль, ≤5 строк, язык обсуждения и `brainstorming` как неиспользуемый;
   - `guide.md`: `^mode: primary$`, `^description: .*слайд`, в теле `slides`, `skill`, `start.sh`, `.slides/<topic>.html`, `http://127.0.0.1:<port>/d/<topic>#<N>`, «коротк», «без слайдов», `brainstorming`;
   - `git check-ignore -q .opencode/skills/slides/SKILL.md`, `.../scripts/server.cjs`, `.opencode/agents/guide.md` → код `1` (не игнорируются); для `.slides/x.html` → код `0`.
2. `start prints JSON, opens once; repeat does not reopen; stop stops; saved port reused`:
   - из корня с `--dir <tmp> --port 0`: код `0`, stdout — одна строка JSON с `url`, `slides_dir === path.resolve(tmp)`, `port`, `pid`; GET `/health` → `200`, `slides_dir` совпадает; `open.log` содержит ровно одну строку `http://127.0.0.1:<port>/`;
   - повторный запуск тех же аргументов: тот же `pid`/`port`, `open.log` не вырос; с `--no-open` — тот же `pid`, `open.log` не вырос;
   - `stop.sh --dir <tmp>`: stdout `{"stopped":true,"port":<port>}`, код `0`, `/health` недоступен, `info.json` удалён, `.server/port` содержит `<port>`;
   - снова `start.sh --dir <tmp>` (без `--port`, default open): `port` равен сохранённому, `open.log` вырос на одну строку; остановить; снова `start.sh --dir <tmp> --no-open`: `open.log` не вырос, порт тот же; остановить.
3. `start uses <cwd>/.slides by default`:
   - запуск из `cwd=<tmp>` без `--dir` и с `--no-open --port 0` → `slides_dir === path.resolve(tmp, '.slides')`; `.slides/` и `.server/` созданы; остановить.
4. `parallel start launches one server and opens once`:
   - три параллельных `start.sh --dir <tmp> --port 0` (без `--no-open`): все код `0`, JSON одинаковые `pid` и `port`; `open.log` содержит одну строку; `/health` доступен; остановить.
5. `stale info.json and dead lock do not block start`:
   - записать `.server/info.json` с мёртвым `pid` (например `999999`), `.server/lock/pid` с мёртвым `pid`; `start.sh --dir <tmp> --no-open --port 0` → код `0`, новый живой сервер, health `200`; остановить.
6. `foreign server on saved port is not killed or reused`:
   - запустить чужой сервер `node server.cjs --dir <otherTmp> --port 0`; записать в `<tmp>/.server/info.json` его `pid/port` и в `<tmp>/.server/port` его порт; `start.sh --dir <tmp> --no-open` → код `0`, новый `port`/`pid` отличаются от чужих; чужой `/health` всё ещё `slides_dir === otherTmp`, чужой процесс жив; остановить новый; чужой всё ещё жив; завершить чужой `SIGTERM`.
7. `hung own server with matching command line is replaced`:
   - создать временный `<tmp>/hung/server.cjs` с `setInterval(()=>{},1000)` (завершается по `SIGTERM`); запустить `node <tmp>/hung/server.cjs --dir <target>`; записать `<target>/.server/info.json` с его `pid` и свободным закрытым портом; `start.sh --dir <target> --no-open --port 0` → код `0`, новый `pid` отличается, health `200`, старый pid мёртв; остановить.
8. `live pid with foreign command line is not signalled`:
   - запустить `sleep 30`; записать `<target>/.server/info.json` с pid `sleep` и свободным портом; `start.sh --dir <target> --no-open --port 0` → код `0`, `sleep` всё ещё жив, новый сервер health `200`; остановить новый и `sleep`.
9. `stop does not touch foreign pid; cleans stale info`:
   - чужой сервер `<otherTmp>`; `<target>/.server/info.json` указывает на чужой `pid/port`; `stop.sh --dir <target>` → stdout `{"stopped":false}`, код `0`, чужой жив и health `slides_dir === otherTmp`, `<target>/.server/info.json` удалён; затем info с мёртвым pid → снова `{"stopped":false}`; завершить чужой.
10. `stop stops own hung server: SIGTERM ignored then SIGKILL`:
    - временный `<tmp>/hung/server.cjs`: `process.on('SIGTERM', () => {}); setInterval(()=>{}, 1000);`; запустить `node <tmp>/hung/server.cjs --dir <target>`; записать info с его pid и свободным портом; `stop.sh --dir <target>` → stdout `{"stopped":true,"port":<port>}`, код `0`, процесс мёртв (проверить `process.kill(pid, 0)` → `ESRCH`), `info.json` удалён; длительность ≤ 5 с.
11. `--open on live server opens; conflicting flags fail`:
    - `start.sh --dir <tmp> --no-open --port 0` → `open.log` пуст; `start.sh --dir <tmp> --open` → тот же `pid`, `open.log` содержит строку URL; `start.sh --dir <tmp> --open --no-open` → код `1`, stdout пуст, stderr JSON `{"error":"--open and --no-open are mutually exclusive"}`, `open.log` не вырос; остановить.
12. `lock busy after 20s returns JSON error`:
    - создать `<tmp>/.server/lock` с `pid` живого `sleep 30`; запустить `start.sh --dir <tmp> --no-open --port 0`; код `1`, stdout пуст, stderr JSON `{"error":"lock busy: <abs tmp>"}`; файл lock не удалён чужим скриптом; убить `sleep`, удалить lock.
13. `start failure prints JSON error`:
    - занять порт и вызвать `start.sh --dir <tmp> --no-open --port <busy>`; код `1`, stderr — валидный JSON с ключом `error`, stdout пуст; сервер не запущен.

- [ ] **Step 2: Запустить тесты и убедиться в падении**

Run: `cd .opencode/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — `start.sh`/`stop.sh` отсутствуют или тесты запуска/остановки падают.

- [ ] **Step 3: Реализовать `scripts/start.sh` и `scripts/stop.sh` (Bash 3.2)**

`start.sh`:
- `set -u` (без `-e` в циклах ожидания или с явной обработкой), `SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"`, `SLIDES_DIR` резолвить в абсолютный (`cd` + `pwd` для существующего/создаваемого пути); разобрать аргументы в цикле `while [ $# -gt 0 ]`; ошибки usage — `printf '{"error":"%s"}\n' ... >&2; exit 1`.
- `mkdir -p "$SLIDES_DIR/.server"`; затем войти в цикл до 20 с: `mkdir "$SLIDES_DIR/.server/lock"`; при успехе записать `$$` в `lock/pid`, выставить `trap cleanup EXIT` (удаляет lock только если pid внутри равен `$$`); если lock занят — прочитать pid; если pid пуст или жив — `sleep 0.1` и повтор; если мёртв — перечитать pid, убедиться, что он тот же и мёртв, удалить lock (`rm -f lock/pid; rmdir lock`) и повторить; по истечении 20 с — JSON `lock busy`.
- Под lock: функция health-check через `curl -fsS --max-time 1 "http://127.0.0.1:$port/health"` и разбор JSON через `node -e` (сверить `ok === true` и `slides_dir === target`); чтение полей `info.json` через `node -e` (без jq).
- Если `info.json` есть: pid жив → до 5 с опрашивать health своего `slides_dir`; стал здоров → вывести нормализованный info JSON одной строкой; если передан `--open` — `open "$url" >/dev/null 2>&1 || true`; выйти `0`. Если health не ожил за 5 с → `ps -p "$pid" -o command=`; если содержит `server.cjs` и `--dir <SLIDES_DIR>` → `kill -TERM`, ждать до 3 с, затем `kill -KILL`; удалить устаревший `info.json`; иначе (не совпало) — не сигналить, удалить `info.json`. Если pid мёртв — удалить `info.json`.
- Запуск нового: `nohup node "$SCRIPT_DIR/server.cjs" --dir "$SLIDES_DIR" ${PORT:+--port "$PORT"} >> "$SLIDES_DIR/.server/server.log" 2>&1 &`; ждать до 5 с появления `info.json`, живости pid и health своего `slides_dir` (шаг 0.1 с); при успехе — stdout info JSON (ровно ключи `url`, `slides_dir`, `port`, `pid`); браузер: открыть, если новый запуск и нет `--no-open` (флаг `--open` тоже открывает), `open` вызывать с `>/dev/null 2>&1 || true`; если не дождались — убить дочерний процесс, JSON `server failed to start`, код 1.
- Живой сервер: браузер открывать только при `--open`; при `--no-open` и `--open` одновременно — ошибка до запуска.

`stop.sh`:
- разбор `--dir`; `mkdir -p "$SLIDES_DIR/.server"`? достаточно читать; при отсутствии `info.json` — `{"stopped":false}`; прочитать `pid`, `port`; если pid не число или `kill -0 "$pid"` не проходит — удалить `info.json`, вывести `{"stopped":false}`, код `0`.
- Проверка свой/чужой: `GET /health` на `port` (curl max-time 1) и `slides_dir === SLIDES_DIR` → свой; иначе `ps -p "$pid" -o command=` содержит `server.cjs` и `--dir <SLIDES_DIR>` → свой (зависший); иначе — чужой: не сигналить, удалить `info.json`, вывести `{"stopped":false}`, код `0`.
- Свой: `kill -TERM "$pid"`; ждать до 3 с (`kill -0` каждые 0.1 с); если жив — `kill -KILL "$pid"`; дождаться/проверить завершение; удалить `info.json`; вывести `{"stopped":true,"port":<port>}`, код `0`.

- [ ] **Step 4: Прогнать тесты и синтаксис**

Run: `cd .opencode/skills/slides && bash -n scripts/start.sh && bash -n scripts/stop.sh && node --test scripts/`
Expected: PASS (все тесты, 0 fail; тесты lock/чужого PID занимают ~30 с).

- [ ] **Step 5: Закоммитить**

```bash
git add .opencode/skills/slides/scripts/start.sh .opencode/skills/slides/scripts/stop.sh .opencode/skills/slides/scripts/cli.test.cjs
git commit -m "feat(slides): add start and stop scripts with tests"
```

## Spec Follow-ups (не блокирует Approve)

- **M1 (§6.3):** Content-Type/тела ошибок (`Forbidden\n`, `Not found\n`, `Method not allowed\n`, `Bad request: missing deck\n`, `Bad request: invalid deck\n`), `Allow: GET`, `<p>Колод пока нет</p>` и порядок Host → метод → путь зафиксированы в Global Constraints и тестируются в Task 1 (тесты 2–4).
- **M2 (§6.2/§7):** точные тексты ошибок `slides server: port <n> is in use\n` и `slides server: no free port after 50 attempts (from <base>)\n` зафиксированы в Task 1 и покрыты тестами 6–7.
- **M3 (§6.9):** сериализация `stop.sh` с `start.sh` общим lock — в этой фиче не реализуется (в спеке помечено «опционально»); гонка start/stop маловероятна, оставлена отдельным follow-up; не блокирует Approve.
- **N1 (§6.11):** права `guide` намеренно не задаются (права OpenCode по умолчанию, spec §6.11); при первом запуске OpenCode может запросить подтверждение bash/write — принятый компромисс; Task 2.
- **N2 (§6.11):** правила содержимого не дублируются в промпте `guide`, оставлена ссылка на reference `SKILL.md`; Task 2.

## Spec Coverage Matrix

| Требование spec | Задача |
|---|---|
| §1, §2: локальный скилл + сервер + агент `guide`, колоды в `.slides/`, live-reload, простота, сохранение колод | Tasks 1–3 |
| §3: не-цели (глобально, экспорт, картинки, интерактив, авторизация) | не реализуются; Global Constraints |
| §4: окружение (macOS, Node ≥18, без зависимостей), локальные пути, язык обсуждения | Tasks 1–3; Global Constraints |
| §5: выбранный подход (локальный сервер + скилл) | Tasks 1–3 |
| §6.1: файлы скилла `SKILL.md`, `server.cjs`, `start.sh`, `stop.sh`, `template.html`, `server.test.cjs`, `cli.test.cjs`; `.gitignore` | Task 1 (server/template/test), Task 2 (SKILL), Task 3 (start/stop/cli.test) |
| §6.1: агент `.opencode/agents/guide.md` | Task 2 |
| §6.1: `.opencode/skills/slides/**` и агент не игнорируются git; `/.slides/` игнорируется | Task 3 tests (test 1) |
| §6.2: CLI `--dir`/`--port`, создание `slidesDir`/`.server`, `127.0.0.1` | Task 1 |
| §6.2: порт по умолчанию 4517/saved, +50 попыток, явный занятый `--port` без фолбэка, `--port 0`, запись `.server/port` mode 600 | Task 1 (тесты 1, 6, 7) |
| §6.2: атомарный `info.json` mode 600, stdout `server-started`, сообщение исчерпания портов | Task 1 (тест 1, 7) |
| §6.2: `SIGTERM`/`SIGINT`/idle shutdown, удаление `info.json`, сохранение `.server/port`, exit 0 | Task 1 (тесты 1, 8) |
| §6.2: `Host` guard `localhost`/`127.0.0.1` → иначе 403; `Cache-Control: no-store` | Task 1 (тесты 2–4) |
| §6.3: `GET /` список, валидные имена, сортировка mtime desc/name asc, ссылки `/d/<name>`, «Колод пока нет» | Task 1 (тест 3) |
| §6.3: `GET /d/<topic>` валидация, оборачивание в шаблон, 404; фрагмент без секций → «Пустая колода» | Task 1 (тест 3) |
| §6.3: `GET /events?deck=` отсутствует/невалиден → 400; валидный без файла принимается | Task 1 (тест 4) |
| §6.3: `GET /health` JSON с `slides_dir` | Task 1 (тест 1) |
| §6.3: прочие пути 404, не-GET 405, тело/Content-Type/порядок проверок | Task 1 (тесты 2–4) |
| §6.3: подстановка `<!-- CONTENT -->` и `const DECK = "__DECK__";` | Task 1 |
| §6.4: SSE заголовки, `: connected`, heartbeat 15 с | Task 1 (тест 4 + реализация) |
| §6.4: `fs.watch` + polling 1000 мс, debounce 150 мс, дедуп mtime+size, ошибки watch не роняют сервер | Task 1 (тест 5 + реализация) |
| §6.4: SSE-событие `reload` только своей теме; валидная тема без файла | Task 1 (тест 4) |
| §6.4: клиент EventSource, `reload` → `location.reload()`, `error` → оверлей и `disconnected`, первый `open` не перезагружает, повторный после ошибки — перезагружает | Task 1 (шаблон + тест 10) |
| §6.5: idle timeout 8 ч, env `SLIDES_IDLE_TIMEOUT_MS`/`SLIDES_IDLE_CHECK_MS`; SSE/heartbeat не активность; HTTP-запросы и файлы — активность; переподключение вкладки | Task 1 (тесты 8, 9) |
| §6.6: полный HTML, meta/viewport/title, inline CSS/JS, системные шрифты | Task 1 (шаблон + тест 10) |
| §6.6: `.stage` 16:9 `container-type: size`, `cqw` + `max()`, без `transform: scale`, активная секция, счётчик, хеш `#N`, клавиши навигации, цвета и акцент `#2563eb` | Task 1 (шаблон + тест 10) |
| §6.7: базовые элементы и пять блоков (CSS-селекторы) | Task 1 (шаблон + тест 10); Task 2 (reference в SKILL.md) |
| §6.7: правила содержимого (одна мысль, ≤5 строк, цифры крупно, без картинок/библиотек) | Task 2 |
| §6.8: аргументы `start.sh` и `--dir` по умолчанию | Task 3 (тесты 2, 3) |
| §6.8: `mkdir -p <slidesDir>/.server`, атомарный lock, pid внутри, trap, ожидание 20 с, «lock busy» | Task 3 (тесты 4, 5, 12) |
| §6.8: живой сервер (pid + `/health` + `slides_dir`) — переиспользование, вывод JSON, браузер только `--open` | Task 3 (тесты 1–4, 11) |
| §6.8: живой pid с плохим health: 5 с ретраи, cmdline guard, SIGTERM/3 с/SIGKILL, чужой PID не трогать | Task 3 (тесты 7, 8) |
| §6.8: чужой процесс на порту не переиспользуется и не убивается | Task 3 (тест 6) |
| §6.8: запуск `nohup node ...`, лог `.server/server.log`, ожидание готовности, вывод info JSON, ошибки JSON | Task 3 (тесты 2, 13) |
| §6.8: матрица браузера, взаимоисключение `--open`/`--no-open`, `open` не фатален | Task 3 (тесты 1–2, 11) |
| §6.8: повторный/параллельный вызовы, устаревший `pid`/`info.json`, переиспользование saved-порта, idle-перезапуск | Task 3 (тесты 2–5) |
| §6.9: `stop.sh` чтение `info.json`, мёртвый pid → `stopped:false`, проверка health/cmdline, свой → SIGTERM/3 с/SIGKILL, удаление info, JSON, чужой не трогает | Task 3 (тесты 9, 10) |
| §6.10: SKILL.md frontmatter/триггер, порядок команд, топик, ответ, reference с примером и пятью блоками, правила, brainstorming не используется, `--open`, `stop.sh`, язык | Task 2 (и static-тест Task 3) |
| §6.11: `guide.md` frontmatter `description`/`mode: primary`, роль, подключение скилла `slides`, порядок, короткий ответ + ссылка, короткие ответы без слайдов, ссылка на reference, единственный визуальный канал | Task 2 (и static-тест Task 3) |
| §7: автотесты сервера (health, Host, `/d`, `/`, SSE, polling, idle, busy port) | Task 1 |
| §7: автотесты скриптов (start/stop, повтор, параллель, чужой процесс, зависший свой, `--open`, флаги, lock busy) | Task 3 |
| §7: проверки проекта и агента (`git check-ignore`, frontmatter/тело `guide`) | Task 3 (тест 1) |
| §7: ручная E2E-проверка в браузере (мягкая) | Manual E2E после Task 3 (см. ниже) |
| §8: вне скоупа (глобально, экспорт, шаринг, картинки, темы, интерактив, live-список `/`, мультиюзер) | не реализуется |

## Regression Risk

Сигналов матрицы риска нет: фича добавляет новый изолированный локальный инструмент (`.opencode/...`) и не меняет существующий код, контракты или данные проекта; миграций/breaking changes нет, существующего публичного API нет. Regression entry не создаётся; cross-entry reconciliation — no-op (`regression/entries/` отсутствует).

## Manual E2E (soft, после Task 3)

Не блокирует merge при фиксации результата на гейте 17:
- открыть колоду с 2+ слайдами, проверить сцену 16:9 и читаемость;
- листание `←`/`→`/пробел/`Home`/`End`, счётчик `N / M`, изменение `#N` без записей истории;
- изменить файл колоды при открытой вкладке — браузер перезагружается и остаётся на том же `#N`;
- остановить сервер (`stop.sh`) — оверлей «Сервер слайдов остановлен — переподключаюсь…»; запустить снова — вкладка переподключается сама;
- короткий вопрос агенту `guide` — ответ без слайдов; визуальный вопрос — короткий текст + ссылка на слайд.
