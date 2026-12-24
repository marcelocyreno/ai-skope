/**
 * Turns that outlive the screen they were started from, and the question about
 * the page's text. Both were decided by state the pane held for "the" chat,
 * when it shows a different one every time the tab changes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextItem, Message, SendRequest, TurnEvent } from "@/api/types";

interface Turn {
  push: (ev: TurnEvent) => void;
  end: () => void;
}
const server = vi.hoisted(() => ({
  chats: {} as Record<string, { url: string; messages: Message[]; running?: boolean }>,
  turns: {} as Record<string, Turn>,
  sent: [] as SendRequest[],
  cancelled: [] as string[],
  refuse: "",
}));
const page = vi.hoisted(() => ({ url: "https://a.test", title: "", favicon: "", error: "" }));
const settings = vi.hoisted(() => ({ pageAccess: "ask", conciseness: 4, blockedHosts: [] as string[] }));

vi.mock("@/stores/connection", () => ({
  connection: { state: "online" },
  api: () => ({
    chats: async ({ url }: { url: string }) =>
      Object.entries(server.chats).filter(([, c]) => c.url === url).map(([id, c]) => ({ id, url: c.url })),
    createChat: async ({ url }: { url: string }) => {
      const id = `c${Object.keys(server.chats).length + 1}`;
      server.chats[id] = { url, messages: [] };
      return { id, url };
    },
    chat: async (id: string) => ({
      chat: { id, url: server.chats[id].url },
      messages: server.chats[id].messages.slice(),
      running: !!server.chats[id].running,
    }),
    cancelChat: async (id: string) => void server.cancelled.push(id),
    send: async function* (id: string, req: SendRequest) {
      server.sent.push(req);
      if (server.refuse) throw new Error(server.refuse);
      server.chats[id].messages.push({ id: `u${server.sent.length}`, chatId: id, role: "user", text: req.text, createdAt: 0, context: req.context });
      const queue: (TurnEvent | null)[] = [];
      let wake = () => {};
      const put = (ev: TurnEvent | null) => { queue.push(ev); wake(); };
      server.turns[id] = { push: put, end: () => put(null) };
      let text = "";
      for (;;) {
        while (!queue.length) await new Promise<void>((r) => (wake = r));
        const ev = queue.shift()!;
        if (!ev) break;
        text += ev.text ?? "";
        yield ev;
      }
      server.chats[id].messages.push({ id: `a${server.sent.length}`, chatId: id, role: "assistant", text, createdAt: 0 });
    },
  }),
}));
vi.mock("@/stores/models", () => ({ models: { selection: null } }));
vi.mock("@/stores/page", () => ({
  page,
  pageKey: (u: string) => u,
  siteKey: (u: string) => new URL(u).origin,
  isBlocked: (list: string[]) => list.includes(new URL(page.url).host),
  pageRef: (read: unknown) => ({ url: page.url, title: "", text: read ? "PAGE TEXT" : undefined }),
  readPage: async () => ({ url: page.url, title: "", text: "PAGE TEXT" }),
  refreshActiveTab: async () => {},
}));
vi.mock("@/stores/storage", () => ({ loadSettings: async () => settings }));

const { chat, send, cancel, retryLast, openChat, openForCurrentPage, newChat, addContext, removeContext, rememberPageConsent, shouldAskAboutPage } =
  await import("@/stores/chat");

const settle = () => new Promise((r) => setTimeout(r, 5));
const ask = async (text: string) => {
  chat.draft = text;
  const done = send();
  await settle();
  return done;
};
const element: ContextItem = { type: "element", selector: "table.x" };
const start = () => ({ event: "turn.start", messageId: "a" }) as TurnEvent;
const delta = (text: string) => ({ event: "text.delta", text }) as TurnEvent;

let n = 0;
beforeEach(async () => {
  server.chats = {};
  server.turns = {};
  server.sent = [];
  server.cancelled = [];
  server.refuse = "";
  settings.pageAccess = "ask";
  settings.blockedHosts = [];
  chat.chat = null;
  chat.tray = [];
  chat.draft = "";
  page.url = `https://page${++n}.test`;
  await openForCurrentPage();
});

/** Asks without waiting for the turn: it ends when the test says so. */
const begin = async (text: string) => {
  void ask(text);
  await settle();
  await settle();
};

describe("an answer still coming when the tab changes", () => {
  it("does not hold up the next page, and is there on the way back", async () => {
    const first = page.url;
    await begin("one");
    server.turns.c1.push(start());
    server.turns.c1.push(delta("half"));
    await settle();

    page.url = "https://elsewhere.test";
    await openForCurrentPage();
    expect(chat.messages).toHaveLength(0);
    expect(chat.sending).toBe(false);

    server.turns.c1.push(delta(" and half"));
    await settle();
    expect(chat.messages).toHaveLength(0);

    page.url = first;
    await openForCurrentPage();
    expect(chat.sending).toBe(true);
    expect(chat.messages.at(-1)?.text).toBe("half and half");

    server.turns.c1.end();
    await settle();
    expect(chat.sending).toBe(false);
  });

  it("stops the turn on screen, and lets the server end the stream", async () => {
    await begin("one");
    server.turns.c1.push(delta("half"));
    await cancel();
    expect(server.cancelled).toEqual(["c1"]);
    server.turns.c1.end();
    await settle();
    // Re-reading the transcript early used to lose what had been said.
    expect(chat.messages.at(-1)?.text).toBe("half");
  });
});

it("keeps what was attached for the page it was attached on", async () => {
  const first = page.url;
  addContext(element);
  page.url = "https://elsewhere.test";
  await openForCurrentPage();
  expect(chat.tray).toEqual([]);
  page.url = first;
  await openForCurrentPage();
  expect(chat.tray).toEqual([element]);
});

it("continues a chat opened from History instead of leaving it", async () => {
  server.chats.old = { url: "https://long-ago.test", messages: [] };
  await openChat("old");
  await begin("go on");
  expect(chat.chat?.id).toBe("old");
  server.turns.old.end();
});

describe("a message the server refuses", () => {
  it("goes back in the field, with its context and the reason", async () => {
    server.refuse = "Too many messages";
    addContext(element);
    await ask("one");
    await settle();
    expect(chat.draft).toBe("one");
    expect(chat.tray).toEqual([element]);
    expect(chat.messages).toEqual([]);
    expect(chat.error).toBe("Too many messages");
  });

  it("is retried without touching what is being written", async () => {
    server.chats.c1.messages = [
      { id: "u0", chatId: "c1", role: "user", text: "one", createdAt: 0, context: [element] },
      { id: "a0", chatId: "c1", role: "assistant", text: "", error: "boom", createdAt: 0 },
    ];
    await openChat("c1");
    chat.draft = "something new";
    void retryLast();
    await settle();
    expect(server.sent[0]).toMatchObject({ text: "one", context: [element] });
    expect(chat.draft).toBe("something new");
    server.turns.c1.end();
  });
});

describe("asking about the page's text", () => {
  it("asks for the first question with nothing to go on", () => {
    expect(shouldAskAboutPage("ask")).toBe(true);
    expect(shouldAskAboutPage("always")).toBe(false);
    expect(shouldAskAboutPage("never")).toBe(false);
  });

  it("does not ask when something is attached, or on the question after", async () => {
    addContext(element);
    expect(shouldAskAboutPage("ask")).toBe(false);
    await begin("what is this table?");
    server.turns.c1.end();
    await settle();
    expect(chat.tray).toEqual([]);
    expect(shouldAskAboutPage("ask")).toBe(false);
    // And the page stays out of it: nobody said it could go.
    await begin("and the second row?");
    expect(server.sent[1].page?.text).toBeUndefined();
    server.turns.c1.end();
  });

  it("remembers the answer for a new chat on the same page", async () => {
    rememberPageConsent(page.url, true);
    await newChat();
    expect(shouldAskAboutPage("ask")).toBe(false);
    await begin("one");
    expect(server.sent[0].page?.text).toBe("PAGE TEXT");
    server.turns[chat.chat!.id].end();
  });

  it("lets a page be left out even when access is Always", async () => {
    settings.pageAccess = "always";
    rememberPageConsent(page.url, false);
    await begin("one");
    expect(server.sent[0].page?.text).toBeUndefined();
    server.turns.c1.end();
  });

  it("says nothing at all about a blocked site", async () => {
    settings.pageAccess = "always";
    settings.blockedHosts = [new URL(page.url).host];
    await begin("one");
    expect(server.sent[0].page).toBeUndefined();
    server.turns.c1.end();
  });
});

describe("an image the text points at", () => {
  const image = (thumb: string): ContextItem => ({ type: "image", data: "x", thumb });

  it("waits with its text on the page it was pasted for", async () => {
    const first = page.url;
    addContext(image("a"));
    chat.draft = "what is [Image 1]?";
    page.url = "https://elsewhere.test";
    await openForCurrentPage();
    expect(chat.draft).toBe("");
    page.url = first;
    await openForCurrentPage();
    expect(chat.draft).toBe("what is [Image 1]?");
    expect(chat.tray).toHaveLength(1);
  });

  it("goes from the text when it is removed", () => {
    addContext(image("a"));
    addContext(element);
    addContext(image("b"));
    chat.draft = "[Image 1] or [Image 2]?";
    removeContext(0);
    expect(chat.draft).toBe("or [Image 1]?");
  });
});
