import type {
  EnvironmentId,
  ResolvedSandboxSpec,
  SandboxError,
  SandboxId,
  SandboxStatus,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

export interface SandboxDriverCreateInput {
  readonly sandboxId: SandboxId;
  readonly label: string;
  readonly spec: ResolvedSandboxSpec;
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly t3Port: number;
  readonly bootstrapScript: string;
  readonly bootstrapToken: string;
}

export interface SandboxDriverCreateResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly sessionToken?: string | null | undefined;
}

export interface SandboxDriverStatusResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
}

export interface SandboxDriverResumeResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly sessionToken?: string | null | undefined;
}

export interface SandboxDriverSnapshotResult {
  readonly snapshotId: string;
  readonly status?: SandboxStatus | undefined;
}

export interface SandboxDriverListItem {
  readonly externalId: string;
  readonly name: string | null;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
}

export interface SandboxDriverTestResult {
  readonly ok: boolean;
  readonly accountLabel: string | null;
  readonly detail: string;
}

export interface SandboxDriver {
  readonly create: (
    input: SandboxDriverCreateInput,
  ) => Effect.Effect<SandboxDriverCreateResult, SandboxError>;
  readonly status: (externalId: string) => Effect.Effect<SandboxDriverStatusResult, SandboxError>;
  readonly pause: (externalId: string) => Effect.Effect<SandboxDriverStatusResult, SandboxError>;
  readonly resume: (
    externalId: string,
    input?: { readonly t3Port: number; readonly bootstrapScript: string },
  ) => Effect.Effect<SandboxDriverResumeResult, SandboxError>;
  readonly snapshot: (
    externalId: string,
    name?: string,
  ) => Effect.Effect<SandboxDriverSnapshotResult, SandboxError>;
  readonly destroy: (externalId: string) => Effect.Effect<void, SandboxError>;
  readonly list: () => Effect.Effect<ReadonlyArray<SandboxDriverListItem>, SandboxError>;
  readonly test: () => Effect.Effect<SandboxDriverTestResult, SandboxError>;
}
