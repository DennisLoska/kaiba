#!/usr/bin/env bash
# Builds Prime, installs it as a systemd user service on 127.0.0.1:3030, and exposes it
# exclusively over Tailscale Serve (tailnet-only HTTPS, never Funnel).
#
#   scripts/deploy-local.sh                 Build, verify, install, restart, and configure Serve.
#   scripts/deploy-local.sh --render FILE   Render and validate the unit to FILE without installing.
#                                           FILE must end in .service.
#
# Optional environment variables:
#   PRIME_HOST=127.0.0.1  PRIME_PORT=3030  PRIME_TAILNET_HOST=  PRIME_TAILNET_IP=
set -euo pipefail

export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

UNIT=prime.service
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
TEMPLATE="$ROOT/deploy/$UNIT"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
MODE="deploy"

fail() {
  echo "Error: $*" >&2
  exit 1
}

warn() {
  echo "Warning: $*" >&2
}

note() {
  echo "Note: $*"
}

need() {
  local command
  for command in "$@"; do
    command -v "$command" >/dev/null 2>&1 || fail "$command was not found on PATH."
  done
}

# Prints one field of this machine from `tailscale status --json`: "name" or "ip".
tailnet_value() {
  command -v tailscale >/dev/null 2>&1 || return 1
  tailscale status --json 2>/dev/null | bun --no-env-file -e '
    const { BackendState, Self } = JSON.parse(await Bun.stdin.text());
    if (BackendState !== "Running") process.exit(1);
    const name = Self?.DNSName?.replace(/\.$/, "").toLowerCase();
    const ip = Self?.TailscaleIPs?.find((address) => address.includes("."));
    const value = { name, ip }[process.argv.at(-1)];
    if (!value) process.exit(1);
    console.log(value);
  ' "$1" 2>/dev/null
}

tailscale_is_running() {
  if tailscale status --peers=false >/dev/null 2>&1; then
    return 0
  fi
  if tailscale serve status --json >/dev/null 2>&1; then
    return 0
  fi
  if ! command -v systemctl >/dev/null 2>&1; then
    return 0
  fi
  local state
  state="$(systemctl is-active tailscaled.service 2>/dev/null || true)"
  case "$state" in
    inactive|dead|failed) return 1 ;;
    *) return 0 ;;
  esac
}

read_tailscale_serve_json() {
  local out
  out="$(tailscale serve status --json 2>/dev/null)" || return 1
  printf '%s\n' "$out" | jq -e 'type == "object" or type == "null"' >/dev/null 2>&1 || return 1
  printf '%s\n' "$out"
}

# Prints a non-empty summary if Tailscale Funnel exposes :<https_port> or forwards to :<local_port>.
tailscale_funnel_exposure() {
  local https_port=$1 local_port=$2
  jq -r --arg https_port "$https_port" --arg local_port "$local_port" '
    def obj: if type == "object" then . else {} end;
    (. | obj) as $root
    | [
        $root,
        (($root.Foreground | obj) | to_entries[] | .value | select(type == "object"))
      ] as $configs
    | ([$configs[] | (.AllowFunnel | obj) | to_entries[] | select(.value == true) | .key] | unique) as $funnel_keys
    | [
        ($funnel_keys[] | select(endswith(":" + $https_port)) | "Funnel enabled on " + .),
        ($configs[] as $cfg
          | ($cfg.Web | obj) as $web
          | $funnel_keys[] as $hp
          | (($web[$hp] | obj).Handlers | obj) | to_entries[]
          | ((.value | obj).Proxy // empty)
          | select(type == "string" and test("^((([a-zA-Z0-9+.-]+://)?(127\\.0\\.0\\.1|localhost|\\[::1\\]|0\\.0\\.0\\.0|\\[::\\]))?):" + $local_port + "([/?#]|$)"; "i"))
          | "Funnel enabled on " + $hp + " proxying " + .),
        ($configs[] as $cfg
          | ($cfg.TCP | obj) as $tcp
          | $funnel_keys[] as $hp
          | ($hp | split(":") | last) as $p
          | (($tcp[$p] | obj).TCPForward // empty)
          | select(type == "string" and test("^([a-zA-Z0-9+.-]+://)?(127\\.0\\.0\\.1|localhost|\\[::1\\]|0\\.0\\.0\\.0|\\[::\\]|):" + $local_port + "$"; "i"))
          | "Funnel enabled on " + $hp + " forwarding TCP to " + .)
      ]
    | unique
    | join("; ")
  '
}

# Classifies Tailscale Serve state for :<https_port> -> <target>: "match", "vacant", or "occupied".
tailscale_serve_port_state() {
  local https_port=$1 target=$2
  jq -r --arg https_port "$https_port" --arg target "$target" '
    def obj: if type == "object" then . else {} end;
    (. | obj) as $cfg
    | (($cfg.Foreground | obj) | [to_entries[] | .value | select(type == "object")]) as $fg
    | ($fg | any(
        ((.TCP | obj) | (has($https_port) and .[$https_port] != null))
        or ((.Web | obj) | to_entries | any(.key | endswith(":" + $https_port)))
        or ((.AllowFunnel | obj) | to_entries | any((.key | endswith(":" + $https_port)) and .value == true))
      )) as $fg_occupied
    | ($cfg.TCP | obj) as $tcp
    | ($cfg.Web | obj) as $web
    | ($cfg.AllowFunnel | obj) as $af
    | (($tcp | has($https_port)) and ($tcp[$https_port] != null)) as $has_tcp
    | ($web | to_entries | map(select(.key | endswith(":" + $https_port)))) as $web_matches
    | ($af | to_entries | map(select((.key | endswith(":" + $https_port)) and .value == true))) as $funnel_matches
    | if $fg_occupied or (($funnel_matches | length) > 0) then
        "occupied"
      elif ($has_tcp | not) and (($web_matches | length) == 0) then
        "vacant"
      elif $has_tcp
        and (($tcp[$https_port] | type) == "object")
        and ($tcp[$https_port].HTTPS == true)
        and (($tcp[$https_port].HTTP // false) == false)
        and (($tcp[$https_port].TCPForward // "") == "")
        and (($tcp[$https_port].TerminateTLS // "") == "")
        and (($web_matches | length) > 0)
        and ($web_matches | all(
          (($af[.key] // false) != true)
          and ((.value | type) == "object")
          and (((.value.Handlers // {}) | type) == "object")
          and (((.value.Handlers // {}) | keys) == ["/"])
          and (((.value.Handlers["/"] // {}) | type) == "object")
          and (((.value.Handlers["/"] // {}) | keys) == ["Proxy"])
          and (.value.Handlers["/"].Proxy == $target)
        ))
      then
        "match"
      else
        "occupied"
      end
  '
}

# Fail-closed check: refuse to deploy if Tailscale Funnel exposes :<https_port> or :<local_port>,
# or if Tailscale is running and Funnel state cannot be verified.
check_no_tailscale_funnel() {
  local https_port=$1 local_port=$2 status_json exposure
  if ! command -v tailscale >/dev/null 2>&1; then
    return 0
  fi
  if ! command -v jq >/dev/null 2>&1; then
    if tailscale_is_running; then
      fail "tailscale is running, but jq is required to verify no Funnel exposure before starting Prime"
    fi
    warn "jq is not installed and Tailscale appears stopped; skipping Funnel pre-check"
    return 0
  fi
  if ! status_json="$(read_tailscale_serve_json)"; then
    if tailscale_is_running; then
      fail "could not read or parse 'tailscale serve status --json' while Tailscale is active; refusing to start Prime without verifying Funnel is off"
    fi
    warn "Tailscale appears stopped (could not read 'tailscale serve status --json'); skipping Funnel pre-check"
    return 0
  fi
  exposure="$(tailscale_funnel_exposure "$https_port" "$local_port" <<<"$status_json")" ||
    fail "could not inspect Tailscale Funnel status; refusing to start Prime without verifying Funnel is off"
  if [[ -n "$exposure" ]]; then
    fail "refusing to deploy Prime while Tailscale Funnel exposes it: $exposure (disable Funnel first)"
  fi
}

# Configures tailnet-only HTTPS on :<https_port> -> <target>. Never enables Funnel and leaves
# existing occupied mappings untouched.
ensure_tailscale_serve() {
  local https_port=$1 target=$2 status_json state
  if ! command -v tailscale >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
    warn "tailscale or jq missing - skipped: tailscale serve --bg --https=$https_port $target"
    return 0
  fi
  if ! status_json="$(read_tailscale_serve_json)"; then
    warn "could not read tailscale serve status --json - left untouched"
    return 0
  fi
  state="$(tailscale_serve_port_state "$https_port" "$target" <<<"$status_json")" || {
    warn "could not inspect tailscale serve status - left untouched"
    return 0
  }
  case "$state" in
    match)
      note "tailscale serve :$https_port -> $target already configured"
      ;;
    occupied)
      warn "tailscale serve :$https_port is already configured differently - left untouched (expected tailnet HTTPS -> $target)"
      ;;
    vacant)
      if tailscale serve --bg --https="$https_port" "$target" >/dev/null; then
        note "tailscale serve :$https_port -> $target added (tailnet only)"
      else
        warn "tailscale serve failed (set operator: sudo tailscale set --operator=$(id -un)); run: tailscale serve --bg --https=$https_port $target"
      fi
      ;;
    *)
      warn "unexpected tailscale serve state '$state' for :$https_port - left untouched"
      ;;
  esac
}

read_settings() {
  BUN_BIN="$(command -v bun)"
  PRIME_HOST="${PRIME_HOST:-127.0.0.1}"
  PRIME_PORT="${PRIME_PORT:-3030}"

  local hint="Start Tailscale, or set the variable yourself (empty to run without it)."
  if [[ -z "${PRIME_TAILNET_HOST+set}" ]]; then
    PRIME_TAILNET_HOST="$(tailnet_value name)" || fail "No PRIME_TAILNET_HOST. $hint"
  fi
  if [[ -z "${PRIME_TAILNET_IP+set}" ]]; then
    if [[ "$MODE" == "render" ]]; then
      PRIME_TAILNET_IP=""
    else
      PRIME_TAILNET_IP="$(tailnet_value ip)" || fail "No PRIME_TAILNET_IP. $hint"
    fi
  fi

  [[ "$PRIME_HOST" == 127.0.0.1 ]] ||
    fail "PRIME_HOST must be 127.0.0.1. Tailscale Serve proxies exclusively to loopback IPv4."

  local checked
  checked="$(
    cd "$ROOT"
    export PRIME_HOST PRIME_PORT PRIME_TAILNET_HOST PRIME_TAILNET_IP
    bun --no-env-file -e '
      import { loadConfig } from "./server/config.ts";
      try {
        const { port, tailnetHost, tailnetIp } = loadConfig();
        if (port === 0) throw new Error("PRIME_PORT must not be 0");
        console.log(`${port}|${tailnetHost ?? ""}|${tailnetIp ?? ""}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    '
  )" || fail "The server would not start with these settings."
  IFS="|" read -r PRIME_PORT PRIME_TAILNET_HOST PRIME_TAILNET_IP <<<"$checked"

  local path
  for path in "$ROOT" "$BUN_BIN"; do
    [[ "$path" =~ ^/[A-Za-z0-9._/@+-]+$ ]] || fail "Unsupported character in path $path"
  done
}

render() {
  local out="$1" unit key
  unit="$(<"$TEMPLATE")"
  for key in PRIME_HOST PRIME_PORT PRIME_TAILNET_HOST PRIME_TAILNET_IP BUN_BIN; do
    unit="${unit//"{{$key}}"/"${!key}"}"
  done
  unit="${unit//"{{PRIME_ROOT}}"/"$ROOT"}"
  if grep -Eq '^[^#]*\{\{' <<<"$unit"; then
    fail "A placeholder in $TEMPLATE was not filled in."
  fi
  printf '%s\n' "$unit" >"$out"
  systemd-analyze --user --recursive-errors=no verify "$out" ||
    fail "systemd rejected the rendered unit in $out"
}

owns_port() {
  local pid
  pid="$(systemctl --user show "$UNIT" --property=MainPID --value)"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] &&
    [[ "$(ss -Hltnp "src 127.0.0.1 and sport = :$PRIME_PORT")" == *"pid=$pid,"* ]]
}

wait_until_healthy() {
  local url="http://$PRIME_HOST:$PRIME_PORT/api/health" attempt
  for attempt in {1..40}; do
    if [[ "$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --max-time 2 "$url")" == 200 ]] && owns_port; then
      echo "Healthy: $url answers 200 (owned by $UNIT MainPID)."
      return 0
    fi
    sleep 0.5
  done
  echo "Error: no healthy answer from $UNIT at $url" >&2
  systemctl --user status "$UNIT" --no-pager >&2 || true
  journalctl --user --unit "$UNIT" --lines 40 --no-pager >&2 || true
  return 1
}

deploy() {
  need git curl systemctl journalctl loginctl ss install
  local git_dir common_dir
  git_dir="$(git -C "$ROOT" rev-parse --path-format=absolute --git-dir)" ||
    fail "$ROOT is not a git checkout."
  common_dir="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)" ||
    fail "$ROOT is not a git checkout."
  [[ "$git_dir" == "$common_dir" ]] ||
    fail "$ROOT is a linked git worktree. Deploy from the main checkout."

  read_settings
  check_no_tailscale_funnel "$PRIME_PORT" "$PRIME_PORT"

  echo "[1/6] Building $(git -C "$ROOT" describe --always --dirty)"
  (cd "$ROOT" && bun install --frozen-lockfile && bun run build)

  echo "[2/6] Rendering and verifying $UNIT"
  STAGING="$(mktemp -d)"
  trap 'rm -f -- "$STAGING/$UNIT"; rmdir -- "$STAGING"' EXIT
  render "$STAGING/$UNIT"

  echo "[3/6] Installing $UNIT_DIR/$UNIT"
  mkdir -p "$UNIT_DIR"
  install -m 0644 "$STAGING/$UNIT" "$UNIT_DIR/$UNIT"
  systemctl --user daemon-reload

  echo "[4/6] Restarting $UNIT"
  systemctl --user reset-failed "$UNIT" 2>/dev/null || true
  systemctl --user restart "$UNIT"
  wait_until_healthy

  echo "[5/6] Enabling at boot and verifying linger"
  systemctl --user enable "$UNIT"
  loginctl enable-linger ||
    fail "Prime is running, but linger could not be enabled. Run: loginctl enable-linger"

  echo "[6/6] Ensuring tailnet-only Tailscale Serve mapping"
  ensure_tailscale_serve "$PRIME_PORT" "http://$PRIME_HOST:$PRIME_PORT"
  echo "Done. Logs: journalctl --user --unit $UNIT --follow"
}

need bun systemd-analyze grep
case "${1:-}" in
  "")
    MODE="deploy"
    deploy
    ;;
  --render)
    MODE="render"
    [[ $# == 2 && "$2" == *.service ]] || fail "Usage: scripts/deploy-local.sh --render FILE.service"
    read_settings
    render "$2"
    echo "Rendered and checked: $2"
    ;;
  *)
    fail "Unknown option $1. Usage: scripts/deploy-local.sh [--render FILE.service]"
    ;;
esac
