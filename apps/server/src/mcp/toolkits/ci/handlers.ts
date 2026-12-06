import { OrchestratorMcpFailure, type SandboxError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CiRunnerService from "../../../sandbox/CiRunnerService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CiToolkit } from "./tools.ts";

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

const requireCiThreadAccess = McpInvocationContext.requireThreadMcpCapability("ci-runner").pipe(
  Effect.mapError(
    () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "CI Mode is not enabled on this thread.",
      }),
  ),
);

const handlers = {
  t3_ci_run: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* requireCiThreadAccess;
      const ciRunner = yield* CiRunnerService.CiRunnerService;
      return yield* ciRunner
        .execForThread({
          threadId: scope.thread.threadId,
          command: input.command,
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
          ...(input.syncBack !== undefined ? { syncBack: input.syncBack } : {}),
        })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
  t3_ci_status: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* requireCiThreadAccess;
      const ciRunner = yield* CiRunnerService.CiRunnerService;
      return yield* ciRunner
        .getThreadCiMode({ threadId: input.threadId ?? scope.thread.threadId })
        .pipe(Effect.mapError(mapSandboxError));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof CiToolkit.tools>;

export const layer = McpToolAccess.toLayer(CiToolkit, handlers);
