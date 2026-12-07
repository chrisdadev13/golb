import type {
  PullRequestChecksState,
  PullRequestDetailView,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { ArrowUpIcon, CheckCircle2Icon, CircleAlertIcon, ShieldCheckIcon } from "lucide-react";
import { T, part, plural, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestChecksPopover } from "./PullRequestChecksPopover";
import { summarizePullRequestChecks } from "./pullRequestPresentation";

export interface PullRequestStatusBarProps {
  readonly detail: PullRequestDetailView;
  readonly threadRef: ScopedThreadRef | null;
  readonly checksState: PullRequestChecksState | null;
  readonly checksStale: boolean;
  readonly approvalCount: number;
  readonly staleApprovalCount?: number;
  readonly changesRequestedCount: number;
  readonly approveWorkflowsControl: ReactNode;
  readonly stackMenuControl: ReactNode;
  readonly primaryActionControl: ReactNode;
  readonly floating?: boolean;
  readonly onScrollToTop?: (() => void) | undefined;
  readonly className?: string;
}

export function PullRequestStatusBar({
  detail,
  threadRef,
  checksState,
  checksStale,
  approvalCount,
  staleApprovalCount = 0,
  changesRequestedCount,
  approveWorkflowsControl,
  stackMenuControl,
  primaryActionControl,
  floating = false,
  onScrollToTop,
  className,
}: PullRequestStatusBarProps) {
  const gt = useGT();
  const resolve = useMessages();
  const checksSummary = summarizePullRequestChecks(detail.checks, resolve);
  const conflicting = detail.state === "open" && detail.mergeability === "conflicting";
  const mergeable = detail.state === "open" && detail.mergeability === "mergeable";

  const statusIndicator = conflicting ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-warning-foreground">
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      <span>
        <T>Merge conflicts</T>
      </span>
    </span>
  ) : detail.state === "merged" ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground">
      <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
      <span>
        <T>Merged</T>
      </span>
    </span>
  ) : detail.state === "closed" ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <span>
        <T>Closed</T>
      </span>
    </span>
  ) : detail.isDraft ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <span>
        <T>Draft</T>
      </span>
    </span>
  ) : mergeable ? (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-success-foreground">
      <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0" />
      <span>
        <T>Ready to merge</T>
      </span>
    </span>
  ) : null;

  const approvalLabel =
    changesRequestedCount > 0
      ? gt`${plural(
          { count: changesRequestedCount },
          {
            one: part`${{ count: changesRequestedCount }} change requested`,
            other: part`${{ count: changesRequestedCount }} changes requested`,
          },
        )}`
      : approvalCount > 0
        ? gt`${plural(
            { count: approvalCount },
            {
              one: part`${{ count: approvalCount }} approval`,
              other: part`${{ count: approvalCount }} approvals`,
            },
          )}`
        : staleApprovalCount > 0
          ? gt`${plural(
              { count: staleApprovalCount },
              {
                one: part`${{ count: staleApprovalCount }} prior approval`,
                other: part`${{ count: staleApprovalCount }} prior approvals`,
              },
            )}`
          : gt`No approvals yet`;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5",
        floating
          ? "pointer-events-auto rounded-xl border border-border/80 bg-popover/95 px-3.5 py-2 shadow-lg backdrop-blur-md"
          : "rounded-xl border border-border/60 bg-muted/30 px-3.5 py-2",
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {statusIndicator}

        {checksState !== null ? (
          <PullRequestChecksPopover
            checks={detail.checks}
            stale={checksStale}
            checksState={checksState}
            threadRef={threadRef}
            variant="count"
            summaryLabel={checksSummary}
            render={
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          />
        ) : null}

        {detail.state === "open" ? (
          <span
            className={cn(
              "inline-flex items-center gap-1 tabular-nums",
              changesRequestedCount > 0
                ? "text-warning-foreground"
                : approvalCount > 0
                  ? "text-success-foreground"
                  : "text-muted-foreground",
            )}
          >
            <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0" />
            <span>{approvalLabel}</span>
          </span>
        ) : null}

        {approveWorkflowsControl}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {floating && onScrollToTop ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Back to top`}
                onClick={onScrollToTop}
              />
            }
            label={gt`Back to top`}
          >
            <ArrowUpIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {stackMenuControl}
        {primaryActionControl}
      </div>
    </div>
  );
}
