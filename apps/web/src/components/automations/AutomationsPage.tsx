import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import {
  CalendarClockIcon,
  CalendarIcon,
  Clock3Icon,
  CloudIcon,
  HeartPulseIcon,
  InboxIcon,
  LaptopIcon,
  ListChecksIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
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
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  RUN_STATUS_LABELS,
  ScheduledRelativeLabel,
  WebhookDeliveriesDialog,
  statusVariant,
} from "../settings/ScheduledTasksSettings";
import { scheduleLabel, type DraftState } from "../settings/scheduledTasksSettings.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AutomationEditorView } from "./AutomationEditorView";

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

interface NewEditorDraft {
  readonly environmentId: EnvironmentId;
  readonly initialDraft?: Partial<DraftState> | undefined;
  readonly key: string;
}

const LIST_SKELETON_ROWS = [0, 1, 2] as const;

function automationKey(environmentId: EnvironmentId, taskId: ScheduledTaskId): string {
  return `${environmentId}:${taskId}`;
}

function AutomationRowIcon({
  task,
  className,
}: {
  readonly task: ScheduledTask;
  readonly className?: string;
}) {
  if (task.cloudSandbox != null) return <CloudIcon className={className} />;
  if (task.schedule.type === "webhook") return <WebhookIcon className={className} />;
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
  const [newEditor, setNewEditor] = useState<NewEditorDraft | null>(null);
  const [editorNonce, setEditorNonce] = useState(0);

  const editingItem =
    search.taskId !== undefined
      ? (items.find(
          (item) =>
            item.task.id === search.taskId &&
            (search.environmentId === undefined ||
              item.environment.environmentId === search.environmentId),
        ) ?? null)
      : null;

  const openCreate = (initialDraft?: Partial<DraftState>) => {
    if (!creationEnvironment) return;
    const nextNonce = editorNonce + 1;
    setEditorNonce(nextNonce);
    setNewEditor({
      environmentId: creationEnvironment.environmentId,
      initialDraft,
      key: `new:${creationEnvironment.environmentId}:${nextNonce}`,
    });
  };

  const openEdit = (item: AutomationItem) => {
    setNewEditor(null);
    void navigate({
      to: "/automations",
      search: {
        environmentId: item.environment.environmentId,
        taskId: item.task.id,
      },
    });
  };

  const returnToList = () => {
    setNewEditor(null);
    if (search.taskId !== undefined || search.environmentId !== undefined) {
      void navigate({ to: "/automations", search: {}, replace: true });
    }
  };

  if (newEditor !== null) {
    return (
      <SidebarInset
        {...contentArea}
        role="main"
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <AutomationEditorView
          key={newEditor.key}
          initialEnvironmentId={newEditor.environmentId}
          task={null}
          initialDraft={newEditor.initialDraft}
          onSaved={() => returnToList()}
          onDeleted={() => returnToList()}
          onBack={returnToList}
        />
      </SidebarInset>
    );
  }

  if (editingItem !== null) {
    return (
      <SidebarInset
        {...contentArea}
        role="main"
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      >
        <AutomationEditorView
          key={automationKey(editingItem.environment.environmentId, editingItem.task.id)}
          initialEnvironmentId={editingItem.environment.environmentId}
          task={editingItem.task}
          onSaved={() => returnToList()}
          onDeleted={() => returnToList()}
          onBack={returnToList}
        />
      </SidebarInset>
    );
  }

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
          (project?.title.toLowerCase().includes(trimmedQuery) ?? false) ||
          (project?.workspaceRoot.toLowerCase().includes(trimmedQuery) ?? false)
        );
      })
    : items;

  const multiEnvironment = connectedEnvironments.length > 1;

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}

        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto w-full max-w-4xl space-y-8 px-6 py-10 sm:px-10 md:pt-14">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-foreground">
                  <T>Automations</T>
                </h1>
                <p className="text-sm text-muted-foreground">
                  <T>
                    Run prompts automatically on a schedule, once at a set time, or when a webhook
                    fires.
                  </T>
                </p>
              </div>
              <div className="shrink-0">
                <Button size="sm" disabled={!creationEnvironment} onClick={() => openCreate()}>
                  <PlusIcon />
                  <T>New automation</T>
                </Button>
              </div>
            </header>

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
            ) : (
              <>
                {loading && items.length === 0 ? (
                  <div
                    role="status"
                    aria-label={gt`Loading automations…`}
                    className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card/30"
                  >
                    {LIST_SKELETON_ROWS.map((row) => (
                      <div
                        key={row}
                        aria-hidden
                        className="flex items-center justify-between gap-4 px-4 py-3.5"
                      >
                        <div className="space-y-1.5">
                          <Skeleton shape="pill" className="h-4 w-44" />
                          <Skeleton shape="pill" className="h-3 w-64" />
                        </div>
                        <Skeleton shape="pill" className="h-5 w-9" />
                      </div>
                    ))}
                  </div>
                ) : items.length > 0 ? (
                  <section aria-label={gt`Your automations`} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>
                          Showing <Var>{filteredItems.length}</Var>
                        </T>
                      </span>
                      <div className="w-full sm:w-64">
                        <InputGroup>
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
                    </div>

                    {filteredItems.length === 0 ? (
                      <div className="rounded-xl border border-border/60 bg-card/30 px-4 py-10 text-center text-sm text-muted-foreground">
                        <T>No matching automations</T>
                      </div>
                    ) : (
                      <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/30">
                        {filteredItems.map((item) => (
                          <AutomationListRow
                            key={automationKey(item.environment.environmentId, item.task.id)}
                            item={item}
                            multiEnvironment={multiEnvironment}
                            onOpen={() => openEdit(item)}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                ) : null}

                <section aria-label={gt`Suggested automations`} className="space-y-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>Suggested automations</T>
                  </h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {SUGGESTED_AUTOMATIONS.map((template) => {
                      const Icon = template.icon;
                      return (
                        <button
                          key={template.id}
                          type="button"
                          disabled={!creationEnvironment}
                          onClick={() =>
                            openCreate({
                              ...template.draft,
                              title: messages(template.title),
                            })
                          }
                          className="flex cursor-pointer flex-col items-start gap-2.5 rounded-xl border border-border/60 bg-card/30 p-4 text-left transition-colors hover:border-border hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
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
                </section>
              </>
            )}
          </div>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}

function AutomationListRow({
  item,
  multiEnvironment,
  onOpen,
}: {
  readonly item: AutomationItem;
  readonly multiEnvironment: boolean;
  readonly onOpen: () => void;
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

  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);

  const isWebhook = task.schedule.type === "webhook";
  const isCloud = task.cloudSandbox != null;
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
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update automation`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };

  return (
    <div className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-accent/30">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none focus-visible:underline"
      >
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/30 text-muted-foreground">
          <AutomationRowIcon task={task} className="size-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "truncate text-sm font-medium",
                task.enabled ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {task.title}
            </span>
            <Badge variant="outline">
              {isCloud ? (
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

          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            <span>{scheduleText}</span>
            {project ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{project.title}</span>
              </>
            ) : null}
            {!task.enabled ? (
              <>
                <span aria-hidden>·</span>
                <span>
                  <T>Paused</T>
                </span>
              </>
            ) : task.nextRunAt && !isWebhook ? (
              <>
                <span aria-hidden>·</span>
                <span>
                  <T>
                    Next <ScheduledRelativeLabel value={task.nextRunAt} />
                  </T>
                </span>
              </>
            ) : null}
            {multiEnvironment ? (
              <>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1">
                  <EnvironmentMachineIcon
                    kind={resolveEnvironmentMachineKind(environment.serverConfig)}
                    className="size-3"
                  />
                  {environment.label}
                </span>
              </>
            ) : null}
          </div>
        </div>
      </button>

      <div className="hidden shrink-0 text-xs text-muted-foreground md:block">
        {task.modelSelection.model}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {!isWebhook ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canOperate || task.lastRunStatus === "running"}
            onClick={() => void act("run")}
          >
            <PlayIcon />
            <T>Run</T>
          </Button>
        ) : null}

        <Switch
          checked={task.enabled}
          disabled={busy || !canOperate}
          aria-label={gt`Enable ${{ title: task.title }}`}
          onCheckedChange={() => void act("toggle")}
        />

        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={busy || !canOperate}
                aria-label={gt`Actions for ${{ title: task.title }}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onOpen}>
              <PencilIcon />
              <T>Edit</T>
            </MenuItem>
            {isWebhook ? (
              <MenuItem onClick={() => setDeliveriesOpen(true)}>
                <InboxIcon />
                <T>Deliveries</T>
              </MenuItem>
            ) : (
              <MenuItem onClick={() => void act("run")}>
                <PlayIcon />
                <T>Run now</T>
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem onClick={() => void act("delete")}>
              <Trash2Icon />
              <T context="verb, delete the scheduled task">Delete</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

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
