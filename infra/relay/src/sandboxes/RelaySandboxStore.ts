import type {
  EnvironmentId,
  IsoDateTime,
  ManagedSandbox,
  ProjectId,
  SandboxId,
  SandboxProviderId,
  ThreadId,
} from "@t3tools/contracts";
import type {
  RelaySandboxProviderKind,
  RelaySandboxProviderRecord,
} from "@t3tools/contracts/relay";
import { and, desc, eq, ne } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import {
  relayManagedSandboxes,
  relaySandboxProviders,
  type RelaySandboxProviderConfigJson,
} from "../persistence/schema.ts";

export class RelaySandboxStoreError extends Schema.TaggedError<RelaySandboxStoreError>()(
  "RelaySandboxStoreError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Relay sandbox persistence failed during ${this.operation}.`;
  }
}

export interface StoredRelaySandboxProvider {
  readonly userId: string;
  readonly providerId: SandboxProviderId;
  readonly kind: RelaySandboxProviderKind;
  readonly label: string;
  readonly config: RelaySandboxProviderConfigJson;
  readonly encryptedSecret: string;
  readonly isDefault: boolean;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}

export function toPublicProviderRecord(
  stored: StoredRelaySandboxProvider,
): RelaySandboxProviderRecord {
  return {
    id: stored.providerId,
    kind: stored.kind,
    label: stored.label,
    isDefault: stored.isDefault,
    hasSecret: stored.encryptedSecret.length > 0,
    ...(stored.config.defaultRegion ? { defaultRegion: stored.config.defaultRegion } : {}),
    ...(stored.config.defaultSnapshotId
      ? { defaultSnapshotId: stored.config.defaultSnapshotId }
      : {}),
    ...(stored.config.defaultIngressMode
      ? { defaultIngressMode: stored.config.defaultIngressMode }
      : {}),
    defaultSpec: stored.config.defaultSpec,
    maxConcurrentSandboxes: stored.config.maxConcurrentSandboxes,
    defaultIdleSleepMinutes: stored.config.defaultIdleSleepMinutes,
    maxLifetimeMinutes: stored.config.maxLifetimeMinutes,
    ...(stored.config.teamId ? { teamId: stored.config.teamId } : {}),
    ...(stored.config.projectId ? { projectId: stored.config.projectId } : {}),
    ...(stored.config.apiBaseUrl ? { apiBaseUrl: stored.config.apiBaseUrl } : {}),
    ...(stored.config.defaultEnvironment
      ? { defaultEnvironment: stored.config.defaultEnvironment }
      : {}),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

function mapProviderRow(
  row: typeof relaySandboxProviders.$inferSelect,
): StoredRelaySandboxProvider {
  return {
    userId: row.userId,
    providerId: row.providerId as SandboxProviderId,
    kind: row.kind,
    label: row.label,
    config: row.configJson,
    encryptedSecret: row.encryptedSecret,
    isDefault: row.isDefault,
    createdAt: row.createdAt as IsoDateTime,
    updatedAt: row.updatedAt as IsoDateTime,
  };
}

function mapSandboxRow(row: typeof relayManagedSandboxes.$inferSelect): ManagedSandbox {
  return {
    sandboxId: row.sandboxId as SandboxId,
    providerId: row.providerId as SandboxProviderId,
    providerKind: row.providerKind,
    providerLabel: row.providerLabel,
    externalId: row.externalId,
    environmentId: row.environmentId as EnvironmentId | null,
    projectId: row.projectId as ProjectId | null,
    projectTitle: row.projectTitle,
    repoUrl: row.repoUrl,
    branch: row.branch,
    threadId: row.threadId as ThreadId | null,
    status: row.status,
    endpointUrl: row.endpointUrl,
    spec: row.specJson,
    snapshotId: row.snapshotId,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt as IsoDateTime,
    updatedAt: row.updatedAt as IsoDateTime,
    lastActiveAt: row.lastActiveAt as IsoDateTime | null,
  };
}

export class RelaySandboxStore extends Context.Service<
  RelaySandboxStore,
  {
    readonly listProviders: (
      userId: string,
    ) => Effect.Effect<ReadonlyArray<StoredRelaySandboxProvider>, RelaySandboxStoreError>;
    readonly getProvider: (
      userId: string,
      providerId: SandboxProviderId,
    ) => Effect.Effect<Option.Option<StoredRelaySandboxProvider>, RelaySandboxStoreError>;
    readonly upsertProvider: (
      provider: StoredRelaySandboxProvider,
    ) => Effect.Effect<void, RelaySandboxStoreError>;
    readonly deleteProvider: (
      userId: string,
      providerId: SandboxProviderId,
    ) => Effect.Effect<boolean, RelaySandboxStoreError>;
    readonly listSandboxes: (
      userId: string,
      options?: {
        readonly includeDestroyed?: boolean | undefined;
        readonly providerId?: SandboxProviderId | undefined;
      },
    ) => Effect.Effect<ReadonlyArray<ManagedSandbox>, RelaySandboxStoreError>;
    readonly getSandbox: (
      userId: string,
      sandboxId: SandboxId,
    ) => Effect.Effect<Option.Option<ManagedSandbox>, RelaySandboxStoreError>;
    readonly upsertSandbox: (
      userId: string,
      sandbox: ManagedSandbox,
    ) => Effect.Effect<void, RelaySandboxStoreError>;
  }
>()("t3code-relay/sandboxes/RelaySandboxStore") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;

  const mapError = (operation: string) => (cause: unknown) =>
    new RelaySandboxStoreError({ operation, cause });

  const listProviders = Effect.fn("RelaySandboxStore.listProviders")(function* (userId: string) {
    const rows = yield* db
      .select()
      .from(relaySandboxProviders)
      .where(eq(relaySandboxProviders.userId, userId))
      .orderBy(desc(relaySandboxProviders.isDefault), desc(relaySandboxProviders.updatedAt))
      .pipe(Effect.mapError(mapError("listProviders")));
    return rows.map(mapProviderRow);
  });

  const getProvider = Effect.fn("RelaySandboxStore.getProvider")(function* (
    userId: string,
    providerId: SandboxProviderId,
  ) {
    const rows = yield* db
      .select()
      .from(relaySandboxProviders)
      .where(
        and(
          eq(relaySandboxProviders.userId, userId),
          eq(relaySandboxProviders.providerId, providerId),
        ),
      )
      .limit(1)
      .pipe(Effect.mapError(mapError("getProvider")));
    const row = rows[0];
    return row ? Option.some(mapProviderRow(row)) : Option.none();
  });

  const upsertProvider = Effect.fn("RelaySandboxStore.upsertProvider")(function* (
    provider: StoredRelaySandboxProvider,
  ) {
    if (provider.isDefault) {
      yield* db
        .update(relaySandboxProviders)
        .set({ isDefault: false })
        .where(
          and(
            eq(relaySandboxProviders.userId, provider.userId),
            ne(relaySandboxProviders.providerId, provider.providerId),
          ),
        )
        .pipe(Effect.mapError(mapError("upsertProvider.clearDefault")));
    }
    yield* db
      .insert(relaySandboxProviders)
      .values({
        userId: provider.userId,
        providerId: provider.providerId,
        kind: provider.kind,
        label: provider.label,
        configJson: provider.config,
        encryptedSecret: provider.encryptedSecret,
        isDefault: provider.isDefault,
        createdAt: provider.createdAt,
        updatedAt: provider.updatedAt,
      })
      .onConflictDoUpdate({
        target: [relaySandboxProviders.userId, relaySandboxProviders.providerId],
        set: {
          kind: provider.kind,
          label: provider.label,
          configJson: provider.config,
          encryptedSecret: provider.encryptedSecret,
          isDefault: provider.isDefault,
          updatedAt: provider.updatedAt,
        },
      })
      .pipe(Effect.mapError(mapError("upsertProvider")));
  });

  const deleteProvider = Effect.fn("RelaySandboxStore.deleteProvider")(function* (
    userId: string,
    providerId: SandboxProviderId,
  ) {
    const deleted = yield* db
      .delete(relaySandboxProviders)
      .where(
        and(
          eq(relaySandboxProviders.userId, userId),
          eq(relaySandboxProviders.providerId, providerId),
        ),
      )
      .returning({ providerId: relaySandboxProviders.providerId })
      .pipe(Effect.mapError(mapError("deleteProvider")));
    return deleted.length > 0;
  });

  const listSandboxes = Effect.fn("RelaySandboxStore.listSandboxes")(function* (
    userId: string,
    options?: {
      readonly includeDestroyed?: boolean | undefined;
      readonly providerId?: SandboxProviderId | undefined;
    },
  ) {
    const conditions = [eq(relayManagedSandboxes.userId, userId)];
    if (!options?.includeDestroyed) {
      conditions.push(ne(relayManagedSandboxes.status, "destroyed"));
    }
    if (options?.providerId) {
      conditions.push(eq(relayManagedSandboxes.providerId, options.providerId));
    }
    const rows = yield* db
      .select()
      .from(relayManagedSandboxes)
      .where(and(...conditions))
      .orderBy(desc(relayManagedSandboxes.updatedAt))
      .pipe(Effect.mapError(mapError("listSandboxes")));
    return rows.map(mapSandboxRow);
  });

  const getSandbox = Effect.fn("RelaySandboxStore.getSandbox")(function* (
    userId: string,
    sandboxId: SandboxId,
  ) {
    const rows = yield* db
      .select()
      .from(relayManagedSandboxes)
      .where(
        and(
          eq(relayManagedSandboxes.userId, userId),
          eq(relayManagedSandboxes.sandboxId, sandboxId),
        ),
      )
      .limit(1)
      .pipe(Effect.mapError(mapError("getSandbox")));
    const row = rows[0];
    return row ? Option.some(mapSandboxRow(row)) : Option.none();
  });

  const upsertSandbox = Effect.fn("RelaySandboxStore.upsertSandbox")(function* (
    userId: string,
    sandbox: ManagedSandbox,
  ) {
    if (sandbox.providerKind !== "boat" && sandbox.providerKind !== "vercel") {
      return yield* new RelaySandboxStoreError({
        operation: "upsertSandbox",
        cause: new Error(`Unsupported relay sandbox provider kind: ${sandbox.providerKind}`),
      });
    }
    yield* db
      .insert(relayManagedSandboxes)
      .values({
        userId,
        sandboxId: sandbox.sandboxId,
        providerId: sandbox.providerId,
        providerKind: sandbox.providerKind,
        providerLabel: sandbox.providerLabel,
        externalId: sandbox.externalId,
        environmentId: sandbox.environmentId,
        projectId: sandbox.projectId,
        projectTitle: sandbox.projectTitle,
        repoUrl: sandbox.repoUrl,
        branch: sandbox.branch,
        threadId: sandbox.threadId,
        status: sandbox.status,
        endpointUrl: sandbox.endpointUrl,
        specJson: sandbox.spec,
        snapshotId: sandbox.snapshotId,
        errorMessage: sandbox.errorMessage,
        createdAt: sandbox.createdAt,
        updatedAt: sandbox.updatedAt,
        lastActiveAt: sandbox.lastActiveAt,
      })
      .onConflictDoUpdate({
        target: [relayManagedSandboxes.userId, relayManagedSandboxes.sandboxId],
        set: {
          externalId: sandbox.externalId,
          environmentId: sandbox.environmentId,
          status: sandbox.status,
          endpointUrl: sandbox.endpointUrl,
          specJson: sandbox.spec,
          snapshotId: sandbox.snapshotId,
          errorMessage: sandbox.errorMessage,
          updatedAt: sandbox.updatedAt,
          lastActiveAt: sandbox.lastActiveAt,
        },
      })
      .pipe(Effect.mapError(mapError("upsertSandbox")));
  });

  return RelaySandboxStore.of({
    listProviders,
    getProvider,
    upsertProvider,
    deleteProvider,
    listSandboxes,
    getSandbox,
    upsertSandbox,
  });
});

export const layer = Layer.effect(RelaySandboxStore, make);
