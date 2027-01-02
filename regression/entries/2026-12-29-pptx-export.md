# version: 1
- feature: pptx-export
- added: 2026-12-29
- status: active
- last_full_pass:
- released:
- risk:
  - slides-pptx-library: MEDIUM
  - slides-export-cli: MEDIUM
  - slides-export-api: MEDIUM
  - slides-export-ui: MEDIUM
  - slides-svg-render: MEDIUM
  - guide-pptx-docs: LOW
- scenarios:
  - `guide/skills/slides/scripts/pptx.test.cjs:1` — план/валидация/planPreservesDraft/ZIP/OOXML/validatePptx/writePptxAtomic
    run: cd guide/skills/slides && node --test scripts/pptx.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/svg-render.test.cjs:1` — computeTargetSize/resolveRenderers/renderSvgToPng, бюджет и очистка temp
    run: cd guide/skills/slides && node --test scripts/svg-render.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/export-pptx.test.cjs:1` — CLI plan/build/check, коды, атомарность
    run: cd guide/skills/slides && node --test scripts/export-pptx.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/server.test.cjs:1` — POST/GET /pptx, fallback, stale, занятость, shutdown, static UI contract
    run: cd guide/skills/slides && node --test scripts/server.test.cjs
    workdir: .
  - `guide/skills/slides/scripts/cli.test.cjs:1` — статические контракты slide-pptx/Guide/SKILL/доков
    run: cd guide/skills/slides && node --test scripts/cli.test.cjs
    workdir: .
  - [Manual] В реальном OpenCode: кнопка «Экспорт в PowerPoint» на `/d/<session_id>` → субагент `slide-pptx` (если установлен) → скачивание валидного `.pptx`; открыть в Keynote/PowerPoint/Quick Look без предупреждения о восстановлении; проверить текст, списки, числа, `note`, `notes`; повторный экспорт после правки колоды скачивает новый текст; сбой ИИ → статус «ИИ-переработка недоступна — собрано из чернового плана»; визуальная проверка 1280×720 и 1440×900 при открытой/закрытой панели чата и наличии `.group-nav` (кнопка, «Чат», статус, `.qa-close` не перекрывают друг друга и `.stage`). Для фичи SVG-картинок: экспортировать демо-колоду с SVG-пейзажем и SVG-графиком, убедиться, что `ppt/media/*.png` присутствуют в ZIP, картинки видны на слайдах, текст редактируется, файл открывается без восстановления; при отсутствии рендера сборка даёт подписи и `ok: true` (юнит-тест с инъекцией `renderSvg`). **Выполнено 2027-01-02 (CLI, macOS):** `deck-sips.pptx` (обычная цепочка, 2 PNG 1920×800/1920×840, bold и кириллица живьём подтверждены), `deck-chrome.pptx` (принудительный Chrome, 2 PNG), `deck-fallback.pptx` (без рендера: 0 media, подписи `label`, размер как у прежнего экспорта) — все три `check` ok; пользователь: «Все соответствует» (без восстановления, картинки на месте).
