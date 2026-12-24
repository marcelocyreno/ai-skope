/**
 * The tab the pane is looking at, and the bridge to its content script.
 *
 * The extension asks for no host permission at install time. The first time
 * the user aims at a page, chrome.permissions.request runs from their click —
 * which is what the design's "Page access: Ask" means in practice.
 */
import { reactive } from "vue";
import { loadSettings } from "./storage";
import type { ContextItem, PageRef } from "@/api/types";

export interface PageState {
  tabId: number | null;
  url: string;
  title: string;
  favicon: string;
  /** True while the picker is armed in the page. */
  picking: boolean;
  selecting: boolean;
  error: string;
}

export const page = reactive<PageState>({
  tabId: null,
  url: "",
  title: "",
  favicon: "",
  picking: false,
  selecting: false,
  error: "",
});

/**
 * The URL that says which page this is, without the part that only says where
 * on it the reader has got to. Following a link in a table of contents is not
 * leaving the page: counted as one, it swapped the transcript away and asked
 * for the page's text all over again. A fragment that is a route — `#/inbox`,
 * `#!/inbox` — does name a different page, and stays.
 */
export function pageKey(url: string): string {
  const at = url.indexOf("#");
  if (at < 0 || /^#!?\//.test(url.slice(at))) return url;
  return url.slice(0, at);
}

/** The site a page is on; for a file, which has none, the file itself. */
export function siteKey(url: string): string {
  try {
    const { protocol, origin } = new URL(url);
    if (protocol === "http:" || protocol === "https:") return origin;
  } catch {
    /* not a URL: itself */
  }
  return pageKey(url);
}

/** A page as it was at the moment it was read. */
export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
}

export function pageRef(read?: PageSnapshot | null): PageRef {
  // Prefer what the content script saw over what the tab list said: they only
  // differ when the page moved underneath us, and then the text is the truth.
  return {
    url: pageKey(read?.url || page.url),
    title: read?.title || page.title,
    favicon: page.favicon,
    text: read?.text,
  };
}

/**
 * A page we must never read, per the user's blocked-site list. An entry covers
 * its subdomains: someone who blocks example.com does not expect
 * mail.example.com to be read.
 */
export function isBlocked(blocked: string[] | undefined, url = page.url): boolean {
  if (!url || !blocked?.length) return false;
  try {
    const { host, hostname } = new URL(url);
    return blocked.map(blockableHost).some((b) => b && (host === b || hostname === b || hostname.endsWith(`.${b}`)));
  } catch {
    return false;
  }
}

/** What a person types or pastes as "a site", reduced to its host. */
export function blockableHost(typed: string): string {
  const v = typed.trim().toLowerCase().replace(/^\*\./, "");
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(v) ? v : `https://${v}`).host;
  } catch {
    return "";
  }
}

/** Pages no extension can read, and pages there is nothing to read on. */
export function isRestricted(url: string): boolean {
  return /^(chrome|edge|brave|opera|vivaldi|about|devtools|chrome-extension|view-source):/i.test(url) ||
    url.startsWith("https://chrome.google.com/webstore") ||
    url.startsWith("https://chromewebstore.google.com");
}

/**
 * The window this pane belongs to.
 *
 * A side panel is per-window, so the tab it describes has to come from its own
 * window. `lastFocusedWindow` is not that: with a second window open — or a
 * detached devtools window — it resolves somewhere else entirely, and the pane
 * then answers about a page the user cannot even see.
 */
let ownWindowId: number | null = null;

/** The last tab with real content the pane saw, for when the pane is itself
 *  the active tab (the options page and the tests run it that way). */
let lastContentTabId: number | null = null;

async function paneWindowId(): Promise<number | null> {
  if (ownWindowId != null) return ownWindowId;
  try {
    const win = await chrome.windows.getCurrent();
    if (win?.id != null) ownWindowId = win.id;
  } catch {
    /* fall back to the last focused window below */
  }
  return ownWindowId;
}

/** A tab, reduced to what choosing between them needs. */
export interface TabLike {
  id?: number;
  url?: string;
  active?: boolean;
}

/**
 * Picks the tab the pane should describe.
 *
 * The active one, unless that is the pane itself — the options page and the
 * tests run the pane as a tab. Then the right answer is the content tab the
 * user last looked at, not whichever happens to sit last in the strip.
 */
export function chooseTab<T extends TabLike>(tabs: T[], lastSeenId: number | null): T | null {
  // A new blank tab is not a page the user wants asked about, and neither is
  // the pane itself: switching to either would abandon the page they left.
  const usable = tabs.filter((t) => t.id != null && t.url && !isRestricted(t.url));
  return (
    usable.find((t) => t.active) ??
    usable.find((t) => t.id === lastSeenId) ??
    usable[usable.length - 1] ??
    null
  );
}

async function resolveTab(): Promise<chrome.tabs.Tab | null> {
  const id = await paneWindowId();
  const inWindow = await chrome.tabs.query(id != null ? { windowId: id } : { lastFocusedWindow: true });
  return chooseTab(inWindow, lastContentTabId);
}

/**
 * Re-reads which page is on screen.
 *
 * Cheap enough (one tabs.query) to call before every question rather than
 * trusting the last event to have arrived: a missed event is invisible, and
 * the symptom is an answer that is confidently about the previous page.
 */
export async function refreshActiveTab(): Promise<void> {
  const tab = await resolveTab();
  if (!tab?.id) {
    page.tabId = null;
    return;
  }
  page.tabId = tab.id;
  lastContentTabId = tab.id;
  page.url = pageKey(tab.url ?? "");
  page.title = tab.title ?? "";
  page.favicon = tab.favIconUrl ?? "";
}

/**
 * Watches for page changes so the pane always describes what is on screen.
 *
 * Four things can change it: another tab is selected, the tab navigates (this
 * covers single-page apps too — tabs.onUpdated reports a pushState as a URL
 * change), the described tab closes, or the window regains focus after the
 * user was elsewhere.
 */
export function watchActiveTab(onChange: () => void): () => void {
  const recheck = () => void refreshActiveTab().then(onChange);
  const activated = (info: chrome.tabs.TabActiveInfo) => {
    // Remember the tab the event named, not whatever is active by the time a
    // query comes back: activating two tabs in quick succession would
    // otherwise resolve both queries against the last one.
    void chrome.tabs
      .get(info.tabId)
      .then((t) => {
        if (t?.url && !isRestricted(t.url)) lastContentTabId = info.tabId;
      })
      .catch(() => {})
      .finally(recheck);
  };
  const updated = (id: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
    if (!info.url && !info.title) return;
    // A link opened in a new tab activates while it is still blank and only
    // then navigates, so the URL arrives on a tab that is not yet the one
    // being described. Watching only the described tab misses it entirely —
    // which leaves the pane answering about the page the user just left.
    if (tab.active && tab.url && !isRestricted(tab.url)) lastContentTabId = id;
    if (id === page.tabId || tab.active) recheck();
  };
  const removed = (id: number) => {
    if (id === page.tabId) recheck();
  };
  const focused = (id: number) => {
    if (id !== chrome.windows.WINDOW_ID_NONE) recheck();
  };
  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  chrome.windows.onFocusChanged.addListener(focused);
  return () => {
    chrome.tabs.onActivated.removeListener(activated);
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
    chrome.windows.onFocusChanged.removeListener(focused);
  };
}

/**
 * Asks for access to this origin, from the user's click. When the answer is
 * no, page.error says why: a button that does nothing looks broken.
 */
export async function ensureAccess(): Promise<boolean> {
  page.error = "";
  if (!page.url || isRestricted(page.url)) {
    page.error = "Chrome doesn't let extensions read this page";
    return false;
  }
  if (isBlocked((await loadSettings()).blockedHosts)) {
    page.error = "This site is on your blocked list";
    return false;
  }
  const { protocol, host } = new URL(page.url);
  // A file has no origin to speak of ("null"), and a permission alone does not
  // open it: Chrome keeps local files behind a switch only the user can flip.
  if (protocol === "file:" && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    page.error = 'Turn on "Allow access to file URLs" for AI Skope in chrome://extensions';
    return false;
  }
  const origin = protocol === "file:" ? "file:///*" : `${protocol}//${host}/*`;
  if (await chrome.permissions.contains({ origins: [origin] })) {
    await enableOnSite(origin);
    return true;
  }
  try {
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (granted) await enableOnSite(origin);
    else page.error = "AI Skope wasn't given access to this site";
    return granted;
  } catch {
    // Chrome only shows the prompt for a click in the pane, so a keyboard
    // shortcut on a site never allowed before ends up here.
    page.error = "Click the button in the pane once to allow this site";
    return false;
  }
}

/**
 * Selecting text has to work without the user asking for it first — the design
 * shows the toolbar appearing on any drag-select. That means the content
 * script must already be in the page, so once a site is allowed it is
 * registered there permanently rather than injected per action.
 */
async function enableOnSite(origin: string): Promise<void> {
  await registerContentScript(origin);
  // A registration only affects future loads, so the page already on screen
  // gets the script injected now — otherwise the first drag-select after
  // granting access would do nothing.
  if (page.tabId != null) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: page.tabId }, files: ["content.js"] });
    } catch {
      /* the tab may have navigated; the registration covers the next load */
    }
  }
}

async function registerContentScript(origin: string): Promise<void> {
  const id = `skope-${origin}`;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (existing.length > 0) return;
    await chrome.scripting.registerContentScripts([
      {
        id,
        js: ["content.js"],
        matches: [origin],
        runAt: "document_idle",
        persistAcrossSessions: true,
      },
    ]);
  } catch {
    // Registration is an optimisation: picking still works by injecting on
    // demand, so a failure here must not stop the user.
  }
}

/**
 * Re-registers on every allowed origin at start-up, so a site allowed in an
 * earlier session still shows the selection toolbar.
 */
export async function syncContentScripts(): Promise<void> {
  try {
    const perms = await chrome.permissions.getAll();
    for (const origin of perms.origins ?? []) {
      // A granted origin can be a specific site or a broad pattern such as
      // <all_urls>; both are worth registering on.
      if (origin.startsWith("http") || origin === "<all_urls>" || origin.startsWith("*://")) {
        await registerContentScript(origin === "<all_urls>" ? "*://*/*" : origin);
      }
    }
  } catch {
    /* nothing to sync */
  }
}

/** Injects the content script, then sends it a command and awaits the reply. */
async function callContent<T>(message: unknown): Promise<T | null> {
  if (page.tabId == null) return null;
  try {
    await chrome.scripting.executeScript({ target: { tabId: page.tabId }, files: ["content.js"] });
  } catch (err) {
    page.error = err instanceof Error ? err.message : String(err);
    return null;
  }
  try {
    return (await chrome.tabs.sendMessage(page.tabId, message)) as T;
  } catch {
    return null;
  }
}

/** Arms the element picker; resolves with the chip when the user clicks one. */
export async function pickElement(): Promise<ContextItem | null> {
  if (!(await ensureAccess())) return null;
  page.picking = true;
  try {
    const got = await callContent<ContextItem | null>({ kind: "skope:pick" });
    return got ?? null;
  } finally {
    page.picking = false;
  }
}

export async function cancelPick(): Promise<void> {
  page.picking = false;
  if (page.tabId != null) {
    try {
      await chrome.tabs.sendMessage(page.tabId, { kind: "skope:cancel" });
    } catch {
      /* the page may have navigated away; nothing to cancel */
    }
  }
}

/** Reads whatever the user has selected on the page right now. */
export async function readSelection(): Promise<ContextItem | null> {
  if (!(await ensureAccess())) return null;
  return callContent<ContextItem | null>({ kind: "skope:selection" });
}

/** Extracts the page's readable text, for "send page content". */
export async function readPage(): Promise<PageSnapshot | null> {
  if (!(await ensureAccess())) return null;
  const out = await callContent<PageSnapshot | null>({ kind: "skope:pagetext" });
  return out?.text ? out : null;
}
