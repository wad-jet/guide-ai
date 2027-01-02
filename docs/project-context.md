# Контекст проекта Guide (слайды и обсуждения в OpenCode)

> Постоянный контекст проекта для пайплайна maestro. Создан 2026-12-20
> (черновик по репозиторию и ответу пользователя; обновляйте по мере изменений).

## 1. Название и назначение

Guide — локальный инструмент для наглядных обсуждений с агентом OpenCode:
агент-гид показывает короткие слайды в браузере (локальный сервер без
зависимостей), а пользователь обсуждает варианты, смотрит сравнения, расчёты
и планы.

Проект объединяет:

- правила и агента Guide (`guide/agents/guide.md`,
  `guide/commands/guide-models.md`,
  `guide/commands/guide-test-agents.md`), скилл `slides`
  (`guide/skills/slides/`); `.opencode/` — локальная установка/конфиги,
  публичный источник — `guide/`;
- локальный HTTP-сервер слайдов (`guide/skills/slides/scripts/server.cjs`,
  `sessions.cjs`, `qa.cjs`, `pptx.cjs`, `export-pptx.cjs`,
  `migrate-decks.cjs`, `start.sh`, `stop.sh`);
- шаблон страницы колоды с панелью «Чат» и кнопкой «Экспорт в PowerPoint»
  (`template.html`: `.pptx` через ИИ-переработку плана и fallback на
  черновой план);
- пользовательскую документацию (`manual_docs/`); обсуждения живут в
  сессиях OpenCode, колоды — в `.slides/` соответствующих проектов.

- **Пользователи:** владелец проекта на своей машине; локальный запуск на
  `127.0.0.1`, один локальный сервер.
- **Тип проекта:** локальный Node.js-сервер + bash-скрипты + правила/скиллы
  OpenCode. Не библиотека и не публичный сервис.

## 2. Цели и метрики успеха

- Наглядное обсуждение: ответ длиннее абзаца сопровождается слайдами
  (сравнения, цифры, шаги, за/против).
- Единица работы — сессия OpenCode: одна сессия = одна колода
  `.slides/<session_id>.html`; ключ связи — `session_id` в имени файла,
  реестра привязок нет. Топик Guide = проект OpenCode: проекты и сессии
  создаются только в OpenCode, Guide их не создаёт.
- Главная страница показывает дерево «проект OpenCode → корневые сессии»;
  у сессии с валидной колодой — ссылка `/d/<session_id>`, без колоды —
  кнопка генерации слайдов.
- Простота: без npm-зависимостей и внешних сервисов — только встроенные
  модули Node.js, HTML/CSS/JS и Bash 3.2.
- Критерии успеха: тесты `node --test` зелёные; сервер, панель «Чат» и
  Guide работают локально; `manual_docs/` соответствует фактическому
  поведению.
- **Вне scope:** мультипользовательский/сетевой доступ, облачное
  развёртывание, импорт истории/контекста между сессиями, несколько колод
  у одной сессии.

## 3. Стек технологий

- **Языки/платформы:** Node.js ≥ 18 (встроенные модули `node:http`,
  `node:fs`, `node:child_process`, `node:test`), ноль npm-зависимостей;
  Bash 3.2 (macOS); HTML/CSS/vanilla JS в `template.html` и серверном рендере
  главной страницы.
- **Опциональные системные рендереры (для SVG-картинок в `.pptx`):** npm-зависимостей
  по-прежнему нет, но экспорт может использовать установленные в ОС утилиты —
  `sips` (macOS), `rsvg-convert`/Chrome/Chromium/Edge (Linux), Chrome/Edge
  (Windows); при отсутствии/сбое — деградация до текстовой подписи `visual.label`.
- **Внешние инструменты:** OpenCode CLI/API (`opencode run`,
  `opencode api get /api/project`,
  `opencode api get /api/session?parentID=null&limit=200`) — проекты,
  сессии, заголовки.
- **Хранилище:** файлы — колоды `.slides/<session_id>.html` в корне
  проекта сессии (вне git); состояние сервера — `.slides/.server/`
  (`info.json`, `port`; mode 600).
- **Миграции:** разовая `migrate-decks.cjs` — переименование старых колод
  `<topic>.html` → `<session_id>.html` по прежнему
  `.slides/.server/sessions.json`.
- **Инструменты:** тест-раннер `node --test`; проверка синтаксиса —
  `node --check` для `.cjs` и `bash -n` для `.sh`; менеджера пакетов нет.
- **Версионирование:** релизы не нумеруются (нет `package.json`, changelog-
  версии нет); версия установки — файл `guide/VERSION` (semver, введён
  2027-01-02), её печатают `guide-install.sh`/`guide-update.sh` и копируют
  в `<target>/guide-version`.

## 4. Архитектура

- **Слои:** HTTP-маршруты → сервисы (`qa.cjs` — панель «Чат»; `sessions.cjs`
  — модель проектов/сессий; рендер главной и SSE — в `server.cjs`) →
  файловая система и OpenCode CLI.
- **Ключевые потоки:**
  - Guide пишет колоду `.slides/<session_id>.html` в корне проекта сессии;
    сервер отдаёт `/d/<session_id>`, следит за файлом и шлёт `reload` по
    SSE (`/events?deck=<session_id>`).
  - Панель «Чат»: браузер → `POST /api/sessions/<session_id>/questions` →
    `qa.cjs` запускает `opencode run --session <session_id>` → агент правит
    колоду/отвечает; статус — `GET /api/sessions/<session_id>/state`,
    отмена — `/tasks/<id>/cancel`, откат — `/undo-slide`.
  - Генерация по кнопке: главная → `POST /api/sessions/<session_id>/slides`
    (тело `{}`) → `opencode run --session <session_id> --format json
    --auto <промпт>` (без `--agent`) пишет колоду по накопленному контексту
    сессии; невалидный результат удаляется, успех — `200 {ok, session_id}`.
  - Экспорт в PowerPoint: браузер → `POST /api/sessions/<session_id>/pptx`
    (тело `{}`) → `opencode run --session <session_id> --format json --auto
    <промпт>` (без `--agent`, субагент `slide-pptx` опционален) →
    `pptx.cjs` строит черновой план, ИИ перерабатывает `.pptx.plan.json`,
    сервер проверяет план (`validatePlan` + `planPreservesDraft`) и всегда
    сам пересобирает `.pptx` (`buildPptx` → `validatePptx` →
    `writePptxAtomic`); при сбое ИИ/плана — fallback на черновой план;
    скачивание — `GET /api/sessions/<session_id>/pptx`.
  - Субагенты Guide: Guide пишет черновик колоды → `slide-charts`/
    `slide-images` возвращают фрагменты inline `<svg>` (при необходимости) →
    `slide-designer` правит файл колоды сам (после любого изменения слайдов) →
    `validate-deck.cjs` проверяет колоду в терминальном потоке → ответ со
    ссылкой на колоду; панель «Чат» дополнительно валидирует колоду на
    сервере.
  - Главная `/`: lookup через OpenCode CLI (`api get /api/project`,
    `api get /api/session?parentID=null&limit=200` + курсоры), дерево
    «проект → корневые сессии», безопасная деградация при недоступном
    OpenCode (сообщение вместо дерева).
- **Границы:** сервер слушает только `127.0.0.1`; колоды — в `.slides/`
  проектов сессий; внешние ресурсы на страницах не используются.

## 5. Домены / модули

- `guide/skills/slides/scripts/server.cjs` — HTTP-сервер: `/`,
  `/d/<session_id>`, `/events`, `/health`,
  `/api/sessions/<session_id>/state|questions|tasks/<id>/cancel|undo-slide|slides|pptx`,
  SSE и watcher колод.
- `guide/skills/slides/scripts/pptx.cjs` — экспорт колоды в `.pptx`:
  `deckHtmlToPlan` (в т. ч. необязательное поле `visual.svg`),
  `validatePlan`, `planPreservesDraft` (в т. ч. сохранность изображений
  `images_changed`), `prepareImages` (дедупликация/лимиты рендера), собственный
  ZIP-writer/reader и OOXML-пакет с media-частями `ppt/media/imageN.png` и
  `<p:pic>`, `buildPptx(plan, options)`, `validatePptx` (в т. ч. проверки
  PNG/связей изображений), `writePptxAtomic` (без внешних зависимостей).
- `guide/skills/slides/scripts/svg-render.cjs` — растеризация inline SVG в
  PNG через опциональные системные рендереры (`sips` → Chrome/Chromium/Edge
  на macOS, `rsvg-convert` → Chrome-семейство на Linux, Chrome/Edge на
  Windows): выбор кандидатов по ОС, целевой размер (2× viewBox, 640…2560),
  общий бюджет рендера на сборку, валидация PNG, очистка temp-каталога;
  при недоступности — `{ok:false}` и подпись вместо картинки.
- `guide/skills/slides/scripts/export-pptx.cjs` — CLI
  `plan --deck --out` / `build --plan --out` / `check --file` (JSON в
  stdout, коды ошибок в stderr, атомарная запись).
- `guide/skills/slides/scripts/sessions.cjs` — модель проектов/сессий
  OpenCode: разбор `/api/project` и страниц `/api/session`, дерево главной
  страницы, путь колоды `deckPath`.
- `guide/skills/slides/scripts/qa.cjs` — сервис вопросов по слайдам:
  запуск и остановка `opencode run`, busy-lock, undo, guard-снимок колоды;
  `validateDeckHtml` допускает безопасное подмножество inline SVG;
  `validateSvgFragment` — та же проверка для одного SVG-фрагмента из плана.
- `guide/skills/slides/scripts/migrate-decks.cjs` — разовая миграция
  старых колод: по записям прежнего `.slides/.server/sessions.json`
  переименовывает `<topic>.html` → `<session_id>.html`; идемпотентен,
  ничего не перезаписывает, оставляет резервную копию `.bak`.
- `guide/skills/slides/scripts/validate-deck.cjs` — CLI-проверка файла
  колоды по правилам `validateDeckHtml` (JSON `{ok}` / `{ok:false,reason}`).
- `guide/skills/slides/scripts/guide-models.cjs` — CLI выбора моделей
  субагентов (`list`/`current`/`set`/`unset`) в локальном
  `.opencode/opencode.json` (или `<opencode-dir>/opencode.json`);
- `guide/skills/slides/scripts/guide-test-agents.cjs` — CLI проверки
  субагентов Guide (`prep`/`check-designer`/`check-svg --stdin`/`cleanup`),
  временный каталог `.slides/.server/guide-test-agents/`.
- `guide/skills/slides/scripts/template.html` — шаблон страницы колоды,
  панели «Чат» и кнопки «Экспорт в PowerPoint» со статусом (CSS для
  inline `<svg>`).
- `guide/skills/slides/scripts/start.sh`, `stop.sh` — запуск/остановка
  сервера.
- `guide/agents/guide.md`, `guide/commands/guide-models.md`,
  `guide/commands/guide-test-agents.md` — правила Guide (колода сессии,
  панель «Чат», делегирование субагентам), команда выбора моделей и команда
  `/guide-test-agents` для проверки субагентов.
- `guide/agents/slide-designer.md`, `slide-charts.md`, `slide-images.md` —
  субагенты Guide: финальное оформление (правит `.slides/**`), графики и
  схемы, векторные иллюстрации (возвращают фрагмент `<svg>…</svg>`).
- `guide/agents/slide-pptx.md` — служебный субагент экспорта в PowerPoint:
  модель сессии, права только `.slides/**`, правит только файл плана, не
  входит в `/guide-models` и `/guide-test-agents`.
- `guide/opencode.example.json` — пример локальной конфигурации с
  `agents.<id>.model` для трёх субагентов; сам `.opencode/opencode.json` вне
  git (в `.gitignore`).
- `guide/` — публичный источник Guide (агенты, команды, скилл slides и
  тесты); `.opencode/` — локальная установка/конфиги, обновляется скриптами
  `guide-install.sh` / `guide-update.sh`.
- `manual_docs/` — пользовательская документация (how-to, reference);
  `.slides/` — колоды (вне git); `regression/` — реестр рисков регрессии;
  `docs/superpowers/` — спеки и планы Guide.

## 6. Ограничения и допущения

- Только loopback (`127.0.0.1`), без аутентификации: локальный личный
  инструмент; API проверяет `Host`/`Origin`.
- Ноль внешних зависимостей; Node.js ≥ 18; Bash 3.2 (macOS, без GNU-утилит).
- Сырой stdout/stderr OpenCode CLI не логируется; внешние данные (заголовки
  сессий, имена проектов, тексты) экранируются как HTML.
- Сервер один: запускается из корня проекта Guide, обслуживает
  проекты/сессии OpenCode этой машины; колода каждой сессии лежит в
  `.slides/` её проекта, fallback — каталог `--dir`, когда справочник
  OpenCode недоступен.
- Проекты и сессии OpenCode — источник данных главной; Guide их не создаёт
  и не переименовывает.
- Тесты используют fake-opencode и временные каталоги, не трогая `.slides`
  проекта.

## 7. Риски

- **Зависимость от OpenCode CLI/API:** недоступность, таймаут или смена
  формата → главная показывает безопасное сообщение вместо дерева,
  генерация и чат возвращают понятные ошибки.
- **Удалённая сессия OpenCode:** колода остаётся файлом, но генерация и
  чат по ней возвращают «Сессия не найдена»; колода без сессии не
  показывается на главной и не удаляется автоматически.
- **Гонки с панелью «Чат»:** ручная правка колоды во время активного запроса
  запрещена.
- **Хрупкость тестов:** дочерние процессы, таймауты, переменные окружения —
  нужны изолированные workspace и управляемые задержки.
- **Совместимость Bash 3.2 и macOS** в скриптах.
- **Утечка секретов** через логи/промпты: не логировать сырой вывод CLI, не
  коммитить `.env`-подобные файлы.

## 8. Команда и процессы

- Git flow maestro: ветки `feature/<kebab-case>`, `fix/<kebab-case>`,
  `hotfix/<kebab-case>` от `main`; merge — только после явного approve на
  гейте 17 (⚑1).
- Процесс: maestro pipeline (spec → plan → SDD с per-task review →
  manual-docs → финальные проверки → финальное ревью → merge).
- Спеки и планы — в `docs/superpowers/specs/` и `docs/superpowers/plans/`.
- CI/CD: нет (локальный проект); проверки запускаются локально.

## 9. Критерии приёмки качества

- **DoD:** тесты `node --test` зелёные; новые/изменённые публичные «швы»
  покрыты тестами; `manual_docs/` обновлена при изменении пользовательского
  поведения/API; ревью без открытых Critical/Important; секреты не
  закоммичены (SEC-3).
- Числовой метрики покрытия тестами нет.
- Критерии ревью по типу артефакта: built-in дефолты maestro
  (переопределений нет).
- Gate-критерии перед merge: зелёные проверки шага 15, финальное ревью
  шага 16, явный approve гейта 17.

## 10. Тестирование

- Unit/интеграция: `node --test` в `guide/skills/slides` (`server.test.cjs`,
  `sessions.test.cjs`, `migrate-decks.test.cjs`, `qa.test.cjs`, `cli.test.cjs`,
  `install.test.cjs`, `guide-models.test.cjs`, `guide-test-agents.test.cjs`,
  `validate-deck.test.cjs`, `pptx.test.cjs`, `export-pptx.test.cjs`,
  `svg-render.test.cjs`),
  fake-opencode CLI (включая экспортные режимы в `server.test.cjs`),
  временные каталоги, `--port 0`, управляемые задержки через control-файлы;
  статические контракты `cli.test.cjs` покрывают `slide-pptx`, `SKILL.md` и
  `manual_docs/`; `qa.test.cjs`/`pptx.test.cjs` дополнительно покрывают
  `validateSvgFragment`, `visual.svg` и сохранность изображений.
- E2E: ручная проверка в браузере на локальном сервере с реальными сессиями
  OpenCode — `[Manual]`.
- Среды: локальная машина; БД и fixtures отсутствуют.

## 11. Развёртывание и окружения

- Локальный запуск: `bash .opencode/skills/slides/scripts/start.sh` после
  `./guide-install.sh` (порт по умолчанию 4517, `127.0.0.1`); остановка —
  `stop.sh`. Глобальная установка — `./guide-install.sh --global`, запуск —
  `bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"`.
- Окружения: только локальное; Docker, CI и миграций нет.
- Переменные окружения: `SLIDES_QA_OPENCODE_BIN` (путь к OpenCode CLI),
  таймауты/интервалы для тестов и настроек сервера
  (`SLIDES_QA_*`, `SLIDES_GENERATE_TIMEOUT_MS`), экспорт в PowerPoint:
  `SLIDES_EXPORT_TIMEOUT_MS` (таймаут экспорта, default 180000) и
  `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` (ожидание снятия active-map после
  kill, default и максимум 2000).

## 12. Безопасность

- Аутентификации нет (loopback-only, проверка `Host`/`Origin` на API).
- Секреты: в коде не хранятся; `.env*`/ключи не коммитятся;
  restricted-данных в проекте нет.
- Чувствительные данные: экранирование HTML (заголовки сессий, имена
  проектов, тексты), запрет логирования сырого вывода CLI, валидация
  id колоды/сессии (`^[A-Za-z0-9_-]+$`).
- Inline SVG: whitelist тегов/атрибутов/значений в `validateDeckHtml`; запрещены
  `<script>`, `<style>`, `<foreignObject>`, `<image>`, `<a>`, `<use>`, `href`,
  `xmlns`, `class`, `style`, события `on*`, `javascript:`/`data:`/внешние URL,
  произвольные `url(...)` (только `url(#id)`), дублирующиеся `id`.
- Экспорт в PowerPoint: план ИИ недоверенный — принимается только после
  `validatePlan` и `planPreservesDraft` (в т. ч. точное сохранение
  мультимножества `visual.svg`); итоговый `.pptx` всегда
  пересобирается сервером и валидируется (`validatePptx`); OOXML без
  ссылок/изображений/OLE/макросов, текст экранируется, управляющие символы
  удаляются; скачивание — с валидированным id,
  `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-store`; промпт и вывод OpenCode CLI не логируются,
  логируется только безопасный код причины fallback.
- Рендер SVG в картинку: SVG из плана повторно проходит `validateSvgFragment`;
  запуск рендереров — только `spawnSync` с массивом аргументов и `shell: false`,
  содержимое SVG — только через temp-файл (`mkdtempSync`, очистка в `finally`);
  лимиты: ≤100 рендеров на сборку, PNG ≤5 МБ, media ≤12 МБ, 10 с на попытку,
  60 с бюджет на сборку; при превышении/сбое — деградация до текстовой подписи,
  а не падение; сырой вывод рендереров не логируется.
- Локальный `.opencode/opencode.json` не отслеживается git (`.gitignore`);
  `/guide-models` пишет модели только в локальную копию; скрипты моделей
  валидируют вход, пишут атомарно и не логируют содержимое конфига.
- `.opencode/` — локальная установка/конфиги (вне git); публичный источник
  Guide — `guide/`; установка и обновление — `guide-install.sh` /
  `guide-update.sh`; установщик никогда не перезаписывает `opencode.json` и
  не устанавливает `*.test.cjs`.
- `/guide-test-agents`: временные файлы только в
  `.slides/.server/guide-test-agents/`; `cleanup` удаляет только известные
  имена без рекурсии; сырой SVG передаётся в `check-svg --stdin` через heredoc
  с закавыченным маркером без shell-интерполяции; конфиги для вердикта не
  читаются.

## 13. Мониторинг и observability

- Собственных метрик и трейсинга нет; `/health` — проверка живости; логи
  сервера — короткие строки событий без сырых ошибок CLI; плагин maestro
  пишет логи в `.maestro/logs/`.
- Observability-команды: `none`.

## 14. Commands

### Default (root)
TEST_COMMAND: "cd guide/skills/slides && node --test"
BUILD_COMMAND: "none"
E2E_COMMAND: "none"
LINT_COMMAND: "for f in guide/skills/slides/scripts/*.cjs; do node --check \"$f\" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh"
DOCS_COVERAGE_COMMAND: "none"
OBSERVABILITY_COVERAGE_COMMAND: "none"
