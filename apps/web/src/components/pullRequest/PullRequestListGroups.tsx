import type { EnvironmentId, PullRequestAction, PullRequestListState } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useMessages } from "gt-react";
import { useDeferredValue, useState, type RefCallback } from "react";

import { cn } from "~/lib/utils";
import {
  pullRequestEntryKey,
  scorePullRequestMatch,
  type EnvironmentPullRequestEntry,
  type PullRequestGroup,
  type PullRequestGroupKey,
} from "./pullRequestList.logic";
import { PullRequestRow, type PullRequestRowTarget } from "./PullRequestRow";
import {
  PullRequestSpeedModeProvider,
  type PullRequestSpeedActionResult,
} from "./PullRequestSpeedActions";

const MATCHED_ELSEWHERE_SCORE = 10;
const FIRST_PAINT_ROWS = 24;

const HISTORY_GROUP_KEYS: ReadonlySet<PullRequestGroupKey> = new Set([
  "recentlyMerged",
  "recentlyClosed",
]);

function firstPaintGroups<Group extends { entries: ReadonlyArray<unknown> }>(
  groups: ReadonlyArray<Group>,
): ReadonlyArray<Group> {
  let left = FIRST_PAINT_ROWS;
  return groups.flatMap((group) => {
    const entries = group.entries.slice(0, left);
    left -= entries.length;
    return entries.length === 0 ? [] : [{ ...group, entries }];
  });
}

function PullRequestGroupHeader({
  group,
  count,
  open,
  onToggle,
}: {
  group: { key: string; label: string };
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const resolve = useMessages();
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg bg-muted/50 px-2 py-2 @lg:px-3 text-left text-xs transition-colors hover:bg-muted/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150",
          open && "rotate-90",
        )}
      />
      <h2 className="shrink-0 font-medium text-foreground">{resolve(group.label)}</h2>
      <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

export function PullRequestListGroups({
  groups,
  state = "open",
  environmentLabels,
  query,
  selected,
  showProvider,
  statsRef,
  onSelect,
  onIntent,
  hostActionsOf,
  onActed,
  closingKeys,
  sweepingKeys,
  onCloseSweepStart,
}: {
  groups: ReadonlyArray<PullRequestGroup<EnvironmentPullRequestEntry>>;
  state?: PullRequestListState;
  /** Only when rows come from more than one server, so each says which. */
  environmentLabels: ReadonlyMap<EnvironmentId, string> | null;
  query: string;
  selected: {
    readonly environmentId: string | undefined;
    readonly repository: string;
    readonly host: string | undefined;
    readonly number: number;
  } | null;
  showProvider: boolean;
  statsRef: RefCallback<HTMLDivElement>;
  onSelect: (entry: PullRequestRowTarget) => void;
  onIntent: (entry: PullRequestRowTarget | null) => void;
  hostActionsOf: (entry: EnvironmentPullRequestEntry) => ReadonlySet<PullRequestAction>;
  onActed: (result: PullRequestSpeedActionResult) => void;
  closingKeys: ReadonlySet<string>;
  sweepingKeys: ReadonlySet<string>;
  onCloseSweepStart: (entry: EnvironmentPullRequestEntry, event: PointerEvent) => void;
}) {
  // Every row mounts tooltips and actions; painting a first screenful before the rest keeps
  // opening the page from blocking on the whole list.
  const shownGroups = useDeferredValue(groups, firstPaintGroups(groups));
  const counts = new Map(groups.map((group) => [group.key, group.entries.length]));
  const [openOverrides, setOpenOverrides] = useState<Partial<Record<PullRequestGroupKey, boolean>>>(
    {},
  );
  const hasActiveGroups = groups.some((group) => !HISTORY_GROUP_KEYS.has(group.key));
  const isGroupOpen = (key: PullRequestGroupKey): boolean => {
    const override = openOverrides[key];
    if (override !== undefined) return override;
    if (state === "all" && hasActiveGroups && HISTORY_GROUP_KEYS.has(key)) return false;
    return true;
  };
  const toggleGroup = (key: PullRequestGroupKey) => {
    const currentlyOpen = isGroupOpen(key);
    setOpenOverrides((current) => ({ ...current, [key]: !currentlyOpen }));
  };

  return (
    <PullRequestSpeedModeProvider>
      <div className={cn("space-y-2", sweepingKeys.size > 0 && "**:pointer-events-none")}>
        {shownGroups.map((group) => {
          const open = !group.label || isGroupOpen(group.key);
          return (
            <div key={group.key} className="space-y-1">
              {group.label ? (
                <PullRequestGroupHeader
                  group={group}
                  count={counts.get(group.key) ?? group.entries.length}
                  open={open}
                  onToggle={() => toggleGroup(group.key)}
                />
              ) : null}
              {open ? (
                <div className="space-y-0.5">
                  {group.entries.map((entry) => {
                    const entryKey = pullRequestEntryKey(entry);
                    const environmentLabel = environmentLabels?.get(entry.environmentId);
                    return (
                      <PullRequestRow
                        key={entryKey}
                        statsKey={entryKey}
                        statsRef={statsRef}
                        entry={entry}
                        showProjectTitle
                        showProvider={showProvider}
                        {...(environmentLabel !== undefined ? { environmentLabel } : {})}
                        matchedElsewhere={
                          query.length > 0 &&
                          scorePullRequestMatch(entry, query) <= MATCHED_ELSEWHERE_SCORE
                        }
                        selected={
                          selected?.environmentId === entry.environmentId &&
                          selected.repository === entry.repository &&
                          selected.host?.toLowerCase() === entry.host.toLowerCase() &&
                          selected.number === entry.number
                        }
                        onSelect={onSelect}
                        onIntent={onIntent}
                        hostActions={hostActionsOf(entry)}
                        onActed={onActed}
                        closing={closingKeys.has(entryKey)}
                        sweeping={sweepingKeys.has(entryKey)}
                        onCloseSweepStart={onCloseSweepStart}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </PullRequestSpeedModeProvider>
  );
}
