import type { PullRequestListEntry, PullRequestSummary, ScopedThreadRef } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  EllipsisIcon,
  GitBranchIcon,
  MessageSquareIcon,
  PanelRightIcon,
  TagIcon,
  UserRoundIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, select, plural, part } from "gt-react";
import type { ReactNode } from "react";
import {
  sourceControlClients,
  type ChangeRequestTerminology,
} from "@t3tools/client-runtime/source-control-clients";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { RelativeTime } from "~/components/RelativeTime";

import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { PullRequestDetailTabBar } from "./PullRequestDetailLayout";
import { PullRequestGlyph } from "./pullRequestIcons";
import {
  PullRequestActorLabel,
  PullRequestDiffStat,
  PullRequestLabelChip,
  pullRequestChecksStatePresentation,
  resolvePullRequestState,
} from "./pullRequestPresentation";
import { resolveFilterOptions } from "./pullRequestListOptions";

import { changeRequestTermKind } from "./changeRequestTerm";

export function GhostBar({ className }: { className?: string | undefined }) {
  return <span aria-hidden className={cn("block h-3 rounded bg-muted-foreground/15", className)} />;
}

const TITLE_WIDTHS = ["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-2/5", "w-3/5", "w-1/2"];
const META_WIDTHS = ["w-2/5", "w-1/3", "w-2/5", "w-1/4", "w-1/3", "w-2/5", "w-1/3"];
const DEFAULT_DETAIL_TABS = [
  { value: "summary", label: msg({ context: "pull request tab" })`Overview` },
  { value: "timeline", label: msg({ context: "pull request tab" })`Timeline` },
  { value: "code", label: msg({ context: "pull request tab" })`Diff` },
] as const;

export function PullRequestListGhost({ rows = 7, caption }: { rows?: number; caption?: string }) {
  const gt = useGT();
  return (
    <div role="status" aria-label={caption ?? gt`Loading pull requests`} className="space-y-0.5">
      {/* Outside the pulse so the explanation stays readable. */}
      {caption ? (
        <p className="px-2 pb-1 @lg:px-3 text-xs font-medium text-muted-foreground">{caption}</p>
      ) : null}
      <div className="motion-safe:animate-skeleton space-y-0.5">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2 py-2.5 @lg:px-3"
          >
            <GhostBar className="size-4 rounded-full" />
            <div className="min-w-0 space-y-1.5">
              <GhostBar className={cn("h-4", TITLE_WIDTHS[index % TITLE_WIDTHS.length])} />
              <GhostBar className={cn("h-3.5", META_WIDTHS[index % META_WIDTHS.length])} />
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <GhostBar className="w-12" />
              <GhostBar className="w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PullRequestDetailGhost({
  seed: entry,
  summary,
  actions,
  tabs: requestedTabs,
  activeTab,
  number,
  onBack,
  onClose,
  threadRef = null,
}: {
  seed?: PullRequestListEntry | null;
  summary?: PullRequestSummary | null;
  actions?: ReactNode;
  tabs?: ReadonlyArray<{ value: string; label: string }>;
  activeTab?: string;
  number?: number;
  onBack?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  threadRef?: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const openLink = useOpenLink(threadRef);
  const tabs = requestedTabs ?? resolveFilterOptions(DEFAULT_DETAIL_TABS, resolve);
  const seed = summary
    ? {
        ...entry,
        ...summary,
        isDraft: summary.isDraft ?? entry?.isDraft,
      }
    : entry;
  const terminology = sourceControlClients.get(seed?.provider).changeRequest;
  const statePresentation = seed
    ? resolvePullRequestState(
        {
          state: seed.state,
          isDraft: seed.isDraft ?? false,
        },
        resolve,
      )
    : null;
  // Passing list rollups can omit workflows awaiting approval; wait for detail.
  const checksPresentation =
    seed?.checksState === "failing" || seed?.checksState === "pending"
      ? pullRequestChecksStatePresentation(seed.checksState, resolve)
      : null;
  const changedFiles = summary?.changedFiles ?? null;
  const selectedTab =
    tabs.find((item) => item.value === activeTab)?.value ?? tabs[0]?.value ?? "summary";
  const shortRepository = seed ? (seed.repository.split("/").at(-1) ?? seed.repository) : null;

  return (
    <div
      role="status"
      aria-label={gt`Loading ${select(
        { term: changeRequestTermKind(terminology) },
        {
          mr: "merge request",
          cr: "change request",
          other: "pull request",
        },
      )}`}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-background",
        !seed && "motion-safe:animate-skeleton",
      )}
    >
      <div className="@container/pr-header flex min-w-0 shrink-0 flex-col border-b border-border/60">
        <div className="flex h-10 min-w-0 items-center gap-2 border-b border-border/60 px-4">
          {onBack ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              className="-ml-1.5 shrink-0"
              onClick={onBack}
              aria-label={gt`Back to this thread's pull requests`}
            >
              <ArrowLeftIcon aria-hidden className="size-3.5" />
            </Button>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {statePresentation ? (
              <statePresentation.Icon
                aria-hidden
                className={cn("size-4 shrink-0", statePresentation.toneClassName)}
              />
            ) : (
              <GhostBar className="size-4 shrink-0 rounded-full" />
            )}
            {seed ? (
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {seed.title}
              </span>
            ) : (
              <GhostBar className="h-4 w-56 max-w-full" />
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-1">
            <Button
              size="icon-xs"
              variant="ghost"
              disabled
              aria-label={gt`${select(
                { term: changeRequestTermKind(terminology) },
                {
                  mr: "Merge request",
                  cr: "Change request",
                  other: "Pull request",
                },
              )} actions loading`}
            >
              <EllipsisIcon aria-hidden className="size-4" />
            </Button>
            {onClose ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Collapse ${select(
                  { term: changeRequestTermKind(terminology) },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )} panel`}
                onClick={onClose}
              >
                <PanelRightIcon aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>

        <PullRequestDetailTabBar tabs={tabs} value={selectedTab} inert>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {actions ?? (
              <>
                <GhostBar className="h-6 w-14 rounded-md" />
                <GhostBar className="h-6 w-16 rounded-md" />
              </>
            )}
          </div>
        </PullRequestDetailTabBar>
      </div>

      <div
        tabIndex={-1}
        data-workspace-focus-default
        className="min-h-0 flex-1 overflow-hidden outline-none"
      >
        <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6">
          <header>
            {seed ? (
              <h1 className="text-xl font-semibold tracking-tight leading-snug text-foreground">
                {seed.title}
              </h1>
            ) : (
              <GhostBar className="h-6 w-4/5 max-w-md" />
            )}
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
              {seed ? (
                <>
                  <PullRequestActorLabel actor={seed.author ?? null} tooltip={false} />
                  <button
                    type="button"
                    onClick={(event) => void openLink(seed.url, { event }).catch(console.error)}
                    className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {shortRepository}#{seed.number}
                  </button>
                  <RelativeTime timestamp={seed.updatedAt} />
                </>
              ) : (
                <>
                  <span className="flex items-center gap-1.5">
                    <GhostBar className="size-4 rounded-full" />
                    <GhostBar className="h-3 w-16" />
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">#{number ?? "…"}</span>
                  <GhostBar className="h-3 w-12" />
                </>
              )}
            </div>
          </header>

          <section className="mt-6 space-y-2">
            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <PullRequestGlyph.pullRequest aria-hidden className="size-3.5 opacity-75" />
                <T context="pull request property">Status</T>
              </span>
              <span className="min-w-0 text-foreground">
                {statePresentation ? (
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <statePresentation.Icon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", statePresentation.toneClassName)}
                    />
                    {statePresentation.label}
                  </span>
                ) : (
                  <GhostBar className="h-3.5 w-24" />
                )}
              </span>
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <CircleCheckIcon aria-hidden className="size-3.5 opacity-75" />
                <T context="CI checks section">Checks</T>
              </span>
              <span className="min-w-0 text-foreground">
                {checksPresentation ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 font-medium",
                      checksPresentation.toneClassName,
                    )}
                  >
                    <checksPresentation.Icon aria-hidden className="size-3.5" />
                    {checksPresentation.label}
                  </span>
                ) : (
                  <GhostBar className="h-3.5 w-20" />
                )}
              </span>
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <GitBranchIcon aria-hidden className="size-3.5 opacity-75" />
                <T context="pull request property">Branch</T>
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-foreground">
                {seed ? (
                  <>
                    <MiddleTruncate value={seed.headBranch} />
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3 shrink-0 text-muted-foreground/60"
                    />
                    <span className="text-muted-foreground">
                      <MiddleTruncate value={seed.baseBranch} />
                    </span>
                    <PullRequestDiffStat
                      additions={seed.additions ?? 0}
                      deletions={seed.deletions ?? 0}
                      className="shrink-0 font-mono text-xs"
                    />
                    {changedFiles !== null ? (
                      <span className="text-muted-foreground tabular-nums">
                        ·{" "}
                        {gt`${plural(
                          { count: changedFiles },
                          {
                            one: part`${{ formatted: changedFiles.toLocaleString() }} file`,
                            other: part`${{ formatted: changedFiles.toLocaleString() }} files`,
                          },
                        )}`}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <GhostBar className="h-3.5 w-52" />
                )}
              </span>
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <UserRoundIcon aria-hidden className="size-3.5 opacity-75" />
                <T>Reviewers</T>
              </span>
              <GhostBar className="h-3.5 w-24" />
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <TagIcon aria-hidden className="size-3.5 opacity-75" />
                <T>Labels</T>
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1 text-foreground">
                {entry?.labels ? (
                  entry.labels.length > 0 ? (
                    entry.labels.map((label) => (
                      <PullRequestLabelChip
                        key={label.name}
                        label={label}
                        size="default"
                        className="max-w-48"
                      />
                    ))
                  ) : (
                    <GhostBar className="h-3.5 w-20" />
                  )
                ) : (
                  <GhostBar className="h-3.5 w-24" />
                )}
              </span>
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <MessageSquareIcon aria-hidden className="size-3.5 opacity-75" />
                <T context="pull request property">Thread</T>
              </span>
              <GhostBar className="h-3.5 w-28" />
            </div>

            <div className="grid min-h-7 min-w-0 grid-cols-[6.75rem_minmax(0,1fr)] items-center gap-x-3 text-xs sm:min-h-6">
              <span className="flex items-center gap-2 text-muted-foreground">
                <CircleDashedIcon aria-hidden className="size-3.5 opacity-75" />
                <T context="pull request property">Issue</T>
              </span>
              <GhostBar className="h-3.5 w-16" />
            </div>
          </section>

          <section className="mt-6 space-y-3">
            <GhostBar className="h-5 w-36" />
            <div className="space-y-2">
              <GhostBar className="h-4 w-full" />
              <GhostBar className="h-4 w-11/12" />
              <GhostBar className="h-4 w-4/5" />
              <GhostBar className="h-4 w-2/3" />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function PullRequestPeopleGhost({ rows = 4 }: { rows?: number }) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading people`}
      className="motion-safe:animate-skeleton space-y-1 p-1"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-7 items-center gap-2 rounded-md px-2">
          <GhostBar className="size-4 rounded-full" />
          <GhostBar className={META_WIDTHS[index % META_WIDTHS.length]} />
        </div>
      ))}
    </div>
  );
}

export function PullRequestTimelineGhost({ rows = 6 }: { rows?: number }) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading timeline`}
      className="motion-safe:animate-skeleton px-4 py-5"
    >
      <div className="relative ml-2 border-l border-border/70 pl-5">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="relative pb-5">
            <GhostBar className="absolute -left-[1.55rem] top-1 size-2 rounded-full" />
            <GhostBar className={cn("h-3.5", TITLE_WIDTHS[index % TITLE_WIDTHS.length])} />
            <GhostBar className="mt-1.5 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PullRequestConversationGhost({
  rows = 3,
  terminology,
}: {
  rows?: number;
  terminology: ChangeRequestTerminology;
}) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading ${select(
        { term: changeRequestTermKind(terminology) },
        {
          mr: "merge request",
          cr: "change request",
          other: "pull request",
        },
      )} conversation`}
      className="motion-safe:animate-skeleton space-y-4 py-2"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-start gap-2">
          <GhostBar className="size-5 shrink-0 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <GhostBar className={META_WIDTHS[index % META_WIDTHS.length]} />
            <GhostBar className="w-full" />
            <GhostBar className="w-3/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
