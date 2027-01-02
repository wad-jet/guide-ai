# Guide — slides and discussions in OpenCode

English | [Русский](README.ru.md)

Guide turns long answers into short browser slides while you discuss options, comparisons, calculations and plans in [OpenCode](https://opencode.ai).

## What is Guide

Guide adds a visual discussion flow on top of OpenCode:

- the primary `guide` agent decides when an answer deserves slides and keeps the terminal reply short with a link to the deck;
- the `slides` skill renders a zero-dependency local deck in the browser, one deck per OpenCode session;
- three subagents help with presentation: `slide-designer` (layout), `slide-charts` (charts and diagrams) and `slide-images` (vector illustrations);
- the **Chat** panel on every deck lets you ask follow-up questions in the same OpenCode session, preview or roll back slide edits, and keep the discussion in one place.

## Requirements

- Node.js ≥ 18 (standard library only, no npm dependencies)
- Bash 3.2+ (works on macOS and Linux)
- OpenCode CLI

## Quick start

1. Clone this repository and enter its directory:

   ```bash
   git clone <repository-url>
   cd <repository-directory>
   ```

2. Install Guide globally or locally.

   From the cloned repository, install globally:

   ```bash
   # Global install into ${XDG_CONFIG_HOME:-$HOME/.config}/opencode
   ./guide-install.sh --global
   ```

   For a local install, the target is always `$PWD/.opencode` of the directory where you run the command. To install into your own project, run the script from your project root using the path to the cloned repository:

   ```bash
   cd /path/to/your/project
   /path/to/guide-repo/guide-install.sh
   ```

   (Running `./guide-install.sh` inside the cloned repository installs into that repository's `.opencode`.)

   The installer renders `{{OPENCODE_DIR}}` in agents, commands and `SKILL.md` to the actual install directory. It never overwrites an existing `opencode.json`.

3. Reload OpenCode:

   ```bash
   opencode reload
   ```

   or restart OpenCode manually if the reload command fails.

4. Start the slides server:

   ```bash
   # Local install (from the project root)
   bash .opencode/skills/slides/scripts/start.sh

   # Global install (quoted for paths with spaces)
   bash "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills/slides/scripts/start.sh"
   ```

   The command prints JSON with the deck server `url`, `slides_dir`, `port` and `pid`. Repeat runs reuse a running server.

### Or install without git using curl

Download the repository archive, unpack it and run the installer from the unpacked `guide-ai-main` directory:

```bash
curl -fsSL https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz | tar -xz
cd guide-ai-main
./guide-install.sh --global
```

For a local install, run `/path/to/guide-ai-main/guide-install.sh` from your project root as described above (it installs into `$PWD/.opencode`).

You can also download the scripts themselves:

```bash
curl -fsSL -O https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-install.sh
curl -fsSL -O https://raw.githubusercontent.com/wad-jet/guide-ai/main/guide-update.sh
chmod +x guide-install.sh guide-update.sh
```

The scripts need the `guide/` directory next to them, so a git-less install uses the archive. `guide-update.sh` runs `git pull --ff-only` when its directory is a git work tree; in a non-git directory it skips the pull with a warning and reinstalls. Updating an existing checkout uses that git clone; installing or updating without git uses a fresh archive with `--no-pull`.

Where the files are installed (`<opencode-dir>` is `.opencode` for a local install or `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` for a global one):

- agent: `<opencode-dir>/agents/guide.md`
- skill: `<opencode-dir>/skills/slides/SKILL.md`
- example configuration: `<opencode-dir>/opencode.example.json`

## Commands

- `/guide-models` — choose models for the `slide-designer`, `slide-charts` and `slide-images` subagents. Models are stored only in the local `<opencode-dir>/opencode.json`.
- `/guide-test-agents` — verify all three subagents with a real dispatch and print a status table.

Documentation: [manual_docs/index.md](manual_docs/index.md) (in Russian).

## Update

Update the checkout and reinstall from it:

```bash
# Global install
./guide-update.sh --global

# Local install: git pull runs in the repository, files install into $PWD/.opencode
./guide-update.sh

# Reinstall without running git pull --ff-only
./guide-update.sh --global --no-pull
```

Update without git using curl (fresh archive and `--no-pull`):

```bash
curl -fsSL https://github.com/wad-jet/guide-ai/archive/refs/heads/main.tar.gz | tar -xz
cd guide-ai-main
./guide-update.sh --global --no-pull
```

For a local install into your project, run the unpacked script from the project root:

```bash
cd /path/to/your/project
/path/to/guide-ai-main/guide-update.sh --no-pull
```

To download only the updated scripts, use the raw URLs from the Quick start section above.

Notes:

- `guide-update.sh` runs `git pull --ff-only` in the repository directory when it is a git work tree (unless `--no-pull` is passed), skips the pull with a warning in a non-git directory, and refuses to update from a dirty working tree.
- Obsolete files from previous versions in the target directory are not removed automatically; delete them manually if you need a clean install.
- `/guide-models` started from the uninstalled `guide/` source tree returns `CONFIG_NOT_FOUND`; run it from an installed copy (or pass an explicit config with the CLI).

### Versioning

The repository tracks its version in `guide/VERSION`. On install, `guide-install.sh` copies it to `<opencode-dir>/guide-version` and prints `Installed Guide <version> (<count> file(s) into <target>)`. Running `guide-update.sh` compares the installed and repository versions and prints one of:

- `Guide: installed version unknown → <repo>` — no installed version found;
- `Guide: <repo> (up to date)` — versions match;
- `Guide: installed <installed> → <repo>` — versions differ.

## Repository layout

- `guide/` — public Guide source: `agents/`, `commands/`, `skills/slides/` (skill, scripts and tests), `opencode.example.json`
- `manual_docs/` — user documentation
- `docs/superpowers/` — design specs and implementation plans
- `regression/` — regression risk registry
- `guide-install.sh` — local/global installer
- `guide-update.sh` — pull and reinstall helper
- `LICENSE` — MIT license

## Privacy

These local files are not part of the repository and are ignored by git:

- `.opencode/opencode.json`, `.opencode/opencode.go.json`
- `topics/`
- `.slides/`
- `.maestro/`
- `TODO.md`

Secrets and model settings live only in your local configuration; the public source is `guide/`.

## License

MIT — see [LICENSE](LICENSE).
