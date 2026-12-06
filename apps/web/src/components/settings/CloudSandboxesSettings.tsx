import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
  DEFAULT_SANDBOX_SPEC,
  DEFAULT_SERVER_SETTINGS,
  resolveSandboxSpec,
  type EnvironmentId,
  type ManagedSandbox,
  type ProjectId,
  type SandboxCredentialForwardingProfile,
  type SandboxEnvironmentVariables,
  type SandboxProviderConfig,
  type SandboxProviderId,
  type SandboxProviderKind,
  type SandboxSpec,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import {
  BotIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudIcon,
  FolderGit2Icon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useScratchProject } from "../../hooks/useScratchProject";
import { m as resolveMessage } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import {
  matchBaseSnapshotForProject,
  registerSandboxConnectionCommand,
  sandboxEnvironment,
  useManagedSandboxes,
  useSandboxBaseSnapshots,
} from "../../state/sandbox";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SandboxCredentialForwardingSection } from "./SandboxCredentialForwardingSection";
import { SandboxEnvironmentVariablesSection } from "./SandboxEnvironmentVariablesSection";
import { SandboxProviderEditor, createDraftSandboxProvider } from "./SandboxProviderEditor";
import { SandboxSpecFields } from "./SandboxSpecFields";
import { buildCloudMachineSetupPrompt } from "./sandboxSetup.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

const currentTimeMs = () => Date.now();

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

function formatRelativeAge(iso: string, gt: ReturnType<typeof useGT>): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return gt`just now`;
  if (mins < 60) return gt`${{ count: mins }}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return gt`${{ count: hours }}h ago`;
  const days = Math.floor(hours / 24);
  return gt`${{ count: days }}d ago`;
}

function countEnabledCredentials(profile: SandboxCredentialForwardingProfile): number {
  let count = 0;
  if (profile.forwardGithubToken) count += 1;
  if (profile.forwardAnthropicApiKey) count += 1;
  if (profile.forwardOpenaiApiKey) count += 1;
  if (profile.forwardGeminiApiKey) count += 1;
  if (profile.forwardOpenrouterApiKey) count += 1;
  return count;
}

export function CloudSandboxesSettings() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { openScratchProject } = useScratchProject();
  const { environment, connectedEnvironments } = useSettingsScope();
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const targetEnvironment =
    connectedEnvironments.find((entry) => entry.environmentId === selectedEnvironmentId) ??
    environment ??
    connectedEnvironments[0] ??
    null;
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
  const savedInstallScript = serverSettings?.sandboxInstallScript ?? "";
  const sandboxEnvVars: SandboxEnvironmentVariables = serverSettings?.sandboxEnvVars ?? [];

  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) =>
      environmentId !== null && project.environmentId === environmentId && !project.isScratch,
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
  const startThreadTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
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
  const [launchingAgent, setLaunchingAgent] = useState(false);
  const [busySandboxId, setBusySandboxId] = useState<string | null>(null);
  const [bakingProjectId, setBakingProjectId] = useState<ProjectId | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const [bakeProviderId, setBakeProviderId] = useState<SandboxProviderId | null>(null);
  const [installScriptDraft, setInstallScriptDraft] = useState<{
    readonly envId: EnvironmentId | null;
    readonly base: string;
    readonly value: string;
  } | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const installScript =
    installScriptDraft !== null &&
    installScriptDraft.envId === environmentId &&
    installScriptDraft.base === savedInstallScript
      ? installScriptDraft.value
      : savedInstallScript;
  const installScriptDirty = installScript !== savedInstallScript;

  const existingIds = new Set(providers.map((provider) => provider.id));
  const effectiveBakeProviderId =
    bakeProviderId && providers.some((entry) => entry.id === bakeProviderId)
      ? bakeProviderId
      : (defaultProviderId ?? providers[0]?.id ?? null);
  const activeProvider =
    providers.find((entry) => entry.id === effectiveBakeProviderId) ?? providers[0] ?? null;

  const selectedProject =
    environmentProjects.find((project) => project.id === selectedProjectId) ??
    environmentProjects[0] ??
    null;

  const environmentItems = connectedEnvironments.map((entry) => ({
    value: entry.environmentId,
    label: entry.label,
  }));
  const bakeProviderItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));
  const projectItems = environmentProjects.map((project) => ({
    value: project.id,
    label: project.title,
  }));

  const resolvedDefaultSpec = resolveSandboxSpec(defaultSpec);
  const enabledCredentialsCount = countEnabledCredentials(credentialProfile);
  const activeMachinesCount = sandboxes.filter(
    (entry) => entry.status === "running" || entry.status === "creating",
  ).length;
  const totalHistoryCount = sandboxes.length + baseSnapshots.length;
  const latestBaseSnapshot = [...baseSnapshots].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )[0];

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
    if (result._tag === "Success") {
      if (result.value.connection) {
        await registerConnection(result.value.connection);
      } else if (result.value.sandbox.errorMessage) {
        toastManager.add({
          type: "error",
          title: gt`Could not wake cloud machine`,
          description: result.value.sandbox.errorMessage,
        });
      }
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
    refreshBaseSnapshots();
  };

  const handleSaveInstallScript = async () => {
    const saved = await patchSettings(
      { sandboxInstallScript: installScript },
      gt`Saved install script`,
    );
    if (saved) setInstallScriptDraft(null);
  };

  const handleConfigureWithAgent = async () => {
    if (!environmentId || !targetEnvironment || launchingAgent) return;
    setLaunchingAgent(true);

    const targetProject =
      selectedProject ??
      environmentProjects[0] ??
      (await openScratchProject(environmentId, gt`Could not start cloud setup agent`));
    if (!targetProject) {
      setLaunchingAgent(false);
      return;
    }

    const effectiveSettings = serverSettings ?? DEFAULT_SERVER_SETTINGS;
    const serverProviders =
      appAtomRegistry.get(environmentPresentations.providersByEnvironmentAtom).get(environmentId) ??
      [];
    const projectSettings = resolveProjectSettings(
      effectiveSettings,
      targetProject.id,
      targetProject,
    );
    const configuredDefault = projectSettings.settings.defaultModelSelection ?? null;
    const resolvedModel = resolveNewThreadModelSelection({
      defaultSelection:
        configuredDefault ??
        resolveProjectDefaultProviderModelSelection(
          serverProviders,
          effectiveSettings,
          targetProject.id,
        ),
      fallbackSelection: effectiveSettings.fallbackModelSelection ?? null,
      providers: serverProviders,
      settings: effectiveSettings,
      projectId: targetProject.id,
      now: currentTimeMs(),
    });
    const modelSelection = resolvedModel.selection ?? configuredDefault;
    if (!modelSelection) {
      setLaunchingAgent(false);
      toastManager.add({
        type: "error",
        title: gt`No AI provider configured`,
        description: gt`Enable an AI provider in Settings → Providers before configuring with an agent.`,
      });
      return;
    }

    const prompt = buildCloudMachineSetupPrompt({
      environmentLabel: targetEnvironment.label,
      projectTitle: targetProject.isScratch ? null : targetProject.title,
      repoUrl: targetProject.repositoryIdentity?.locator.remoteUrl ?? null,
      activeProvider,
      existingEnvVarCount: sandboxEnvVars.length,
      hasInstallScript: installScript.trim().length > 0,
    });
    const threadId = newThreadId();
    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    const runtimeMode = projectSettings.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
    const threadTitle = gt`Configure cloud machine`;

    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId,
          role: "user",
          text: prompt,
          attachments: [],
        },
        modelSelection,
        titleSeed: threadTitle,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: targetProject.id,
            title: threadTitle,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    setLaunchingAgent(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not start setup agent`,
        description: failureMessage(result.cause),
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  const handleBakeSelectedProject = async () => {
    if (!environmentId || !effectiveBakeProviderId || !selectedProject) return;
    if (installScriptDirty && canManageProviders) {
      const saved = await patchSettings({ sandboxInstallScript: installScript });
      if (!saved) return;
      setInstallScriptDraft(null);
    }
    setBakingProjectId(selectedProject.id);
    const repoUrl = selectedProject.repositoryIdentity?.locator.remoteUrl;
    const trimmedInstall = installScript.trim();
    const result = await bakeBaseSnapshot({
      environmentId,
      input: {
        providerId: effectiveBakeProviderId,
        projectId: selectedProject.id,
        projectTitle: selectedProject.title,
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

  const addProviderButton = canManageProviders ? (
    <Button size="sm" variant="outline" disabled={saving} onClick={() => openAddProvider("boat")}>
      <PlusIcon className="size-3.5" />
      <T>Add provider</T>
    </Button>
  ) : null;

  if (!targetEnvironment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          <T>Connect an environment to configure cloud sandbox machines.</T>
        </p>
      </SettingsPageContainer>
    );
  }

  const canBuildSnapshot =
    supportsCloudSandboxes &&
    canOperate &&
    effectiveBakeProviderId !== null &&
    selectedProject !== null;

  return (
    <SettingsPageContainer>
      {connectedEnvironments.length > 1 && environmentId ? (
        <div className="flex items-center justify-between gap-3 px-0.5 text-xs text-muted-foreground">
          <span>
            <T>Orchestrating environment</T>
          </span>
          <div className="w-52">
            <Select
              value={environmentId}
              onValueChange={(value: string | null) => {
                if (value) setSelectedEnvironmentId(value as EnvironmentId);
              }}
              items={environmentItems}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {environmentItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      ) : null}

      {canOperate ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <p className="text-sm text-muted-foreground">
              <T>
                Let an agent inspect your repository, write your install script, and set up
                environment variables.
              </T>
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={launchingAgent}
            onClick={() => void handleConfigureWithAgent()}
          >
            {launchingAgent ? <Spinner className="size-3.5" /> : <BotIcon className="size-3.5" />}
            <T>Configure with an agent</T>
          </Button>
        </div>
      ) : null}

      <SettingsSection id="cloud-sandbox-machines" title={gt`Cloud machines`} hideTitle>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            {!supportsCloudSandboxes ? (
              <span className="text-sm text-muted-foreground">
                <T>Restart your T3 server to activate cloud machine orchestration.</T>
              </span>
            ) : providers.length === 0 ? (
              <span className="text-sm text-muted-foreground">
                <T>Connect a cloud provider to spin up isolated agent machines.</T>
              </span>
            ) : latestBaseSnapshot ? (
              <span className="text-sm text-muted-foreground">
                <T>
                  Last snapshot <Var>{formatRelativeAge(latestBaseSnapshot.updatedAt, gt)}</Var>
                </T>
                {activeProvider ? ` · ${activeProvider.label}` : null}
                {activeMachinesCount > 0 ? (
                  <>
                    {" · "}
                    <T>
                      <Var>{activeMachinesCount}</Var> running
                    </T>
                  </>
                ) : null}
              </span>
            ) : (
              <span className="text-sm text-muted-foreground">
                <T>No base snapshot built yet</T>
                {activeProvider ? ` · ${activeProvider.label}` : null}
                {activeMachinesCount > 0 ? (
                  <>
                    {" · "}
                    <T>
                      <Var>{activeMachinesCount}</Var> running
                    </T>
                  </>
                ) : null}
              </span>
            )}
          </div>

          {providers.length === 0 ? (
            addProviderButton
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={!canBuildSnapshot || bakingProjectId !== null}
              onClick={() => void handleBakeSelectedProject()}
            >
              {bakingProjectId !== null ? (
                <Spinner className="size-3.5" />
              ) : (
                <CameraIcon className="size-3.5" />
              )}
              {bakingProjectId !== null ? <T>Building snapshot…</T> : <T>Build snapshot</T>}
            </Button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-4 py-2.5">
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => setHistoryOpen((open) => !open)}
          >
            {historyOpen ? (
              <ChevronDownIcon className="size-3.5 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0" />
            )}
            <span>
              <T>
                Machines &amp; snapshots (<Var>{totalHistoryCount}</Var>)
              </T>
            </span>
          </button>
          {supportsCloudSandboxes && canOperate ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={reconciling}
              onClick={() => void handleReconcile()}
            >
              {reconciling ? <Spinner className="size-3" /> : <RefreshCwIcon className="size-3" />}
              <T>Sync</T>
            </Button>
          ) : null}
        </div>

        {historyOpen ? (
          <div className="flex flex-col divide-y divide-border/55 bg-muted/15">
            {listError ? (
              <p className="px-4 py-3 text-xs text-destructive">{listError}</p>
            ) : !loaded && supportsCloudSandboxes ? (
              <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
                <Spinner className="size-3.5" />
                <T>Loading cloud machines…</T>
              </div>
            ) : sandboxes.length === 0 && baseSnapshots.length === 0 ? (
              <p className="px-4 py-3 text-xs text-muted-foreground">
                <T>No active machines or saved snapshots yet.</T>
              </p>
            ) : (
              <>
                {sandboxes.map((sandbox) => {
                  const resolved = resolveSandboxSpec(sandbox.spec);
                  const isBusy = busySandboxId === sandbox.sandboxId;
                  return (
                    <div
                      key={sandbox.sandboxId}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium">
                            {sandbox.projectTitle ?? sandbox.sandboxId}
                          </span>
                          {sandbox.role === "ci-runner" ? (
                            <Badge variant="outline" size="sm">
                              <T>CI runner</T>
                            </Badge>
                          ) : null}
                          <Badge variant={statusBadgeVariant(sandbox.status)} size="sm">
                            {sandbox.status}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            {sandbox.providerLabel}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          <T>
                            <Var>{resolved.vcpus}</Var> vCPU ·{" "}
                            <Var>{Math.round(resolved.memoryMb / 1024)}</Var> GB RAM
                          </T>
                          {sandbox.branch ? ` · ${sandbox.branch}` : null}
                          {sandbox.snapshotId ? ` · ${sandbox.snapshotId}` : null}
                        </span>
                        {sandbox.errorMessage ? (
                          <span className="text-xs text-destructive">{sandbox.errorMessage}</span>
                        ) : null}
                      </div>

                      {canOperate ? (
                        <div className="flex items-center gap-1">
                          {sandbox.status === "running" ? (
                            <>
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={isBusy}
                                onClick={() => void handlePause(sandbox)}
                              >
                                <PauseIcon className="size-3.5" />
                                <T>Pause</T>
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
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
                              variant="ghost"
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

                {baseSnapshots.map((snap) => (
                  <div
                    key={`${snap.providerId}:${snap.scopeKey}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <CameraIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium text-foreground">
                        {snap.projectTitle ?? snap.scopeKey}
                      </span>
                      <span className="font-mono text-muted-foreground">{snap.snapshotId}</span>
                    </div>
                    <span className="text-muted-foreground">
                      {formatRelativeAge(snap.updatedAt, gt)}
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>
        ) : null}
      </SettingsSection>

      <div className="flex flex-col gap-3">
        <SettingsSection
          id="cloud-sandbox-providers"
          title={gt`Provider`}
          headerAction={providers.length > 0 ? addProviderButton : null}
        >
          {providers.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
              <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
                <CloudIcon className="size-4 shrink-0" />
                <T>Choose a cloud provider to run agent sandboxes</T>
              </div>
              {canManageProviders ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => openAddProvider("boat")}
                  >
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
                    Boat.dev
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => openAddProvider("vercel")}
                  >
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
                    Vercel Sandbox
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => openAddProvider("command")}
                  >
                    <T>Custom</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            providers.map((provider) => {
              const resolved = resolveSandboxSpec(provider.defaultSpec, {
                idleSleepMinutes: provider.defaultIdleSleepMinutes,
                maxLifetimeMinutes: provider.maxLifetimeMinutes,
              });
              const isDefault = provider.id === defaultProviderId;
              return (
                <div
                  key={provider.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{provider.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {providerKindLabel(provider.kind, m)}
                      </span>
                      {isDefault ? (
                        <Badge variant="secondary" size="sm">
                          <T>Default</T>
                        </Badge>
                      ) : null}
                      {provider.forwardCredentials ? (
                        <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
                      ) : null}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      <T>
                        <Var>{resolved.vcpus}</Var> vCPU ·{" "}
                        <Var>{Math.round(resolved.memoryMb / 1024)}</Var> GB RAM
                      </T>
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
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
                        variant="ghost"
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
            })
          )}
        </SettingsSection>

        <FoldedSettingsSection
          id="cloud-sandbox-default-specs"
          headerPlacement="outside"
          title={
            <T>
              Machine defaults (<Var>{resolvedDefaultSpec.vcpus}</Var> vCPU ·{" "}
              <Var>{Math.round(resolvedDefaultSpec.memoryMb / 1024)}</Var> GB ·{" "}
              <Var>{resolvedDefaultSpec.idleSleepMinutes}</Var>m sleep)
            </T>
          }
        >
          <div className="p-4">
            <SandboxSpecFields
              spec={defaultSpec}
              onChange={(nextSpec) => void patchSettings({ defaultSandboxSpec: nextSpec })}
            />
          </div>
        </FoldedSettingsSection>
      </div>

      <div className="flex flex-col gap-3">
        <SettingsSection id="cloud-sandbox-base-snapshots" title={gt`Repositories`}>
          {providers.length > 1 ? (
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="text-xs text-muted-foreground">
                <T>Snapshot provider</T>
              </span>
              <div className="w-48">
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
            </div>
          ) : null}

          <div className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Choose repository to pre-bake</T>
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => refreshBaseSnapshots()}
                aria-label={gt`Refresh snapshots`}
              >
                <RefreshCwIcon className="size-3.5" />
              </Button>
            </div>

            {environmentProjects.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Add a project in this environment to bake a base snapshot for it.</T>
              </p>
            ) : (
              <>
                <Select
                  value={selectedProject?.id ?? undefined}
                  onValueChange={(value: string | null) => {
                    if (value) setSelectedProjectId(value as ProjectId);
                  }}
                  items={projectItems}
                >
                  <SelectTrigger size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {projectItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>

                <div className="flex flex-wrap gap-1.5">
                  {environmentProjects.map((project) => {
                    const repoUrl = project.repositoryIdentity?.locator.remoteUrl;
                    const snap = matchBaseSnapshotForProject(baseSnapshots, {
                      providerId: effectiveBakeProviderId,
                      projectId: project.id,
                      repoUrl,
                    });
                    const isSelected = selectedProject?.id === project.id;
                    return (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() => setSelectedProjectId(project.id)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${
                          isSelected
                            ? "border-border bg-accent text-foreground"
                            : "border-border/60 bg-background/60 text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <FolderGit2Icon className="size-3 shrink-0" />
                        <span className="max-w-52 truncate">{project.title}</span>
                        {snap ? <CheckIcon className="size-3 shrink-0 text-success" /> : null}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </SettingsSection>

        {canManageProviders && environmentId ? (
          <FoldedSettingsSection
            id="cloud-sandbox-credentials"
            headerPlacement="outside"
            title={
              enabledCredentialsCount > 0 ? (
                <T>
                  Credential forwarding (<Var>{enabledCredentialsCount}</Var> enabled)
                </T>
              ) : (
                <T>Credential forwarding</T>
              )
            }
          >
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
          </FoldedSettingsSection>
        ) : null}
      </div>

      <SettingsSection
        id="cloud-sandbox-install-script"
        title={gt`Install software`}
        description={
          <T>
            Base snapshots pre-install T3, Claude Code, Codex, and your repository dependencies. Add
            extra setup commands below, or leave blank to auto-detect your package manager.
          </T>
        }
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <TerminalIcon className="size-3.5" />
            <T>Install script</T>
          </span>
          <div className="flex items-center gap-2">
            <span>
              <T>Runs when building a snapshot</T>
            </span>
            <Popover>
              <PopoverTrigger
                render={
                  <Button type="button" size="xs" variant="ghost">
                    <InfoIcon className="size-3.5" />
                    <T>Environment info</T>
                  </Button>
                }
              />
              <PopoverPopup align="end" width="md">
                <div className="flex flex-col gap-2.5 text-xs">
                  <div className="font-medium text-foreground">
                    <T>Pre-installed in base snapshots</T>
                  </div>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-muted-foreground">
                    <li>
                      <T>
                        <code className="font-mono text-foreground">t3</code> CLI, Claude Code, and
                        Codex
                      </T>
                    </li>
                    <li>
                      <T>
                        Repository cloned into{" "}
                        <code className="font-mono text-foreground">$HOME/workspace</code>
                      </T>
                    </li>
                    <li>
                      <T>
                        Auto-detected package managers when blank:{" "}
                        <code className="font-mono text-foreground">vp</code>,{" "}
                        <code className="font-mono text-foreground">pnpm</code>,{" "}
                        <code className="font-mono text-foreground">bun</code>,{" "}
                        <code className="font-mono text-foreground">yarn</code>,{" "}
                        <code className="font-mono text-foreground">npm</code>
                      </T>
                    </li>
                    <li>
                      <T>
                        Forwarded credentials and configured environment variables are exported
                        before this script runs
                      </T>
                    </li>
                  </ul>
                </div>
              </PopoverPopup>
            </Popover>
          </div>
        </div>
        <div className="bg-background/40 px-3.5 py-2.5 font-mono text-xs leading-relaxed">
          <Textarea
            unstyled
            rows={4}
            spellCheck={false}
            disabled={!canManageProviders || saving}
            aria-label={gt`Install script`}
            className="w-full"
            value={installScript}
            placeholder={gt`# Leave blank to auto-detect (vp i, pnpm, npm, yarn, bun)\nvp i`}
            onChange={(event) =>
              setInstallScriptDraft({
                envId: environmentId,
                base: savedInstallScript,
                value: event.target.value,
              })
            }
          />
        </div>
        {installScriptDirty && canManageProviders ? (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2">
            <span className="text-xs text-muted-foreground">
              <T>Unsaved changes</T>
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => setInstallScriptDraft(null)}
              >
                <T>Discard</T>
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={saving}
                onClick={() => void handleSaveInstallScript()}
              >
                <T>Save script</T>
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsSection>

      {environmentId ? (
        <SandboxEnvironmentVariablesSection
          environmentId={environmentId}
          envVars={sandboxEnvVars}
          canManage={canManageProviders}
          saving={saving}
          onSave={(nextEnvVars, successTitle) =>
            patchSettings({ sandboxEnvVars: nextEnvVars }, successTitle)
          }
        />
      ) : null}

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
