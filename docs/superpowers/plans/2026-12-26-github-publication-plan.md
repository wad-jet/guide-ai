# GitHub Publication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Подготовить Guide к публикации в GitHub: публичный исходник в `guide/`, install/update-скрипты с `--global`, README на двух языках, MIT-лицензия, очистка конфиденциальных данных из истории git.

**Architecture:** Подход A — переносим продукт Guide из `.opencode/` в публичную папку `guide/` (структура повторяет `.opencode/`). Рантайм-пути в исходниках `guide/*.md` задаются токеном `{{OPENCODE_DIR}}`, который `guide-install.sh` подставляет при копировании: локально — `.opencode`, с `--global` — абсолютный путь `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`. `guide-update.sh` делает `git pull --ff-only` (если не `--no-pull`) и вызывает install. После merge история git переписывается (`filter-branch` с `--tree-filter`/`--msg-filter`), удаляя `topics/`, `.opencode/` и исторические пути конфиденциальной темы из всех коммитов и вычищая идентификаторы темы из содержимого файлов и сообщений коммитов.

**Tech Stack:** Bash 3.2 (macOS), Node.js ≥ 18 (только `node:test`, без npm-зависимостей), git, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-26-github-publication-design.md`

## Global Constraints

- Bash 3.2-совместимость для всех `.sh`: без `mapfile`, `readarray`, `declare -A`, `local -n`, `${var,,}`, `${var^^}`, `${var@Q}`, `wait -n`, `&>`, `|&`; `#!/usr/bin/env bash`; минимум `set -u`.
- Ноль npm-зависимостей; Node.js ≥ 18; только стандартные утилиты macOS.
- Тестовая команда после переезда: `cd guide/skills/slides && node --test`; линт: `for f in guide/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh`.
- В исходниках `guide/agents/*.md`, `guide/commands/*.md`, `guide/skills/slides/SKILL.md` каждый рантайм-путь к скриптам/конфигу записывается как `"{{OPENCODE_DIR}}/..."` в кавычках (путь с пробелами не ломает команду); литеральное `.opencode/` в этих файлах запрещено; в установленных файлах запрещён `{{OPENCODE_DIR}}`.
- Установщик НИКОГДА не перезаписывает `<target>/opencode.json` (и не создаёт его); тестовые `*.test.cjs` в установку не попадают; чужие/устаревшие файлы в target не удаляются.
- После переезда `.opencode/` и `topics/` не отслеживаются git; локальные `.opencode/opencode.json`, `.opencode/opencode.go.json`, `.opencode/opencode.free.json` (если есть), `topics/` остаются на диске. Никогда не выполнять `git reset --hard` и не удалять эти файлы с диска.
- Упоминания конфиденциальной темы (её slug и русские названия) запрещены в публичных документах — заменяются нейтральным примером: «Запуск книжного клуба» → `zapusk-knizhnogo-kluba`.
- Все команды тестов запускаются из корня репозитория (`/Users/odemidov/dev/startup`), если не указано иное.

## Review Focus

- **Целевой путь с пробелами** (`XDG_CONFIG_HOME="$HOME/Library/Application Support"`): установка проходит, в установленных `.md` путь в командах закавычен и команда работоспособна.
- **Существующий `opencode.json`** (любое содержимое, любые права): install/update его не изменяют и не удаляют.
- **`guide-update.sh` из чужого cwd / при грязном дереве / без сети**: pull идёт в каталоге репозитория, установка — в `$PWD/.opencode`; при грязном дереве или ошибке pull установка не меняется.
- **Пустые/относительные `HOME`/`XDG_CONFIG_HOME`**: понятная ошибка на stderr и ненулевой код (не `unbound variable`), файлы не создаются.
- **Повторная установка и исключение тестов/устаревших файлов**: идемпотентность, нет `*.test.cjs` в target, ранее созданные чужие/устаревшие файлы не удаляются.

---

### Task 1: Перенос Guide в `guide/`, токенизация рантайм-путей и правка путей скриптов/тестов

**Files:**
- Move (`git mv`): `.opencode/agents/*.md` → `guide/agents/`, `.opencode/commands/*.md` → `guide/commands/`, `.opencode/skills/slides/**` → `guide/skills/slides/`, `.opencode/opencode.example.json` → `guide/opencode.example.json`
- Modify: `guide/agents/guide.md`, `guide/agents/slide-designer.md`, `guide/agents/slide-charts.md`, `guide/agents/slide-images.md`, `guide/commands/guide-models.md`, `guide/commands/guide-test-agents.md`, `guide/skills/slides/SKILL.md`
- Modify: `guide/skills/slides/scripts/guide-models.cjs`, `guide/skills/slides/scripts/guide-test-agents.cjs`
- Modify: `guide/skills/slides/scripts/cli.test.cjs`, `guide/skills/slides/scripts/guide-models.test.cjs`, `guide/skills/slides/scripts/guide-test-agents.test.cjs`
- Modify (source links only): `manual_docs/how-to/navigate-slides.md`, `manual_docs/how-to/use-slides-qa.md`, `manual_docs/how-to/guide-subagents.md`, `manual_docs/how-to/projects-and-sessions.md`
- Untrack: `git rm --cached -r topics .opencode`

**Interfaces:**
- Consumes: нет (первый таск).
- Produces: `guide/` как единственный источник Guide; `cli.test.cjs` с `ROOT` = корень репо и исходниками из `guide/`; `guide-models.cjs` `DEFAULT_CONFIG = path.resolve(__dirname, '../../..', 'opencode.json')`; `guide-test-agents.cjs` `DEFAULT_DIR = path.resolve(process.cwd(), '.slides/.server/guide-test-agents')`; токен `{{OPENCODE_DIR}}` в исходниках `guide/`.

- [ ] **Step 1: Перенести отслеживаемые файлы Guide в `guide/` и снять конфиденциальные пути с учёта**

```bash
mkdir -p guide
git mv .opencode/agents guide/agents
git mv .opencode/commands guide/commands
git mv .opencode/skills guide/skills
git mv .opencode/opencode.example.json guide/opencode.example.json
git rm --cached -r topics .opencode
test -f .opencode/opencode.json && test -f topics/<topic>/docs/intro.md
git ls-files topics .opencode   # должно быть пусто
```

Ожидание: `git ls-files topics .opencode` пуст; локальные `.opencode/opencode.json`, `.opencode/opencode.go.json`, `topics/` остались на диске.

- [ ] **Step 2: Обновить тесты под `guide/` и новые контракты (сначала падающие)**

В `guide/skills/slides/scripts/cli.test.cjs`:
- заменить в чтении исходников `.opencode/` → `guide/` (строки путей `skillPath`, `guidePath`, `relPath`, `agents`, `commands`, `example` и т.д.);
- ожидания `.gitignore`: `gitCheckIgnoreStatus('.opencode/skills/slides/SKILL.md') === 0` и `gitCheckIgnoreStatus('guide/skills/slides/SKILL.md') === 1`; удалить утверждение про обязательное наличие строки `.opencode/opencode.json` в `.gitignore`;
- в контракте команды `guide-models` заменить ожидаемые токены `.opencode/opencode.json` и `.opencode/opencode.example.json` на `{{OPENCODE_DIR}}/opencode.json` и `{{OPENCODE_DIR}}/opencode.example.json`;
- ссылки из `manual_docs` на скилл заменить на `../../guide/skills/slides/SKILL.md` (и `fs.existsSync` от `docDir` соответственно);
- добавить тест:

```js
test('static: guide sources use OPENCODE_DIR token and no literal .opencode paths', () => {
  const files = [
    'guide/agents/guide.md',
    'guide/agents/slide-designer.md',
    'guide/agents/slide-charts.md',
    'guide/agents/slide-images.md',
    'guide/commands/guide-models.md',
    'guide/commands/guide-test-agents.md',
    'guide/skills/slides/SKILL.md',
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(text.includes('{{OPENCODE_DIR}}'), `${rel} should include {{OPENCODE_DIR}}`);
    assert.equal(text.includes('.opencode/'), false, `${rel} must not contain literal .opencode/`);
  }
});
```

В `guide/skills/slides/scripts/guide-models.test.cjs`:
- путь к примеру: `path.join(REPO_ROOT, 'guide', 'opencode.example.json')`;
- `REPO_ROOT = path.resolve(__dirname, '../../../..')` остаётся (глубина та же), `REAL_CONFIG`/`REAL_CONFIG_FREE`/`REAL_SLIDES_DIR` остаются `.opencode/...` (локальные файлы на диске);
- добавить тест на `DEFAULT_CONFIG` от каталога установки:

```js
test('default config resolves relative to install dir, source tree gives CONFIG_NOT_FOUND', () => {
  const dir = makeTmp();
  const install = path.join(dir, 'install');
  const scripts = path.join(install, 'skills', 'slides', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(scripts, 'guide-models.cjs'));
  const cfg = writeConfig(install, { agents: { 'slide-designer': { model: 'p/m' } } });
  const fake = makeFakeOpencode(dir, "printf '%s\\n' 'p/m'");
  const env = { ...process.env, GUIDE_OPENCODE_BIN: fake };
  delete env.GUIDE_MODELS_CONFIG;
  const ok = spawnSync(process.execPath, [path.join(scripts, 'guide-models.cjs'), 'current'], {
    encoding: 'utf8',
    cwd: dir,
    env,
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), {
    config: path.resolve(cfg),
    agents: { 'slide-designer': 'p/m', 'slide-charts': null, 'slide-images': null },
  });
  const src = spawnSync(process.execPath, [SCRIPT, 'current'], { encoding: 'utf8', env });
  expectError(src, 'CONFIG_NOT_FOUND');
});
```

В `guide/skills/slides/scripts/guide-test-agents.test.cjs`:
- в `run(args, opts = {})` передавать `cwd: opts.cwd` в `spawnSync`;
- добавить тест: `prep` в временном `cwd` (`opts.cwd = dir`, `GUIDE_TEST_AGENTS_DIR: ''`, без `--dir`) печатает JSON, где пути `deck`, `charts`, `images` начинаются с `path.join(dir, '.slides', '.server', 'guide-test-agents')`; затем `cleanup` в том же `cwd` удаляет каталог.

В `manual_docs/how-to/guide-subagents.md`, `navigate-slides.md`, `use-slides-qa.md`, `projects-and-sessions.md`:
- ссылки на исходник скилла: `../../.opencode/skills/slides/SKILL.md` → `../../guide/skills/slides/SKILL.md`; рантайм-команды (`bash .opencode/...`, `node .opencode/...`, `.opencode/opencode.json`) НЕ менять — они про локальную установку.

- [ ] **Step 3: Запустить тесты и убедиться, что новые контракты падают**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs scripts/guide-models.test.cjs scripts/guide-test-agents.test.cjs`
Expected: FAIL — исходники ещё содержат литеральное `.opencode/` и не содержат `{{OPENCODE_DIR}}`; `guide-models.cjs`/`guide-test-agents.cjs` ещё используют старые `__dirname`-пути.

- [ ] **Step 4: Токенизировать рантайм-пути в `guide/*.md`**

Заменить `.opencode/` на `{{OPENCODE_DIR}}/` во всех рантайм-инструкциях (и заключить путь в двойные кавычки в командах, например ``bash "{{OPENCODE_DIR}}/skills/slides/scripts/start.sh"``, ``node "{{OPENCODE_DIR}}/skills/slides/scripts/validate-deck.cjs" .slides/<session_id>.html``, ``node "{{OPENCODE_DIR}}/skills/slides/scripts/guide-models.cjs" current``) в файлах:
`guide/agents/guide.md`, `slide-designer.md`, `slide-charts.md`, `slide-images.md`, `guide/commands/guide-models.md`, `guide/commands/guide-test-agents.md`, `guide/skills/slides/SKILL.md`.
Проверка: `grep -rn '\.opencode/' guide/agents guide/commands guide/skills/slides/SKILL.md` — пусто.

- [ ] **Step 5: Обновить `guide-models.cjs` и `guide-test-agents.cjs`**

- `guide-models.cjs`: `const DEFAULT_CONFIG = path.resolve(__dirname, '../../..', 'opencode.json');`
- `guide-test-agents.cjs`: `const DEFAULT_DIR = path.resolve(process.cwd(), '.slides/.server/guide-test-agents');`

- [ ] **Step 6: Прогнать полный набор тестов**

Run: `cd guide/skills/slides && node --test`
Expected: все тесты PASS (включая новые); exit 0.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "refactor: move Guide sources to guide/ with OPENCODE_DIR token"
```

---

### Task 2: `guide-install.sh` и `install.test.cjs`

**Files:**
- Create: `guide-install.sh` (корень, исполняемый)
- Create: `guide/skills/slides/scripts/install.test.cjs`

**Interfaces:**
- Consumes: `guide/agents/*.md`, `guide/commands/*.md`, `guide/skills/slides/**`, `guide/opencode.example.json`, токен `{{OPENCODE_DIR}}` (Task 1).
- Produces: `guide-install.sh [--global] [--help]`; копирует в `<target>`: `agents/*.md`, `commands/*.md`, `skills/slides/**` (без `*.test.cjs`), `opencode.example.json`; подставляет `{{OPENCODE_DIR}}` → `.opencode` (локально) или абсолютный `<target>` (`--global`); `chmod +x` на `<target>/skills/slides/scripts/start.sh` и `stop.sh`; никогда не трогает `<target>/opencode.json`; печатает абсолютный target и число установленных файлов; exit 0 при успехе, ненулевой при ошибке.

- [ ] **Step 1: Написать падающий `install.test.cjs`**

В `guide/skills/slides/scripts/install.test.cjs` (`node:test`):
- `ROOT = path.resolve(__dirname, '../../../..')`, `INSTALL = path.join(ROOT, 'guide-install.sh')`.
- Хелпер `makeTmp()`, `runInstall(args, {cwd, env})` → `spawnSync('bash', [INSTALL, ...args], {encoding:'utf8', cwd, env})`; в окружении подменяются `HOME` и `XDG_CONFIG_HOME` на временные каталоги.
- Тесты:
  1. `local install copies agents, commands, skill, example; excludes test files` — cwd=tmp; после установки существуют `tmp/.opencode/agents/guide.md`, `slide-designer.md`, `slide-charts.md`, `slide-images.md`, `commands/guide-models.md`, `commands/guide-test-agents.md`, `skills/slides/SKILL.md`, `skills/slides/scripts/server.cjs`, `guide-models.cjs`, `start.sh`, `stop.sh`, `template.html`, `opencode.example.json`; `fs.readdirSync(..., {recursive:true})` (или обход) не содержит `*.test.cjs`; `.opencode/opencode.json` не создан.
  2. `local install renders token to .opencode and quotes commands` — установленный `.opencode/agents/guide.md` содержит `".opencode/skills/slides/scripts/start.sh"` и не содержит `{{OPENCODE_DIR}}`.
  3. `global install respects absolute XDG_CONFIG_HOME incl. space` — env `XDG_CONFIG_HOME = path.join(tmp, 'Library', 'Application Support')`, `HOME` = tmp/home; target = `<XDG>/opencode`; файлы на месте; `.md` содержит `"${target}/skills/slides/scripts/start.sh"` в кавычках и не содержит `{{OPENCODE_DIR}}`; в исходнике `guide/agents/guide.md` токен остался.
  4. `global install falls back to HOME/.config/opencode` — `XDG_CONFIG_HOME` удалён из env, `HOME=tmp/home`; target = `tmp/home/.config/opencode`, установка успешна.
  5. `global install validates env` — env без `HOME` и `XDG_CONFIG_HOME` → status ≠ 0, stderr содержит понятный текст и не содержит `unbound variable`; env с `XDG_CONFIG_HOME='relative/config'` → status ≠ 0, target не создан.
  6. `existing opencode.json and foreign files are never overwritten/deleted` — до запуска записать `tmp/.opencode/opencode.json` с `{"sentinel":true}` и `tmp/.opencode/agents/custom.md` с `sentinel`; после install оба файла на месте и содержимое идентично; при `--global` с существующим `<target>/opencode.json` — тоже идентично.
  7. `scripts are executable; reinstall is idempotent` — `fs.statSync(start.sh).mode & 0o111 !== 0` (и `stop.sh`); два запуска подряд дают одинаковый отсортированный список файлов + sha256 содержимого.
  8. `--help exits 0; unknown flag fails` — `--help` status 0, stdout содержит `--global`; `--bogus` status ≠ 0, target не создан.
  9. `install script is bash 3.2 compatible` — прочитать `guide-install.sh`: shebang `#!/usr/bin/env bash\n`, строка `set -u`, и отсутствие `bash4Patterns` (тот же список, что в `cli.test.cjs`: associative/nameref declare, `,,`/`^^`, `@Q`, mapfile/readarray, `local -n`, `wait -n`, `&>`, `|&`).

- [ ] **Step 2: Запустить и убедиться, что тесты падают**

Run: `cd guide/skills/slides && node --test scripts/install.test.cjs`
Expected: FAIL — `guide-install.sh` не существует.

- [ ] **Step 3: Реализовать `guide-install.sh`**

Bash 3.2, `set -u`:
```bash
#!/usr/bin/env bash
set -u
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SOURCE_DIR="$SCRIPT_DIR/guide"
usage() { ... }
```
- Разбор: `--global`, `--help`/`-h` (usage, exit 0), `--*` или иной аргумент → usage в stderr, exit 2.
- Локальный target: `target="$PWD/.opencode"`, `token_value=".opencode"`.
- Глобальный: если `XDG_CONFIG_HOME` задан (не пуст): начинается с `/` → `target="$XDG_CONFIG_HOME/opencode"`, иначе ошибка `XDG_CONFIG_HOME must be an absolute path` exit 1; иначе если `HOME` задан (не пуст) → `target="$HOME/.config/opencode"`, иначе ошибка `HOME is not set` exit 1. `token_value="$target"`.
- Проверка `[ -d "$SOURCE_DIR" ]` → иначе ошибка `guide/ directory not found next to guide-install.sh` exit 1.
- Копирование `.md` с подстановкой токена через Node (без shell-интерполяции содержимого):
  `node -e 'const fs=require("fs");const [src,dst,val]=process.argv.slice(1);const t=fs.readFileSync(src,"utf8");fs.writeFileSync(dst,t.split("{{OPENCODE_DIR}}").join(val),"utf8");' "$src" "$dst" "$token_value"`.
  Хелпер `render_md src dst` + `mkdir -p "$(dirname "$dst")"`.
- `agents/*.md`, `commands/*.md` — рендер всех в `$target/agents/`, `$target/commands/`.
- `skills/slides`: обход `find "$SOURCE_DIR/skills/slides" -type f ! -name '*.test.cjs'` в цикле `while IFS= read -r src; do ... done`; относительный путь `${src#"$SOURCE_DIR"/}`; `.md` → `render_md`, иначе `mkdir -p` + `cp -p`; считать `count`.
- `opencode.example.json` → `cp -p` в `$target/opencode.example.json`; считать `count`.
- `chmod +x "$target/skills/slides/scripts/start.sh" "$target/skills/slides/scripts/stop.sh"`.
- `$target/opencode.json` не создавать и не трогать.
- Печать: `Installed $count file(s) into $target` и подсказка `Run 'opencode reload' or restart OpenCode.`
- Любая ошибка `mkdir`/`cp`/`node` → exit 1 (проверять коды в `if ! ...; then echo ... >&2; exit 1; fi`).

- [ ] **Step 4: Запустить тесты установщика**

Run: `cd guide/skills/slides && node --test scripts/install.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
chmod +x guide-install.sh
git add guide-install.sh guide/skills/slides/scripts/install.test.cjs
git commit -m "feat: add guide-install.sh with local/global install and token rendering"
```

---

### Task 3: `guide-update.sh`, тесты обновления и расширение Bash 3.2-контракта

**Files:**
- Create: `guide-update.sh` (корень, исполняемый)
- Modify: `guide/skills/slides/scripts/install.test.cjs`
- Modify: `guide/skills/slides/scripts/cli.test.cjs` (расширить список `scripts` для Bash 3.2)

**Interfaces:**
- Consumes: `guide-install.sh [--global]` (Task 2).
- Produces: `guide-update.sh [--global] [--no-pull] [--help]`; при отсутствии `--no-pull` и наличии `.git` в каталоге скрипта: грязное дерево → ошибка exit 1 без установки; `git pull --ff-only` в каталоге скрипта; ошибка pull → exit 1 без установки; затем вызов `guide-install.sh` из каталога скрипта с `--global`, если нужно, и проброс кода возврата. Локальный target = `$PWD/.opencode` вызывающего cwd.

- [ ] **Step 1: Добавить падающие тесты обновления в `install.test.cjs`**

- Хелпер `makeGitFixture()`: временный репозиторий с копиями `guide/`, `guide-install.sh`, `guide-update.sh`; `git init -q`, `git config user.email test@example.com`, `git config user.name Test`, `git add -A && git commit -qm init`; bare-remote во временном каталоге (`git init -q --bare`), `git remote add origin`, `git push -q -u origin HEAD:main` (или `master` — взять текущую ветку); клонировать в отдельный tmp-каталог `clone`; в исходном репозитории изменить `guide/agents/guide.md` (добавить маркер), закоммитить и запушить в bare.
- Тесты:
  1. `update pulls and reinstalls` — запустить `bash <clone>/guide-update.sh` с `cwd=<clone>` и env `HOME`/`XDG_CONFIG_HOME` во временном каталоге; status 0; в `<clone>` HEAD продвинулся (маркер в `guide/agents/guide.md`); установленный `<clone>/.opencode/agents/guide.md` содержит маркер.
  2. `update local target is caller cwd, pull happens in repo dir` — запустить `<clone>/guide-update.sh` с `cwd=<otherTmp>`; status 0; установлено в `<otherTmp>/.opencode`, не в `<clone>/.opencode`.
  3. `update refuses dirty worktree and leaves install unchanged` — в `<clone>` изменить `guide/agents/guide.md` (не коммитя); запустить; status ≠ 0; stderr содержит `dirty`/`uncommitted`; `<cwd>/.opencode` не создан/не изменён.
  4. `update --no-pull skips git pull` — закоммитить/запушить новый маркер, но НЕ делать pull; запустить с `--no-pull`; status 0; HEAD в `<clone>` не изменился (pull не выполнялся), файлы переустановлены из текущей копии.
  5. `update --global installs to global target` — запустить `<clone>/guide-update.sh --global` с `XDG_CONFIG_HOME=<tmp>/config`; файлы в `<tmp>/config/opencode`.
  6. `update --help exits 0; unknown flag fails`.
  7. `update script is bash 3.2 compatible` — те же проверки shebang/`set -u`/`bash4Patterns`, что для install.
- В `cli.test.cjs` в тесте `static: start/stop scripts and Bash 3.2 compatibility` заменить `const scripts = [START_SH, STOP_SH];` на:
```js
const scripts = [START_SH, STOP_SH, path.join(ROOT, 'guide-install.sh'), path.join(ROOT, 'guide-update.sh')];
```

- [ ] **Step 2: Запустить и убедиться, что тесты падают**

Run: `cd guide/skills/slides && node --test scripts/install.test.cjs scripts/cli.test.cjs`
Expected: FAIL — `guide-update.sh` отсутствует; `guide-install.sh` в списке Bash 3.2 уже есть.

- [ ] **Step 3: Реализовать `guide-update.sh`**

Bash 3.2, `set -u`:
```bash
#!/usr/bin/env bash
set -u
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
```
- Разбор `--global`, `--no-pull`, `--help`/`-h` (exit 0); неизвестный флаг → usage в stderr, exit 2.
- Если `no_pull=0` и `[ -d "$REPO_DIR/.git" ]`: `status="$(git -C "$REPO_DIR" status --porcelain)"`; непустой → сообщение `Working tree in $REPO_DIR is dirty; commit or stash changes before updating.` в stderr, exit 1; затем `git -C "$REPO_DIR" pull --ff-only` → при ошибке сообщение `git pull --ff-only failed in $REPO_DIR` в stderr, exit 1.
- Запуск установщика из каталога скрипта, сохраняя cwd вызывающего: если `global=1` → `exec "$REPO_DIR/guide-install.sh" --global`, иначе `exec "$REPO_DIR/guide-install.sh"`. (`exec` пробрасывает код возврата; cwd не меняется, поэтому локальный target = `$PWD/.opencode`.)

- [ ] **Step 4: Запустить тесты**

Run: `cd guide/skills/slides && node --test scripts/install.test.cjs scripts/cli.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
chmod +x guide-update.sh
git add guide-update.sh guide/skills/slides/scripts/install.test.cjs guide/skills/slides/scripts/cli.test.cjs
git commit -m "feat: add guide-update.sh and Bash 3.2 contract for root scripts"
```

---

### Task 4: README/README.ru/LICENSE, `.gitignore`, документация и очистка упоминаний темы

**Files:**
- Create: `README.md`, `README.ru.md`, `LICENSE`
- Modify: `.gitignore`, `docs/project-context.md`, `manual_docs/index.md`
- Modify: `regression/entries/*.md` (пути/команды тестов)
- Modify (scrub): `docs/superpowers/plans/2026-12-20-guide-topics-isolation-plan.md`, `docs/superpowers/specs/2026-12-20-guide-topics-isolation-design.md`, `docs/superpowers/specs/2026-12-22-session-slides-design.md`, `manual_docs/how-to/projects-and-sessions.md`
- Modify: `guide/skills/slides/scripts/cli.test.cjs` (статические контракты публикации)

**Interfaces:**
- Consumes: `guide/`, `guide-install.sh`, `guide-update.sh` (Tasks 1–3).
- Produces: публикационная документация; `.gitignore` без дубля `/.opencode/opencode.json`; обновлённые пути в доках/регрессиях; отсутствие упоминаний конфиденциальной темы.

- [ ] **Step 1: Добавить падающие статические контракты в `cli.test.cjs`**

Константу `CONFIDENTIAL_TOPIC_PATTERN` определить в `cli.test.cjs`: весь slug и оба русских названия кодировать через `String.fromCharCode(...)`, без plaintext-литералов в опубликованном исходнике. Публичные файлы включают также `guide/**/*.md`, `docs/project-context.md` и `LICENSE`.

```js
test('static: publication docs, license, gitignore and privacy contract', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const readmeRu = fs.readFileSync(path.join(ROOT, 'README.ru.md'), 'utf8');
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  for (const [name, text] of [['README.md', readme], ['README.ru.md', readmeRu]]) {
    for (const token of ['guide-install.sh', 'guide-update.sh', '--global', '--no-pull', 'opencode reload', 'manual_docs/index.md']) {
      assert.ok(text.includes(token), `${name} should include ${token}`);
    }
  }
  assert.ok(readme.includes('README.ru.md'), 'README.md links README.ru.md');
  assert.ok(readmeRu.includes('README.md'), 'README.ru.md links README.md');
  assert.match(license, /MIT License/);
  assert.match(license, /2026/);
  assert.match(license, /Oleg Demidov/);
  const ignoreLines = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.equal(ignoreLines.includes('/.opencode/opencode.json'), false, 'duplicate opencode.json ignore removed');
  for (const requiredIgnore of ['/.maestro/', '/.slides/', '/.opencode/', '/topics/', '/TODO.md']) {
    assert.ok(ignoreLines.includes(requiredIgnore), `.gitignore should keep ${requiredIgnore}`);
  }
  const publicFiles = [];
  for (const dir of ['docs/superpowers', 'manual_docs', 'regression', 'guide']) {
    const walk = (d) => {
      for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
        const rel = path.join(d, e.name);
        if (e.isDirectory()) walk(rel);
        else if (e.name.endsWith('.md')) publicFiles.push(rel);
      }
    };
    walk(dir);
  }
  publicFiles.push('README.md', 'README.ru.md', 'docs/project-context.md', 'LICENSE');
  for (const rel of publicFiles) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // CONFIDENTIAL_TOPIC_PATTERN определён выше из char-кодов (без plaintext)
    assert.equal(CONFIDENTIAL_TOPIC_PATTERN.test(text), false, `${rel} mentions confidential topic`);
  }
});
```

- [ ] **Step 2: Запустить и убедиться, что контракт падает**

Run: `cd guide/skills/slides && node --test scripts/cli.test.cjs`
Expected: FAIL — README/README.ru/LICENSE отсутствуют, в публичных доках есть упоминания темы.

- [ ] **Step 3: Создать `README.md`, `README.ru.md`, `LICENSE`**

- `LICENSE`: стандартный текст MIT, `Copyright (c) 2026 Oleg Demidov`.
- `README.md` (English) и `README.ru.md` (Russian), взаимные ссылки вверху. Обязательные разделы/факты:
  - What is Guide / Что такое Guide: слайды и обсуждения в OpenCode (агент `guide`, скилл `slides`, субагенты `slide-designer`/`slide-charts`/`slide-images`, панель «Чат»).
  - Requirements: Node.js ≥ 18, Bash 3.2+, OpenCode CLI.
  - Quick start: `git clone <repo>` → `./guide-install.sh --global` (или `./guide-install.sh` в корне проекта — установка в `$PWD/.opencode`) → `opencode reload` / перезапуск OpenCode → запуск сервера слайдов: локально `bash .opencode/skills/slides/scripts/start.sh`, глобально `bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"`; где лежат агент (`<opencode-dir>/agents/guide.md`) и скилл (`<opencode-dir>/skills/slides/SKILL.md`).
  - Commands: `/guide-models`, `/guide-test-agents`; ссылка на `manual_docs/index.md`.
  - Update: `./guide-update.sh --global` или локально (pull выполняется в каталоге репозитория, установка — в `$PWD/.opencode`), `--no-pull`; примечание: устаревшие файлы в target не удаляются автоматически; `/guide-models` из не установленного дерева исходников `guide/` возвращает `CONFIG_NOT_FOUND`.
  - Repository layout: `guide/` (публичный источник Guide), `manual_docs/`, `docs/superpowers/`, `regression/`, `guide-install.sh`, `guide-update.sh`, `LICENSE`.
  - Privacy: локальные `.opencode/opencode.json`, `.opencode/opencode.go.json`, `topics/`, `.slides/`, `.maestro/`, `TODO.md` не входят в репозиторий; секреты/модели хранятся только в локальном конфиге.
  - License: MIT.
- **Важно про HOME/XDG и пробелы:** команды запуска в README глобального режима — в кавычках (`bash "..."`).

- [ ] **Step 4: Обновить `.gitignore`, `docs/project-context.md`, `manual_docs/`, `regression/entries/*.md`**

- `.gitignore`: удалить дублирующую строку `/.opencode/opencode.json`; остальные строки сохранить (`/.maestro/`, `/.slides/`, `/.opencode/`, `/topics/`, `/TODO.md`).
- `docs/project-context.md`:
  - §1 и §5: пути исходников Guide → `guide/agents/...`, `guide/commands/...`, `guide/skills/slides/...`, `guide/opencode.example.json`; отметить, что `.opencode/` — локальная установка/конфиги, публичный источник — `guide/`;
  - §10/§14: `TEST_COMMAND: "cd guide/skills/slides && node --test"`; `LINT_COMMAND: "for f in guide/skills/slides/scripts/*.cjs; do node --check \"$f\" || exit 1; done; bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh"`;
  - §11: локальный запуск оставить `.opencode/skills/slides/scripts/start.sh` с пометкой «после `./guide-install.sh`»;
  - §12: `.opencode/opencode.json` остаётся локальным; установка — `guide-install.sh`/`guide-update.sh`.
- `manual_docs/docs`: проверить все вхождения `.opencode/skills/slides/`: ссылки на исходник → `guide/skills/slides/...`, рантайм-команды локальной установки оставить `.opencode/...`. В `manual_docs/index.md` добавить короткий раздел про установку (локально/`--global`) и ссылки на `../README.ru.md` / `../README.md`.
- `regression/entries/*.md`: заменить `cd .opencode/skills/slides` → `cd guide/skills/slides`, пути `.opencode/skills/slides/scripts/` → `guide/skills/slides/scripts/`; сохранить смысл записей.

- [ ] **Step 5: Вычистить упоминания конфиденциальной темы**

В файлах `docs/superpowers/plans/2026-12-20-guide-topics-isolation-plan.md`, `docs/superpowers/specs/2026-12-20-guide-topics-isolation-design.md`, `docs/superpowers/specs/2026-12-22-session-slides-design.md`, `manual_docs/how-to/projects-and-sessions.md`:
- slug и русские названия конфиденциальной темы → нейтральный пример «Запуск книжного клуба» → `zapusk-knizhnogo-kluba` (по смыслу фразы, например «Продолжить обсуждение запуска книжного клуба»);
- «материалы конфиденциальной темы» → «материалы темы»; прочие упоминания → нейтральные «книжный клуб/тема».
Проверка: `grep -rniE '<regex из static-контракта cli.test.cjs>' docs manual_docs regression README.md README.ru.md` — пусто.

- [ ] **Step 6: Прогнать полный набор тестов и линт**

Run:
```bash
cd guide/skills/slides && node --test
cd /Users/odemidov/dev/startup && for f in guide/skills/slides/scripts/*.cjs; do node --check "$f" || exit 1; done && bash -n guide/skills/slides/scripts/start.sh guide/skills/slides/scripts/stop.sh guide-install.sh guide-update.sh
```
Expected: все тесты PASS; линт exit 0.

- [ ] **Step 7: Commit**

```bash
git add README.md README.ru.md LICENSE .gitignore docs manual_docs regression guide/skills/slides/scripts/cli.test.cjs
git commit -m "docs: add README, MIT license, update paths and scrub confidential topic"
```

---

### Task 5: Переписывание истории git (ВЫПОЛНЯТЬ ТОЛЬКО ПОСЛЕ MERGE В `main`, шаг 18)

**Files:**
- Modify (history): refs/reflog/objects `.git` (пути `topics/`, `.opencode/` и исторические пути конфиденциальной темы удаляются из всех коммитов; содержимое файлов и сообщения коммитов вычищаются от идентификаторов темы)
- No source files changed; working-tree copies `topics/`, `.opencode/` preserved.

**Interfaces:**
- Consumes: merged `main` (Tasks 1–4).
- Produces: чистая история без `topics/`, `.opencode/` и исторических путей/идентификаторов конфиденциальной темы (в файлах всех ревизий и сообщениях коммитов); локальные конфиденциальные файлы на диске сохранены.

- [ ] **Step 1: Pre-flight перед rewrite**

```bash
git checkout main
git status --porcelain            # пусто
git ls-files topics .opencode     # пусто
git rev-list --count --all        # > 0
mkdir -p "$(dirname "$PWD")/guide-git-backups"
cp -a .git "$(dirname "$PWD")/guide-git-backups/git-backup-2026-12-26"
SCRUB_DIR="$(dirname "$PWD")/guide-git-backups/scrub-2026-12-26"
mkdir -p "$SCRUB_DIR"
cat > "$SCRUB_DIR/scrub.cjs" <<'NODE'
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const patternFile = path.join(__dirname, 'pattern.json');
const mode = process.argv[2];

function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}

function extract(cliTestPath) {
  const text = fs.readFileSync(cliTestPath, 'utf8');
  const start = text.indexOf('const CONFIDENTIAL_TOPIC_PATTERN');
  if (start < 0) fail('CONFIDENTIAL_TOPIC_PATTERN not found');
  const end = text.indexOf(');', start);
  if (end < 0) fail('CONFIDENTIAL_TOPIC_PATTERN end not found');
  const block = text.slice(start, end);
  const re = /String\.fromCharCode\(([^)]*)\)/g;
  const sources = [];
  let match;
  while ((match = re.exec(block)) !== null) {
    const codes = match[1].split(',').map((token) => token.trim()).filter(Boolean).map((token) => {
      if (!/^0x[0-9a-f]+$/i.test(token)) fail('unexpected char-code token: ' + token);
      return parseInt(token, 16);
    });
    if (codes.length === 0) fail('empty char-code array');
    sources.push(String.fromCharCode.apply(null, codes));
  }
  if (sources.length !== 3) fail('expected 3 encoded identifiers, got ' + sources.length);
  const replacements = ['zapusk-knizhnogo-kluba', 'книжный клуб', 'книжный клуб'];
  fs.writeFileSync(patternFile, JSON.stringify({ sources, replacements }), 'utf8');
  process.stdout.write('extracted ' + sources.length + ' identifiers\n');
}

function load() {
  if (!fs.existsSync(patternFile)) fail('pattern.json not found; run extract first');
  const data = JSON.parse(fs.readFileSync(patternFile, 'utf8'));
  if (!Array.isArray(data.sources) || data.sources.length !== 3) fail('invalid pattern.json');
  return data;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scrubText(text, data) {
  let out = text;
  for (let i = 0; i < data.sources.length; i++) {
    out = out.replace(new RegExp(escapeRegExp(data.sources[i]), 'gi'), data.replacements[i]);
  }
  return out;
}

function scrubTree(dir, data) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scrubTree(full, data);
    } else if (entry.isFile()) {
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      const next = scrubText(text, data);
      if (next !== text) fs.writeFileSync(full, next, 'utf8');
    }
  }
}

function scrubMessage() {
  const data = load();
  let text = fs.readFileSync(0, 'utf8');
  text = scrubText(text, data);
  text = text.replace(
    /^docs\(topics\): move .+ materials into topic workspace$/gm,
    'docs(topics): move topic materials into topic workspace'
  );
  process.stdout.write(text);
}

function scan() {
  const data = load();
  const needles = data.sources.map((source) => source.toLowerCase());
  const check = (label, value) => {
    const haystack = (Buffer.isBuffer(value) ? value.toString('utf8') : String(value)).toLowerCase();
    for (const needle of needles) {
      if (haystack.indexOf(needle) !== -1) fail('FOUND confidential identifier in ' + label);
    }
  };
  const logOut = execFileSync('git', ['log', '--all', '-p', '--pretty=fuller'], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 512,
  });
  check('git log --all -p', logOut);
  const objects = execFileSync('git', ['rev-list', '--all', '--objects'], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 64,
  }).split('\n').map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
  const seen = new Set();
  for (const sha of objects) {
    if (seen.has(sha)) continue;
    seen.add(sha);
    const type = execFileSync('git', ['cat-file', '-t', sha], { encoding: 'utf8' }).trim();
    if (type !== 'blob' && type !== 'commit' && type !== 'tag') continue;
    const content = execFileSync('git', ['cat-file', type, sha], { maxBuffer: 1024 * 1024 * 64 });
    check('object ' + sha, content);
  }
  process.stdout.write('SCAN_OK ' + seen.size + ' objects\n');
}

if (mode === 'extract') {
  if (!process.argv[3]) fail('usage: scrub.cjs extract <cli.test.cjs>');
  extract(process.argv[3]);
} else if (mode === 'tree') {
  scrubTree(process.cwd(), load());
} else if (mode === 'msg') {
  scrubMessage();
} else if (mode === 'scan') {
  scan();
} else {
  fail('usage: scrub.cjs extract|tree|msg|scan');
}
NODE
node "$SCRUB_DIR/scrub.cjs" extract "$PWD/guide/skills/slides/scripts/cli.test.cjs"
export SCRUB_HELPER="$SCRUB_DIR/scrub.cjs"
```
Ожидание: рабочее дерево чистое, `git ls-files topics .opencode` пуст, бэкап `.git` и helper с `pattern.json` лежат вне репозитория; helper извлёк ровно 3 закодированных идентификатора из `CONFIDENTIAL_TOPIC_PATTERN` (plaintext-литералов в helper нет).

- [ ] **Step 2: Переписать историю**

```bash
SCRUB_DIR="$(dirname "$PWD")/guide-git-backups/scrub-2026-12-26"
export SCRUB_HELPER="$SCRUB_DIR/scrub.cjs"
FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f \
  --tree-filter 'rm -rf topics .opencode docs/concept.md docs/data-sources.md docs/decision-log.md docs/opus-analysis.md docs/roadmap.md docs/segment-comparison.md docs/status.md intro.md manual_docs/how-to/start-new-topic.md manual_docs/how-to/topic-workspace.md; node "$SCRUB_HELPER" tree' \
  --msg-filter 'node "$SCRUB_HELPER" msg' \
  --prune-empty -- --all
```
`--tree-filter` удаляет из каждого коммита `topics/`, `.opencode/` и исторические пути конфиденциальной темы (`docs/concept.md`, `docs/data-sources.md`, `docs/decision-log.md`, `docs/opus-analysis.md`, `docs/roadmap.md`, `docs/segment-comparison.md`, `docs/status.md`, `intro.md`, `manual_docs/how-to/start-new-topic.md`, `manual_docs/how-to/topic-workspace.md`) и прогоняет helper по файлам дерева (замена трёх идентификаторов темы на `zapusk-knizhnogo-kluba` / «книжный клуб», в том числе в старых ревизиях `cli.test.cjs`); `--msg-filter` чистит сообщения и нейтрализует англоязычное упоминание старой темы в субъекте `b378573` (`docs(topics): move .* materials into topic workspace` → `docs(topics): move topic materials into topic workspace`). `--prune-empty` удаляет опустевшие после чистки коммиты (сам `b378573` только переносил конфиденциальные файлы, поэтому после удаления путей может быть удалён как опустевший — это ожидаемо; старый субъект в любом случае отсутствует). Внешние зависимости (например, `git-filter-repo`) не требуются.

Затем очистка:
```bash
git for-each-ref --format='%(refname)' refs/original | while IFS= read -r ref; do git update-ref -d "$ref"; done
git reflog expire --expire=now --all
git gc --prune=now
```
НИКОГДА не выполнять `git reset --hard`. Если нужно синхронизировать индекс/дерево с новым HEAD (не должно понадобиться, т.к. пути сняты с учёта до rewrite), использовать только `git read-tree --reset HEAD` (index-only) и не трогать игнорируемые файлы; установленную копию Guide при необходимости восстановить `./guide-install.sh`.

- [ ] **Step 3: Проверить результат**

```bash
# path-проверки: topics/.opencode и исторические пути темы отсутствуют везде
git log --all --name-only --pretty=format: | grep -E '^(topics|\.opencode)/|^(docs/(concept|data-sources|decision-log|opus-analysis|roadmap|segment-comparison|status)\.md|intro\.md|manual_docs/how-to/(start-new-topic|topic-workspace)\.md)$' && echo FAIL || echo OK
git rev-list --all --objects | grep -E ' (topics|\.opencode)/| (docs/(concept|data-sources|decision-log|opus-analysis|roadmap|segment-comparison|status)\.md|intro\.md|manual_docs/how-to/(start-new-topic|topic-workspace)\.md)$' && echo FAIL || echo OK
# content-проверки: ни одного идентификатора темы в сообщениях/диффах/объектах
node "$SCRUB_HELPER" scan
# субъект b378573 нейтрализован: либо сохранился нейтральный субъект, либо коммит удалён --prune-empty как опустевший
if git log --all --format=%s | grep -q '^docs(topics): move '; then
  git log --all --format=%s | grep -E '^docs\(topics\): move .* materials into topic workspace$' | grep -Fxv 'docs(topics): move topic materials into topic workspace' && echo FAIL || echo OK
  git log --all --format=%s | grep -Fx 'docs(topics): move topic materials into topic workspace' >/dev/null && echo SUBJECT_OK || echo FAIL
else
  echo 'SUBJECT_PRUNED_EMPTY (b378573 удалён --prune-empty как опустевший)'
fi
git ls-files topics .opencode     # пусто
git status --porcelain            # пусто
test -f .opencode/opencode.json && test -d topics && echo LOCAL_KEPT
git fsck --unreachable
```
Expected: `OK/OK` (path-проверки); `SCAN_OK` от helper без `FOUND`; субъект-проверка даёт `OK` и `SUBJECT_OK` либо `SUBJECT_PRUNED_EMPTY` (если `b378573` удалён `--prune-empty` как опустевший), без `FAIL`; `LOCAL_KEPT`; `git status` чистый; `git fsck` не показывает unreachable-объектов с конфиденциальными путями; тесты зелёные: `cd guide/skills/slides && node --test`.
