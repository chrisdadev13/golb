import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import type {
  PullRequestReviewGuideAttention,
  PullRequestReviewGuideStop,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  EyeIcon,
  FileIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import { getDiffLineStat } from "~/lib/diffRendering";
import { cn } from "~/lib/utils";

import { DiffWorkerPoolProvider } from "../../DiffWorkerPoolProvider";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Kbd } from "../../ui/kbd";
import { PullRequestDiffStat } from "../pullRequestPresentation";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { GuideExcerpt, type ExcerptCommenting } from "./GuideExcerpt";
import { GuideFileDiff } from "./GuideFileDiff";
import { GuideNotes } from "./GuideNotes";
import { GuideProse } from "./GuideProse";
import { letterStopNotes, stopFilePaths } from "@t3tools/client-runtime/review-guide-tour";

const ATTENTION_LABELS = {
  tradeoff: msg("A tradeoff to weigh"),
  contract: msg("A contract to check"),
  product: msg("A product call"),
  risk: msg("A risk to judge"),
  accessibility: msg("An accessibility call"),
} as const satisfies Record<PullRequestReviewGuideAttention["kind"], string>;

const ATTENTION_VARIANTS = {
  tradeoff: "warning",
  contract: "info",
  product: "info",
  risk: "warning",
  accessibility: "info",
} as const satisfies Record<PullRequestReviewGuideAttention["kind"], "warning" | "info">;

export function GuideStop({
  stop,
  index,
  stopCount,
  railOpen,
  onRailOpenChange,
  stopList,
  nextTitle,
  files,
  loadDiffFiles,
  diffLoading,
  commenting,
  onStep,
  onSelectStop,
  onAsk,
  onFinish,
  onOpenFile,
  onMarkFilesViewed,
  hasExternalRail = false,
}: {
  stop: PullRequestReviewGuideStop;
  index: number;
  stopCount: number;
  railOpen: boolean;
  onRailOpenChange: (open: boolean) => void;
  stopList: ReactNode;
  nextTitle: string | null;
  files: ReadonlyMap<string, FileDiffMetadata>;
  loadDiffFiles: FileDiffContentsLoader;
  diffLoading: boolean;
  commenting: ExcerptCommenting | null;
  onStep: (delta: 1 | -1) => void;
  onSelectStop?: ((position: number) => void) | undefined;
  onAsk: ((question: string) => void) | null;
  onFinish: (() => void) | null;
  onOpenFile: (path: string) => void;
  onMarkFilesViewed?: ((paths: ReadonlyArray<string>) => void) | undefined;
  hasExternalRail?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { lettered, byExcerpt } = letterStopNotes(stop);
  const noteBodyByMarker = new Map(lettered.map(({ marker, note }) => [marker, note.body]));
  const excerptPaths = new Set(stop.excerpts.map((excerpt) => excerpt.path));
  const otherFiles = stop.files.filter((file) => !excerptPaths.has(file.path));
  const stopPaths = stopFilePaths(stop);

  // Notes whose target line rendered inline inside an excerpt do not need a duplicate list below.
  const inlinedMarkers = new Set(
    byExcerpt.flatMap((list) => list.flatMap((entry) => entry.markers.map((m) => m.marker))),
  );
  const unplacedNotes = lettered.filter(({ marker }) => !inlinedMarkers.has(marker));
  const hasNotes = unplacedNotes.length > 0;

  return (
    <div
      className={cn("grid gap-8", hasNotes && "@min-[90rem]/guide:grid-cols-[minmax(0,1fr)_20rem]")}
    >
      <article className="flex min-w-0 flex-col gap-5">
        <Collapsible open={railOpen} onOpenChange={onRailOpenChange}>
          <header className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-2">
            <div className="flex min-w-0 items-center gap-3">
              {hasExternalRail ? (
                <p className="text-xs font-medium text-foreground tabular-nums">
                  <T>
                    Stop <Var>{index + 1}</Var> of <Var>{stopCount}</Var>
                  </T>
                </p>
              ) : (
                <>
                  <p className="text-xs font-medium text-foreground tabular-nums @max-[56rem]/guide:hidden">
                    <T>
                      Stop <Var>{index + 1}</Var> of <Var>{stopCount}</Var>
                    </T>
                  </p>
                  <CollapsibleTrigger
                    render={
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        className="@min-[56rem]/guide:hidden"
                      />
                    }
                  >
                    <span className="tabular-nums">
                      <T>
                        Stop <Var>{index + 1}</Var> of <Var>{stopCount}</Var>
                      </T>
                    </span>
                    <ChevronDownIcon aria-hidden className={cn(railOpen && "rotate-180")} />
                  </CollapsibleTrigger>
                </>
              )}
              {stopCount > 1 && onSelectStop ? (
                <div
                  className="hidden items-center gap-1 sm:flex"
                  role="group"
                  aria-label={gt`Tour progress`}
                >
                  {Array.from({ length: stopCount }, (_, stepIndex) => (
                    <button
                      key={stepIndex}
                      type="button"
                      aria-label={gt`Go to stop ${{ number: stepIndex + 1 }}`}
                      aria-current={stepIndex === index ? "step" : undefined}
                      onClick={() => onSelectStop(stepIndex)}
                      className={cn(
                        "h-1.5 cursor-pointer rounded-full transition-all",
                        stepIndex === index
                          ? "w-6 bg-primary"
                          : stepIndex < index
                            ? "w-2.5 bg-success/70 hover:bg-success"
                            : "w-2.5 bg-border hover:bg-muted-foreground/50",
                      )}
                    />
                  ))}
                </div>
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="outline"
                aria-label={gt`Previous stop`}
                disabled={index === 0}
                onClick={() => onStep(-1)}
              >
                <ChevronUpIcon aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="outline"
                aria-label={gt`Next stop`}
                disabled={index === stopCount - 1}
                onClick={() => onStep(1)}
              >
                <ChevronDownIcon aria-hidden />
              </Button>
              <span
                aria-hidden
                className="ml-1 flex items-center gap-0.5 @max-[30rem]/guide:hidden"
              >
                <Kbd>J</Kbd>
                <Kbd>K</Kbd>
              </span>
            </div>
          </header>
          {!hasExternalRail ? (
            <CollapsiblePanel className="@min-[56rem]/guide:hidden">
              <div className="pt-3">{stopList}</div>
            </CollapsiblePanel>
          ) : null}
        </Collapsible>

        <div className="flex max-w-[60rem] flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge size="sm" variant="secondary">
              {index + 1} / {stopCount}
            </Badge>
            <h2 className="text-lg font-semibold tracking-tight text-foreground">{stop.title}</h2>
          </div>
          {stop.summary.trim() !== "" ? (
            <div className="text-sm leading-relaxed text-muted-foreground">
              <GuideProse text={stop.summary} />
            </div>
          ) : null}
        </div>

        {stop.attention !== null ? (
          <Alert variant={ATTENTION_VARIANTS[stop.attention.kind]} controlAlignment="first-line">
            <EyeIcon />
            <AlertTitle>{resolve(ATTENTION_LABELS[stop.attention.kind])}</AlertTitle>
            <AlertDescription>
              <div>
                <GuideProse text={stop.attention.note} />
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {stop.excerpts.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-4">
            <DiffWorkerPoolProvider>
              {stop.excerpts.map((excerpt, excerptIndex) => (
                <GuideExcerpt
                  key={`${excerpt.path}:${excerpt.side}:${excerpt.start}-${excerpt.end}`}
                  excerpt={excerpt}
                  file={files.get(excerpt.path) ?? null}
                  loading={diffLoading}
                  notes={(byExcerpt[excerptIndex] ?? []).map((entry) => ({
                    line: entry.line,
                    markers: entry.markers.map((marker) => ({
                      ...marker,
                      ...(noteBodyByMarker.has(marker.marker)
                        ? { body: noteBodyByMarker.get(marker.marker) }
                        : {}),
                    })),
                  }))}
                  commenting={commenting}
                  loadDiffFiles={loadDiffFiles}
                  onOpenFile={onOpenFile}
                />
              ))}
            </DiffWorkerPoolProvider>
          </div>
        ) : null}
        <GuideNotes notes={unplacedNotes} className="@min-[90rem]/guide:hidden" />

        {otherFiles.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              {stop.excerpts.length > 0 ? gt`Also in this stop` : gt`Files in this stop`}
            </h3>
            <DiffWorkerPoolProvider>
              <ul className="flex flex-col overflow-hidden rounded-xl border border-border/60">
                {otherFiles.map((file) => {
                  const diff = files.get(file.path);
                  const stat = diff === undefined ? null : getDiffLineStat([diff]);
                  const slash = file.path.lastIndexOf("/");
                  const fileName = slash >= 0 ? file.path.slice(slash + 1) : file.path;
                  const dirPath = slash >= 0 ? file.path.slice(0, slash) : null;
                  return (
                    <li key={file.path} className="border-border/60 not-first:border-t">
                      <Collapsible>
                        <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                          <ChevronRightIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90"
                          />
                          <FileIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 truncate font-mono font-medium text-foreground">
                            {fileName}
                          </span>
                          {dirPath !== null ? (
                            <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground/75 @max-[30rem]/guide:hidden">
                              {dirPath}
                            </span>
                          ) : null}
                          {file.note !== undefined && file.note.trim() !== "" ? (
                            <span className="ml-auto min-w-0 truncate text-muted-foreground @max-[38rem]/guide:hidden">
                              <GuideProse text={file.note} plain />
                            </span>
                          ) : null}
                          {stat !== null ? (
                            <PullRequestDiffStat
                              additions={stat.additions}
                              deletions={stat.deletions}
                              className={cn(
                                "shrink-0 font-mono",
                                !(file.note && file.note.trim() !== "") && "ml-auto",
                              )}
                            />
                          ) : null}
                        </CollapsibleTrigger>
                        <CollapsiblePanel animate={false}>
                          {diff !== undefined ? (
                            <GuideFileDiff
                              path={file.path}
                              file={diff}
                              commenting={commenting}
                              loadDiffFiles={loadDiffFiles}
                            />
                          ) : (
                            <p className="px-3 py-2 text-xs text-muted-foreground">
                              {diffLoading
                                ? gt`Loading the diff...`
                                : gt`This file is not in the loaded diff.`}
                            </p>
                          )}
                        </CollapsiblePanel>
                      </Collapsible>
                    </li>
                  );
                })}
              </ul>
            </DiffWorkerPoolProvider>
          </section>
        ) : null}

        {stop.questions.length > 0 || onAsk !== null ? (
          <section className="flex flex-col gap-1.5">
            {stop.questions.length > 0 ? (
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Questions to consider</T>
              </h3>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              {stop.questions.map((question) =>
                onAsk === null ? (
                  <div key={question} className="text-sm text-foreground">
                    <GuideProse text={question} />
                  </div>
                ) : (
                  <button
                    key={question}
                    type="button"
                    onClick={() => onAsk(question)}
                    className="flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-1.5 text-left text-xs text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <MessageCircleQuestionIcon
                      aria-hidden
                      className="size-3.5 h-lh shrink-0 text-muted-foreground"
                    />
                    <span className="sr-only">{gt`Ask an agent: `}</span>
                    <span>
                      <GuideProse text={question} plain />
                    </span>
                  </button>
                ),
              )}
              {onAsk !== null ? (
                <Button size="xs" variant="ghost-muted" onClick={() => onAsk("")}>
                  <MessageCircleQuestionIcon aria-hidden />
                  <T>Ask about this stop</T>
                </Button>
              ) : null}
            </div>
          </section>
        ) : null}

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
          {onMarkFilesViewed && stopPaths.length > 0 ? (
            <Button size="xs" variant="outline" onClick={() => onMarkFilesViewed(stopPaths)}>
              <CheckIcon aria-hidden />
              <T>Mark stop files viewed</T>
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {nextTitle !== null ? (
              <Button
                size="multiline"
                className="max-w-full"
                onClick={() => {
                  if (onMarkFilesViewed && stopPaths.length > 0) onMarkFilesViewed(stopPaths);
                  onStep(1);
                }}
              >
                <span className="min-w-0 break-words">
                  <T>
                    Next: <Var>{nextTitle}</Var>
                  </T>
                </span>
                <ArrowRightIcon aria-hidden />
              </Button>
            ) : onFinish !== null ? (
              <Button
                onClick={() => {
                  if (onMarkFilesViewed && stopPaths.length > 0) onMarkFilesViewed(stopPaths);
                  onFinish();
                }}
              >
                <MessageSquareIcon aria-hidden />
                <T>Finish review</T>
              </Button>
            ) : null}
          </div>
        </footer>
      </article>
      {hasNotes ? (
        <aside className="hidden @min-[90rem]/guide:block @min-[90rem]/guide:sticky @min-[90rem]/guide:top-4 @min-[90rem]/guide:self-start">
          <GuideNotes notes={unplacedNotes} />
        </aside>
      ) : null}
    </div>
  );
}
