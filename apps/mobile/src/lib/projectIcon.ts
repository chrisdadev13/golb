import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { ProjectIconColor, type ProjectIconOverride } from "@t3tools/contracts";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import { projectMonogram } from "@t3tools/shared/projectMonogram";
import type { AppSymbolName } from "../components/ui/AppSymbol";

export type ProjectIconGlyph =
  | { readonly kind: "emoji"; readonly emoji: string }
  | { readonly kind: "monogram"; readonly text: string; readonly color: ProjectIconColor };

/** Hermes lacks Intl.Segmenter; fold combining marks into base characters instead. */
export function countGlyphs(text: string): number {
  return Array.from(text.replace(/\p{M}/gu, "")).length;
}

function projectMonogramColor(projectName: string): ProjectIconColor {
  // Same mapping as en-US, but Hermes on Android routes the locale-aware call through Java (~5 ms each).
  const seed = projectName.normalize("NFKC").trim().toLowerCase() || "project";
  let index = 0;
  for (const glyph of seed) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % ProjectIconColor.literals.length;
  }
  return ProjectIconColor.literals[index] ?? "blue";
}

export function projectAutoMonogram(projectTitle: string): ProjectIconGlyph | null {
  if (!projectTitle.trim()) return null;
  return {
    kind: "monogram",
    text: projectMonogram(projectTitle),
    color: projectMonogramColor(projectTitle),
  };
}

export function resolveProjectIconGlyph(
  projectIcon: ProjectIconOverride | null | undefined,
  projectTitle: string,
): ProjectIconGlyph | null {
  switch (projectIcon?.kind) {
    case "emoji":
      return { kind: "emoji", emoji: projectIcon.emoji };
    case "monogram":
      return { kind: "monogram", text: projectIcon.text, color: projectIcon.color };
    case "lucide":
      return { kind: "monogram", text: projectMonogram(projectTitle), color: projectIcon.color };
    case undefined:
      return null;
  }
}

const SYMBOL_BY_LUCIDE_NAME: Partial<Record<string, AppSymbolName>> = {
  "message-square-dashed": "text.bubble",
};

export function resolveProjectIconSymbol(
  projectIcon: ProjectIconOverride | null | undefined,
): { readonly name: AppSymbolName; readonly color: ProjectIconColor } | null {
  if (projectIcon?.kind !== "lucide") return null;
  const name = SYMBOL_BY_LUCIDE_NAME[projectIcon.name];
  return name ? { name, color: projectIcon.color } : null;
}

export type ProjectChipIcon = { readonly kind: "favicon"; readonly uri: string } | ProjectIconGlyph;

export function resolveProjectChipIcon(
  project: {
    readonly title: string;
    readonly workspaceRoot: string;
    readonly projectIcon?: ProjectIconOverride | null;
  } | null,
  scratchWorkspaceRoot: string | null | undefined,
  faviconUrl: () => string | null,
): ProjectChipIcon | null {
  if (!project || isScratchProject(project, scratchWorkspaceRoot)) return null;
  const glyph = resolveProjectIconGlyph(project.projectIcon, project.title);
  if (glyph) return glyph;
  const url = faviconUrl();
  if (url && !isProjectFaviconFallbackUrl(url)) return { kind: "favicon", uri: url };
  return projectAutoMonogram(project.title);
}

const PROJECT_ICON_COLOR_CLASSES: Record<
  ProjectIconColor,
  { readonly text: string; readonly tint: string; readonly background: string }
> = {
  gray: { text: "text-[#7b828e]", tint: "accent-[#7b828e]", background: "bg-[#7b828e]/10" },
  red: { text: "text-[#ad7275]", tint: "accent-[#ad7275]", background: "bg-[#ad7275]/10" },
  orange: { text: "text-[#b07f63]", tint: "accent-[#b07f63]", background: "bg-[#b07f63]/10" },
  amber: { text: "text-[#ad8f5e]", tint: "accent-[#ad8f5e]", background: "bg-[#ad8f5e]/10" },
  yellow: { text: "text-[#a69a5f]", tint: "accent-[#a69a5f]", background: "bg-[#a69a5f]/10" },
  lime: { text: "text-[#849a65]", tint: "accent-[#849a65]", background: "bg-[#849a65]/10" },
  green: { text: "text-[#68967b]", tint: "accent-[#68967b]", background: "bg-[#68967b]/10" },
  emerald: { text: "text-[#619686]", tint: "accent-[#619686]", background: "bg-[#619686]/10" },
  teal: { text: "text-[#5f9296]", tint: "accent-[#5f9296]", background: "bg-[#5f9296]/10" },
  cyan: { text: "text-[#638da1]", tint: "accent-[#638da1]", background: "bg-[#638da1]/10" },
  sky: { text: "text-[#6b88a8]", tint: "accent-[#6b88a8]", background: "bg-[#6b88a8]/10" },
  blue: { text: "text-[#7386b3]", tint: "accent-[#7386b3]", background: "bg-[#7386b3]/10" },
  indigo: { text: "text-[#8083b3]", tint: "accent-[#8083b3]", background: "bg-[#8083b3]/10" },
  violet: { text: "text-[#8f81b0]", tint: "accent-[#8f81b0]", background: "bg-[#8f81b0]/10" },
  purple: { text: "text-[#9c7ead]", tint: "accent-[#9c7ead]", background: "bg-[#9c7ead]/10" },
  fuchsia: { text: "text-[#a87aa6]", tint: "accent-[#a87aa6]", background: "bg-[#a87aa6]/10" },
  pink: { text: "text-[#ae7890]", tint: "accent-[#ae7890]", background: "bg-[#ae7890]/10" },
  rose: { text: "text-[#ae7582]", tint: "accent-[#ae7582]", background: "bg-[#ae7582]/10" },
};

export function projectIconColorClassNames(color: ProjectIconColor) {
  return PROJECT_ICON_COLOR_CLASSES[color];
}
