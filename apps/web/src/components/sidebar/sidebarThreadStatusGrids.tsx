import type { AnimationEvent } from "react";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { isPullRequestReadyToMerge } from "../pullRequest/pullRequestList.logic";
import type { LinkedThreadPullRequestReadiness } from "../ThreadStatusIndicators";

// Anti-diagonals (x + y) ordered by sweep phase so :nth-child delays light
// diagonals 2 and 1 at t=0 and sweep smoothly from top-left to bottom-right.
const WORKING_DIAGONAL_ORDER = [2, 1, 0, 4, 3] as const;

const DOT_STEP = 13.5;

function roundedDotPath(x: number, y: number): string {
  return `M${x + 2} ${y}h5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z`;
}

// Each character in `rows` is "1" (bright), "." (dim), or "0" (absent).
// Fewer than 3 rows are vertically centered within the 3x3 viewBox.
function pixelGrid(color: string, rows: readonly string[]) {
  const bright: string[] = [];
  const dim: string[] = [];
  const yOffset = ((3 - rows.length) * DOT_STEP) / 2;
  for (const [y, row] of rows.entries()) {
    for (const [x, pixel] of Array.from(row).entries()) {
      if (pixel === "0") continue;
      const target = pixel === "1" ? bright : dim;
      target.push(roundedDotPath(x * DOT_STEP, y * DOT_STEP + yOffset));
    }
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 36 36" className={cn("-ms-0.5 size-3 shrink-0", color)}>
      {dim.length > 0 && <path d={dim.join(" ")} opacity={0.24} />}
      {bright.length > 0 && <path d={bright.join(" ")} />}
    </svg>
  );
}

function synchronizeWorkingGrid(event: AnimationEvent<SVGSVGElement>) {
  if (event.animationName !== "working-grid-diagonal") return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  for (const animation of target.getAnimations()) {
    if ("animationName" in animation && animation.animationName === "working-grid-diagonal") {
      animation.startTime = 0;
    }
  }
}

function workingPixelGrid(color: string) {
  const diagonals = Array.from({ length: 5 }, () => [] as string[]);
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 3; x++) {
      diagonals[x + y]!.push(roundedDotPath(x * DOT_STEP, y * DOT_STEP));
    }
  }
  return (
    <svg
      ref={observeVisibleAnimation}
      aria-hidden="true"
      viewBox="0 0 36 36"
      className={cn("-ms-0.5 size-3 shrink-0 visible-animate-working-grid", color)}
      onAnimationStart={synchronizeWorkingGrid}
    >
      {WORKING_DIAGONAL_ORDER.map((diagonal) => (
        <path
          key={diagonal}
          d={diagonals[diagonal]!.join(" ")}
          opacity={diagonal >= 1 && diagonal <= 2 ? undefined : 0.24}
        />
      ))}
    </svg>
  );
}

const attention = ["111", "010"];
const diamond = ["010", "101", "010"];
const cross = ["101", "010", "101"];

export const sidebarThreadStatusGrids = {
  working: workingPixelGrid("fill-info"),
  waiting: pixelGrid("fill-violet-500 dark:fill-violet-400", ["101", "101", "101"]),
  attention: pixelGrid("fill-warning", attention),
  guest: pixelGrid("fill-guest", attention),
  failed: pixelGrid("fill-error", cross),
  done: pixelGrid("fill-foreground", diamond),
  offline: pixelGrid("fill-muted-foreground", ["000", "111", "000"]),
  idle: pixelGrid("fill-muted-foreground/40", diamond),
  prOpen: pixelGrid("fill-foreground/75", ["010", "111"]),
  prReady: pixelGrid("fill-success", ["111", "1.1", "111"]),
  prBlocked: pixelGrid("fill-error", cross),
  prMerged: pixelGrid("fill-violet-500 dark:fill-violet-400", ["111", "111", "111"]),
};

export type ParkedPullRequestStatus = "ready" | "blocked" | "open" | "merged";

export function resolveParkedPullRequestStatus(
  pr: LinkedThreadPullRequestReadiness | null | undefined,
): ParkedPullRequestStatus | null {
  if (!pr) return null;
  if (pr.state === "merged") return "merged";
  if (pr.state !== "open" || pr.isDraft) return null;
  if (
    pr.mergeability === "conflicting" ||
    pr.rebaseRequired === true ||
    pr.checksState === "failing"
  ) {
    return "blocked";
  }
  if (
    isPullRequestReadyToMerge({
      state: pr.state,
      isDraft: pr.isDraft,
      mergeability: pr.mergeability ?? "unknown",
      rebaseRequired: pr.rebaseRequired,
      checksState: pr.checksState ?? undefined,
      reviewDecision: pr.reviewDecision ?? undefined,
    })
  ) {
    return "ready";
  }
  return "open";
}
