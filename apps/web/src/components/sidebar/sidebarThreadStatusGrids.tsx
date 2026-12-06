import type { AnimationEvent } from "react";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

// Anti-diagonals (x + y) ordered by sweep phase so :nth-child delays light
// diagonals 4, 3, 2 at t=0 (matching ["0011", "0111", "1110", "1100"]).
const WORKING_DIAGONAL_ORDER = [4, 3, 2, 1, 0, 6, 5] as const;

function pixelGrid(color: string, rows: readonly string[]) {
  const bright: string[] = [];
  const dim: string[] = [];
  for (const [y, row] of rows.entries()) {
    for (const [x, pixel] of Array.from(row).entries()) {
      const path = pixel === "1" ? bright : dim;
      path.push(`M${x * 13} ${y * 13}h9v9h-9z`);
    }
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className={cn("-ms-0.5 size-3 shrink-0", color)}>
      {dim.length > 0 && <path d={dim.join(" ")} opacity={0.23} />}
      <path d={bright.join(" ")} />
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
  const diagonals = Array.from({ length: 7 }, () => [] as string[]);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      diagonals[x + y]!.push(`M${x * 13} ${y * 13}h9v9h-9z`);
    }
  }
  return (
    <svg
      ref={observeVisibleAnimation}
      aria-hidden="true"
      viewBox="0 0 48 48"
      className={cn("-ms-0.5 size-3 shrink-0 visible-animate-working-grid", color)}
      onAnimationStart={synchronizeWorkingGrid}
    >
      {WORKING_DIAGONAL_ORDER.map((diagonal) => (
        <path
          key={diagonal}
          d={diagonals[diagonal]!.join(" ")}
          opacity={diagonal >= 2 && diagonal <= 4 ? undefined : 0.23}
        />
      ))}
    </svg>
  );
}

const solid = ["1111", "1111", "1111", "1111"];
const attention = ["0110", "0110", "0000", "0110"];

export const sidebarThreadStatusGrids = {
  working: workingPixelGrid("fill-info"),
  waiting: pixelGrid("fill-violet-500 dark:fill-violet-400", ["1001", "1001", "1001", "1001"]),
  attention: pixelGrid("fill-warning", attention),
  guest: pixelGrid("fill-guest", attention),
  failed: pixelGrid("fill-error", ["1001", "0110", "0110", "1001"]),
  done: pixelGrid("fill-success", ["0001", "0010", "1010", "0100"]),
  offline: pixelGrid("fill-muted-foreground", solid),
  idle: pixelGrid("fill-muted-foreground/40", solid),
};
