import {
  type IsoDateTime,
  type ManagedSandbox,
  type ProjectId,
  resolveSandboxSpec,
  type SandboxBakeBaseSnapshotInput,
  type SandboxBakeBaseSnapshotResult,
  type SandboxBaseSnapshot,
  type SandboxConnectionBootstrap,
  type SandboxCreateInput,
  type SandboxCreateResult,
  type SandboxDestroyInput,
  type SandboxDestroyResult,
  type SandboxEnvEntry,
  SandboxError,
  type SandboxId,
  type SandboxIdInput,
  type SandboxListBaseSnapshotsInput,
  type SandboxListBaseSnapshotsResult,
  type SandboxListInput,
  type SandboxListResult,
  type SandboxPauseResult,
  type SandboxProviderConfig,
  type SandboxProviderId,
  type SandboxReconcileInput,
  type SandboxReconcileResult,
  type SandboxResumeResult,
  type SandboxSnapshotInput,
  type SandboxSnapshotResult,
  type SandboxSpec,
  type SandboxTestProviderInput,
  type SandboxTestProviderResult,
  type ServerSettings as ServerSettingsModel,
  type SettingsSecretValue,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";

import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as ProcessRunner from "../processRunner.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import { makeBoatSandboxDriver } from "./drivers/BoatSandboxDriver.ts";
import { makeCommandSandboxDriver } from "./drivers/CommandSandboxDriver.ts";
import { makeVercelSandboxDriver } from "./drivers/VercelSandboxDriver.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import {
  buildCiRunnerWorkspaceInitScript,
  buildSandboxBaseSnapshotBakeScript,
  buildSandboxBootstrapScript,
  httpToWsBaseUrl,
  MAX_INLINE_HANDOFF_BUNDLE_BYTES,
  type SandboxHandoffPayload,
  T3_SANDBOX_PORT,
} from "./sandboxBootstrap.ts";
import { normalizeSandboxRepoUrl, resolveSandboxGithubToken } from "./sandboxGithubAuth.ts";
import type {
  SandboxDriver,
  SandboxDriverExecInput,
  SandboxDriverExecResult,
} from "./SandboxDriver.ts";

function mergeRedactedSecret(
  candidate: SandboxProviderConfig,
  saved: SandboxProviderConfig | undefined,
): SandboxProviderConfig {
  if (!saved || saved.kind !== candidate.kind) return candidate;
  if (candidate.kind === "vercel" && saved.kind === "vercel") {
    return candidate.apiToken === SECRET_REDACTED
      ? { ...candidate, apiToken: saved.apiToken }
      : candidate;
  }
  if (candidate.kind === "boat" && saved.kind === "boat") {
    return candidate.apiKey === SECRET_REDACTED
      ? { ...candidate, apiKey: saved.apiKey }
      : candidate;
  }
  return candidate;
}

function mergeSandboxEnvVars(
  ...groups: ReadonlyArray<ReadonlyArray<SandboxEnvEntry>>
): ReadonlyArray<SandboxEnvEntry> {
  const merged = new Map<string, string>();
  for (const group of groups) {
    for (const entry of group) merged.set(entry.name, entry.value);
  }
  return Array.from(merged, ([name, value]) => ({ name, value }));
}

const GIT_AUTH_ERROR_PATTERN =
  /could not read username|authentication failed|host key verification failed|permission denied \(publickey\)|repository not found|could not read from remote repository/i;

function enrichPairingError(
  detail: string | null | undefined,
  context: {
    readonly provider: SandboxProviderConfig;
    readonly settings: ServerSettingsModel;
    readonly repoUrl?: string | undefined;
    readonly forwardedEnvVars: ReadonlyArray<SandboxEnvEntry>;
  },
): string | null {
  if (!detail) return null;
  if (!context.repoUrl || !GIT_AUTH_ERROR_PATTERN.test(detail)) return detail;
  if (!context.provider.forwardCredentials) {
    return `${detail} Enable Credential forwarding for "${context.provider.label}" in Settings → Cloud Machines to clone private repositories.`;
  }
  if (!context.settings.sandboxCredentialForwarding.forwardGithubToken) {
    return `${detail} Enable GitHub token forwarding in Settings → Cloud Machines to clone private repositories.`;
  }
  const hasGithubToken = context.forwardedEnvVars.some(
    (entry) =>
      (entry.name === "GH_TOKEN" || entry.name === "GITHUB_TOKEN") && entry.value.length > 0,
  );
  if (!hasGithubToken) {
    return `${detail} Connect GitHub in Settings → Source control or set a GitHub PAT in Settings → Cloud Machines.`;
  }
  return detail;
}

export class SandboxOrchestratorService extends Context.Service<
  SandboxOrchestratorService,
  {
    readonly list: (input?: SandboxListInput) => Effect.Effect<SandboxListResult, SandboxError>;
    readonly create: (
      input: SandboxCreateInput,
    ) => Effect.Effect<SandboxCreateResult, SandboxError>;
    readonly pause: (input: SandboxIdInput) => Effect.Effect<SandboxPauseResult, SandboxError>;
    readonly resume: (input: SandboxIdInput) => Effect.Effect<SandboxResumeResult, SandboxError>;
    readonly destroy: (
      input: SandboxDestroyInput,
    ) => Effect.Effect<SandboxDestroyResult, SandboxError>;
    readonly destroyForSettledThread: (threadId: ThreadId) => Effect.Effect<void, SandboxError>;
    readonly snapshot: (
      input: SandboxSnapshotInput,
    ) => Effect.Effect<SandboxSnapshotResult, SandboxError>;
    readonly listBaseSnapshots: (
      input?: SandboxListBaseSnapshotsInput,
    ) => Effect.Effect<SandboxListBaseSnapshotsResult, SandboxError>;
    readonly bakeBaseSnapshot: (
      input: SandboxBakeBaseSnapshotInput,
    ) => Effect.Effect<SandboxBakeBaseSnapshotResult, SandboxError>;
    readonly reconcile: (
      input?: SandboxReconcileInput,
    ) => Effect.Effect<SandboxReconcileResult, SandboxError>;
    readonly testProvider: (
      input: SandboxTestProviderInput,
    ) => Effect.Effect<SandboxTestProviderResult, SandboxError>;
    /** Provisions a lightweight headless CI runner VM (`skipBootstrap: true`, no `t3 serve`). */
    readonly createCiRunner: (input: {
      readonly threadId: ThreadId;
      readonly providerId?: SandboxProviderId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly projectTitle?: string | undefined;
      readonly repoUrl?: string | undefined;
      readonly branch?: string | undefined;
      readonly baseCommitSha?: string | undefined;
      readonly spec?: SandboxSpec | undefined;
      readonly sourceCwd?: string | undefined;
    }) => Effect.Effect<{ readonly sandbox: ManagedSandbox }, SandboxError>;
    /** Executes a shell script inside an existing managed sandbox via its driver's `exec` method. */
    readonly execInSandbox: (input: {
      readonly sandboxId: SandboxId;
      readonly script: string;
      readonly timeoutMs?: number | undefined;
      readonly synchronous?: boolean | undefined;
    }) => Effect.Effect<SandboxDriverExecResult, SandboxError>;
  }
>()("t3/sandbox/SandboxOrchestratorService") {}

const make = Effect.gen(function* () {
  const store = yield* ManagedSandboxStore.ManagedSandboxStore;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const secrets = yield* SecretResolver.SecretResolver;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const hostEnv = yield* HostProcess.Environment;
  const hostPlatform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const handoffGit = yield* HandoffGit.HandoffGit;

  const nowIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now) as IsoDateTime);
  const generateBootstrapToken = Effect.map(
    Effect.all([random.uuidV4(), random.uuidV4()]),
    ([a, b]) => `${a.replaceAll("-", "")}${b.replaceAll("-", "")}`,
  );

  const mapStoreError =
    (operation: SandboxError["operation"]) =>
    (error: ManagedSandboxStore.ManagedSandboxStoreError) =>
      new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: error.message,
      });

  const getProviders = (operation: SandboxError["operation"]) =>
    serverSettings.getSettings.pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: "Failed to read sandbox provider settings.",
          }),
      ),
    );

  const buildDriver = (provider: SandboxProviderConfig): Effect.Effect<SandboxDriver> => {
    switch (provider.kind) {
      case "vercel":
        return makeVercelSandboxDriver(provider).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecretResolver.SecretResolver, secrets),
          Effect.provideService(HostProcess.Environment, hostEnv),
        );
      case "boat":
        return makeBoatSandboxDriver(provider).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecretResolver.SecretResolver, secrets),
          Effect.provideService(HostProcess.Environment, hostEnv),
        );
      case "command":
        return makeCommandSandboxDriver(provider).pipe(
          Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );
    }
  };

  // Shares the enclosing service operation's span.
  const resolveSecretValue = Effect.fnUntraced(function* (
    value: SettingsSecretValue,
    envFallbackNames: ReadonlyArray<string>,
  ) {
    const resolved = yield* requireSettingsSecret(secrets, value).pipe(
      Effect.map((raw) => raw.trim()),
      Effect.orElseSucceed(() => ""),
    );
    if (resolved.length > 0) return resolved;
    for (const envName of envFallbackNames) {
      const fromEnv = hostEnv[envName]?.trim() ?? "";
      if (fromEnv.length > 0) return fromEnv;
    }
    return "";
  });

  // Never persist these values into SQLite; they are injected only into the runtime bootstrap script.
  const resolveForwardedCredentials = Effect.fnUntraced(function* (
    provider: SandboxProviderConfig,
    settings: ServerSettingsModel,
    repoUrl?: string | undefined,
  ): Effect.fn.Return<ReadonlyArray<SandboxEnvEntry>> {
    if (!provider.forwardCredentials) return [];
    const profile = settings.sandboxCredentialForwarding;
    const entries: SandboxEnvEntry[] = [];

    if (profile.forwardGithubToken) {
      const githubAuth = yield* resolveSandboxGithubToken({ settings, repoUrl }).pipe(
        Effect.provideService(SecretResolver.SecretResolver, secrets),
        Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
        Effect.provideService(HostProcess.Environment, hostEnv),
      );
      if (githubAuth !== null) {
        entries.push({ name: "GH_TOKEN", value: githubAuth.token });
        entries.push({ name: "GITHUB_TOKEN", value: githubAuth.token });
      }
    }
    if (profile.forwardAnthropicApiKey) {
      const key = yield* resolveSecretValue(profile.anthropicApiKey, ["ANTHROPIC_API_KEY"]);
      if (key.length > 0) entries.push({ name: "ANTHROPIC_API_KEY", value: key });
    }
    if (profile.forwardOpenaiApiKey) {
      const key = yield* resolveSecretValue(profile.openaiApiKey, ["OPENAI_API_KEY"]);
      if (key.length > 0) entries.push({ name: "OPENAI_API_KEY", value: key });
    }
    if (profile.forwardGeminiApiKey) {
      const key = yield* resolveSecretValue(profile.geminiApiKey, [
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
      ]);
      if (key.length > 0) {
        entries.push({ name: "GEMINI_API_KEY", value: key });
        entries.push({ name: "GOOGLE_API_KEY", value: key });
      }
    }
    if (profile.forwardOpenrouterApiKey) {
      const key = yield* resolveSecretValue(profile.openrouterApiKey, ["OPENROUTER_API_KEY"]);
      if (key.length > 0) entries.push({ name: "OPENROUTER_API_KEY", value: key });
    }
    return entries;
  });

  // Never persist resolved values into SQLite; inject only into runtime/bake bootstrap scripts.
  const resolveConfiguredSandboxEnvVars = Effect.fnUntraced(function* (
    settings: ServerSettingsModel,
  ): Effect.fn.Return<{
    readonly entries: ReadonlyArray<SandboxEnvEntry>;
    readonly sensitiveValues: ReadonlyArray<string>;
  }> {
    const entries: SandboxEnvEntry[] = [];
    const sensitiveValues: string[] = [];
    for (const variable of settings.sandboxEnvVars) {
      const value =
        typeof variable.value === "string"
          ? variable.value
          : yield* requireSettingsSecret(secrets, variable.value).pipe(
              Effect.orElseSucceed(() => ""),
            );
      if (variable.sensitive && value.length === 0) continue;
      entries.push({ name: variable.name, value });
      if (variable.sensitive && value.length > 0) {
        sensitiveValues.push(value);
      }
    }
    return { entries, sensitiveValues };
  });

  const packLocalHandoff = Effect.fn("SandboxOrchestratorService.packLocalHandoff")(function* (
    sandboxId: SandboxId,
    sourceCwd: string,
  ): Effect.fn.Return<
    {
      readonly payload: SandboxHandoffPayload;
      readonly baseRemoteUrl: string | null;
      readonly branch: string | null;
    } | null,
    SandboxError
  > {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const tempDir = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-sandbox-handoff-" })
          .pipe(
            Effect.mapError(
              () =>
                new SandboxError({
                  operation: "create",
                  code: "bootstrap_failed",
                  detail: "Could not allocate temporary directory for local git handoff.",
                }),
            ),
          );
        const packed = yield* handoffGit
          .pack({ cwd: sourceCwd, handoffId: sandboxId, outDir: tempDir })
          .pipe(
            Effect.asSome,
            Effect.catchTags({
              HandoffNotARepositoryError: () => Effect.succeedNone,
              HandoffTooLargeError: (error) =>
                Effect.fail(
                  new SandboxError({
                    operation: "create",
                    code: "bootstrap_failed",
                    detail: error.message,
                  }),
                ),
              HandoffMissingBaseError: (error) =>
                Effect.fail(
                  new SandboxError({
                    operation: "create",
                    code: "bootstrap_failed",
                    detail: error.message,
                  }),
                ),
              HandoffBranchCheckedOutError: (error) =>
                Effect.fail(
                  new SandboxError({
                    operation: "create",
                    code: "bootstrap_failed",
                    detail: error.message,
                  }),
                ),
              HandoffBranchDivergedError: (error) =>
                Effect.fail(
                  new SandboxError({
                    operation: "create",
                    code: "bootstrap_failed",
                    detail: error.message,
                  }),
                ),
              HandoffGitStepError: (error) =>
                Effect.fail(
                  new SandboxError({
                    operation: "create",
                    code: "bootstrap_failed",
                    detail: error.message,
                  }),
                ),
            }),
          );
        if (Option.isNone(packed)) return null;
        const pkg = packed.value;
        if (pkg.bundleBytes > MAX_INLINE_HANDOFF_BUNDLE_BYTES) {
          return yield* new SandboxError({
            operation: "create",
            code: "bootstrap_failed",
            detail: `Local unpushed changes are ${Math.ceil(pkg.bundleBytes / 1024 / 1024)} MiB, above the ${Math.floor(MAX_INLINE_HANDOFF_BUNDLE_BYTES / 1024 / 1024)} MiB inline sandbox sync limit. Push your branch first or disable local sync.`,
          });
        }
        const bytes = yield* fileSystem.readFile(pkg.bundlePath).pipe(
          Effect.mapError(
            () =>
              new SandboxError({
                operation: "create",
                code: "bootstrap_failed",
                detail: `Failed to read packed git bundle at ${path.basename(pkg.bundlePath)}.`,
              }),
          ),
        );
        return {
          payload: {
            handoffId: sandboxId,
            bundleBase64: Base64.encode(bytes),
            bundleBytes: pkg.bundleBytes,
            branch: pkg.branch,
            tip: pkg.tip,
            snapshot: pkg.snapshot,
          },
          baseRemoteUrl: pkg.baseRemoteUrl,
          branch: pkg.branch,
        };
      }),
    );
  });

  // Shares the enclosing service operation's span.
  const resolveProvider = Effect.fnUntraced(function* (
    operation: SandboxError["operation"],
    requestedProviderId?: SandboxProviderId,
  ) {
    const settings = yield* getProviders(operation);
    const targetId =
      requestedProviderId ?? settings.defaultSandboxProviderId ?? settings.sandboxProviders[0]?.id;
    if (!targetId) {
      return yield* new SandboxError({
        operation,
        code: "provider_not_found",
        detail: "No cloud sandbox provider is configured. Add one in Settings → Cloud Machines.",
      });
    }
    const provider = settings.sandboxProviders.find((entry) => entry.id === targetId);
    if (!provider) {
      return yield* new SandboxError({
        operation,
        code: "provider_not_found",
        detail: `Sandbox provider "${targetId}" was not found in server settings.`,
      });
    }
    return { provider, settings };
  });

  const requireSandbox = (operation: SandboxError["operation"], sandboxId: SandboxId) =>
    store.get(sandboxId).pipe(
      Effect.mapError(mapStoreError(operation)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new SandboxError({
                operation,
                code: "sandbox_not_found",
                detail: `Cloud sandbox "${sandboxId}" was not found.`,
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const list = Effect.fn("SandboxOrchestratorService.list")(function* (
    input?: SandboxListInput,
  ): Effect.fn.Return<SandboxListResult, SandboxError> {
    const sandboxes = yield* store
      .list(
        input?.includeDestroyed === undefined
          ? undefined
          : { includeDestroyed: input.includeDestroyed },
      )
      .pipe(Effect.mapError(mapStoreError("list")));
    return { sandboxes: [...sandboxes] };
  });

  const create = Effect.fn("SandboxOrchestratorService.create")(function* (
    input: SandboxCreateInput,
  ): Effect.fn.Return<SandboxCreateResult, SandboxError> {
    const { provider, settings } = yield* resolveProvider("create", input.providerId);
    const rawId = (yield* random.uuidV4()).replaceAll("-", "");
    const sandboxId = `sb-${rawId.slice(0, 16)}` as SandboxId;
    const bootstrapToken = yield* generateBootstrapToken;
    const createdAt = yield* nowIso;

    const handoff =
      input.sourceCwd && input.syncLocalWork === true
        ? yield* packLocalHandoff(sandboxId, input.sourceCwd)
        : null;

    const effectiveRepoUrl = normalizeSandboxRepoUrl(
      input.repoUrl ?? handoff?.baseRemoteUrl ?? undefined,
    );
    const effectiveBranch = input.branch ?? handoff?.branch ?? undefined;

    const baseSnapshotOpt =
      input.spec?.snapshotId !== undefined
        ? Option.none()
        : yield* store
            .findBaseSnapshot({
              providerId: provider.id,
              projectId: input.projectId,
              repoUrl: effectiveRepoUrl,
            })
            .pipe(Effect.mapError(mapStoreError("create")));

    const defaultSnapshotId = Option.match(baseSnapshotOpt, {
      onNone: () => provider.defaultSnapshotId,
      onSome: (snap) => snap.snapshotId,
    });

    const resolvedSpec = resolveSandboxSpec(input.spec ?? settings.defaultSandboxSpec, {
      spec: provider.defaultSpec,
      ...(provider.defaultRegion ? { region: provider.defaultRegion } : {}),
      ...(defaultSnapshotId ? { snapshotId: defaultSnapshotId } : {}),
      ...(provider.defaultIngressMode ? { ingressMode: provider.defaultIngressMode } : {}),
      idleSleepMinutes: provider.defaultIdleSleepMinutes,
      maxLifetimeMinutes: provider.maxLifetimeMinutes,
    });

    // If a baked project base snapshot exists and the caller didn't pick an explicit snapshotId,
    // prefer the project base snapshot over a generic defaultSpec snapshot.
    const effectiveSnapshotId =
      input.spec?.snapshotId ??
      (Option.isSome(baseSnapshotOpt) ? baseSnapshotOpt.value.snapshotId : resolvedSpec.snapshotId);
    const finalSpec = {
      ...resolvedSpec,
      snapshotId: effectiveSnapshotId,
    };

    const initialRecord: ManagedSandbox = {
      sandboxId,
      providerId: provider.id,
      providerKind: provider.kind,
      providerLabel: provider.label,
      externalId: null,
      environmentId: null,
      projectId: input.projectId ?? null,
      projectTitle: input.projectTitle ?? null,
      repoUrl: effectiveRepoUrl ?? null,
      branch: effectiveBranch ?? null,
      threadId: input.threadId ?? null,
      status: "creating",
      endpointUrl: null,
      spec: {
        preset: finalSpec.preset,
        vcpus: finalSpec.vcpus,
        memoryMb: finalSpec.memoryMb,
        diskGb: finalSpec.diskGb,
        ...(finalSpec.region ? { region: finalSpec.region } : {}),
        ...(finalSpec.snapshotId ? { snapshotId: finalSpec.snapshotId } : {}),
        persistent: finalSpec.persistent,
        idleSleepMinutes: finalSpec.idleSleepMinutes,
        maxLifetimeMinutes: finalSpec.maxLifetimeMinutes,
        destroyOnSettle: finalSpec.destroyOnSettle,
        ...(finalSpec.ingressMode === "tunnel" ? { ingressMode: finalSpec.ingressMode } : {}),
        ...(finalSpec.envVars.length > 0 ? { envVars: [...finalSpec.envVars] } : {}),
      },
      snapshotId: finalSpec.snapshotId ?? null,
      errorMessage: null,
      createdAt,
      updatedAt: createdAt,
      lastActiveAt: null,
    };

    yield* store.upsert(initialRecord).pipe(Effect.mapError(mapStoreError("create")));

    const forwardedEnvVars = yield* resolveForwardedCredentials(
      provider,
      settings,
      effectiveRepoUrl,
    );
    const configuredEnvVars = yield* resolveConfiguredSandboxEnvVars(settings);
    const runtimeEnvVars = mergeSandboxEnvVars(
      forwardedEnvVars,
      configuredEnvVars.entries,
      finalSpec.envVars,
    );
    const bootstrapScript = buildSandboxBootstrapScript({
      t3Port: T3_SANDBOX_PORT,
      bootstrapToken,
      repoUrl: effectiveRepoUrl,
      branch: effectiveBranch,
      checkoutBranchOnExistingRepo: handoff === null,
      envVars: runtimeEnvVars,
      handoff: handoff?.payload,
      ingressMode: finalSpec.ingressMode,
    });
    const driver = yield* buildDriver(provider);
    const label =
      input.label ?? input.projectTitle ?? `${provider.label} (${sandboxId.slice(0, 9)})`;

    const created = yield* driver
      .create({
        sandboxId,
        label,
        spec: finalSpec,
        repoUrl: effectiveRepoUrl,
        branch: effectiveBranch,
        t3Port: T3_SANDBOX_PORT,
        bootstrapScript,
        bootstrapToken,
        secretValues: [
          ...forwardedEnvVars.map((entry) => entry.value),
          ...configuredEnvVars.sensitiveValues,
        ],
        handoff: handoff?.payload,
      })
      .pipe(
        Effect.tapError((error) =>
          nowIso.pipe(
            Effect.flatMap((failedAt) =>
              store.upsert({
                ...initialRecord,
                status: "error",
                errorMessage: error.detail,
                updatedAt: failedAt,
              }),
            ),
            Effect.ignore,
          ),
        ),
      );

    const connection: SandboxConnectionBootstrap | null =
      created.endpointUrl && created.environmentId && created.sessionToken
        ? {
            environmentId: created.environmentId,
            label,
            httpBaseUrl: created.endpointUrl,
            wsBaseUrl: httpToWsBaseUrl(created.endpointUrl),
            token: created.sessionToken,
          }
        : null;

    const pairingError = connection
      ? null
      : enrichPairingError(created.pairingError, {
          provider,
          settings,
          repoUrl: effectiveRepoUrl,
          forwardedEnvVars,
        });

    const shouldAutoPauseFailedCreate =
      !connection &&
      pairingError !== null &&
      (created.status === "creating" || created.status === "running");
    const autoPaused = shouldAutoPauseFailedCreate
      ? yield* driver.pause(created.externalId).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : false;
    const finalStatus = autoPaused ? ("sleeping" as const) : created.status;

    const updatedAt = yield* nowIso;
    const finalized: ManagedSandbox = {
      ...initialRecord,
      externalId: created.externalId,
      environmentId: created.environmentId ?? null,
      status: finalStatus,
      endpointUrl: created.endpointUrl,
      snapshotId: created.snapshotId ?? initialRecord.snapshotId,
      errorMessage: pairingError,
      updatedAt,
      lastActiveAt: finalStatus === "running" ? updatedAt : null,
    };
    yield* store.upsert(finalized).pipe(Effect.mapError(mapStoreError("create")));

    return {
      sandbox: finalized,
      connection,
      ...(handoff !== null ? { localWorkSynced: true } : {}),
    };
  });

  const pause = Effect.fn("SandboxOrchestratorService.pause")(function* (
    input: SandboxIdInput,
  ): Effect.fn.Return<SandboxPauseResult, SandboxError> {
    const existing = yield* requireSandbox("pause", input.sandboxId);
    if (!existing.externalId) {
      return yield* new SandboxError({
        operation: "pause",
        code: "invalid_state",
        detail: `Cloud sandbox "${input.sandboxId}" has no provider instance to pause.`,
      });
    }
    const { provider } = yield* resolveProvider("pause", existing.providerId);
    const driver = yield* buildDriver(provider);
    const paused = yield* driver.pause(existing.externalId);
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      status: paused.status,
      endpointUrl: paused.endpointUrl ?? existing.endpointUrl,
      snapshotId: paused.snapshotId ?? existing.snapshotId,
      errorMessage: null,
      updatedAt,
    };
    yield* store.upsert(next).pipe(Effect.mapError(mapStoreError("pause")));
    return { sandbox: next };
  });

  const resume = Effect.fn("SandboxOrchestratorService.resume")(function* (
    input: SandboxIdInput,
  ): Effect.fn.Return<SandboxResumeResult, SandboxError> {
    const existing = yield* requireSandbox("resume", input.sandboxId);
    if (!existing.externalId) {
      return yield* new SandboxError({
        operation: "resume",
        code: "invalid_state",
        detail: `Cloud sandbox "${input.sandboxId}" has no provider instance to resume.`,
      });
    }
    const { provider, settings } = yield* resolveProvider("resume", existing.providerId);
    const driver = yield* buildDriver(provider);

    if (existing.role === "ci-runner") {
      const resumed = yield* driver.resume(existing.externalId);
      const updatedAt = yield* nowIso;
      const next: ManagedSandbox = {
        ...existing,
        externalId: resumed.externalId,
        status: resumed.status,
        endpointUrl: resumed.endpointUrl ?? existing.endpointUrl,
        snapshotId: resumed.snapshotId ?? existing.snapshotId,
        errorMessage: null,
        updatedAt,
        lastActiveAt: resumed.status === "running" ? updatedAt : existing.lastActiveAt,
      };
      yield* store.upsert(next).pipe(Effect.mapError(mapStoreError("resume")));
      return { sandbox: next, connection: null };
    }

    const bootstrapToken = yield* generateBootstrapToken;
    const forwardedEnvVars = yield* resolveForwardedCredentials(
      provider,
      settings,
      existing.repoUrl ?? undefined,
    );
    const configuredEnvVars = yield* resolveConfiguredSandboxEnvVars(settings);
    const runtimeEnvVars = mergeSandboxEnvVars(
      forwardedEnvVars,
      configuredEnvVars.entries,
      existing.spec.envVars ?? [],
    );
    const label = existing.projectTitle ?? `${provider.label} (${existing.sandboxId.slice(0, 9)})`;
    const bootstrapScript = buildSandboxBootstrapScript({
      t3Port: T3_SANDBOX_PORT,
      bootstrapToken,
      restartIfRunning: true,
      repoUrl: existing.repoUrl ?? undefined,
      branch: existing.branch ?? undefined,
      checkoutBranchOnExistingRepo: false,
      envVars: runtimeEnvVars,
      ingressMode: existing.spec.ingressMode ?? provider.defaultIngressMode,
    });
    const resumed = yield* driver.resume(existing.externalId, {
      t3Port: T3_SANDBOX_PORT,
      bootstrapScript,
      bootstrapToken,
      maxLifetimeMinutes: existing.spec.maxLifetimeMinutes ?? provider.maxLifetimeMinutes,
      secretValues: [
        ...forwardedEnvVars.map((entry) => entry.value),
        ...configuredEnvVars.sensitiveValues,
      ],
      label,
    });
    const nextEndpointUrl = resumed.endpointUrl ?? existing.endpointUrl;
    const nextEnvironmentId = resumed.environmentId ?? existing.environmentId;
    const connection: SandboxConnectionBootstrap | null =
      nextEndpointUrl && nextEnvironmentId && resumed.sessionToken
        ? {
            environmentId: nextEnvironmentId,
            label,
            httpBaseUrl: nextEndpointUrl,
            wsBaseUrl: httpToWsBaseUrl(nextEndpointUrl),
            token: resumed.sessionToken,
          }
        : null;
    const pairingError = connection
      ? null
      : enrichPairingError(resumed.pairingError, {
          provider,
          settings,
          repoUrl: existing.repoUrl ?? undefined,
          forwardedEnvVars,
        });
    const shouldAutoPauseFailedResume =
      !connection &&
      pairingError !== null &&
      (resumed.status === "creating" || resumed.status === "running");
    const autoPaused = shouldAutoPauseFailedResume
      ? yield* driver.pause(resumed.externalId).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : false;
    const nextStatus = autoPaused ? ("sleeping" as const) : resumed.status;
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      externalId: resumed.externalId,
      environmentId: nextEnvironmentId,
      status: nextStatus,
      endpointUrl: nextEndpointUrl,
      snapshotId: resumed.snapshotId ?? existing.snapshotId,
      errorMessage: pairingError,
      updatedAt,
      lastActiveAt: nextStatus === "running" ? updatedAt : existing.lastActiveAt,
    };
    yield* store.upsert(next).pipe(Effect.mapError(mapStoreError("resume")));

    return { sandbox: next, connection };
  });

  const snapshot = Effect.fn("SandboxOrchestratorService.snapshot")(function* (
    input: SandboxSnapshotInput,
  ): Effect.fn.Return<SandboxSnapshotResult, SandboxError> {
    const existing = yield* requireSandbox("snapshot", input.sandboxId);
    if (!existing.externalId) {
      return yield* new SandboxError({
        operation: "snapshot",
        code: "invalid_state",
        detail: `Cloud sandbox "${input.sandboxId}" has no provider instance to snapshot.`,
      });
    }
    const { provider } = yield* resolveProvider("snapshot", existing.providerId);
    const driver = yield* buildDriver(provider);
    const captured = yield* driver.snapshot(existing.externalId, input.name);
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      snapshotId: captured.snapshotId,
      status: captured.status ?? existing.status,
      updatedAt,
    };
    yield* store.upsert(next).pipe(Effect.mapError(mapStoreError("snapshot")));
    return { sandbox: next, snapshotId: captured.snapshotId };
  });

  const listBaseSnapshots = Effect.fn("SandboxOrchestratorService.listBaseSnapshots")(function* (
    input?: SandboxListBaseSnapshotsInput,
  ): Effect.fn.Return<SandboxListBaseSnapshotsResult, SandboxError> {
    const baseSnapshots = yield* store
      .listBaseSnapshots(input?.providerId ? { providerId: input.providerId } : undefined)
      .pipe(Effect.mapError(mapStoreError("bakeBaseSnapshot")));
    return { baseSnapshots: [...baseSnapshots] };
  });

  const bakeBaseSnapshot = Effect.fn("SandboxOrchestratorService.bakeBaseSnapshot")(function* (
    input: SandboxBakeBaseSnapshotInput,
  ): Effect.fn.Return<SandboxBakeBaseSnapshotResult, SandboxError> {
    const { provider, settings } = yield* resolveProvider("bakeBaseSnapshot", input.providerId);
    const resolvedSpec = resolveSandboxSpec(input.spec ?? settings.defaultSandboxSpec, {
      spec: provider.defaultSpec,
      ...(provider.defaultRegion ? { region: provider.defaultRegion } : {}),
      idleSleepMinutes: provider.defaultIdleSleepMinutes,
      maxLifetimeMinutes: provider.maxLifetimeMinutes,
    });
    const rawId = (yield* random.uuidV4()).replaceAll("-", "");
    const builderId = `sb-bake-${rawId.slice(0, 12)}` as SandboxId;
    const bootstrapToken = yield* generateBootstrapToken;
    const effectiveRepoUrl = normalizeSandboxRepoUrl(input.repoUrl);
    const forwardedEnvVars = yield* resolveForwardedCredentials(
      provider,
      settings,
      effectiveRepoUrl,
    );
    const configuredEnvVars = yield* resolveConfiguredSandboxEnvVars(settings);
    const runtimeEnvVars = mergeSandboxEnvVars(
      forwardedEnvVars,
      configuredEnvVars.entries,
      resolvedSpec.envVars,
    );
    const effectiveInstallCommand =
      input.installCommand?.trim() || settings.sandboxInstallScript.trim() || undefined;
    const bakeScript = buildSandboxBaseSnapshotBakeScript({
      repoUrl: effectiveRepoUrl,
      branch: input.branch,
      installCommand: effectiveInstallCommand,
      envVars: runtimeEnvVars,
    });

    const driver = yield* buildDriver(provider);
    const label = `Base snapshot (${input.projectTitle ?? effectiveRepoUrl ?? provider.label})`;
    const created = yield* driver.create({
      sandboxId: builderId,
      label,
      spec: { ...resolvedSpec, snapshotId: undefined },
      repoUrl: effectiveRepoUrl,
      branch: input.branch,
      t3Port: T3_SANDBOX_PORT,
      bootstrapScript: bakeScript,
      bootstrapToken,
      secretValues: [
        ...forwardedEnvVars.map((entry) => entry.value),
        ...configuredEnvVars.sensitiveValues,
      ],
      skipBootstrap: true,
    });

    const captured = yield* Effect.gen(function* () {
      if (driver.runCommand) {
        yield* driver.runCommand(created.externalId, bakeScript);
      }
      const snapName = `t3-base-${(input.projectTitle ?? "project")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .slice(0, 32)}-${rawId.slice(0, 6)}`;
      return yield* driver.snapshot(created.externalId, snapName);
    }).pipe(Effect.ensuring(driver.destroy(created.externalId).pipe(Effect.ignore)));

    const now = yield* nowIso;
    const scopeKey = ManagedSandboxStore.baseSnapshotScopeKey({
      projectId: input.projectId,
      repoUrl: effectiveRepoUrl,
    });
    const record: SandboxBaseSnapshot = {
      providerId: provider.id,
      scopeKey,
      projectId: input.projectId ?? null,
      projectTitle: input.projectTitle ?? null,
      repoUrl: effectiveRepoUrl ?? null,
      branch: input.branch ?? null,
      snapshotId: captured.snapshotId,
      installCommand: effectiveInstallCommand ?? null,
      createdAt: now,
      updatedAt: now,
    };
    yield* store
      .upsertBaseSnapshot(record)
      .pipe(Effect.mapError(mapStoreError("bakeBaseSnapshot")));
    return { baseSnapshot: record };
  });

  const destroy = Effect.fn("SandboxOrchestratorService.destroy")(function* (
    input: SandboxDestroyInput,
  ): Effect.fn.Return<SandboxDestroyResult, SandboxError> {
    const existing = yield* requireSandbox("destroy", input.sandboxId);
    if (existing.externalId && existing.status !== "destroyed") {
      const providerResult = yield* resolveProvider("destroy", existing.providerId).pipe(
        Effect.option,
      );
      if (Option.isSome(providerResult)) {
        const driver = yield* buildDriver(providerResult.value.provider);
        const destroyEffect = driver.destroy(existing.externalId);
        yield* input.force ? Effect.ignore(destroyEffect) : destroyEffect;
      }
    }
    const updatedAt = yield* nowIso;
    yield* store
      .upsert({
        ...existing,
        status: "destroyed",
        errorMessage: null,
        updatedAt,
      })
      .pipe(Effect.mapError(mapStoreError("destroy")));
    return { sandboxId: existing.sandboxId };
  });

  const destroyForSettledThread = Effect.fn("SandboxOrchestratorService.destroyForSettledThread")(
    function* (threadId: ThreadId): Effect.fn.Return<void, SandboxError> {
      const sandboxes = yield* store
        .listByThreadId(threadId)
        .pipe(Effect.mapError(mapStoreError("destroy")));
      const toDestroy = sandboxes.filter((sandbox) => sandbox.spec.destroyOnSettle !== false);
      if (toDestroy.length === 0) return;
      const [, failures] = yield* Effect.partition(
        toDestroy,
        (sandbox) => destroy({ sandboxId: sandbox.sandboxId, force: true }),
        { concurrency: 2 },
      );
      const [firstFailure] = failures;
      if (firstFailure !== undefined) {
        return yield* firstFailure;
      }
    },
  );

  const reconcile = Effect.fn("SandboxOrchestratorService.reconcile")(function* (
    input?: SandboxReconcileInput,
  ): Effect.fn.Return<SandboxReconcileResult, SandboxError> {
    const settings = yield* getProviders("reconcile");
    const providers = input?.providerId
      ? settings.sandboxProviders.filter((entry) => entry.id === input.providerId)
      : settings.sandboxProviders;

    let updated = 0;
    let orphansFound = 0;
    const updatedAt = yield* nowIso;

    for (const provider of providers) {
      const driver = yield* buildDriver(provider);
      const remoteList = yield* driver.list().pipe(Effect.option);
      if (Option.isNone(remoteList)) continue;

      const remoteById = new Map(remoteList.value.map((item) => [item.externalId, item]));
      const localRows = yield* store
        .list({ providerId: provider.id })
        .pipe(Effect.mapError(mapStoreError("reconcile")));
      const knownExternalIds = new Set<string>();

      for (const row of localRows) {
        if (!row.externalId) continue;
        knownExternalIds.add(row.externalId);
        const remote = remoteById.get(row.externalId);
        if (!remote) {
          if (row.status !== "destroyed") {
            yield* store
              .upsert({ ...row, status: "destroyed", updatedAt })
              .pipe(Effect.mapError(mapStoreError("reconcile")));
            updated += 1;
          }
          continue;
        }
        const nextEndpoint = remote.endpointUrl ?? row.endpointUrl;
        if (remote.status !== row.status || nextEndpoint !== row.endpointUrl) {
          yield* store
            .upsert({
              ...row,
              status: remote.status,
              endpointUrl: nextEndpoint,
              updatedAt,
            })
            .pipe(Effect.mapError(mapStoreError("reconcile")));
          updated += 1;
        }
      }

      for (const remote of remoteList.value) {
        if (!knownExternalIds.has(remote.externalId) && remote.status !== "destroyed") {
          orphansFound += 1;
        }
      }
    }

    const sandboxes = yield* store.list().pipe(Effect.mapError(mapStoreError("reconcile")));
    return { updated, orphansFound, sandboxes: [...sandboxes] };
  });

  const testProvider = Effect.fn("SandboxOrchestratorService.testProvider")(function* (
    input: SandboxTestProviderInput,
  ): Effect.fn.Return<SandboxTestProviderResult, SandboxError> {
    const settings = yield* getProviders("test");
    const saved = input.providerId
      ? settings.sandboxProviders.find((entry) => entry.id === input.providerId)
      : input.provider
        ? settings.sandboxProviders.find((entry) => entry.id === input.provider?.id)
        : undefined;
    const provider = input.provider ? mergeRedactedSecret(input.provider, saved) : saved;

    if (!provider) {
      return yield* new SandboxError({
        operation: "test",
        code: "provider_not_found",
        detail: "Select or configure a cloud sandbox provider to test.",
      });
    }

    const driver = yield* buildDriver(provider);
    const result = yield* driver.test();
    return {
      ok: result.ok,
      providerKind: provider.kind,
      accountLabel: result.accountLabel,
      detail: result.detail,
    };
  });

  const createCiRunner = Effect.fn("SandboxOrchestratorService.createCiRunner")(function* (input: {
    readonly threadId: ThreadId;
    readonly providerId?: SandboxProviderId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly projectTitle?: string | undefined;
    readonly repoUrl?: string | undefined;
    readonly branch?: string | undefined;
    readonly baseCommitSha?: string | undefined;
    readonly spec?: SandboxSpec | undefined;
    readonly sourceCwd?: string | undefined;
  }): Effect.fn.Return<{ readonly sandbox: ManagedSandbox }, SandboxError> {
    const { provider, settings } = yield* resolveProvider("create", input.providerId);
    const rawId = (yield* random.uuidV4()).replaceAll("-", "");
    const sandboxId = `ci-${rawId.slice(0, 16)}` as SandboxId;
    const createdAt = yield* nowIso;

    // CI runners skip inline HandoffGit bundling (which can exceed remote command payload limits)
    // and instead let CiRunnerService sync unpushed commits + dirty files in small safe chunks.
    const effectiveRepoUrl = normalizeSandboxRepoUrl(input.repoUrl);
    const effectiveBranch = input.branch;

    const baseSnapshotOpt =
      input.spec?.snapshotId !== undefined
        ? Option.none()
        : yield* store
            .findBaseSnapshot({
              providerId: provider.id,
              projectId: input.projectId,
              repoUrl: effectiveRepoUrl,
            })
            .pipe(Effect.mapError(mapStoreError("create")));

    const defaultSnapshotId = Option.match(baseSnapshotOpt, {
      onNone: () => provider.defaultSnapshotId,
      onSome: (snap) => snap.snapshotId,
    });

    const resolvedSpec = resolveSandboxSpec(input.spec ?? settings.defaultSandboxSpec, {
      spec: provider.defaultSpec,
      ...(provider.defaultRegion ? { region: provider.defaultRegion } : {}),
      ...(defaultSnapshotId ? { snapshotId: defaultSnapshotId } : {}),
      ...(provider.defaultIngressMode ? { ingressMode: provider.defaultIngressMode } : {}),
      idleSleepMinutes: Math.min(provider.defaultIdleSleepMinutes, 5),
      maxLifetimeMinutes: provider.maxLifetimeMinutes,
    });

    const effectiveSnapshotId =
      input.spec?.snapshotId ??
      (Option.isSome(baseSnapshotOpt) ? baseSnapshotOpt.value.snapshotId : resolvedSpec.snapshotId);
    const finalSpec = {
      ...resolvedSpec,
      snapshotId: effectiveSnapshotId,
    };

    const initialRecord: ManagedSandbox = {
      sandboxId,
      providerId: provider.id,
      providerKind: provider.kind,
      providerLabel: provider.label,
      externalId: null,
      environmentId: null,
      projectId: input.projectId ?? null,
      projectTitle: input.projectTitle ?? null,
      repoUrl: effectiveRepoUrl ?? null,
      branch: effectiveBranch ?? null,
      threadId: input.threadId,
      role: "ci-runner",
      status: "creating",
      endpointUrl: null,
      spec: {
        preset: finalSpec.preset,
        vcpus: finalSpec.vcpus,
        memoryMb: finalSpec.memoryMb,
        diskGb: finalSpec.diskGb,
        ...(finalSpec.region ? { region: finalSpec.region } : {}),
        ...(finalSpec.snapshotId ? { snapshotId: finalSpec.snapshotId } : {}),
        persistent: finalSpec.persistent,
        idleSleepMinutes: finalSpec.idleSleepMinutes,
        maxLifetimeMinutes: finalSpec.maxLifetimeMinutes,
        destroyOnSettle: finalSpec.destroyOnSettle,
        ...(finalSpec.envVars.length > 0 ? { envVars: [...finalSpec.envVars] } : {}),
      },
      snapshotId: finalSpec.snapshotId ?? null,
      errorMessage: null,
      createdAt,
      updatedAt: createdAt,
      lastActiveAt: null,
    };

    yield* store.upsert(initialRecord).pipe(Effect.mapError(mapStoreError("create")));

    const forwardedEnvVars = yield* resolveForwardedCredentials(
      provider,
      settings,
      effectiveRepoUrl,
    );
    const configuredEnvVars = yield* resolveConfiguredSandboxEnvVars(settings);
    const runtimeEnvVars = mergeSandboxEnvVars(
      forwardedEnvVars,
      configuredEnvVars.entries,
      finalSpec.envVars,
    );
    const driver = yield* buildDriver(provider);
    if (!driver.exec) {
      return yield* new SandboxError({
        operation: "create",
        code: "unsupported",
        detail: `Sandbox provider "${provider.label}" does not support CI command execution.`,
      });
    }

    const label = `${input.projectTitle ?? provider.label} CI (${sandboxId.slice(0, 9)})`;
    const created = yield* driver
      .create({
        sandboxId,
        label,
        spec: finalSpec,
        repoUrl: effectiveRepoUrl,
        branch: effectiveBranch,
        t3Port: T3_SANDBOX_PORT,
        bootstrapScript: "",
        bootstrapToken: "",
        skipBootstrap: true,
        secretValues: [
          ...forwardedEnvVars.map((entry) => entry.value),
          ...configuredEnvVars.sensitiveValues,
        ],
      })
      .pipe(
        Effect.tapError((error) =>
          nowIso.pipe(
            Effect.flatMap((failedAt) =>
              store.upsert({
                ...initialRecord,
                status: "error",
                errorMessage: error.detail,
                updatedAt: failedAt,
              }),
            ),
            Effect.ignore,
          ),
        ),
      );

    // Persist externalId immediately so any downstream failure can still reconcile or clean up the VM.
    const createdRecord: ManagedSandbox = {
      ...initialRecord,
      externalId: created.externalId,
      endpointUrl: created.endpointUrl,
      snapshotId: created.snapshotId ?? initialRecord.snapshotId,
      updatedAt: yield* nowIso,
    };
    yield* store.upsert(createdRecord).pipe(Effect.mapError(mapStoreError("create")));

    const effectiveInstallCommand = settings.sandboxInstallScript.trim() || undefined;
    const initScript = buildCiRunnerWorkspaceInitScript({
      repoUrl: effectiveRepoUrl,
      branch: effectiveBranch,
      baseCommitSha: input.baseCommitSha,
      envVars: runtimeEnvVars,
      installCommand: effectiveInstallCommand,
      skipDependencyInstall: Boolean(finalSpec.snapshotId),
    });

    // Shares the enclosing createCiRunner span.
    const failAndCleanupRunner = Effect.fnUntraced(function* (detail: string) {
      yield* driver.destroy(created.externalId).pipe(Effect.ignore);
      const failedAt = yield* nowIso;
      yield* store
        .upsert({
          ...createdRecord,
          status: "error",
          errorMessage: detail,
          updatedAt: failedAt,
        })
        .pipe(Effect.ignore);
    });

    const initResult = yield* driver
      .exec(created.externalId, {
        script: initScript,
        timeoutMs: 180_000,
      })
      .pipe(Effect.tapError((error) => failAndCleanupRunner(error.detail)));
    if (initResult.exitCode !== 0) {
      const detail = (initResult.stderr || initResult.stdout || "Workspace init failed.")
        .trim()
        .slice(0, 300);
      yield* failAndCleanupRunner(detail);
      return yield* new SandboxError({
        operation: "create",
        code: "bootstrap_failed",
        detail: `Failed to initialize CI runner workspace: ${detail}`,
      });
    }

    const updatedAt = yield* nowIso;
    const finalized: ManagedSandbox = {
      ...createdRecord,
      status: "running",
      errorMessage: null,
      updatedAt,
      lastActiveAt: updatedAt,
    };
    yield* store.upsert(finalized).pipe(Effect.mapError(mapStoreError("create")));
    return { sandbox: finalized };
  });

  const execInSandbox = Effect.fn("SandboxOrchestratorService.execInSandbox")(function* (input: {
    readonly sandboxId: SandboxId;
    readonly script: string;
    readonly timeoutMs?: number | undefined;
    readonly synchronous?: boolean | undefined;
  }): Effect.fn.Return<SandboxDriverExecResult, SandboxError> {
    const existing = yield* requireSandbox("exec", input.sandboxId);
    if (!existing.externalId) {
      return yield* new SandboxError({
        operation: "exec",
        code: "invalid_state",
        detail: `Cloud sandbox "${input.sandboxId}" has no provider instance to execute on.`,
      });
    }
    const { provider } = yield* resolveProvider("exec", existing.providerId);
    const driver = yield* buildDriver(provider);
    if (!driver.exec) {
      return yield* new SandboxError({
        operation: "exec",
        code: "unsupported",
        detail: `Sandbox provider "${provider.label}" does not support remote exec.`,
      });
    }
    const execInput: SandboxDriverExecInput = {
      script: input.script,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.synchronous !== undefined ? { synchronous: input.synchronous } : {}),
    };
    const result = yield* driver.exec(existing.externalId, execInput);
    const updatedAt = yield* nowIso;
    yield* store
      .upsert({
        ...existing,
        status: "running",
        updatedAt,
        lastActiveAt: updatedAt,
      })
      .pipe(Effect.ignore);
    return result;
  });

  return SandboxOrchestratorService.of({
    list,
    create,
    pause,
    resume,
    destroy,
    destroyForSettledThread,
    snapshot,
    listBaseSnapshots,
    bakeBaseSnapshot,
    reconcile,
    testProvider,
    createCiRunner,
    execInSandbox,
  });
});

export const layer = Layer.effect(SandboxOrchestratorService, make);
