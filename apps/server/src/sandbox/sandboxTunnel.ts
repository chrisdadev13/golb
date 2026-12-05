import type { SandboxIngressMode } from "@t3tools/contracts";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export interface SandboxTunnelBootstrapOptions {
  readonly t3Port: number;
  /**
   * Optional pre-provisioned Cloudflare tunnel connector token (`TUNNEL_TOKEN`).
   * When omitted, the snippet checks `$T3_SANDBOX_TUNNEL_TOKEN` at runtime, then
   * tries `t3 up --connect --no-lan`, and finally falls back to a quick `cloudflared`
   * tunnel targeting `127.0.0.1:${t3Port}`.
   */
  readonly tunnelToken?: string | undefined;
  /** Enforce post-quantum TLS handshake with Cloudflare edge (default true, matching T3 Connect). */
  readonly postQuantum?: boolean | undefined;
  /** Optional `cloudflared` binary override (defaults to `cloudflared` on PATH). */
  readonly cloudflaredBin?: string | undefined;
}

export function resolveSandboxIngressMode(
  specIngressMode?: SandboxIngressMode,
  providerDefault?: SandboxIngressMode,
): SandboxIngressMode {
  return specIngressMode ?? providerDefault ?? "direct";
}

/**
 * Emits an idempotent POSIX sh tunnel snippet for private sandboxes without a public HTTPS port.
 * Always forwards loopback `http://127.0.0.1:${t3Port}` only (never caller-supplied origins).
 */
export function buildSandboxTunnelBootstrapSnippet(options: SandboxTunnelBootstrapOptions): string {
  const cloudflaredBin = options.cloudflaredBin?.trim() || "cloudflared";
  const postQuantum = options.postQuantum ?? true;
  const lines: string[] = [
    "# --- T3 Connect tunnel ingress fallback (loopback-only upstream) ---",
    'T3_TUNNEL_PID_FILE="/tmp/t3-sandbox-tunnel.pid"',
    'T3_TUNNEL_LOG_FILE="/tmp/t3-sandbox-tunnel.log"',
    `T3_TUNNEL_ORIGIN="http://127.0.0.1:${options.t3Port}"`,
    `T3_CLOUDFLARED_BIN=${shellQuote(cloudflaredBin)}`,
    "T3_TUNNEL_RUNNING=0",
    'if [ -f "$T3_TUNNEL_PID_FILE" ]; then',
    '  T3_TUNNEL_PID="$(cat "$T3_TUNNEL_PID_FILE" 2>/dev/null || true)"',
    '  if [ -n "$T3_TUNNEL_PID" ] && kill -0 "$T3_TUNNEL_PID" 2>/dev/null; then',
    "    T3_TUNNEL_RUNNING=1",
    "  fi",
    "fi",
  ];

  if (options.tunnelToken) {
    lines.push(`T3_SANDBOX_TUNNEL_TOKEN=${shellQuote(options.tunnelToken)}`);
  }

  lines.push(
    'if [ "$T3_TUNNEL_RUNNING" -eq 0 ]; then',
    '  if [ -n "${T3_SANDBOX_TUNNEL_TOKEN:-}" ] && command -v "$T3_CLOUDFLARED_BIN" >/dev/null 2>&1; then',
    `    TUNNEL_TOKEN="$T3_SANDBOX_TUNNEL_TOKEN" ${postQuantum ? 'TUNNEL_POST_QUANTUM="${TUNNEL_POST_QUANTUM:-true}" ' : ""}nohup "$T3_CLOUDFLARED_BIN" tunnel --no-autoupdate --loglevel info --metrics 127.0.0.1:0 run >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &`,
    '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
    '  elif command -v t3 >/dev/null 2>&1 && [ "${T3_SANDBOX_USE_T3_UP:-1}" != "0" ]; then',
    '    nohup t3 up --connect --no-lan >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &',
    '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
    '  elif command -v "$T3_CLOUDFLARED_BIN" >/dev/null 2>&1; then',
    `    ${postQuantum ? 'TUNNEL_POST_QUANTUM="${TUNNEL_POST_QUANTUM:-true}" ' : ""}nohup "$T3_CLOUDFLARED_BIN" tunnel --no-autoupdate --loglevel info --url "$T3_TUNNEL_ORIGIN" >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &`,
    '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
    "  fi",
    "fi",
  );

  return lines.join("\n");
}
