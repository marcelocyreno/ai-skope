<script setup lang="ts">
/**
 * A button that asks once more before something that cannot be undone. In
 * place, because a dialog for removing one row is heavier than the row.
 */
import { onUnmounted, ref } from "vue";

const props = defineProps<{ label: string; ask: string; icon?: boolean }>();
const emit = defineEmits<{ (e: "confirm"): void }>();

const asking = ref(false);
let timer: number | undefined;

function press() {
  window.clearTimeout(timer);
  if (asking.value) {
    asking.value = false;
    emit("confirm");
    return;
  }
  asking.value = true;
  timer = window.setTimeout(() => (asking.value = false), 4000);
}
onUnmounted(() => window.clearTimeout(timer));
</script>

<template>
  <button
    type="button"
    :class="props.icon && !asking ? 'sk-iconbtn sm' : 'sk-btn danger sm'"
    :aria-label="asking ? props.ask : props.label"
    :title="asking ? undefined : props.label"
    @click="press()"
    @blur="asking = false"
  >
    <template v-if="asking">{{ props.ask }}</template>
    <slot v-else>{{ props.label }}</slot>
  </button>
</template>
