import {
  EnvironmentId,
  ManagedSandbox,
  OrchestratorMcpFailure,
  ProjectId,
  SandboxBaseSnapshot,
  SandboxEnvironmentVariableName,
  SandboxId,
  SandboxIngressMode,
  SandboxInstallScript,
  SandboxPresetId,
  SandboxProviderId,
  SandboxProviderKind,
  SandboxSpec,
  SecretRef,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SandboxOrchestratorService from "../../../sandbox/SandboxOrchestratorService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ServerEnvironment.ServerEnvironment,
  SandboxOrchestratorService.SandboxOrchestratorService,
];

const configDependencies = [
  ...dependencies,
  ServerSettings.ServerSettingsService,
  ThreadCommandExecutor.ThreadCommandExecutor,
  SecretRequests.SecretRequests,
];

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies,
};

const configShared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: configDependencies,
};

const SandboxEnvValueRead = Schema.Union([
  Schema.String,
  Schema.Struct({ stored: Schema.Boolean }),
]);

const SandboxEnvValueWrite = Schema.Union([
  Schema.String.check(Schema.isMaxLength(4096)),
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ stored: Schema.Literal(true) }),
]);

const SandboxProviderMcpSummary = Schema.Struct({
  id: SandboxProviderId,
  label: TrimmedNonEmptyString,
  kind: SandboxProviderKind,
  isDefault: Schema.Boolean,
  defaultSpec: SandboxSpec,
  defaultRegion: Schema.NullOr(Schema.String),
  defaultSnapshotId: Schema.NullOr(Schema.String),
  defaultIngressMode: Schema.NullOr(SandboxIngressMode),
  forwardCredentials: Schema.Boolean,
  hasCredentialsConfigured: Schema.Boolean,
});

const SandboxConfigSummary = Schema.Struct({
  defaultProviderId: Schema.NullOr(SandboxProviderId),
  providers: Schema.Array(SandboxProviderMcpSummary),
  defaultSpec: SandboxSpec,
  installScript: Schema.String,
  credentialForwarding: Schema.Struct({
    forwardGithubToken: Schema.Boolean,
    hasGithubTokenOverride: Schema.Boolean,
    forwardAnthropicApiKey: Schema.Boolean,
    hasAnthropicApiKey: Schema.Boolean,
    forwardOpenaiApiKey: Schema.Boolean,
    hasOpenaiApiKey: Schema.Boolean,
    forwardGeminiApiKey: Schema.Boolean,
    hasGeminiApiKey: Schema.Boolean,
    forwardOpenrouterApiKey: Schema.Boolean,
    hasOpenrouterApiKey: Schema.Boolean,
  }),
  envVars: Schema.Record(SandboxEnvironmentVariableName, SandboxEnvValueRead),
  baseSnapshots: Schema.Array(SandboxBaseSnapshot),
  baseImageInfo: Schema.Struct({
    workspaceDir: Schema.String,
    preinstalled: Schema.Array(Schema.String),
    autoDetectedPackageManagers: Schema.Array(Schema.String),
  }),
});

/** Safe connection metadata for MCP callers — never exposes raw bootstrap bearer tokens. */
export const SandboxMcpConnectionSummary = Schema.Struct({
  ready: Schema.Boolean,
  environmentId: Schema.NullOr(EnvironmentId),
  httpBaseUrl: Schema.NullOr(Schema.String),
  wsBaseUrl: Schema.NullOr(Schema.String),
});
export type SandboxMcpConnectionSummary = typeof SandboxMcpConnectionSummary.Type;

const SandboxListTool = Tool.make("t3_sandbox_list", {
  ...shared,
  description: "List managed cloud sandboxes and their status, endpoint, and linked environmentId.",
  parameters: Schema.Struct({
    includeDestroyed: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandboxes: Schema.Array(ManagedSandbox),
  }),
})
  .annotate(Tool.Title, "List cloud sandboxes")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SandboxCreateTool = Tool.make("t3_sandbox_create", {
  ...shared,
  description:
    "Provision a cloud sandbox running headless T3 Code. Use `ingressMode:'tunnel'` when the provider has no public HTTPS port.",
  parameters: Schema.Struct({
    providerId: Schema.optional(SandboxProviderId),
    label: Schema.optional(TrimmedNonEmptyString),
    projectId: Schema.optional(ProjectId),
    projectTitle: Schema.optional(TrimmedNonEmptyString),
    repoUrl: Schema.optional(TrimmedNonEmptyString),
    branch: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(ThreadId),
    preset: Schema.optional(SandboxPresetId),
    vcpus: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
    memoryMb: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 512, maximum: 262_144 })),
    ),
    diskGb: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 2048 }))),
    region: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
    snapshotId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    ingressMode: Schema.optional(SandboxIngressMode),
    destroyOnSettle: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    connection: SandboxMcpConnectionSummary,
  }),
})
  .annotate(Tool.Title, "Create a cloud sandbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const SandboxPauseTool = Tool.make("t3_sandbox_pause", {
  ...shared,
  description: "Pause a running cloud sandbox to sleep its compute while keeping its snapshot.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
  }),
})
  .annotate(Tool.Title, "Pause a cloud sandbox")
  .annotate(Tool.Destructive, true);

const SandboxResumeTool = Tool.make("t3_sandbox_resume", {
  ...shared,
  description: "Resume a sleeping cloud sandbox and restart its T3 Code server.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    connection: SandboxMcpConnectionSummary,
  }),
})
  .annotate(Tool.Title, "Resume a cloud sandbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const SandboxSnapshotTool = Tool.make("t3_sandbox_snapshot", {
  ...shared,
  description: "Capture a reusable disk snapshot of a cloud sandbox.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
    name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    snapshotId: TrimmedNonEmptyString,
  }),
})
  .annotate(Tool.Title, "Snapshot a cloud sandbox")
  .annotate(Tool.Destructive, true);

const SandboxDestroyTool = Tool.make("t3_sandbox_destroy", {
  ...shared,
  description: "Destroy a cloud sandbox and release its provider resources.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
    force: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandboxId: SandboxId,
  }),
})
  .annotate(Tool.Title, "Destroy a cloud sandbox")
  .annotate(Tool.Destructive, true);

const SandboxConfigReadTool = Tool.make("t3_sandbox_config_read", {
  ...configShared,
  description:
    "Read cloud machine setup: configured providers, default machine size, persisted install script, credential forwarding flags, custom environment variables (secrets show as `{ stored }`), base snapshots, and what the base image pre-installs.",
  success: SandboxConfigSummary,
})
  .annotate(Tool.Title, "Read cloud machine setup")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SandboxConfigUpdateTool = Tool.make("t3_sandbox_config_update", {
  ...configShared,
  description:
    "Update cloud machine setup (install script, default machine size, default provider, and custom environment variables). Live full-access or default caller only. Omitted fields stay unchanged; pass `installScript: ''` to revert to auto-detection. In `envVars`, a string saves a plain variable, `{ secretRef, prefix? }` from `request_secret` saves an encrypted secret, `{ stored: true }` keeps an existing secret, and `null` removes that variable.",
  parameters: Schema.Struct({
    defaultProviderId: Schema.optional(Schema.NullOr(SandboxProviderId)),
    installScript: Schema.optional(SandboxInstallScript),
    defaultSpec: Schema.optional(
      Schema.Struct({
        preset: Schema.optional(SandboxPresetId),
        vcpus: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
        memoryMb: Schema.optional(
          Schema.Int.check(Schema.isBetween({ minimum: 512, maximum: 262_144 })),
        ),
        diskGb: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 2048 }))),
        region: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64)))),
        idleSleepMinutes: Schema.optional(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
        ),
        maxLifetimeMinutes: Schema.optional(
          Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10_080 })),
        ),
        persistent: Schema.optional(Schema.Boolean),
        destroyOnSettle: Schema.optional(Schema.Boolean),
      }),
    ),
    envVars: Schema.optional(
      Schema.Record(SandboxEnvironmentVariableName, Schema.NullOr(SandboxEnvValueWrite)),
    ),
  }),
  success: SandboxConfigSummary,
})
  .annotate(Tool.Title, "Update cloud machine setup")
  .annotate(Tool.Destructive, true);

const SandboxBakeSnapshotTool = Tool.make("t3_sandbox_bake_snapshot", {
  ...shared,
  description:
    "Build and save a reusable cloud machine base snapshot for a project/repository. Runs the persisted install script (or `installCommand` if given) inside a builder VM and snapshots the result.",
  parameters: Schema.Struct({
    providerId: Schema.optional(SandboxProviderId),
    projectId: Schema.optional(ProjectId),
    projectTitle: Schema.optional(TrimmedNonEmptyString),
    repoUrl: Schema.optional(TrimmedNonEmptyString),
    branch: Schema.optional(TrimmedNonEmptyString),
    installCommand: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(16_384))),
  }),
  success: Schema.Struct({
    baseSnapshot: SandboxBaseSnapshot,
  }),
})
  .annotate(Tool.Title, "Build cloud machine base snapshot")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const SandboxToolkit = Toolkit.make(
  SandboxListTool,
  SandboxCreateTool,
  SandboxPauseTool,
  SandboxResumeTool,
  SandboxSnapshotTool,
  SandboxDestroyTool,
  SandboxConfigReadTool,
  SandboxConfigUpdateTool,
  SandboxBakeSnapshotTool,
);
