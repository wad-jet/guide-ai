#!/usr/bin/env bash
set -u

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
Usage: guide-update.sh [--global] [--no-pull] [--help]

Update this Guide repository and reinstall Guide agents, commands and slides
skill into OpenCode.

Options:
  --global   Install into the user config directory instead of ./.opencode.
  --no-pull  Skip 'git pull --ff-only' and reinstall from the current checkout.
  --help, -h Show this help and exit.

The local install target is always ./.opencode in the caller's working
directory. Git commands run in the directory containing this script.
EOF
}

GLOBAL=0
NO_PULL=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --global)
      GLOBAL=1
      ;;
    --no-pull)
      NO_PULL=1
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "guide-update.sh: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$NO_PULL" -eq 0 ]; then
  if ! git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "guide-update.sh: $REPO_DIR is not a git work tree; skipping git pull" >&2
  else
    status="$(git -C "$REPO_DIR" status --porcelain)"
    if [ -n "$status" ]; then
      echo "Working tree in $REPO_DIR is dirty; commit or stash changes before updating." >&2
      exit 1
    fi
    if ! git -C "$REPO_DIR" pull --ff-only; then
      echo "git pull --ff-only failed in $REPO_DIR" >&2
      exit 1
    fi
  fi
fi

repo_version="unknown"
if [ -r "$REPO_DIR/guide/VERSION" ]; then
  rv="$(cat "$REPO_DIR/guide/VERSION" 2>/dev/null)" || true
  rv="$(printf '%s' "$rv" | tr -d '\n')"
  if [ -n "$rv" ]; then
    repo_version="$rv"
  fi
fi

if [ "$GLOBAL" -eq 1 ]; then
  if [ -n "${XDG_CONFIG_HOME:-}" ]; then
    case "$XDG_CONFIG_HOME" in
      /*)
        installed_file="$XDG_CONFIG_HOME/opencode/guide-version"
        ;;
      *)
        echo "guide-update.sh: XDG_CONFIG_HOME must be an absolute path (got: $XDG_CONFIG_HOME)" >&2
        exit 1
        ;;
    esac
  elif [ -n "${HOME:-}" ]; then
    installed_file="$HOME/.config/opencode/guide-version"
  else
    echo "guide-update.sh: HOME is not set and XDG_CONFIG_HOME is not set; cannot resolve global install directory" >&2
    exit 1
  fi
else
  installed_file="$PWD/.opencode/guide-version"
fi

installed_version="unknown"
if [ -r "$installed_file" ]; then
  iv="$(cat "$installed_file" 2>/dev/null)" || true
  iv="$(printf '%s' "$iv" | tr -d '\n')"
  if [ -n "$iv" ]; then
    installed_version="$iv"
  fi
fi

if [ "$installed_version" = "unknown" ]; then
  echo "Guide: installed version unknown → $repo_version"
elif [ "$installed_version" = "$repo_version" ]; then
  echo "Guide: $repo_version (up to date)"
else
  echo "Guide: installed $installed_version → $repo_version"
fi

if [ "$GLOBAL" -eq 1 ]; then
  exec "$REPO_DIR/guide-install.sh" --global
fi
exec "$REPO_DIR/guide-install.sh"
