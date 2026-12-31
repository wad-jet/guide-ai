# Справочник HTTP API slides-qa

[Назад к оглавлению](../index.md)

## Назначение

Справочник описывает локальные HTTP-маршруты второго интерфейса к активной OpenCode-сессии и генерации колод. Все запросы доступны только на `127.0.0.1`; внешняя сеть не используется.

## Маршруты

| Метод и путь | Назначение | Успех |
|---|---|---|
| `GET /api/sessions/<session_id>/state` | Состояние панели «Чат»: сессия, сообщения, задачи, активный вопрос | `200` JSON |
| `POST /api/sessions/<session_id>/questions` | Создать вопрос; тело `{text, scope, slide?}` | `202 {task_id}` |
| `POST /api/sessions/<session_id>/tasks/<id>/cancel` | Отменить активный вопрос | `200` |
| `POST /api/sessions/<session_id>/undo-slide` | Отменить последнюю правку; тело `{undo_id}` | `200` |
| `POST /api/sessions/<session_id>/slides` | Сгенерировать колоду по сессии; тело `{}` | `200 {ok: true, session_id}` |
| `POST /api/sessions/<session_id>/pptx` | Экспортировать колоду в PowerPoint; тело `{}` | `200 {ok: true, session_id, fallback}` |
| `GET /api/sessions/<session_id>/pptx` | Скачать готовую презентацию `.pptx` | `200` (файл `.pptx`) |

Колода адресуется идентификатором сессии: файл `<project-root>/.slides/<session_id>.html` и страница `/d/<session_id>`. Отдельный реестр привязок не используется.

## Состояние

`GET /api/sessions/<session_id>/state` возвращает:

```json
{
  "deck": "<session_id>",
  "session": { "suffix": "1aGm", "busy": false },
  "running": { "task_id": "q_...", "deck": "<session_id>", "stopping": false },
  "messages": [],
  "tasks": []
}
```

- `session` — `{suffix, busy}`: `suffix` — последние четыре символа `session_id` (короткая подсказка; полный идентификатор не возвращается), `busy` — занятость сессии для блокировки ввода в чате.
- `session.busy` — `true` без вызова CLI, если в этой колоде активен собственный вопрос; иначе берётся из кэша фоновой проверки `/api/session/active`. `GET state` не ждёт CLI: при пустом или устаревшем кэше запускается не более одной фоновой проверки; ошибка или таймаут сохраняют последнее известное значение (или `false`, если кэша нет).
- `running` — глобальный активный или останавливающийся вопрос; `null`, если вопросов нет.
- `messages[]`: `id`, `role` (`user|assistant|system`), `text`, `scope`, `slide`, `task_id`, `undo_id` (опционально), `created_at`.
- `tasks[]`: `id`, `title`, `status` (`running|done|error|cancelled`), `scope`, `slide`, `created_at`, `started_at`, `finished_at`, `error_code`.

## Правила POST

- Только `Content-Type: application/json`, тело не больше 64 КБ.
- `Origin` обязателен и должен совпадать с `http://127.0.0.1:<port>` или `http://localhost:<port>`.
- Ошибки возвращаются как `{ "error": "...", "code": "..." }`.
- `scope`: `slide` (нужен `slide` — целое ≥ 1), `deck` или `general`.

## Генерация колоды: `POST /api/sessions/<session_id>/slides`

Запускает агента в сессии `<session_id>` и создаёт колоду по накопленному контексту этой сессии; для сессии без содержательного контекста — один вводный слайд «О чём поговорим?».

- Тело запроса: `{}` (пустой JSON-объект; незнакомые поля игнорируются).
- Успех: `200 { "ok": true, "session_id": "<session_id>" }` — файл `.slides/<session_id>.html` создан и прошёл проверку разметки.
- Сервер запускает `opencode run --session <session_id> --format json --auto <промпт>` в корне проекта сессии (без `--agent`: генерация работает в сессиях любых проектов).
- «Слайды есть» = у сессии существует **валидный** файл колоды: существующая валидная колода → `409 ALREADY_EXISTS` (перезапись не выполняется); невалидный файл не считается колодой и перезаписывается.
- Генерация синхронная и одновременная только одна: повторный запрос во время генерации → `409 BUSY`. Если сессия занята другим активным запросом → `409 SESSION_BUSY`.
- При ошибке сгенерированный файл удаляется: невалидная колода → `502 INVALID_DECK`, ошибка запуска/завершения CLI или переполнение буфера вывода → `502 GENERATION_FAILED`; таймаут (процесс CLI завершается) → `504 TIMEOUT` с лимитом `SLIDES_GENERATE_TIMEOUT_MS`.
- Защита та же, что у остальных POST (`Origin`, `Content-Type: application/json`, JSON-объект, тело не больше 64 КБ — см. «Правила POST»).
- В ответах и логах нет сырого вывода CLI (`stdout`/`stderr`): возвращаются только безопасные сообщения и коды.

## Экспорт колоды в PowerPoint

`POST /api/sessions/<session_id>/pptx` запускает экспорт колоды `.slides/<session_id>.html` в презентацию PowerPoint.

- Тело запроса: `{}` (пустой JSON-объект; незнакомые поля игнорируются).
- Защита та же, что у остальных POST (`Origin`, `Content-Type: application/json`, JSON-объект, тело не больше 64 КБ — см. «Правила POST»).
- Успех: `200 { "ok": true, "session_id": "<session_id>", "fallback": false|true }`. `fallback: false` — ИИ-переработанный план прошёл `validatePlan` и `planPreservesDraft`, и сервер собрал `.pptx` из него (так же `fallback: false` при восстановлении плана командой `plan`, если восстановленный план прошёл проверки). `fallback: true` — использован черновой план: сбой/таймаут ИИ, переполнение буфера, отказ проверки плана ИИ или ошибка сборки из него. В обоих случаях `.pptx` собирает сервер.
- Файлы лежат рядом с колодой: `.slides/<session_id>.pptx.plan.json` (черновой и принятый план) и `.slides/<session_id>.pptx` (готовая презентация).
- До запуска ИИ сервер удаляет прежний `.pptx`, строит и атомарно записывает черновой план. Затем запускает `opencode run --session <session_id> --format json --auto <промпт>` (без `--agent`, субагент `slide-pptx` опционален). Таймаут — `SLIDES_EXPORT_TIMEOUT_MS` (по умолчанию `180000`), лимит захваченного вывода процесса — 2 МБ (сумма `stdout + stderr`). Таймаут ИИ не является отдельной ошибкой: экспорт продолжается fallback-сборкой из чернового плана.
- Итоговый `.pptx` всегда пересобирается сервером из принятого плана (`buildPptx` → `validatePptx` → `writePptxAtomic`), даже если ИИ записал свой файл. При отказе плана ИИ в лог пишется `export fallback deck=<id> reason=<safe-code>`, ответ остаётся `200` с `fallback: true`.
- Параллельность и занятость: экспорт и вопрос/правка по **другой** колоде идут параллельно. Во время экспорта той же колоды `POST /api/sessions/<session_id>/questions` и `POST /api/sessions/<session_id>/undo-slide` получают `409 SESSION_BUSY`, а `GET /api/sessions/<session_id>/state` отдаёт `session.busy: true`. После остановки зависшего ИИ сервер до `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` (по умолчанию и максимум `2000` мс) ждёт снятия сессии из active-map; если ожидание истекло, следующий запрос к этой же колоде может **кратковременно** получить `409 SESSION_BUSY`.

`GET /api/sessions/<session_id>/pptx` отдаёт готовый файл `.slides/<session_id>.pptx`.

- Проверяется `Host` и валидный `session_id`; поддерживаются только `POST` и `GET`, прочие методы → `405 METHOD_NOT_ALLOWED`.
- Если файла нет или он не проходит `validatePptx` → `404 NOT_FOUND` с сообщением «Презентация ещё не собрана».
- Успех `200` с заголовками: `Content-Type: application/vnd.openxmlformats-officedocument.presentationml.presentation`, `Content-Disposition: attachment; filename="<session_id>.pptx"`, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; тело — байты файла.

## HTTP-коды ошибок API

Ошибки API возвращаются как `{ "error": "...", "code": "..." }`.

| HTTP | Код | Когда |
|---|---|---|
| `400` | `BAD_REQUEST` | Неверный `Content-Type`, некорректный JSON, невалидные `text`/`scope`/`slide` |
| `403` | `FORBIDDEN` | Отсутствует или не совпадает `Origin` |
| `404` | `NOT_FOUND` | Несуществующая колода, задача, чужой `undo_id`, маршрут или ещё не собранная презентация (экспорт) |
| `404` | `SESSION_NOT_FOUND` | Генерация или экспорт: сессия не найдена в OpenCode |
| `405` | `METHOD_NOT_ALLOWED` | Неподдерживаемый метод маршрута |
| `409` | `ALREADY_EXISTS` | Генерация: валидная колода сессии уже существует |
| `409` | `NO_PROJECT` | Генерация или экспорт: не удалось определить корень проекта сессии |
| `409` | `BUSY` | Генерация: уже идёт другая генерация; экспорт: уже идёт экспорт или генерация; вопросы: уже выполняется или останавливается вопрос; undo: отмена правки по колоде с активным вопросом |
| `409` | `INVALID_DECK` | Экспорт: колода не прошла проверку разметки |
| `409` | `SESSION_BUSY` | Генерация, экспорт, вопрос или undo: сессия занята другим запросом |
| `409` | `NOT_RUNNING` | Попытка отменить завершённую задачу |
| `409` | `STALE_UNDO` | Правка уже устарела или файл изменился |
| `413` | `PAYLOAD_TOO_LARGE` | Тело запроса больше 64 КБ |
| `500` | `IO_ERROR` | Не удалось восстановить файл колоды при отмене правки |
| `500` | `INTERNAL_ERROR` | Внутренняя ошибка сервера |
| `502` | `EXPORT_FAILED` | Экспорт: не удалось удалить прежний `.pptx`, построить/записать черновой план **до запуска ИИ** (ИИ не запускается, прежний `.pptx` уже удалён) либо собрать/записать итоговый `.pptx` **после ИИ** |
| `502` | `GENERATION_FAILED` | Генерация: ошибка запуска/завершения CLI или переполнение буфера вывода |
| `502` | `INVALID_DECK` | Генерация: созданная колода не прошла проверку разметки |
| `502` | `INVALID_PPTX` | Экспорт: собранный сервером `.pptx` не прошёл `validatePptx` |
| `504` | `TIMEOUT` | Генерация: превышен таймаут `SLIDES_GENERATE_TIMEOUT_MS` |

При экспорте отдельного кода `TIMEOUT` нет: таймаут ИИ приводит к fallback-сборке из чернового плана. Код `BUILD_FAILED` — это код CLI `export-pptx.cjs build` (переполнение лимита 20 МБ), в HTTP-ответах он не используется.

## Коды ошибок задач (`task.error_code`)

| Код | Когда |
|---|---|
| `SESSION_BUSY` | Сессия занята другим запросом |
| `SESSION_NOT_FOUND` | Сессия не найдена или удалена |
| `TIMEOUT` | Вопрос не завершился за отведённое время |
| `PARSE_ERROR` | Не удалось разобрать поток событий OpenCode |
| `EMPTY_RESPONSE` | В ответе нет финального текста ассистента |
| `CLI_ERROR` | Ошибка запуска/preflight CLI, ненулевой код выхода или превышен лимит буфера |
| `CANCELLED` | Запрос отменён вручную или при остановке сервера |

## Переменные окружения

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `SLIDES_QA_TIMEOUT_MS` | `120000` | Таймаут вопроса |
| `SLIDES_QA_HOLD_TIMEOUT_MS` | `30000` | Максимальное ожидание остановки агента |
| `SLIDES_QA_POLL_INTERVAL_MS` | `250` | Интервал проверки активности сессии |
| `SLIDES_QA_BUSY_TTL_MS` | `1000` | TTL кэша `session.busy` для `GET state` |
| `SLIDES_QA_BUSY_TIMEOUT_MS` | `2000` | Таймаут одной фоновой проверки активности сессии |
| `SLIDES_QA_OPENCODE_BIN` | `opencode` | Путь к исполняемому CLI (тестовый seam) |
| `SLIDES_GENERATE_TIMEOUT_MS` | `180000` | Таймаут генерации колоды по кнопке |
| `SLIDES_EXPORT_TIMEOUT_MS` | `180000` | Таймаут экспорта в PowerPoint (при превышении — fallback на черновой план) |
| `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` | `2000` | Ожидание снятия сессии из active-map после остановки ИИ при экспорте (по умолчанию и максимум `2000`) |

Экспорт колоды и вопрос/правка по **другой** колоде идут параллельно. При истечении `SLIDES_EXPORT_ACTIVE_RELEASE_WAIT_MS` до снятия active-map следующий запрос к той же колоде может кратковременно получить `409 SESSION_BUSY`. Во время экспорта той же колоды `POST /api/sessions/<session_id>/questions` и `POST /api/sessions/<session_id>/undo-slide` получают `409 SESSION_BUSY`, а `/state` отдаёт `session.busy: true`.

## Связанные разделы

- [Как задавать вопросы по слайдам](../how-to/use-slides-qa.md)
- [Проекты, сессии и слайды в Guide](../how-to/projects-and-sessions.md)
