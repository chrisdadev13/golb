import { orderDiffFilesForReview } from "@t3tools/client-runtime/diff-file-order";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestDiffResult,
  PullRequestRef,
} from "@t3tools/contracts";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import {
  BookOpenIcon,
  ChevronRightIcon,
  CompassIcon,
  FolderIcon,
  FolderOpenIcon,
  SearchIcon,
} from "lucide-react";
import { mFallback, part, plural, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import {
  fnv1a32,
  getDiffLineStat,
  getRenderablePatch,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { useHideTestFiles } from "../diffs/useHideTestFiles";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

interface OverviewFileItem {
  readonly path: string;
  readonly name: string;
  readonly additions: number;
  readonly deletions: number;
  readonly status: "A" | "D" | "R" | "M";
}

interface OverviewTreeFolder {
  readonly kind: "folder";
  readonly id: string;
  readonly label: string;
  readonly children: ReadonlyArray<OverviewTreeNode>;
}

interface OverviewTreeFile {
  readonly kind: "file";
  readonly file: OverviewFileItem;
}

type OverviewTreeNode = OverviewTreeFolder | OverviewTreeFile;

const parsedOverviewFiles = new WeakMap<PullRequestDiffResult, ReadonlyArray<OverviewFileItem>>();

function parseOverviewFiles(result: PullRequestDiffResult): ReadonlyArray<OverviewFileItem> {
  const cached = parsedOverviewFiles.get(result);
  if (cached !== undefined) return cached;
  const parsed = getRenderablePatch(
    result.patch,
    `overview:${fnv1a32(result.patch)}`,
    { compactPartialHunkOffsets: true, ignoreWhitespace: false },
    mFallback,
  );
  const omitted = new Map(
    (result.omittedFileStats ?? []).map((stat) => [stat.path, stat] as const),
  );
  const ordered =
    parsed?.kind === "files" ? orderDiffFilesForReview(parsed.files, resolveFileDiffPath) : [];
  const items: OverviewFileItem[] = ordered.map((fileDiff) => {
    const path = resolveFileDiffPath(fileDiff);
    const stat = getDiffLineStat([fileDiff]);
    const withheld = stat.additions === 0 && stat.deletions === 0 ? omitted.get(path) : undefined;
    const status: OverviewFileItem["status"] =
      fileDiff.type === "new"
        ? "A"
        : fileDiff.type === "deleted"
          ? "D"
          : fileDiff.type === "rename-pure" || fileDiff.type === "rename-changed"
            ? "R"
            : "M";
    return {
      path,
      name: path.split("/").at(-1) ?? path,
      additions: withheld?.additions ?? stat.additions,
      deletions: withheld?.deletions ?? stat.deletions,
      status,
    };
  });
  parsedOverviewFiles.set(result, items);
  return items;
}

interface MutableFolderNode {
  readonly segment: string;
  readonly fullPath: string;
  readonly folders: Map<string, MutableFolderNode>;
  readonly files: OverviewFileItem[];
}

function buildOverviewTree(
  files: ReadonlyArray<OverviewFileItem>,
): ReadonlyArray<OverviewTreeNode> {
  const root: MutableFolderNode = {
    segment: "",
    fullPath: "",
    folders: new Map(),
    files: [],
  };
  for (const file of files) {
    const parts = file.path.split("/");
    let cursor = root;
    let prefix = "";
    for (let index = 0; index < parts.length - 1; index++) {
      const segment = parts[index]!;
      prefix = prefix === "" ? segment : `${prefix}/${segment}`;
      let child = cursor.folders.get(segment);
      if (child === undefined) {
        child = { segment, fullPath: prefix, folders: new Map(), files: [] };
        cursor.folders.set(segment, child);
      }
      cursor = child;
    }
    cursor.files.push(file);
  }

  const finalize = (folder: MutableFolderNode): OverviewTreeNode[] => {
    const nodes: OverviewTreeNode[] = [];
    for (const childFolder of folder.folders.values()) {
      let current = childFolder;
      const segments = [current.segment];
      while (current.files.length === 0 && current.folders.size === 1) {
        const [only] = current.folders.values();
        if (only === undefined) break;
        segments.push(only.segment);
        current = only;
      }
      nodes.push({
        kind: "folder",
        id: current.fullPath,
        label: segments.join(" / "),
        children: finalize(current),
      });
    }
    for (const file of folder.files) {
      nodes.push({ kind: "file", file });
    }
    return nodes;
  };

  return finalize(root);
}

function OverviewTreeBranch({
  nodes,
  depth,
  theme,
  hiddenPaths,
  collapsedFolders,
  onToggleFolder,
  onOpenFile,
}: {
  readonly nodes: ReadonlyArray<OverviewTreeNode>;
  readonly depth: number;
  readonly theme: "light" | "dark";
  readonly hiddenPaths: ReadonlySet<string>;
  readonly collapsedFolders: ReadonlySet<string>;
  readonly onToggleFolder: (id: string) => void;
  readonly onOpenFile: (path: string) => void;
}) {
  return (
    <div className={cn(depth > 0 && "ml-4 border-l border-border/60 pl-0.5")}>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const collapsed = collapsedFolders.has(node.id);
          const Icon = collapsed ? FolderIcon : FolderOpenIcon;
          return (
            <div key={node.id}>
              <SharedTooltipTrigger
                label={node.id}
                render={
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() => onToggleFolder(node.id)}
                    className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{node.label}</span>
              </SharedTooltipTrigger>
              {collapsed ? null : (
                <OverviewTreeBranch
                  nodes={node.children}
                  depth={depth + 1}
                  theme={theme}
                  hiddenPaths={hiddenPaths}
                  collapsedFolders={collapsedFolders}
                  onToggleFolder={onToggleFolder}
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          );
        }
        const { file } = node;
        return (
          <SharedTooltipTrigger
            key={file.path}
            label={file.path}
            render={
              <button
                type="button"
                onClick={() => onOpenFile(file.path)}
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  file.status === "A" && "text-diff-addition",
                  file.status === "D" && "text-diff-deletion",
                  hiddenPaths.has(file.path) &&
                    "text-muted-foreground opacity-70 hover:opacity-100 focus-visible:opacity-100 [&_span]:text-muted-foreground",
                )}
              />
            }
          >
            <PierreEntryIcon pathValue={file.path} kind="file" theme={theme} className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
              {file.additions > 0 ? (
                <span className="text-diff-addition">+{file.additions}</span>
              ) : null}
              {file.deletions > 0 ? (
                <span className="text-diff-deletion">-{file.deletions}</span>
              ) : null}
              <span className="w-2.5 text-center">{file.status === "M" ? null : file.status}</span>
            </span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

export interface PullRequestOverviewGuideState {
  readonly enabled: boolean;
  readonly canWrite: boolean;
  readonly running: boolean;
  readonly failure: string | null;
  readonly model: string | null;
  readonly onWrite: () => void;
  readonly onOpen: () => void;
}

export function PullRequestOverviewSidebar({
  environmentId,
  reference,
  detail,
  guide,
  onOpenFile,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly detail: PullRequestDetailView;
  readonly guide?: PullRequestOverviewGuideState | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const theme = useRenderedAppearance();
  const [filterText, setFilterText] = useState("");
  const [hideTestFiles] = useHideTestFiles();
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(() => new Set());

  const diffQuery = useEnvironmentQuery(
    detail.capabilities.diff && onOpenFile !== undefined
      ? pullRequestEnvironment.diff({ environmentId, input: reference })
      : null,
    messages,
  );
  const allFiles = diffQuery.data ? parseOverviewFiles(diffQuery.data) : [];
  const hiddenPaths = new Set(
    hideTestFiles
      ? allFiles.filter((file) => isTestChangedFile(file.path)).map((file) => file.path)
      : [],
  );
  const hiddenTestCount = hiddenPaths.size;
  const query = filterText.trim().toLowerCase();
  const filteredFiles =
    query === "" ? allFiles : allFiles.filter((file) => file.path.toLowerCase().includes(query));
  const tree = buildOverviewTree(filteredFiles);
  const visibleFileCount = Math.max(detail.changedFiles, allFiles.length) - hiddenTestCount;

  const toggleFolder = (id: string) => {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside
      aria-label={gt`Pull request sidebar`}
      className="hidden w-80 shrink-0 flex-col gap-7 overflow-y-auto border-l border-border/60 bg-muted/35 px-4 py-5 [scrollbar-width:none] @3xl/pr-overview:flex @5xl/pr-overview:w-88 [&::-webkit-scrollbar]:hidden"
    >
      {guide?.enabled ? (
        <details open className="group/guide space-y-3">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <T>Review Guide</T>
            <ChevronRightIcon aria-hidden className="size-3 group-open/guide:rotate-90" />
          </summary>
          <p className="max-h-28 overflow-y-auto text-sm leading-snug wrap-anywhere text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {guide.running ? (
              <T>Writing a guided walkthrough of the changes in this pull request.</T>
            ) : guide.failure ? (
              guide.failure
            ) : guide.model ? (
              <T>A walkthrough of the key changes is ready to read.</T>
            ) : (
              <T>Generate a guided tour that walks through the key changes in order.</T>
            )}
          </p>
          {guide.model ? (
            <Button variant="secondary" className="w-full" onClick={guide.onOpen}>
              <BookOpenIcon aria-hidden className="size-3.5" />
              <T>Open review guide</T>
            </Button>
          ) : (
            <Button
              variant="secondary"
              className="w-full"
              disabled={guide.running || !guide.canWrite}
              onClick={guide.onWrite}
            >
              {guide.running ? (
                <Spinner className="size-3.5" />
              ) : (
                <CompassIcon aria-hidden className="size-3.5" />
              )}
              {guide.running ? (
                <T>Writing review guide...</T>
              ) : guide.failure ? (
                gt`Try again`
              ) : (
                <T>Write review guide</T>
              )}
            </Button>
          )}
          {guide.model ? (
            <p className="text-center text-xs wrap-anywhere text-muted-foreground">{guide.model}</p>
          ) : null}
        </details>
      ) : null}

      {detail.capabilities.diff && onOpenFile !== undefined ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-baseline gap-1.5 text-sm text-muted-foreground">
            <span className="font-medium">
              <T>Files</T>
            </span>
            <span className="tabular-nums">{visibleFileCount}</span>
            {hiddenTestCount > 0 ? (
              <>
                <span aria-hidden className="opacity-50">
                  ·
                </span>
                <span className="tabular-nums">
                  {gt`${plural(
                    { count: hiddenTestCount },
                    {
                      one: part`${{ count: hiddenTestCount }} hidden`,
                      other: part`${{ count: hiddenTestCount }} hidden`,
                    },
                  )}`}
                </span>
              </>
            ) : null}
          </div>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              role="searchbox"
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
              placeholder={gt`Filter files`}
              aria-label={gt`Filter changed files`}
            />
          </InputGroup>
          {diffQuery.isPending && allFiles.length === 0 ? (
            <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <T>Loading files...</T>
            </div>
          ) : tree.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              {query !== "" ? <T>No matching files.</T> : <T>No changed files.</T>}
            </p>
          ) : (
            <div className="space-y-0.5">
              <OverviewTreeBranch
                nodes={tree}
                depth={0}
                theme={theme}
                hiddenPaths={hiddenPaths}
                collapsedFolders={collapsedFolders}
                onToggleFolder={toggleFolder}
                onOpenFile={onOpenFile}
              />
            </div>
          )}
        </section>
      ) : null}
    </aside>
  );
}
