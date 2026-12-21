# version: 1
- feature: slide-groups
- added: 2026-12-21
- status: active
- last_full_pass:
- released:
- risk:
  - slides-template: MEDIUM
  - slides-qa: MEDIUM
  - guide-rules: MEDIUM
- scenarios:
  - `.opencode/skills/slides/scripts/server.test.cjs:1` — template group navigation static contract (группы, разделитель, Shift+←/→)
    run: cd .opencode/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/qa.test.cjs:1` — validateDeckHtml group-intro и buildPrompt напоминание о разделителе
    run: cd .opencode/skills/slides && node --test scripts/qa.test.cjs
    workdir: .
  - `.opencode/skills/slides/scripts/cli.test.cjs:1` — статические контракты guide.md, SKILL.md и manual_docs по группам слайдов
    run: cd .opencode/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] Групповая навигация в браузере: кнопки «Начало» + разделители, активная группа, Shift+←/→, скрытие без разделителей, отсутствие перекрытия контента
