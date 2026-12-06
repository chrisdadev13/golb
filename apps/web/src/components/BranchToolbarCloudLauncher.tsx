import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
  DEFAULT_SANDBOX_SPEC,
  resolveSandboxSpec,
  type EnvironmentId,
  type ManagedSandbox,
  type ProjectId,
  type SandboxProviderId,
  type SandboxSpec,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  CloudIcon,
  FolderGit2Icon,
  LayersIcon,
  PlayIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";

import { m as resolveMessage } from "../i18n/messages";
import { useServerConfigs } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import {
  cloudProjectDefaultKey,
  formatSandboxRepoLabel,
  matchBaseSnapshotForProject,
  registerSandboxConnectionCommand,
  sandboxEnvironment,
  useDraftCloudTargetStore,
  useManagedSandboxes,
  useSandboxBaseSnapshots,
} from "../state/sandbox";
import { useEnvironmentScope } from "../state/session";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { ComposerControl } from "./chat/ComposerControl";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { SandboxSpecFields } from "./settings/SandboxSpecFields";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Separator } from "./ui/separator";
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

interface BranchToolbarCloudLauncherProps {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  projectName?: string | undefined;
  repoUrl?: string | undefined;
  branch?: string | null | undefined;
  threadId: ThreadId;
  draftTargetKey?: string | undefined;
  sourceCwd?: string | undefined;
  isGitRepo?: boolean | undefined;
  onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}

export const BranchToolbarCloudLauncher = memo(function BranchToolbarCloudLauncher({
  environmentId,
  projectId,
  projectName,
  repoUrl,
  branch,
  threadId,
  draftTargetKey,
  sourceCwd,
  isGitRepo = false,
  onEnvironmentChange,
}: BranchToolbarCloudLauncherProps) {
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
  const draftCloudTarget = useDraftCloudTargetStore((store) =>
    draftTargetKey ? (store.targetsByKey[draftTargetKey] ?? null) : null,
  );
  const projectCloudDefault = useDraftCloudTargetStore((store) =>
    draftTargetKey ? (store.projectDefaultsByKey[projectDefaultKey] ?? null) : null,
  );
  const rawArmedCloudTarget = draftCloudTarget ?? projectCloudDefault;
  const armedCloudTarget =
    rawArmedCloudTarget && providers.some((entry) => entry.id === rawArmedCloudTarget.providerId)
      ? rawArmedCloudTarget
      : null;
  const setDraftCloudTarget = useDraftCloudTargetStore((store) => store.setTarget);
  const clearDraftCloudTarget = useDraftCloudTargetStore((store) => store.clearTarget);
  const setProjectCloudDefault = useDraftCloudTargetStore((store) => store.setProjectDefault);
  const clearProjectCloudDefault = useDraftCloudTargetStore((store) => store.clearProjectDefault);

  const [open, setOpen] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState<SandboxProviderId | null>(null);
  const [specOverride, setSpecOverride] = useState<SandboxSpec | null>(null);
  const [syncLocalWork, setSyncLocalWork] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [baking, setBaking] = useState(false);
  const [wakingId, setWakingId] = useState<string | null>(null);

  const createSandbox = useAtomCommand(sandboxEnvironment.create, { reportFailure: false });
  const resumeSandbox = useAtomCommand(sandboxEnvironment.resume, { reportFailure: false });
  const bakeBaseSnapshot = useAtomCommand(sandboxEnvironment.bakeBaseSnapshot, {
    reportFailure: false,
  });
  const registerConnection = useAtomCommand(registerSandboxConnectionCommand, {
    reportFailure: false,
  });

  const { sandboxes, refresh } = useManagedSandboxes(open ? environmentId : null);
  const { baseSnapshots, refresh: refreshBaseSnapshots } = useSandboxBaseSnapshots(
    open ? environmentId : null,
  );
  const sourceControlDiscovery = useEnvironmentQuery(
    open
      ? sourceControlEnvironment.discovery({
          environmentId,
          input: {},
        })
      : null,
    useMessages(),
  );

  if (!supportsCloudSandboxes || !canOperate) {
    return null;
  }

  const effectiveProviderId =
    selectedProviderId && providers.some((entry) => entry.id === selectedProviderId)
      ? selectedProviderId
      : (armedCloudTarget?.providerId ?? defaultProviderId);
  const activeProvider = providers.find((entry) => entry.id === effectiveProviderId) ?? null;
  const effectiveSpec =
    specOverride ?? armedCloudTarget?.spec ?? activeProvider?.defaultSpec ?? serverDefaultSpec;
  const resolvedSpec = resolveSandboxSpec(
    effectiveSpec,
    activeProvider ? { spec: activeProvider.defaultSpec } : undefined,
  );
  const effectiveSyncLocalWork = armedCloudTarget?.syncLocalWork ?? syncLocalWork;
  const credentialProfile =
    serverConfig?.settings.sandboxCredentialForwarding ?? DEFAULT_SANDBOX_CREDENTIAL_FORWARDING;
  const repoLabel = formatSandboxRepoLabel(repoUrl);
  const githubProvider = sourceControlDiscovery.data?.sourceControlProviders.find(
    (item) => item.kind === "github",
  );
  const hasCustomGithubPat = Boolean(credentialProfile.githubToken);
  const githubAuthenticated = githubProvider?.auth.status === "authenticated";
  const githubAccount = githubProvider ? Option.getOrNull(githubProvider.auth.account) : null;
  const githubAuthReady =
    activeProvider?.forwardCredentials === true &&
    credentialProfile.forwardGithubToken &&
    (hasCustomGithubPat || githubAuthenticated);

  const matchedBaseSnapshot = matchBaseSnapshotForProject(baseSnapshots, {
    providerId: activeProvider?.id ?? null,
    projectId,
    repoUrl,
  });

  const projectSandboxes = sandboxes.filter(
    (entry) =>
      entry.status !== "destroyed" &&
      (entry.projectId === projectId ||
        (repoLabel !== null && formatSandboxRepoLabel(entry.repoUrl ?? undefined) === repoLabel) ||
        (repoUrl !== undefined && entry.repoUrl === repoUrl)),
  );

  const providerItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));

  const armNewCloudMachine = (overrides?: {
    readonly providerId?: SandboxProviderId;
    readonly spec?: SandboxSpec | null;
    readonly syncLocalWork?: boolean;
  }) => {
    if (!draftTargetKey || !activeProvider) return;
    const customSpec =
      overrides && "spec" in overrides
        ? (overrides.spec ?? undefined)
        : (specOverride ?? (armedCloudTarget?.mode === "new" ? armedCloudTarget.spec : undefined));
    setProjectCloudDefault(projectDefaultKey, draftTargetKey, {
      mode: "new",
      providerId: overrides?.providerId ?? activeProvider.id,
      ...(customSpec ? { spec: customSpec } : {}),
      syncLocalWork: overrides?.syncLocalWork ?? effectiveSyncLocalWork,
    });
  };

  const armExistingCloudMachine = (sandbox: ManagedSandbox) => {
    if (!draftTargetKey) return;
    setDraftCloudTarget(draftTargetKey, {
      mode: "existing",
      providerId: sandbox.providerId,
      spec: sandbox.spec,
      syncLocalWork: false,
      existingSandboxId: sandbox.sandboxId,
      existingEnvironmentId: sandbox.environmentId,
      existingLabel: sandbox.branch ?? sandbox.projectTitle ?? sandbox.sandboxId,
    });
    setOpen(false);
  };

  const handleLaunchNow = async () => {
    if (!activeProvider) return;
    setLaunching(true);
    const result = await createSandbox({
      environmentId,
      input: {
        providerId: activeProvider.id,
        projectId,
        ...(projectName ? { projectTitle: projectName } : {}),
        ...(repoUrl ? { repoUrl } : {}),
        ...(branch ? { branch } : {}),
        threadId,
        spec: effectiveSpec,
        ...(isGitRepo && sourceCwd && effectiveSyncLocalWork
          ? { sourceCwd, syncLocalWork: true }
          : { syncLocalWork: false }),
      },
    });
    setLaunching(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not launch cloud machine`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success") {
      if (result.value.connection) {
        if (draftTargetKey) clearDraftCloudTarget(draftTargetKey);
        await registerConnection(result.value.connection);
        onEnvironmentChange?.(result.value.connection.environmentId);
      } else if (result.value.sandbox.errorMessage) {
        toastManager.add({
          type: "error",
          title: gt`Could not launch cloud machine`,
          description: result.value.sandbox.errorMessage,
        });
        refresh();
        return;
      } else if (draftTargetKey) {
        clearDraftCloudTarget(draftTargetKey);
      }
      toastManager.add({
        type: "success",
        title: gt`Cloud machine launched`,
        description: result.value.localWorkSynced
          ? gt`${{ provider: activeProvider.label }} · ${{ vcpus: resolvedSpec.vcpus }} vCPU · local changes synced`
          : gt`${{ provider: activeProvider.label }} · ${{ vcpus: resolvedSpec.vcpus }} vCPU`,
      });
      refresh();
      setOpen(false);
    }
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

  const handleWake = async (sandbox: ManagedSandbox) => {
    setWakingId(sandbox.sandboxId);
    const result = await resumeSandbox({
      environmentId,
      input: { sandboxId: sandbox.sandboxId },
    });
    setWakingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not wake cloud machine`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success") {
      if (result.value.connection) {
        if (draftTargetKey) clearDraftCloudTarget(draftTargetKey);
        await registerConnection(result.value.connection);
        onEnvironmentChange?.(result.value.connection.environmentId);
      } else if (result.value.sandbox.errorMessage) {
        toastManager.add({
          type: "error",
          title: gt`Could not wake cloud machine`,
          description: result.value.sandbox.errorMessage,
        });
        refresh();
        return;
      } else if (draftTargetKey) {
        clearDraftCloudTarget(draftTargetKey);
      }
      refresh();
      setOpen(false);
    }
  };

  const openCloudSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/sandboxes" });
  };

  const isArmed = armedCloudTarget !== null;
  const triggerLabel = isArmed
    ? armedCloudTarget.mode === "existing"
      ? gt`Cloud: ${{ target: armedCloudTarget.existingLabel ?? armedCloudTarget.existingSandboxId ?? "" }}`
      : gt`Cloud on send · ${{ vcpus: resolvedSpec.vcpus }} vCPU`
    : activeProvider
      ? gt`Launch on ${{ provider: activeProvider.label }} (${{ vcpus: resolvedSpec.vcpus }} vCPU)`
      : gt`Configure cloud machines`;

  const canQuickToggle = Boolean(draftTargetKey && activeProvider);
  const pillContent = (
    <>
      <CloudIcon className={isArmed ? "size-3 text-info-foreground" : "size-3"} />
      <ComposerContextLabel>
        {isArmed ? (
          armedCloudTarget.mode === "existing" ? (
            <T>
              Cloud · <Var>{armedCloudTarget.existingLabel ?? "existing"}</Var>
            </T>
          ) : (
            <T>
              Cloud · <Var>{resolvedSpec.vcpus}</Var> vCPU
            </T>
          )
        ) : (
          <T>Cloud</T>
        )}
      </ComposerContextLabel>
    </>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {canQuickToggle ? (
        <span className="inline-flex shrink-0 items-center" data-composer-context-control>
          <SharedTooltipTrigger
            render={
              <ComposerControl
                size="xs"
                className="rounded-r-none pr-1"
                aria-label={gt`Cloud machine`}
                aria-pressed={isArmed}
                onClick={() => {
                  if (isArmed) {
                    clearProjectCloudDefault(projectDefaultKey, draftTargetKey);
                  } else {
                    armNewCloudMachine();
                  }
                }}
              />
            }
            label={triggerLabel}
          >
            {pillContent}
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <ComposerControl
                    size="xs"
                    className="rounded-l-none px-1"
                    aria-label={gt`Configure cloud machines`}
                    aria-pressed={isArmed}
                  />
                }
              />
            }
            label={gt`Configure cloud machines`}
          >
            <ChevronDownIcon
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground/55"
            />
          </SharedTooltipTrigger>
        </span>
      ) : (
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  size="xs"
                  aria-label={gt`Cloud machine`}
                  aria-pressed={isArmed}
                  data-composer-context-control
                />
              }
            />
          }
          label={triggerLabel}
        >
          {pillContent}
        </SharedTooltipTrigger>
      )}

      <PopoverPopup
        align="start"
        side="top"
        {...composerFloatingLayerProps}
        className="w-[min(25rem,calc(100vw-2rem))]"
      >
        <div className="flex flex-col gap-3 p-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-sm">
              <CloudIcon className="size-4 text-muted-foreground" />
              <T>Cloud machine</T>
              {isArmed ? (
                <Badge variant="info" size="sm">
                  <T>On send</T>
                </Badge>
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              {isArmed && draftTargetKey ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    clearProjectCloudDefault(projectDefaultKey, draftTargetKey);
                  }}
                >
                  <XIcon className="size-3" />
                  <T>Use local</T>
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" onClick={openCloudSettings}>
                <Settings2Icon className="size-3.5" />
                <T>Settings</T>
              </Button>
            </div>
          </div>

          {providers.length === 0 ? (
            <div className="flex flex-col gap-2.5 rounded-md border border-dashed border-border/80 bg-muted/20 p-3">
              <p className="text-xs text-muted-foreground">
                <T>
                  Connect Boat.dev, Vercel Sandbox, or a custom CLI driver to spin up isolated cloud
                  machines for parallel agent runs, typechecks, and builds.
                </T>
              </p>
              <div>
                <Button size="sm" variant="default" onClick={openCloudSettings}>
                  <T>Configure cloud machines</T>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Provider</T>
                </span>
                <Select
                  value={effectiveProviderId ?? undefined}
                  onValueChange={(value: string | null) => {
                    if (!value) return;
                    const nextId = value as SandboxProviderId;
                    setSelectedProviderId(nextId);
                    const nextProvider = providers.find((entry) => entry.id === nextId);
                    setSpecOverride(null);
                    if (isArmed && nextProvider) {
                      armNewCloudMachine({ providerId: nextId, spec: null });
                    }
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

              <SandboxSpecFields
                compact
                spec={effectiveSpec}
                onChange={(next) => {
                  setSpecOverride(next);
                  if (isArmed) armNewCloudMachine({ spec: next });
                }}
              />

              {repoLabel ? (
                <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                      <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{repoLabel}</span>
                    </span>
                    {branch ? (
                      <Badge variant="outline" size="sm" className="max-w-28 shrink-0">
                        <span className="truncate">{branch}</span>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    {activeProvider && !activeProvider.forwardCredentials ? (
                      <>
                        <span className="truncate">
                          <T>Credential forwarding off · public repos only</T>
                        </span>
                        <Button type="button" size="xs" variant="ghost" onClick={openCloudSettings}>
                          <T>Enable</T>
                        </Button>
                      </>
                    ) : !credentialProfile.forwardGithubToken ? (
                      <>
                        <span className="truncate">
                          <T>GitHub auth off · public repos only</T>
                        </span>
                        <Button type="button" size="xs" variant="ghost" onClick={openCloudSettings}>
                          <T>Settings</T>
                        </Button>
                      </>
                    ) : githubAuthReady ? (
                      <span className="truncate">
                        {hasCustomGithubPat ? (
                          <T>Clones via GitHub · custom PAT</T>
                        ) : githubAccount ? (
                          <T>
                            Clones via GitHub · <Var>@{githubAccount}</Var>
                          </T>
                        ) : (
                          <T>Clones via connected GitHub auth</T>
                        )}
                      </span>
                    ) : sourceControlDiscovery.data !== null ? (
                      <>
                        <span className="truncate">
                          <T>GitHub not connected · public repos only</T>
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setOpen(false);
                            void navigate({ to: "/settings/source-control" });
                          }}
                        >
                          <T>Connect</T>
                        </Button>
                      </>
                    ) : (
                      <span className="truncate">
                        <T>Clones from GitHub</T>
                      </span>
                    )}
                  </div>
                </div>
              ) : null}

              {isGitRepo && sourceCwd ? (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">
                      <T>Include unpushed local edits</T>
                    </span>
                    <Switch
                      checked={effectiveSyncLocalWork}
                      onCheckedChange={(checked) => {
                        setSyncLocalWork(checked);
                        if (isArmed) armNewCloudMachine({ syncLocalWork: checked });
                      }}
                    />
                  </label>
                  {effectiveSyncLocalWork ? (
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        Bundles local commits &amp; edits up to 2 MiB on top of the clone. Push
                        larger changes to GitHub instead.
                      </T>
                    </span>
                  ) : null}
                </div>
              ) : null}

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
                      <T>No project base snapshot yet</T>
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
                  {baking ? (
                    <T>Baking…</T>
                  ) : matchedBaseSnapshot ? (
                    <T>Re-bake</T>
                  ) : (
                    <T>Bake base snapshot</T>
                  )}
                </Button>
              </div>

              <div className="flex items-center gap-2">
                {draftTargetKey ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={isArmed ? "outline" : "default"}
                    disabled={!activeProvider}
                    onClick={() => {
                      if (isArmed) {
                        clearProjectCloudDefault(projectDefaultKey, draftTargetKey);
                      } else {
                        armNewCloudMachine();
                        setOpen(false);
                      }
                    }}
                  >
                    <CloudIcon className="size-3.5" />
                    {isArmed ? <T>Switch back to local</T> : <T>Run in Cloud on send</T>}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant={draftTargetKey && !isArmed ? "outline" : "default"}
                  disabled={launching || !activeProvider}
                  onClick={() => void handleLaunchNow()}
                >
                  {launching ? <Spinner className="size-3.5" /> : <PlayIcon className="size-3.5" />}
                  {launching ? <T>Provisioning…</T> : <T>Launch now</T>}
                </Button>
              </div>

              {projectSandboxes.length > 0 ? (
                <>
                  <Separator />
                  <div className="flex flex-col gap-1.5">
                    <span className="font-medium text-xs text-muted-foreground">
                      <T>Project cloud machines</T>
                    </span>
                    <div className="flex flex-col gap-1">
                      {projectSandboxes.slice(0, 4).map((sandbox) => {
                        const isSleeping =
                          sandbox.status === "sleeping" || sandbox.status === "stopped";
                        return (
                          <div
                            key={sandbox.sandboxId}
                            className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate font-medium">
                                {sandbox.branch ?? sandbox.sandboxId}
                              </span>
                              <Badge variant="outline" size="sm">
                                {sandbox.status}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-1">
                              {draftTargetKey ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => armExistingCloudMachine(sandbox)}
                                >
                                  <T>Use on send</T>
                                </Button>
                              ) : null}
                              {isSleeping ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={wakingId === sandbox.sandboxId}
                                  onClick={() => void handleWake(sandbox)}
                                >
                                  <PlayIcon className="size-3" />
                                  <T>Wake</T>
                                </Button>
                              ) : sandbox.environmentId && onEnvironmentChange ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => {
                                    if (sandbox.environmentId) {
                                      onEnvironmentChange(sandbox.environmentId);
                                      setOpen(false);
                                    }
                                  }}
                                >
                                  <T>Connect</T>
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
