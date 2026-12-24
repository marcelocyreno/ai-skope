# AI Skope — product spec (as understood after wave 1)

Status: design wave complete (2026-09-04). This document captures what the
extension is, every decision taken so far, and the assumptions the
implementation waves should build on. The visual kit lives in `design/`; the
server plan in `docs/SERVER-PLAN.md`.

## 1. What it is

AI Skope is a Chrome extension that turns any page into something you can *aim*
at. Once enabled it splits the browser canvas in two:

- **Content Pane** (left) — the real page for the tab's URL, untouched.
- **AI Pane** (right, full height, 320–640 px, default 400) — a chat that knows
  what's on the page. You pick an element, drag-select text, or add a local file,
  and it lands in the conversation as context.

The AI Pane does not call AI providers itself by default. It talks to the
**AI Skope Server (AISS)**, a local Go server that drives coding agents already
installed on the machine (Claude Code, Codex, pi, omp, opencode) and can read
folders the user allowed. That is what makes the primary use case possible:
**asking about local HTML / Markdown files, repos and notes**, not only web pages.

Direct provider API keys remain supported as a secondary source.

## 2. Layout and anatomy

```
┌──────────────────────────────────┬──┬──────────────────────────────┐
│ Content Pane (real page)         │▏ │ Top bar:              + ↺ ⚙  │
│                                  │▏ │ Tabs: Chat | Notes (3)        │
│  · pick mode: amber reticle      │▏ │ Thread (user bubbles right,   │
│    outline + mono tag            │d │   assistant transcript left,  │
│  · text selection: floating      │i │   context chips on messages)  │
│    toolbar                       │v │ Status strip (only when off)  │
│  · toast / pick hint at bottom   │  │ Composer: tray of chips       │
│                                  │  │   3-line field                │
│                                  │  │   [pick][select][file][model]  [send] │
│                                  │  │   Page text …… Copy chat      │
└──────────────────────────────────┴──┴──────────────────────────────┘
```

**Top bar** = navigation only: **New chat**, **History**, **Settings**. It
carries no brand row — the browser draws the panel's own header above it from
`sidepanel.html`'s `<title>`, so a second "AI Skope" would only repeat what is
already on screen and cost the transcript a row.

**Composer** = everything about *this* message: context tray, textarea (min 3
rows, grows to 8; ⏎ sends, ⇧⏎ newline), tools **Pick element** (⌘⇧K),
**Select text** (⌘⇧S), **Add file** (⌘⇧F), the **model chip**, and **Send**.
Beside the model chip, **answer length**: Auto (no instruction), Brief (one
sentence), Short, Detailed. It stays until changed, so the button spells out anything but
Auto.
The row under the field holds **Page text on/off** — whether this page's text
goes with the question, and the way to change it — and **Copy chat**. There is
no Clear chat: it did what New chat does, under a name that sounded like
deleting.

### Context types (chips)
| type | how it's added | chip shows | payload to the model |
|---|---|---|---|
| element | pick mode, click | reticle · `article.pg-tier.featured` · `320 × 412` | selector, trimmed outerHTML, innerText, rect |
| text | drag-select → **Add to chat / Ask… / Save note** | quote glyph · first ~80 chars | the selection, surrounding block for context |
| file / folder | Add file → server picker | folder glyph · `README.md` · `~/dev/northwind · 12 KB` | path (the runtime reads it inside an allowed folder) |
| image | paste into the field (up to 4) | thumbnail · `Image 1` | the picture, re-encoded and at most 1568 px on its long edge |
| page (implicit) | per "Page access" setting: Ask / Always / Never | the Page text switch | URL, title, readable text |

**Ask asks once.** The question appears only when a message would reach the
model with nothing to go on: the first of a chat, with nothing attached, on a
site not yet decided. A follow-up never asks, and the answer is kept per site
until the browser closes. The Page text switch overrides it at any time.

**A page is its URL without an in-page anchor**, so following a link in a table
of contents keeps the chat. A fragment that is a route (`#/…`) is a new page.

**An image is placed in the question.** Pasting puts an `Image 1` chip at the
caret, so "what is in [Image 1], and in [Image 2]?" says which is which. The
chip behaves as one word: it is deleted whole and dragged to another spot.
Clicking or dragging the one in the tray places it again; removing that one
takes its references along and renumbers the rest. In the text it is the words
`[Image 1]`, which is also how the prompt titles the picture.

### Pick mode
Cursor becomes a crosshair; hovered element gets a 2 px amber outline with
corner ticks, a floating mono tag `<selector> · w × h`, the rest of the page is
dimmed; a hint pill explains "Click an element to add it · esc cancel". Click adds
the chip and exits. Element identity = a stable CSS selector (id / classes /
nth-child), generated by the content script.

## 3. Chats, history, notes

- **One active chat + History.** No tabs, no forking. New chat archives the
  current conversation (never destroys). Delete lives in History, with Undo.
- **Switching runtime mid-chat keeps the conversation.** Agent sessions are not
  portable, so the new runtime is given the transcript in its prompt.
- History groups chats **This page → This site → Everywhere**, rows show favicon
  tile, auto-title from the first message, runtime/model glyph + name, message
  count, time (+ host in Everywhere). Searchable. Local-file chats appear with an
  `MD` tile and the path.
- A chat is created on its first message; its title is that message (≤ 60 chars).
- Assistant messages carry a header `AI Skope · <model>`, an optional tool line
  (`Read table.pg-table · 7 rows`, spinner while running), streaming cursor, and
  an error row with **Retry**.
- Every **finished** message carries a meta row — copy, then the timestamp —
  revealed by the hover/focus that used to reveal the timestamp alone, with the
  actions against the message's own alignment edge. A question copies what was
  typed; an answer copies the Markdown the model sent, not the rendered HTML;
  a fenced block carries its own button. Nothing appears mid-turn. The
  confirmation is a glyph swap, not a toast — green stays model status.
- **Copy chat** takes the conversation as Markdown: H1 the chat's auto-title,
  context chips as blockquotes, tool lines left out. It is the one copy that
  raises a toast, because what it took is mostly off-screen.
- **Notes** tab: page-linked notes (favicon, title, URL, time), optional
  highlighted quote (from text selection → **Save note**), body, hover actions
  copy / open source / delete; search; a composer pinned at the bottom.
- Considered and rejected for now: forking a thread to another model. The
  useful kernel — "ask another model about *this* answer", rendered as a second
  answer under the first with "Continue with X" — is a good later addition.

## 4. Model source

```
Source        AI Skope Server (default)            | API keys (direct)
Runtime       Claude Code · Codex · pi/omp/opencode | provider (Anthropic, OpenAI, Google, Ollama)
Model         runtime's models; for pi/omp/opencode a shared provider registry
              (z.ai / GLM 5.3, fireworks.ai / Kimi K2, ollama / qwen3 …),
              falling back to what the agent itself reports when no provider
              in the registry is scoped to that runtime
Effort        Low / Medium / High / Max — per runtime, only via server
```

- **Model chip** (in the composer): runtime glyph · model name / effort
  (`Opus 5.6 / medium`; `auto` when none was chosen and the agent goes by its
  own setting) · status dot (under 440 px, only when something is wrong). An
  alias is shown as the version behind it. The full path lives in the tooltip
  (`pi · z.ai / GLM 5.3 · High · via AI Skope Server`).
- **Switcher** rises from the chip: source segmented control, a server line
  (`localhost:7331 · connected · 5 runtimes · v0.3`), search over every word
  typed (`pi flash`), one chip per runtime to narrow by, the last four models
  used, then a group per runtime and provider whose heading stays in view. Rows
  show a status dot, the model, context size, "text only" where it cannot see
  images, tags (default, on device). Arrow keys and ⏎ work from the search. An
  **Effort** row when the runtime supports it, and **Manage sources →**.
- **Status**: dot ok / degraded / offline; a strip above the composer when
  unusable: "AI Skope Server isn't reachable — retrying in 4s · **Use API keys**"
  (or "<model> is offline — Switch model" in keys mode). Send is disabled.
- pi, omp and opencode are treated as one family because they consume the same
  provider registry; the user picks which of the three executes. They also
  carry their own credentials, so each is asked what it can reach and that
  answer is offered when the registry holds nothing for it — a fresh install
  with no keys still lists models for all three.

### Add a source (three paths)
1. **Runtime on the server** — detected agents with version and path, enable
   switch, "Install guide" for missing ones, custom command (`my-agent --stdio`).
2. **Provider via server** (default) — provider (z.ai, fireworks.ai, OpenRouter,
   Groq, Together, custom OpenAI-compatible), key stored **by the server**,
   "Available to" pi / omp / opencode, key test showing models found.
3. **API key (direct)** — stored in extension storage; calls go straight to the
   provider; no server, no local files.

## 5. Settings — two tiers

**In-pane sheet (quick, no scrolling):** Pages (Page text Ask/Always/Never,
Block this site, Selection toolbar, Right-click menu), Appearance (Theme, Color, Text size), and
one row each into Models & API keys, Folders, Blocked sites & history, Server.

**Full settings page (extension options tab, one tab however it is reached):**
sticky left nav, five sections — **General** (appearance, selection
toolbar, right-click menu, shortcuts as Chrome has them), **Models** (default model and effort, the agents
installed, API keys and which agents use each), **Folders** (keep up to date,
index again, remove, add), **Privacy** (page text, blocked sites, retention),
**Server** (status, address, logs, pairing; how to install it only while it
cannot be reached).

- A setting is saved as it is changed. Only typed values have a button.
- What cannot be undone asks once more, in place: the button becomes "Remove?".
- Rows on both surfaces are one component, so they cannot disagree.
- While the server is away its settings say so, never "none yet".

## 6. Visual system

Direction **"optical instrument"**: cool graphite neutrals with a blue-teal
bias; **amber is reserved for aim** (picked outline, selection tint, chips,
send); teal for focus/links; green/amber/red only for status. Manrope (UI),
IBM Plex Sans (body), IBM Plex Mono (selectors, latency, shortcuts). Radii
6 / 10 / 14. Shadows only on floating things. Motion 120–220 ms, reduced-motion
respected. The reticle is both the app mark and the picker cursor.

Six palettes orthogonal to light/dark: Graphite (default), Nocturne (indigo +
brass), Sage (green-grey + terracotta), Ember (warm charcoal + coral), Arctic
(ice blue + cool amber), Mono (greys + electric blue). Tokens in
`design/tokens/tokens.css`, palettes in `design/tokens/themes.css`, components
in `design/tokens/components.css` (`sk-*` classes). Three theme states must
resolve (bare `:root`, `prefers-color-scheme`, explicit `data-theme`).

## 7. Implementation assumptions for the extension (next wave)

- **Manifest V3.** The split canvas is done by the extension wrapping the tab:
  either Chrome's Side Panel API (simplest, but fixed to Chrome's side-panel
  width rules) or an injected top-level layout where the page lives in the
  content area and the AI Pane is an extension iframe. Decide in wave 2 after a
  spike; the design assumes a resizable pane and full-height layout, which the
  Side Panel API does satisfy.
- A **content script** handles pick mode (hover/outline/tag/selector
  generation), text selection + floating toolbar, and page-text extraction; it
  talks to the pane via `chrome.runtime` messaging.
- **Local pages**: `file://` URLs require the user to enable "Allow access to
  file URLs"; the extension maps the URL to a path the server may already index.
- The pane talks to the server over `http://127.0.0.1:7331` with a pairing
  token; streaming via SSE. No page content leaves the machine unless a direct
  API key is in use or a server-side provider is cloud-hosted — the Page access
  setting governs whether whole-page text is sent at all.
- Extension storage holds: settings, direct API keys, pairing token, palette /
  theme. Chats, notes, folders, server-side keys live in the server's SQLite.

## 8. Open questions

1. Effort levels differ per runtime (Claude Code has Max; pi does not) — the
   server must advertise them per runtime/model.
2. What exactly is **omp** (binary name, JSON output mode)? Treated as a
   pi-family agent in the design; confirm before writing its adapter.
3. Side Panel API vs injected layout (see §7).
4. Should the extension work at all without the server (keys-only mode)? Design
   says yes, as a degraded path.
5. Retention / export format for chats and notes.
