---
description: Выбрать модели для субагентов Guide — оформление, графики, картинки
---

Выбери модели для субагентов Guide: `slide-designer` (оформление), `slide-charts` (графики и схемы), `slide-images` (иллюстрации).

1. Выполни `node "{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs" current` и `node "{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs" list`.
   - Если `current` вернул `CONFIG_NOT_FOUND` — скопируй `{{OPENCODE_DIR}}/opencode.example.json` в `{{OPENCODE_DIR}}/opencode.json`, сообщи пользователю и повтори `current`.
2. Покажи текущие модели трёх агентов. Для каждого агента задай вопрос инструментом `question`: «Какую модель назначить субагенту `<id>` (`<роль>`)» с вариантами «Оставить текущую» (если задана), «Не задавать (модель сессии)»; пользователь может ввести `provider/model` из списка `list` свободным ответом.
3. Примени ответы: выбранная модель → `node "{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs" set <id> <model>`, «не задавать» → `node "{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs" unset <id>`. Не правь `{{OPENCODE_DIR}}/opencode.json` в обход скрипта; при ошибке покажи понятную причину по коду.
4. Если конфиг изменился — выполни `opencode reload` (при ошибке предупреди, что нужна ручная перезагрузка).
5. Сообщи итог: какие модели записаны/сняты; правка локальная (`{{OPENCODE_DIR}}/opencode.json` вне git и не коммитится); значения подхватятся после `opencode reload`.
