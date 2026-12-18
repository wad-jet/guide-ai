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

## Коды ошибок

| Код | Когда |
|---|---|
| `NO_SESSION` | Колода не привязана к сессии |
| `BUSY` | Уже выполняется или останавливается вопрос |
| `SESSION_BUSY` | Привязанная сессия занята другим запросом |
| `SESSION_NOT_FOUND` | Сессия не найдена или удалена |
| `STALE_UNDO` | Правка уже устарела или файл изменился |
| `NOT_RUNNING` | Попытка отменить завершённую задачу |
| `TIMEOUT` | Вопрос не завершился за отведённое время |
| `PARSE_ERROR` / `EMPTY_RESPONSE` | Не удалось получить финальный текст ответа |
| `CLI_ERROR` | Ошибка запуска/preflight CLI |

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
