import {
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  SandboxProviderId,
  ServerSettings,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import * as SandboxOrchestratorService from "./SandboxOrchestratorService.ts";

const MOCK_DRIVER_SCRIPT = `
const fs = require("node:fs");
const stateFile = process.env.MOCK_SANDBOX_STATE_FILE;
const readState = () => {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return { boxes: {} }; }
};
const writeState = (state) => fs.writeFileSync(stateFile, JSON.stringify(state));
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const req = JSON.parse(input.trim());
  const state = readState();
  if (req.action === "test") {
    console.log(JSON.stringify({ ok: true, accountLabel: "mock-cloud", detail: "Mock driver ready." }));
    return;
  }
  if (req.action === "create") {
    const externalId = "ext_" + req.sandboxId;
    const box = {
      externalId,
      name: req.label,
      status: "running",
      endpointUrl: "https://" + externalId + ".sandbox.test",
      snapshotId: req.spec.snapshotId ?? null,
    };
    state.boxes[externalId] = box;
    writeState(state);
    console.log(JSON.stringify({
      ...box,
      environmentId: "env-" + req.sandboxId,
      sessionToken: "tok_" + req.sandboxId,
    }));
    return;
  }
  if (req.action === "pause") {
    const box = state.boxes[req.externalId];
    box.status = "sleeping";
    box.snapshotId = "snap_" + req.externalId;
    writeState(state);
    console.log(JSON.stringify(box));
    return;
  }
  if (req.action === "resume") {
    const box = state.boxes[req.externalId];
    box.status = "running";
    writeState(state);
    console.log(JSON.stringify({
      ...box,
      environmentId: "env-" + req.externalId,
      sessionToken: "tok_resumed_" + req.externalId,
    }));
    return;
  }
  if (req.action === "snapshot") {
    const box = state.boxes[req.externalId];
    const snapshotId = "snap_manual_" + (req.name || req.externalId);
    box.snapshotId = snapshotId;
    writeState(state);
    console.log(JSON.stringify({ snapshotId }));
    return;
  }
  if (req.action === "destroy") {
    delete state.boxes[req.externalId];
    writeState(state);
    console.log(JSON.stringify({ ok: true }));
    return;
  }
  if (req.action === "list") {
    console.log(JSON.stringify({ sandboxes: Object.values(state.boxes) }));
    return;
  }
  process.exit(1);
});
`;

const decodeDefaultSettings = Schema.decodeUnknownSync(ServerSettings);

function makeTestLayer(settingsRef: Ref.Ref<ServerSettings>) {
  const settingsLayer = Layer.succeed(
    ServerSettingsService.ServerSettingsService,
    ServerSettingsService.ServerSettingsService.of({
      start: Effect.void,
      ready: Effect.void,
      getSettings: Ref.get(settingsRef),
      updateSettings: () => Ref.get(settingsRef),
      streamChanges: undefined as never,
    }),
  );

  const secretResolverLayer = Layer.succeed(
    SecretResolver.SecretResolver,
    SecretResolver.SecretResolver.of({
      resolve: () => Effect.die("unused"),
      check: () => Effect.die("unused"),
    }),
  );

  return SandboxOrchestratorService.layer.pipe(
    Layer.provideMerge(ManagedSandboxStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(settingsLayer),
    Layer.provide(secretResolverLayer),
    Layer.provide(ProcessRunner.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
}

describe("SandboxOrchestratorService", () => {
  it.live(
    "creates, pauses, resumes, snapshots, reconciles, enforces limits, and destroys a sandbox",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-test-" });
        const scriptPath = path.join(tempDir, "driver.cjs");
        const statePath = path.join(tempDir, "state.json");
        yield* fs.writeFileString(scriptPath, MOCK_DRIVER_SCRIPT);

        const providerId = "local-cmd" as SandboxProviderId;
        const initialSettings = decodeDefaultSettings({
          sandboxProviders: [
            {
              kind: "command",
              id: providerId,
              label: "Local Command Driver",
              command: `MOCK_SANDBOX_STATE_FILE='${statePath}' node '${scriptPath}'`,
              defaultSpec: DEFAULT_SANDBOX_SPEC,
              maxConcurrentSandboxes: 1,
              defaultIdleSleepMinutes: 15,
              maxLifetimeMinutes: 120,
            },
          ],
          defaultSandboxProviderId: providerId,
        });
        const settingsRef = yield* Ref.make(initialSettings);

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;

          const testRes = yield* orchestrator.testProvider({ providerId });
          expect(testRes.ok).toBe(true);
          expect(testRes.accountLabel).toBe("mock-cloud");

          const created = yield* orchestrator.create({
            label: "Feature PR",
            repoUrl: "https://github.com/t3tools/t3code.git",
            branch: "feat/cloud",
            spec: { preset: "large", vcpus: 8, memoryMb: 16384 },
          });
          expect(created.sandbox.status).toBe("running");
          expect(created.sandbox.spec.vcpus).toBe(8);
          expect(created.sandbox.endpointUrl).toContain("https://ext_");
          expect(created.connection?.environmentId).toBe(
            `env-${created.sandbox.sandboxId}` as EnvironmentId,
          );
          expect(created.connection?.wsBaseUrl).toMatch(/^wss:\/\//);

          // Concurrency cap is 1: creating a second active sandbox must fail cleanly.
          const secondExit = yield* Effect.exit(orchestrator.create({ label: "Second" }));
          expect(Exit.isFailure(secondExit)).toBe(true);

          // Read model exposes metadata only (no session token).
          const listed = yield* orchestrator.list();
          expect(listed.sandboxes).toHaveLength(1);
          expect(listed.sandboxes[0]?.sandboxId).toBe(created.sandbox.sandboxId);

          const paused = yield* orchestrator.pause({ sandboxId: created.sandbox.sandboxId });
          expect(paused.sandbox.status).toBe("sleeping");
          expect(paused.sandbox.snapshotId).toContain("snap_");

          const resumed = yield* orchestrator.resume({ sandboxId: created.sandbox.sandboxId });
          expect(resumed.sandbox.status).toBe("running");
          expect(resumed.connection?.token).toContain("tok_resumed_");

          const snap = yield* orchestrator.snapshot({
            sandboxId: created.sandbox.sandboxId,
            name: "warm-base",
          });
          expect(snap.snapshotId).toBe("snap_manual_warm-base");

          const reconciled = yield* orchestrator.reconcile();
          expect(reconciled.orphansFound).toBe(0);

          yield* orchestrator.destroy({ sandboxId: created.sandbox.sandboxId });
          const afterDestroy = yield* orchestrator.list();
          expect(afterDestroy.sandboxes).toHaveLength(0);
        }).pipe(Effect.provide(makeTestLayer(settingsRef)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
