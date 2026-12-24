<script setup lang="ts">
/**
 * The field a question is written in. A textarea holds only characters, and an
 * image reference has to behave as one thing: deleted whole, stepped over, and
 * dragged to where it belongs.
 *
 * The draft is still a string. This draws it, reads it back after every edit,
 * and redraws only when the two differ, so ordinary typing is the browser's
 * own. Nodes are built one by one with text set as text: like the renderer in
 * markdown.ts, nothing here turns input into markup.
 */
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { insertRef, moveRef, refText, REF_TYPE, splitRefs, type Edit } from "@/pane/refs";

const props = defineProps<{ modelValue: string; images: string[]; placeholder: string; disabled: boolean }>();
const emit = defineEmits<{ (e: "update:modelValue", text: string): void; (e: "typed"): void }>();

const el = ref<HTMLElement | null>(null);

const isRef = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.dataset.image !== undefined;

/** The text a piece of the field stands for. */
function read(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data.replace(/\u00a0/g, " ");
  if (isRef(node)) return refText(Number(node.dataset.image));
  if (node.nodeName === "BR") return "\n";
  return [...node.childNodes].map(read).join("");
}

/** A last line that is empty only shows if a break follows it; not a real one. */
const value = () => (el.value ? read(el.value).replace(/\n$/, "") : "");

function draw(text: string) {
  const root = el.value;
  if (!root) return;
  const nodes: Node[] = splitRefs(text, props.images.length).map((part) => {
    if (typeof part === "string") return document.createTextNode(part);
    const chip = document.createElement("span");
    chip.className = "sk-ref";
    chip.contentEditable = "false";
    chip.draggable = true;
    chip.dataset.image = String(part);
    const thumb = props.images[part - 1];
    if (thumb) {
      const img = document.createElement("img");
      img.src = thumb;
      img.alt = "";
      img.draggable = false; // the chip is what is dragged, not its picture
      chip.append(img);
    }
    chip.append(`Image ${part}`);
    return chip;
  });
  if (text.endsWith("\n")) nodes.push(document.createElement("br"));
  root.replaceChildren(...nodes);
}

/** How far into the text a point in the field is. */
function offsetOf(node: Node, at: number): number {
  const r = document.createRange();
  r.setStart(el.value!, 0);
  r.setEnd(node, at);
  return read(r.cloneContents()).length;
}

/** The caret, or where it last was: attaching an image takes the focus away. */
let last = 0;
function onSelection() {
  const s = document.getSelection();
  if (s?.focusNode && el.value?.contains(s.focusNode)) last = offsetOf(s.focusNode, s.focusOffset);
}
onMounted(() => {
  draw(props.modelValue);
  document.addEventListener("selectionchange", onSelection);
});
onBeforeUnmount(() => document.removeEventListener("selectionchange", onSelection));

function setCaret(offset: number) {
  const root = el.value;
  if (!root) return;
  let left = offset;
  let node: Node = root;
  let at = root.childNodes.length;
  for (const [i, child] of [...root.childNodes].entries()) {
    const size = read(child).length;
    if (child.nodeType === Node.TEXT_NODE && left <= size) {
      [node, at] = [child, left];
      break;
    }
    if (left < size || left === 0) {
      at = i;
      break;
    }
    left -= size;
  }
  document.getSelection()?.collapse(node, at);
  last = offset;
}

/**
 * The browser's undo knows nothing of a redraw, so the last placement or move
 * can be taken back here, until something is typed over it.
 */
let before: Edit | null = null;
function apply(edit: Edit) {
  before = { text: value(), caret: last };
  emit("update:modelValue", edit.text);
  draw(edit.text);
  el.value?.focus();
  setCaret(edit.caret);
  emit("typed");
}

watch(
  () => [props.modelValue, props.images] as const,
  ([text, images], [, had]) => {
    if (text === value() && images.join() === had.join()) return;
    const focused = document.activeElement === el.value;
    draw(text);
    before = null;
    last = Math.min(last, text.length);
    if (focused) setCaret(last);
  },
  { flush: "post" },
);

function onInput(e: Event) {
  const text = value();
  before = null;
  emit("update:modelValue", text);
  emit("typed");
  // A reference typed or pasted as words becomes one, and an emptied field
  // loses the stray break the browser leaves; not mid-composition, though.
  if ((e as InputEvent).isComposing) return;
  const refs = splitRefs(text, props.images.length).filter((p) => typeof p === "number").length;
  if (refs === el.value!.querySelectorAll(".sk-ref").length && text) return;
  const at = last;
  draw(text);
  setCaret(Math.min(at, text.length));
}

function onKeydown(e: KeyboardEvent) {
  if (before && e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
    e.preventDefault();
    apply(before);
    before = null;
  }
}

/** Copied as the words it stands for, so it survives being pasted back. */
function onCopy(e: ClipboardEvent) {
  const s = document.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return;
  e.preventDefault();
  e.clipboardData?.setData("text/plain", read(s.getRangeAt(0).cloneContents()));
  if (e.type === "cut") document.execCommand("delete");
}

/** The offset of the reference being dragged, when it is one of the field's. */
let dragged: number | null = null;

function onDragStart(e: DragEvent) {
  if (!e.dataTransfer) return;
  const chip = e.target as Node;
  if (!isRef(chip)) {
    // A stretch of selected text: the browser moves it, and it has to carry
    // its references as words to have them drawn again where it lands.
    const s = document.getSelection();
    if (!s?.rangeCount) return;
    e.dataTransfer.clearData();
    e.dataTransfer.setData("text/plain", read(s.getRangeAt(0).cloneContents()));
    return;
  }
  dragged = offsetOf(el.value!, [...el.value!.childNodes].indexOf(chip));
  e.dataTransfer.setData(REF_TYPE, chip.dataset.image!);
  e.dataTransfer.effectAllowed = "copyMove";
}

/** The position in the text under the pointer; on a chip, its nearer side. */
function pointAt(e: DragEvent): number {
  const chip = (e.target as HTMLElement).closest?.<HTMLElement>(".sk-ref");
  if (chip && el.value?.contains(chip)) {
    const box = chip.getBoundingClientRect();
    const i = [...el.value.childNodes].indexOf(chip) + (e.clientX > box.left + box.width / 2 ? 1 : 0);
    return offsetOf(el.value, i);
  }
  const r = document.caretRangeFromPoint(e.clientX, e.clientY);
  return r && el.value?.contains(r.startContainer) ? offsetOf(r.startContainer, r.startOffset) : value().length;
}

function onDragOver(e: DragEvent) {
  if (props.disabled || !e.dataTransfer?.types.includes(REF_TYPE)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = dragged === null ? "copy" : "move";
  // The caret shows where it would land; the browser only does that for text.
  el.value?.focus();
  setCaret(pointAt(e));
}

function onDrop(e: DragEvent) {
  const n = Number(e.dataTransfer?.getData(REF_TYPE));
  if (props.disabled || !n) return;
  e.preventDefault();
  const at = pointAt(e);
  apply(dragged === null ? insertRef(value(), at, n) : moveRef(value(), dragged, at));
  dragged = null;
}

defineExpose({
  focus: () => el.value?.focus(),
  /** Puts a reference to image n where the caret is, or last was. */
  place: (n: number) => apply(insertRef(value(), Math.min(last, value().length), n)),
  caret: () => ({ at: last, collapsed: document.getSelection()?.isCollapsed ?? true }),
  setCaret,
});
</script>

<template>
  <div
    ref="el"
    class="sk-write"
    :class="{ 'is-empty': !modelValue }"
    role="textbox"
    aria-multiline="true"
    aria-label="Message"
    :aria-disabled="disabled"
    :aria-placeholder="placeholder"
    :data-placeholder="placeholder"
    :contenteditable="disabled ? 'false' : 'plaintext-only'"
    @input="onInput"
    @keydown="onKeydown"
    @copy="onCopy"
    @cut="onCopy"
    @dragstart="onDragStart"
    @dragend="dragged = null"
    @dragover="onDragOver"
    @drop="onDrop"
  />
</template>
