import {
  DEFAULT_SANDBOX_SPEC,
  resolveSandboxSpec,
  SandboxProviderId,
  ServerSettings,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";

import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import { buildSandboxBootstrapScript, T3_SANDBOX_PORT } from "./sandboxBootstrap.ts";
import * as SandboxOrchestratorService from "./SandboxOrchestratorService.ts";
import { buildSandboxTunnelBootstrapSnippet, resolveSandboxIngressMode } from "./sandboxTunnel.ts";

const CAPTURE_DRIVER_SCRIPT = `
const fs = require("node:fs");
const captureFile = process.env.CAPTURE_FILE;
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const req = JSON.parse(input.trim());
  const existing = fs.existsSync(captureFile) ? JSON.parse(fs.readFileSync(captureFile, "utf8")) : [];
  existing.push(req);
  fs.writeFileSync(captureFile, JSON.stringify(existing));
  if (req.action === "create") {
    console.log(JSON.stringify({
      externalId: "vpc_" + req.sandboxId,
      status: "running",
      endpointUrl: "https://tunnel-" + req.sandboxId + ".connect.test",
    }));
    return;
  }
  if (req.action === "pause") {
    console.log(JSON.stringify({ externalId: req.externalId, status: "sleeping" }));
    return;
  }
  if (req.action === "resume") {
    console.log(JSON.stringify({
      externalId: req.externalId,
      status: "running",
      endpointUrl: "https://tunnel-resumed.connect.test",
    }));
    return;
  }
  console.log(JSON.stringify({ ok: true }));
});
`;

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

describe("sandboxTunnel", () => {
  it("resolves ingressMode defaulting to direct and honoring spec over provider default", () => {
    expect(resolveSandboxIngressMode(undefined, undefined)).toBe("direct");
    expect(resolveSandboxIngressMode(undefined, "tunnel")).toBe("tunnel");
    expect(resolveSandboxIngressMode("direct", "tunnel")).toBe("direct");
    expect(resolveSandboxSpec(undefined, { ingressMode: "tunnel" }).ingressMode).toBe("tunnel");
    expect(
      resolveSandboxSpec({ preset: "small", ingressMode: "direct" }, { ingressMode: "tunnel" })
        .ingressMode,
    ).toBe("direct");
  });

  it("emits direct mode without tunnel snippet and binds 0.0.0.0", () => {
    const script = buildSandboxBootstrapScript({
      t3Port: T3_SANDBOX_PORT,
      ingressMode: "direct",
    });
    expect(script).toContain("--host 0.0.0.0");
    expect(script).toContain("T3CODE_LAN=true");
    expect(script).not.toContain("T3_TUNNEL_PID_FILE");
    expect(script).not.toContain("cloudflared");
  });

  it("emits loopback-only t3 serve and T3 Connect / cloudflared snippet in tunnel mode", () => {
    const script = buildSandboxBootstrapScript({
      t3Port: 4123,
      ingressMode: "tunnel",
      tunnelToken: "tok'with-quote",
    });
    expect(script).toContain("--host 127.0.0.1");
    expect(script).not.toContain("--host 0.0.0.0");
    expect(script).toContain('T3_TUNNEL_ORIGIN="http://127.0.0.1:4123"');
    expect(script).toContain("T3_SANDBOX_TUNNEL_TOKEN='tok'\\''with-quote'");
    expect(script).toContain("TUNNEL_POST_QUANTUM=");
    expect(script).toContain("t3 up --connect --no-lan");
    expect(script).toContain('kill -0 "$T3_TUNNEL_PID"');
  });

  it("allows disabling post-quantum and overriding cloudflared binary", () => {
    const snippet = buildSandboxTunnelBootstrapSnippet({
      t3Port: 3773,
      postQuantum: false,
      cloudflaredBin: "/opt/bin/cloudflared",
    });
    expect(snippet).toContain("T3_CLOUDFLARED_BIN='/opt/bin/cloudflared'");
    expect(snippet).not.toContain("TUNNEL_POST_QUANTUM");
  });

  it.live("passes tunnel bootstrap through SandboxOrchestratorService create and resume", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-tunnel-" });
      const scriptPath = path.join(tempDir, "driver.cjs");
      const capturePath = path.join(tempDir, "captured.json");
      yield* fs.writeFileString(scriptPath, CAPTURE_DRIVER_SCRIPT);

      const providerId = "private-vpc" as SandboxProviderId;
      const settingsRef = yield* Ref.make(
        decodeSettings({
          sandboxProviders: [
            {
              kind: "command",
              id: providerId,
              label: "Private VPC Runner",
              command: `CAPTURE_FILE='${capturePath}' node '${scriptPath}'`,
              defaultIngressMode: "tunnel",
              defaultSpec: DEFAULT_SANDBOX_SPEC,
              maxConcurrentSandboxes: 2,
              defaultIdleSleepMinutes: 15,
              maxLifetimeMinutes: 120,
            },
          ],
          defaultSandboxProviderId: providerId,
        }),
      );

      const layer = SandboxOrchestratorService.layer.pipe(
        Layer.provideMerge(ManagedSandboxStore.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(
          Layer.mock(ServerSettingsService.ServerSettingsService)({
            getSettings: Ref.get(settingsRef),
          }),
        ),
        Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        Layer.provide(ProcessRunner.layer),
        Layer.provide(HandoffGit.layer.pipe(Layer.provide(VcsProcess.layer))),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
        const created = yield* orchestrator.create({ label: "Private VM" });
        expect(created.sandbox.spec.ingressMode).toBe("tunnel");

        yield* orchestrator.pause({ sandboxId: created.sandbox.sandboxId });
        yield* orchestrator.resume({ sandboxId: created.sandbox.sandboxId });
      }).pipe(Effect.provide(layer));

      const captured = JSON.parse(yield* fs.readFileString(capturePath)) as Array<{
        action: string;
        bootstrapScript?: string;
        spec?: { ingressMode?: string };
      }>;
      const createCall = captured.find((entry) => entry.action === "create");
      const resumeCall = captured.find((entry) => entry.action === "resume");
      expect(createCall?.spec?.ingressMode).toBe("tunnel");
      expect(createCall?.bootstrapScript).toContain("--host 127.0.0.1");
      expect(createCall?.bootstrapScript).toContain("t3 up --connect --no-lan");
      expect(resumeCall?.bootstrapScript).toContain("--host 127.0.0.1");
      expect(resumeCall?.bootstrapScript).toContain("T3_TUNNEL_PID_FILE");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
