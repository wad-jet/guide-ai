#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SOURCE_DIR="$SCRIPT_DIR/guide"

usage() {
  cat <<'EOF'
Usage: guide-install.sh [--global] [--help]

Install the Guide agents, commands and slides skill from guide/ into OpenCode.

Options:
  --global   Install into the user config directory:
             $XDG_CONFIG_HOME/opencode (if XDG_CONFIG_HOME is set),
             otherwise $HOME/.config/opencode.
             Default: install into ./.opencode (local project).
  --help, -h Show this help and exit.

Existing opencode.json and foreign files are never overwritten or deleted.
EOF
}

GLOBAL=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --global)
      GLOBAL=1
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "guide-install.sh: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$GLOBAL" -eq 1 ]; then
  if [ -n "${XDG_CONFIG_HOME:-}" ]; then
    case "$XDG_CONFIG_HOME" in
      /*)
        target="$XDG_CONFIG_HOME/opencode"
        ;;
      *)
        echo "guide-install.sh: XDG_CONFIG_HOME must be an absolute path (got: $XDG_CONFIG_HOME)" >&2
        exit 1
        ;;
    esac
  elif [ -n "${HOME:-}" ]; then
    target="$HOME/.config/opencode"
  else
    echo "guide-install.sh: HOME is not set and XDG_CONFIG_HOME is not set; cannot resolve global install directory" >&2
    exit 1
  fi
  token_value="$target"
else
  target="$PWD/.opencode"
  token_value=".opencode"
fi

if [ ! -d "$SOURCE_DIR" ]; then
  echo "guide-install.sh: guide/ directory not found next to guide-install.sh" >&2
  exit 1
fi

count=0

render_md() {
  src="$1"
  dst="$2"
  if ! mkdir -p "$(dirname "$dst")"; then
    echo "guide-install.sh: failed to create directory for $dst" >&2
    exit 1
  fi
  if ! node -e 'const fs=require("fs");const [src,dst,val]=process.argv.slice(1);const t=fs.readFileSync(src,"utf8");fs.writeFileSync(dst,t.split("{{OPENCODE_DIR}}").join(val),"utf8");' "$src" "$dst" "$token_value"; then
    echo "guide-install.sh: failed to render $dst" >&2
    exit 1
  fi
  count=$((count + 1))
}

copy_file() {
  src="$1"
  dst="$2"
  if ! mkdir -p "$(dirname "$dst")"; then
    echo "guide-install.sh: failed to create directory for $dst" >&2
    exit 1
  fi
  if ! cp -p "$src" "$dst"; then
    echo "guide-install.sh: failed to copy $src to $dst" >&2
    exit 1
  fi
  count=$((count + 1))
}

for src in "$SOURCE_DIR"/agents/*.md; do
  if [ ! -f "$src" ]; then
    continue
  fi
  render_md "$src" "$target/agents/$(basename "$src")"
done

for src in "$SOURCE_DIR"/commands/*.md; do
  if [ ! -f "$src" ]; then
    continue
  fi
  render_md "$src" "$target/commands/$(basename "$src")"
done

if [ ! -d "$SOURCE_DIR/skills/slides" ]; then
  echo "guide-install.sh: guide/skills/slides directory not found" >&2
  exit 1
fi

while IFS= read -r src; do
  if [ -z "$src" ]; then
    continue
  fi
  rel="${src#"$SOURCE_DIR"/}"
  dst="$target/$rel"
  case "$src" in
    *.md)
      render_md "$src" "$dst"
      ;;
    *)
      copy_file "$src" "$dst"
      ;;
  esac
done < <(find "$SOURCE_DIR/skills/slides" -type f ! -name '*.test.cjs')

copy_file "$SOURCE_DIR/opencode.example.json" "$target/opencode.example.json"

copy_file "$SOURCE_DIR/VERSION" "$target/guide-version"

if ! chmod +x "$target/skills/slides/scripts/start.sh" "$target/skills/slides/scripts/stop.sh"; then
  echo "guide-install.sh: failed to mark start.sh/stop.sh executable" >&2
  exit 1
fi

version="unknown"
if [ -r "$SOURCE_DIR/VERSION" ]; then
  v="$(cat "$SOURCE_DIR/VERSION" 2>/dev/null)" || true
  v="$(printf '%s' "$v" | tr -d '\n')"
  if [ -n "$v" ]; then
    version="$v"
  fi
fi

echo "Installed Guide $version ($count file(s) into $target)"
echo "Run 'opencode reload' or restart OpenCode."
