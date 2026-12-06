import { describe, expect, it } from "vite-plus/test";
import { toHtml } from "hast-util-to-html";

import { diffMarkdownDocuments, isMarkdownDiffPath } from "./markdownDiff.logic";

describe("markdownDiff.logic", () => {
  it("detects markdown paths", () => {
    expect(isMarkdownDiffPath("docs/trading/estacion-v2-datos.md")).toBe(true);
    expect(isMarkdownDiffPath("README.MD")).toBe(true);
    expect(isMarkdownDiffPath("guide.mdx")).toBe(true);
    expect(isMarkdownDiffPath("src/indicators.ts")).toBe(false);
  });

  it("produces inline word diffs inside modified paragraphs while preserving inline code", () => {
    const oldMd =
      "Five indicators in this version: SMA, EMA. All run in the browser `closes`, so the dialog needs no API.";
    const newMd =
      "Five indicators in this version: SMA, EMA. They are computed with Decimal on candle `closes` by `@core/indicators`, so the dialog needs no API.";

    const blocks = diffMarkdownDocuments(oldMd, newMd, { collapseContext: false });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("modified");
    if (blocks[0]?.kind !== "modified") return;
    const html = toHtml(blocks[0].node);
    expect(html).toContain('<del data-md-diff="removed">All run in the browser</del>');
    expect(html).toContain(
      '<ins data-md-diff="added">They are computed with Decimal on candle</ins>',
    );
    expect(html).toContain(">closes</code>");
    expect(html).toContain(">@core/indicators</code>");
  });

  it("highlights removed and added table rows cleanly", () => {
    const oldMd = [
      "| element | source | status |",
      "| --- | --- | --- |",
      "| SMA 50 | browser | no server work |",
      '| "Escala en %" | browser, rebased | no server work |',
    ].join("\n");
    const newMd = [
      "| element | source | status |",
      "| --- | --- | --- |",
      "| SMA 50 | browser | no server work |",
      "| Stock or index per cell | picked in each cell | exists |",
    ].join("\n");

    const blocks = diffMarkdownDocuments(oldMd, newMd, { collapseContext: false });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("modified");
    if (blocks[0]?.kind !== "modified") return;
    const html = toHtml(blocks[0].node);
    expect(html).toContain('<tr data-md-diff="removed">');
    expect(html).toContain('<tr data-md-diff="added">');
    expect(html).toContain("SMA 50");
  });

  it("extracts leading YAML frontmatter and collapses distant unchanged blocks", () => {
    const oldMd = [
      "---",
      "name: planner",
      "version: 1",
      "---",
      "",
      "# Title",
      "",
      "Paragraph 1.",
      "",
      "Paragraph 2.",
      "",
      "Paragraph 3.",
      "",
      "Paragraph 4.",
      "",
      "Paragraph 5.",
      "",
      "Paragraph 6.",
    ].join("\n");
    const newMd = oldMd
      .replace("version: 1", "version: 2")
      .replace("Paragraph 6.", "Paragraph 6 updated.");

    const blocks = diffMarkdownDocuments(oldMd, newMd, { collapseContext: true });
    expect(blocks[0]?.kind).toBe("frontmatter");
    expect(blocks.some((block) => block.kind === "collapsed")).toBe(true);
    expect(blocks.at(-1)?.kind).toBe("modified");
  });
});
