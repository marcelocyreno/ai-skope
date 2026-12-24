<script setup lang="ts">
/** Whether the page's text goes along. Named as the switch in the composer is. */
import { computed } from "vue";
import { connection } from "@/stores/connection";
import { saveSettings, type Settings } from "@/stores/storage";

const access = computed(() => connection.settings?.pageAccess ?? "ask");

/** What the chosen answer does, rather than one line covering all three. */
const choices: { id: Settings["pageAccess"]; label: string; does: string }[] = [
  { id: "ask", label: "Ask", does: "Asks the first time on a site." },
  { id: "always", label: "Always", does: "Goes with every question." },
  { id: "never", label: "Never", does: "Only what you attach is sent." },
];
</script>

<template>
  <div class="sk-row">
    <div class="lbl">
      <b>Page text</b>
      <small>{{ choices.find((c) => c.id === access)?.does }}</small>
    </div>
    <div class="sk-seg" role="group" aria-label="Page text">
      <button
        v-for="c in choices"
        :key="c.id"
        type="button"
        :aria-pressed="access === c.id"
        @click="saveSettings({ pageAccess: c.id })"
      >
        {{ c.label }}
      </button>
    </div>
  </div>
</template>
