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
  gray: { text: "text-[#858d9b]", tint: "accent-[#858d9b]", background: "bg-[#858d9b]/12" },
  red: { text: "text-[#c77377]", tint: "accent-[#c77377]", background: "bg-[#c77377]/12" },
  orange: { text: "text-[#cb845a]", tint: "accent-[#cb845a]", background: "bg-[#cb845a]/12" },
  amber: { text: "text-[#c9984f]", tint: "accent-[#c9984f]", background: "bg-[#c9984f]/12" },
  yellow: { text: "text-[#bfa94f]", tint: "accent-[#bfa94f]", background: "bg-[#bfa94f]/12" },
  lime: { text: "text-[#8cb054]", tint: "accent-[#8cb054]", background: "bg-[#8cb054]/12" },
  green: { text: "text-[#5fa57b]", tint: "accent-[#5fa57b]", background: "bg-[#5fa57b]/12" },
  emerald: { text: "text-[#56a48c]", tint: "accent-[#56a48c]", background: "bg-[#56a48c]/12" },
  teal: { text: "text-[#54a0a4]", tint: "accent-[#54a0a4]", background: "bg-[#54a0a4]/12" },
  cyan: { text: "text-[#589db5]", tint: "accent-[#589db5]", background: "bg-[#589db5]/12" },
  sky: { text: "text-[#6096c2]", tint: "accent-[#6096c2]", background: "bg-[#6096c2]/12" },
  blue: { text: "text-[#6b8bc9]", tint: "accent-[#6b8bc9]", background: "bg-[#6b8bc9]/12" },
  indigo: { text: "text-[#7c81cc]", tint: "accent-[#7c81cc]", background: "bg-[#7c81cc]/12" },
  violet: { text: "text-[#937ccb]", tint: "accent-[#937ccb]", background: "bg-[#937ccb]/12" },
  purple: { text: "text-[#a479c7]", tint: "accent-[#a479c7]", background: "bg-[#a479c7]/12" },
  fuchsia: { text: "text-[#b974b9]", tint: "accent-[#b974b9]", background: "bg-[#b974b9]/12" },
  pink: { text: "text-[#c4739a]", tint: "accent-[#c4739a]", background: "bg-[#c4739a]/12" },
  rose: { text: "text-[#c77185]", tint: "accent-[#c77185]", background: "bg-[#c77185]/12" },
};

export function projectIconColorClassNames(color: ProjectIconColor) {
  return PROJECT_ICON_COLOR_CLASSES[color];
}
