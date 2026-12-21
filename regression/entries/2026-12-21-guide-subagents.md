# version: 1
- feature: guide-subagents
- added: 2026-12-21
- status: active
- last_full_pass:
- released:
- risk:
  - slides-qa: MEDIUM
  - slides-template: MEDIUM
  - guide-rules: MEDIUM
  - guide-models-cli: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — безопасный inline SVG validator
    run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/guide-models.test.cjs:1` — guide-models CLI list/current/set/unset
    run: cd .opencode/skills/slides && node --test scripts/guide-models.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/validate-deck.test.cjs:1` — validate-deck CLI
    run: cd .opencode/skills/slides && node --test scripts/validate-deck.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты агентов/команды/правил/доков
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — template inline SVG static contract
    run: cd .opencode/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - [Manual] Проверка в реальном OpenCode: /guide-models (выбор/снятие модели, opencode reload), вызов Guide → slide-charts/slide-images/slide-designer, отображение inline SVG в браузере, validate-deck.cjs при невалидном SVG
