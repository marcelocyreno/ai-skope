#!/bin/sh
# Reports its own command line, directory and prompt, and announces a session,
# so a test can check what a follow-up was resumed with and from where. A
# session id of "gone" fails the way Claude Code does on one it has expired.
prompt=$(cat | tr -d '"\\' | tr '\n' ' ')
case " $* " in *" gone "*)
  echo "No conversation found with session ID: gone" >&2
  exit 1 ;;
esac
printf '%s\n' '{"type":"system","subtype":"init","session_id":"sess-argv"}'
printf '{"type":"assistant","message":{"content":[{"type":"text","text":"cwd=%s argv=%s prompt=%s"}]}}\n' "$(pwd -P)" "$*" "$prompt"
printf '%s\n' '{"type":"result","subtype":"success","usage":{"input_tokens":1,"output_tokens":1}}'
