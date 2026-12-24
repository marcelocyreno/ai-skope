<script setup lang="ts">
/**
 * The model chip lives in the composer, because choosing a model is a
 * per-message decision. Everything but the name and the effort is in the
 * tooltip, so the name is never squeezed out.
 */
import { computed } from "vue";
import { models, modelStatus, currentOption, effortLabel, optionName, runtimeGlyph, shortModel } from "@/stores/models";
import { connection } from "@/stores/connection";
import Icon from "./Icon.vue";

defineProps<{ expanded?: boolean }>();
defineEmits<{ (e: "open"): void }>();

const glyph = computed(() => runtimeGlyph(models.selection?.runtime));

// The chip has one line for the name, and the tooltip below already
// carries the full id, so a namespaced one is shown by its last segment.
const name = computed(() => {
  if (currentOption.value) return optionName(currentOption.value);
  return models.selection ? shortModel(models.selection.model) : "No model";
});

const title = computed(() => {
  const o = currentOption.value;
  if (!o) return "Choose a model";
  const parts = [o.runtimeName];
  if (o.provider) parts.push(`${o.provider} / ${o.model}`);
  else parts.push(o.resolved || o.model);
  if (effortLabel.value) parts.push(models.selection?.effort ? `${effortLabel.value} effort` : `effort as set in ${o.runtimeName}`);
  parts.push(connection.state === "online" ? "via AI Skope Server" : "server unreachable");
  return parts.join(" · ");
});

const dotClass = computed(() =>
  modelStatus.value === "degraded" ? "is-degraded" : modelStatus.value === "offline" ? "is-offline" : "",
);
</script>

<template>
  <button
    type="button"
    class="sk-chip-model"
    :aria-expanded="expanded"
    aria-haspopup="listbox"
    :title="title"
    @click="$emit('open')"
  >
    <Icon :id="glyph" />
    <span class="name">{{ name }}</span>
    <span v-if="effortLabel" class="eff">{{ effortLabel }}</span>
    <span class="sk-dot" :class="dotClass" />
    <Icon id="i-chevron-down" class="chev" />
  </button>
</template>
