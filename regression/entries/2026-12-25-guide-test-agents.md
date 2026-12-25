# version: 1
- feature: guide-test-agents
- added: 2026-12-25
- status: active
- last_full_pass:
- released:
- risk:
  - guide-test-agents-cli: MEDIUM
  - guide-test-agents-command: MEDIUM
  - guide-subagents-docs: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/guide-test-agents.test.cjs:1` — CLI prep/check-designer/check-svg/cleanup
    run: cd .opencode/skills/slides && node --test scripts/guide-test-agents.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты команды/доков
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — валидатор inline SVG (зависимость check-svg)
    run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs
    workdir: .
  - [Manual] В реальном OpenCode: `/guide-models` (назначить модели) → `/guide-test-agents`; таблица с фактическими моделями/статусами; временный каталог `.slides/.server/guide-test-agents/` отсутствует; реальные колоды не изменены; для FAIL — вернуть рабочие модели через `/guide-models`. Отдельно — ветка сбоя `opencode session export` → fallback `opencode export` (`не получено`/`не получено`, `<providerID>/<id>`/`—`, `—`/`—`).
