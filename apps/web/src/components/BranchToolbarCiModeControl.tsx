import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SANDBOX_SPEC,
  resolveSandboxSpec,
  type EnvironmentId,
  type ProjectId,
  type SandboxProviderId,
  type SandboxSpec,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  CloudCogIcon,
  LayersIcon,
  PauseIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { T, Var, useGT } from "gt-react";
import { memo, useState } from "react";

import { m as resolveMessage } from "../i18n/messages";
import { useServerConfigs } from "../state/entities";
import {
  cloudProjectDefaultKey,
  matchBaseSnapshotForProject,
  sandboxEnvironment,
  useDraftCiModeStore,
  useSandboxBaseSnapshots,
  useThreadCiMode,
} from "../state/sandbox";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { ComposerControl } from "./chat/ComposerControl";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { SandboxSpecFields } from "./settings/SandboxSpecFields";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Spinner } from "./ui/spinner";
import { Switch } from "./ui/switch";
import { toastManager } from "./ui/toast";

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
    : String(error);
};

interface BranchToolbarCiModeControlProps {
  popupSide?: "top" | "bottom";
  environmentId: EnvironmentId;
  projectId: ProjectId;
  projectName?: string | undefined;
  repoUrl?: string | undefined;
  branch?: string | null | undefined;
  draftTargetKey: string;
  serverThreadId: ThreadId | null;
}

export const BranchToolbarCiModeControl = memo(function BranchToolbarCiModeControl({
  popupSide = "top",
  environmentId,
  projectId,
  projectName,
  repoUrl,
  branch,
  draftTargetKey,
  serverThreadId,
}: BranchToolbarCiModeControlProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const composerFloatingLayerProps = useComposerMenuProps();
  const serverConfig = useServerConfigs().get(environmentId) ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const supportsCloudSandboxes = serverConfig?.environment.capabilities.cloudSandboxes === true;
  const providers = serverConfig?.settings.sandboxProviders ?? [];
  const defaultProviderId =
    serverConfig?.settings.defaultSandboxProviderId ?? providers[0]?.id ?? null;
  const serverDefaultSpec = serverConfig?.settings.defaultSandboxSpec ?? DEFAULT_SANDBOX_SPEC;

  const projectDefaultKey = cloudProjectDefaultKey(environmentId, projectId);
  const draftTarget = useDraftCiModeStore(
    (store) =>
      store.targetsByKey[draftTargetKey] ?? store.projectDefaultsByKey[projectDefaultKey] ?? null,
  );
  const setDraftCiDefault = useDraftCiModeStore((store) => store.setProjectDefault);

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [baking, setBaking] = useState(false);
  const [runnerActionBusy, setRunnerActionBusy] = useState(false);

  const serverCi = useThreadCiMode(
    supportsCloudSandboxes && serverThreadId !== null ? environmentId : null,
    serverThreadId,
  );
  const { baseSnapshots, refresh: refreshBaseSnapshots } = useSandboxBaseSnapshots(
    open ? environmentId : null,
  );

  const setThreadCiMode = useAtomCommand(sandboxEnvironment.setThreadCiMode, {
    reportFailure: false,
  });
  const bakeBaseSnapshot = useAtomCommand(sandboxEnvironment.bakeBaseSnapshot, {
    reportFailure: false,
  });
  const pauseSandbox = useAtomCommand(sandboxEnvironment.pause, { reportFailure: false });
  const destroySandbox = useAtomCommand(sandboxEnvironment.destroy, { reportFailure: false });

  if (!supportsCloudSandboxes || !canOperate || providers.length === 0) {
    return null;
  }

  const isServerThread = serverThreadId !== null;
  const enabled = isServerThread
    ? serverCi.config?.enabled === true
    : draftTarget?.enabled === true;

  const candidateProviderId = isServerThread
    ? (serverCi.config?.providerId ?? defaultProviderId)
    : (draftTarget?.providerId ?? defaultProviderId);
  const effectiveProviderId =
    candidateProviderId && providers.some((entry) => entry.id === candidateProviderId)
      ? candidateProviderId
      : defaultProviderId;
  const activeProvider = providers.find((entry) => entry.id === effectiveProviderId) ?? null;

  const effectiveSpec =
    (isServerThread ? serverCi.config?.spec : draftTarget?.spec) ??
    activeProvider?.defaultSpec ??
    serverDefaultSpec;
  const resolvedSpec = resolveSandboxSpec(
    effectiveSpec,
    activeProvider ? { spec: activeProvider.defaultSpec } : undefined,
  );
  const strictLocalGuard = isServerThread
    ? serverCi.config?.strictLocalGuard === true
    : draftTarget?.strictLocalGuard === true;

  const matchedBaseSnapshot = matchBaseSnapshotForProject(baseSnapshots, {
    providerId: activeProvider?.id ?? null,
    projectId,
    repoUrl,
  });

  const providerItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));

  const applyCiUpdate = async (overrides: {
    readonly enabled?: boolean;
    readonly providerId?: SandboxProviderId;
    readonly spec?: SandboxSpec;
    readonly strictLocalGuard?: boolean;
  }) => {
    const nextProviderId = overrides.providerId ?? activeProvider?.id;
    if (!nextProviderId) return;
    const nextEnabled = overrides.enabled ?? enabled;
    const nextSpec = overrides.spec ?? effectiveSpec;
    const nextStrict = overrides.strictLocalGuard ?? strictLocalGuard;

    if (!isServerThread) {
      setDraftCiDefault(projectDefaultKey, draftTargetKey, {
        enabled: nextEnabled,
        providerId: nextProviderId,
        spec: nextSpec,
        strictLocalGuard: nextStrict,
      });
      return;
    }

    setSaving(true);
    const result = await setThreadCiMode({
      environmentId,
      input: {
        threadId: serverThreadId,
        enabled: nextEnabled,
        providerId: nextProviderId,
        spec: nextSpec,
        strictLocalGuard: nextStrict,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update CI Mode`,
        description: failureMessage(result.cause),
      });
      return;
    }
    serverCi.refresh();
  };

  const handleBakeBaseSnapshot = async () => {
    if (!activeProvider) return;
    setBaking(true);
    const result = await bakeBaseSnapshot({
      environmentId,
      input: {
        providerId: activeProvider.id,
        projectId,
        ...(projectName ? { projectTitle: projectName } : {}),
        ...(repoUrl ? { repoUrl } : {}),
        ...(branch ? { branch } : {}),
        spec: effectiveSpec,
      },
    });
    setBaking(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not bake base snapshot`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Base snapshot ready`,
        description: result.value.baseSnapshot.snapshotId,
      });
      refreshBaseSnapshots();
    }
  };

  const handlePauseRunner = async () => {
    if (!serverCi.runner) return;
    setRunnerActionBusy(true);
    const result = await pauseSandbox({
      environmentId,
      input: { sandboxId: serverCi.runner.sandboxId },
    });
    setRunnerActionBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not pause CI runner`,
        description: failureMessage(result.cause),
      });
      return;
    }
    serverCi.refresh();
  };

  const handleDestroyRunner = async () => {
    if (!serverCi.runner) return;
    setRunnerActionBusy(true);
    const result = await destroySandbox({
      environmentId,
      input: { sandboxId: serverCi.runner.sandboxId, force: true },
    });
    setRunnerActionBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not destroy CI runner`,
        description: failureMessage(result.cause),
      });
      return;
    }
    serverCi.refresh();
  };

  const openCloudSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/sandboxes" });
  };

  const triggerTooltip = enabled
    ? activeProvider
      ? gt`CI Mode on · ${{ provider: activeProvider.label }} (${{ vcpus: resolvedSpec.vcpus }} vCPU)`
      : gt`CI Mode on`
    : gt`CI Mode · Run builds, tests & git hooks in the cloud`;

  const runnerStatus = serverCi.runner?.status ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ComposerControl size="xs" aria-label={gt`CI Mode`} data-composer-context-control />
            }
          />
        }
        label={triggerTooltip}
      >
        <CloudCogIcon
          className={enabled ? "size-3 shrink-0 text-info-foreground" : "size-3 shrink-0"}
          aria-hidden="true"
        />
        <ComposerContextLabel>
          {enabled ? (
            runnerStatus === "running" ? (
              <T>CI · Running</T>
            ) : runnerStatus === "sleeping" ? (
              <T>CI · Sleeping</T>
            ) : (
              <T>CI Mode</T>
            )
          ) : (
            <T>CI</T>
          )}
        </ComposerContextLabel>
        <ChevronDownIcon
          aria-hidden="true"
          data-composer-control-chevron
          className="size-3 shrink-0 text-muted-foreground/55 group-data-[compact]/composer-context:hidden group-data-bare/composer-context:hidden"
        />
      </SharedTooltipTrigger>

      <PopoverPopup
        align="start"
        side={popupSide}
        {...composerFloatingLayerProps}
        className="w-[min(22rem,calc(100vw-2rem))]"
      >
        <div className="flex flex-col gap-3 p-1">
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-medium text-sm">
                <CloudCogIcon className="size-4 text-info-foreground" />
                <T>CI Mode</T>
                {enabled ? (
                  <Badge variant="info" size="sm">
                    <T>On</T>
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Keep code and agent local; offload tests, builds, and git hooks to a cloud runner.
                </T>
              </p>
            </div>
            <Button size="xs" variant="ghost" onClick={openCloudSettings}>
              <Settings2Icon className="size-3.5" />
              <T>Settings</T>
            </Button>
          </div>

          <label className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs">
            <span className="font-medium text-foreground">
              <T>Enable cloud CI runner</T>
            </span>
            <Switch
              checked={enabled}
              disabled={saving}
              onCheckedChange={(checked) => {
                void applyCiUpdate({ enabled: checked });
              }}
            />
          </label>

          {enabled ? (
            <>
              {providers.length > 1 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium text-xs text-muted-foreground">
                    <T>Runner provider</T>
                  </span>
                  <Select
                    value={effectiveProviderId ?? undefined}
                    onValueChange={(value: string | null) => {
                      if (!value) return;
                      const nextId = value as SandboxProviderId;
                      const nextProvider = providers.find((entry) => entry.id === nextId);
                      if (!nextProvider) return;
                      void applyCiUpdate({
                        providerId: nextId,
                        spec: nextProvider.defaultSpec ?? effectiveSpec,
                      });
                    }}
                    items={providerItems}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup {...composerFloatingLayerProps}>
                      {providerItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}

              <SandboxSpecFields
                compact
                spec={effectiveSpec}
                onChange={(next) => {
                  void applyCiUpdate({ spec: next });
                }}
              />

              <div className="flex flex-col gap-1">
                <label className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    <T>Redirect heavy local commands</T>
                  </span>
                  <Switch
                    checked={strictLocalGuard}
                    disabled={saving}
                    onCheckedChange={(checked) => {
                      void applyCiUpdate({ strictLocalGuard: checked });
                    }}
                  />
                </label>
                <span className="text-2xs text-muted-foreground">
                  <T>
                    Allows local git/search commands while blocking heavy builds or test runners
                    from running on your machine.
                  </T>
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  {matchedBaseSnapshot ? (
                    <span className="truncate text-muted-foreground">
                      <T>
                        Base snapshot <Var>{matchedBaseSnapshot.snapshotId}</Var>
                      </T>
                    </span>
                  ) : (
                    <span className="truncate text-muted-foreground">
                      <T>No base snapshot yet</T>
                    </span>
                  )}
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={baking || !activeProvider}
                  onClick={() => void handleBakeBaseSnapshot()}
                >
                  {baking ? <Spinner className="size-3" /> : null}
                  {baking ? <T>Baking…</T> : matchedBaseSnapshot ? <T>Re-bake</T> : <T>Bake</T>}
                </Button>
              </div>

              {isServerThread ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-muted-foreground">
                      {serverCi.runner ? (
                        <T>
                          Runner: <Var>{serverCi.runner.status}</Var>
                        </T>
                      ) : (
                        <T>Runner boots lazily on first CI command</T>
                      )}
                    </span>
                  </div>
                  {serverCi.runner ? (
                    <div className="flex items-center gap-1">
                      {serverCi.runner.status === "running" ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={runnerActionBusy}
                          onClick={() => void handlePauseRunner()}
                        >
                          <PauseIcon className="size-3" />
                          <T>Pause</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={runnerActionBusy}
                        onClick={() => void handleDestroyRunner()}
                      >
                        <Trash2Icon className="size-3" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
