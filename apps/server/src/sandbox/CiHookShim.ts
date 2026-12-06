// @effect-diagnostics globalJsonInEffect:off - JSON string literals embed paths safely into generated hook shim JS.
import { resolveNodeExecutable } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const CI_HOOKS_DIR = "ci/hooks";
const CI_RUNNER_JS = "ci/run-hook.mjs";

export const CI_INTERCEPTED_HOOKS = ["pre-commit", "pre-push", "commit-msg"] as const;
export type CiInterceptedHook = (typeof CI_INTERCEPTED_HOOKS)[number];

const quoteShell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const buildHookRunnerScript = () => `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [hookName, ...args] = process.argv.slice(2);
const cwd = process.cwd();
const endpoint = process.env.T3_CI_HOOK_ENDPOINT;
const authorization = process.env.T3_CI_HOOK_AUTHORIZATION;

let stdin = "";
if (!process.stdin.isTTY) {
  try {
    stdin = fs.readFileSync(0, "utf8");
  } catch {
    stdin = "";
  }
}

function runLocalFallback() {
  const cleanEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
  const hooksPathRes = spawnSync("git", ["config", "--get", "core.hooksPath"], {
    cwd,
    env: cleanEnv,
    encoding: "utf8",
  });
  let hooksDir = hooksPathRes.status === 0 ? hooksPathRes.stdout.trim() : "";
  if (!hooksDir) {
    const gitDirRes = spawnSync("git", ["rev-parse", "--git-dir"], {
      cwd,
      env: cleanEnv,
      encoding: "utf8",
    });
    const gitDir = gitDirRes.status === 0 ? gitDirRes.stdout.trim() : ".git";
    hooksDir = path.join(gitDir, "hooks");
  }
  const resolvedDir = path.isAbsolute(hooksDir) ? hooksDir : path.resolve(cwd, hooksDir);
  const realHook = path.join(resolvedDir, hookName);
  if (!fs.existsSync(realHook)) process.exit(0);
  const res = spawnSync(realHook, args, {
    cwd,
    env: cleanEnv,
    input: stdin,
    stdio: ["pipe", "inherit", "inherit"],
  });
  process.exit(res.status ?? 1);
}

if (!endpoint || !authorization || !hookName) {
  runLocalFallback();
}

try {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization,
    },
    body: JSON.stringify({ hookName, args, cwd, stdin }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    process.stderr.write(
      \`[t3-ci] Cloud hook execution failed (HTTP \${response.status}): \${text}\\n\`,
    );
    process.exit(1);
  }
  const result = await response.json();
  if (typeof result.stdout === "string" && result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (typeof result.stderr === "string" && result.stderr.length > 0) {
    process.stderr.write(result.stderr);
  }
  process.exit(typeof result.exitCode === "number" ? result.exitCode : 1);
} catch (error) {
  const msg = error instanceof Error ? error.message : String(error);
  process.stderr.write(\`[t3-ci] Could not reach T3 Code CI hook service: \${msg}\\n\`);
  process.exit(1);
}
`;

export const ensureCiHookShim = Effect.fn("CiHookShim.ensure")(function* (input: {
  readonly stateDir: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hooksDir = path.join(input.stateDir, CI_HOOKS_DIR);
  const runnerScriptPath = path.join(input.stateDir, CI_RUNNER_JS);
  const nodeExecutable = yield* resolveNodeExecutable("CI Mode hooks").pipe(
    Effect.orElseSucceed(() => process.execPath),
  );

  yield* fileSystem.makeDirectory(hooksDir, { recursive: true });
  yield* fileSystem.writeFileString(runnerScriptPath, buildHookRunnerScript());

  for (const hookName of CI_INTERCEPTED_HOOKS) {
    const hookFile = path.join(hooksDir, hookName);
    const content = [
      "#!/bin/sh",
      `exec env ELECTRON_RUN_AS_NODE=1 ${quoteShell(nodeExecutable)} ${quoteShell(runnerScriptPath)} ${quoteShell(hookName)} "$@"`,
      "",
    ].join("\n");
    yield* fileSystem.writeFileString(hookFile, content);
    yield* fileSystem.chmod(hookFile, 0o755).pipe(Effect.ignore);
  }

  return { hooksDir, runnerScriptPath } as const;
});

/**
 * Builds process env vars that point `core.hooksPath` to T3's hook shim for a CI Mode thread
 * without ever modifying the repository's `.git/config`.
 */
export function buildCiHookEnvironment(input: {
  readonly hooksDir: string;
  readonly hookEndpoint: string;
  readonly authorizationHeader: string;
  readonly existingEnv?: NodeJS.ProcessEnv | undefined;
}): Readonly<Record<string, string>> {
  const existingCountRaw = input.existingEnv?.GIT_CONFIG_COUNT;
  const existingCount =
    existingCountRaw !== undefined && /^\d+$/.test(existingCountRaw)
      ? Number.parseInt(existingCountRaw, 10)
      : 0;

  return {
    GIT_CONFIG_COUNT: String(existingCount + 1),
    [`GIT_CONFIG_KEY_${existingCount}`]: "core.hooksPath",
    [`GIT_CONFIG_VALUE_${existingCount}`]: input.hooksDir,
    T3_CI_HOOK_ENDPOINT: input.hookEndpoint,
    T3_CI_HOOK_AUTHORIZATION: input.authorizationHeader,
  };
}
