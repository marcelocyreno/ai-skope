<script setup lang="ts">
/** The server itself: is it there, where, and what it has been doing. */
import { computed, ref, watch } from "vue";
import { connection, api, connect, setBaseUrl } from "@/stores/connection";
import { saveSettings } from "@/stores/storage";
import { VERSION } from "@/version";
import Icon from "@/pane/components/Icon.vue";
import ConfirmButton from "../ConfirmButton.vue";

const online = computed(() => connection.state === "online");
const status = computed(() => {
  if (online.value) return `Connected · v${connection.health?.version ?? "?"}`;
  if (connection.state === "unpaired") return "Running, but this browser isn't paired. Open the AI Skope pane to pair it";
  return "Not reachable";
});

const url = ref("");
const error = ref("");
watch(() => connection.settings?.baseUrl, (saved) => (url.value = saved ?? ""), { immediate: true });
const changed = computed(() => url.value.trim() !== (connection.settings?.baseUrl ?? ""));

async function save() {
  error.value = "";
  const typed = url.value.trim();
  const at = URL.canParse(typed) ? new URL(typed) : null;
  // The extension may only call these two, and the server listens on no other.
  if (at?.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(at.hostname)) {
    error.value = "The server runs on this computer: use an address like http://127.0.0.1:7331";
    return;
  }
  await setBaseUrl(at.origin);
}

const logs = ref<string[] | null>(null);
async function toggleLogs() {
  if (logs.value) {
    logs.value = null;
    return;
  }
  try {
    logs.value = (await api().logs(60)).lines;
  } catch (err) {
    logs.value = [err instanceof Error ? err.message : String(err)];
  }
}

async function unpair() {
  await saveSettings({ token: "", serverId: "" });
  location.reload();
}
</script>

<template>
  <section class="sk-opt-section" data-section="server">
    <h2>Server</h2>
    <!-- Help with installing is for someone who has not; it was always there. -->
    <p v-if="connection.state === 'offline'" class="lead">
      AI Skope needs its server on this computer. Install it with
      <code>brew install marcelocyreno/tap/aiss</code>, then run
      <code>aiss start</code>. The
      <a href="https://marcelocyreno.github.io/ai-skope/install" target="_blank" rel="noopener noreferrer">install guide</a>
      covers Linux and building from source.
    </p>

    <div class="sk-row">
      <div class="lbl">
        <b>Status</b>
        <small><span class="sk-dot" :class="{ 'is-offline': !online }" /> {{ status }}</small>
      </div>
      <button v-if="!online" type="button" class="sk-btn secondary sm" @click="connect()"><Icon id="i-refresh" />Try again</button>
      <button v-else type="button" class="sk-btn secondary sm" :aria-expanded="!!logs" @click="toggleLogs()">
        {{ logs ? "Hide logs" : "View logs" }}
      </button>
    </div>
    <pre v-if="logs" class="sk-logs">{{ logs.join("\n") }}</pre>

    <form class="sk-row" @submit.prevent="save()">
      <div class="lbl"><b>Address</b></div>
      <input v-model="url" class="sk-input mono" style="width: 240px" aria-label="Server URL" spellcheck="false" />
      <button v-if="changed" type="submit" class="sk-btn primary sm">Save</button>
    </form>
    <p v-if="error" class="sk-opt-err" role="alert">{{ error }}</p>

    <div v-if="connection.settings?.token" class="sk-row">
      <div class="lbl"><b>Pairing</b><small>Unpairing needs a new code from <code>aiss pair</code> to undo.</small></div>
      <ConfirmButton label="Unpair" ask="Unpair this browser?" @confirm="unpair()" />
    </div>
    <p class="sk-quiet">Extension {{ VERSION }}</p>
  </section>
</template>
