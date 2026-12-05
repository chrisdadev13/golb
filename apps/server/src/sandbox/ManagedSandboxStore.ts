import {
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  IsoDateTime,
  type ManagedSandbox,
  ProjectId,
  SandboxId,
  SandboxProviderId,
  SandboxProviderKind,
  SandboxSpec,
  SandboxStatus,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeSpec = Schema.decodeUnknownOption(Schema.fromJsonString(SandboxSpec));
const encodeSpec = Schema.encodeSync(Schema.fromJsonString(SandboxSpec));
const decodeProviderKind = Schema.decodeUnknownOption(SandboxProviderKind);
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
  readonly status: string;
  readonly endpoint_url: string | null;
  readonly spec_json: string;
  readonly snapshot_id: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_active_at: string | null;
}

function rowToManagedSandbox(row: ManagedSandboxRow): ManagedSandbox {
  const providerKind = Option.getOrElse(
    decodeProviderKind(row.provider_kind),
    () => "command" as const,
  );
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

export class ManagedSandboxStoreError extends Schema.TaggedError<ManagedSandboxStoreError>()(
  "ManagedSandboxStoreError",
  {
    operation: Schema.Literals(["list", "get", "upsert", "remove"]),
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
    readonly get: (
      sandboxId: SandboxId,
    ) => Effect.Effect<Option.Option<ManagedSandbox>, ManagedSandboxStoreError>;
    readonly upsert: (sandbox: ManagedSandbox) => Effect.Effect<void, ManagedSandboxStoreError>;
    readonly remove: (sandboxId: SandboxId) => Effect.Effect<void, ManagedSandboxStoreError>;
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

  return ManagedSandboxStore.of({ list, get, upsert, remove });
});

export const layer = Layer.effect(ManagedSandboxStore, make);
