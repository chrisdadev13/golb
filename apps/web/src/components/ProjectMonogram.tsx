import type { ProjectIconColor } from "@t3tools/contracts";
import { projectIconColorClassName } from "../projectIconColors";
import { cn } from "~/lib/utils";

const monogramSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function ProjectMonogram({
  text,
  color,
  className,
}: {
  readonly text: string;
  readonly color: ProjectIconColor;
  readonly className?: string | undefined;
}) {
  const isSingleGlyph = Array.from(monogramSegmenter.segment(text)).length === 1;
  // Wrap the tile to avoid menu/button SVG margin trimming.
  return (
    <span
      aria-hidden="true"
      data-slot="project-monogram"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] font-sans select-none",
          projectIconColorClassName(color),
        )}
        style={{
          backgroundColor: "color-mix(in srgb, currentColor 12%, transparent)",
          boxShadow: "inset 0 0 0 1px color-mix(in srgb, currentColor 28%, transparent)",
        }}
      >
        <text
          x="8"
          y="8.3"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          className="font-sans"
          fontSize={isSingleGlyph ? "9.5" : "7.25"}
          fontWeight="500"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}
