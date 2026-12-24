<script setup lang="ts">
/**
 * Everything about the message being written: the context tray, the field, the
 * aiming tools, the model chip, and Send. The row underneath says whether the
 * page's text goes along, which is otherwise invisible, and copies the chat.
 * Starting over is the top bar's New chat and only that: a Clear chat here did
 * exactly the same thing under a name that sounded like deleting.
 */
import { ref, computed, nextTick } from "vue";
import { chat, addContext, removeContext, cancel, recallPrevious, recallNext, leaveHistory } from "@/stores/chat";
import { connection } from "@/stores/connection";
import { imageProblem, modelStatus } from "@/stores/models";
import { page } from "@/stores/page";
import { showToast } from "@/stores/toast";
import { CONCISENESS_NORMAL } from "@/stores/storage";
import { lengthStop } from "@/pane/length";
import { copyText } from "@/pane/clipboard";
import { chatMarkdown } from "@/pane/transcript";
import { MAX_IMAGES, pastedImages, readImage } from "@/pane/image";
import { imageNumber, isImage } from "@/pane/refs";
import { atFirstLine, atLastLine } from "@/pane/caret";
import ContextChip from "./ContextChip.vue";
import MessageField from "./MessageField.vue";
import ModelChip from "./ModelChip.vue";
import Icon from "./Icon.vue";

/** Whether the page's text goes with a question, and why if that is settled. */
export interface PageText {
  on: boolean;
  locked: boolean;
  title: string;
}

const props = defineProps<{
  switcherOpen?: boolean;
  pickerOpen?: boolean;
  lengthOpen?: boolean;
  pageText: PageText;
}>();
const emit = defineEmits<{
  (e: "submit"): void;
  (e: "pick"): void;
  (e: "select"): void;
  (e: "files"): void;
  (e: "switcher"): void;
  (e: "length"): void;
  (e: "page-text"): void;
}>();

const field = ref<InstanceType<typeof MessageField> | null>(null);

/** What each reference in the text shows. */
const thumbs = computed(() => chat.tray.filter(isImage).map((c) => c.thumb ?? ""));

const blocked = computed(() => connection.state !== "online" || modelStatus.value === "offline");
const canSend = computed(() => chat.draft.trim().length > 0 && !chat.sending && !blocked.value && !unseen.value);

/** An image the chosen model would never see: said now, not after an answer. */
const unseen = computed(() => (chat.tray.some(isImage) ? imageProblem.value : ""));

/**
 * Answer length, the other half of what the model chip offers: effort is how
 * hard the model thinks, this is how much it says. The choice outlives the
 * message, so anything but Auto is spelled out on the button: an answer cut
 * short by a setting nobody remembers looks like a worse model.
 */
const conciseness = computed(() => connection.settings?.conciseness ?? CONCISENESS_NORMAL);
const lengthLabel = computed(() => lengthStop(conciseness.value).label);
const lengthSet = computed(() => conciseness.value !== CONCISENESS_NORMAL);

const placeholder = computed(() => {
  if (connection.state === "offline") return "Waiting for the server to come back…";
  if (modelStatus.value === "offline") return "Waiting for the model to come back…";
  return "Ask about this page… pick an element, select text or paste an image";
});

/**
 * The whole conversation as Markdown. Chat-level actions live here rather than
 * in the top bar, which holds navigation only. This is the one copy that raises
 * a toast: what it took is mostly off-screen, so nothing else would say so.
 */
async function copyChat() {
  if (chat.messages.length === 0) return;
  if (!(await copyText(chatMarkdown(chat.chat, chat.messages)))) return;
  showToast("Conversation copied", { icon: "i-copy" });
}

function submit() {
  if (canSend.value) emit("submit");
}

function onKeydown(e: KeyboardEvent) {
  if (e.isComposing) return; // Enter is choosing a word, not sending
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submit();
    return;
  }
  if (e.key === "ArrowUp" || e.key === "ArrowDown") void onArrow(e);
}

/**
 * Up and Down walk the sent messages once the caret has nowhere left to go in
 * that direction — a shell's rule, and Claude Code's. See caret.ts for what
 * counts as the first and last line.
 */
async function onArrow(e: KeyboardEvent) {
  const el = field.value;
  if (!el) return;
  // A modifier or a live selection means the user is editing or navigating on
  // purpose; neither is a request for history.
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const caret = el.caret();
  if (!caret.collapsed) return;

  const up = e.key === "ArrowUp";
  const atEdge = up ? atFirstLine(chat.draft, caret.at) : atLastLine(chat.draft, caret.at);
  if (!atEdge) return;

  const recalled = up ? recallPrevious() : recallNext();
  if (recalled === null) return; // nothing to recall: let the caret move

  e.preventDefault();
  chat.draft = recalled;
  await nextTick();
  el.setCaret(recalled.length);
}

/**
 * An image on the clipboard is attached, and referred to where the caret was:
 * "what is in this" is usually already half written. Text pastes as it was.
 */
async function onPaste(e: ClipboardEvent) {
  const images = pastedImages(e.clipboardData);
  if (images.length === 0) return;
  e.preventDefault();
  for (const file of images) {
    if (chat.tray.filter(isImage).length >= MAX_IMAGES) {
      showToast(`A message takes ${MAX_IMAGES} images at most`, { icon: "i-alert" });
      return;
    }
    try {
      addContext(await readImage(file));
      await nextTick(); // the field has to have the picture to show it
      field.value?.place(chat.tray.filter(isImage).length);
    } catch {
      showToast("That image couldn't be read", { icon: "i-alert" });
    }
  }
}

defineExpose({ focus: () => field.value?.focus() });
</script>

<template>
  <form class="sk-composer" autocomplete="off" @submit.prevent="submit()">
    <div v-if="unseen" class="sk-strip is-degraded is-inset" role="status">
      <Icon id="i-alert" />
      <span>{{ unseen }}</span>
      <button type="button" class="act" @click="emit('switcher')">Switch model</button>
    </div>
    <div v-if="chat.tray.length" class="sk-tray">
      <ContextChip
        v-for="(item, i) in chat.tray"
        :key="i"
        :item="item"
        :number="imageNumber(chat.tray, i)"
        removable
        @place="field?.place(imageNumber(chat.tray, i))"
        @remove="removeContext(i)"
      />
    </div>

    <div class="sk-field">
      <!-- Typing is the end of recalling: what is in the field is the draft again. -->
      <MessageField
        ref="field"
        v-model="chat.draft"
        :images="thumbs"
        :placeholder="placeholder"
        :disabled="blocked"
        @typed="leaveHistory()"
        @keydown="onKeydown"
        @paste="onPaste"
      />
      <div class="sk-toolrow">
        <button
          type="button"
          class="sk-iconbtn"
          :aria-pressed="page.picking"
          title="Pick element  ⌘⇧K"
          aria-label="Pick an element from the page"
          @click="emit('pick')"
        >
          <Icon id="i-reticle" />
        </button>
        <button
          type="button"
          class="sk-iconbtn"
          title="Add the selected text  ⌘⇧S"
          aria-label="Add the selected text"
          @click="emit('select')"
        >
          <Icon id="i-select-text" />
        </button>
        <button
          type="button"
          class="sk-iconbtn"
          :aria-pressed="props.pickerOpen"
          title="Add a file from this computer"
          aria-label="Add a file"
          @click="emit('files')"
        >
          <Icon id="i-folder" />
        </button>
        <ModelChip :expanded="props.switcherOpen" @open="emit('switcher')" />
        <button
          type="button"
          class="sk-len"
          :class="{ 'is-set': lengthSet }"
          aria-haspopup="menu"
          :aria-expanded="props.lengthOpen"
          :aria-label="`Answer length: ${lengthLabel}`"
          :title="`Answer length: ${lengthLabel}`"
          @click="emit('length')"
        >
          <Icon id="i-verbosity" /><template v-if="lengthSet">{{ lengthLabel }}</template>
        </button>
        <span class="grow" />
        <button v-if="chat.sending" type="button" class="sk-send is-stop" aria-label="Stop" @click="cancel()">
          <Icon id="i-close" />
        </button>
        <button v-else type="submit" class="sk-send" :disabled="!canSend" aria-label="Send">
          <Icon id="i-send" />
        </button>
      </div>
    </div>

    <div class="sk-hint">
      <button
        type="button"
        class="clear pg"
        role="switch"
        :aria-checked="props.pageText.on"
        :disabled="props.pageText.locked"
        :title="props.pageText.title"
        @click="emit('page-text')"
      >
        <Icon id="i-summarize" size="sm" />Page text {{ props.pageText.on ? "on" : "off" }}
      </button>
      <span class="grow" />
      <button
        type="button"
        class="clear"
        :disabled="chat.messages.length === 0"
        title="Copy the whole conversation as Markdown"
        @click="copyChat()"
      >
        <Icon id="i-copy" size="sm" />Copy chat
      </button>
    </div>
  </form>
</template>
