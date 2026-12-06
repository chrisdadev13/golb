import {
  DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
  DEFAULT_SANDBOX_SPEC,
  type IsoDateTime,
  type ManagedSandbox,
  resolveSandboxSpec,
  type SandboxCreateInput,
  type SandboxCreateResult,
  type SandboxDestroyResult,
  type SandboxEnvEntry,
  SandboxError,
  type SandboxId,
  type SandboxIngressMode,
  type SandboxListResult,
  type SandboxPauseResult,
  type SandboxProviderId,
  type SandboxReconcileInput,
  type SandboxReconcileResult,
  type SandboxResumeResult,
  type SandboxSnapshotResult,
  type SandboxTestProviderResult,
} from "@t3tools/contracts";
import type {
  RelaySandboxProviderRecord,
  RelaySandboxProviderUpsertRequest,
} from "@t3tools/contracts/relay";
import { cloneUrlForProtocol, withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

import {
  buildRelaySandboxDriver,
  RELAY_SANDBOX_T3_PORT,
  validatePublicHttpsBaseUrl,
} from "./RelaySandboxDrivers.ts";
import * as RelaySandboxStore from "./RelaySandboxStore.ts";
import * as SandboxSecretCipher from "./SandboxSecretCipher.ts";

export class RelaySandboxControlPlaneError extends Schema.TaggedError<RelaySandboxControlPlaneError>()(
  "RelaySandboxControlPlaneError",
  {
    category: Schema.Literals([
      "bad_request",
      "not_found",
      "concurrency_limit",
      "upstream",
      "unavailable",
      "internal",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function normalizeRelayRepoUrl(repoUrl: string | undefined): string | undefined {
  if (!repoUrl) return undefined;
  const trimmed = repoUrl.trim();
  if (trimmed.length === 0) return undefined;
  const cleaned = withoutRemoteUrlCredentials(trimmed);
  return cloneUrlForProtocol(cleaned, "https") ?? cleaned;
}

/**
 * Worker-safe POSIX sh bootstrap script executed inside a relay-provisioned sandbox VM.
 * Mirrors `apps/server/src/sandbox/sandboxBootstrap.ts` + tunnel fallback without Node deps.
 */
export function buildRelaySandboxBootstrapScript(input: {
  readonly t3Port: number;
  readonly repoUrl?: string | undefined;
  readonly branch?: string | undefined;
  readonly checkoutBranchOnExistingRepo?: boolean | undefined;
  readonly envVars?: ReadonlyArray<SandboxEnvEntry> | undefined;
  readonly ingressMode?: SandboxIngressMode | undefined;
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
  let hasGithubToken = false;
  for (const entry of input.envVars ?? []) {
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
  const repoUrl = normalizeRelayRepoUrl(input.repoUrl);
  if (repoUrl) {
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
      'T3_TUNNEL_PID_FILE="/tmp/t3-sandbox-tunnel.pid"',
      'T3_TUNNEL_LOG_FILE="/tmp/t3-sandbox-tunnel.log"',
      `T3_TUNNEL_ORIGIN="http://127.0.0.1:${input.t3Port}"`,
      "T3_TUNNEL_RUNNING=0",
      'if [ -f "$T3_TUNNEL_PID_FILE" ]; then',
      '  T3_TUNNEL_PID="$(cat "$T3_TUNNEL_PID_FILE" 2>/dev/null || true)"',
      '  if [ -n "$T3_TUNNEL_PID" ] && kill -0 "$T3_TUNNEL_PID" 2>/dev/null; then',
      "    T3_TUNNEL_RUNNING=1",
      "  fi",
      "fi",
      'if [ "$T3_TUNNEL_RUNNING" -eq 0 ]; then',
      '  if [ -n "${T3_SANDBOX_TUNNEL_TOKEN:-}" ] && command -v cloudflared >/dev/null 2>&1; then',
      '    TUNNEL_TOKEN="$T3_SANDBOX_TUNNEL_TOKEN" TUNNEL_POST_QUANTUM="${TUNNEL_POST_QUANTUM:-true}" nohup cloudflared tunnel --no-autoupdate --loglevel info --metrics 127.0.0.1:0 run >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &',
      '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
      "  elif command -v t3 >/dev/null 2>&1; then",
      '    nohup t3 up --connect --no-lan >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &',
      '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
      "  elif command -v cloudflared >/dev/null 2>&1; then",
      '    TUNNEL_POST_QUANTUM="${TUNNEL_POST_QUANTUM:-true}" nohup cloudflared tunnel --no-autoupdate --loglevel info --url "$T3_TUNNEL_ORIGIN" >"$T3_TUNNEL_LOG_FILE" 2>&1 </dev/null &',
      '    echo "$!" >"$T3_TUNNEL_PID_FILE"',
      "  fi",
      "fi",
    );
  }
  return lines.join("\n");
}

function isCountedActive(status: ManagedSandbox["status"]): boolean {
  return status === "creating" || status === "running";
}

function mapSandboxError(error: SandboxError): RelaySandboxControlPlaneError {
  switch (error.code) {
    case "provider_not_found":
    case "sandbox_not_found":
      return new RelaySandboxControlPlaneError({ category: "not_found", detail: error.detail });
    case "concurrency_limit":
      return new RelaySandboxControlPlaneError({
        category: "concurrency_limit",
        detail: error.detail,
      });
    case "missing_credentials":
    case "invalid_state":
    case "unsupported":
      return new RelaySandboxControlPlaneError({ category: "bad_request", detail: error.detail });
    case "provider_request_failed":
    case "bootstrap_failed":
      return new RelaySandboxControlPlaneError({ category: "upstream", detail: error.detail });
  }
}

function mapCipherError(
  error:
    | SandboxSecretCipher.SandboxSecretCipherNotConfigured
    | SandboxSecretCipher.SandboxSecretCipherError,
): RelaySandboxControlPlaneError {
  return error._tag === "SandboxSecretCipherNotConfigured"
    ? new RelaySandboxControlPlaneError({ category: "unavailable", detail: error.message })
    : new RelaySandboxControlPlaneError({ category: "internal", detail: error.message });
}

function mapStoreError(
  error: RelaySandboxStore.RelaySandboxStoreError,
): RelaySandboxControlPlaneError {
  return new RelaySandboxControlPlaneError({ category: "internal", detail: error.message });
}

export class RelaySandboxControlPlane extends Context.Service<
  RelaySandboxControlPlane,
  {
    readonly listProviders: (
      userId: string,
    ) => Effect.Effect<ReadonlyArray<RelaySandboxProviderRecord>, RelaySandboxControlPlaneError>;
    readonly upsertProvider: (
      userId: string,
      input: RelaySandboxProviderUpsertRequest,
    ) => Effect.Effect<RelaySandboxProviderRecord, RelaySandboxControlPlaneError>;
    readonly deleteProvider: (
      userId: string,
      providerId: SandboxProviderId,
    ) => Effect.Effect<boolean, RelaySandboxControlPlaneError>;
    readonly testProvider: (
      userId: string,
      providerId: SandboxProviderId,
    ) => Effect.Effect<SandboxTestProviderResult, RelaySandboxControlPlaneError>;
    readonly listSandboxes: (
      userId: string,
      input?: { readonly includeDestroyed?: boolean | undefined },
    ) => Effect.Effect<SandboxListResult, RelaySandboxControlPlaneError>;
    readonly createSandbox: (
      userId: string,
      input: SandboxCreateInput,
    ) => Effect.Effect<SandboxCreateResult, RelaySandboxControlPlaneError>;
    readonly pauseSandbox: (
      userId: string,
      sandboxId: SandboxId,
    ) => Effect.Effect<SandboxPauseResult, RelaySandboxControlPlaneError>;
    readonly resumeSandbox: (
      userId: string,
      sandboxId: SandboxId,
    ) => Effect.Effect<SandboxResumeResult, RelaySandboxControlPlaneError>;
    readonly snapshotSandbox: (
      userId: string,
      sandboxId: SandboxId,
      name?: string,
    ) => Effect.Effect<SandboxSnapshotResult, RelaySandboxControlPlaneError>;
    readonly destroySandbox: (
      userId: string,
      sandboxId: SandboxId,
      force?: boolean,
    ) => Effect.Effect<SandboxDestroyResult, RelaySandboxControlPlaneError>;
    readonly reconcileSandboxes: (
      userId: string,
      input?: SandboxReconcileInput,
    ) => Effect.Effect<SandboxReconcileResult, RelaySandboxControlPlaneError>;
  }
>()("t3code-relay/sandboxes/RelaySandboxControlPlane") {}

const make = Effect.gen(function* () {
  const store = yield* RelaySandboxStore.RelaySandboxStore;
  const cipher = yield* SandboxSecretCipher.SandboxSecretCipher;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;

  const nowIso = Effect.map(DateTime.now, (now) => DateTime.formatIso(now) as IsoDateTime);

  const resolveProvider = Effect.fnUntraced(function* (
    userId: string,
    requestedProviderId?: SandboxProviderId,
  ) {
    if (requestedProviderId) {
      const found = yield* store
        .getProvider(userId, requestedProviderId)
        .pipe(Effect.mapError(mapStoreError));
      if (Option.isNone(found)) {
        return yield* new RelaySandboxControlPlaneError({
          category: "not_found",
          detail: `Sandbox provider "${requestedProviderId}" was not found.`,
        });
      }
      return found.value;
    }
    const providers = yield* store.listProviders(userId).pipe(Effect.mapError(mapStoreError));
    const chosen = providers.find((entry) => entry.isDefault) ?? providers[0];
    if (!chosen) {
      return yield* new RelaySandboxControlPlaneError({
        category: "not_found",
        detail: "No cloud sandbox provider is configured for this account.",
      });
    }
    return chosen;
  });

  const requireSandbox = Effect.fnUntraced(function* (userId: string, sandboxId: SandboxId) {
    const found = yield* store.getSandbox(userId, sandboxId).pipe(Effect.mapError(mapStoreError));
    if (Option.isNone(found)) {
      return yield* new RelaySandboxControlPlaneError({
        category: "not_found",
        detail: `Cloud sandbox "${sandboxId}" was not found.`,
      });
    }
    return found.value;
  });

  const buildDriverForProvider = Effect.fnUntraced(function* (
    provider: RelaySandboxStore.StoredRelaySandboxProvider,
    operation: SandboxError["operation"],
  ) {
    const secret = yield* cipher
      .decrypt({
        userId: provider.userId,
        providerId: provider.providerId,
        ciphertext: provider.encryptedSecret,
      })
      .pipe(Effect.mapError(mapCipherError));
    return yield* buildRelaySandboxDriver({ http, provider, secret, operation }).pipe(
      Effect.mapError(mapSandboxError),
    );
  });

  const listProviders = Effect.fn("RelaySandboxControlPlane.listProviders")(function* (
    userId: string,
  ) {
    const stored = yield* store.listProviders(userId).pipe(Effect.mapError(mapStoreError));
    return stored.map(RelaySandboxStore.toPublicProviderRecord);
  });

  const upsertProvider = Effect.fn("RelaySandboxControlPlane.upsertProvider")(function* (
    userId: string,
    input: RelaySandboxProviderUpsertRequest,
  ) {
    if (input.apiBaseUrl) {
      yield* validatePublicHttpsBaseUrl(input.apiBaseUrl, "test").pipe(
        Effect.mapError(mapSandboxError),
      );
    }
    const existing = yield* store
      .getProvider(userId, input.id)
      .pipe(Effect.mapError(mapStoreError));
    const encryptedSecret = input.secret
      ? yield* cipher
          .encrypt({ userId, providerId: input.id, plaintext: input.secret })
          .pipe(Effect.mapError(mapCipherError))
      : Option.isSome(existing)
        ? existing.value.encryptedSecret
        : yield* new RelaySandboxControlPlaneError({
            category: "bad_request",
            detail: "An API key or token is required when adding a new cloud sandbox provider.",
          });

    const existingList = yield* store.listProviders(userId).pipe(Effect.mapError(mapStoreError));
    const now = yield* nowIso;
    const isDefault =
      input.isDefault ??
      (Option.isSome(existing) ? existing.value.isDefault : existingList.length === 0);

    const record: RelaySandboxStore.StoredRelaySandboxProvider = {
      userId,
      providerId: input.id,
      kind: input.kind,
      label: input.label,
      encryptedSecret,
      isDefault,
      config: {
        ...(input.defaultRegion ? { defaultRegion: input.defaultRegion } : {}),
        ...(input.defaultSnapshotId ? { defaultSnapshotId: input.defaultSnapshotId } : {}),
        ...(input.defaultIngressMode ? { defaultIngressMode: input.defaultIngressMode } : {}),
        defaultSpec: input.defaultSpec ?? DEFAULT_SANDBOX_SPEC,
        maxConcurrentSandboxes: input.maxConcurrentSandboxes ?? 5,
        defaultIdleSleepMinutes: input.defaultIdleSleepMinutes ?? 15,
        maxLifetimeMinutes: input.maxLifetimeMinutes ?? DEFAULT_SANDBOX_MAX_LIFETIME_MINUTES,
        ...(input.teamId ? { teamId: input.teamId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.apiBaseUrl ? { apiBaseUrl: input.apiBaseUrl } : {}),
        ...(input.defaultEnvironment ? { defaultEnvironment: input.defaultEnvironment } : {}),
      },
      createdAt: Option.isSome(existing) ? existing.value.createdAt : now,
      updatedAt: now,
    };

    yield* store.upsertProvider(record).pipe(Effect.mapError(mapStoreError));
    return RelaySandboxStore.toPublicProviderRecord(record);
  });

  const deleteProvider = Effect.fn("RelaySandboxControlPlane.deleteProvider")(function* (
    userId: string,
    providerId: SandboxProviderId,
  ) {
    return yield* store.deleteProvider(userId, providerId).pipe(Effect.mapError(mapStoreError));
  });

  const testProvider = Effect.fn("RelaySandboxControlPlane.testProvider")(function* (
    userId: string,
    providerId: SandboxProviderId,
  ) {
    const provider = yield* resolveProvider(userId, providerId);
    const driver = yield* buildDriverForProvider(provider, "test");
    const result = yield* driver.test().pipe(Effect.mapError(mapSandboxError));
    return {
      ok: result.ok,
      providerKind: provider.kind,
      accountLabel: result.accountLabel,
      detail: result.detail,
    };
  });

  const listSandboxes = Effect.fn("RelaySandboxControlPlane.listSandboxes")(function* (
    userId: string,
    input?: { readonly includeDestroyed?: boolean | undefined },
  ) {
    const sandboxes = yield* store
      .listSandboxes(userId, { includeDestroyed: input?.includeDestroyed })
      .pipe(Effect.mapError(mapStoreError));
    return { sandboxes: [...sandboxes] };
  });

  const createSandbox = Effect.fn("RelaySandboxControlPlane.createSandbox")(function* (
    userId: string,
    input: SandboxCreateInput,
  ) {
    const provider = yield* resolveProvider(userId, input.providerId);
    const existing = yield* store
      .listSandboxes(userId, { providerId: provider.providerId })
      .pipe(Effect.mapError(mapStoreError));
    const activeCount = existing.filter((entry) => isCountedActive(entry.status)).length;
    if (activeCount >= provider.config.maxConcurrentSandboxes) {
      return yield* new RelaySandboxControlPlaneError({
        category: "concurrency_limit",
        detail: `Provider "${provider.label}" is at its limit of ${provider.config.maxConcurrentSandboxes} active cloud machines. Pause or destroy one first.`,
      });
    }

    const resolvedSpec = resolveSandboxSpec(input.spec, {
      spec: provider.config.defaultSpec,
      ...(provider.config.defaultRegion ? { region: provider.config.defaultRegion } : {}),
      ...(provider.config.defaultSnapshotId
        ? { snapshotId: provider.config.defaultSnapshotId }
        : {}),
      ...(provider.config.defaultIngressMode
        ? { ingressMode: provider.config.defaultIngressMode }
        : {}),
      idleSleepMinutes: provider.config.defaultIdleSleepMinutes,
      maxLifetimeMinutes: provider.config.maxLifetimeMinutes,
    });

    const rawId = (yield* random.uuidV4()).replaceAll("-", "");
    const sandboxId = `sb-${rawId.slice(0, 16)}` as SandboxId;
    const createdAt = yield* nowIso;
    const effectiveRepoUrl = normalizeRelayRepoUrl(input.repoUrl);
    const initialRecord: ManagedSandbox = {
      sandboxId,
      providerId: provider.providerId,
      providerKind: provider.kind,
      providerLabel: provider.label,
      externalId: null,
      environmentId: null,
      projectId: input.projectId ?? null,
      projectTitle: input.projectTitle ?? null,
      repoUrl: effectiveRepoUrl ?? null,
      branch: input.branch ?? null,
      threadId: input.threadId ?? null,
      status: "creating",
      endpointUrl: null,
      spec: {
        preset: resolvedSpec.preset,
        vcpus: resolvedSpec.vcpus,
        memoryMb: resolvedSpec.memoryMb,
        diskGb: resolvedSpec.diskGb,
        ...(resolvedSpec.region ? { region: resolvedSpec.region } : {}),
        ...(resolvedSpec.snapshotId ? { snapshotId: resolvedSpec.snapshotId } : {}),
        persistent: resolvedSpec.persistent,
        idleSleepMinutes: resolvedSpec.idleSleepMinutes,
        maxLifetimeMinutes: resolvedSpec.maxLifetimeMinutes,
        destroyOnSettle: resolvedSpec.destroyOnSettle,
        ...(resolvedSpec.ingressMode === "tunnel" ? { ingressMode: "tunnel" as const } : {}),
        ...(resolvedSpec.envVars.length > 0 ? { envVars: [...resolvedSpec.envVars] } : {}),
      },
      snapshotId: resolvedSpec.snapshotId ?? null,
      errorMessage: null,
      createdAt,
      updatedAt: createdAt,
      lastActiveAt: null,
    };

    yield* store.upsertSandbox(userId, initialRecord).pipe(Effect.mapError(mapStoreError));

    const driver = yield* buildDriverForProvider(provider, "create");
    const bootstrapScript = buildRelaySandboxBootstrapScript({
      t3Port: RELAY_SANDBOX_T3_PORT,
      repoUrl: effectiveRepoUrl,
      branch: input.branch,
      checkoutBranchOnExistingRepo: true,
      envVars: resolvedSpec.envVars,
      ingressMode: resolvedSpec.ingressMode,
    });
    const label =
      input.label ?? input.projectTitle ?? `${provider.label} (${sandboxId.slice(0, 9)})`;

    const created = yield* driver
      .create({
        sandboxId,
        label,
        spec: resolvedSpec,
        t3Port: RELAY_SANDBOX_T3_PORT,
        bootstrapScript,
      })
      .pipe(
        Effect.mapError(mapSandboxError),
        Effect.tapError((error) =>
          nowIso.pipe(
            Effect.flatMap((failedAt) =>
              store.upsertSandbox(userId, {
                ...initialRecord,
                status: "error",
                errorMessage: error.detail,
                updatedAt: failedAt,
              }),
            ),
            Effect.ignore,
          ),
        ),
      );

    const updatedAt = yield* nowIso;
    const finalized: ManagedSandbox = {
      ...initialRecord,
      externalId: created.externalId,
      status: created.status,
      endpointUrl: created.endpointUrl,
      snapshotId: created.snapshotId ?? initialRecord.snapshotId,
      errorMessage: null,
      updatedAt,
      lastActiveAt: created.status === "running" ? updatedAt : null,
    };
    yield* store.upsertSandbox(userId, finalized).pipe(Effect.mapError(mapStoreError));
    return { sandbox: finalized, connection: null };
  });

  const pauseSandbox = Effect.fn("RelaySandboxControlPlane.pauseSandbox")(function* (
    userId: string,
    sandboxId: SandboxId,
  ) {
    const existing = yield* requireSandbox(userId, sandboxId);
    if (!existing.externalId) {
      return yield* new RelaySandboxControlPlaneError({
        category: "bad_request",
        detail: `Cloud sandbox "${sandboxId}" has no provider instance to pause.`,
      });
    }
    const provider = yield* resolveProvider(userId, existing.providerId);
    const driver = yield* buildDriverForProvider(provider, "pause");
    const paused = yield* driver.pause(existing.externalId).pipe(Effect.mapError(mapSandboxError));
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      status: paused.status,
      endpointUrl: paused.endpointUrl ?? existing.endpointUrl,
      snapshotId: paused.snapshotId ?? existing.snapshotId,
      errorMessage: null,
      updatedAt,
    };
    yield* store.upsertSandbox(userId, next).pipe(Effect.mapError(mapStoreError));
    return { sandbox: next };
  });

  const resumeSandbox = Effect.fn("RelaySandboxControlPlane.resumeSandbox")(function* (
    userId: string,
    sandboxId: SandboxId,
  ) {
    const existing = yield* requireSandbox(userId, sandboxId);
    if (!existing.externalId) {
      return yield* new RelaySandboxControlPlaneError({
        category: "bad_request",
        detail: `Cloud sandbox "${sandboxId}" has no provider instance to resume.`,
      });
    }
    const provider = yield* resolveProvider(userId, existing.providerId);
    const providerSandboxes = yield* store
      .listSandboxes(userId, { providerId: provider.providerId })
      .pipe(Effect.mapError(mapStoreError));
    const activeCount = providerSandboxes.filter(
      (entry) => entry.sandboxId !== existing.sandboxId && isCountedActive(entry.status),
    ).length;
    if (activeCount >= provider.config.maxConcurrentSandboxes) {
      return yield* new RelaySandboxControlPlaneError({
        category: "concurrency_limit",
        detail: `Provider "${provider.label}" is at its limit of ${provider.config.maxConcurrentSandboxes} active cloud machines.`,
      });
    }

    const driver = yield* buildDriverForProvider(provider, "resume");
    const bootstrapScript = buildRelaySandboxBootstrapScript({
      t3Port: RELAY_SANDBOX_T3_PORT,
      repoUrl: existing.repoUrl ?? undefined,
      branch: existing.branch ?? undefined,
      envVars: existing.spec.envVars,
      ingressMode: existing.spec.ingressMode ?? provider.config.defaultIngressMode,
    });
    const resumed = yield* driver
      .resume(existing.externalId, {
        t3Port: RELAY_SANDBOX_T3_PORT,
        bootstrapScript,
        maxLifetimeMinutes: existing.spec.maxLifetimeMinutes ?? provider.config.maxLifetimeMinutes,
      })
      .pipe(Effect.mapError(mapSandboxError));
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      externalId: resumed.externalId,
      status: resumed.status,
      endpointUrl: resumed.endpointUrl ?? existing.endpointUrl,
      snapshotId: resumed.snapshotId ?? existing.snapshotId,
      errorMessage: null,
      updatedAt,
      lastActiveAt: updatedAt,
    };
    yield* store.upsertSandbox(userId, next).pipe(Effect.mapError(mapStoreError));
    return { sandbox: next, connection: null };
  });

  const snapshotSandbox = Effect.fn("RelaySandboxControlPlane.snapshotSandbox")(function* (
    userId: string,
    sandboxId: SandboxId,
    name?: string,
  ) {
    const existing = yield* requireSandbox(userId, sandboxId);
    if (!existing.externalId) {
      return yield* new RelaySandboxControlPlaneError({
        category: "bad_request",
        detail: `Cloud sandbox "${sandboxId}" has no provider instance to snapshot.`,
      });
    }
    const provider = yield* resolveProvider(userId, existing.providerId);
    const driver = yield* buildDriverForProvider(provider, "snapshot");
    const captured = yield* driver
      .snapshot(existing.externalId, name)
      .pipe(Effect.mapError(mapSandboxError));
    const updatedAt = yield* nowIso;
    const next: ManagedSandbox = {
      ...existing,
      snapshotId: captured.snapshotId,
      status: captured.status ?? existing.status,
      updatedAt,
    };
    yield* store.upsertSandbox(userId, next).pipe(Effect.mapError(mapStoreError));
    return { sandbox: next, snapshotId: captured.snapshotId };
  });

  const destroySandbox = Effect.fn("RelaySandboxControlPlane.destroySandbox")(function* (
    userId: string,
    sandboxId: SandboxId,
    force?: boolean,
  ) {
    const existing = yield* requireSandbox(userId, sandboxId);
    if (existing.externalId && existing.status !== "destroyed") {
      const providerOpt = yield* store
        .getProvider(userId, existing.providerId)
        .pipe(Effect.mapError(mapStoreError));
      if (Option.isSome(providerOpt)) {
        const driver = yield* buildDriverForProvider(providerOpt.value, "destroy");
        const destroyEffect = driver
          .destroy(existing.externalId)
          .pipe(Effect.mapError(mapSandboxError));
        yield* force ? Effect.ignore(destroyEffect) : destroyEffect;
      }
    }
    const updatedAt = yield* nowIso;
    yield* store
      .upsertSandbox(userId, {
        ...existing,
        status: "destroyed",
        errorMessage: null,
        updatedAt,
      })
      .pipe(Effect.mapError(mapStoreError));
    return { sandboxId: existing.sandboxId };
  });

  const reconcileSandboxes = Effect.fn("RelaySandboxControlPlane.reconcileSandboxes")(function* (
    userId: string,
    input?: SandboxReconcileInput,
  ) {
    const allProviders = yield* store.listProviders(userId).pipe(Effect.mapError(mapStoreError));
    const providers = input?.providerId
      ? allProviders.filter((entry) => entry.providerId === input.providerId)
      : allProviders;

    let updated = 0;
    let orphansFound = 0;
    const updatedAt = yield* nowIso;

    for (const provider of providers) {
      const driverOpt = yield* buildDriverForProvider(provider, "reconcile").pipe(Effect.option);
      if (Option.isNone(driverOpt)) continue;
      const remoteList = yield* driverOpt.value.list().pipe(Effect.option);
      if (Option.isNone(remoteList)) continue;

      const remoteById = new Map(remoteList.value.map((item) => [item.externalId, item]));
      const localRows = yield* store
        .listSandboxes(userId, { providerId: provider.providerId })
        .pipe(Effect.mapError(mapStoreError));
      const knownExternalIds = new Set<string>();

      for (const row of localRows) {
        if (!row.externalId) continue;
        knownExternalIds.add(row.externalId);
        const remote = remoteById.get(row.externalId);
        if (!remote) {
          if (row.status !== "destroyed") {
            yield* store
              .upsertSandbox(userId, { ...row, status: "destroyed", updatedAt })
              .pipe(Effect.mapError(mapStoreError));
            updated += 1;
          }
          continue;
        }
        const nextEndpoint = remote.endpointUrl ?? row.endpointUrl;
        if (remote.status !== row.status || nextEndpoint !== row.endpointUrl) {
          yield* store
            .upsertSandbox(userId, {
              ...row,
              status: remote.status,
              endpointUrl: nextEndpoint,
              updatedAt,
            })
            .pipe(Effect.mapError(mapStoreError));
          updated += 1;
        }
      }

      for (const remote of remoteList.value) {
        if (!knownExternalIds.has(remote.externalId) && remote.status !== "destroyed") {
          orphansFound += 1;
        }
      }
    }

    const sandboxes = yield* store.listSandboxes(userId).pipe(Effect.mapError(mapStoreError));
    return { updated, orphansFound, sandboxes: [...sandboxes] };
  });

  return RelaySandboxControlPlane.of({
    listProviders,
    upsertProvider,
    deleteProvider,
    testProvider,
    listSandboxes,
    createSandbox,
    pauseSandbox,
    resumeSandbox,
    snapshotSandbox,
    destroySandbox,
    reconcileSandboxes,
  });
});

export const layer = Layer.effect(RelaySandboxControlPlane, make);
