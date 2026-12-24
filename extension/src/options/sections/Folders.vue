<script setup lang="ts">
/** The read allow-list: nothing outside these folders is ever opened. */
import { ref, onMounted, watch } from "vue";
import { connection, api } from "@/stores/connection";
import type { Folder } from "@/api/types";
import Icon from "@/pane/components/Icon.vue";
import ConfirmButton from "../ConfirmButton.vue";
import NeedsServer from "../NeedsServer.vue";

const folders = ref<Folder[]>([]);
const path = ref("");
const error = ref("");
const indexing = ref("");

/** Every change ends by reading the list back, and says so when it fails. */
async function change(fn?: () => Promise<unknown>) {
  if (connection.state !== "online") return;
  error.value = "";
  try {
    await fn?.();
    folders.value = await api().folders();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

onMounted(() => change());
// The page mounts before the connection is up, so load again once it is.
watch(() => connection.state, () => change());

const add = () =>
  change(async () => {
    if (!path.value.trim()) return;
    await api().addFolder(path.value.trim(), "read+watch");
    path.value = "";
    window.setTimeout(() => change(), 1500); // the count arrives with the index
  });

const toggleWatch = (f: Folder) =>
  change(() => api().setFolderAccess(f.id, f.access === "read+watch" ? "read" : "read+watch"));

async function reindex(f: Folder) {
  indexing.value = f.id;
  await change(() => api().reindexFolder(f.id));
  window.setTimeout(async () => {
    await change();
    indexing.value = "";
  }, 1500);
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function ago(ms: number): string {
  if (!ms) return "not indexed yet";
  const min = Math.round((ms - Date.now()) / 60_000);
  if (min > -1) return "indexed just now";
  if (min > -60) return `indexed ${relative.format(min, "minute")}`;
  if (min > -1440) return `indexed ${relative.format(Math.round(min / 60), "hour")}`;
  return `indexed ${relative.format(Math.round(min / 1440), "day")}`;
}
</script>

<template>
  <section class="sk-opt-section" data-section="folders">
    <h2>Folders</h2>
    <p class="lead">
      What you can ask about on this computer. Nothing outside these folders is
      ever opened, and keys and credentials are refused even inside them.
    </p>
    <NeedsServer>
      <div v-for="f in folders" :key="f.id" class="sk-rt sk-folder">
        <span class="glyph"><Icon id="i-folder" /></span>
        <span>
          <b>{{ f.display }}</b>
          <small :title="f.lastIndexedAt ? new Date(f.lastIndexedAt).toLocaleString() : undefined">
            {{ f.fileCount.toLocaleString() }} file{{ f.fileCount === 1 ? "" : "s" }} · {{ indexing === f.id ? "indexing…" : ago(f.lastIndexedAt) }}
          </small>
        </span>
        <span class="acts">
          <small>Keep up to date</small>
          <button
            type="button"
            class="sk-switch"
            role="switch"
            :aria-checked="f.access === 'read+watch'"
            :aria-label="`Keep ${f.display} up to date`"
            title="Index files again as they change"
            @click="toggleWatch(f)"
          />
          <button type="button" class="sk-iconbtn sm" aria-label="Index again now" title="Index again now" @click="reindex(f)">
            <Icon id="i-refresh" />
          </button>
          <ConfirmButton icon label="Remove folder" ask="Remove?" @confirm="change(() => api().removeFolder(f.id))">
            <Icon id="i-trash" />
          </ConfirmButton>
        </span>
      </div>

      <form class="sk-row" @submit.prevent="add()">
        <input v-model="path" class="sk-input mono" placeholder="~/dev" style="flex: 1" aria-label="Folder path" />
        <button type="submit" class="sk-btn secondary sm" :disabled="!path.trim()"><Icon id="i-plus" />Add folder</button>
      </form>
      <p v-if="error" class="sk-opt-err" role="alert">{{ error }}</p>
    </NeedsServer>
  </section>
</template>
