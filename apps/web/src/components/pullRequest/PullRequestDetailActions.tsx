import type {
  EnvironmentId,
  PullRequestAction,
  PullRequestMergeMethod,
  PullRequestUpdateMethod,
} from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, PlayIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { AnimatedWidth } from "~/components/AnimatedWidth";
import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Group } from "../ui/group";
import {
  Menu,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  PULL_REQUEST_MERGE_METHOD_LABELS,
  type resolvePullRequestPrimaryControl,
} from "./pullRequestDetail.logic";
import { PullRequestGlyph } from "./pullRequestIcons";
import type { resolvePullRequestState } from "./pullRequestPresentation";
import type { PickableEnvironment } from "./pullRequestProjectAssignment.logic";
import { useInlineActionConfirm } from "./useInlineActionConfirm";

export type PerformPullRequestAction = (
  action: PullRequestAction,
  method?: PullRequestMergeMethod,
  updateMethod?: PullRequestUpdateMethod,
) => Promise<boolean>;

export function ActOnEnvironmentPicker({
  environments,
  value,
  onChange,
  disabled,
}: {
  environments: ReadonlyArray<PickableEnvironment>;
  value: EnvironmentId;
  onChange: (environmentId: EnvironmentId) => void;
  disabled: boolean;
}) {
  return (
    <>
      <MenuSeparator />
      <MenuRadioGroup
        value={value}
        onValueChange={(environmentId) => onChange(environmentId as EnvironmentId)}
      >
        {environments.map((environment) => (
          <MenuRadioItem
            key={environment.environmentId}
            value={environment.environmentId}
            disabled={disabled}
          >
            <span className="flex min-w-0 items-center gap-2">
              <EnvironmentMachineIcon
                kind={environment.machine ?? "server"}
                className="size-3.5 shrink-0"
              />
              <span className="truncate">{environment.label}</span>
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </>
  );
}

export function PullRequestResolveConflictsButton({
  handoff,
  unavailable,
  onResolve,
}: {
  handoff: string | null;
  unavailable: boolean;
  onResolve: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <span className="inline-flex shrink-0">
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={handoff !== null || unavailable}
            onClick={onResolve}
            aria-label={handoff === "conflicts" ? gt`Preparing...` : gt`Resolve conflicts`}
          >
            <PullRequestGlyph.conflicting aria-hidden className="size-3.5" />
            <span className="@max-[30rem]/pr-header:hidden">
              {handoff === "conflicts" ? gt`Preparing...` : gt`Resolve conflicts`}
            </span>
          </Button>
        </span>
      }
      label={handoff === "conflicts" ? gt`Preparing...` : gt`Resolve conflicts`}
    />
  );
}

/** The header's one prominent control, which depends on where the pull request stands. */
export function PullRequestPrimaryAction({
  pullRequestKey,
  primaryAction,
  mergeBlockedReason,
  autoMergeArmed,
  armedAutoMergeLabel,
  pendingAutoMergeLabel,
  selectedMergeMethod,
  selectedMergeMethodLabel,
  allowedMergeMethods = [],
  onSelectMergeMethod,
  showsAutoMerge = false,
  showsMergeNow = false,
  statePresentation,
  pendingAction,
  perform,
  resolveConflicts,
  inlineConfirm: providedInlineConfirm,
}: {
  pullRequestKey: string;
  primaryAction: ReturnType<typeof resolvePullRequestPrimaryControl> | null;
  mergeBlockedReason: string | null;
  autoMergeArmed: boolean;
  armedAutoMergeLabel: string;
  pendingAutoMergeLabel: string;
  selectedMergeMethod: PullRequestMergeMethod;
  selectedMergeMethodLabel: string;
  allowedMergeMethods?: ReadonlyArray<PullRequestMergeMethod>;
  onSelectMergeMethod?: (method: PullRequestMergeMethod) => void;
  showsAutoMerge?: boolean;
  showsMergeNow?: boolean;
  statePresentation: ReturnType<typeof resolvePullRequestState> | null;
  pendingAction: PullRequestAction | null;
  perform: PerformPullRequestAction;
  resolveConflicts: ReactNode;
  inlineConfirm?: ReturnType<typeof useInlineActionConfirm>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const fallbackConfirm = useInlineActionConfirm(pullRequestKey);
  const inlineConfirm = providedInlineConfirm ?? fallbackConfirm;
  const actionPending = pendingAction !== null;
  const hasMergeMenu =
    (allowedMergeMethods.length > 1 && onSelectMergeMethod !== undefined) ||
    showsAutoMerge ||
    showsMergeNow;
  const mergeMenuTrigger = hasMergeMenu ? (
    <Menu>
      <MenuTrigger
        disabled={actionPending}
        aria-label={gt`Merge options`}
        render={<Button size="icon" variant="default" />}
      >
        <ChevronDownIcon aria-hidden className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        {allowedMergeMethods.length > 1 && onSelectMergeMethod ? (
          <MenuRadioGroup
            value={selectedMergeMethod}
            onValueChange={(method) => onSelectMergeMethod(method as PullRequestMergeMethod)}
          >
            <MenuGroupLabel>
              <T>Merge method</T>
            </MenuGroupLabel>
            {allowedMergeMethods.map((method) => (
              <MenuRadioItem key={method} value={method}>
                {resolve(PULL_REQUEST_MERGE_METHOD_LABELS[method])}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        ) : null}
        {allowedMergeMethods.length > 1 && (showsAutoMerge || showsMergeNow) ? (
          <MenuSeparator />
        ) : null}
        {showsMergeNow ? (
          <MenuItem
            disabled={actionPending || mergeBlockedReason !== null}
            onClick={() => void perform("merge", selectedMergeMethod)}
          >
            <PullRequestGlyph.merged aria-hidden className="size-3.5" />
            {gt`Merge now (${{ method: selectedMergeMethodLabel }})`}
          </MenuItem>
        ) : null}
        {showsAutoMerge ? (
          <MenuItem
            disabled={actionPending || (!autoMergeArmed && mergeBlockedReason !== null)}
            onClick={() =>
              void perform(
                autoMergeArmed ? "disable-auto-merge" : "enable-auto-merge",
                autoMergeArmed ? undefined : selectedMergeMethod,
              )
            }
          >
            <PullRequestGlyph.merged aria-hidden className="size-3.5" />
            {autoMergeArmed ? gt`Disable auto-merge` : pendingAutoMergeLabel}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  ) : null;

  const mergeButton = (
    <SharedTooltipTrigger
      render={
        <Button
          variant="default"
          disabled={actionPending}
          aria-disabled={mergeBlockedReason !== null || undefined}
          aria-description={mergeBlockedReason ?? undefined}
          {...(mergeBlockedReason === null
            ? inlineConfirm.props("merge", () => void perform("merge", selectedMergeMethod))
            : {})}
          aria-label={
            pendingAction === "merge"
              ? gt`Merging...`
              : inlineConfirm.isArmed("merge")
                ? gt`Confirm merge?`
                : selectedMergeMethodLabel
          }
        >
          {inlineConfirm.isArmed("merge") ? (
            <CheckIcon aria-hidden className="size-3.5" />
          ) : (
            <PullRequestGlyph.merged aria-hidden className="size-3.5" />
          )}
          <AnimatedWidth className="@max-[30rem]/pr-header:hidden">
            <span className="grid">
              <span aria-hidden className="invisible col-start-1 row-start-1">
                {gt({ context: "verb, merge a pull request" })`Merge`}
              </span>
              <span className="col-start-1 row-start-1">
                {pendingAction === "merge"
                  ? gt`Merging...`
                  : inlineConfirm.isArmed("merge")
                    ? gt`Confirm merge?`
                    : gt({ context: "verb, merge a pull request" })`Merge`}
              </span>
            </span>
          </AnimatedWidth>
        </Button>
      }
      label={
        mergeBlockedReason ??
        (pendingAction === "merge"
          ? gt`Merging...`
          : inlineConfirm.isArmed("merge")
            ? gt`Confirm merge?`
            : selectedMergeMethodLabel)
      }
    />
  );

  const enableAutoMergeButton = (
    <SharedTooltipTrigger
      render={
        <Button
          variant="default"
          disabled={actionPending}
          aria-disabled={mergeBlockedReason !== null || undefined}
          aria-description={mergeBlockedReason ?? undefined}
          {...(mergeBlockedReason === null
            ? inlineConfirm.props(
                "enable-auto-merge",
                () => void perform("enable-auto-merge", selectedMergeMethod),
              )
            : {})}
          aria-label={
            pendingAction === "enable-auto-merge"
              ? gt`Enabling...`
              : inlineConfirm.isArmed("enable-auto-merge")
                ? gt`Confirm auto-merge?`
                : pendingAutoMergeLabel
          }
        >
          {inlineConfirm.isArmed("enable-auto-merge") ? (
            <CheckIcon aria-hidden className="size-3.5" />
          ) : (
            <PullRequestGlyph.merged aria-hidden className="size-3.5" />
          )}
          <AnimatedWidth className="@max-[30rem]/pr-header:hidden">
            <span className="grid">
              <span aria-hidden className="invisible col-start-1 row-start-1">
                {gt`Auto-merge`}
              </span>
              <span className="col-start-1 row-start-1">
                {pendingAction === "enable-auto-merge"
                  ? gt`Enabling...`
                  : inlineConfirm.isArmed("enable-auto-merge")
                    ? gt`Confirm auto-merge?`
                    : gt`Auto-merge`}
              </span>
            </span>
          </AnimatedWidth>
        </Button>
      }
      label={
        mergeBlockedReason ??
        (pendingAction === "enable-auto-merge"
          ? gt`Enabling...`
          : inlineConfirm.isArmed("enable-auto-merge")
            ? gt`Confirm auto-merge?`
            : pendingAutoMergeLabel)
      }
    />
  );

  return (
    <>
      {autoMergeArmed && primaryAction !== "auto-merge-armed" ? (
        <SharedTooltipTrigger
          render={
            <Badge size="control" variant="info" role="img" aria-label={armedAutoMergeLabel}>
              <PullRequestGlyph.merged aria-hidden className="size-3.5" />
              <span className="@max-[30rem]/pr-header:hidden">{armedAutoMergeLabel}</span>
            </Badge>
          }
          label={gt`${{ label: armedAutoMergeLabel }}: the host will merge this on its own once its requirements are met`}
        />
      ) : null}
      {primaryAction === "resolve" ? (
        resolveConflicts
      ) : primaryAction === "ready" ? (
        <SharedTooltipTrigger
          render={
            <span className="inline-flex shrink-0">
              <Button
                variant="default"
                disabled={actionPending}
                onClick={() => void perform("ready")}
                aria-label={gt`Ready for review`}
              >
                <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
                <span className="@max-[30rem]/pr-header:hidden">
                  <T>Ready for review</T>
                </span>
              </Button>
            </span>
          }
          label={
            <>
              <T>Ready for review</T>
            </>
          }
        />
      ) : primaryAction === "enable-auto-merge" ? (
        mergeMenuTrigger ? (
          <Group>
            {enableAutoMergeButton}
            {mergeMenuTrigger}
          </Group>
        ) : (
          <span className="inline-flex shrink-0">{enableAutoMergeButton}</span>
        )
      ) : primaryAction === "auto-merge-armed" ? (
        <SharedTooltipTrigger
          render={
            <Badge size="control" variant="info" role="img" aria-label={armedAutoMergeLabel}>
              <PullRequestGlyph.merged aria-hidden className="size-3.5" />
              <span className="@max-[30rem]/pr-header:hidden">{armedAutoMergeLabel}</span>
            </Badge>
          }
          label={gt`${{ label: armedAutoMergeLabel }}: the host will merge this on its own once its requirements are met`}
        />
      ) : primaryAction === "merge" ? (
        mergeMenuTrigger ? (
          <Group>
            {mergeButton}
            {mergeMenuTrigger}
          </Group>
        ) : (
          <span className="inline-flex shrink-0">{mergeButton}</span>
        )
      ) : (primaryAction === "merged" || primaryAction === "closed") &&
        statePresentation !== null ? (
        <Badge size="control" variant="outline">
          <span className={cn("flex items-center gap-1", statePresentation.toneClassName)}>
            <statePresentation.Icon className="size-3.5" />
            {statePresentation.label}
          </span>
        </Badge>
      ) : null}
    </>
  );
}

export function PullRequestApproveWorkflowsButton({
  pullRequestKey,
  pendingAction,
  perform,
}: {
  pullRequestKey: string;
  pendingAction: PullRequestAction | null;
  perform: PerformPullRequestAction;
}) {
  const gt = useGT();
  const inlineConfirm = useInlineActionConfirm(pullRequestKey);
  const actionPending = pendingAction !== null;
  return (
    <SharedTooltipTrigger
      render={
        <span className="ml-auto inline-flex shrink-0">
          <Button
            size="xs"
            variant="warning-outline"
            disabled={actionPending}
            {...inlineConfirm.props("approve-workflows", () => void perform("approve-workflows"))}
            aria-label={
              pendingAction === "approve-workflows"
                ? gt`Approving...`
                : inlineConfirm.isArmed("approve-workflows")
                  ? gt`Confirm approve?`
                  : gt`Approve workflows to run`
            }
          >
            <PlayIcon aria-hidden className="size-3.5" />
            <span className="inline-grid">
              <span aria-hidden className="invisible col-start-1 row-start-1">
                <T>Approve workflows to run</T>
              </span>
              <span aria-hidden className="invisible col-start-1 row-start-1">
                <T>Confirm approve?</T>
              </span>
              <span className="col-start-1 row-start-1">
                {pendingAction === "approve-workflows"
                  ? gt`Approving...`
                  : inlineConfirm.isArmed("approve-workflows")
                    ? gt`Confirm approve?`
                    : gt`Approve workflows to run`}
              </span>
            </span>
          </Button>
        </span>
      }
      label={
        pendingAction === "approve-workflows"
          ? gt`Approving...`
          : inlineConfirm.isArmed("approve-workflows")
            ? gt`Confirm approve?`
            : gt`Approve workflows to run`
      }
    />
  );
}
