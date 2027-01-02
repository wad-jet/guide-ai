# Guide — слайды и обсуждения в OpenCode

[English](README.md) | Русский

Guide превращает длинные ответы в короткие слайды в браузере, пока вы обсуждаете варианты, сравнения, расчёты и планы в [OpenCode](https://opencode.ai).

## Что такое Guide

Guide добавляет наглядный сценарий обсуждения поверх OpenCode:

- основной агент `guide` решает, когда ответ стоит показать на слайдах, и оставляет в терминале короткий ответ со ссылкой на колоду;
- скилл `slides` рендерит локальную колоду в браузере без зависимостей — одна колода на сессию OpenCode;
- три субагента помогают с оформлением: `slide-designer` (вёрстка), `slide-charts` (графики и схемы) и `slide-images` (векторные иллюстрации);
- панель **«Чат»** на каждой колоде позволяет задавать уточняющие вопросы в той же сессии OpenCode, проверять и откатывать правки слайдов, не теряя контекст обсуждения.

## Требования

- Node.js ≥ 18 (только стандартная библиотека, без npm-зависимостей)
- Bash 3.2+ (работает на macOS и Linux)
- OpenCode CLI

## Быстрый старт

1. Клонируйте репозиторий и перейдите в его каталог:

   ```bash
   git clone <repository-url>
   cd <repository-directory>
   ```

2. Установите Guide глобально или локально.

   Из клонированного репозитория выполните глобальную установку:

   ```bash
   # Глобальная установка в ${XDG_CONFIG_HOME:-$HOME/.config}/opencode
   ./guide-install.sh --global
   ```

   При локальной установке целевой каталог — всегда `$PWD/.opencode` того каталога, откуда запущена команда. Чтобы установить Guide в свой проект, запустите скрипт из корня проекта, указав путь к клонированному репозиторию:

   ```bash
   cd /path/to/your/project
   /path/to/guide-repo/guide-install.sh
   ```

   (Запуск `./guide-install.sh` внутри клонированного репозитория установит Guide в `.opencode` этого репозитория.)

   Установщик подставляет вместо `{{OPENCODE_DIR}}` в агентах, командах и `SKILL.md` фактический каталог установки. Существующий `opencode.json` он никогда не перезаписывает.

3. Перезагрузите OpenCode:

   ```bash
   opencode reload
   ```

   или перезапустите OpenCode вручную, если команда перезагрузки не сработала.

4. Запустите сервер слайдов:

   ```bash
   # Локальная установка (из корня проекта)
   bash .opencode/skills/slides/scripts/start.sh

   # Глобальная установка (в кавычках — путь может содержать пробелы)
   bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"
   ```

   Команда печатает JSON с `url` сервера колод, `slides_dir`, `port` и `pid`. Повторный запуск переиспользует уже работающий сервер.

### Или установка без git через curl

Скачайте архив репозитория, распакуйте его и запустите установщик из распакованного каталога `guide-ai-main`:

```bash
curl -fsSL https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz | tar -xz
cd guide-ai-main
./guide-install.sh --global
```

Для локальной установки запустите `/path/to/guide-ai-main/guide-install.sh` из корня своего проекта, как описано выше (файлы встанут в `$PWD/.opencode`).

Сами скрипты тоже можно скачать через curl:

```bash
curl -fsSL -O https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-install.sh
curl -fsSL -O https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-update.sh
chmod +x guide-install.sh guide-update.sh
```

Скриптам рядом нужен каталог `guide/`, поэтому для установки без git используется архив. `guide-update.sh` выполняет `git pull --ff-only`, если его каталог — git work tree; в не-git каталоге он пропускает pull с предупреждением и переустанавливает файлы. Для обновления существующего клона используется этот git-клон; для установки или обновления без git — свежий архив с `--no-pull`.

Где лежат установленные файлы (`<opencode-dir>` — это `.opencode` при локальной установке или `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` при глобальной):

- агент: `<opencode-dir>/agents/guide.md`
- скилл: `<opencode-dir>/skills/slides/SKILL.md`
- пример конфигурации: `<opencode-dir>/opencode.example.json`

## Команды

- `/guide-models` — выбрать модели для субагентов `slide-designer`, `slide-charts` и `slide-images`. Модели хранятся только в локальном `<opencode-dir>/opencode.json`.
- `/guide-test-agents` — проверить всех трёх субагентов реальным диспатчем и получить сводную таблицу статусов.

Документация: [manual_docs/index.md](manual_docs/index.md).

## Обновление

Обновите репозиторий и переустановите Guide из него:

```bash
# Глобальная установка
./guide-update.sh --global

# Локальная установка: git pull выполняется в каталоге репозитория, файлы ставятся в $PWD/.opencode
./guide-update.sh

# Переустановка без git pull --ff-only
./guide-update.sh --global --no-pull
```

Обновление без git через curl (свежий архив и `--no-pull`):

```bash
curl -fsSL https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz | tar -xz
cd guide-ai-main
./guide-update.sh --global --no-pull
```

Для локальной установки в свой проект запустите распакованный скрипт из корня проекта:

```bash
cd /path/to/your/project
/path/to/guide-ai-main/guide-update.sh --no-pull
```

Чтобы скачать только обновлённые скрипты, используйте raw-URL из раздела «Быстрый старт» выше.

Примечания:

- `guide-update.sh` выполняет `git pull --ff-only` в каталоге репозитория, если это git work tree (и не передан `--no-pull`), в не-git каталоге пропускает pull с предупреждением и переустанавливает файлы, а из грязного рабочего дерева обновляться отказывается.
- Устаревшие файлы предыдущих версий в целевом каталоге автоматически не удаляются; удалите их вручную, если нужна чистая установка.
- `/guide-models`, запущенная из неустановленного дерева исходников `guide/`, возвращает `CONFIG_NOT_FOUND`; запускайте её из установленной копии (или укажите конфиг явно через CLI).

### Версионирование

Версия репозитория хранится в `guide/VERSION`. При установке `guide-install.sh` копирует её в `<opencode-dir>/guide-version` и печатает `Installed Guide <version> (<count> file(s) into <target>)`. `guide-update.sh` сравнивает установленную и актуальную версии и выводит одну из строк:

- `Guide: installed version unknown → <repo>` — установленная версия не найдена;
- `Guide: <repo> (up to date)` — версии совпадают;
- `Guide: installed <installed> → <repo>` — версии различаются.

## Структура репозитория

- `guide/` — публичный исходник Guide: `agents/`, `commands/`, `skills/slides/` (скилл, скрипты и тесты), `opencode.example.json`
- `manual_docs/` — пользовательская документация
- `docs/superpowers/` — спеки и планы реализации
- `regression/` — реестр рисков регрессии
- `guide-install.sh` — установщик (локально и глобально)
- `guide-update.sh` — обновление и переустановка
- `LICENSE` — лицензия MIT

## Конфиденциальность

Эти локальные файлы не входят в репозиторий и игнорируются git:

- `.opencode/opencode.json`, `.opencode/opencode.go.json`
- `topics/`
- `.slides/`
- `.maestro/`
- `TODO.md`

Секреты и настройки моделей хранятся только в локальной конфигурации; публичный исходник — `guide/`.

## Лицензия

MIT — см. [LICENSE](LICENSE).
