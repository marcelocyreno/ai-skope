#!/bin/sh
# Names the model behind an alias in its first line, as Claude Code does, for
# the alias lookup and for a turn alike.
case "$1" in --version) echo "2.1.357 (Claude Code)"; exit ;; esac
cat > /dev/null
alias=opus; prev=
for a in "$@"; do [ "$prev" = --model ] && alias=$a; prev=$a; done
printf '{"type":"system","subtype":"init","session_id":"sess-alias","model":"claude-%s-5-6"}\n' "$alias"
printf '{"type":"assistant","message":{"content":[{"type":"text","text":"argv=%s"}]}}\n' "$*"
printf '%s\n' '{"type":"result","subtype":"success","usage":{"input_tokens":1,"output_tokens":1}}'
