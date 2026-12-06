import { diffFileTreePositions } from "@t3tools/client-runtime/diff-file-order";
import type { FileDiffMetadata } from "@pierre/diffs";

import { resolveFileDiffPath } from "~/lib/diffRendering";

export type DiffFileStatusKind = "added" | "modified" | "deleted" | "renamed";

export type DiffFileListFormat = "tree" | "flat";

export type DiffFileSortOrder = "path" | "changes" | "status";

export interface DiffFileTreeEntry {
  readonly path: string;
  readonly status: DiffFileStatusKind;
  readonly additions?: number;
  readonly deletions?: number;
  readonly commentCount?: number;
  readonly viewed?: boolean;
}

export interface DiffFileTreeMetadata {
  readonly statsByPath?: ReadonlyMap<
    string,
    { readonly additions: number; readonly deletions: number }
  >;
  readonly commentCountByPath?: ReadonlyMap<string, number>;
  readonly viewedByPath?: ReadonlyMap<string, boolean>;
}

export interface DiffFileDirectoryNode {
  readonly kind: "directory";
  readonly path: string;
  readonly segments: ReadonlyArray<string>;
  readonly children: ReadonlyArray<DiffFileTreeNode>;
}

export interface DiffFileLeafNode {
  readonly kind: "file";
  readonly name: string;
  readonly entry: DiffFileTreeEntry;
}

export type DiffFileTreeNode = DiffFileDirectoryNode | DiffFileLeafNode;

function toDiffFileStatus(file: FileDiffMetadata): DiffFileStatusKind {
  switch (file.type) {
    case "new":
      return "added";
    case "deleted":
      return "deleted";
    case "rename-pure":
    case "rename-changed":
      return "renamed";
    case "change":
      return "modified";
  }
}

function fileDiffLineStat(file: FileDiffMetadata): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of file.hunks) {
    additions += hunk.additionLines;
    deletions += hunk.deletionLines;
  }
  return { additions, deletions };
}

export function diffFileTreeEntries(
  files: ReadonlyArray<FileDiffMetadata>,
  metadata?: DiffFileTreeMetadata,
): ReadonlyArray<DiffFileTreeEntry> {
  const byPath = new Map<
    string,
    {
      status: DiffFileStatusKind;
      additions: number;
      deletions: number;
      hasStat: boolean;
    }
  >();

  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const status = toDiffFileStatus(file);
    const externalStat = metadata?.statsByPath?.get(path);
    const previous = byPath.get(path);
    if (previous === undefined) {
      const stat = externalStat ?? fileDiffLineStat(file);
      byPath.set(path, {
        status,
        additions: stat.additions,
        deletions: stat.deletions,
        hasStat: externalStat !== undefined || file.hunks.length > 0,
      });
    } else {
      const stat = externalStat ?? fileDiffLineStat(file);
      previous.status = previous.status === status ? status : "modified";
      if (externalStat === undefined) {
        previous.additions += stat.additions;
        previous.deletions += stat.deletions;
      }
      if (externalStat !== undefined || file.hunks.length > 0) {
        previous.hasStat = true;
      }
    }
  }

  return [...byPath].map(([path, info]) => {
    const commentCount = metadata?.commentCountByPath?.get(path);
    const viewed = metadata?.viewedByPath?.get(path);
    return {
      path,
      status: info.status,
      ...(info.hasStat ? { additions: info.additions, deletions: info.deletions } : {}),
      ...(commentCount !== undefined && commentCount > 0 ? { commentCount } : {}),
      ...(viewed === true ? { viewed: true } : {}),
    };
  });
}

export function splitDiffFilePath(path: string): {
  readonly name: string;
  readonly directory: string;
} {
  const slashIndex = path.lastIndexOf("/");
  if (slashIndex === -1) return { name: path, directory: "" };
  return {
    name: path.slice(slashIndex + 1),
    directory: path.slice(0, slashIndex),
  };
}

export function filterDiffFileEntries(
  entries: ReadonlyArray<DiffFileTreeEntry>,
  query: string,
): ReadonlyArray<DiffFileTreeEntry> {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return entries;
  return entries.filter((entry) => {
    const haystack = entry.path.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

const STATUS_SORT_RANK: Record<DiffFileStatusKind, number> = {
  added: 0,
  modified: 1,
  renamed: 2,
  deleted: 3,
};

function changeVolume(entry: DiffFileTreeEntry): number {
  return (entry.additions ?? 0) + (entry.deletions ?? 0);
}

function compareDiffFileEntries(
  left: DiffFileTreeEntry,
  right: DiffFileTreeEntry,
  sortOrder: DiffFileSortOrder,
): number {
  if (sortOrder === "changes") {
    const delta = changeVolume(right) - changeVolume(left);
    if (delta !== 0) return delta;
  } else if (sortOrder === "status") {
    const delta = STATUS_SORT_RANK[left.status] - STATUS_SORT_RANK[right.status];
    if (delta !== 0) return delta;
  }
  return left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: "base" });
}

export function sortDiffFileEntries(
  entries: ReadonlyArray<DiffFileTreeEntry>,
  sortOrder: DiffFileSortOrder,
): ReadonlyArray<DiffFileTreeEntry> {
  return entries.toSorted((left, right) => compareDiffFileEntries(left, right, sortOrder));
}

interface MutableDirectoryBuilder {
  readonly name: string;
  readonly path: string;
  readonly directories: Map<string, MutableDirectoryBuilder>;
  readonly files: DiffFileLeafNode[];
}

function directoryChangeVolume(node: DiffFileTreeNode): number {
  if (node.kind === "file") return changeVolume(node.entry);
  let total = 0;
  for (const child of node.children) total += directoryChangeVolume(child);
  return total;
}

function finalizeDirectoryChildren(
  builder: MutableDirectoryBuilder,
  sortOrder: DiffFileSortOrder,
  positions: ReadonlyMap<string, number>,
): DiffFileTreeNode[] {
  const directories: DiffFileDirectoryNode[] = [];
  for (const childDir of builder.directories.values()) {
    let current = childDir;
    const segments = [current.name];
    while (current.files.length === 0 && current.directories.size === 1) {
      const [onlyChild] = current.directories.values();
      if (!onlyChild) break;
      segments.push(onlyChild.name);
      current = onlyChild;
    }
    directories.push({
      kind: "directory",
      path: current.path,
      segments,
      children: finalizeDirectoryChildren(current, sortOrder, positions),
    });
  }

  if (sortOrder === "path") {
    const positionOf = (node: DiffFileTreeNode) =>
      positions.get(node.kind === "directory" ? `${node.path}/` : node.entry.path) ??
      Number.MAX_SAFE_INTEGER;
    return [...directories, ...builder.files].toSorted((left, right) => {
      const delta = positionOf(left) - positionOf(right);
      if (delta !== 0) return delta;
      const leftPath = left.kind === "directory" ? left.path : left.entry.path;
      const rightPath = right.kind === "directory" ? right.path : right.entry.path;
      return leftPath.localeCompare(rightPath, undefined, { numeric: true, sensitivity: "base" });
    });
  }

  directories.sort((left, right) => {
    if (sortOrder === "changes") {
      const delta = directoryChangeVolume(right) - directoryChangeVolume(left);
      if (delta !== 0) return delta;
    }
    return left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: "base" });
  });

  const files = builder.files.toSorted((left, right) =>
    compareDiffFileEntries(left.entry, right.entry, sortOrder),
  );

  return [...directories, ...files];
}

export function buildDiffFileTree(
  entries: ReadonlyArray<DiffFileTreeEntry>,
  sortOrder: DiffFileSortOrder = "path",
): ReadonlyArray<DiffFileTreeNode> {
  const positions = diffFileTreePositions(entries.map((entry) => entry.path));
  const root: MutableDirectoryBuilder = {
    name: "",
    path: "",
    directories: new Map(),
    files: [],
  };

  for (const entry of entries) {
    const parts = entry.path.split("/");
    const fileName = parts.at(-1) ?? entry.path;
    let current = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const segment = parts[index]!;
      const nextPath = current.path === "" ? segment : `${current.path}/${segment}`;
      let nextDir = current.directories.get(segment);
      if (!nextDir) {
        nextDir = {
          name: segment,
          path: nextPath,
          directories: new Map(),
          files: [],
        };
        current.directories.set(segment, nextDir);
      }
      current = nextDir;
    }
    current.files.push({ kind: "file", name: fileName, entry });
  }

  return finalizeDirectoryChildren(root, sortOrder, positions);
}

export function collectTreeDirectoryPaths(
  nodes: ReadonlyArray<DiffFileTreeNode>,
): ReadonlyArray<string> {
  const directories: string[] = [];
  const visit = (items: ReadonlyArray<DiffFileTreeNode>) => {
    for (const node of items) {
      if (node.kind === "directory") {
        directories.push(node.path);
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return directories;
}

export function collectAncestorDirectoryPaths(
  nodes: ReadonlyArray<DiffFileTreeNode>,
  targetFilePath: string,
): ReadonlyArray<string> {
  const trail: string[] = [];
  const search = (items: ReadonlyArray<DiffFileTreeNode>): boolean => {
    for (const node of items) {
      if (node.kind === "file") {
        if (node.entry.path === targetFilePath) return true;
        continue;
      }
      if (targetFilePath.startsWith(`${node.path}/`)) {
        trail.push(node.path);
        if (search(node.children)) return true;
        trail.pop();
      }
    }
    return false;
  };
  search(nodes);
  return trail;
}
