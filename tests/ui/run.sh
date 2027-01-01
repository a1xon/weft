#!/usr/bin/env bash
# Sandboxed UI simulation. See README.md in this folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
BIN="${WEFT_BIN:-$ROOT/target/debug/weft}"
: "${PLAYWRIGHT:?set PLAYWRIGHT to the playwright package directory}"
: "${CHROMIUM:?set CHROMIUM to a chrome / chrome-headless-shell binary}"
SB="$(mktemp -d -t weft-ui-XXXXXX)"
trap 'tmux -L weft-ui kill-server 2>/dev/null || true; pkill -f "$BIN serve $SB" 2>/dev/null || true' EXIT
# the UI as it is now: edits made while the suite runs do not reach it, and each test gets its own copy
mkdir -p "$SB/web.frozen"; cp -r "${WEFT_WEB_DIR:-$ROOT/web}/." "$SB/web.frozen/"
export XDG_CONFIG_HOME="$SB/cfg" XDG_STATE_HOME="$SB/state" WEFT_SOCKET=weft-ui WEFT_WEB_DIR="$SB/web"
export GIT_AUTHOR_NAME=weft GIT_AUTHOR_EMAIL=ui@weft.test GIT_COMMITTER_NAME=weft GIT_COMMITTER_EMAIL=ui@weft.test
mkdir -p "$SB/cfg/weft" "$SB/state"
export WEFT_UI_BIN="$BIN"
# the scratchpad's model on this machine is a fake ollama that editor.cjs serves (never the real one)
export OLLAMA_HOST=127.0.0.1:11999
# logs of sessions are looked for here, never in the person's own ~/.claude
export CLAUDE_CONFIG_DIR="$SB/claude"
# what would be a desktop notification goes into a file
printf 'printf "%%s\\n%%s\\n" "$WEFT_NOTICE" "$WEFT_NOTICE_TEXT" >> "%s"\n' "$SB/notices.txt" > "$SB/notify.sh"
# the agents are simulated; their model lists come from a harmless printf instead of the real CLIs,
# and their plan usage from files a test writes (each ask is logged: usage.cjs counts them)
write_cfg() {
cat > "$SB/cfg/weft/config.json" <<JSON
{ "agents": {
  "claude": {"cmd": "python3 $ROOT/examples/sim-agent.py --name claude --think 3",
             "usage_cmd": "echo claude >> $SB/usage-asked; cat $SB/usage-claude.txt"},
  "codex":  {"cmd": "python3 $ROOT/examples/sim-agent.py --name codex --think 4",
             "models_cmd": "printf 'sim-fast\\tSim Fast\\nsim-deep\\tSim Deep\\n'",
             "usage_cmd": "echo codex >> $SB/usage-asked; cat $SB/usage-codex.txt"},
  "agy":    {"cmd": "python3 $ROOT/examples/sim-agent.py --name agy --think 2.5",
             "models_cmd": "printf 'sim-fast\\tSim Fast\\nsim-deep\\tSim Deep\\n'",
             "usage_cmd": "echo agy >> $SB/usage-asked; cat $SB/usage-agy.txt"} },
  "titles": false, "asks": false, "notify": "sh $SB/notify.sh", "gh": "python3 $ROOT/examples/fake-gh.py" }
JSON
}
fresh() {
  # stop the previous daemon first, or two of them end up sharing one tmux session
  [ -d "$SB/proj" ] && "$BIN" stop "$SB/proj" >/dev/null 2>&1 || true
  sleep 0.5
  rm -rf "$SB/proj" "$SB/remote.git" "$SB/state/weft" "$SB/web" "$SB"/usage-* "$SB/notices.txt" "$SB/boards" "$SB/claude"; tmux -L weft-ui kill-server 2>/dev/null || true
  cp -r "$SB/web.frozen" "$SB/web"
  write_cfg
  cp -r "$ROOT/examples/textkit" "$SB/proj"
  git init -q -b main "$SB/proj"; git -C "$SB/proj" add -A; git -C "$SB/proj" commit -qm "textkit with two bugs"
  git init -q --bare "$SB/remote.git"; git -C "$SB/proj" remote add origin "$SB/remote.git"; git -C "$SB/proj" push -q -u origin main
  "$BIN" open "$SB/proj" --no-open | tail -1 | tr -d ' ' > "$SB/url.txt"
}
# dev: `dev` plays the page following edits to its files (src/dev.rs)
for t in ${TESTS:-story features pad draft folders boards kanban tree repos next watch eta limit usage ci rewind whose bar aim place dial handoff front merge rewire each archive chain tidy nets talk marks edit quit peek term result plea fix working joins memory loose editor dev}; do
  echo "== $t"; fresh
  SANDBOX="$SB" node "$HERE/$t.cjs"
done
echo "sandbox: $SB"
