import {
  EnvironmentId,
  ManagedSandbox,
  OrchestratorMcpFailure,
  ProjectId,
  SandboxId,
  SandboxIngressMode,
  SandboxPresetId,
  SandboxProviderId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SandboxOrchestratorService from "../../../sandbox/SandboxOrchestratorService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ServerEnvironment.ServerEnvironment,
  SandboxOrchestratorService.SandboxOrchestratorService,
];

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies,
};

/** Safe connection metadata for MCP callers — never exposes raw bootstrap bearer tokens. */
export const SandboxMcpConnectionSummary = Schema.Struct({
  ready: Schema.Boolean,
  environmentId: Schema.NullOr(EnvironmentId),
  httpBaseUrl: Schema.NullOr(Schema.String),
  wsBaseUrl: Schema.NullOr(Schema.String),
});
export type SandboxMcpConnectionSummary = typeof SandboxMcpConnectionSummary.Type;

const SandboxListTool = Tool.make("t3_sandbox_list", {
  ...shared,
  description: "List managed cloud sandboxes and their status, endpoint, and linked environmentId.",
  parameters: Schema.Struct({
    includeDestroyed: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandboxes: Schema.Array(ManagedSandbox),
  }),
})
  .annotate(Tool.Title, "List cloud sandboxes")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const SandboxCreateTool = Tool.make("t3_sandbox_create", {
  ...shared,
  description:
    "Provision a cloud sandbox running headless T3 Code. Use `ingressMode:'tunnel'` when the provider has no public HTTPS port.",
  parameters: Schema.Struct({
    providerId: Schema.optional(SandboxProviderId),
    label: Schema.optional(TrimmedNonEmptyString),
    projectId: Schema.optional(ProjectId),
    projectTitle: Schema.optional(TrimmedNonEmptyString),
    repoUrl: Schema.optional(TrimmedNonEmptyString),
    branch: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(ThreadId),
    preset: Schema.optional(SandboxPresetId),
    vcpus: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))),
    memoryMb: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 512, maximum: 262_144 })),
    ),
    diskGb: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 2048 }))),
    region: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
    snapshotId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    ingressMode: Schema.optional(SandboxIngressMode),
    destroyOnSettle: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    connection: SandboxMcpConnectionSummary,
  }),
})
  .annotate(Tool.Title, "Create a cloud sandbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const SandboxPauseTool = Tool.make("t3_sandbox_pause", {
  ...shared,
  description: "Pause a running cloud sandbox to sleep its compute while keeping its snapshot.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
  }),
})
  .annotate(Tool.Title, "Pause a cloud sandbox")
  .annotate(Tool.Destructive, true);

const SandboxResumeTool = Tool.make("t3_sandbox_resume", {
  ...shared,
  description: "Resume a sleeping cloud sandbox and restart its T3 Code server.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    connection: SandboxMcpConnectionSummary,
  }),
})
  .annotate(Tool.Title, "Resume a cloud sandbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const SandboxSnapshotTool = Tool.make("t3_sandbox_snapshot", {
  ...shared,
  description: "Capture a reusable disk snapshot of a cloud sandbox.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
    name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  success: Schema.Struct({
    sandbox: ManagedSandbox,
    snapshotId: TrimmedNonEmptyString,
  }),
})
  .annotate(Tool.Title, "Snapshot a cloud sandbox")
  .annotate(Tool.Destructive, true);

const SandboxDestroyTool = Tool.make("t3_sandbox_destroy", {
  ...shared,
  description: "Destroy a cloud sandbox and release its provider resources.",
  parameters: Schema.Struct({
    sandboxId: SandboxId,
    force: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    sandboxId: SandboxId,
  }),
})
  .annotate(Tool.Title, "Destroy a cloud sandbox")
  .annotate(Tool.Destructive, true);

export const SandboxToolkit = Toolkit.make(
  SandboxListTool,
  SandboxCreateTool,
  SandboxPauseTool,
  SandboxResumeTool,
  SandboxSnapshotTool,
  SandboxDestroyTool,
);
