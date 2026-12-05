import { T, part, plural, useGT } from "gt-react";
import * as Schema from "effect/Schema";
import {
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  FolderIcon,
  FolderTreeIcon,
  ListIcon,
  MessageSquareIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import { DiffStatLabel } from "../chat/DiffStatLabel";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";
import {
  buildDiffFileTree,
  collectAncestorDirectoryPaths,
  collectTreeDirectoryPaths,
  filterDiffFileEntries,
  sortDiffFileEntries,
  splitDiffFilePath,
  type DiffFileListFormat,
  type DiffFileSortOrder,
  type DiffFileStatusKind,
  type DiffFileTreeEntry,
  type DiffFileTreeNode,
} from "./diffFileTree.logic";

export type {
  DiffFileListFormat,
  DiffFileSortOrder,
  DiffFileStatusKind,
  DiffFileTreeEntry,
} from "./diffFileTree.logic";

const DIFF_FILE_LIST_FORMAT_STORAGE_KEY = "t3code.diffFileListFormat";
const DIFF_FILE_SORT_ORDER_STORAGE_KEY = "t3code.diffFileSortOrder";

const DiffFileListFormatSchema = Schema.Literals(["tree", "flat"]);
const DiffFileSortOrderSchema = Schema.Literals(["path", "changes", "status"]);

interface DiffFileTreeProps {
  readonly entries: ReadonlyArray<DiffFileTreeEntry>;
  readonly onSelectFile: (path: string) => void;
  readonly onFileContextMenu?: (path: string, event: MouseEvent<HTMLElement>) => void;
  readonly selectedPath?: string | null;
  readonly revealRequestId?: number;
  readonly ariaLabel: string;
  readonly variant?: "sidebar" | "browser";
  readonly totalStat?: { readonly additions: number; readonly deletions: number } | null;
  readonly headerAccessory?: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
}

function formatCompactCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 999_500) {
    const k = value / 1000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, "") : Math.round(k)}k`;
  }
  const m = value / 1_000_000;
  return `${m < 10 ? m.toFixed(1).replace(/\.0$/, "") : Math.round(m)}m`;
}

function FileStatusBadge({ status }: { readonly status: DiffFileStatusKind }) {
  const gt = useGT();
  const config =
    status === "added"
      ? {
          letter: "A",
          label: gt`Added`,
          className: "border-success/35 bg-success/10 text-success-foreground",
        }
      : status === "deleted"
        ? {
            letter: "D",
            label: gt`Deleted`,
            className: "border-destructive/35 bg-destructive/10 text-destructive-foreground",
          }
        : status === "renamed"
          ? {
              letter: "R",
              label: gt`Renamed`,
              className: "border-info/35 bg-info/10 text-info-foreground",
            }
          : {
              letter: "M",
              label: gt`Modified`,
              className: "border-warning/35 bg-warning/10 text-warning-foreground",
            };

  return (
    <span
      aria-label={config.label}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border font-mono text-3xs font-semibold leading-none",
        config.className,
      )}
    >
      {config.letter}
    </span>
  );
}

function FileRowMetadata({ entry }: { readonly entry: DiffFileTreeEntry }) {
  const gt = useGT();
  const additions = entry.additions ?? 0;
  const deletions = entry.deletions ?? 0;
  const showAdditions = additions > 0;
  const showDeletions = deletions > 0;

  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      {entry.viewed ? (
        <CheckIcon aria-label={gt`Viewed`} className="size-3 shrink-0 text-success-foreground" />
      ) : null}
      {entry.commentCount && entry.commentCount > 0 ? (
        <span
          className="inline-flex items-center gap-0.5 text-2xs tabular-nums text-muted-foreground"
          aria-label={gt`${plural(
            { count: entry.commentCount },
            {
              one: part`${{ count: entry.commentCount }} comment`,
              other: part`${{ count: entry.commentCount }} comments`,
            },
          )}`}
        >
          <MessageSquareIcon aria-hidden="true" className="size-3" />
          <span>{entry.commentCount}</span>
        </span>
      ) : null}
      {showAdditions || showDeletions ? (
        <span className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums">
          {showAdditions ? (
            <span className="text-diff-addition-foreground">+{formatCompactCount(additions)}</span>
          ) : null}
          {showDeletions ? (
            <span className="text-diff-deletion-foreground">-{formatCompactCount(deletions)}</span>
          ) : null}
        </span>
      ) : null}
      <FileStatusBadge status={entry.status} />
    </span>
  );
}

function DiffFileRow({
  entry,
  name,
  directory,
  depth,
  selected,
  theme,
  onSelect,
  onContextMenu,
}: {
  readonly entry: DiffFileTreeEntry;
  readonly name: string;
  readonly directory: string | null;
  readonly depth: number;
  readonly selected: boolean;
  readonly theme: "light" | "dark";
  readonly onSelect: (path: string) => void;
  readonly onContextMenu?: ((path: string, event: MouseEvent<HTMLElement>) => void) | undefined;
}) {
  const paddingLeft = depth * 14 + 10;

  return (
    <button
      type="button"
      data-diff-file-path={entry.path}
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(entry.path)}
      onContextMenu={onContextMenu ? (event) => onContextMenu(entry.path, event) : undefined}
      style={{ paddingLeft }}
      className={cn(
        "group flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pe-2.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        selected
          ? "bg-accent text-foreground"
          : entry.viewed
            ? "text-muted-foreground hover:bg-accent/55 hover:text-foreground"
            : "text-foreground/90 hover:bg-accent/55 hover:text-foreground",
      )}
    >
      <PierreEntryIcon pathValue={entry.path} kind="file" theme={theme} className="size-3.5" />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate leading-snug",
            selected && "font-medium",
            entry.status === "deleted" && "text-destructive-foreground/90 line-through",
          )}
        >
          {name}
        </span>
        {directory ? (
          <span className="block truncate text-2xs leading-tight text-muted-foreground/75">
            {directory}
          </span>
        ) : null}
      </span>
      <FileRowMetadata entry={entry} />
    </button>
  );
}

function DiffTreeNodes({
  nodes,
  depth,
  collapsedDirectories,
  selectedPath,
  theme,
  onToggleDirectory,
  onSelectFile,
  onFileContextMenu,
}: {
  readonly nodes: ReadonlyArray<DiffFileTreeNode>;
  readonly depth: number;
  readonly collapsedDirectories: ReadonlySet<string>;
  readonly selectedPath: string | null;
  readonly theme: "light" | "dark";
  readonly onToggleDirectory: (path: string) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onFileContextMenu?: ((path: string, event: MouseEvent<HTMLElement>) => void) | undefined;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "file") {
          return (
            <DiffFileRow
              key={node.entry.path}
              entry={node.entry}
              name={node.name}
              directory={null}
              depth={depth}
              selected={selectedPath === node.entry.path}
              theme={theme}
              onSelect={onSelectFile}
              onContextMenu={onFileContextMenu}
            />
          );
        }

        const collapsed = collapsedDirectories.has(node.path);
        const paddingLeft = depth * 14 + 6;

        return (
          <div key={node.path} className="min-w-0">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() => onToggleDirectory(node.path)}
              style={{ paddingLeft }}
              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pe-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/45 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {collapsed ? (
                <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
              ) : (
                <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
              )}
              <FolderIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-75" />
              <span className="min-w-0 truncate">
                {node.segments.map((segment, index) => (
                  <span key={node.segments.slice(0, index + 1).join("/")}>
                    {index > 0 ? <span className="mx-1 opacity-45">/</span> : null}
                    <span>{segment}</span>
                  </span>
                ))}
              </span>
            </button>
            {collapsed ? null : (
              <div className="relative">
                <span
                  aria-hidden="true"
                  style={{ left: paddingLeft + 6 }}
                  className="pointer-events-none absolute top-0 bottom-1 w-px bg-border/45"
                />
                <DiffTreeNodes
                  nodes={node.children}
                  depth={depth + 1}
                  collapsedDirectories={collapsedDirectories}
                  selectedPath={selectedPath}
                  theme={theme}
                  onToggleDirectory={onToggleDirectory}
                  onSelectFile={onSelectFile}
                  onFileContextMenu={onFileContextMenu}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function DiffFileTree({
  entries,
  onSelectFile,
  onFileContextMenu,
  selectedPath = null,
  revealRequestId = 0,
  ariaLabel,
  variant = "sidebar",
  totalStat = null,
  headerAccessory,
  footer,
  className,
}: DiffFileTreeProps) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const [format, setFormat] = useLocalStorage(
    DIFF_FILE_LIST_FORMAT_STORAGE_KEY,
    "tree" satisfies DiffFileListFormat,
    DiffFileListFormatSchema,
  );
  const [sortOrder, setSortOrder] = useLocalStorage(
    DIFF_FILE_SORT_ORDER_STORAGE_KEY,
    "path" satisfies DiffFileSortOrder,
    DiffFileSortOrderSchema,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [collapsedDirectories, setCollapsedDirectories] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [lastRevealKey, setLastRevealKey] = useState<string | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const handledRevealRef = useRef<{ path: string; revealRequestId: number } | null>(null);

  const visibleEntries = searchOpen ? filterDiffFileEntries(entries, filterQuery) : entries;
  const viewedCount = entries.filter((entry) => entry.viewed).length;
  const treeNodes = format === "tree" ? buildDiffFileTree(visibleEntries, sortOrder) : [];
  const flatEntries = format === "flat" ? sortDiffFileEntries(visibleEntries, sortOrder) : [];
  const directoryPaths = format === "tree" ? collectTreeDirectoryPaths(treeNodes) : [];

  const revealKey = selectedPath === null ? null : `${selectedPath}:${revealRequestId}`;
  if (revealKey !== lastRevealKey) {
    setLastRevealKey(revealKey);
    if (selectedPath !== null && format === "tree" && collapsedDirectories.size > 0) {
      const ancestors = collectAncestorDirectoryPaths(treeNodes, selectedPath);
      if (ancestors.some((ancestor) => collapsedDirectories.has(ancestor))) {
        const next = new Set(collapsedDirectories);
        for (const ancestor of ancestors) next.delete(ancestor);
        setCollapsedDirectories(next);
      }
    }
  }

  const allDirectoriesExpanded =
    directoryPaths.length > 0 && directoryPaths.every((path) => !collapsedDirectories.has(path));

  const toggleDirectory = (path: string) => {
    setCollapsedDirectories((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleAllDirectories = () => {
    setCollapsedDirectories(allDirectoriesExpanded ? new Set(directoryPaths) : new Set());
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setFilterQuery("");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the selected file row into view inside the DOM list container
  useEffect(() => {
    if (selectedPath === null) {
      handledRevealRef.current = null;
      return;
    }
    const handled = handledRevealRef.current;
    if (handled?.path === selectedPath && handled.revealRequestId === revealRequestId) return;
    handledRevealRef.current = { path: selectedPath, revealRequestId };

    const container = listContainerRef.current;
    if (!container) return;
    const escapedPath =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(selectedPath)
        : selectedPath.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    const row = container.querySelector<HTMLElement>(`[data-diff-file-path="${escapedPath}"]`);
    if (!row) return;
    const containerRect = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - rowRect.top;
    } else if (rowRect.bottom > containerRect.bottom) {
      container.scrollTop += rowRect.bottom - containerRect.bottom;
    }
  }, [revealRequestId, selectedPath]);

  const sortMenu = (
    <DropdownMenu>
      <SharedTooltipTrigger
        render={
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Sort changed files`}
              />
            }
          />
        }
        label={gt`Sort files`}
      >
        <ArrowUpDownIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={sortOrder}
          onValueChange={(value) => {
            if (value === "path" || value === "changes" || value === "status") {
              setSortOrder(value);
            }
          }}
        >
          <DropdownMenuRadioItem value="path" closeOnClick>
            <span>
              <T>Path</T>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="changes" closeOnClick>
            <span>
              <T>Most changed</T>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="status" closeOnClick>
            <span>
              <T>Status</T>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const searchToggle = (
    <SharedTooltipTrigger
      render={
        <Toggle
          aria-label={searchOpen ? gt`Hide file filter` : gt`Filter files`}
          variant="ghost"
          size="sm"
          pressed={searchOpen}
          onPressedChange={(pressed) => {
            if (pressed) setSearchOpen(true);
            else closeSearch();
          }}
        />
      }
      label={searchOpen ? gt`Hide file filter` : gt`Filter files`}
    >
      <SearchIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );

  const folderCollapseButton =
    format === "tree" && directoryPaths.length > 0 ? (
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={allDirectoriesExpanded ? gt`Collapse all folders` : gt`Expand all folders`}
            onClick={toggleAllDirectories}
          />
        }
        label={allDirectoriesExpanded ? gt`Collapse all folders` : gt`Expand all folders`}
      >
        {allDirectoriesExpanded ? (
          <ChevronsDownUpIcon className="size-3.5" />
        ) : (
          <ChevronsUpDownIcon className="size-3.5" />
        )}
      </SharedTooltipTrigger>
    ) : null;

  return (
    <div
      className={cn(
        "@container/diff-tree flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-background",
        className,
      )}
    >
      <div
        className="flex h-10 min-h-10 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border/60 bg-background px-3 text-xs text-muted-foreground"
        data-surface-subheader
      >
        {variant === "browser" ? (
          <>
            <span className="min-w-0 truncate font-medium text-foreground tabular-nums">
              {viewedCount > 0
                ? gt`${{ viewed: viewedCount }}/${{ total: entries.length }} viewed`
                : gt`${plural(
                    { count: entries.length },
                    {
                      one: part`${{ count: entries.length }} file changed`,
                      other: part`${{ count: entries.length }} files changed`,
                    },
                  )}`}
            </span>
            {totalStat ? (
              <DiffStatLabel
                additions={totalStat.additions}
                deletions={totalStat.deletions}
                layout="inline"
                className="ml-1.5 shrink-0 text-2xs @max-[18rem]/diff-tree:hidden"
              />
            ) : null}
            <div className="mr-px ml-auto flex shrink-0 items-center gap-1">
              {headerAccessory}
              {searchToggle}
              <ToggleGroup
                aria-label={gt`File list format`}
                variant="segmented"
                value={[format]}
                onValueChange={(value) => {
                  const next = value[0];
                  if (next === "tree" || next === "flat") setFormat(next);
                }}
              >
                <SharedTooltipTrigger
                  render={<Toggle aria-label={gt`Tree view`} value="tree" />}
                  label={gt`Tree view`}
                >
                  <FolderTreeIcon className="size-3.5" />
                </SharedTooltipTrigger>
                <SharedTooltipTrigger
                  render={<Toggle aria-label={gt`Flat list`} value="flat" />}
                  label={gt`Flat list`}
                >
                  <ListIcon className="size-3.5" />
                </SharedTooltipTrigger>
              </ToggleGroup>
              {sortMenu}
              {folderCollapseButton}
            </div>
          </>
        ) : (
          <>
            <span className="min-w-0 truncate font-medium text-foreground tabular-nums">
              {viewedCount > 0 ? (
                gt`${{ viewed: viewedCount }}/${{ total: entries.length }} viewed`
              ) : (
                <>
                  <T>Files</T>{" "}
                  <span className="font-normal text-muted-foreground">{entries.length}</span>
                </>
              )}
            </span>
            {totalStat ? (
              <DiffStatLabel
                additions={totalStat.additions}
                deletions={totalStat.deletions}
                layout="inline"
                className="ml-1 shrink-0 text-2xs @max-[19rem]/diff-tree:hidden"
              />
            ) : null}
            <div className="mr-px ml-auto flex shrink-0 items-center gap-1">
              {headerAccessory}
              {searchToggle}
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={
                      format === "tree" ? gt`Switch to flat list` : gt`Switch to tree view`
                    }
                    onClick={() => setFormat(format === "tree" ? "flat" : "tree")}
                  />
                }
                label={format === "tree" ? gt`Switch to flat list` : gt`Switch to tree view`}
              >
                {format === "tree" ? (
                  <ListIcon className="size-3.5" />
                ) : (
                  <FolderTreeIcon className="size-3.5" />
                )}
              </SharedTooltipTrigger>
              {sortMenu}
              {folderCollapseButton}
            </div>
          </>
        )}
      </div>

      {searchOpen ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
          <Input
            size="compact"
            type="search"
            autoFocus
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeSearch();
              }
            }}
            placeholder={gt`Filter files...`}
            aria-label={gt`Filter changed files`}
          />
          {filterQuery.length > 0 ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Clear file filter`}
              onClick={() => setFilterQuery("")}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      ) : null}

      <div
        ref={listContainerRef}
        role="region"
        aria-label={ariaLabel}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5"
      >
        {visibleEntries.length === 0 ? (
          <div className="flex h-full items-center justify-center px-3 py-6 text-center text-xs text-muted-foreground/75">
            {filterQuery.trim().length > 0 ? (
              <T>No files match your filter.</T>
            ) : (
              <T>No changed files.</T>
            )}
          </div>
        ) : format === "tree" ? (
          <div className="space-y-0.5">
            <DiffTreeNodes
              nodes={treeNodes}
              depth={0}
              collapsedDirectories={collapsedDirectories}
              selectedPath={selectedPath}
              theme={theme}
              onToggleDirectory={toggleDirectory}
              onSelectFile={onSelectFile}
              onFileContextMenu={onFileContextMenu}
            />
          </div>
        ) : (
          <div className="space-y-0.5">
            {flatEntries.map((entry) => {
              const { name, directory } = splitDiffFilePath(entry.path);
              return (
                <DiffFileRow
                  key={entry.path}
                  entry={entry}
                  name={name}
                  directory={directory || null}
                  depth={0}
                  selected={selectedPath === entry.path}
                  theme={theme}
                  onSelect={onSelectFile}
                  onContextMenu={onFileContextMenu}
                />
              );
            })}
          </div>
        )}
      </div>
      {footer}
    </div>
  );
}
