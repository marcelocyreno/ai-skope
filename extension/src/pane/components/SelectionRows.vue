<script setup lang="ts">
/**
 * The two ways selected text can be sent from the page itself. They sit
 * together because either one alone reads as the switch for both.
 */
import { computed } from "vue";
import { connection } from "@/stores/connection";
import { DEFAULTS, saveSettings } from "@/stores/storage";

const rows = [
  { key: "selectionBar", name: "Selection toolbar", does: '"Add to chat" and "Ask…" above text you select.' },
  { key: "contextMenu", name: "Right-click menu", does: '"Ask AI Skope about this" on selected text.' },
] as const;

const settings = computed(() => connection.settings ?? DEFAULTS);
</script>

<template>
  <div v-for="r in rows" :key="r.key" class="sk-row">
    <div class="lbl"><b>{{ r.name }}</b><small>{{ r.does }}</small></div>
    <button
      type="button"
      class="sk-switch"
      role="switch"
      :aria-label="r.name"
      :aria-checked="settings[r.key]"
      @click="saveSettings({ [r.key]: !settings[r.key] })"
    />
  </div>
</template>
