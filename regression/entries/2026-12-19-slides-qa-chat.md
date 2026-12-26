# version: 1
- feature: slides-qa-chat
- added: 2026-12-19
- status: active
- last_full_pass:
- released:
- risk:
  - slides-server: MEDIUM
  - slides-qa-ui: MEDIUM
- scenarios:
  - `guide/skills/slides/scripts/server.test.cjs:1` — QA state busy, HTTP, SSE/reload, template static contract
    run: cd guide/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/qa.test.cjs:1` — QaService busy cache and active session state
    run: cd guide/skills/slides && node --test scripts/qa.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/cli.test.cjs:1` — bind.sh and docs static contract
    run: cd guide/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
