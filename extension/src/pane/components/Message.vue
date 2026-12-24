<script setup lang="ts">
/**
 * One turn in the transcript. User messages are bubbles on the right with
 * their context above; the assistant reads as a transcript, not a bubble.
 *
 * Under each finished message sits a meta row — the copy action, then the
 * timestamp — revealed by the same :hover / :focus-within the timestamp
 * already used. Fenced blocks inside an answer carry their own button.
 */
import { computed, onBeforeUnmount, ref } from "vue";
import type { Message, ToolRecord } from "@/api/types";
import { renderMarkdown, renderPlain, withCursor } from "@/pane/markdown";
import { imageNumber, isImage, splitRefs } from "@/pane/refs";
import { copyText } from "@/pane/clipboard";
import { shortModelLabel } from "@/stores/models";
import { announce } from "@/stores/announce";
import ContextChip from "./ContextChip.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ message: Message; streaming?: boolean }>();
defineEmits<{ (e: "retry"): void }>();

/** How long the check stays up. Long enough to read, short enough to repeat. */
const COPIED_MS = 1400;

const time = computed(() =>
  new Date(props.message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
);

const images = computed(() => (props.message.context ?? []).filter(isImage));

/**
 * What the user typed, kept literal — only its line breaks are honoured, and a
 * reference to an attached image shown as the chip it was in the field.
 */
const asked = computed(() => splitRefs(props.message.text, images.value.length));

const CURSOR = '<span class="sk-cursor"></span>';

/** Answers arrive as Markdown; see markdown.ts for why nothing is parsed as HTML. */
const answer = computed(() => {
  const html = renderMarkdown(props.message.text);
  return props.streaming ? withCursor(html, CURSOR) : html;
});

/**
 * The model that answered, by name. The label the server stored reads
 * `provider / model`, and a namespaced model turns that into a path nobody
 * reads — see shortModelLabel.
 */
const model = computed(() => (props.message.model ? shortModelLabel(props.message.model) : ""));

/**
 * A tool row reads as what happened to it. "failed" used to render exactly
 * like "done" — a check mark and the word "Read" — which was a lie the moment
 * anything actually started reporting failures.
 */
function toolVerb(state: ToolRecord["state"]): string {
  if (state === "running") return "Reading";
  return state === "failed" ? "Could not read" : "Read";
}

/** Stopping is something the user did, not something that went wrong. */
const stopped = computed(() => props.message.error === "Cancelled.");

const isUser = computed(() => props.message.role === "user");
const copyLabel = computed(() => (isUser.value ? "Copy message" : "Copy answer"));

const copied = ref(false);
let timer: number | undefined;

/** The clipboard takes what was said: message.text, not the rendered HTML. */
async function copy() {
  if (!(await copyText(props.message.text))) return;
  copied.value = true;
  announce(isUser.value ? "Message copied" : "Answer copied");
  window.clearTimeout(timer);
  timer = window.setTimeout(() => (copied.value = false), COPIED_MS);
}

/**
 * A fenced block's button lives inside v-html, out of Vue's reach, so the click
 * is caught on the way up and the copied state is set on the node itself.
 */
async function onBodyClick(e: MouseEvent) {
  const button = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".sk-copy-code");
  if (!button) return;
  // The code without its fence markers — what belongs in an editor.
  const code = button.parentElement?.querySelector("pre code")?.textContent ?? "";
  if (!code || !(await copyText(code))) return;
  announce("Code copied");
  flash(button);
}

function flash(button: HTMLButtonElement) {
  const glyph = button.querySelector("use");
  button.classList.add("is-copied");
  button.setAttribute("aria-label", "Copied");
  glyph?.setAttribute("href", "#i-check");
  window.setTimeout(() => {
    button.classList.remove("is-copied");
    button.setAttribute("aria-label", "Copy code");
    glyph?.setAttribute("href", "#i-copy");
  }, COPIED_MS);
}

onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
  <div v-if="message.role === 'user'" class="sk-msg user">
    <div v-if="message.context?.length" class="sk-msg-ctx">
      <ContextChip v-for="(item, i) in message.context" :key="i" :item="item" :number="imageNumber(message.context, i)" />
    </div>
    <div class="sk-bubble">
      <p>
        <template v-for="(part, i) in asked" :key="i"
          ><span v-if="typeof part === 'number'" class="sk-ref"
            ><img v-if="images[part - 1].thumb" :src="images[part - 1].thumb" alt="" />Image {{ part }}</span
          ><span v-else v-html="renderPlain(part)"></span
        ></template>
      </p>
    </div>
    <div class="sk-msg-meta">
      <button
        type="button"
        class="sk-iconbtn sm"
        :class="{ 'is-copied': copied }"
        :title="copied ? 'Copied' : copyLabel"
        :aria-label="copied ? 'Copied' : copyLabel"
        @click="copy()"
      >
        <Icon :id="copied ? 'i-check' : 'i-copy'" />
      </button>
      <span class="sk-time">{{ time }}</span>
    </div>
  </div>

  <div v-else class="sk-msg ai" :class="{ 'is-streaming': streaming }">
    <div class="sk-ai-head">
      <Icon id="i-reticle" />AI Skope<template v-if="model"> · <span class="mdl">{{ model }}</span></template>
    </div>

    <div
      v-for="(tool, i) in message.tools ?? []"
      :key="tool.id || i"
      class="sk-tool"
      :class="{ 'is-failed': tool.state === 'failed' }"
    >
      <span v-if="tool.state === 'running'" class="sk-spin" />
      <Icon v-else :id="tool.state === 'failed' ? 'i-alert' : 'i-check'" size="sm" />
      {{ toolVerb(tool.state) }} <code>{{ tool.target || tool.name }}</code>
      <template v-if="tool.detail"> · {{ tool.detail }}</template>
    </div>

    <div v-if="message.text || streaming" class="sk-ai-body" v-html="answer" @click="onBodyClick"></div>

    <div v-if="stopped" class="sk-stopped">Stopped</div>
    <div v-else-if="message.error" class="sk-err">
      <Icon id="i-alert" />
      <span>{{ message.error }}</span>
      <button type="button" class="act" @click="$emit('retry')">Retry</button>
    </div>

    <div v-if="!streaming" class="sk-msg-meta">
      <button
        type="button"
        class="sk-iconbtn sm"
        :class="{ 'is-copied': copied }"
        :title="copied ? 'Copied' : copyLabel"
        :aria-label="copied ? 'Copied' : copyLabel"
        @click="copy()"
      >
        <Icon :id="copied ? 'i-check' : 'i-copy'" />
      </button>
      <span class="sk-time">{{ time }}</span>
    </div>
  </div>
</template>
