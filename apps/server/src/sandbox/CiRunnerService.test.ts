import {
  type IsoDateTime,
  type ManagedSandbox,
  ProjectId,
  SandboxId,
  SandboxProviderId,
  ThreadId,
} from "@t3tools/contracts";
import { isLightweightCiLocalCommand } from "@t3tools/provider-core/server/mcpSession";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { buildCiHookEnvironment, ensureCiHookShim } from "./CiHookShim.ts";
import * as CiRunnerService from "./CiRunnerService.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import * as SandboxOrchestratorService from "./SandboxOrchestratorService.ts";

const PROJECT_ID = ProjectId.make("project-ci-test");
const THREAD_ID = ThreadId.make("thread-ci-test");
const PROVIDER_ID = SandboxProviderId.make("boat-main");

const makeTestLayer = (input: {
  readonly localRepoDir: string;
  readonly remoteVmDir: string;
  readonly stateDir: string;
  readonly onRunnerCreated?: () => void;
  readonly onExecScript?: (script: string, synchronous: boolean | undefined) => void;
}) => {
  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  const baseLayer = Layer.mergeAll(
    NodeCrypto.layer,
    sqliteLayer,
    ServerConfig.layerTest(input.localRepoDir, { prefix: "t3-ci-runner-test-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const vcsLayer = VcsProcess.layer.pipe(Layer.provide(baseLayer));
  const procLayer = ProcessRunner.layer.pipe(Layer.provide(baseLayer));
  const storeLayer = ManagedSandboxStore.layer.pipe(Layer.provide(baseLayer));

  const mockOrchestrator = Layer.effect(
    SandboxOrchestratorService.SandboxOrchestratorService,
    Effect.gen(function* () {
      const store = yield* ManagedSandboxStore.ManagedSandboxStore;
      const proc = yield* ProcessRunner.ProcessRunner;
      const fs = yield* FileSystem.FileSystem;

      return SandboxOrchestratorService.SandboxOrchestratorService.of({
        list: () => Effect.succeed({ sandboxes: [] }),
        create: () => Effect.die("unused"),
        pause: () => Effect.die("unused"),
        resume: ({ sandboxId }) =>
          Effect.gen(function* () {
            const existing = Option.getOrThrow(yield* store.get(sandboxId));
            const next: ManagedSandbox = { ...existing, status: "running" };
            yield* store.upsert(next);
            return { sandbox: next, connection: null };
          }).pipe(Effect.orDie),
        destroy: ({ sandboxId }) => Effect.succeed({ sandboxId }),
        destroyForSettledThread: () => Effect.void,
        snapshot: () => Effect.die("unused"),
        listBaseSnapshots: () => Effect.succeed({ baseSnapshots: [] }),
        bakeBaseSnapshot: () => Effect.die("unused"),
        reconcile: () => Effect.succeed({ updated: 0, orphansFound: 0, sandboxes: [] }),
        testProvider: () => Effect.die("unused"),
        createCiRunner: (createInput) =>
          Effect.gen(function* () {
            input.onRunnerCreated?.();
            yield* fs.makeDirectory(input.remoteVmDir, { recursive: true });
            // Seed the simulated cloud VM workspace with a clone of the local repo.
            yield* proc.run({
              command: "sh",
              args: [
                "-lc",
                `rm -rf "${input.remoteVmDir}" && git clone --quiet "${input.localRepoDir}" "${input.remoteVmDir}"`,
              ],
              timeout: "30 seconds",
            });
            const now = "2026-01-01T00:00:00.000Z" as IsoDateTime;
            const sandbox: ManagedSandbox = {
              sandboxId: SandboxId.make("ci-testrunner01"),
              providerId: createInput.providerId ?? PROVIDER_ID,
              providerKind: "boat",
              providerLabel: "Boat.dev",
              externalId: "boat-ext-1",
              environmentId: null,
              projectId: createInput.projectId ?? null,
              projectTitle: createInput.projectTitle ?? null,
              repoUrl: createInput.repoUrl ?? null,
              branch: createInput.branch ?? null,
              threadId: createInput.threadId,
              role: "ci-runner",
              status: "running",
              endpointUrl: null,
              spec: { preset: "medium" },
              snapshotId: null,
              errorMessage: null,
              createdAt: now,
              updatedAt: now,
              lastActiveAt: now,
            };
            yield* store.upsert(sandbox);
            return { sandbox };
          }).pipe(Effect.orDie),
        execInSandbox: ({ script, timeoutMs, synchronous }) => {
          input.onExecScript?.(script, synchronous);
          return proc
            .run({
              command: "sh",
              args: ["-lc", script],
              env: {
                ...process.env,
                T3_WORKSPACE_DIR: input.remoteVmDir,
              },
              timeout: `${timeoutMs ?? 60_000} millis`,
              timeoutBehavior: "timedOutResult",
            })
            .pipe(
              Effect.map((res) => ({
                exitCode: res.code ?? (res.timedOut ? 124 : 1),
                stdout: res.stdout,
                stderr: res.stderr,
                timedOut: res.timedOut,
              })),
              Effect.orDie,
            );
        },
      });
    }),
  ).pipe(Layer.provide(Layer.mergeAll(baseLayer, storeLayer, procLayer)));

  const mockProjection = Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
    findThread: () =>
      Effect.succeed({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        worktreePath: input.localRepoDir,
        branch: "main",
      } as never),
  });

  const mockProjects = Layer.mock(ProjectStore.ProjectStoreV2)({
    get: () =>
      Effect.succeedSome({
        projectId: PROJECT_ID,
        title: "CI Test Repo",
        workspaceRoot: input.localRepoDir,
      } as never),
  });

  return CiRunnerService.layer.pipe(
    Layer.provideMerge(storeLayer),
    Layer.provideMerge(mockOrchestrator),
    Layer.provideMerge(mockProjection),
    Layer.provideMerge(mockProjects),
    Layer.provideMerge(vcsLayer),
    Layer.provideMerge(procLayer),
    Layer.provideMerge(baseLayer),
  );
};

describe("CiRunnerService", () => {
  it("classifies lightweight local commands vs heavy commands", () => {
    assert.isTrue(isLightweightCiLocalCommand("git status --short"));
    assert.isTrue(isLightweightCiLocalCommand("rg foo src/ | head -n 20"));
    assert.isTrue(isLightweightCiLocalCommand("ls -la && pwd"));
    assert.isFalse(isLightweightCiLocalCommand("vp test run foo.test.ts"));
    assert.isFalse(isLightweightCiLocalCommand("pnpm build"));
    assert.isFalse(isLightweightCiLocalCommand("git status && vitest run"));
  });

  it.effect("generates hook shim scripts and appends core.hooksPath env", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ci-shim-" });
        const { hooksDir } = yield* ensureCiHookShim({ stateDir: dir });
        assert.isTrue(yield* fs.exists(path.join(hooksDir, "pre-commit")));
        assert.isTrue(yield* fs.exists(path.join(hooksDir, "pre-push")));
        const env = buildCiHookEnvironment({
          hooksDir,
          hookEndpoint: "http://127.0.0.1:3773/api/ci/run-hook",
          authorizationHeader: "Bearer tok",
          existingEnv: { GIT_CONFIG_COUNT: "1" },
        });
        assert.equal(env.GIT_CONFIG_COUNT, "2");
        assert.equal(env.GIT_CONFIG_KEY_1, "core.hooksPath");
        assert.equal(env.GIT_CONFIG_VALUE_1, hooksDir);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live(
    "lazily boots runner, incrementally syncs local edits, rewrites paths, and syncs back non-ignored changes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const proc = yield* ProcessRunner.ProcessRunner;

          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ci-e2e-" });
          const localRepo = path.join(root, "local");
          const remoteVm = path.join(root, "remote");
          const stateDir = path.join(root, "state");
          yield* fs.makeDirectory(localRepo, { recursive: true });

          yield* proc.run({
            command: "sh",
            args: [
              "-lc",
              [
                "git init -b main",
                'git config user.email "test@example.com"',
                'git config user.name "Test"',
                'printf "dist/\\n" > .gitignore',
                'printf "hello\\n" > app.txt',
                "git add . && git commit -m init",
              ].join(" && "),
            ],
            cwd: localRepo,
            timeout: "30 seconds",
          });

          let boots = 0;
          const testLayer = makeTestLayer({
            localRepoDir: localRepo,
            remoteVmDir: remoteVm,
            stateDir,
            onRunnerCreated: () => {
              boots += 1;
            },
          });

          yield* Effect.gen(function* () {
            yield* runMigrations();
            const ci = yield* CiRunnerService.CiRunnerService;

            // Initially disabled.
            assert.equal((yield* ci.getCiModePolicy(THREAD_ID)).enabled, false);

            // Enable CI Mode (no VM boots yet!).
            yield* ci.setThreadCiMode({
              threadId: THREAD_ID,
              enabled: true,
              providerId: PROVIDER_ID,
              strictLocalGuard: true,
            });
            assert.equal(boots, 0);
            assert.equal((yield* ci.getCiModePolicy(THREAD_ID)).strictLocalGuard, true);

            // Edit a file locally, then run a command in the cloud runner that reads it,
            // writes a gitignored build artifact AND modifies a tracked file (like a formatter).
            yield* fs.writeFileString(path.join(localRepo, "app.txt"), "edited-locally\n");
            const run1 = yield* ci.execForThread({
              threadId: THREAD_ID,
              command:
                'echo "FROM_VM=$(cat app.txt) PATH=$PWD/app.txt"; mkdir -p dist; echo ignored > dist/out.js; printf "formatted-in-cloud\\n" > app.txt',
            });

            assert.equal(boots, 1);
            assert.isTrue(run1.runnerBooted);
            assert.equal(run1.exitCode, 0);
            assert.include(run1.stdout, "FROM_VM=edited-locally");
            // Remote workspace path is rewritten to the local worktree path.
            assert.include(run1.stdout, `PATH=${path.join(localRepo, "app.txt")}`);
            // Tracked formatted file synced back; gitignored dist/out.js did NOT sync back.
            assert.deepEqual(run1.syncedBackFiles, ["app.txt"]);
            assert.equal(
              yield* fs.readFileString(path.join(localRepo, "app.txt")),
              "formatted-in-cloud\n",
            );
            assert.isFalse(yield* fs.exists(path.join(localRepo, "dist/out.js")));

            // Second run reuses warm runner without re-booting and syncs 0 files when nothing changed.
            const run2 = yield* ci.execForThread({
              threadId: THREAD_ID,
              command: "cat app.txt",
            });
            assert.equal(boots, 1);
            assert.isFalse(run2.runnerBooted);
            assert.equal(run2.syncedUpCount, 0);
            assert.equal(run2.stdout.trim(), "formatted-in-cloud");
            assert.deepEqual(run2.syncedBackFiles, []);
          }).pipe(Effect.provide(testLayer));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
            ),
          ),
        ),
      ),
  );

  it.live("offloads repo pre-commit hook to cloud runner and re-stages auto-formatted files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const proc = yield* ProcessRunner.ProcessRunner;

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ci-hook-e2e-" });
        const localRepo = path.join(root, "local");
        const remoteVm = path.join(root, "remote");
        const stateDir = path.join(root, "state");
        yield* fs.makeDirectory(localRepo, { recursive: true });

        yield* proc.run({
          command: "sh",
          args: [
            "-lc",
            [
              "git init -b main",
              'git config user.email "test@example.com"',
              'git config user.name "Test"',
              'printf "unformatted\\n" > code.ts',
              "git add . && git commit -m init",
            ].join(" && "),
          ],
          cwd: localRepo,
          timeout: "30 seconds",
        });

        let boots = 0;
        const testLayer = makeTestLayer({
          localRepoDir: localRepo,
          remoteVmDir: remoteVm,
          stateDir,
          onRunnerCreated: () => {
            boots += 1;
          },
        });

        yield* Effect.gen(function* () {
          yield* runMigrations();
          const ci = yield* CiRunnerService.CiRunnerService;
          yield* ci.setThreadCiMode({
            threadId: THREAD_ID,
            enabled: true,
            providerId: PROVIDER_ID,
          });

          // Without a pre-commit hook in the repo, hook check returns immediately without booting a VM.
          const noop = yield* ci.runGitHookForThread({
            threadId: THREAD_ID,
            hookName: "pre-commit",
            args: [],
            cwd: localRepo,
            stdin: "",
          });
          assert.isFalse(noop.ran);
          assert.equal(noop.exitCode, 0);
          assert.equal(boots, 0);

          // Add a .husky/pre-commit hook that checks staged files and auto-formats code.ts + re-stages it.
          yield* fs.makeDirectory(path.join(localRepo, ".husky"), { recursive: true });
          yield* fs.writeFileString(
            path.join(localRepo, ".husky/pre-commit"),
            [
              "#!/bin/sh",
              'echo "STAGED=$(git diff --cached --name-only)"',
              'printf "hook-formatted\\n" > code.ts',
              "git add code.ts",
              "",
            ].join("\n"),
          );
          yield* fs.chmod(path.join(localRepo, ".husky/pre-commit"), 0o755);
          yield* proc.run({
            command: "sh",
            args: [
              "-lc",
              'git config core.hooksPath .husky && printf "dirty\\n" > code.ts && git add .husky/pre-commit code.ts',
            ],
            cwd: localRepo,
            timeout: "30 seconds",
          });

          const hookRes = yield* ci.runGitHookForThread({
            threadId: THREAD_ID,
            hookName: "pre-commit",
            args: [],
            cwd: localRepo,
            stdin: "",
          });
          assert.isTrue(hookRes.ran);
          assert.equal(hookRes.exitCode, 0);
          assert.equal(boots, 1);
          assert.include(hookRes.stdout, "code.ts");
          assert.include(hookRes.syncedBackFiles, "code.ts");
          assert.equal(
            yield* fs.readFileString(path.join(localRepo, "code.ts")),
            "hook-formatted\n",
          );
          // Verify code.ts was also re-staged in the local git index!
          const stagedBlob = yield* proc.run({
            command: "git",
            args: ["show", ":code.ts"],
            cwd: localRepo,
            timeout: "10 seconds",
          });
          assert.equal(stagedBlob.stdout, "hook-formatted\n");
        }).pipe(Effect.provide(testLayer));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
          ),
        ),
      ),
    ),
  );

  it.live(
    "uses git-patch sync for large tracked edits (including bracketed paths) and handles multi-chunk uploads for large untracked binaries",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const proc = yield* ProcessRunner.ProcessRunner;

          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ci-large-sync-" });
          const localRepo = path.join(root, "local");
          const remoteVm = path.join(root, "remote");
          const stateDir = path.join(root, "state");
          yield* fs.makeDirectory(path.join(localRepo, "locales"), { recursive: true });
          yield* fs.makeDirectory(path.join(localRepo, "app/pages/[slug]/[[id]]"), {
            recursive: true,
          });

          // Create a ~160 KiB tracked JSON file + bracketed route file.
          const baseLines = Array.from(
            { length: 2500 },
            (_, i) => `  "key_${i}": "value_${i}_${"x".repeat(36)}",`,
          );
          const makeLocaleJson = (footer: string) =>
            `{\n${baseLines.join("\n")}\n  "footer": "${footer}"\n}\n`;

          yield* fs.writeFileString(
            path.join(localRepo, "locales/en.json"),
            makeLocaleJson("original"),
          );
          yield* fs.writeFileString(
            path.join(localRepo, "app/pages/[slug]/[[id]]/index.vue"),
            "<template>old</template>\n",
          );

          yield* proc.run({
            command: "sh",
            args: [
              "-lc",
              [
                "git init -b main",
                'git config user.email "test@example.com"',
                'git config user.name "Test"',
                "git add . && git commit -m init",
              ].join(" && "),
            ],
            cwd: localRepo,
            timeout: "30 seconds",
          });

          const recordedExecs: Array<{ readonly script: string; readonly synchronous?: boolean }> =
            [];
          const testLayer = makeTestLayer({
            localRepoDir: localRepo,
            remoteVmDir: remoteVm,
            stateDir,
            onExecScript: (script, synchronous) => {
              recordedExecs.push({
                script,
                ...(synchronous !== undefined ? { synchronous } : {}),
              });
            },
          });

          yield* Effect.gen(function* () {
            yield* runMigrations();
            const ci = yield* CiRunnerService.CiRunnerService;
            yield* ci.setThreadCiMode({
              threadId: THREAD_ID,
              enabled: true,
              providerId: PROVIDER_ID,
            });

            // 1. Edit 1 line of the ~160 KiB tracked locale file + bracketed route + untracked file.
            yield* fs.writeFileString(
              path.join(localRepo, "locales/en.json"),
              makeLocaleJson("patched-fast"),
            );
            yield* fs.writeFileString(
              path.join(localRepo, "app/pages/[slug]/[[id]]/index.vue"),
              "<template>updated-bracket</template>\n",
            );
            yield* fs.writeFileString(path.join(localRepo, "notes.txt"), "brand-new\n");

            const run1 = yield* ci.execForThread({
              threadId: THREAD_ID,
              command:
                'tail -n 2 locales/en.json && cat "app/pages/[slug]/[[id]]/index.vue" && cat notes.txt',
            });
            assert.equal(run1.exitCode, 0);
            assert.include(run1.stdout, '"footer": "patched-fast"');
            assert.include(run1.stdout, "<template>updated-bracket</template>");
            assert.include(run1.stdout, "brand-new");
            // Patch sync should have applied via `git apply` in a single synchronous exec (no chunk loop).
            assert.isTrue(
              recordedExecs.some(
                (entry) => entry.synchronous === true && entry.script.includes("git apply"),
              ),
            );
            assert.isFalse(recordedExecs.some((entry) => entry.script.includes("T3_CI_CHUNK_EOF")));

            // 2. Add an incompressible ~80 KiB untracked binary file (> 48 KiB base64) to exercise
            //    parallel multi-chunk upload and verify extraction succeeds byte-for-byte.
            recordedExecs.length = 0;
            const blob = new Uint8Array(80_000);
            let seed = 0x12345678;
            for (let i = 0; i < blob.length; i += 1) {
              seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
              blob[i] = (seed >>> 24) & 0xff;
            }
            yield* fs.writeFile(path.join(localRepo, "blob.bin"), blob);

            const run2 = yield* ci.execForThread({
              threadId: THREAD_ID,
              command: "wc -c < blob.bin",
            });
            assert.equal(run2.exitCode, 0);
            assert.equal(run2.stdout.trim(), "80000");
            const remoteBlob = yield* fs.readFile(path.join(remoteVm, "blob.bin"));
            assert.deepEqual(remoteBlob, blob);
            assert.isTrue(
              recordedExecs.some(
                (entry) => entry.synchronous === true && entry.script.includes("T3_CI_CHUNK_EOF"),
              ),
            );
          }).pipe(Effect.provide(testLayer));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
            ),
          ),
        ),
      ),
  );
});
