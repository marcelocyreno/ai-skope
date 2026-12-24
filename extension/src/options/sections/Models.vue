<script setup lang="ts">
/** What answers: the default model, the agents that run it, and their keys. */
import { computed, onMounted, ref, watch } from "vue";
import { connection, api } from "@/stores/connection";
import { models, effortChoices, groupOptions, loadModels, optionName, runtimeGlyph, setDefaultModel, shortModel } from "@/stores/models";
import type { RuntimeInfo } from "@/api/types";
import Icon from "@/pane/components/Icon.vue";
import NeedsServer from "../NeedsServer.vue";
import Providers from "./Providers.vue";

const runtimes = ref<RuntimeInfo[]>([]);
const busy = ref(false);
const error = ref("");

const installed = computed(() => runtimes.value.filter((r) => r.available));
const missing = computed(() => runtimes.value.filter((r) => !r.available));

/** Where to get an agent. One not listed has no official page we know of. */
const guides: Record<string, string> = {
  "claude-code": "https://code.claude.com/docs/en/setup",
  codex: "https://github.com/openai/codex",
  opencode: "https://opencode.ai/docs/",
};

/** Runs something against the server and says so when it fails. */
async function attempt(fn: () => Promise<unknown>) {
  error.value = "";
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

const refresh = () =>
  attempt(async () => {
    if (connection.state !== "online") return;
    runtimes.value = await api().runtimes();
    await loadModels();
  });

onMounted(refresh);
// The page mounts before the connection is up, so load again once it is.
watch(() => connection.state, refresh);

/**
 * The default model: what every new chat and every fresh pane starts from. An
 * option is identified by what a Selection is made of, since a <select> cannot
 * carry an object.
 */
const keyOf = (o: { runtime: string; provider?: string; model: string }) =>
  `${o.runtime}\u0000${o.provider ?? ""}\u0000${o.model}`;
const chosen = computed(() => (models.stored ? keyOf(models.stored) : ""));
const chosenOption = computed(() => models.options.find((o) => keyOf(o) === chosen.value));
const groups = computed(() => groupOptions(models.options.filter((o) => o.status !== "offline" || keyOf(o) === chosen.value)));
const efforts = computed(() => chosenOption.value?.effortLevels ?? []);

/** Saved as it is chosen, like everything else on this page. */
function chooseModel(key: string) {
  const o = models.options.find((x) => keyOf(x) === key);
  if (!o) return;
  const effort = models.stored?.effort;
  void attempt(() =>
    setDefaultModel({
      runtime: o.runtime,
      provider: o.provider,
      model: o.model,
      // Levels differ per agent; one it does not have is left to the agent.
      effort: effort && o.effortLevels?.includes(effort) ? effort : undefined,
    }),
  );
}

function chooseEffort(effort: string) {
  if (models.stored) void attempt(() => setDefaultModel({ ...models.stored!, effort: effort || undefined }));
}

async function detect() {
  busy.value = true;
  await attempt(async () => {
    runtimes.value = await api().detectRuntimes();
    await loadModels();
  });
  busy.value = false;
}

const toggle = (r: RuntimeInfo) =>
  attempt(async () => {
    await api().setRuntimeEnabled(r.id, !r.enabled);
    await refresh();
  });
</script>

<template>
  <section class="sk-opt-section" data-section="models">
    <h2>Models</h2>
    <NeedsServer>
      <div class="sk-row">
        <div class="lbl"><b>Default model</b><small>What a new chat starts on.</small></div>
        <span class="sk-selectwrap">
          <select
            class="sk-select"
            style="width: 260px"
            aria-label="Default model"
            :value="chosen"
            @change="chooseModel(($event.target as HTMLSelectElement).value)"
          >
            <option v-if="!models.stored" value="" disabled>Choose a model</option>
            <!-- A custom agent lists no models, so its own is not among them. -->
            <option v-else-if="!chosenOption" :value="chosen">{{ models.stored.runtime }} · {{ shortModel(models.stored.model) }}</option>
            <optgroup
              v-for="g in groups"
              :key="g.key"
              :label="g.provider ? `${g.runtimeName} · ${g.provider}` : g.runtimeName"
            >
              <option v-for="o in g.options" :key="keyOf(o)" :value="keyOf(o)">{{ optionName(o) }}</option>
            </optgroup>
          </select>
          <Icon id="i-chevron-down" />
        </span>
      </div>
      <div v-if="efforts.length" class="sk-row">
        <div class="lbl"><b>Effort</b><small>Higher thinks longer.</small></div>
        <span class="sk-seg" role="group" aria-label="Effort">
          <button
            v-for="c in effortChoices(efforts)"
            :key="c.value"
            type="button"
            :aria-pressed="(models.stored?.effort ?? '') === c.value"
            :title="c.value ? undefined : `Whatever ${chosenOption?.runtimeName} is set to`"
            @click="chooseEffort(c.value)"
          >
            {{ c.label }}
          </button>
        </span>
      </div>
      <p v-if="error" class="sk-opt-err" role="alert">{{ error }}</p>

      <div class="sk-opt-sub">
        <h3>Agents</h3>
        <button type="button" class="sk-btn secondary sm" :disabled="busy" @click="detect()">
          <Icon id="i-refresh" />{{ busy ? "Looking…" : "Look again" }}
        </button>
      </div>
      <p class="lead">The coding agents on this computer that can answer. Turn one off to hide its models.</p>
      <div v-for="r in installed" :key="r.id" class="sk-rt">
        <span class="glyph"><Icon :id="runtimeGlyph(r.id)" /></span>
        <span :title="r.path">
          <b>{{ r.name }}</b>
          <small>
            <template v-if="r.status !== 'ok'">
              <span class="sk-dot" :class="r.status === 'degraded' ? 'is-degraded' : 'is-offline'" />{{ r.detail || r.status }}
            </template>
            <template v-else>{{ r.version || r.path }}</template>
          </small>
        </span>
        <button
          type="button"
          class="sk-switch"
          role="switch"
          :aria-checked="r.enabled"
          :aria-label="r.name"
          @click="toggle(r)"
        />
      </div>
      <p v-if="missing.length" class="sk-quiet">
        Not installed:
        <template v-for="(r, i) in missing" :key="r.id">
          {{ i ? " · " : "" }}<a v-if="guides[r.id]" :href="guides[r.id]" target="_blank" rel="noopener noreferrer">{{ r.name }}</a>
          <template v-else>{{ r.name }}</template>
        </template>
      </p>

      <Providers @changed="refresh()" />
    </NeedsServer>
  </section>
</template>
