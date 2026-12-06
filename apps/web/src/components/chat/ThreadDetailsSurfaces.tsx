import { formatDiffCount } from "@t3tools/client-runtime/diff-count";
import {
  branchChangesStatusRevision,
  revisionedQuery,
} from "@t3tools/client-runtime/state/revisionedQuery";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronsRightIcon,
  FileDiffIcon,
  FileTextIcon,
  FilesIcon,
  Globe2Icon,
  MoreHorizontalIcon,
  SmartphoneIcon,
  TerminalSquareIcon,
} from "lucide-react";

import {
  selectThreadBranchBaseRef,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../../diffPanelStore";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../../rightPanelStore";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { reviewEnvironment } from "../../state/review";
import { vcsEnvironment } from "../../state/vcs";
import { resolveChangesTotals } from "../GitActionsControl.logic";
import { ChangeBreakdownGrid } from "../pullRequest/ChangeBreakdownGrid";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { useDismissThreadDetailsPanel } from "./threadDetailsDismiss";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

function SurfaceTabIcon({ surface }: { readonly surface: RightPanelSurface }) {
  switch (surface.kind) {
    case "diff":
      return <FileDiffIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "files":
      return <FilesIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "file":
      return <FileTextIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "terminal":
      return <TerminalSquareIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "preview":
      return <Globe2Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "device":
      return <SmartphoneIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
    case "pull-request":
    case "pull-requests":
      return (
        <PullRequestGlyph.pullRequest className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      );
    default:
      return <FileTextIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />;
  }
}

function OpenTabLabel({ surface }: { readonly surface: RightPanelSurface }) {
  switch (surface.kind) {
    case "diff":
      return <T>Changes</T>;
    case "files":
      return <T>Files</T>;
    case "file":
      return <>{surface.relativePath.split("/").at(-1) ?? surface.relativePath}</>;
    case "terminal":
      return <T>Terminal</T>;
    case "preview":
      return <T>Browser</T>;
    case "device":
      return <>{surface.title ?? <T>Device</T>}</>;
    case "pull-request":
      return <>#{surface.number}</>;
    case "pull-requests":
      return <T>Linked items</T>;
    case "issue":
      return <>{surface.key}</>;
    case "linked-thread":
    case "workflow-run":
      return <>{surface.title}</>;
    case "thread":
      return <T>Thread</T>;
  }
}

function ThreadDetailsChangesRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly gitCwd: string | null;
  readonly workspaceMutationId: string | null;
  readonly onOpenChanges: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const dismiss = useDismissThreadDetailsPanel();
  const { canReadFiles } = useFilesystemReadAccess(props.threadRef.environmentId, messages);
  const ignoreWhitespaceSetting = useClientSettings((settings) => settings.diffIgnoreWhitespace);
  const ignoreWhitespace =
    useDiffPanelSessionStore((state) => state.ignoreWhitespace) ?? ignoreWhitespaceSetting;
  const changesBaseRef = useDiffPanelStore((state) =>
    selectThreadBranchBaseRef(state, props.threadRef),
  );
  const gitStatusQuery = useEnvironmentQuery(
    props.gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: props.threadRef.environmentId,
          input: { cwd: props.gitCwd },
        })
      : null,
  );
  const gitStatus = gitStatusQuery.data;
  const isRepo = gitStatus?.isRepo ?? true;
  const changesStatusRevision = branchChangesStatusRevision(gitStatus) ?? null;
  const changesPreview = useEnvironmentQuery(
    isRepo && canReadFiles && changesStatusRevision !== null && props.gitCwd !== null
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: props.threadRef.environmentId,
            input: {
              cwd: props.gitCwd,
              ...(changesBaseRef ? { baseRef: changesBaseRef } : {}),
              ignoreWhitespace,
              metadataOnly: true,
              sourceKind: "branch-range",
            },
          }),
          props.workspaceMutationId,
          { detail: changesStatusRevision },
        )
      : null,
  );
  const resolved = resolveChangesTotals(
    gitStatus,
    changesPreview.data?.sources.find((source) => source.kind === "branch-range"),
  );
  const totals = resolved ?? { insertions: 0, deletions: 0 };
  const breakdown = resolved?.breakdown ?? null;
  const hasCounts = totals.insertions > 0 || totals.deletions > 0;
  const baseLabel = resolved
    ? resolved.baseRef === null
      ? gt`Uncommitted`
      : gt`vs ${{ ref: resolved.baseRef }}`
    : null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ThreadDetailsControl
            type="button"
            variant="ghost"
            size="sm"
            part="row"
            onClick={() => {
              props.onOpenChanges();
              dismiss?.();
            }}
          />
        }
      >
        <FileDiffIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className={cn("shrink-0", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <T>Changes</T>
          </span>
          {hasCounts ? (
            <span className="flex shrink-0 items-baseline gap-1.5 font-mono text-xs tabular-nums">
              <span
                className={
                  totals.insertions ? "text-diff-addition-foreground" : "text-muted-foreground"
                }
              >
                +{formatDiffCount(totals.insertions)}
              </span>
              <span
                className={
                  totals.deletions ? "text-diff-deletion-foreground" : "text-muted-foreground"
                }
              >
                -{formatDiffCount(totals.deletions)}
              </span>
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      {breakdown && hasCounts ? (
        <TooltipPopup key={JSON.stringify(breakdown)} side="left">
          <div className="flex flex-col gap-1">
            {baseLabel ? <span className="text-2xs text-muted-foreground">{baseLabel}</span> : null}
            <ChangeBreakdownGrid
              breakdown={breakdown}
              total={{ additions: totals.insertions, deletions: totals.deletions }}
            />
          </div>
        </TooltipPopup>
      ) : baseLabel ? (
        <TooltipPopup side="left">{baseLabel}</TooltipPopup>
      ) : null}
    </Tooltip>
  );
}

export interface ThreadDetailsSurfacesProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectName: string | undefined;
  readonly gitCwd: string | null;
  readonly workspaceMutationId: string | null;
  readonly showChanges: boolean;
  readonly showCollapse?: boolean;
  readonly onCollapse: () => void;
  readonly onOpenFiles?: (() => void) | undefined;
  readonly onOpenChanges?: (() => void) | undefined;
  readonly onOpenTerminal?: (() => void) | undefined;
  readonly onOpenBrowser?: (() => void) | undefined;
}

export function ThreadDetailsSurfaces(props: ThreadDetailsSurfacesProps) {
  const gt = useGT();
  const dismiss = useDismissThreadDetailsPanel();
  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, props.threadRef),
  );
  const openTabs = !panelState.isOpen ? panelState.surfaces : [];
  const headerLabel = props.projectName
    ? gt`On ${{ project: props.projectName }}`
    : gt`Thread details`;
  const hasSurfaceRows =
    props.onOpenFiles !== undefined ||
    (props.showChanges && props.onOpenChanges !== undefined) ||
    props.onOpenTerminal !== undefined ||
    props.onOpenBrowser !== undefined;

  const invoke = (action: () => void) => () => {
    action();
    dismiss?.();
  };

  return (
    <div className="px-2 pt-1 pb-1">
      {openTabs.length > 0 ? (
        <div className="mb-2">
          <div className="mb-0.5 flex h-7 min-w-0 items-center px-2.5">
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground/75 select-none">
              <T>Open tabs</T>
            </span>
          </div>
          <div className="flex flex-col">
            {openTabs.map((surface) => (
              <ThreadDetailsControl
                key={surface.id}
                size="sm"
                variant="ghost"
                part="row"
                onClick={() => {
                  useRightPanelStore.getState().activateSurface(props.threadRef, surface.id);
                  dismiss?.();
                }}
              >
                <SurfaceTabIcon surface={surface} />
                <span className={cn("min-w-0 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                  <OpenTabLabel surface={surface} />
                </span>
              </ThreadDetailsControl>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mb-0.5 flex h-7 min-w-0 items-center justify-between gap-1 ps-2.5 pe-1">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground/75 select-none">
          {headerLabel}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <ThreadDetailsControl
                      size="icon-xs"
                      variant="ghost"
                      part="icon"
                      tone="muted"
                      aria-label={gt`Customize thread details`}
                    />
                  }
                />
              }
              label={<T>Customize thread details</T>}
              side="bottom"
            >
              <MoreHorizontalIcon className="size-3.5" aria-hidden />
            </SharedTooltipTrigger>
            <MenuPopup align="end" side="bottom">
              <ThreadDetailsItemsMenuItems />
            </MenuPopup>
          </Menu>
          {props.showCollapse !== false ? (
            <SharedTooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="muted"
                  aria-label={gt`Hide thread details`}
                  onClick={props.onCollapse}
                />
              }
              label={<T>Hide thread details</T>}
              side="bottom"
            >
              <ChevronsRightIcon className="size-4" aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </div>

      {hasSurfaceRows ? (
        <nav aria-label={gt`Workspace views`} className="flex flex-col">
          {props.onOpenFiles ? (
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              onClick={invoke(props.onOpenFiles)}
            >
              <FilesIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                <T>Files</T>
              </span>
            </ThreadDetailsControl>
          ) : null}

          {props.showChanges && props.onOpenChanges ? (
            <ThreadDetailsChangesRow
              threadRef={props.threadRef}
              gitCwd={props.gitCwd}
              workspaceMutationId={props.workspaceMutationId}
              onOpenChanges={props.onOpenChanges}
            />
          ) : null}

          {props.onOpenTerminal ? (
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              onClick={invoke(props.onOpenTerminal)}
            >
              <TerminalSquareIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                <T>Terminal</T>
              </span>
            </ThreadDetailsControl>
          ) : null}

          {props.onOpenBrowser ? (
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              onClick={invoke(props.onOpenBrowser)}
            >
              <Globe2Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                <T>Browser</T>
              </span>
            </ThreadDetailsControl>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
