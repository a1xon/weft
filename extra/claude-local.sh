# Claude Code on a model that ollama serves on this machine: weft's "claude-local" agent runs
# `weft claude-local [claude's arguments]`, which runs this script with bash.
#
# Made for a machine without a big GPU, where a model runs from RAM at a few tokens a second and
# comes from a slow disk:
# - the model it is asked for (--model, else WEFT_LOCAL_MODEL, else qwen4:35b-a3b) is read into the
#   page cache in one sequential pass before Claude Code starts, so that pages of it that are only
#   memory-mapped (Qwen 4's n-gram tables) are not read from the disk one by one in the first
#   prompts. Another model is unloaded first (two of them do not fit), but only while it answers
#   nothing: what it is answering is waited for
# - Claude Code sends a small prompt: no MCP servers, no skills, only the tools Bash, Read, Edit and
#   Write (WEFT_LOCAL_TOOLS changes that). Its usual prompt is three times as long, and every token
#   is read at 40-50 a second
# - every model name Claude Code uses for side requests is the same model: another one would be
#   loaded from the disk for each of them. The session has a name, so it does not ask the model
#   for one
# - it waits as long as the model needs: an hour for the first byte of an answer, and no limit
#   between two bytes (it stopped a request after five minutes)
# - its context is the one ollama gives the model (OLLAMA_CONTEXT_LENGTH of the ollama service,
#   WEFT_LOCAL_CONTEXT overrides it), so it compacts before the model loses the start of it. An
#   answer is at most 8k tokens (WEFT_LOCAL_MAX_OUTPUT): Claude Code compacts at the context less
#   what it keeps free for an answer (up to 20k) less 13k, which for 32k was below zero, and it
#   compacted the conversation after every step, minutes each time. With 8k it compacts at 11.5k
#   tokens of a 32k context, at 44k of a 64k one
# - a card that names no reasoning level thinks at high (Qwen's own default), not at the level
#   set for Claude in Claude Code's settings (effortLevel)
# - Gemma answers without thinking first: at one token a second, its thoughts take longer than
#   the answer. ollama has it think unless the request says "thinking": disabled, so that is sent
set -euo pipefail

say() { printf 'claude-local: %s\n' "$*"; }
die() {
  printf 'claude-local: %s\n' "$*" >&2
  exit 1
}

host=${OLLAMA_HOST:-127.0.0.1:11434}
case $host in http://* | https://*) ;; *) host="http://$host" ;; esac
host=${host%/}

model=""
effort=""
prev=""
for a in "$@"; do
  [ "$prev" = --model ] && model=$a
  [ "$prev" = --effort ] && effort=$a
  case $a in --model=*) model=${a#--model=} ;; --effort=*) effort=${a#--effort=} ;; esac
  prev=$a
done
# (a card that names no model gets this one, and so does one of another card in `--busy`)
default_model=${WEFT_LOCAL_MODEL:-qwen4:35b-a3b}
if [ -z "$model" ]; then
  model=$default_model
  set -- --model "$model" "$@"
fi

command -v claude >/dev/null || die "Claude Code (claude) is not installed"
command -v curl >/dev/null || die "curl is not installed"
curl -fsS -m 5 "$host/api/version" >/dev/null 2>&1 \
  || die "ollama does not answer at $host. Start it: sudo systemctl start ollama (and mount the disk with the models first, if they are on one)"
curl -fsS -m 30 "$host/api/show" -d "{\"model\":\"$model\"}" >/dev/null 2>&1 \
  || die "ollama has no model $model: ollama pull $model"

# the models ollama holds in memory now, one per line
loaded() { curl -fsS -m 5 "$host/api/ps" 2>/dev/null | grep -o '"name":"[^"]*"' | cut -d'"' -f4 || true; }
# the files of a model (its weights, a vision projector, a draft model)
files() { ollama show "$1" --modelfile 2>/dev/null | awk '/^FROM \//{print $2}'; }
# does a runner of ollama's work on a request? (each has a llama-server of its own, /slots says it)
answering() {
  local port
  for port in $(pgrep -a llama-server 2>/dev/null | grep -o -- '--port [0-9]*' | cut -d' ' -f2); do
    curl -fsS -m 3 "http://127.0.0.1:$port/slots" 2>/dev/null | grep -q '"is_processing":true' && return 0
  done
  return 1
}
# the bytes of these files that are not in the page cache
uncached() {
  local f total=0 res
  for f in "$@"; do
    res=$(fincore -b -n -o RES,SIZE "$f" 2>/dev/null | awk '{print $2-$1}')
    total=$((total + ${res:-$(stat -c %s "$f")}))
  done
  echo "$total"
}
gb() { awk -v b="$1" 'BEGIN{printf "%.1f", b/1e9}'; }

# One line that changes several times a second while this runs: weft types a prompt into a
# terminal that has not changed for a second (`ready_s`), and this one is not ready for it yet.
tick() { printf '\r\033[K%s' "$*"; }

# What this one waits for before it reads its model in or unloads another, one reason per line:
# - a card of this board that goes before it (it reads its model in now, or shows its trust dialog,
#   or its first prompt is about to go in: two models read in at once push each other out of
#   memory, and the disk reads both at half speed); not after half an hour
# - one at work with another model (between two requests of a turn ollama answers nothing, yet
#   the turn goes on). As long as it takes: this card could not go before it anyway (`serial`)
# - another model that answers a request (a card of another board, a person's `ollama run`)
blockers() {
  local name st m o
  if [ -n "${WEFT_SELF:-}" ]; then
    while IFS=$'\t' read -r name st m; do
      m=${m:-$default_model}
      if [ "$st" = first ]; then
        if [ "$1" -lt 1800 ]; then echo "$name goes first"; fi
      elif [ "$m" != "$model" ]; then
        echo "$name works with $m"
      fi
    done < <("$WEFT_SELF" claude-local --busy 2>/dev/null || true)
  fi
  o=$(loaded | grep -vxF "$model" || true)
  if [ -n "$o" ] && answering; then echo "$(echo $o) is answering a request"; fi
  return 0
}

start=$SECONDS
waited=0
while why=$(blockers $((SECONDS - start)) | paste -sd';' - | sed 's/;/; /g') && [ -n "$why" ]; do
  for i in 1 2 3 4; do
    tick "claude-local: waits: $why; then $model is loaded ($((SECONDS - start)) s)$(printf '%*s' "$i" '' | tr ' ' .)"
    sleep 0.25
  done
  waited=1
done
[ $waited = 1 ] && echo
for o in $(loaded | grep -vxF "$model" || true); do
  say "unloading $o (two models do not fit in memory)"
  ollama stop "$o" >/dev/null 2>&1 || true
done

mapfile -t blobs < <(files "$model")
if [ ${#blobs[@]} -gt 0 ] && command -v fincore >/dev/null; then
  need=$(uncached "${blobs[@]}")
  if [ "$need" -gt 1000000000 ]; then
    total=0
    for f in "${blobs[@]}"; do total=$((total + $(stat -c %s "$f"))); done
    start=$SECONDS
    cat "${blobs[@]}" >/dev/null &
    reader=$!
    # (weft waits while the line changes: it is drawn four times a second, the page cache looked
    # at every two seconds, which takes a third of a second for a big model)
    i=0
    while kill -0 "$reader" 2>/dev/null; do
      [ $((i % 8)) = 0 ] && have=$((total - $(uncached "${blobs[@]}")))
      tick "claude-local: reading $model into memory: $(gb "$have") of $(gb "$total") GB ($((SECONDS - start)) s)$(printf '%*s' $((i % 4)) '' | tr ' ' .)"
      i=$((i + 1))
      sleep 0.25
    done
    wait "$reader" || true
    echo
    say "$model is in memory ($((SECONDS - start)) s)"
  fi
fi

ctx=${WEFT_LOCAL_CONTEXT:-}
if [ -z "$ctx" ]; then
  ctx=$(systemctl show ollama -p Environment 2>/dev/null | grep -o 'OLLAMA_CONTEXT_LENGTH=[0-9]*' | cut -d= -f2 || true)
fi
ctx=${ctx:-4096}

unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
export ANTHROPIC_BASE_URL=$host
export ANTHROPIC_AUTH_TOKEN=ollama
export ANTHROPIC_MODEL=$model
export ANTHROPIC_DEFAULT_FABLE_MODEL=$model
export ANTHROPIC_DEFAULT_OPUS_MODEL=$model
export ANTHROPIC_DEFAULT_SONNET_MODEL=$model
export ANTHROPIC_DEFAULT_HAIKU_MODEL=$model
export ANTHROPIC_SMALL_FAST_MODEL=$model
export CLAUDE_CODE_SUBAGENT_MODEL=$model
export CLAUDE_CODE_MAX_CONTEXT_TOKENS=$ctx
export CLAUDE_CODE_MAX_OUTPUT_TOKENS=${WEFT_LOCAL_MAX_OUTPUT:-8192}
export API_TIMEOUT_MS=3600000
export CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS=3600000
export CLAUDE_STREAM_IDLE_TIMEOUT_MS=3600000
export API_FORCE_IDLE_TIMEOUT=0
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
# (the variable wins over --effort too, so it is set only without one)
[ -z "$effort" ] && export CLAUDE_CODE_EFFORT_LEVEL=high
case $model in
  gemma*)
    export CLAUDE_CODE_DISABLE_THINKING=1
    export CLAUDE_CODE_EXTRA_BODY='{"thinking":{"type":"disabled"}}'
    ;;
esac

# a session with a name is not named by the model: Claude Code asked it twice a turn, at high
# effort, for a title nobody reads (weft names the card), three minutes of a ten-minute task
named=""
for a in "$@"; do case $a in -n | --name | --name=*) named=1 ;; esac; done
[ -z "$named" ] && set -- --name "${WEFT_NODE:-local}" "$@"

exec claude --strict-mcp-config --disable-slash-commands --tools "${WEFT_LOCAL_TOOLS:-Bash,Read,Edit,Write}" "$@"
