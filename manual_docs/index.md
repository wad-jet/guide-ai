# Документация проекта

## Установка

Guide ставится из этого репозитория:

- глобально: `./guide-install.sh --global` (в `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`);
- локально в проект: `./guide-install.sh` (в `$PWD/.opencode`);
- без git через curl-архив: скачайте `https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz`, распакуйте; глобально — `./guide-install.sh --global` из `guide-ai-main`, локально — `/path/to/guide-ai-main/guide-install.sh` из корня проекта (в `$PWD/.opencode`).

После установки выполните `opencode reload` (или перезапустите OpenCode), а затем запустите сервер слайдов: локально `bash .opencode/skills/slides/scripts/start.sh`, глобально `bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"`. Обновление — `./guide-update.sh --global` или `./guide-update.sh` (флаг `--no-pull` переустанавливает без `git pull`). Скрипты сообщают версию: установка печатает `Installed Guide <version> (<count> file(s) into <target>)`, обновление — строку сравнения установленной и актуальной версий (`Guide: installed <installed> → <repo>`, `Guide: <repo> (up to date)` или `Guide: installed version unknown → <repo>`); версия репозитория хранится в `guide/VERSION`. Подробности: [README на русском](../README.ru.md) и [README in English](../README.md).

## Документация

- [Проекты, сессии и слайды в Guide](how-to/projects-and-sessions.md) — дерево проектов и сессий OpenCode на главной, пометки «слайды»/«без слайдов», кнопка генерации и продолжение работы в той же сессии.
- [Как задавать вопросы по слайдам](how-to/use-slides-qa.md) — второй интерфейс к активной OpenCode-сессии.
- [Как листать слайды](how-to/navigate-slides.md) — кнопки навигации, счётчик, подсказки, группы слайдов и управление клавиатурой.
- [Экспорт колоды в PowerPoint](how-to/export-pptx.md) — кнопка экспорта, ИИ-переработка плана, сборка `.pptx`, fallback на черновой план и ограничения.
- [Справочник HTTP API slides-qa](reference/slides-qa-api.md) — маршруты, состояние, коды ошибок и переменные окружения.
- [Субагенты Guide и выбор моделей](how-to/guide-subagents.md) — роли дизайнера, графиков и иллюстраций, inline SVG, команды `/guide-models` и `/guide-test-agents`, хранение локальных моделей.
