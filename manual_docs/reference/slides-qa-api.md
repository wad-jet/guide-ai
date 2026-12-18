# Справочник HTTP API slides-qa

[Назад к оглавлению](../index.md)

## Назначение

Справочник описывает локальные HTTP-маршруты второго интерфейса к активной OpenCode-сессии. Все запросы доступны только на `127.0.0.1`; внешняя сеть не используется.

## Маршруты

| Метод и путь | Назначение | Успех |
|---|---|---|
| `GET /api/decks/<topic>/state` | Привязанность сессии, сообщения, задачи, активный вопрос | `200` JSON |
| `POST /api/decks/<topic>/questions` | Создать вопрос; тело `{text, scope, slide?}` | `202 {task_id}` |
| `POST /api/decks/<topic>/tasks/<id>/cancel` | Отменить активный вопрос | `200` |
| `POST /api/decks/<topic>/undo-slide` | Отменить последнюю правку; тело `{undo_id}` | `200` |

## Состояние

`GET /api/decks/<topic>/state` возвращает:

```json
{
  "deck": "segments",
  "session": { "bound": true, "suffix": "1aGm" },
  "running": { "task_id": "q_...", "deck": "segments", "stopping": false },
  "messages": [],
  "tasks": []
}
```

- `running` — глобальный активный или останавливающийся вопрос; `null`, если вопросов нет.
- `messages[]`: `id`, `role` (`user|assistant|system`), `text`, `scope`, `slide`, `task_id`, `undo_id` (опционально), `created_at`.
- `tasks[]`: `id`, `title`, `status` (`running|done|error|cancelled`), `scope`, `slide`, `created_at`, `started_at`, `finished_at`, `error_code`.
- Полный `session_id` не возвращается; только признак привязки и короткий суффикс.

## Правила POST

- Только `Content-Type: application/json`, тело не больше 64 КБ.
- `Origin` обязателен и должен совпадать с `http://127.0.0.1:<port>` или `http://localhost:<port>`.
- Ошибки возвращаются как `{ "error": "...", "code": "..." }`.
- `scope`: `slide` (нужен `slide` — целое ≥ 1), `deck` или `general`.

## HTTP-коды ошибок API

Ошибки API возвращаются как `{ "error": "...", "code": "..." }`.

| HTTP | Код | Когда |
|---|---|---|
| `400` | `BAD_REQUEST` | Неверный `Content-Type`, некорректный JSON, невалидные `text`/`scope`/`slide` |
| `403` | `FORBIDDEN` | Отсутствует или не совпадает `Origin` |
| `404` | `NOT_FOUND` | Несуществующая колода, задача, чужой `undo_id` или маршрут |
| `405` | `METHOD_NOT_ALLOWED` | Неподдерживаемый метод маршрута |
| `409` | `NO_SESSION` | Колода не привязана к сессии |
| `409` | `BUSY` | Уже выполняется или останавливается вопрос, либо отмена правки по колоде с активным вопросом |
| `409` | `NOT_RUNNING` | Попытка отменить завершённую задачу |
| `409` | `STALE_UNDO` | Правка уже устарела или файл изменился |
| `413` | `PAYLOAD_TOO_LARGE` | Тело запроса больше 64 КБ |
| `500` | `IO_ERROR` | Не удалось восстановить файл колоды при отмене правки |
| `500` | `INTERNAL_ERROR` | Внутренняя ошибка сервера |

## Коды ошибок задач (`task.error_code`)

| Код | Когда |
|---|---|
| `SESSION_BUSY` | Привязанная сессия занята другим запросом |
| `SESSION_NOT_FOUND` | Сессия не найдена или удалена |
| `TIMEOUT` | Вопрос не завершился за отведённое время |
| `PARSE_ERROR` | Не удалось разобрать поток событий OpenCode |
| `EMPTY_RESPONSE` | В ответе нет финального текста ассистента |
| `CLI_ERROR` | Ошибка запуска/preflight CLI, ненулевой код выхода или превышен лимит буфера |
| `CANCELLED` | Вопрос отменён вручную или при остановке сервера |

## Переменные окружения

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `SLIDES_QA_TIMEOUT_MS` | `120000` | Таймаут вопроса |
| `SLIDES_QA_HOLD_TIMEOUT_MS` | `30000` | Максимальное ожидание остановки агента |
| `SLIDES_QA_POLL_INTERVAL_MS` | `250` | Интервал проверки активности сессии |
| `SLIDES_QA_OPENCODE_BIN` | `opencode` | Путь к исполняемому CLI (тестовый seam) |

## Связанные разделы

- [Как задавать вопросы по слайдам](../how-to/use-slides-qa.md)
- [Спецификация slides-qa](../../docs/superpowers/specs/2026-12-18-slides-qa-design.md)
