import { Link } from "@tanstack/react-router";
import type { PullRequestReviewGuide } from "@t3tools/contracts";
import { BookOpenIcon, CompassIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { T, Var, part, plural, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

export interface PullRequestGuideCardState {
  readonly enabled: boolean;
  readonly canWrite: boolean;
  readonly running: boolean;
  readonly stale: boolean;
  readonly failure: string | null;
  readonly guide: PullRequestReviewGuide | null;
  readonly reviewedStops: number;
  readonly activeMode: "files" | "guided";
  readonly onWrite: () => void;
  readonly onSetMode: (mode: "files" | "guided") => void;
}

export function PullRequestGuideCard({
  state,
  className,
}: {
  readonly state: PullRequestGuideCardState;
  readonly className?: string;
}) {
  const gt = useGT();
  const {
    enabled,
    canWrite,
    running,
    stale,
    failure,
    guide,
    reviewedStops,
    activeMode,
    onWrite,
    onSetMode,
  } = state;

  if (!enabled) {
    return (
      <section
        aria-label={gt`Review guide`}
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/50 bg-muted/30 px-4 py-3 text-xs text-muted-foreground",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <CompassIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            <T>Review guides are turned off on this server.</T>
          </span>
        </div>
        <Button size="xs" variant="outline" render={<Link to="/settings/source-control" />}>
          <T>Enable in Settings</T>
        </Button>
      </section>
    );
  }

  const stopCount = guide?.stops.length ?? 0;
  const attentionCount = guide?.stops.filter((stop) => stop.attention !== null).length ?? 0;
  const isWarning = failure !== null || stale;

  return (
    <section
      aria-label={gt`Review guide`}
      className={cn(
        "relative overflow-hidden rounded-xl border border-border/60 bg-muted/30 px-4 py-3.5 pl-4.5",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-0 w-[3px]",
          running
            ? "bg-info/80"
            : isWarning
              ? "bg-warning/80"
              : guide !== null
                ? "bg-info/75"
                : "bg-info/60",
        )}
      />

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Spinner className="size-3.5 shrink-0" />
          ) : isWarning ? (
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          ) : (
            <CompassIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
          )}
          <h2 className="text-xs font-medium text-foreground">
            {running ? (
              guide === null ? (
                <T>Guided Review: analyzing this change…</T>
              ) : (
                <T>Guided Review: rewriting walkthrough…</T>
              )
            ) : failure !== null ? (
              <T>Guided Review: could not generate</T>
            ) : guide !== null ? (
              <T>Guided Review: walkthrough ready</T>
            ) : (
              <T>Guided Review: on-demand walkthrough</T>
            )}
          </h2>
          {guide !== null && !running ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant="secondary">
                {gt`${plural(
                  { count: stopCount },
                  {
                    one: part`${{ count: stopCount }} stop`,
                    other: part`${{ count: stopCount }} stops`,
                  },
                )}`}
              </Badge>
              {attentionCount > 0 ? (
                <Badge size="sm" variant="warning">
                  {gt`${plural(
                    { count: attentionCount },
                    {
                      one: part`${{ count: attentionCount }} decision`,
                      other: part`${{ count: attentionCount }} decisions`,
                    },
                  )}`}
                </Badge>
              ) : null}
              {reviewedStops > 0 ? (
                <Badge size="sm" variant="success">
                  {gt`${{ reviewed: reviewedStops }}/${{ total: stopCount }} read`}
                </Badge>
              ) : null}
              {stale ? (
                <Badge size="sm" variant="warning">
                  <T>Outdated</T>
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        <p className="pl-5.5 text-xs leading-relaxed text-muted-foreground">
          {running ? (
            <T>
              Reading the diff in a detached checkout. You can keep reviewing; you will be notified
              when it is ready.
            </T>
          ) : failure !== null ? (
            <T>
              Check the review guide model or prompt instructions in Settings → Source control &
              issues.
            </T>
          ) : guide !== null ? (
            stale ? (
              <T>
                Written before the latest push. Rewrite it to cover the newest commits, or keep
                reading the existing walkthrough.
              </T>
            ) : (
              <T>
                Walk through the key changes in reading order with inline code notes, tradeoffs, and
                full file diffs on demand.
              </T>
            )
          ) : (
            <T>
              Generate a step-by-step tour of this pull request in reading order, highlighting
              architectural decisions and tradeoffs.
            </T>
          )}
        </p>

        {failure !== null && !running ? (
          <details className="pl-5.5 pt-1 text-xs text-muted-foreground">
            <summary className="cursor-pointer rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              <T>Technical details</T>
            </summary>
            <pre className="mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-background/60 p-2 font-mono text-2xs">
              <Var>{failure}</Var>
            </pre>
          </details>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5">
          <Button size="xs" variant="outline" render={<Link to="/settings/source-control" />}>
            <T>Guide settings</T>
          </Button>

          {guide !== null ? (
            <>
              {canWrite ? (
                <Button size="xs" variant="outline" disabled={running} onClick={onWrite}>
                  <RefreshCwIcon aria-hidden />
                  {stale ? <T>Rewrite</T> : <T>Regenerate</T>}
                </Button>
              ) : null}
              {activeMode === "guided" ? (
                <Button size="xs" variant="secondary" onClick={() => onSetMode("files")}>
                  <T>All files</T>
                </Button>
              ) : (
                <Button size="xs" variant="default" onClick={() => onSetMode("guided")}>
                  <BookOpenIcon aria-hidden />
                  {reviewedStops > 0 ? <T>Resume guide</T> : <T>Start guide</T>}
                </Button>
              )}
            </>
          ) : canWrite ? (
            <Button size="xs" variant="default" disabled={running} onClick={onWrite}>
              {running ? <Spinner /> : null}
              {running ? (
                <T>Analyzing…</T>
              ) : failure !== null ? (
                <T>Try again</T>
              ) : (
                <T>Analyze Now</T>
              )}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
