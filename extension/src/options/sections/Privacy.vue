<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { connection, api } from "@/stores/connection";
import { saveSettings, type Settings } from "@/stores/storage";
import { blockableHost } from "@/stores/page";
import Icon from "@/pane/components/Icon.vue";
import PageAccessRow from "@/pane/components/PageAccessRow.vue";

const s = computed(() => connection.settings);
const set = (patch: Partial<Settings>) => void saveSettings(patch);
const host = ref("");
const hostError = ref("");

function addHost() {
  // Pasted addresses are the common case, and only a host can be matched.
  const v = blockableHost(host.value);
  hostError.value = v || !host.value.trim() ? "" : "That isn't a site. Try mail.google.com";
  if (!v) return;
  set({ blockedHosts: [...new Set([...(s.value?.blockedHosts ?? []), v])] });
  host.value = "";
}

function removeHost(h: string) {
  set({ blockedHosts: (s.value?.blockedHosts ?? []).filter((x) => x !== h) });
}

/** What the server holds: the menu used to say Never whatever was set. */
const retention = ref("0");
watch(
  () => connection.state === "online",
  async (online) => {
    if (!online) return;
    const got = await api().settings().catch(() => null);
    retention.value = got?.settings["privacy.retentionDays"] ?? "0";
  },
  { immediate: true },
);

async function setRetention(days: string) {
  const before = retention.value;
  retention.value = days;
  // A menu that shows a limit the server never got would be the old bug again.
  await api().saveSettings({ "privacy.retentionDays": days }).catch(() => (retention.value = before));
}
</script>

<template>
  <section class="sk-opt-section" data-section="privacy">
    <h2>Privacy</h2>
    <PageAccessRow />

    <div class="sk-row">
      <div class="lbl"><b>Blocked sites</b><small>Never read or sent, subdomains included.</small></div>
    </div>
    <div v-if="s?.blockedHosts.length" class="sk-chks">
      <span v-for="h in s?.blockedHosts ?? []" :key="h" class="sk-chk">
        {{ h }}
        <button type="button" class="sk-ctx-x" :aria-label="`Unblock ${h}`" @click="removeHost(h)"><Icon id="i-close" /></button>
      </span>
    </div>
    <form class="sk-row" @submit.prevent="addHost()">
      <input v-model="host" class="sk-input mono" placeholder="mail.google.com" style="flex: 1" aria-label="Site to block" />
      <button type="submit" class="sk-btn secondary sm" :disabled="!host.trim()"><Icon id="i-plus" />Block site</button>
    </form>
    <p v-if="hostError" class="sk-opt-err" role="alert">{{ hostError }}</p>

    <div class="sk-row">
      <div class="lbl"><b>Delete chats unused for</b><small>Deleted for good within a few hours. Notes are kept.</small></div>
      <span class="sk-selectwrap">
        <select class="sk-select" aria-label="Delete chats unused for" :disabled="connection.state !== 'online'" :value="retention" @change="setRetention(($event.target as HTMLSelectElement).value)">
          <option value="0">Never</option>
          <option value="90">90 days</option>
          <option value="30">30 days</option>
          <option value="7">7 days</option>
        </select>
        <Icon id="i-chevron-down" />
      </span>
    </div>
  </section>
</template>
