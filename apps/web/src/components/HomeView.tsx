import {
  scopeProjectRef,
  scopeThreadRef,
  scopedProjectKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { selectGroupDefaultProject } from "@t3tools/client-runtime/state/project-grouping";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  CircleHelpIcon,
  ClockIcon,
  FolderPlusIcon,
  MoreHorizontalIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  Trash2Icon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjectGroupRemoval } from "../hooks/useProjectGroupRemoval";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { cn, normalizeSearchText } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useDelegatedUnderParent, useVisibleThreadShells } from "../state/entities";
import type { SidebarThreadSummary } from "../types";
import { ProjectFavicon } from "./ProjectFavicon";
import { resolveThreadStatusPill } from "./Sidebar.logic";
import { Button } from "./ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { ScrollArea } from "./ui/scroll-area";
import { SidebarInset } from "./ui/sidebar";
import { useWorkflowEnvironmentIds } from "./workflows/useWorkflowEnvironmentIds";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const RECENT_THREADS_LIMIT = 24;

function groupIconFallbacks(
  memberProjects: SidebarProjectSnapshot["memberProjects"],
  representative: SidebarProjectSnapshot,
) {
  return memberProjects.filter(
    (member) =>
      member.environmentId !== representative.environmentId || member.id !== representative.id,
  );
}

function resolveDefaultProjectRef(group: SidebarProjectSnapshot) {
  const defaultMember = selectGroupDefaultProject(group.memberProjects) ?? group.memberProjects[0];
  if (!defaultMember) return null;
  return scopeProjectRef(defaultMember.environmentId, defaultMember.id);
}

function threadMatchesQuery(thread: SidebarThreadSummary, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (normalizeSearchText(thread.title).includes(normalizedQuery)) return true;
  if (thread.branch && normalizeSearchText(thread.branch).includes(normalizedQuery)) return true;
  if (
    thread.modelSelection?.model &&
    normalizeSearchText(thread.modelSelection.model).includes(normalizedQuery)
  ) {
    return true;
  }
  return false;
}

function HomeProjectButton({
  group,
  isSelected,
  canRemove = false,
  onSelect,
  onOpenSettings,
  onRemove,
}: {
  group: SidebarProjectSnapshot;
  isSelected: boolean;
  canRemove?: boolean;
  onSelect: (projectKey: string) => void;
  onOpenSettings?: (group: SidebarProjectSnapshot) => void;
  onRemove?: (group: SidebarProjectSnapshot) => void;
}) {
  const gt = useGT();
  const hasActions = onOpenSettings !== undefined || onRemove !== undefined;

  return (
    <div className="group/home-project relative flex items-center">
      <button
        type="button"
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelect(group.projectKey)}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          hasActions &&
            "group-hover/home-project:pr-9 group-focus-within/home-project:pr-9 group-has-data-popup-open/home-project:pr-9 pointer-coarse:pr-9",
          isSelected
            ? "bg-accent font-medium text-foreground"
            : "text-foreground/80 group-hover/home-project:bg-accent/50 group-hover/home-project:text-foreground group-has-data-popup-open/home-project:bg-accent/50 group-has-data-popup-open/home-project:text-foreground",
        )}
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
      </button>
      {hasActions ? (
        <div className="absolute inset-y-0 right-2 flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/home-project:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={gt`Project actions for ${{ project: group.displayName }}`}
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {onOpenSettings ? (
                <MenuItem onClick={() => onOpenSettings(group)}>
                  <SettingsIcon />
                  <T>Project settings</T>
                </MenuItem>
              ) : null}
              {onRemove ? (
                <MenuItem
                  variant="destructive"
                  disabled={!canRemove}
                  onClick={() => onRemove(group)}
                >
                  <Trash2Icon />
                  <T>Remove project</T>
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </div>
  );
}

export function HomeView() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const { canRemoveMembers, removeMembers } = useProjectGroupRemoval();
  const allProjectGroups = useSidebarProjectGroups();
  const visibleThreads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const workflowsReachable = useWorkflowEnvironmentIds().length > 0;
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);

  const activeProjects = allProjectGroups.filter((group) => !group.archived);
  const regularProjects = activeProjects.filter((group) => !group.isScratch);
  const scratchProjects = activeProjects.filter((group) => group.isScratch);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const selectedProject =
    activeProjects.find((group) => group.projectKey === selectedProjectKey) ??
    regularProjects[0] ??
    scratchProjects[0] ??
    null;

  const selectedMemberProjectKeys = new Set(
    selectedProject ? selectedProject.memberProjectRefs.map((ref) => scopedProjectKey(ref)) : [],
  );

  const normalizedQuery = normalizeSearchText(searchQuery);
  const isSearching = normalizedQuery.length > 0;

  const projectThreads = sortThreads(
    visibleThreads.filter(
      (thread) =>
        !isShownUnderParent(
          scopeThreadRef(thread.environmentId, thread.id),
          thread.lineage,
          delegatedUnderParent,
        ) &&
        selectedMemberProjectKeys.has(
          scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
        ),
    ),
    "updated_at",
  );

  const displayedThreads = isSearching
    ? projectThreads.filter((thread) => threadMatchesQuery(thread, normalizedQuery))
    : projectThreads.slice(0, RECENT_THREADS_LIMIT);

  const targetProjectRef = selectedProject ? resolveDefaultProjectRef(selectedProject) : null;

  const handleSelectProject = (projectKey: string) => {
    setSelectedProjectKey(projectKey);
    setSearchQuery("");
  };

  const handleOpenProjectSettings = (group: SidebarProjectSnapshot) => {
    void navigate({
      to: "/settings/projects",
      search: { project: group.projectKey, machine: undefined },
    });
  };

  const handleRemoveProject = async (group: SidebarProjectSnapshot) => {
    const { removed } = await removeMembers({
      members: group.memberProjects,
      groupMemberCount: group.memberProjects.length,
      displayName: group.displayName,
    });
    if (removed && selectedProject?.projectKey === group.projectKey) {
      setSelectedProjectKey(null);
      setSearchQuery("");
    }
  };

  const handleStartNewThread = () => {
    if (!targetProjectRef) return;
    void handleNewThread(targetProjectRef);
  };

  const handleOpenThread = (thread: SidebarThreadSummary) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: thread.environmentId,
        threadId: thread.id,
      },
    });
  };

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto w-full max-w-7xl px-6 py-10 sm:px-10 md:pt-16">
            <div className="grid grid-cols-1 items-start gap-8 md:grid-cols-[240px_minmax(0,1fr)] md:gap-12 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-14">
              <aside aria-label={gt`Projects and shortcuts`} className="min-w-0 md:pt-15">
                <div className="mb-2 flex items-center justify-between px-2">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>Projects</T>
                  </h2>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`Add project`}
                    onClick={() => openCommandPalette({ open: "add-project" })}
                  >
                    <FolderPlusIcon />
                  </Button>
                </div>

                <nav aria-label={gt`Projects`} className="flex flex-col gap-0.5">
                  {regularProjects.map((group) => (
                    <HomeProjectButton
                      key={group.projectKey}
                      group={group}
                      isSelected={selectedProject?.projectKey === group.projectKey}
                      canRemove={canRemoveMembers(group.memberProjects)}
                      onSelect={handleSelectProject}
                      onOpenSettings={handleOpenProjectSettings}
                      onRemove={(target) => void handleRemoveProject(target)}
                    />
                  ))}
                  {scratchProjects.length > 0 ? (
                    <div
                      className={cn(
                        "flex flex-col gap-0.5",
                        regularProjects.length > 0 && "mt-2 border-t border-border/60 pt-2",
                      )}
                    >
                      {scratchProjects.map((group) => (
                        <HomeProjectButton
                          key={group.projectKey}
                          group={group}
                          isSelected={selectedProject?.projectKey === group.projectKey}
                          onSelect={handleSelectProject}
                        />
                      ))}
                    </div>
                  ) : null}
                </nav>

                <nav aria-label={gt`Quick links`} className="mt-7 flex flex-col gap-0.5">
                  <Link
                    to="/automations"
                    className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <ClockIcon className="size-4 shrink-0" />
                    <span className="truncate">
                      <T>Automations</T>
                    </span>
                  </Link>
                  {workflowsReachable ? (
                    <Link
                      to="/workflows"
                      className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <WorkflowIcon className="size-4 shrink-0" />
                      <span className="truncate">
                        <T>Workflows</T>
                      </span>
                    </Link>
                  ) : null}
                  <Link
                    to="/settings/general"
                    className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <SettingsIcon className="size-4 shrink-0" />
                    <span className="truncate">
                      <T>Settings</T>
                    </span>
                  </Link>
                  <Link
                    to="/settings/about"
                    className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <CircleHelpIcon className="size-4 shrink-0" />
                    <span className="truncate">
                      <T>Help</T>
                    </span>
                  </Link>
                </nav>
              </aside>

              <section aria-label={gt`Recent threads`} className="min-w-0">
                <InputGroup size="lg">
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="size-4 text-muted-foreground" />
                  </InputGroupAddon>
                  <InputGroupInput
                    nativeInput
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && searchQuery) {
                        event.preventDefault();
                        setSearchQuery("");
                      } else if (event.key === "Enter" && displayedThreads[0]) {
                        event.preventDefault();
                        handleOpenThread(displayedThreads[0]);
                      }
                    }}
                    placeholder={
                      selectedProject
                        ? gt`Search threads in ${{ project: selectedProject.displayName }}`
                        : gt`Search threads`
                    }
                    aria-label={
                      selectedProject
                        ? gt`Search threads in ${{ project: selectedProject.displayName }}`
                        : gt`Search threads`
                    }
                  />
                  {isSearching ? (
                    <InputGroupAddon align="inline-end">
                      <Button
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={gt`Clear thread search`}
                        onClick={() => setSearchQuery("")}
                      >
                        <XIcon />
                      </Button>
                    </InputGroupAddon>
                  ) : null}
                </InputGroup>

                <div className="mt-6 flex items-center justify-between px-2">
                  <h1 className="text-xs font-medium text-muted-foreground">
                    {isSearching ? <T>Matching threads</T> : <T>Recent threads</T>}
                  </h1>
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    disabled={targetProjectRef === null}
                    onClick={handleStartNewThread}
                  >
                    <SquarePenIcon />
                    <T>New thread</T>
                  </Button>
                </div>

                {displayedThreads.length > 0 ? (
                  <div className="mt-2 flex flex-col gap-0.5">
                    {displayedThreads.map((thread) => {
                      const statusPill = resolveThreadStatusPill({ thread });
                      const threadKey = scopedThreadKey({
                        environmentId: thread.environmentId,
                        threadId: thread.id,
                      });
                      return (
                        <button
                          key={threadKey}
                          type="button"
                          onClick={() => handleOpenThread(thread)}
                          className="group flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/50 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "h-3.5 w-0.5 shrink-0 rounded-full",
                              statusPill ? statusPill.dotClass : "bg-border",
                            )}
                          />
                          {selectedProject ? (
                            <ProjectFavicon
                              project={selectedProject}
                              fallbackProjects={groupIconFallbacks(
                                selectedProject.memberProjects,
                                selectedProject,
                              )}
                              className="size-4 shrink-0"
                            />
                          ) : null}
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                            {thread.title}
                          </span>
                          {statusPill ? (
                            <span
                              className={cn("shrink-0 text-xs font-medium", statusPill.colorClass)}
                            >
                              {resolveMessage(statusPill.label)}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="mt-8 flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-10 text-center">
                    <p className="text-sm text-muted-foreground">
                      {isSearching ? (
                        <T>No threads match your search.</T>
                      ) : selectedProject ? (
                        gt`No threads in ${{ project: selectedProject.displayName }} yet.`
                      ) : (
                        <T>No threads yet.</T>
                      )}
                    </p>
                    <div className="mt-4">
                      {isSearching ? (
                        <Button size="sm" variant="outline" onClick={() => setSearchQuery("")}>
                          <T>Clear search</T>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={targetProjectRef === null}
                          onClick={handleStartNewThread}
                        >
                          <SquarePenIcon />
                          <T>New thread</T>
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
