import { cn } from "~/lib/utils";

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

const solid = ["1111", "1111", "1111", "1111"];
const attention = ["0110", "0110", "0000", "0110"];

export const sidebarThreadStatusGrids = {
  working: pixelGrid("fill-info", ["0011", "0111", "1110", "1100"]),
  waiting: pixelGrid("fill-violet-500 dark:fill-violet-400", ["1001", "1001", "1001", "1001"]),
  attention: pixelGrid("fill-warning", attention),
  guest: pixelGrid("fill-guest", attention),
  failed: pixelGrid("fill-error", ["1001", "0110", "0110", "1001"]),
  done: pixelGrid("fill-success", ["0001", "0010", "1010", "0100"]),
  offline: pixelGrid("fill-muted-foreground", solid),
  idle: pixelGrid("fill-muted-foreground/40", solid),
};
