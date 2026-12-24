<script setup lang="ts">
/**
 * The AI Pane. Chrome's side panel is the right half of the split canvas, so
 * this document renders the pane itself: top bar, body, composer, and the
 * overlays that rise from the composer.
 *
 * Notes is built but not finished — page scoping, editing, a real undo, an
 * annotatable quote and a link back to the source page are all missing — so
 * the pane offers no way into it. The store, the component and the server's
 * endpoints all stay; only the entry points are gone. See issue #11.
 */
import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import { connection, initConnection, stopConnection } from "@/stores/connection";
import { loadModels, refreshForRuntimes } from "@/stores/models";
import {
  chat,
  openForCurrentPage,
  newChat,
  addContext,
  send,
  loadPageDecisions,
  rememberPageConsent,
  pageDecision,
  shouldAskAboutPage,
} from "@/stores/chat";
import { ensureAccess, isBlocked, page, refreshActiveTab, watchActiveTab, isRestricted, pickElement, cancelPick, readSelection, syncContentScripts } from "@/stores/page";
import { showToast } from "@/stores/toast";
import { announcement } from "@/stores/announce";
import { escapeHtml } from "@/pane/markdown";
import { copyText } from "@/pane/clipboard";
import type { ContextItem, FileEntry } from "@/api/types";

import TopBar from "./components/TopBar.vue";
import Thread from "./components/Thread.vue";
import Composer, { type PageText } from "./components/Composer.vue";
import ModelSwitcher from "./components/ModelSwitcher.vue";
import LengthMenu from "./components/LengthMenu.vue";
import FilePicker from "./components/FilePicker.vue";
import StatusStrip from "./components/StatusStrip.vue";
import EmptyState from "./components/EmptyState.vue";
import History from "./components/History.vue";
import QuickSettings from "./components/QuickSettings.vue";
import Pairing from "./components/Pairing.vue";
import Icon from "./components/Icon.vue";
import Toast from "./components/Toast.vue";

type Overlay = "none" | "switcher" | "files" | "length";
type Panel = "none" | "history" | "settings";

const overlay = ref<Overlay>("none");
const panel = ref<Panel>("none");
const composer = ref<InstanceType<typeof Composer> | null>(null);
/** True while the pane is asking whether to include the page's text. */
const askingPage = ref(false);

const ready = computed(() => connection.state === "online");

/**
 * The strips and the composer are one block, and its height is what the
 * popovers and the toast stand on. It changes with every line typed and every
 * chip added, so it is measured rather than assumed.
 */
const dock = ref<HTMLElement | null>(null);
const dockHeight = ref(0);
const measureDock = new ResizeObserver(([entry]) => {
  dockHeight.value = Math.round(entry.target.getBoundingClientRect().height);
});
watch(dock, (el, old) => {
  if (old) measureDock.unobserve(old);
  if (el) measureDock.observe(el);
  else dockHeight.value = 0;
});
const paneStyle = computed(() => (dockHeight.value ? { "--dock-h": `${dockHeight.value}px` } : {}));

let unwatchTab: (() => void) | null = null;

/** The page the transcript on screen belongs to. */
let describing = "";

onMounted(async () => {
  await refreshActiveTab();
  describing = page.url;
  void syncContentScripts();
  unwatchTab = watchActiveTab(() => {
    // A new page means a new conversation context; the old one is in History.
    if (!ready.value) return;
    const from = describing;
    const hadTranscript = chat.messages.length > 0;
    describing = page.url;
    void openForCurrentPage().then(() => {
      // Swapping the transcript silently is how the pane ends up answering
      // about a page the user has already left, so say when it happens.
      if (from && page.url && from !== page.url && hadTranscript) {
        showToast(`Now asking about ${escapeHtml(page.title || hostOf(page.url))}`, { icon: "i-reticle" });
      }
    });
  });

  await Promise.all([initConnection(), loadPageDecisions()]);
  if (ready.value) {
    await Promise.all([loadModels(), openForCurrentPage()]);
  }
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  document.addEventListener("visibilitychange", onVisible);
  void drainPending();
});

onUnmounted(() => {
  measureDock.disconnect();
  unwatchTab?.();
  stopConnection();
  chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  document.removeEventListener("visibilitychange", onVisible);
});

/**
 * The default model is chosen in the options page, which is a different
 * document with its own copy of the store. Coming back to the pane is the
 * moment to find out what it decided — otherwise the switcher goes on marking
 * the old row as the default until the panel is closed and opened again.
 *
 * loadModels only adopts a selection when there is none, so this refreshes
 * what is offered without overriding the model the user picked for this
 * session.
 */
function onVisible() {
  if (document.visibilityState === "visible" && ready.value) void loadModels();
}

// Once the connection comes up (or comes back), load what needs the server.
watch(ready, async (isReady) => {
  if (!isReady) return;
  await Promise.all([loadModels(), openForCurrentPage()]);
});

// Enabling or disabling a runtime changes which models can answer. That
// happens in the options page, so the pane only learns of it through the
// runtime.status event behind connection.runtimes.
watch(
  () => connection.runtimes,
  () => void refreshForRuntimes(),
  { deep: true },
);

/**
 * The selection toolbar in the page, and the right-click menu in the worker,
 * both report the user's choice here.
 *
 * Answering matters: the worker has no way to see whether a pane is running,
 * so silence is what makes it queue the action for the next one instead.
 */
function onRuntimeMessage(
  msg: { kind?: string; action?: string; selection?: ContextItem; command?: string },
  sender: chrome.runtime.MessageSender,
  sendResponse: (reply: unknown) => void,
): undefined {
  if (msg?.kind === "skope:command" && msg.command) {
    sendResponse({ received: true });
    void runCommand(msg.command);
    return;
  }
  if (msg?.kind === "skope:selection-bar") {
    const s = connection.settings;
    sendResponse({ show: !!s?.selectionBar && !isBlocked(s.blockedHosts, sender.tab?.url) });
    return;
  }
  if (msg?.kind !== "skope:selection-action" || !msg.selection) return;
  applySelectionAction(msg.action ?? "add", msg.selection, sender.tab?.url);
  sendResponse({ received: true });
  return;
}

function applySelectionAction(action: string, selection: ContextItem, from?: string) {
  if (isBlocked(connection.settings?.blockedHosts, from)) {
    showToast("This site is on your blocked list", { icon: "i-shield" });
    return;
  }
  addContext(selection);
  showToast("Added the selection to context", { icon: "i-select-text" });
  if (action === "ask") composer.value?.focus();
}

/**
 * How long a queued intent is still worth acting on. It is written the instant
 * before the panel is asked to open, so anything older than this outlived the
 * pane it was meant for — chrome.storage.session keeps it until the browser
 * quits, and replaying it would attach this morning's selection to whatever
 * page happens to be open now.
 */
const PENDING_MAX_AGE_MS = 60_000;

const fresh = <T extends { at?: number }>(x: T | undefined): T | undefined =>
  x && Date.now() - (x.at ?? 0) < PENDING_MAX_AGE_MS ? x : undefined;

/** A command or context-menu click may have opened the panel; act on it. */
async function drainPending() {
  const got = await chrome.storage.session.get(["pendingCommand", "pendingAction"]);
  await chrome.storage.session.remove(["pendingCommand", "pendingAction"]);
  const cmd = fresh(got.pendingCommand as { command: string; at?: number } | undefined);
  const action = fresh(got.pendingAction as { action: string; selection: ContextItem; at?: number } | undefined);
  if (action?.selection) applySelectionAction(action.action, action.selection);
  if (cmd) await runCommand(cmd.command);
}

/** A keyboard shortcut, whether it opened the pane or found it open. */
async function runCommand(command: string) {
  if (command === "pick-element") await doPick();
  if (command === "add-selection") await doSelection();
  if (command === "new-chat") await doNewChat();
  if (command === "copy-last-answer") await copyLastAnswer();
}

/** Why the page could not be read, when there is a reason. */
function explainPage(): boolean {
  if (!page.error) return false;
  showToast(escapeHtml(page.error), { icon: "i-alert", ms: 6000 });
  return true;
}

/**
 * The last answer, to the clipboard. It ships without a default key: Chrome
 * allows four suggested shortcuts and the extension already spends them, and
 * ⌘⇧C — the obvious spelling — is the browser's own inspect-element shortcut,
 * which an extension cannot take. It is bound from chrome://extensions/shortcuts.
 */
async function copyLastAnswer() {
  const last = [...chat.messages].reverse().find((m) => m.role === "assistant" && m.text.trim());
  if (!last) {
    showToast("No answer to copy yet", { icon: "i-copy" });
    return;
  }
  if (!(await copyText(last.text))) return;
  // A toast, not the quiet glyph swap: this can fire with the pane freshly
  // opened, where there is no button under the pointer to have changed.
  showToast("Answer copied", { icon: "i-copy" });
}

async function doPick() {
  overlay.value = "none";
  const item = await pickElement();
  if (!item) {
    explainPage(); // silent only when the user pressed Esc
    return;
  }
  addContext(item);
  // The page chose its own ids and class names, so they are text here.
  showToast(`Added <code>${escapeHtml(item.selector ?? "")}</code> to context`, { icon: "i-reticle" });
  composer.value?.focus();
}

async function doSelection() {
  const item = await readSelection();
  if (!item) {
    if (explainPage()) return;
    showToast("Select some text on the page first", { icon: "i-select-text" });
    return;
  }
  addContext(item);
  showToast("Added the selection to context", { icon: "i-select-text" });
  composer.value?.focus();
}

function chooseFile(f: FileEntry) {
  overlay.value = "none";
  addContext({ type: "file", path: f.path, title: `${f.dir} · ${Math.max(1, Math.round(f.size / 1024))} KB` });
  showToast(`Added <code>${escapeHtml(f.name)}</code>`, { icon: "i-folder" });
  composer.value?.focus();
}

async function doNewChat() {
  if (chat.messages.length === 0) return;
  await newChat();
  panel.value = "none";
  showToast("New chat — the last one is in History", { icon: "i-history" });
}

/**
 * Summarising is an explicit request for the whole page, so clicking it is the
 * consent — there is nothing to ask about. It is consent for this page only:
 * nothing in "Summarize this page" says the rest of the site. It still
 * respects "never".
 */
async function summarize() {
  if (connection.settings?.pageAccess === "never") {
    showToast("Page access is set to Never, so the page can't be summarized", { icon: "i-shield" });
    return;
  }
  await refreshActiveTab().catch(() => {});
  chat.draft = "Summarize this page";
  await submitMessage({ includePage: true });
}

/**
 * The composer asks to send. With page access on Ask — the default — a
 * question carrying no context would reach the model with nothing to go on, so
 * the pane asks first rather than sending a request that cannot be answered.
 */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function submitMessage(opts: { includePage?: boolean } = {}) {
  // Settle which page this is before asking about it, so the question — and
  // the consent it records — belong to the page now on screen.
  await refreshActiveTab().catch(() => {});
  const readable = !isRestricted(page.url) && !isBlocked(connection.settings?.blockedHosts);
  if (opts.includePage === undefined && readable && shouldAskAboutPage(connection.settings?.pageAccess ?? "ask")) {
    askingPage.value = true;
    return;
  }
  askingPage.value = false;
  await send(opts);
}

async function answerWithPage() {
  rememberPageConsent(page.url);
  await submitMessage({ includePage: true });
}

async function answerWithoutPage() {
  // Remember the no as well, so the question is asked once per site.
  rememberPageConsent(page.url, false);
  await submitMessage({ includePage: false });
}

// The question is about the page on screen; on another one it is a new question.
watch(() => page.url, () => (askingPage.value = false));

/**
 * Whether this page's text goes with the next question. It used to be decided
 * once, in a strip that then disappeared: nothing showed the answer, and
 * nothing could change it short of the settings.
 */
const pageText = computed<PageText>(() => {
  const s = connection.settings;
  if (s?.pageAccess === "never") {
    return { on: false, locked: true, title: "Page access is set to Never in Settings" };
  }
  if (isBlocked(s?.blockedHosts)) return { on: false, locked: true, title: "This site is on your blocked list" };
  if (!page.url || isRestricted(page.url)) return { on: false, locked: true, title: "This page can't be read" };
  const on = pageDecision(page.url) ?? s?.pageAccess === "always";
  return {
    on,
    locked: false,
    title: on
      ? `Page text goes with your questions on ${hostOf(page.url)}. Click to stop sending it`
      : "Only what you attach is sent. Click to send this page's text too",
  };
});

async function togglePageText() {
  const on = !pageText.value.on;
  // Asked for now, while there is a click to ask from, rather than at Send.
  if (on && !(await ensureAccess())) {
    explainPage();
    return;
  }
  askingPage.value = false;
  rememberPageConsent(page.url, on);
}

/** The switcher and its neighbours give the keyboard back to the field. */
function closeOverlay() {
  overlay.value = "none";
  composer.value?.focus();
}

/** One settings tab: every link into it used to open another. */
async function openOptions(section: string) {
  const base = chrome.runtime.getURL("options.html");
  const url = `${base}#${section}`;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id === undefined) {
    await chrome.tabs.create({ url });
    return;
  }
  await chrome.tabs.update(open.id, { active: true, url });
  await chrome.windows.update(open.windowId, { focused: true });
}

/** Esc closes whatever is on top, including an armed picker. */
function onKeydown(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (page.picking) void cancelPick();
  else if (overlay.value !== "none") closeOverlay();
  else if (panel.value !== "none") panel.value = "none";
}
</script>

<template>
  <div class="sk-pane" :style="paneStyle" @keydown="onKeydown">
    <!-- Unpaired or offline, there is no chat to start, list or configure. -->
    <TopBar
      v-if="ready"
      @new-chat="doNewChat()"
      @history="panel = panel === 'history' ? 'none' : 'history'"
      @settings="panel = panel === 'settings' ? 'none' : 'settings'"
    />

    <template v-if="ready">
      <div class="sk-body">
        <section class="sk-view">
          <Thread v-if="chat.messages.length" />
          <EmptyState
            v-else
            @summarize="summarize()"
            @pick="doPick()"
            @file="overlay = 'files'"
            @select="doSelection()"
          />
        </section>
      </div>

      <div ref="dock" class="sk-dock">
        <StatusStrip @switch-model="overlay = 'switcher'" />

        <div v-if="askingPage" class="sk-strip is-ask" role="status">
          <Icon id="i-shield" />
          <span>Send page text with your questions on {{ hostOf(page.url) }}?</span>
          <button type="button" class="act" @click="answerWithPage()">Include page</button>
          <button type="button" class="act plain" @click="answerWithoutPage()">Without it</button>
        </div>

        <div v-if="chat.error" class="sk-strip is-offline" role="alert">
          <Icon id="i-alert" />
          <span>Not sent: {{ chat.error }}</span>
          <button type="button" class="act" @click="chat.error = ''">Dismiss</button>
        </div>

        <Composer
          ref="composer"
          :page-text="pageText"
          @submit="submitMessage()"
          :switcher-open="overlay === 'switcher'"
          :picker-open="overlay === 'files'"
          :length-open="overlay === 'length'"
          @pick="doPick()"
          @select="doSelection()"
          @files="overlay = overlay === 'files' ? 'none' : 'files'"
          @switcher="overlay = overlay === 'switcher' ? 'none' : 'switcher'"
          @length="overlay = overlay === 'length' ? 'none' : 'length'"
          @page-text="togglePageText()"
        />
      </div>

      <div v-if="overlay !== 'none'" class="sk-scrim" @click="overlay = 'none'" />
      <div v-if="overlay === 'switcher'" class="sk-anchor is-pop">
        <ModelSwitcher @close="closeOverlay()" @manage="openOptions('models')" />
      </div>
      <div v-if="overlay === 'files'" class="sk-anchor is-pop">
        <FilePicker @choose="chooseFile" @close="overlay = 'none'" @manage="openOptions('folders')" />
      </div>
      <div v-if="overlay === 'length'" class="sk-anchor is-pop is-end">
        <LengthMenu @close="closeOverlay()" />
      </div>

      <History v-if="panel === 'history'" @close="panel = 'none'" @new-chat="doNewChat()" />
      <QuickSettings v-if="panel === 'settings'" @close="panel = 'none'" @options="openOptions" />
    </template>

    <Pairing v-else />

    <Toast />
    <span class="sk-sr" role="status">{{ announcement }}</span>
  </div>
</template>
