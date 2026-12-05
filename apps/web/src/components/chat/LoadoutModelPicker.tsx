import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  buildModelLoadoutPatch,
  formatLoadoutEntryOptionSummary,
  isModelInLoadout,
  modelLoadoutKey,
  reorderModelLoadout,
  resolveEffectiveModelLoadout,
  toggleModelInLoadout,
} from "@t3tools/client-runtime/model-loadout";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@t3tools/client-runtime/providerUpdateRequiredModels";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  MAX_MODEL_LOADOUT_ENTRIES,
  type EnvironmentId,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type ResolvedKeybindingsConfig,
  type RuntimeMode,
  type ServerSettings,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { createModelSelection, resolveSelectableModel } from "@t3tools/shared/model";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { useEnvironmentModelPreferences } from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { TooltipProvider } from "../ui/tooltip";
import { ChatGptSharingControl } from "./ChatGptSharingControl";
import { composerFloatingLayerProps, focusCheckedPermission } from "./composerEventScope";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { FastBolt } from "./EffortGlyph";
import { resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getDisplayModelName, type ModelEsque } from "./providerIconUtils";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

interface LoadoutRowItem {
  readonly key: string;
  readonly selection: ModelSelection;
  readonly displayName: string;
  readonly entry: ProviderInstanceEntry;
  readonly effortLabel: string | null;
  readonly isFast: boolean;
  readonly isUnavailable: boolean;
  readonly isInLoadout: boolean;
  readonly loadoutIndex: number;
  readonly disabledReason: string | null;
}

interface SearchRowItem {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly slug: string;
  readonly name: string;
  readonly shortName?: string;
  readonly subProvider?: string;
  readonly badge?: "new";
  readonly isUnavailable?: boolean;
  readonly entry: ProviderInstanceEntry;
  readonly disabledReason: string | null;
}

function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- capture-phase window keydown listener for picker jump shortcuts
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  }, []);
  return null;
}

function splitOptionDescriptors(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const effort = selects.find(isReasoningControl) ?? toggles.find(isReasoningControl) ?? null;
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;

  const fastChoices = speedSelect ? selectableProviderOptionChoices(speedSelect) : [];
  const fastServiceTierOption = fastChoices.find(
    (option) => option.id === "fast" || option.label === "Fast",
  );
  const standardServiceTierOption = fastChoices.find(
    (option) => option.id === "default" || option.label === "Standard" || option.label === "Normal",
  );
  const serviceTierAsSwitch =
    speedSelect !== null &&
    fastChoices.length === 2 &&
    fastServiceTierOption !== undefined &&
    standardServiceTierOption !== undefined
      ? {
          descriptor: speedSelect,
          fastId: fastServiceTierOption.id,
          standardId: standardServiceTierOption.id,
        }
      : null;

  const otherSelects = selects.filter(
    (descriptor) =>
      descriptor !== effort && (serviceTierAsSwitch !== null ? descriptor !== speedSelect : true),
  );
  const otherToggles = toggles.filter(
    (descriptor) =>
      descriptor !== effort && descriptor !== fastToggle && descriptor !== ultracodeToggle,
  );

  return {
    effort,
    fastToggle,
    serviceTierAsSwitch,
    ultracodeToggle,
    otherSelects,
    otherToggles,
  };
}

const OPTION_ROW_CLASS =
  "flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-sm text-foreground outline-none transition-colors hover:bg-foreground/[0.07] focus-visible:bg-foreground/[0.07] disabled:cursor-not-allowed disabled:opacity-50";

function SelectOptionMenuRow(props: {
  readonly descriptor: SelectDescriptor;
  readonly traits: ReturnType<typeof useTraitsSelection>;
  readonly locked?: boolean;
  readonly isEffort?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(props.descriptor);
  const value = props.traits.selectValue(props.descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? value ?? "";

  return (
    <Menu
      open={open}
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            disabled={props.locked}
            data-effort-row={props.isEffort ? true : undefined}
            data-composer-effort-trigger={props.isEffort ? true : undefined}
            aria-label={`${props.descriptor.label}: ${current}`}
            className={cn(OPTION_ROW_CLASS, "data-popup-open:bg-foreground/[0.07]")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
          />
        }
      >
        <span className="truncate font-normal text-foreground">{props.descriptor.label}</span>
        <span className="flex min-w-0 shrink-0 items-center gap-1 text-muted-foreground">
          <span className="max-w-28 truncate text-sm">{current}</span>
          <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
        </span>
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        sideOffset={8}
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        className="min-w-44 max-w-68"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onBlur={(event) => {
          const container = event.currentTarget.parentElement ?? event.currentTarget;
          if (
            event.relatedTarget instanceof Node &&
            !container.contains(event.relatedTarget) &&
            !triggerRef.current?.contains(event.relatedTarget)
          ) {
            setOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        {props.locked ? (
          <div className="px-2.5 py-1.5 text-xs text-muted-foreground">
            {messages(ULTRATHINK_IN_BODY_NOTE)}
          </div>
        ) : null}
        <MenuRadioGroup
          aria-label={props.descriptor.label}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) props.traits.changeSelect(props.descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex w-full items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{choice.label}</span>
                  {choice.description ? (
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                {choice.isDefault ? (
                  <span className="text-xs text-muted-foreground/70">
                    {gt({ context: "marks the default option" })`Default`}
                  </span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function ActiveModelOptionsSection(props: {
  readonly traits: TraitsSelectionInput | null;
  readonly fastShortcutLabel: string | null;
  readonly runtimeMode?: RuntimeMode;
  readonly runtimeModeOptions?: ReadonlyArray<RuntimeModeOption>;
  readonly onRuntimeModeChange?: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const permissionsTriggerRef = useRef<HTMLButtonElement>(null);

  const traitsState = props.traits ? (
    <ActiveModelTraitsRows traits={props.traits} fastShortcutLabel={props.fastShortcutLabel} />
  ) : null;

  const currentPermission = props.runtimeModeOptions?.find(
    (option) => option.mode === props.runtimeMode,
  );
  const showPermissions =
    currentPermission !== undefined &&
    props.runtimeMode !== undefined &&
    props.runtimeModeOptions !== undefined &&
    props.onRuntimeModeChange !== undefined;

  if (!traitsState && !showPermissions) return null;

  return (
    <div className="border-t border-border/70 px-1.5 py-1.5" data-model-picker-effort>
      {traitsState}
      {showPermissions ? (
        <Menu
          open={permissionsOpen}
          modal={false}
          onOpenChange={setPermissionsOpen}
          onOpenChangeComplete={(open) => {
            if (open) focusCheckedPermission(permissionsTriggerRef.current);
          }}
        >
          <MenuTrigger
            render={
              <button
                ref={permissionsTriggerRef}
                type="button"
                data-composer-permissions-trigger
                aria-label={gt`Permissions: ${{ mode: currentPermission.label }}`}
                className={cn(OPTION_ROW_CLASS, "data-popup-open:bg-foreground/[0.07]")}
              />
            }
          >
            <span className="truncate font-normal text-foreground">
              <T>Permissions</T>
            </span>
            <span className="flex min-w-0 shrink-0 items-center gap-1 text-muted-foreground">
              <span className="max-w-28 truncate text-sm">{currentPermission.label}</span>
              <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
            </span>
          </MenuTrigger>
          <MenuPopup
            side="right"
            align="end"
            sideOffset={8}
            collisionAvoidance={{ fallbackAxisSide: "end" }}
            {...composerFloatingLayerProps}
            onBlur={(event) => {
              const container = event.currentTarget.parentElement ?? event.currentTarget;
              if (
                event.relatedTarget instanceof Node &&
                !container.contains(event.relatedTarget) &&
                !permissionsTriggerRef.current?.contains(event.relatedTarget)
              ) {
                setPermissionsOpen(false);
              }
            }}
          >
            <ComposerPermissionsSection
              runtimeMode={props.runtimeMode!}
              runtimeModeOptions={props.runtimeModeOptions!}
              onRuntimeModeChange={props.onRuntimeModeChange!}
            />
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}

function ActiveModelTraitsRows(props: {
  readonly traits: TraitsSelectionInput;
  readonly fastShortcutLabel: string | null;
}) {
  const gt = useGT();
  const traits = useTraitsSelection(props.traits);
  if (traits.modelIsUnavailable) return null;

  const { effort, fastToggle, serviceTierAsSwitch, ultracodeToggle, otherSelects, otherToggles } =
    splitOptionDescriptors(traits.selectDescriptors, traits.booleanDescriptors);

  const hasAny =
    effort !== null ||
    fastToggle !== null ||
    serviceTierAsSwitch !== null ||
    ultracodeToggle !== null ||
    otherSelects.length > 0 ||
    otherToggles.length > 0;

  if (!hasAny) return null;

  const effortLocked =
    effort?.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;

  const fastChecked = fastToggle
    ? fastToggle.currentValue === true
    : serviceTierAsSwitch
      ? traits.selectValue(serviceTierAsSwitch.descriptor) === serviceTierAsSwitch.fastId
      : false;

  const handleFastChange = (next: boolean) => {
    if (fastToggle) {
      traits.changeBoolean(fastToggle.id, next);
    } else if (serviceTierAsSwitch) {
      traits.changeSelect(
        serviceTierAsSwitch.descriptor,
        next ? serviceTierAsSwitch.fastId : serviceTierAsSwitch.standardId,
      );
    }
  };

  return (
    <>
      {effort ? (
        effort.type === "select" ? (
          <SelectOptionMenuRow descriptor={effort} traits={traits} locked={effortLocked} isEffort />
        ) : (
          <label className={cn(OPTION_ROW_CLASS, "has-focus-visible:bg-foreground/[0.07]")}>
            <span className="truncate font-normal text-foreground">{effort.label}</span>
            <Switch
              size="sm"
              checked={effort.currentValue === true}
              onCheckedChange={(next) => traits.changeBoolean(effort.id, next)}
              aria-label={effort.label}
              data-effort-row
            />
          </label>
        )
      ) : null}

      {fastToggle || serviceTierAsSwitch ? (
        <label className={cn(OPTION_ROW_CLASS, "has-focus-visible:bg-foreground/[0.07]")}>
          <span className="flex items-center gap-1.5 truncate font-normal text-foreground">
            {gt({ context: "response speed" })`Fast`}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {props.fastShortcutLabel ? (
              <span className="text-xs text-muted-foreground/75">{props.fastShortcutLabel}</span>
            ) : null}
            <Switch
              size="sm"
              checked={fastChecked}
              onCheckedChange={handleFastChange}
              aria-label={gt({ context: "response speed" })`Fast`}
            />
          </span>
        </label>
      ) : null}

      {ultracodeToggle ? (
        <label className={cn(OPTION_ROW_CLASS, "has-focus-visible:bg-foreground/[0.07]")}>
          <span className="flex items-center gap-1.5 truncate font-normal text-foreground">
            <WorkflowIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            {ultracodeToggle.label}
          </span>
          <Switch
            size="sm"
            checked={ultracodeToggle.currentValue === true}
            onCheckedChange={(next) => traits.changeBoolean(ultracodeToggle.id, next)}
            aria-label={ultracodeToggle.label}
          />
        </label>
      ) : null}

      {otherSelects.map((descriptor) => (
        <SelectOptionMenuRow key={descriptor.id} descriptor={descriptor} traits={traits} />
      ))}

      {otherToggles.map((descriptor) => (
        <label
          key={descriptor.id}
          className={cn(OPTION_ROW_CLASS, "has-focus-visible:bg-foreground/[0.07]")}
        >
          <span className="truncate font-normal text-foreground">{descriptor.label}</span>
          <Switch
            size="sm"
            checked={descriptor.currentValue === true}
            onCheckedChange={(next) => traits.changeBoolean(descriptor.id, next)}
            aria-label={descriptor.label}
          />
        </label>
      ))}
    </>
  );
}

interface LoadoutRowProps {
  readonly item: LoadoutRowItem;
  readonly isSelected: boolean;
  readonly isHighlighted: boolean;
  readonly showInstanceBadge: boolean;
  readonly shortcutLabel: string | null;
  readonly showDragSlot: boolean;
  readonly isDragActive: boolean;
  readonly canPinCurrent: boolean;
  readonly onHighlight: () => void;
  readonly onSelect: (additive: boolean) => void;
  readonly onPinCurrent?: () => void;
}

function LoadoutRowView({
  setNodeRef,
  rowStyle,
  isDragging,
  dragHandle,
  ...props
}: LoadoutRowProps & {
  readonly setNodeRef?: (node: HTMLElement | null) => void;
  readonly rowStyle?: CSSProperties;
  readonly isDragging?: boolean;
  readonly dragHandle?: ReactNode;
}) {
  const gt = useGT();
  const selectButton = (
    <button
      type="button"
      disabled={Boolean(props.item.disabledReason)}
      onClick={(event) => props.onSelect(event.shiftKey)}
      className={cn(
        "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none",
        props.item.disabledReason && "cursor-not-allowed",
        isDragging && "cursor-grabbing",
      )}
    >
      <ProviderInstanceIcon
        driverKind={props.item.entry.driverKind}
        displayName={props.item.entry.displayName}
        accentColor={props.item.entry.accentColor}
        acpRegistryAgentId={props.item.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.item.entry.acpRegistryIconUrl}
        showBadge={props.showInstanceBadge}
        className="size-4 shrink-0"
        iconClassName="size-4"
        indicatorBackground="var(--popover)"
        badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-3 min-w-3 px-0.5 text-5xs"
      />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
        <span className="truncate font-normal text-foreground">{props.item.displayName}</span>
        {props.item.effortLabel ? (
          <span className="shrink-0 text-xs text-muted-foreground">{props.item.effortLabel}</span>
        ) : null}
        {props.item.isFast ? <FastBolt ultra={false} /> : null}
        {props.item.isUnavailable ? (
          <Badge variant="outline" size="sm">
            <T context="badge on a model that cannot be selected">Unavailable</T>
          </Badge>
        ) : null}
      </span>
    </button>
  );

  return (
    <div
      ref={setNodeRef}
      style={rowStyle}
      role="option"
      aria-selected={props.isSelected}
      aria-disabled={Boolean(props.item.disabledReason)}
      data-loadout-picker-row={props.item.key}
      onPointerMove={props.isDragActive ? undefined : props.onHighlight}
      className={cn(
        "group relative flex h-9 w-full items-center gap-2 rounded-lg px-2 text-sm transition-colors select-none",
        props.isSelected
          ? "bg-foreground/[0.09] text-foreground"
          : props.isHighlighted && !props.isDragActive
            ? "bg-foreground/[0.06] text-foreground"
            : props.isDragActive
              ? "text-foreground/90"
              : "text-foreground/90 hover:bg-foreground/[0.06]",
        props.item.disabledReason && "opacity-50",
        isDragging && "z-20 cursor-grabbing bg-popover shadow-md ring-1 ring-border",
      )}
    >
      {dragHandle ? (
        dragHandle
      ) : props.showDragSlot ? (
        <span className="w-4 shrink-0" aria-hidden="true" />
      ) : null}

      {props.item.disabledReason ? (
        <SharedTooltipTrigger
          render={selectButton}
          label={props.item.disabledReason}
          side="left"
          align="center"
        />
      ) : (
        selectButton
      )}

      <div className="flex shrink-0 items-center gap-1.5">
        {props.canPinCurrent && props.onPinCurrent ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Add ${{ model: props.item.displayName }} to loadout`}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onPinCurrent?.();
                }}
              >
                <PlusIcon className="size-3" />
              </Button>
            }
            label={gt`Add to loadout`}
          />
        ) : null}
        {props.isSelected ? (
          <CheckIcon className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
        ) : props.shortcutLabel ? (
          <span className="font-sans text-xs tracking-tight text-muted-foreground/75">
            {props.shortcutLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function SortableLoadoutRow(props: LoadoutRowProps & { readonly canDrag: boolean }) {
  const gt = useGT();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: props.item.key,
    disabled: !props.canDrag,
  });

  return (
    <LoadoutRowView
      {...props}
      setNodeRef={setNodeRef}
      rowStyle={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      isDragging={isDragging}
      dragHandle={
        props.canDrag ? (
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            {...listeners}
            aria-label={gt`Reorder ${{ model: props.item.displayName }}`}
            onClick={(event) => event.stopPropagation()}
            className="flex size-5 -ms-0.5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/45 transition-colors hover:text-muted-foreground active:cursor-grabbing focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <GripVerticalIcon className="size-3.5" aria-hidden="true" />
          </button>
        ) : undefined
      }
    />
  );
}

export const LoadoutModelPicker = memo(function LoadoutModelPicker({
  searchInputRef,
  ...props
}: {
  environmentId: EnvironmentId | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { readonly modelOptions?: ReadonlyArray<ProviderOptionSelection> },
  ) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  traits: TraitsSelectionInput | null;
  runtimeMode?: RuntimeMode;
  runtimeModeOptions?: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange?: (mode: RuntimeMode) => void;
  onCycleEffort?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isDraggingLoadout, setIsDraggingLoadout] = useState(false);
  const [pendingLoadout, setPendingLoadout] = useState<{
    readonly seq: number;
    readonly entries: ReadonlyArray<ModelSelection>;
    readonly settledOver?: ServerSettings | null;
  } | null>(null);
  const commitSeqRef = useRef(0);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(), []);

  const serverSettings = useAtomValue(
    props.environmentId
      ? serverEnvironment.settingsValueAtom(props.environmentId)
      : NO_ENV_SETTINGS_ATOM,
  );
  const { favorites } = useEnvironmentModelPreferences(props.environmentId);
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "model loadout update");
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = props.keybindings ?? serverKeybindings;

  const entryByInstanceId = new Map(
    props.instanceEntries.map((entry) => [entry.instanceId, entry] as const),
  );
  const activeEntry = entryByInstanceId.get(props.activeInstanceId);
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: props.modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeKey = activeModelSlug
    ? modelLoadoutKey(props.activeInstanceId, activeModelSlug)
    : null;

  const selectedModelKeySet = new Set(
    props.selectedModels?.map((selection) => {
      const entry = entryByInstanceId.get(selection.instanceId);
      const resolved = resolveModelPickerSelectedModel({
        driverKind: entry?.driverKind,
        model: selection.model,
        options: props.modelOptionsByInstance.get(selection.instanceId) ?? [],
      });
      return modelLoadoutKey(selection.instanceId, resolved?.slug ?? selection.model);
    }) ?? (activeKey ? [activeKey] : []),
  );

  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (props.lockedProvider === null) return true;
    if (entry.driverKind !== props.lockedProvider) return false;
    if (!props.lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === props.lockedContinuationGroupKey;
  };

  const optimisticModelLoadout =
    pendingLoadout !== null &&
    (pendingLoadout.settledOver === undefined || pendingLoadout.settledOver === serverSettings)
      ? pendingLoadout.entries
      : null;

  const resolvedLoadout = resolveEffectiveModelLoadout({
    modelLoadout:
      optimisticModelLoadout ??
      serverSettings?.modelLoadout ??
      DEFAULT_SERVER_SETTINGS.modelLoadout,
    defaultModelSelection:
      optimisticModelLoadout?.[0] ??
      serverSettings?.defaultModelSelection ??
      DEFAULT_SERVER_SETTINGS.defaultModelSelection,
    favorites,
    providers: props.instanceEntries.map((entry) => ({
      instanceId: entry.instanceId,
      enabled: entry.enabled,
      isAvailable: entry.isAvailable,
      isReady: isProviderInstancePickerReady(entry),
      models: props.modelOptionsByInstance.get(entry.instanceId) ?? [],
    })),
  });
  const fullLoadout = resolvedLoadout.entries;

  const commitLoadout = (next: ReadonlyArray<ModelSelection>) => {
    const environmentId = props.environmentId;
    if (!environmentId || !canWriteSettings) return;
    const seq = ++commitSeqRef.current;
    const nextEntries = next.slice(0, MAX_MODEL_LOADOUT_ENTRIES);
    setPendingLoadout({ seq, entries: nextEntries });
    void updateSettings({
      environmentId,
      input: { patch: buildModelLoadoutPatch(nextEntries) },
    }).then((result) => {
      if (commitSeqRef.current !== seq) return;
      if (result._tag !== "Success") {
        setPendingLoadout(null);
        return;
      }
      // Keep optimistic order until the environment pushes updated settings back.
      const currentSettings = registry.get(serverEnvironment.settingsValueAtom(environmentId));
      setPendingLoadout((previous) =>
        previous && previous.seq === seq ? { ...previous, settledOver: currentSettings } : previous,
      );
    });
  };

  const loadoutRows: LoadoutRowItem[] = (() => {
    const out: LoadoutRowItem[] = [];
    const seenKeys = new Set<string>();
    for (const [index, selection] of fullLoadout.entries()) {
      const entry = entryByInstanceId.get(selection.instanceId);
      if (!entry || !entry.enabled || !matchesLockedProvider(entry)) continue;
      const options = props.modelOptionsByInstance.get(selection.instanceId) ?? [];
      const option = options.find((candidate) => candidate.slug === selection.model);
      const isReady = isProviderInstancePickerReady(entry);
      if (!isReady && !option?.isUnavailable) continue;
      const key = modelLoadoutKey(selection.instanceId, selection.model);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const summary = formatLoadoutEntryOptionSummary(selection, entry.models);
      out.push({
        key,
        selection,
        displayName: option ? getDisplayModelName(option) : selection.model,
        entry,
        effortLabel: summary.effortLabel,
        isFast: summary.isFast,
        isUnavailable: option?.isUnavailable === true,
        isInLoadout: true,
        loadoutIndex: index,
        disabledReason:
          props.getModelDisabledReason?.(selection.instanceId, selection.model) ?? null,
      });
    }

    // If a locked thread has no models in the user's loadout, fall back to that provider's models.
    if (out.length === 0 && props.lockedProvider !== null) {
      for (const entry of props.instanceEntries) {
        if (
          !entry.enabled ||
          !matchesLockedProvider(entry) ||
          !isProviderInstancePickerReady(entry)
        ) {
          continue;
        }
        const options = props.modelOptionsByInstance.get(entry.instanceId) ?? [];
        for (const option of options) {
          if (
            option.slug === ANTIGRAVITY_DEFAULT_MODEL ||
            option.isLegacy ||
            option.isUnavailable
          ) {
            continue;
          }
          const key = modelLoadoutKey(entry.instanceId, option.slug);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const selection = createModelSelection(entry.instanceId, option.slug);
          const summary = formatLoadoutEntryOptionSummary(selection, entry.models);
          out.push({
            key,
            selection,
            displayName: getDisplayModelName(option),
            entry,
            effortLabel: summary.effortLabel,
            isFast: summary.isFast,
            isUnavailable: false,
            isInLoadout: false,
            loadoutIndex: -1,
            disabledReason: props.getModelDisabledReason?.(entry.instanceId, option.slug) ?? null,
          });
          if (out.length >= MAX_MODEL_LOADOUT_ENTRIES) break;
        }
      }
    }

    // Keep the thread's active model visible even if it isn't in the user's loadout.
    if (activeKey && !seenKeys.has(activeKey) && activeEntry && activeModelSlug) {
      const activeSelection = createModelSelection(props.activeInstanceId, activeModelSlug);
      const summary = formatLoadoutEntryOptionSummary(activeSelection, activeEntry.models);
      out.push({
        key: activeKey,
        selection: activeSelection,
        displayName: activeModel ? getDisplayModelName(activeModel) : activeModelSlug,
        entry: activeEntry,
        effortLabel: summary.effortLabel,
        isFast: summary.isFast,
        isUnavailable: activeModel?.isUnavailable === true,
        isInLoadout: false,
        loadoutIndex: -1,
        disabledReason:
          props.getModelDisabledReason?.(props.activeInstanceId, activeModelSlug) ?? null,
      });
    }

    return out;
  })();

  const isSearching = searchQuery.trim().length > 0;
  const searchResults: SearchRowItem[] = (() => {
    if (!isSearching) return [];
    const candidates: SearchRowItem[] = [];
    const seenKeys = new Set<string>();
    for (const [instanceId, options] of props.modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry || !entry.enabled || !matchesLockedProvider(entry)) continue;
      if (!isProviderInstancePickerReady(entry)) continue;
      for (const option of options) {
        if (entry.driverKind === "antigravity" && option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
          continue;
        }
        const key = modelLoadoutKey(instanceId, option.slug);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        candidates.push({
          key,
          instanceId,
          slug: option.slug,
          name: option.name,
          ...(option.shortName ? { shortName: option.shortName } : {}),
          ...(option.subProvider ? { subProvider: option.subProvider } : {}),
          ...(option.badge ? { badge: option.badge } : {}),
          ...(option.isUnavailable ? { isUnavailable: true } : {}),
          entry,
          disabledReason: props.getModelDisabledReason?.(instanceId, option.slug) ?? null,
        });
      }
    }
    return rankModelPickerSearch(candidates, searchQuery, (item) => ({
      name: item.name,
      slug: item.slug,
      ...(item.shortName ? { shortName: item.shortName } : {}),
      ...(item.subProvider ? { subProvider: item.subProvider } : {}),
      driverKind: item.entry.driverKind,
      providerDisplayName: item.entry.displayName,
      isFavorite: isModelInLoadout(fullLoadout, item.instanceId, item.slug),
    }));
  })();

  const badgedInstanceIds = new Set(
    props.instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, props.instanceEntries))
      .map((entry) => entry.instanceId),
  );

  const shortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;

  const jumpShortcutByKey = (() => {
    const map = new Map<string, string>();
    const options = { platform: navigator.platform, context: shortcutContext };
    const pickableRows = loadoutRows
      .filter((row) => !row.disabledReason && row.isInLoadout)
      .slice(0, MAX_MODEL_LOADOUT_ENTRIES);
    for (const [index, row] of pickableRows.entries()) {
      const command = modelPickerJumpCommandForIndex(index);
      const label = command ? shortcutLabelForCommand(keybindings, command, options) : null;
      if (label) map.set(row.key, label);
    }
    return map;
  })();

  const cycleEffortShortcut = shortcutLabelForCommand(keybindings, "composer.cycleEffort", {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen: props.terminalOpen },
  });
  const fastShortcutLabel = shortcutLabelForCommand(keybindings, "composer.toggleFast", {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen: props.terminalOpen },
  });

  const traitsVisibility = props.traits
    ? getTraitsSectionVisibility({ ...props.traits, resolve: messages })
    : null;
  const hasReasoningControl =
    traitsVisibility !== null &&
    (traitsVisibility.selectDescriptors.some(isReasoningControl) ||
      traitsVisibility.booleanDescriptors.some(isReasoningControl));

  const selectModel = (
    instanceId: ProviderInstanceId,
    slug: string,
    options?: {
      readonly additive?: boolean;
      readonly modelOptions?: ReadonlyArray<ProviderOptionSelection>;
    },
  ): string | null => {
    if (props.getModelDisabledReason?.(instanceId, slug)) return null;
    const entry = entryByInstanceId.get(instanceId);
    const modelOptions = props.modelOptionsByInstance.get(instanceId);
    if (!entry || !modelOptions) return null;
    const resolved = resolveSelectableModel(entry.driverKind, slug, modelOptions);
    if (!resolved) return null;
    if (options?.additive && props.onToggleModel) {
      props.onToggleModel(instanceId, resolved);
    } else {
      props.onInstanceModelChange(
        instanceId,
        resolved,
        options?.modelOptions !== undefined ? { modelOptions: options.modelOptions } : undefined,
      );
      props.onRequestClose();
    }
    return resolved;
  };

  const sortableLoadoutRows = loadoutRows.filter((row) => row.isInLoadout);
  const trailingLoadoutRows = loadoutRows.filter((row) => !row.isInLoadout);

  const canDragLoadout =
    !isSearching &&
    props.lockedProvider === null &&
    canWriteSettings &&
    props.environmentId !== null &&
    sortableLoadoutRows.length > 1;

  const handleLoadoutDragStart = () => {
    setIsDraggingLoadout(true);
    setHighlightedIndex(-1);
  };

  const handleLoadoutDragCancel = () => {
    setIsDraggingLoadout(false);
  };

  const handleLoadoutDragEnd = (event: DragEndEvent) => {
    setIsDraggingLoadout(false);
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId || activeId === overId) return;
    const fromIndex = fullLoadout.findIndex(
      (entry) => modelLoadoutKey(entry.instanceId, entry.model) === activeId,
    );
    const toIndex = fullLoadout.findIndex(
      (entry) => modelLoadoutKey(entry.instanceId, entry.model) === overId,
    );
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    commitLoadout(reorderModelLoadout(fullLoadout, fromIndex, toIndex));
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen()
    ) {
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: shortcutContext,
    });
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) return;
    const pickableRows = loadoutRows.filter((row) => !row.disabledReason && row.isInLoadout);
    const target = pickableRows[jumpIndex];
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const selected = selectModel(
      target.selection.instanceId,
      target.selection.model,
      target.selection.options ? { modelOptions: target.selection.options } : undefined,
    );
    if (selected !== null) {
      announce(gt`Model: ${{ name: target.displayName }}`, "model-picker");
    }
  };

  const activeListLength = isSearching ? searchResults.length : loadoutRows.length;
  const clampedHighlight =
    activeListLength === 0
      ? -1
      : highlightedIndex < 0
        ? isSearching
          ? 0
          : -1
        : Math.min(highlightedIndex, activeListLength - 1);

  const providerSetupEntries =
    !isSearching && loadoutRows.length === 0 && props.onOpenProviderSetup !== undefined
      ? props.instanceEntries.filter(
          (entry) =>
            entry.enabled &&
            matchesLockedProvider(entry) &&
            hasProviderSetup(entry.snapshot) &&
            (!isProviderInstancePickerReady(entry) || !entry.installed),
        )
      : [];

  const updateRequiredNotices = props.instanceEntries.flatMap((entry) => {
    if (!matchesLockedProvider(entry)) return [];
    const notice = formatProviderUpdateRequiredNotice(
      entry.snapshot,
      searchQuery,
      messages,
      locale,
    );
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const sortableIds = sortableLoadoutRows.map((row) => row.key);

  return (
    <TooltipProvider>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        data-model-picker-content="true"
        className="flex w-84 max-w-[calc(100vw-1rem)] max-h-(--available-height) flex-col overflow-hidden"
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground/75" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder={gt`Search models`}
            aria-label={gt`Search models`}
            spellCheck={false}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setHighlightedIndex(event.target.value.trim().length > 0 ? 0 : -1);
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                event.stopPropagation();
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (isSearching) {
                  setSearchQuery("");
                  setHighlightedIndex(-1);
                } else {
                  props.onRequestClose();
                }
                return;
              }
              if (event.key === "ArrowDown") {
                if (activeListLength === 0) return;
                event.preventDefault();
                event.stopPropagation();
                setHighlightedIndex((current) => (current + 1) % activeListLength);
                return;
              }
              if (event.key === "ArrowUp") {
                if (activeListLength === 0) return;
                event.preventDefault();
                event.stopPropagation();
                setHighlightedIndex((current) =>
                  current <= 0 ? activeListLength - 1 : current - 1,
                );
                return;
              }
              if (event.key === "Enter" && clampedHighlight >= 0) {
                event.preventDefault();
                event.stopPropagation();
                if (isSearching) {
                  const target = searchResults[clampedHighlight];
                  if (target) {
                    selectModel(target.instanceId, target.slug, { additive: event.shiftKey });
                  }
                } else {
                  const target = loadoutRows[clampedHighlight];
                  if (target) {
                    selectModel(target.selection.instanceId, target.selection.model, {
                      additive: event.shiftKey,
                      ...(target.selection.options
                        ? { modelOptions: target.selection.options }
                        : {}),
                    });
                  }
                }
                return;
              }
              event.stopPropagation();
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
          />
          {isSearching ? (
            <button
              type="button"
              aria-label={gt`Clear search`}
              onClick={() => {
                setSearchQuery("");
                setHighlightedIndex(-1);
                searchInputRef.current?.focus();
              }}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div
          role="listbox"
          aria-label={gt`Models`}
          className="max-h-72 overflow-y-auto overscroll-y-contain px-1.5 py-1.5"
        >
          {isSearching ? (
            searchResults.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                <T>No models found</T>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {searchResults.map((item, index) => {
                  const isSelected = selectedModelKeySet.has(item.key);
                  const inLoadout = isModelInLoadout(fullLoadout, item.instanceId, item.slug);
                  const isHighlighted = index === clampedHighlight;
                  return (
                    <div
                      key={item.key}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={Boolean(item.disabledReason)}
                      onPointerMove={() => setHighlightedIndex(index)}
                      className={cn(
                        "group flex h-9 w-full items-center gap-2 rounded-lg px-2 text-sm transition-colors",
                        isSelected
                          ? "bg-foreground/[0.09] text-foreground"
                          : isHighlighted
                            ? "bg-foreground/[0.06] text-foreground"
                            : "text-foreground/90 hover:bg-foreground/[0.06]",
                        item.disabledReason && "opacity-50",
                      )}
                    >
                      <button
                        type="button"
                        disabled={Boolean(item.disabledReason)}
                        onClick={(event) =>
                          selectModel(item.instanceId, item.slug, { additive: event.shiftKey })
                        }
                        className={cn(
                          "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none",
                          item.disabledReason && "cursor-not-allowed",
                        )}
                      >
                        <ProviderInstanceIcon
                          driverKind={item.entry.driverKind}
                          displayName={item.entry.displayName}
                          accentColor={item.entry.accentColor}
                          acpRegistryAgentId={item.entry.acpRegistryAgentId}
                          acpRegistryIconUrl={item.entry.acpRegistryIconUrl}
                          showBadge={badgedInstanceIds.has(item.instanceId)}
                          className="size-4 shrink-0"
                          iconClassName="size-4"
                          indicatorBackground="var(--popover)"
                          badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-3 min-w-3 px-0.5 text-5xs"
                        />
                        <span className="min-w-0 flex-1 truncate">{getDisplayModelName(item)}</span>
                        {item.subProvider ? (
                          <span className="shrink-0 text-xs text-muted-foreground/75">
                            {item.subProvider}
                          </span>
                        ) : null}
                        {item.badge === "new" ? (
                          <span className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none text-update-foreground">
                            {gt({ context: "badge on a newly added model" })`New`}
                          </span>
                        ) : null}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {canWriteSettings && props.environmentId ? (
                          <SharedTooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant="ghost-muted"
                                disabled={
                                  !inLoadout && fullLoadout.length >= MAX_MODEL_LOADOUT_ENTRIES
                                }
                                aria-label={
                                  inLoadout
                                    ? gt`Remove ${{ model: getDisplayModelName(item) }} from loadout`
                                    : gt`Add ${{ model: getDisplayModelName(item) }} to loadout`
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  commitLoadout(
                                    toggleModelInLoadout(
                                      fullLoadout,
                                      createModelSelection(item.instanceId, item.slug),
                                      MAX_MODEL_LOADOUT_ENTRIES,
                                    ),
                                  );
                                }}
                              >
                                {inLoadout ? (
                                  <CheckIcon className="size-3 text-primary" />
                                ) : (
                                  <PlusIcon className="size-3" />
                                )}
                              </Button>
                            }
                            label={
                              inLoadout ? gt`In loadout (click to remove)` : gt`Add to loadout`
                            }
                          />
                        ) : null}
                        {isSelected ? (
                          <CheckIcon
                            className="size-3.5 shrink-0 text-foreground"
                            aria-hidden="true"
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : loadoutRows.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-muted-foreground">
              {providerSetupEntries.length > 0 ? (
                <div className="flex flex-col gap-2 text-left">
                  {providerSetupEntries.map((entry) => (
                    <div key={entry.instanceId} className="space-y-1">
                      <p className="line-clamp-3 text-xs text-muted-foreground">
                        {getProviderStatusMessage(entry.snapshot, messages)}
                      </p>
                      <InlineButton
                        onClick={() => {
                          props.onRequestClose();
                          props.onOpenProviderSetup?.(entry.instanceId);
                        }}
                      >
                        {providerSetupEntries.length > 1
                          ? gt`Set up ${{ provider: entry.displayName }}`
                          : gt`Open provider setup`}
                      </InlineButton>
                    </div>
                  ))}
                </div>
              ) : (
                <T>No models in loadout. Type to search or click Edit.</T>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {sortableLoadoutRows.length > 0 ? (
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                  onDragStart={handleLoadoutDragStart}
                  onDragCancel={handleLoadoutDragCancel}
                  onDragEnd={handleLoadoutDragEnd}
                >
                  <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
                    <div className="flex flex-col gap-0.5">
                      {sortableLoadoutRows.map((item, index) => (
                        <SortableLoadoutRow
                          key={item.key}
                          item={item}
                          isSelected={selectedModelKeySet.has(item.key)}
                          isHighlighted={index === clampedHighlight}
                          showInstanceBadge={badgedInstanceIds.has(item.selection.instanceId)}
                          shortcutLabel={jumpShortcutByKey.get(item.key) ?? null}
                          canDrag={canDragLoadout}
                          showDragSlot={canDragLoadout}
                          isDragActive={isDraggingLoadout}
                          canPinCurrent={false}
                          onHighlight={() => setHighlightedIndex(index)}
                          onSelect={(additive) => {
                            selectModel(item.selection.instanceId, item.selection.model, {
                              additive,
                              ...(item.selection.options
                                ? { modelOptions: item.selection.options }
                                : {}),
                            });
                          }}
                        />
                      ))}
                    </div>
                  </SortableContext>
                </DndContext>
              ) : null}
              {trailingLoadoutRows.length > 0 ? (
                <div
                  className={cn(
                    "flex flex-col gap-0.5",
                    sortableLoadoutRows.length > 0 && "mt-1 border-t border-border/60 pt-1",
                  )}
                >
                  {trailingLoadoutRows.map((item, offset) => {
                    const index = sortableLoadoutRows.length + offset;
                    return (
                      <LoadoutRowView
                        key={item.key}
                        item={item}
                        isSelected={selectedModelKeySet.has(item.key)}
                        isHighlighted={index === clampedHighlight}
                        showInstanceBadge={badgedInstanceIds.has(item.selection.instanceId)}
                        shortcutLabel={jumpShortcutByKey.get(item.key) ?? null}
                        showDragSlot={canDragLoadout}
                        isDragActive={isDraggingLoadout}
                        canPinCurrent={
                          canWriteSettings &&
                          props.environmentId !== null &&
                          fullLoadout.length < MAX_MODEL_LOADOUT_ENTRIES
                        }
                        onHighlight={() => setHighlightedIndex(index)}
                        onSelect={(additive) => {
                          selectModel(item.selection.instanceId, item.selection.model, {
                            additive,
                            ...(item.selection.options
                              ? { modelOptions: item.selection.options }
                              : {}),
                          });
                        }}
                        onPinCurrent={() => {
                          commitLoadout(
                            toggleModelInLoadout(
                              fullLoadout,
                              item.selection,
                              MAX_MODEL_LOADOUT_ENTRIES,
                            ),
                          );
                        }}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          )}
        </div>

        {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
          <p
            key={instanceId}
            className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
          >
            {notice}
            {canUpdateInSettings ? (
              <>
                {" "}
                <InlineButton
                  onClick={() => {
                    props.onRequestClose();
                    void navigate({ to: "/settings/providers" });
                  }}
                >
                  <T>Provider settings</T>
                </InlineButton>
              </>
            ) : null}
          </p>
        ))}

        {!isSearching ? (
          <ActiveModelOptionsSection
            traits={props.traits}
            fastShortcutLabel={fastShortcutLabel}
            {...(props.runtimeMode !== undefined ? { runtimeMode: props.runtimeMode } : {})}
            {...(props.runtimeModeOptions !== undefined
              ? { runtimeModeOptions: props.runtimeModeOptions }
              : {})}
            {...(props.onRuntimeModeChange !== undefined
              ? { onRuntimeModeChange: props.onRuntimeModeChange }
              : {})}
          />
        ) : null}

        {props.selectedModels === undefined ? (
          <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
        ) : null}

        <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-muted/25 px-3 py-2">
          <button
            type="button"
            onClick={() => {
              props.onRequestClose();
              void navigate({ to: "/settings/models" });
            }}
            className="flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <SettingsIcon className="size-3.5" aria-hidden="true" />
            <T context="opens the model loadout settings page">Edit</T>
          </button>

          {hasReasoningControl && props.onCycleEffort ? (
            <button
              type="button"
              onClick={() => props.onCycleEffort?.()}
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {cycleEffortShortcut ? <Kbd>{cycleEffortShortcut}</Kbd> : null}
              <T>Cycle effort</T>
            </button>
          ) : null}
        </div>
      </div>
    </TooltipProvider>
  );
});

const NO_ENV_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null);
