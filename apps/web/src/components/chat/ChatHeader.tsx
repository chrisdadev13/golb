import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, CornerLeftUpIcon, MessagesSquare } from "lucide-react";
import {
  memo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import { WORKSPACE_TAB_CLASS } from "~/workspaceTitlebar";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { GuestShareIndicator } from "./GuestShareControls";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  onOpenThread: (threadId: ThreadId) => void;
  onSelectChat?: (() => void) | undefined;
  onNewThreadInProject: () => void;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  onSelectChat,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
}: ChatHeaderProps) {
  const gt = useGT();
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const activeProjectName = activeProject
    ? activeProject.isScratch
      ? gt`No project`
      : resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
    : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: gt`Project settings`, icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  return (
    <div
      data-active-tab={!onSelectChat}
      className={WORKSPACE_TAB_CLASS}
      onContextMenu={handleHeaderContextMenu}
    >
      {activeProject ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt`New thread in ${{ project: activeProjectName }}`}
              onClick={onNewThreadInProject}
              className="shrink-0 cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
          label={
            <T>
              New thread in <Var>{activeProjectName}</Var>
            </T>
          }
        >
          <ProjectFavicon project={activeProject} className="size-3.5" />
        </SharedTooltipTrigger>
      ) : (
        <MessagesSquare aria-hidden className="size-3.5 shrink-0" />
      )}
      {parentThreadLink ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={gt`Open parent thread: ${{ title: parentThreadLink.title }}`}
              onClick={() => onOpenThread(parentThreadLink.threadId)}
            />
          }
          label={parentThreadLink.title}
        >
          <CornerLeftUpIcon className="size-3.5" />
        </SharedTooltipTrigger>
      ) : null}
      {renamingTitle !== null ? (
        <input
          autoFocus
          dir="auto"
          aria-label={gt`Thread title`}
          className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
          defaultValue={renamingTitle}
          onBlur={(event) => {
            if (renameCommittedRef.current) return;
            if (
              event.relatedTarget instanceof HTMLElement &&
              event.relatedTarget.closest("button")
            ) {
              setRenaming(null);
              return;
            }
            commitRename(event.currentTarget.value);
          }}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={handleRenameKeyDown}
        />
      ) : isServerThread || onSelectChat ? (
        <SharedTooltipTrigger
          render={
            <button
              ref={titleButtonRef}
              type="button"
              aria-label={
                onSelectChat
                  ? activeThreadTitle
                  : gt`Thread actions for ${{ title: activeThreadTitle }}`
              }
              aria-haspopup={onSelectChat ? undefined : "menu"}
              aria-pressed={!onSelectChat}
              onClick={onSelectChat ?? openMenuFromTitle}
              onDoubleClick={!onSelectChat && canOperateThread ? handleTitleDoubleClick : undefined}
              className="group/thread-title inline-flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left before:absolute before:inset-0 before:-z-10 before:rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={activeThreadTitle}
        >
          <h2 className="min-w-0 flex-1 truncate" dir={textDirection(activeThreadTitle)}>
            {activeThreadTitle}
          </h2>
          <ChevronDownIcon
            aria-hidden
            data-thread-title-chevron
            className={cn(
              "size-3.5 shrink-0 opacity-0",
              !onSelectChat &&
                "group-hover/tab:opacity-100 group-focus-visible/thread-title:opacity-100",
            )}
          />
        </SharedTooltipTrigger>
      ) : (
        <SharedTooltipTrigger
          render={
            <h2
              aria-label={activeThreadTitle}
              className="min-w-0 flex-1 truncate"
              dir={textDirection(activeThreadTitle)}
            />
          }
          label={activeThreadTitle}
        >
          {activeThreadTitle}
        </SharedTooltipTrigger>
      )}
    </div>
  );
});

export function ThreadHeaderStatus({
  threadRef,
  linkOrigin,
}: {
  threadRef: ScopedThreadRef | null;
  linkOrigin: string | null;
}) {
  return (
    <>
      {linkOrigin ? (
        <SharedTooltipTrigger
          render={<Badge variant="info" size="sm" />}
          label={
            <>
              <T>
                Started by an agent on <Var>{linkOrigin}</Var> through a linked environment.
              </T>
            </>
          }
        >
          <T>
            From <Var>{linkOrigin}</Var>
          </T>
        </SharedTooltipTrigger>
      ) : null}
      {threadRef ? <GuestShareIndicator threadRef={threadRef} /> : null}
    </>
  );
}
