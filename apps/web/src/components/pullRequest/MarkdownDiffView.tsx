import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { Element, Root } from "hast";
import { part, plural, useGT } from "gt-react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { useEffect, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  diffMarkdownDocuments,
  diffMarkdownFromFileDiff,
  type MarkdownDiffBlock,
} from "./markdownDiff.logic";

interface LoadedMarkdownPair {
  readonly oldText: string;
  readonly newText: string;
}

// Keyed by FileDiffMetadata identity so a loaded file survives collapsing and reopening.
const loadedMarkdownContents = new WeakMap<FileDiffMetadata, LoadedMarkdownPair>();
const inFlightMarkdownLoads = new WeakMap<FileDiffMetadata, Promise<LoadedMarkdownPair | null>>();

function loadFullMarkdownContents(
  fileDiff: FileDiffMetadata,
  loader: FileDiffContentsLoader,
): Promise<LoadedMarkdownPair | null> {
  const existing = inFlightMarkdownLoads.get(fileDiff);
  if (existing !== undefined) return existing;
  const promise = loader(fileDiff)
    .then((result): LoadedMarkdownPair => {
      const pair: LoadedMarkdownPair = {
        oldText: result.oldFile?.contents ?? "",
        newText: result.newFile.contents,
      };
      loadedMarkdownContents.set(fileDiff, pair);
      return pair;
    })
    .catch(() => null);
  inFlightMarkdownLoads.set(fileDiff, promise);
  return promise;
}

function MarkdownTable(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="chat-markdown-table-container">
      <table {...props} />
    </div>
  );
}

function MarkdownAnchor({ href, children, ...props }: ComponentPropsWithoutRef<"a">) {
  const isExternal = href !== undefined && /^https?:\/\//i.test(href);
  return (
    <a
      {...props}
      href={href}
      {...(isExternal ? { target: "_blank", rel: "noreferrer noopener" } : {})}
    >
      {children}
    </a>
  );
}

const MARKDOWN_COMPONENTS = {
  table: MarkdownTable,
  a: MarkdownAnchor,
};

function renderHastBlock(node: Element): ReactNode {
  const root: Root = { type: "root", children: [node] };
  return toJsxRuntime(root, {
    Fragment,
    jsx,
    jsxs,
    components: MARKDOWN_COMPONENTS,
  });
}

function UnchangedDivider({
  lineCount,
  onExpand,
}: {
  readonly lineCount: number;
  readonly onExpand?: (() => void) | undefined;
}) {
  const gt = useGT();
  const label = gt`${plural(
    { count: lineCount },
    {
      one: part`${{ count: lineCount }} unchanged line`,
      other: part`${{ count: lineCount }} unchanged lines`,
    },
  )}`;
  if (onExpand === undefined) {
    return (
      <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground/75">
        <span aria-hidden className="h-px flex-1 bg-border/60" />
        <span className="shrink-0 tabular-nums">{label}</span>
        <span aria-hidden className="h-px flex-1 bg-border/60" />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onExpand}
      className="group my-3 flex w-full cursor-pointer items-center gap-3 py-1 text-xs text-muted-foreground/75 transition-colors hover:text-foreground"
    >
      <span
        aria-hidden
        className="h-px flex-1 bg-border/60 transition-colors group-hover:bg-border"
      />
      <span className="shrink-0 tabular-nums">{label}</span>
      <span
        aria-hidden
        className="h-px flex-1 bg-border/60 transition-colors group-hover:bg-border"
      />
    </button>
  );
}

export function MarkdownDiffView({
  fileDiff,
  loadDiffFiles,
}: {
  readonly fileDiff: FileDiffMetadata;
  readonly loadDiffFiles?: FileDiffContentsLoader | undefined;
}) {
  const needsFullContents =
    loadDiffFiles !== undefined &&
    (fileDiff.type === "change" || fileDiff.type === "rename-changed");
  const [loadedPair, setLoadedPair] = useState<{
    readonly fileDiff: FileDiffMetadata;
    readonly pair: LoadedMarkdownPair | null;
  }>(() => ({
    fileDiff,
    pair: loadedMarkdownContents.get(fileDiff) ?? null,
  }));
  const [expandedCollapsedIds, setExpandedCollapsedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const cachedPair = loadedMarkdownContents.get(fileDiff) ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads full before/after markdown contents for modified files so tables and headings spanning hunk boundaries render cleanly
  useEffect(() => {
    if (!needsFullContents || loadDiffFiles === undefined || cachedPair !== null) return;
    let cancelled = false;
    void loadFullMarkdownContents(fileDiff, loadDiffFiles).then((pair) => {
      if (!cancelled && pair !== null) {
        setLoadedPair({ fileDiff, pair });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cachedPair, fileDiff, loadDiffFiles, needsFullContents]);

  const activePair = cachedPair ?? (loadedPair.fileDiff === fileDiff ? loadedPair.pair : null);
  const blocks: ReadonlyArray<MarkdownDiffBlock> =
    activePair !== null
      ? diffMarkdownDocuments(activePair.oldText, activePair.newText, {
          collapseContext: true,
        })
      : diffMarkdownFromFileDiff(fileDiff);

  const isWholeFileAddition = fileDiff.type === "new";
  const isWholeFileDeletion = fileDiff.type === "deleted";

  return (
    <div
      data-markdown-diff=""
      className="pr-markdown-diff chat-markdown mx-auto max-w-4xl px-6 py-5 text-sm leading-relaxed text-foreground/[calc(90%+var(--appearance-contrast-boost)/10)]"
    >
      {blocks.map((block) => {
        if (block.kind === "frontmatter") {
          return (
            <div
              key={block.id}
              className="mb-4 overflow-x-auto rounded-md border border-border/60 bg-muted/30 px-3 py-2 font-mono text-xs leading-5 text-muted-foreground"
            >
              {block.lines.map((line, index) => (
                <div
                  // oxlint-disable-next-line react/no-array-index-key -- frontmatter lines have no identity besides position
                  key={index}
                  data-md-diff={line.kind === "unchanged" ? undefined : line.kind}
                  className={cn(
                    "whitespace-pre-wrap px-1.5 -mx-1.5 rounded-xs",
                    line.kind === "added" && "pr-md-line-added",
                    line.kind === "removed" && "pr-md-line-removed",
                  )}
                >
                  {line.text || " "}
                </div>
              ))}
            </div>
          );
        }
        if (block.kind === "hunk-gap") {
          return <UnchangedDivider key={block.id} lineCount={block.lineCount} />;
        }
        if (block.kind === "collapsed") {
          if (expandedCollapsedIds.has(block.id)) {
            return (
              <Fragment key={block.id}>
                {block.blocks.map((inner) => (
                  <div key={inner.id} className="pr-md-block">
                    {renderHastBlock(inner.node)}
                  </div>
                ))}
              </Fragment>
            );
          }
          return (
            <UnchangedDivider
              key={block.id}
              lineCount={block.lineCount}
              onExpand={() =>
                setExpandedCollapsedIds((current) => {
                  const next = new Set(current);
                  next.add(block.id);
                  return next;
                })
              }
            />
          );
        }
        if (block.kind === "unchanged") {
          return (
            <div key={block.id} className="pr-md-block">
              {renderHastBlock(block.node)}
            </div>
          );
        }
        return (
          <div
            key={block.id}
            data-md-block-diff={
              block.kind === "added" && isWholeFileAddition
                ? "new-file"
                : block.kind === "removed" && isWholeFileDeletion
                  ? "deleted-file"
                  : block.kind
            }
            className="pr-md-block"
          >
            {renderHastBlock(block.node)}
          </div>
        );
      })}
    </div>
  );
}
