import {
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  IsoDateTime,
  type ManagedSandbox,
  ProjectId,
  type SandboxBaseSnapshot,
  SandboxId,
  SandboxProviderId,
  SandboxProviderKind,
  SandboxRole,
  SandboxSpec,
  SandboxStatus,
  type ThreadCiModeConfig,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { normalizeSandboxRepoUrl } from "./sandboxGithubAuth.ts";

const decodeSpec = Schema.decodeUnknownOption(Schema.fromJsonString(SandboxSpec));
const encodeSpec = Schema.encodeSync(Schema.fromJsonString(SandboxSpec));
const decodeProviderKind = Schema.decodeUnknownOption(SandboxProviderKind);
const decodeRole = Schema.decodeUnknownOption(SandboxRole);
const decodeStatus = Schema.decodeUnknownOption(SandboxStatus);

interface ManagedSandboxRow {
  readonly sandbox_id: string;
  readonly provider_id: string;
  readonly provider_kind: string;
  readonly provider_label: string;
  readonly external_id: string | null;
  readonly environment_id: string | null;
  readonly project_id: string | null;
  readonly project_title: string | null;
  readonly repo_url: string | null;
  readonly branch: string | null;
  readonly thread_id: string | null;
  readonly role: string;
  readonly status: string;
  readonly endpoint_url: string | null;
  readonly spec_json: string;
  readonly snapshot_id: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_active_at: string | null;
}

interface ThreadCiModeRow {
  readonly thread_id: string;
  readonly enabled: number;
  readonly provider_id: string | null;
  readonly spec_json: string | null;
  readonly strict_local_guard: number;
  readonly updated_at: string;
}

interface SandboxBaseSnapshotRow {
  readonly provider_id: string;
  readonly scope_key: string;
  readonly project_id: string | null;
  readonly project_title: string | null;
  readonly repo_url: string | null;
  readonly branch: string | null;
  readonly snapshot_id: string;
  readonly install_command: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function normalizeBaseSnapshotRepoKey(repoUrl: string): string {
  const normalized = normalizeSandboxRepoUrl(repoUrl) ?? repoUrl;
  return normalized
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function baseSnapshotScopeKey(input: {
  readonly projectId?: ProjectId | null | undefined;
  readonly repoUrl?: string | null | undefined;
}): string {
  if (input.projectId) return `project:${input.projectId}`;
  if (input.repoUrl) return `repo:${normalizeBaseSnapshotRepoKey(input.repoUrl)}`;
  return "default";
}

function rowToManagedSandbox(row: ManagedSandboxRow): ManagedSandbox {
  const providerKind = Option.getOrElse(
    decodeProviderKind(row.provider_kind),
    () => "command" as const,
  );
  const role = Option.getOrElse(decodeRole(row.role), () => "environment" as const);
  const status = Option.getOrElse(decodeStatus(row.status), () => "error" as const);
  const spec = Option.getOrElse(decodeSpec(row.spec_json), () => DEFAULT_SANDBOX_SPEC);
  return {
    sandboxId: row.sandbox_id as SandboxId,
    providerId: row.provider_id as SandboxProviderId,
    providerKind,
    providerLabel: row.provider_label,
    externalId: row.external_id,
    environmentId: row.environment_id as EnvironmentId | null,
    projectId: row.project_id as ProjectId | null,
    projectTitle: row.project_title,
    repoUrl: row.repo_url,
    branch: row.branch,
    threadId: row.thread_id as ThreadId | null,
    ...(role === "environment" ? {} : { role }),
    status,
    endpointUrl: row.endpoint_url,
    spec,
    snapshotId: row.snapshot_id,
    errorMessage: row.error_message,
    createdAt: row.created_at as IsoDateTime,
    updatedAt: row.updated_at as IsoDateTime,
    lastActiveAt: row.last_active_at as IsoDateTime | null,
  };
}

function rowToThreadCiMode(row: ThreadCiModeRow): ThreadCiModeConfig {
  const spec = row.spec_json ? Option.getOrUndefined(decodeSpec(row.spec_json)) : undefined;
  return {
    threadId: row.thread_id as ThreadId,
    enabled: row.enabled === 1,
    ...(row.provider_id ? { providerId: row.provider_id as SandboxProviderId } : {}),
    ...(spec ? { spec } : {}),
    ...(row.strict_local_guard === 1 ? { strictLocalGuard: true } : {}),
    updatedAt: row.updated_at as IsoDateTime,
  };
}

function rowToBaseSnapshot(row: SandboxBaseSnapshotRow): SandboxBaseSnapshot {
  return {
    providerId: row.provider_id as SandboxProviderId,
    scopeKey: row.scope_key,
    projectId: row.project_id as ProjectId | null,
    projectTitle: row.project_title,
    repoUrl: row.repo_url,
    branch: row.branch,
    snapshotId: row.snapshot_id,
    installCommand: row.install_command,
    createdAt: row.created_at as IsoDateTime,
    updatedAt: row.updated_at as IsoDateTime,
  };
}

export class ManagedSandboxStoreError extends Schema.TaggedError<ManagedSandboxStoreError>()(
  "ManagedSandboxStoreError",
  {
    operation: Schema.Literals([
      "list",
      "listByThreadId",
      "get",
      "upsert",
      "remove",
      "listBaseSnapshots",
      "findBaseSnapshot",
      "upsertBaseSnapshot",
      "getThreadCiMode",
      "upsertThreadCiMode",
      "deleteThreadCiMode",
      "findCiRunnerForThread",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Managed sandbox store ${this.operation} failed.`;
  }
}

export class ManagedSandboxStore extends Context.Service<
  ManagedSandboxStore,
  {
    readonly list: (options?: {
      readonly includeDestroyed?: boolean;
      readonly providerId?: SandboxProviderId;
    }) => Effect.Effect<ReadonlyArray<ManagedSandbox>, ManagedSandboxStoreError>;
    readonly listByThreadId: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ManagedSandbox>, ManagedSandboxStoreError>;
    readonly get: (
      sandboxId: SandboxId,
    ) => Effect.Effect<Option.Option<ManagedSandbox>, ManagedSandboxStoreError>;
    readonly upsert: (sandbox: ManagedSandbox) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly remove: (sandboxId: SandboxId) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly listBaseSnapshots: (options?: {
      readonly providerId?: SandboxProviderId;
    }) => Effect.Effect<ReadonlyArray<SandboxBaseSnapshot>, ManagedSandboxStoreError>;
    readonly findBaseSnapshot: (input: {
      readonly providerId: SandboxProviderId;
      readonly projectId?: ProjectId | null | undefined;
      readonly repoUrl?: string | null | undefined;
    }) => Effect.Effect<Option.Option<SandboxBaseSnapshot>, ManagedSandboxStoreError>;
    readonly upsertBaseSnapshot: (
      snapshot: SandboxBaseSnapshot,
    ) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly getThreadCiMode: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<ThreadCiModeConfig>, ManagedSandboxStoreError>;
    readonly upsertThreadCiMode: (
      config: ThreadCiModeConfig,
    ) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly deleteThreadCiMode: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly findCiRunnerForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<ManagedSandbox>, ManagedSandboxStoreError>;
  }
>()("t3/sandbox/ManagedSandboxStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const list = Effect.fn("ManagedSandboxStore.list")(function* (options?: {
    readonly includeDestroyed?: boolean;
    readonly providerId?: SandboxProviderId;
  }) {
    const includeDestroyed = options?.includeDestroyed ?? false;
    const providerId = options?.providerId;
    const rows = yield* (
      providerId !== undefined
        ? includeDestroyed
          ? sql<ManagedSandboxRow>`
              SELECT * FROM managed_sandboxes
              WHERE provider_id = ${providerId}
              ORDER BY updated_at DESC
            `
          : sql<ManagedSandboxRow>`
              SELECT * FROM managed_sandboxes
              WHERE provider_id = ${providerId} AND status != 'destroyed'
              ORDER BY updated_at DESC
            `
        : includeDestroyed
          ? sql<ManagedSandboxRow>`
              SELECT * FROM managed_sandboxes
              ORDER BY updated_at DESC
            `
          : sql<ManagedSandboxRow>`
              SELECT * FROM managed_sandboxes
              WHERE status != 'destroyed'
              ORDER BY updated_at DESC
            `
    ).pipe(Effect.mapError((cause) => new ManagedSandboxStoreError({ operation: "list", cause })));
    return rows.map(rowToManagedSandbox);
  });

  const listByThreadId = Effect.fn("ManagedSandboxStore.listByThreadId")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<ManagedSandboxRow>`
      SELECT * FROM managed_sandboxes
      WHERE thread_id = ${threadId} AND status != 'destroyed'
      ORDER BY updated_at DESC
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "listByThreadId", cause }),
      ),
    );
    return rows.map(rowToManagedSandbox);
  });

  const get = Effect.fn("ManagedSandboxStore.get")(function* (sandboxId: SandboxId) {
    const rows = yield* sql<ManagedSandboxRow>`
      SELECT * FROM managed_sandboxes
      WHERE sandbox_id = ${sandboxId}
      LIMIT 1
    `.pipe(Effect.mapError((cause) => new ManagedSandboxStoreError({ operation: "get", cause })));
    const row = rows[0];
    return row === undefined ? Option.none() : Option.some(rowToManagedSandbox(row));
  });

  const upsert = Effect.fn("ManagedSandboxStore.upsert")(function* (sandbox: ManagedSandbox) {
    const specJson = encodeSpec(sandbox.spec);
    const role = sandbox.role ?? "environment";
    yield* sql`
      INSERT INTO managed_sandboxes (
        sandbox_id,
        provider_id,
        provider_kind,
        provider_label,
        external_id,
        environment_id,
        project_id,
        project_title,
        repo_url,
        branch,
        thread_id,
        role,
        status,
        endpoint_url,
        spec_json,
        snapshot_id,
        error_message,
        created_at,
        updated_at,
        last_active_at
      ) VALUES (
        ${sandbox.sandboxId},
        ${sandbox.providerId},
        ${sandbox.providerKind},
        ${sandbox.providerLabel},
        ${sandbox.externalId},
        ${sandbox.environmentId},
        ${sandbox.projectId},
        ${sandbox.projectTitle},
        ${sandbox.repoUrl},
        ${sandbox.branch},
        ${sandbox.threadId},
        ${role},
        ${sandbox.status},
        ${sandbox.endpointUrl},
        ${specJson},
        ${sandbox.snapshotId},
        ${sandbox.errorMessage},
        ${sandbox.createdAt},
        ${sandbox.updatedAt},
        ${sandbox.lastActiveAt}
      )
      ON CONFLICT(sandbox_id) DO UPDATE SET
        provider_id = excluded.provider_id,
        provider_kind = excluded.provider_kind,
        provider_label = excluded.provider_label,
        external_id = excluded.external_id,
        environment_id = excluded.environment_id,
        project_id = excluded.project_id,
        project_title = excluded.project_title,
        repo_url = excluded.repo_url,
        branch = excluded.branch,
        thread_id = excluded.thread_id,
        role = excluded.role,
        status = excluded.status,
        endpoint_url = excluded.endpoint_url,
        spec_json = excluded.spec_json,
        snapshot_id = excluded.snapshot_id,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at,
        last_active_at = excluded.last_active_at
    `.pipe(
      Effect.mapError((cause) => new ManagedSandboxStoreError({ operation: "upsert", cause })),
    );
  });

  const remove = Effect.fn("ManagedSandboxStore.remove")(function* (sandboxId: SandboxId) {
    yield* sql`
      DELETE FROM managed_sandboxes
      WHERE sandbox_id = ${sandboxId}
    `.pipe(
      Effect.mapError((cause) => new ManagedSandboxStoreError({ operation: "remove", cause })),
    );
  });

  const listBaseSnapshots = Effect.fn("ManagedSandboxStore.listBaseSnapshots")(
    function* (options?: { readonly providerId?: SandboxProviderId }) {
      const providerId = options?.providerId;
      const rows = yield* (
        providerId !== undefined
          ? sql<SandboxBaseSnapshotRow>`
            SELECT * FROM sandbox_base_snapshots
            WHERE provider_id = ${providerId}
            ORDER BY updated_at DESC
          `
          : sql<SandboxBaseSnapshotRow>`
            SELECT * FROM sandbox_base_snapshots
            ORDER BY updated_at DESC
          `
      ).pipe(
        Effect.mapError(
          (cause) => new ManagedSandboxStoreError({ operation: "listBaseSnapshots", cause }),
        ),
      );
      return rows.map(rowToBaseSnapshot);
    },
  );

  const findBaseSnapshot = Effect.fn("ManagedSandboxStore.findBaseSnapshot")(
    function* (input: {
      readonly providerId: SandboxProviderId;
      readonly projectId?: ProjectId | null | undefined;
      readonly repoUrl?: string | null | undefined;
    }) {
      const candidateKeys: string[] = [];
      if (input.projectId) candidateKeys.push(`project:${input.projectId}`);
      if (input.repoUrl) candidateKeys.push(`repo:${normalizeBaseSnapshotRepoKey(input.repoUrl)}`);
      for (const key of candidateKeys) {
        const rows = yield* sql<SandboxBaseSnapshotRow>`
          SELECT * FROM sandbox_base_snapshots
          WHERE provider_id = ${input.providerId} AND scope_key = ${key}
          LIMIT 1
        `;
        if (rows[0] !== undefined) {
          return Option.some(rowToBaseSnapshot(rows[0]));
        }
      }
      if (input.repoUrl) {
        const normalized = normalizeBaseSnapshotRepoKey(input.repoUrl);
        const rows = yield* sql<SandboxBaseSnapshotRow>`
          SELECT * FROM sandbox_base_snapshots
          WHERE provider_id = ${input.providerId} AND repo_url IS NOT NULL
          ORDER BY updated_at DESC
        `;
        const matched = rows.find(
          (row) =>
            row.repo_url !== null && normalizeBaseSnapshotRepoKey(row.repo_url) === normalized,
        );
        if (matched !== undefined) {
          return Option.some(rowToBaseSnapshot(matched));
        }
      }
      return Option.none();
    },
    Effect.mapError(
      (cause) => new ManagedSandboxStoreError({ operation: "findBaseSnapshot", cause }),
    ),
  );

  const upsertBaseSnapshot = Effect.fn("ManagedSandboxStore.upsertBaseSnapshot")(function* (
    snapshot: SandboxBaseSnapshot,
  ) {
    yield* sql`
      INSERT INTO sandbox_base_snapshots (
        provider_id,
        scope_key,
        project_id,
        project_title,
        repo_url,
        branch,
        snapshot_id,
        install_command,
        created_at,
        updated_at
      ) VALUES (
        ${snapshot.providerId},
        ${snapshot.scopeKey},
        ${snapshot.projectId},
        ${snapshot.projectTitle},
        ${snapshot.repoUrl},
        ${snapshot.branch},
        ${snapshot.snapshotId},
        ${snapshot.installCommand},
        ${snapshot.createdAt},
        ${snapshot.updatedAt}
      )
      ON CONFLICT(provider_id, scope_key) DO UPDATE SET
        project_id = excluded.project_id,
        project_title = excluded.project_title,
        repo_url = excluded.repo_url,
        branch = excluded.branch,
        snapshot_id = excluded.snapshot_id,
        install_command = excluded.install_command,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "upsertBaseSnapshot", cause }),
      ),
    );
  });

  const getThreadCiMode = Effect.fn("ManagedSandboxStore.getThreadCiMode")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<ThreadCiModeRow>`
      SELECT * FROM thread_ci_modes
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "getThreadCiMode", cause }),
      ),
    );
    const row = rows[0];
    return row === undefined ? Option.none() : Option.some(rowToThreadCiMode(row));
  });

  const upsertThreadCiMode = Effect.fn("ManagedSandboxStore.upsertThreadCiMode")(function* (
    config: ThreadCiModeConfig,
  ) {
    const specJson = config.spec ? encodeSpec(config.spec) : null;
    yield* sql`
      INSERT INTO thread_ci_modes (
        thread_id,
        enabled,
        provider_id,
        spec_json,
        strict_local_guard,
        updated_at
      ) VALUES (
        ${config.threadId},
        ${config.enabled ? 1 : 0},
        ${config.providerId ?? null},
        ${specJson},
        ${config.strictLocalGuard === true ? 1 : 0},
        ${config.updatedAt}
      )
      ON CONFLICT(thread_id) DO UPDATE SET
        enabled = excluded.enabled,
        provider_id = excluded.provider_id,
        spec_json = excluded.spec_json,
        strict_local_guard = excluded.strict_local_guard,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "upsertThreadCiMode", cause }),
      ),
    );
  });

  const deleteThreadCiMode = Effect.fn("ManagedSandboxStore.deleteThreadCiMode")(function* (
    threadId: ThreadId,
  ) {
    yield* sql`
      DELETE FROM thread_ci_modes
      WHERE thread_id = ${threadId}
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "deleteThreadCiMode", cause }),
      ),
    );
  });

  const findCiRunnerForThread = Effect.fn("ManagedSandboxStore.findCiRunnerForThread")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<ManagedSandboxRow>`
      SELECT * FROM managed_sandboxes
      WHERE thread_id = ${threadId} AND role = 'ci-runner' AND status != 'destroyed'
      ORDER BY updated_at DESC
      LIMIT 1
    `.pipe(
      Effect.mapError(
        (cause) => new ManagedSandboxStoreError({ operation: "findCiRunnerForThread", cause }),
      ),
    );
    const row = rows[0];
    return row === undefined ? Option.none() : Option.some(rowToManagedSandbox(row));
  });

  return ManagedSandboxStore.of({
    list,
    listByThreadId,
    get,
    upsert,
    remove,
    listBaseSnapshots,
    findBaseSnapshot,
    upsertBaseSnapshot,
    getThreadCiMode,
    upsertThreadCiMode,
    deleteThreadCiMode,
    findCiRunnerForThread,
  });
});

export const layer = Layer.effect(ManagedSandboxStore, make);
