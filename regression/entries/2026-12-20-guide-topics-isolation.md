# version: 1
- feature: guide-topics-isolation
- added: 2026-12-20
- status: active
- last_full_pass:
- released:
- risk:
  - slides-server: MEDIUM
  - slides-bind-cli: MEDIUM
  - guide-rules: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — главная страница (проект → тема → колода), асинхронный lookup/fallback, slides QA/SSE/undo
    run: cd .opencode/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — bind.sh (prune/коллизия) и статические контракты Guide/manual_docs
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] Главная страница с реальными сессиями OpenCode: группа startup и заголовки тем, непривязанные — «Без проекта»
