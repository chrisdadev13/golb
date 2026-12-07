import type { PullRequestCommit } from "@t3tools/contracts";
import { CheckIcon, CopyIcon, FileDiffIcon, GitCommitHorizontalIcon } from "lucide-react";
import { msg, part, plural, T, useGT, Var } from "gt-react";
import { useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { PullRequestActorAvatar, PullRequestDiffStat } from "./pullRequestPresentation";

export function PullRequestCommitsSection({
  commits,
  headSha,
  selectedCommitOid,
  onSelectCommit,
}: {
  readonly commits: ReadonlyArray<PullRequestCommit>;
  readonly headSha: string | undefined;
  readonly selectedCommitOid: string | null;
  readonly onSelectCommit: (oid: string | null) => void;
}) {
  const gt = useGT();
  const [copiedOid, setCopiedOid] = useState<string | null>(null);

  const orderedCommits = commits.toSorted(
    (left, right) => Date.parse(right.committedDate) - Date.parse(left.committedDate),
  );

  const copySha = (oid: string) => {
    void writeTextToClipboard(oid, {
      target: "commit SHA",
      unavailableMessage: msg("Clipboard API is unavailable while copying commit SHA."),
      failureMessage: msg("Failed to copy commit SHA to the clipboard."),
    })
      .then(() => {
        setCopiedOid(oid);
        setTimeout(() => {
          setCopiedOid((current) => (current === oid ? null : current));
        }, 1600);
      })
      .catch(() => {
        toastManager.add({ type: "error", title: m(msg("Failed to copy commit SHA")) });
      });
  };

  if (orderedCommits.length === 0) {
    return (
      <p className="py-3 text-xs text-muted-foreground">
        <T>No commits reported for this pull request.</T>
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {selectedCommitOid !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/30 bg-info/8 px-3 py-2 text-xs">
          <span className="text-foreground">
            <T>
              Filtering changes to commit{" "}
              <code className="font-mono font-medium">
                <Var>{selectedCommitOid.slice(0, 7)}</Var>
              </code>
              .
            </T>
          </span>
          <Button size="xs" variant="outline" onClick={() => onSelectCommit(null)}>
            <T>Show all commits</T>
          </Button>
        </div>
      ) : null}

      <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card/30">
        {orderedCommits.map((commit, index) => {
          const isCurrent =
            (headSha !== undefined && commit.oid === headSha) ||
            (headSha === undefined && index === 0);
          const isSelected = selectedCommitOid === commit.oid;
          const author = commit.authors?.[0] ?? null;
          const authorName = author?.name ?? author?.login ?? null;
          const shortSha = commit.oid.slice(0, 7);

          return (
            <li
              key={commit.oid}
              className={cn(
                "group flex items-start gap-3 px-3.5 py-2.5 transition-colors",
                isSelected ? "bg-accent/65" : "hover:bg-accent/35",
              )}
            >
              <div className="mt-0.5 shrink-0">
                {author !== null ? (
                  <PullRequestActorAvatar actor={author} className="size-6 bg-muted text-3xs" />
                ) : (
                  <span className="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <GitCommitHorizontalIcon aria-hidden className="size-3.5" />
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => onSelectCommit(isSelected ? null : commit.oid)}
                className="min-w-0 flex-1 cursor-pointer text-left outline-none focus-visible:underline"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium text-foreground group-hover:text-primary">
                    {commit.messageHeadline || gt`Untitled commit`}
                  </span>
                  {isCurrent ? (
                    <Badge size="sm" variant="success">
                      <T>Current</T>
                    </Badge>
                  ) : null}
                  {isSelected ? (
                    <Badge size="sm" variant="info">
                      <T>Filtered</T>
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                  <RelativeTime timestamp={commit.committedDate} />
                  {authorName ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate">{authorName}</span>
                    </>
                  ) : null}
                  {commit.changedFiles !== undefined ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="tabular-nums">
                        {gt`${plural(
                          { count: commit.changedFiles },
                          {
                            one: part`${{ count: commit.changedFiles }} file`,
                            other: part`${{ count: commit.changedFiles }} files`,
                          },
                        )}`}
                      </span>
                    </>
                  ) : null}
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-2 self-center">
                {commit.additions !== undefined && commit.deletions !== undefined ? (
                  <PullRequestDiffStat
                    additions={commit.additions}
                    deletions={commit.deletions}
                    className="hidden font-mono text-2xs sm:inline-flex"
                  />
                ) : null}
                <div className="flex items-center gap-0.5">
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        aria-label={gt`Copy commit SHA ${{ sha: shortSha }}`}
                        onClick={() => copySha(commit.oid)}
                      />
                    }
                    label={copiedOid === commit.oid ? gt`Copied` : gt`Copy ${{ sha: shortSha }}`}
                  >
                    <code className="font-mono text-2xs">{shortSha}</code>
                    {copiedOid === commit.oid ? (
                      <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                    ) : (
                      <CopyIcon aria-hidden className="size-3" />
                    )}
                  </SharedTooltipTrigger>
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant={isSelected ? "secondary" : "ghost-muted"}
                        aria-label={
                          isSelected
                            ? gt`Show all commits`
                            : gt`Inspect diff for ${{ sha: shortSha }}`
                        }
                        onClick={() => onSelectCommit(isSelected ? null : commit.oid)}
                      />
                    }
                    label={isSelected ? gt`Show all commits` : gt`View commit diff`}
                  >
                    <FileDiffIcon aria-hidden className="size-3.5" />
                  </SharedTooltipTrigger>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
