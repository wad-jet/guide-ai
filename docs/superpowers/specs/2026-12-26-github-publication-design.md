# Спека: подготовка Guide к публикации в GitHub

- **Дата:** 2026-12-26
- **Статус:** утверждено (2026-12-26)
- **Ветка:** `feature/github-publication`
- **Основание:** задача из `@maestro-init -aa`: подготовить проект к публикации в GitHub — скрипты `guide-install.sh` и `guide-update.sh` (глобальная и локальная установка по флагу `--global`), README на английском и `README.ru.md` на русском; исключить из репозитория ранее закоммиченные конфиденциальные данные из `topics/` и `.opencode/`.

## 1. Зачем

Репозиторий Guide нужно опубликовать на GitHub, не раскрыв конфиденциальных данных:

- В истории git (61 коммит) лежат `topics/` (приватные материалы обсуждений) и `.opencode/` (включая локальные конфиги моделей `opencode.json`, `opencode.go.json` и сам Guide — агентов, команды, скилл slides). Обе папки уже добавлены в `.gitignore`, но ранее закоммиченные файлы остаются отслеживаемыми и присутствуют в истории; перед переписыванием истории они снимаются с отслеживания с сохранением локальных копий на диске.
- У проекта нет удалённого репозитория, поэтому переписывание истории безопасно.
- Пользователю нужны понятные install/update-скрипты и README на английском и русском, чтобы любой мог установить Guide глобально (`~/.config/opencode`) или локально (`.opencode/` проекта).

## 2. Цели

- Публичный исходный код Guide живёт в папке `guide/` (структура повторяет `.opencode/`), а локальная `.opencode/` остаётся вне git и содержит только локальные конфиги + установленную копию.
- `guide-install.sh` устанавливает Guide из локальной копии репозитория: локально — в `<текущий каталог>/.opencode/`, с `--global` — в `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/`.
- `guide-update.sh` обновляет установку из репозитория: при чистом git-дереве делает `git pull --ff-only` (если не передан `--no-pull`), затем переустанавливает файлы.
- `README.md` (English) и `README.ru.md` (русский), `LICENSE` (MIT) описывают проект, установку, обновление и структуру.
- Из всей истории git удаляются пути `topics/` и `.opencode/`, а также исторические пути конфиденциальной темы вне `topics/` (см. §5.5); в опубликованной истории нет конфиденциальных файлов, их объектов и упоминаний темы в старых ревизиях и сообщениях коммитов.
- Существующие поведение Guide и 149 тестов сохраняются (пути тестов/доков обновляются под `guide/`).

## 3. Не-цели и анти-цели

**Не-цели:**
- Не менять поведение Guide, сервера слайдов, панели «Чат», субагентов и их контракты.
- Не создавать CI, автоматический релиз, теги, Docker, npm-пакеты.
- Не создавать удалённый репозиторий на GitHub и не выполнять `git push` автоматически (нет remote; публикация — отдельное действие пользователя).
- Не удалять локальные конфиденциальные файлы пользователя (`topics/`, `.opencode/opencode.json`, `opencode.go.json`) с диска — они остаются локально и игнорируются git.
- Не делать uninstall-скрипт.
- Не переписывать содержимое `docs/superpowers/specs` и `manual_docs` по смыслу, за исключением: (а) обновления путей, затронутых переездом в `guide/`, и (б) удаления упоминаний конфиденциальной темы (названия и пути `topics/...`) с заменой на нейтральные примеры.

**Анти-цели (провал):**
- В публичном дереве или в любом коммите/объекте истории остаются `topics/`, `.opencode/` (включая `opencode.json`, `opencode.go.json`), исторические файлы конфиденциальной темы вне `topics/` или идентификаторы темы в старых ревизиях/сообщениях коммитов.
- Установщик перезаписывает локальный `opencode.json` пользователя или кладёт тестовые `*.test.cjs` в установку.
- Установщик зависит от Bash 4 / GNU-утилит (ломается на macOS Bash 3.2).
- После переезда тесты не находят исходники или статические контракты ломаются без обновления.
- Глобальная установка ломает рантайм-инструкции `/guide-models`, `/guide-test-agents`, скилл `slides` или агентов (неподставленный `{{OPENCODE_DIR}}`, неверный путь к `opencode.json` или временному каталогу `.slides/.server/guide-test-agents`).

## 4. Рассмотренные подходы

1. **Подход A (выбран): `guide/` — публичный источник.**
   `guide/agents/*.md`, `guide/commands/*.md`, `guide/skills/slides/SKILL.md` + `scripts/` (с тестами), `guide/opencode.example.json`. Текстовые файлы содержат токен `{{OPENCODE_DIR}}` для всех путей установки, который `guide-install.sh` подставляет при копировании: локально — `.opencode`, при `--global` — абсолютный путь целевого каталога. Локальная `.opencode/` полностью в `.gitignore`; установщик копирует из `guide/` в `.opencode/` или `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/`. Плюсы: чистый корень, единый источник, локальные конфиги отделены, глобальная установка работает из любого cwd; минус: механическое обновление путей в тестах/доках и подстановка токена при установке.
2. **Подход B (отклонён): исходники в корне репозитория** (`agents/`, `commands/`, `skills/`). Плюс: меньше вложенности; минусы: корень смешивается с `docs/`, `manual_docs/`, `regression/`, больше коллизий и правок путей.
3. **Только `git rm --cached` без переписывания истории (отклонён):** файлы остаются в старых коммитах — конфиденциальные данные утекают при публикации.
4. **Начать с чистого листа (отклонён):** теряется история разработки (спеки, планы, коммиты Guide); выбран вариант — переписать историю с сохранением остальных коммитов.
5. **Установщик скачивает с GitHub по URL (отклонён):** требует захардкоженного адреса репозитория и сети; выбран запуск из локальной копии репозитория.

## 5. Требования

### 5.1. Публичная структура `guide/`

- Перенести из `.opencode/` в `guide/` (через `git mv` — история файлов сохраняется, насколько позволяет последующее переписывание):
  - `agents/guide.md`, `agents/slide-designer.md`, `agents/slide-charts.md`, `agents/slide-images.md`;
  - `commands/guide-models.md`, `commands/guide-test-agents.md`;
  - `skills/slides/SKILL.md` и `skills/slides/scripts/` целиком: `server.cjs`, `sessions.cjs`, `qa.cjs`, `migrate-decks.cjs`, `validate-deck.cjs`, `guide-models.cjs`, `guide-test-agents.cjs`, `template.html`, `start.sh`, `stop.sh`, а также тесты `*.test.cjs`;
  - `opencode.example.json` → `guide/opencode.example.json`.
- НЕ переносить и НЕ публиковать: `.opencode/opencode.json`, `.opencode/opencode.go.json` (локальные конфиги моделей). В git они должны быть сняты с отслеживания (`git rm --cached`), на диске остаются.
- Локальная `.opencode/` после переезда: только игнорируемые локальные файлы + установленная копия Guide (можно восстановить запуском `./guide-install.sh` из корня репозитория).
- Runtime-инструкции внутри всех текстовых файлов `guide/` (`agents/*.md`, `commands/*.md`, `skills/slides/SKILL.md`) используют явный токен `{{OPENCODE_DIR}}` для каждого пути к скриптам/конфигу установки, например `{{OPENCODE_DIR}}/skills/slides/scripts/start.sh`, `{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs`, `{{OPENCODE_DIR}}/opencode.json`, `{{OPENCODE_DIR}}/opencode.example.json`. `guide-install.sh` при копировании подставляет вместо токена `.opencode` для локальной установки (относительно `$PWD`, откуда запускаются команды) и абсолютный разрешённый путь target для `--global` (`${XDG_CONFIG_HOME}/opencode` или `$HOME/.config/opencode`). В установленных файлах не остаётся ни одного вхождения `{{OPENCODE_DIR}}`; в исходниках `guide/` токен сохраняется.
- Тесты и статические контракты (`guide/skills/slides/scripts/*.test.cjs`) читают исходники из `guide/...` (обновить `ROOT`-пути в `cli.test.cjs`, `guide-models.test.cjs`); `manual_docs/how-to/*.md` ссылаются на исходник скилла как `../../guide/skills/slides/SKILL.md`; соответствующие проверки в `cli.test.cjs` обновить.
- `guide-models.cjs`: `DEFAULT_CONFIG = path.resolve(__dirname, '../../..', 'opencode.json')` — путь конфига по умолчанию относительно каталога установки (`<opencode-dir>/opencode.json`), что даёт `.opencode/opencode.json` при локальной и `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json` при глобальной установке. Явные `--config` и `GUIDE_MODELS_CONFIG` сохраняют приоритет. Запуск из дерева исходников (`guide/skills/slides/scripts/guide-models.cjs`) без установки разрешает `guide/opencode.json` и возвращает `CONFIG_NOT_FOUND` — ожидаемое поведение, задокументированное в README.
- `guide-test-agents.cjs`: `DEFAULT_DIR` вычисляется от cwd как `path.resolve(process.cwd(), '.slides/.server/guide-test-agents')` (а не через `../../../..` от `__dirname`), чтобы временные файлы попадали в `.slides/` текущего проекта и при локальной, и при глобальной установке; явные `--dir` и `GUIDE_TEST_AGENTS_DIR` сохраняют приоритет.
- Полный инвентарь `__dirname`- и `ROOT`-зависимостей при переезде: `cli.test.cjs` (`ROOT`), `guide-models.test.cjs` (`REPO_ROOT`, `REAL_CONFIG`, `REAL_CONFIG_FREE`), `guide-models.cjs` (`DEFAULT_CONFIG`), `guide-test-agents.cjs` (`DEFAULT_DIR`), `guide-test-agents.test.cjs`; все пути пересчитаны под `guide/` или cwd/install-dir по правилам выше.
- Тестовая команда проекта (секция 14 `docs/project-context.md`) обновляется на запуск из `guide/skills/slides` (`cd guide/skills/slides && node --test`) либо эквивалент, покрывающий все тесты, включая новый тест установщика. Lint-команда: `for f in guide/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh`.

### 5.2. `guide-install.sh`

- Bash 3.2-совместимый (`#!/usr/bin/env bash`, без Bash 4-конструкций), `set -u` минимум; понятные ошибки на русском/английском (достаточно английского в скрипте, README на двух языках).
- Расположение: корень репозитория, исполняемый (`chmod +x`).
- Интерфейс:
  - `./guide-install.sh` — локальная установка в `$PWD/.opencode` (текущий рабочий каталог — корень проекта, куда ставим);
  - `./guide-install.sh --global` — глобальная установка в `${XDG_CONFIG_HOME}/opencode`, если `XDG_CONFIG_HOME` задан и является абсолютным путём, иначе в `$HOME/.config/opencode` (всегда абсолютный разрешённый путь);
  - `./guide-install.sh --help` — справка, код 0;
  - неизвестный флаг → сообщение об использовании, ненулевой код.
- Источник — `guide/` рядом со скриптом (вычисляется от пути скрипта, не от `$PWD`); отсутствие `guide/` → ошибка, ненулевой код.
- Подстановка `{{OPENCODE_DIR}}`: для каждого `.md`-файла из `guide/` (агенты, команды, `SKILL.md`) копирование выполняется через текстовую подстановку токена на `.opencode` (локально) или на абсолютный `<target>` (`--global`) без shell-интерполяции содержимого файлов; остальные файлы копируются побайтово с сохранением режима. Итог: ни одного `{{OPENCODE_DIR}}` в установленных файлах.
- Валидация окружения для `--global`: если `HOME` не задан и `XDG_CONFIG_HOME` не задан — понятное сообщение об ошибке и ненулевой код (не `unbound variable` при `set -u`); если `XDG_CONFIG_HOME` задан, но не абсолютный путь (не начинается с `/`) — понятная ошибка и ненулевой код.
- Копирует:
  - `guide/agents/*.md` → `<target>/agents/`;
  - `guide/commands/*.md` → `<target>/commands/`;
  - `guide/skills/slides/**` → `<target>/skills/slides/` с исключением `*.test.cjs` (тесты в установку не попадают);
  - `guide/opencode.example.json` → `<target>/opencode.example.json`.
- Сохраняет исполняемые биты `.sh`-скриптов (`start.sh`, `stop.sh`).
- Никогда не перезаписывает существующий `<target>/opencode.json`; не удаляет и не трогает чужие файлы/агентов/команды в target.
- Установщик не удаляет устаревшие файлы предыдущих установок (например, удалённые из `guide/` скрипты) — осознанное допущение, отражённое в README; «чистая» установка достигается ручной очисткой target пользователем.
- Идемпотентен (повторный запуск даёт то же состояние), создаёт недостающие каталоги.
- Печатает итог: абсолютный путь target, список/количество установленных файлов, подсказку про `opencode reload`/перезапуск.
- Ненулевой код при ошибке копирования/создания каталога.

### 5.3. `guide-update.sh`

- Bash 3.2-совместимый, исполняемый, в корне репозитория.
- Интерфейс: `./guide-update.sh [--global] [--no-pull] [--help]`.
- Определяет корень репозитория (каталог скрипта). Если это git-рабочее дерево и не передан `--no-pull`:
  - грязное рабочее дерево (`git status --porcelain` не пусто) → сообщение об ошибке, ненулевой код, установка не меняется;
  - `git pull --ff-only`; ошибка pull (нет сети/расхождение истории) → сообщение, ненулевой код, установка не меняется.
- После успешного pull (или при `--no-pull`) вызывает `guide-install.sh` из каталога скрипта с теми же флагами `--global`/локальным режимом и пробрасывает код возврата. В локальном режиме `git pull` выполняется в каталоге репозитория (каталог `guide-update.sh`), а установка идёт в `$PWD/.opencode` каталога, из которого запущен `guide-update.sh`; это поведение явно документируется в README.
- Не перезаписывает `opencode.json` пользователя (поведение наследуется от install).

### 5.4. Документация публикации

- `README.md` (English) и `README.ru.md` (Russian), ссылающиеся друг на друга:
  - что такое Guide (слайды и обсуждения в OpenCode), возможности;
  - требования: Node.js ≥ 18, Bash 3.2+, OpenCode CLI;
  - быстрый старт: клонировать репозиторий, `./guide-install.sh --global` (или `./guide-install.sh` локально в `$PWD/.opencode`), выполнить `opencode reload` / перезапустить OpenCode, запустить сервер слайдов рабочей командой для выбранного режима: локально `bash .opencode/skills/slides/scripts/start.sh`, глобально `bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"`; агент Guide и скилл `slides` лежат в `<opencode-dir>/agents/guide.md` и `<opencode-dir>/skills/slides/SKILL.md`;
  - примечание об обновлении: `guide-update.sh` не удаляет устаревшие файлы старых установок в target (политика «не трогать чужие файлы»); при необходимости очистить target вручную; при запуске `/guide-models` из не установленной копии `guide/` без установки ожидается `CONFIG_NOT_FOUND`;
  - команды `/guide-models`, `/guide-test-agents`, ссылки на `manual_docs/index.md`;
  - обновление: `./guide-update.sh --global` (или локально, с установкой в `$PWD/.opencode`; pull выполняется в каталоге репозитория), флаг `--no-pull` (без `git pull`, только переустановка);
  - структура репозитория: `guide/` (публичный источник Guide), `manual_docs/`, `docs/superpowers/`, `regression/`, скрипты установки;
  - конфиденциальность: локальные `.opencode/opencode.json`, `.opencode/opencode.go.json`, `topics/`, `.slides/`, `.maestro/`, `TODO.md` не входят в репозиторий; глобальная установка хранит модели только в локальном конфиге;
  - лицензия MIT.
- `LICENSE` — MIT, год 2026, правообладатель Oleg Demidov.
- `.gitignore`: сохранить игнор `/.maestro/`, `/.slides/`, `/.opencode/`, `/topics/`, `/TODO.md`; убрать дублирующую строку `/.opencode/opencode.json` (покрывается `/.opencode/`).
- `docs/project-context.md`: обновить все вхождения путей по правилу «источник в репозитории → `guide/...`, установленная копия/локальные конфиги → `.opencode/...`», включая §1, §5, §10, §11, §12, §14 (в §10/§14 — команды из `guide/skills/slides` и линт корневых скриптов); отметить, что публичный источник Guide — `guide/`, а `.opencode/` — локальная установка/конфиги.
- `regression/entries/*.md`: обновить пути исходников и команды запуска тестов на `guide/skills/slides` (например, `cd guide/skills/slides && node --test scripts/<file>.test.cjs`), сохранив смысл исторических записей.
- `manual_docs/`: обновить ссылки на исходник скилла на `../../guide/skills/slides/SKILL.md` и пути к исходникам скриптов на `guide/skills/slides/scripts/...`, оставить `.opencode/...` только для описания локальной установки/конфигов; добавить раздел/ссылку на README про локальную и глобальную установку — по diff-сверке шага 14.
- Вычистить упоминания конфиденциальной темы в публичных документах (`docs/superpowers/specs/*.md`, `docs/superpowers/plans/*.md`, `manual_docs/**/*.md`): заменить название темы и пути `topics/...` на нейтральные примеры (например, «обсуждение запуска нового сервиса», `topics/<topic>/`), не меняя смысл технических разделов.

### 5.5. Переписывание истории и очистка

- Выполняется после merge feature-ветки в `main` (шаг 18), так как меняет хеши коммитов.
- **Требование к опубликованной истории:** в ней не должно быть ни конфиденциальных файлов темы, ни идентификаторов темы в старых ревизиях и сообщениях коммитов. Помимо `topics/` и `.opencode/`, из всех коммитов удаляются исторические пути конфиденциальной темы вне `topics/`: `docs/concept.md`, `docs/data-sources.md`, `docs/decision-log.md`, `docs/opus-analysis.md`, `docs/roadmap.md`, `docs/segment-comparison.md`, `docs/status.md`, `intro.md`, `manual_docs/how-to/start-new-topic.md`, `manual_docs/how-to/topic-workspace.md` (в baseline-коммите они лежали вне `topics/`). Содержимое всех файлов во всех коммитах и сообщения коммитов вычищаются от идентификаторов темы (slug и оба русских названия) с заменой на нейтральные `zapusk-knizhnogo-kluba` / «книжный клуб»; англоязычное упоминание старой темы в субъекте `b378573` нейтрализуется в сообщении коммита.
- **До переписывания:** убедиться, что `git ls-files topics .opencode` пуст (файлы сняты с отслеживания в feature-коммитах через `git rm --cached -r --ignore-unmatch topics .opencode`, рабочие локальные копии сохранены на диске и игнорируются), `git status` чистый; сделать резервную копию `.git` вне репозитория (например, `cp -a .git <внешний_каталог>/guide-git-backup-2026-12-26`), чтобы можно было откатить rewrite; подготовить вне репозитория helper для чистки, извлекающий три закодированных шаблона из `CONFIDENTIAL_TOPIC_PATTERN` в `guide/skills/slides/scripts/cli.test.cjs` (без plaintext-литералов в отслеживаемых файлах).
- Из всех коммитов всех веток удаляются пути `topics/`, `.opencode/` и перечисленные исторические пути, а содержимое файлов и сообщения коммитов переписываются: используется `git filter-branch -f` с `--tree-filter` (удаление путей + замена идентификаторов в файлах), `--msg-filter` (замена идентификаторов и нейтрализация субъекта `b378573`) и `--prune-empty -- --all`, без внешних зависимостей (например, без `git-filter-repo`); пустые после чистки коммиты удаляются. Rewrite выполняется на `main` после merge.
- После переписывания: удалить `refs/original/*`, очистить reflog (`git reflog expire --expire=now --all`), `git gc --prune=now`, чтобы конфиденциальные объекты не остались в `.git`.
- **Запрещено `git reset --hard`:** он удалил бы сохранённые локальные файлы `topics/` и `.opencode/`. При необходимости синхронизировать индекс с новым HEAD только index-only операцией (`git read-tree --reset HEAD` или `git reset` без `--hard`), не трогая игнорируемые файлы на диске; восстановление установленной копии Guide — `./guide-install.sh`.
- Проверки после очистки (проверки содержимого обязательны, path-only недостаточно):
  - содержимое всех ревизий/диффов и сообщений коммитов (`git log --all -p`, все достижимые объекты) не содержит идентификаторов темы по извлечённому из `CONFIDENTIAL_TOPIC_PATTERN` шаблону — скан возвращает пусто;
  - субъект коммита `b378573` нейтрализован: в переписанной истории нет старого англоязычного субъекта; если коммит сохранился после `--prune-empty`, его субъект равен `docs(topics): move topic materials into topic workspace`, если он удалён как опустевший после удаления конфиденциальных путей — субъекта нет вовсе;
  - `git log --all --name-only --pretty=format:` и `git rev-list --all --objects` не содержат имён `topics/`, `.opencode/` и перечисленных исторических путей;
  - `git ls-files topics .opencode` пуст; в рабочем дереве `topics/` и `.opencode/` остаются на диске (локальные), но игнорируются git;
  - `git status` чистый; `git fsck` не показывает оставшихся конфиденциальных объектов;
  - все тесты зелёные на новом `main`.
- История остальных файлов (docs, manual_docs, guide, скрипты) сохраняется, хеши коммитов меняются.

### 5.6. Тесты

- Новый `guide/skills/slides/scripts/install.test.cjs` (Node `node:test`) проверяет install/update на временных каталогах (HOME/XDG_CONFIG_HOME и cwd подменяются; реальные `~/.config/opencode` и репозиторий не затрагиваются):
  - локальная установка создаёт `.opencode/agents/*`, `.opencode/commands/*`, `.opencode/skills/slides/SKILL.md` и runtime-скрипты; `*.test.cjs` отсутствуют;
  - `--global` уважает `XDG_CONFIG_HOME` (или `HOME`) и ставит в абсолютный `<target>/opencode`;
  - подстановка `{{OPENCODE_DIR}}`: во всех установленных `.md` локально заменено на `.opencode`, при `--global` — на абсолютный target; ни одного вхождения `{{OPENCODE_DIR}}` в установленных файлах, а в исходниках `guide/` токен сохранён;
  - валидация окружения: при отсутствии `HOME` и `XDG_CONFIG_HOME` и при относительном `XDG_CONFIG_HOME` — понятная ошибка и ненулевой код (без `unbound variable`);
  - существующий `opencode.json` не перезаписывается;
  - `opencode.example.json` устанавливается;
  - исполняемые биты `.sh` сохраняются;
  - повторная установка идемпотентна;
  - `--help` код 0; неизвестный флаг — ненулевой код;
  - `guide-test-agents.cjs` по умолчанию использует `.slides/.server/guide-test-agents` относительно cwd (проверка во временном cwd, без запуска из каталога исходников);
  - `guide-update.sh` без `--no-pull` на временном git-репозитории с удалённым bare-репо подтягивает изменения и переустанавливает; грязное дерево → ошибка; `--no-pull` не делает pull; локальный target = `$PWD/.opencode` при вызове из другого каталога.
- Обновить существующие статические контракты `cli.test.cjs` под `guide/` (пути чтения исходников, ссылки в `manual_docs`, `.gitignore`-ожидания: `.opencode/` игнорируется, `guide/` — нет). Статический тест Bash 3.2-совместимости (список `bash4Patterns`) расширить с `[START_SH, STOP_SH]` на `[START_SH, STOP_SH, path.join(ROOT, 'guide-install.sh'), path.join(ROOT, 'guide-update.sh')]`; добавить проверку наличия `{{OPENCODE_DIR}}` в исходниках `guide/agents/*.md`, `guide/commands/*.md`, `guide/skills/slides/SKILL.md` и отсутствия упоминаний конфиденциальной темы в публичных доках.
- `guide-models.test.cjs`: обновить `REPO_ROOT`, `REAL_CONFIG`, `REAL_CONFIG_FREE`, `REAL_SLIDES_DIR` и путь к `guide/opencode.example.json`; добавить/сохранить проверку `DEFAULT_CONFIG` (`<install-dir>/opencode.json`) для локальной (`<tmp>/.opencode`) и глобальной (`<tmp>/config/opencode`) раскладок через временную установку/копию скрипта, а также ожидаемый `CONFIG_NOT_FOUND` при запуске из дерева исходников `guide/`.

## 6. Ограничения и риски

- Bash 3.2 на macOS: без `mapfile`, `declare -A`, `${var,,}`, `&>` и т.п.
- Ноль npm-зависимостей; только Node.js ≥ 18 и стандартные утилиты.
- Переписывание истории меняет хеши всех коммитов; remote отсутствует — force-push не нужен. Перед rewrite обязателен бэкап `.git` вне репозитория; если позже появится remote со старой историей — публиковать только переписанную историю.
- Локальная `.opencode/` после переезда лишается части файлов в рабочем дереве; восстановление — запуск `./guide-install.sh` из корня репозитория (это же описано в README/контексте).
- Тесты и документация ссылаются на пути — нужна полная механическая сверка, иначе статические контракты упадут.
- Каталог `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` подтверждён как рабочий каталог глобальных агентов OpenCode на этой машине; при `--global` `guide-install.sh` подставляет его абсолютный путь вместо `{{OPENCODE_DIR}}`, а `guide-models.cjs` читает `<target>/opencode.json` — покрыть тестом.
- Устаревшие файлы прежних установок в target не удаляются автоматически (принятый риск, оговорённый в README); при желании пользователь очищает target вручную.

## 7. Критерии приёмки

- `guide/` содержит всех агентов, команды, скилл, скрипты и тесты; `.opencode/` не отслеживается git; `opencode.json`/`opencode.go.json` не в git.
- `guide-install.sh` и `guide-update.sh` исполняемы, работают локально и с `--global`, покрыты тестами; `--help` и ошибки корректны.
- `README.md`, `README.ru.md`, `LICENSE` (MIT) добавлены; `.gitignore` актуален.
- Все тесты зелёные (`node --test`), lint зелёный, статические контракты обновлены.
- После merge история переписана и проверена: до rewrite `git ls-files topics .opencode` пуст и сделан бэкап `.git` вне репозитория; после rewrite — ни одного пути `topics/`, `.opencode/` или исторических путей конфиденциальной темы (`docs/concept.md`, `docs/data-sources.md`, `docs/decision-log.md`, `docs/opus-analysis.md`, `docs/roadmap.md`, `docs/segment-comparison.md`, `docs/status.md`, `intro.md`, `manual_docs/how-to/start-new-topic.md`, `manual_docs/how-to/topic-workspace.md`) в `git log --all --name-only` и `git rev-list --all --objects`, проверка содержимого всех ревизий/диффов/сообщений по извлечённому шаблону пуста, старый англоязычный субъект `b378573` отсутствует (нейтральный субъект `docs(topics): move topic materials into topic workspace` присутствует, если коммит не удалён `--prune-empty` как опустевший), `git status` чистый, локальные конфиденциальные файлы на диске сохранены (`git reset --hard` не использовался).
- `docs/project-context.md`, `manual_docs/`, `regression/entries/*.md` и `docs/superpowers/` соответствуют новым путям; в публичных файлах нет токенов `{{OPENCODE_DIR}}` (кроме исходников `guide/`), названий/путей конфиденциальной темы и секретов (SEC-3).
- `guide-install.sh` подставляет `{{OPENCODE_DIR}}` корректно для локальной и глобальной установки; команды `/guide-models`, `/guide-test-agents` и запуск сервера работают в обоих режимах (покрыто тестами).

<!-- maestro:sanitize
status: CLEAN
date: 2026-12-26
hash: 8fd664fc5cab0da3eecb09ac365f7be23c14d5469425b83cb1fcdb23a1fd3169
-->

<!-- maestro:review
reviewer: opus
date: 2026-12-26
verdict: approve
hash: 8fd664fc5cab0da3eecb09ac365f7be23c14d5469425b83cb1fcdb23a1fd3169
-->
