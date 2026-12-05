import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { snapCenterToCursor } from "@dnd-kit/modifiers";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  buildModelLoadoutPatch,
  formatLoadoutEntryOptionSummary,
  isModelInLoadout,
  modelLoadoutKey,
  placeModelInLoadoutSlot,
  removeLoadoutEntryAt,
  reorderModelLoadout,
  resolveEffectiveModelLoadout,
  toggleModelInLoadout,
  updateLoadoutEntryOptions,
} from "@t3tools/client-runtime/model-loadout";
import {
  selectableProviderOptionChoices,
  replaceDescriptorCurrentValue,
} from "@t3tools/client-runtime/model-traits";
import {
  AuthSettingsWriteScope,
  MAX_MODEL_LOADOUT_ENTRIES,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
} from "@t3tools/contracts";
import {
  buildProviderOptionSelectionsFromDescriptors,
  createModelSelection,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import {
  CheckIcon,
  GripVerticalIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { FastBolt } from "../chat/EffortGlyph";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type DragPayload =
  | { readonly kind: "slot"; readonly selection: ModelSelection }
  | { readonly kind: "catalog"; readonly selection: ModelSelection };

type CatalogDragAction = "replace" | "insert" | "move";

const LOADOUT_SLOT_PREFIX = "loadout-slot:";
const LOADOUT_EMPTY_PREFIX = "loadout-empty:";
const CATALOG_ITEM_PREFIX = "catalog-model:";
const SLOT_REORDER_MARGIN_PX = 64;

const loadoutCollisionDetection: CollisionDetection = (args) => {
  const payload = args.active.data.current as DragPayload | undefined;

  // Catalog drags require the pointer (or rect for keyboard) to actually enter a loadout slot,
  // so releasing back inside the catalog cleanly cancels instead of mutating the nearest slot.
  if (payload?.kind === "catalog") {
    return args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args);
  }

  const slotContainers = args.droppableContainers.filter((container) =>
    String(container.id).startsWith(LOADOUT_SLOT_PREFIX),
  );
  if (slotContainers.length === 0) return [];

  if (args.pointerCoordinates) {
    const { x, y } = args.pointerCoordinates;
    let minLeft = Number.POSITIVE_INFINITY;
    let minTop = Number.POSITIVE_INFINITY;
    let maxRight = Number.NEGATIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const container of args.droppableContainers) {
      const id = String(container.id);
      if (!id.startsWith(LOADOUT_SLOT_PREFIX) && !id.startsWith(LOADOUT_EMPTY_PREFIX)) continue;
      const rect = args.droppableRects.get(container.id);
      if (!rect) continue;
      minLeft = Math.min(minLeft, rect.left);
      minTop = Math.min(minTop, rect.top);
      maxRight = Math.max(maxRight, rect.right);
      maxBottom = Math.max(maxBottom, rect.bottom);
    }
    if (
      Number.isFinite(minLeft) &&
      (x < minLeft - SLOT_REORDER_MARGIN_PX ||
        x > maxRight + SLOT_REORDER_MARGIN_PX ||
        y < minTop - SLOT_REORDER_MARGIN_PX ||
        y > maxBottom + SLOT_REORDER_MARGIN_PX)
    ) {
      return [];
    }
  }

  return closestCenter({ ...args, droppableContainers: slotContainers });
};

function loadoutSlotId(selection: ModelSelection): string {
  return `${LOADOUT_SLOT_PREFIX}${modelLoadoutKey(selection.instanceId, selection.model)}`;
}

function emptySlotId(index: number): string {
  return `${LOADOUT_EMPTY_PREFIX}${index}`;
}

function catalogItemId(instanceId: ProviderInstanceId, slug: string): string {
  return `${CATALOG_ITEM_PREFIX}${modelLoadoutKey(instanceId, slug)}`;
}

function resolveDisplayName(entry: ProviderInstanceEntry | undefined, slug: string): string {
  const model = entry?.models.find((candidate) => candidate.slug === slug);
  return model ? getDisplayModelName(model) : slug;
}

function LoadoutSlotOptionsEditor(props: {
  readonly entry: ProviderInstanceEntry | undefined;
  readonly selection: ModelSelection;
  readonly index: number;
  readonly canWrite: boolean;
  readonly onUpdateOptions: (options: ReadonlyArray<ProviderOptionSelection>) => void;
  readonly onMakeDefault: () => void;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}) {
  const { entry, selection } = props;
  const caps = entry
    ? getProviderModelCapabilities(entry.models, selection.model, entry.driverKind)
    : undefined;
  const descriptors = caps
    ? getProviderOptionDescriptors({
        caps,
        selections: selection.options,
      })
    : [];

  const handleSelectChange = (
    descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>,
    nextValue: string,
  ) => {
    const nextSelections =
      buildProviderOptionSelectionsFromDescriptors(
        replaceDescriptorCurrentValue(descriptors, descriptor.id, nextValue),
      ) ?? [];
    props.onUpdateOptions(nextSelections);
  };

  const handleBooleanChange = (
    descriptor: Extract<ProviderOptionDescriptor, { type: "boolean" }>,
    nextValue: boolean,
  ) => {
    const nextSelections =
      buildProviderOptionSelectionsFromDescriptors(
        replaceDescriptorCurrentValue(descriptors, descriptor.id, nextValue),
      ) ?? [];
    props.onUpdateOptions(nextSelections);
  };

  return (
    <div className="flex w-64 flex-col gap-3 p-3">
      <div className="flex items-center gap-2 border-b border-border/60 pb-2">
        {entry ? (
          <ProviderInstanceIcon
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            accentColor={entry.accentColor}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            className="size-4 shrink-0"
            iconClassName="size-4"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-foreground">
            {resolveDisplayName(entry, selection.model)}
          </div>
          {entry ? (
            <div className="truncate text-2xs text-muted-foreground">{entry.displayName}</div>
          ) : null}
        </div>
      </div>

      {descriptors.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {descriptors.map((descriptor) => {
            if (descriptor.type === "select") {
              const choices = selectableProviderOptionChoices(descriptor);
              if (choices.length === 0) return null;
              const current = getProviderOptionCurrentValue(descriptor, selection);
              return (
                <div key={descriptor.id} className="flex flex-col gap-1">
                  <div className="text-2xs font-medium text-muted-foreground">
                    {descriptor.label}
                  </div>
                  <div
                    role="radiogroup"
                    aria-label={descriptor.label}
                    className="flex flex-col gap-0.5"
                  >
                    {choices.map((choice) => {
                      const active = choice.id === current;
                      return (
                        <button
                          key={choice.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={!props.canWrite}
                          onClick={() => handleSelectChange(descriptor, choice.id)}
                          className={cn(
                            "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors",
                            active
                              ? "bg-accent text-foreground font-medium"
                              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                            !props.canWrite && "cursor-not-allowed opacity-50",
                          )}
                        >
                          <span className="truncate">{choice.label}</span>
                          {active ? (
                            <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
                          ) : choice.isDefault ? (
                            <span className="text-3xs text-muted-foreground/70">
                              <T context="marks the default option">Default</T>
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            }
            const checked = getProviderOptionCurrentValue(descriptor, selection) === true;
            return (
              <label
                key={descriptor.id}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-1 py-0.5 text-xs text-foreground"
              >
                <span className="truncate">{descriptor.label}</span>
                <Switch
                  size="sm"
                  checked={checked}
                  disabled={!props.canWrite}
                  onCheckedChange={(next) => handleBooleanChange(descriptor, next)}
                  aria-label={descriptor.label}
                />
              </label>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>No configurable options for this model.</T>
        </p>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
        {props.index > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!props.canWrite}
            onClick={() => {
              props.onMakeDefault();
              props.onClose();
            }}
          >
            <StarIcon className="size-3" />
            <T>Make default</T>
          </Button>
        ) : (
          <span className="text-2xs text-muted-foreground">
            <T>Default for new threads</T>
          </span>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={!props.canWrite}
          onClick={() => {
            props.onRemove();
            props.onClose();
          }}
        >
          <XIcon className="size-3" />
          <T context="removes a model from the loadout">Remove</T>
        </Button>
      </div>
    </div>
  );
}

const CATALOG_DRAG_OVERLAY_MODIFIERS = [snapCenterToCursor];

function LoadoutSlotCardBody(props: {
  readonly entry: ProviderInstanceEntry | undefined;
  readonly displayName: string;
  readonly subtitle: string | undefined;
  readonly showInstanceBadge: boolean;
  readonly isDefault: boolean;
  readonly isFastWithEffort: boolean;
  readonly showReplaceBadge?: boolean;
}) {
  return (
    <>
      <div className="flex h-24 w-full items-start justify-between gap-2 p-3.5">
        {props.entry ? (
          <ProviderInstanceIcon
            driverKind={props.entry.driverKind}
            displayName={props.entry.displayName}
            accentColor={props.entry.accentColor}
            acpRegistryAgentId={props.entry.acpRegistryAgentId}
            acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
            showBadge={props.showInstanceBadge}
            className="size-7 shrink-0"
            iconClassName="size-7"
            indicatorBackground="var(--card)"
          />
        ) : (
          <span className="flex size-7 items-center justify-center rounded-sm border border-border bg-muted font-mono text-xs text-muted-foreground">
            ?
          </span>
        )}
        <div className="flex items-center gap-1">
          {props.showReplaceBadge ? (
            <span className="rounded-sm border border-primary/50 bg-primary px-1.5 py-0.5 font-mono text-3xs font-medium uppercase tracking-wider text-primary-foreground">
              <T context="drop badge replacing a loadout slot">Replace</T>
            </span>
          ) : props.isDefault ? (
            <span className="rounded-sm border border-input bg-foreground/[0.08] px-1.5 py-0.5 font-mono text-3xs font-medium uppercase tracking-wider text-foreground/75">
              <T context="badge on the default model in loadout">Default</T>
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-15 w-full flex-col justify-center gap-0.5 border-t border-border px-3.5 py-2.5">
        <div className="truncate font-mono text-sm font-medium leading-snug text-foreground">
          {props.displayName}
        </div>
        <div className="flex min-h-4 items-center gap-1 font-mono text-xs leading-tight text-muted-foreground">
          {props.subtitle ? <span className="truncate">{props.subtitle}</span> : null}
          {props.isFastWithEffort ? <FastBolt ultra={false} /> : null}
        </div>
      </div>
    </>
  );
}

function LoadoutSlotCard(props: {
  readonly selection: ModelSelection;
  readonly index: number;
  readonly entry: ProviderInstanceEntry | undefined;
  readonly showInstanceBadge: boolean;
  readonly canWrite: boolean;
  readonly catalogDragAction: CatalogDragAction | null;
  readonly shouldSuppressClick: () => boolean;
  readonly onUpdateOptions: (options: ReadonlyArray<ProviderOptionSelection>) => void;
  readonly onMakeDefault: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const id = loadoutSlotId(props.selection);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({
    id,
    disabled: {
      draggable: !props.canWrite || optionsOpen,
      droppable: !props.canWrite,
    },
    data: { kind: "slot", selection: props.selection } satisfies DragPayload,
  });

  const displayName = resolveDisplayName(props.entry, props.selection.model);
  const summary = formatLoadoutEntryOptionSummary(props.selection, props.entry?.models ?? []);
  const subtitle = summary.effortLabel ?? (summary.isFast ? gt`Fast` : props.entry?.displayName);
  const showCatalogDrop = isOver && !isDragging && props.catalogDragAction !== null;

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      data-loadout-slot={props.index}
      className={cn(
        "group relative flex flex-col border-r border-b border-border bg-card transition-colors select-none",
        props.canWrite && !isDragging && "hover:bg-accent",
        showCatalogDrop && "bg-primary/[0.08] ring-1 ring-inset ring-primary",
        isDragging && "bg-muted opacity-40",
      )}
    >
      <Popover
        open={optionsOpen}
        onOpenChange={(open) => {
          if (open && (isDragging || props.shouldSuppressClick())) return;
          setOptionsOpen(open);
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              onPointerDown={
                props.canWrite && !optionsOpen
                  ? (event) => {
                      listeners?.onPointerDown?.(event);
                    }
                  : undefined
              }
              aria-label={gt`${{ model: displayName }}, slot ${{ slot: props.index + 1 }}. Configure options or drag to reorder.`}
              className={cn(
                "flex h-full w-full flex-col text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                props.canWrite && !optionsOpen
                  ? "cursor-grab active:cursor-grabbing"
                  : "cursor-pointer",
              )}
            />
          }
        >
          <LoadoutSlotCardBody
            entry={props.entry}
            displayName={displayName}
            subtitle={subtitle}
            showInstanceBadge={props.showInstanceBadge}
            isDefault={props.index === 0}
            isFastWithEffort={summary.isFast && Boolean(summary.effortLabel)}
            showReplaceBadge={showCatalogDrop && props.catalogDragAction === "replace"}
          />
        </PopoverTrigger>
        <PopoverPopup align="start" side="bottom" padding="none">
          <LoadoutSlotOptionsEditor
            entry={props.entry}
            selection={props.selection}
            index={props.index}
            canWrite={props.canWrite}
            onUpdateOptions={props.onUpdateOptions}
            onMakeDefault={props.onMakeDefault}
            onRemove={props.onRemove}
            onClose={() => setOptionsOpen(false)}
          />
        </PopoverPopup>
      </Popover>

      {props.canWrite ? (
        <>
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            {...listeners}
            aria-label={gt`Reorder ${{ model: displayName }}`}
            onClick={(event) => event.stopPropagation()}
            className="absolute right-7 bottom-2 flex size-5 cursor-grab touch-none items-center justify-center rounded-sm bg-card/85 text-muted-foreground/65 opacity-0 transition-opacity hover:bg-muted hover:text-foreground active:cursor-grabbing group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [@media(hover:none)]:opacity-100"
          >
            <GripVerticalIcon className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={gt`Remove ${{ model: displayName }} from loadout`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              props.onRemove();
            }}
            className="absolute right-2 bottom-2 flex size-5 cursor-pointer items-center justify-center rounded-sm bg-card/85 text-muted-foreground/70 opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [@media(hover:none)]:opacity-100"
          >
            <XIcon className="size-3" aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  );
}

function EmptyLoadoutSlot(props: {
  readonly index: number;
  readonly isNextEmpty: boolean;
  readonly acceptsDrop: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: emptySlotId(props.index),
    disabled: !props.acceptsDrop,
  });
  const highlighted = isOver && props.acceptsDrop;
  return (
    <div
      ref={setNodeRef}
      data-loadout-empty-slot={props.index}
      className={cn(
        "flex flex-col border-r border-b border-border bg-card/70 transition-colors select-none",
        highlighted && "bg-primary/[0.08] ring-1 ring-inset ring-primary",
      )}
    >
      <div className="flex h-24 w-full items-center justify-center px-3 text-center">
        <span
          className={cn(
            "font-mono text-2xs uppercase tracking-wider transition-colors",
            highlighted
              ? "font-medium text-primary"
              : props.isNextEmpty
                ? "text-muted-foreground"
                : "text-muted-foreground/65",
          )}
        >
          {props.isNextEmpty || highlighted ? (
            <T context="prompt inside the next open model loadout slot">Drop model here</T>
          ) : (
            <T context="label inside an empty model loadout slot">Empty</T>
          )}
        </span>
      </div>
      <div className="flex min-h-15 w-full items-center justify-end border-t border-border px-3.5 py-2.5">
        <span
          className={cn(
            "font-mono text-xs tabular-nums transition-colors",
            highlighted ? "text-primary/80" : "text-muted-foreground/55",
          )}
        >
          {props.index + 1}
        </span>
      </div>
    </div>
  );
}

function CatalogModelRow(props: {
  readonly entry: ProviderInstanceEntry;
  readonly slug: string;
  readonly displayName: string;
  readonly inLoadout: boolean;
  readonly canWrite: boolean;
  readonly shouldSuppressClick: () => boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const selection = createModelSelection(props.entry.instanceId, props.slug);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: catalogItemId(props.entry.instanceId, props.slug),
    disabled: !props.canWrite,
    data: { kind: "catalog", selection } satisfies DragPayload,
  });

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "group flex items-center gap-2 border-b border-border/80 px-3.5 py-3 text-sm leading-snug transition-colors select-none",
        props.inLoadout
          ? "text-foreground hover:bg-accent"
          : "text-foreground/90 hover:bg-accent hover:text-foreground",
        isDragging && "opacity-40",
      )}
    >
      <button
        type="button"
        disabled={!props.canWrite}
        onPointerDown={
          props.canWrite
            ? (event) => {
                listeners?.onPointerDown?.(event);
              }
            : undefined
        }
        onClick={() => {
          if (props.shouldSuppressClick()) return;
          props.onToggle();
        }}
        aria-pressed={props.inLoadout}
        className={cn(
          "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:underline",
          !props.canWrite && "cursor-not-allowed opacity-55",
        )}
      >
        <span className="min-w-0 truncate">{props.displayName}</span>
        {props.inLoadout ? (
          <CheckIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-label={gt`In loadout`}
          />
        ) : null}
      </button>
      {props.canWrite ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={gt`Drag ${{ model: props.displayName }} into loadout`}
          className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground/55 transition-colors hover:text-foreground active:cursor-grabbing focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <GripVerticalIcon className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function ProviderCatalogColumn(props: {
  readonly entry: ProviderInstanceEntry;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly isLegacy?: boolean | undefined;
    readonly isUnavailable?: boolean | undefined;
  }>;
  readonly showInstanceBadge: boolean;
  readonly loadoutEntries: ReadonlyArray<ModelSelection>;
  readonly canWrite: boolean;
  readonly shouldSuppressClick: () => boolean;
  readonly onToggleModel: (instanceId: ProviderInstanceId, slug: string) => void;
  readonly onConfigureProvider: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const [showLegacy, setShowLegacy] = useState(false);
  const isReady = isProviderInstancePickerReady(props.entry);
  const selectableModels = props.models.filter((model) => !model.isUnavailable);
  const currentModels = selectableModels.filter(
    (model) =>
      !model.isLegacy || isModelInLoadout(props.loadoutEntries, props.entry.instanceId, model.slug),
  );
  const legacyModels = selectableModels.filter(
    (model) =>
      model.isLegacy && !isModelInLoadout(props.loadoutEntries, props.entry.instanceId, model.slug),
  );
  const visibleModels = showLegacy ? [...currentModels, ...legacyModels] : currentModels;

  return (
    <div className="flex min-w-44 flex-1 flex-col lg:min-w-[20%]">
      <div className="flex items-center gap-2.5 border-b border-border bg-accent px-3.5 py-3">
        <ProviderInstanceIcon
          driverKind={props.entry.driverKind}
          displayName={props.entry.displayName}
          accentColor={props.entry.accentColor}
          acpRegistryAgentId={props.entry.acpRegistryAgentId}
          acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
          showBadge={props.showInstanceBadge}
          className="size-4 shrink-0"
          iconClassName="size-4"
          indicatorBackground="var(--accent)"
        />
        <span className="min-w-0 truncate text-sm font-normal text-muted-foreground">
          {props.entry.displayName}
        </span>
      </div>

      <div className="flex flex-1 flex-col">
        {!isReady || selectableModels.length === 0 ? (
          <button
            type="button"
            onClick={() => props.onConfigureProvider(props.entry.instanceId)}
            className="flex w-full cursor-pointer items-center justify-center border-b border-border/80 px-3.5 py-3 text-center text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {gt`Configure ${{ provider: props.entry.displayName }}`}
          </button>
        ) : (
          <>
            {visibleModels.map((model) => (
              <CatalogModelRow
                key={model.slug}
                entry={props.entry}
                slug={model.slug}
                displayName={getDisplayModelName(model)}
                inLoadout={isModelInLoadout(
                  props.loadoutEntries,
                  props.entry.instanceId,
                  model.slug,
                )}
                canWrite={props.canWrite}
                shouldSuppressClick={props.shouldSuppressClick}
                onToggle={() => props.onToggleModel(props.entry.instanceId, model.slug)}
              />
            ))}
            {legacyModels.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowLegacy((value) => !value)}
                className="flex w-full cursor-pointer items-center border-b border-border/80 px-3.5 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {showLegacy
                  ? gt({ context: "collapses the list of older models" })`Show less`
                  : gt`${plural(
                      { count: legacyModels.length },
                      {
                        one: part`Show ${{ count: legacyModels.length }} older`,
                        other: part`Show ${{ count: legacyModels.length }} older`,
                      },
                    )}`}
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export function ModelLoadoutSettingsPanel() {
  const gt = useGT();
  const navigate = useNavigate();
  const { target, environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const representative =
    environment ??
    (target
      ? environments.find((candidate) => candidate.environmentId === target.environmentId)
      : undefined);
  const canWrite = useEnvironmentScope(
    representative?.environmentId ?? null,
    AuthSettingsWriteScope,
  );
  const providers =
    (representative?.serverConfig
      ? providersByEnvironment.get(representative.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const visibleProviderEntries = entries
    .filter((entry) => entry.enabled || entry.isDefault)
    .toSorted((left, right) => {
      const leftReady =
        isProviderInstancePickerReady(left) &&
        getAppModelOptionsForInstance(settings, left).some((model) => !model.isUnavailable);
      const rightReady =
        isProviderInstancePickerReady(right) &&
        getAppModelOptionsForInstance(settings, right).some((model) => !model.isUnavailable);
      if (leftReady !== rightReady) return leftReady ? -1 : 1;
      return 0;
    });
  const entryById = new Map(entries.map((entry) => [entry.instanceId, entry] as const));

  const resolvedLoadout = resolveEffectiveModelLoadout({
    modelLoadout: settings.modelLoadout,
    defaultModelSelection: settings.defaultModelSelection,
    favorites: settings.favorites,
    providers: entries.map((entry) => ({
      instanceId: entry.instanceId,
      enabled: entry.enabled,
      isAvailable: entry.isAvailable,
      isReady: isProviderInstancePickerReady(entry),
      models: getAppModelOptionsForInstance(settings, entry),
    })),
  });
  const loadoutEntries = resolvedLoadout.entries;
  const loadoutFull = loadoutEntries.length >= MAX_MODEL_LOADOUT_ENTRIES;
  const emptySlotCount = Math.max(0, MAX_MODEL_LOADOUT_ENTRIES - loadoutEntries.length);

  const [activeDrag, setActiveDrag] = useState<DragPayload | null>(null);
  const suppressClickRef = useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const shouldSuppressClick = () => suppressClickRef.current;

  const releaseClickSuppression = () => {
    requestAnimationFrame(() => {
      suppressClickRef.current = false;
    });
  };

  const commitLoadout = (next: ReadonlyArray<ModelSelection>) => {
    if (!canWrite) return;
    updateSettings(buildModelLoadoutPatch(next));
  };

  const handleToggleCatalogModel = (instanceId: ProviderInstanceId, slug: string) => {
    if (!canWrite) return;
    const exists = isModelInLoadout(loadoutEntries, instanceId, slug);
    if (!exists && loadoutFull) {
      toastManager.add({
        type: "info",
        title: gt`Loadout is full`,
        description: gt`Remove a model or drag this model onto a slot to replace it (max ${{ max: MAX_MODEL_LOADOUT_ENTRIES }}).`,
      });
      return;
    }
    commitLoadout(
      toggleModelInLoadout(
        loadoutEntries,
        createModelSelection(instanceId, slug),
        MAX_MODEL_LOADOUT_ENTRIES,
      ),
    );
  };

  const handleDragStart = (event: DragStartEvent) => {
    const payload = event.active.data.current as DragPayload | undefined;
    if (!payload) return;
    suppressClickRef.current = true;
    setActiveDrag(payload);
  };

  const handleDragCancel = () => {
    setActiveDrag(null);
    releaseClickSuppression();
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDrag(null);
    releaseClickSuppression();
    if (!canWrite) return;
    const payload = event.active.data.current as DragPayload | undefined;
    const overId = event.over ? String(event.over.id) : null;
    if (!payload || !overId) return;

    let targetIndex = -1;
    if (overId.startsWith(LOADOUT_SLOT_PREFIX)) {
      targetIndex = loadoutEntries.findIndex((entry) => loadoutSlotId(entry) === overId);
    } else if (overId.startsWith(LOADOUT_EMPTY_PREFIX)) {
      const parsed = Number.parseInt(overId.slice(LOADOUT_EMPTY_PREFIX.length), 10);
      if (Number.isFinite(parsed)) targetIndex = parsed;
    }

    if (targetIndex < 0) return;

    if (payload.kind === "slot") {
      const fromIndex = loadoutEntries.findIndex(
        (entry) => loadoutSlotId(entry) === String(event.active.id),
      );
      if (fromIndex < 0) return;
      const clamped = Math.min(targetIndex, loadoutEntries.length - 1);
      if (clamped !== fromIndex) {
        commitLoadout(reorderModelLoadout(loadoutEntries, fromIndex, clamped));
      }
      return;
    }

    commitLoadout(
      placeModelInLoadoutSlot(
        loadoutEntries,
        payload.selection,
        targetIndex,
        MAX_MODEL_LOADOUT_ENTRIES,
      ),
    );
  };

  const handleConfigureProvider = (instanceId: ProviderInstanceId) => {
    void navigate({
      to: "/settings/providers",
      ...(representative
        ? { search: { environmentId: representative.environmentId, instanceId } }
        : {}),
    });
  };

  const activeDragEntry = activeDrag ? entryById.get(activeDrag.selection.instanceId) : undefined;
  const activeDragSlotIndex =
    activeDrag?.kind === "slot"
      ? loadoutEntries.findIndex(
          (entry) =>
            entry.instanceId === activeDrag.selection.instanceId &&
            entry.model === activeDrag.selection.model,
        )
      : -1;
  const activeDragSummary =
    activeDrag?.kind === "slot"
      ? formatLoadoutEntryOptionSummary(activeDrag.selection, activeDragEntry?.models ?? [])
      : null;
  const activeDragSubtitle = activeDragSummary
    ? (activeDragSummary.effortLabel ??
      (activeDragSummary.isFast ? gt`Fast` : activeDragEntry?.displayName))
    : undefined;
  const catalogDragAction: CatalogDragAction | null =
    activeDrag?.kind === "catalog"
      ? isModelInLoadout(
          loadoutEntries,
          activeDrag.selection.instanceId,
          activeDrag.selection.model,
        )
        ? "move"
        : loadoutFull
          ? "replace"
          : "insert"
      : null;
  const slotIds = loadoutEntries.map(loadoutSlotId);

  return (
    <SettingsPageContainer width="expanded" hideScopeSentence>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-baseline gap-2.5">
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                <T>Default models</T>
              </h1>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {loadoutEntries.length} / {MAX_MODEL_LOADOUT_ENTRIES}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Drag to reorder, or click a slot to configure.</T>
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!resolvedLoadout.isAutomatic ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={!canWrite}
                onClick={() => updateSettings({ modelLoadout: null })}
              >
                <RotateCcwIcon className="size-3.5" />
                <T>Reset to automatic</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/providers" })}
            >
              <SlidersHorizontalIcon className="size-3.5" />
              <T>Manage providers</T>
            </Button>
          </div>
        </div>

        <DndContext
          sensors={sensors}
          collisionDetection={loadoutCollisionDetection}
          onDragStart={handleDragStart}
          onDragCancel={handleDragCancel}
          onDragEnd={handleDragEnd}
        >
          <div id="model-loadout" className="space-y-7">
            <SortableContext items={slotIds} strategy={rectSortingStrategy}>
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="-mr-px -mb-px grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
                  {loadoutEntries.map((selection, index) => {
                    const entry = entryById.get(selection.instanceId);
                    return (
                      <LoadoutSlotCard
                        key={loadoutSlotId(selection)}
                        selection={selection}
                        index={index}
                        entry={entry}
                        showInstanceBadge={
                          entry !== undefined && shouldShowInstanceBadge(entry, entries)
                        }
                        canWrite={canWrite}
                        catalogDragAction={catalogDragAction}
                        shouldSuppressClick={shouldSuppressClick}
                        onUpdateOptions={(options) =>
                          commitLoadout(updateLoadoutEntryOptions(loadoutEntries, index, options))
                        }
                        onMakeDefault={() =>
                          commitLoadout(reorderModelLoadout(loadoutEntries, index, 0))
                        }
                        onRemove={() => commitLoadout(removeLoadoutEntryAt(loadoutEntries, index))}
                      />
                    );
                  })}
                  {Array.from({ length: emptySlotCount }, (_, offset) => {
                    const slotIndex = loadoutEntries.length + offset;
                    return (
                      <EmptyLoadoutSlot
                        key={emptySlotId(slotIndex)}
                        index={slotIndex}
                        isNextEmpty={offset === 0}
                        acceptsDrop={activeDrag?.kind === "catalog"}
                      />
                    );
                  })}
                </div>
              </div>
            </SortableContext>

            <div className="overflow-hidden rounded-lg border border-border bg-card">
              {visibleProviderEntries.length === 0 ? (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  <T>No providers available on this environment yet.</T>
                </div>
              ) : (
                <ScrollArea chainVerticalScroll focusRing={false}>
                  <div className="-mb-px flex w-full divide-x divide-border">
                    {visibleProviderEntries.map((entry) => (
                      <ProviderCatalogColumn
                        key={entry.instanceId}
                        entry={entry}
                        models={getAppModelOptionsForInstance(settings, entry)}
                        showInstanceBadge={shouldShowInstanceBadge(entry, entries)}
                        loadoutEntries={loadoutEntries}
                        canWrite={canWrite}
                        shouldSuppressClick={shouldSuppressClick}
                        onToggleModel={handleToggleCatalogModel}
                        onConfigureProvider={handleConfigureProvider}
                      />
                    ))}
                  </div>
                </ScrollArea>
              )}
            </div>
          </div>

          <DragOverlay
            dropAnimation={null}
            {...(activeDrag?.kind === "catalog"
              ? { modifiers: CATALOG_DRAG_OVERLAY_MODIFIERS }
              : {})}
          >
            {activeDrag?.kind === "slot" ? (
              <div className="flex w-full cursor-grabbing flex-col overflow-hidden rounded-lg border border-border bg-card shadow-lg select-none">
                <LoadoutSlotCardBody
                  entry={activeDragEntry}
                  displayName={resolveDisplayName(activeDragEntry, activeDrag.selection.model)}
                  subtitle={activeDragSubtitle}
                  showInstanceBadge={
                    activeDragEntry !== undefined &&
                    shouldShowInstanceBadge(activeDragEntry, entries)
                  }
                  isDefault={activeDragSlotIndex === 0}
                  isFastWithEffort={Boolean(
                    activeDragSummary?.isFast && activeDragSummary.effortLabel,
                  )}
                />
              </div>
            ) : activeDrag ? (
              <div className="flex max-w-60 cursor-grabbing items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-sm font-medium text-foreground shadow-lg select-none">
                {activeDragEntry ? (
                  <ProviderInstanceIcon
                    driverKind={activeDragEntry.driverKind}
                    displayName={activeDragEntry.displayName}
                    accentColor={activeDragEntry.accentColor}
                    acpRegistryAgentId={activeDragEntry.acpRegistryAgentId}
                    acpRegistryIconUrl={activeDragEntry.acpRegistryIconUrl}
                    className="size-4 shrink-0"
                    iconClassName="size-4"
                  />
                ) : null}
                <span className="truncate">
                  {resolveDisplayName(activeDragEntry, activeDrag.selection.model)}
                </span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>

        {!canWrite ? (
          <p className="text-xs text-muted-foreground">
            <T>This connection lacks permission to change settings on the selected environment.</T>
          </p>
        ) : null}
      </div>
    </SettingsPageContainer>
  );
}
