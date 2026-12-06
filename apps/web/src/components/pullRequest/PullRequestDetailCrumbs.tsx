import type { PullRequestState, ScopedThreadRef } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { T, useGT, select } from "gt-react";
import { ArrowLeftIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openOnHostLabel, showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";
import { PullRequestStateGlyph } from "./pullRequestPresentation";

import { changeRequestTermKind } from "./changeRequestTerm";

interface CrumbsPullRequest {
  readonly url: string;
  readonly provider: string;
  readonly number: number;
  readonly repository: string;
  readonly title: string;
  readonly state?: PullRequestState;
  readonly isDraft?: boolean;
}

const openNumberContextMenu = (event: ReactMouseEvent, detail: CrumbsPullRequest): void => {
  event.preventDefault();
  event.stopPropagation();
  void showPullRequestLinkContextMenu({
    url: detail.url,
    openLabel: openOnHostLabel(sourceControlClients.get(detail.provider)),
    position: { x: event.clientX, y: event.clientY },
    source: contextMenuSourceOf(event),
  });
};

function BackButton({ onBack, focusable }: { onBack: () => void; focusable: boolean }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          {...(focusable ? {} : { tabIndex: -1 })}
          onClick={onBack}
          className="-ml-1.5"
          aria-label={gt`Back to this thread's pull requests`}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
        </Button>
      }
      label={
        <>
          <T>Back to pull requests</T>
        </>
      }
    />
  );
}

function NumberLink({
  detail,
  threadRef,
  toneClassName,
  openOnHostText,
  focusable,
}: {
  detail: CrumbsPullRequest;
  threadRef: ScopedThreadRef | null;
  toneClassName: string;
  openOnHostText: string;
  focusable: boolean;
}) {
  const gt = useGT();
  const openLink = useOpenLink(threadRef);
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          {...(focusable ? {} : { tabIndex: -1 })}
          onClick={(event) => void openLink(detail.url, { event }).catch(console.error)}
          onAuxClick={(event) => {
            if (event.button === 1) void openLink(detail.url, { event }).catch(console.error);
          }}
          onContextMenu={(event) => openNumberContextMenu(event, detail)}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium underline-offset-2 hover:underline",
            toneClassName,
          )}
          aria-label={gt`Open ${select(
            {
              term: changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest),
            },
            {
              mr: "merge request",
              cr: "change request",
              other: "pull request",
            },
          )} #${{ number: detail.number }} on host`}
        >
          #{detail.number}
          <ExternalLinkIcon aria-hidden className="size-2.5" />
        </button>
      }
      label={openOnHostText}
    />
  );
}

/**
 * The repository and number above the title, swapped for the number and title once the reader has
 * scrolled the title away.
 */
export function PullRequestDetailCrumbs({
  detail,
  threadRef,
  toneClassName,
  condensed,
  repositoryUrl,
  openOnHostText,
  diffStat,
  onBack,
}: {
  detail: CrumbsPullRequest | null;
  threadRef: ScopedThreadRef | null;
  toneClassName: string | null;
  condensed: boolean;
  repositoryUrl: string | null;
  openOnHostText: string;
  diffStat?: ReactNode;
  onBack: (() => void) | undefined;
}) {
  const gt = useGT();
  const openLink = useOpenLink(threadRef);
  const ready = detail !== null && toneClassName !== null;
  return (
    <div className="flex h-10 min-w-0 items-center gap-1.5 overflow-hidden pl-4 text-xs text-muted-foreground">
      {ready ? (
        <>
          {onBack ? <BackButton onBack={onBack} focusable /> : null}
          <SharedTooltipTrigger
            render={
              repositoryUrl ? (
                <button
                  type="button"
                  onClick={(event) => void openLink(repositoryUrl, { event }).catch(console.error)}
                  onAuxClick={(event) => {
                    if (event.button === 1)
                      void openLink(repositoryUrl, { event }).catch(console.error);
                  }}
                  className="shrink-0 cursor-pointer truncate text-left font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline @max-[26rem]/pr-header:hidden"
                >
                  {detail.repository}
                </button>
              ) : (
                <span className="shrink-0 truncate font-medium text-muted-foreground @max-[26rem]/pr-header:hidden">
                  {detail.repository}
                </span>
              )
            }
            label={
              repositoryUrl
                ? gt`Open ${{ repository: detail.repository }} repository`
                : detail.repository
            }
          />
          <NumberLink
            detail={detail}
            threadRef={threadRef}
            toneClassName={toneClassName}
            openOnHostText={openOnHostText}
            focusable
          />
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 opacity-50" />
          {detail.state !== undefined ? (
            <PullRequestStateGlyph
              state={detail.state}
              isDraft={detail.isDraft === true}
              className="size-3.5"
            />
          ) : null}
          <SharedTooltipTrigger
            render={
              <span
                data-workspace-scroll-swap={condensed ? "condensed" : undefined}
                className="min-w-0 truncate font-medium text-foreground"
              >
                {detail.title}
              </span>
            }
            label={detail.title}
          />
          {diffStat ? (
            <span className="shrink-0 @max-[32rem]/pr-header:hidden">{diffStat}</span>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
