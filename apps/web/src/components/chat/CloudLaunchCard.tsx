import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, msg, useGT, useMessages } from "gt-react";
import { CheckIcon, CircleIcon, CloudIcon, GitBranchIcon, XIcon } from "lucide-react";

import { Spinner } from "~/components/ui/spinner";
import { useNowSecond } from "~/hooks/useNowSecond";
import { type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import {
  type CloudLaunchProgress,
  type CloudLaunchStep,
  type CloudLaunchStepId,
} from "~/state/sandbox";
import { WorkLogRow } from "./WorkLog";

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

function cloudLaunchStepLabel(
  id: CloudLaunchStepId,
  mode: CloudLaunchProgress["mode"],
  resolve: MessageResolver,
): string {
  switch (id) {
    case "provision":
      return mode === "existing"
        ? resolve(msg("Wake cloud machine"))
        : resolve(msg("Provision cloud machine"));
    case "connect":
      return resolve(msg("Connect & authenticate"));
    case "workspace":
      return resolve(msg("Prepare project workspace"));
    case "start":
      return resolve(msg("Start agent"));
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
        ? resolve(msg("Waking machine…"))
        : resolve(msg("Building machine…"));
    case "connect":
      return resolve(msg("Connecting…"));
    case "workspace":
      return resolve(msg("Preparing workspace…"));
    case "start":
      return resolve(msg("Starting agent…"));
  }
}

function stepDetailLabel(
  id: CloudLaunchStepId,
  mode: CloudLaunchProgress["mode"],
  resolve: MessageResolver,
): string {
  switch (id) {
    case "provision":
      return mode === "existing"
        ? resolve(msg("Resuming VM and starting T3 server"))
        : resolve(msg("Creating VM, cloning repository, and starting T3 server"));
    case "connect":
      return resolve(msg("Pairing with machine and loading session"));
    case "workspace":
      return resolve(msg("Initializing project directory"));
    case "start":
      return resolve(msg("Sending your prompt to the agent"));
  }
}

function StepIcon({ status }: { readonly status: CloudLaunchStep["status"] }) {
  const className = "size-4 shrink-0 stroke-2";
  switch (status) {
    case "done":
      return <CheckIcon aria-hidden className={className} />;
    case "running":
      return <Spinner size="md" className="shrink-0" />;
    case "failed":
      return <XIcon aria-hidden className={className} />;
    case "pending":
      return <CircleIcon aria-hidden className={className} />;
  }
}

export function CloudLaunchCard({ progress }: { readonly progress: CloudLaunchProgress }) {
  const gt = useGT();
  const m = useMessages();

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-10">
      <section
        aria-label={gt`Cloud machine launch progress`}
        className="w-full max-w-lg rounded-2xl border border-border/75 bg-card/85 p-5 shadow-xs/5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/75 bg-muted/45 text-foreground">
              <CloudIcon aria-hidden className="size-4.5" />
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <h2 className="truncate text-sm font-medium text-foreground">
                {progress.mode === "existing" ? (
                  <T>Waking cloud machine</T>
                ) : (
                  <T>Launching cloud machine</T>
                )}
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground/80">
                  {progress.projectTitle}
                </span>
                {progress.branch ? (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">{progress.branch}</span>
                  </span>
                ) : null}
                {progress.providerLabel ? (
                  <span className="truncate">{progress.providerLabel}</span>
                ) : null}
              </div>
            </div>
          </div>
          <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">
            <LiveElapsed startedAt={progress.startedAt} />
          </span>
        </div>

        {progress.promptPreview ? (
          <div className="mt-4 rounded-xl border border-border/60 bg-muted/30 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <p className="line-clamp-2">{progress.promptPreview}</p>
          </div>
        ) : null}

        <div className="mt-4 flex flex-col gap-0.5 border-t border-border/55 pt-3.5">
          {progress.steps.map((step) => {
            const running = step.status === "running";
            const label = cloudLaunchStepLabel(step.id, progress.mode, m);
            const detail = running ? stepDetailLabel(step.id, progress.mode, m) : null;
            return (
              <div key={step.id} className="flex flex-col">
                <WorkLogRow
                  icon={
                    <span
                      className={cn(
                        step.status === "done"
                          ? "text-foreground/75"
                          : step.status === "failed"
                            ? "text-destructive-foreground"
                            : step.status === "pending"
                              ? "text-icon-muted opacity-40"
                              : "text-foreground",
                      )}
                    >
                      <StepIcon status={step.status} />
                    </span>
                  }
                  label={
                    <span
                      className={cn(
                        step.status === "pending"
                          ? "text-secondary-label opacity-45"
                          : step.status === "failed"
                            ? "text-destructive-foreground"
                            : running
                              ? "font-medium text-foreground"
                              : "text-secondary-label",
                      )}
                    >
                      {label}
                    </span>
                  }
                  trailing={
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      <StepElapsed step={step} />
                    </span>
                  }
                />
                {detail ? (
                  <p className="pb-1.5 pl-8 text-xs text-muted-foreground">{detail}</p>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
