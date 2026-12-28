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

if [ "$GLOBAL" -eq 1 ]; then
  exec "$REPO_DIR/guide-install.sh" --global
fi
exec "$REPO_DIR/guide-install.sh"
