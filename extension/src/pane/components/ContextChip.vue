<script setup lang="ts">
/** One piece of attached context: an element, a selection, a file, an image. */
import { computed } from "vue";
import type { ContextItem } from "@/api/types";
import { REF_TYPE } from "@/pane/refs";
import Icon from "./Icon.vue";

const props = defineProps<{ item: ContextItem; removable?: boolean; /** Which image it is, as the text refers to it. */ number?: number }>();
defineEmits<{ (e: "remove"): void; (e: "place"): void }>();

/** An image being attached can be put in the question where it is meant. */
const placeable = computed(() => props.item.type === "image" && props.removable);

function onDragStart(e: DragEvent) {
  if (!placeable.value || !e.dataTransfer) return;
  e.dataTransfer.setData(REF_TYPE, String(props.number));
  e.dataTransfer.effectAllowed = "copy";
}

const icon = computed(() =>
  props.item.type === "element" ? "i-reticle" : props.item.type === "file" ? "i-folder" : "i-select-text",
);

/**
 * Files show their folder and size; elements show their measured size. An
 * image shows itself, which says more than its pixels counted.
 */
const dim = computed(() => {
  if (props.item.type === "element" && props.item.rect?.length === 2) {
    return `${props.item.rect[0]} × ${props.item.rect[1]}`;
  }
  if (props.item.type === "file") return props.item.title ?? "";
  return "";
});

const name = computed(() => {
  if (props.item.type === "element") return props.item.selector ?? "element";
  if (props.item.type === "file") return props.item.path?.split("/").pop() ?? props.item.path ?? "file";
  if (props.item.type === "image") return `Image ${props.number ?? 1}`;
  return "";
});
</script>

<template>
  <span class="sk-ctx" :class="{ 'is-image': item.type === 'image' }" :draggable="placeable" @dragstart="onDragStart">
    <img v-if="item.type === 'image' && item.thumb" :src="item.thumb" alt="" draggable="false" />
    <Icon v-else :id="icon" />
    <span v-if="item.type === 'text'" class="q">{{ item.quote }}</span>
    <button v-else-if="placeable" type="button" class="put" title="Click or drag to place it in your question" @click="$emit('place')">
      {{ name }}
    </button>
    <template v-else>
      <span class="sel">{{ name }}</span>
      <span v-if="dim" class="dim">{{ dim }}</span>
    </template>
    <button v-if="removable" type="button" class="sk-ctx-x" aria-label="Remove" @click="$emit('remove')">
      <Icon id="i-close" />
    </button>
  </span>
</template>
