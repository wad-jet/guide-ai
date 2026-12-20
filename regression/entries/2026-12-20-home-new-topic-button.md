# version: 1
- feature: home-new-topic-button
- added: 2026-12-20
- status: active
- last_full_pass:
- released:
- risk:
  - slides-server: MEDIUM
  - slides-home-ui: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — кнопка «+ Новая тема» на главной и POST /api/topics (создание, валидация, busy, ошибки, таймаут, shutdown)
    run: cd .opencode/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты документации новой темы и .gitignore TODO.md
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] Кнопка «+ Новая тема» на реальной главной (порт 4517): создание с названием и без, переход /d/<topic>#1, сообщение при недоступном CLI
