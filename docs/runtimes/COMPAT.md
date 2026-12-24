# Runtime compatibility

The server drives coding agents through their non-interactive JSON modes. Those
flags change between releases, so this file records what has been verified and
against which version.

Every runtime below was **verified end to end** on 2026-09-04 with
`server/scripts/real-agent.sh`, which pairs a real server, attaches a picked
element and a local file, streams a real answer, and asks a follow-up in the
same agent session. All but `codex` were verified again, with images, on
2026-12-23 at the versions below; `codex` was not installed on that machine.

| runtime | version | invocation | resume | effort | status |
|---|---|---|---|---|---|
| `claude-code` | 2.1.357 | `claude -p --output-format stream-json --verbose --include-partial-messages --restricted --strict-mcp-config --tools Read,Grep,Glob --permission-prompts none [--add-dir D]… [--model M] [--effort E]` | `--resume <session_id>` | `--effort low\|medium\|high\|xhigh\|max` | **verified** |
| `pi` | 0.84.3 | `pi -p --mode json --tools read,grep,find,ls [--model P/M] [--session-id ID] [--thinking E]` | `--session-id <id>` | `--thinking off\|minimal\|low\|medium\|high\|xhigh\|max` | **verified** |
| `omp` | 19.1.0 | `omp -p --mode json --no-tools [--model P/M] [--resume ID] [--thinking E]` | `--resume <id>` | `--thinking …\|auto` | **verified** |
| `opencode` | 2.2.7 | `opencode run --format json [--model P/M[#E]] [--session ID]` | `--session <id>` | `--model P/M#minimal\|low\|medium\|high\|max` | **verified** |
| `codex` | 0.152.1 | `codex exec --json --sandbox read-only --skip-git-repo-check [--model M] [-c model_reasoning_effort=E] -` | `codex exec resume <id>` | `-c model_reasoning_effort=low\|medium\|high` | **verified** |
| `custom:<name>` | — | whatever the user configures; must read the prompt on stdin | — | — | supported |

**opencode 2.x has no `--variant`.** The effort moved into the model selector,
and the old flag is refused outright, so every turn with an effort set failed.
A level the model does not have is reported as `Variant unavailable for …`.

## Which version an alias is

`claude-code` takes `opus`, `sonnet` and `haiku`, which move to newer models by
themselves. To name the version, the server runs

```
claude -p /cost --model opus --output-format stream-json --verbose --restricted --strict-mcp-config --tools "" --permission-prompts none --no-session-persistence
```

and reads `model` from the `init` line (`claude-opus-5-6`). Verified on 2.1.357:
the CLI answers `/cost` itself, so the result reports no turns, no tokens and no
cost. It is asked once per version and day; the turn itself still sends the
alias. If it stops answering, the alias is shown as before.

## Images

| runtime | how a pasted image gets there | seen by the model |
|---|---|---|
| `claude-code` | the prompt names the file, its directory is an `--add-dir`, and `Read` opens it | verified, 2.1.357 / haiku |
| `pi` | `@/path/to/image.png` | verified, 0.84.3 / glm-5.3-flash |
| `omp` | `@/path/to/image.png`, which works with `--no-tools` | verified, 19.1.0 / glm-5.3-flash |
| `opencode` | `--file /path/to/image.png` | verified, 2.2.7 / glm-5.4 |
| `codex` | `--image=/path/to/image.png` | **not verified** |
| `custom:<name>` | no known way; the turn is refused before it starts | — |

A path on the command line is not the prompt: `ps` shows a random file name.
Images live in the server's data directory, one directory per chat, and are
removed when the chat is purged. `pi --list-models` (its `images` column) and
`omp models --json` (`input`) say which models can see; opencode does not.

## Sessions

A session id means something only to the runtime that issued it: Claude Code
and omp fail on another's, pi and opencode start an empty session under it. So
the server drops the session when the runtime changes and puts the transcript
in the prompt instead, as it does for a custom command, which has no sessions.

**pi finds a session by the directory it ran in**, and from any other starts an
empty one without saying so. Every follow-up therefore runs where its session
began, whatever file it attaches.

## What each agent's output looks like

The parser (`internal/runtime/parse.go`) accepts the union of these shapes and
falls back to treating a line as plain text, so a field moving does not break a
turn. Each shape has a fake in `server/testdata/fakes/` and a case in
`TestAgentOutputShapes`.

- **Claude Code** — `{"type":"system","subtype":"init","session_id":…}`, token
  deltas as `{"type":"stream_event","event":{"type":"content_block_delta",…}}`,
  the assembled `{"type":"assistant","message":{"content":[…]}}`, and finally
  `{"type":"result","result":"…","usage":{"input_tokens":…}}`.
  **The answer arrives three times** — as deltas, as the whole message, and
  again in the result. The service keeps the most granular and drops the rest.
- **pi and omp** — `{"type":"session","id":…}` (a plain `id`), text inside
  `{"type":"message_update","assistantMessageEvent":{"type":"text_delta",…}}`,
  and usage on `turn_end.message.usage` as `{input, output}`.
  `thinking_*` events are the model reasoning to itself and are dropped.
  **A tool call arrives in six frames, and they are one row.** Three are
  `assistantMessageEvent`s: `toolcall_start` (with `id` and `toolName`, added
  by the JSON mode), `toolcall_delta` (the argument JSON arriving in pieces —
  no id, no name, and dropped, exactly like `text_delta`'s structured twin),
  and `toolcall_end` (the assembled `toolCall: {id, name, arguments}`, which
  is where the target becomes readable). None of them means the tool ran. The
  run itself is reported at the **top level** as `tool_execution_start`,
  `tool_execution_update` and `tool_execution_end`, the last carrying
  `isError` — the only place any agent says a tool failed. The frames are tied
  together by the call's id, not its name: the earlier ones do not yet know
  what the later ones will say. Verified against pi 0.84.3's own type
  declarations.
- **Codex** — `{"type":"thread.started","thread_id":…}`, then items:
  `{"type":"item.completed","item":{"type":"agent_message","text":…}}`, with
  errors as `{"type":"item.completed","item":{"type":"error","message":…}}` or
  a bare `{"type":"error","message":"<json>"}`. Like opencode it returns the
  answer **in one piece**. Its model list is fixed by the account: on a ChatGPT
  plan only `gpt-5.5` was accepted, and `model_reasoning_effort=minimal` is
  rejected, so `low` is the cheapest setting.
- **opencode** — `{"type":"text","sessionID":…,"part":{"text":…}}` (note the
  `sessionID` casing), reasoning in its own parts, usage on
  `step_finish.part.tokens`. It returns the answer **in one piece**, not token
  by token; its streaming API is `opencode serve`, which the server does not
  use yet.

## Asking an agent which models it can reach

`pi`, `omp` and `opencode` carry their own credentials, so they know models the
server holds no key for. Detection asks them, and the switcher falls back to
that answer whenever no provider in the registry is scoped to the runtime. A
provider that *is* scoped to it stays an override and wins outright.

| runtime | command | shape | verified |
|---|---|---|---|
| `opencode` | `opencode models` | one bare `provider/model` per line | 1.18.20 — 14 models |
| `pi` | `pi --list-models` | aligned table, columns `provider model context …`; `--json` is accepted and ignored | 0.84.3 — 38 models |
| `omp` | `omp models --json` | `{"models":[{"provider","id","contextWindow"}]}` | 18.1.6 — 18 models |

Parsers live in `internal/runtime/models.go` with fixtures in
`models_test.go`. None of these is a stable contract, so every parser skips
what it does not recognise: a listing that changes shape costs rows, never the
whole switcher. `pi`'s table is the fragile one — a row is only accepted when
its third column parses as a context size, which is what keeps prose and error
text off the list.

The probe runs with **the same scrubbed environment a turn gets**, for the
`XDG_*` reason below: inheriting the server's environment points opencode at
the server's data directory, and it then reports only its unauthenticated
models (7 of 14, in the case that caught this).

## The contract every adapter satisfies

- The **prompt goes to stdin**, never argv, where `ps` would expose it. A test
  enforces this for every built-in spec.
- The process runs **read-only**, as a tool set rather than a permission
  mode. Claude Code gets only `Read`, `Grep` and `Glob`; `--restricted`
  confines them to the working directory plus every allowed folder (passed
  as `--add-dir`), and `--permission-prompts none` denies anything that would
  otherwise wait on a prompt nobody is there to answer. Plan mode is **not**
  used: it makes the agent draft a plan and wait for approval instead of
  answering the question. `--strict-mcp-config` keeps the user's own MCP
  servers (mail, drive, browsers…) out of a turn the server started — without
  it every one of them is loaded, `--tools` notwithstanding. Verified on
  2.1.266: a read inside `--add-dir` succeeds, a read outside is refused with
  "is outside …" rather than hanging, and the init frame lists exactly three
  tools. Note that `--restricted` also ignores the user's settings files, so
  an `apiKeyHelper` configured there is not seen; login via `claude` itself
  (OAuth, keychain) and `passthroughEnv` both still work.
  Codex runs in its `read-only` sandbox, pi with a read-only tool allowlist,
  omp with no tools at all (its tool names depend on installed extensions —
  the same binary listed different sets on consecutive runs — and naming a
  missing one is a hard error), and opencode without `--auto`.
- The agent is **told about the allowed folders** in the prompt, runs in the
  project that holds what the user aimed at (the nearest repository around
  an attached file or a `file://` page, else the allowed folder), and is
  pointed at the index's best matches for the question. An agent with file
  tools gets those as paths to open; one without (omp, custom commands) gets
  their content inlined under the same context budget.
- It starts with a **scrubbed environment** plus only the credentials the
  provider registry injects for that runtime. **`XDG_*` is deliberately not
  inherited**: those point at the *server's* config and data, and agents keep
  their own credentials under the same paths — passing ours down makes an
  authenticated agent look unauthenticated (opencode fails outright). Anyone
  who needs one can name it in `passthroughEnv`.
- Its working directory is inside an allowed folder — or, when none is
  allowed yet, an empty scratch directory of the server's own — and
  cancelling a turn kills the whole process group.

## Verifying a runtime yourself

```
aiss runtimes detect                              # version and path per runtime
aiss doctor                                       # PATH, keychain, folders, index
./scripts/real-agent.sh claude-code sonnet        # a real turn, real tokens
./scripts/real-agent.sh pi glm-5.3-flash zai low
./scripts/real-agent.sh omp glm-5.3-flash zai low
./scripts/real-agent.sh opencode glm-5.3 zai-coding-plan
./scripts/real-agent.sh codex gpt-5.5 "" low
```

Or through the Taskfile at the repository root: `task real` runs all five.

`real-agent.sh` calls a real model, so it needs the agent installed and
authenticated, and it costs tokens. `scripts/e2e.sh` covers the same ground
with a fake agent and no network.

## A note on provider names

For `pi`, `omp` and `opencode` a model is addressed as `<provider>/<model>`
using **the agent's own provider id** — `zai` for pi and omp,
`zai-coding-plan` for opencode. The server therefore sends a provider's *kind*,
not the display name a user typed when adding the key.
