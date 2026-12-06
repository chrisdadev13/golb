import {
  OrchestratorMcpFailure,
  type SandboxConnectionBootstrap,
  type SandboxError,
  type SandboxSpec,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as SandboxOrchestratorService from "../../../sandbox/SandboxOrchestratorService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SandboxToolkit, type SandboxMcpConnectionSummary } from "./tools.ts";

const mapSandboxError = (error: SandboxError): OrchestratorMcpFailure => {
  switch (error.code) {
    case "provider_not_found":
    case "sandbox_not_found":
    case "concurrency_limit":
    case "invalid_state":
    case "unsupported":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: error.detail,
      });
    case "missing_credentials":
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message: error.detail,
      });
    case "provider_request_failed":
    case "bootstrap_failed":
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error.detail,
      });
  }
};

const summarizeConnection = (
  connection: SandboxConnectionBootstrap | null,
  fallbackEnvironmentId: SandboxMcpConnectionSummary["environmentId"],
  fallbackEndpointUrl: string | null,
): SandboxMcpConnectionSummary => ({
  ready: connection !== null,
  environmentId: connection?.environmentId ?? fallbackEnvironmentId,
  httpBaseUrl: connection?.httpBaseUrl ?? fallbackEndpointUrl,
  wsBaseUrl: connection?.wsBaseUrl ?? null,
});

const requireSandboxAccess = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration")) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot manage cloud sandboxes.",
    });
  }
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.capabilities.cloudSandboxes !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Cloud sandboxes are not enabled on this environment.",
    });
  }
  const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
  return { scope, orchestrator };
});

const handlers = {
  t3_sandbox_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .list(
          input.includeDestroyed === undefined
            ? undefined
            : { includeDestroyed: input.includeDestroyed },
        )
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_create: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { scope, orchestrator } = yield* requireSandboxAccess;
      const hasSpecOverrides =
        input.preset !== undefined ||
        input.vcpus !== undefined ||
        input.memoryMb !== undefined ||
        input.diskGb !== undefined ||
        input.region !== undefined ||
        input.snapshotId !== undefined ||
        input.ingressMode !== undefined ||
        input.destroyOnSettle !== undefined;
      const spec: SandboxSpec | undefined = hasSpecOverrides
        ? {
            preset: input.preset ?? "medium",
            ...(input.vcpus !== undefined ? { vcpus: input.vcpus } : {}),
            ...(input.memoryMb !== undefined ? { memoryMb: input.memoryMb } : {}),
            ...(input.diskGb !== undefined ? { diskGb: input.diskGb } : {}),
            ...(input.region !== undefined ? { region: input.region } : {}),
            ...(input.snapshotId !== undefined ? { snapshotId: input.snapshotId } : {}),
            ...(input.ingressMode !== undefined ? { ingressMode: input.ingressMode } : {}),
            ...(input.destroyOnSettle !== undefined
              ? { destroyOnSettle: input.destroyOnSettle }
              : {}),
          }
        : undefined;
      const result = yield* orchestrator
        .create({
          ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.projectTitle !== undefined ? { projectTitle: input.projectTitle } : {}),
          ...(input.repoUrl !== undefined ? { repoUrl: input.repoUrl } : {}),
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.threadId !== undefined
            ? { threadId: input.threadId }
            : scope.thread !== undefined
              ? { threadId: scope.thread.threadId }
              : {}),
          ...(spec !== undefined ? { spec } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
      return {
        sandbox: result.sandbox,
        connection: summarizeConnection(
          result.connection,
          result.sandbox.environmentId,
          result.sandbox.endpointUrl,
        ),
      };
    }),
  ),
  t3_sandbox_pause: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .pause({ sandboxId: input.sandboxId })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_resume: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      const result = yield* orchestrator
        .resume({ sandboxId: input.sandboxId })
        .pipe(Effect.mapError(mapSandboxError));
      return {
        sandbox: result.sandbox,
        connection: summarizeConnection(
          result.connection,
          result.sandbox.environmentId,
          result.sandbox.endpointUrl,
        ),
      };
    }),
  ),
  t3_sandbox_snapshot: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .snapshot({
          sandboxId: input.sandboxId,
          ...(input.name !== undefined ? { name: input.name } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_sandbox_destroy: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const { orchestrator } = yield* requireSandboxAccess;
      return yield* orchestrator
        .destroy({
          sandboxId: input.sandboxId,
          ...(input.force !== undefined ? { force: input.force } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof SandboxToolkit.tools>;

export const layer = McpToolAccess.toLayer(SandboxToolkit, handlers);
