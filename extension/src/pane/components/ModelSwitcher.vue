<script setup lang="ts">
/**
 * The switcher rises from the chip in the composer. Its shape follows the
 * server's own hierarchy: runtime → provider → model → effort.
 *
 * With a few agents installed the list runs to a hundred rows, so there are
 * three ways through it: type any part of what you want, narrow to one
 * runtime, or take one of the last few you used, which sit at the top.
 */
import { ref, computed, nextTick, onMounted, watch } from "vue";
import {
  models,
  groupOptions,
  searchOptions,
  recentOptions,
  runtimeGlyph,
  sameModel,
  selectModel,
  setEffort,
  effortLevels,
  currentOption,
  saveCurrentAsDefault,
  selectionIsDefault,
  optionName,
  effortChoices,
} from "@/stores/models";
import { connection } from "@/stores/connection";
import type { ModelOption } from "@/api/types";
import Icon from "./Icon.vue";

const emit = defineEmits<{ (e: "close"): void; (e: "manage"): void }>();
const filter = ref("");
const runtime = ref("");
const list = ref<HTMLElement | null>(null);
const search = ref<HTMLInputElement | null>(null);

/** The runtimes there is anything usable on, in the list's order. */
const runtimes = computed(() => {
  const seen = new Map<string, string>();
  for (const o of models.options) if (o.status !== "offline") seen.set(o.runtime, o.runtimeName);
  return [...seen].map(([id, name]) => ({ id, name: name.replace(/^custom:/, "") }));
});

interface Section {
  key: string;
  glyph: string;
  title: string;
  detail: string;
  rows: { option: ModelOption; index: number }[];
}

/** What is on screen, numbered straight through so the arrow keys can walk it. */
const sections = computed<Section[]>(() => {
  let index = 0;
  const number = (options: ModelOption[]) => options.map((option) => ({ option, index: index++ }));
  const out: Section[] = [];
  // A search or a runtime is already a short list; repeating rows above it
  // would only push the matches down.
  if (!filter.value.trim() && !runtime.value && recentOptions.value.length) {
    out.push({ key: "recent", glyph: "i-history", title: "Recent", detail: "", rows: number(recentOptions.value) });
  }
  const pool = models.options.filter((o) => !runtime.value || o.runtime === runtime.value);
  // An agent that is not installed still lists its models, as something to
  // install; not above the ones that would answer.
  const usable = (g: { options: ModelOption[] }) => g.options.some((o) => o.status !== "offline");
  const groups = groupOptions(searchOptions(pool, filter.value));
  for (const g of [...groups.filter(usable), ...groups.filter((g) => !usable(g))]) {
    out.push({
      key: g.key,
      glyph: runtimeGlyph(g.runtime),
      title: g.runtimeName,
      detail: g.provider,
      rows: number(g.options),
    });
  }
  return out;
});
const rows = computed(() => sections.value.flatMap((s) => s.rows));

const active = ref(-1);
const rowId = (i: number) => `sk-model-${i}`;

async function moveTo(i: number) {
  active.value = i;
  await nextTick();
  list.value?.querySelector(`#${rowId(i)}`)?.scrollIntoView({ block: "nearest" });
}

/** The focus stays in the search field: the arrows move the highlight. */
function onKeydown(e: KeyboardEvent) {
  const n = rows.value.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (n) void moveTo(e.key === "ArrowDown" ? (active.value + 1) % n : (active.value - 1 + n) % n);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const row = rows.value[active.value];
    if (row) choose(row.option);
  }
}

// Open on the model in use: it is often below the fold, and the check mark is
// the switcher's answer to "what am I on?".
onMounted(() => {
  search.value?.focus();
  const at = rows.value.findIndex((r) => sameModel(r.option, models.selection));
  if (at >= 0) void moveTo(at);
});

// Typing means looking for something else, so Enter takes the best match.
watch([filter, runtime], () => {
  active.value = rows.value.length ? 0 : -1;
  list.value?.scrollTo({ top: 0 });
});

function choose(o: ModelOption) {
  selectModel(o);
  emit("close");
}

const savingDefault = ref(false);
const savedDefault = ref(false);
const defaultError = ref("");

/**
 * Keeps the selection: the popup stays open afterwards so the `default` tag
 * can be seen moving onto the row, which is the only confirmation that the
 * next fresh pane will start here.
 */
async function saveDefault() {
  savingDefault.value = true;
  defaultError.value = "";
  try {
    await saveCurrentAsDefault();
    savedDefault.value = true;
  } catch (err) {
    defaultError.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingDefault.value = false;
  }
}

/** Effort is part of what gets saved, so moving it makes the action live again. */
function chooseEffort(level: string) {
  setEffort(level);
  savedDefault.value = false;
}

const ctx = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}K`);

/**
 * What tells two models apart, with the state in words — the dot alone is
 * colour only. Latency is not here: it is how long the agent took to print its
 * version, the same number on every row of a runtime.
 */
function detail(o: ModelOption, inRecent: boolean): string {
  const parts: string[] = [];
  if (o.status === "offline") parts.push("offline");
  if (o.status === "degraded") parts.push("slow");
  if (inRecent) parts.push(o.provider ? `${o.runtimeName} / ${o.provider}` : o.runtimeName);
  if (o.ctx) parts.push(`${ctx(o.ctx)} ctx`);
  if (o.images === "no") parts.push("text only");
  return parts.join(" · ");
}

const serverLine = computed(() => {
  const base = connection.settings?.baseUrl.replace(/^https?:\/\//, "") ?? "";
  if (connection.state !== "online") return `${base} · not reachable`;
  const n = connection.runtimes.filter((r) => r.available).length;
  return `${base} · connected · ${n} runtime${n === 1 ? "" : "s"} · v${connection.health?.version ?? "?"}`;
});
</script>

<template>
  <div class="sk-pop sk-switcher">
    <div class="srv">
      <span class="sk-dot" :class="connection.state === 'online' ? '' : 'is-offline'" />{{ serverLine }}
    </div>

    <div class="search">
      <Icon id="i-search" />
      <input
        ref="search"
        v-model="filter"
        role="combobox"
        aria-expanded="true"
        aria-controls="sk-model-list"
        :aria-activedescendant="active >= 0 ? rowId(active) : undefined"
        placeholder="Find a model, provider or runtime"
        aria-label="Find a model"
        @keydown="onKeydown"
      />
      <button v-if="filter" type="button" class="sk-ctx-x" aria-label="Clear search" @click="filter = ''; search?.focus()">
        <Icon id="i-close" />
      </button>
    </div>

    <div v-if="runtimes.length > 1" class="rts" role="group" aria-label="Show one runtime">
      <button type="button" :aria-pressed="runtime === ''" @click="runtime = ''">All</button>
      <button
        v-for="r in runtimes"
        :key="r.id"
        type="button"
        :aria-pressed="runtime === r.id"
        @click="runtime = runtime === r.id ? '' : r.id"
      >
        {{ r.name }}
      </button>
    </div>

    <div id="sk-model-list" ref="list" class="list" role="listbox" aria-label="Models">
      <div v-for="s in sections" :key="s.key" role="group" :aria-label="[s.title, s.detail].filter(Boolean).join(' ')">
        <div class="sk-group">
          <span><Icon :id="s.glyph" />{{ s.title }}<span v-if="s.detail" class="of">{{ s.detail }}</span></span>
        </div>
        <button
          v-for="{ option: o, index } in s.rows"
          :id="rowId(index)"
          :key="index"
          type="button"
          class="sk-model two"
          :class="{ 'is-off': o.status === 'offline', 'is-active': index === active }"
          role="option"
          tabindex="-1"
          :aria-selected="sameModel(o, models.selection)"
          :aria-checked="sameModel(o, models.selection)"
          :title="o.resolved || o.label || o.model"
          @click="choose(o)"
        >
          <span
            class="sk-dot"
            :class="o.status === 'degraded' ? 'is-degraded' : o.status === 'offline' ? 'is-offline' : ''"
          />
          <span class="txt">
            <span class="nm">
              <span class="mdl">{{ optionName(o) }}</span>
              <span v-if="o.default" class="sk-tag">default</span>
            </span>
            <span v-if="detail(o, s.key === 'recent')" class="sub">{{ detail(o, s.key === "recent") }}</span>
          </span>
          <Icon id="i-check" class="chk" />
        </button>
      </div>
      <div v-if="rows.length === 0" class="sk-hist-empty">
        <template v-if="models.options.length === 0 && models.loading">Asking the server…</template>
        <template v-else-if="models.options.length === 0">
          No runtimes are installed. Run <code>aiss doctor</code> to see what's missing.
        </template>
        <template v-else>Nothing matches "{{ filter }}".</template>
      </div>
    </div>

    <div v-if="effortLevels.length" class="effort">
      <span>
        Effort
        <small>{{ currentOption?.runtimeName }} · {{ currentOption ? optionName(currentOption) : "" }}</small>
      </span>
      <span class="sk-seg mini" role="group" aria-label="Effort">
        <button
          v-for="c in effortChoices(effortLevels)"
          :key="c.value"
          type="button"
          :aria-pressed="(models.selection?.effort ?? '') === c.value"
          :title="c.value ? undefined : `Whatever ${currentOption?.runtimeName} is set to`"
          @click="chooseEffort(c.value)"
        >
          {{ c.label }}
        </button>
      </span>
    </div>

    <div class="foot">
      <span v-if="defaultError" class="fail" :title="defaultError">Could not save the default</span>
      <span v-else>{{ models.options.length }} model{{ models.options.length === 1 ? "" : "s" }}</span>
      <span class="acts">
        <button
          type="button"
          class="dft"
          :disabled="!models.selection || selectionIsDefault || savingDefault"
          :title="
            selectionIsDefault
              ? 'Already what a new chat starts on'
              : 'New chats and fresh panes start on this runtime, model and effort'
          "
          @click="saveDefault()"
        >
          {{ savingDefault ? "Saving…" : savedDefault ? "Saved" : "Save as default" }}
        </button>
        <a href="#" @click.prevent="emit('manage')">Manage sources →</a>
      </span>
    </div>
  </div>
</template>
