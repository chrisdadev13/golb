import type { FileDiffMetadata } from "@pierre/diffs";
import { diffArrays, diffLines } from "diff";
import type { Element, ElementContent, Properties, Root, RootContent, Text } from "hast";

import { wordsHast, type WordsHastOptions } from "~/markdown/wordsHast";

const MARKDOWN_DIFF_PATH = /\.(?:md|mdx|markdown)$/i;
const LEADING_FRONTMATTER =
  /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)([\s\S]*?(?:\r\n|\r|\n))??(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/;

const MARKDOWN_DIFF_WORDS_OPTIONS: WordsHastOptions = {
  math: true,
  breaks: false,
  escapeHtml: false,
  insights: false,
  extensions: {},
};

export function isMarkdownDiffPath(path: string): boolean {
  return MARKDOWN_DIFF_PATH.test(path);
}

export interface FrontmatterDiffLine {
  readonly kind: "unchanged" | "added" | "removed";
  readonly text: string;
}

export type MarkdownDiffBlock =
  | {
      readonly kind: "frontmatter";
      readonly id: string;
      readonly lines: ReadonlyArray<FrontmatterDiffLine>;
    }
  | {
      readonly kind: "unchanged";
      readonly id: string;
      readonly node: Element;
      readonly lineCount: number;
    }
  | { readonly kind: "added"; readonly id: string; readonly node: Element }
  | { readonly kind: "removed"; readonly id: string; readonly node: Element }
  | { readonly kind: "modified"; readonly id: string; readonly node: Element }
  | {
      readonly kind: "collapsed";
      readonly id: string;
      readonly lineCount: number;
      readonly blocks: ReadonlyArray<Extract<MarkdownDiffBlock, { readonly kind: "unchanged" }>>;
    }
  | { readonly kind: "hunk-gap"; readonly id: string; readonly lineCount: number };

interface SplitFrontmatterResult {
  readonly frontmatter: string | null;
  readonly body: string;
}

function splitFrontmatter(markdown: string): SplitFrontmatterResult {
  const match = LEADING_FRONTMATTER.exec(markdown);
  if (match === null) return { frontmatter: null, body: markdown };
  return {
    frontmatter: match[0].trimEnd(),
    body: markdown.slice(match[0].length).replace(/^(?:\r\n|\r|\n)+/, ""),
  };
}

function diffFrontmatter(
  oldFrontmatter: string | null,
  newFrontmatter: string | null,
): ReadonlyArray<FrontmatterDiffLine> | null {
  if (oldFrontmatter === null && newFrontmatter === null) return null;
  const oldText = oldFrontmatter ? `${oldFrontmatter}\n` : "";
  const newText = newFrontmatter ? `${newFrontmatter}\n` : "";
  const lines: FrontmatterDiffLine[] = [];
  for (const part of diffLines(oldText, newText)) {
    const kind = part.added ? "added" : part.removed ? "removed" : "unchanged";
    const split = part.value.replace(/\r\n/g, "\n").split("\n");
    if (split.at(-1) === "") split.pop();
    for (const line of split) {
      lines.push({ kind, text: line });
    }
  }
  return lines.length > 0 ? lines : null;
}

function parseMarkdownBlocks(markdown: string): ReadonlyArray<Element> {
  if (markdown.trim() === "") return [];
  const root: Root = wordsHast(markdown, MARKDOWN_DIFF_WORDS_OPTIONS);
  const blocks: Element[] = [];
  for (const child of root.children) {
    if (child.type === "element") {
      blocks.push(child);
    }
  }
  return blocks;
}

function hastPlainText(node: Root | RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element" || node.type === "root") {
    return node.children.map((child) => hastPlainText(child)).join("");
  }
  return "";
}

function serializeProperties(properties: Properties | undefined): string {
  if (!properties) return "";
  const entries = Object.entries(properties)
    .filter(([, value]) => value !== undefined && value !== false)
    .toSorted(([left], [right]) => left.localeCompare(right));
  return entries.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(";");
}

function serializeHast(node: ElementContent): string {
  if (node.type === "text") return `T:${node.value}`;
  if (node.type !== "element") return "";
  const props = serializeProperties(node.properties);
  const children = node.children.map(serializeHast).join(",");
  return `<${node.tagName}(${props})>[${children}]`;
}

function estimateBlockLineCount(node: Element): number {
  const start = node.position?.start?.line;
  const end = node.position?.end?.line;
  if (start !== undefined && end !== undefined && end >= start) {
    return end - start + 1;
  }
  if (node.tagName === "table") {
    return Math.max(2, findDescendants(node, "tr").length + 1);
  }
  if (node.tagName === "ul" || node.tagName === "ol") {
    return Math.max(1, node.children.filter((c) => c.type === "element").length);
  }
  const text = hastPlainText(node);
  const newlines = text.split("\n").length;
  return Math.max(newlines, Math.ceil(text.length / 100), 1);
}

function wordBag(text: string): ReadonlySet<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((token) => token.length > 0);
  return new Set(tokens);
}

function textSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const leftWords = wordBag(left);
  const rightWords = wordBag(right);
  if (leftWords.size === 0 && rightWords.size === 0) return 1;
  if (leftWords.size === 0 || rightWords.size === 0) return 0;
  let shared = 0;
  for (const word of leftWords) {
    if (rightWords.has(word)) shared++;
  }
  return shared / (leftWords.size + rightWords.size - shared);
}

function isHeadingTag(tagName: string): boolean {
  return /^h[1-6]$/.test(tagName);
}

function areBlocksPairable(left: Element, right: Element): boolean {
  if (left.tagName === right.tagName) return true;
  if (isHeadingTag(left.tagName) && isHeadingTag(right.tagName)) return true;
  if (
    (left.tagName === "ul" || left.tagName === "ol") &&
    (right.tagName === "ul" || right.tagName === "ol")
  ) {
    return true;
  }
  return false;
}

function blockPairScore(left: Element, right: Element): number {
  if (!areBlocksPairable(left, right)) return 0;
  const score = textSimilarity(hastPlainText(left), hastPlainText(right));
  if (left.tagName === "table" && right.tagName === "table") {
    return Math.max(score, 0.35);
  }
  return score;
}

interface InlineWrapper {
  readonly tagName: string;
  readonly properties: Properties;
  readonly key: string;
}

type InlineToken =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly wrappers: ReadonlyArray<InlineWrapper>;
      readonly key: string;
    }
  | {
      readonly kind: "atomic";
      readonly node: Element;
      readonly wrappers: ReadonlyArray<InlineWrapper>;
      readonly key: string;
    };

const ATOMIC_INLINE_TAGS = new Set(["img", "br", "hr", "input", "svg", "math"]);

function isAtomicInlineElement(node: Element): boolean {
  if (ATOMIC_INLINE_TAGS.has(node.tagName)) return true;
  const className = node.properties?.className;
  if (Array.isArray(className) && className.some((c) => String(c).includes("katex"))) return true;
  return false;
}

function isTransparentChipSpan(node: Element): boolean {
  if (node.tagName !== "span") return false;
  const className = node.properties?.className;
  return (
    Array.isArray(className) &&
    className.some((entry) => String(entry).includes("context-chip-label"))
  );
}

function flattenInlineNodes(
  nodes: ReadonlyArray<ElementContent>,
  wrappers: ReadonlyArray<InlineWrapper> = [],
): InlineToken[] {
  const tokens: InlineToken[] = [];
  const wrapperKey = wrappers.map((w) => w.key).join("|");
  for (const node of nodes) {
    if (node.type === "text") {
      // Split into words, punctuation, and whitespace so word-level diffs stay crisp.
      const pieces = node.value.match(/\s+|[^\s]+/g) ?? [];
      for (const piece of pieces) {
        tokens.push({
          kind: "text",
          text: piece,
          wrappers,
          key: `T:${wrapperKey}:${piece}`,
        });
      }
    } else if (node.type === "element") {
      if (isTransparentChipSpan(node)) {
        tokens.push(...flattenInlineNodes(node.children, wrappers));
      } else if (isAtomicInlineElement(node)) {
        tokens.push({
          kind: "atomic",
          node,
          wrappers,
          key: `A:${wrapperKey}:${serializeHast(node)}`,
        });
      } else {
        const nextWrapper: InlineWrapper = {
          tagName: node.tagName,
          properties: node.properties ?? {},
          key: `${node.tagName}(${serializeProperties(node.properties)})`,
        };
        tokens.push(...flattenInlineNodes(node.children, [...wrappers, nextWrapper]));
      }
    }
  }
  return tokens;
}

function wrapInlineContent(
  content: ElementContent,
  wrappers: ReadonlyArray<InlineWrapper>,
): ElementContent {
  let result: ElementContent = content;
  for (let index = wrappers.length - 1; index >= 0; index--) {
    const wrapper = wrappers[index]!;
    result = {
      type: "element",
      tagName: wrapper.tagName,
      properties: { ...wrapper.properties },
      children: [result],
    };
  }
  return result;
}

function appendMergedInline(target: ElementContent[], node: ElementContent): void {
  const previous = target.at(-1);
  if (previous === undefined) {
    target.push(node);
    return;
  }
  if (previous.type === "text" && node.type === "text") {
    previous.value += node.value;
    return;
  }
  if (
    previous.type === "element" &&
    node.type === "element" &&
    previous.tagName === node.tagName &&
    !isAtomicInlineElement(previous) &&
    serializeProperties(previous.properties) === serializeProperties(node.properties)
  ) {
    for (const child of node.children) {
      appendMergedInline(previous.children, child);
    }
    return;
  }
  target.push(node);
}

function buildInlineNodesFromTokens(tokens: ReadonlyArray<InlineToken>): ElementContent[] {
  const result: ElementContent[] = [];
  for (const token of tokens) {
    const leaf: ElementContent =
      token.kind === "text" ? ({ type: "text", value: token.text } satisfies Text) : token.node;
    appendMergedInline(result, wrapInlineContent(leaf, token.wrappers));
  }
  return result;
}

function isWhitespaceOnlyTokens(tokens: ReadonlyArray<InlineToken>): boolean {
  return (
    tokens.length > 0 && tokens.every((token) => token.kind === "text" && /^\s+$/.test(token.text))
  );
}

interface InlineDiffChunk {
  readonly kind: "equal" | "added" | "removed";
  readonly tokens: InlineToken[];
}

function coalesceInlineDiffChunks(chunks: ReadonlyArray<InlineDiffChunk>): InlineDiffChunk[] {
  // Collapse whitespace-only equal bridges between adjacent edits into single contiguous
  // deleted/added spans so replaced phrases read cleanly instead of alternating per word.
  const coalesced: InlineDiffChunk[] = [];
  let index = 0;
  while (index < chunks.length) {
    const chunk = chunks[index]!;
    if (chunk.kind === "equal") {
      coalesced.push(chunk);
      index++;
      continue;
    }
    const removed: InlineToken[] = [];
    const added: InlineToken[] = [];
    let cursor = index;
    while (cursor < chunks.length) {
      const current = chunks[cursor]!;
      if (current.kind === "removed") {
        removed.push(...current.tokens);
        cursor++;
      } else if (current.kind === "added") {
        added.push(...current.tokens);
        cursor++;
      } else if (
        isWhitespaceOnlyTokens(current.tokens) &&
        cursor + 1 < chunks.length &&
        chunks[cursor + 1]!.kind !== "equal"
      ) {
        removed.push(...current.tokens);
        added.push(...current.tokens);
        cursor++;
      } else {
        break;
      }
    }
    if (removed.length > 0 && added.length > 0) {
      // Shift shared trailing whitespace out of paired del/ins spans so highlights hug the words.
      const trailing: InlineToken[] = [];
      while (
        removed.length > 0 &&
        added.length > 0 &&
        removed.at(-1)!.key === added.at(-1)!.key &&
        isWhitespaceOnlyTokens([removed.at(-1)!])
      ) {
        trailing.unshift(removed.pop()!);
        added.pop();
      }
      if (removed.length > 0) coalesced.push({ kind: "removed", tokens: removed });
      if (added.length > 0) coalesced.push({ kind: "added", tokens: added });
      if (trailing.length > 0) coalesced.push({ kind: "equal", tokens: trailing });
    } else {
      if (removed.length > 0) coalesced.push({ kind: "removed", tokens: removed });
      if (added.length > 0) coalesced.push({ kind: "added", tokens: added });
    }
    index = cursor;
  }
  return coalesced;
}

function diffInlineChildren(
  oldChildren: ReadonlyArray<ElementContent>,
  newChildren: ReadonlyArray<ElementContent>,
): ElementContent[] {
  const oldTokens = flattenInlineNodes(oldChildren);
  const newTokens = flattenInlineNodes(newChildren);
  const rawChunks: InlineDiffChunk[] = diffArrays(oldTokens, newTokens, {
    comparator: (left, right) => left.key === right.key,
  }).map((part) => ({
    kind: part.added ? "added" : part.removed ? "removed" : "equal",
    tokens: [...part.value],
  }));
  const changes = coalesceInlineDiffChunks(rawChunks);
  const merged: ElementContent[] = [];
  for (const part of changes) {
    const built = buildInlineNodesFromTokens(part.tokens);
    if (part.kind === "added") {
      // Keep a separating space outside <ins> when immediately following a <del> span.
      const prev = merged.at(-1);
      if (prev?.type === "element" && prev.tagName === "del") {
        appendMergedInline(merged, { type: "text", value: " " });
      }
      appendMergedInline(merged, {
        type: "element",
        tagName: "ins",
        properties: { dataMdDiff: "added" },
        children: built,
      });
    } else if (part.kind === "removed") {
      appendMergedInline(merged, {
        type: "element",
        tagName: "del",
        properties: { dataMdDiff: "removed" },
        children: built,
      });
    } else {
      for (const child of built) appendMergedInline(merged, child);
    }
  }
  return merged;
}

function withDataDiff(node: Element, kind: "added" | "removed" | "modified"): Element {
  return {
    ...node,
    properties: {
      ...node.properties,
      dataMdDiff: kind,
    },
  };
}

function findDescendants(root: Element, tagName: string): Element[] {
  const matches: Element[] = [];
  const visit = (node: ElementContent) => {
    if (node.type !== "element") return;
    if (node.tagName === tagName) {
      matches.push(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  for (const child of root.children) visit(child);
  return matches;
}

function directChildrenByTag(parent: Element, tagName: string): Element[] {
  return parent.children.filter(
    (child): child is Element => child.type === "element" && child.tagName === tagName,
  );
}

function tableRowCells(row: Element): Element[] {
  return row.children.filter(
    (child): child is Element =>
      child.type === "element" && (child.tagName === "td" || child.tagName === "th"),
  );
}

function tableRowSimilarity(left: Element, right: Element): number {
  const leftCells = tableRowCells(left);
  const rightCells = tableRowCells(right);
  if (leftCells.length === 0 || rightCells.length === 0) return 0;
  const firstLeft = hastPlainText(leftCells[0]!).trim();
  const firstRight = hastPlainText(rightCells[0]!).trim();
  if (firstLeft.length > 0 && firstLeft === firstRight) return 0.9;
  return textSimilarity(hastPlainText(left), hastPlainText(right));
}

function diffTableRow(oldRow: Element, newRow: Element): Element {
  const oldCells = tableRowCells(oldRow);
  const newCells = tableRowCells(newRow);
  const count = Math.max(oldCells.length, newCells.length);
  const mergedCells: Element[] = [];
  for (let index = 0; index < count; index++) {
    const oldCell = oldCells[index];
    const newCell = newCells[index];
    if (oldCell && newCell) {
      if (serializeHast(oldCell) === serializeHast(newCell)) {
        mergedCells.push(newCell);
      } else {
        mergedCells.push({
          ...newCell,
          children: diffInlineChildren(oldCell.children, newCell.children),
        });
      }
    } else if (newCell) {
      mergedCells.push(withDataDiff(newCell, "added"));
    } else if (oldCell) {
      mergedCells.push(withDataDiff(oldCell, "removed"));
    }
  }
  return {
    ...newRow,
    properties: { ...newRow.properties, dataMdDiff: "modified" },
    children: mergedCells,
  };
}

function diffTableRowList(
  oldRows: ReadonlyArray<Element>,
  newRows: ReadonlyArray<Element>,
): Element[] {
  const changes = diffArrays([...oldRows], [...newRows], {
    comparator: (left, right) => serializeHast(left) === serializeHast(right),
  });
  const result: Element[] = [];
  for (let index = 0; index < changes.length; index++) {
    const part = changes[index]!;
    const next = changes[index + 1];
    if (part.removed && next?.added) {
      const removedRows = part.value;
      const addedRows = next.value;
      const matchedAdded = new Set<number>();
      const pairs = new Map<number, number>();
      for (let r = 0; r < removedRows.length; r++) {
        let bestIndex = -1;
        let bestScore = 0.55;
        for (let a = 0; a < addedRows.length; a++) {
          if (matchedAdded.has(a)) continue;
          const score = tableRowSimilarity(removedRows[r]!, addedRows[a]!);
          if (score > bestScore) {
            bestScore = score;
            bestIndex = a;
          }
        }
        if (bestIndex !== -1) {
          matchedAdded.add(bestIndex);
          pairs.set(r, bestIndex);
        }
      }
      let nextUnmatchedAdded = 0;
      for (let r = 0; r < removedRows.length; r++) {
        const pairedAddedIndex = pairs.get(r);
        if (pairedAddedIndex === undefined) {
          result.push(withDataDiff(removedRows[r]!, "removed"));
        } else {
          while (nextUnmatchedAdded < pairedAddedIndex) {
            if (!matchedAdded.has(nextUnmatchedAdded)) {
              result.push(withDataDiff(addedRows[nextUnmatchedAdded]!, "added"));
            }
            nextUnmatchedAdded++;
          }
          result.push(diffTableRow(removedRows[r]!, addedRows[pairedAddedIndex]!));
          if (nextUnmatchedAdded === pairedAddedIndex) nextUnmatchedAdded++;
        }
      }
      while (nextUnmatchedAdded < addedRows.length) {
        if (!matchedAdded.has(nextUnmatchedAdded)) {
          result.push(withDataDiff(addedRows[nextUnmatchedAdded]!, "added"));
        }
        nextUnmatchedAdded++;
      }
      index++;
      continue;
    }
    if (part.removed) {
      for (const row of part.value) result.push(withDataDiff(row, "removed"));
    } else if (part.added) {
      for (const row of part.value) result.push(withDataDiff(row, "added"));
    } else {
      for (const row of part.value) result.push(row);
    }
  }
  return result;
}

function diffTableElement(oldTable: Element, newTable: Element): Element {
  const oldHead = directChildrenByTag(oldTable, "thead")[0];
  const newHead = directChildrenByTag(newTable, "thead")[0];
  const oldBody = directChildrenByTag(oldTable, "tbody")[0];
  const newBody = directChildrenByTag(newTable, "tbody")[0];

  const children: Element[] = [];
  const oldHeadRows = oldHead ? directChildrenByTag(oldHead, "tr") : [];
  const newHeadRows = newHead ? directChildrenByTag(newHead, "tr") : [];
  if (oldHeadRows.length > 0 || newHeadRows.length > 0) {
    children.push({
      type: "element",
      tagName: "thead",
      properties: newHead?.properties ?? oldHead?.properties ?? {},
      children: diffTableRowList(oldHeadRows, newHeadRows),
    });
  }

  const oldBodyRows = oldBody
    ? directChildrenByTag(oldBody, "tr")
    : directChildrenByTag(oldTable, "tr");
  const newBodyRows = newBody
    ? directChildrenByTag(newBody, "tr")
    : directChildrenByTag(newTable, "tr");
  if (oldBodyRows.length > 0 || newBodyRows.length > 0) {
    children.push({
      type: "element",
      tagName: "tbody",
      properties: newBody?.properties ?? oldBody?.properties ?? {},
      children: diffTableRowList(oldBodyRows, newBodyRows),
    });
  }

  return {
    ...newTable,
    properties: { ...newTable.properties, dataMdDiff: "modified" },
    children,
  };
}

function diffListElement(oldList: Element, newList: Element): Element {
  const oldItems = directChildrenByTag(oldList, "li");
  const newItems = directChildrenByTag(newList, "li");
  const changes = diffArrays(oldItems, newItems, {
    comparator: (left, right) => serializeHast(left) === serializeHast(right),
  });
  const mergedItems: Element[] = [];
  for (let index = 0; index < changes.length; index++) {
    const part = changes[index]!;
    const next = changes[index + 1];
    if (part.removed && next?.added) {
      const removedItems = part.value;
      const addedItems = next.value;
      const matchedAdded = new Set<number>();
      const pairs = new Map<number, number>();
      for (let r = 0; r < removedItems.length; r++) {
        let bestIndex = -1;
        let bestScore = 0.3;
        for (let a = 0; a < addedItems.length; a++) {
          if (matchedAdded.has(a)) continue;
          const score = textSimilarity(
            hastPlainText(removedItems[r]!),
            hastPlainText(addedItems[a]!),
          );
          if (score > bestScore) {
            bestScore = score;
            bestIndex = a;
          }
        }
        if (bestIndex !== -1) {
          matchedAdded.add(bestIndex);
          pairs.set(r, bestIndex);
        }
      }
      let nextUnmatchedAdded = 0;
      for (let r = 0; r < removedItems.length; r++) {
        const pairedAddedIndex = pairs.get(r);
        if (pairedAddedIndex === undefined) {
          mergedItems.push(withDataDiff(removedItems[r]!, "removed"));
        } else {
          while (nextUnmatchedAdded < pairedAddedIndex) {
            if (!matchedAdded.has(nextUnmatchedAdded)) {
              mergedItems.push(withDataDiff(addedItems[nextUnmatchedAdded]!, "added"));
            }
            nextUnmatchedAdded++;
          }
          const target = addedItems[pairedAddedIndex]!;
          mergedItems.push({
            ...target,
            properties: { ...target.properties, dataMdDiff: "modified" },
            children: diffInlineChildren(removedItems[r]!.children, target.children),
          });
          if (nextUnmatchedAdded === pairedAddedIndex) nextUnmatchedAdded++;
        }
      }
      while (nextUnmatchedAdded < addedItems.length) {
        if (!matchedAdded.has(nextUnmatchedAdded)) {
          mergedItems.push(withDataDiff(addedItems[nextUnmatchedAdded]!, "added"));
        }
        nextUnmatchedAdded++;
      }
      index++;
      continue;
    }
    if (part.removed) {
      for (const item of part.value) mergedItems.push(withDataDiff(item, "removed"));
    } else if (part.added) {
      for (const item of part.value) mergedItems.push(withDataDiff(item, "added"));
    } else {
      for (const item of part.value) mergedItems.push(item);
    }
  }
  return {
    ...newList,
    properties: { ...newList.properties, dataMdDiff: "modified" },
    children: mergedItems,
  };
}

function diffCodeBlockElement(oldPre: Element, newPre: Element): Element {
  const oldCode = hastPlainText(oldPre);
  const newCode = hastPlainText(newPre);
  const lineNodes: Element[] = [];
  for (const part of diffLines(oldCode, newCode)) {
    const kind = part.added ? "added" : part.removed ? "removed" : "unchanged";
    const lines = part.value.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const line of lines) {
      lineNodes.push({
        type: "element",
        tagName: "span",
        properties: { className: ["pr-md-code-line"], dataMdDiff: kind },
        children: [{ type: "text", value: `${line}\n` }],
      });
    }
  }
  const innerCode = directChildrenByTag(newPre, "code")[0];
  return {
    ...newPre,
    properties: { ...newPre.properties, dataMdDiff: "modified" },
    children: [
      {
        type: "element",
        tagName: "code",
        properties: innerCode?.properties ?? {},
        children: lineNodes,
      },
    ],
  };
}

function diffPairedBlock(oldBlock: Element, newBlock: Element): Element {
  if (oldBlock.tagName === "table" && newBlock.tagName === "table") {
    return diffTableElement(oldBlock, newBlock);
  }
  if (
    (oldBlock.tagName === "ul" || oldBlock.tagName === "ol") &&
    (newBlock.tagName === "ul" || newBlock.tagName === "ol")
  ) {
    return diffListElement(oldBlock, newBlock);
  }
  if (oldBlock.tagName === "pre" && newBlock.tagName === "pre") {
    return diffCodeBlockElement(oldBlock, newBlock);
  }
  return {
    ...newBlock,
    properties: { ...newBlock.properties, dataMdDiff: "modified" },
    children: diffInlineChildren(oldBlock.children, newBlock.children),
  };
}

function diffBlockList(
  oldBlocks: ReadonlyArray<Element>,
  newBlocks: ReadonlyArray<Element>,
  idPrefix: string,
): Array<Exclude<MarkdownDiffBlock, { readonly kind: "frontmatter" | "collapsed" | "hunk-gap" }>> {
  const changes = diffArrays([...oldBlocks], [...newBlocks], {
    comparator: (left, right) => serializeHast(left) === serializeHast(right),
  });
  const result: Array<
    Exclude<MarkdownDiffBlock, { readonly kind: "frontmatter" | "collapsed" | "hunk-gap" }>
  > = [];
  let seq = 0;

  for (let index = 0; index < changes.length; index++) {
    const part = changes[index]!;
    const next = changes[index + 1];
    if (part.removed && next?.added) {
      const removedBlocks = part.value;
      const addedBlocks = next.value;
      const matchedAdded = new Set<number>();
      const pairs = new Map<number, number>();
      for (let r = 0; r < removedBlocks.length; r++) {
        let bestIndex = -1;
        let bestScore = 0.25;
        for (let a = 0; a < addedBlocks.length; a++) {
          if (matchedAdded.has(a)) continue;
          const score = blockPairScore(removedBlocks[r]!, addedBlocks[a]!);
          if (score > bestScore) {
            bestScore = score;
            bestIndex = a;
          }
        }
        if (bestIndex !== -1) {
          matchedAdded.add(bestIndex);
          pairs.set(r, bestIndex);
        }
      }
      let nextUnmatchedAdded = 0;
      for (let r = 0; r < removedBlocks.length; r++) {
        const pairedAddedIndex = pairs.get(r);
        if (pairedAddedIndex === undefined) {
          result.push({
            kind: "removed",
            id: `${idPrefix}:b${seq++}`,
            node: withDataDiff(removedBlocks[r]!, "removed"),
          });
        } else {
          while (nextUnmatchedAdded < pairedAddedIndex) {
            if (!matchedAdded.has(nextUnmatchedAdded)) {
              result.push({
                kind: "added",
                id: `${idPrefix}:b${seq++}`,
                node: withDataDiff(addedBlocks[nextUnmatchedAdded]!, "added"),
              });
            }
            nextUnmatchedAdded++;
          }
          result.push({
            kind: "modified",
            id: `${idPrefix}:b${seq++}`,
            node: diffPairedBlock(removedBlocks[r]!, addedBlocks[pairedAddedIndex]!),
          });
          if (nextUnmatchedAdded === pairedAddedIndex) nextUnmatchedAdded++;
        }
      }
      while (nextUnmatchedAdded < addedBlocks.length) {
        if (!matchedAdded.has(nextUnmatchedAdded)) {
          result.push({
            kind: "added",
            id: `${idPrefix}:b${seq++}`,
            node: withDataDiff(addedBlocks[nextUnmatchedAdded]!, "added"),
          });
        }
        nextUnmatchedAdded++;
      }
      index++;
      continue;
    }

    if (part.removed) {
      for (const node of part.value) {
        result.push({
          kind: "removed",
          id: `${idPrefix}:b${seq++}`,
          node: withDataDiff(node, "removed"),
        });
      }
    } else if (part.added) {
      for (const node of part.value) {
        result.push({
          kind: "added",
          id: `${idPrefix}:b${seq++}`,
          node: withDataDiff(node, "added"),
        });
      }
    } else {
      for (const node of part.value) {
        result.push({
          kind: "unchanged",
          id: `${idPrefix}:b${seq++}`,
          node,
          lineCount: estimateBlockLineCount(node),
        });
      }
    }
  }
  return result;
}

const CONTEXT_BLOCKS = 2;

function collapseUnchangedBlocks(
  blocks: ReadonlyArray<MarkdownDiffBlock>,
): ReadonlyArray<MarkdownDiffBlock> {
  const hasChanges = blocks.some(
    (block) =>
      block.kind === "added" ||
      block.kind === "removed" ||
      block.kind === "modified" ||
      (block.kind === "frontmatter" && block.lines.some((line) => line.kind !== "unchanged")),
  );
  if (!hasChanges) return blocks;

  const visible = new Array<boolean>(blocks.length).fill(false);
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (block.kind !== "unchanged") {
      const start = Math.max(0, index - CONTEXT_BLOCKS);
      const end = Math.min(blocks.length - 1, index + CONTEXT_BLOCKS);
      for (let cursor = start; cursor <= end; cursor++) {
        visible[cursor] = true;
      }
      // Also preserve an immediately preceding heading so the section title stays visible.
      if (start > 0) {
        const prev = blocks[start - 1];
        if (prev?.kind === "unchanged" && isHeadingTag(prev.node.tagName)) {
          visible[start - 1] = true;
        }
      }
    }
  }

  const collapsed: MarkdownDiffBlock[] = [];
  let hiddenRun: Array<Extract<MarkdownDiffBlock, { readonly kind: "unchanged" }>> = [];
  let hiddenLines = 0;
  let collapsedIndex = 0;

  const flushHidden = () => {
    if (hiddenRun.length === 0) return;
    if (hiddenRun.length === 1 && hiddenLines <= 2) {
      collapsed.push(hiddenRun[0]!);
    } else {
      collapsed.push({
        kind: "collapsed",
        id: `collapsed:${collapsedIndex++}`,
        lineCount: hiddenLines,
        blocks: hiddenRun,
      });
    }
    hiddenRun = [];
    hiddenLines = 0;
  };

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (block.kind === "unchanged" && !visible[index]) {
      hiddenRun.push(block);
      hiddenLines += block.lineCount;
    } else {
      flushHidden();
      collapsed.push(block);
    }
  }
  flushHidden();
  return collapsed;
}

export function diffMarkdownDocuments(
  oldText: string,
  newText: string,
  options?: { readonly collapseContext?: boolean },
): ReadonlyArray<MarkdownDiffBlock> {
  const oldSplit = splitFrontmatter(oldText);
  const newSplit = splitFrontmatter(newText);
  const frontmatterLines = diffFrontmatter(oldSplit.frontmatter, newSplit.frontmatter);

  const oldBlocks = parseMarkdownBlocks(oldSplit.body);
  const newBlocks = parseMarkdownBlocks(newSplit.body);
  const bodyBlocks = diffBlockList(oldBlocks, newBlocks, "doc");

  const combined: MarkdownDiffBlock[] = [
    ...(frontmatterLines
      ? [{ kind: "frontmatter" as const, id: "frontmatter", lines: frontmatterLines }]
      : []),
    ...bodyBlocks,
  ];

  return options?.collapseContext === false ? combined : collapseUnchangedBlocks(combined);
}

/**
 * Reconstructs before/after Markdown per hunk directly from a parsed patch so Markdown files
 * render immediately while full file contents load (or when full contents are unavailable).
 */
export function diffMarkdownFromFileDiff(
  fileDiff: FileDiffMetadata,
): ReadonlyArray<MarkdownDiffBlock> {
  if (fileDiff.type === "new") {
    return diffMarkdownDocuments("", fileDiff.additionLines.join(""), { collapseContext: false });
  }
  if (fileDiff.type === "deleted") {
    return diffMarkdownDocuments(fileDiff.deletionLines.join(""), "", { collapseContext: false });
  }
  const blocks: MarkdownDiffBlock[] = [];
  fileDiff.hunks.forEach((hunk, hunkIndex) => {
    if (hunk.collapsedBefore > 0) {
      blocks.push({
        kind: "hunk-gap",
        id: `gap:${hunkIndex}`,
        lineCount: hunk.collapsedBefore,
      });
    }
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (const content of hunk.hunkContent) {
      if (content.type === "context") {
        for (let offset = 0; offset < content.lines; offset++) {
          const line =
            fileDiff.additionLines[content.additionLineIndex + offset] ??
            fileDiff.deletionLines[content.deletionLineIndex + offset] ??
            "";
          oldLines.push(line);
          newLines.push(line);
        }
      } else {
        for (let offset = 0; offset < content.deletions; offset++) {
          oldLines.push(fileDiff.deletionLines[content.deletionLineIndex + offset] ?? "");
        }
        for (let offset = 0; offset < content.additions; offset++) {
          newLines.push(fileDiff.additionLines[content.additionLineIndex + offset] ?? "");
        }
      }
    }
    const oldText = oldLines.join("");
    const newText = newLines.join("");
    const oldSplit = splitFrontmatter(oldText);
    const newSplit = splitFrontmatter(newText);
    if (hunkIndex === 0) {
      const fm = diffFrontmatter(oldSplit.frontmatter, newSplit.frontmatter);
      if (fm) blocks.push({ kind: "frontmatter", id: `hunk-fm:${hunkIndex}`, lines: fm });
    }
    blocks.push(
      ...diffBlockList(
        parseMarkdownBlocks(oldSplit.body),
        parseMarkdownBlocks(newSplit.body),
        `hunk:${hunkIndex}`,
      ),
    );
  });
  return blocks;
}
