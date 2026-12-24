/** The model switcher's data: what can answer, and what is selected. */
import { reactive, computed } from "vue";
import { api, connection } from "./connection";
import type { ModelOption, Selection } from "@/api/types";

/**
 * The name a model is known by, for a list that has to be read at a glance.
 *
 * Providers that namespace their catalogue return ids like
 * `accounts/fireworks/models/glm-5p3-flash`, where every model shares the
 * first three segments. A row that truncates such an id keeps the shared
 * prefix and drops the one part that tells it apart, so seven different
 * models all render as `accounts/fi…`. The last segment is the name; the path
 * in front of it is addressing, and belongs in the tooltip.
 *
 * An id that is not a path — `gpt-5.5` — is already the name, but for
 * Anthropic's, which spell the version with dashes: claude-opus-5-6 is what
 * everyone calls Opus 5.6.
 */
export function shortModel(id: string): string {
  const name = id.split("/").filter(Boolean).pop() ?? id;
  const claude = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(name);
  if (!claude) return name;
  const [, family, major, minor] = claude;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

/** What to call an option: the version behind an alias, once it is known. */
export const optionName = (o: ModelOption): string => shortModel(o.resolved || o.model);

/**
 * The same, for a label the server already assembled as `provider / model`:
 * each half is shortened, so the provider survives rather than being mistaken
 * for one more path segment.
 */
export function shortModelLabel(label: string): string {
  return label.split(" / ").map(shortModel).join(" / ");
}

/** The mark each runtime goes by, wherever it is named. */
export function runtimeGlyph(runtime = ""): string {
  if (runtime.startsWith("claude")) return "r-claude-code";
  if (runtime.startsWith("codex")) return "r-codex";
  if (runtime.startsWith("opencode")) return "r-opencode";
  if (runtime.startsWith("omp")) return "r-omp";
  if (runtime.startsWith("pi")) return "r-pi";
  return "i-server";
}

/** Whether an option and a selection name the same model. */
export function sameModel(a: Selection | ModelOption | null, b: Selection | ModelOption | null): boolean {
  return !!a && !!b && a.runtime === b.runtime && a.model === b.model && (a.provider ?? "") === (b.provider ?? "");
}

interface ModelStore {
  options: ModelOption[];
  selection: Selection | null;
  /** What the server has stored as the default — what a fresh pane starts on. */
  stored: Selection | null;
  /** The last few models chosen, newest first. */
  recent: Selection[];
  loading: boolean;
  error: string;
}

export const models = reactive<ModelStore>({
  options: [],
  selection: null,
  stored: null,
  recent: [],
  loading: false,
  error: "",
});

/**
 * runtimeSignature captures the runtime facts the switcher's contents depend
 * on, so a status event that changed nothing does not churn the list.
 */
function runtimeSignature(): string {
  return connection.runtimes.map((r) => `${r.id}:${r.enabled}:${r.status}`).join("|");
}

let loadedSignature = "";

/**
 * runtimeDisabled reports that the server has this runtime switched off.
 *
 * Being absent from the options is deliberately *not* the test: a custom
 * runtime with no providers configured contributes no options yet can still
 * answer, which is the same reason modelStatus trusts the connection over the
 * list. Only an explicit "off" invalidates a selection.
 */
function runtimeDisabled(sel: Selection | null | undefined): boolean {
  if (!sel?.runtime) return false;
  const rt = connection.runtimes.find((r) => r.id === sel.runtime);
  return rt ? !rt.enabled : false;
}

function asSelection(opt: ModelOption | undefined): Selection | null {
  if (!opt) return null;
  return { runtime: opt.runtime, provider: opt.provider, model: opt.model };
}

const RECENT_KEY = "recentModels";
const RECENT_MAX = 4;

async function loadRecent(): Promise<void> {
  // The store is also driven by tests, where there is no browser to remember.
  const got = await globalThis.chrome?.storage?.local.get(RECENT_KEY);
  const list = got?.[RECENT_KEY];
  if (Array.isArray(list)) models.recent = list as Selection[];
}

function remember(opt: ModelOption): void {
  const entry = { runtime: opt.runtime, provider: opt.provider, model: opt.model };
  models.recent = [entry, ...models.recent.filter((r) => !sameModel(r, entry))].slice(0, RECENT_MAX);
  // A plain copy: chrome.storage cannot clone a reactive proxy.
  void globalThis.chrome?.storage?.local.set({ [RECENT_KEY]: JSON.parse(JSON.stringify(models.recent)) });
}

export async function loadModels(): Promise<void> {
  models.loading = true;
  models.error = "";
  loadedSignature = runtimeSignature();
  try {
    const [out] = await Promise.all([api().models(), loadRecent().catch(() => {})]);
    models.options = out.models ?? [];
    models.stored = out.default ?? null;
    // A runtime switched off in settings must not stay selected, or the
    // composer chip names something that cannot answer. The stored default can
    // be the disabled one too, so fall through to whatever is still listed.
    if (!models.selection || runtimeDisabled(models.selection)) {
      const preferred = out.default?.runtime && !runtimeDisabled(out.default) ? out.default : null;
      models.selection = preferred ?? asSelection(models.options[0]);
    }
  } catch (err) {
    models.error = err instanceof Error ? err.message : String(err);
  } finally {
    models.loading = false;
  }
}

/**
 * refreshForRuntimes reloads the options after a runtime is enabled, disabled
 * or changes health. The server already excludes disabled runtimes from
 * /v1/models, but nothing refetched it, so the switcher kept offering models
 * from a runtime the user had just switched off.
 *
 * runtime.status also arrives on every scheduled probe, unchanged, hence the
 * signature check.
 */
export async function refreshForRuntimes(): Promise<void> {
  if (runtimeSignature() === loadedSignature) return;
  await loadModels();
}

/**
 * Effort comes along only when the new runtime has a level by that name. Each
 * has its own scale, and the level goes straight onto the agent's command
 * line: Claude Code's "xhigh" carried over to Codex failed every turn.
 */
export function selectModel(opt: ModelOption): void {
  const effort = models.selection?.effort;
  models.selection = {
    runtime: opt.runtime,
    provider: opt.provider,
    model: opt.model,
    effort: effort && opt.effortLevels?.includes(effort) ? effort : undefined,
  };
  remember(opt);
}

export function setEffort(effort: string): void {
  if (models.selection) models.selection.effort = effort || undefined;
}

export async function setDefaultModel(sel: Selection): Promise<void> {
  await api().setDefaultModel(sel);
  await loadModels();
}

/** The option matching the current selection, for the chip and the switcher. */
export const currentOption = computed<ModelOption | undefined>(() =>
  models.options.find((o) => sameModel(o, models.selection)),
);

/**
 * Why the selected model cannot be sent an image, or "" when it can — or when
 * nobody knows, in which case the model gets to say so itself.
 */
export const imageProblem = computed<string>(() => {
  const sel = models.selection;
  if (!sel) return "";
  const rt = connection.runtimes.find((r) => r.id === sel.runtime);
  if (rt && rt.images === undefined) return "Update AI Skope Server to send images";
  if (rt && !rt.images) return `${rt.name} can't be sent images`;
  if (currentOption.value?.images === "no") return `${shortModel(sel.model)} can't see images`;
  return "";
});

/** Effort levels offered by the selected runtime, empty when unsupported. */
export const effortLevels = computed<string[]>(() => currentOption.value?.effortLevels ?? []);

/**
 * The effort choices as shown. None chosen is a choice too — the agent goes by
 * its own setting — and there was no way back to it once a level was picked.
 * An agent with an "auto" of its own already offers the like.
 */
export function effortChoices(levels: string[]): { value: string; label: string }[] {
  const all = levels.map((l) => ({ value: l, label: l }));
  return levels.length && !levels.includes("auto") ? [{ value: "", label: "auto" }, ...all] : all;
}

/** The effort in force, in a word; empty where there is none to speak of. */
export const effortLabel = computed(
  () => effortChoices(effortLevels.value).find((c) => c.value === (models.selection?.effort ?? ""))?.label ?? "",
);

/**
 * The effort worth storing with the selection: a runtime that reports no
 * levels stores none, and the agent decides. The same rule the options page
 * applies, because the server rejects a level a runtime does not take and the
 * two entry points must not disagree about what a saved default contains.
 */
function storableEffort(): string | undefined {
  const effort = models.selection?.effort;
  return effort && effortLevels.value.includes(effort) ? effort : undefined;
}

/**
 * Whether the current selection is already what a fresh pane would start on.
 *
 * Effort is part of the comparison because it is part of a Selection: moving
 * only the level leaves something still worth saving, and a control that read
 * "already the default" there would be lying.
 */
export const selectionIsDefault = computed<boolean>(() => {
  const sel = models.selection;
  const stored = models.stored;
  if (!sel || !stored) return false;
  return (
    sel.runtime === stored.runtime &&
    sel.model === stored.model &&
    (sel.provider ?? "") === (stored.provider ?? "") &&
    (storableEffort() ?? "") === (stored.effort ?? "")
  );
});

/**
 * Stores what the switcher currently has selected as the default, so the
 * moment a user picks a model is the moment they can keep it — the same act
 * that previously meant Settings → Models → Default model.
 *
 * All four fields travel. `Selection` carries runtime, provider, model and
 * effort, the options page saves all four together, and saving three here
 * would quietly discard the level chosen one row above the control.
 */
export async function saveCurrentAsDefault(): Promise<void> {
  const sel = models.selection;
  if (!sel) return;
  await setDefaultModel({
    runtime: sel.runtime,
    provider: sel.provider,
    model: sel.model,
    effort: storableEffort(),
  });
}

/**
 * The dot next to the model name: can this model answer right now.
 *
 * When the selection is not among the listed options — a custom runtime with
 * no providers configured, say — the server is still the authority on whether
 * it can answer, so the connection's own state is used rather than assuming
 * the worst and blocking the composer.
 */
export const modelStatus = computed<"ok" | "degraded" | "offline">(() => {
  if (connection.state !== "online") return "offline";
  const option = currentOption.value;
  if (!option) return models.selection?.runtime ? "ok" : "offline";
  return option.status;
});

export interface ModelGroup {
  key: string;
  runtime: string;
  runtimeName: string;
  provider: string;
  options: ModelOption[];
}

/**
 * Options grouped the way they are told apart: by runtime, then provider.
 *
 * pi, omp and opencode used to share one group, and all three can reach the
 * same model, so the list held rows that read exactly alike and nothing said
 * which agent each would start.
 */
export function groupOptions(options: ModelOption[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const o of options) {
    const provider = o.provider ?? "";
    const key = `${o.runtime}/${provider}`;
    if (!groups.has(key)) {
      groups.set(key, { key, runtime: o.runtime, runtimeName: o.runtimeName, provider, options: [] });
    }
    groups.get(key)!.options.push(o);
  }
  return [...groups.values()];
}

/**
 * The options matching what was typed. Every word has to appear somewhere in
 * the row, in any order, so "pi flash" finds pi's flash models rather than
 * looking for a model with that phrase in its name.
 */
export function searchOptions(options: ModelOption[], query: string): ModelOption[] {
  const words = query.toLowerCase().split(/[\s/]+/).filter(Boolean);
  if (words.length === 0) return options;
  return options.filter((o) => {
    const text = [o.runtime, o.runtimeName, o.provider, o.model, optionName(o)].join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The recent choices that can still be made. */
export const recentOptions = computed<ModelOption[]>(() =>
  models.recent.flatMap((r) => models.options.find((o) => sameModel(o, r)) ?? []),
);
