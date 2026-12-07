import * as NodeZlib from "node:zlib";

import {
  type IsoDateTime,
  type ManagedSandbox,
  type ProjectId,
  type SandboxCiExecInput,
  type SandboxCiExecResult,
  SandboxError,
  type SandboxGetThreadCiModeInput,
  type SandboxGetThreadCiModeResult,
  type SandboxId,
  type SandboxSetThreadCiModeInput,
  type SandboxSetThreadCiModeResult,
  type ThreadCiModeConfig,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { type CiInterceptedHook, ensureCiHookShim } from "./CiHookShim.ts";
import * as ManagedSandboxStore from "./ManagedSandboxStore.ts";
import * as SandboxOrchestratorService from "./SandboxOrchestratorService.ts";

const MAX_SYNC_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_CHUNK_CHARS = 48_000;
const SYNC_UPLOAD_CONCURRENCY = 6;
const PATCH_SYNC_MIN_RAW_BYTES = 32 * 1024;
const PATCH_SYNC_MAX_PATH_ARG_CHARS = 32_000;
const PATCH_FALLBACK_EXIT_CODE = 86;
const DEFAULT_CI_EXEC_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_CI_HOOK_TIMEOUT_MS = 5 * 60 * 1000;

export interface CiModePolicy {
  readonly enabled: boolean;
  readonly strictLocalGuard: boolean;
}

export interface CiHookRunInput {
  readonly threadId: ThreadId;
  readonly hookName: CiInterceptedHook;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly stdin: string;
}

export interface CiHookRunResult {
  readonly ran: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly syncedBackFiles: ReadonlyArray<string>;
}

interface ThreadSyncState {
  readonly sandboxId: SandboxId;
  readonly localCwd: string;
  readonly remoteWorkspaceDir: string;
  readonly syncedHeadSha: string | null;
  /** Map of relative POSIX path -> sha256 hex (or null if deleted) relative to `syncedHeadSha`. */
  readonly dirtyHashes: Map<string, string | null>;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function isSafeRelativeRepoPath(relPath: string): boolean {
  if (relPath.length === 0 || relPath.startsWith("/") || relPath.includes("\0")) return false;
  const segments = relPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return false;
  if (segments[0] === ".git") return false;
  return true;
}

function parseGitStatusPorcelainZ(stdout: string): {
  readonly modifiedOrAdded: ReadonlyArray<string>;
  readonly deleted: ReadonlyArray<string>;
} {
  const modifiedOrAdded = new Set<string>();
  const deleted = new Set<string>();
  const entries = stdout.split("\0");
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const filePath = entry.slice(3);
    // Renames/copies emit an extra NUL-terminated original path right after.
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      const origPath = entries[i + 1];
      i += 1;
      if (origPath && isSafeRelativeRepoPath(origPath)) {
        deleted.add(origPath);
      }
    }
    if (!isSafeRelativeRepoPath(filePath)) continue;
    if (y === "D" || (x === "D" && y === " ")) {
      deleted.add(filePath);
    } else {
      modifiedOrAdded.add(filePath);
    }
  }
  return {
    modifiedOrAdded: Array.from(modifiedOrAdded),
    deleted: Array.from(deleted),
  };
}

function parseNameStatusZ(stdout: string): {
  readonly modifiedOrAdded: ReadonlyArray<string>;
  readonly deleted: ReadonlyArray<string>;
} {
  const modifiedOrAdded = new Set<string>();
  const deleted = new Set<string>();
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (!status) continue;
    const kind = status[0];
    if (kind === "R" || kind === "C") {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (kind === "R" && oldPath && isSafeRelativeRepoPath(oldPath)) deleted.add(oldPath);
      if (newPath && isSafeRelativeRepoPath(newPath)) modifiedOrAdded.add(newPath);
      continue;
    }
    const target = tokens[i + 1];
    i += 1;
    if (!target || !isSafeRelativeRepoPath(target)) continue;
    if (kind === "D") {
      deleted.add(target);
    } else {
      modifiedOrAdded.add(target);
    }
  }
  return {
    modifiedOrAdded: Array.from(modifiedOrAdded),
    deleted: Array.from(deleted),
  };
}

function parseLsTreeRegularFilesZ(stdout: string): Set<string> {
  const out = new Set<string>();
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const tabIdx = entry.indexOf("\t");
    if (tabIdx === -1) continue;
    const header = entry.slice(0, tabIdx);
    const rel = entry.slice(tabIdx + 1);
    if (
      (header.startsWith("100644 blob ") || header.startsWith("100755 blob ")) &&
      isSafeRelativeRepoPath(rel)
    ) {
      out.add(rel);
    }
  }
  return out;
}

interface ParsedSyncTrailer {
  readonly cleanStdout: string;
  readonly remoteWorkspaceDir: string | null;
  readonly exitCode: number | null;
  readonly deletedPaths: ReadonlyArray<string>;
  readonly changedPaths: ReadonlyArray<string>;
  readonly stagedPaths: ReadonlyArray<string>;
  readonly archiveBase64: string | null;
  readonly archiveTooLarge: boolean;
}

function parseSyncTrailer(stdout: string, marker: string): ParsedSyncTrailer {
  const beginTag = `__T3_CI_META_BEGIN_${marker}__`;
  const endTag = `__T3_CI_META_END_${marker}__`;
  const beginIdx = stdout.indexOf(beginTag);
  const endIdx = beginIdx >= 0 ? stdout.indexOf(endTag, beginIdx + beginTag.length) : -1;
  if (beginIdx < 0 || endIdx < 0) {
    return {
      cleanStdout: stdout,
      remoteWorkspaceDir: null,
      exitCode: null,
      deletedPaths: [],
      changedPaths: [],
      stagedPaths: [],
      archiveBase64: null,
      archiveTooLarge: false,
    };
  }
  const cleanStdout = `${stdout.slice(0, beginIdx)}${stdout.slice(endIdx + endTag.length)}`;
  const body = stdout.slice(beginIdx + beginTag.length, endIdx);
  let remoteWorkspaceDir: string | null = null;
  let exitCode: number | null = null;
  let deletedPaths: ReadonlyArray<string> = [];
  let changedPaths: ReadonlyArray<string> = [];
  let stagedPaths: ReadonlyArray<string> = [];
  let archiveBase64: string | null = null;
  let archiveTooLarge = false;

  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("WORKSPACE=")) {
      remoteWorkspaceDir = line.slice("WORKSPACE=".length).trim() || null;
    } else if (line.startsWith("EXIT_CODE=")) {
      const parsed = Number.parseInt(line.slice("EXIT_CODE=".length).trim(), 10);
      if (Number.isFinite(parsed)) exitCode = parsed;
    } else if (line.startsWith("DELETED_B64=")) {
      const raw = Buffer.from(line.slice("DELETED_B64=".length), "base64").toString("utf8");
      deletedPaths = raw.split("\n").filter(isSafeRelativeRepoPath);
    } else if (line.startsWith("CHANGED_B64=")) {
      const raw = Buffer.from(line.slice("CHANGED_B64=".length), "base64").toString("utf8");
      changedPaths = raw.split("\n").filter(isSafeRelativeRepoPath);
    } else if (line.startsWith("STAGED_B64=")) {
      const raw = Buffer.from(line.slice("STAGED_B64=".length), "base64").toString("utf8");
      stagedPaths = raw.split("\n").filter(isSafeRelativeRepoPath);
    } else if (line.startsWith("TAR_B64=")) {
      const b64 = line.slice("TAR_B64=".length).trim();
      archiveBase64 = b64.length > 0 ? b64 : null;
    } else if (line === "TAR_TOO_LARGE=1") {
      archiveTooLarge = true;
    }
  }

  return {
    cleanStdout,
    remoteWorkspaceDir,
    exitCode,
    deletedPaths,
    changedPaths,
    stagedPaths,
    archiveBase64,
    archiveTooLarge,
  };
}

function rewriteRemotePaths(
  output: string,
  remoteWorkspaceDir: string | null,
  localCwd: string,
): string {
  if (!remoteWorkspaceDir || remoteWorkspaceDir.length === 0 || remoteWorkspaceDir === localCwd) {
    return output;
  }
  return output.replaceAll(remoteWorkspaceDir, localCwd);
}

export class CiRunnerService extends Context.Service<
  CiRunnerService,
  {
    readonly getThreadCiMode: (
      input: SandboxGetThreadCiModeInput,
    ) => Effect.Effect<SandboxGetThreadCiModeResult, SandboxError>;
    readonly setThreadCiMode: (
      input: SandboxSetThreadCiModeInput,
    ) => Effect.Effect<SandboxSetThreadCiModeResult, SandboxError>;
    readonly getCiModePolicy: (threadId: ThreadId) => Effect.Effect<CiModePolicy>;
    readonly ensureHookShimDir: () => Effect.Effect<string>;
    readonly execForThread: (
      input: SandboxCiExecInput,
    ) => Effect.Effect<SandboxCiExecResult, SandboxError>;
    readonly runGitHookForThread: (
      input: CiHookRunInput,
    ) => Effect.Effect<CiHookRunResult, SandboxError>;
    readonly forgetThread: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/sandbox/CiRunnerService") {}

const make = Effect.gen(function* () {
  const store = yield* ManagedSandboxStore.ManagedSandboxStore;
  const orchestrator = yield* SandboxOrchestratorService.SandboxOrchestratorService;
  const projectionStore = yield* ProjectionStoreV2.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;

  const sha256Hex = (bytes: Uint8Array) =>
    digest.digest(Digest.sha256, bytes).pipe(Effect.map(Hex.encode), Effect.orDie);

  const threadLocks = yield* KeyedLock.make<ThreadId>();
  const syncStates = yield* Ref.make(new Map<ThreadId, ThreadSyncState>());
  const cachedHookShimDir = yield* Ref.make<string | null>(null);

  const nowIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now) as IsoDateTime);

  const mapStoreError =
    (operation: SandboxError["operation"]) =>
    (error: ManagedSandboxStore.ManagedSandboxStoreError) =>
      new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: error.message,
      });

  // Shares enclosing service operation span.
  const runLocalGit = Effect.fnUntraced(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    options?: {
      readonly allowNonZeroExit?: boolean | undefined;
      readonly env?: NodeJS.ProcessEnv | undefined;
    },
  ) {
    return yield* vcsProcess
      .run({
        operation: "CiRunnerService.git",
        command: "git",
        cwd,
        args,
        timeoutMs: 30_000,
        ...(options?.allowNonZeroExit !== undefined
          ? { allowNonZeroExit: options.allowNonZeroExit }
          : {}),
        // Bypass any thread-level GIT_CONFIG_COUNT hook shim when T3 itself queries git.
        env: { GIT_CONFIG_COUNT: "0", ...options?.env },
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new SandboxError({
              operation: "exec",
              code: "provider_request_failed",
              detail: `Local git command failed: ${error.message}`,
            }),
        ),
      );
  });

  const resolveRemoteBaseSha = Effect.fnUntraced(function* (
    localCwd: string,
  ): Effect.fn.Return<string | null, SandboxError> {
    for (const ref of ["@{u}", "origin/HEAD", "origin/main", "origin/master"]) {
      const res = yield* runLocalGit(localCwd, ["merge-base", "HEAD", ref], {
        allowNonZeroExit: true,
      });
      if (res.exitCode === 0) {
        const sha = res.stdout.trim();
        if (sha.length > 0) return sha;
      }
    }
    return null;
  });

  const ensureHookShimDir = Effect.fn("CiRunnerService.ensureHookShimDir")(function* () {
    const cached = yield* Ref.get(cachedHookShimDir);
    if (cached !== null) return cached;
    const ensured = yield* ensureCiHookShim({ stateDir: serverConfig.stateDir }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.map((result) => result.hooksDir),
      Effect.orElseSucceed(() => path.join(serverConfig.stateDir, "ci", "hooks")),
    );
    yield* Ref.set(cachedHookShimDir, ensured);
    return ensured;
  });

  const getThreadCiMode = Effect.fn("CiRunnerService.getThreadCiMode")(
    function* (
      input: SandboxGetThreadCiModeInput,
    ): Effect.fn.Return<
      SandboxGetThreadCiModeResult,
      ManagedSandboxStore.ManagedSandboxStoreError
    > {
      const config = Option.getOrNull(yield* store.getThreadCiMode(input.threadId));
      const runner = Option.getOrNull(yield* store.findCiRunnerForThread(input.threadId));
      return { config, runner };
    },
    Effect.mapError(mapStoreError("ciMode")),
  );

  const setThreadCiMode = Effect.fn("CiRunnerService.setThreadCiMode")(
    function* (
      input: SandboxSetThreadCiModeInput,
    ): Effect.fn.Return<
      SandboxSetThreadCiModeResult,
      ManagedSandboxStore.ManagedSandboxStoreError
    > {
      const existing = Option.getOrNull(yield* store.getThreadCiMode(input.threadId));
      const updatedAt = yield* nowIso;
      const providerId = input.providerId ?? existing?.providerId;
      const spec = input.spec ?? existing?.spec;
      const strictLocalGuard = input.strictLocalGuard ?? existing?.strictLocalGuard;
      const config: ThreadCiModeConfig = {
        threadId: input.threadId,
        enabled: input.enabled,
        ...(providerId !== undefined ? { providerId } : {}),
        ...(spec !== undefined ? { spec } : {}),
        ...(strictLocalGuard !== undefined ? { strictLocalGuard } : {}),
        updatedAt,
      };
      yield* store.upsertThreadCiMode(config);
      const runner = Option.getOrNull(yield* store.findCiRunnerForThread(input.threadId));
      return { config, runner };
    },
    Effect.mapError(mapStoreError("ciMode")),
  );

  const getCiModePolicy = Effect.fn("CiRunnerService.getCiModePolicy")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<CiModePolicy> {
    return yield* store.getThreadCiMode(threadId).pipe(
      Effect.map(
        Option.match({
          onNone: () => ({ enabled: false, strictLocalGuard: false }),
          onSome: (cfg) => ({
            enabled: cfg.enabled,
            strictLocalGuard: cfg.enabled && cfg.strictLocalGuard === true,
          }),
        }),
      ),
      Effect.orElseSucceed(() => ({ enabled: false, strictLocalGuard: false })),
    );
  });

  const resolveThreadWorkspace = Effect.fnUntraced(function* (
    threadId: ThreadId,
    cwdOverride?: string,
  ): Effect.fn.Return<
    {
      readonly localCwd: string;
      readonly projectId: ProjectId | undefined;
      readonly projectTitle: string | undefined;
      readonly branch: string | undefined;
      readonly repoUrl: string | undefined;
    },
    SandboxError
  > {
    const thread = yield* projectionStore.findThread(threadId).pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation: "exec",
            code: "provider_request_failed",
            detail: `Could not read thread "${threadId}" metadata.`,
          }),
      ),
    );
    if (!thread) {
      return yield* new SandboxError({
        operation: "exec",
        code: "invalid_state",
        detail: `Thread "${threadId}" was not found.`,
      });
    }
    const project = Option.getOrNull(
      yield* projectStore.get(thread.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
    );
    const localCwd = cwdOverride ?? thread.worktreePath ?? project?.workspaceRoot;
    if (!localCwd) {
      return yield* new SandboxError({
        operation: "exec",
        code: "invalid_state",
        detail: "This thread does not have a local workspace directory.",
      });
    }
    const remoteRes = yield* runLocalGit(localCwd, ["remote", "get-url", "origin"], {
      allowNonZeroExit: true,
    }).pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "", stderr: "" })));
    const repoUrl = remoteRes.exitCode === 0 ? remoteRes.stdout.trim() || undefined : undefined;
    return {
      localCwd,
      projectId: thread.projectId,
      projectTitle: project?.title,
      branch: thread.branch ?? undefined,
      repoUrl,
    };
  });

  const isMissingRunnerError = (error: SandboxError): boolean =>
    error.code === "sandbox_not_found" ||
    /HTTP 404|not found|destroyed|expired|terminated|gone/i.test(error.detail);

  const ensureRunnerReady = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly config: ThreadCiModeConfig;
    readonly workspace: {
      readonly localCwd: string;
      readonly projectId: ProjectId | undefined;
      readonly projectTitle: string | undefined;
      readonly branch: string | undefined;
      readonly repoUrl: string | undefined;
    };
    readonly forceRecreate?: boolean | undefined;
  }): Effect.fn.Return<
    {
      readonly sandbox: ManagedSandbox;
      readonly runnerBooted: boolean;
      readonly runnerResumed: boolean;
    },
    SandboxError
  > {
    const existingOpt = yield* store
      .findCiRunnerForThread(input.threadId)
      .pipe(Effect.mapError(mapStoreError("exec")));

    if (Option.isSome(existingOpt)) {
      const existing = existingOpt.value;
      if (input.forceRecreate) {
        yield* orchestrator
          .destroy({ sandboxId: existing.sandboxId, force: true })
          .pipe(Effect.ignore);
      } else if (existing.status === "running" && existing.externalId) {
        return { sandbox: existing, runnerBooted: false, runnerResumed: false };
      } else if (
        (existing.status === "sleeping" || existing.status === "stopped") &&
        existing.externalId
      ) {
        const resumed = yield* orchestrator.resume({ sandboxId: existing.sandboxId }).pipe(
          Effect.map((res) => ({ _tag: "ok" as const, res })),
          Effect.catchIf(isMissingRunnerError, () => Effect.succeed({ _tag: "missing" as const })),
        );
        if (resumed._tag === "ok") {
          return { sandbox: resumed.res.sandbox, runnerBooted: false, runnerResumed: true };
        }
        yield* orchestrator
          .destroy({ sandboxId: existing.sandboxId, force: true })
          .pipe(Effect.ignore);
      } else if (existing.status === "error" || existing.status === "creating") {
        yield* orchestrator
          .destroy({ sandboxId: existing.sandboxId, force: true })
          .pipe(Effect.ignore);
      }
    }

    const baseCommitSha = yield* resolveRemoteBaseSha(input.workspace.localCwd).pipe(
      Effect.orElseSucceed(() => null),
    );
    const created = yield* orchestrator.createCiRunner({
      threadId: input.threadId,
      ...(input.config.providerId ? { providerId: input.config.providerId } : {}),
      ...(input.workspace.projectId ? { projectId: input.workspace.projectId } : {}),
      ...(input.workspace.projectTitle ? { projectTitle: input.workspace.projectTitle } : {}),
      ...(input.workspace.repoUrl ? { repoUrl: input.workspace.repoUrl } : {}),
      ...(input.workspace.branch ? { branch: input.workspace.branch } : {}),
      ...(baseCommitSha ? { baseCommitSha } : {}),
      ...(input.config.spec ? { spec: input.config.spec } : {}),
      sourceCwd: input.workspace.localCwd,
    });
    return { sandbox: created.sandbox, runnerBooted: true, runnerResumed: false };
  });

  const hashLocalFile = Effect.fnUntraced(function* (absPath: string) {
    return yield* fileSystem.readFile(absPath).pipe(
      Effect.flatMap((bytes) => sha256Hex(bytes)),
      Effect.orElseSucceed(() => null),
    );
  });

  const createTarGzBase64 = Effect.fnUntraced(function* (
    cwd: string,
    relativePaths: ReadonlyArray<string>,
  ): Effect.fn.Return<string | null, SandboxError> {
    if (relativePaths.length === 0) return null;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const tmpDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ci-pack-" }).pipe(
          Effect.mapError(
            () =>
              new SandboxError({
                operation: "exec",
                code: "provider_request_failed",
                detail: "Could not create temp directory for CI sync archive.",
              }),
          ),
        );
        const listFile = path.join(tmpDir, "files.txt");
        const archivePath = path.join(tmpDir, "delta.tar.gz");
        yield* fileSystem.writeFileString(listFile, `${relativePaths.join("\n")}\n`).pipe(
          Effect.mapError(
            () =>
              new SandboxError({
                operation: "exec",
                code: "provider_request_failed",
                detail: "Could not write CI sync file list.",
              }),
          ),
        );
        const packed = yield* processRunner
          .run({
            command: "tar",
            args: ["-czf", archivePath, "-T", listFile],
            cwd,
            env: { COPYFILE_DISABLE: "1" },
            timeout: "60 seconds",
          })
          .pipe(
            Effect.mapError(
              () =>
                new SandboxError({
                  operation: "exec",
                  code: "provider_request_failed",
                  detail: "Failed to pack local changes for CI sync.",
                }),
            ),
          );
        if (packed.code !== 0) {
          return yield* new SandboxError({
            operation: "exec",
            code: "provider_request_failed",
            detail: `Failed to pack local changes for CI sync: ${packed.stderr.trim().slice(0, 200)}`,
          });
        }
        const bytes = yield* fileSystem.readFile(archivePath).pipe(
          Effect.mapError(
            () =>
              new SandboxError({
                operation: "exec",
                code: "provider_request_failed",
                detail: "Could not read CI sync archive.",
              }),
          ),
        );
        if (bytes.byteLength > MAX_SYNC_ARCHIVE_BYTES) {
          return yield* new SandboxError({
            operation: "exec",
            code: "invalid_state",
            detail: `Local delta is ${Math.ceil(bytes.byteLength / 1024 / 1024)} MiB, above the ${Math.floor(MAX_SYNC_ARCHIVE_BYTES / 1024 / 1024)} MiB CI sync limit. Commit/push large files or add them to .gitignore.`,
          });
        }
        return Buffer.from(bytes).toString("base64");
      }),
    );
  });

  const uploadBase64PayloadToRemoteDir = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly base64: string;
    readonly label: string;
  }): Effect.fn.Return<string, SandboxError> {
    const uploadId = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 12);
    const remoteDir = `/tmp/t3-ci-sync-${uploadId}`;
    const chunks: string[] = [];
    for (let offset = 0; offset < input.base64.length; offset += MAX_INLINE_CHUNK_CHARS) {
      chunks.push(input.base64.slice(offset, offset + MAX_INLINE_CHUNK_CHARS));
    }
    yield* Effect.forEach(
      chunks,
      (chunk, idx) => {
        const partFile = `${remoteDir}/part.${String(idx).padStart(4, "0")}`;
        const chunkScript = [
          "set -eu",
          `mkdir -p ${remoteDir}`,
          `cat <<'T3_CI_CHUNK_EOF' > ${partFile}`,
          chunk,
          "T3_CI_CHUNK_EOF",
        ].join("\n");
        return orchestrator
          .execInSandbox({
            sandboxId: input.sandboxId,
            script: chunkScript,
            timeoutMs: 60_000,
            synchronous: true,
          })
          .pipe(
            Effect.flatMap((chunkRes) =>
              chunkRes.exitCode === 0
                ? Effect.void
                : Effect.fail(
                    new SandboxError({
                      operation: "exec",
                      code: "provider_request_failed",
                      detail: `CI ${input.label} upload failed on chunk ${idx + 1}: ${chunkRes.stderr.trim().slice(0, 200)}`,
                    }),
                  ),
            ),
          );
      },
      { concurrency: SYNC_UPLOAD_CONCURRENCY },
    ).pipe(
      Effect.onError(() =>
        orchestrator
          .execInSandbox({
            sandboxId: input.sandboxId,
            script: `rm -rf ${remoteDir}`,
            timeoutMs: 15_000,
            synchronous: true,
          })
          .pipe(Effect.ignore),
      ),
    );
    return remoteDir;
  });

  const uploadArchiveAndDeletes = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly archiveBase64: string | null;
    readonly deletedPaths: ReadonlyArray<string>;
  }) {
    if (!input.archiveBase64 && input.deletedPaths.length === 0) return;

    let remoteDir: string | null = null;
    if (input.archiveBase64 && input.archiveBase64.length > MAX_INLINE_CHUNK_CHARS) {
      remoteDir = yield* uploadBase64PayloadToRemoteDir({
        sandboxId: input.sandboxId,
        base64: input.archiveBase64,
        label: "sync",
      });
    }

    const lines: string[] = ["set -eu"];
    if (remoteDir) {
      lines.push(`trap 'rm -rf ${remoteDir}' EXIT`);
    }
    lines.push('WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"', 'mkdir -p "$WORKSPACE_DIR"');

    if (input.deletedPaths.length > 0) {
      for (const rel of input.deletedPaths) {
        lines.push(`rm -rf "$WORKSPACE_DIR"/${shellQuote(rel)}`);
      }
    }

    if (input.archiveBase64) {
      if (remoteDir) {
        lines.push(
          `cat ${remoteDir}/part.* | tr -d '\\r\\n' | base64 -d | tar -xzf - -C "$WORKSPACE_DIR"`,
        );
      } else {
        lines.push(
          `base64 -d <<'T3_CI_SYNC_EOF' | tar -xzf - -C "$WORKSPACE_DIR"`,
          input.archiveBase64,
          "T3_CI_SYNC_EOF",
        );
      }
    }

    const applyRes = yield* orchestrator.execInSandbox({
      sandboxId: input.sandboxId,
      script: lines.join("\n"),
      timeoutMs: 60_000,
      synchronous: true,
    });
    if (applyRes.exitCode !== 0) {
      return yield* new SandboxError({
        operation: "exec",
        code: "provider_request_failed",
        detail: `Failed to apply local delta in CI runner: ${applyRes.stderr.trim().slice(0, 200)}`,
      });
    }
  });

  const trySyncViaGitPatch = Effect.fnUntraced(function* (input: {
    readonly sandboxId: SandboxId;
    readonly localCwd: string;
    readonly patchBaseSha: string;
    readonly uploadList: ReadonlyArray<string>;
    readonly deletedPaths: ReadonlyArray<string>;
  }): Effect.fn.Return<boolean, SandboxError> {
    if (input.uploadList.length === 0) return false;

    const totalArgChars = input.uploadList.reduce((acc, rel) => acc + rel.length + 4, 0);
    if (totalArgChars > PATCH_SYNC_MAX_PATH_ARG_CHARS) return false;

    const lsTreeRes = yield* runLocalGit(
      input.localCwd,
      ["--literal-pathspecs", "ls-tree", "-r", "-z", input.patchBaseSha, "--", ...input.uploadList],
      { allowNonZeroExit: true },
    );
    if (lsTreeRes.exitCode !== 0) return false;

    const trackedInBase = parseLsTreeRegularFilesZ(lsTreeRes.stdout);
    const patchableFiles: string[] = [];
    const tarFiles: string[] = [];
    for (const rel of input.uploadList) {
      if (trackedInBase.has(rel)) patchableFiles.push(rel);
      else tarFiles.push(rel);
    }
    if (patchableFiles.length === 0) return false;

    const patchGzBase64 = yield* Effect.scoped(
      Effect.gen(function* () {
        const tmpDir = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-ci-patch-" })
          .pipe(Effect.option);
        if (Option.isNone(tmpDir)) return null;
        const patchPath = path.join(tmpDir.value, "delta.patch");
        const diffRes = yield* runLocalGit(
          input.localCwd,
          [
            "--literal-pathspecs",
            "diff",
            "--binary",
            `--output=${patchPath}`,
            input.patchBaseSha,
            "--",
            ...patchableFiles,
          ],
          { allowNonZeroExit: true },
        );
        if (diffRes.exitCode !== 0) return null;
        const rawPatch = yield* fileSystem.readFile(patchPath).pipe(Effect.option);
        if (Option.isNone(rawPatch)) return null;
        if (rawPatch.value.byteLength === 0) return "";
        const gzipped = NodeZlib.gzipSync(rawPatch.value);
        if (gzipped.byteLength > MAX_SYNC_ARCHIVE_BYTES) return null;
        return Buffer.from(gzipped).toString("base64");
      }),
    );
    if (patchGzBase64 === null) return false;

    const tarBase64 = yield* createTarGzBase64(input.localCwd, tarFiles);

    const cleanupDirs: string[] = [];
    let patchRemoteDir: string | null = null;
    let tarRemoteDir: string | null = null;

    if (patchGzBase64.length > MAX_INLINE_CHUNK_CHARS) {
      patchRemoteDir = yield* uploadBase64PayloadToRemoteDir({
        sandboxId: input.sandboxId,
        base64: patchGzBase64,
        label: "patch sync",
      });
      cleanupDirs.push(patchRemoteDir);
    }
    if (tarBase64 && tarBase64.length > MAX_INLINE_CHUNK_CHARS) {
      tarRemoteDir = yield* uploadBase64PayloadToRemoteDir({
        sandboxId: input.sandboxId,
        base64: tarBase64,
        label: "sync",
      });
      cleanupDirs.push(tarRemoteDir);
    }

    const patchFile = `/tmp/t3-ci-patch-$$.diff`;
    const cleanupTargets = ['"$PATCH_FILE"', ...cleanupDirs].join(" ");
    const quotedPatchable = patchableFiles.map(shellQuote).join(" ");
    const lines: string[] = [
      "set -eu",
      `PATCH_FILE=${patchFile}`,
      `trap 'rm -rf ${cleanupTargets}' EXIT`,
      'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
      'mkdir -p "$WORKSPACE_DIR"',
      'cd "$WORKSPACE_DIR"',
      `if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1 || ! git cat-file -e ${shellQuote(`${input.patchBaseSha}^{commit}`)} 2>/dev/null; then`,
      `  exit ${PATCH_FALLBACK_EXIT_CODE}`,
      "fi",
      `git --literal-pathspecs checkout --force ${shellQuote(input.patchBaseSha)} -- ${quotedPatchable} || exit ${PATCH_FALLBACK_EXIT_CODE}`,
      "git reset --quiet 2>/dev/null || true",
    ];

    if (patchGzBase64.length > 0) {
      if (patchRemoteDir) {
        lines.push(
          `cat ${patchRemoteDir}/part.* | tr -d '\\r\\n' | base64 -d | gzip -dc > "$PATCH_FILE"`,
        );
      } else {
        lines.push(
          `base64 -d <<'T3_CI_PATCH_EOF' | gzip -dc > "$PATCH_FILE"`,
          patchGzBase64,
          "T3_CI_PATCH_EOF",
        );
      }
      lines.push(
        'if [ -s "$PATCH_FILE" ]; then',
        `  git apply --binary --whitespace=nowarn "$PATCH_FILE" || exit ${PATCH_FALLBACK_EXIT_CODE}`,
        "fi",
      );
    }

    for (const rel of input.deletedPaths) {
      lines.push(`rm -rf "$WORKSPACE_DIR"/${shellQuote(rel)}`);
    }

    if (tarBase64) {
      if (tarRemoteDir) {
        lines.push(
          `cat ${tarRemoteDir}/part.* | tr -d '\\r\\n' | base64 -d | tar -xzf - -C "$WORKSPACE_DIR"`,
        );
      } else {
        lines.push(
          `base64 -d <<'T3_CI_SYNC_EOF' | tar -xzf - -C "$WORKSPACE_DIR"`,
          tarBase64,
          "T3_CI_SYNC_EOF",
        );
      }
    }

    const applyRes = yield* orchestrator.execInSandbox({
      sandboxId: input.sandboxId,
      script: lines.join("\n"),
      timeoutMs: 60_000,
      synchronous: true,
    });
    if (applyRes.exitCode === PATCH_FALLBACK_EXIT_CODE) {
      return false;
    }
    if (applyRes.exitCode !== 0) {
      return yield* new SandboxError({
        operation: "exec",
        code: "provider_request_failed",
        detail: `Failed to apply local delta in CI runner: ${applyRes.stderr.trim().slice(0, 200)}`,
      });
    }
    return true;
  });

  const syncLocalChangesToRunner = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly sandboxId: SandboxId;
    readonly localCwd: string;
    readonly runnerBooted: boolean;
  }): Effect.fn.Return<
    {
      readonly syncedUpCount: number;
      readonly preExecLocalHashes: Map<string, string | null>;
      readonly currentHeadSha: string | null;
      readonly nextDirtyHashes: Map<string, string | null>;
    },
    SandboxError
  > {
    const existingState = (yield* Ref.get(syncStates)).get(input.threadId);
    const sameRunner =
      !input.runnerBooted &&
      existingState !== undefined &&
      existingState.sandboxId === input.sandboxId &&
      existingState.localCwd === input.localCwd;

    const headRes = yield* runLocalGit(input.localCwd, ["rev-parse", "HEAD"], {
      allowNonZeroExit: true,
    });
    const currentHeadSha = headRes.exitCode === 0 ? headRes.stdout.trim() || null : null;

    const statusRes = yield* runLocalGit(
      input.localCwd,
      ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
      { allowNonZeroExit: true },
    );
    const parsedStatus =
      statusRes.exitCode === 0
        ? parseGitStatusPorcelainZ(statusRes.stdout)
        : { modifiedOrAdded: [] as string[], deleted: [] as string[] };

    const currentDirtyHashes = new Map<string, string | null>();
    for (const rel of parsedStatus.modifiedOrAdded) {
      const hash = yield* hashLocalFile(path.join(input.localCwd, rel));
      if (hash !== null) currentDirtyHashes.set(rel, hash);
    }
    for (const rel of parsedStatus.deleted) {
      currentDirtyHashes.set(rel, null);
    }

    const toUpload = new Set<string>();
    const toDelete = new Set<string>();

    if (sameRunner && existingState.syncedHeadSha === currentHeadSha) {
      // Fast path: HEAD unchanged; send only files whose hash changed since last sync.
      for (const [rel, hash] of currentDirtyHashes) {
        const prev = existingState.dirtyHashes.get(rel);
        if (prev !== hash) {
          if (hash === null) toDelete.add(rel);
          else toUpload.add(rel);
        }
      }
      // Files previously dirty that are now clean/reverted locally need to be restored or removed in VM.
      for (const [rel, prevHash] of existingState.dirtyHashes) {
        if (currentDirtyHashes.has(rel)) continue;
        const currentHash = yield* hashLocalFile(path.join(input.localCwd, rel));
        if (currentHash === null) {
          if (prevHash !== null) toDelete.add(rel);
        } else {
          toUpload.add(rel);
        }
      }
    } else if (
      sameRunner &&
      existingState.syncedHeadSha !== null &&
      currentHeadSha !== null &&
      existingState.syncedHeadSha !== currentHeadSha
    ) {
      // HEAD moved locally (e.g. commit/amend/rebase): diff between old HEAD and new HEAD + dirty tree.
      const diffRes = yield* runLocalGit(
        input.localCwd,
        ["diff", "--name-status", "-z", existingState.syncedHeadSha, currentHeadSha],
        { allowNonZeroExit: true },
      );
      if (diffRes.exitCode === 0) {
        const headDiff = parseNameStatusZ(diffRes.stdout);
        for (const rel of headDiff.modifiedOrAdded) toUpload.add(rel);
        for (const rel of headDiff.deleted) toDelete.add(rel);
      }
      for (const [rel, hash] of currentDirtyHashes) {
        if (hash === null) {
          toUpload.delete(rel);
          toDelete.add(rel);
        } else {
          toDelete.delete(rel);
          toUpload.add(rel);
        }
      }
      for (const [rel] of existingState.dirtyHashes) {
        if (currentDirtyHashes.has(rel) || toUpload.has(rel) || toDelete.has(rel)) continue;
        const currentHash = yield* hashLocalFile(path.join(input.localCwd, rel));
        if (currentHash === null) toDelete.add(rel);
        else toUpload.add(rel);
      }
    } else if (!input.runnerBooted) {
      // Existing runner with no in-memory manifest yet (e.g. server restarted): sync all current dirty files.
      for (const [rel, hash] of currentDirtyHashes) {
        if (hash === null) toDelete.add(rel);
        else toUpload.add(rel);
      }
    }
    const remoteBaseSha =
      currentHeadSha !== null ? yield* resolveRemoteBaseSha(input.localCwd) : null;

    // When a fresh runner boots from `origin` (or a base snapshot), sync any unpushed local
    // commits relative to `origin` plus all dirty/untracked non-ignored files in safe chunks.
    if (input.runnerBooted) {
      if (currentHeadSha !== null && remoteBaseSha !== null && remoteBaseSha !== currentHeadSha) {
        const unpushedDiffRes = yield* runLocalGit(
          input.localCwd,
          ["diff", "--name-status", "-z", remoteBaseSha, currentHeadSha],
          { allowNonZeroExit: true },
        );
        if (unpushedDiffRes.exitCode === 0) {
          const unpushed = parseNameStatusZ(unpushedDiffRes.stdout);
          for (const rel of unpushed.modifiedOrAdded) toUpload.add(rel);
          for (const rel of unpushed.deleted) toDelete.add(rel);
        }
      }
      for (const [rel, hash] of currentDirtyHashes) {
        if (hash === null) {
          toUpload.delete(rel);
          toDelete.add(rel);
        } else {
          toDelete.delete(rel);
          toUpload.add(rel);
        }
      }
    }

    const uploadList = Array.from(toUpload);
    const deleteList = Array.from(toDelete);

    let syncedViaPatch = false;
    const patchBaseSha = remoteBaseSha ?? currentHeadSha;
    if (uploadList.length > 0 && patchBaseSha !== null) {
      let totalRawBytes = 0;
      for (const rel of uploadList) {
        const statOpt = yield* fileSystem.stat(path.join(input.localCwd, rel)).pipe(Effect.option);
        if (Option.isSome(statOpt)) {
          totalRawBytes += Number(statOpt.value.size);
          if (totalRawBytes > PATCH_SYNC_MIN_RAW_BYTES) break;
        }
      }
      if (totalRawBytes > PATCH_SYNC_MIN_RAW_BYTES) {
        syncedViaPatch = yield* trySyncViaGitPatch({
          sandboxId: input.sandboxId,
          localCwd: input.localCwd,
          patchBaseSha,
          uploadList,
          deletedPaths: deleteList,
        });
      }
    }

    if (!syncedViaPatch) {
      const archiveBase64 = yield* createTarGzBase64(input.localCwd, uploadList);
      yield* uploadArchiveAndDeletes({
        sandboxId: input.sandboxId,
        archiveBase64,
        deletedPaths: deleteList,
      });
    }

    // Record pre-exec local hashes for dirty files (clean files will be checked lazily against disk if synced back).
    const preExecLocalHashes = new Map<string, string | null>(currentDirtyHashes);
    return {
      syncedUpCount: uploadList.length + deleteList.length,
      preExecLocalHashes,
      currentHeadSha,
      nextDirtyHashes: currentDirtyHashes,
    };
  });

  const applySyncBack = Effect.fnUntraced(function* (input: {
    readonly localCwd: string;
    readonly parsed: ParsedSyncTrailer;
    readonly preExecLocalHashes: Map<string, string | null>;
    readonly dirtyHashes: Map<string, string | null>;
  }): Effect.fn.Return<
    {
      readonly syncedBackFiles: ReadonlyArray<string>;
      readonly syncConflicts: ReadonlyArray<string>;
    },
    SandboxError
  > {
    const syncedBackFiles: string[] = [];
    const syncConflicts: string[] = [];

    // Apply deleted files first (only if untouched locally since pre-exec).
    for (const rel of input.parsed.deletedPaths) {
      if (!isSafeRelativeRepoPath(rel)) continue;
      const absPath = path.join(input.localCwd, rel);
      const currentHash = yield* hashLocalFile(absPath);
      const expectedHash = input.preExecLocalHashes.get(rel);
      if (expectedHash !== undefined && currentHash !== expectedHash) {
        syncConflicts.push(rel);
        continue;
      }
      yield* fileSystem.remove(absPath, { force: true }).pipe(Effect.ignore);
      input.dirtyHashes.set(rel, null);
      syncedBackFiles.push(rel);
    }

    if (!input.parsed.archiveBase64) {
      return { syncedBackFiles, syncConflicts };
    }

    yield* Effect.scoped(
      Effect.gen(function* () {
        const tmpDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ci-pull-" }).pipe(
          Effect.mapError(
            () =>
              new SandboxError({
                operation: "exec",
                code: "provider_request_failed",
                detail: "Could not create temp directory for CI sync-back.",
              }),
          ),
        );
        const archivePath = path.join(tmpDir, "out.tar.gz");
        const extractDir = path.join(tmpDir, "files");
        yield* fileSystem.makeDirectory(extractDir, { recursive: true }).pipe(Effect.ignore);
        yield* fileSystem
          .writeFile(archivePath, Buffer.from(input.parsed.archiveBase64!, "base64"))
          .pipe(
            Effect.mapError(
              () =>
                new SandboxError({
                  operation: "exec",
                  code: "provider_request_failed",
                  detail: "Could not write CI sync-back archive.",
                }),
            ),
          );
        const extracted = yield* processRunner
          .run({
            command: "tar",
            args: ["-xzf", archivePath, "-C", extractDir],
            timeout: "60 seconds",
          })
          .pipe(Effect.orElseSucceed(() => ({ code: 1, stdout: "", stderr: "" })));
        if (extracted.code !== 0) return;

        for (const rel of input.parsed.changedPaths) {
          if (!isSafeRelativeRepoPath(rel)) continue;
          const srcPath = path.join(extractDir, rel);
          const srcBytes = yield* fileSystem.readFile(srcPath).pipe(Effect.option);
          if (Option.isNone(srcBytes)) continue;

          const destPath = path.join(input.localCwd, rel);
          const currentLocalHash = yield* hashLocalFile(destPath);
          const expectedHash = input.preExecLocalHashes.get(rel);
          if (expectedHash !== undefined && currentLocalHash !== expectedHash) {
            syncConflicts.push(rel);
            continue;
          }

          yield* fileSystem
            .makeDirectory(path.dirname(destPath), { recursive: true })
            .pipe(Effect.ignore);
          yield* fileSystem.writeFile(destPath, srcBytes.value).pipe(Effect.ignore);
          input.dirtyHashes.set(rel, yield* sha256Hex(srcBytes.value));
          syncedBackFiles.push(rel);
        }
      }),
    );

    return { syncedBackFiles, syncConflicts };
  });

  const buildWrappedExecScript = (input: {
    readonly command: string;
    readonly relativeCwd?: string | undefined;
    readonly marker: string;
    readonly syncBack: boolean;
  }): string => {
    const beginTag = `__T3_CI_META_BEGIN_${input.marker}__`;
    const endTag = `__T3_CI_META_END_${input.marker}__`;
    const targetSubdir =
      input.relativeCwd && isSafeRelativeRepoPath(input.relativeCwd)
        ? `"$WORKSPACE_DIR"/${shellQuote(input.relativeCwd)}`
        : '"$WORKSPACE_DIR"';

    const lines: string[] = [
      "set -u",
      'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
      "[ -f /tmp/t3-ci-env.sh ] && . /tmp/t3-ci-env.sh",
      'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
      'cd "$WORKSPACE_DIR"',
      'TMP_IDX="/tmp/t3-ci-idx-$$"',
      'PRE_TREE=""',
      'if [ -d "$WORKSPACE_DIR/.git" ]; then',
      '  rm -f "$TMP_IDX"',
      '  GIT_INDEX_FILE="$TMP_IDX" git read-tree HEAD 2>/dev/null || true',
      '  GIT_INDEX_FILE="$TMP_IDX" git add --all -- . 2>/dev/null || true',
      '  PRE_TREE="$(GIT_INDEX_FILE="$TMP_IDX" git write-tree 2>/dev/null || true)"',
      "fi",
      `cd ${targetSubdir}`,
      "set +e",
      input.command,
      "CMD_EXIT=$?",
      "set -e",
      'cd "$WORKSPACE_DIR"',
      `printf "\\n${beginTag}\\n"`,
      'printf "WORKSPACE=%s\\n" "$WORKSPACE_DIR"',
      'printf "EXIT_CODE=%s\\n" "$CMD_EXIT"',
    ];

    if (input.syncBack) {
      lines.push(
        'if [ -n "$PRE_TREE" ] && [ -d "$WORKSPACE_DIR/.git" ]; then',
        '  rm -f "$TMP_IDX"',
        '  GIT_INDEX_FILE="$TMP_IDX" git read-tree HEAD 2>/dev/null || true',
        '  GIT_INDEX_FILE="$TMP_IDX" git add --all -- . 2>/dev/null || true',
        '  POST_TREE="$(GIT_INDEX_FILE="$TMP_IDX" git write-tree 2>/dev/null || true)"',
        '  rm -f "$TMP_IDX"',
        '  if [ -n "$POST_TREE" ] && [ "$PRE_TREE" != "$POST_TREE" ]; then',
        '    CHANGED_LIST="/tmp/t3-ci-changed-$$.txt"',
        '    DELETED_LIST="/tmp/t3-ci-deleted-$$.txt"',
        '    OUT_TAR="/tmp/t3-ci-out-$$.tar.gz"',
        '    : > "$CHANGED_LIST"',
        '    : > "$DELETED_LIST"',
        '    git diff-tree -r --no-commit-id --name-status "$PRE_TREE" "$POST_TREE" | while IFS="$(printf \'\\t\')" read -r st p1 p2; do',
        '      case "$st" in',
        '        D*) printf "%s\\n" "$p1" >> "$DELETED_LIST" ;;',
        '        R*|C*) printf "%s\\n" "$p1" >> "$DELETED_LIST"; printf "%s\\n" "$p2" >> "$CHANGED_LIST" ;;',
        '        *) [ -f "$p1" ] && printf "%s\\n" "$p1" >> "$CHANGED_LIST" ;;',
        "      esac",
        "    done",
        '    if [ -s "$DELETED_LIST" ]; then',
        '      printf "DELETED_B64=%s\\n" "$(base64 < "$DELETED_LIST" | tr -d \'\\n\')"',
        "    fi",
        '    if [ -s "$CHANGED_LIST" ]; then',
        '      printf "CHANGED_B64=%s\\n" "$(base64 < "$CHANGED_LIST" | tr -d \'\\n\')"',
        '      tar -czf "$OUT_TAR" -T "$CHANGED_LIST" 2>/dev/null || true',
        `      TAR_BYTES="$(wc -c < "$OUT_TAR" 2>/dev/null | tr -d ' ' || echo 0)"`,
        `      if [ "$TAR_BYTES" -gt 0 ] && [ "$TAR_BYTES" -le ${MAX_SYNC_ARCHIVE_BYTES} ]; then`,
        '        printf "TAR_B64=%s\\n" "$(base64 < "$OUT_TAR" | tr -d \'\\n\')"',
        `      elif [ "$TAR_BYTES" -gt ${MAX_SYNC_ARCHIVE_BYTES} ]; then`,
        '        printf "TAR_TOO_LARGE=1\\n"',
        "      fi",
        "    fi",
        '    rm -f "$CHANGED_LIST" "$DELETED_LIST" "$OUT_TAR"',
        "  fi",
        "else",
        '  rm -f "$TMP_IDX"',
        "fi",
      );
    } else {
      lines.push('rm -f "$TMP_IDX"');
    }

    lines.push(`printf "${endTag}\\n"`, 'exit "$CMD_EXIT"');
    return lines.join("\n");
  };

  const ensureRunnerAndSync = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly config: ThreadCiModeConfig;
    readonly workspace: {
      readonly localCwd: string;
      readonly projectId: ProjectId | undefined;
      readonly projectTitle: string | undefined;
      readonly branch: string | undefined;
      readonly repoUrl: string | undefined;
    };
  }) {
    const initial = yield* ensureRunnerReady(input);
    const synced = yield* syncLocalChangesToRunner({
      threadId: input.threadId,
      sandboxId: initial.sandbox.sandboxId,
      localCwd: input.workspace.localCwd,
      runnerBooted: initial.runnerBooted,
    }).pipe(
      Effect.map((sync) => ({ _tag: "ok" as const, sync })),
      Effect.catchIf(
        (error) => !initial.runnerBooted && isMissingRunnerError(error),
        () => Effect.succeed({ _tag: "recreate" as const }),
      ),
    );
    if (synced._tag === "ok") {
      return {
        sandbox: initial.sandbox,
        runnerBooted: initial.runnerBooted,
        runnerResumed: initial.runnerResumed,
        sync: synced.sync,
      };
    }

    yield* Ref.update(syncStates, (current) => {
      if (!current.has(input.threadId)) return current;
      const next = new Map(current);
      next.delete(input.threadId);
      return next;
    });
    const recreated = yield* ensureRunnerReady({ ...input, forceRecreate: true });
    const resynced = yield* syncLocalChangesToRunner({
      threadId: input.threadId,
      sandboxId: recreated.sandbox.sandboxId,
      localCwd: input.workspace.localCwd,
      runnerBooted: true,
    });
    return {
      sandbox: recreated.sandbox,
      runnerBooted: true,
      runnerResumed: false,
      sync: resynced,
    };
  });

  const execForThread = Effect.fn("CiRunnerService.execForThread")(function* (
    input: SandboxCiExecInput,
  ): Effect.fn.Return<SandboxCiExecResult, SandboxError> {
    return yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const configOpt = yield* store
          .getThreadCiMode(input.threadId)
          .pipe(Effect.mapError(mapStoreError("exec")));
        if (Option.isNone(configOpt) || !configOpt.value.enabled) {
          return yield* new SandboxError({
            operation: "exec",
            code: "invalid_state",
            detail: "CI Mode is not enabled for this thread.",
          });
        }
        const config = configOpt.value;
        const workspace = yield* resolveThreadWorkspace(input.threadId);
        const { sandbox, runnerBooted, runnerResumed, sync } = yield* ensureRunnerAndSync({
          threadId: input.threadId,
          config,
          workspace,
        });

        const marker = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
        const syncBack = input.syncBack !== false;
        const relativeCwd =
          input.cwd !== undefined
            ? path.isAbsolute(input.cwd)
              ? path.relative(workspace.localCwd, input.cwd)
              : input.cwd
            : undefined;
        const wrappedScript = buildWrappedExecScript({
          command: input.command,
          relativeCwd: relativeCwd && relativeCwd.length > 0 ? relativeCwd : undefined,
          marker,
          syncBack,
        });

        const execResult = yield* orchestrator.execInSandbox({
          sandboxId: sandbox.sandboxId,
          script: wrappedScript,
          timeoutMs: input.timeoutMs ?? DEFAULT_CI_EXEC_TIMEOUT_MS,
        });

        const parsed = parseSyncTrailer(execResult.stdout, marker);
        const applied = syncBack
          ? yield* applySyncBack({
              localCwd: workspace.localCwd,
              parsed,
              preExecLocalHashes: sync.preExecLocalHashes,
              dirtyHashes: sync.nextDirtyHashes,
            })
          : { syncedBackFiles: [] as string[], syncConflicts: [] as string[] };

        const remoteWorkspaceDir =
          parsed.remoteWorkspaceDir ??
          (yield* Ref.get(syncStates)).get(input.threadId)?.remoteWorkspaceDir ??
          "/home/user/workspace";

        yield* Ref.update(syncStates, (current) => {
          const next = new Map(current);
          next.set(input.threadId, {
            sandboxId: sandbox.sandboxId,
            localCwd: workspace.localCwd,
            remoteWorkspaceDir,
            syncedHeadSha: sync.currentHeadSha,
            dirtyHashes: sync.nextDirtyHashes,
          });
          return next;
        });

        const finishedAt = yield* Clock.currentTimeMillis;
        const rewrittenStdout = rewriteRemotePaths(
          parsed.cleanStdout,
          parsed.remoteWorkspaceDir,
          workspace.localCwd,
        );
        const rewrittenStderr = rewriteRemotePaths(
          execResult.stderr,
          parsed.remoteWorkspaceDir,
          workspace.localCwd,
        );

        return {
          sandboxId: sandbox.sandboxId,
          exitCode: parsed.exitCode ?? execResult.exitCode,
          stdout: rewrittenStdout,
          stderr: parsed.archiveTooLarge
            ? `${rewrittenStderr}\n[t3-ci] Warning: command modified files exceeding ${Math.floor(MAX_SYNC_ARCHIVE_BYTES / 1024 / 1024)} MiB; skipped automatic sync-back.`
            : rewrittenStderr,
          timedOut: execResult.timedOut,
          durationMs: Math.max(0, finishedAt - startedAt),
          syncedUpCount: sync.syncedUpCount,
          syncedBackFiles: [...applied.syncedBackFiles],
          syncConflicts: [...applied.syncConflicts],
          runnerBooted,
          runnerResumed,
        };
      }),
    );
  });

  const runGitHookForThread = Effect.fn("CiRunnerService.runGitHookForThread")(function* (
    input: CiHookRunInput,
  ): Effect.fn.Return<CiHookRunResult, SandboxError> {
    const configOpt = yield* store
      .getThreadCiMode(input.threadId)
      .pipe(Effect.mapError(mapStoreError("exec")));
    if (Option.isNone(configOpt) || !configOpt.value.enabled) {
      return { ran: false, exitCode: 0, stdout: "", stderr: "", syncedBackFiles: [] };
    }
    const workspace = yield* resolveThreadWorkspace(input.threadId, input.cwd);

    // Check whether the repository actually defines this hook before waking/booting a VM.
    const hooksPathRes = yield* runLocalGit(
      workspace.localCwd,
      ["config", "--get", "core.hooksPath"],
      { allowNonZeroExit: true },
    );
    let realHooksDir = hooksPathRes.exitCode === 0 ? hooksPathRes.stdout.trim() : "";
    let isDefaultGitHooks = false;
    if (!realHooksDir) {
      isDefaultGitHooks = true;
      const gitDirRes = yield* runLocalGit(workspace.localCwd, ["rev-parse", "--git-dir"], {
        allowNonZeroExit: true,
      });
      const gitDir = gitDirRes.exitCode === 0 ? gitDirRes.stdout.trim() : ".git";
      realHooksDir = path.join(gitDir, "hooks");
    }
    const resolvedLocalHook = path.isAbsolute(realHooksDir)
      ? path.join(realHooksDir, input.hookName)
      : path.resolve(workspace.localCwd, realHooksDir, input.hookName);

    const hookExists = yield* fileSystem
      .exists(resolvedLocalHook)
      .pipe(Effect.orElseSucceed(() => false));
    if (!hookExists) {
      return { ran: false, exitCode: 0, stdout: "", stderr: "", syncedBackFiles: [] };
    }

    // Relative hook paths (e.g. `.husky`) exist inside `$WORKSPACE_DIR`; `.git/hooks` lives under `.git`.
    const remoteHookRelPath = isDefaultGitHooks
      ? `.git/hooks/${input.hookName}`
      : path.isAbsolute(realHooksDir)
        ? path.relative(workspace.localCwd, resolvedLocalHook)
        : `${realHooksDir.replaceAll("\\", "/").replace(/\/+$/, "")}/${input.hookName}`;

    return yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const config = configOpt.value;
        const { sandbox, sync } = yield* ensureRunnerAndSync({
          threadId: input.threadId,
          config,
          workspace,
        });

        // Replicate local staged index state so `lint-staged` / `git diff --cached` match local exactly.
        const stagedRes = yield* runLocalGit(
          workspace.localCwd,
          ["diff", "--cached", "--name-status", "-z"],
          { allowNonZeroExit: true },
        );
        const stagedDiff =
          stagedRes.exitCode === 0
            ? parseNameStatusZ(stagedRes.stdout)
            : { modifiedOrAdded: [] as string[], deleted: [] as string[] };

        const marker = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
        const beginTag = `__T3_CI_META_BEGIN_${marker}__`;
        const endTag = `__T3_CI_META_END_${marker}__`;
        const quotedArgs = input.args.map(shellQuote).join(" ");
        const stdinB64 = Buffer.from(input.stdin, "utf8").toString("base64");

        const hookLines: string[] = [
          "set -u",
          'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
          "[ -f /tmp/t3-ci-env.sh ] && . /tmp/t3-ci-env.sh",
          'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
          'cd "$WORKSPACE_DIR"',
          "git reset --quiet 2>/dev/null || true",
        ];

        for (const rel of stagedDiff.modifiedOrAdded) {
          hookLines.push(`git add -- ${shellQuote(rel)} 2>/dev/null || true`);
        }
        for (const rel of stagedDiff.deleted) {
          hookLines.push(`git rm --cached --quiet -- ${shellQuote(rel)} 2>/dev/null || true`);
        }

        // Copy default `.git/hooks/<name>` into the VM if it isn't tracked in the repo.
        if (isDefaultGitHooks) {
          const hookBytes = yield* fileSystem
            .readFile(resolvedLocalHook)
            .pipe(Effect.orElseSucceed(() => new Uint8Array()));
          if (hookBytes.byteLength > 0) {
            hookLines.push(
              'mkdir -p "$WORKSPACE_DIR/.git/hooks"',
              `base64 -d <<'T3_CI_HOOK_BODY_EOF' > "$WORKSPACE_DIR/.git/hooks/${input.hookName}"`,
              Buffer.from(hookBytes).toString("base64"),
              "T3_CI_HOOK_BODY_EOF",
              `chmod +x "$WORKSPACE_DIR/.git/hooks/${input.hookName}"`,
            );
          }
        }

        hookLines.push(
          'TMP_IDX="/tmp/t3-ci-hook-idx-$$"',
          'rm -f "$TMP_IDX"',
          'GIT_INDEX_FILE="$TMP_IDX" git read-tree HEAD 2>/dev/null || true',
          'GIT_INDEX_FILE="$TMP_IDX" git add --all -- . 2>/dev/null || true',
          'PRE_TREE="$(GIT_INDEX_FILE="$TMP_IDX" git write-tree 2>/dev/null || true)"',
          'PRE_STAGED="$(git write-tree 2>/dev/null || true)"',
          `HOOK_BIN="$WORKSPACE_DIR"/${shellQuote(remoteHookRelPath)}`,
          "set +e",
          `if [ -x "$HOOK_BIN" ]; then`,
          stdinB64.length > 0
            ? `  printf "%s" ${shellQuote(stdinB64)} | base64 -d | "$HOOK_BIN" ${quotedArgs}`
            : `  "$HOOK_BIN" ${quotedArgs}`,
          "  HOOK_EXIT=$?",
          `elif [ -f "$HOOK_BIN" ]; then`,
          stdinB64.length > 0
            ? `  printf "%s" ${shellQuote(stdinB64)} | base64 -d | sh "$HOOK_BIN" ${quotedArgs}`
            : `  sh "$HOOK_BIN" ${quotedArgs}`,
          "  HOOK_EXIT=$?",
          "else",
          "  HOOK_EXIT=0",
          "fi",
          "set -e",
          `printf "\\n${beginTag}\\n"`,
          'printf "WORKSPACE=%s\\n" "$WORKSPACE_DIR"',
          'printf "EXIT_CODE=%s\\n" "$HOOK_EXIT"',
          'rm -f "$TMP_IDX"',
          'GIT_INDEX_FILE="$TMP_IDX" git read-tree HEAD 2>/dev/null || true',
          'GIT_INDEX_FILE="$TMP_IDX" git add --all -- . 2>/dev/null || true',
          'POST_TREE="$(GIT_INDEX_FILE="$TMP_IDX" git write-tree 2>/dev/null || true)"',
          'POST_STAGED="$(git write-tree 2>/dev/null || true)"',
          'rm -f "$TMP_IDX"',
          'if [ -n "$PRE_STAGED" ] && [ -n "$POST_STAGED" ] && [ "$PRE_STAGED" != "$POST_STAGED" ]; then',
          '  STAGED_OUT="$(git diff-tree -r --no-commit-id --name-only "$PRE_STAGED" "$POST_STAGED" | base64 | tr -d \'\\n\')"',
          '  printf "STAGED_B64=%s\\n" "$STAGED_OUT"',
          "fi",
          'if [ -n "$PRE_TREE" ] && [ -n "$POST_TREE" ] && [ "$PRE_TREE" != "$POST_TREE" ]; then',
          '  CHANGED_LIST="/tmp/t3-ci-hchanged-$$.txt"',
          '  DELETED_LIST="/tmp/t3-ci-hdeleted-$$.txt"',
          '  OUT_TAR="/tmp/t3-ci-hout-$$.tar.gz"',
          '  : > "$CHANGED_LIST"',
          '  : > "$DELETED_LIST"',
          '  git diff-tree -r --no-commit-id --name-status "$PRE_TREE" "$POST_TREE" | while IFS="$(printf \'\\t\')" read -r st p1 p2; do',
          '    case "$st" in',
          '      D*) printf "%s\\n" "$p1" >> "$DELETED_LIST" ;;',
          '      R*|C*) printf "%s\\n" "$p1" >> "$DELETED_LIST"; printf "%s\\n" "$p2" >> "$CHANGED_LIST" ;;',
          '      *) [ -f "$p1" ] && printf "%s\\n" "$p1" >> "$CHANGED_LIST" ;;',
          "    esac",
          "  done",
          '  if [ -s "$DELETED_LIST" ]; then',
          '    printf "DELETED_B64=%s\\n" "$(base64 < "$DELETED_LIST" | tr -d \'\\n\')"',
          "  fi",
          '  if [ -s "$CHANGED_LIST" ]; then',
          '    printf "CHANGED_B64=%s\\n" "$(base64 < "$CHANGED_LIST" | tr -d \'\\n\')"',
          '    tar -czf "$OUT_TAR" -T "$CHANGED_LIST" 2>/dev/null || true',
          `    TAR_BYTES="$(wc -c < "$OUT_TAR" 2>/dev/null | tr -d ' ' || echo 0)"`,
          `    if [ "$TAR_BYTES" -gt 0 ] && [ "$TAR_BYTES" -le ${MAX_SYNC_ARCHIVE_BYTES} ]; then`,
          '      printf "TAR_B64=%s\\n" "$(base64 < "$OUT_TAR" | tr -d \'\\n\')"',
          "    fi",
          "  fi",
          '  rm -f "$CHANGED_LIST" "$DELETED_LIST" "$OUT_TAR"',
          "fi",
          `printf "${endTag}\\n"`,
          'exit "$HOOK_EXIT"',
        );

        const execResult = yield* orchestrator.execInSandbox({
          sandboxId: sandbox.sandboxId,
          script: hookLines.join("\n"),
          timeoutMs: DEFAULT_CI_HOOK_TIMEOUT_MS,
        });

        const parsed = parseSyncTrailer(execResult.stdout, marker);
        const applied = yield* applySyncBack({
          localCwd: workspace.localCwd,
          parsed,
          preExecLocalHashes: sync.preExecLocalHashes,
          dirtyHashes: sync.nextDirtyHashes,
        });

        // Re-stage any files the hook auto-formatted and staged (e.g. lint-staged).
        const stagedToApply = parsed.stagedPaths.filter(
          (rel) => !applied.syncConflicts.includes(rel),
        );
        if (stagedToApply.length > 0 && (parsed.exitCode ?? execResult.exitCode) === 0) {
          yield* runLocalGit(workspace.localCwd, ["add", "--", ...stagedToApply], {
            allowNonZeroExit: true,
          }).pipe(Effect.ignore);
        }

        yield* Ref.update(syncStates, (current) => {
          const next = new Map(current);
          next.set(input.threadId, {
            sandboxId: sandbox.sandboxId,
            localCwd: workspace.localCwd,
            remoteWorkspaceDir: parsed.remoteWorkspaceDir ?? "/home/user/workspace",
            syncedHeadSha: sync.currentHeadSha,
            dirtyHashes: sync.nextDirtyHashes,
          });
          return next;
        });

        return {
          ran: true,
          exitCode: parsed.exitCode ?? execResult.exitCode,
          stdout: rewriteRemotePaths(
            parsed.cleanStdout,
            parsed.remoteWorkspaceDir,
            workspace.localCwd,
          ),
          stderr: rewriteRemotePaths(
            execResult.stderr,
            parsed.remoteWorkspaceDir,
            workspace.localCwd,
          ),
          syncedBackFiles: [...applied.syncedBackFiles],
        };
      }),
    );
  });

  const forgetThread = Effect.fn("CiRunnerService.forgetThread")(function* (threadId: ThreadId) {
    yield* Ref.update(syncStates, (current) => {
      if (!current.has(threadId)) return current;
      const next = new Map(current);
      next.delete(threadId);
      return next;
    });
  });

  return CiRunnerService.of({
    getThreadCiMode,
    setThreadCiMode,
    getCiModePolicy,
    ensureHookShimDir,
    execForThread,
    runGitHookForThread,
    forgetThread,
  });
});

export const layer = Layer.effect(CiRunnerService, make);
