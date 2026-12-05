import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  type IsoDateTime,
  type ManagedSandbox,
  ProviderInstanceId,
  SandboxError,
  SandboxId,
  SandboxProviderId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as SandboxOrchestratorService from "../../../sandbox/SandboxOrchestratorService.ts";
import * as AnalyticsService from "../../../telemetry/AnalyticsService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ToolFailures from "../../ToolFailures.ts";

const environmentId = EnvironmentId.make("env:sandbox-mcp-test");
const threadId = ThreadId.make("thread:sandbox-mcp-test");
const sandboxId = SandboxId.make("sb-mcp1234567890ab");
const providerId = SandboxProviderId.make("boat-primary");
const nowIso = "2026-12-05T17:00:00.000Z" as IsoDateTime;

const sampleSandbox = (overrides: Partial<ManagedSandbox> = {}): ManagedSandbox => ({
  sandboxId,
  providerId,
  providerKind: "boat",
  providerLabel: "Boat Primary",
  externalId: "boat_ext_1",
  environmentId: EnvironmentId.make("env:remote-sb-1"),
  projectId: null,
  projectTitle: "T3 Code",
  repoUrl: "https://github.com/t3tools/t3code.git",
  branch: "main",
  threadId,
  status: "running",
  endpointUrl: "https://sb-1.boat.test",
  spec: DEFAULT_SANDBOX_SPEC,
  snapshotId: null,
  errorMessage: null,
  createdAt: nowIso,
  updatedAt: nowIso,
  lastActiveAt: nowIso,
  ...overrides,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "sandbox-mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "sandbox-mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (
  overrides: Partial<McpInvocationContext.McpInvocationScope> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "session:sandbox-mcp",
  thread: {
    threadId,
    providerSessionId: "session:sandbox-mcp",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
  ...overrides,
});

const makeLayer = (options?: {
  readonly cloudSandboxes?: boolean;
  readonly orchestrator?: Partial<SandboxOrchestratorService.SandboxOrchestratorService["Service"]>;
}) =>
  McpHttpServer.layerSandboxToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(ToolFailures.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(AnalyticsService.AnalyticsService)({}),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed(id === threadId ? liveThreadShell(threadId) : null),
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId,
            label: "Test Env",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: {
              repositoryIdentity: false,
              cloudSandboxes: options?.cloudSandboxes ?? true,
            },
          }),
        }),
        Layer.mock(SandboxOrchestratorService.SandboxOrchestratorService)({
          list: () => Effect.succeed({ sandboxes: [sampleSandbox()] }),
          create: () =>
            Effect.succeed({
              sandbox: sampleSandbox(),
              connection: {
                environmentId: EnvironmentId.make("env:remote-sb-1"),
                label: "T3 Code",
                httpBaseUrl: "https://sb-1.boat.test",
                wsBaseUrl: "wss://sb-1.boat.test",
                token: "super-secret-bootstrap-token-must-not-leak",
              },
            }),
          pause: () => Effect.succeed({ sandbox: sampleSandbox({ status: "sleeping" }) }),
          resume: () =>
            Effect.succeed({
              sandbox: sampleSandbox({ status: "running" }),
              connection: {
                environmentId: EnvironmentId.make("env:remote-sb-1"),
                label: "T3 Code",
                httpBaseUrl: "https://sb-1.boat.test",
                wsBaseUrl: "wss://sb-1.boat.test",
                token: "super-secret-resume-token-must-not-leak",
              },
            }),
          snapshot: () =>
            Effect.succeed({
              sandbox: sampleSandbox({ snapshotId: "snap-42" }),
              snapshotId: "snap-42",
            }),
          destroy: () => Effect.succeed({ sandboxId }),
          ...options?.orchestrator,
        }),
      ),
    ),
  );

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = threadScope(),
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      );
    const first = result.content[0];
    const parsed = first?.type === "text" ? JSON.parse(first.text) : undefined;
    return {
      isError: result.isError === true,
      payload: parsed,
      rawText: first?.type === "text" ? first.text : "",
    };
  });

it.effect("runs full sandbox MCP lifecycle and redacts raw bootstrap session tokens", () =>
  Effect.gen(function* () {
    const created = yield* callTool("t3_sandbox_create", {
      providerId,
      label: "CI runner",
      preset: "large",
      ingressMode: "tunnel",
    });
    expect(created.isError).toBe(false);
    expect(created.payload.sandbox.sandboxId).toBe(sandboxId);
    expect(created.payload.connection).toEqual({
      ready: true,
      environmentId: "env:remote-sb-1",
      httpBaseUrl: "https://sb-1.boat.test",
      wsBaseUrl: "wss://sb-1.boat.test",
    });
    expect(created.rawText).not.toContain("super-secret-bootstrap-token");

    const listed = yield* callTool("t3_sandbox_list", {});
    expect(listed.isError).toBe(false);
    expect(listed.payload.sandboxes).toHaveLength(1);

    const paused = yield* callTool("t3_sandbox_pause", { sandboxId });
    expect(paused.isError).toBe(false);
    expect(paused.payload.sandbox.status).toBe("sleeping");

    const resumed = yield* callTool("t3_sandbox_resume", { sandboxId });
    expect(resumed.isError).toBe(false);
    expect(resumed.payload.connection.ready).toBe(true);
    expect(resumed.rawText).not.toContain("super-secret-resume-token");

    const snapshotted = yield* callTool("t3_sandbox_snapshot", {
      sandboxId,
      name: "warm-deps",
    });
    expect(snapshotted.isError).toBe(false);
    expect(snapshotted.payload.snapshotId).toBe("snap-42");

    const destroyed = yield* callTool("t3_sandbox_destroy", { sandboxId, force: true });
    expect(destroyed.isError).toBe(false);
    expect(destroyed.payload.sandboxId).toBe(sandboxId);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "denies access when cloudSandboxes capability is off, scope is missing, or client is read-only",
  () =>
    Effect.gen(function* () {
      // Missing orchestration capability
      const noScope = yield* callTool(
        "t3_sandbox_list",
        {},
        threadScope({ capabilities: new Set() }),
      );
      expect(noScope.isError).toBe(true);
      expect(noScope.payload.code).toBe("capability_denied");

      // Read-only outside MCP client can list, but cannot create/destroy
      const readOnlyScope = threadScope({
        thread: undefined,
        client: {
          sessionId: "ro-session",
          label: "Read-only client",
          access: "read-only",
        },
      });
      const roList = yield* callTool("t3_sandbox_list", {}, readOnlyScope);
      expect(roList.isError).toBe(false);
      const roCreate = yield* callTool("t3_sandbox_create", { label: "No" }, readOnlyScope);
      expect(roCreate.isError).toBe(true);
      expect(roCreate.payload.code).toBe("capability_denied");

      // Fenced linked peer caller (below full access) cannot create sandboxes on this machine
      const fencedLinkedScope = threadScope({
        thread: undefined,
        client: {
          sessionId: "peer-session",
          label: "Peer machine",
          access: "auto",
          linked: true,
        },
      });
      const peerCreate = yield* callTool(
        "t3_sandbox_create",
        { label: "Remote" },
        fencedLinkedScope,
      );
      expect(peerCreate.isError).toBe(true);
      expect(peerCreate.payload.code).toBe("capability_denied");
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("refuses sandbox tools when ServerEnvironment advertises cloudSandboxes=false", () =>
  Effect.gen(function* () {
    const result = yield* callTool("t3_sandbox_list", {});
    expect(result.isError).toBe(true);
    expect(result.payload.code).toBe("capability_denied");
  }).pipe(Effect.provide(makeLayer({ cloudSandboxes: false }))),
);

it.effect("maps SandboxError failures into structured OrchestratorMcpFailure codes", () =>
  Effect.gen(function* () {
    const missingCreds = yield* callTool("t3_sandbox_create", { label: "Needs key" });
    expect(missingCreds.isError).toBe(true);
    expect(missingCreds.payload.code).toBe("capability_denied");

    const notFound = yield* callTool("t3_sandbox_pause", { sandboxId });
    expect(notFound.isError).toBe(true);
    expect(notFound.payload.code).toBe("invalid_request");
  }).pipe(
    Effect.provide(
      makeLayer({
        orchestrator: {
          create: () =>
            Effect.fail(
              new SandboxError({
                operation: "create",
                code: "missing_credentials",
                detail: "No Boat.dev API key configured.",
              }),
            ),
          pause: () =>
            Effect.fail(
              new SandboxError({
                operation: "pause",
                code: "sandbox_not_found",
                detail: "Sandbox not found.",
              }),
            ),
        },
      }),
    ),
  ),
);
