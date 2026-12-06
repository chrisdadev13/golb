import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { scheduledTaskWorktreeBaseRef } from "@t3tools/client-runtime/scheduled-task-worktree";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  trimAsciiWhitespace,
  type EnvironmentId,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ProjectId,
  type RuntimeMode,
  type SandboxProviderId,
  type ScheduledTask,
  type ScheduledTaskId,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolvePastedPath } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, CloudIcon, InboxIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useProjects } from "~/state/entities";
import {
  useEnvironment,
  useEnvironments,
  type EnvironmentPresentation,
} from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { usePaginatedBranches } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { describeComposerEffort } from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { resolveRuntimeModeOption, runtimeModeDenial } from "../chat/runtimeModeConfig";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import {
  RUN_STATUS_LABELS,
  ScheduledRelativeLabel,
  ScheduledTaskThreadLink,
  WebhookDeliveriesDialog,
  WebhookEndpointField,
  statusVariant,
} from "../settings/ScheduledTasksSettings";
import {
  WEBHOOK_SIGNATURE_DEFAULTS,
  changeDraftProject,
  defaultScheduledTaskProjectId,
  scheduleDraftErrors,
  scheduleFromDraft,
  scheduledTaskDefaultModel,
  taskToDraft,
  toDateTimeLocalValue,
  unbindDraftFromThread,
  weekdayShortLabel,
  type DraftState,
  type ScheduleMode,
  type WorkspaceMode,
} from "../settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import type { ResolvedSettingsScope } from "../settings/settingsScope";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: msg("New worktree"),
  root: msg("Project checkout"),
  existing_worktree: msg("Specific checkout"),
};

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: msg("New thread each run"),
  continue: msg("Continue one thread"),
  fresh_session: msg("One thread, fresh session"),
};

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  title: "",
  prompt: "",
  enabled: true,
  scheduleMode: "fixed",
  intervalMinutes: "15",
  timeOfDay: "09:00",
  runAt: "",
  savedRunAt: "",
  weekdays: new Set([1, 2, 3, 4, 5]),
  projectId: "",
  threadId: "",
  savedThreadId: "",
  threadMode: "new_thread",
  executionMode: "local",
  cloudSandboxProviderId: "",
  cloudSandboxBranch: "",
  workspaceMode: "worktree",
  baseRef: "",
  startFromOrigin: true,
  existingWorktreePath: "",
  modelSelection: null,
  runtimeMode: "full-access",
  interactionMode: "default",
  signatureEnabled: false,
  ...WEBHOOK_SIGNATURE_DEFAULTS,
  signatureSecret: "",
  maxDeliveryAgeMinutes: "",
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
};

const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

function OptionRow({
  title,
  description,
  control,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly control: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-sm font-medium text-foreground">{title}</div>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

export function AutomationEditorView({
  initialEnvironmentId,
  task,
  initialDraft,
  onSaved,
  onDeleted,
  onBack,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly initialDraft?: Partial<DraftState> | undefined;
  readonly onSaved: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onDeleted: () => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const effortDisplay = useClientSettings((settings) => settings.effortDisplay);
  const { environments: allEnvironments } = useEnvironments();
  const connectedEnvironments: ReadonlyArray<EnvironmentPresentation> = allEnvironments.filter(
    (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
  );
  const scope: ResolvedSettingsScope = {
    kind: "all",
    label: "",
    members: [],
    environmentIds: allEnvironments.map((entry) => entry.environmentId),
  };

  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;

  const offersOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true ||
    task?.schedule.type === "once";
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const offersCloudSandboxes =
    environment?.serverConfig?.environment.capabilities.cloudSandboxes === true ||
    task?.cloudSandbox != null;
  const sandboxProviders = environment?.serverConfig?.settings?.sandboxProviders ?? [];
  const defaultSandboxProviderId =
    environment?.serverConfig?.settings?.defaultSandboxProviderId ?? sandboxProviders[0]?.id ?? "";

  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const allProjects = useProjects();
  const projectsOn = (id: EnvironmentId) =>
    allProjects.filter((project) => project.environmentId === id);
  const envProjects = projectsOn(environmentId);

  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "automation upsert",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "automation run now",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "automation delete",
  });
  const managedPolicy = useManagedPolicy(environmentId);
  const webhookDenial = managedCapabilityDenial(managedPolicy, "webhookTasks", messages);

  const [draft, setDraft] = useState<DraftState>(() =>
    task
      ? taskToDraft(task)
      : {
          ...EMPTY_DRAFT,
          ...initialDraft,
          projectId: initialDraft?.projectId ?? defaultScheduledTaskProjectId(envProjects, scope),
        },
  );
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const submissionPending = useRef(false);

  const projects = envProjects
    .filter(
      (project) =>
        project.archivedAt == null ||
        project.id === draft.projectId ||
        project.id === task?.projectId,
    )
    .toSorted((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));

  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);

  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === draft.editingId) ?? null)
    : task;
  const runAtZone = scheduleTimeZoneLabel(tasksQuery.data?.timeZone);

  const automaticBaseRef =
    draft.executionMode === "local" &&
    draft.workspaceMode === "worktree" &&
    !trimAsciiWhitespace(draft.baseRef);
  const automaticBaseRefs = usePaginatedBranches({
    environmentId,
    cwd: automaticBaseRef ? (selectedProject?.workspaceRoot ?? null) : null,
    query: "",
  });
  const worktreeBaseRef = scheduledTaskWorktreeBaseRef(draft.baseRef, automaticBaseRefs.refs);
  const automaticBaseRefLoading =
    automaticBaseRef &&
    selectedProject !== undefined &&
    automaticBaseRefs.data === null &&
    automaticBaseRefs.error === null;

  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );
  const firstInstance = instanceEntries[0];
  const draftSelection = draft.modelSelection;
  const activeSelection =
    draftSelection &&
    instanceEntries.some((entry) => entry.instanceId === draftSelection.instanceId && entry.enabled)
      ? draftSelection
      : scheduledTaskDefaultModel(settings, selectedProject ?? null, instanceEntries);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === activeInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    activeModel,
  );
  const traitsInput: TraitsSelectionInput | null =
    !draft.threadId && activeSelection && activeEntry
      ? {
          provider: activeEntry.driverKind,
          instanceId: activeInstanceId,
          models: activeEntry.models,
          model: activeModel,
          modelOptions: activeSelection.options ?? [],
          allowPromptInjectedEffort: false,
          includePlanAgent: selectsPlanAgent(activeSelection.options),
          onModelOptionsChange: (options) =>
            setDraft((current) => ({
              ...current,
              modelSelection: createModelSelection(activeInstanceId, activeModel, options),
            })),
        }
      : null;
  const effort = describeComposerEffort(traitsInput, effortDisplay, "sm", messages);
  const runtimeModeOptions = RUNTIME_MODES.map((mode) => {
    const option = resolveRuntimeModeOption(mode, messages);
    const denial = runtimeModeDenial(managedPolicy, mode, messages);
    return denial ? { ...option, disabledReason: denial } : option;
  });

  const reportFailure = (title: string, description: string) => {
    toastManager.add(stackedThreadToast({ type: "error", title, description }));
  };

  const submit = async () => {
    if (
      submissionPending.current ||
      saving ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    if (!draft.title.trim()) {
      reportFailure(gt`Name is required`, gt`Give this automation a name.`);
      return;
    }
    if (!draft.prompt.trim()) {
      reportFailure(gt`Instructions are required`, gt`Describe what this automation should do.`);
      return;
    }
    if (!selectedProjectId) {
      reportFailure(gt`Project is required`, gt`Add a project to this environment first.`);
      return;
    }
    const selection = activeSelection;
    if (!selection) {
      reportFailure(gt`Model is required`, gt`Enable a provider before creating an automation.`);
      return;
    }
    const draftErrors = scheduleDraftErrors(draft, messages);
    if (draftErrors[0]) {
      reportFailure(draftErrors[0].title, draftErrors[0].description);
      return;
    }
    const schedule = scheduleFromDraft(draft);
    if (!schedule) {
      reportFailure(
        gt`Invalid schedule`,
        gt`Enter an interval of at least 1 minute or pick a valid schedule.`,
      );
      return;
    }
    const isCloudMode = draft.executionMode === "cloud";
    const activeSandboxProviderId = draft.cloudSandboxProviderId || defaultSandboxProviderId;
    if (isCloudMode && !activeSandboxProviderId) {
      reportFailure(
        gt`Cloud sandbox provider is required`,
        gt`Configure a cloud sandbox provider in Settings → Cloud Sandboxes first.`,
      );
      return;
    }
    if (
      !isCloudMode &&
      draft.workspaceMode === "existing_worktree" &&
      !draft.existingWorktreePath.trim()
    ) {
      reportFailure(gt`Checkout path is required`, gt`Enter the path of the checkout to run in.`);
      return;
    }

    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      draft.workspaceMode === "root"
        ? { type: "root" }
        : draft.workspaceMode === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() }
          : {
              type: "worktree",
              baseRef: worktreeBaseRef,
              startFromOrigin: draft.startFromOrigin,
            };
    const cloudBranch = draft.cloudSandboxBranch.trim();

    const input: ScheduledTaskUpsertInput = {
      ...(draft.editingId ? { id: draft.editingId as ScheduledTaskId, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      enabled: draft.enabled,
      schedule,
      projectId: selectedProjectId as ProjectId,
      threadId: isCloudMode ? null : draft.threadId ? (draft.threadId as ThreadId) : null,
      ...((isCloudMode || draft.threadId === "") && draft.savedThreadId !== ""
        ? { unbindThread: true }
        : {}),
      ...(offersThreadModes ? { threadMode: isCloudMode ? "new_thread" : draft.threadMode } : {}),
      workspaceStrategy,
      ...(offersCloudSandboxes
        ? {
            cloudSandbox: isCloudMode
              ? {
                  providerId: activeSandboxProviderId as SandboxProviderId,
                  ...(cloudBranch ? { branch: cloudBranch } : {}),
                }
              : null,
          }
        : {}),
      modelSelection: selection,
      runtimeMode:
        clampManagedRuntimeMode(environment?.serverConfig?.managedPolicy, draft.runtimeMode) ??
        draft.runtimeMode,
      interactionMode: draft.interactionMode,
      creationSource: "web",
    };

    submissionPending.current = true;
    setSaving(true);
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    submissionPending.current = false;
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(gt`Could not save automation`, String(squashAtomCommandFailure(result)));
      }
      return;
    }
    onSaved(environmentId, result.value.task);
  };

  const handleRunNow = async () => {
    if (!liveTask || actionBusy || !canOperate) return;
    setActionBusy(true);
    const result = await runTaskNow({ environmentId, input: { id: liveTask.id } });
    setActionBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not run automation`, String(squashAtomCommandFailure(result)));
    }
  };

  const handleDelete = async () => {
    if (!liveTask || actionBusy || !canOperate) return;
    const message = `${gt`Delete "${{ title: liveTask.title }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    setActionBusy(true);
    const result = await deleteTask({ environmentId, input: { id: liveTask.id } });
    setActionBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(gt`Could not delete automation`, String(squashAtomCommandFailure(result)));
      }
      return;
    }
    onDeleted();
  };

  const isWebhook = draft.scheduleMode === "webhook";
  const saveDisabled =
    !canOperate ||
    saving ||
    !connected ||
    !tasksQuery.data ||
    automaticBaseRefLoading ||
    (draft.executionMode === "cloud" &&
      !(draft.cloudSandboxProviderId || defaultSandboxProviderId)) ||
    (draft.enabled && isWebhook && webhookDenial !== undefined);

  const headerContent = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
      <nav aria-label={gt`Breadcrumb`} className="flex min-w-0 items-center gap-1.5 text-sm">
        <button
          type="button"
          onClick={onBack}
          className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
        >
          <T>Automations</T>
        </button>
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
        <span className="truncate font-medium text-foreground">
          {draft.title.trim() || (draft.editingId ? gt`Untitled automation` : gt`New automation`)}
        </span>
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        {liveTask ? (
          <>
            {liveTask.schedule.type === "webhook" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={actionBusy}
                onClick={() => setDeliveriesOpen(true)}
              >
                <InboxIcon />
                <T>Deliveries</T>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={actionBusy || !canOperate || liveTask.lastRunStatus === "running"}
                onClick={() => void handleRunNow()}
              >
                <PlayIcon />
                <T>Run now</T>
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="ghost-destructive"
              aria-label={gt`Delete automation`}
              disabled={actionBusy || !canOperate}
              onClick={() => void handleDelete()}
            >
              <Trash2Icon />
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="ghost-muted" disabled={saving} onClick={onBack}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" disabled={saveDisabled} onClick={() => void submit()}>
          {draft.editingId ? <T>Save</T> : <T>Create automation</T>}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {isElectron ? (
        <WorkspacePageHeader electron className="border-b border-border/50">
          {headerContent}
        </WorkspacePageHeader>
      ) : (
        <header className="flex h-12 shrink-0 items-center border-b border-border/50 px-6">
          {headerContent}
        </header>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <fieldset disabled={saving} className="mx-auto w-full max-w-2xl space-y-8 px-6 py-10">
          {/* Hero title + inline metadata bar */}
          <div className="space-y-3">
            <input
              type="text"
              aria-label={gt`Automation name`}
              placeholder={gt`Automation name`}
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
              className="w-full bg-transparent text-2xl font-semibold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/45"
            />

            <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Switch
                  checked={draft.enabled}
                  aria-label={gt`Active`}
                  onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
                />
                <span className={cn(draft.enabled ? "text-foreground" : "text-muted-foreground")}>
                  {draft.enabled ? <T>Active</T> : <T>Paused</T>}
                </span>
              </label>

              <span aria-hidden className="h-3.5 w-px bg-border/60" />

              <div className="min-w-0">
                <Select
                  value={selectedProjectId}
                  onValueChange={(projectId) =>
                    setDraft((current) => changeDraftProject(current, projectId ?? ""))
                  }
                >
                  <SelectTrigger size="sm" aria-label={gt`Project`}>
                    <SelectValue placeholder={gt`Select a project`}>
                      {selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} label={project.title}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              {connectedEnvironments.length > 1 ? (
                <>
                  <span aria-hidden className="h-3.5 w-px bg-border/60" />
                  <Select
                    value={environmentId}
                    disabled={task !== null || saving}
                    onValueChange={(id) => {
                      const next = connectedEnvironments.find(
                        (entry) => entry.environmentId === id,
                      );
                      if (!next) return;
                      setEnvironmentId(next.environmentId);
                      setDraft((current) => ({
                        ...unbindDraftFromThread(current),
                        projectId: defaultScheduledTaskProjectId(
                          projectsOn(next.environmentId),
                          scope,
                        ),
                        modelSelection: null,
                        baseRef: "",
                        startFromOrigin: true,
                        existingWorktreePath: "",
                      }));
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Environment`}>
                      <SelectValue>
                        <span className="flex items-center gap-1.5">
                          <EnvironmentMachineIcon
                            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                            className="size-3.5"
                          />
                          {environment?.label ?? gt`Unavailable`}
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {connectedEnvironments.map((entry) => (
                        <SelectItem
                          key={entry.environmentId}
                          value={entry.environmentId}
                          label={entry.label}
                        >
                          <span className="flex items-center gap-2">
                            <EnvironmentMachineIcon
                              kind={resolveEnvironmentMachineKind(entry.serverConfig)}
                              className="size-3.5"
                            />
                            {entry.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </>
              ) : null}

              {liveTask && liveTask.lastRunStatus !== "never" ? (
                <Badge variant={statusVariant(liveTask.lastRunStatus)}>
                  {messages(RUN_STATUS_LABELS[liveTask.lastRunStatus])}
                </Badge>
              ) : null}
            </div>
          </div>

          {/* Trigger section */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Trigger</T>
                </h2>
                <p className="text-xs text-muted-foreground">
                  <T>Choose when this automation runs</T>
                </p>
              </div>
              <ToggleGroup
                value={[draft.scheduleMode]}
                variant="segmented"
                size="sm"
                aria-label={gt`Schedule type`}
                onValueChange={(values) => {
                  const next = values[0] as ScheduleMode | undefined;
                  if (!next) return;
                  setDraft((current) => ({
                    ...current,
                    scheduleMode: next,
                    ...(next === "once" && !current.runAt
                      ? { runAt: toDateTimeLocalValue(new Date(Date.now() + 60 * 60_000)) }
                      : {}),
                  }));
                }}
              >
                <Toggle value="fixed">
                  <T>At a time</T>
                </Toggle>
                <Toggle value="interval">
                  <T>Every interval</T>
                </Toggle>
                {offersOnce ? (
                  <Toggle value="once">
                    <T>Once</T>
                  </Toggle>
                ) : null}
                <Toggle value="webhook">
                  <T>Webhook</T>
                </Toggle>
              </ToggleGroup>
            </div>

            <div className="rounded-xl border border-border/60 bg-card/30 p-4">
              {draft.scheduleMode === "fixed" ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Input
                      type="time"
                      nativeInput
                      aria-label={gt`Run at`}
                      className="w-32"
                      value={draft.timeOfDay}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                      }
                    />
                    {runAtZone ? (
                      <span className="text-xs text-muted-foreground">{runAtZone}</span>
                    ) : null}
                  </div>
                  <div
                    role="group"
                    aria-label={gt`Days to run`}
                    className="flex items-center gap-1"
                  >
                    {WEEKDAY_ORDER.map((day) => {
                      const selected = draft.weekdays.has(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={selected}
                          aria-label={weekdayShortLabel(day)}
                          onClick={() => {
                            const next = new Set(draft.weekdays);
                            if (selected) {
                              if (next.size <= 1) return;
                              next.delete(day);
                            } else {
                              next.add(day);
                            }
                            setDraft((current) => ({ ...current, weekdays: next }));
                          }}
                          className={cn(
                            "inline-flex h-7 min-w-8 cursor-pointer items-center justify-center rounded-md border px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border/60 bg-transparent text-muted-foreground/65 hover:border-border hover:text-foreground",
                          )}
                        >
                          {messages(WEEKDAY_SHORT[day])}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : draft.scheduleMode === "interval" ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-sm text-muted-foreground">
                    <T>Run every</T>
                  </span>
                  <Input
                    type="number"
                    nativeInput
                    min={1}
                    step="any"
                    aria-label={gt`Interval in minutes`}
                    className="w-24"
                    value={draft.intervalMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        intervalMinutes: event.target.value,
                      }))
                    }
                  />
                  <span className="text-sm text-muted-foreground">
                    {gt`${plural(
                      { count: Number(draft.intervalMinutes) },
                      { one: "minute", other: "minutes" },
                    )}`}
                  </span>
                  {task?.schedule.type === "interval" &&
                  task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS ? (
                    <span className="text-xs text-muted-foreground">
                      <T>(Saving updates legacy sub-minute intervals to 1 minute.)</T>
                    </span>
                  ) : null}
                </div>
              ) : draft.scheduleMode === "once" ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-sm text-muted-foreground">
                    <T>Run once on</T>
                  </span>
                  <Input
                    type="datetime-local"
                    nativeInput
                    aria-label={gt`Run date and time`}
                    className="w-56"
                    value={draft.runAt}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, runAt: event.target.value }))
                    }
                  />
                  {runAtZone ? (
                    <span className="text-xs text-muted-foreground">{runAtZone}</span>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-2">
                  <WebhookEndpointField environmentId={environmentId} task={liveTask} />
                  {webhookDenial !== undefined ? (
                    <p className="text-xs text-destructive">{webhookDenial}</p>
                  ) : null}
                </div>
              )}
            </div>
          </section>

          {/* Instructions / Prompt card with embedded model picker */}
          <section className="space-y-3">
            <div className="space-y-0.5">
              <h2 className="text-sm font-medium text-foreground">
                <T>Instructions</T>
              </h2>
              <p className="text-xs text-muted-foreground">
                <T>What the agent should do each time this automation runs</T>
              </p>
            </div>

            <div className="rounded-xl border border-border/60 bg-card/30 transition-colors focus-within:border-ring/70">
              <textarea
                aria-label={gt`Instructions`}
                placeholder={gt`e.g. Summarize open pull requests, highlight drafts and review bottlenecks...`}
                value={draft.prompt}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, prompt: event.target.value }))
                }
                className="min-h-36 w-full resize-y bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/50"
              />
              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/40 px-3 py-2">
                <ProviderModelPicker
                  environmentId={environmentId}
                  popupAlign="start"
                  disabled={saving || !connected || draft.threadId !== ""}
                  activeInstanceId={activeInstanceId}
                  model={activeModel}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  isComposerOwned={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  triggerSuffix={effort.suffix}
                  triggerDetail={effort.detail}
                  loadoutControls={{
                    traits: traitsInput,
                    runtimeMode: draft.runtimeMode,
                    runtimeModeOptions,
                    onRuntimeModeChange: (runtimeMode) =>
                      setDraft((current) => ({ ...current, runtimeMode })),
                    onCycleEffort: () => {},
                  }}
                  onInstanceModelChange={(instanceId, model, options) => {
                    setDraft((current) => ({
                      ...current,
                      modelSelection: createModelSelection(
                        instanceId,
                        model,
                        options?.modelOptions,
                      ),
                    }));
                  }}
                />
              </div>
            </div>
          </section>

          {/* Execution / Environment card (Capy-style grouped rows) */}
          <section className="space-y-3">
            <div className="space-y-0.5">
              <h2 className="text-sm font-medium text-foreground">
                <T>Execution</T>
              </h2>
              <p className="text-xs text-muted-foreground">
                <T>Where and how each run starts</T>
              </p>
            </div>

            <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card/30">
              {offersCloudSandboxes ? (
                <OptionRow
                  title={<T>Execution mode</T>}
                  description={
                    draft.executionMode === "cloud" ? (
                      <T>Spins up a fresh ephemeral cloud sandbox on each run</T>
                    ) : environment?.label ? (
                      gt`Runs directly on ${{ host: environment.label }}`
                    ) : (
                      <T>Runs directly on the selected host</T>
                    )
                  }
                  control={
                    <ToggleGroup
                      value={[draft.executionMode]}
                      variant="segmented"
                      size="sm"
                      aria-label={gt`Execution mode`}
                      onValueChange={(values) => {
                        const next = values[0];
                        if (next === "local" || next === "cloud") {
                          setDraft((current) => ({
                            ...current,
                            executionMode: next,
                            ...(next === "cloud" &&
                            !current.cloudSandboxProviderId &&
                            defaultSandboxProviderId
                              ? { cloudSandboxProviderId: defaultSandboxProviderId }
                              : {}),
                          }));
                        }
                      }}
                    >
                      <Toggle value="local">
                        <EnvironmentMachineIcon
                          kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                          className="size-3.5"
                        />
                        {connectedEnvironments.length > 1 ? <T>On host</T> : <T>Local</T>}
                      </Toggle>
                      <Toggle value="cloud">
                        <CloudIcon />
                        <T>Cloud sandbox</T>
                      </Toggle>
                    </ToggleGroup>
                  }
                />
              ) : null}

              {draft.executionMode === "cloud" ? (
                sandboxProviders.length === 0 ? (
                  <div className="px-4 py-3.5 text-sm text-muted-foreground">
                    <T>No cloud sandbox providers configured on this environment. </T>
                    <Link
                      to="/settings/sandboxes"
                      className="underline underline-offset-2 hover:text-foreground"
                    >
                      <T>Configure in Cloud Sandboxes</T>
                    </Link>
                  </div>
                ) : (
                  <>
                    <OptionRow
                      title={<T>Cloud provider</T>}
                      description={<T>Sandbox provider used to spin up each run</T>}
                      control={
                        <Select
                          value={draft.cloudSandboxProviderId || defaultSandboxProviderId}
                          onValueChange={(providerId) => {
                            if (providerId) {
                              setDraft((current) => ({
                                ...current,
                                cloudSandboxProviderId: providerId,
                              }));
                            }
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt`Cloud provider`}>
                            <SelectValue placeholder={gt`Select a provider`}>
                              {sandboxProviders.find(
                                (entry) =>
                                  entry.id ===
                                  (draft.cloudSandboxProviderId || defaultSandboxProviderId),
                              )?.label ??
                                (draft.cloudSandboxProviderId || defaultSandboxProviderId)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {sandboxProviders.map((provider) => (
                              <SelectItem
                                key={provider.id}
                                value={provider.id}
                                label={provider.label}
                              >
                                {provider.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      }
                    />
                    <OptionRow
                      title={<T>Branch</T>}
                      description={<T>Optional branch to check out in the sandbox</T>}
                      control={
                        <Input
                          aria-label={gt`Branch`}
                          placeholder={gt`Default branch`}
                          className="w-48"
                          value={draft.cloudSandboxBranch}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              cloudSandboxBranch: event.target.value,
                            }))
                          }
                        />
                      }
                    />
                  </>
                )
              ) : (
                <>
                  <OptionRow
                    title={<T>Workspace</T>}
                    description={<T>How the project checkout is prepared</T>}
                    control={
                      <Select
                        value={draft.workspaceMode}
                        onValueChange={(value) =>
                          setDraft((current) => ({
                            ...current,
                            workspaceMode: value as WorkspaceMode,
                          }))
                        }
                      >
                        <SelectTrigger size="sm" aria-label={gt`Workspace`}>
                          <SelectValue>
                            {messages(WORKSPACE_MODE_LABELS[draft.workspaceMode])}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="worktree">
                            <T>New worktree</T>
                          </SelectItem>
                          <SelectItem value="root">
                            <T>Project checkout</T>
                          </SelectItem>
                          <SelectItem value="existing_worktree">
                            <T>Specific checkout</T>
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    }
                  />

                  {draft.workspaceMode === "worktree" ? (
                    <OptionRow
                      title={<T>Base branch</T>}
                      description={<T>Branch each new worktree starts from</T>}
                      control={
                        <div className="w-56">
                          <WorktreeBaseBranchPicker
                            key={`${environmentId}:${selectedProjectId}`}
                            environmentId={environmentId}
                            cwd={selectedProject?.workspaceRoot ?? null}
                            value={automaticBaseRefLoading ? "" : worktreeBaseRef}
                            onValueChange={(baseRef) =>
                              setDraft((current) => ({ ...current, baseRef }))
                            }
                            startFromOrigin={draft.startFromOrigin}
                            onStartFromOriginChange={(startFromOrigin) =>
                              setDraft((current) => ({ ...current, startFromOrigin }))
                            }
                            disabled={saving || !connected}
                          />
                        </div>
                      }
                    />
                  ) : null}

                  {draft.workspaceMode === "existing_worktree" ? (
                    <OptionRow
                      title={<T>Checkout path</T>}
                      description={<T>Absolute path to an existing local checkout</T>}
                      control={
                        <Input
                          aria-label={gt`Checkout path`}
                          placeholder="/path/to/checkout"
                          className="w-60"
                          value={draft.existingWorktreePath}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              existingWorktreePath: resolvePastedPath(
                                current.existingWorktreePath,
                                event.target.value,
                              ),
                            }))
                          }
                        />
                      }
                    />
                  ) : null}

                  {offersThreadModes ? (
                    <OptionRow
                      title={<T>Conversation</T>}
                      description={
                        draft.threadMode === "new_thread" ? (
                          <T>Each run starts a fresh thread</T>
                        ) : (
                          <T>Runs reuse a single bound thread</T>
                        )
                      }
                      control={
                        <Select
                          value={draft.threadMode}
                          onValueChange={(mode) => {
                            const nextMode = mode as ScheduledTaskThreadMode;
                            setDraft((current) => ({
                              ...(nextMode === "new_thread"
                                ? unbindDraftFromThread(current)
                                : current),
                              threadMode: nextMode,
                            }));
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt`Conversation mode`}>
                            <SelectValue>
                              {messages(THREAD_MODE_LABELS[draft.threadMode])}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="new_thread">
                              <T>New thread each run</T>
                            </SelectItem>
                            <SelectItem value="continue">
                              <T>Continue one thread</T>
                            </SelectItem>
                            <SelectItem value="fresh_session">
                              <T>One thread, fresh session</T>
                            </SelectItem>
                          </SelectPopup>
                        </Select>
                      }
                    />
                  ) : null}
                </>
              )}
            </div>
          </section>

          {/* Run status summary when editing */}
          {liveTask ? (
            <section className="space-y-3">
              <h2 className="text-sm font-medium text-foreground">
                <T>Run status</T>
              </h2>
              <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card/30 text-sm">
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <span className="text-muted-foreground">
                    <T>Next run</T>
                  </span>
                  <span className="text-foreground">
                    {!liveTask.enabled ? (
                      <span className="text-muted-foreground">
                        <T>Paused</T>
                      </span>
                    ) : liveTask.schedule.type === "webhook" ? (
                      <T>On webhook request</T>
                    ) : liveTask.nextRunAt ? (
                      <>
                        <ScheduledRelativeLabel value={liveTask.nextRunAt} />
                        <span className="text-muted-foreground">
                          {" "}
                          · {formatDateTimeTimestamp(liveTask.nextRunAt, timestampFormat)}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        <T>Not scheduled</T>
                      </span>
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <span className="text-muted-foreground">
                    <T>Last run</T>
                  </span>
                  <span className="text-foreground">
                    {liveTask.lastRunAt ? (
                      <>
                        <ScheduledRelativeLabel value={liveTask.lastRunAt} />
                        {liveTask.runCount > 0 ? (
                          <span className="text-muted-foreground">
                            {" "}
                            ·{" "}
                            {gt`${plural(
                              { count: liveTask.runCount },
                              {
                                one: part`${{ count: liveTask.runCount }} run`,
                                other: part`${{ count: liveTask.runCount }} runs`,
                              },
                            )}`}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        <T>Never run</T>
                      </span>
                    )}
                  </span>
                </div>

                {liveTask.threadId !== null &&
                scheduledTaskThreadMode(liveTask) !== "new_thread" ? (
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <span className="text-muted-foreground">
                      <T>Thread</T>
                    </span>
                    <ScheduledTaskThreadLink
                      environmentId={environmentId}
                      threadId={liveTask.threadId}
                    />
                  </div>
                ) : null}

                {liveTask.lastRunError ? (
                  <div className="px-4 py-3 text-xs text-destructive">{liveTask.lastRunError}</div>
                ) : null}
              </div>
            </section>
          ) : null}
        </fieldset>
      </ScrollArea>

      {deliveriesOpen && liveTask ? (
        <WebhookDeliveriesDialog
          environmentId={environmentId}
          task={liveTask}
          onClose={() => setDeliveriesOpen(false)}
        />
      ) : null}
    </div>
  );
}
