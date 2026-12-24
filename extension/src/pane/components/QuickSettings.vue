<script setup lang="ts">
/**
 * The in-pane sheet: only what you change while working, and it fits without
 * scrolling. Everything heavier is one row away on the options page.
 */
import { computed } from "vue";
import { connection } from "@/stores/connection";
import { blockableHost, isBlocked, isRestricted, page } from "@/stores/page";
import { saveSettings } from "@/stores/storage";
import AppearanceRows from "./AppearanceRows.vue";
import SelectionRows from "./SelectionRows.vue";
import Icon from "./Icon.vue";
import PageAccessRow from "./PageAccessRow.vue";

const emit = defineEmits<{ (e: "close"): void; (e: "options", section: string): void }>();

const blocked = computed(() => connection.settings?.blockedHosts ?? []);

/** The site on screen, when it is one that could be read at all. */
const site = computed(() => (page.url && !isRestricted(page.url) ? blockableHost(page.url) : ""));
const siteBlocked = computed(() => isBlocked(blocked.value));

/** Blocking is wanted on the site itself, not on a page of settings. */
function toggleSite() {
  saveSettings({
    blockedHosts: siteBlocked.value
      ? blocked.value.filter((h) => !isBlocked([h])) // whichever entries cover it
      : [...blocked.value, site.value],
  });
}

const server = computed(() => {
  if (connection.state === "unpaired") return "Not paired";
  if (connection.state !== "online") return "Not reachable";
  return `Connected · v${connection.health?.version ?? "?"}`;
});

const links = computed(() => [
  { section: "models", icon: "i-sparkle", label: "Models & API keys", detail: "" },
  { section: "folders", icon: "i-folder", label: "Folders", detail: "" },
  {
    section: "privacy",
    icon: "i-shield",
    label: "Blocked sites & history",
    detail: blocked.value.length ? `${blocked.value.length} blocked` : "",
  },
  { section: "server", icon: "i-server", label: "Server", detail: server.value },
]);
</script>

<template>
  <div class="sk-settings is-open" role="dialog" aria-label="Settings">
    <div class="hd">
      <button type="button" class="sk-iconbtn" aria-label="Back to chat" @click="emit('close')">
        <Icon id="i-arrow-left" />
      </button>
      <h2>Settings</h2>
      <span class="sk-topbar-spacer" />
      <button type="button" class="sk-btn ghost sm" @click="emit('options', 'general')">
        All settings <Icon id="i-external" />
      </button>
    </div>

    <div class="bd">
      <section class="sk-set-section">
        <h3>Pages</h3>
        <PageAccessRow />
        <div v-if="site" class="sk-row">
          <div class="lbl"><b>Block this site</b><small class="cut">{{ site }}</small></div>
          <button
            type="button"
            class="sk-switch"
            role="switch"
            aria-label="Block this site"
            :aria-checked="siteBlocked"
            @click="toggleSite()"
          />
        </div>
        <SelectionRows />
      </section>

      <section class="sk-set-section">
        <h3>Appearance</h3>
        <AppearanceRows />
      </section>

      <section class="sk-set-section">
        <h3>More</h3>
        <button v-for="l in links" :key="l.section" type="button" class="sk-navrow" @click="emit('options', l.section)">
          <Icon :id="l.icon" />
          <b>{{ l.label }}</b>
          <small>
            <span v-if="l.section === 'server'" class="sk-dot" :class="{ 'is-offline': connection.state !== 'online' }" />
            {{ l.detail }}
          </small>
          <Icon id="i-external" />
        </button>
      </section>
    </div>
  </div>
</template>
