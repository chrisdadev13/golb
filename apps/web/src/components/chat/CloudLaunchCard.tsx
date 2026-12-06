import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useNowSecond } from "~/hooks/useNowSecond";
import { type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import {
  type CloudLaunchProgress,
  type CloudLaunchStep,
  type CloudLaunchStepId,
} from "~/state/sandbox";

function elapsedMs(startedAt: string | null, endMs: number): number | null {
  if (!startedAt) return null;
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(endMs)) return null;
  return Math.max(0, endMs - start);
}

function LiveElapsed({ startedAt }: { readonly startedAt: string }) {
  const m = useMessages();
  const elapsed = elapsedMs(startedAt, useNowSecond());
  return elapsed === null ? null : <>{formatDuration(elapsed, m)}</>;
}

function StepElapsed({ step }: { readonly step: CloudLaunchStep }) {
  const m = useMessages();
  if (!step.startedAt) return null;
  if (step.endedAt) {
    const elapsed = elapsedMs(step.startedAt, Date.parse(step.endedAt));
    return elapsed === null ? null : <>{formatDuration(elapsed, m)}</>;
  }
  return step.status === "running" ? <LiveElapsed startedAt={step.startedAt} /> : null;
}

function ShimmerText({ children }: { readonly children: ReactNode }) {
  return (
    <span
      ref={observeVisibleAnimation}
      className="relative inline-block overflow-hidden whitespace-nowrap"
    >
      {children}
      <span
        aria-hidden
        className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
      >
        <span className="live-activity-focus-counter block">
          <span className="live-activity-focus-aligned block text-foreground">{children}</span>
        </span>
      </span>
    </span>
  );
}

function activeHeadline(
  id: CloudLaunchStepId,
  mode: CloudLaunchProgress["mode"],
  resolve: MessageResolver,
): string {
  switch (id) {
    case "provision":
      return mode === "existing"
        ? resolve(msg("Waking cloud machine"))
        : resolve(msg("Setting up environment"));
    case "connect":
      return resolve(msg("Connecting to machine"));
    case "workspace":
      return resolve(msg("Setting up repository"));
    case "start":
      return resolve(msg("Starting agent"));
  }
}

function completedStepLabel(
  id: CloudLaunchStepId,
  mode: CloudLaunchProgress["mode"],
  resolve: MessageResolver,
): string {
  switch (id) {
    case "provision":
      return mode === "existing"
        ? resolve(msg("Woke cloud machine"))
        : resolve(msg("Provisioned cloud machine"));
    case "connect":
      return resolve(msg("Connected to machine"));
    case "workspace":
      return resolve(msg("Prepared repository workspace"));
    case "start":
      return resolve(msg("Started agent"));
  }
}

export function cloudLaunchShortStatus(
  progress: CloudLaunchProgress,
  resolve: MessageResolver,
): string {
  const active =
    progress.steps.find((step) => step.status === "running") ??
    progress.steps.find((step) => step.status === "pending");
  if (!active) return resolve(msg("Starting…"));
  switch (active.id) {
    case "provision":
      return progress.mode === "existing"
        ? resolve(msg("Waking machine"))
        : resolve(msg("Setting up environment"));
    case "connect":
      return resolve(msg("Connecting"));
    case "workspace":
      return resolve(msg("Setting up repository"));
    case "start":
      return resolve(msg("Starting agent"));
  }
}

export function CloudLaunchCard({ progress }: { readonly progress: CloudLaunchProgress }) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(true);

  const activeStep =
    progress.steps.find((step) => step.status === "running") ??
    progress.steps.at(-1) ??
    progress.steps[0];
  const visibleSteps = progress.steps.filter((step) => step.status !== "pending");
  const contextParts = [
    progress.projectTitle,
    progress.branch,
    progress.providerLabel || null,
  ].filter((part): part is string => Boolean(part));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-4 pb-8">
      <div className="messages-timeline-row-frame">
        <section
          aria-label={gt`Cloud machine launch progress`}
          className="chat-content-lane flex flex-col gap-5"
        >
          {progress.promptPreview ? (
            <div className="flex flex-col items-end gap-1">
              <div className="max-w-[80%] rounded-2xl bg-message px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-message-foreground">
                {progress.promptPreview}
              </div>
              <span className="px-1 text-2xs text-muted-foreground/60">{gt`Just now`}</span>
            </div>
          ) : null}

          <div className="flex flex-col items-start">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((open) => !open)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md py-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            >
              {activeStep ? (
                <ShimmerText>{activeHeadline(activeStep.id, progress.mode, m)}</ShimmerText>
              ) : null}
              {expanded ? (
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground/60" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground/60" />
              )}
            </button>

            {expanded ? (
              <div className="mt-2.5 flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground/80">
                {contextParts.length > 0 ? (
                  <p className="text-muted-foreground/65">{contextParts.join(" · ")}</p>
                ) : null}
                {visibleSteps.map((step) => {
                  const running = step.status === "running";
                  const text = running
                    ? activeHeadline(step.id, progress.mode, m)
                    : completedStepLabel(step.id, progress.mode, m);
                  return (
                    <div
                      key={step.id}
                      className={cn(
                        "flex items-baseline gap-2",
                        running ? "text-muted-foreground" : "text-muted-foreground/70",
                      )}
                    >
                      <span>{text}</span>
                      <span className="tabular-nums text-muted-foreground/50">
                        <StepElapsed step={step} />
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
