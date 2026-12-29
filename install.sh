#!/bin/bash
# Installs Dobby, or updates it. Run it again any time: what is already there is kept.
#
#   curl -fsSL https://raw.githubusercontent.com/ankurphani/dobby/main/install.sh | bash
#   bash ~/Dobby/install.sh --uninstall
#
# Everything goes in ~/Dobby, except the voice model (the shared Hugging Face cache), Python
# (uv's own folder, if it had to be downloaded), the login item that starts the server, and a
# small file in each browser's folder that lets Dobby's settings start and stop it.
set -euo pipefail

DIR="${DOBBY_HOME:-$HOME/Dobby}"
CODE="https://github.com/ankurphani/dobby/archive/refs/heads/main.tar.gz"
CHATTERBOX="chatterbox-tts==0.1.7"
PORT="${DOBBY_PORT:-47823}"               # the extension only looks at 47823: change it in tests only
LABEL="${DOBBY_LABEL:-local.dobby.server}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PY="$DIR/.venv/bin/python"
BROWSERS="${DOBBY_BROWSERS:-$HOME/Library/Application Support}"
TMP=""

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }

check_mac() {
  [ "$(uname -s)" = Darwin ] || fail "Dobby's installer only works on a Mac for now."
  # sysctl, because uname says x86_64 in a Terminal running under Rosetta
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
    fail "The Chatterbox voice needs a Mac with Apple silicon (M1 or later)."
}

check_folder() {
  [ -e "$DIR" ] || return 0
  [ -f "$DIR/.installed-by-dobby" ] || [ -z "$(ls -A "$DIR")" ] ||
    fail "$DIR already exists and wasn't made by this installer. Move or rename it, then try again."
}

get_code() {
  say "Getting Dobby"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  local from="${DOBBY_SOURCE:-}"          # a local checkout, for tests
  if [ -z "$from" ]; then
    curl -fsSL "$CODE" | tar -xz -C "$TMP" --strip-components 1
    from="$TMP"
  fi
  mkdir -p "$DIR"
  touch "$DIR/.installed-by-dobby"
  rsync -a --delete --exclude token.txt "$from/extension/" "$DIR/extension/"
  rsync -a --delete --exclude __pycache__ "$from/server/" "$DIR/server/"
  cp "$from/install.sh" "$DIR/install.sh"
}

install_chatterbox() {
  local want
  want="$CHATTERBOX $(shasum -a 256 < "$DIR/server/requirements.txt")"
  if [ "$(cat "$DIR/.venv/dobby-installed" 2>/dev/null)" = "$want" ] &&
    "$PY" -c 'import importlib.util as u, sys; sys.exit(not u.find_spec("chatterbox"))' 2>/dev/null; then
    say "Chatterbox is already installed"
    return
  fi
  [ "$(df -k "$DIR" | awk 'NR==2 {print $4}')" -gt 7000000 ] || fail "Dobby needs about 7 GB of free disk space."
  say "Installing Chatterbox (about 1 GB)"
  local uv
  uv="$(command -v uv || true)"
  if [ -z "$uv" ]; then
    uv="$DIR/.uv/uv"
    # "Unmanaged" keeps it in this folder and leaves the shell's settings alone
    [ -x "$uv" ] || curl -LsSf https://astral.sh/uv/install.sh | UV_UNMANAGED_INSTALL="$DIR/.uv" sh
  fi
  "$uv" venv --quiet --clear --python 3.11 "$DIR/.venv"
  "$uv" pip install --python "$PY" -r "$DIR/server/requirements.txt"
  "$uv" pip install --python "$PY" --no-deps "$CHATTERBOX"
  echo "$want" > "$DIR/.venv/dobby-installed"
}

get_model() {
  say "Checking the voice model (about 4 GB, downloaded only once)"
  (cd "$DIR/server" && "$PY" -c 'from voice import model_dir; model_dir()') ||
    fail "The model didn't finish downloading. Run the same command again to carry on."
}

stop_server() {
  launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
  # it returns before the server is gone
  for _ in $(seq 20); do
    launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
}

# Our server, with the voice loaded. The token goes through stdin, to stay out of `ps`.
ready() {
  [ -s "$DIR/extension/token.txt" ] || return 1
  printf 'header = "Authorization: Bearer %s"\n' "$(cat "$DIR/extension/token.txt")" |
    curl -fs -m 3 -o /dev/null -K - "http://127.0.0.1:$PORT/health"
}

start_server() {
  say "Starting the voice"
  stop_server
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    fail "Another program is using port $PORT, maybe a Dobby server you started by hand. Stop it, then run this again."
  fi
  mkdir -p "$(dirname "$PLIST")"
  "$PY" - "$PLIST" "$LABEL" "$DIR" "$PORT" <<'PY'
import os, plistlib, sys
path, label, folder, port = sys.argv[1:]
env = {"DOBBY_PORT": port}
env.update({k: os.environ[k] for k in ("HF_HOME", "HF_HUB_CACHE") if os.environ.get(k)})
with open(path, "wb") as f:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": [f"{folder}/.venv/bin/python", f"{folder}/server/server.py"],
        "EnvironmentVariables": env,
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},  # start again after a crash
        "ThrottleInterval": 30,
        "ProcessType": "Interactive",  # don't slow it down as background work
        "StandardOutPath": f"{folder}/server.log",
        "StandardErrorPath": f"{folder}/server.log",
    }, f)
PY
  : > "$DIR/server.log"
  launchctl bootstrap "gui/$UID" "$PLIST"
  for _ in $(seq 150); do
    if ready; then echo "Ready. It starts by itself whenever you log in."; return; fi
    sleep 2
  done
  tail -n 20 "$DIR/server.log" >&2
  fail "The voice didn't start. The full log is $DIR/server.log"
}

# Lets the extension's settings page start and stop the server, through server/control.py.
# Only the extension loaded from this folder may: its ID is made from the folder's path.
register_control() {
  "$PY" - "$BROWSERS" "$DIR" <<'PY'
import hashlib, json, os, sys
from pathlib import Path
browsers, folder = Path(sys.argv[1]), os.path.realpath(sys.argv[2])
digest = hashlib.sha256(f"{folder}/extension".encode()).hexdigest()[:32]
extension = "".join(chr(ord("a") + int(c, 16)) for c in digest)
for name in ("Google/Chrome", "BraveSoftware/Brave-Browser", "Microsoft Edge", "Chromium"):
    if (browsers / name).is_dir():
        hosts = browsers / name / "NativeMessagingHosts"
        hosts.mkdir(exist_ok=True)
        (hosts / "local.dobby.server.json").write_text(json.dumps({
            "name": "local.dobby.server",
            "description": "Starts and stops Dobby's speech server",
            "path": f"{folder}/server/control.sh",
            "type": "stdio",
            "allowed_origins": [f"chrome-extension://{extension}/"],
        }, indent=2))
PY
}

show_browser_step() {
  say "Last step: add Dobby to your browser"
  cat <<TEXT
  1. Open chrome://extensions (Brave: brave://extensions, Edge: edge://extensions)
  2. Turn on Developer mode
  3. Click Load unpacked and choose this folder:
     $DIR/extension

  Then highlight text on any page and click Read.
  Already added it? Click the reload icon on Dobby's card instead.
TEXT
  [ -z "${DOBBY_NO_OPEN:-}" ] || return 0
  open -R "$DIR/extension" || true
  local app
  for app in "Google Chrome" "Brave Browser" "Microsoft Edge"; do
    if [ -d "/Applications/$app.app" ]; then
      open -a "$app" "chrome://extensions" || true
      break
    fi
  done
}

uninstall() {
  [ -f "$DIR/.installed-by-dobby" ] || fail "Dobby isn't installed in $DIR."
  stop_server
  rm -f "$PLIST" "$BROWSERS"/{Google/Chrome,BraveSoftware/Brave-Browser,"Microsoft Edge",Chromium}/NativeMessagingHosts/local.dobby.server.json
  rm -rf "$DIR/extension" "$DIR/server" "$DIR/.venv" "$DIR/.uv"
  rm -f "$DIR/server.log" "$DIR/install.sh" "$DIR/.installed-by-dobby"
  rmdir "$DIR" 2>/dev/null || echo "Kept $DIR: it has other files in it."
  say "Dobby is uninstalled"
  echo "Remove it from your browser's extensions page too. The voice model (about 4 GB) is still in"
  echo "${HF_HUB_CACHE:-${HF_HOME:-$HOME/.cache/huggingface}/hub}/models--ResembleAI--chatterbox-turbo"
}

main() {
  case "${1:-}" in
    "") ;;
    --uninstall) uninstall; return ;;
    *) fail "Usage: install.sh [--uninstall]" ;;
  esac
  check_mac
  check_folder
  get_code
  install_chatterbox
  get_model
  start_server
  register_control
  show_browser_step
}

# On the last line, so that a download cut short runs nothing.
main "$@"
