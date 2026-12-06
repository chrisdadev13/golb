import type { PullRequestInvolvement, PullRequestListState } from "@t3tools/contracts";
import {
  CalendarArrowDownIcon,
  CalendarArrowUpIcon,
  CircleCheckIcon,
  ClockIcon,
  EyeIcon,
  LayersIcon,
  ListChecksIcon,
  ListIcon,
  Maximize2Icon,
  Minimize2Icon,
  PenLineIcon,
  UserLockIcon,
  UsersIcon,
} from "lucide-react";
import { msg, type Msg } from "gt-react";

import type { MessageResolver, Unresolved } from "~/i18n/messages";

import type { PullRequestFilterOption } from "./PullRequestListFilters";
import type { PullRequestListGroupBy, PullRequestListSort } from "./pullRequestListPreferences";
import { PullRequestGlyph } from "./pullRequestIcons";

export const INVOLVEMENT_TABS = [
  { value: "all", label: msg({ context: "pull request filter" })`All`, Icon: LayersIcon },
  {
    value: "reviewing",
    label: msg({ context: "pull request filter" })`Reviewing`,
    Icon: EyeIcon,
  },
  {
    value: "authored",
    label: msg({ context: "pull request filter" })`Authored`,
    Icon: PenLineIcon,
  },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<PullRequestInvolvement>>>;

export const STATE_TABS = [
  { value: "all", label: msg({ context: "pull request filter" })`All`, Icon: LayersIcon },
  {
    value: "open",
    label: msg({ context: "pull request state" })`Open`,
    Icon: PullRequestGlyph.pullRequest,
  },
  {
    value: "closed",
    label: msg({ context: "pull request state" })`Closed`,
    Icon: PullRequestGlyph.closed,
  },
  {
    value: "merged",
    label: msg({ context: "pull request state" })`Merged`,
    Icon: PullRequestGlyph.merged,
  },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<PullRequestListState>>>;

export const SORT_OPTIONS = [
  { value: "ready", label: msg("Merge readiness"), Icon: ListChecksIcon },
  { value: "blocked", label: msg("Blocked on me"), Icon: UserLockIcon },
  { value: "updated", label: msg("Recently updated"), Icon: ClockIcon },
  { value: "newest", label: msg("Newest shown"), Icon: CalendarArrowDownIcon },
  { value: "oldest", label: msg("Oldest shown"), Icon: CalendarArrowUpIcon },
  { value: "largest", label: msg("Largest shown"), Icon: Maximize2Icon },
  { value: "smallest", label: msg("Smallest shown"), Icon: Minimize2Icon },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<PullRequestListSort>>>;

export const GROUP_BY_OPTIONS = [
  {
    value: "status",
    label: msg({ context: "group pull requests by" })`Status`,
    Icon: CircleCheckIcon,
  },
  {
    value: "involvement",
    label: msg({ context: "group pull requests by" })`Involvement`,
    Icon: UsersIcon,
  },
  { value: "none", label: msg({ context: "group pull requests by" })`None`, Icon: ListIcon },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<PullRequestListGroupBy>>>;

export type PullRequestQuickViewTab = "open" | "ready" | "merged" | "all";

export const QUICK_VIEW_TABS = [
  { value: "open", label: msg({ context: "pull request state" })`Open` },
  { value: "ready", label: msg("Ready to merge") },
  { value: "merged", label: msg({ context: "pull request state" })`Merged` },
  { value: "all", label: msg({ context: "pull request filter" })`All` },
] as const satisfies ReadonlyArray<{
  readonly value: PullRequestQuickViewTab;
  readonly label: string | Msg;
}>;

/** Static option tables hold `msg()` labels; components resolve them with `useMessages()`. */
export function resolveFilterOptions<Option extends { readonly label: string | Msg }>(
  options: ReadonlyArray<Option>,
  resolve: MessageResolver,
): (Omit<Option, "label"> & { readonly label: string })[] {
  return options.map((option) => ({ ...option, label: resolve(option.label) }));
}
