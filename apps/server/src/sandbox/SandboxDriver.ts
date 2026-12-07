import type {
  EnvironmentId,
  ResolvedSandboxSpec,
  SandboxError,
  SandboxId,
  SandboxStatus,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

import type { SandboxHandoffPayload } from "./sandboxBootstrap.ts";

export interface SandboxDriverCreateInput {
  readonly sandboxId: SandboxId;
  readonly label: string;
  readonly spec: ResolvedSandboxSpec;
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly t3Port: number;
  readonly bootstrapScript: string;
  readonly bootstrapToken: string;
  /** Secret literals injected into `bootstrapScript` so drivers can redact them from diagnostics. */
  readonly secretValues?: ReadonlyArray<string> | undefined;
  /** Skip detached `t3 serve` bootstrap & auto-pairing (e.g. when baking a base snapshot). */
  readonly skipBootstrap?: boolean | undefined;
  /** Optional bundled local git handoff payload for drivers that inspect it directly. */
  readonly handoff?: SandboxHandoffPayload | undefined;
}

export interface SandboxDriverCreateResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly sessionToken?: string | null | undefined;
  readonly pairingError?: string | null | undefined;
}

export interface SandboxDriverStatusResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
}

export interface SandboxDriverResumeInput {
  readonly t3Port: number;
  readonly bootstrapScript: string;
  readonly bootstrapToken: string;
  readonly maxLifetimeMinutes?: number | undefined;
  readonly secretValues?: ReadonlyArray<string> | undefined;
  readonly label?: string | undefined;
}

export interface SandboxDriverResumeResult {
  readonly externalId: string;
  readonly status: SandboxStatus;
  readonly endpointUrl: string | null;
  readonly snapshotId?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly sessionToken?: string | null | undefined;
  readonly pairingError?: string | null | undefined;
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

export interface SandboxDriverExecInput {
  readonly script: string;
  readonly timeoutMs?: number | undefined;
  /** Hint for short helper commands (e.g. file sync chunks) to execute inline without detached polling. */
  readonly synchronous?: boolean | undefined;
}

export interface SandboxDriverExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface SandboxDriver {
  readonly create: (
    input: SandboxDriverCreateInput,
  ) => Effect.Effect<SandboxDriverCreateResult, SandboxError>;
  readonly status: (externalId: string) => Effect.Effect<SandboxDriverStatusResult, SandboxError>;
  readonly pause: (externalId: string) => Effect.Effect<SandboxDriverStatusResult, SandboxError>;
  readonly resume: (
    externalId: string,
    input?: SandboxDriverResumeInput,
  ) => Effect.Effect<SandboxDriverResumeResult, SandboxError>;
  readonly snapshot: (
    externalId: string,
    name?: string,
  ) => Effect.Effect<SandboxDriverSnapshotResult, SandboxError>;
  readonly destroy: (externalId: string) => Effect.Effect<void, SandboxError>;
  readonly list: () => Effect.Effect<ReadonlyArray<SandboxDriverListItem>, SandboxError>;
  readonly test: () => Effect.Effect<SandboxDriverTestResult, SandboxError>;
  /** Synchronously executes a setup script inside the sandbox (used for base snapshot baking). */
  readonly runCommand?: (externalId: string, script: string) => Effect.Effect<void, SandboxError>;
  /** Executes a shell script inside the sandbox and captures exit code and output (used by CI Mode). */
  readonly exec?: (
    externalId: string,
    input: SandboxDriverExecInput,
  ) => Effect.Effect<SandboxDriverExecResult, SandboxError>;
}
