import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestratorMcpSandboxOptions,
  type Project,
  type SandboxError,
  type SandboxId,
  type SandboxSpec,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as SandboxOrchestratorService from "../sandbox/SandboxOrchestratorService.ts";

const mapSandboxDelegationError = (error: SandboxError): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({
    code:
      error.code === "missing_credentials"
        ? "capability_denied"
        : error.code === "provider_not_found" ||
            error.code === "sandbox_not_found" ||
            error.code === "concurrency_limit" ||
            error.code === "invalid_state" ||
            error.code === "unsupported"
          ? "invalid_request"
          : "orchestration_error",
    message: error.detail,
  });

const requireSandboxOrchestrator = (
  orchestrator: Option.Option<SandboxOrchestratorService.SandboxOrchestratorService["Service"]>,
) =>
  Effect.fromOption(orchestrator).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Cloud sandboxes are not available on this environment.",
        }),
    ),
  );

/**
 * Resolves an existing cloud sandbox target into its linked `environmentId`,
 * resuming the sandbox first when it is sleeping.
 */
export const resolveExistingSandboxTarget = Effect.fn(
  "SandboxDelegation.resolveExistingSandboxTarget",
)(function* (
  orchestratorOption: Option.Option<
    SandboxOrchestratorService.SandboxOrchestratorService["Service"]
  >,
  sandboxId: SandboxId,
): Effect.fn.Return<
  { readonly sandboxId: SandboxId; readonly environmentId: EnvironmentId },
  OrchestratorMcpFailure
> {
  const orchestrator = yield* requireSandboxOrchestrator(orchestratorOption);
  const { sandboxes } = yield* orchestrator
    .list({ includeDestroyed: false })
    .pipe(Effect.mapError(mapSandboxDelegationError));
  let sandbox = sandboxes.find((entry) => entry.sandboxId === sandboxId);
  if (!sandbox) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Cloud sandbox "${sandboxId}" was not found or has been destroyed.`,
    });
  }
  if (sandbox.status === "sleeping") {
    const resumed = yield* orchestrator
      .resume({ sandboxId })
      .pipe(Effect.mapError(mapSandboxDelegationError));
    sandbox = resumed.sandbox;
  }
  if (!sandbox.environmentId) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Cloud sandbox "${sandbox.sandboxId}" is ${sandbox.status}${
        sandbox.endpointUrl ? ` (${sandbox.endpointUrl})` : ""
      } and is not paired as a linked environment yet. Wait for pairing or inspect it with t3_sandbox_list.`,
    });
  }
  return { sandboxId: sandbox.sandboxId, environmentId: sandbox.environmentId };
});

/**
 * Provisions a fresh cloud sandbox for `delegate_task` with `isolation: "sandbox"`
 * and returns its linked `environmentId` once ready for remote delegation.
 */
export const provisionSandboxForDelegation = Effect.fn(
  "SandboxDelegation.provisionSandboxForDelegation",
)(function* (input: {
  readonly orchestrator: Option.Option<
    SandboxOrchestratorService.SandboxOrchestratorService["Service"]
  >;
  readonly project: Project;
  readonly branch: string | null;
  readonly parentThreadId: ThreadId;
  readonly title?: string | undefined;
  readonly options?: OrchestratorMcpSandboxOptions | undefined;
}): Effect.fn.Return<
  { readonly sandboxId: SandboxId; readonly environmentId: EnvironmentId },
  OrchestratorMcpFailure
> {
  const orchestrator = yield* requireSandboxOrchestrator(input.orchestrator);
  const opts = input.options;
  const hasSpecOverrides =
    opts?.preset !== undefined ||
    opts?.snapshotId !== undefined ||
    opts?.ingressMode !== undefined ||
    opts?.destroyOnSettle !== undefined;
  const spec: SandboxSpec | undefined = hasSpecOverrides
    ? {
        preset: opts?.preset ?? "medium",
        ...(opts?.snapshotId !== undefined ? { snapshotId: opts.snapshotId } : {}),
        ...(opts?.ingressMode !== undefined ? { ingressMode: opts.ingressMode } : {}),
        ...(opts?.destroyOnSettle !== undefined
          ? { destroyOnSettle: opts.destroyOnSettle }
          : { destroyOnSettle: true }),
      }
    : undefined;

  const repoUrl = input.project.repositoryIdentity?.locator.remoteUrl;
  const created = yield* orchestrator
    .create({
      ...(opts?.providerId !== undefined ? { providerId: opts.providerId } : {}),
      projectId: input.project.id,
      projectTitle: input.project.title,
      ...(repoUrl !== undefined ? { repoUrl } : {}),
      ...(input.branch !== null ? { branch: input.branch } : {}),
      threadId: input.parentThreadId,
      label: input.title ?? `${input.project.title} task`,
      ...(spec !== undefined ? { spec } : {}),
    })
    .pipe(Effect.mapError(mapSandboxDelegationError));

  if (!created.sandbox.environmentId) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Provisioned cloud sandbox "${created.sandbox.sandboxId}"${
        created.sandbox.endpointUrl ? ` (${created.sandbox.endpointUrl})` : ""
      }, but it is not paired as a linked environment yet. Inspect or clean it up with t3_sandbox_list / t3_sandbox_destroy.`,
    });
  }

  return {
    sandboxId: created.sandbox.sandboxId,
    environmentId: created.sandbox.environmentId,
  };
});
