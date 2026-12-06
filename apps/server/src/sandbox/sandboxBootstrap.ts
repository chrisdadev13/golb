import {
  AuthAccessTokenResult,
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  type EnvironmentId,
  ExecutionEnvironmentDescriptor,
  type SandboxEnvEntry,
  type SandboxIngressMode,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { normalizeSandboxRepoUrl } from "./sandboxGithubAuth.ts";
import { buildSandboxTunnelBootstrapSnippet } from "./sandboxTunnel.ts";

export const T3_SANDBOX_PORT = 3773;
export const MAX_INLINE_HANDOFF_BUNDLE_BYTES = 2 * 1024 * 1024;
const SANDBOX_WELL_KNOWN_PATH = "/.well-known/t3/environment";
const SANDBOX_TOKEN_EXCHANGE_PATH = "/oauth/token";
const DEFAULT_PAIR_TIMEOUT = Duration.seconds(45);
const DEFAULT_PAIR_POLL_INTERVAL = Duration.millis(750);
const PER_PROBE_TIMEOUT = Duration.seconds(5);

export interface SandboxHandoffPayload {
  readonly handoffId: string;
  readonly bundleBase64: string;
  readonly bundleBytes: number;
  readonly branch: string | null;
  readonly tip: string;
  readonly snapshot: string;
}

export interface SandboxPairingResult {
  readonly environmentId: EnvironmentId | null;
  readonly sessionToken: string | null;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function httpToWsBaseUrl(httpBaseUrl: string): string {
  if (httpBaseUrl.startsWith("https://")) {
    return `wss://${httpBaseUrl.slice("https://".length)}`;
  }
  if (httpBaseUrl.startsWith("http://")) {
    return `ws://${httpBaseUrl.slice("http://".length)}`;
  }
  return httpBaseUrl;
}

function appendEnvAndGitAuthLines(
  lines: string[],
  envVars?: ReadonlyArray<SandboxEnvEntry>,
): boolean {
  let hasGithubToken = false;
  for (const entry of envVars ?? []) {
    lines.push(`export ${entry.name}=${shellQuote(entry.value)}`);
    if ((entry.name === "GH_TOKEN" || entry.name === "GITHUB_TOKEN") && entry.value.length > 0) {
      hasGithubToken = true;
    }
  }
  if (hasGithubToken) {
    lines.push(
      "cat <<'T3_GIT_ASKPASS_EOF' > /tmp/t3-git-askpass.sh",
      "#!/bin/sh",
      'case "$1" in',
      '  *Username*|*username*) printf "%s\\n" "x-access-token" ;;',
      '  *) printf "%s\\n" "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ;;',
      "esac",
      "T3_GIT_ASKPASS_EOF",
      "chmod 700 /tmp/t3-git-askpass.sh",
      "export GIT_ASKPASS=/tmp/t3-git-askpass.sh",
      "export GIT_TERMINAL_PROMPT=0",
    );
  }
  return hasGithubToken;
}

function appendCloneLines(
  lines: string[],
  input: {
    readonly repoUrl?: string | undefined;
    readonly branch?: string | undefined;
    readonly checkoutBranchOnExistingRepo?: boolean | undefined;
  },
): void {
  const repoUrl = normalizeSandboxRepoUrl(input.repoUrl);
  if (!repoUrl) return;
  const branch = input.branch?.trim() || undefined;
  lines.push(`REPO_URL=${shellQuote(repoUrl)}`, 'if [ ! -d "$WORKSPACE_DIR/.git" ]; then');
  if (branch) {
    const quotedBranch = shellQuote(branch);
    lines.push(
      `  if ! git clone --filter=blob:none --branch ${quotedBranch} --single-branch "$REPO_URL" "$WORKSPACE_DIR" 2>/dev/null; then`,
      '    rm -rf "$WORKSPACE_DIR" && mkdir -p "$WORKSPACE_DIR"',
      `    if ! git clone --branch ${quotedBranch} --single-branch "$REPO_URL" "$WORKSPACE_DIR" 2>/dev/null; then`,
      '      rm -rf "$WORKSPACE_DIR" && mkdir -p "$WORKSPACE_DIR"',
      '      git clone --filter=blob:none "$REPO_URL" "$WORKSPACE_DIR" || (rm -rf "$WORKSPACE_DIR" && mkdir -p "$WORKSPACE_DIR" && git clone "$REPO_URL" "$WORKSPACE_DIR")',
      `      git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${quotedBranch}`,
      "    fi",
      "  fi",
    );
  } else {
    lines.push(
      '  git clone --filter=blob:none "$REPO_URL" "$WORKSPACE_DIR" || (rm -rf "$WORKSPACE_DIR" && mkdir -p "$WORKSPACE_DIR" && git clone "$REPO_URL" "$WORKSPACE_DIR")',
    );
  }
  lines.push(
    "else",
    '  git -C "$WORKSPACE_DIR" remote set-url origin "$REPO_URL" 2>/dev/null || true',
  );
  if (branch && input.checkoutBranchOnExistingRepo) {
    const quotedBranch = shellQuote(branch);
    const remoteRef = `refs/remotes/origin/${branch}`;
    const fetchSpec = `+refs/heads/${branch}:${remoteRef}`;
    lines.push(
      `  git -C "$WORKSPACE_DIR" fetch origin ${shellQuote(fetchSpec)} --prune || git -C "$WORKSPACE_DIR" fetch --all --prune || true`,
      `  if git -C "$WORKSPACE_DIR" rev-parse --verify ${shellQuote(remoteRef)} >/dev/null 2>&1; then`,
      `    git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${quotedBranch} ${shellQuote(remoteRef)} || true`,
      "  else",
      `    git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${quotedBranch} || true`,
      "  fi",
    );
  } else {
    lines.push('  git -C "$WORKSPACE_DIR" fetch --all --prune || true');
  }
  lines.push("fi");
}

function appendHandoffApplyLines(lines: string[], handoff: SandboxHandoffPayload): void {
  const bundlePath = `/tmp/t3-handoff-${handoff.handoffId}.bundle`;
  const snapshotRef = `refs/t3code/handoff/${handoff.handoffId}/snapshot`;
  lines.push(
    `HANDOFF_BUNDLE=${shellQuote(bundlePath)}`,
    'if [ -d "$WORKSPACE_DIR/.git" ]; then',
    `  base64 -d <<'T3_HANDOFF_BUNDLE_EOF' > "$HANDOFF_BUNDLE"`,
    handoff.bundleBase64,
    "T3_HANDOFF_BUNDLE_EOF",
    `  git -C "$WORKSPACE_DIR" fetch --quiet --no-tags "$HANDOFF_BUNDLE" ${shellQuote(`${snapshotRef}:${snapshotRef}`)}`,
    handoff.branch !== null
      ? `  git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${shellQuote(handoff.branch)} ${shellQuote(handoff.tip)}`
      : `  git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout --detach ${shellQuote(handoff.tip)}`,
    `  git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout --no-overlay --ignore-skip-worktree-bits ${shellQuote(handoff.snapshot)} -- .`,
    `  git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null reset --quiet ${shellQuote(handoff.tip)} -- .`,
    `  git -C "$WORKSPACE_DIR" update-ref -d ${shellQuote(snapshotRef)} || true`,
    '  rm -f "$HANDOFF_BUNDLE"',
    "fi",
  );
}

/**
 * Builds the POSIX bootstrap script executed inside a cloud sandbox VM to clone/update
 * the repo, apply any HandoffGit bundle, and launch headless `t3 serve` with `bootstrapToken`.
 */
export function buildSandboxBootstrapScript(input: {
  readonly t3Port: number;
  readonly bootstrapToken?: string | undefined;
  readonly restartIfRunning?: boolean | undefined;
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly checkoutBranchOnExistingRepo?: boolean | undefined;
  readonly envVars?: ReadonlyArray<SandboxEnvEntry> | undefined;
  readonly handoff?: SandboxHandoffPayload | undefined;
  readonly ingressMode?: SandboxIngressMode | undefined;
  readonly tunnelToken?: string | undefined;
}): string {
  const ingressMode: SandboxIngressMode = input.ingressMode ?? "direct";
  const bindHost = ingressMode === "tunnel" ? "127.0.0.1" : "0.0.0.0";
  const lines: string[] = [
    "set -eu",
    'export PATH="$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
    `T3_PORT=${input.t3Port}`,
    'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
    'mkdir -p "$WORKSPACE_DIR"',
  ];

  appendEnvAndGitAuthLines(lines, input.envVars);
  appendCloneLines(lines, input);

  if (input.handoff) {
    appendHandoffApplyLines(lines, input.handoff);
  }

  lines.push(
    "if ! command -v t3 >/dev/null 2>&1; then",
    "  if command -v npm >/dev/null 2>&1; then",
    "    npm install -g t3 >/tmp/t3-install.log 2>&1 || true",
    "  fi",
    "fi",
  );

  if (input.restartIfRunning && input.bootstrapToken) {
    lines.push(
      "if [ -f /tmp/t3-sandbox.pid ]; then",
      '  OLD_PID="$(cat /tmp/t3-sandbox.pid 2>/dev/null || true)"',
      '  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then',
      '    kill "$OLD_PID" 2>/dev/null || true',
      "    sleep 1",
      "  fi",
      "  rm -f /tmp/t3-sandbox.pid",
      "fi",
    );
  }

  const bootstrapEnvPrefix = input.bootstrapToken
    ? `T3CODE_SANDBOX_BOOTSTRAP_TOKEN=${shellQuote(input.bootstrapToken)} `
    : "";

  lines.push(
    "if command -v t3 >/dev/null 2>&1; then",
    `  if ! curl -fsS "http://127.0.0.1:\${T3_PORT}${SANDBOX_WELL_KNOWN_PATH}" >/dev/null 2>&1; then`,
    '    cd "$WORKSPACE_DIR"',
    ingressMode === "tunnel"
      ? `    ${bootstrapEnvPrefix}nohup t3 serve --port "$T3_PORT" --host ${bindHost} --no-browser >/tmp/t3-sandbox.log 2>&1 </dev/null &`
      : `    ${bootstrapEnvPrefix}T3CODE_LAN=true nohup t3 serve --port "$T3_PORT" --host ${bindHost} --no-browser >/tmp/t3-sandbox.log 2>&1 </dev/null &`,
    "    echo $! > /tmp/t3-sandbox.pid",
    "  fi",
    "fi",
  );

  if (ingressMode === "tunnel") {
    lines.push(
      buildSandboxTunnelBootstrapSnippet({
        t3Port: input.t3Port,
        tunnelToken: input.tunnelToken,
      }),
    );
  }

  return lines.join("\n");
}

/**
 * Generates a POSIX sh script to pre-bake `t3`, common agent CLIs, the repository,
 * and warm project dependencies into a reusable base snapshot.
 */
export function buildSandboxBaseSnapshotBakeScript(input: {
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly installCommand?: string | undefined;
  readonly envVars?: ReadonlyArray<SandboxEnvEntry> | undefined;
}): string {
  const lines: string[] = [
    "set -eu",
    'export PATH="$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
    'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
    'mkdir -p "$WORKSPACE_DIR"',
  ];

  const hasGitAskpass = appendEnvAndGitAuthLines(lines, input.envVars);
  appendCloneLines(lines, { ...input, checkoutBranchOnExistingRepo: true });

  lines.push(
    "if ! command -v t3 >/dev/null 2>&1; then",
    "  if command -v npm >/dev/null 2>&1; then",
    "    npm install -g t3",
    "  fi",
    "fi",
    "if command -v npm >/dev/null 2>&1; then",
    "  command -v claude >/dev/null 2>&1 || npm install -g @anthropic-ai/claude-code || true",
    "  command -v codex >/dev/null 2>&1 || npm install -g @openai/codex || true",
    "fi",
    'cd "$WORKSPACE_DIR"',
  );

  if (input.installCommand) {
    lines.push(input.installCommand);
  } else {
    lines.push(
      'if [ -f "pnpm-lock.yaml" ]; then',
      "  corepack enable >/dev/null 2>&1 || true",
      "  if command -v vp >/dev/null 2>&1; then",
      "    vp i",
      "  elif command -v pnpm >/dev/null 2>&1; then",
      "    pnpm install --frozen-lockfile || pnpm install",
      "  fi",
      'elif [ -f "bun.lock" ] || [ -f "bun.lockb" ]; then',
      "  command -v bun >/dev/null 2>&1 && bun install || true",
      'elif [ -f "yarn.lock" ]; then',
      "  corepack enable >/dev/null 2>&1 || true",
      "  command -v yarn >/dev/null 2>&1 && (yarn install --frozen-lockfile || yarn install) || true",
      'elif [ -f "package-lock.json" ]; then',
      "  command -v npm >/dev/null 2>&1 && (npm ci || npm install) || true",
      'elif [ -f "package.json" ]; then',
      "  command -v npm >/dev/null 2>&1 && npm install || true",
      "fi",
    );
  }

  if (hasGitAskpass) {
    lines.push("rm -f /tmp/t3-git-askpass.sh");
  }

  return lines.join("\n");
}

/**
 * Polls a sandbox's `/.well-known/t3/environment` endpoint until `t3 serve` is ready
 * (within a bounded timeout), then exchanges the one-time `bootstrapToken` at `/oauth/token`
 * for a scoped bearer session token.
 */
export const pairSandboxEndpoint = Effect.fn("sandboxBootstrap.pairSandboxEndpoint")(
  function* (input: {
    readonly endpointUrl: string;
    readonly bootstrapToken: string;
    readonly label: string;
    readonly timeout?: Duration.Input | undefined;
    readonly pollInterval?: Duration.Input | undefined;
  }): Effect.fn.Return<SandboxPairingResult, never, HttpClient.HttpClient> {
    const http = yield* HttpClient.HttpClient;
    const baseUrl = input.endpointUrl.replace(/\/+$/, "");
    const timeoutMs = Duration.toMillis(
      input.timeout !== undefined ? Duration.fromInputUnsafe(input.timeout) : DEFAULT_PAIR_TIMEOUT,
    );
    const pollInterval =
      input.pollInterval !== undefined
        ? Duration.fromInputUnsafe(input.pollInterval)
        : DEFAULT_PAIR_POLL_INTERVAL;
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;

    let environmentId: EnvironmentId | null = null;
    while (environmentId === null) {
      const probeReq = HttpClientRequest.get(`${baseUrl}${SANDBOX_WELL_KNOWN_PATH}`).pipe(
        HttpClientRequest.acceptJson,
      );
      const descriptorOpt = yield* http
        .execute(probeReq)
        .pipe(
          Effect.timeout(PER_PROBE_TIMEOUT),
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)),
          Effect.option,
        );
      if (Option.isSome(descriptorOpt)) {
        environmentId = descriptorOpt.value.environmentId;
        break;
      }
      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) {
        yield* Effect.logWarning("Sandbox readiness probe timed out before auto-pairing.", {
          host: URL.canParse(baseUrl) ? new URL(baseUrl).host : "invalid",
        });
        return { environmentId: null, sessionToken: null };
      }
      yield* Effect.sleep(pollInterval);
    }

    const exchangeReq = HttpClientRequest.post(`${baseUrl}${SANDBOX_TOKEN_EXCHANGE_PATH}`).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token: input.bootstrapToken,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        requested_token_type: AuthAccessTokenType,
        client_label: input.label,
      }),
    );

    const tokenOpt = yield* http
      .execute(exchangeReq)
      .pipe(
        Effect.timeout(PER_PROBE_TIMEOUT),
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthAccessTokenResult)),
        Effect.option,
      );

    if (Option.isNone(tokenOpt)) {
      yield* Effect.logWarning("Sandbox bootstrap token exchange did not succeed.", {
        environmentId,
        host: URL.canParse(baseUrl) ? new URL(baseUrl).host : "invalid",
      });
      return { environmentId, sessionToken: null };
    }

    return {
      environmentId,
      sessionToken: tokenOpt.value.access_token,
    };
  },
);
