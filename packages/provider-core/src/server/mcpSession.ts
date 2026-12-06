import type {
  EnvironmentId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `t3-code` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** Env vars enabling T3's git hook shim (`core.hooksPath`) when CI Mode is active on this thread. */
  readonly ciHookEnvironment?: Readonly<Record<string, string>>;
  /** When true, redirect heavy local shell commands to `t3_ci_run`. */
  readonly ciStrictLocalGuard?: boolean;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  /**
   * Labs MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Its failed startup then gets a Sign in card, which a plain gateway refusal never shows.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config:
    | Pick<McpProviderSessionConfig, "agentDeviceEnvironment" | "ciHookEnvironment">
    | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  const ciEnv = config?.ciHookEnvironment;
  if (!extra && !ciEnv) return base;
  const separator = extra?.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra ?? {};
  return {
    ...base,
    ...rest,
    ...ciEnv,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}

const LIGHTWEIGHT_CI_LOCAL_BINARIES = new Set([
  "git",
  "gh",
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "fd",
  "find",
  "ls",
  "ll",
  "la",
  "tree",
  "pwd",
  "cd",
  "cat",
  "head",
  "tail",
  "wc",
  "stat",
  "file",
  "which",
  "command",
  "type",
  "dirname",
  "basename",
  "realpath",
  "readlink",
  "mkdir",
  "rmdir",
  "touch",
  "cp",
  "mv",
  "rm",
  "ln",
  "chmod",
  "echo",
  "printf",
  "true",
  "false",
  "test",
  "[",
  "jq",
  "sed",
  "awk",
  "cut",
  "sort",
  "uniq",
  "tr",
  "diff",
  "patch",
  "env",
  "printenv",
  "date",
  "uname",
  "whoami",
  "id",
]);

const ENV_ASSIGNMENT_TOKEN = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * True when every segment in a shell command starts with a lightweight local utility
 * safe to run on the host in CI Mode instead of offloading to `t3_ci_run`.
 */
export function isLightweightCiLocalCommand(commandLine: string): boolean {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return true;
  for (const segment of trimmed.split(/(?:&&|\|\||[;|])/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let idx = 0;
    while (idx < tokens.length && ENV_ASSIGNMENT_TOKEN.test(tokens[idx]!)) {
      idx += 1;
    }
    const first = tokens[idx];
    if (!first) continue;
    if (first === "env") {
      idx += 1;
      while (
        idx < tokens.length &&
        (tokens[idx]!.startsWith("-") || ENV_ASSIGNMENT_TOKEN.test(tokens[idx]!))
      ) {
        idx += 1;
      }
      const next = tokens[idx];
      if (!next) continue;
      const base = next.split("/").pop() ?? next;
      if (!LIGHTWEIGHT_CI_LOCAL_BINARIES.has(base)) return false;
      continue;
    }
    const base = first.split("/").pop() ?? first;
    if (!LIGHTWEIGHT_CI_LOCAL_BINARIES.has(base)) return false;
  }
  return true;
}
