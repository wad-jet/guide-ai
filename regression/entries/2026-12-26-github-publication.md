# version: 1
- feature: github-publication
- added: 2026-12-26
- status: active
- last_full_pass:
- released:
- risk:
  - github-publication-install: HIGH
  - github-publication-update: HIGH
  - github-publication-docs: MEDIUM
  - github-publication-history: HIGH
- scenarios:
  - `.opencode/skills/slides/scripts/install.test.cjs:1` — install/update: локально/`--global`, подстановка `{{OPENCODE_DIR}}`, валидация HOME/XDG, защита `opencode.json`, идемпотентность, pull/dirty/`--no-pull`
    run: cd .opencode/skills/slides && node --test scripts/install.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты: токен `{{OPENCODE_DIR}}`, пути `guide/`, README/LICENSE/privacy, Bash 3.2 для корневых скриптов
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/guide-models.test.cjs:1` — путь конфига по умолчанию от каталога установки, `CONFIG_NOT_FOUND` из дерева исходников
    run: cd .opencode/skills/slides && node --test scripts/guide-models.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/guide-test-agents.test.cjs:1` — каталог по умолчанию от cwd (`.slides/.server/guide-test-agents`)
    run: cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs
    workdir: .
  - [Manual] `./guide-install.sh` (локально в `$PWD/.opencode`), `./guide-install.sh --global` (в `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`), затем `opencode reload` → `/guide-models`, `/guide-test-agents`, запуск сервера слайдов; `opencode.json` не перезаписан; `*.test.cjs` не установлены.
  - [Manual] После merge и rewrite истории: `git ls-files topics .opencode` пуст, `git log --all --name-only` и `git rev-list --all --objects` без путей `topics/`/`.opencode/`, `git status` чистый, локальные `.opencode/opencode.json` и `topics/` на диске.
