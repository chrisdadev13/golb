import {
  type ManagedSandbox,
  resolveSandboxSpec,
  type SandboxConnectionBootstrap,
  type SandboxCreateInput,
  type SandboxCreateResult,
  type SandboxDestroyInput,
  type SandboxDestroyResult,
  SandboxError,
  type SandboxId,
  type SandboxIdInput,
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
  type SandboxTestProviderInput,
  type SandboxTestProviderResult,
  type IsoDateTime,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import { makeBoatSandboxDriver } from "./drivers/BoatSandboxDriver.ts";
import { makeCommandSandboxDriver } from "./drivers/CommandSandboxDriver.ts";
import { makeVercelSandboxDriver } from "./drivers/VercelSandboxDriver.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import {
  buildSandboxBootstrapScript,
  httpToWsBaseUrl,
  T3_SANDBOX_PORT,
} from "./sandboxBootstrap.ts";
import type { SandboxDriver } from "./SandboxDriver.ts";

function isCountedActive(status: ManagedSandbox["status"]): boolean {
  return status === "creating" || status === "running";
}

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
    readonly snapshot: (
      input: SandboxSnapshotInput,
    ) => Effect.Effect<SandboxSnapshotResult, SandboxError>;
    readonly reconcile: (
      input?: SandboxReconcileInput,
    ) => Effect.Effect<SandboxReconcileResult, SandboxError>;
    readonly testProvider: (
      input: SandboxTestProviderInput,
    ) => Effect.Effect<SandboxTestProviderResult, SandboxError>;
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
  const lifecycleLock = yield* Semaphore.make(1);

  const nowIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now) as IsoDateTime);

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
    const resolvedSpec = resolveSandboxSpec(input.spec ?? settings.defaultSandboxSpec, {
      spec: provider.defaultSpec,
      ...(provider.defaultRegion ? { region: provider.defaultRegion } : {}),
      ...(provider.defaultSnapshotId ? { snapshotId: provider.defaultSnapshotId } : {}),
      ...(provider.defaultIngressMode ? { ingressMode: provider.defaultIngressMode } : {}),
      idleSleepMinutes: provider.defaultIdleSleepMinutes,
      maxLifetimeMinutes: provider.maxLifetimeMinutes,
    });

    const rawId = (yield* random.uuidV4()).replaceAll("-", "");
    const sandboxId = `sb-${rawId.slice(0, 16)}` as SandboxId;
    const bootstrapToken = `${(yield* random.uuidV4()).replaceAll("-", "")}${(yield* random.uuidV4()).replaceAll("-", "")}`;
    const createdAt = yield* nowIso;

    const initialRecord: ManagedSandbox = {
      sandboxId,
      providerId: provider.id,
      providerKind: provider.kind,
      providerLabel: provider.label,
      externalId: null,
      environmentId: null,
      projectId: input.projectId ?? null,
      projectTitle: input.projectTitle ?? null,
      repoUrl: input.repoUrl ?? null,
      branch: input.branch ?? null,
      threadId: input.threadId ?? null,
      status: "creating",
      endpointUrl: null,
      spec: {
        preset: resolvedSpec.preset,
        vcpus: resolvedSpec.vcpus,
        memoryMb: resolvedSpec.memoryMb,
        diskGb: resolvedSpec.diskGb,
        ...(resolvedSpec.region ? { region: resolvedSpec.region } : {}),
        ...(resolvedSpec.snapshotId ? { snapshotId: resolvedSpec.snapshotId } : {}),
        persistent: resolvedSpec.persistent,
        idleSleepMinutes: resolvedSpec.idleSleepMinutes,
        maxLifetimeMinutes: resolvedSpec.maxLifetimeMinutes,
        destroyOnSettle: resolvedSpec.destroyOnSettle,
        ...(resolvedSpec.ingressMode === "tunnel" ? { ingressMode: resolvedSpec.ingressMode } : {}),
        ...(resolvedSpec.envVars.length > 0 ? { envVars: [...resolvedSpec.envVars] } : {}),
      },
      snapshotId: resolvedSpec.snapshotId ?? null,
      errorMessage: null,
      createdAt,
      updatedAt: createdAt,
      lastActiveAt: null,
    };

    // Reserve a slot under the lock so concurrent creates cannot exceed `maxConcurrentSandboxes`.
    yield* lifecycleLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* store
          .list({ providerId: provider.id })
          .pipe(Effect.mapError(mapStoreError("create")));
        const activeCount = existing.filter((entry) => isCountedActive(entry.status)).length;
        if (activeCount >= provider.maxConcurrentSandboxes) {
          return yield* new SandboxError({
            operation: "create",
            code: "concurrency_limit",
            detail: `Provider "${provider.label}" is at its limit of ${provider.maxConcurrentSandboxes} active cloud machines. Pause or destroy one first.`,
          });
        }
        yield* store.upsert(initialRecord).pipe(Effect.mapError(mapStoreError("create")));
      }),
    );

    const bootstrapScript = buildSandboxBootstrapScript({
      t3Port: T3_SANDBOX_PORT,
      repoUrl: input.repoUrl,
      branch: input.branch,
      envVars: resolvedSpec.envVars,
      ingressMode: resolvedSpec.ingressMode,
    });
    const driver = yield* buildDriver(provider);
    const label =
      input.label ?? input.projectTitle ?? `${provider.label} (${sandboxId.slice(0, 9)})`;

    const created = yield* driver
      .create({
        sandboxId,
        label,
        spec: resolvedSpec,
        repoUrl: input.repoUrl,
        branch: input.branch,
        t3Port: T3_SANDBOX_PORT,
        bootstrapScript,
        bootstrapToken,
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

    const updatedAt = yield* nowIso;
    const finalized: ManagedSandbox = {
      ...initialRecord,
      externalId: created.externalId,
      environmentId: created.environmentId ?? null,
      status: created.status,
      endpointUrl: created.endpointUrl,
      snapshotId: created.snapshotId ?? initialRecord.snapshotId,
      errorMessage: null,
      updatedAt,
      lastActiveAt: created.status === "running" ? updatedAt : null,
    };
    yield* store.upsert(finalized).pipe(Effect.mapError(mapStoreError("create")));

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

    return { sandbox: finalized, connection };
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
    const { provider } = yield* resolveProvider("resume", existing.providerId);

    yield* lifecycleLock.withPermits(1)(
      Effect.gen(function* () {
        const providerSandboxes = yield* store
          .list({ providerId: provider.id })
          .pipe(Effect.mapError(mapStoreError("resume")));
        const activeCount = providerSandboxes.filter(
          (entry) => entry.sandboxId !== existing.sandboxId && isCountedActive(entry.status),
        ).length;
        if (activeCount >= provider.maxConcurrentSandboxes) {
          return yield* new SandboxError({
            operation: "resume",
            code: "concurrency_limit",
            detail: `Provider "${provider.label}" is at its limit of ${provider.maxConcurrentSandboxes} active cloud machines.`,
          });
        }
      }),
    );

    const bootstrapScript = buildSandboxBootstrapScript({
      t3Port: T3_SANDBOX_PORT,
      repoUrl: existing.repoUrl ?? undefined,
      branch: existing.branch ?? undefined,
      envVars: existing.spec.envVars,
      ingressMode: existing.spec.ingressMode ?? provider.defaultIngressMode,
    });
    const driver = yield* buildDriver(provider);
    const resumed = yield* driver.resume(existing.externalId, {
      t3Port: T3_SANDBOX_PORT,
      bootstrapScript,
    });
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      externalId: resumed.externalId,
      environmentId: resumed.environmentId ?? existing.environmentId,
      status: resumed.status,
      endpointUrl: resumed.endpointUrl ?? existing.endpointUrl,
      snapshotId: resumed.snapshotId ?? existing.snapshotId,
      errorMessage: null,
      updatedAt,
      lastActiveAt: updatedAt,
    };
    yield* store.upsert(next).pipe(Effect.mapError(mapStoreError("resume")));

    const connection: SandboxConnectionBootstrap | null =
      next.endpointUrl && next.environmentId && resumed.sessionToken
        ? {
            environmentId: next.environmentId,
            label: existing.projectTitle ?? `${provider.label} (${existing.sandboxId.slice(0, 9)})`,
            httpBaseUrl: next.endpointUrl,
            wsBaseUrl: httpToWsBaseUrl(next.endpointUrl),
            token: resumed.sessionToken,
          }
        : null;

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

  return SandboxOrchestratorService.of({
    list,
    create,
    pause,
    resume,
    destroy,
    snapshot,
    reconcile,
    testProvider,
  });
});

export const layer = Layer.effect(SandboxOrchestratorService, make);
