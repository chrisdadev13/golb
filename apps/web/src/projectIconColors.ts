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
    className: "text-[#5c6370] dark:text-[#a1a8b5]",
    swatchClassName: "bg-[#858d9b]",
  },
  {
    value: "red",
    label: msg({ context: "colour name, project icon colour" })`Red`,
    className: "text-[#a64d52] dark:text-[#df9699]",
    swatchClassName: "bg-[#c77377]",
  },
  {
    value: "orange",
    label: msg({ context: "colour name, project icon colour" })`Orange`,
    className: "text-[#a86239] dark:text-[#e0a57e]",
    swatchClassName: "bg-[#cb845a]",
  },
  {
    value: "amber",
    label: msg({ context: "colour name, project icon colour" })`Amber`,
    className: "text-[#9e722f] dark:text-[#dfb876]",
    swatchClassName: "bg-[#c9984f]",
  },
  {
    value: "yellow",
    label: msg({ context: "colour name, project icon colour" })`Yellow`,
    className: "text-[#8c7a2d] dark:text-[#d8c677]",
    swatchClassName: "bg-[#bfa94f]",
  },
  {
    value: "lime",
    label: msg({ context: "colour name, project icon colour" })`Lime`,
    className: "text-[#648036] dark:text-[#afd07a]",
    swatchClassName: "bg-[#8cb054]",
  },
  {
    value: "green",
    label: msg({ context: "colour name, project icon colour" })`Green`,
    className: "text-[#3f7d58] dark:text-[#85c99f]",
    swatchClassName: "bg-[#5fa57b]",
  },
  {
    value: "emerald",
    label: msg({ context: "colour name, project icon colour" })`Emerald`,
    className: "text-[#367d67] dark:text-[#7cc7b0]",
    swatchClassName: "bg-[#56a48c]",
  },
  {
    value: "teal",
    label: msg({ context: "colour name, project icon colour" })`Teal`,
    className: "text-[#33797d] dark:text-[#7ac3c7]",
    swatchClassName: "bg-[#54a0a4]",
  },
  {
    value: "cyan",
    label: msg({ context: "colour name, project icon colour" })`Cyan`,
    className: "text-[#35748c] dark:text-[#7ec0d8]",
    swatchClassName: "bg-[#589db5]",
  },
  {
    value: "sky",
    label: msg({ context: "colour name, project icon colour" })`Sky`,
    className: "text-[#3c6e99] dark:text-[#87bae3]",
    swatchClassName: "bg-[#6096c2]",
  },
  {
    value: "blue",
    label: msg({ context: "colour name, project icon colour" })`Blue`,
    className: "text-[#4765a6] dark:text-[#92b0e8]",
    swatchClassName: "bg-[#6b8bc9]",
  },
  {
    value: "indigo",
    label: msg({ context: "colour name, project icon colour" })`Indigo`,
    className: "text-[#575da8] dark:text-[#a3a7ea]",
    swatchClassName: "bg-[#7c81cc]",
  },
  {
    value: "violet",
    label: msg({ context: "colour name, project icon colour" })`Violet`,
    className: "text-[#6d57a6] dark:text-[#b8a2e8]",
    swatchClassName: "bg-[#937ccb]",
  },
  {
    value: "purple",
    label: msg({ context: "colour name, project icon colour" })`Purple`,
    className: "text-[#7f54a3] dark:text-[#c89fe6]",
    swatchClassName: "bg-[#a479c7]",
  },
  {
    value: "fuchsia",
    label: msg({ context: "colour name, project icon colour" })`Fuchsia`,
    className: "text-[#964e96] dark:text-[#db9adb]",
    swatchClassName: "bg-[#b974b9]",
  },
  {
    value: "pink",
    label: msg({ context: "colour name, project icon colour" })`Pink`,
    className: "text-[#a34d77] dark:text-[#e399bc]",
    swatchClassName: "bg-[#c4739a]",
  },
  {
    value: "rose",
    label: msg({ context: "colour name, project icon colour" })`Rose`,
    className: "text-[#a64c62] dark:text-[#e297a8]",
    swatchClassName: "bg-[#c77185]",
  },
];

const PROJECT_ICON_COLOR_CLASSES = Object.fromEntries(
  PROJECT_ICON_COLORS.map(({ value, className }) => [value, className]),
) as Record<ProjectIconColor, string>;

export function projectIconColorClassName(color: ProjectIconColor): string {
  return PROJECT_ICON_COLOR_CLASSES[color];
}
