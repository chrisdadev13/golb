import { describe, expect, it } from "vite-plus/test";

import {
  buildDiffFileTree,
  collectAncestorDirectoryPaths,
  filterDiffFileEntries,
  sortDiffFileEntries,
  splitDiffFilePath,
  type DiffFileTreeEntry,
} from "./diffFileTree.logic";

const ENTRIES: ReadonlyArray<DiffFileTreeEntry> = [
  { path: "README.md", status: "modified", additions: 2, deletions: 1 },
  {
    path: "apps/web/src/components/DiffPanel.tsx",
    status: "modified",
    additions: 40,
    deletions: 12,
  },
  {
    path: "apps/web/src/components/BranchToolbar.tsx",
    status: "added",
    additions: 15,
    deletions: 0,
  },
  { path: "apps/web/src/index.css", status: "deleted", additions: 0, deletions: 8 },
];

describe("diffFileTree.logic", () => {
  it("compacts single-child directories and preserves review order", () => {
    const tree = buildDiffFileTree(ENTRIES);
    expect(tree).toHaveLength(2);
    expect(tree[0]).toMatchObject({ kind: "file", name: "README.md" });
    expect(tree[1]).toMatchObject({
      kind: "directory",
      path: "apps/web/src",
      segments: ["apps", "web", "src"],
    });
    if (tree[1]?.kind !== "directory") throw new Error("expected directory");
    expect(
      tree[1].children.map((node) => (node.kind === "directory" ? node.path : node.name)),
    ).toEqual(["apps/web/src/components", "index.css"]);
  });

  it("collects compacted ancestor directories for a target file", () => {
    const tree = buildDiffFileTree(ENTRIES);
    expect(collectAncestorDirectoryPaths(tree, "apps/web/src/components/DiffPanel.tsx")).toEqual([
      "apps/web/src",
      "apps/web/src/components",
    ]);
  });

  it("sorts flat entries by path, changes, and status", () => {
    expect(sortDiffFileEntries(ENTRIES, "changes").map((entry) => entry.path)).toEqual([
      "apps/web/src/components/DiffPanel.tsx",
      "apps/web/src/components/BranchToolbar.tsx",
      "apps/web/src/index.css",
      "README.md",
    ]);
    expect(sortDiffFileEntries(ENTRIES, "status").map((entry) => entry.status)).toEqual([
      "added",
      "modified",
      "modified",
      "deleted",
    ]);
  });

  it("filters entries by space-separated path tokens and splits display paths", () => {
    expect(filterDiffFileEntries(ENTRIES, "web diff").map((entry) => entry.path)).toEqual([
      "apps/web/src/components/DiffPanel.tsx",
    ]);
    expect(splitDiffFilePath("apps/web/src/index.css")).toEqual({
      name: "index.css",
      directory: "apps/web/src",
    });
    expect(splitDiffFilePath("README.md")).toEqual({ name: "README.md", directory: "" });
  });
});
