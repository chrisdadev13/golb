import type { SandboxEnvEntry, SandboxIngressMode } from "@t3tools/contracts";

import { buildSandboxTunnelBootstrapSnippet } from "./sandboxTunnel.ts";

export const T3_SANDBOX_PORT = 3773;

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

/**
 * Generates a self-contained POSIX sh script executed inside a cloud sandbox VM to:
 * 1. Reuse a pre-baked `t3` binary from a snapshot when present, or install `t3` if absent.
 * 2. Clone/checkout the requested repository and branch into `/workspace` (idempotent on resume).
 * 3. Start headless `t3 serve` listening on `T3_SANDBOX_PORT` in the background.
 */
export function buildSandboxBootstrapScript(input: {
  readonly t3Port: number;
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly envVars?: ReadonlyArray<SandboxEnvEntry> | undefined;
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

  for (const entry of input.envVars ?? []) {
    lines.push(`export ${entry.name}=${shellQuote(entry.value)}`);
  }

  if (input.repoUrl) {
    lines.push(
      `REPO_URL=${shellQuote(input.repoUrl)}`,
      'if [ ! -d "$WORKSPACE_DIR/.git" ]; then',
      input.branch
        ? `  git clone --branch ${shellQuote(input.branch)} --single-branch "$REPO_URL" "$WORKSPACE_DIR" || (git clone "$REPO_URL" "$WORKSPACE_DIR" && git -C "$WORKSPACE_DIR" checkout -B ${shellQuote(input.branch)})`
        : '  git clone "$REPO_URL" "$WORKSPACE_DIR"',
      "else",
      '  git -C "$WORKSPACE_DIR" fetch --all --prune || true',
      "fi",
    );
  }

  lines.push(
    "if ! command -v t3 >/dev/null 2>&1; then",
    "  if command -v npm >/dev/null 2>&1; then",
    "    npm install -g t3 >/tmp/t3-install.log 2>&1 || true",
    "  fi",
    "fi",
    "if command -v t3 >/dev/null 2>&1; then",
    '  if ! curl -fsS "http://127.0.0.1:${T3_PORT}/api/health" >/dev/null 2>&1; then',
    '    cd "$WORKSPACE_DIR"',
    ingressMode === "tunnel"
      ? `    nohup t3 serve --port "$T3_PORT" --host ${bindHost} --no-browser >/tmp/t3-sandbox.log 2>&1 </dev/null &`
      : `    T3CODE_LAN=true nohup t3 serve --port "$T3_PORT" --host ${bindHost} --no-browser >/tmp/t3-sandbox.log 2>&1 </dev/null &`,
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
