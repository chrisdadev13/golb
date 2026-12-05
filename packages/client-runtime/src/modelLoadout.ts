import {
  ANTIGRAVITY_DEFAULT_MODEL,
  MAX_MODEL_LOADOUT_ENTRIES,
  type ModelLoadout,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  createModelSelection,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";

import { isReasoningControl } from "./modelTraits.ts";

export interface ModelLoadoutModelSource {
  readonly slug: string;
  readonly isDefault?: boolean | undefined;
  readonly isLegacy?: boolean | undefined;
  readonly isUnavailable?: boolean | undefined;
  readonly capabilities?: ServerProviderModel["capabilities"] | undefined;
}

export interface ModelLoadoutProviderSource {
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  readonly isAvailable: boolean;
  readonly isReady: boolean;
  readonly models: ReadonlyArray<ModelLoadoutModelSource>;
}

export interface ResolvedModelLoadout {
  readonly entries: ReadonlyArray<ModelSelection>;
  readonly isAutomatic: boolean;
}

export function modelLoadoutKey(instanceId: ProviderInstanceId, model: string): string {
  return `${instanceId}:${model}`;
}

export function isModelInLoadout(
  entries: ReadonlyArray<ModelSelection>,
  instanceId: ProviderInstanceId,
  model: string,
): boolean {
  return entries.some((entry) => entry.instanceId === instanceId && entry.model === model);
}

function isPickableAutomaticModel(model: ModelLoadoutModelSource): boolean {
  return (
    model.slug.trim().length > 0 &&
    model.slug !== ANTIGRAVITY_DEFAULT_MODEL &&
    model.isUnavailable !== true
  );
}

/**
 * Resolves the user's effective model loadout. When no explicit loadout is saved (`null`),
 * derives an initial curated set from the default model, favorites, and ready providers so
 * the loadout picker works out of the box.
 */
export function resolveEffectiveModelLoadout(input: {
  readonly modelLoadout: ModelLoadout | null | undefined;
  readonly defaultModelSelection: ModelSelection | null | undefined;
  readonly favorites?: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
  }>;
  readonly providers: ReadonlyArray<ModelLoadoutProviderSource>;
  readonly maxAutomatic?: number;
}): ResolvedModelLoadout {
  if (input.modelLoadout !== null && input.modelLoadout !== undefined) {
    return { entries: input.modelLoadout.slice(0, MAX_MODEL_LOADOUT_ENTRIES), isAutomatic: false };
  }

  const maxAutomatic = Math.max(
    1,
    Math.min(input.maxAutomatic ?? MAX_MODEL_LOADOUT_ENTRIES, MAX_MODEL_LOADOUT_ENTRIES),
  );
  const providerById = new Map(input.providers.map((provider) => [provider.instanceId, provider]));
  const entries: ModelSelection[] = [];
  const seen = new Set<string>();

  const pushIfNew = (selection: ModelSelection) => {
    if (entries.length >= maxAutomatic) return;
    const key = modelLoadoutKey(selection.instanceId, selection.model);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(selection);
  };

  if (input.defaultModelSelection) {
    const provider = providerById.get(input.defaultModelSelection.instanceId);
    if (provider?.enabled && provider.isAvailable && input.defaultModelSelection.model.trim()) {
      pushIfNew(input.defaultModelSelection);
    }
  }

  for (const favorite of input.favorites ?? []) {
    const provider = providerById.get(favorite.provider);
    if (!provider?.enabled || !provider.isAvailable) continue;
    const hasModel =
      provider.models.length === 0 ||
      provider.models.some((model) => model.slug === favorite.model && !model.isUnavailable);
    if (hasModel) {
      pushIfNew(createModelSelection(favorite.provider, favorite.model));
    }
  }

  const readyProviders = input.providers
    .filter((provider) => provider.enabled && provider.isAvailable && provider.isReady)
    .sort((left, right) => {
      const leftIsDev = String(left.instanceId) === "devReplay" ? 1 : 0;
      const rightIsDev = String(right.instanceId) === "devReplay" ? 1 : 0;
      return leftIsDev - rightIsDev;
    });

  for (const provider of readyProviders) {
    const defaultModel =
      provider.models.find((model) => isPickableAutomaticModel(model) && model.isDefault) ??
      provider.models.find((model) => isPickableAutomaticModel(model) && !model.isLegacy);
    if (defaultModel) {
      pushIfNew(createModelSelection(provider.instanceId, defaultModel.slug));
    }
  }

  // Round-robin remaining non-legacy models across ready providers for a balanced starter loadout.
  const queues = readyProviders.map((provider) => ({
    instanceId: provider.instanceId,
    models: provider.models.filter((model) => isPickableAutomaticModel(model) && !model.isLegacy),
    cursor: 0,
  }));
  let progressed = true;
  while (entries.length < maxAutomatic && progressed) {
    progressed = false;
    for (const queue of queues) {
      while (queue.cursor < queue.models.length) {
        const candidate = queue.models[queue.cursor++]!;
        const key = modelLoadoutKey(queue.instanceId, candidate.slug);
        if (seen.has(key)) continue;
        pushIfNew(createModelSelection(queue.instanceId, candidate.slug));
        progressed = true;
        break;
      }
      if (entries.length >= maxAutomatic) break;
    }
  }

  return { entries, isAutomatic: true };
}

export function toggleModelInLoadout(
  entries: ReadonlyArray<ModelSelection>,
  selection: ModelSelection,
  maxEntries = MAX_MODEL_LOADOUT_ENTRIES,
): ReadonlyArray<ModelSelection> {
  const existingIndex = entries.findIndex(
    (entry) => entry.instanceId === selection.instanceId && entry.model === selection.model,
  );
  if (existingIndex >= 0) {
    return entries.filter((_, index) => index !== existingIndex);
  }
  if (entries.length >= maxEntries) {
    return entries;
  }
  return [...entries, selection];
}

export function placeModelInLoadoutSlot(
  entries: ReadonlyArray<ModelSelection>,
  selection: ModelSelection,
  targetIndex: number,
  maxEntries = MAX_MODEL_LOADOUT_ENTRIES,
): ReadonlyArray<ModelSelection> {
  const existingIndex = entries.findIndex(
    (entry) => entry.instanceId === selection.instanceId && entry.model === selection.model,
  );
  if (existingIndex >= 0) {
    const clampedTarget = Math.max(0, Math.min(targetIndex, entries.length - 1));
    return reorderModelLoadout(entries, existingIndex, clampedTarget);
  }
  const next = [...entries];
  if (next.length >= maxEntries) {
    const replaceIndex = Math.max(0, Math.min(targetIndex, next.length - 1));
    next[replaceIndex] = selection;
    return next;
  }
  const insertIndex = Math.max(0, Math.min(targetIndex, next.length));
  next.splice(insertIndex, 0, selection);
  return next;
}

export function reorderModelLoadout(
  entries: ReadonlyArray<ModelSelection>,
  fromIndex: number,
  toIndex: number,
): ReadonlyArray<ModelSelection> {
  if (
    fromIndex < 0 ||
    fromIndex >= entries.length ||
    toIndex < 0 ||
    toIndex >= entries.length ||
    fromIndex === toIndex
  ) {
    return entries;
  }
  const next = [...entries];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return entries;
  next.splice(toIndex, 0, moved);
  return next;
}

export function updateLoadoutEntryOptions(
  entries: ReadonlyArray<ModelSelection>,
  index: number,
  options: ReadonlyArray<ProviderOptionSelection>,
): ReadonlyArray<ModelSelection> {
  const target = entries[index];
  if (!target) return entries;
  const updated = createModelSelection(target.instanceId, target.model, options);
  return entries.map((entry, entryIndex) => (entryIndex === index ? updated : entry));
}

export function removeLoadoutEntryAt(
  entries: ReadonlyArray<ModelSelection>,
  index: number,
): ReadonlyArray<ModelSelection> {
  if (index < 0 || index >= entries.length) return entries;
  return entries.filter((_, entryIndex) => entryIndex !== index);
}

/** Keeps the first loadout slot synchronized as the environment's default model. */
export function buildModelLoadoutPatch(
  entries: ReadonlyArray<ModelSelection>,
): Pick<ServerSettingsPatch, "modelLoadout" | "defaultModelSelection"> {
  const clamped = entries.slice(0, MAX_MODEL_LOADOUT_ENTRIES);
  return {
    modelLoadout: [...clamped],
    defaultModelSelection: clamped[0] ?? null,
  };
}

export interface LoadoutOptionSummary {
  readonly effortLabel: string | null;
  readonly isFast: boolean;
}

/**
 * Formats the short inline option summary shown beside a loadout model's name
 * (e.g., "Medium", "Extra", "High", and whether Fast mode is enabled).
 */
export function formatLoadoutEntryOptionSummary(
  entry: ModelSelection,
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "capabilities">>,
): LoadoutOptionSummary {
  const model = models.find((candidate) => candidate.slug === entry.model);
  const descriptors = model?.capabilities?.optionDescriptors ?? [];
  const reasoningDescriptor = descriptors.find(isReasoningControl) ?? null;

  let effortLabel: string | null = null;
  if (reasoningDescriptor) {
    if (reasoningDescriptor.type === "boolean") {
      const value = getProviderOptionCurrentValue(reasoningDescriptor, entry);
      if (value === true) effortLabel = reasoningDescriptor.label;
    } else {
      const label = getProviderOptionCurrentLabel(reasoningDescriptor, entry);
      if (label && label !== "Unknown") {
        effortLabel = label;
      }
    }
  }

  let isFast = false;
  for (const descriptor of descriptors) {
    if (descriptor.id === "fastMode" && descriptor.type === "boolean") {
      if (getProviderOptionCurrentValue(descriptor, entry) === true) {
        isFast = true;
      }
    } else if (descriptor.id === "serviceTier" && descriptor.type === "select") {
      const value = getProviderOptionCurrentValue(descriptor, entry);
      const selectedOption = descriptor.options.find((option) => option.id === value);
      if (selectedOption?.label === "Fast" || selectedOption?.label === "Ultrafast") {
        isFast = true;
      }
    }
  }

  return { effortLabel, isFast };
}
