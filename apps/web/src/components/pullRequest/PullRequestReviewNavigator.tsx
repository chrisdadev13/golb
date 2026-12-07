import { orderDiffFilesForReview } from "@t3tools/client-runtime/diff-file-order";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestDiffResult,
  PullRequestRef,
  PullRequestReviewGuide,
} from "@t3tools/contracts";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { CompassIcon, GitCommitHorizontalIcon } from "lucide-react";
import { mFallback, T, useGT, useMessages } from "gt-react";
import { type CSSProperties, useState } from "react";

import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import {
  fnv1a32,
  getDiffLineStat,
  getRenderablePatch,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { RelativeTime } from "../RelativeTime";
import { DiffFileTree, type DiffFileTreeEntry } from "../diffs/DiffFileTree";
import { diffFileTreeEntries } from "../diffs/diffFileTree.logic";
import { useHideTestFiles } from "../diffs/useHideTestFiles";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { GuideRail } from "./guide/GuideRail";
import { PullRequestDiffStat } from "./pullRequestPresentation";
import { usePendingReviewComments } from "./pullRequestReviewStore";
import { usePullRequestFilesViewed } from "./usePullRequestFilesViewed";

export type ReviewNavigatorTab = "files" | "guide" | "commits";

const MIN_NAV_WIDTH = 208;
const MAX_NAV_WIDTH = 420;
const CONTENT_RESERVE_WIDTH = 360;

const parsedNavFiles = new WeakMap<
  PullRequestDiffResult,
  {
    readonly entries: ReadonlyArray<DiffFileTreeEntry>;
    readonly totalStat: { readonly additions: number; readonly deletions: number };
  }
>();

function parseNavigatorFiles(result: PullRequestDiffResult) {
  const cached = parsedNavFiles.get(result);
  if (cached !== undefined) return cached;
  const parsed = getRenderablePatch(
    result.patch,
    `pr-nav:${fnv1a32(result.patch)}`,
    { compactPartialHunkOffsets: true, ignoreWhitespace: false },
    mFallback,
  );
  const files =
    parsed?.kind === "files" ? orderDiffFilesForReview(parsed.files, resolveFileDiffPath) : [];
  const omitted = new Map(
    (result.omittedFileStats ?? []).map((stat) => [stat.path, stat] as const),
  );
  const statsByPath = new Map<string, { readonly additions: number; readonly deletions: number }>();
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const stat = getDiffLineStat([file]);
    const withheld = stat.additions === 0 && stat.deletions === 0 ? omitted.get(path) : undefined;
    const additions = withheld?.additions ?? stat.additions;
    const deletions = withheld?.deletions ?? stat.deletions;
    statsByPath.set(path, { additions, deletions });
    totalAdditions += additions;
    totalDeletions += deletions;
  }
  const value = {
    entries: diffFileTreeEntries(files, { statsByPath }),
    totalStat: { additions: totalAdditions, deletions: totalDeletions },
  };
  parsedNavFiles.set(result, value);
  return value;
}

export function PullRequestReviewNavigator({
  environmentId,
  reference,
  detail,
  selectedCommitOid,
  activeTab,
  onTabChange,
  selectedFilePath,
  onSelectFile,
  onSelectCommit,
  guide,
  guideEnabled,
  guideRunning,
  canWriteGuide,
  guidePosition,
  guideSeen,
  onSelectGuideStop,
  onWriteGuide,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly detail: PullRequestDetailView;
  readonly selectedCommitOid: string | null;
  readonly activeTab: ReviewNavigatorTab;
  readonly onTabChange: (tab: ReviewNavigatorTab) => void;
  readonly selectedFilePath: string | null;
  readonly onSelectFile: (path: string) => void;
  readonly onSelectCommit: (oid: string | null) => void;
  readonly guide: PullRequestReviewGuide | null;
  readonly guideEnabled: boolean;
  readonly guideRunning: boolean;
  readonly canWriteGuide: boolean;
  readonly guidePosition: number;
  readonly guideSeen: ReadonlySet<number>;
  readonly onSelectGuideStop: (index: number) => void;
  readonly onWriteGuide: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [maxWidth, setMaxWidth] = useState(MAX_NAV_WIDTH);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: "t3code:pr-review-navigator-width",
    defaultWidth: 280,
    minWidth: MIN_NAV_WIDTH,
    maxWidth,
    edge: "left",
  });

  const [hideTestFiles] = useHideTestFiles();
  const diffQuery = useEnvironmentQuery(
    detail.capabilities.diff
      ? pullRequestEnvironment.diff({
          environmentId,
          input: {
            ...reference,
            ...(selectedCommitOid === null ? {} : { commit: selectedCommitOid }),
          },
        })
      : null,
    messages,
  );
  const filesViewed = usePullRequestFilesViewed({
    environmentId,
    reference,
    enabled: detail.capabilities.viewedFiles !== undefined,
  });
  const pendingComments = usePendingReviewComments(reference);

  const parsed = diffQuery.data ? parseNavigatorFiles(diffQuery.data) : null;
  const commentCountByPath = new Map<string, number>();
  for (const thread of detail.reviewThreads) {
    commentCountByPath.set(thread.path, (commentCountByPath.get(thread.path) ?? 0) + 1);
  }
  if (selectedCommitOid === null) {
    for (const comment of pendingComments) {
      commentCountByPath.set(comment.path, (commentCountByPath.get(comment.path) ?? 0) + 1);
    }
  }
  const baseEntries = parsed?.entries ?? [];
  const visibleEntries = (
    hideTestFiles ? baseEntries.filter((entry) => !isTestChangedFile(entry.path)) : baseEntries
  ).map((entry) => ({
    ...entry,
    commentCount: commentCountByPath.get(entry.path) ?? 0,
    viewed:
      filesViewed.enabled && filesViewed.isViewed(entry.path) && !filesViewed.isStale(entry.path),
  }));

  const orderedCommits = detail.commits.toSorted(
    (left, right) => Date.parse(right.committedDate) - Date.parse(left.committedDate),
  );

  return (
    <aside
      ref={(host) => {
        const row = host?.parentElement;
        if (!row) return;
        const measure = () => {
          const available = Math.max(MIN_NAV_WIDTH, row.clientWidth - CONTENT_RESERVE_WIDTH);
          setMaxWidth(Math.max(MIN_NAV_WIDTH, Math.min(MAX_NAV_WIDTH, available)));
        };
        measure();
        return observeResize(row, measure);
      }}
      aria-label={gt`Review navigator`}
      className="relative flex min-h-0 shrink-0 flex-col border-l border-border/60 bg-background"
      style={
        {
          [RESIZABLE_WIDTH_PROPERTY]: `${width}px`,
          width: `var(${RESIZABLE_WIDTH_PROPERTY})`,
        } as CSSProperties
      }
    >
      <div className="shrink-0 border-b border-border/60 px-2.5 py-2">
        <ToggleGroup
          aria-label={gt`Navigator sections`}
          variant="segmented"
          size="sm"
          className="w-full"
          value={[activeTab]}
          onValueChange={(next) => {
            const picked = next[0];
            if (picked === "files" || picked === "guide" || picked === "commits") {
              onTabChange(picked);
            }
          }}
        >
          <Toggle value="files" className="flex-1">
            <T>Files</T>
          </Toggle>
          {guideEnabled ? (
            <Toggle value="guide" className="flex-1">
              <span className="inline-flex items-center gap-1">
                <T>Guide</T>
                {guide !== null ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-info" />
                ) : null}
              </span>
            </Toggle>
          ) : null}
          <Toggle value="commits" className="flex-1">
            <span className="inline-flex items-center gap-1 tabular-nums">
              <T>Commits</T>
              {orderedCommits.length > 0 ? (
                <span className="text-2xs text-muted-foreground">{orderedCommits.length}</span>
              ) : null}
            </span>
          </Toggle>
        </ToggleGroup>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeTab === "files" ? (
          diffQuery.isPending && parsed === null ? (
            <div className="flex flex-1 items-center justify-center p-4">
              <Spinner />
            </div>
          ) : visibleEntries.length === 0 ? (
            <p className="p-4 text-xs text-muted-foreground">
              {detail.capabilities.diff ? (
                <T>No changed files to list.</T>
              ) : (
                <T>Diff unavailable for this host.</T>
              )}
            </p>
          ) : (
            <DiffFileTree
              ariaLabel={gt`Changed files`}
              entries={visibleEntries}
              totalStat={parsed?.totalStat ?? null}
              selectedPath={selectedFilePath}
              onSelectFile={onSelectFile}
            />
          )
        ) : activeTab === "guide" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3">
            {guide !== null ? (
              <GuideRail
                stops={guide.stops}
                position={guidePosition}
                seen={guideSeen}
                onSelect={onSelectGuideStop}
              />
            ) : (
              <div className="flex flex-col items-start gap-2.5 rounded-lg border border-border/60 bg-muted/20 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  {guideRunning ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <CompassIcon aria-hidden className="size-3.5 text-info-foreground" />
                  )}
                  <span>
                    {guideRunning ? <T>Writing review guide…</T> : <T>No guide generated yet</T>}
                  </span>
                </div>
                <p className="leading-relaxed text-muted-foreground">
                  <T>Generate an on-demand guided walkthrough to read this change in order.</T>
                </p>
                {canWriteGuide ? (
                  <Button
                    size="xs"
                    variant="default"
                    className="w-full"
                    disabled={guideRunning}
                    onClick={onWriteGuide}
                  >
                    {guideRunning ? <T>Analyzing…</T> : <T>Generate guide</T>}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
            <button
              type="button"
              onClick={() => onSelectCommit(null)}
              className={cn(
                "mb-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                selectedCommitOid === null
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <span>
                <T>All commits</T>
              </span>
              <span className="font-mono text-2xs tabular-nums">{orderedCommits.length}</span>
            </button>

            {orderedCommits.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-muted-foreground">
                <T>No commits loaded.</T>
              </p>
            ) : (
              <ol className="space-y-0.5">
                {orderedCommits.map((commit, index) => {
                  const selected = selectedCommitOid === commit.oid;
                  const isHead =
                    (detail.headSha !== undefined && commit.oid === detail.headSha) ||
                    (detail.headSha === undefined && index === 0);
                  return (
                    <li key={commit.oid}>
                      <button
                        type="button"
                        onClick={() => onSelectCommit(selected ? null : commit.oid)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          selected
                            ? "bg-accent text-foreground"
                            : "text-foreground/90 hover:bg-accent/50",
                        )}
                      >
                        <span className="flex items-start gap-1.5">
                          <GitCommitHorizontalIcon
                            aria-hidden
                            className="mt-0.5 size-3 shrink-0 text-muted-foreground"
                          />
                          <span className="line-clamp-2 min-w-0 flex-1 text-xs font-medium leading-snug">
                            {commit.messageHeadline || gt`Untitled commit`}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-4.5 text-2xs text-muted-foreground">
                          <code className="font-mono">{commit.oid.slice(0, 7)}</code>
                          <span>·</span>
                          <RelativeTime timestamp={commit.committedDate} />
                          {isHead ? (
                            <Badge size="sm" variant="success">
                              <T>Head</T>
                            </Badge>
                          ) : null}
                          {commit.additions !== undefined && commit.deletions !== undefined ? (
                            <PullRequestDiffStat
                              additions={commit.additions}
                              deletions={commit.deletions}
                              className="ml-auto font-mono text-3xs"
                            />
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>

      <RightPanelResizeHandle
        handlers={handlers}
        label={gt`Resize review navigator`}
        tabIndex={0}
        aria-valuenow={width}
        aria-valuemin={MIN_NAV_WIDTH}
        aria-valuemax={maxWidth}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          let nextWidth: number;
          switch (event.key) {
            case "ArrowLeft":
              nextWidth = width + 16;
              break;
            case "ArrowRight":
              nextWidth = width - 16;
              break;
            case "Home":
              nextWidth = MIN_NAV_WIDTH;
              break;
            case "End":
              nextWidth = maxWidth;
              break;
            default:
              return;
          }
          event.preventDefault();
          event.stopPropagation();
          setWidth(nextWidth);
        }}
      />
    </aside>
  );
}
