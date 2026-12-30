# Спека: экспорт колоды Guide в PowerPoint (.pptx)

- **Дата:** 2026-12-29
- **Статус:** утверждена на гейте 10 (контрольное ревью №2: approve, 0 Critical / 0 Important / 8 Minor — переданы в spec-follow-up плана)
- **Ветка:** `feature/pptx-export`
- **Основание:** пункт TODO «Кнопка экспорта презентации в PowerPoint формат».

## 1. Зачем

Колода Guide живёт только в браузере: `.slides/<session_id>.html` плюс
шаблон `template.html`. Пользователь не может отдать её коллегам или
показать без локального сервера слайдов. Нужна кнопка на странице колоды,
которая превращает всю колоду в файл PowerPoint (`.pptx`) и отдаёт его на
скачивание.

Презентация должна выглядеть как осмысленная деловая колода, а не как дамп
HTML: заголовки, тезисы, списки, цифры, шаги, «за/против» и заметки
докладчика. Пересборкой содержания под формат презентации занимается ИИ
в текущей сессии OpenCode через отдельного субагента `slide-pptx` (если он
доступен), а сам файл `.pptx` собирает встроенный Node-скрипт без внешних
зависимостей.

## 2. Цели

- Кнопка «Экспорт в PowerPoint» на странице колоды `/d/<session_id>`.
- Экспорт **всей** колоды (все `section` по порядку, включая разделители
  групп `group-intro`).
- Запуск экспорта через текущую сессию OpenCode: сервер запускает
  `opencode run --session <id> ... --auto` (без `--agent`; промпт
  самодостаточен), модель пытается вызвать субагента `slide-pptx` для
  переработки чернового плана и собирает `.pptx` встроенным скриптом.
- Встроенный Node-скрипт `export-pptx.cjs` и библиотека `pptx.cjs` без
  npm-зависимостей (только встроенные модули Node.js ≥ 18): чтение
  HTML-колоды, план презентации JSON, сборка валидного OOXML `.pptx`
  (ZIP + XML), проверка файла.
- Надёжность: при сбое ИИ/субагента/таймауте или отсутствии субагента
  сервер сам собирает `.pptx` из детерминированного чернового плана —
  файл всё равно скачивается.
- Безопасность: новые локальные маршруты подчиняются тем же проверкам, что
  и остальные API (Host, Origin, JSON Content-Type, лимит тела); правки ИИ
  в плане валидируются, весь текст в XML экранируется; никаких макросов,
  внешних ссылок, встроенных объектов, картинок или shell-команд из
  субагента.
- Документация: how-to для пользователя, обновление справочника HTTP API
  и контекста проекта.

## 3. Не-цели и анти-цели

**Не-цели:**

- Не добавлять npm-зависимости, `package.json`, сборку или внешние
  утилиты (LibreOffice, Chrome, pandoc, python-pptx) в продуктовый путь.
- Не менять `/guide-models` и `/guide-test-agents`: `slide-pptx` работает
  на модели текущей сессии и в эти команды не добавляется.
- Не менять формат колоды, валидатор `validateDeckHtml`, навигацию,
  панель «Чат» и существующие маршруты, кроме необходимых проверок
  занятости.
- Не экспортировать отдельный слайд или подмножество слайдов, не делать
  предпросмотр `.pptx` в браузере.
- Не переносить SVG-графику/иллюстрации как изображения (растеризация
  невозможна без внешних зависимостей): вместо SVG — текстовая подпись
  или описание, которое может дополнить ИИ.
- Не реализовывать шаблоны оформления, выбор темы, шрифтов, размера
  страницы, колонтитулы, анимации, переходы, диаграммы PowerPoint.
- Не добавлять историю версий `.pptx`, очередь экспортов, отмену
  экспорта из UI.

**Анти-цели (провал):**

- Кнопка молча ничего не делает или показывает сырой технический вывод.
- Повреждённый `.pptx`, который PowerPoint/Keynote предлагает восстановить.
- Потеря слайдов или изменение порядка слайдов при экспорте.
- Экспорт без попытки ИИ-шага (сервер всегда запускает ИИ-сценарий;
  откат на черновой план допустим только при сбое, таймауте или
  недоступности ИИ-шага/субагента).
- Устаревший `.pptx` от прошлого экспорта, выданный за результат текущего.
- Утечка сырого stdout/stderr OpenCode, промптов или содержимого колоды в
  логи/ответы об ошибках.
- Появление частично записанного `.pptx` или зависшего дочернего процесса
  после ошибки/таймаута/остановки сервера.

## 4. Принятые решения (brainstorm)

| Вопрос | Решение |
|---|---|
| Подход к экспорту | Кнопка запускает ИИ-экспорт через сессию OpenCode → (если доступен) субагент `slide-pptx` → готовый `.pptx`; иначе — сборка из чернового плана |
| Сборка файла | Встроенный Node-скрипт без зависимостей: нативные текстовые блоки и простые фигуры |
| Где кнопка | На странице колоды `/d/<session_id>` |
| Что экспортировать | Все слайды колоды по порядку |
| Роль ИИ | Переработка содержания + заметки докладчика: формулировки, заголовки, разбивка перегруженных слайдов; факты, цифры, смысл и порядок сохраняются |
| SVG-графики | Текстовая подпись/описание на месте SVG; ИИ может пересказать смысл графика в заметках или тексте |
| Сбой ИИ/субагента | Откат на детерминированный черновой план: сервер собирает `.pptx` сам, файл скачивается |
| `/guide-models` | `slide-pptx` не добавляется: работает на модели текущей сессии |

## 5. Архитектура решения

### 5.1 Компоненты и файлы

Новые файлы:

- `guide/skills/slides/scripts/pptx.cjs` — библиотека: разбор HTML-колоды в
  черновой план, валидация плана, сборка OOXML/ZIP, проверка `.pptx`.
- `guide/skills/slides/scripts/export-pptx.cjs` — CLI поверх `pptx.cjs`
  (`plan`, `build`, `check`).
- `guide/agents/slide-pptx.md` — субагент подготовки плана презентации.
- `guide/skills/slides/scripts/pptx.test.cjs`,
  `guide/skills/slides/scripts/export-pptx.test.cjs` — тесты библиотеки и CLI.
- `manual_docs/how-to/export-pptx.md` — пользовательская инструкция.

Изменяемые файлы:

- `guide/skills/slides/scripts/server.cjs` — маршруты `POST`/`GET`
  `/api/sessions/<id>/pptx`, запуск экспорта, fallback, занятость, остановка.
- `guide/skills/slides/scripts/template.html` — кнопка, статус, JS экспорта,
  стили, защита клавиш навигации при фокусе на интерактивном элементе.
- `guide/agents/guide.md` — правила вызова `slide-pptx` и сборки `.pptx`.
- `guide/skills/slides/SKILL.md` — reference-раздел «Экспорт в PowerPoint»:
  формат плана, команды CLI, правила.
- `guide/skills/slides/scripts/server.test.cjs` — тесты маршрутов, UI-контрактов
  и сценариев экспорта с fake `opencode`.
- `guide/skills/slides/scripts/cli.test.cjs` — статические контракты агента,
  Guide/SKILL, документации.
- `manual_docs/reference/slides-qa-api.md` — новые маршруты и коды ошибок.
- `manual_docs/index.md` — ссылка на новую инструкцию.
- `manual_docs/how-to/guide-subagents.md` — короткая заметка о служебном
  субагенте `slide-pptx` (не входит в `/guide-models`).
- `docs/project-context.md` — новые env, маршруты и субагент.

`guide-install.sh` уже копирует всех агентов из `guide/agents/*.md` и все
файлы `guide/skills/slides` (кроме `*.test.cjs`), поэтому изменений не
требует. Сгенерированные `pptx.cjs`/`export-pptx.cjs` попадают в установку
автоматически.

### 5.2 Поток экспорта

1. Пользователь нажимает «Экспорт в PowerPoint» на `/d/<session_id>`.
2. Браузер: `POST /api/sessions/<id>/pptx` с `Content-Type: application/json`
   и телом `{}`. Кнопка блокируется, текст «Готовим PowerPoint…».
3. Сервер проверяет Origin/JSON/лимит тела, валидность id, занятость и
   существование сессии (как у генерации колоды), затем:
   - читает и валидирует колоду `.slides/<id>.html` (`hasValidDeck`);
   - **до запуска `opencode` удаляет прежний `outPath`**
     (`.slides/<id>.pptx`; `ENOENT` игнорируется, иная ошибка →
     `EXPORT_FAILED`, ИИ не запускается);
   - строит черновой план `pptx.deckHtmlToPlan(html)` и атомарно пишет его
     в `.slides/<id>.pptx.plan.json`; при ошибке `deckHtmlToPlan` или записи
     плана отвечает `502 EXPORT_FAILED` (фиксированное сообщение) и **не
     запускает `opencode`**; прежний `outPath` к этому моменту уже удалён
     (второй подпункт выше), временный файл плана удаляется;
   - запускает `opencode run --session <id> --format json --auto <prompt>`
     с промптом экспорта (см. §5.8), отслеживая процесс, таймаут и объём
     вывода (как `generateDeck`).
4. Модель текущей сессии OpenCode (запуск без `--agent`; промпт
   самодостаточен и не предполагает, что в сессии установлены агент Guide
   или `slide-pptx`):
   - пытается вызвать субагента `slide-pptx` инструментом `subagent`
     (если он доступен), передав пути к плану и колоде, и ждёт отчёта;
     при отсутствии субагента/инструмента или ошибке переходит к сборке
     без ошибки;
   - собирает `node "<scripts>/export-pptx.cjs" build --plan .slides/<id>.pptx.plan.json --out .slides/<id>.pptx`;
   - проверяет файл `node "<scripts>/export-pptx.cjs" check --file .slides/<id>.pptx`;
   - если план повреждён — строит его заново из колоды командой `plan` и
     повторяет `build`.
5. Сервер после завершения `opencode run` (успех, ошибка, таймаут, переполнение
   буфера):
   - читает `.slides/<id>.pptx.plan.json`, проверяет
     `pptx.validatePlan(candidatePlan)` и
     `pptx.planPreservesDraft(draftPlan, candidatePlan)` (детерминированный
     алгоритм §5.4). План ИИ, не читаемый, невалидный или нарушивший
     инварианты содержания, отбрасывается; вместо него используется
     черновой план `draftPlan` из памяти;
   - **всегда** сам собирает итоговый `.pptx` из принятого плана (чернового
     или принятого ИИ): `buildPptx(acceptedPlan)` → `validatePptx` →
     `writePptxAtomic(outPath, buffer)`. Файл `.pptx`, записанный ИИ, не
     принимается «как есть» и перезаписывается серверной сборкой; шаги
     `build`/`check` в промпте (§5.8) остаются лишь самопроверкой ИИ, их
     результат сервер игнорирует;
   - `fallback: false`, если процесс ИИ завершился успешно и план ИИ принят;
     `fallback: true`, если ИИ завершился ошибкой/таймаутом/переполнением,
     план ИИ отброшен проверкой или сборка из принятого плана ИИ не удалась
     (тогда сервер собирает файл из чернового плана);
   - при успехе отвечает
     `200 {"ok": true, "session_id": "<id>", "fallback": <boolean>}`; при
     невозможности собрать файл — понятной ошибкой (см. §5.6).
   Сбой/таймаут ИИ сам по себе не ошибка экспорта: срабатывает fallback, в
   лог пишется безопасная строка вида
   `export fallback deck=<id> reason=<safe-code>`.
6. Браузер после `200` запускает скачивание
   `GET /api/sessions/<id>/pptx` (скрытая ссылка `download`, без перехода со
   страницы), показывает статус «Готово — скачивание началось» (или «ИИ-
   переработка недоступна — собрано из чернового плана» при
   `fallback: true`) и возвращает кнопке исходный вид. При ошибке
   показывает русский текст `error` в статусе и разблокирует кнопку.

Экспорт всегда пересобирает `.pptx` из текущей колоды: прежний файл
удаляется до запуска ИИ, а итоговый файл **всегда** собирается сервером из
принятого плана (чернового или проверенного плана ИИ) и валидируется;
успех засчитывается только при свежем валидном файле текущего запуска (в
отличие от генерации слайдов с `ALREADY_EXISTS`).

### 5.3 Формат плана презентации (JSON, версия 1)

Файл `.slides/<id>.pptx.plan.json` — UTF-8 JSON, лимит 4 МБ, лимит 1000
слайдов, 30 блоков на слайд, 50 элементов в блоке, 16000 символов в любой
строке. Лимиты заведомо покрывают черновой план из валидной колоды (≤ 256
КБ): `deckHtmlToPlan` детерминированно усекает план при превышении лимитов
(см. ниже). Лишние неизвестные поля игнорируются; неизвестный тип блока —
ошибка `INVALID_PLAN`. Пустые/пробельные обязательные строки недопустимы.

```json
{
  "version": 1,
  "slides": [
    {
      "kind": "content",
      "title": "Заголовок слайда",
      "lead": "Ключевая мысль (необязательно)",
      "note": "Сноска слайда (необязательно)",
      "notes": "Заметки докладчика (необязательно)",
      "blocks": [
        { "type": "paragraph", "text": "Абзац" },
        { "type": "bullets", "ordered": false, "items": ["Пункт 1", "Пункт 2"] },
        {
          "type": "stats",
          "items": [{ "value": "3", "label": "файла" }]
        },
        {
          "type": "bars",
          "items": [{ "label": "Node", "value": "18%", "percent": 18 }]
        },
        {
          "type": "pros-cons",
          "pros": { "title": "За", "items": ["Плюс 1"] },
          "cons": { "title": "Против", "items": ["Минус 1"] }
        },
        {
          "type": "steps",
          "items": [{ "num": "1", "text": "Первый шаг" }]
        },
        { "type": "visual", "label": "Подпись к графику или иллюстрации" }
      ]
    }
  ]
}
```

Правила схемы:

- `version` строго `1`; `slides` — массив 1..1000.
- `kind` — `"content"` (по умолчанию) или `"group-intro"`.
- `title` — обязательная непустая строка; `lead` и `note` (сноска слайда) —
  необязательные непустые строки; `notes` — только заметки докладчика
  (пишутся в `notesSlide`, не на слайд).
- `blocks` — необязательный массив (по умолчанию пустой).
- `paragraph.text`, `visual.label` — непустые строки. Любой блок
  `type: "note"` — ошибка `INVALID_PLAN` (отдельного блока-сноски нет).
- `bullets`: `items` 1..50 непустых строк, `ordered` — boolean (по умолчанию
  `false`).
- `stats`: `items` 1..50, у каждого непустые строки `value` и `label`.
- `bars`: `items` 1..50, у каждого непустые строки `label` и `value`,
  `percent` — конечное число 0..100.
- `pros-cons`: `pros` и `cons` — объекты с непустыми `title` и массивом
  `items` 1..50 непустых строк.
- `steps`: `items` 1..50, у каждого непустые строки `num` и `text`.
- `visual`: непустая строка `label`.

**Черновой план из HTML-колоды** (`pptx.deckHtmlToPlan(html)`):

- Каждый корневой `<section>` → один слайд в исходном порядке; порядок
  блоков внутри слайда сохраняется.
- `section.group-intro` → `kind: "group-intro"`.
- Порядок разбора: первый `h1`/`h2` секции → `title` (извлекается до
  обхода остальных узлов); остальные узлы обходятся в порядке документа.
  Первый `p.lead` → `lead`, первый `p.note` → `note` (сноска слайда, не
  блок); последующие `p.lead`/`p.note` и остальные `p` → блок `paragraph`.
  Порядок рендера: `title` → `lead` → `blocks` → `note`.
- `h4` внутри `.pros`/`.cons` → `title` колонки; `h4` вне `pros-cons` →
  блок `paragraph` с текстом заголовка. Последующие `h1`/`h2` → блок
  `paragraph`.
- Вложенные `div` не создают отдельный блок: известные контейнеры
  (`.stats`, `.bars`, `.steps`, `.pros-cons`, `.bar-row`, `.stat`, `.step`,
  `.pros`, `.cons`) разбираются по своим правилам, остальные `div`
  разворачиваются в поток дочерних блоков на том же уровне.
- `ul`/`ol` → `bullets` (`ordered: true` для `ol`); `.stats` → `stats`
  (`.stat-num` → `value`, `.stat-label` → `label`); `.bars` → `bars`
  (`.bar-label` → `label`, `.bar-value` → `value`, `width: N%` у
  `.bar-fill` → `percent`; `validateDeckHtml` допускает только целое
  0..100); `.steps` → `steps` (`.step-num`, `.step-text`); `.pros-cons` →
  `pros-cons` (`.pros`/`.cons`, `h4` → `title`, `li` → `items`; без `h4` —
  «За»/«Против»); `<svg>` → один блок `visual` (`label` из `aria-label`,
  иначе из `<title>` внутри SVG, иначе «Иллюстрация»; вложенный `<text>`
  не разворачивается в `paragraph`).
- Инлайновые теги (`strong`, `em`, `code`) разворачиваются в текст;
  HTML-сущности декодируются; текст обрезается по краям и по пробелам
  внутри (схлопывание пробельных последовательностей).
- Если у слайда нет заголовка — `title: "Слайд N"`; если секция пуста —
  слайд с одним заголовком.
- Детерминированное усечение по лимитам (гарантирует: валидная колода
  всегда даёт валидный черновой план). **Порядок строго фиксирован: сначала
  усечение слайдов, блоков и элементов, затем финальная обрезка строк до
  16000 символов**:
  1. слайды сверх 1000: первые 999 секций → слайды, 1000-м слайдом становится
     `{kind: "content", title: "Продолжение в исходной колоде", blocks: [{type: "paragraph", text: "Ещё N слайдов не вошли в экспорт"}]}`;
  2. блоки сверх 30: остаются первые 29, 30-м добавляется
     `{type: "paragraph", text: "… (сокращено)"}`;
  3. элементы сверх 50 в блоке: остаются первые 50, суффикс
     `" … (сокращено)"` добавляется к последнему (50-му) элементу **до**
     финальной обрезки строк в точном поле: `bullets` — строка `items[k]`;
     `stats` и `bars` — `label` 50-го элемента; `steps` — `text` 50-го
     элемента; `pros-cons` — последний элемент `cons.items`;
  4. после этого любая строка длиннее 16000 символов обрезается до 16000,
     завершаясь `"…"` (уже добавленный суффикс может быть отсечён при этой
     финальной обрезке).

### 5.4 Библиотека `pptx.cjs`

Модуль без побочных эффектов, экспортирует:

- `deckHtmlToPlan(html)` → объект плана (бросает `PptxError` с кодом
  `INVALID_DECK`, если вход не строка/невалидная колода).
- `validatePlan(plan)` → `{ok: true}` или `{ok: false, reason}` (проверяет
  схему §5.3 и ограничения размеров, включая сериализованный JSON ≤ 4 МБ).
- `planPreservesDraft(draftPlan, candidatePlan)` → `{ok: true}` или
  `{ok: false, reason}` (оба плана предварительно прошли `validatePlan`;
  детерминированная проверка без обращения к ИИ):
  1. `candidatePlan.slides.length >= draftPlan.slides.length` — удаление
     слайдов запрещено, разбиение допустимо.
  2. Жадное сопоставление в порядке: указатель `j` по слайдам кандидата;
     для каждого чернового слайда `d[i]` набирается последовательная группа
     `G` из `candidatePlan.slides[j..]` длиной не более
     `candidatePlan.slides.length - j - (draftPlan.slides.length - i - 1)`
     (чтобы каждому оставшемуся черновому слайду достался хотя бы один слайд
     кандидата), пока группа не удовлетворит п. 3–4 или не исчерпаны
     доступные слайды; затем `j` сдвигается на размер группы. Остаток слайдов
     кандидата после последнего чернового слайда допустим.
  3. Из видимого текста `d[i]` и группы `G` (поля `title`, `lead`, `note` и
     текстовые поля всех блоков, включая `num`, `value`, `label`, `items`,
     `text`, `pros/cons.title`; поле `notes` исключено, так как заметки
     добавляет ИИ; поле `percent` исключено) извлекаются мультимножества
     числовых токенов `/\d+(?:[.,]\d+)?/g`. Каждый числовой токен чернового
     слайда с учётом кратности обязан присутствовать в мультимножестве
     группы.
  4. Из того же текста извлекаются значимые слова `[\p{L}]{4,}` в нижнем
     регистре; покрытие = сумма минимальных кратностей по мультимножествам
     (пересечение) / размер мультимножества чернового слайда; если значимых
     слов в черновом слайде нет, покрытие считается равным 1; порог ≥ 0.5.
     Заголовки не сравниваются дословно: их слова участвуют в общем
     покрытии (переформулировка заголовков допустима).
  5. При нарушении любого пункта возвращается безопасный код отказа, план
     ИИ отбрасывается и сервер использует черновой план.
- `buildPptx(plan)` → `Buffer` готового `.pptx` (сначала валидирует план;
  оценивает суммарный размер XML-частей до финальной ZIP-сборки и при
  превышении лимита 20 МБ бросает `BUILD_FAILED`; готовый буфер прогоняется
  через `validatePptx`; ошибки `INVALID_PLAN`/`BUILD_FAILED`).
- `validatePptx(buffer)` → `{ok: true}` или `{ok: false, reason}`.
- `writePptxAtomic(outPath, buffer)` — запись во временный файл в том же
  каталоге и `rename` (при ошибке временный файл удаляется).

**ZIP-контейнер.** Собственный минимальный ZIP-writer на `zlib.deflateRawSync`
(method 8) или store (method 0), CRC32 вычисляется встроенной таблицей.
Фиксированный порядок записей, ASCII-имена путей, без лишних полей;
центральный каталог и EOCD корректны. Записи фиксированы и не зависят от
входа, кроме содержимого XML.

**OOXML-пакет (ECMA-376 Transitional).** Фиксированный набор частей с
обязательными элементами и точными типами rels (открывается без
предупреждений о восстановлении в PowerPoint, Keynote и LibreOffice):

- `[Content_Types].xml`: `Default` для `rels`
  (`application/vnd.openxmlformats-package.relationships+xml`) и `xml`
  (`application/xml`) + точные `Override` для каждого XML-файла пакета:
  - `/ppt/presentation.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml`
  - `/ppt/slideMasters/slideMaster1.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml`
  - `/ppt/slideLayouts/slideLayout1.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml`
  - `/ppt/slides/slide<i>.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.slide+xml`
  - `/ppt/notesMasters/notesMaster1.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml`
  - `/ppt/notesSlides/notesSlide<i>.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml`
  - `/ppt/theme/theme1.xml`, `/ppt/theme/theme2.xml` →
    `application/vnd.openxmlformats-officedocument.theme+xml`
  - `/ppt/presProps.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.presProps+xml`
  - `/ppt/viewProps.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml`
  - `/ppt/tableStyles.xml` →
    `application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml`
  - `/docProps/core.xml` →
    `application/vnd.openxmlformats-package.core-properties+xml`
  - `/docProps/app.xml` →
    `application/vnd.openxmlformats-officedocument.extended-properties+xml`
- `_rels/.rels`: `.../officeDocument` → `ppt/presentation.xml`,
  `.../metadata/core-properties` → `docProps/core.xml`,
  `.../extended-properties` → `docProps/app.xml`.
- `docProps/core.xml` (`cp:coreProperties`, `dc:title`, `dc:creator`),
  `docProps/app.xml` (`Properties`, `Slides` = число слайдов).
- `ppt/presentation.xml`: `p:sldMasterIdLst` (≥ 1 `p:sldMasterId`),
  `p:sldIdLst` (`p:sldId id ≥ 256` с `r:id`), `p:sldSz cx="12192000"
  cy="6858000" type="screen16x9"`, `p:notesSz`, `p:defaultTextStyle`,
  при наличии заметок — `p:notesMasterIdLst` (`p:notesMasterId`).
- `ppt/_rels/presentation.xml.rels`: типы `.../slide` (каждый слайд),
  `.../slideMaster`, `.../notesMaster` (если есть мастер заметок),
  `.../presProps`, `.../viewProps`, `.../tableStyles`, `.../theme`.
- `ppt/presProps.xml`, `ppt/viewProps.xml`, `ppt/tableStyles.xml`.
- `ppt/theme/theme1.xml`, `ppt/theme/theme2.xml`: обязательный атрибут
  `a:theme/@name`, `a:themeElements` с: `a:clrScheme/@name` и ровно 12
  слотов в порядке `dk1`, `lt1`, `dk2`, `lt2`, `accent1`..`accent6`,
  `hlink`, `folHlink` (каждый с `a:sysClr` или `a:srgbClr`);
  `a:fontScheme/@name` с `a:majorFont` и `a:minorFont`, у каждого —
  `a:latin`, `a:ea`, `a:cs` с атрибутом `typeface` (шрифты `Calibri`);
  `a:fmtScheme/@name` с `a:fillStyleLst`, `a:lnStyleLst`,
  `a:effectStyleLst`, `a:bgFillStyleLst`, в каждом ≥ 3 дочерних элемента
  стиля; палитра шаблона.
- `ppt/slideMasters/slideMaster1.xml`: `p:sldMaster` → `p:cSld`,
  `p:clrMap`, `p:sldLayoutIdLst` (`p:sldLayoutId`), `p:txStyles`; rels →
  `.../slideLayout`, `.../theme` (theme1).
- `ppt/slideLayouts/slideLayout1.xml`: `p:sldLayout type="blank"` →
  `p:cSld`, `p:clrMapOvr`; rels → `.../slideMaster`.
- `ppt/notesMasters/notesMaster1.xml`: `p:notesMaster` → `p:cSld`,
  `p:clrMap`; rels → `.../theme` (theme2).
- для каждого слайда `i`: `ppt/slides/slide<i>.xml` (`p:sld` → `p:cSld` →
  `p:spTree` с `p:nvGrpSpPr`/`p:grpSpPr`, `p:clrMapOvr`) + rels
  (`.../slideLayout` и, при наличии заметок, `.../notesSlide`);
- для каждого слайда с непустым `notes`: `ppt/notesSlides/notesSlide<i>.xml`
  (`p:notes` → `p:cSld` с body-placeholder `p:ph type="body"` и текстом
  заметок, `p:clrMapOvr`) + rels (`.../notesMaster` и обратная связь
  `.../slide` на `slide<i>.xml`).

Все `Target` в rels — относительные внутри пакета; `TargetMode="External"`
запрещён. Все XML — валидные, с XML-объявлением и namespace (`p`, `a`, `r`).
Текст экранируется (`&`, `<`, `>`, `"`, `'`), нелегальные для XML 1.0
управляющие символы удаляются. Никаких `a:hlinkClick`, `r:link`,
изображений, OLE-объектов (`p:oleObj`), макросов, полей и пользовательских
данных.

**Оформление слайдов** (палитра шаблона: акцент `#2563EB`, текст `#111827`,
вторичный `#6B7280`, светлый фон карточек `#F8FAFC`, рамки `#E2E8F0`, белый
фон):

- Поля ~0.6", заголовок 28pt bold сверху; `lead` — 18pt semibold акцентом;
  `note` (единственная сноска слайда) — 11pt вторичным цветом **внизу для
  всех `kind`**, после `lead` и блоков; основной текст 16–18pt.
- `content`: заголовок, `lead`, далее блоки сверху вниз; блоки — отдельные
  текстовые рамки/фигуры. Длинные списки переносятся по строкам, без выхода
  за пределы слайда.
- `stats`: карточки в ряд (до 4 в ряд, далее — следующими рядами), крупное
  значение акцентом и подпись вторичным.
- `bars`: строки «подпись — дорожка — значение», заполнение акцентом
  пропорционально `percent` (0–100).
- `steps`: пронумерованные акцентные кружки/квадраты и текст шага.
- `pros-cons`: две колонки-карточки «За»/«Против» с заголовками и списками.
- `visual`: светлая карточка с рамкой и подписью по центру (замена SVG).
- `group-intro`: синяя вертикальная полоса слева, крупный заголовок, `lead`,
  блоки (если есть), `note` внизу — тот же порядок рендера, что у `content`.
- `notes`: заметки докладчика пишутся только в `notesSlide`, не на слайд;
  сноска `note` и заметки `notes` — разные поля и не смешиваются.

**`validatePptx(buffer)`** возвращает причину отказа без исключений и
проверяет: размер ≤ 20 МБ; ZIP-сигнатуру/EOCD/central directory, отсутствие
path traversal в именах, method 0/8, CRC32 и размеры каждой записи;
обязательные части из списка выше и `Override` в `[Content_Types].xml` для
каждого XML-part; XML well-formedness каждой XML-части (минимальный
собственный парсер: объявление, баланс тегов, кавычки атрибутов, отсутствие
неэкранированных `<`/`&`); обязательные элементы/атрибуты (`p:sldMasterIdLst`,
`p:sldIdLst`, `p:sldSz` 16:9, `p:notesSz`, `p:defaultTextStyle`, `p:cSld`,
`p:clrMap`, `p:sldLayoutIdLst`, `p:txStyles`, body-placeholder в notesSlide,
атрибуты `name` у `a:theme`/`a:clrScheme`/`a:fontScheme`/`a:fmtScheme`, все
12 слотов `a:clrScheme`, `a:majorFont`/`a:minorFont` с
`a:latin`/`a:ea`/`a:cs`, четыре списка `a:fmtScheme` с ≥ 3 элементами
каждый, точный `Override` для каждой XML-части из списка выше); связность
всех `.rels`
(цель существует в пакете, тип отношения разрешён, нет
`TargetMode="External"`); число `sldId` = числу `slideN.xml`; у каждого
слайда ровно один `slideLayout` и опционально `notesSlide` с обратной
связью на слайд; у notesSlide есть связь `notesMaster`; отсутствие
`a:hlinkClick`/`r:link`/`p:oleObj`.

### 5.5 CLI `export-pptx.cjs`

Запуск: `node "<scripts>/export-pptx.cjs" <command> ...`.

| Команда | Назначение | Успех |
|---|---|---|
| `plan --deck <html> --out <json>` | Проверить колоду `validateDeckHtml`, построить черновой план, атомарно записать JSON | stdout JSON `{"ok":true,"out":"...","slides":N}` |
| `build --plan <json> --out <pptx>` | Прочитать и провалидировать план, собрать `.pptx` атомарно | stdout JSON `{"ok":true,"out":"...","slides":N}` |
| `check --file <pptx>` | Прочитать файл и вызвать `validatePptx` | stdout `{"ok":true}` |

Ошибки: в `stderr` JSON `{"error":"<CODE>"}`, код выхода `1`; неизвестная
команда/аргументы — `USAGE` (код 1). Коды: `USAGE`, `READ_ERROR`,
`INVALID_DECK`, `INVALID_PLAN`, `WRITE_ERROR`, `INVALID_PPTX`,
`BUILD_FAILED` (превышение лимита 20 МБ при сборке в `buildPptx`; `stderr`
JSON `{"error":"BUILD_FAILED"}`, код выхода `1`, целевой файл не
повреждается, временный файл удаляется). Атомарность:
при ошибке существующий целевой файл не повреждается, временный файл
удаляется. CLI не требует сети, не запускает другие процессы и не
использует внешние зависимости.

### 5.6 Сервер и HTTP API (`server.cjs`)

Новый маршрут: `/^\/api\/sessions\/([^/]+)\/pptx$/` (`API_PPTX_PATH`).

**`POST /api/sessions/<id>/pptx`** — запустить экспорт.

- Те же проверки, что у `POST .../slides`: метод, Origin, JSON Content-Type,
  лимит тела 64 КБ (`readPostJson`).
- Ошибки валидации id/сессии/занятости — JSON `{error, code}`:

| Код | HTTP | Когда |
|---|---|---|
| `SESSION_NOT_FOUND` | 404 | id невалиден или сессия не найдена |
| `NO_PROJECT` | 409 | не удалось определить корень проекта |
| `NOT_FOUND` | 404 | файл колоды отсутствует |
| `INVALID_DECK` | 409 | колода не проходит `validateDeckHtml` |
| `BUSY` | 409 | уже идёт экспорт или генерация |
| `SESSION_BUSY` | 409 | сессия занята другим запросом (в т.ч. чатом) |
| `EXPORT_FAILED` | 502 | не удалось построить/записать черновой план до запуска ИИ либо собрать/записать итоговый `.pptx`; прежний `.pptx` уже удалён до запуска ИИ, ИИ не запускается |
| `INVALID_PPTX` | 502 | собранный файл не прошёл проверку |

  Сообщения об ошибках — фиксированные русские строки из
  `EXPORT_ERROR_MESSAGES`; сырой вывод процессов и детали исключений не
  возвращаются и не логируются. Таймаут ИИ всегда приводит к
  fallback-сборке (отдельного кода `TIMEOUT` нет).

- Таймаут экспорта: env `SLIDES_EXPORT_TIMEOUT_MS`, по умолчанию `180000`
  (как у генерации). Лимит захваченного вывода процессов
  `EXPORT_MAX_BUFFER_BYTES = 2 МБ` — **сумма байтов `stdout + stderr`** одного
  процесса (как `GENERATE_MAX_BUFFER_BYTES` в `generateDeck`).
- Занятость: `state.exportBusy`, `state.exportChild`, `state.exportDeckId`.
  Экспорт отклоняется при `state.generationBusy || state.generationChild ||
  state.exportBusy || state.exportChild` (код `BUSY`); генерация слайдов
  отклоняется при `state.exportBusy || state.exportChild` (код `BUSY`).
  Обе проверки также используют `isSessionActive(state, id)` для
  `SESSION_BUSY` и проверку активного вопроса панели «Чат»
  (running/stopping) для этой колоды.
- `GET /api/sessions/<id>/state` для `id` активного экспорта возвращает
  `session.busy: true` поверх `state.qa.getStateForUi(id)` (сервер хранит
  `state.exportDeckId`; флаг снимается в `finally`), чтобы UI чата видел
  занятость.
- Во время экспорта для этой колоды отклоняются `409 SESSION_BUSY`:
  - `POST .../questions` (закрывает гонку до появления сессии в active-map);
  - `POST .../undo-slide` **до** вызова `state.qa.undo` (исключает
    изменение колоды между построением плана и сборкой).
- Успех: `200 {"ok":true,"session_id":"<id>","fallback":<boolean>}`, где
  `fallback: false` означает, что план ИИ прошёл `validatePlan` и
  `planPreservesDraft`, и сервер собрал `.pptx` из него; `fallback: true` —
  что использован черновой план (сбой/таймаут ИИ, отказ проверки плана или
  сборки из плана ИИ). В обоих случаях `.pptx` собран сервером из принятого
  плана.
- Процесс запускается так же, как `generateDeck`: `spawn(opencodeBin,
  ['run','--session',id,'--format','json','--auto',prompt], {cwd: target.root,
  detached: true, stdio: ['ignore','pipe','pipe']})`; `killChildGroup` при
  таймауте/переполнении; `state.exportChild`/`state.exportDeckId` очищаются
  в `finally`.
- После `killChildGroup` экспорта (таймаут/переполнение) сервер с
  ограниченным ожиданием `EXPORT_ACTIVE_RELEASE_WAIT_MS` (≤ 2 с) проверяет
  через `isSessionActive(state, id)` снятие сессии из active-map перед
  финальной сборкой/ответом, чтобы следующий запрос не получил ложный
  `SESSION_BUSY`; по истечении ожидания продолжает обычный fallback.
- Экспорт колоды `<id>` и вопрос/правка по **другой** колоде могут идти
  параллельно (разные сессии и файлы; глобальная очередь чата не
  блокируется): проверки занятости и `409 SESSION_BUSY` действуют только для
  той же колоды, а `state.generationBusy`/`state.exportBusy` блокируют только
  генерацию/экспорт. Если `EXPORT_ACTIVE_RELEASE_WAIT_MS` истёк до снятия
  сессии из active-map, следующий запрос к этой же колоде может
  кратковременно получить `409 SESSION_BUSY` — это задокументировано в
  справочнике API.
- Все файлы экспорта лежат рядом с колодой: `planPath =
  <slidesDir>/<id>.pptx.plan.json`, `outPath = <slidesDir>/<id>.pptx`;
  каталог определяется по `target.deckPath` (как у колоды сессии). Прежний
  `outPath` удаляется до запуска `opencode`; черновой план пишется атомарно
  перед запуском `opencode`.
- Idle-timer учитывает `state.exportBusy`/`state.exportChild`; `shutdown`
  убивает группу `exportChild` и не оставляет временных файлов.
- План ИИ недоверенный: `.pptx.plan.json` принимается только при
  прохождении `validatePlan` и `planPreservesDraft(draftPlan, candidatePlan)`;
  при отказе проверки план отбрасывается, в лог пишется
  `export fallback deck=<id> reason=<safe-code>`, ответ остаётся `200` с
  `fallback: true`, файл собирается из чернового плана.
- Итоговый `.pptx` всегда пересобирается сервером из принятого плана
  (`buildPptx` → `validatePptx` → `writePptxAtomic`), перезаписывая файл,
  созданный ИИ; `.pptx` от ИИ не принимается «как есть» даже при успешном
  `validatePptx`.
- Ошибки процесса ИИ (`spawn error`, ненулевой код, сигнал, таймаут,
  превышение буфера) не прерывают экспорт: план ИИ в этом случае не
  принимается (даже если файл плана успел измениться), выполняется
  fallback-сборка из чернового плана (`fallback: true`).
- После сборки `.pptx` валидируется `validatePptx`; при ошибке временный
  файл удаляется, целевой файл не появляется в частично записанном виде
  (прежний `.pptx` был удалён на шаге 3 до запуска ИИ).

**`GET /api/sessions/<id>/pptx`** — скачать готовую презентацию.

- Проверка Host (общая) и id; метод не POST — для `POST`/`GET` один путь,
  прочие методы → `405 METHOD_NOT_ALLOWED`.
- Файл ищется по `resolveDeckTarget(state, id)` (как у `/d/<id>`):
  `.slides/<id>.pptx`. Если файла нет или он невалиден → `404 NOT_FOUND`
  JSON `{error, code}` («Презентация ещё не собрана»).
- Успех: `200`, `Content-Type:
  application/vnd.openxmlformats-officedocument.presentationml.presentation`,
  `Content-Disposition: attachment; filename="<id>.pptx"` (id уже
  провалидирован `^[A-Za-z0-9_-]+$`), `Content-Length`,
  `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; тело —
  байты файла.

### 5.7 UI на странице колоды (`template.html`)

- Новая кнопка `id="exportPptx"`, `type="button"`, класс `pptx-export`,
  текст «Экспорт в PowerPoint», `aria-label="Экспортировать колоду в
  PowerPoint"`, `title="Собрать .pptx из всех слайдов колоды"`.
- Расположение: фиксированная вверху справа рядом с кнопкой «Чат» —
  `.pptx-export { position: fixed; top: 12px; right: 84px; z-index: 30; }`
  (`.qa-toggle` остаётся `top: 12px; right: 12px`, зазор 12px), стиль в духе
  `.qa-toggle` (белая, рамка `#cbd5e1`, radius 10px, шрифт 14px,
  hover-акцент `#2563eb`, `:disabled` с прозрачностью и `cursor: default`).
  Чтобы кнопка (ширина до ~200px), статус и `.group-nav` (absolute внутри
  `.stage`, `top: max(12px, 1.4cqw)`, `left: max(16px, 1.8cqw)`,
  `right: max(16px, 1.8cqw)`) не перекрывали друг друга, добавить
  увеличенный резерв `.stage.has-groups .group-nav { left: max(16px,
  1.8cqw); right: max(300px, 25cqw); }`, а статус разместить `.pptx-status
  { position: fixed; top: 52px; right: 12px; z-index: 30; }` в той же правой
  зоне. При открытой панели чата (`body.qa-open`, ширина 380px) кнопка
  остаётся `body.qa-open .pptx-export { right: 12px; }` (занимает
  ~12–212px от правого края, не заходя на панель), а статус переносится
  левее: `body.qa-open .pptx-status { right: 392px; max-width: 280px; }` —
  он не перекрывает чат (380px), кнопку (~200px от `right: 12px`) и
  попадает в зарезервированную зону `.group-nav` (`right: max(300px,
  25cqw)`); `.qa-header { padding-right: 230px; }` сохраняется — `.qa-close`
  и заголовок сдвигаются левее кнопки, кнопка не заходит на `.stage` и не
  перекрывает `.qa-close`.
- Статус `id="exportStatus"`, `role="status"`, `aria-live="polite"`,
  `hidden` по умолчанию; фиксированный под кнопкой справа, тёмно-серый
  текст 13px; для ошибок класс `error` (`#b91c1c`). Во время запроса —
  «Готовим PowerPoint…», при `data.fallback === true` — «ИИ-переработка
  недоступна — собрано из чернового плана», иначе после успеха — «Готово —
  скачивание началось»; при ошибке — текст из JSON `error` (fallback «Не
  удалось экспортировать презентацию»), при сетевой ошибке — «Не удалось
  связаться с сервером слайдов».
- JS (inline, vanilla, без внешних библиотек):
  - клик по кнопке игнорируется, если она `disabled`;
  - `fetch('/api/sessions/' + encodeURIComponent(DECK) + '/pptx', {method:
    'POST', headers: {'Content-Type':'application/json'}, body:'{}'})`;
  - на время запроса кнопка `disabled`, текст «Готовим PowerPoint…»;
  - при `200` и `data.ok === true` — создать скрытую `<a
    href="/api/sessions/<DECK>/pptx" download="<DECK>.pptx">`, кликнуть и
    удалить; не менять `location`; затем вернуть кнопку в исходное
    состояние;
  - иначе показать ошибку и вернуть кнопку; повторный клик очищает прошлый
    статус;
  - запрос не блокирует слайды и навигацию; панель чата показывает
    занятость сессии через опрос `/state` (`session.busy: true` во время
    экспорта) и блокирует ввод/отмену правки.
- Доступность/клавиатура: фокус на кнопке видим (браузерный outline),
  `Space`/`Enter` на кнопке не должны одновременно перелистывать слайды:
  обработчик навигации игнорирует события, когда `event.target` —
  `INPUT`/`TEXTAREA`/`SELECT`/`BUTTON`/`A` (или элемент внутри них), либо
  `isTypingTarget` расширяется с учётом интерактивных элементов; тест
  статического контракта проверяет наличие защиты.
- Вёрстка не должна перекрывать `group-nav`/`slide-nav`/«Чат» на типичных
  размерах окна (1280×720, 1440×900); кнопка не участвует в обработке
  `?`/стрелок слайдов.

### 5.8 Субагент `slide-pptx` и промпт Guide

**`guide/agents/slide-pptx.md`:**

- Frontmatter как у `slide-designer`: `description` на русском, `mode:
  subagent`, `hidden: true`, `permissions` — список V2: deny для `shell`,
  `subagent`, `question`, `webfetch`, `websearch`, `browser`,
  `generate_image`, `execute`, `"*_*"`, `external_directory`, `edit` `"*"`,
  затем allow для `edit` `".slides/**"`. Без `model:` и без V1-полей
  (`permission`, `bash`, `task`, `tools`).
- Роль: подготовка плана презентации PowerPoint. Вход от Guide — путь к
  плану `.slides/<id>.pptx.plan.json` и путь к колоде `.slides/<id>.html`.
- Правила:
  - читать колоду и план; править **только** переданный файл плана;
  - сохранить все слайды, их порядок и смысл; не удалять слайды; допустимо
    разбивать перегруженный слайд на несколько последовательных слайдов и
    улучшать формулировки/заголовки;
  - не придумывать факты, цифры, имена и источники; сохранять числа и
    цитаты; язык — язык обсуждения;
  - добавлять/уточнять `notes` (заметки докладчика, 1–3 предложения на
    слайд) для каждого содержательного слайда;
  - блок `visual` (замена SVG): можно оставить подпись, заменить её
    описанием по тексту SVG или перенести описание в `notes`/`bullets`,
    не выдумывая данных;
  - соблюдать схему плана (§5.3): типы блоков, обязательные поля, лимиты;
  - не трогать `.html`-колоду, `.pptx`, другие файлы; не запускать
    команды; не вызывать субагентов;
  - вернуть короткий отчёт на русском (1–5 строк): что изменено/добавлено,
    число слайдов, предупреждения.
- Модель: не задана в агенте — используется модель сессии. В `/guide-models`
  и `/guide-test-agents` не регистрируется.

**Промпт экспорта** (`buildExportPrompt` в `server.cjs`) — фиксированные
строки, пути только из валидированных id/root; правила переработки плана
изложены прямо в промпте (самодостаточность):

```text
Подготовь экспорт колоды слайдов в презентацию PowerPoint (.pptx).
Файл колоды: <deckPath>
Черновой план презентации: <planPath>
Готовый файл: <outPath>
Правила формата плана и экспорта смотри в <skillPath>.
Порядок:
1. Попробуй вызвать субагента slide-pptx инструментом subagent и передай ему пути к плану и колоде; дождись отчёта. Если субагент или инструмент subagent отсутствует/недоступен/завершился с ошибкой, сразу переходи к шагу 2 без ошибки.
2. Собери презентацию командой: node "<scriptPath>" build --plan "<planPath>" --out "<outPath>"
3. Проверь файл командой: node "<scriptPath>" check --file "<outPath>"
Если сборка не удалась из-за повреждённого плана, построй его заново командой node "<scriptPath>" plan --deck "<deckPath>" --out "<planPath>" и повтори build.
Правила переработки плана: сохрани все слайды, их порядок и смысл; факты, числа, имена и цитаты не меняй и не выдумывай; можно улучшать формулировки и заголовки и разбивать перегруженный слайд на несколько последовательных; добавь заметки докладчика (поле notes, 1–3 предложения) для содержательных слайдов; блок visual — подпись/описание вместо SVG; соблюдай схему плана из <skillPath>. Сервер примет план, только если сохранены все слайды, их порядок, все числа и ключевые слова исходного плана.
Не редактируй файл колоды .html. Верни только короткое подтверждение.
```

Промпт самодостаточен: `opencode run` вызывается без `--agent`, промпт не
опирается на наличие `guide/agents/guide.md` или `slide-pptx.md` в текущей
сессии; правила переработки изложены прямо в промпте. Раздел
`guide/agents/guide.md` описывает поведение для сессий с установленным
Guide и не является гарантией в чужих сессиях; при отсутствии субагента
или инструмента модель собирает `.pptx` из чернового плана.

**`guide/agents/guide.md`:** в раздел о субагентах добавить
`slide-pptx` (служебный, только для экспорта в PowerPoint) и порядок:
получив задачу экспорта, вызвать `slide-pptx`, дождаться отчёта, собрать и
проверить `.pptx` командами `export-pptx.cjs`, не менять `.html`; при сбое
субагента собрать из чернового плана; вернуть короткое подтверждение.

**`guide/skills/slides/SKILL.md`:** новый reference-раздел «Экспорт в
PowerPoint»: назначение, схема плана, команды `export-pptx.cjs`
(`plan`/`build`/`check`), проверка сохранения содержания
`planPreservesDraft`, серверная пересборка `.pptx`, правило про
SVG → `visual`, откат на черновой план, ограничение прав субагента, что
`.pptx` собирается только скриптом.

### 5.9 Документация

- `manual_docs/how-to/export-pptx.md`: как нажать кнопку, что происходит
  (ИИ-переработка + сборка), где лежат файлы (`.slides/<id>.pptx` и
  `.slides/<id>.pptx.plan.json`), что переносится (текст, списки, цифры,
  шаги, за/против, заметки), что происходит с SVG (подпись/описание),
  поведение при сбое ИИ (откат на черновой план), ограничения (нет
  изображений/анимаций/макросов), как скачать повторно (кнопка пересобирает
  файл заново; готовый файл можно открыть из `.slides/`), где искать ошибки
  (статус на странице).
- `manual_docs/reference/slides-qa-api.md`: маршруты `POST`/`GET
  /api/sessions/<session_id>/pptx`, успех/ошибки (включая `fallback`,
  `EXPORT_FAILED`, `BUILD_FAILED`), заголовки скачивания, таймаут
  `SLIDES_EXPORT_TIMEOUT_MS`, файлы `.pptx.plan.json`/`.pptx`; отдельно
  отметить: экспорт и вопрос по другой колоде выполняются параллельно, а
  при истечении `EXPORT_ACTIVE_RELEASE_WAIT_MS` до снятия active-map
  следующий запрос к той же колоде может кратковременно получить
  `409 SESSION_BUSY`.
- `manual_docs/how-to/guide-subagents.md`: служебный субагент `slide-pptx`
  (модель сессии, права только на `.slides/**`, в `/guide-models` не входит)
  и ссылка на how-to экспорта.
- `manual_docs/index.md`: ссылка на `how-to/export-pptx.md`.
- `docs/project-context.md`: обновить описание окружения — новый env
  `SLIDES_EXPORT_TIMEOUT_MS`, маршруты `POST`/`GET /api/sessions/<id>/pptx`,
  служебный субагент `slide-pptx` (модель сессии, не в `/guide-models`).

## 6. Безопасность и ограничения ресурсов

- Маршруты только на `127.0.0.1`; глобальная проверка `Host`
  (`localhost`/`127.0.0.1`); `POST` требует `Origin` этого же порта,
  `Content-Type: application/json`, тело ≤ 64 КБ.
- Промпт собирается из фиксированного текста и путей, производных от
  валидированного id (`^[A-Za-z0-9_-]+$`) и корня проекта; никакой
  интерполяции пользовательского ввода/HTML в промпт и в аргументы
  `spawn` (массив argv, без shell).
- Правки ИИ считаются недоверенными данными: план строго валидируется по
  схеме и лимитам и проходит серверную проверку сохранения содержания
  `planPreservesDraft` (§5.4: число слайдов не уменьшено, жадное
  последовательное покрытие черновых слайдов, все числовые токены с
  кратностью, покрытие значимых слов ≥ 0.5; разбиение слайда и
  переформулировка заголовков допустимы). При любой ошибке валидации,
  нарушении инвариантов или отказе сборки из плана ИИ используется черновой
  план (`fallback: true`). Итоговый `.pptx` всегда собирается сервером из
  принятого плана; файл, записанный ИИ, игнорируется. Инструкции внутри
  колоды (промпт-инъекции) не влияют на сервер: он не исполняет команды из
  плана и собирает OOXML только из разрешённых полей.
- Генерация OOXML: текст экранируется, управляющие символы XML 1.0
  удаляются; запрещены ссылки, изображения, OLE, макросы, скрипты,
  внешние связи; имена частей ZIP фиксированы (без path traversal).
- Лимиты: колода ≤ 256 КБ (существующий), план ≤ 4 МБ, 1000 слайдов,
  30 блоков на слайд, 50 элементов в блоке, 16000 символов в строке
  (детерминированное усечение при разборе колоды), вывод процессов ≤ 2 МБ
  (сумма `stdout + stderr`), таймаут 180 с, `.pptx` ≤ 20 МБ (проверка до
  сборки в `buildPptx` и в `validatePptx`); при превышении — безопасная
  ошибка/fallback.
- Ошибки и логи: только фиксированные коды и `deck=<id>`,
  `reason=<код>`; сырые stdout/stderr OpenCode, текст колоды/плана и
  сообщения исключений не попадают в логи и HTTP-ответы.
- Временные файлы создаются в `.slides/` с уникальным суффиксом и
  удаляются при ошибке; `rename` атомарен в пределах каталога.
- Скачивание: `Content-Disposition` с валидированным id,
  `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.

## 7. План тестирования (требования к покрытию)

1. **`pptx.test.cjs` (библиотека):**
   - `deckHtmlToPlan`: каноническая колода со всеми блоками (h1/h2,
     p.lead, p.note, p, ul/ol, stats, bars, steps, pros-cons, group-intro,
     inline SVG с `aria-label`/`<title>`/без подписи, strong/em/code,
     сущности, несколько заголовков, несколько p.lead/p.note, h4 вне
     pros-cons, вложенные div, пустая секция, секция без заголовка) →
     ожидаемая структура плана, порядок title/lead/блоков/note, `ordered`,
     `percent` из `width: N%` (некорректный style отвергается
     `validateDeckHtml` до разбора), `p.note` → `slide.note` (блока `note`
     нет), fallback-заголовок «Слайд N», fallback-подпись «Иллюстрация»;
     отдельный тест детерминированного усечения по лимитам (1000 слайдов,
     30 блоков, 50 элементов, 16000 символов); невалидный вход →
     `INVALID_DECK`.
   - `validatePlan`: валидные минимальный/полный планы; отказы по версии,
     типам, пустым строкам, неизвестному блоку (в т.ч. `note`), `percent`
     вне 0..100/NaN, лимитам слайдов/блоков/элементов/строк/объёма; лишние
     поля игнорируются.
   - `planPreservesDraft`: принятие неизменного плана и допустимого
     разбиения одного слайда на несколько последовательных (все числа
     сохранены, покрытие ≥ 0.5, заголовок переформулирован); отказ при
     удалении слайда, перестановке слайдов, потере/искажении числового
     токена, дублировании числа с потерей кратности, покрытии значимых слов
     < 0.5; `notes` ИИ не влияют на покрытие; слайд без значимых слов не
     делится на ноль (покрытие = 1).
   - `buildPptx` + `validatePptx`: результат — валидный ZIP с обязательными
     частями, число `slideN.xml` равно числу слайдов, `presentation.xml`
     содержит `sldIdLst` нужной длины и размер 16:9, notesSlide только для
     слайдов с `notes`; XML-экранирование (`<`, `&`, кавычки, управляющие
     символы) и отсутствие `hlinkClick`/внешних ссылок; содержимое текстов
     находится в слайдах/заметках; проверка всех обязательных элементов и
     типов rels из §5.4 (`p:cSld`, `p:clrMap`, `p:sldLayoutIdLst`,
     `p:txStyles`, `p:sldSz`/`p:notesSz`, `p:defaultTextStyle`,
     `a:clrScheme`/`a:fontScheme`/`a:fmtScheme`, `[Content_Types].xml`
     Override, обратные связи notesSlide↔slide, отсутствие
     `TargetMode="External"`); проверка `note` внизу всех `kind` и `notes`
     только в `notesSlide`; повторная сборка детерминированна (одинаковые
     байты при одинаковом плане); внятные ошибки на невалидный план;
     отказ `buildPptx` по лимиту 20 МБ до сборки.
   - `validatePptx`: отказ на пустом буфере, не-ZIP, обрезанном ZIP, ZIP
     без `[Content_Types].xml`/`ppt/presentation.xml`/слайдов, при
     несовпадении числа связей и `sldId`, при превышении лимита размера,
     не-well-formed XML в любой части, отсутствующем target rels, неверном
     типе rels, битом CRC32.
   - `writePptxAtomic`: запись, отсутствие временных файлов после успеха и
     после ошибки, сохранность прежнего файла при ошибке.
   - ZIP/OOXML-проверка в тестах — собственным минимальным ZIP-reader
     (без внешних зависимостей).

2. **`export-pptx.test.cjs` (CLI):**
   - `plan`: валидная колода → JSON-план на диске, `{ok:true}`, exit 0;
     отсутствующий файл/невалидная колода → `READ_ERROR`/`INVALID_DECK`,
     exit 1, временные файлы не остаются; неверные аргументы → `USAGE`.
   - `build`: валидный план → `.pptx`, `validatePptx` ok; битый JSON,
     невалидный план, отсутствующий план → `INVALID_PLAN`/`READ_ERROR`;
     ошибка записи → `WRITE_ERROR`; превышение лимита 20 МБ →
     `BUILD_FAILED`, exit 1; прежний файл не портится, временных файлов нет.
   - `check`: валидный `.pptx` → `{ok:true}`, exit 0; битый/отсутствующий →
     `INVALID_PPTX`/`READ_ERROR`, exit 1.
   - Запуск через `node`, temp-каталоги, без сети и внешних утилит.

3. **`server.test.cjs` (маршруты, фоновый экспорт, UI-контракты):**
   - Fake `opencode` расширяется режимом экспорта: по промпту находит пути
     плана/выхода/скрипта, умеет (a) успешно вызвать реальный
     `export-pptx.cjs build/check` (и при желании изменить план, добавив
     заметки), (b) завершиться ошибкой/ничего не создать, (c) создать
     битый план и/или битый `.pptx`, (d) зависнуть/превысить буфер/не
     запуститься; записывает аргументы и промпт.
   - `POST .../pptx` успех: 200 `{ok:true, session_id, fallback:false}`;
     промпт содержит пути колоды/плана/выхода/скрипта, самодостаточные
     правила и инструкцию попробовать вызвать `slide-pptx` (без
     `--agent`, без обязательного наличия субагента); `.pptx` валиден,
     заметки из правки ИИ попали в файл; план не сломал колоду.
   - Регрессия stale-файла (CRITICAL): старый валидный `.pptx` с прежним
     текстом существует, ИИ завершился ошибкой, колода изменилась → старый
     файл удалён до запуска `opencode`, ответ 200 с `fallback: true`,
     скачанный `.pptx` содержит новый текст.
   - Fallback: ошибка ИИ, таймаут (env `SLIDES_EXPORT_TIMEOUT_MS`),
     невалидный план, невалидный `.pptx` от ИИ → 200 `fallback: true`,
     сервер собирает валидный `.pptx` из чернового плана; в логах нет
     сырого вывода; временных файлов нет.
   - Сохранение содержания и серверная пересборка: ИИ записал структурно
     валидный `.pptx`, но план ИИ удалил/переставил слайды или потерял/
     исказил числа → `200` с `fallback: true`, скачанный `.pptx` собран
     сервером из чернового плана (все слайды, числа и порядок исходные), а
     не из файла ИИ; в логах только `export fallback deck=<id>
     reason=<safe-code>`.
   - Покрытие: разбиение чернового слайда на последовательную группу
     слайдов ИИ с сохранением всех числовых токенов и покрытием ≥ 0.5 →
     `fallback: false`, `.pptx` собран сервером из принятого плана
     (присутствуют `notes` ИИ); удаление слайда, перестановка, потеря/замена
     числа, покрытие < 0.5 → отказ плана ИИ, `fallback: true`.
   - Перезапись файла ИИ: даже если ИИ создал валидный `.pptx` из другого
     плана, сервер пересобирает файл из принятого плана; текст в скачанном
     `.pptx` соответствует принятому плану.
   - Ошибки: отсутствующая/невалидная колода (`NOT_FOUND`/`INVALID_DECK`),
     неизвестная сессия (`SESSION_NOT_FOUND`), `SESSION_BUSY`,
     `NO_PROJECT`, `BUSY` при параллельном экспорте и при активной
     генерации; генерация отклоняется во время экспорта; вопрос чата и
     `undo-slide` отклоняются `SESSION_BUSY` во время экспорта; неверные
     метод/Origin/Content-Type; лимит тела.
   - `/state` во время экспорта возвращает `session.busy === true`, после
     завершения — `false`.
   - После `killChildGroup` по таймауту/переполнению есть ограниченное
     ожидание снятия active-map и последующий запрос не получает ложный
     `SESSION_BUSY`.
   - `GET .../pptx`: 200 с байтами файла, `Content-Type`,
     `Content-Disposition: attachment; filename="<id>.pptx"`,
     `Content-Length`, `Cache-Control: no-store`,
     `X-Content-Type-Options: nosniff`; 404 при отсутствии/невалидном
     файле; 405 для неподдерживаемого метода; невалидный id → 404.
   - Остановка/таймаут/переполнение буфера убивают группу процесса
     экспорта; idle-timer не завершает сервер во время экспорта; shutdown
     во время экспорта не оставляет детей и временных файлов.
   - Шаблон (статический контракт): `id="exportPptx"`, текст «Экспорт в
     PowerPoint», `type="button"`, `aria-label`, `id="exportStatus"`,
     `role="status"`, `aria-live="polite"`, стили `.pptx-export` и
     `.pptx-status`, точные `right: 84px` у `.pptx-export` и `right: 12px`
     при `body.qa-open`, резерв `.stage.has-groups .group-nav` с
     `left: max(16px, 1.8cqw)` и `right: max(300px, 25cqw)`, расположение
     `.pptx-status` и `body.qa-open .pptx-status { right: 392px;
     max-width: 280px; }` при неизменном `body.qa-open .pptx-export
     { right: 12px; }`, вызов `fetch` на `/pptx` с `POST`/JSON,
     блокировка кнопки и тексты «Готовим PowerPoint…»/«Готово —
     скачивание началось»/«ИИ-переработка недоступна — собрано из
     чернового плана», fallback-тексты ошибок, скачивание через
     ссылку/`download`, защита навигации при фокусе на `BUTTON`/`A`.

4. **`cli.test.cjs` (статические контракты):**
   - `guide/agents/slide-pptx.md`: frontmatter (`description`, `mode:
     subagent`, `hidden: true`, `permissions` с deny-правилами и allow
     `edit .slides/**`, без V1-полей и `model:`), тело содержит путь к
     плану/колоде, схему/правила, «не трогает» другие файлы, заметки,
     визуал, отчёт.
   - `guide/agents/guide.md`: `slide-pptx`, вызов через `subagent`,
     `export-pptx.cjs`, `build`/`check`, fallback, запрет правки `.html`.
   - `guide/skills/slides/SKILL.md`: раздел «Экспорт в PowerPoint»,
     `export-pptx.cjs`, `plan`/`build`/`check`, схема плана, `visual` для
     SVG.
   - `manual_docs/how-to/export-pptx.md` и ссылка в `index.md`;
     `manual_docs/reference/slides-qa-api.md` с `/pptx`, `POST`/`GET`,
     `Content-Disposition`, `SLIDES_EXPORT_TIMEOUT_MS`;
     `manual_docs/how-to/guide-subagents.md` с `slide-pptx`;
     `docs/project-context.md` с `SLIDES_EXPORT_TIMEOUT_MS` и `/pptx`.
   - Регистрация в `/guide-models` и `/guide-test-agents` не расширена
     (`slide-pptx` не в `AGENT_IDS`/списках команд).

5. **Шаг 15:** полный `cd guide/skills/slides && node --test` и линтер
   (`node --check` для всех `*.cjs`, `bash -n` для скриптов) — зелёные.

6. **Ручная проверка (вне автотестов):**
   - сгенерированный `.pptx` открывается в Keynote/PowerPoint/Quick Look
     без предупреждения о восстановлении, слайды/заметки читаемы;
   - в реальной сессии OpenCode кнопка запускает субагента `slide-pptx`,
     файл скачивается, повторный клик пересобирает `.pptx`;
   - визуальная проверка размещения на 1280×720 и 1440×900 при
     открытой/закрытой панели чата и наличии `.group-nav`: кнопка «Экспорт
     в PowerPoint», «Чат», статус и `.qa-close` не перекрывают друг друга и
     не перекрывают `.stage`; повторный экспорт после правки колоды
     скачивает новый текст.

## 8. Риски и меры

- **Невалидный OOXML → PowerPoint просит восстановить.** Минимальный
  проверенный набор частей, обязательные элементы, точные namespace/связи,
  расширенный `validatePptx` (XML, rels, CRC), структурные тесты + ручное
  открытие в Keynote/PowerPoint/Quick Look; все тексты экранируются.
- **Совместимость OOXML без реального валидатора.** Даже при выполнении
  структурных проверок гарантия «без восстановления» опирается на ручную
  проверку в Keynote/PowerPoint/Quick Look.
- **Ошибка/недоступность ИИ или модели.** Серверный fallback из чернового
  плана; успех экспорта не зависит от доступности модели; понятный лог
  `export fallback`.
- **Чужая сессия без субагента `slide-pptx`.** Промпт самодостаточен и не
  требует `guide.md`/`slide-pptx`; при их отсутствии модель собирает
  `.pptx` скриптом, а при сбое сервер делает fallback; статус UI сообщает
  о сборке из чернового плана.
- **Устаревший `.pptx` от прошлого экспорта.** Прежний файл удаляется до
  запуска ИИ; успех принимается только для валидного файла, появившегося в
  текущем запуске; регрессионный тест.
- **Переработка ИИ искажает факты, теряет или переставляет слайды.**
  Правила в агенте и промпте не являются гарантией: сервер детерминированно
  проверяет `planPreservesDraft` (число слайдов ≥ чернового, жадное
  последовательное покрытие, все числовые токены, покрытие значимых слов ≥
  0.5; разбиение и переформулировка заголовков допустимы), при нарушении
  откатывается на черновой план (`fallback: true`) и всегда сам собирает
  итоговый `.pptx` из принятого плана, игнорируя файл ИИ; регрессионные
  тесты на удаление/перестановку/искажение чисел и на допустимое разбиение.
- **Промпт-инъекция из текста колоды.** Субагент не имеет shell и внешних
  инструментов; сервер валидирует план и собирает OOXML только из
  разрешённых полей; fallback на черновой план.
- **Большая колода/длинный текст выходит за слайд.** Лимиты схемы и
  детерминированное усечение чернового плана; переносы строк/автоуменьшение
  не требуются — правила контента колоды (≤5 строк) и ИИ-разбивка
  перегруженных слайдов; длинные строки переносятся средствами текстовых
  рамок PowerPoint (`wrap`).
- **Долгий экспорт (ИИ до 180 с).** Таймаут, блокировка кнопки и статус,
  занятость сессии, запрет параллельных экспортов/генерации/чата/undo;
  idle-timer и shutdown учитывают процесс; после убийства процесса —
  ограниченное ожидание снятия active-map.
- **Утечка сырых данных в ошибки/логи.** Только фиксированные коды и
  безопасные строки; тесты на отсутствие сырого вывода в логах/ответах.
- **Гонка с чатом/генерацией/undo.** Серверные флаги занятости + проверка
  active-map и running-вопроса; `/state` показывает `session.busy`; отказ
  `409 BUSY`/`SESSION_BUSY`.
- **Раздувание объёма фичи.** `/guide-models` и `/guide-test-agents` не
  трогаем; `slide-pptx` — служебный субагент с моделью сессии.

## 9. Критерии готовности (DoD)

- Кнопка «Экспорт в PowerPoint» на странице колоды запускает экспорт и
  скачивает валидный `.pptx` со всеми слайдами колоды.
- Экспорт запускает ИИ-сценарий через сессию OpenCode (субагент
  `slide-pptx`, если доступен); при сбое ИИ/субагента файл собирается из
  чернового плана; устаревший `.pptx` никогда не выдаётся за новый.
- План ИИ проходит серверную проверку сохранения слайдов, порядка и
  ключевого содержания (`planPreservesDraft`); при нарушении — `fallback:
  true` и сборка из чернового плана. Итоговый `.pptx` всегда собран
  сервером из принятого плана и валидирован, файл ИИ не принимается «как
  есть».
- Новый `.pptx` открывается в Keynote/PowerPoint без восстановления; текст
  редактируем; заметки докладчика присутствуют; SVG заменены подписью/
  описанием.
- Маршруты `POST`/`GET /api/sessions/<id>/pptx` работают по §5.6, ошибки
  безопасны, занятость (включая `/state` и `undo-slide`) и остановка
  сервера учтены.
- Новые и существующие тесты зелёные (`node --test`), линтер зелёный,
  ноль npm-зависимостей.
- Документация (`manual_docs/…`, `docs/project-context.md`) обновлена и
  покрыта статическими тестами.
- `/guide-models` и `/guide-test-agents` не изменены; `slide-pptx` работает
  на модели сессии.

<!-- maestro:sanitize
status: CLEAN
date: 2026-12-29
hash: 64ca3926790a15ec574b3571d86e63dfccb0e902f0cfbd8cf8c3ce11bacd0bee
-->

<!-- maestro:review
reviewer: opus
date: 2026-12-29
verdict: approve
hash: ffc8854445507af6f0f9040eefb6ea2fae05a5b3e01eb51503c1ce3eb3555eb8
-->
