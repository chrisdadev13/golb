import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import { mapAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { m as resolveMessage } from "../i18n/messages";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import { readLocalApi } from "../localApi";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { useProjects, useThreadShells, waitForProjectRemoval } from "../state/entities";
import { readUnloadedThreadCount } from "../state/olderSettledShelf";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentsWithScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { checkProjectAccess, reportProjectFailure } from "./useProjectGroupUpdate";

export interface RemoveProjectMembersOptions {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly allMembers?: ReadonlyArray<SidebarProjectGroupMember>;
  readonly groupMemberCount: number;
  readonly hasOtherMembers?: boolean;
  readonly displayName: string;
}

export interface RemoveProjectMembersResult {
  readonly removed: boolean;
  readonly isWholeGroup: boolean;
}

/**
 * Confirms and removes one or more project checkouts, cleaning up associated
 * drafts and uploads after the server confirms each deletion.
 */
export function useProjectGroupRemoval() {
  const gt = useGT();
  const threads = useThreadShells();
  const environments = [...new Set(useProjects().map((project) => project.environmentId))].map(
    (environmentId) => ({ environmentId }),
  );
  const operableEnvironmentIds = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });

  const canRemoveMembers = (
    members: ReadonlyArray<Pick<SidebarProjectGroupMember, "environmentId">>,
  ) =>
    members.length > 0 &&
    members.every((member) => operableEnvironmentIds.has(member.environmentId));

  const removeMembers = async (
    options: RemoveProjectMembersOptions,
  ): Promise<RemoveProjectMembersResult> => {
    const {
      members,
      allMembers = members,
      groupMemberCount,
      hasOtherMembers = false,
      displayName,
    } = options;
    if (checkProjectAccess(members, gt`Failed to remove project`)) {
      return { removed: false, isWholeGroup: false };
    }
    const api = readLocalApi();
    if (!api) return { removed: false, isWholeGroup: false };

    const { projectThreads, isWholeGroup, confirmationMessage } = planProjectRemoval(
      {
        members,
        groupMemberCount,
        hasOtherMembers,
        displayName,
        threads,
        unloadedThreadCount: readUnloadedThreadCount(members, threads),
      },
      resolveMessage,
    );
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(confirmationMessage, { variant: "destructive" }),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) {
      return { removed: false, isWholeGroup };
    }
    if (checkProjectAccess(members, gt`Failed to remove project`)) {
      return { removed: false, isWholeGroup };
    }

    const draftStore = useComposerDraftStore.getState();
    const remainingMember = allMembers.find(
      (candidate) =>
        !members.some(
          (member) =>
            member.environmentId === candidate.environmentId && member.id === candidate.id,
        ),
    );
    for (const member of members) {
      if (checkProjectAccess([member], gt`Failed to remove project`)) {
        return { removed: false, isWholeGroup };
      }
      const memberThreads = projectThreads.filter(
        (thread) => thread.environmentId === member.environmentId && thread.projectId === member.id,
      );
      const result = mapAtomCommandResult(
        await deleteProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            force: true,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(gt`Failed to remove "${{ title: member.title }}"`, result);
        return { removed: false, isWholeGroup };
      }
      const projectRef = scopeProjectRef(member.environmentId, member.id);
      await waitForProjectRemoval(projectRef);
      releaseProjectDraftUploads(
        projectRef,
        memberThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
      );
      const projectDraftThread = draftStore.getDraftThreadByProjectRef(projectRef);
      if (projectDraftThread && remainingMember) {
        draftStore.setDraftThreadContext(projectDraftThread.draftId, {
          projectRef: scopeProjectRef(remainingMember.environmentId, remainingMember.id),
          environmentSelection: "manual",
          loadBalancedEnvironmentId: null,
        });
      } else if (projectDraftThread) {
        draftStore.clearDraftThread(projectDraftThread.draftId);
      }
      draftStore.clearProjectDraftThreadId(projectRef);
    }

    return { removed: true, isWholeGroup };
  };

  return { canRemoveMembers, removeMembers };
}
