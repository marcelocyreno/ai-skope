<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import AppearanceRows from "@/pane/components/AppearanceRows.vue";
import SelectionRows from "@/pane/components/SelectionRows.vue";

/**
 * The shortcuts as Chrome has them. A fixed list of ⌘ keys was wrong for
 * anyone who had changed one, and for everyone not on a Mac.
 */
const commands = ref<chrome.commands.Command[]>([]);
const load = async () => void (commands.value = await chrome.commands.getAll());
onMounted(() => {
  void load();
  window.addEventListener("focus", load); // back from Chrome's shortcuts page
});
onUnmounted(() => window.removeEventListener("focus", load));

/** Chrome leaves the action's own command without a description. */
const label = (c: chrome.commands.Command) => c.description || "Open AI Skope";

function openChromeShortcuts() {
  void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}
</script>

<template>
  <section class="sk-opt-section" data-section="general">
    <h2>General</h2>
    <AppearanceRows />
    <SelectionRows />

    <div class="sk-opt-sub">
      <h3>Shortcuts</h3>
      <button type="button" class="sk-btn secondary sm" @click="openChromeShortcuts()">Edit in Chrome</button>
    </div>
    <div v-for="c in commands" :key="c.name" class="sk-row">
      <div class="lbl">{{ label(c) }}</div>
      <kbd v-if="c.shortcut" class="sk-kbd">{{ c.shortcut }}</kbd>
      <small v-else class="sk-quiet">Not set</small>
    </div>
  </section>
</template>
