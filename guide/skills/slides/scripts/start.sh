#!/usr/bin/env bash
# start.sh — запуск/переиспользование локального сервера слайдов.
# bash 3.2 (macOS). stdout: одна строка info JSON; ошибки: JSON в stderr, код 1.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

err() {
  printf '{"error":"%s"}\n' "$1" >&2
  exit 1
}

# Чтение поля из info.json через node (без jq). $1 = файл, $2 = поле.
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

# Печать info.json одной строкой с ровно ключами url, slides_dir, port, pid.
print_info() {
  node -e '
    const fs = require("node:fs");
    try {
      const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const out = {
        url: j.url,
        slides_dir: j.slides_dir,
        port: j.port,
        pid: j.pid,
      };
      if (typeof out.url !== "string" || typeof out.slides_dir !== "string" ||
          typeof out.port !== "number" || typeof out.pid !== "number") {
        process.exit(1);
      }
      process.stdout.write(JSON.stringify(out) + "\n");
    } catch {
      process.exit(1);
    }
  ' "$1" 2>/dev/null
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

port_is_valid() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  local p="$1"
  while [ "${#p}" -gt 1 ] && [ "${p#0}" != "$p" ]; do
    p="${p#0}"
  done
  [ "${#p}" -le 5 ] || return 1
  if [ "${#p}" -eq 5 ]; then
    [ "$p" -le 65535 ] || return 1
  fi
  return 0
}

# --- разбор аргументов ---
SLIDES_DIR=""
OPEN_MODE="" # "" — по умолчанию (новый запуск открывает), "open", "no-open"
PORT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)
      [ $# -ge 2 ] || err "--dir requires a value"
      SLIDES_DIR="$2"
      shift 2
      ;;
    --no-open)
      [ "$OPEN_MODE" != "open" ] || err "--open and --no-open are mutually exclusive"
      OPEN_MODE="no-open"
      shift
      ;;
    --open)
      [ "$OPEN_MODE" != "no-open" ] || err "--open and --no-open are mutually exclusive"
      OPEN_MODE="open"
      shift
      ;;
    --port)
      [ $# -ge 2 ] || err "--port requires a value"
      PORT="$2"
      shift 2
      ;;
    *)
      err "unknown argument: $1"
      ;;
  esac
done

if [ -n "$PORT" ]; then
  port_is_valid "$PORT" || err "--port must be 0..65535"
fi

# --- резолв слайд-каталога в абсолютный ---
if [ -z "$SLIDES_DIR" ]; then
  SLIDES_DIR="$(pwd)/.slides"
fi
case "$SLIDES_DIR" in
  /*) ;;
  *) SLIDES_DIR="$(pwd)/$SLIDES_DIR" ;;
esac
mkdir -p "$SLIDES_DIR/.server" 2>/dev/null || err "server failed to start"
SLIDES_DIR="$(cd "$SLIDES_DIR" && pwd)" || err "server failed to start"

# --- атомарный lock (до 20 с) ---
LOCK_DIR="$SLIDES_DIR/.server/lock"
lock_acquired=0

cleanup() {
  if [ "$lock_acquired" -eq 1 ] && [ -f "$LOCK_DIR/pid" ]; then
    local owner=""
    owner="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [ "$owner" = "$$" ]; then
      rm -f "$LOCK_DIR/pid"
      rmdir "$LOCK_DIR" 2>/dev/null || true
    fi
  fi
}

owner_alive() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  kill -0 "$1" 2>/dev/null
}

read_lock_pid() {
  if [ -f "$LOCK_DIR/pid" ]; then
    cat "$LOCK_DIR/pid" 2>/dev/null || true
  fi
}

lock_attempts=0
while [ "$lock_attempts" -lt 200 ]; do
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    lock_acquired=1
    trap cleanup EXIT
    break
  fi
  owner="$(read_lock_pid)"
  if [ -z "$owner" ]; then
    :
  elif owner_alive "$owner"; then
    :
  else
    # Владелец мёртв (или pid битый): перечитать и убедиться, что он тот же и мёртв.
    owner2="$(read_lock_pid)"
    if [ -n "$owner2" ] && [ "$owner2" = "$owner" ] && ! owner_alive "$owner2"; then
      rm -f "$LOCK_DIR/pid" 2>/dev/null || true
      rmdir "$LOCK_DIR" 2>/dev/null || true
    fi
  fi
  lock_attempts=$((lock_attempts + 1))
  sleep 0.1
done
if [ "$lock_acquired" -ne 1 ]; then
  err "lock busy: $SLIDES_DIR"
fi

# --- существующий сервер ---
INFO_FILE="$SLIDES_DIR/.server/info.json"
SERVER_LOG="$SLIDES_DIR/.server/server.log"

if [ -f "$INFO_FILE" ]; then
  pid="$(json_field "$INFO_FILE" pid)"
  case "$pid" in
    ''|*[!0-9]*) pid="" ;;
  esac
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    port="$(json_field "$INFO_FILE" port)"
    healthy=0
    waited=0
    while [ "$waited" -lt 50 ]; do
      if health_matches "$port" "$SLIDES_DIR"; then
        healthy=1
        break
      fi
      if ! kill -0 "$pid" 2>/dev/null; then
        break
      fi
      sleep 0.1
      waited=$((waited + 1))
    done
    if [ "$healthy" -eq 1 ]; then
      print_info "$INFO_FILE" || err "server failed to start"
      if [ "$OPEN_MODE" = "open" ]; then
        url="$(json_field "$INFO_FILE" url)"
        if [ -n "$url" ]; then
          open "$url" >/dev/null 2>&1 || true
        fi
      fi
      exit 0
    fi
    # Health не ожил за 5 с — cmdline guard.
    cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    if is_own_cmdline "$cmd"; then
      kill -TERM "$pid" 2>/dev/null || true
      w=0
      while [ "$w" -lt 30 ] && kill -0 "$pid" 2>/dev/null; do
        sleep 0.1
        w=$((w + 1))
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
    fi
  fi
  rm -f "$INFO_FILE"
fi

# --- запуск нового сервера ---
if [ -n "$PORT" ]; then
  nohup node "$SCRIPT_DIR/server.cjs" --dir "$SLIDES_DIR" --port "$PORT" >> "$SERVER_LOG" 2>&1 &
else
  nohup node "$SCRIPT_DIR/server.cjs" --dir "$SLIDES_DIR" >> "$SERVER_LOG" 2>&1 &
fi
child=$!
disown "$child" 2>/dev/null || true

started=0
waited=0
while [ "$waited" -lt 50 ]; do
  if [ -f "$INFO_FILE" ]; then
    new_pid="$(json_field "$INFO_FILE" pid)"
    new_port="$(json_field "$INFO_FILE" port)"
    if [ -n "$new_pid" ] && [ -n "$new_port" ] && kill -0 "$new_pid" 2>/dev/null; then
      if health_matches "$new_port" "$SLIDES_DIR"; then
        started=1
        break
      fi
    fi
  fi
  if ! kill -0 "$child" 2>/dev/null; then
    break
  fi
  sleep 0.1
  waited=$((waited + 1))
done

if [ "$started" -ne 1 ]; then
  if kill -0 "$child" 2>/dev/null; then
    kill -TERM "$child" 2>/dev/null || true
    w=0
    while [ "$w" -lt 30 ] && kill -0 "$child" 2>/dev/null; do
      sleep 0.1
      w=$((w + 1))
    done
    if kill -0 "$child" 2>/dev/null; then
      kill -KILL "$child" 2>/dev/null || true
    fi
  fi
  rm -f "$INFO_FILE"
  err "server failed to start"
fi

print_info "$INFO_FILE" || err "server failed to start"
if [ "$OPEN_MODE" != "no-open" ]; then
  url="$(json_field "$INFO_FILE" url)"
  if [ -n "$url" ]; then
    open "$url" >/dev/null 2>&1 || true
  fi
fi
exit 0
