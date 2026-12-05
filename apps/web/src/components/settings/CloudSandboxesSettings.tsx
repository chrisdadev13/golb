import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
  DEFAULT_SANDBOX_SPEC,
  resolveSandboxSpec,
  type EnvironmentId,
  type ManagedSandbox,
  type ProjectId,
  type SandboxCredentialForwardingProfile,
  type SandboxProviderConfig,
  type SandboxProviderId,
  type SandboxProviderKind,
  type SandboxSpec,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import {
  CameraIcon,
  CloudIcon,
  LayersIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import { useProjects } from "../../state/entities";
import {
  matchBaseSnapshotForProject,
  registerSandboxConnectionCommand,
  sandboxEnvironment,
  useManagedSandboxes,
  useSandboxBaseSnapshots,
} from "../../state/sandbox";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { SandboxCredentialForwardingSection } from "./SandboxCredentialForwardingSection";
import { SandboxProviderEditor, createDraftSandboxProvider } from "./SandboxProviderEditor";
import { SandboxSpecFields } from "./SandboxSpecFields";

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
    : String(error);
};

const CUSTOM_COMMAND_LABEL = msg("Custom command");

function providerKindLabel(
  kind: SandboxProviderKind,
  resolve: (message: string) => string,
): string {
  switch (kind) {
    case "vercel":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      return "Vercel Sandbox";
    case "boat":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      return "Boat.dev";
    case "command":
      return resolve(CUSTOM_COMMAND_LABEL);
  }
}

function statusBadgeVariant(
  status: ManagedSandbox["status"],
): "success" | "warning" | "error" | "secondary" | "info" {
  switch (status) {
    case "running":
      return "success";
    case "creating":
      return "info";
    case "sleeping":
    case "stopped":
      return "warning";
    case "error":
      return "error";
    case "destroying":
    case "destroyed":
      return "secondary";
  }
}

export function CloudSandboxesSettings() {
  const gt = useGT();
  const m = useMessages();
  const { environment, connectedEnvironments } = useSettingsScope();
  const targetEnvironment = environment ?? connectedEnvironments[0] ?? null;
  const environmentId: EnvironmentId | null = targetEnvironment?.environmentId ?? null;
  const serverSettings = targetEnvironment?.serverConfig?.settings ?? null;
  const supportsCloudSandboxes =
    targetEnvironment?.serverConfig?.environment.capabilities.cloudSandboxes === true;

  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const providers = serverSettings?.sandboxProviders ?? [];
  const defaultProviderId = serverSettings?.defaultSandboxProviderId ?? null;
  const defaultSpec: SandboxSpec = serverSettings?.defaultSandboxSpec ?? DEFAULT_SANDBOX_SPEC;
  const credentialProfile: SandboxCredentialForwardingProfile =
    serverSettings?.sandboxCredentialForwarding ?? DEFAULT_SANDBOX_CREDENTIAL_FORWARDING;

  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => environmentId !== null && project.environmentId === environmentId,
  );

  const {
    sandboxes,
    loaded,
    error: listError,
    refresh,
  } = useManagedSandboxes(supportsCloudSandboxes ? environmentId : null);
  const { baseSnapshots, refresh: refreshBaseSnapshots } = useSandboxBaseSnapshots(
    supportsCloudSandboxes ? environmentId : null,
  );

  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const pauseSandbox = useAtomCommand(sandboxEnvironment.pause, { reportFailure: false });
  const resumeSandbox = useAtomCommand(sandboxEnvironment.resume, { reportFailure: false });
  const destroySandbox = useAtomCommand(sandboxEnvironment.destroy, { reportFailure: false });
  const snapshotSandbox = useAtomCommand(sandboxEnvironment.snapshot, { reportFailure: false });
  const bakeBaseSnapshot = useAtomCommand(sandboxEnvironment.bakeBaseSnapshot, {
    reportFailure: false,
  });
  const reconcileSandboxes = useAtomCommand(sandboxEnvironment.reconcile, { reportFailure: false });
  const registerConnection = useAtomCommand(registerSandboxConnectionCommand, {
    reportFailure: false,
  });

  const [editing, setEditing] = useState<{
    readonly provider: SandboxProviderConfig;
    readonly isNew: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busySandboxId, setBusySandboxId] = useState<string | null>(null);
  const [bakingProjectId, setBakingProjectId] = useState<ProjectId | null>(null);
  const [bakeProviderId, setBakeProviderId] = useState<SandboxProviderId | null>(null);
  const [bakeInstallCommand, setBakeInstallCommand] = useState("");
  const [reconciling, setReconciling] = useState(false);

  const existingIds = new Set(providers.map((provider) => provider.id));
  const effectiveBakeProviderId =
    bakeProviderId && providers.some((entry) => entry.id === bakeProviderId)
      ? bakeProviderId
      : (defaultProviderId ?? providers[0]?.id ?? null);
  const bakeProviderItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));

  const patchSettings = async (patch: ServerSettingsPatch, successTitle?: string) => {
    if (!environmentId) return false;
    setSaving(true);
    const result = await updateSettings({ environmentId, input: { patch } });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not save cloud machine settings`,
        description: failureMessage(result.cause),
      });
      return false;
    }
    if (successTitle) {
      toastManager.add({ type: "success", title: successTitle });
    }
    return true;
  };

  const handleSaveProvider = async (nextProvider: SandboxProviderConfig) => {
    const nextProviders = editing?.isNew
      ? [...providers, nextProvider]
      : providers.map((entry) => (entry.id === nextProvider.id ? nextProvider : entry));
    const nextDefaultId = defaultProviderId ?? nextProvider.id;
    const saved = await patchSettings(
      {
        sandboxProviders: nextProviders,
        defaultSandboxProviderId: nextDefaultId,
      },
      gt`Saved cloud sandbox provider`,
    );
    if (saved) setEditing(null);
  };

  const handleRemoveProvider = async (providerId: SandboxProviderConfig["id"]) => {
    const nextProviders = providers.filter((entry) => entry.id !== providerId);
    const nextDefaultId =
      defaultProviderId === providerId ? (nextProviders[0]?.id ?? null) : defaultProviderId;
    await patchSettings(
      {
        sandboxProviders: nextProviders,
        defaultSandboxProviderId: nextDefaultId,
      },
      gt`Removed cloud sandbox provider`,
    );
  };

  const handlePause = async (sandbox: ManagedSandbox) => {
    if (!environmentId) return;
    setBusySandboxId(sandbox.sandboxId);
    const result = await pauseSandbox({
      environmentId,
      input: { sandboxId: sandbox.sandboxId },
    });
    setBusySandboxId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not pause cloud machine`,
        description: failureMessage(result.cause),
      });
      return;
    }
    refresh();
  };

  const handleResume = async (sandbox: ManagedSandbox) => {
    if (!environmentId) return;
    setBusySandboxId(sandbox.sandboxId);
    const result = await resumeSandbox({
      environmentId,
      input: { sandboxId: sandbox.sandboxId },
    });
    setBusySandboxId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not wake cloud machine`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success" && result.value.connection) {
      await registerConnection(result.value.connection);
    }
    refresh();
  };

  const handleSnapshot = async (sandbox: ManagedSandbox) => {
    if (!environmentId) return;
    setBusySandboxId(sandbox.sandboxId);
    const result = await snapshotSandbox({
      environmentId,
      input: { sandboxId: sandbox.sandboxId },
    });
    setBusySandboxId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not capture snapshot`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Snapshot saved`,
        description: result.value.snapshotId,
      });
    }
    refresh();
  };

  const handleDestroy = async (sandbox: ManagedSandbox) => {
    if (!environmentId) return;
    setBusySandboxId(sandbox.sandboxId);
    const result = await destroySandbox({
      environmentId,
      input: { sandboxId: sandbox.sandboxId, force: true },
    });
    setBusySandboxId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not destroy cloud machine`,
        description: failureMessage(result.cause),
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Cloud machine destroyed` });
    refresh();
  };

  const handleReconcile = async () => {
    if (!environmentId) return;
    setReconciling(true);
    const result = await reconcileSandboxes({ environmentId, input: {} });
    setReconciling(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not reconcile cloud machines`,
        description: failureMessage(result.cause),
      });
      return;
    }
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Cloud machines synced`,
        description:
          result.value.orphansFound > 0
            ? gt`${{ updated: result.value.updated }} updated, ${{ orphans: result.value.orphansFound }} untracked remote machines detected.`
            : gt`${{ updated: result.value.updated }} updated.`,
      });
    }
    refresh();
  };

  const handleBakeProjectSnapshot = async (project: (typeof environmentProjects)[number]) => {
    if (!environmentId || !effectiveBakeProviderId) return;
    setBakingProjectId(project.id);
    const repoUrl = project.repositoryIdentity?.locator.remoteUrl;
    const trimmedInstall = bakeInstallCommand.trim();
    const result = await bakeBaseSnapshot({
      environmentId,
      input: {
        providerId: effectiveBakeProviderId,
        projectId: project.id,
        projectTitle: project.title,
        ...(repoUrl ? { repoUrl } : {}),
        ...(trimmedInstall ? { installCommand: trimmedInstall } : {}),
      },
    });
    setBakingProjectId(null);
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
        title: gt`Base snapshot saved`,
        description: result.value.baseSnapshot.snapshotId,
      });
      refreshBaseSnapshots();
    }
  };

  const openAddProvider = (kind: SandboxProviderKind) => {
    setEditing({
      provider: createDraftSandboxProvider(kind, existingIds),
      isNew: true,
    });
  };

  if (!targetEnvironment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          <T>Connect an environment to configure cloud sandbox machines.</T>
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="cloud-sandbox-providers"
        title={gt`Sandbox providers`}
        description={
          <T>
            Bring your own cloud sandbox provider (Boat.dev, Vercel Sandbox, or any custom CLI
            driver). New cloud threads boot isolated VMs so builds, typechecks, and parallel agents
            run off your local machine.
          </T>
        }
        headerAction={
          canManageProviders ? (
            <Menu>
              <MenuTrigger render={<Button size="sm" variant="outline" disabled={saving} />}>
                <PlusIcon className="size-3.5" />
                <T>Add provider</T>
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => openAddProvider("boat")}>
                  <T>Boat.dev (Ubuntu VMs)</T>
                </MenuItem>
                <MenuItem onClick={() => openAddProvider("vercel")}>
                  <T>Vercel Sandbox (Firecracker microVMs)</T>
                </MenuItem>
                <MenuItem onClick={() => openAddProvider("command")}>
                  <T>Custom command (Modal, Daytona, Fly, Docker…)</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null
        }
      >
        {providers.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border/80 bg-muted/20 p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <CloudIcon className="size-4 text-muted-foreground" />
              <T>No cloud sandbox providers configured</T>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Add Boat.dev, Vercel Sandbox, or a custom command driver to launch cloud machines
                from the composer.
              </T>
            </p>
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70">
            {providers.map((provider) => {
              const resolved = resolveSandboxSpec(provider.defaultSpec, {
                idleSleepMinutes: provider.defaultIdleSleepMinutes,
                maxLifetimeMinutes: provider.maxLifetimeMinutes,
              });
              const isDefault = provider.id === defaultProviderId;
              return (
                <div
                  key={provider.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-sm">{provider.label}</span>
                      <Badge variant="outline" size="sm">
                        {providerKindLabel(provider.kind, m)}
                      </Badge>
                      {isDefault ? (
                        <Badge variant="info" size="sm">
                          <T>Default</T>
                        </Badge>
                      ) : null}
                      {provider.forwardCredentials ? (
                        <Badge variant="secondary" size="sm">
                          <ShieldCheckIcon className="size-3" />
                          <T>Credentials forwarded</T>
                        </Badge>
                      ) : null}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        Default <Var>{resolved.vcpus}</Var> vCPU ·{" "}
                        <Var>{Math.round(resolved.memoryMb / 1024)}</Var> GB RAM · max{" "}
                        <Var>{provider.maxConcurrentSandboxes}</Var> active
                      </T>
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!isDefault && canManageProviders ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={saving}
                        onClick={() =>
                          void patchSettings(
                            { defaultSandboxProviderId: provider.id },
                            gt`Updated default cloud provider`,
                          )
                        }
                      >
                        <T>Set default</T>
                      </Button>
                    ) : null}
                    {canManageProviders ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={saving}
                        onClick={() => setEditing({ provider, isNew: false })}
                      >
                        <T>Edit</T>
                      </Button>
                    ) : null}
                    {canManageProviders ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => void handleRemoveProvider(provider.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="cloud-sandbox-default-specs"
        title={gt`Default machine specs`}
        description={
          <T>
            Starting size and lifecycle defaults for new cloud threads. You can override these per
            thread directly from the composer.
          </T>
        }
      >
        <div className="max-w-lg rounded-lg border border-border/70 p-4">
          <SandboxSpecFields
            spec={defaultSpec}
            onChange={(nextSpec) => void patchSettings({ defaultSandboxSpec: nextSpec })}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        id="cloud-sandbox-base-snapshots"
        title={gt`Project base snapshots`}
        description={
          <T>
            Pre-bake T3, agent CLIs, and warm project dependencies into a reusable base snapshot so
            new cloud threads boot in seconds.
          </T>
        }
      >
        {!supportsCloudSandboxes || providers.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>Configure a cloud sandbox provider first to bake project base snapshots.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Target provider</T>
                </span>
                <Select
                  value={effectiveBakeProviderId ?? undefined}
                  onValueChange={(value: string | null) => {
                    if (value) setBakeProviderId(value as SandboxProviderId);
                  }}
                  items={bakeProviderItems}
                >
                  <SelectTrigger size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {bakeProviderItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-xs text-muted-foreground">
                  <T>Install command (optional)</T>
                </span>
                <Input
                  value={bakeInstallCommand}
                  placeholder={gt`Auto-detect (vp i, pnpm, npm, yarn, bun)`}
                  onChange={(event) => setBakeInstallCommand(event.target.value)}
                />
              </label>
            </div>

            {environmentProjects.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Add a project in this environment to bake a base snapshot for it.</T>
              </p>
            ) : (
              <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70">
                {environmentProjects.map((project) => {
                  const repoUrl = project.repositoryIdentity?.locator.remoteUrl;
                  const existingSnap = matchBaseSnapshotForProject(baseSnapshots, {
                    providerId: effectiveBakeProviderId,
                    projectId: project.id,
                    repoUrl,
                  });
                  const isBakingThis = bakingProjectId === project.id;
                  return (
                    <div
                      key={project.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <LayersIcon className="size-3.5 text-muted-foreground" />
                          <span className="truncate font-medium text-sm">{project.title}</span>
                          {existingSnap ? (
                            <Badge variant="success" size="sm">
                              {existingSnap.snapshotId}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="truncate text-xs text-muted-foreground">
                          {repoUrl ?? project.workspaceRoot}
                        </span>
                      </div>
                      {canOperate ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBakingThis || bakingProjectId !== null}
                          onClick={() => void handleBakeProjectSnapshot(project)}
                        >
                          {isBakingThis ? (
                            <Spinner className="size-3.5" />
                          ) : (
                            <CameraIcon className="size-3.5" />
                          )}
                          {isBakingThis ? (
                            <T>Baking…</T>
                          ) : existingSnap ? (
                            <T>Re-bake base snapshot</T>
                          ) : (
                            <T>Bake base snapshot</T>
                          )}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </SettingsSection>

      {canManageProviders && environmentId ? (
        <SettingsSection
          id="cloud-sandbox-credentials"
          title={gt`Credential forwarding`}
          description={
            <T>
              Optionally forward your GitHub token and selected LLM API keys into trusted cloud
              sandbox providers without pasting raw secrets into plain environment variable lists.
            </T>
          }
        >
          <div className="max-w-2xl">
            <SandboxCredentialForwardingSection
              key={`${environmentId}:${JSON.stringify(credentialProfile)}`}
              environmentId={environmentId}
              profile={credentialProfile}
              saving={saving}
              onSave={(nextProfile) =>
                void patchSettings(
                  { sandboxCredentialForwarding: nextProfile },
                  gt`Saved cloud credential forwarding profile`,
                )
              }
            />
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection
        id="cloud-sandbox-machines"
        title={gt`Active & sleeping cloud machines`}
        description={
          <T>
            Machines provisioned by this environment. Pause idle VMs to snapshot disk state and stop
            compute billing, or destroy machines you no longer need.
          </T>
        }
        headerAction={
          supportsCloudSandboxes && canOperate ? (
            <Button
              size="xs"
              variant="outline"
              disabled={reconciling}
              onClick={() => void handleReconcile()}
            >
              {reconciling ? (
                <Spinner className="size-3.5" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              <T>Sync status</T>
            </Button>
          ) : null
        }
      >
        {!supportsCloudSandboxes ? (
          <p className="text-xs text-muted-foreground">
            <T>This server version does not advertise cloud sandbox orchestration yet.</T>
          </p>
        ) : listError ? (
          <p className="text-xs text-destructive">{listError}</p>
        ) : !loaded ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <T>Loading cloud machines…</T>
          </div>
        ) : sandboxes.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No active or sleeping cloud machines.</T>
          </p>
        ) : (
          <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70">
            {sandboxes.map((sandbox) => {
              const resolved = resolveSandboxSpec(sandbox.spec);
              const isBusy = busySandboxId === sandbox.sandboxId;
              return (
                <div
                  key={sandbox.sandboxId}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-sm">
                        {sandbox.projectTitle ?? sandbox.sandboxId}
                      </span>
                      <Badge variant={statusBadgeVariant(sandbox.status)} size="sm">
                        {sandbox.status}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {sandbox.providerLabel}
                      </Badge>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        <Var>{resolved.vcpus}</Var> vCPU ·{" "}
                        <Var>{Math.round(resolved.memoryMb / 1024)}</Var> GB RAM
                      </T>
                      {sandbox.branch ? ` · ${sandbox.branch}` : null}
                      {sandbox.snapshotId ? (
                        <>
                          {" · "}
                          <T>
                            snapshot <Var>{sandbox.snapshotId}</Var>
                          </T>
                        </>
                      ) : null}
                    </span>
                    {sandbox.errorMessage ? (
                      <span className="text-xs text-destructive">{sandbox.errorMessage}</span>
                    ) : null}
                  </div>

                  {canOperate ? (
                    <div className="flex items-center gap-1.5">
                      {sandbox.status === "running" ? (
                        <>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handlePause(sandbox)}
                          >
                            <PauseIcon className="size-3.5" />
                            <T>Pause</T>
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handleSnapshot(sandbox)}
                          >
                            <CameraIcon className="size-3.5" />
                            <T>Snapshot</T>
                          </Button>
                        </>
                      ) : sandbox.status === "sleeping" || sandbox.status === "stopped" ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleResume(sandbox)}
                        >
                          <PlayIcon className="size-3.5" />
                          <T>Wake</T>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isBusy}
                        onClick={() => void handleDestroy(sandbox)}
                      >
                        {isBusy ? (
                          <Spinner className="size-3.5" />
                        ) : (
                          <Trash2Icon className="size-3.5" />
                        )}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      {editing && environmentId ? (
        <SandboxProviderEditor
          environmentId={environmentId}
          provider={editing.provider}
          isNew={editing.isNew}
          existingIds={existingIds}
          busy={saving}
          onSave={(next) => void handleSaveProvider(next)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
