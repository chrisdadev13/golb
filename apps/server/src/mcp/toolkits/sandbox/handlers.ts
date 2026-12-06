import {
  isSecretReference,
  OrchestratorMcpFailure,
  SANDBOX_PRESETS,
  type SandboxBaseSnapshot,
  type SandboxConnectionBootstrap,
  type SandboxEnvironmentVariable,
  type SandboxError,
  type SandboxProviderConfig,
  type SandboxSpec,
  type ServerSettings as ServerSettingsModel,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as SandboxOrchestratorService from "../../../sandbox/SandboxOrchestratorService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { SandboxToolkit, type SandboxMcpConnectionSummary } from "./tools.ts";

const SANDBOX_BASE_IMAGE_INFO = {
  workspaceDir: "$HOME/workspace",
  preinstalled: ["t3 CLI", "Claude Code (@anthropic-ai/claude-code)", "Codex (@openai/codex)"],
  autoDetectedPackageManagers: ["vp", "pnpm", "bun", "yarn", "npm"],
} as const;

const hasSecretConfigured = (value: unknown): boolean =>
  isSecretReference(value) || (typeof value === "string" && value.trim().length > 0);

const summarizeProvider = (
  provider: SandboxProviderConfig,
  defaultProviderId: ServerSettingsModel["defaultSandboxProviderId"],
) => ({
  id: provider.id,
  label: provider.label,
  kind: provider.kind,
  isDefault: provider.id === defaultProviderId,
  defaultSpec: provider.defaultSpec,
  defaultRegion: provider.defaultRegion ?? null,
  defaultSnapshotId: provider.defaultSnapshotId ?? null,
  defaultIngressMode: provider.defaultIngressMode ?? null,
  forwardCredentials: provider.forwardCredentials,
  hasCredentialsConfigured:
    provider.kind === "boat"
      ? hasSecretConfigured(provider.apiKey)
      : provider.kind === "vercel"
        ? hasSecretConfigured(provider.apiToken)
        : provider.command.trim().length > 0,
});

const summarizeConfig = (
  settings: ServerSettingsModel,
  baseSnapshots: ReadonlyArray<SandboxBaseSnapshot>,
) => ({
  defaultProviderId: settings.defaultSandboxProviderId,
  providers: settings.sandboxProviders.map((provider) =>
    summarizeProvider(provider, settings.defaultSandboxProviderId),
  ),
  defaultSpec: settings.defaultSandboxSpec,
  installScript: settings.sandboxInstallScript,
  credentialForwarding: {
    forwardGithubToken: settings.sandboxCredentialForwarding.forwardGithubToken,
    hasGithubTokenOverride: hasSecretConfigured(settings.sandboxCredentialForwarding.githubToken),
    forwardAnthropicApiKey: settings.sandboxCredentialForwarding.forwardAnthropicApiKey,
    hasAnthropicApiKey: hasSecretConfigured(settings.sandboxCredentialForwarding.anthropicApiKey),
    forwardOpenaiApiKey: settings.sandboxCredentialForwarding.forwardOpenaiApiKey,
    hasOpenaiApiKey: hasSecretConfigured(settings.sandboxCredentialForwarding.openaiApiKey),
    forwardGeminiApiKey: settings.sandboxCredentialForwarding.forwardGeminiApiKey,
    hasGeminiApiKey: hasSecretConfigured(settings.sandboxCredentialForwarding.geminiApiKey),
    forwardOpenrouterApiKey: settings.sandboxCredentialForwarding.forwardOpenrouterApiKey,
    hasOpenrouterApiKey: hasSecretConfigured(settings.sandboxCredentialForwarding.openrouterApiKey),
  },
  envVars: Object.fromEntries(
    settings.sandboxEnvVars.map((variable) => [
      variable.name,
      variable.sensitive
        ? {
            stored:
              isSecretReference(variable.value) ||
              variable.value.length > 0 ||
              variable.valueRedacted === true,
          }
        : typeof variable.value === "string"
          ? variable.value
          : { stored: true },
    ]),
  ),
  baseSnapshots: [...baseSnapshots],
  baseImageInfo: {
    workspaceDir: SANDBOX_BASE_IMAGE_INFO.workspaceDir,
    preinstalled: [...SANDBOX_BASE_IMAGE_INFO.preinstalled],
    autoDetectedPackageManagers: [...SANDBOX_BASE_IMAGE_INFO.autoDetectedPackageManagers],
  },
});

const preserveExistingEnvVar = (
  variable: SandboxEnvironmentVariable,
): SandboxEnvironmentVariable => {
  if (isSecretReference(variable.value)) return variable;
  if (variable.sensitive && variable.valueRedacted) {
    return { name: variable.name, value: "", sensitive: true, valueRedacted: true };
  }
  return variable;
};

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mapSandboxError = (error: SandboxError): OrchestratorMcpFailure => {
  switch (error.code) {
    case "provider_not_found":
    case "sandbox_not_found":
    case "concurrency_limit":
    case "invalid_state":
    case "unsupported":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: error.detail,
      });
    case "missing_credentials":
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message: error.detail,
      });
    case "provider_request_failed":
    case "bootstrap_failed":
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error.detail,
      });
  }
};

const summarizeConnection = (
  connection: SandboxConnectionBootstrap | null,
  fallbackEnvironmentId: SandboxMcpConnectionSummary["environmentId"],
  fallbackEndpointUrl: string | null,
): SandboxMcpConnectionSummary => ({
  ready: connection !== null,
  environmentId: connection?.environmentId ?? fallbackEnvironmentId,
  httpBaseUrl: connection?.httpBaseUrl ?? fallbackEndpointUrl,
  wsBaseUrl: connection?.wsBaseUrl ?? null,
});

const requireSandboxAccess = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration")) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot manage cloud sandboxes.",
    });
  }
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.capabilities.cloudSandboxes !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Cloud sandboxes are not enabled on this environment.",
    });
  }
  const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
  return { scope, orchestrator };
});

const handlers = {
  t3_sandbox_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .list(
          input.includeDestroyed === undefined
            ? undefined
            : { includeDestroyed: input.includeDestroyed },
        )
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_create: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { scope, orchestrator } = yield* requireSandboxAccess;
      const hasSpecOverrides =
        input.preset !== undefined ||
        input.vcpus !== undefined ||
        input.memoryMb !== undefined ||
        input.diskGb !== undefined ||
        input.region !== undefined ||
        input.snapshotId !== undefined ||
        input.ingressMode !== undefined ||
        input.destroyOnSettle !== undefined;
      const spec: SandboxSpec | undefined = hasSpecOverrides
        ? {
            preset: input.preset ?? "medium",
            ...(input.vcpus !== undefined ? { vcpus: input.vcpus } : {}),
            ...(input.memoryMb !== undefined ? { memoryMb: input.memoryMb } : {}),
            ...(input.diskGb !== undefined ? { diskGb: input.diskGb } : {}),
            ...(input.region !== undefined ? { region: input.region } : {}),
            ...(input.snapshotId !== undefined ? { snapshotId: input.snapshotId } : {}),
            ...(input.ingressMode !== undefined ? { ingressMode: input.ingressMode } : {}),
            ...(input.destroyOnSettle !== undefined
              ? { destroyOnSettle: input.destroyOnSettle }
              : {}),
          }
        : undefined;
      const result = yield* orchestrator
        .create({
          ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.projectTitle !== undefined ? { projectTitle: input.projectTitle } : {}),
          ...(input.repoUrl !== undefined ? { repoUrl: input.repoUrl } : {}),
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.threadId !== undefined
            ? { threadId: input.threadId }
            : scope.thread !== undefined
              ? { threadId: scope.thread.threadId }
              : {}),
          ...(spec !== undefined ? { spec } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
      return {
        sandbox: result.sandbox,
        connection: summarizeConnection(
          result.connection,
          result.sandbox.environmentId,
          result.sandbox.endpointUrl,
        ),
      };
    }),
  ),
  t3_sandbox_pause: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .pause({ sandboxId: input.sandboxId })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_resume: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      const result = yield* orchestrator
        .resume({ sandboxId: input.sandboxId })
        .pipe(Effect.mapError(mapSandboxError));
      return {
        sandbox: result.sandbox,
        connection: summarizeConnection(
          result.connection,
          result.sandbox.environmentId,
          result.sandbox.endpointUrl,
        ),
      };
    }),
  ),
  t3_sandbox_snapshot: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .snapshot({
          sandboxId: input.sandboxId,
          ...(input.name !== undefined ? { name: input.name } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_destroy: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .destroy({
          sandboxId: input.sandboxId,
          ...(input.force !== undefined ? { force: input.force } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_config_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const settings = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
      const { baseSnapshots } = yield* orchestrator
        .listBaseSnapshots()
        .pipe(Effect.mapError(mapSandboxError));
      return summarizeConfig(settings, baseSnapshots);
    }),
  ),
  t3_sandbox_config_update: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const { caller } = yield* check;
        const { orchestrator } = yield* requireSandboxAccess;
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const current = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));

        let nextDefaultProviderId: ServerSettingsPatch["defaultSandboxProviderId"] | undefined;
        let hasDefaultProviderId = false;
        let nextInstallScript: ServerSettingsPatch["sandboxInstallScript"] | undefined;
        let nextDefaultSpec: ServerSettingsPatch["defaultSandboxSpec"] | undefined;
        let nextEnvVarsPatch: ServerSettingsPatch["sandboxEnvVars"] | undefined;

        if (input.defaultProviderId !== undefined) {
          if (
            input.defaultProviderId !== null &&
            !current.sandboxProviders.some((provider) => provider.id === input.defaultProviderId)
          ) {
            return yield* invalid(
              `Sandbox provider "${input.defaultProviderId}" is not configured.`,
            );
          }
          hasDefaultProviderId = true;
          nextDefaultProviderId = input.defaultProviderId;
        }

        if (input.installScript !== undefined) {
          nextInstallScript = input.installScript;
        }

        if (input.defaultSpec !== undefined) {
          const nextPreset = input.defaultSpec.preset ?? current.defaultSandboxSpec.preset;
          const presetChanged =
            input.defaultSpec.preset !== undefined &&
            input.defaultSpec.preset !== current.defaultSandboxSpec.preset;
          const presetDefaults =
            presetChanged && nextPreset !== "custom" ? SANDBOX_PRESETS[nextPreset] : undefined;
          const { region: _omitRegion, ...baseSpec } = current.defaultSandboxSpec;
          const nextRegion =
            input.defaultSpec.region === null
              ? undefined
              : (input.defaultSpec.region ?? current.defaultSandboxSpec.region);
          nextDefaultSpec = {
            ...baseSpec,
            preset: nextPreset,
            ...(input.defaultSpec.vcpus !== undefined
              ? { vcpus: input.defaultSpec.vcpus }
              : presetDefaults
                ? { vcpus: presetDefaults.vcpus }
                : {}),
            ...(input.defaultSpec.memoryMb !== undefined
              ? { memoryMb: input.defaultSpec.memoryMb }
              : presetDefaults
                ? { memoryMb: presetDefaults.memoryMb }
                : {}),
            ...(input.defaultSpec.diskGb !== undefined
              ? { diskGb: input.defaultSpec.diskGb }
              : presetDefaults
                ? { diskGb: presetDefaults.diskGb }
                : {}),
            ...(nextRegion !== undefined ? { region: nextRegion } : {}),
            ...(input.defaultSpec.idleSleepMinutes !== undefined
              ? { idleSleepMinutes: input.defaultSpec.idleSleepMinutes }
              : {}),
            ...(input.defaultSpec.maxLifetimeMinutes !== undefined
              ? { maxLifetimeMinutes: input.defaultSpec.maxLifetimeMinutes }
              : {}),
            ...(input.defaultSpec.persistent !== undefined
              ? { persistent: input.defaultSpec.persistent }
              : {}),
            ...(input.defaultSpec.destroyOnSettle !== undefined
              ? { destroyOnSettle: input.defaultSpec.destroyOnSettle }
              : {}),
          };
        }

        if (input.envVars !== undefined) {
          const existingByName = new Map(
            current.sandboxEnvVars.map((variable) => [variable.name, variable]),
          );
          const entries = Object.entries(input.envVars);
          for (const [name, value] of entries) {
            if (value === null || typeof value === "string") continue;
            if ("stored" in value) {
              const existing = existingByName.get(name);
              const hasStored =
                existing !== undefined &&
                existing.sensitive &&
                (isSecretReference(existing.value) ||
                  existing.value.length > 0 ||
                  existing.valueRedacted === true);
              if (!hasStored) {
                return yield* invalid(`No secret is stored for ${name}.`);
              }
            }
            if ("secretRef" in value && caller?.projectId === undefined) {
              return yield* invalid(
                "A `secretRef` can only be used from the thread that asked for it.",
              );
            }
          }

          const secretRequests = yield* SecretRequests.SecretRequests;
          const nextMap = new Map<string, SandboxEnvironmentVariable>(
            current.sandboxEnvVars.map((variable) => [
              variable.name,
              preserveExistingEnvVar(variable),
            ]),
          );
          for (const [name, value] of entries) {
            if (value === null) {
              nextMap.delete(name);
              continue;
            }
            if (typeof value === "string") {
              nextMap.set(name, { name, value, sensitive: false });
              continue;
            }
            if ("stored" in value) {
              const existing = existingByName.get(name)!;
              nextMap.set(name, preserveExistingEnvVar(existing));
              continue;
            }
            const secret = yield* secretRequests
              .consume({ ref: value.secretRef, projectId: caller!.projectId })
              .pipe(Effect.mapError((error) => invalid(error.message)));
            nextMap.set(name, {
              name,
              value: (value.prefix ?? "") + secret,
              sensitive: true,
            });
          }

          const nextEnvVars = Array.from(nextMap.values());
          if (nextEnvVars.length > 64) {
            return yield* invalid("Cloud machines support at most 64 environment variables.");
          }
          nextEnvVarsPatch = nextEnvVars;
        }

        const patch: ServerSettingsPatch = {
          ...(hasDefaultProviderId
            ? { defaultSandboxProviderId: nextDefaultProviderId ?? null }
            : {}),
          ...(nextInstallScript !== undefined ? { sandboxInstallScript: nextInstallScript } : {}),
          ...(nextDefaultSpec !== undefined ? { defaultSandboxSpec: nextDefaultSpec } : {}),
          ...(nextEnvVarsPatch !== undefined ? { sandboxEnvVars: nextEnvVarsPatch } : {}),
        };

        const saved = yield* settingsService
          .updateSettings(patch)
          .pipe(Effect.mapError(unavailable));
        const { baseSnapshots } = yield* orchestrator
          .listBaseSnapshots()
          .pipe(Effect.mapError(mapSandboxError));
        return summarizeConfig(saved, baseSnapshots);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_sandbox_bake_snapshot: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .bakeBaseSnapshot({
          ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.projectTitle !== undefined ? { projectTitle: input.projectTitle } : {}),
          ...(input.repoUrl !== undefined ? { repoUrl: input.repoUrl } : {}),
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.installCommand !== undefined ? { installCommand: input.installCommand } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SandboxToolkit.tools>;

export const layer = McpToolAccess.toLayer(SandboxToolkit, handlers);
