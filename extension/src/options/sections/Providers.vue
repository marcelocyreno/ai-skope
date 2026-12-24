<script setup lang="ts">
/**
 * API keys the server holds, for the agents that take one. The key is typed
 * here but stored by the server in the OS keychain; the browser only ever sees
 * a masked form.
 */
import { ref, onMounted, computed } from "vue";
import { api } from "@/stores/connection";
import type { Capabilities, Provider, RuntimeInfo } from "@/api/types";
import Icon from "@/pane/components/Icon.vue";
import ConfirmButton from "../ConfirmButton.vue";

const emit = defineEmits<{ (e: "changed"): void }>();

const providers = ref<Provider[]>([]);
const agents = ref<RuntimeInfo[]>([]);
const kinds = ref<Capabilities["providerKinds"]>([]);
const adding = ref(false);
const busy = ref(false);
const error = ref("");
const testing = ref("");

const form = ref({ kind: "", name: "", baseUrl: "", key: "", availableTo: [] as string[] });
const kind = computed(() => kinds.value.find((k) => k.id === form.value.kind));
/** Only a provider with no address of its own needs to be told one. */
const custom = computed(() => !!kind.value && !kind.value.baseUrl);
const ready = computed(
  () =>
    form.value.availableTo.length > 0 &&
    (!kind.value?.needsKey || !!form.value.key.trim()) &&
    (!custom.value || !!form.value.baseUrl.trim()),
);

onMounted(refresh);

async function attempt(fn: () => Promise<unknown>) {
  error.value = "";
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function refresh() {
  return attempt(async () => {
    const [p, r, c] = await Promise.all([api().providers(), api().runtimes(), api().capabilities()]);
    providers.value = p;
    agents.value = r.filter((x) => x.usesProviders && x.available);
    kinds.value = c.providerKinds;
  });
}

/**
 * Every agent that can use a key starts with it. None was ticked before, and a
 * key saved that way was offered to nobody, with nothing saying why.
 */
function start() {
  error.value = "";
  form.value = { kind: kinds.value[0]?.id ?? "", name: "", baseUrl: "", key: "", availableTo: agents.value.map((a) => a.id) };
  adding.value = true;
}

const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

async function create() {
  busy.value = true;
  await attempt(async () => {
    const made = await api().createProvider({ ...form.value });
    adding.value = false;
    await refresh();
    // The test is also what fetches the models the key gives access to.
    await test(made.id);
  });
  busy.value = false;
}

async function test(id: string) {
  testing.value = id;
  await attempt(() => api().testProvider(id));
  const failed = error.value;
  await refresh();
  error.value ||= failed;
  testing.value = "";
  emit("changed");
}

const update = (fn: () => Promise<unknown>) =>
  attempt(async () => {
    await fn();
    await refresh();
    emit("changed");
  });

function detail(p: Provider): string {
  if (testing.value === p.id) return "checking the key…";
  const n = p.models?.length ?? 0;
  return [p.key, n ? `${n} model${n === 1 ? "" : "s"}` : p.lastTestMessage || "no models yet"].filter(Boolean).join(" · ");
}
</script>

<template>
  <div class="sk-opt-sub" data-sub="providers">
    <h3>API keys</h3>
    <button v-if="!adding" type="button" class="sk-btn secondary sm" @click="start()"><Icon id="i-plus" />Add a key</button>
  </div>
  <p class="lead">
    Optional: agents already signed in don't need one. Keys are kept by
    the server on this computer, never in the browser.
  </p>

  <div v-for="p in providers" :key="p.id" class="sk-rt sk-provider">
    <span class="glyph"><Icon id="i-key" /></span>
    <span>
      <b>{{ p.name }}</b>
      <small>{{ detail(p) }}</small>
      <span class="sk-chks" role="group" :aria-label="`Agents that use ${p.name}`">
        <button
          v-for="a in agents"
          :key="a.id"
          type="button"
          class="sk-chk"
          :aria-pressed="p.availableTo.includes(a.id)"
          @click="update(() => api().updateProvider(p.id, { availableTo: flip(p.availableTo, a.id) }))"
        >
          {{ a.name }}
        </button>
      </span>
    </span>
    <span class="acts">
      <button type="button" class="sk-btn ghost sm" :disabled="testing === p.id" @click="test(p.id)">Test</button>
      <ConfirmButton icon label="Remove key" ask="Remove?" @confirm="update(() => api().deleteProvider(p.id))">
        <Icon id="i-trash" />
      </ConfirmButton>
    </span>
  </div>

  <form v-if="adding" class="sk-form" autocomplete="off" @submit.prevent="create()">
    <label class="lbl">
      Provider
      <span class="sk-selectwrap">
        <select v-model="form.kind" class="sk-select">
          <option v-for="k in kinds" :key="k.id" :value="k.id">{{ k.name }}</option>
        </select>
        <Icon id="i-chevron-down" />
      </span>
    </label>
    <label v-if="custom" class="lbl">Name<input v-model="form.name" class="sk-input" placeholder="My provider" /></label>
    <label v-if="custom || !kind?.needsKey" class="lbl">
      Address
      <input v-model="form.baseUrl" class="sk-input mono" :placeholder="kind?.baseUrl || 'https://…/v1'" />
    </label>
    <label v-if="kind?.needsKey" class="lbl">
      API key<input v-model="form.key" class="sk-input mono" type="password" autocomplete="off" />
    </label>
    <div class="lbl">
      Used by
      <div class="sk-chks">
        <button
          v-for="a in agents"
          :key="a.id"
          type="button"
          class="sk-chk"
          :aria-pressed="form.availableTo.includes(a.id)"
          @click="form.availableTo = flip(form.availableTo, a.id)"
        >
          {{ a.name }}
        </button>
        <small v-if="agents.length === 0" class="sk-quiet">None of the installed agents takes a key.</small>
      </div>
    </div>
    <div class="acts">
      <button type="button" class="sk-btn ghost sm" @click="adding = false">Cancel</button>
      <button type="submit" class="sk-btn primary sm" :disabled="busy || !ready">{{ busy ? "Adding…" : "Add key" }}</button>
    </div>
  </form>
  <p v-if="error" class="sk-opt-err" role="alert">{{ error }}</p>
</template>
