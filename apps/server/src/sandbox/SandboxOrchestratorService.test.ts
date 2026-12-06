import {
  DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
  DEFAULT_SANDBOX_SPEC,
  EnvironmentId,
  ProjectId,
  SandboxProviderId,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import * as HandoffGit from "../peer/handoff/HandoffGit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { mapSettingsSecrets, SECRET_REDACTED } from "../settingsSecrets.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import { buildSandboxEndpointUrl, formatBootstrapFailureSummary } from "./sandboxBootstrap.ts";
import { normalizeSandboxRepoUrl, resolveSandboxGithubToken } from "./sandboxGithubAuth.ts";
import * as SandboxOrchestratorService from "./SandboxOrchestratorService.ts";

const MOCK_DRIVER_SCRIPT = `
const fs = require("node:fs");
const stateFile = process.env.MOCK_SANDBOX_STATE_FILE;
const readState = () => {
  try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch { return { boxes: {}, requests: [] }; }
};
const writeState = (state) => fs.writeFileSync(stateFile, JSON.stringify(state));
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const req = JSON.parse(input.trim());
  const state = readState();
  state.requests.push(req);
  if (req.action === "test") {
    writeState(state);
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
  if (req.action === "exec") {
    writeState(state);
    console.log(JSON.stringify({ ok: true }));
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
    writeState(state);
    console.log(JSON.stringify({ sandboxes: Object.values(state.boxes) }));
    return;
  }
  process.exit(1);
});
`;

const decodeDefaultSettings = Schema.decodeUnknownSync(ServerSettings);

function makeTestLayer(
  settingsRef: Ref.Ref<ServerSettings>,
  options?: { readonly httpClient?: HttpClient.HttpClient },
) {
  const settingsLayer = Layer.mock(ServerSettingsService.ServerSettingsService)({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Ref.get(settingsRef),
  });

  const secretResolverLayer = Layer.mock(SecretResolver.SecretResolver)({
    read: (refs) => Effect.succeed(refs.map(() => "resolved-secret")),
    label: (id) => Effect.succeed(String(id)),
  });

  const httpLayer = options?.httpClient
    ? Layer.succeed(HttpClient.HttpClient, options.httpClient)
    : FetchHttpClient.layer;

  return SandboxOrchestratorService.layer.pipe(
    Layer.provideMerge(ManagedSandboxStore.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(settingsLayer),
    Layer.provide(secretResolverLayer),
    Layer.provide(ProcessRunner.layer),
    Layer.provide(HandoffGit.layer.pipe(Layer.provide(VcsProcess.layer))),
    Layer.provide(httpLayer),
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

          // Creating a second active sandbox is not artificially capped by maxConcurrentSandboxes.
          const secondCreated = yield* orchestrator.create({ label: "Second" });
          expect(secondCreated.sandbox.status).toBe("running");
          yield* orchestrator.destroy({ sandboxId: secondCreated.sandbox.sandboxId });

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

  it.live(
    "bakes a project base snapshot, reuses it on launch, forwards opted-in credentials without persisting them, and cleans up on thread settle",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-p2-" });
        const scriptPath = path.join(tempDir, "driver.cjs");
        const statePath = path.join(tempDir, "state.json");
        yield* fs.writeFileString(scriptPath, MOCK_DRIVER_SCRIPT);

        const providerId = "trusted-cmd" as SandboxProviderId;
        const projectId = ProjectId.make("project:t3code");
        const threadId = ThreadId.make("thread:settle-me");

        const initialSettings = decodeDefaultSettings({
          sandboxProviders: [
            {
              kind: "command",
              id: providerId,
              label: "Trusted Cloud",
              command: `MOCK_SANDBOX_STATE_FILE='${statePath}' node '${scriptPath}'`,
              defaultSpec: DEFAULT_SANDBOX_SPEC,
              maxConcurrentSandboxes: 5,
              defaultIdleSleepMinutes: 15,
              maxLifetimeMinutes: 120,
              forwardCredentials: true,
            },
          ],
          defaultSandboxProviderId: providerId,
          sandboxCredentialForwarding: {
            ...DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
            forwardGithubToken: true,
            githubToken: "ghp_secret_for_sandbox",
            forwardAnthropicApiKey: true,
            anthropicApiKey: "sk-ant-secret-key",
            forwardOpenaiApiKey: false,
            openaiApiKey: "sk-openai-should-not-forward",
          },
          sandboxInstallScript: "vp i",
          sandboxEnvVars: [
            { name: "POSTHOG_API_KEY", value: "phc_secret_value", sensitive: true },
            { name: "GIT_AUTHOR_EMAIL", value: "dev@example.com", sensitive: false },
          ],
        });

        // Verify redaction covers sandboxCredentialForwarding and sensitive sandboxEnvVars.
        const redacted = mapSettingsSecrets(initialSettings, (secret) =>
          secret.sensitive
            ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
            : { value: secret.value, redacted: false },
        );
        expect(redacted.sandboxCredentialForwarding.githubToken).toBe(SECRET_REDACTED);
        expect(redacted.sandboxCredentialForwarding.anthropicApiKey).toBe(SECRET_REDACTED);
        expect(redacted.sandboxCredentialForwarding.openaiApiKey).toBe(SECRET_REDACTED);
        expect(redacted.sandboxEnvVars).toEqual([
          { name: "POSTHOG_API_KEY", value: "", sensitive: true, valueRedacted: true },
          { name: "GIT_AUTHOR_EMAIL", value: "dev@example.com", sensitive: false },
        ]);

        const settingsRef = yield* Ref.make(initialSettings);

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;

          // 1. Bake base snapshot for the project (falls back to persisted sandboxInstallScript).
          const baked = yield* orchestrator.bakeBaseSnapshot({
            providerId,
            projectId,
            projectTitle: "T3 Code",
            repoUrl: "https://github.com/t3tools/t3code.git",
            branch: "main",
          });
          expect(baked.baseSnapshot.snapshotId).toContain("snap_manual_t3-base-t3-code");
          expect(baked.baseSnapshot.installCommand).toBe("vp i");

          const baseSnaps = yield* orchestrator.listBaseSnapshots({ providerId });
          expect(baseSnaps.baseSnapshots).toHaveLength(1);
          expect(baseSnaps.baseSnapshots[0]?.snapshotId).toBe(baked.baseSnapshot.snapshotId);

          // 2. Launching a sandbox for the same project automatically picks up the baked snapshotId.
          const ephemeral = yield* orchestrator.create({
            providerId,
            projectId,
            projectTitle: "T3 Code",
            repoUrl: "https://github.com/t3tools/t3code.git",
            threadId,
            spec: { preset: "medium", destroyOnSettle: true },
          });
          expect(ephemeral.sandbox.snapshotId).toBe(baked.baseSnapshot.snapshotId);

          // Forwarded credentials must NOT be persisted in SQLite spec.envVars.
          expect(ephemeral.sandbox.spec.envVars).toBeUndefined();

          // Inspect driver requests: builder was destroyed, forwarded opted-in secrets reached bootstrap,
          // and disabled OpenAI key was NOT forwarded.
          const state = JSON.parse(yield* fs.readFileString(statePath)) as {
            readonly boxes: Record<string, unknown>;
            readonly requests: ReadonlyArray<{
              readonly action: string;
              readonly bootstrapScript?: string;
            }>;
          };
          const createReq = state.requests.find(
            (req) => req.action === "create" && !req.bootstrapScript?.includes("vp i"),
          );
          expect(createReq?.bootstrapScript).toContain("GH_TOKEN='ghp_secret_for_sandbox'");
          expect(createReq?.bootstrapScript).toContain("ANTHROPIC_API_KEY='sk-ant-secret-key'");
          expect(createReq?.bootstrapScript).toContain("POSTHOG_API_KEY='phc_secret_value'");
          expect(createReq?.bootstrapScript).toContain("GIT_AUTHOR_EMAIL='dev@example.com'");
          expect(createReq?.bootstrapScript).not.toContain("sk-openai-should-not-forward");

          // 3. Create a second sandbox on the same thread with destroyOnSettle: false.
          const persistent = yield* orchestrator.create({
            providerId,
            projectId,
            threadId,
            spec: { preset: "small", destroyOnSettle: false },
          });

          // 4. Thread settle tears down only the destroyOnSettle sandbox.
          yield* orchestrator.destroyForSettledThread(threadId);
          const remaining = yield* orchestrator.list();
          expect(remaining.sandboxes.map((entry) => entry.sandboxId)).toEqual([
            persistent.sandbox.sandboxId,
          ]);
        }).pipe(Effect.provide(makeTestLayer(settingsRef)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("bundles unpushed commits and dirty local files into bootstrap via HandoffGit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-handoff-test-" });
      const scriptPath = path.join(tempDir, "driver.cjs");
      const statePath = path.join(tempDir, "state.json");
      const bareRemote = path.join(tempDir, "remote.git");
      const localRepo = path.join(tempDir, "local");
      yield* fs.writeFileString(scriptPath, MOCK_DRIVER_SCRIPT);

      const runner = yield* ProcessRunner.ProcessRunner;
      const runGit = (cwd: string, args: ReadonlyArray<string>) =>
        runner
          .run({ command: "git", args, cwd })
          .pipe(
            Effect.tap((res) =>
              res.code === 0
                ? Effect.void
                : Effect.die(new Error(`git ${args.join(" ")} failed: ${res.stderr}`)),
            ),
          );

      yield* fs.makeDirectory(bareRemote, { recursive: true });
      yield* runGit(bareRemote, ["init", "--bare"]);
      yield* runGit(tempDir, ["clone", bareRemote, localRepo]);
      yield* runGit(localRepo, ["config", "user.email", "test@example.com"]);
      yield* runGit(localRepo, ["config", "user.name", "Test"]);
      yield* fs.writeFileString(path.join(localRepo, "README.md"), "base\n");
      yield* runGit(localRepo, ["add", "."]);
      yield* runGit(localRepo, ["commit", "-m", "initial"]);
      yield* runGit(localRepo, ["push", "-u", "origin", "HEAD"]);

      // Create an unpushed commit + an uncommitted dirty file.
      yield* fs.writeFileString(path.join(localRepo, "feature.ts"), "export const x = 1;\n");
      yield* runGit(localRepo, ["add", "feature.ts"]);
      yield* runGit(localRepo, ["commit", "-m", "unpushed work"]);
      yield* fs.writeFileString(path.join(localRepo, "dirty.txt"), "uncommitted change\n");

      const providerId = "handoff-cmd" as SandboxProviderId;
      const settingsRef = yield* Ref.make(
        decodeDefaultSettings({
          sandboxProviders: [
            {
              kind: "command",
              id: providerId,
              label: "Handoff Driver",
              command: `MOCK_SANDBOX_STATE_FILE='${statePath}' node '${scriptPath}'`,
              defaultSpec: DEFAULT_SANDBOX_SPEC,
              maxConcurrentSandboxes: 5,
              defaultIdleSleepMinutes: 15,
              maxLifetimeMinutes: 120,
            },
          ],
          defaultSandboxProviderId: providerId,
        }),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
        const created = yield* orchestrator.create({
          providerId,
          sourceCwd: localRepo,
          syncLocalWork: true,
        });
        expect(created.localWorkSynced).toBe(true);
        expect(created.sandbox.repoUrl).toBe(bareRemote);

        const state = JSON.parse(yield* fs.readFileString(statePath)) as {
          readonly requests: ReadonlyArray<{
            readonly action: string;
            readonly bootstrapScript?: string;
            readonly handoff?: { readonly tip: string; readonly snapshot: string } | null;
          }>;
        };
        const createReq = state.requests.find((req) => req.action === "create");
        expect(createReq?.handoff?.tip).toMatch(/^[0-9a-f]{40}$/);
        expect(createReq?.handoff?.snapshot).toMatch(/^[0-9a-f]{40}$/);
        expect(createReq?.bootstrapScript).toContain("T3_HANDOFF_BUNDLE_EOF");
      }).pipe(Effect.provide(makeTestLayer(settingsRef)));
    }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );

  it.live(
    "auto-pairs Boat.dev and Vercel sandboxes via well-known descriptor and /oauth/token",
    () =>
      Effect.gen(function* () {
        const seenTokenExchanges: Array<string> = [];
        let boatHostReady = false;

        const mockHttp = HttpClient.make((request) => {
          const url = new URL(request.url);
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ id: "boat-box-1", state: "running" }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-box-1/host"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ url: "https://boat-box-1.vm.test" }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-box-1/commands"
          ) {
            boatHostReady = true;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ ok: true }), { status: 200 }),
              ),
            );
          }
          if (
            url.hostname === "boat-box-1.vm.test" &&
            url.pathname === "/.well-known/t3/environment"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                boatHostReady
                  ? new Response(
                      JSON.stringify({
                        environmentId: "env-boat-live-1",
                        label: "Boat VM",
                        serverVersion: "1.0.0",
                        orchestrationProtocolVersion: 2,
                        platform: { os: "linux", arch: "x64", machine: "cloud" },
                        capabilities: { repositoryIdentity: true },
                      }),
                      { status: 200 },
                    )
                  : new Response("booting", { status: 503 }),
              ),
            );
          }
          if (url.hostname === "boat-box-1.vm.test" && url.pathname === "/oauth/token") {
            seenTokenExchanges.push(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    access_token: "live-bearer-session-token",
                    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                    token_type: "Bearer",
                    expires_in: 3600,
                    scope: "orchestration:read orchestration:operate",
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
          );
        });

        const providerId = "boat-live" as SandboxProviderId;
        const settingsRef = yield* Ref.make(
          decodeDefaultSettings({
            sandboxProviders: [
              {
                kind: "boat",
                id: providerId,
                label: "Boat Live",
                apiKey: "boat_test_key",
                apiBaseUrl: "https://boat.test",
                defaultSpec: DEFAULT_SANDBOX_SPEC,
                maxConcurrentSandboxes: 5,
                defaultIdleSleepMinutes: 15,
                maxLifetimeMinutes: 120,
              },
            ],
            defaultSandboxProviderId: providerId,
          }),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
          const created = yield* orchestrator.create({
            providerId,
            label: "Live Cloud Run",
          });
          expect(seenTokenExchanges).toHaveLength(1);
          expect(created.sandbox.environmentId).toBe("env-boat-live-1" as EnvironmentId);
          expect(created.connection).toEqual({
            environmentId: "env-boat-live-1" as EnvironmentId,
            label: "Live Cloud Run",
            httpBaseUrl: "https://boat-box-1.vm.test",
            wsBaseUrl: "wss://boat-box-1.vm.test",
            token: "live-bearer-session-token",
          });
        }).pipe(Effect.provide(makeTestLayer(settingsRef, { httpClient: mockHttp })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "defaults to clean GitHub HTTPS clone without bundling local changes, and keeps resume non-destructive",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-gh-clone-" });
        const scriptPath = path.join(tempDir, "driver.cjs");
        const statePath = path.join(tempDir, "state.json");
        yield* fs.writeFileString(scriptPath, MOCK_DRIVER_SCRIPT);

        const providerId = "gh-cmd" as SandboxProviderId;
        const settingsRef = yield* Ref.make(
          decodeDefaultSettings({
            sandboxProviders: [
              {
                kind: "command",
                id: providerId,
                label: "GitHub Driver",
                command: `MOCK_SANDBOX_STATE_FILE='${statePath}' node '${scriptPath}'`,
                defaultSpec: DEFAULT_SANDBOX_SPEC,
                maxConcurrentSandboxes: 5,
                defaultIdleSleepMinutes: 15,
                maxLifetimeMinutes: 120,
                forwardCredentials: true,
              },
            ],
            defaultSandboxProviderId: providerId,
            sourceControlHosts: {
              github: {
                tokens: { "github.com": "ghp_from_source_control" },
              },
            },
          }),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
          // Passing sourceCwd without syncLocalWork: true must NOT try to pack local git changes.
          const created = yield* orchestrator.create({
            providerId,
            repoUrl: "git@github.com:t3tools/t3code.git",
            branch: "feat/github-first",
            sourceCwd: tempDir,
          });
          expect(created.localWorkSynced).toBeUndefined();
          expect(created.sandbox.repoUrl).toBe("https://github.com/t3tools/t3code.git");

          yield* orchestrator.pause({ sandboxId: created.sandbox.sandboxId });
          yield* orchestrator.resume({ sandboxId: created.sandbox.sandboxId });

          const state = JSON.parse(yield* fs.readFileString(statePath)) as {
            readonly requests: ReadonlyArray<{
              readonly action: string;
              readonly bootstrapScript?: string;
            }>;
          };
          const createReq = state.requests.find((req) => req.action === "create");
          const resumeReq = state.requests.find((req) => req.action === "resume");

          expect(createReq?.bootstrapScript).toContain(
            "REPO_URL='https://github.com/t3tools/t3code.git'",
          );
          expect(createReq?.bootstrapScript).toContain("git clone --filter=blob:none");
          expect(createReq?.bootstrapScript).toContain("GH_TOKEN='ghp_from_source_control'");
          expect(createReq?.bootstrapScript).toContain(
            "checkout -B 'feat/github-first' 'refs/remotes/origin/feat/github-first'",
          );
          expect(createReq?.bootstrapScript).not.toContain("T3_HANDOFF_BUNDLE_EOF");

          // Resuming an existing sandbox fetches without resetting the in-progress checkout.
          expect(resumeReq?.bootstrapScript).not.toContain(
            "checkout -B 'feat/github-first' 'refs/remotes/origin/feat/github-first'",
          );
        }).pipe(Effect.provide(makeTestLayer(settingsRef)));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("resolves GitHub token cascade and normalizes SSH URLs safely", () =>
    Effect.gen(function* () {
      expect(normalizeSandboxRepoUrl("git@github.com:t3tools/t3code.git")).toBe(
        "https://github.com/t3tools/t3code.git",
      );
      expect(normalizeSandboxRepoUrl("https://user:secret@github.com/t3tools/t3code.git")).toBe(
        "https://github.com/t3tools/t3code.git",
      );

      const mockSecretResolver = Layer.mock(SecretResolver.SecretResolver)({
        read: (refs) => Effect.succeed(refs.map(() => "")),
        label: (id) => Effect.succeed(String(id)),
      });

      const runWith = (options: {
        readonly settings: ServerSettings;
        readonly repoUrl?: string;
        readonly env?: Record<string, string | undefined>;
        readonly ghStdout?: string;
        readonly ghCode?: number;
      }) =>
        resolveSandboxGithubToken({
          settings: options.settings,
          repoUrl: options.repoUrl,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              mockSecretResolver,
              Layer.succeed(HostProcess.Environment, options.env ?? {}),
              Layer.mock(ProcessRunner.ProcessRunner)({
                run: () =>
                  Effect.succeed({
                    stdout: options.ghStdout ?? "",
                    stderr: "",
                    code: (options.ghCode ?? 1) as never,
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  }),
              }),
            ),
          ),
        );

      // 1. Explicit Cloud Machines PAT override wins over Source Control and env.
      const overrideRes = yield* runWith({
        settings: decodeDefaultSettings({
          sandboxCredentialForwarding: {
            ...DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
            githubToken: "ghp_override",
          },
          sourceControlHosts: { github: { tokens: { "github.com": "ghp_sc" } } },
        }),
        repoUrl: "git@github.com:t3tools/t3code.git",
        env: { GH_TOKEN: "ghp_env" },
        ghStdout: "gho_cli\n",
        ghCode: 0,
      });
      expect(overrideRes).toEqual({
        token: "ghp_override",
        host: "github.com",
        source: "sandbox-override",
      });

      // 2. Source Control GitHub PAT wins over env and gh CLI.
      const scRes = yield* runWith({
        settings: decodeDefaultSettings({
          sourceControlHosts: { github: { tokens: { "github.com": "ghp_sc" } } },
        }),
        repoUrl: "https://github.com/t3tools/t3code.git",
        env: { GH_TOKEN: "ghp_env" },
        ghStdout: "gho_cli\n",
        ghCode: 0,
      });
      expect(scRes?.source).toBe("source-control-settings");
      expect(scRes?.token).toBe("ghp_sc");

      // 3. Host GH_TOKEN env var wins over gh CLI.
      const envRes = yield* runWith({
        settings: decodeDefaultSettings({}),
        repoUrl: "https://github.com/t3tools/t3code.git",
        env: { GH_TOKEN: "ghp_env" },
        ghStdout: "gho_cli\n",
        ghCode: 0,
      });
      expect(envRes?.source).toBe("env");
      expect(envRes?.token).toBe("ghp_env");

      // 4. Local `gh auth token` CLI fallback works with zero extra config.
      const ghRes = yield* runWith({
        settings: decodeDefaultSettings({}),
        repoUrl: "https://github.com/t3tools/t3code.git",
        ghStdout: "gho_from_cli\n",
        ghCode: 0,
      });
      expect(ghRes?.source).toBe("gh-cli");
      expect(ghRes?.token).toBe("gho_from_cli");

      // 5. Unexpired GitHub App sign-in session fallback (TestClock starts at epoch 0).
      const appRes = yield* runWith({
        settings: decodeDefaultSettings({
          sourceControlHosts: {
            github: {
              signIns: {
                "github.com": JSON.stringify({
                  accessToken: "ghu_app_token",
                  accessTokenExpiresAt: 60_000,
                }),
              },
            },
          },
        }),
        repoUrl: "https://github.com/t3tools/t3code.git",
      });
      expect(appRes?.source).toBe("github-app");
      expect(appRes?.token).toBe("ghu_app_token");

      // 6. Never forwards GitHub tokens to unrelated git hosts like gitlab.com.
      const gitlabRes = yield* runWith({
        settings: decodeDefaultSettings({
          sandboxCredentialForwarding: {
            ...DEFAULT_SANDBOX_CREDENTIAL_FORWARDING,
            githubToken: "ghp_override",
          },
        }),
        repoUrl: "https://gitlab.com/acme/project.git",
        env: { GH_TOKEN: "ghp_env" },
        ghStdout: "gho_cli\n",
        ghCode: 0,
      });
      expect(gitlabRes).toBeNull();
    }),
  );

  it.live(
    "requests public Boat hosts, preserves query strings on fallback URLs, and falls back to t3 pair for upstream binaries",
    () =>
      Effect.gen(function* () {
        expect(
          buildSandboxEndpointUrl(
            "https://box-1.on.boat.dev?_token=tok123&_generation=1",
            "/.well-known/t3/environment",
          ),
        ).toBe("https://box-1.on.boat.dev/.well-known/t3/environment?_token=tok123&_generation=1");

        const hostBodies: Array<Record<string, unknown>> = [];
        const seenWellKnownUrls: Array<string> = [];
        const seenSubjectTokens: Array<string> = [];

        const mockHttp = HttpClient.make((request) => {
          const url = new URL(request.url);
          const rawBody =
            request.body._tag === "Uint8Array"
              ? new TextDecoder().decode(request.body.body)
              : undefined;

          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ id: "boat-q-1", state: "running" }), { status: 202 }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-q-1/host"
          ) {
            const parsed = JSON.parse(rawBody ?? "{}") as Record<string, unknown>;
            hostBodies.push(parsed);
            if (parsed.public === true) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ error: "policy" }), { status: 400 }),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    url: "https://boat-q-1.vm.test?_token=edge_tok&_generation=1",
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-q-1/commands"
          ) {
            const parsed = JSON.parse(rawBody ?? "{}") as {
              readonly detached?: boolean;
              readonly command?: string;
            };
            if (parsed.detached) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ type: "command.started", processId: 101 }), {
                    status: 200,
                  }),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    exitCode: 0,
                    stdout: "Pairing with Boat VM.\nToken: minted-pair-code-xyz\n",
                    stderr: "",
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          if (
            url.hostname === "boat-q-1.vm.test" &&
            url.pathname === "/.well-known/t3/environment"
          ) {
            seenWellKnownUrls.push(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    environmentId: "env-boat-q-1",
                    label: "Boat VM",
                    serverVersion: "0.1.14",
                    orchestrationProtocolVersion: 2,
                    platform: { os: "linux", arch: "x64", machine: "cloud" },
                    capabilities: { repositoryIdentity: true },
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          if (url.hostname === "boat-q-1.vm.test" && url.pathname === "/oauth/token") {
            const params = new URLSearchParams(rawBody ?? "");
            const subjectToken = params.get("subject_token") ?? "";
            seenSubjectTokens.push(subjectToken);
            if (subjectToken !== "minted-pair-code-xyz") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    access_token: "upstream-paired-session-token",
                    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                    token_type: "Bearer",
                    expires_in: 3600,
                    scope: "orchestration:read orchestration:operate",
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
          );
        });

        const providerId = "boat-fallback" as SandboxProviderId;
        const settingsRef = yield* Ref.make(
          decodeDefaultSettings({
            sandboxProviders: [
              {
                kind: "boat",
                id: providerId,
                label: "Boat Fallback",
                apiKey: "boat_test_key",
                apiBaseUrl: "https://boat.test",
                defaultSpec: DEFAULT_SANDBOX_SPEC,
                maxConcurrentSandboxes: 5,
                defaultIdleSleepMinutes: 15,
                maxLifetimeMinutes: 120,
              },
            ],
            defaultSandboxProviderId: providerId,
          }),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
          const created = yield* orchestrator.create({
            providerId,
            label: "Upstream Binary",
          });
          expect(hostBodies).toEqual([{ port: 3773, public: true }, { port: 3773 }]);
          expect(seenWellKnownUrls).toEqual([
            "https://boat-q-1.vm.test/.well-known/t3/environment?_token=edge_tok&_generation=1",
          ]);
          expect(seenSubjectTokens).toHaveLength(2);
          expect(seenSubjectTokens[1]).toBe("minted-pair-code-xyz");
          expect(created.connection?.token).toBe("upstream-paired-session-token");
          expect(created.sandbox.errorMessage).toBeNull();
        }).pipe(Effect.provide(makeTestLayer(settingsRef, { httpClient: mockHttp })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "aborts Boat pairing immediately on non-zero bootstrap exit and enriches redacted git auth errors",
    () =>
      Effect.gen(function* () {
        expect(
          formatBootstrapFailureSummary(
            "Token: secret-pair-tok\nGH_TOKEN=ghp_supersecret123\nfatal: could not read Username for 'https://github.com': No such device or address",
            ["ghp_supersecret123"],
          ),
        ).toBe(
          "GH_TOKEN=[redacted] fatal: could not read Username for 'https://github.com': No such device or address",
        );

        let wellKnownProbes = 0;
        let stopCalled = false;
        let resumeBody: Record<string, unknown> | null = null;
        const mockHttp = HttpClient.make((request) => {
          const url = new URL(request.url);
          const rawBody =
            request.body._tag === "Uint8Array"
              ? new TextDecoder().decode(request.body.body)
              : undefined;
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ id: "boat-fail-1", state: "running" }), {
                  status: 202,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-fail-1/stop"
          ) {
            stopCalled = true;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ id: "boat-fail-1", state: "stopped" }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-fail-1/resume"
          ) {
            resumeBody = JSON.parse(rawBody ?? "{}") as Record<string, unknown>;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ id: "boat-fail-1", state: "running" }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-fail-1/host"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ url: "https://boat-fail-1.vm.test" }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "POST" &&
            url.pathname === "/sandboxes/boat-fail-1/commands"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ type: "command.started", processId: 42 }), {
                  status: 200,
                }),
              ),
            );
          }
          if (
            url.hostname === "boat.test" &&
            request.method === "GET" &&
            url.pathname === "/sandboxes/boat-fail-1/commands/42"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    type: "command.status",
                    running: false,
                    exitCode: 128,
                    stdout: "",
                    stderr: [
                      "Cloning into '/home/user/workspace'...",
                      "remote: Repository not found.",
                      "fatal: repository 'https://github.com/acme/private.git/' not found",
                    ].join("\n"),
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          if (url.hostname === "boat-fail-1.vm.test") {
            wellKnownProbes += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("not ready", { status: 502 })),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
          );
        });

        const providerId = "boat-fail" as SandboxProviderId;
        const settingsRef = yield* Ref.make(
          decodeDefaultSettings({
            sandboxProviders: [
              {
                kind: "boat",
                id: providerId,
                label: "Boat.dev",
                apiKey: "boat_test_key",
                apiBaseUrl: "https://boat.test",
                defaultSpec: DEFAULT_SANDBOX_SPEC,
                maxConcurrentSandboxes: 5,
                defaultIdleSleepMinutes: 15,
                maxLifetimeMinutes: 120,
                forwardCredentials: false,
              },
            ],
            defaultSandboxProviderId: providerId,
          }),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
          const created = yield* orchestrator.create({
            providerId,
            repoUrl: "git@github.com:acme/private.git",
            label: "Private Repo",
          });
          expect(DEFAULT_SANDBOX_SPEC.maxLifetimeMinutes).toBe(30);
          expect(wellKnownProbes).toBe(1);
          expect(stopCalled).toBe(true);
          expect(created.connection).toBeNull();
          expect(created.sandbox.status).toBe("sleeping");
          expect(created.sandbox.externalId).toBe("boat-fail-1");
          expect(created.sandbox.errorMessage).toContain("Sandbox bootstrap exited with code 128:");
          expect(created.sandbox.errorMessage).toContain("Repository not found.");
          expect(created.sandbox.errorMessage).toContain(
            'Enable Credential forwarding for "Boat.dev" in Settings → Cloud Machines',
          );

          // Resuming passes the configured TTL so Boat applies the same auto-stop window.
          const resumed = yield* orchestrator.resume({ sandboxId: created.sandbox.sandboxId });
          expect(resumeBody).toEqual({ ttlSeconds: 30 * 60 });
          expect(resumed.sandbox.status).toBe("sleeping");
        }).pipe(Effect.provide(makeTestLayer(settingsRef, { httpClient: mockHttp })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
