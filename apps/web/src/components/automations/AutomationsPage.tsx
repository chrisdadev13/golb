import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  CalendarIcon,
  CheckIcon,
  Clock3Icon,
  CloudIcon,
  CopyIcon,
  HeartPulseIcon,
  InboxIcon,
  LaptopIcon,
  LayoutTemplateIcon,
  ListChecksIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";

import { isElectron } from "~/env";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  RUN_STATUS_LABELS,
  ScheduledRelativeLabel,
  ScheduledTaskEditorDialog,
  ScheduledTaskThreadLink,
  WebhookDeliveriesDialog,
  WebhookEndpointField,
  statusVariant,
} from "../settings/ScheduledTasksSettings";
import { scheduleLabel, type DraftState } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const automationsTasksListAtom = environmentAtomList(
  "web-automations-tasks-list",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

const automationsCreatePermissionsAtom = environmentAtomList(
  "web-automations-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

interface AutomationItem {
  readonly environment: EnvironmentPresentation;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
}

interface SuggestedAutomation {
  readonly id: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly title: string | Msg;
  readonly description: string | Msg;
  readonly scheduleSummary: string | Msg;
  readonly draft: Partial<DraftState>;
}

const SUGGESTED_AUTOMATIONS: readonly SuggestedAutomation[] = [
  {
    id: "open-pr-summary",
    icon: ListChecksIcon,
    title: msg("Open PR summary"),
    description: msg("Summarize open pull requests, drafts, conflicts, and PRs waiting on review."),
    scheduleSummary: msg("Weekdays at 9:00 AM"),
    draft: {
      prompt:
        "Summarize the open pull requests in this repository. List total count, number of drafts, a short bullet per PR grouped by area, and call out any that are stale, have conflicts, or are waiting on review. Keep it brief and actionable.",
      scheduleMode: "fixed",
      timeOfDay: "09:00",
      weekdays: new Set([1, 2, 3, 4, 5]),
    },
  },
  {
    id: "weekly-recap",
    icon: CalendarIcon,
    title: msg("Weekly recap"),
    description: msg("Recap what shipped this week across commits and pull requests."),
    scheduleSummary: msg("Fridays at 5:00 PM"),
    draft: {
      prompt:
        "Recap what shipped in this repository over the past 7 days based on merged pull requests and commits. Group highlights by user-facing changes, fixes, and internal improvements.",
      scheduleMode: "fixed",
      timeOfDay: "17:00",
      weekdays: new Set([5]),
    },
  },
  {
    id: "codebase-health-check",
    icon: HeartPulseIcon,
    title: msg("Codebase health check"),
    description: msg("Review repository health and find the top three quick wins."),
    scheduleSummary: msg("Daily at 9:00 AM"),
    draft: {
      prompt:
        "Inspect recent commits, TODOs, failing or skipped tests, and dependency or lint issues in this repository. Recommend the top three highest-impact quick wins.",
      scheduleMode: "fixed",
      timeOfDay: "09:00",
      weekdays: new Set([0, 1, 2, 3, 4, 5, 6]),
    },
  },
];

interface EditorRequest {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly initialDraft?: Partial<DraftState> | undefined;
  readonly key: string;
}

const LIST_SKELETON_ROWS = [0, 1, 2] as const;

function automationKey(environmentId: EnvironmentId, taskId: ScheduledTaskId): string {
  return `${environmentId}:${taskId}`;
}

function AutomationItemIcon({
  task,
  className,
}: {
  readonly task: ScheduledTask;
  readonly className?: string;
}) {
  if (task.cloudSandbox != null) {
    return <CloudIcon className={className} />;
  }
  if (task.schedule.type === "webhook") {
    return <WebhookIcon className={className} />;
  }
  if (task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread") {
    return <MessageSquareIcon className={className} />;
  }
  return <Clock3Icon className={className} />;
}

export function AutomationsPage() {
  const search = useSearch({ from: "/_chat/automations" });
  const navigate = useNavigate({ from: "/automations" });
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const contentArea = workspaceAreaProps("automations", 1, gt`Automations`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();

  const connectedEnvironments = environments.filter(
    (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
  );
  const connectedIds = connectedEnvironments.map((entry) => entry.environmentId);
  const connectedKey = environmentIdsKey(connectedIds);

  const taskQueries = useAtomValue(automationsTasksListAtom(connectedKey));
  const createPermissions = useAtomValue(automationsCreatePermissionsAtom(connectedKey));

  const permittedEnvironments = connectedEnvironments.filter(
    (_entry, index) => createPermissions[index],
  );
  const creationEnvironment =
    permittedEnvironments.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    permittedEnvironments[0] ??
    null;

  const items: Array<AutomationItem> = [];
  let loading = false;
  for (let index = 0; index < connectedEnvironments.length; index += 1) {
    const environment = connectedEnvironments[index]!;
    const query = taskQueries[index];
    if (!query) continue;
    const data = AsyncResult.getOrElse(query, () => null);
    if (data === null && query._tag !== "Failure") {
      loading = true;
      continue;
    }
    if (data === null) continue;
    for (const task of data.tasks) {
      items.push({ environment, task, timeZone: data.timeZone });
    }
  }

  items.sort((left, right) => {
    if (left.task.enabled !== right.task.enabled) {
      return Number(right.task.enabled) - Number(left.task.enabled);
    }
    return right.task.updatedAt.localeCompare(left.task.updatedAt);
  });

  const [queryText, setQueryText] = useState("");
  const [showTemplates, setShowTemplates] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [editorNonce, setEditorNonce] = useState(0);

  const trimmedQuery = queryText.trim().toLowerCase();
  const filteredItems = trimmedQuery
    ? items.filter(({ task, environment, timeZone }) => {
        const project = projects.find(
          (entry) =>
            entry.environmentId === environment.environmentId && entry.id === task.projectId,
        );
        const scheduleText = scheduleLabel(
          task.schedule,
          timestampFormat,
          timeZone,
          task.nextRunAt,
          messages,
          locale,
        );
        return (
          task.title.toLowerCase().includes(trimmedQuery) ||
          task.prompt.toLowerCase().includes(trimmedQuery) ||
          scheduleText.toLowerCase().includes(trimmedQuery) ||
          (project?.workspaceRoot.toLowerCase().includes(trimmedQuery) ?? false)
        );
      })
    : items;

  const urlSelection =
    search.taskId !== undefined
      ? (items.find(
          (item) =>
            item.task.id === search.taskId &&
            (search.environmentId === undefined ||
              item.environment.environmentId === search.environmentId),
        ) ?? null)
      : null;

  const selectedItem = showTemplates
    ? null
    : (urlSelection ?? filteredItems[0] ?? items[0] ?? null);

  const selectItem = (item: AutomationItem) => {
    setShowTemplates(false);
    setMobileDetailOpen(true);
    void navigate({
      to: "/automations",
      search: {
        environmentId: item.environment.environmentId,
        taskId: item.task.id,
      },
      replace: true,
    });
  };

  const openCreate = (initialDraft?: Partial<DraftState>) => {
    if (!creationEnvironment) return;
    const nextNonce = editorNonce + 1;
    setEditorNonce(nextNonce);
    setEditor({
      environmentId: creationEnvironment.environmentId,
      task: null,
      initialDraft,
      key: `new:${creationEnvironment.environmentId}:${nextNonce}`,
    });
  };

  const openEdit = (environmentId: EnvironmentId, task: ScheduledTask) => {
    setEditor({
      environmentId,
      task,
      key: `edit:${automationKey(environmentId, task.id)}`,
    });
  };

  const multiEnvironment = connectedEnvironments.length > 1;

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}

        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <aside
            aria-label={gt`Automations list`}
            className={cn(
              "flex min-h-0 w-full shrink-0 flex-col border-r border-border/60 md:w-72 lg:w-80",
              mobileDetailOpen && selectedItem !== null && "hidden md:flex",
            )}
          >
            <div className="flex items-center justify-between gap-2 px-4 pt-5 pb-3">
              <h1 className="text-sm font-semibold text-foreground">
                <T>Automations</T>
              </h1>
              <div className="flex items-center gap-1">
                {items.length > 0 ? (
                  <Button
                    size="icon-xs"
                    variant={showTemplates ? "secondary" : "ghost-muted"}
                    aria-label={gt`Suggested automations`}
                    onClick={() => {
                      setShowTemplates((current) => !current);
                      setMobileDetailOpen(true);
                    }}
                  >
                    <LayoutTemplateIcon />
                  </Button>
                ) : null}
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`New automation`}
                  disabled={!creationEnvironment}
                  onClick={() => openCreate()}
                >
                  <PlusIcon />
                </Button>
              </div>
            </div>

            <div className="px-3 pb-3">
              <InputGroup variant="ghost">
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  value={queryText}
                  onChange={(event) => setQueryText(event.target.value)}
                  placeholder={gt({ context: "search field placeholder" })`Search`}
                  aria-label={gt`Search automations`}
                />
                {queryText ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Clear search`}
                      onClick={() => setQueryText("")}
                    >
                      <XIcon />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-1 px-2.5 pb-4">
                {loading && items.length === 0 ? (
                  <div
                    role="status"
                    aria-label={gt`Loading automations…`}
                    className="space-y-1.5 px-1"
                  >
                    {LIST_SKELETON_ROWS.map((row) => (
                      <div key={row} aria-hidden className="space-y-1.5 rounded-lg px-2.5 py-2">
                        <Skeleton shape="pill" className="h-3.5 w-36" />
                        <Skeleton shape="pill" className="h-3 w-24" />
                      </div>
                    ))}
                  </div>
                ) : filteredItems.length === 0 ? (
                  <p className="px-2.5 py-6 text-center text-xs text-muted-foreground">
                    {trimmedQuery ? <T>No matching automations</T> : <T>No automations yet</T>}
                  </p>
                ) : (
                  filteredItems.map((item) => {
                    const isSelected =
                      !showTemplates &&
                      selectedItem !== null &&
                      selectedItem.environment.environmentId === item.environment.environmentId &&
                      selectedItem.task.id === item.task.id;
                    const scheduleText = scheduleLabel(
                      item.task.schedule,
                      timestampFormat,
                      item.timeZone,
                      item.task.nextRunAt,
                      messages,
                      locale,
                    );
                    return (
                      <button
                        key={automationKey(item.environment.environmentId, item.task.id)}
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => selectItem(item)}
                        className={cn(
                          "flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isSelected
                            ? "bg-accent text-foreground"
                            : "text-foreground/85 hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        <span className="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                          <AutomationItemIcon task={item.task} className="size-4" />
                          {item.task.lastRunStatus === "failed" ? (
                            <span
                              aria-hidden
                              className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-destructive"
                            />
                          ) : item.task.lastRunStatus === "running" ? (
                            <span
                              aria-hidden
                              className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-info"
                            />
                          ) : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block truncate text-sm font-medium",
                              !item.task.enabled && "text-muted-foreground",
                            )}
                          >
                            {item.task.title}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {!item.task.enabled ? (
                              <T>
                                Paused · <Var>{scheduleText}</Var>
                              </T>
                            ) : (
                              scheduleText
                            )}
                          </span>
                          {multiEnvironment ? (
                            <span className="mt-0.5 flex items-center gap-1 truncate text-2xs text-muted-foreground/80">
                              <EnvironmentMachineIcon
                                kind={resolveEnvironmentMachineKind(item.environment.serverConfig)}
                                className="size-3 shrink-0"
                              />
                              <span className="truncate">{item.environment.label}</span>
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </aside>

          <section
            aria-label={gt`Automation details`}
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
              !mobileDetailOpen && selectedItem !== null && "hidden md:flex",
            )}
          >
            <ScrollArea className="min-h-0 flex-1">
              <div className="mx-auto w-full max-w-3xl px-6 py-8 sm:px-10">
                {connectedEnvironments.length === 0 ? (
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <CalendarClockIcon />
                      </EmptyMedia>
                      <EmptyTitle>
                        <T>No environments connected</T>
                      </EmptyTitle>
                      <EmptyDescription>
                        <T>Connect an environment to create and manage automations.</T>
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : selectedItem !== null ? (
                  <AutomationDetailPane
                    key={automationKey(
                      selectedItem.environment.environmentId,
                      selectedItem.task.id,
                    )}
                    item={selectedItem}
                    multiEnvironment={multiEnvironment}
                    onBack={() => setMobileDetailOpen(false)}
                    onEdit={() =>
                      openEdit(selectedItem.environment.environmentId, selectedItem.task)
                    }
                    onDeleted={() => {
                      setMobileDetailOpen(false);
                      void navigate({ to: "/automations", search: {}, replace: true });
                    }}
                  />
                ) : (
                  <AutomationsOverviewPane
                    canCreate={creationEnvironment !== null}
                    hasAutomations={items.length > 0}
                    onBack={() => {
                      setShowTemplates(false);
                      setMobileDetailOpen(false);
                    }}
                    onCreate={openCreate}
                  />
                )}
              </div>
            </ScrollArea>
          </section>
        </div>
      </div>

      {editor ? (
        <ScheduledTaskEditorDialog
          key={editor.key}
          initialEnvironmentId={editor.environmentId}
          task={editor.task}
          initialDraft={editor.initialDraft}
          onSaved={(environmentId, savedTask) => {
            setShowTemplates(false);
            setMobileDetailOpen(true);
            void navigate({
              to: "/automations",
              search: { environmentId, taskId: savedTask.id },
              replace: true,
            });
          }}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </SidebarInset>
  );
}

function AutomationDetailPane({
  item,
  multiEnvironment,
  onBack,
  onEdit,
  onDeleted,
}: {
  readonly item: AutomationItem;
  readonly multiEnvironment: boolean;
  readonly onBack: () => void;
  readonly onEdit: () => void;
  readonly onDeleted: () => void;
}) {
  const { environment, task, timeZone } = item;
  const environmentId = environment.environmentId;
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const projects = useProjects();
  const project = projects.find(
    (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
  );

  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const toggleTask = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "automation enabled",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "automation run now",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "automation delete",
  });

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "automation prompt",
      unavailableMessage: msg("Clipboard API is unavailable while copying prompt."),
      failureMessage: msg("Failed to copy prompt to the clipboard."),
    },
  });

  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);

  const isWebhook = task.schedule.type === "webhook";
  const threadMode = scheduledTaskThreadMode(task);
  const scheduleText = scheduleLabel(
    task.schedule,
    timestampFormat,
    timeZone,
    task.nextRunAt,
    messages,
    locale,
  );

  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action === "delete") {
      const message = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
    }
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggleTask({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await runTaskNow({ environmentId, input: { id: task.id } })
          : await deleteTask({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update automation`,
            description: String(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }
    if (action === "delete") {
      onDeleted();
    }
  };

  const statusText =
    task.blockedByPolicy !== undefined
      ? task.blockedByPolicy
      : !task.enabled
        ? gt`Paused`
        : isWebhook
          ? gt`Listening`
          : gt`Active`;

  const cloudSandbox = task.cloudSandbox ?? null;
  const cloudProviderLabel =
    cloudSandbox === null
      ? null
      : (environment.serverConfig?.settings?.sandboxProviders.find(
          (entry) => entry.id === cloudSandbox.providerId,
        )?.label ?? cloudSandbox.providerId);

  const workspaceSummary =
    cloudSandbox !== null
      ? cloudSandbox.branch
        ? gt`Cloud · ${{ provider: cloudProviderLabel ?? cloudSandbox.providerId }} (${{ branch: cloudSandbox.branch }})`
        : gt`Cloud · ${{ provider: cloudProviderLabel ?? cloudSandbox.providerId }}`
      : task.workspaceStrategy.type === "worktree"
        ? gt`Local · New worktree`
        : task.workspaceStrategy.type === "existing_worktree"
          ? gt`Local · ${{ path: task.workspaceStrategy.worktreePath }}`
          : gt`Local · Project checkout`;

  return (
    <div>
      <div className="mb-4 md:hidden">
        <Button size="xs" variant="ghost-muted" onClick={onBack}>
          <ArrowLeftIcon />
          <T>Automations</T>
        </Button>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">{task.title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span
              className={cn(
                "font-medium",
                task.blockedByPolicy !== undefined
                  ? "text-destructive"
                  : task.enabled
                    ? "text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {statusText}
            </span>
            <span aria-hidden>·</span>
            <span>{scheduleText}</span>
            <Badge variant="outline">
              {cloudSandbox !== null ? (
                <>
                  <CloudIcon />
                  <T>Cloud</T>
                </>
              ) : (
                <>
                  <LaptopIcon />
                  <T>Local</T>
                </>
              )}
            </Badge>
            {task.lastRunStatus !== "never" ? (
              <Badge variant={statusVariant(task.lastRunStatus)}>
                {messages(RUN_STATUS_LABELS[task.lastRunStatus])}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isWebhook ? (
            <Button size="sm" variant="outline" onClick={() => setDeliveriesOpen(true)}>
              <InboxIcon />
              <T>Deliveries</T>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !canOperate || task.lastRunStatus === "running"}
              onClick={() => void act("run")}
            >
              <PlayIcon />
              <T>Run now</T>
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={busy || !canOperate} onClick={onEdit}>
            <PencilIcon />
            <T>Edit</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !canOperate}
            onClick={() => void act("toggle")}
          >
            {task.enabled ? (
              <>
                <PauseIcon />
                <T>Pause</T>
              </>
            ) : (
              <>
                <PlayIcon />
                <T>Resume</T>
              </>
            )}
          </Button>
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={busy || !canOperate}
            onClick={() => void act("delete")}
          >
            <Trash2Icon />
            <T context="verb, delete the scheduled task">Delete</T>
          </Button>
        </div>
      </div>

      <div className="my-6 border-t border-border/60" />

      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-medium text-foreground">
            <T>Action</T>
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {cloudSandbox !== null ? (
              <T>Provisions a cloud sandbox and starts a new thread each run</T>
            ) : task.threadId !== null && threadMode !== "new_thread" ? (
              threadMode === "fresh_session" ? (
                <T>
                  Starts a fresh session in{" "}
                  <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
                </T>
              ) : (
                <T>
                  Sends a prompt to{" "}
                  <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
                </T>
              )
            ) : (
              <T>Starts a new thread each run</T>
            )}
          </p>
        </div>

        <div className="relative rounded-lg border border-border/70 bg-muted/25 p-4 pr-12">
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
            {task.prompt}
          </p>
          <div className="absolute top-2.5 right-2.5">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={isCopied ? gt`Copied prompt` : gt`Copy prompt`}
              onClick={() => copyToClipboard(task.prompt, undefined)}
            >
              {isCopied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          </div>
        </div>

        {isWebhook ? (
          <div className="pt-2">
            <WebhookEndpointField environmentId={environmentId} task={task} />
          </div>
        ) : null}

        {task.lastRunError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
            {task.lastRunError}
          </div>
        ) : null}
      </div>

      <div className="my-6 border-t border-border/60" />

      <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
        <dt className="text-muted-foreground">
          <T>Next run</T>
        </dt>
        <dd className="min-w-0 text-foreground">
          {task.blockedByPolicy !== undefined ? (
            <span className="text-destructive">{task.blockedByPolicy}</span>
          ) : !task.enabled ? (
            <span className="text-muted-foreground">
              <T>Paused</T>
            </span>
          ) : isWebhook ? (
            <T>On webhook request</T>
          ) : task.nextRunAt ? (
            <span>
              <ScheduledRelativeLabel value={task.nextRunAt} />
              <span className="text-muted-foreground">
                {" "}
                · {formatDateTimeTimestamp(task.nextRunAt, timestampFormat)}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">
              <T>Not scheduled</T>
            </span>
          )}
        </dd>

        <dt className="text-muted-foreground">
          <T>Last run</T>
        </dt>
        <dd className="min-w-0 text-foreground">
          {task.lastRunAt ? (
            <span>
              <ScheduledRelativeLabel value={task.lastRunAt} />
              <span className="text-muted-foreground">
                {" "}
                · {formatDateTimeTimestamp(task.lastRunAt, timestampFormat)}
                {task.runCount > 0
                  ? ` · ${gt`${plural(
                      { count: task.runCount },
                      {
                        one: part`${{ count: task.runCount }} run`,
                        other: part`${{ count: task.runCount }} runs`,
                      },
                    )}`}`
                  : ""}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">
              <T>Never run</T>
            </span>
          )}
        </dd>

        <dt className="text-muted-foreground">
          <T>Runs in</T>
        </dt>
        <dd className="min-w-0 truncate text-foreground">
          {project ? project.workspaceRoot : task.projectId}
          {multiEnvironment ? (
            <span className="text-muted-foreground"> · {environment.label}</span>
          ) : null}
        </dd>

        <dt className="text-muted-foreground">
          <T>Workspace</T>
        </dt>
        <dd className="min-w-0 truncate text-foreground">{workspaceSummary}</dd>

        <dt className="text-muted-foreground">
          <T>Model</T>
        </dt>
        <dd className="min-w-0 truncate text-foreground">
          {task.modelSelection.model}
          <span className="text-muted-foreground"> · {task.modelSelection.instanceId}</span>
        </dd>

        {task.threadId !== null && threadMode !== "new_thread" ? (
          <>
            <dt className="text-muted-foreground">
              <T>Thread</T>
            </dt>
            <dd className="min-w-0 text-foreground">
              <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
            </dd>
          </>
        ) : null}

        <dt className="text-muted-foreground">
          <T>Created</T>
        </dt>
        <dd className="min-w-0 text-muted-foreground">
          {formatDateTimeTimestamp(task.createdAt, timestampFormat)}
        </dd>
      </dl>

      {deliveriesOpen ? (
        <WebhookDeliveriesDialog
          environmentId={environmentId}
          task={task}
          onClose={() => setDeliveriesOpen(false)}
        />
      ) : null}
    </div>
  );
}

function AutomationsOverviewPane({
  canCreate,
  hasAutomations,
  onBack,
  onCreate,
}: {
  readonly canCreate: boolean;
  readonly hasAutomations: boolean;
  readonly onBack: () => void;
  readonly onCreate: (initialDraft?: Partial<DraftState>) => void;
}) {
  const messages = useMessages();

  return (
    <div>
      {hasAutomations ? (
        <div className="mb-4">
          <Button size="xs" variant="ghost-muted" onClick={onBack}>
            <ArrowLeftIcon />
            <T>Back to automation</T>
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            <T>Automations</T>
          </h2>
          <p className="text-sm text-muted-foreground">
            <T>
              Run prompts automatically on a schedule, once at a set time, or when a webhook fires.
            </T>
          </p>
        </div>
        <div className="shrink-0">
          <Button size="sm" disabled={!canCreate} onClick={() => onCreate()}>
            <PlusIcon />
            <T>New automation</T>
          </Button>
        </div>
      </div>

      <div className="mt-8">
        <h3 className="mb-3 text-sm font-medium text-muted-foreground">
          <T>Suggested automations</T>
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {SUGGESTED_AUTOMATIONS.map((template) => {
            const Icon = template.icon;
            return (
              <button
                key={template.id}
                type="button"
                disabled={!canCreate}
                onClick={() =>
                  onCreate({
                    ...template.draft,
                    title: messages(template.title),
                  })
                }
                className="flex cursor-pointer flex-col items-start gap-2.5 rounded-xl border border-border/70 bg-card/50 p-4 text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
              >
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/40 text-muted-foreground">
                    <Icon className="size-3.5" />
                  </span>
                  <span className="text-sm font-medium text-foreground">
                    {messages(template.title)}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {messages(template.description)}
                </p>
                <div className="mt-auto flex items-center gap-1.5 pt-1 text-xs text-muted-foreground/90">
                  <Clock3Icon className="size-3.5 shrink-0" />
                  <span>{messages(template.scheduleSummary)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
