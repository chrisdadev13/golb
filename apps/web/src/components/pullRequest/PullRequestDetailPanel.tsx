import {
  parsePullRequestAnchor,
  pullRequestLinkCommit,
  resolvePullRequestReviewAnchor,
  type PullRequestAnchor,
} from "@t3tools/shared/pullRequestAnchor";
import { normalizeThreadPullRequestKey } from "@t3tools/client-runtime/thread-pull-requests";
import { useAtomValue } from "@effect/atom-react";
import { usePullRequestStack } from "~/state/usePullRequestStack";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type PullRequestAction,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestListEntry,
  type PullRequestUpdateMethod,
  type PullRequestRef,
  type PullRequestReviewGuideStop,
  type PullRequestSummary,
  resolveEnvironmentMachineKind,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  Link2Icon,
  MessageSquareIcon,
  PanelRightIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { lazy, Suspense, use, useEffect, useEffectEvent, useRef, useState } from "react";
import { msg, T, useGT, useMessages, select, type Msg } from "gt-react";

import { m } from "~/i18n/messages";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { type PullRequestDetailTab, useRightPanelStore } from "~/rightPanelStore";
import * as Schema from "effect/Schema";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  prepareDraftCheckout,
  usePullRequestDefaultMergeMethodResolver,
  writeHandoffToComposer,
} from "./usePullRequestActions";
import { offHeadPullRequestCheckoutToast } from "./pullRequestCheckoutToast";
import { usePreparePullRequestThreadAction } from "~/state/sourceControlActions";
import { useOpenLink } from "~/browser/useOpenLink";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { useProjects, useServerConfigs } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { pullRequestEnvironment, usePullRequestTurnRefresh } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { PullRequestStackMenu } from "./PullRequestStackMenu";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { PullRequestThreadLinks } from "./PullRequestThreadLinks";
import { vcsEnvironment } from "~/state/vcs";
import { useUiStateStore } from "~/uiStateStore";

import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { PullRequestDetailGhost, PullRequestTimelineGhost } from "./PullRequestGhosts";
import { useStableCallback } from "~/hooks/useStableCallback";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  internPullRequestReference,
  pullRequestRefKey,
  usePullRequestDetail,
} from "./usePullRequestDetail";
import { PullRequestActionsMenu } from "./PullRequestActionsMenu";
import {
  PullRequestApproveWorkflowsButton,
  PullRequestPrimaryAction,
  PullRequestResolveConflictsButton,
} from "./PullRequestDetailActions";
import { PullRequestActivityUnavailableState } from "./PullRequestActivityUnavailableState";
import { SourceControlAppAccessNotice } from "../SourceControlAppAccessNotice";
import { DiffPanelLoadingState } from "../DiffPanelShell";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";
import type { PullRequestAgentSelectionInput } from "./PullRequestCodeTab";
import { openOnHostLabel } from "./pullRequestLinkContextMenu";
import { PullRequestMarkdownContext } from "./PullRequestMarkdown";
import { pullRequestMarkdownExtensions } from "./pullRequestMarkdown.logic";
import { PullRequestComposer } from "./PullRequestComposer";
import { PullRequestSummaryTab, type PullRequestContextSubTab } from "./PullRequestSummaryTab";
import { PullRequestTimelineTab } from "./PullRequestTimelineTab";
import { PullRequestStatusBar } from "./PullRequestStatusBar";
import { PullRequestReviewNavigator, type ReviewNavigatorTab } from "./PullRequestReviewNavigator";
import { useInlineActionConfirm } from "./useInlineActionConfirm";
import { usePullRequestFilesViewed } from "./usePullRequestFilesViewed";
import {
  buildAddSelectionToAgentHandoff,
  buildAskAboutGuideStopHandoff,
  buildAskAboutPullRequestHandoff,
  buildExplainPullRequestHandoff,
  buildFixFindingHandoff,
  buildFixFindingsHandoff,
  buildPullRequestCommentContext,
  buildPullRequestContext,
  buildResolveConflictsPrompt,
  latestPullRequestReviewOutcomes,
  isPullRequestNotFound,
  isStackedPullRequestBase,
  pullRequestActionNeedsHostRefresh,
  pullRequestTimelineEventMatches,
  buildPullRequestTimeline,
  pullRequestFindingKey,
  pullRequestHandoffLabels,
  PULL_REQUEST_MERGE_METHOD_LABELS,
  checkoutFailureDescription,
  mergeHeadPin,
  seenPullRequestHead,
  readableFailure,
  pullRequestReferenceHostTarget,
  resolvePullRequestReferenceHost,
  resolvePullRequestPrimaryControl,
  allowedPullRequestMergeMethods,
  allowsSinglePullRequestMerge,
  canDeletePullRequestBranch,
  isPullRequestConflicting,
  resolvePullRequestMergeMethod,
  type PullRequestChatSubject,
  type PullRequestFinding,
  shouldRefreshPullRequestActivity,
} from "./pullRequestDetail.logic";
import { resolvePickableEnvironments } from "./pullRequestProjectAssignment.logic";
import { pullRequestChecksState, resolvePullRequestState } from "./pullRequestPresentation";
import { resolveFilterOptions } from "./pullRequestListOptions";
import { PullRequestGuideTab } from "./PullRequestGuideTab";
import {
  guideProgressKey,
  guideRunKey,
  useGuideProgress,
  useGuideRunStore,
} from "./guide/guideRunStore";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";

import { changeRequestTermKind, type ChangeRequestTermKind } from "./changeRequestTerm";

const actionFailureLabels = (term: ChangeRequestTermKind): Record<PullRequestAction, string> => ({
  merge: m(
    msg`Could not merge this ${select(
      { term },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )}`,
  ),
  ready: m(msg("Could not mark this ready for review")),
  draft: m(msg("Could not convert this to a draft")),
  close: m(
    msg`Could not close this ${select(
      { term },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )}`,
  ),
  reopen: m(
    msg`Could not reopen this ${select(
      { term },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )}`,
  ),
  "update-branch": m(msg("Could not update this branch")),
  "enable-auto-merge": m(msg("Could not turn on auto-merge")),
  "disable-auto-merge": m(msg("Could not turn off auto-merge")),
  revert: m(
    msg`Could not open a revert ${select(
      { term },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )}`,
  ),
  "delete-branch": m(msg("Could not delete this branch")),
  "approve-workflows": m(msg("Could not approve workflows")),
});

const actionFailureHints = (term: ChangeRequestTermKind): Record<PullRequestAction, string> => ({
  merge: m(
    msg(
      "The host refused the merge. Check that you have write access, that the checks it requires have passed, and that the branch is not conflicting.",
    ),
  ),
  ready: m(msg("The host refused it. Check that you have write access to this repository.")),
  draft: m(msg("The host refused it. Check that you have write access to this repository.")),
  close: m(msg("The host refused it. Check that you have write access, or that you opened it.")),
  reopen: m(
    msg("The host refused it. Check that you have write access, and that the branch still exists."),
  ),
  "update-branch": m(
    msg(
      "The host refused it. Check that you have write access to the branch (a fork branch also needs its author to allow edits from maintainers), and that it does not conflict with the base.",
    ),
  ),
  "enable-auto-merge": m(
    msg(
      "The host refused it. Check that this repository allows auto-merge, that you have write access, and that there is something left for it to wait on.",
    ),
  ),
  "disable-auto-merge": m(
    msg(
      "The host refused it. Check that you have write access, and that the merge has not already happened.",
    ),
  ),
  revert: m(
    msg`The host refused it. Check that you have write access and that this ${select(
      { term },
      {
        mr: "merge request",
        cr: "change request",
        other: "pull request",
      },
    )} was merged on the host.`,
  ),
  "delete-branch": m(
    msg(
      "The host refused it. Check that you have write access to the source repository and that the branch has not moved since this page loaded.",
    ),
  ),
  "approve-workflows": m(
    msg(
      "The host refused it. Check that you have Actions write access and that these workflow runs are still awaiting approval.",
    ),
  ),
});

const AUTO_MERGE_LABELS: Record<PullRequestMergeMethod, string> = {
  merge: msg("Auto-merge (merge)"),
  squash: msg("Auto-merge (squash and merge)"),
  rebase: msg("Auto-merge (rebase and merge)"),
  "fast-forward": msg("Auto-merge (fast-forward merge)"),
};

const UPDATE_BRANCH_REBASE_FAILURE_HINT = msg(
  "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.",
);

const TABS: ReadonlyArray<{ value: PullRequestDetailTab; label: string | Msg }> = [
  { value: "summary", label: msg({ context: "pull request tab" })`Overview` },
  { value: "guide", label: msg({ context: "pull request tab" })`Guide` },
  { value: "timeline", label: msg({ context: "pull request tab" })`Timeline` },
  { value: "code", label: msg({ context: "pull request tab" })`Diff` },
];

// Defer the diff viewer's worker pool until Code is approached.
const loadCodeTab = () => import("./PullRequestCodeTab");
const PullRequestCodeTab = lazy(loadCodeTab);

function resolvePullRequestReference(
  requestedReference: PullRequestRef,
  repositoryIdentity: Parameters<typeof resolvePullRequestReferenceHost>[1],
  supportsThreadPullRequests: boolean,
): PullRequestRef {
  return supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(requestedReference, repositoryIdentity)
    : {
        projectId: requestedReference.projectId,
        repository: requestedReference.repository,
        number: requestedReference.number,
      };
}

// Takes the fields, not the detail: the detail is rebuilt whenever any of its queries changes
// state, and a new context value re-renders every markdown block in the panel.
function pullRequestMarkdownContext(
  provider: string | null,
  url: string | null,
  repository: string | null,
  threadRef: ScopedThreadRef | null,
) {
  return {
    extensions: pullRequestMarkdownExtensions(
      provider === null || url === null ? null : { provider, url },
    ),
    lineBreaks: sourceControlClients.find(provider ?? "")?.hardLineBreaks ?? false,
    threadRef,
    repository,
  };
}

function pullRequestStackReference(
  detail: Pick<PullRequestDetail, "url" | "capabilities"> | null,
  reference: PullRequestRef,
  supportsThreadPullRequests: boolean,
) {
  return detail === null || detail.capabilities.stacks !== true || !supportsThreadPullRequests
    ? null
    : {
        ...reference,
        host: reference.host ?? sourceControlClients.parseChangeRequestUrl(detail.url)?.link.host,
      };
}

function linkedTab(anchor: PullRequestAnchor | null): PullRequestDetailTab | null {
  switch (anchor?.kind) {
    case "code":
    case "diff":
      return "code";
    case "commits":
    case "timeline":
      return "timeline";
    case "checks":
    case "summary":
      return "summary";
    default:
      return null;
  }
}

const NOOP_SCROLLER_REF = () => {};
const NullableBooleanSchema = Schema.NullOr(Schema.Boolean);

export function PullRequestDetailPanel({
  environmentId,
  shortcutsEnabled,
  getShortcutContext,
  threadRef = null,
  reference: requestedReference,
  listEntry = null,
  refreshToken: forcedRefreshToken = 0,
  tabOnPage = false,
  onActed,
  onClose,
  context = "page",
  composerDraftTarget,
  onBack,
  onSelectPullRequest,
  onGuideShown,
  maximized = false,
  onRequestMaximize,
  revealUrl,
  onRevealSettled,
  initialTab = "summary",
  onTabChange,
}: {
  environmentId: EnvironmentId;
  shortcutsEnabled: boolean;
  getShortcutContext: () => ShortcutMatchContext;
  onSelectPullRequest?: ((reference: PullRequestRef) => void) | undefined;
  threadRef?: ScopedThreadRef | null;
  reference: PullRequestRef;
  listEntry?: PullRequestListEntry | null;
  refreshToken?: number;
  /**
   * The pull requests page's panel: its tab lives in the guide run store, where a review guide
   * notification can switch it.
   */
  tabOnPage?: boolean;
  onActed?: (
    action?: PullRequestAction,
    phase?: "sent" | "done" | "failed",
    reply?: PullRequestSummary,
  ) => void;
  onClose?: () => void;
  context?: "page" | "thread";
  composerDraftTarget?: ScopedThreadRef | DraftId;
  onBack?: (() => void) | undefined;
  onGuideShown?: (() => void) | undefined;
  maximized?: boolean;
  onRequestMaximize?: (() => void) | undefined;
  /** A clicked link into this pull request, waiting to be shown. */
  revealUrl?: string | undefined;
  /** Reports the link it was given shown or missing, so a newer link stays pending. */
  onRevealSettled?: ((revealUrl: string) => void) | undefined;
  initialTab?: PullRequestDetailTab;
  onTabChange?: ((tab: PullRequestDetailTab) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const environmentConfigs = useServerConfigs();
  const projects = useProjects();
  const project = projects.find(
    (project) =>
      project.id === requestedReference.projectId && project.environmentId === environmentId,
  );
  const repositoryIdentity = project?.repositoryIdentity;
  const supportsThreadPullRequests = environmentConfigs.get(environmentId) !== undefined;
  const reference = internPullRequestReference(
    resolvePullRequestReference(requestedReference, repositoryIdentity, supportsThreadPullRequests),
  );
  const referenceHost = pullRequestReferenceHostTarget(reference, repositoryIdentity);
  const unavailableHostUrl = referenceHost.url;
  const matchingListEntry =
    listEntry?.projectId === reference.projectId &&
    listEntry.repository.toLowerCase() === reference.repository.toLowerCase() &&
    (reference.host === undefined ||
      listEntry.host.toLowerCase() === reference.host.toLowerCase()) &&
    listEntry.number === reference.number
      ? listEntry
      : null;
  const linkedReference = sourceControlClients.parseChangeRequestUrl(
    matchingListEntry?.url ?? unavailableHostUrl ?? "",
  )?.link;
  useEnvironmentQuery(
    context === "page" &&
      supportsThreadPullRequests &&
      linkedReference &&
      (reference.host === undefined ||
        reference.host.toLowerCase() === linkedReference.host.toLowerCase())
      ? pullRequestEnvironment.linkedThreads({
          environmentId,
          input: { ...reference, ...normalizeThreadPullRequestKey(linkedReference) },
        })
      : null,
  );
  useEnvironmentQuery(pullRequestEnvironment.changeBreakdown({ environmentId, input: reference }));
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const [openReviewRequest, setOpenReviewRequest] = useState(0);
  const {
    canWriteSourceControl,
    detailQuery,
    activityQuery,
    activity,
    sharedSummary,
    coreDetail,
    detail,
    observedAt,
  } = usePullRequestDetail(environmentId, reference, matchingListEntry);
  const revealAnchor = parsePullRequestAnchor(revealUrl);
  const [selectedTab, setTab] = useState<PullRequestDetailTab>(
    () => linkedTab(revealAnchor) ?? initialTab,
  );
  const reviewGuidesEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.reviewGuidesEnabled,
  );
  const guideKey = guideRunKey(environmentId, reference);
  // Derived after the query hooks so React Compiler caches closures keyed on it.
  const pullRequestKey = pullRequestRefKey(reference);
  const tabScopeKey = `${environmentId}:${pullRequestKey}`;
  const pageTab = useGuideRunStore((state) =>
    tabOnPage ? (state.pageDetailTabs[guideKey] ?? null) : null,
  );
  const requestedTab = tabOnPage ? (pageTab ?? initialTab) : selectedTab;
  const codeTabAvailable = detail === null || detail.capabilities.diff;
  const isTabAvailable = (value: PullRequestDetailTab) =>
    (value !== "code" || codeTabAvailable) && (value !== "guide" || reviewGuidesEnabled);
  // An unavailable tab falls back without overwriting the saved selection.
  const tab = isTabAvailable(requestedTab) ? requestedTab : "summary";
  const selectTab = (next: PullRequestDetailTab) => {
    if (tabOnPage) useGuideRunStore.getState().showPageDetailTab(guideKey, next);
    else setTab(next);
    if (next === "code") onRequestMaximize?.();
    onTabChange?.(next);
  };
  const [contextTabState, setContextTabState] = useState<{
    readonly pullRequestKey: string;
    readonly tab: PullRequestContextSubTab;
  }>(() => ({ pullRequestKey, tab: "description" }));
  const contextTab: PullRequestContextSubTab =
    contextTabState.pullRequestKey === pullRequestKey ? contextTabState.tab : "description";
  const setContextTab = (next: PullRequestContextSubTab) => {
    setContextTabState({ pullRequestKey, tab: next });
  };
  const [storedNavigatorOpen, setNavigatorOpen] = useLocalStorage(
    "t3code.pullRequestReviewNavigatorOpen",
    null,
    NullableBooleanSchema,
  );
  const primaryInlineConfirm = useInlineActionConfirm(pullRequestKey);
  const navigatorOpen = storedNavigatorOpen ?? false;
  const [navigatorTab, setNavigatorTab] = useState<ReviewNavigatorTab>("files");
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [floatingStatusVisible, setFloatingStatusVisible] = useState(false);
  const canvasScrollerRef = useRef<HTMLDivElement | null>(null);
  const openLink = useOpenLink(threadRef);
  const [codeCommitScope, setCodeCommitScope] = useState<{
    readonly pullRequestKey: string;
    readonly oid: string | null;
  }>(() => ({ pullRequestKey, oid: pullRequestLinkCommit(revealUrl) }));
  const selectedCodeCommitOid =
    codeCommitScope.pullRequestKey === pullRequestKey ? codeCommitScope.oid : null;
  const selectCodeCommit = (oid: string | null) => {
    setCodeCommitScope({ pullRequestKey, oid });
  };
  const scrollToTop = () => {
    canvasScrollerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };
  const scrollToChanges = () => {
    const target = canvasScrollerRef.current?.querySelector<HTMLElement>(
      "[data-pr-changes-header]",
    );
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const openCommit = (oid: string | null) => {
    selectCodeCommit(oid);
    if (tab === "guide") selectTab("code");
    if (oid !== null) scrollToChanges();
  };
  const [codeRevealRequest, setCodeRevealRequest] = useState<{
    readonly path: string;
    readonly nonce: number;
  } | null>(null);
  const openFileInCode = (path: string) => {
    selectCodeCommit(null);
    setActiveFilePath(path);
    setCodeRevealRequest((previous) => ({ path, nonce: (previous?.nonce ?? 0) + 1 }));
    void loadCodeTab();
    if (tab === "guide") selectTab("code");
  };
  // Cached activity can predate a linked comment, so a miss waits for one host read. `after` is
  // when that read's invalidation finished; null while it runs.
  const revealHostRead = useRef<{ readonly url: string; readonly after: number | null } | null>(
    null,
  );
  const settleReveal = (url: string) => {
    revealHostRead.current = null;
    onRevealSettled?.(url);
  };
  const followLink = useEffectEvent(() => {
    if (revealUrl === undefined) return;
    const next = linkedTab(revealAnchor);
    if (next === null) return settleReveal(revealUrl);
    if (next === "code") {
      selectCodeCommit(pullRequestLinkCommit(revealUrl));
      void loadCodeTab();
    } else if (revealAnchor?.kind === "commits") {
      setContextTab("commits");
    } else if (revealAnchor?.kind === "timeline") {
      setContextTab("timeline");
    } else if (revealAnchor?.kind === "summary") {
      setContextTab("description");
    }
    selectTab(next);
    // These name a tab, not a place in it.
    if (revealAnchor?.kind === "code" || revealAnchor?.kind === "commits") settleReveal(revealUrl);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clicked link lives in the panel store and selects its tab even when the panel is already mounted
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- link navigation selects the PR tab and commit scope
    followLink();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each clicked link is a navigation request
  }, [revealUrl]);
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const setLastSelectedMergeMethod = useUiStateStore((state) => state.setPullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    reference.projectId,
  );
  const projectDefaultMergeMethod = resolveProjectDefaultMergeMethod();
  const [mergeMethodSelection, setMergeMethodSelection] = useState<{
    readonly pullRequestKey: string;
    readonly method: PullRequestMergeMethod;
  } | null>(null);
  const setMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethodSelection({ pullRequestKey, method });
  };
  const [handoff, setHandoff] = useState<string | null>(null);
  const turnRefresh = usePullRequestTurnRefresh(environmentId);
  const handoffSummary = detail ?? sharedSummary;
  const terminology = sourceControlClients.get(
    handoffSummary?.provider ?? listEntry?.provider ?? referenceHost.provider,
  ).changeRequest;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { copyToClipboard: copyReference } = useCopyToClipboard<string>({
    target: {
      target: `${terminology.singular} reference`,
      unavailableMessage: msg`Clipboard API is unavailable while copying ${select(
        { term: changeRequestTermKind(terminology) },
        {
          mr: "merge request",
          cr: "change request",
          other: "pull request",
        },
      )} reference.`,
      failureMessage: msg`Failed to copy ${select(
        { term: changeRequestTermKind(terminology) },
        {
          mr: "merge request",
          cr: "change request",
          other: "pull request",
        },
      )} reference to the clipboard.`,
    },
    onError: (error, failureTitle) =>
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: error.message,
      }),
  });
  const backgroundThread = use(BackgroundThreadContext);
  const copyFromShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !shortcutsEnabled ||
      backgroundThread ||
      event.defaultPrevented ||
      isCommandPaletteOpen() ||
      (event.target instanceof Element && event.target.closest("[data-keybinding-capture]"))
    )
      return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (command !== "pullRequest.copyNumber") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat)
      copyReference(
        `#${reference.number}`,
        m(
          msg`Failed to copy ${select(
            { term: changeRequestTermKind(terminology) },
            {
              mr: "MR",
              cr: "change request",
              other: "PR",
            },
          )} number`,
        ),
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown capture listener for the copy-number shortcut
  useEffect(() => {
    if (!shortcutsEnabled || backgroundThread) return;
    const onKeyDown = (event: KeyboardEvent) => copyFromShortcut(event);
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [backgroundThread, shortcutsEnabled]);
  const autoMergeKey = `${pullRequestKey}:${detail?.autoMergeMethod ?? ""}`;
  const [seenAutoMergeKey, setSeenAutoMergeKey] = useState<string | null>(null);
  if (seenAutoMergeKey !== autoMergeKey) {
    setSeenAutoMergeKey(autoMergeKey);
    if (detail?.autoMergeMethod !== undefined) setMergeMethod(detail.autoMergeMethod);
  }
  const hostClient = sourceControlClients.get(detail?.provider);
  const openOnHostText = openOnHostLabel(hostClient, resolve);
  const markdownContext = pullRequestMarkdownContext(
    detail?.provider ?? null,
    detail?.url ?? null,
    detail?.repository ?? null,
    threadRef,
  );
  const branchRefsQuery = useEnvironmentQuery(
    detail === null
      ? null
      : vcsEnvironment.listRefs({
          environmentId,
          input: {
            cwd: detail.workspaceRoot,
            includeMatchingRemoteRefs: true,
            limit: 2,
          },
        }),
  );
  const isStackedPullRequest =
    detail !== null &&
    isStackedPullRequestBase(detail.baseBranch, branchRefsQuery.data?.refs ?? []);
  const stackReference = pullRequestStackReference(detail, reference, supportsThreadPullRequests);
  const nativeStackQuery = usePullRequestStack(environmentId, stackReference);
  const nativeStack = nativeStackQuery.data;
  const supportsStackActions =
    supportsThreadPullRequests &&
    detail?.capabilities.stacks === true &&
    detail.capabilities.stackActions === true;
  const canMergeSinglePullRequest = allowsSinglePullRequestMerge({
    supportsStackActions,
    hasStack: nativeStack !== null,
    stackPending: !nativeStackQuery.isFresh,
    stackError: nativeStackQuery.error,
  });
  const stackOwnsMerge = supportsStackActions && nativeStack !== null;
  const stackAutoMerge = supportsStackActions && detail?.capabilities.stackAutoMerge === true;
  const mergeBlockedReason = canMergeSinglePullRequest
    ? null
    : nativeStackQuery.error
      ? gt`Couldn't check stack membership`
      : gt`Checking stack membership…`;
  const activityPending = activityQuery.isPending && activity === null;
  const activityError = activity === null ? activityQuery.error : null;
  // Reads only the refresh functions: the query views are new whenever a read starts or settles,
  // and this goes to every comment's reaction bar and resolve button.
  const { refresh: refreshDetailQuery } = detailQuery;
  const { refresh: refreshActivityQuery } = activityQuery;
  const { refresh: refreshNativeStack } = nativeStackQuery;
  const refreshDetail = () => {
    refreshDetailQuery();
    refreshActivityQuery();
    refreshNativeStack();
  };
  const [refreshToken, setRefreshToken] = useState(0);
  const seenHeadKey = `${environmentId}:${pullRequestKey}`;
  const [storedSeenHead, setSeenHead] = useState<ReturnType<typeof seenPullRequestHead> | null>(
    null,
  );
  // A stored answer paints first, so only a settled read counts as shown.
  const seenHead = seenPullRequestHead(
    storedSeenHead,
    seenHeadKey,
    detailQuery.isPending ? undefined : detail?.headSha,
  );
  if (seenHead !== storedSeenHead) setSeenHead(seenHead);
  const shownHeadSha = seenHead.sha ?? detail?.headSha;
  const unseenHeadSha =
    detail?.state === "open" && detail.headSha !== shownHeadSha ? detail.headSha : undefined;
  const [activityRevision, setActivityRevision] = useState<{
    readonly key: string;
    readonly updatedAt: string;
  } | null>(null);
  const [activityRevalidations, setActivityRevalidations] = useState(0);
  const coreUpdatedAt = coreDetail?.updatedAt ?? null;
  if (
    coreUpdatedAt !== null &&
    (activityRevision?.key !== tabScopeKey || activityRevision.updatedAt !== coreUpdatedAt)
  ) {
    const next = { key: tabScopeKey, updatedAt: coreUpdatedAt };
    if (!shouldRefreshPullRequestActivity(activityRevision, next)) {
      setActivityRevision(next);
    } else if (!activityQuery.isPending) {
      // Interrupting a mutation's activity refresh can leave SWR displaying stale data.
      setActivityRevision(next);
      setActivityRevalidations((count) => count + 1);
      setRefreshToken((token) => token + 1);
    }
  }
  const revalidateActivity = useEffectEvent(() => activityQuery.refresh());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the activity query after commit when render counts a new detail revision
  useEffect(() => {
    if (activityRevalidations > 0) revalidateActivity();
  }, [activityRevalidations]);
  useLiveRefresh(
    () => {
      detailQuery.refresh();
    },
    { key: `pull-request:${environmentId}:${pullRequestKey}` },
  );
  const invalidate = useAtomCommand(pullRequestEnvironment.invalidate, { reportFailure: false });
  const [isInvalidating, setIsInvalidating] = useState(false);
  const refreshing = isInvalidating || detailQuery.isPending;
  /** Resolves whether the host cache was invalidated before the refetch. */
  const refetchFromHost = async () => {
    setIsInvalidating(true);
    // Atom commands settle without throwing, so reset always runs.
    const invalidated = await invalidate({ environmentId, input: { reference } });
    refreshDetail();
    setRefreshToken((token) => token + 1);
    setIsInvalidating(false);
    return invalidated._tag === "Success";
  };
  const refreshFromHost = async () => {
    await refetchFromHost();
  };
  const timelineAnchor =
    revealAnchor?.kind !== "timeline"
      ? null
      : detail === null
        ? revealAnchor.anchor
        : resolvePullRequestReviewAnchor(
            revealAnchor.anchor,
            detail.comments,
            detail.reviewThreads,
          );
  // Loaded activity without the linked item, keyed by load so a refetch is checked again.
  const revealMissedAt =
    timelineAnchor !== null &&
    detail !== null &&
    !activityQuery.isPending &&
    !buildPullRequestTimeline(detail, resolve).some((event) =>
      pullRequestTimelineEventMatches(event, timelineAnchor),
    )
      ? activityQuery.dataUpdatedAt
      : null;
  const revealReadFailed = revealMissedAt !== null && activityQuery.error !== null;
  const readHostForReveal = useEffectEvent(() => {
    if (revealUrl === undefined || revealMissedAt === null) return;
    const read = revealHostRead.current;
    if (read?.url !== revealUrl) {
      const request = { url: revealUrl, after: null };
      revealHostRead.current = request;
      void refetchFromHost().then((invalidated) => {
        if (revealHostRead.current !== request) return;
        // Without an invalidation the refetch could only repeat the cached read.
        if (!invalidated) return settleReveal(request.url);
        revealHostRead.current = { url: request.url, after: Date.now() };
      });
      return;
    }
    // A read that finished before the invalidation cannot show the item is missing. `after` is
    // stamped once the refetch was requested, so a read in that same millisecond is the new one.
    if (read.after !== null && (revealReadFailed || revealMissedAt >= read.after)) {
      settleReveal(revealUrl);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a linked comment missing from cached activity asks the host once before the link settles
  useEffect(() => {
    readHostForReveal();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each load that misses the linked item is checked against the host read
  }, [revealMissedAt, revealReadFailed, revealUrl]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a host read outliving the panel must not settle a later link
  useEffect(
    () => () => {
      revealHostRead.current = null;
    },
    [],
  );
  const refreshFromHostOnRequest = useEffectEvent(() => void refreshFromHost());
  const appliedForcedToken = useRef(forcedRefreshToken);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new forced refresh token invalidates the host cache and refetches
  useEffect(() => {
    if (appliedForcedToken.current === forcedRefreshToken) return;
    appliedForcedToken.current = forcedRefreshToken;
    refreshFromHostOnRequest();
  }, [forcedRefreshToken]);
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, {
    reportFailure: false,
  });
  const postComment = useAtomCommand(pullRequestEnvironment.comment, {
    reportFailure: false,
  });
  const [pendingAction, setPendingAction] = useState<PullRequestAction | null>(null);
  const actionPending = pendingAction !== null;
  const newThread = useNewThreadHandler();
  const { environments } = useEnvironments();
  const pickableEnvironments =
    context === "page"
      ? resolvePickableEnvironments(
          { environmentId, projectId: reference.projectId },
          projects,
          environments.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
            machine: resolveEnvironmentMachineKind(environment.serverConfig),
          })),
        )
      : [];
  const [actingScope, setActingScope] = useState<{
    readonly pullRequestKey: string;
    readonly environmentId: EnvironmentId;
  } | null>(null);
  const chosenEnvironmentId =
    actingScope?.pullRequestKey === pullRequestKey ? actingScope.environmentId : environmentId;
  const acting =
    pickableEnvironments.find((entry) => entry.environmentId === chosenEnvironmentId) ?? null;
  const actingEnvironmentId = acting?.environmentId ?? environmentId;
  const checkoutRoot =
    acting?.workspaceRoot ?? detail?.workspaceRoot ?? project?.workspaceRoot ?? null;
  const canOperateThread = useEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope);
  const prepareThread = usePreparePullRequestThreadAction({
    environmentId: actingEnvironmentId,
    cwd: checkoutRoot,
  });

  const finishAction = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    onActed?.(action, "sent");
    const result = await runAction({
      environmentId,
      input: {
        ...reference,
        action,
        ...mergeHeadPin(action, shownHeadSha),
        ...(method ? { mergeMethod: method } : {}),
        ...(updateMethod ? { updateMethod } : {}),
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      // Azure DevOps provides no strategy availability; explain policy failures after the attempt.
      const failure = squashAtomCommandFailure(result);
      const hint =
        updateMethod === "rebase"
          ? m(UPDATE_BRANCH_REBASE_FAILURE_HINT)
          : actionFailureHints(changeRequestTermKind(terminology))[action];
      toastManager.add({
        type: "error",
        title: actionFailureLabels(changeRequestTermKind(terminology))[action],
        description: readableFailure(failure, hint),
      });
      // A refused merge usually means new commits, so show what the host has now.
      if (action === "merge" || action === "enable-auto-merge") refreshDetail();
      onActed?.(action, "failed");
      return false;
    }
    if (action === "revert") {
      toastManager.add({
        type: "success",
        title: m(
          msg`Revert ${select(
            { term: changeRequestTermKind(terminology) },
            {
              mr: "merge request",
              cr: "change request",
              other: "pull request",
            },
          )} opened`,
        ),
      });
    }
    if (action === "delete-branch") {
      toastManager.add({ type: "success", title: m(msg("Branch deleted")) });
    }
    if (pullRequestActionNeedsHostRefresh(action)) {
      void refreshFromHost();
    } else {
      // The action command already showed the reply in the detail or re-read it.
      activityQuery.refresh();
      nativeStackQuery.refresh();
    }
    onActed?.(action, "done", result.value);
    return true;
  };

  const perform = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    if (!canWriteSourceControl || pendingAction !== null) return false;
    setPendingAction(action);
    return finishAction(action, method, updateMethod);
  };

  const performCommentAction = async (body: string, action: "close" | "reopen") => {
    if (!canWriteSourceControl || pendingAction !== null) return { commentPosted: false };
    setPendingAction(action);
    const commentResult = await postComment({
      environmentId,
      input: { ...reference, body },
    });
    if (commentResult._tag === "Failure") {
      setPendingAction(null);
      toastManager.add({ type: "error", title: m(msg("Could not post the comment")) });
      return { commentPosted: false };
    }
    const actionSucceeded = await finishAction(action);
    // Refresh the posted comment even if the subsequent state change fails.
    if (!actionSucceeded) refreshDetail();
    return { commentPosted: true };
  };

  type ThreadTask = {
    prompt: string;
    reviewComments?: ReadonlyArray<ReviewCommentContext>;
  };

  const attachTarget = composerDraftTarget ?? null;
  const canPrepareWorktree = prepareThread.isAllowed && canOperateThread;
  const canFixFindings = attachTarget !== null || canPrepareWorktree;
  const handoffLabels = pullRequestHandoffLabels(attachTarget !== null, resolve);
  const guideWriter = useReviewGuideWriter({
    environmentId,
    reference,
    title: detail?.title ?? null,
  });
  const guideRun = guideWriter.data?.run;
  const activeGuide = guideWriter.data?.guide ?? null;
  const guideCurrentHeadSha = guideWriter.data?.currentHeadSha ?? null;
  const guideStale =
    activeGuide !== null &&
    guideCurrentHeadSha !== null &&
    guideCurrentHeadSha !== activeGuide.headSha;
  const guideProgress = useGuideProgress(guideProgressKey(guideKey, activeGuide?.headSha ?? ""));
  const filesViewed = usePullRequestFilesViewed({
    environmentId,
    reference,
    enabled: detail?.capabilities.viewedFiles !== undefined,
  });
  const markGuideStopFilesViewed = (paths: ReadonlyArray<string>) => {
    if (!filesViewed.enabled) return;
    for (const path of paths) {
      if (!filesViewed.isViewed(path) || filesViewed.isStale(path)) {
        filesViewed.setViewed(path, true);
      }
    }
  };
  const writeGuide = () => {
    void guideWriter.write();
  };
  const setChangesMode = (mode: "files" | "guided") => {
    if (mode === "guided" && reviewGuidesEnabled) {
      selectTab("guide");
      setNavigatorTab("guide");
    } else {
      selectTab("code");
      if (navigatorTab === "guide") setNavigatorTab("files");
    }
  };
  const selectGuideStopFromNav = (stopIndex: number) => {
    if (activeGuide === null) return;
    const progressKey = guideProgressKey(guideKey, activeGuide.headSha);
    useGuideRunStore.getState().setProgress(progressKey, (current) => ({
      ...current,
      position: stopIndex,
    }));
    selectTab("guide");
  };

  const openThreadWithTask = async (
    projectRef: ReturnType<typeof scopeProjectRef>,
    task: ThreadTask | null,
    opened?: { draftId: DraftId },
  ): Promise<{ draftId: DraftId } | null> => {
    const session =
      opened ??
      (await newThread(projectRef).then(
        (result) => result,
        () => null,
      ));
    if (session === null) return null;
    if (task === null) return session;
    writeHandoffToComposer(session.draftId, task);
    return session;
  };

  const startAsk = async (
    kind: string,
    task: ThreadTask,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail || handoff !== null) return;
    if (attachTarget !== null) {
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: m(msg("Added to the composer")),
        description:
          task.prompt.length > 0
            ? m(msg("The question is in the composer. Read it over, then send."))
            : m(
                msg`The ${select(
                  { term: changeRequestTermKind(terminology) },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )} is in the composer. Type your question, then send.`,
              ),
      });
      return;
    }
    setHandoff(kind);
    const projectRef = scopeProjectRef(actingEnvironmentId, acting?.projectId ?? detail.projectId);
    const opened = await openThreadWithTask(projectRef, task);
    setHandoff(null);
    if (opened !== null && options?.keepGuide === true) {
      const draft = useComposerDraftStore.getState().getDraftSession(opened.draftId);
      if (draft !== null) {
        useRightPanelStore
          .getState()
          .openPullRequest(scopeThreadRef(draft.environmentId, draft.threadId), {
            environmentId,
            projectId: reference.projectId,
            ...(reference.host === undefined ? {} : { host: reference.host }),
            repository: reference.repository,
            number: reference.number,
            url: detail.url,
            detailTab: "guide",
          });
      }
    }
    if (opened === null) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not open a thread")),
        description: m(msg("Try again from the project, or open a thread first.")),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: m(msg("Asked in a thread")),
      description:
        task.prompt.length > 0
          ? m(msg("The question is in the composer. Read it over, then send."))
          : m(
              msg`The ${select(
                { term: changeRequestTermKind(terminology) },
                {
                  mr: "merge request",
                  cr: "change request",
                  other: "pull request",
                },
              )} is in the composer. Type your question, then send.`,
            ),
    });
  };

  const startHandoff = async (
    kind: string,
    task: { prompt: string; reviewComments?: ReadonlyArray<ReviewCommentContext> } | null,
    mode: "worktree" | "local" = "worktree",
  ) => {
    if (!handoffSummary || handoff !== null) return;
    if (attachTarget !== null && task !== null) {
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: m(msg("Added to the composer")),
        description: m(msg("The task is in the composer. Read it over, then send.")),
      });
      return;
    }
    if (checkoutRoot === null) return;
    if (
      !prepareThread.isAllowed ||
      !readEnvironmentScope(actingEnvironmentId, AuthSourceControlWriteScope)
    ) {
      return;
    }
    if (
      mode === "worktree" &&
      !readEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setHandoff(kind);
    const cancel = new AbortController();
    const toastId = toastManager.add({
      type: "loading",
      title: m(
        msg`Preparing the ${select(
          { term: changeRequestTermKind(terminology) },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )} checkout...`,
      ),
      onClose: () => {
        cancel.abort();
      },
    });
    const projectRef = scopeProjectRef(
      actingEnvironmentId,
      acting?.projectId ?? handoffSummary.projectId,
    );
    // Checkout setup requires the thread to exist first.
    const opened = await newThread(projectRef).then(
      (session) => session,
      () => null,
    );
    if (cancel.signal.aborted) {
      setHandoff(null);
      return;
    }
    if (opened === null) {
      setHandoff(null);
      toastManager.update(toastId, {
        type: "error",
        title: m(msg("Could not open a thread for the checkout")),
        description: m(msg("Try again from the project, or open a thread first.")),
      });
      return;
    }
    const checkout = prepareThread.run({
      reference: handoffSummary.url,
      mode,
      threadId: opened.threadId,
    });
    const prepared = await prepareDraftCheckout(
      opened.draftId,
      projectRef,
      mode,
      checkout,
      cancel.signal,
    );
    if (cancel.signal.aborted || prepared._tag === "Cancelled") {
      if (!cancel.signal.aborted) toastManager.close(toastId);
      // Dismissal frees the draft, but the server checkout runs on and a retry would race it.
      void checkout.then(
        () => setHandoff(null),
        () => setHandoff(null),
      );
      return;
    }
    setHandoff(null);
    if (prepared._tag === "Failure") {
      toastManager.update(toastId, {
        type: "error",
        title: m(
          msg`Could not prepare the ${select(
            { term: changeRequestTermKind(terminology) },
            {
              mr: "merge request",
              cr: "change request",
              other: "pull request",
            },
          )} checkout`,
        ),
        description: checkoutFailureDescription(
          isAtomCommandInterrupted(prepared) ? undefined : squashAtomCommandFailure(prepared),
        ),
      });
      return;
    }
    if (task === null) {
      toastManager.update(
        toastId,
        prepared.value.isOnPullRequestHead
          ? {
              type: "success",
              title: mode === "local" ? m(msg("Checked out here")) : m(msg("Checked out")),
              description:
                mode === "local"
                  ? m(
                      msg`This repository is on the ${select(
                        { term: changeRequestTermKind(terminology) },
                        {
                          mr: "merge request",
                          cr: "change request",
                          other: "pull request",
                        },
                      )}'s branch, with a thread open on it.`,
                    )
                  : m(
                      msg`The ${select(
                        { term: changeRequestTermKind(terminology) },
                        {
                          mr: "merge request",
                          cr: "change request",
                          other: "pull request",
                        },
                      )} is in its own worktree, with a thread open on it.`,
                    ),
            }
          : offHeadPullRequestCheckoutToast(terminology),
      );
      return;
    }
    await openThreadWithTask(projectRef, task, opened);
    toastManager.update(
      toastId,
      prepared.value.isOnPullRequestHead
        ? {
            type: "success",
            title: m(msg("Checkout ready")),
            description: m(msg("The task is in the composer. Read it over, then send.")),
          }
        : offHeadPullRequestCheckoutToast(terminology),
    );
  };

  const askAboutPullRequest = () => {
    if (!detail) return;
    void startAsk("ask", {
      ...buildAskAboutPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const explainPullRequest = () => {
    if (!detail) return;
    void startAsk("explain", {
      ...buildExplainPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const askAboutGuideStop = (stop: PullRequestReviewGuideStop, index: number, question: string) => {
    if (!detail) return;
    void startAsk(
      `guide-stop:${index}`,
      buildAskAboutGuideStopHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        stop: {
          index,
          title: stop.title,
          summary: stop.summary,
          attention: stop.attention?.note ?? null,
          excerpts: stop.excerpts,
        },
        question,
      }),
      { keepGuide: true },
    );
  };

  const addSelectionToAgent = (
    selection: PullRequestAgentSelectionInput,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail) return;
    void startAsk(
      `selection:${selection.comment.id}`,
      buildAddSelectionToAgentHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        comment: selection.comment,
        request: selection.request,
      }),
      options,
    );
  };

  /**
   * Brings a remark into the composer beside this panel, with the pull request it belongs to,
   * and nothing else: what to ask about it is the reader's to write. A remark on a line travels
   * as its whole conversation, the way fixing one does.
   */
  const addCommentToChat = (subject: PullRequestChatSubject) => {
    if (!detail || attachTarget === null) return;
    const thread =
      subject.kind === "comment"
        ? detail.reviewThreads.find((candidate) =>
            candidate.comments.some((comment) => comment.id === subject.comment.id),
          )
        : undefined;
    const comment = buildPullRequestCommentContext(
      detail,
      thread === undefined ? subject : { kind: "thread", thread },
    );
    if (comment === null) return;
    const store = useComposerDraftStore.getState();
    const reference = buildPullRequestContext({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
    });
    const hasReference = (store.getComposerDraft(attachTarget)?.reviewComments ?? []).some(
      (existing) => existing.pullRequest?.url === detail.url,
    );
    // The active editor may be answering a provider question rather than editing this draft.
    if (!hasReference) store.addReviewComment(attachTarget, reference, { insertAtCaret: false });
    store.addReviewComment(attachTarget, comment, { insertAtCaret: false });
    toastManager.add({ type: "success", title: m(msg("Added to the composer")) });
  };

  const startCheckout = (mode: "worktree" | "local") => {
    if (!handoffSummary) return;
    void startHandoff(`checkout:${mode}`, null, mode);
  };

  const startFixFinding = (finding: PullRequestFinding) => {
    if (!detail) return;
    void startHandoff(
      pullRequestFindingKey(finding),
      buildFixFindingHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        finding,
        inThisThread: attachTarget !== null,
      }),
    );
  };

  const startFixFindings = () => {
    if (!detail) return;
    void startHandoff(
      "findings",
      buildFixFindingsHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        reviewThreads: detail.reviewThreads,
        comments: detail.comments,
        checks: checksStale ? [] : detail.checks,
        commentsTruncated: detail.commentsTruncated,
        inThisThread: attachTarget !== null,
      }),
    );
  };

  const startResolveConflicts = () => {
    if (!handoffSummary) return;
    void startHandoff("conflicts", {
      prompt: buildResolveConflictsPrompt({
        number: handoffSummary.number,
        url: handoffSummary.url,
        headBranch: handoffSummary.headBranch,
        baseBranch: handoffSummary.baseBranch,
        inThisThread: attachTarget !== null,
      }),
    });
  };

  const selectMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethod(method);
    setLastSelectedMergeMethod(method);
  };
  const selectActingEnvironment = (next: EnvironmentId) =>
    setActingScope({ pullRequestKey, environmentId: next });
  const allowedMergeMethods = allowedPullRequestMergeMethods(detail);
  const currentMergeMethod =
    mergeMethodSelection?.pullRequestKey === pullRequestKey ? mergeMethodSelection.method : null;
  const selectedMergeMethod = resolvePullRequestMergeMethod(
    allowedMergeMethods,
    currentMergeMethod,
    projectDefaultMergeMethod,
    lastSelectedMergeMethod,
  );
  const selectedMergeMethodLabel = resolve(PULL_REQUEST_MERGE_METHOD_LABELS[selectedMergeMethod]);
  const pendingAutoMergeLabel = resolve(AUTO_MERGE_LABELS[selectedMergeMethod]);
  const conflicting = isPullRequestConflicting(detail);
  const autoMergeArmed = detail?.state === "open" && detail.autoMergeEnabled === true;
  const armedMergeMethod = detail?.autoMergeMethod;
  const armedAutoMergeLabel = armedMergeMethod
    ? resolve(AUTO_MERGE_LABELS[armedMergeMethod])
    : gt`Auto-merge`;
  const workflowApprovalsRequired =
    detail?.state === "open" ? (detail.workflowApprovalsRequired ?? 0) : 0;
  const visibleTabs = resolveFilterOptions(
    TABS.filter((item) => isTabAvailable(item.value)),
    resolve,
  );
  const can = (action: PullRequestAction) =>
    detail?.capabilities.actions.includes(action) === true &&
    detail.viewerPermissions.actions.includes(action);
  const detailChecksState = detail ? pullRequestChecksState(detail.checks) : null;
  const latestChecksState =
    sharedSummary?.checksState === undefined ? detailChecksState : sharedSummary.checksState;
  // List rollups can omit workflows awaiting approval. Only refreshed detail can clear those.
  const checksState =
    latestChecksState !== "failing" &&
    detail?.checks.some((check) => check.status === "action-required")
      ? "pending"
      : latestChecksState;
  const checksStale = checksState !== detailChecksState;
  const primaryAction = detail
    ? resolvePullRequestPrimaryControl({
        state: detail.state,
        isDraft: detail.isDraft,
        mergeability: detail.mergeability,
        checksState,
        autoMergeEnabled: detail.autoMergeEnabled,
        hasMergeMethod: allowedMergeMethods.length > 0,
        canMerge: !stackOwnsMerge && can("merge"),
        canMarkReady: can("ready"),
        canEnableAutoMerge: !stackOwnsMerge && can("enable-auto-merge"),
      })
    : null;
  const showsDraftToggle =
    detail?.state === "open" &&
    can(detail.isDraft ? "ready" : "draft") &&
    !(detail.isDraft && primaryAction === "ready");
  const showsAutoMerge =
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    ((autoMergeArmed && can("disable-auto-merge")) ||
      (!autoMergeArmed &&
        primaryAction !== "enable-auto-merge" &&
        !detail.isDraft &&
        !conflicting &&
        can("enable-auto-merge") &&
        allowedMergeMethods.length > 0));
  const showsMergeNow =
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    (primaryAction === "enable-auto-merge" || primaryAction === "auto-merge-armed") &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 0;
  const showsMergeMethods =
    detail?.state === "open" &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 1;
  const statePresentation = detail
    ? resolvePullRequestState({ state: detail.state, isDraft: detail.isDraft }, resolve)
    : null;
  const showsDeleteBranch = detail !== null && canDeletePullRequestBranch(detail);
  const environmentConnected = environments.some(
    (environment) =>
      environment.environmentId === environmentId && environment.connection.phase === "connected",
  );
  const confirmDeleteBranch = async () => {
    if (detail === null) return;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        m(msg`Delete branch ${{ branch: detail.headBranch }}?`),
        m(
          msg`This deletes ${{ branch: detail.headBranch }} from ${{ repository: detail.headRepositoryNameWithOwner ?? detail.repository }}. Local branches and worktrees are not changed.`,
        ),
      ].join("\n"),
      { variant: "destructive" },
    );
    if (confirmed) void perform("delete-branch");
  };
  const showsApproveWorkflows =
    workflowApprovalsRequired > 0 && !checksStale && can("approve-workflows");
  const reviewOutcomes =
    detail && !detail.commentsTruncated
      ? latestPullRequestReviewOutcomes(detail.comments, detail.commits)
      : [];
  const approvalCount = reviewOutcomes.filter(
    (entry) => entry.outcome === "approved" && !entry.stale,
  ).length;
  const staleApprovalCount = reviewOutcomes.filter(
    (entry) => entry.outcome === "approved" && entry.stale,
  ).length;
  const changesRequestedCount = reviewOutcomes.filter(
    (entry) => entry.outcome === "changes-requested" && !entry.stale,
  ).length;

  const resolveConflictsControl = (
    <PullRequestResolveConflictsButton
      handoff={handoff}
      unavailable={attachTarget === null && (checkoutRoot === null || !canPrepareWorktree)}
      onResolve={startResolveConflicts}
    />
  );

  const approveWorkflowsControl = showsApproveWorkflows ? (
    <PullRequestApproveWorkflowsButton
      pullRequestKey={pullRequestKey}
      pendingAction={pendingAction}
      perform={perform}
    />
  ) : null;

  const stackMenuControl = nativeStack ? (
    <PullRequestStackMenu
      hostLabel={hostClient.label}
      terminology={terminology}
      stack={nativeStack}
      notice={nativeStackQuery.notice}
      onRetry={nativeStackQuery.error ? nativeStackQuery.refresh : undefined}
      reference={reference}
      environmentId={environmentId}
      shownHeadSha={shownHeadSha}
      onSelect={onSelectPullRequest}
      mergeMethod={selectedMergeMethod}
      stale={!nativeStackQuery.isFresh}
      canMerge={supportsStackActions && can("merge") && allowedMergeMethods.length > 0}
      canRebase={supportsStackActions && detail?.viewerPermissions.stackRebase === true}
      canAutoMerge={stackAutoMerge && can("enable-auto-merge") && allowedMergeMethods.length > 0}
      preferAutoMerge={checksState !== null && checksState !== "passing"}
      autoMergeArmed={stackAutoMerge && autoMergeArmed}
      canCancelAutoMerge={stackAutoMerge && can("disable-auto-merge")}
      onActed={() => {
        refreshDetail();
        onActed?.();
      }}
    />
  ) : null;

  // The summary renders every comment; these change with every query state, and a new handler
  // would re-render that whole tree. They are only called from events.
  const settleRevealStable = useStableCallback(settleReveal);
  const startFixFindingStable = useStableCallback(startFixFinding);
  const addCommentToChatStable = useStableCallback(addCommentToChat);
  const refreshFromHostStable = useStableCallback(refreshFromHost);
  const performStatusActionStable = useStableCallback((action: PullRequestAction) => {
    void perform(action);
  });
  const updateBranchStable = useStableCallback((method: PullRequestUpdateMethod) => {
    void perform("update-branch", undefined, method);
  });
  const startWorktreeCheckoutStable = useStableCallback(() => {
    startCheckout("worktree");
  });
  const openThreadPickerStable = useStableCallback(() => {
    setThreadPickerOpen(true);
  });
  const canActionStable = useStableCallback(can);
  const statusBarSentinelRef = useStableCallback((node: HTMLDivElement | null) => {
    if (node === null) {
      setFloatingStatusVisible(false);
      return;
    }
    return observeIntersection(
      node,
      (entry) => {
        const containerTop = canvasScrollerRef.current?.getBoundingClientRect().top ?? 0;
        const hiddenAbove =
          !entry.isIntersecting && entry.boundingClientRect.bottom <= containerTop;
        setFloatingStatusVisible(hiddenAbove);
      },
      { root: canvasScrollerRef.current, threshold: 0 },
    );
  });
  const attachCanvasScroller = useStableCallback((node: HTMLDivElement | null) => {
    canvasScrollerRef.current = node;
  });

  if (detailQuery.isPending && !detail) {
    return (
      <PullRequestDetailGhost
        seed={matchingListEntry}
        summary={sharedSummary}
        number={reference.number}
        tabs={visibleTabs}
        activeTab={tab}
        threadRef={threadRef}
        {...(onBack ? { onBack } : {})}
        {...(onClose ? { onClose } : {})}
        actions={
          handoffSummary &&
          handoffSummary.state === "open" &&
          handoffSummary.mergeability === "conflicting"
            ? resolveConflictsControl
            : undefined
        }
      />
    );
  }

  const changesMode: "files" | "guided" =
    tab === "guide" && reviewGuidesEnabled ? "guided" : "files";

  const primaryActionControl = detail ? (
    <PullRequestPrimaryAction
      mergeBlockedReason={mergeBlockedReason}
      pullRequestKey={pullRequestKey}
      primaryAction={primaryAction}
      autoMergeArmed={autoMergeArmed}
      armedAutoMergeLabel={armedAutoMergeLabel}
      pendingAutoMergeLabel={pendingAutoMergeLabel}
      selectedMergeMethod={selectedMergeMethod}
      selectedMergeMethodLabel={selectedMergeMethodLabel}
      allowedMergeMethods={allowedMergeMethods}
      onSelectMergeMethod={selectMergeMethod}
      showsAutoMerge={showsAutoMerge}
      showsMergeNow={showsMergeNow}
      statePresentation={statePresentation}
      pendingAction={pendingAction}
      perform={perform}
      resolveConflicts={resolveConflictsControl}
      inlineConfirm={primaryInlineConfirm}
    />
  ) : null;

  const statusBarInline = detail ? (
    <div ref={statusBarSentinelRef}>
      <PullRequestStatusBar
        detail={detail}
        threadRef={threadRef}
        checksState={checksState}
        checksStale={checksStale}
        approvalCount={approvalCount}
        staleApprovalCount={staleApprovalCount}
        changesRequestedCount={changesRequestedCount}
        approveWorkflowsControl={approveWorkflowsControl}
        stackMenuControl={stackOwnsMerge ? stackMenuControl : null}
        primaryActionControl={primaryActionControl}
      />
    </div>
  ) : null;

  const timelineContent = detail ? (
    activityPending ? (
      <div className="p-4">
        <PullRequestTimelineGhost />
      </div>
    ) : activityError ? (
      <PullRequestActivityUnavailableState
        error={activityError}
        term={changeRequestTermKind(terminology)}
        onRetry={activityQuery.refresh}
      />
    ) : (
      <PullRequestTimelineTab
        scrollerRef={NOOP_SCROLLER_REF}
        revealUrl={contextTab === "timeline" ? revealUrl : undefined}
        onRevealSettled={settleReveal}
        detail={detail}
        environmentId={environmentId}
        threadRef={threadRef}
        reference={reference}
        order="newest"
        onOpenCommit={openCommit}
        {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
        onRefresh={refreshDetail}
      />
    )
  ) : null;

  const unifiedHeaderContent = detail ? (
    <PullRequestSummaryTab
      layout="unified"
      scrollerRef={NOOP_SCROLLER_REF}
      revealUrl={
        contextTab === "description" || contextTab === "discussion" ? revealUrl : undefined
      }
      onRevealSettled={settleRevealStable}
      environmentId={environmentId}
      threadRef={threadRef}
      reference={reference}
      pullRequestKey={pullRequestKey}
      detail={detail}
      observedAt={observedAt}
      canWriteSourceControl={canWriteSourceControl}
      checksState={checksState}
      nativeStack={nativeStack}
      isStackedPullRequest={isStackedPullRequest}
      actionPending={actionPending}
      canAction={canActionStable}
      onAction={performStatusActionStable}
      onUpdateBranch={updateBranchStable}
      onSelectPullRequest={onSelectPullRequest}
      onNewThread={
        context === "page" && checkoutRoot !== null && canPrepareWorktree
          ? startWorktreeCheckoutStable
          : undefined
      }
      onLinkThread={context === "page" ? openThreadPickerStable : undefined}
      handoffPending={handoff !== null}
      stackActionsSlot={!stackOwnsMerge ? stackMenuControl : undefined}
      approveWorkflowsControl={approveWorkflowsControl}
      activityPending={activityPending}
      checksStale={checksStale}
      activityError={activityError}
      pendingFinding={handoff}
      fixFindingLabel={handoffLabels.fixFinding}
      fixCheckLabel={handoffLabels.fixCheck}
      {...(canFixFindings ? { onFixFinding: startFixFindingStable } : {})}
      {...(attachTarget === null ? {} : { onAddToChat: addCommentToChatStable })}
      onRefresh={refreshDetail}
      onRefreshChecks={refreshFromHostStable}
      contextTab={contextTab}
      onContextTabChange={setContextTab}
      guideCard={{
        enabled: reviewGuidesEnabled,
        canWrite: guideWriter.canWrite,
        running: guideWriter.running,
        stale: guideStale,
        failure:
          guideRun?._tag === "Failed" && guideRun.headSha === guideCurrentHeadSha
            ? guideRun.detail
            : null,
        guide: activeGuide,
        reviewedStops: guideProgress.seen.size,
        activeMode: changesMode,
        onWrite: writeGuide,
        onSetMode: setChangesMode,
      }}
      statusBarSlot={statusBarInline}
      selectedCommitOid={selectedCodeCommitOid}
      onSelectCommit={openCommit}
      timelineContent={timelineContent}
      onOpenFile={openFileInCode}
    />
  ) : null;

  const changesModeToggle =
    reviewGuidesEnabled && activeGuide !== null ? (
      <ToggleGroup
        aria-label={gt`Review view mode`}
        variant="segmented"
        size="sm"
        value={[changesMode]}
        onValueChange={(next) => {
          const mode = next[0];
          if (mode === "files" || mode === "guided") setChangesMode(mode);
        }}
      >
        <Toggle value="files">
          <T>Files</T>
        </Toggle>
        <Toggle value="guided">
          <T>Guided</T>
        </Toggle>
      </ToggleGroup>
    ) : null;

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background">
      {threadPickerOpen && detail ? (
        <PullRequestThreadLinks
          key={`${environmentId}:${detail.url}`}
          display="picker"
          environmentId={environmentId}
          reference={reference}
          url={detail.url}
          threadRef={null}
          onPickerOpenChange={setThreadPickerOpen}
        />
      ) : null}
      <div
        className={cn(
          "@container/pr-header flex min-w-0 shrink-0 flex-col",
          detail && "border-b border-border/60",
          !detail && !onClose && "hidden",
        )}
      >
        <div className="flex h-10 min-w-0 items-center gap-2 px-3 sm:px-4">
          {onBack ? (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  onClick={onBack}
                  className="-ml-1 shrink-0"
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
          ) : null}
          {detail && statePresentation ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <statePresentation.Icon
                aria-hidden
                className={cn("size-4 shrink-0", statePresentation.toneClassName)}
              />
              <button
                type="button"
                onClick={(event) => void openLink(detail.url, { event }).catch(console.error)}
                className="shrink-0 cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground hover:underline @max-[28rem]/pr-header:hidden"
                aria-label={openOnHostText}
              >
                {detail.repository}#{detail.number}
              </button>
              <SharedTooltipTrigger
                render={
                  <span className="min-w-0 truncate text-sm font-medium text-foreground">
                    {detail.title}
                  </span>
                }
                label={detail.title}
              />
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={openOnHostText}
                    onClick={(event) => void openLink(detail.url, { event }).catch(console.error)}
                  />
                }
                label={openOnHostText}
              >
                <ExternalLinkIcon aria-hidden className="size-3" />
              </SharedTooltipTrigger>
            </div>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          <div className="flex shrink-0 select-none items-center justify-end gap-1">
            {detail ? (
              <>
                {!nativeStack && supportsStackActions && nativeStackQuery.error ? (
                  <Button variant="ghost" size="xs" onClick={nativeStackQuery.refresh}>
                    <T>Retry stack lookup</T>
                  </Button>
                ) : null}
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant={contextTab === "discussion" ? "secondary" : "ghost-muted"}
                      aria-label={gt`Jump to discussion`}
                      onClick={() => {
                        setContextTab("discussion");
                        scrollToTop();
                      }}
                    />
                  }
                  label={gt`Discussion`}
                >
                  <MessageSquareIcon aria-hidden className="size-3.5" />
                  {detail.commentCount > 0 ? (
                    <span className="tabular-nums">{detail.commentCount}</span>
                  ) : null}
                </SharedTooltipTrigger>
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Copy link`}
                      onClick={() =>
                        copyReference(
                          detail.url,
                          resolve(
                            msg`Failed to copy ${select(
                              { term: changeRequestTermKind(terminology) },
                              {
                                mr: "MR",
                                cr: "change request",
                                other: "PR",
                              },
                            )} link`,
                          ),
                        )
                      }
                    />
                  }
                  label={gt`Copy link`}
                >
                  <Link2Icon aria-hidden className="size-3.5" />
                </SharedTooltipTrigger>
                <PullRequestActionsMenu
                  environmentId={environmentId}
                  reference={reference}
                  pullRequestKey={pullRequestKey}
                  detail={detail}
                  observedAt={observedAt}
                  terminology={terminology}
                  threadRef={threadRef}
                  linkThreadRef={
                    threadRef ??
                    (typeof composerDraftTarget === "object" ? composerDraftTarget : null)
                  }
                  onThreadPickerOpenChange={setThreadPickerOpen}
                  refreshing={refreshing}
                  refreshFromHost={refreshFromHost}
                  handoff={handoff}
                  attachesToComposer={attachTarget !== null}
                  askAboutPullRequest={askAboutPullRequest}
                  explainPullRequest={explainPullRequest}
                  canFixFindings={canFixFindings}
                  startFixFindings={startFixFindings}
                  handoffLabels={handoffLabels}
                  canWriteGuide={reviewGuidesEnabled && guideWriter.canWrite}
                  guideRunning={guideWriter.running}
                  guideWritten={activeGuide != null}
                  writeGuide={writeGuide}
                  canCheckoutWorktree={checkoutRoot !== null && canPrepareWorktree}
                  canCheckoutLocal={checkoutRoot !== null && prepareThread.isAllowed}
                  onCheckout={context === "page" ? startCheckout : undefined}
                  pickableEnvironments={pickableEnvironments}
                  actingEnvironmentId={actingEnvironmentId}
                  onActingEnvironmentChange={selectActingEnvironment}
                  can={can}
                  autoMergeArmed={autoMergeArmed}
                  showsDraftToggle={showsDraftToggle}
                  showsMergeNow={showsMergeNow}
                  showsAutoMerge={showsAutoMerge}
                  showsMergeMethods={showsMergeMethods}
                  allowedMergeMethods={allowedMergeMethods}
                  selectedMergeMethod={selectedMergeMethod}
                  onSelectMergeMethod={selectMergeMethod}
                  showsDeleteBranch={showsDeleteBranch}
                  environmentConnected={environmentConnected}
                  canWriteSourceControl={canWriteSourceControl}
                  onMaintainerEditsSaved={refreshDetail}
                  confirmDeleteBranch={confirmDeleteBranch}
                  pendingAction={pendingAction}
                  perform={perform}
                  openOnHostText={openOnHostText}
                  copyReference={copyReference}
                />
                <PullRequestComposer
                  key={JSON.stringify([
                    environmentId,
                    reference.projectId,
                    reference.host,
                    reference.repository,
                    reference.number,
                  ])}
                  placement="toolbar"
                  environmentId={environmentId}
                  reference={reference}
                  detail={detail}
                  shownHeadSha={shownHeadSha}
                  actionPending={actionPending}
                  onCommentAction={performCommentAction}
                  onCommented={refreshDetail}
                  onReviewSubmitted={refreshDetail}
                  openReviewRequest={openReviewRequest}
                />
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant={navigatorOpen ? "secondary" : "ghost-muted"}
                      aria-label={
                        navigatorOpen ? gt`Hide review navigator` : gt`Show review navigator`
                      }
                      aria-pressed={navigatorOpen}
                      onClick={() => setNavigatorOpen(!navigatorOpen)}
                    />
                  }
                  label={navigatorOpen ? gt`Hide review navigator` : gt`Show review navigator`}
                >
                  <PanelRightIcon aria-hidden className="size-3.5" />
                </SharedTooltipTrigger>
              </>
            ) : null}
            {onClose ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Collapse ${select(
                  { term: changeRequestTermKind(terminology) },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )} panel`}
                onClick={onClose}
              >
                <PanelRightIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>

        {unseenHeadSha !== undefined && shownHeadSha !== undefined ? (
          <div className="border-t border-border/60 px-4 py-2">
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {gt`New commits were pushed. A merge or review still applies to ${{ sha: shownHeadSha.slice(0, 7) }}.`}
              </AlertDescription>
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isInvalidating}
                  onClick={() => {
                    // The pin moves once the host read that reloads the diff has been asked for.
                    void refetchFromHost().then(() =>
                      setSeenHead({ key: seenHeadKey, sha: unseenHeadSha }),
                    );
                  }}
                >
                  {gt`Load new commits`}
                </Button>
              </AlertAction>
            </Alert>
          </div>
        ) : null}
      </div>

      <SourceControlAppAccessNotice
        environmentId={environmentId}
        provider={detail?.provider ?? referenceHost.provider}
        host={reference.host}
        repository={reference.repository}
        className="border-b border-border/60"
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {detailQuery.error && !detail ? (
          <PullRequestsUnavailableState
            {...(isPullRequestNotFound(detailQuery.failure)
              ? {
                  title: gt`${select(
                    { term: changeRequestTermKind(terminology) },
                    {
                      mr: "Merge request",
                      cr: "Change request",
                      other: "Pull request",
                    },
                  )} #${{ number: reference.number }} not found`,
                  error: gt`It may be an issue rather than a ${select(
                    { term: changeRequestTermKind(terminology) },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}, or this account can't see it.`,
                }
              : { error: detailQuery.error })}
            refreshing={detailQuery.isPending}
            onRetry={refreshDetail}
            {...(unavailableHostUrl
              ? {
                  host: {
                    url: unavailableHostUrl,
                    threadRef,
                    openLabel: openOnHostLabel(
                      sourceControlClients.get(referenceHost.provider),
                      resolve,
                    ),
                  },
                }
              : {})}
          />
        ) : detail ? (
          <PullRequestMarkdownContext value={markdownContext}>
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {changesMode === "guided" ? (
                <div
                  className="h-full min-h-0 flex-1"
                  // Read by the guide run notifier, which stays quiet for a guide on screen.
                  data-guide-shown={guideKey}
                >
                  <PullRequestGuideTab
                    environmentId={environmentId}
                    reference={reference}
                    active
                    title={detail.title}
                    workspaceRoot={detail.workspaceRoot}
                    canComment={
                      detail.capabilities.review.inlineComment && detail.viewerPermissions.comment
                    }
                    rangeComments={detail.capabilities.review.rangeComment === true}
                    completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
                    onAskAboutLines={(comment, request) =>
                      addSelectionToAgent({ comment, request }, { keepGuide: true })
                    }
                    onAskAboutStop={askAboutGuideStop}
                    onFinishReview={
                      detail.capabilities.review.verdicts.some((verdict) =>
                        detail.viewerPermissions.verdicts.includes(verdict),
                      )
                        ? () => setOpenReviewRequest((count) => count + 1)
                        : null
                    }
                    onOpenFile={openFileInCode}
                    onTourShown={onGuideShown}
                    unifiedHeader={unifiedHeaderContent}
                    changesBar={
                      <div
                        data-pr-changes-header=""
                        className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4"
                      >
                        <div className="flex items-center gap-2.5">
                          <h2 className="text-sm font-semibold text-foreground">
                            <T>Guided Walkthrough</T>
                          </h2>
                          {changesModeToggle}
                        </div>
                      </div>
                    }
                    hideRail={navigatorOpen}
                    onMarkFilesViewed={filesViewed.enabled ? markGuideStopFilesViewed : undefined}
                    scrollContainerRef={attachCanvasScroller}
                  />
                </div>
              ) : detail.capabilities.diff ? (
                <Suspense
                  fallback={
                    <div
                      ref={attachCanvasScroller}
                      tabIndex={-1}
                      data-workspace-focus-default
                      className="scrollbar-gutter-both h-full overflow-auto outline-none"
                    >
                      {unifiedHeaderContent}
                      <div className="mx-auto w-full max-w-4xl px-4 py-4 sm:px-6">
                        <DiffPanelLoadingState
                          label={gt`Loading ${select(
                            { term: changeRequestTermKind(terminology) },
                            {
                              mr: "merge request",
                              cr: "change request",
                              other: "pull request",
                            },
                          )} diff...`}
                        />
                      </div>
                    </div>
                  }
                >
                  <PullRequestCodeTab
                    unified
                    headerContent={unifiedHeaderContent}
                    changesModeAccessory={changesModeToggle}
                    onActiveFilePathChange={setActiveFilePath}
                    scrollerRef={attachCanvasScroller}
                    onAddToAgentSelection={addSelectionToAgent}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    reference={reference}
                    detail={detail}
                    selectedCommitOid={selectedCodeCommitOid}
                    onSelectedCommitChange={selectCodeCommit}
                    pendingFinding={handoff}
                    fixFindingLabel={handoffLabels.fixFinding}
                    {...(canFixFindings ? { onFixFinding: startFixFinding } : {})}
                    {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
                    onRefresh={refreshDetail}
                    refreshToken={refreshToken}
                    backgroundRefreshToken={turnRefresh ?? 0}
                    revealRequest={codeRevealRequest}
                    revealUrl={revealUrl}
                    onRevealSettled={settleReveal}
                    maximized={maximized}
                    {...(onRequestMaximize ? { onRequestMaximize } : {})}
                  />
                </Suspense>
              ) : (
                <div
                  ref={attachCanvasScroller}
                  tabIndex={-1}
                  data-workspace-focus-default
                  className="scrollbar-gutter-both h-full overflow-y-auto outline-none"
                >
                  {unifiedHeaderContent}
                </div>
              )}

              {floatingStatusVisible ? (
                <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex justify-center">
                  <PullRequestStatusBar
                    floating
                    detail={detail}
                    threadRef={threadRef}
                    checksState={checksState}
                    checksStale={checksStale}
                    approvalCount={approvalCount}
                    staleApprovalCount={staleApprovalCount}
                    changesRequestedCount={changesRequestedCount}
                    approveWorkflowsControl={approveWorkflowsControl}
                    stackMenuControl={stackOwnsMerge ? stackMenuControl : null}
                    primaryActionControl={primaryActionControl}
                    onScrollToTop={scrollToTop}
                  />
                </div>
              ) : null}
            </div>

            {navigatorOpen ? (
              <PullRequestReviewNavigator
                environmentId={environmentId}
                reference={reference}
                detail={detail}
                selectedCommitOid={selectedCodeCommitOid}
                activeTab={navigatorTab}
                onTabChange={setNavigatorTab}
                selectedFilePath={activeFilePath}
                onSelectFile={openFileInCode}
                onSelectCommit={openCommit}
                guide={activeGuide}
                guideEnabled={reviewGuidesEnabled}
                guideRunning={guideWriter.running}
                canWriteGuide={reviewGuidesEnabled && guideWriter.canWrite}
                guidePosition={guideProgress.position}
                guideSeen={guideProgress.seen}
                onSelectGuideStop={selectGuideStopFromNav}
                onWriteGuide={writeGuide}
              />
            ) : null}
          </PullRequestMarkdownContext>
        ) : null}
      </div>
    </div>
  );
}
