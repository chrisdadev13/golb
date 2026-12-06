import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
  DEFAULT_SANDBOX_SPEC,
  resolveSandboxSpec,
  type EnvironmentId,
  type ProjectId,
  type SandboxProviderId,
  type SandboxSpec,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  CloudIcon,
  FolderGit2Icon,
  LayersIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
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
  sandboxEnvironment,
  useDraftCloudTargetStore,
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
  popupSide?: "top" | "bottom";
  environmentId: EnvironmentId;
  projectId: ProjectId;
  projectName?: string | undefined;
  repoUrl?: string | undefined;
  branch?: string | null | undefined;
  draftTargetKey: string;
  sourceCwd?: string | undefined;
  isGitRepo?: boolean | undefined;
}

export const BranchToolbarCloudLauncher = memo(function BranchToolbarCloudLauncher({
  popupSide = "top",
  environmentId,
  projectId,
  projectName,
  repoUrl,
  branch,
  draftTargetKey,
  sourceCwd,
  isGitRepo = false,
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
  const rawArmedCloudTarget = useDraftCloudTargetStore(
    (store) =>
      store.targetsByKey[draftTargetKey] ?? store.projectDefaultsByKey[projectDefaultKey] ?? null,
  );
  const armedCloudTarget =
    rawArmedCloudTarget && providers.some((entry) => entry.id === rawArmedCloudTarget.providerId)
      ? rawArmedCloudTarget
      : null;
  const setProjectCloudDefault = useDraftCloudTargetStore((store) => store.setProjectDefault);

  const [open, setOpen] = useState(false);
  const [baking, setBaking] = useState(false);

  const bakeBaseSnapshot = useAtomCommand(sandboxEnvironment.bakeBaseSnapshot, {
    reportFailure: false,
  });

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

  if (!supportsCloudSandboxes || !canOperate || !armedCloudTarget || providers.length === 0) {
    return null;
  }

  const effectiveProviderId = providers.some((entry) => entry.id === armedCloudTarget.providerId)
    ? armedCloudTarget.providerId
    : defaultProviderId;
  const activeProvider = providers.find((entry) => entry.id === effectiveProviderId) ?? null;
  const effectiveSpec = armedCloudTarget.spec ?? activeProvider?.defaultSpec ?? serverDefaultSpec;
  const resolvedSpec = resolveSandboxSpec(
    effectiveSpec,
    activeProvider ? { spec: activeProvider.defaultSpec } : undefined,
  );
  const effectiveSyncLocalWork = armedCloudTarget.syncLocalWork;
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

  const providerItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));

  const updateCloudTarget = (overrides: {
    readonly providerId?: SandboxProviderId;
    readonly spec?: SandboxSpec;
    readonly syncLocalWork?: boolean;
  }) => {
    if (!activeProvider) return;
    setProjectCloudDefault(projectDefaultKey, draftTargetKey, {
      mode: "new",
      providerId: overrides.providerId ?? activeProvider.id,
      spec: overrides.spec ?? effectiveSpec,
      syncLocalWork: overrides.syncLocalWork ?? effectiveSyncLocalWork,
    });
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

  const openCloudSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/sandboxes" });
  };

  const triggerTooltip = activeProvider
    ? gt`${{ provider: activeProvider.label }} · ${{ vcpus: resolvedSpec.vcpus }} vCPU`
    : gt`Cloud machine options`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ComposerControl
                size="xs"
                aria-label={gt`Cloud machine options`}
                data-composer-context-control
              />
            }
          />
        }
        label={triggerTooltip}
      >
        <SlidersHorizontalIcon className="size-3 shrink-0" aria-hidden="true" />
        <ComposerContextLabel>
          {providers.length > 1 && activeProvider ? (
            <T>
              <Var>{activeProvider.label}</Var> · <Var>{resolvedSpec.vcpus}</Var> vCPU
            </T>
          ) : (
            <T>
              <Var>{resolvedSpec.vcpus}</Var> vCPU
            </T>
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
                <CloudIcon className="size-4 text-info-foreground" />
                <T>New cloud machine</T>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>Spins up a fresh machine for this thread on send.</T>
              </p>
            </div>
            <Button size="xs" variant="ghost" onClick={openCloudSettings}>
              <Settings2Icon className="size-3.5" />
              <T>Settings</T>
            </Button>
          </div>

          {providers.length > 1 ? (
            <div className="flex flex-col gap-1.5">
              <span className="font-medium text-xs text-muted-foreground">
                <T>Provider</T>
              </span>
              <Select
                value={effectiveProviderId ?? undefined}
                onValueChange={(value: string | null) => {
                  if (!value) return;
                  const nextId = value as SandboxProviderId;
                  const nextProvider = providers.find((entry) => entry.id === nextId);
                  if (!nextProvider) return;
                  updateCloudTarget({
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
              updateCloudTarget({ spec: next });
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
                    updateCloudTarget({ syncLocalWork: checked });
                  }}
                />
              </label>
              {effectiveSyncLocalWork ? (
                <span className="text-2xs text-muted-foreground">
                  <T>
                    Bundles local commits &amp; edits up to 2 MiB on top of the clone. Push larger
                    changes to GitHub instead.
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
              {baking ? <T>Baking…</T> : matchedBaseSnapshot ? <T>Re-bake</T> : <T>Bake</T>}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
});
