import { orderDiffFilesForReview } from "@t3tools/client-runtime/diff-file-order";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestDiffResult,
  PullRequestRef,
} from "@t3tools/contracts";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { BookOpenIcon, CompassIcon, FolderIcon, SearchIcon } from "lucide-react";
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
  collapsedFolders,
  onToggleFolder,
  onOpenFile,
}: {
  readonly nodes: ReadonlyArray<OverviewTreeNode>;
  readonly depth: number;
  readonly theme: "light" | "dark";
  readonly collapsedFolders: ReadonlySet<string>;
  readonly onToggleFolder: (id: string) => void;
  readonly onOpenFile: (path: string) => void;
}) {
  return (
    <div className={cn(depth > 0 && "ml-2.5 border-l border-border/50 pl-2")}>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const collapsed = collapsedFolders.has(node.id);
          return (
            <div key={node.id}>
              <button
                type="button"
                aria-expanded={!collapsed}
                onClick={() => onToggleFolder(node.id)}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
              >
                <FolderIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate">{node.label}</span>
              </button>
              {collapsed ? null : (
                <OverviewTreeBranch
                  nodes={node.children}
                  depth={depth + 1}
                  theme={theme}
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
          <button
            key={file.path}
            type="button"
            onClick={() => onOpenFile(file.path)}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-foreground/90 transition-colors hover:bg-accent/60 hover:text-foreground"
          >
            <PierreEntryIcon pathValue={file.path} kind="file" theme={theme} className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            <span className="flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
              {file.additions > 0 ? (
                <span className="text-diff-addition">+{file.additions}</span>
              ) : null}
              {file.deletions > 0 ? (
                <span className="text-diff-deletion">-{file.deletions}</span>
              ) : null}
              {file.status !== "M" ? (
                <span className="w-2.5 text-center text-muted-foreground">{file.status}</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export interface PullRequestOverviewGuideState {
  readonly enabled: boolean;
  readonly canWrite: boolean;
  readonly running: boolean;
  readonly written: boolean;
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
  const hiddenTestCount = hideTestFiles
    ? allFiles.filter((file) => isTestChangedFile(file.path)).length
    : 0;
  const visibleFiles = hideTestFiles
    ? allFiles.filter((file) => !isTestChangedFile(file.path))
    : allFiles;
  const query = filterText.trim().toLowerCase();
  const filteredFiles =
    query === ""
      ? visibleFiles
      : visibleFiles.filter((file) => file.path.toLowerCase().includes(query));
  const tree = buildOverviewTree(filteredFiles);
  const totalFileCount = Math.max(detail.changedFiles, allFiles.length);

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
      className="hidden w-72 shrink-0 flex-col gap-5 overflow-y-auto border-l border-border/60 px-4 py-5 @3xl/pr-overview:flex"
    >
      {guide?.enabled ? (
        <section className="space-y-2.5 border-b border-border/60 pb-4">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <CompassIcon aria-hidden className="size-3.5 text-muted-foreground" />
            <span>
              <T>Review Guide</T>
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {guide.running ? (
              <T>Writing a guided walkthrough of the changes in this pull request.</T>
            ) : guide.written ? (
              <T>A walkthrough of the key changes is ready to read.</T>
            ) : (
              <T>Generate a guided tour that walks through the key changes in order.</T>
            )}
          </p>
          {guide.written ? (
            <Button size="sm" variant="secondary" className="w-full" onClick={guide.onOpen}>
              <BookOpenIcon aria-hidden className="size-3.5" />
              <T>Open review guide</T>
            </Button>
          ) : (
            <Button
              size="sm"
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
              {guide.running ? <T>Writing review guide...</T> : <T>Write review guide</T>}
            </Button>
          )}
        </section>
      ) : null}

      {detail.capabilities.diff && onOpenFile !== undefined ? (
        <section className="flex min-h-0 flex-1 flex-col gap-2.5">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              <T>Files</T>
            </span>
            <span className="tabular-nums">{totalFileCount}</span>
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
              size="sm"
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
