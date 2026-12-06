import type { ProjectIconColor } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export const PROJECT_ICON_COLORS: ReadonlyArray<{
  readonly value: ProjectIconColor;
  readonly label: string | Msg;
  readonly className: string;
  readonly swatchClassName: string;
}> = [
  {
    value: "gray",
    label: msg({ context: "colour name, project icon colour" })`Gray`,
    className: "text-[#525866] dark:text-[#9a9fa8]",
    swatchClassName: "bg-[#7b828e]",
  },
  {
    value: "red",
    label: msg({ context: "colour name, project icon colour" })`Red`,
    className: "text-[#8c4c4f] dark:text-[#c99294]",
    swatchClassName: "bg-[#ad7275]",
  },
  {
    value: "orange",
    label: msg({ context: "colour name, project icon colour" })`Orange`,
    className: "text-[#8f5c41] dark:text-[#cc9e82]",
    swatchClassName: "bg-[#b07f63]",
  },
  {
    value: "amber",
    label: msg({ context: "colour name, project icon colour" })`Amber`,
    className: "text-[#87683a] dark:text-[#c9ad7e]",
    swatchClassName: "bg-[#ad8f5e]",
  },
  {
    value: "yellow",
    label: msg({ context: "colour name, project icon colour" })`Yellow`,
    className: "text-[#7a6e38] dark:text-[#c2b67e]",
    swatchClassName: "bg-[#a69a5f]",
  },
  {
    value: "lime",
    label: msg({ context: "colour name, project icon colour" })`Lime`,
    className: "text-[#5d7042] dark:text-[#a3b884]",
    swatchClassName: "bg-[#849a65]",
  },
  {
    value: "green",
    label: msg({ context: "colour name, project icon colour" })`Green`,
    className: "text-[#436e56] dark:text-[#87b59a]",
    swatchClassName: "bg-[#68967b]",
  },
  {
    value: "emerald",
    label: msg({ context: "colour name, project icon colour" })`Emerald`,
    className: "text-[#3c6e60] dark:text-[#80b5a5]",
    swatchClassName: "bg-[#619686]",
  },
  {
    value: "teal",
    label: msg({ context: "colour name, project icon colour" })`Teal`,
    className: "text-[#3a6a6e] dark:text-[#7eb1b5]",
    swatchClassName: "bg-[#5f9296]",
  },
  {
    value: "cyan",
    label: msg({ context: "colour name, project icon colour" })`Cyan`,
    className: "text-[#3d6578] dark:text-[#82acc0]",
    swatchClassName: "bg-[#638da1]",
  },
  {
    value: "sky",
    label: msg({ context: "colour name, project icon colour" })`Sky`,
    className: "text-[#43617f] dark:text-[#8aa7c7]",
    swatchClassName: "bg-[#6b88a8]",
  },
  {
    value: "blue",
    label: msg({ context: "colour name, project icon colour" })`Blue`,
    className: "text-[#4b5d87] dark:text-[#92a4cf]",
    swatchClassName: "bg-[#7386b3]",
  },
  {
    value: "indigo",
    label: msg({ context: "colour name, project icon colour" })`Indigo`,
    className: "text-[#565987] dark:text-[#9fa2cf]",
    swatchClassName: "bg-[#8083b3]",
  },
  {
    value: "violet",
    label: msg({ context: "colour name, project icon colour" })`Violet`,
    className: "text-[#645685] dark:text-[#aea0cc]",
    swatchClassName: "bg-[#8f81b0]",
  },
  {
    value: "purple",
    label: msg({ context: "colour name, project icon colour" })`Purple`,
    className: "text-[#705382] dark:text-[#ba9dc9]",
    swatchClassName: "bg-[#9c7ead]",
  },
  {
    value: "fuchsia",
    label: msg({ context: "colour name, project icon colour" })`Fuchsia`,
    className: "text-[#7f507d] dark:text-[#c799c4]",
    swatchClassName: "bg-[#a87aa6]",
  },
  {
    value: "pink",
    label: msg({ context: "colour name, project icon colour" })`Pink`,
    className: "text-[#874f69] dark:text-[#cc97af]",
    swatchClassName: "bg-[#ae7890]",
  },
  {
    value: "rose",
    label: msg({ context: "colour name, project icon colour" })`Rose`,
    className: "text-[#8a4d5b] dark:text-[#cc95a1]",
    swatchClassName: "bg-[#ae7582]",
  },
];

const PROJECT_ICON_COLOR_CLASSES = Object.fromEntries(
  PROJECT_ICON_COLORS.map(({ value, className }) => [value, className]),
) as Record<ProjectIconColor, string>;

export function projectIconColorClassName(color: ProjectIconColor): string {
  return PROJECT_ICON_COLOR_CLASSES[color];
}
