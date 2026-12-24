/**
 * The conversation: the context tray, the transcript, and the live turn.
 *
 * Streaming appends to a reactive message object, so a delta updates that
 * message's text node and nothing else re-renders.
 */
import { hasRef, imageNumber, isImage, shiftRefs, withoutImage, withoutRefs } from "@/pane/refs";
import { reactive } from "vue";
import { api, connection } from "./connection";
import { models } from "./models";
import { isBlocked, page, pageRef, readPage, refreshActiveTab, siteKey, type PageSnapshot } from "./page";
import { loadSettings } from "./storage";
import { showToast } from "./toast";
import { escapeHtml } from "@/pane/markdown";
import type { Chat, ContextItem, Message, TurnEvent } from "@/api/types";

interface ChatStore {
  chat: Chat | null;
  messages: Message[];
  /** Context attached to the next message, shown as chips in the composer. */
  tray: ContextItem[];
  draft: string;
  /** Whether *this* chat is being answered; another may be, off screen. */
  sending: boolean;
  error: string;
}

export const chat = reactive<ChatStore>({
  chat: null,
  messages: [],
  tray: [],
  draft: "",
  sending: false,
  error: "",
});

/**
 * Turns being answered, by chat. The pane swaps chats whenever the tab does,
 * and an answer takes long enough to go and look at something else: the turn
 * keeps filling its own transcript, and coming back finds it still going. A
 * single flag instead left the next page unable to ask anything, with a Stop
 * button aimed at the wrong chat.
 */
interface LiveTurn {
  messages: Message[];
  abort: AbortController;
}
const live = new Map<string, LiveTurn>();

/** What was attached but not sent, by chat, for the same reason. */
const trays = new Map<string, { items: ContextItem[]; draft: string }>();

/**
 * The page that was on screen when this chat was. Not the chat's own URL: one
 * reopened from History may be about another page altogether, and comparing
 * against that swapped it away again the moment a question was asked in it.
 */
let shownFor = "";

function show(next: Chat, messages: Message[]): void {
  if (chat.chat && chat.chat.id !== next.id) {
    // A draft follows the user from page to page, but one that points at an
    // attached image means nothing without it: that one waits with the image.
    const tied = chat.tray.some(isImage) && hasRef(chat.draft);
    if (chat.tray.length) trays.set(chat.chat.id, { items: chat.tray, draft: tied ? chat.draft : "" });
    else trays.delete(chat.chat.id);
    if (tied) chat.draft = "";
  }
  const turn = live.get(next.id);
  chat.chat = next;
  chat.messages = turn?.messages ?? messages;
  const kept = trays.get(next.id);
  chat.tray = kept?.items ?? [];
  if (kept?.draft) {
    // What was written since keeps its place, after the draft it now joins.
    chat.draft = [kept.draft, chat.draft].filter(Boolean).join("\n");
  }
  trays.delete(next.id);
  chat.sending = !!turn;
  chat.error = "";
  shownFor = page.url;
  leaveHistory();
}

/** Opens the chat for the current page, or starts one if there is none. */
export async function openForCurrentPage(): Promise<void> {
  if (connection.state !== "online") return;
  // Already the chat for this page. Re-opening it would throw away context the
  // user has attached, and any tab event — including clicking into the pane —
  // would land here.
  if (chat.chat && shownFor === page.url) return;
  const existing = await api().chats({ url: page.url, limit: 1 });
  if (existing.length > 0) {
    await openChat(existing[0].id);
    return;
  }
  await newChat();
}

export async function newChat(): Promise<void> {
  const created = await api().createChat({
    url: page.url,
    pageTitle: page.title,
    favicon: page.favicon,
  });
  show(created, []);
}

export async function openChat(id: string): Promise<void> {
  const got = await api().chat(id);
  show(got.chat, got.messages ?? []);
  if (got.running && !live.has(id)) void follow(id);
}

/**
 * Waits out a turn this pane did not start — it was closed and reopened while
 * the agent was working. The stream went with the old pane, but the server
 * finishes the turn regardless, so the answer only has to be fetched.
 */
async function follow(id: string): Promise<void> {
  const here = () => chat.chat?.id === id;
  chat.sending = true;
  chat.messages.push({ id: `pending-${id}`, chatId: id, role: "assistant", text: "", createdAt: Date.now() });
  while (here()) {
    await new Promise((r) => setTimeout(r, 1500));
    if (!here()) return;
    const got = await api().chat(id).catch(() => null);
    if (!got || got.running) continue;
    if (here()) {
      chat.messages = got.messages ?? [];
      chat.sending = false;
    }
    return;
  }
}

/**
 * Walking back through what has been sent, the way a shell's history or Claude
 * Code's prompt does.
 *
 * recall.at counts back from the newest message — 0 is the last thing sent —
 * and null means the user is writing rather than recalling. recall.draft holds
 * whatever they had in the field when they stepped into history, so stepping
 * back out returns it rather than the empty string.
 *
 * Nothing is stored separately: the messages are the history. Only the text
 * comes back, not the context that went with it — the tray is what the next
 * message is aimed at, and silently re-aiming it would be a surprise.
 */
const recall: { at: number | null; draft: string } = { at: null, draft: "" };

/** This chat's own turns, oldest first, without the images that went along. */
function sentTexts(): string[] {
  return chat.messages.filter((m) => m.role === "user").map((m) => withoutRefs(m.text));
}

/**
 * One step back through the sent messages. Returns the text to put in the
 * field, or null when there is nothing to recall and the caret should move
 * as it normally would.
 */
export function recallPrevious(): string | null {
  const sent = sentTexts();
  if (sent.length === 0) return null;
  if (recall.at === null) {
    recall.draft = chat.draft;
    recall.at = 0;
  } else if (recall.at < sent.length - 1) {
    recall.at += 1;
  }
  // At the oldest entry this returns the same text again, which is the point:
  // the key is still consumed, so the caret does not jump away from it.
  return sent[sent.length - 1 - recall.at];
}

/**
 * One step forward. Stepping past the newest entry returns the draft that was
 * being written when history was entered — which may be the empty string, and
 * so is not the same as null.
 */
export function recallNext(): string | null {
  if (recall.at === null) return null;
  const sent = sentTexts();
  if (recall.at === 0 || sent.length === 0) {
    recall.at = null;
    return recall.draft;
  }
  recall.at -= 1;
  return sent[sent.length - 1 - recall.at];
}

/**
 * Back to writing. Called when the user types, and after sending, so the next
 * step back reaches the message that was just sent rather than resuming from
 * wherever the cursor had wandered to.
 */
export function leaveHistory(): void {
  recall.at = null;
  recall.draft = "";
}

export function addContext(item: ContextItem): void {
  chat.tray.push(item);
}

export function removeContext(index: number): void {
  const [gone] = chat.tray.slice(index, index + 1);
  if (gone && isImage(gone)) {
    const n = imageNumber(chat.tray, index);
    chat.draft = withoutImage(chat.draft, n);
    recall.draft = withoutImage(recall.draft, n);
  }
  chat.tray.splice(index, 1);
}

/** How a message should treat the page's text. */
export interface SendOptions {
  /** Include the page's readable text with this message. */
  includePage?: boolean;
  /** Send this message again, leaving what is in the composer alone. */
  again?: Message;
}

/** Sends the draft and streams the answer into the transcript. */
export async function send(opts: SendOptions = {}): Promise<void> {
  const text = (opts.again?.text ?? chat.draft).trim();
  if (!text || chat.sending) return;

  // Held before anything can reset the tray below.
  const context = opts.again ? (opts.again.context ?? []) : chat.tray.slice();

  // Re-read which page is on screen rather than trusting the last tab event to
  // have arrived. A missed event is invisible, and its symptom is an answer
  // confidently about the previous page.
  await refreshActiveTab().catch(() => {});
  if (chat.chat && page.url && shownFor !== page.url) {
    // The page moved on. A fresh chat is not only the design's rule — the
    // agent session behind the old chat still holds the old page's text, and
    // the agent would answer from that rather than say it cannot tell.
    if (!opts.again) chat.tray = []; // it goes with this message, not back to the old chat
    await openForCurrentPage();
  }
  if (!chat.chat) await newChat();
  const chatId = chat.chat!.id;

  // The page's text is only read when the user has allowed it — always, or
  // for this message. "Never" means never, whatever was asked for.
  const settings = await loadSettings();
  let read: PageSnapshot | null = null;
  const blocked = isBlocked(settings.blockedHosts);
  const wantsPage =
    !blocked &&
    settings.pageAccess !== "never" &&
    (opts.includePage ?? pageDecision(page.url) ?? settings.pageAccess === "always");
  if (wantsPage && page.url) {
    read = await readPage().catch(() => null);
    // Someone who chose to include the page would otherwise read an answer
    // that never saw it as one that had.
    if (!read) showToast(`Sent without the page: ${escapeHtml(page.error || "it had no text to read")}`, { icon: "i-alert", ms: 6000 });
  }
  const messages = chat.messages;
  messages.push({
    id: `local-${Date.now()}`,
    chatId,
    role: "user",
    text,
    createdAt: Date.now(),
    context,
  });
  const assistant = reactive<Message>({
    id: `pending-${Date.now()}`,
    chatId,
    role: "assistant",
    text: "",
    tools: [],
    createdAt: Date.now(),
    model: models.selection?.model,
  });
  messages.push(assistant);

  if (!opts.again) {
    chat.draft = "";
    chat.tray = [];
  }
  chat.sending = true;
  leaveHistory();
  chat.error = "";
  const abort = new AbortController();
  live.set(chatId, { messages, abort });
  let started = false;

  try {
    for await (const ev of api().send(
      chatId,
      {
        text,
        // A blocked site is not named to the model either.
        page: blocked ? undefined : pageRef(read),
        context,
        model: models.selection ?? undefined,
        conciseness: settings.conciseness,
      },
      abort.signal,
    )) {
      started = true;
      applyTurnEvent(assistant, ev);
    }
  } catch (err) {
    if (!abort.signal.aborted) assistant.error = err instanceof Error ? err.message : String(err);
  } finally {
    live.delete(chatId);
    // A tool cannot outlive the turn that called it, so no row is left
    // spinning — whatever the agent did or did not report about its end.
    for (const tool of assistant.tools ?? []) {
      if (tool.state === "running") tool.state = "done";
    }
    if (chat.chat?.id === chatId) {
      chat.sending = false;
      if (started || !assistant.error) {
        // The server owns the transcript; re-read it so ids and usage are exact.
        void refresh();
      } else {
        void giveBack(messages, text, context, assistant.error);
      }
    }
  }
}

/**
 * The server refused the message outright. It may still have recorded it — a
 * runtime that would not start is a turn that failed — and then the transcript
 * says so. If it did not, the question goes back in the field with what was
 * attached to it: re-reading the transcript used to erase both.
 */
async function giveBack(sent: Message[], text: string, context: ContextItem[], error: string): Promise<void> {
  const id = chat.chat?.id;
  const recorded = sent.filter((m) => !isLocal(m)).length;
  const got = id ? await api().chat(id).catch(() => null) : null;
  if (!got || chat.chat?.id !== id || chat.sending) return;
  chat.messages = got.messages ?? [];
  if (chat.messages.length > recorded) return;
  // A draft begun since stays, its references moved past the images put back.
  chat.draft = chat.draft ? shiftRefs(chat.draft, context.filter(isImage).length) : text;
  chat.tray = [...context, ...chat.tray];
  chat.error = error;
}

/** A message only this pane has: the server never confirmed it. */
const isLocal = (m: Message): boolean => /^(local|pending)-/.test(m.id);

/**
 * One event from the turn, folded into the message being built. Exported for
 * the tests: the tool-row merge below is the behaviour that was wrong, and it
 * is not reachable through send() without a server.
 */
export function applyTurnEvent(assistant: Message, ev: TurnEvent): void {
  switch (ev.event) {
    case "turn.start":
      if (ev.messageId) assistant.id = ev.messageId;
      if (ev.model) assistant.model = ev.model;
      break;
    case "text.delta":
      if (ev.text) assistant.text += ev.text;
      break;
    case "tool": {
      const tool = ev.tool;
      if (!tool) break;
      const list = assistant.tools ?? (assistant.tools = []);
      // The same rule the server's appendTool follows, because the pane draws
      // the turn from the stream and only re-reads the transcript afterwards:
      // the call's own id when both sides have one, else name and target.
      const row = list.find((t) =>
        tool.id && t.id ? t.id === tool.id : t.name === tool.name && t.target === tool.target && t.state === "running",
      );
      // A later frame fills in what an earlier one did not know, and never
      // blanks what it does: the start names the tool before the arguments
      // have finished arriving, and the end carries the target.
      if (row) {
        row.state = tool.state;
        if (tool.name && tool.name !== "tool") row.name = tool.name;
        if (tool.target) row.target = tool.target;
        if (tool.detail) row.detail = tool.detail;
      } else {
        list.push({ ...tool });
      }
      break;
    }
    case "usage":
      if (ev.usage) assistant.usage = ev.usage;
      break;
    case "error":
      assistant.error = ev.message ?? "The runtime reported an error.";
      break;
  }
}

/** How long a stopped turn gets to close its own stream. */
const CANCEL_GRACE_MS = 4000;

/**
 * Stops the running turn. The stream is left to end by itself: the server
 * closes it once what was said so far is stored. Cutting it from this side
 * re-read the transcript before that, and the half-answer on screen vanished.
 */
export async function cancel(): Promise<void> {
  const id = chat.chat?.id;
  if (!id) return;
  const turn = live.get(id);
  try {
    await api().cancelChat(id);
    if (turn) setTimeout(() => live.get(id) === turn && turn.abort.abort(), CANCEL_GRACE_MS);
  } catch {
    turn?.abort.abort(); // no server to end it
  }
}

/** Re-reads the transcript from the server. */
export async function refresh(): Promise<void> {
  const id = chat.chat?.id;
  if (!id) return;
  try {
    const got = await api().chat(id);
    if (chat.chat?.id !== id || live.has(id)) return; // the pane moved on
    chat.chat = got.chat;
    chat.messages = got.messages ?? [];
  } catch {
    /* keep what is on screen if the refresh fails */
  }
}

/**
 * What the user decided about page text, by site — including a no. It was kept
 * by page, so the switch went back to off at the next article and the pane
 * asked again. A site is also what Chrome's own permission covers.
 *
 * Kept for as long as the browser is open: closing the pane is not taking the
 * answer back.
 */
const decisions = reactive<Record<string, boolean>>({});
const DECISIONS_KEY = "pageDecisions";

export async function loadPageDecisions(): Promise<void> {
  const got = await chrome.storage.session.get(DECISIONS_KEY).catch(() => ({}) as Record<string, unknown>);
  Object.assign(decisions, got[DECISIONS_KEY]);
  // Every window has its own pane, and an answer given in one holds in all.
  chrome.storage.session.onChanged.addListener((changes) => {
    Object.assign(decisions, changes[DECISIONS_KEY]?.newValue);
  });
}

export function rememberPageConsent(url: string, allowed = true): void {
  if (!url) return;
  decisions[siteKey(url)] = allowed;
  void globalThis.chrome?.storage?.session?.set({ [DECISIONS_KEY]: { ...decisions } });
}

/** Yes, no, or undefined when the user has not been asked about this site. */
export function pageDecision(url: string): boolean | undefined {
  return decisions[siteKey(url)];
}

/**
 * Whether to ask about the page's text before sending.
 *
 * The question exists for one case: a message that would reach the model with
 * nothing to go on. Something attached to it is something to go on, and so is
 * everything already said — a follow-up to a question about a picked element
 * is about that element, not a fresh request to share the page.
 */
export function shouldAskAboutPage(access: "ask" | "always" | "never"): boolean {
  return (
    access === "ask" &&
    !!page.url &&
    pageDecision(page.url) === undefined &&
    chat.tray.length === 0 &&
    !chat.messages.some((m) => m.role === "user")
  );
}

/** Asks the last question again after a failure. */
export async function retryLast(): Promise<void> {
  const at = chat.messages.map((m) => m.role).lastIndexOf("user");
  const last = chat.messages[at];
  if (!last || chat.sending) return;
  // A question the server never got is replaced rather than asked twice.
  if (isLocal(last)) chat.messages.splice(at);
  await send({ again: last });
}
