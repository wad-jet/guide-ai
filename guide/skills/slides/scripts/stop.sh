#!/usr/bin/env bash
# stop.sh — остановка локального сервера слайдов. bash 3.2 (macOS).
# stdout: {"stopped":true,"port":<port>} | {"stopped":false}; ошибки — JSON в stderr, код 1.
set -u

err() {
  printf '{"error":"%s"}\n' "$1" >&2
  exit 1
}

json_field() {
  node -e '
    const fs = require("node:fs");
    try {
      const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const v = j[process.argv[2]];
      if (v === undefined || v === null) process.exit(1);
      process.stdout.write(String(v));
    } catch {
      process.exit(1);
    }
  ' "$1" "$2" 2>/dev/null
}

# $1 = port, $2 = ожидаемый slides_dir. 0 — health отвечает и slides_dir совпал.
health_matches() {
  local body
  body=$(curl -fsS --max-time 1 "http://127.0.0.1:$1/health" 2>/dev/null) || return 1
  printf '%s' "$body" | node -e '
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(data);
        process.exit(j && j.ok === true && j.slides_dir === process.argv[1] ? 0 : 1);
      } catch {
        process.exit(1);
      }
    });
  ' "$2" 2>/dev/null
}

# $1 = команда процесса. 0 — своя (server.cjs + --dir <SLIDES_DIR>).
is_own_cmdline() {
  case "$1" in
    *server.cjs*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *" --dir $SLIDES_DIR "*|*" --dir $SLIDES_DIR") return 0 ;;
    *) return 1 ;;
  esac
}

# --- разбор аргументов ---
SLIDES_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      [ $# -ge 2 ] || err "--dir requires a value"
      SLIDES_DIR="$2"
      shift 2
      ;;
    *)
      err "unknown argument: $1"
      ;;
  esac
done

if [ -z "$SLIDES_DIR" ]; then
  SLIDES_DIR="$(pwd)/.slides"
fi
case "$SLIDES_DIR" in
  /*) ;;
  *) SLIDES_DIR="$(pwd)/$SLIDES_DIR" ;;
esac
if [ -d "$SLIDES_DIR" ]; then
  SLIDES_DIR="$(cd "$SLIDES_DIR" && pwd)" || true
fi

INFO_FILE="$SLIDES_DIR/.server/info.json"
if [ ! -f "$INFO_FILE" ]; then
  printf '{"stopped":false}\n'
  exit 0
fi

pid="$(json_field "$INFO_FILE" pid)"
port="$(json_field "$INFO_FILE" port)"
case "$pid" in
  ''|*[!0-9]*)
    rm -f "$INFO_FILE"
    printf '{"stopped":false}\n'
    exit 0
    ;;
esac
if ! kill -0 "$pid" 2>/dev/null; then
  rm -f "$INFO_FILE"
  printf '{"stopped":false}\n'
  exit 0
fi

# Свой или чужой?
own=0
case "$port" in
  ''|*[!0-9]*) port=0 ;;
esac
if health_matches "$port" "$SLIDES_DIR"; then
  own=1
else
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if is_own_cmdline "$cmd"; then
    own=1
  fi
fi

if [ "$own" -ne 1 ]; then
  rm -f "$INFO_FILE"
  printf '{"stopped":false}\n'
  exit 0
fi

# Свой сервер: SIGTERM, до 3 с, затем SIGKILL.
kill -TERM "$pid" 2>/dev/null || true
w=0
while [ "$w" -lt 30 ] && kill -0 "$pid" 2>/dev/null; do
  sleep 0.1
  w=$((w + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  kill -KILL "$pid" 2>/dev/null || true
  w=0
  while [ "$w" -lt 30 ] && kill -0 "$pid" 2>/dev/null; do
    sleep 0.1
    w=$((w + 1))
  done
fi

rm -f "$INFO_FILE"
printf '{"stopped":true,"port":%s}\n' "$port"
exit 0
