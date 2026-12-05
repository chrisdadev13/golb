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
import { CloudIcon, PlayIcon, Settings2Icon } from "lucide-react";
import { T, Var, useGT } from "gt-react";
import { memo, useState } from "react";

import { m as resolveMessage } from "../i18n/messages";
import { useServerConfigs } from "../state/entities";
import {
  registerSandboxConnectionCommand,
  sandboxEnvironment,
  useManagedSandboxes,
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
import { Separator } from "./ui/separator";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Spinner } from "./ui/spinner";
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
  onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}

export const BranchToolbarCloudLauncher = memo(function BranchToolbarCloudLauncher({
  environmentId,
  projectId,
  projectName,
  repoUrl,
  branch,
  threadId,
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

  const [open, setOpen] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState<SandboxProviderId | null>(null);
  const [specOverride, setSpecOverride] = useState<SandboxSpec | null>(null);
  const [launching, setLaunching] = useState(false);
  const [wakingId, setWakingId] = useState<string | null>(null);

  const createSandbox = useAtomCommand(sandboxEnvironment.create, { reportFailure: false });
  const resumeSandbox = useAtomCommand(sandboxEnvironment.resume, { reportFailure: false });
  const registerConnection = useAtomCommand(registerSandboxConnectionCommand, {
    reportFailure: false,
  });

  const { sandboxes, refresh } = useManagedSandboxes(open ? environmentId : null);

  if (!supportsCloudSandboxes || !canOperate) {
    return null;
  }

  const effectiveProviderId =
    selectedProviderId && providers.some((entry) => entry.id === selectedProviderId)
      ? selectedProviderId
      : defaultProviderId;
  const activeProvider = providers.find((entry) => entry.id === effectiveProviderId) ?? null;
  const effectiveSpec = specOverride ?? activeProvider?.defaultSpec ?? serverDefaultSpec;
  const resolvedSpec = resolveSandboxSpec(
    effectiveSpec,
    activeProvider ? { spec: activeProvider.defaultSpec } : undefined,
  );

  const projectSandboxes = sandboxes.filter(
    (entry) =>
      entry.status !== "destroyed" &&
      (entry.projectId === projectId || (repoUrl !== undefined && entry.repoUrl === repoUrl)),
  );

  const providerItems = providers.map((provider) => ({
    value: provider.id,
    label: provider.label,
  }));

  const handleLaunch = async () => {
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
        await registerConnection(result.value.connection);
        onEnvironmentChange?.(result.value.connection.environmentId);
      }
      toastManager.add({
        type: "success",
        title: gt`Cloud machine launched`,
        description: gt`${{ provider: activeProvider.label }} · ${{ vcpus: resolvedSpec.vcpus }} vCPU`,
      });
      refresh();
      setOpen(false);
    }
  };

  const handleWake = async (sandboxId: (typeof projectSandboxes)[number]["sandboxId"]) => {
    setWakingId(sandboxId);
    const result = await resumeSandbox({
      environmentId,
      input: { sandboxId },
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
        await registerConnection(result.value.connection);
        onEnvironmentChange?.(result.value.connection.environmentId);
      }
      refresh();
      setOpen(false);
    }
  };

  const openCloudSettings = () => {
    setOpen(false);
    void navigate({ to: "/settings/sandboxes" });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <ComposerControl
                size="xs"
                aria-label={gt`Cloud machine`}
                data-composer-context-control
              />
            }
          />
        }
        label={
          activeProvider
            ? gt`Launch on ${{ provider: activeProvider.label }} (${{ vcpus: resolvedSpec.vcpus }} vCPU)`
            : gt`Configure cloud machines`
        }
      >
        <CloudIcon className="size-3" />
        <ComposerContextLabel>
          {activeProvider ? (
            <T>
              Cloud · <Var>{resolvedSpec.vcpus}</Var> vCPU
            </T>
          ) : (
            <T>Cloud</T>
          )}
        </ComposerContextLabel>
      </SharedTooltipTrigger>

      <PopoverPopup
        align="start"
        side="top"
        {...composerFloatingLayerProps}
        className="w-[min(24rem,calc(100vw-2rem))]"
      >
        <div className="flex flex-col gap-3 p-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-sm">
              <CloudIcon className="size-4 text-muted-foreground" />
              <T>Cloud machine</T>
            </div>
            <Button size="xs" variant="ghost" onClick={openCloudSettings}>
              <Settings2Icon className="size-3.5" />
              <T>Settings</T>
            </Button>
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
                    if (nextProvider) setSpecOverride(nextProvider.defaultSpec);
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
                onChange={(next) => setSpecOverride(next)}
              />

              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={launching || !activeProvider}
                onClick={() => void handleLaunch()}
              >
                {launching ? <Spinner className="size-3.5" /> : <CloudIcon className="size-3.5" />}
                {launching ? <T>Provisioning cloud machine…</T> : <T>Launch cloud machine</T>}
              </Button>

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
                            {isSleeping ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={wakingId === sandbox.sandboxId}
                                onClick={() => void handleWake(sandbox.sandboxId)}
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
                                <T>Use</T>
                              </Button>
                            ) : null}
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
