import {
  ManagedSandbox,
  OrchestratorMcpFailure,
  SandboxCiExecResult,
  ThreadCiModeConfig,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as CiRunnerService from "../../../sandbox/CiRunnerService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  CiRunnerService.CiRunnerService,
];

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies,
};

const CiRunTool = Tool.make("t3_ci_run", {
  ...shared,
  description:
    "Sync local edits to this thread's cloud CI runner, run a heavy command (tests, builds, typecheck, lint, installs, formatters), and safely sync back any modified files.",
  parameters: Schema.Struct({
    command: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
    cwd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 1_800_000 })),
    ),
    syncBack: Schema.optional(Schema.Boolean),
  }),
  success: SandboxCiExecResult,
})
  .annotate(Tool.Title, "Run command in cloud CI runner")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

const CiStatusTool = Tool.make("t3_ci_status", {
  ...shared,
  description: "Read this thread's CI Mode settings and attached cloud runner state.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    config: Schema.NullOr(ThreadCiModeConfig),
    runner: Schema.NullOr(ManagedSandbox),
  }),
})
  .annotate(Tool.Title, "Check cloud CI runner status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const CiToolkit = Toolkit.make(CiRunTool, CiStatusTool);
