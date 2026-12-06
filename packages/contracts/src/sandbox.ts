import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

export const SandboxProviderId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
);
export type SandboxProviderId = typeof SandboxProviderId.Type;

export const SandboxId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type SandboxId = typeof SandboxId.Type;

export const SandboxProviderKind = Schema.Literals(["vercel", "boat", "command"]);
export type SandboxProviderKind = typeof SandboxProviderKind.Type;

export const SandboxPresetId = Schema.Literals(["small", "medium", "large", "xl", "custom"]);
export type SandboxPresetId = typeof SandboxPresetId.Type;

export const SandboxIngressMode = Schema.Literals(["direct", "tunnel"]);
export type SandboxIngressMode = typeof SandboxIngressMode.Type;

export const SandboxRole = Schema.Literals(["environment", "ci-runner"]);
export type SandboxRole = typeof SandboxRole.Type;

export const SANDBOX_PRESETS = {
  small: { vcpus: 2, memoryMb: 4096, diskGb: 20 },
  medium: { vcpus: 4, memoryMb: 8192, diskGb: 40 },
  large: { vcpus: 8, memoryMb: 16384, diskGb: 80 },
  xl: { vcpus: 16, memoryMb: 32768, diskGb: 160 },
} as const;

export const SandboxEnvironmentVariableName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/),
);
export type SandboxEnvironmentVariableName = typeof SandboxEnvironmentVariableName.Type;

export const SandboxEnvEntry = Schema.Struct({
  name: SandboxEnvironmentVariableName,
  value: Schema.String.check(Schema.isMaxLength(4096)),
});
export type SandboxEnvEntry = typeof SandboxEnvEntry.Type;

const SandboxEnvironmentVariableValue = Schema.Struct({
  name: SandboxEnvironmentVariableName,
  value: Schema.Union([Schema.String.check(Schema.isMaxLength(4096)), SecretReference]),
  sensitive: Schema.Boolean,
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});

// Encode secret references beside an empty string so older clients/servers still decode the array.
const StoredSandboxEnvironmentVariable = Schema.Struct({
  name: SandboxEnvironmentVariableName,
  value: Schema.String.check(Schema.isMaxLength(4096)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
  secret: Schema.optionalKey(SecretReference),
});

export const SandboxEnvironmentVariable = StoredSandboxEnvironmentVariable.pipe(
  Schema.decodeTo(
    Schema.toType(SandboxEnvironmentVariableValue),
    SchemaTransformation.transform<
      typeof SandboxEnvironmentVariableValue.Type,
      typeof StoredSandboxEnvironmentVariable.Type
    >({
      decode: ({ secret, ...variable }) =>
        secret === undefined ? variable : { ...variable, value: secret, sensitive: true },
      encode: ({ value, ...variable }) =>
        typeof value === "string"
          ? { ...variable, value }
          : { ...variable, value: "", secret: value },
    }),
  ),
);
export type SandboxEnvironmentVariable = typeof SandboxEnvironmentVariable.Type;

const uniqueSandboxEnvVarNames = Schema.makeFilter(
  (variables: ReadonlyArray<{ readonly name: string }>) =>
    new Set(variables.map((variable) => variable.name)).size === variables.length ||
    "Sandbox environment variable names must be unique.",
);

export const SandboxEnvironmentVariables = Schema.Array(SandboxEnvironmentVariable).check(
  Schema.isMaxLength(64),
  uniqueSandboxEnvVarNames,
);
export type SandboxEnvironmentVariables = typeof SandboxEnvironmentVariables.Type;

export const SandboxInstallScript = Schema.String.check(Schema.isMaxLength(16_384));
export type SandboxInstallScript = typeof SandboxInstallScript.Type;

export const SandboxSpec = Schema.Struct({
  preset: SandboxPresetId.pipe(Schema.withDecodingDefaultKey(Effect.succeed("medium" as const))),
  vcpus: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
  memoryMb: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 512, maximum: 262_144 })),
  ),
  diskGb: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 2048 }))),
  region: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  snapshotId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  persistent: Schema.optionalKey(Schema.Boolean),
  idleSleepMinutes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  ),
  maxLifetimeMinutes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10_080 })),
  ),
  destroyOnSettle: Schema.optionalKey(Schema.Boolean),
  ingressMode: Schema.optionalKey(SandboxIngressMode),
  envVars: Schema.optionalKey(Schema.Array(SandboxEnvEntry).check(Schema.isMaxLength(64))),
});
export type SandboxSpec = typeof SandboxSpec.Type;

export const DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES = 15;
export const DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES = 30;

export const DEFAULT_SANDBOX_SPEC: SandboxSpec = {
  preset: "medium",
  vcpus: SANDBOX_PRESETS.medium.vcpus,
  memoryMb: SANDBOX_PRESETS.medium.memoryMb,
  diskGb: SANDBOX_PRESETS.medium.diskGb,
  persistent: true,
  idleSleepMinutes: DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
  maxLifetimeMinutes: DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
  destroyOnSettle: true,
};

export interface ResolvedSandboxSpec {
  readonly preset: SandboxPresetId;
  readonly vcpus: number;
  readonly memoryMb: number;
  readonly diskGb: number;
  readonly region: string | undefined;
  readonly snapshotId: string | undefined;
  readonly persistent: boolean;
  readonly idleSleepMinutes: number;
  readonly maxLifetimeMinutes: number;
  readonly destroyOnSettle: boolean;
  readonly ingressMode: SandboxIngressMode;
  readonly envVars: ReadonlyArray<SandboxEnvEntry>;
}

export function resolveSandboxSpec(
  spec?: SandboxSpec,
  defaults?: {
    readonly spec?: SandboxSpec;
    readonly region?: string;
    readonly snapshotId?: string;
    readonly idleSleepMinutes?: number;
    readonly maxLifetimeMinutes?: number;
    readonly ingressMode?: SandboxIngressMode;
  },
): ResolvedSandboxSpec {
  const preset = spec?.preset ?? defaults?.spec?.preset ?? "medium";
  const presetValues = preset === "custom" ? SANDBOX_PRESETS.medium : SANDBOX_PRESETS[preset];
  return {
    preset,
    vcpus:
      spec?.vcpus ??
      (preset === "custom" ? defaults?.spec?.vcpus : undefined) ??
      presetValues.vcpus,
    memoryMb:
      spec?.memoryMb ??
      (preset === "custom" ? defaults?.spec?.memoryMb : undefined) ??
      presetValues.memoryMb,
    diskGb:
      spec?.diskGb ??
      (preset === "custom" ? defaults?.spec?.diskGb : undefined) ??
      presetValues.diskGb,
    region: spec?.region ?? defaults?.spec?.region ?? defaults?.region,
    snapshotId: spec?.snapshotId ?? defaults?.spec?.snapshotId ?? defaults?.snapshotId,
    persistent: spec?.persistent ?? defaults?.spec?.persistent ?? true,
    idleSleepMinutes:
      spec?.idleSleepMinutes ??
      defaults?.spec?.idleSleepMinutes ??
      defaults?.idleSleepMinutes ??
      DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES,
    maxLifetimeMinutes:
      spec?.maxLifetimeMinutes ??
      defaults?.spec?.maxLifetimeMinutes ??
      defaults?.maxLifetimeMinutes ??
      DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
    destroyOnSettle: spec?.destroyOnSettle ?? defaults?.spec?.destroyOnSettle ?? true,
    ingressMode:
      spec?.ingressMode ?? defaults?.spec?.ingressMode ?? defaults?.ingressMode ?? "direct",
    envVars: spec?.envVars ?? defaults?.spec?.envVars ?? [],
  };
}

const SandboxProviderCommonFields = {
  id: SandboxProviderId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  defaultRegion: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  defaultSnapshotId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  defaultIngressMode: Schema.optionalKey(SandboxIngressMode),
  defaultSpec: SandboxSpec.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SANDBOX_SPEC)),
  ),
  maxConcurrentSandboxes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(5)),
  ),
  defaultIdleSleepMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SANDBOX_IDLE_SLEEP_MINUTES)),
  ),
  maxLifetimeMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10_080 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES)),
  ),
  /** Explicit opt-in to forward the settings-level credential profile into this provider's sandboxes. */
  forwardCredentials: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
};

export const SandboxCredentialForwardingProfile = Schema.Struct({
  /** Forward GitHub token as GH_TOKEN / GITHUB_TOKEN and configure HTTPS git auth. */
  forwardGithubToken: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  githubToken: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Forward Anthropic API key as ANTHROPIC_API_KEY. */
  forwardAnthropicApiKey: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  anthropicApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Forward OpenAI API key as OPENAI_API_KEY. */
  forwardOpenaiApiKey: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  openaiApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Forward Gemini API key as GEMINI_API_KEY / GOOGLE_API_KEY. */
  forwardGeminiApiKey: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  geminiApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  /** Forward OpenRouter API key as OPENROUTER_API_KEY. */
  forwardOpenrouterApiKey: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  openrouterApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
});
export type SandboxCredentialForwardingProfile = typeof SandboxCredentialForwardingProfile.Type;

export const DEFAULT_SANDBOX_CREDENTIAL_FORWARDING: SandboxCredentialForwardingProfile = {
  forwardGithubToken: true,
  githubToken: "",
  forwardAnthropicApiKey: false,
  anthropicApiKey: "",
  forwardOpenaiApiKey: false,
  openaiApiKey: "",
  forwardGeminiApiKey: false,
  geminiApiKey: "",
  forwardOpenrouterApiKey: false,
  openrouterApiKey: "",
};

export const VercelSandboxProviderConfig = Schema.Struct({
  kind: Schema.Literal("vercel"),
  ...SandboxProviderCommonFields,
  /** Vercel API token, stored encrypted or read from a secret provider. Falls back to VERCEL_TOKEN. */
  apiToken: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  teamId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  projectId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  apiBaseUrl: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isPattern(/^https?:\/\/[^\s/]+/)),
  ),
});
export type VercelSandboxProviderConfig = typeof VercelSandboxProviderConfig.Type;

export const BoatSandboxProviderConfig = Schema.Struct({
  kind: Schema.Literal("boat"),
  ...SandboxProviderCommonFields,
  /** Boat.dev API key (`boat_...`), stored encrypted or read from a secret provider. Falls back to BOAT_API_KEY. */
  apiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
  apiBaseUrl: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isPattern(/^https?:\/\/[^\s/]+/)),
  ),
  defaultEnvironment: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type BoatSandboxProviderConfig = typeof BoatSandboxProviderConfig.Type;

export const CommandSandboxProviderConfig = Schema.Struct({
  kind: Schema.Literal("command"),
  ...SandboxProviderCommonFields,
  /**
   * Executable or shell command that speaks the T3 sandbox JSON protocol on stdin/stdout
   * (`create`, `status`, `pause`, `resume`, `snapshot`, `destroy`, `list`, `test`).
   */
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  workingDirectory: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(1024))),
});
export type CommandSandboxProviderConfig = typeof CommandSandboxProviderConfig.Type;

export const SandboxProviderConfig = Schema.Union([
  VercelSandboxProviderConfig,
  BoatSandboxProviderConfig,
  CommandSandboxProviderConfig,
]);
export type SandboxProviderConfig = typeof SandboxProviderConfig.Type;

const uniqueSandboxProviderIds = Schema.makeFilter(
  (providers: ReadonlyArray<{ readonly id: string }>) =>
    new Set(providers.map((provider) => provider.id)).size === providers.length ||
    "Sandbox provider ids must be unique.",
);

export const SandboxProviderConfigs =
  Schema.Array(SandboxProviderConfig).check(uniqueSandboxProviderIds);
export type SandboxProviderConfigs = typeof SandboxProviderConfigs.Type;

export const SandboxStatus = Schema.Literals([
  "creating",
  "running",
  "sleeping",
  "stopped",
  "destroying",
  "destroyed",
  "error",
]);
export type SandboxStatus = typeof SandboxStatus.Type;

export const ManagedSandbox = Schema.Struct({
  sandboxId: SandboxId,
  providerId: SandboxProviderId,
  providerKind: SandboxProviderKind,
  providerLabel: TrimmedNonEmptyString,
  externalId: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(EnvironmentId),
  projectId: Schema.NullOr(ProjectId),
  projectTitle: Schema.NullOr(Schema.String),
  repoUrl: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  role: Schema.optionalKey(SandboxRole),
  status: SandboxStatus,
  endpointUrl: Schema.NullOr(Schema.String),
  spec: SandboxSpec,
  snapshotId: Schema.NullOr(Schema.String),
  errorMessage: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastActiveAt: Schema.NullOr(IsoDateTime),
});
export type ManagedSandbox = typeof ManagedSandbox.Type;

/**
 * One-time connection credentials returned immediately after creating or resuming a sandbox.
 * Never persisted in `sandbox.list` read models.
 */
export const SandboxConnectionBootstrap = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  httpBaseUrl: TrimmedNonEmptyString,
  wsBaseUrl: TrimmedNonEmptyString,
  token: TrimmedNonEmptyString,
});
export type SandboxConnectionBootstrap = typeof SandboxConnectionBootstrap.Type;

export const SandboxListInput = Schema.Struct({
  includeDestroyed: Schema.optionalKey(Schema.Boolean),
});
export type SandboxListInput = typeof SandboxListInput.Type;

export const SandboxListResult = Schema.Struct({
  sandboxes: Schema.Array(ManagedSandbox),
});
export type SandboxListResult = typeof SandboxListResult.Type;

export const SandboxCreateInput = Schema.Struct({
  providerId: Schema.optionalKey(SandboxProviderId),
  projectId: Schema.optionalKey(ProjectId),
  projectTitle: Schema.optionalKey(TrimmedNonEmptyString),
  repoUrl: Schema.optionalKey(TrimmedNonEmptyString),
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: Schema.optionalKey(ThreadId),
  label: Schema.optionalKey(TrimmedNonEmptyString),
  spec: Schema.optionalKey(SandboxSpec),
  /** Optional local checkout / worktree path whose unpushed commits & dirty files are bundled into the sandbox when `syncLocalWork` is enabled. */
  sourceCwd: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  /** Opt-in to bundle local unpushed commits and dirty changes on top of the cloned repository. Defaults to false (clean remote clone). */
  syncLocalWork: Schema.optionalKey(Schema.Boolean),
});
export type SandboxCreateInput = typeof SandboxCreateInput.Type;

export const SandboxCreateResult = Schema.Struct({
  sandbox: ManagedSandbox,
  connection: Schema.NullOr(SandboxConnectionBootstrap),
  localWorkSynced: Schema.optionalKey(Schema.Boolean),
});
export type SandboxCreateResult = typeof SandboxCreateResult.Type;

export const SandboxBaseSnapshot = Schema.Struct({
  providerId: SandboxProviderId,
  scopeKey: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  projectTitle: Schema.NullOr(Schema.String),
  repoUrl: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  snapshotId: TrimmedNonEmptyString,
  installCommand: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SandboxBaseSnapshot = typeof SandboxBaseSnapshot.Type;

export const SandboxListBaseSnapshotsInput = Schema.Struct({
  providerId: Schema.optionalKey(SandboxProviderId),
});
export type SandboxListBaseSnapshotsInput = typeof SandboxListBaseSnapshotsInput.Type;

export const SandboxListBaseSnapshotsResult = Schema.Struct({
  baseSnapshots: Schema.Array(SandboxBaseSnapshot),
});
export type SandboxListBaseSnapshotsResult = typeof SandboxListBaseSnapshotsResult.Type;

export const SandboxBakeBaseSnapshotInput = Schema.Struct({
  providerId: Schema.optionalKey(SandboxProviderId),
  projectId: Schema.optionalKey(ProjectId),
  projectTitle: Schema.optionalKey(TrimmedNonEmptyString),
  repoUrl: Schema.optionalKey(TrimmedNonEmptyString),
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  installCommand: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(16_384))),
  spec: Schema.optionalKey(SandboxSpec),
});
export type SandboxBakeBaseSnapshotInput = typeof SandboxBakeBaseSnapshotInput.Type;

export const SandboxBakeBaseSnapshotResult = Schema.Struct({
  baseSnapshot: SandboxBaseSnapshot,
});
export type SandboxBakeBaseSnapshotResult = typeof SandboxBakeBaseSnapshotResult.Type;

export const SandboxIdInput = Schema.Struct({
  sandboxId: SandboxId,
});
export type SandboxIdInput = typeof SandboxIdInput.Type;

export const SandboxPauseResult = Schema.Struct({
  sandbox: ManagedSandbox,
});
export type SandboxPauseResult = typeof SandboxPauseResult.Type;

export const SandboxResumeResult = Schema.Struct({
  sandbox: ManagedSandbox,
  connection: Schema.NullOr(SandboxConnectionBootstrap),
});
export type SandboxResumeResult = typeof SandboxResumeResult.Type;

export const SandboxDestroyInput = Schema.Struct({
  sandboxId: SandboxId,
  force: Schema.optionalKey(Schema.Boolean),
});
export type SandboxDestroyInput = typeof SandboxDestroyInput.Type;

export const SandboxDestroyResult = Schema.Struct({
  sandboxId: SandboxId,
});
export type SandboxDestroyResult = typeof SandboxDestroyResult.Type;

export const SandboxSnapshotInput = Schema.Struct({
  sandboxId: SandboxId,
  name: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type SandboxSnapshotInput = typeof SandboxSnapshotInput.Type;

export const SandboxSnapshotResult = Schema.Struct({
  sandbox: ManagedSandbox,
  snapshotId: TrimmedNonEmptyString,
});
export type SandboxSnapshotResult = typeof SandboxSnapshotResult.Type;

export const SandboxReconcileInput = Schema.Struct({
  providerId: Schema.optionalKey(SandboxProviderId),
});
export type SandboxReconcileInput = typeof SandboxReconcileInput.Type;

export const SandboxReconcileResult = Schema.Struct({
  updated: Schema.Int,
  orphansFound: Schema.Int,
  sandboxes: Schema.Array(ManagedSandbox),
});
export type SandboxReconcileResult = typeof SandboxReconcileResult.Type;

export const SandboxTestProviderInput = Schema.Struct({
  providerId: Schema.optionalKey(SandboxProviderId),
  provider: Schema.optionalKey(SandboxProviderConfig),
});
export type SandboxTestProviderInput = typeof SandboxTestProviderInput.Type;

export const SandboxTestProviderResult = Schema.Struct({
  ok: Schema.Boolean,
  providerKind: SandboxProviderKind,
  accountLabel: Schema.NullOr(Schema.String),
  detail: Schema.String,
});
export type SandboxTestProviderResult = typeof SandboxTestProviderResult.Type;

export const ThreadCiModeConfig = Schema.Struct({
  threadId: ThreadId,
  enabled: Schema.Boolean,
  providerId: Schema.optionalKey(SandboxProviderId),
  spec: Schema.optionalKey(SandboxSpec),
  strictLocalGuard: Schema.optionalKey(Schema.Boolean),
  updatedAt: IsoDateTime,
});
export type ThreadCiModeConfig = typeof ThreadCiModeConfig.Type;

export const SandboxGetThreadCiModeInput = Schema.Struct({
  threadId: ThreadId,
});
export type SandboxGetThreadCiModeInput = typeof SandboxGetThreadCiModeInput.Type;

export const SandboxGetThreadCiModeResult = Schema.Struct({
  config: Schema.NullOr(ThreadCiModeConfig),
  runner: Schema.NullOr(ManagedSandbox),
});
export type SandboxGetThreadCiModeResult = typeof SandboxGetThreadCiModeResult.Type;

export const SandboxSetThreadCiModeInput = Schema.Struct({
  threadId: ThreadId,
  enabled: Schema.Boolean,
  providerId: Schema.optionalKey(SandboxProviderId),
  spec: Schema.optionalKey(SandboxSpec),
  strictLocalGuard: Schema.optionalKey(Schema.Boolean),
});
export type SandboxSetThreadCiModeInput = typeof SandboxSetThreadCiModeInput.Type;

export const SandboxSetThreadCiModeResult = Schema.Struct({
  config: ThreadCiModeConfig,
  runner: Schema.NullOr(ManagedSandbox),
});
export type SandboxSetThreadCiModeResult = typeof SandboxSetThreadCiModeResult.Type;

export const SandboxCiExecInput = Schema.Struct({
  threadId: ThreadId,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
  cwd: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 1_800_000 })),
  ),
  syncBack: Schema.optionalKey(Schema.Boolean),
});
export type SandboxCiExecInput = typeof SandboxCiExecInput.Type;

export const SandboxCiExecResult = Schema.Struct({
  sandboxId: SandboxId,
  exitCode: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
  durationMs: Schema.Int,
  syncedUpCount: Schema.Int,
  syncedBackFiles: Schema.Array(Schema.String),
  syncConflicts: Schema.Array(Schema.String),
  runnerBooted: Schema.Boolean,
  runnerResumed: Schema.Boolean,
});
export type SandboxCiExecResult = typeof SandboxCiExecResult.Type;

export class SandboxError extends Schema.TaggedError<SandboxError>()("SandboxError", {
  operation: Schema.Literals([
    "list",
    "create",
    "status",
    "pause",
    "resume",
    "destroy",
    "snapshot",
    "bakeBaseSnapshot",
    "reconcile",
    "test",
    "exec",
    "ciMode",
  ]),
  code: Schema.Literals([
    "provider_not_found",
    "sandbox_not_found",
    "concurrency_limit",
    "missing_credentials",
    "provider_request_failed",
    "bootstrap_failed",
    "invalid_state",
    "unsupported",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
