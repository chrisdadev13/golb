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
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { normalizeSandboxRepoUrl } from "./sandboxGithubAuth.ts";
import { buildSandboxTunnelBootstrapSnippet } from "./sandboxTunnel.ts";

export const T3_SANDBOX_PORT = 3773;
export const MAX_INLINE_HANDOFF_BUNDLE_BYTES = 2 * 1024 * 1024;
const SANDBOX_WELL_KNOWN_PATH = "/.well-known/t3/environment";
const SANDBOX_TOKEN_EXCHANGE_PATH = "/oauth/token";
const DEFAULT_PAIR_TIMEOUT = Duration.seconds(120);
const DEFAULT_PAIR_POLL_INTERVAL = Duration.millis(750);
const PER_PROBE_TIMEOUT = Duration.seconds(5);
const MAX_FAILURE_SUMMARY_CHARS = 260;
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, "g");
const PAIRING_TOKEN_LINE_PATTERN = /^Token:\s+(\S+)\s*$/gm;
const ENV_SECRET_ASSIGNMENT_PATTERN =
  /(^|\b)((?:GH_TOKEN|GITHUB_TOKEN|T3CODE_SANDBOX_BOOTSTRAP_TOKEN|[A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|TOKEN))=)([^\s'"]+|'[^']*'|"[^"]*")/g;
const PAIRING_OUTPUT_SECRET_PATTERN = /^((?:Token|Pairing URL|App link):\s+).*$/gim;
const URL_TOKEN_QUERY_PATTERN = /([?&#](?:_token|token)=)[^&#\s]+/gi;
const URL_USERINFO_SECRET_PATTERN = /(https?:\/\/[^/\s:@]+:)[^@\s/]+@/gi;
const HIGH_SIGNAL_ERROR_LINE_PATTERN = /^(?:fatal|error|npm error|err):/i;
const REDACTED_PAIRING_LINE_PATTERN = /^(?:Token|Pairing URL|App link):\s+\[redacted\]$/i;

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
  readonly failureDetail?: string | null | undefined;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function buildSandboxEndpointUrl(endpointUrl: string, pathname: string): string {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const parsed = new URL(endpointUrl);
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}${normalizedPath}`;
  return parsed.toString();
}

export function parsePairingTokenFromOutput(output: string): string | null {
  const clean = output.replace(ANSI_ESCAPE_PATTERN, "").replaceAll("\r", "");
  let last: string | null = null;
  for (const match of clean.matchAll(PAIRING_TOKEN_LINE_PATTERN)) {
    const token = match[1]?.trim();
    if (token) last = token;
  }
  return last;
}

export function formatBootstrapFailureSummary(
  output: string,
  secretsToRedact?: ReadonlyArray<string>,
): string | null {
  let clean = output.replace(ANSI_ESCAPE_PATTERN, "").replaceAll("\r", "");
  for (const secret of secretsToRedact ?? []) {
    if (secret.length >= 6) {
      clean = clean.replaceAll(secret, "[redacted]");
    }
  }
  clean = clean
    .replace(ENV_SECRET_ASSIGNMENT_PATTERN, "$1$2[redacted]")
    .replace(PAIRING_OUTPUT_SECRET_PATTERN, "$1[redacted]")
    .replace(URL_TOKEN_QUERY_PATTERN, "$1[redacted]")
    .replace(URL_USERINFO_SECRET_PATTERN, "$1[redacted]@");

  const lines = clean
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0 && !REDACTED_PAIRING_LINE_PATTERN.test(line));
  if (lines.length === 0) return null;

  let selected: ReadonlyArray<string>;
  let lastHighSignalIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (HIGH_SIGNAL_ERROR_LINE_PATTERN.test(lines[i]!)) {
      lastHighSignalIdx = i;
      break;
    }
  }
  if (lastHighSignalIdx >= 0) {
    const prev = lastHighSignalIdx > 0 ? lines[lastHighSignalIdx - 1]! : null;
    selected =
      prev && !prev.startsWith("Cloning into ")
        ? [prev, lines[lastHighSignalIdx]!]
        : [lines[lastHighSignalIdx]!];
  } else {
    selected = lines.slice(-2);
  }

  const summary = selected.join(" ");
  if (summary.length <= MAX_FAILURE_SUMMARY_CHARS) return summary;
  return `${summary.slice(0, MAX_FAILURE_SUMMARY_CHARS - 1).trimEnd()}…`;
}

/**
 * Mints a one-time pairing credential via `t3 pair` (falling back to the headless startup log)
 * so auto-pairing still succeeds when the sandbox runs an upstream `t3` binary without
 * `T3CODE_SANDBOX_BOOTSTRAP_TOKEN` support.
 */
export function buildSandboxFallbackPairCommand(label: string): string {
  const quotedLabel = shellQuote(label);
  return [
    'export PATH="$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
    `OUT="$(t3 pair --label ${quotedLabel} 2>/dev/null || true)"`,
    'case "$OUT" in',
    '  *"Token:"*) printf "%s\\n" "$OUT" ;;',
    "  *)",
    "    sleep 1",
    `    OUT="$(t3 pair --label ${quotedLabel} 2>/dev/null || true)"`,
    '    case "$OUT" in',
    '      *"Token:"*) printf "%s\\n" "$OUT" ;;',
    "      *) cat /tmp/t3-sandbox.log 2>/dev/null || true ;;",
    "    esac",
    "    ;;",
    "esac",
  ].join("\n");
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
  lines.push(
    "export GIT_TERMINAL_PROMPT=0",
    'export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"',
  );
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
      '    DEFAULT_REF="$(git -C "$WORKSPACE_DIR" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null || true)"',
      '    if [ -z "$DEFAULT_REF" ]; then',
      '      if git -C "$WORKSPACE_DIR" rev-parse --verify refs/remotes/origin/main >/dev/null 2>&1; then',
      '        DEFAULT_REF="refs/remotes/origin/main"',
      '      elif git -C "$WORKSPACE_DIR" rev-parse --verify refs/remotes/origin/master >/dev/null 2>&1; then',
      '        DEFAULT_REF="refs/remotes/origin/master"',
      "      fi",
      "    fi",
      '    if [ -n "$DEFAULT_REF" ]; then',
      `      git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${quotedBranch} "$DEFAULT_REF" || true`,
      "    else",
      `      git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout -B ${quotedBranch} || true`,
      "    fi",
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
    'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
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
    '    npm install -g t3 >/tmp/t3-install.log 2>&1 || npm install -g --prefix "$HOME/.local" t3 >/tmp/t3-install.log 2>&1 || true',
    "  fi",
    "fi",
    "if ! command -v t3 >/dev/null 2>&1; then",
    '  echo "error: t3 CLI is not installed in the sandbox." >&2',
    "  tail -n 20 /tmp/t3-install.log >&2 2>/dev/null || true",
    "  exit 1",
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
    'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
    'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
    'mkdir -p "$WORKSPACE_DIR"',
  ];

  const hasGitAskpass = appendEnvAndGitAuthLines(lines, input.envVars);
  appendCloneLines(lines, { ...input, checkoutBranchOnExistingRepo: true });

  lines.push(
    "if ! command -v t3 >/dev/null 2>&1; then",
    "  if command -v npm >/dev/null 2>&1; then",
    '    npm install -g t3 || npm install -g --prefix "$HOME/.local" t3 || true',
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
      "  if command -v bun >/dev/null 2>&1; then",
      "    bun install",
      "  fi",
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
 * Generates a lightweight POSIX sh script to prepare a CI runner VM's workspace
 * without installing or starting `t3 serve` (used by CI Mode).
 */
export function buildCiRunnerWorkspaceInitScript(input: {
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly baseCommitSha?: string | undefined;
  readonly envVars?: ReadonlyArray<SandboxEnvEntry> | undefined;
  readonly handoff?: SandboxHandoffPayload | undefined;
  readonly installCommand?: string | undefined;
  readonly skipDependencyInstall?: boolean | undefined;
}): string {
  const lines: string[] = [
    "set -eu",
    'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/.t3/bin:/usr/local/bin:$PATH"',
    'WORKSPACE_DIR="${T3_WORKSPACE_DIR:-$HOME/workspace}"',
    'mkdir -p "$WORKSPACE_DIR"',
    'PRE_HEAD=""',
    'if [ -d "$WORKSPACE_DIR/.git" ]; then',
    '  PRE_HEAD="$(git -C "$WORKSPACE_DIR" rev-parse HEAD 2>/dev/null || true)"',
    "fi",
  ];

  const hasGitAskpass = appendEnvAndGitAuthLines(lines, input.envVars);
  if ((input.envVars?.length ?? 0) > 0) {
    lines.push(": > /tmp/t3-ci-env.sh", "chmod 600 /tmp/t3-ci-env.sh");
    for (const entry of input.envVars ?? []) {
      lines.push(
        `printf 'export %s=%s\\n' ${shellQuote(entry.name)} ${shellQuote(shellQuote(entry.value))} >> /tmp/t3-ci-env.sh`,
      );
    }
  }
  appendCloneLines(lines, {
    repoUrl: input.repoUrl,
    branch: input.branch,
    checkoutBranchOnExistingRepo: input.handoff === undefined,
  });

  if (input.handoff) {
    appendHandoffApplyLines(lines, input.handoff);
  }

  lines.push(
    'if [ ! -d "$WORKSPACE_DIR/.git" ]; then',
    '  git -C "$WORKSPACE_DIR" init --quiet',
    "fi",
  );

  // Align the cloned/fetched workspace with the local worktree's exact base commit when present on origin.
  const baseCommitSha = input.baseCommitSha?.trim() || undefined;
  if (baseCommitSha && input.handoff === undefined) {
    const checkoutBranch = input.branch?.trim() || "t3-ci";
    lines.push(
      `if git -C "$WORKSPACE_DIR" cat-file -e ${shellQuote(`${baseCommitSha}^{commit}`)} 2>/dev/null; then`,
      `  git -C "$WORKSPACE_DIR" -c core.hooksPath=/dev/null checkout --force -B ${shellQuote(checkoutBranch)} ${shellQuote(baseCommitSha)} || true`,
      "fi",
    );
  }

  lines.push('cd "$WORKSPACE_DIR"', "NEED_INSTALL=0");
  if (input.skipDependencyInstall) {
    lines.push(
      'if [ ! -d "node_modules" ]; then',
      "  NEED_INSTALL=1",
      'elif [ -n "$PRE_HEAD" ]; then',
      '  POST_HEAD="$(git rev-parse HEAD 2>/dev/null || true)"',
      '  if [ -n "$POST_HEAD" ] && [ "$PRE_HEAD" != "$POST_HEAD" ]; then',
      "    if git diff --name-only \"$PRE_HEAD\" \"$POST_HEAD\" -- '*package.json' '*bun.lock*' '*pnpm-lock.yaml' '*yarn.lock' '*package-lock.json' 2>/dev/null | grep -q .; then",
      "      NEED_INSTALL=1",
      "    fi",
      "  fi",
      "fi",
    );
  } else {
    lines.push('if [ ! -d "node_modules" ]; then NEED_INSTALL=1; fi');
  }

  lines.push('if [ "$NEED_INSTALL" = "1" ]; then');
  if (input.installCommand) {
    lines.push(`  ${input.installCommand}`);
  } else {
    lines.push(
      '  if [ -f "bun.lock" ] || [ -f "bun.lockb" ]; then',
      "    command -v bun >/dev/null 2>&1 && bun install || true",
      '  elif [ -f "pnpm-lock.yaml" ]; then',
      "    corepack enable >/dev/null 2>&1 || true",
      "    if command -v vp >/dev/null 2>&1; then",
      "      vp i",
      "    elif command -v pnpm >/dev/null 2>&1; then",
      "      pnpm install --frozen-lockfile || pnpm install",
      "    fi",
      '  elif [ -f "yarn.lock" ]; then',
      "    corepack enable >/dev/null 2>&1 || true",
      "    command -v yarn >/dev/null 2>&1 && (yarn install --frozen-lockfile || yarn install) || true",
      '  elif [ -f "package-lock.json" ]; then',
      "    command -v npm >/dev/null 2>&1 && (npm ci || npm install) || true",
      '  elif [ -f "package.json" ]; then',
      "    command -v npm >/dev/null 2>&1 && npm install || true",
      "  fi",
    );
  }
  lines.push("fi");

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
    readonly checkBootstrapFailure?: (() => Effect.Effect<string | null>) | undefined;
    readonly readTimeoutDetail?: (() => Effect.Effect<string | null>) | undefined;
    readonly mintFallbackBootstrapToken?: (() => Effect.Effect<string | null>) | undefined;
  }): Effect.fn.Return<SandboxPairingResult, never, HttpClient.HttpClient> {
    if (!URL.canParse(input.endpointUrl)) {
      return {
        environmentId: null,
        sessionToken: null,
        failureDetail: "Sandbox returned an invalid endpoint URL.",
      };
    }

    const http = yield* HttpClient.HttpClient;
    const parsedEndpoint = new URL(input.endpointUrl);
    const host = parsedEndpoint.host;
    const wellKnownUrl = buildSandboxEndpointUrl(input.endpointUrl, SANDBOX_WELL_KNOWN_PATH);
    const tokenExchangeUrl = buildSandboxEndpointUrl(
      input.endpointUrl,
      SANDBOX_TOKEN_EXCHANGE_PATH,
    );
    const timeoutMs = Duration.toMillis(
      input.timeout !== undefined ? Duration.fromInputUnsafe(input.timeout) : DEFAULT_PAIR_TIMEOUT,
    );
    const pollInterval =
      input.pollInterval !== undefined
        ? Duration.fromInputUnsafe(input.pollInterval)
        : DEFAULT_PAIR_POLL_INTERVAL;
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;

    let environmentId: EnvironmentId | null = null;
    let lastProbeStatus: string | null = null;
    let attempt = 0;

    while (environmentId === null) {
      const probeReq = HttpClientRequest.get(wellKnownUrl).pipe(HttpClientRequest.acceptJson);
      const probeResult = yield* http.execute(probeReq).pipe(
        Effect.timeout(PER_PROBE_TIMEOUT),
        Effect.flatMap((response) => {
          if (response.status < 200 || response.status >= 300) {
            return Effect.succeed({
              _tag: "retry" as const,
              reason: `HTTP ${response.status}`,
            });
          }
          return HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)(response).pipe(
            Effect.map((descriptor) => ({
              _tag: "ready" as const,
              environmentId: descriptor.environmentId,
            })),
            Effect.orElseSucceed(() => ({
              _tag: "retry" as const,
              reason: "unexpected environment descriptor",
            })),
          );
        }),
        Effect.orElseSucceed(() => ({
          _tag: "retry" as const,
          reason: "unreachable",
        })),
      );
      if (probeResult._tag === "ready") {
        environmentId = probeResult.environmentId;
        break;
      }
      lastProbeStatus = probeResult.reason;

      if (input.checkBootstrapFailure && attempt % 2 === 0) {
        const failureDetail = yield* input.checkBootstrapFailure();
        if (failureDetail !== null) {
          yield* Effect.logWarning("Sandbox bootstrap failed before auto-pairing.", {
            host,
            failureDetail,
          });
          return { environmentId: null, sessionToken: null, failureDetail };
        }
      }

      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) {
        const bootstrapFailure = input.checkBootstrapFailure
          ? yield* input.checkBootstrapFailure()
          : null;
        if (bootstrapFailure !== null) {
          yield* Effect.logWarning("Sandbox bootstrap failed before auto-pairing.", {
            host,
            failureDetail: bootstrapFailure,
          });
          return { environmentId: null, sessionToken: null, failureDetail: bootstrapFailure };
        }
        const logDetail = input.readTimeoutDetail ? yield* input.readTimeoutDetail() : null;
        const baseDetail = parsedEndpoint.searchParams.has("_token")
          ? `Sandbox host ${host} requires interactive proxy token auth (${lastProbeStatus ?? "timed out"}).`
          : `Timed out waiting for t3 server on ${host}${lastProbeStatus ? ` (${lastProbeStatus})` : ""}.`;
        const failureDetail = logDetail ? `${baseDetail} ${logDetail}` : baseDetail;
        yield* Effect.logWarning("Sandbox readiness probe timed out before auto-pairing.", {
          host,
          lastProbeStatus,
        });
        return { environmentId: null, sessionToken: null, failureDetail };
      }
      attempt += 1;
      yield* Effect.sleep(pollInterval);
    }

    const exchangeToken = (subjectToken: string) => {
      const exchangeReq = HttpClientRequest.post(tokenExchangeUrl).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyUrlParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
          client_label: input.label,
        }),
      );
      return http.execute(exchangeReq).pipe(
        Effect.timeout(PER_PROBE_TIMEOUT),
        Effect.flatMap((response) => {
          if (response.status < 200 || response.status >= 300) {
            return Effect.succeed({ _tag: "failed" as const, status: response.status });
          }
          return HttpClientResponse.schemaBodyJson(AuthAccessTokenResult)(response).pipe(
            Effect.map((result) => ({ _tag: "ok" as const, accessToken: result.access_token })),
            Effect.orElseSucceed(() => ({ _tag: "failed" as const, status: response.status })),
          );
        }),
        Effect.orElseSucceed(() => ({ _tag: "failed" as const, status: null as number | null })),
      );
    };

    let exchanged = yield* exchangeToken(input.bootstrapToken);
    if (exchanged._tag === "failed" && input.mintFallbackBootstrapToken) {
      const fallbackToken = yield* input.mintFallbackBootstrapToken();
      if (fallbackToken && fallbackToken !== input.bootstrapToken) {
        exchanged = yield* exchangeToken(fallbackToken);
      }
    }

    if (exchanged._tag === "failed") {
      const failureDetail =
        exchanged.status !== null
          ? `Sandbox bootstrap token exchange failed (HTTP ${exchanged.status}).`
          : "Sandbox bootstrap token exchange failed.";
      yield* Effect.logWarning("Sandbox bootstrap token exchange did not succeed.", {
        environmentId,
        host,
        status: exchanged.status,
      });
      return { environmentId, sessionToken: null, failureDetail };
    }

    return {
      environmentId,
      sessionToken: exchanged.accessToken,
    };
  },
);
