<script setup lang="ts">
/**
 * How the pane looks. The same rows on the in-pane sheet and the full page, so
 * the two cannot drift: they had, and "All settings" was missing one.
 */
import { computed } from "vue";
import { connection } from "@/stores/connection";
import { saveSettings, type Settings } from "@/stores/storage";
import Icon from "./Icon.vue";

const s = computed(() => connection.settings);
const set = (patch: Partial<Settings>) => void saveSettings(patch);

const themes: { id: Settings["theme"]; label: string; icon: string }[] = [
  { id: "light", label: "Light", icon: "i-sun" },
  { id: "dark", label: "Dark", icon: "i-moon" },
  { id: "system", label: "System", icon: "i-monitor" },
];
const palettes: Settings["palette"][] = ["graphite", "nocturne", "sage", "ember", "arctic", "mono"];
const sizes: Settings["textSize"][] = ["small", "default", "large"];
const named = (id?: string) => (id ? id[0].toUpperCase() + id.slice(1) : "");
</script>

<template>
  <div class="sk-row">
    <div class="lbl"><b>Theme</b></div>
    <div class="sk-seg" role="group" aria-label="Theme">
      <button v-for="t in themes" :key="t.id" type="button" :aria-pressed="s?.theme === t.id" @click="set({ theme: t.id })">
        <Icon :id="t.icon" />{{ t.label }}
      </button>
    </div>
  </div>
  <div class="sk-row">
    <div class="lbl"><b>Color</b><small>{{ named(s?.palette) }}</small></div>
    <div class="sk-swatches" role="group" aria-label="Color palette">
      <button
        v-for="p in palettes"
        :key="p"
        type="button"
        class="sk-swatch"
        :data-palette="p"
        data-theme="dark"
        :aria-pressed="s?.palette === p"
        :aria-label="named(p)"
        :title="named(p)"
        @click="set({ palette: p })"
      />
    </div>
  </div>
  <div class="sk-row">
    <div class="lbl"><b>Text size</b></div>
    <div class="sk-seg" role="group" aria-label="Text size">
      <button v-for="z in sizes" :key="z" type="button" :aria-pressed="s?.textSize === z" @click="set({ textSize: z })">
        {{ named(z) }}
      </button>
    </div>
  </div>
</template>
