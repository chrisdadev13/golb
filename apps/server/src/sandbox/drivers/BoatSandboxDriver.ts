import {
  type BoatSandboxProviderConfig,
  type ResolvedSandboxSpec,
  SandboxError,
  type SandboxStatus,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import {
  buildSandboxFallbackPairCommand,
  formatBootstrapFailureSummary,
  pairSandboxEndpoint,
  parsePairingTokenFromOutput,
  type SandboxPairingResult,
} from "../sandboxBootstrap.ts";
import type {
  SandboxDriver,
  SandboxDriverCreateInput,
  SandboxDriverExecInput,
  SandboxDriverExecResult,
  SandboxDriverListItem,
  SandboxDriverResumeInput,
} from "../SandboxDriver.ts";

const DEFAULT_BOAT_API_BASE_URL = "https://boat.dev/api/v1";
const POST_BOOTSTRAP_READY_GRACE_MS = 15_000;
const DEFAULT_BOAT_EXEC_TIMEOUT_MS = 10 * 60 * 1000;
const BOAT_EXEC_FAST_POLL_MS = 250;
const BOAT_EXEC_STEADY_POLL_MS = 750;

const BoatCommandId = Schema.Union([Schema.String, Schema.Number]);
const BoatCommandResponse = Schema.Struct({
  processId: Schema.optionalKey(Schema.NullOr(BoatCommandId)),
  pid: Schema.optionalKey(Schema.NullOr(BoatCommandId)),
  id: Schema.optionalKey(Schema.NullOr(BoatCommandId)),
  commandId: Schema.optionalKey(Schema.NullOr(BoatCommandId)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  running: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  stdout: Schema.optionalKey(Schema.NullOr(Schema.String)),
  stderr: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeBoatCommandResponse = Schema.decodeUnknownOption(BoatCommandResponse);

const BoatErrorBody = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Struct({ message: Schema.String })]),
  ),
  message: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});
const decodeBoatErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(BoatErrorBody));

const BOAT_READY_TIMEOUT_MS = 90_000;
const BOAT_READY_POLL_MS = 500;

const BoatSandboxObject = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hostUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BoatSandboxEnvelope = Schema.Struct({
  sandbox: Schema.optionalKey(BoatSandboxObject),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hostUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshotId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const BoatHostResponse = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  hostUrl: Schema.optionalKey(Schema.String),
});

const BoatSnapshotResponse = Schema.Struct({
  snapshot: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  snapshotId: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
});

const BoatListResponse = Schema.Struct({
  sandboxes: Schema.optionalKey(Schema.Array(BoatSandboxObject)),
  data: Schema.optionalKey(Schema.Array(BoatSandboxObject)),
});

function mapSpecToBoatMachine(spec: ResolvedSandboxSpec): string {
  if (spec.preset === "small" || spec.vcpus <= 2) return "small";
  if (spec.preset === "large" || (spec.vcpus > 4 && spec.vcpus <= 8)) return "large";
  if (spec.preset === "xl" || spec.vcpus > 8) return "xlarge";
  return "default";
}

function mapBoatStatus(raw: string | undefined): SandboxStatus {
  switch (raw?.toLowerCase()) {
    case "provisioning":
    case "creating":
    case "starting":
    case "resuming":
      return "creating";
    case "ready":
    case "idle":
    case "running":
      return "running";
    case "stopped":
    case "paused":
    case "sleeping":
    case "snapshotted":
      return "sleeping";
    case "destroying":
    case "deleting":
      return "destroying";
    case "destroyed":
    case "deleted":
      return "destroyed";
    case "failed":
    case "error":
      return "error";
    default:
      return "running";
  }
}

function normalizeHostUrl(res: typeof BoatHostResponse.Type): string | null {
  const raw = res.url ?? res.hostUrl ?? res.host;
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  return `https://${trimmed}`;
}

function isTokenGatedHostUrl(url: string | null): boolean {
  return url !== null && URL.canParse(url) && new URL(url).searchParams.has("_token");
}

export const makeBoatSandboxDriver = Effect.fn("BoatSandboxDriver.make")(function* (
  config: BoatSandboxProviderConfig,
) {
  const http = yield* HttpClient.HttpClient;
  const secrets = yield* SecretResolver.SecretResolver;
  const env = yield* HostProcess.Environment;
  const baseUrl = (config.apiBaseUrl ?? DEFAULT_BOAT_API_BASE_URL).replace(/\/+$/, "");

  // Helpers share the enclosing driver operation's span.
  const resolveApiKey = Effect.fnUntraced(function* (operation: SandboxError["operation"]) {
    const saved = yield* requireSettingsSecret(secrets, config.apiKey).pipe(
      Effect.map((value) => value.trim()),
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "missing_credentials",
            detail: `Could not resolve Boat.dev API key for provider "${config.label}".`,
          }),
      ),
    );
    const key = saved.length > 0 ? saved : (env["BOAT_API_KEY"]?.trim() ?? "");
    if (key.length === 0) {
      return yield* new SandboxError({
        operation,
        code: "missing_credentials",
        detail: `No Boat.dev API key configured for "${config.label}". Add one in Settings → Cloud Machines or set BOAT_API_KEY.`,
      });
    }
    return key;
  });

  const requestJson = Effect.fnUntraced(function* <A>(
    operation: SandboxError["operation"],
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: Schema.Top & { readonly Type: A },
    body?: unknown,
  ): Effect.fn.Return<A, SandboxError> {
    const apiKey = yield* resolveApiKey(operation);
    let req = HttpClientRequest.make(method)(`${baseUrl}${path}`).pipe(
      HttpClientRequest.bearerToken(apiKey),
      HttpClientRequest.acceptJson,
    );
    if (body !== undefined) {
      req = yield* HttpClientRequest.bodyJson(req, body).pipe(
        Effect.mapError(
          () =>
            new SandboxError({
              operation,
              code: "provider_request_failed",
              detail: `Failed to encode Boat.dev request payload for ${operation}.`,
            }),
        ),
      );
    }
    const response = yield* http.execute(req).pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Could not reach Boat.dev API (${new URL(baseUrl).host}).`,
          }),
      ),
    );
    if (response.status >= 400) {
      const rawText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      let bodyDetail = "";
      if (rawText.trim().length > 0) {
        const decodedErr = Option.getOrUndefined(decodeBoatErrorBody(rawText));
        const msg =
          (typeof decodedErr?.error === "string" ? decodedErr.error : decodedErr?.error?.message) ??
          decodedErr?.message ??
          decodedErr?.detail ??
          rawText;
        const compact = msg.replace(/\s+/g, " ").trim();
        if (compact.length > 0) {
          bodyDetail = `: ${compact.slice(0, 240)}`;
        }
      }
      return yield* new SandboxError({
        operation,
        code:
          response.status === 401 || response.status === 403
            ? "missing_credentials"
            : "provider_request_failed",
        detail: `Boat.dev API returned HTTP ${response.status} during ${operation}${bodyDetail}.`,
      });
    }
    if (response.status === 204) {
      return undefined as A;
    }
    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new SandboxError({
            operation,
            code: "provider_request_failed",
            detail: `Boat.dev API returned invalid JSON during ${operation}.`,
          }),
      ),
    );
    const decoded = Schema.decodeUnknownOption(schema as Schema.Codec<A>)(json);
    if (Option.isNone(decoded)) {
      return yield* new SandboxError({
        operation,
        code: "provider_request_failed",
        detail: `Unexpected Boat.dev API payload shape during ${operation}.`,
      });
    }
    return decoded.value;
  });

  // Boat defaults `/host` to a browser cookie-gated `?_token=` proxy URL; `t3 serve` enforces its own auth.
  const exposeHost = (operation: "create" | "resume", externalId: string, port: number) =>
    requestJson(
      operation,
      "POST",
      `/sandboxes/${encodeURIComponent(externalId)}/host`,
      BoatHostResponse,
      { port, public: true },
    ).pipe(
      Effect.catchIf(
        (error) => error.code !== "missing_credentials",
        () =>
          requestJson(
            operation,
            "POST",
            `/sandboxes/${encodeURIComponent(externalId)}/host`,
            BoatHostResponse,
            { port },
          ),
      ),
      Effect.option,
    );

  const launchBootstrapAndPair = Effect.fnUntraced(function* (params: {
    readonly operation: "create" | "resume";
    readonly externalId: string;
    readonly endpointUrl: string | null;
    readonly bootstrapScript: string;
    readonly bootstrapToken: string;
    readonly label: string;
    readonly secretValues?: ReadonlyArray<string> | undefined;
  }): Effect.fn.Return<SandboxPairingResult> {
    const secretsToRedact = [params.bootstrapToken, ...(params.secretValues ?? [])];
    const encodedId = encodeURIComponent(params.externalId);
    const launched = yield* requestJson(
      params.operation,
      "POST",
      `/sandboxes/${encodedId}/commands`,
      Schema.Unknown,
      {
        command: params.bootstrapScript,
        detached: true,
      },
    ).pipe(
      Effect.map((raw) => ({ _tag: "ok" as const, raw })),
      Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
    );
    if (launched._tag === "err") {
      return {
        environmentId: null,
        sessionToken: null,
        failureDetail: `Failed to start sandbox bootstrap: ${launched.error.detail}`,
      };
    }

    if (!params.endpointUrl) {
      return {
        environmentId: null,
        sessionToken: null,
        failureDetail: "Boat.dev did not return a sandbox host URL.",
      };
    }

    const commandMeta = Option.getOrUndefined(decodeBoatCommandResponse(launched.raw));
    const rawProcessId =
      commandMeta?.processId ?? commandMeta?.id ?? commandMeta?.commandId ?? commandMeta?.pid;
    const processId = rawProcessId != null ? String(rawProcessId) : null;

    const readServerLogDetail = () =>
      requestJson(params.operation, "POST", `/sandboxes/${encodedId}/commands`, Schema.Unknown, {
        command: "tail -n 20 /tmp/t3-sandbox.log 2>/dev/null || true",
        detached: false,
      }).pipe(
        Effect.map((raw) => {
          const decoded = Option.getOrUndefined(decodeBoatCommandResponse(raw));
          if (!decoded) return null;
          const combined = [decoded.stderr, decoded.stdout].filter(Boolean).join("\n");
          return formatBootstrapFailureSummary(combined, secretsToRedact);
        }),
        Effect.orElseSucceed(() => null),
      );

    let bootstrapExitedOkAtMs: number | null = null;
    const checkBootstrapFailure =
      processId === null
        ? undefined
        : () =>
            Effect.gen(function* () {
              if (bootstrapExitedOkAtMs !== null) {
                const now = yield* Clock.currentTimeMillis;
                if (now - bootstrapExitedOkAtMs < POST_BOOTSTRAP_READY_GRACE_MS) {
                  return null;
                }
                const logDetail = yield* readServerLogDetail();
                return logDetail
                  ? `t3 server did not become ready after bootstrap finished: ${logDetail}`
                  : "t3 server did not become ready after bootstrap finished.";
              }
              const statusOpt = yield* requestJson(
                params.operation,
                "GET",
                `/sandboxes/${encodedId}/commands/${encodeURIComponent(processId)}`,
                Schema.Unknown,
              ).pipe(Effect.map(decodeBoatCommandResponse), Effect.orElseSucceed(Option.none));
              if (Option.isNone(statusOpt)) return null;
              const status = statusOpt.value;
              if (status.running === false && typeof status.exitCode === "number") {
                if (status.exitCode !== 0) {
                  const combined = [status.stderr, status.stdout].filter(Boolean).join("\n");
                  const summary = formatBootstrapFailureSummary(combined, secretsToRedact);
                  return summary
                    ? `Sandbox bootstrap exited with code ${status.exitCode}: ${summary}`
                    : `Sandbox bootstrap exited with code ${status.exitCode}.`;
                }
                bootstrapExitedOkAtMs = yield* Clock.currentTimeMillis;
              }
              return null;
            });

    const mintFallbackBootstrapToken = () =>
      requestJson(params.operation, "POST", `/sandboxes/${encodedId}/commands`, Schema.Unknown, {
        command: buildSandboxFallbackPairCommand(params.label),
        detached: false,
      }).pipe(
        Effect.map((raw) => {
          const decoded = Option.getOrUndefined(decodeBoatCommandResponse(raw));
          if (!decoded) return null;
          const combined = [decoded.stdout, decoded.stderr].filter(Boolean).join("\n");
          return parsePairingTokenFromOutput(combined);
        }),
        Effect.orElseSucceed(() => null),
      );

    return yield* pairSandboxEndpoint({
      endpointUrl: params.endpointUrl,
      bootstrapToken: params.bootstrapToken,
      label: params.label,
      checkBootstrapFailure,
      readTimeoutDetail: readServerLogDetail,
      mintFallbackBootstrapToken,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));
  });

  const waitUntilReady = Effect.fnUntraced(function* (
    operation: "create" | "resume" | "exec",
    externalId: string,
    timeoutMs = BOAT_READY_TIMEOUT_MS,
  ): Effect.fn.Return<SandboxStatus, SandboxError> {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
    while (true) {
      const res = yield* requestJson(
        operation,
        "GET",
        `/sandboxes/${encodeURIComponent(externalId)}`,
        BoatSandboxEnvelope,
      );
      const box = res.sandbox ?? res;
      const mapped = mapBoatStatus(box.state ?? box.status);
      if (mapped === "running") return mapped;
      if (mapped === "error" || mapped === "destroyed") {
        return yield* new SandboxError({
          operation,
          code: "bootstrap_failed",
          detail: `Boat.dev sandbox entered "${mapped}" state while waiting to become ready.`,
        });
      }
      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) {
        return yield* new SandboxError({
          operation,
          code: "bootstrap_failed",
          detail: `Timed out waiting for Boat.dev sandbox to become ready (still ${mapped}).`,
        });
      }
      yield* Effect.sleep(`${BOAT_READY_POLL_MS} millis`);
    }
  });

  const create = Effect.fn("BoatSandboxDriver.create")(function* (input: SandboxDriverCreateInput) {
    const created = yield* requestJson("create", "POST", "/sandboxes", BoatSandboxEnvelope, {
      name: input.sandboxId,
      machine: mapSpecToBoatMachine(input.spec),
      ttlSeconds: input.spec.maxLifetimeMinutes * 60,
      ...(config.defaultEnvironment ? { environment: config.defaultEnvironment } : {}),
      ...(input.spec.snapshotId ? { snapshotId: input.spec.snapshotId } : {}),
      ...(input.spec.region ? { region: input.spec.region } : {}),
    });
    const box = created.sandbox ?? created;
    const externalId = box.id ?? input.sandboxId;
    let initialStatus = mapBoatStatus(box.state ?? box.status);

    const hostRes = input.skipBootstrap
      ? Option.none()
      : yield* exposeHost("create", externalId, input.t3Port);

    const endpointUrl = Option.match(hostRes, {
      onNone: () => box.hostUrl ?? box.url ?? null,
      onSome: (res) => normalizeHostUrl(res) ?? box.hostUrl ?? box.url ?? null,
    });

    if (input.skipBootstrap) {
      if (initialStatus === "creating") {
        initialStatus = yield* waitUntilReady("create", externalId);
      }
      return {
        externalId,
        status: initialStatus,
        endpointUrl,
        snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      };
    }

    const paired = yield* launchBootstrapAndPair({
      operation: "create",
      externalId,
      endpointUrl,
      bootstrapScript: input.bootstrapScript,
      bootstrapToken: input.bootstrapToken,
      label: input.label,
      secretValues: input.secretValues,
    });

    return {
      externalId,
      status: mapBoatStatus(box.state ?? box.status),
      endpointUrl,
      snapshotId: box.snapshotId ?? input.spec.snapshotId ?? null,
      environmentId: paired.environmentId,
      sessionToken: paired.sessionToken,
      ...(paired.failureDetail ? { pairingError: paired.failureDetail } : {}),
    };
  });

  const status = Effect.fn("BoatSandboxDriver.status")(function* (externalId: string) {
    const res = yield* requestJson(
      "status",
      "GET",
      `/sandboxes/${encodeURIComponent(externalId)}`,
      BoatSandboxEnvelope,
    );
    const box = res.sandbox ?? res;
    return {
      externalId: box.id ?? externalId,
      status: mapBoatStatus(box.state ?? box.status),
      endpointUrl: box.hostUrl ?? box.url ?? null,
      snapshotId: box.snapshotId ?? null,
    };
  });

  const pause = Effect.fn("BoatSandboxDriver.pause")(function* (externalId: string) {
    const res = yield* requestJson(
      "pause",
      "POST",
      `/sandboxes/${encodeURIComponent(externalId)}/stop`,
      BoatSandboxEnvelope,
      { force: false },
    );
    const box = res.sandbox ?? res;
    return {
      externalId: box.id ?? externalId,
      status: "sleeping" as const,
      endpointUrl: box.hostUrl ?? box.url ?? null,
      snapshotId: box.snapshotId ?? null,
    };
  });

  const resume = Effect.fn("BoatSandboxDriver.resume")(function* (
    externalId: string,
    input?: SandboxDriverResumeInput,
  ) {
    const res = yield* requestJson(
      "resume",
      "POST",
      `/sandboxes/${encodeURIComponent(externalId)}/resume`,
      BoatSandboxEnvelope,
      input?.maxLifetimeMinutes !== undefined ? { ttlSeconds: input.maxLifetimeMinutes * 60 } : {},
    );
    const box = res.sandbox ?? res;
    const resumedId = box.id ?? externalId;
    let resumedStatus = mapBoatStatus(box.state ?? box.status);
    if (resumedStatus === "creating") {
      resumedStatus = yield* waitUntilReady("resume", resumedId);
    }
    let endpointUrl = box.hostUrl ?? box.url ?? null;
    if ((endpointUrl === null || isTokenGatedHostUrl(endpointUrl)) && input?.t3Port !== undefined) {
      const hostRes = yield* exposeHost("resume", resumedId, input.t3Port);
      endpointUrl = Option.match(hostRes, {
        onNone: () => endpointUrl,
        onSome: (host) => normalizeHostUrl(host) ?? endpointUrl,
      });
    }
    const paired: SandboxPairingResult =
      input?.bootstrapScript && input.bootstrapToken
        ? yield* launchBootstrapAndPair({
            operation: "resume",
            externalId: resumedId,
            endpointUrl,
            bootstrapScript: input.bootstrapScript,
            bootstrapToken: input.bootstrapToken,
            label: input.label ?? config.label,
            secretValues: input.secretValues,
          })
        : endpointUrl && input?.bootstrapToken
          ? yield* pairSandboxEndpoint({
              endpointUrl,
              bootstrapToken: input.bootstrapToken,
              label: input.label ?? config.label,
            }).pipe(Effect.provideService(HttpClient.HttpClient, http))
          : { environmentId: null, sessionToken: null };
    return {
      externalId: resumedId,
      status: resumedStatus,
      endpointUrl,
      snapshotId: box.snapshotId ?? null,
      environmentId: paired.environmentId,
      sessionToken: paired.sessionToken,
      ...(paired.failureDetail ? { pairingError: paired.failureDetail } : {}),
    };
  });

  const isBoatCommandFinished = (status: typeof BoatCommandResponse.Type | undefined): boolean => {
    if (!status) return false;
    if (status.running === false || typeof status.exitCode === "number") return true;
    const state = status.status?.toLowerCase();
    return state === "completed" || state === "failed" || state === "exited" || state === "killed";
  };

  const ensureRunningBeforeExec = Effect.fnUntraced(function* (
    externalId: string,
  ): Effect.fn.Return<void, SandboxError> {
    const encodedId = encodeURIComponent(externalId);
    const res = yield* requestJson("exec", "GET", `/sandboxes/${encodedId}`, BoatSandboxEnvelope);
    const box = res.sandbox ?? res;
    const mapped = mapBoatStatus(box.state ?? box.status);
    if (mapped === "running") return;
    if (mapped === "sleeping" || mapped === "stopped") {
      yield* requestJson("exec", "POST", `/sandboxes/${encodedId}/resume`, BoatSandboxEnvelope, {});
      yield* waitUntilReady("exec", externalId);
      return;
    }
    yield* waitUntilReady("exec", externalId);
  });

  const exec = Effect.fn("BoatSandboxDriver.exec")(function* (
    externalId: string,
    input: SandboxDriverExecInput,
  ): Effect.fn.Return<SandboxDriverExecResult, SandboxError> {
    const encodedId = encodeURIComponent(externalId);
    const timeoutMs = input.timeoutMs ?? DEFAULT_BOAT_EXEC_TIMEOUT_MS;
    const launchCommand = () =>
      requestJson("exec", "POST", `/sandboxes/${encodedId}/commands`, Schema.Unknown, {
        command: input.script,
        detached: input.synchronous !== true,
      });
    const started = yield* launchCommand().pipe(
      Effect.catchIf(
        (error) =>
          error.code === "provider_request_failed" &&
          /HTTP (?:400|409|503)/i.test(error.detail) &&
          /not ready|not running|provision|starting|creating|resuming|paused|sleeping|stopped|suspended|hibernat/i.test(
            error.detail,
          ),
        () => ensureRunningBeforeExec(externalId).pipe(Effect.andThen(launchCommand())),
      ),
    );
    const initial = Option.getOrUndefined(decodeBoatCommandResponse(started));
    const rawProcessId = initial?.processId ?? initial?.id ?? initial?.commandId ?? initial?.pid;
    const processId = rawProcessId != null ? String(rawProcessId) : null;

    if (processId === null || isBoatCommandFinished(initial)) {
      return {
        exitCode: initial?.exitCode ?? 0,
        stdout: initial?.stdout ?? "",
        stderr: initial?.stderr ?? "",
        timedOut: false,
      };
    }

    const encodedPid = encodeURIComponent(processId);
    const killRemoteProcess = requestJson(
      "exec",
      "DELETE",
      `/sandboxes/${encodedId}/commands/${encodedPid}`,
      Schema.Unknown,
    ).pipe(Effect.ignore);

    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
    let pollCount = 0;

    return yield* Effect.gen(function* () {
      while (true) {
        const delayMs = pollCount < 8 ? BOAT_EXEC_FAST_POLL_MS : BOAT_EXEC_STEADY_POLL_MS;
        yield* Effect.sleep(`${delayMs} millis`);
        pollCount += 1;

        const rawStatus = yield* requestJson(
          "exec",
          "GET",
          `/sandboxes/${encodedId}/commands/${encodedPid}`,
          Schema.Unknown,
        );
        const status = Option.getOrUndefined(decodeBoatCommandResponse(rawStatus));
        if (isBoatCommandFinished(status)) {
          return {
            exitCode: status?.exitCode ?? 0,
            stdout: status?.stdout ?? "",
            stderr: status?.stderr ?? "",
            timedOut: false,
          };
        }

        const now = yield* Clock.currentTimeMillis;
        if (now >= deadline) {
          yield* killRemoteProcess;
          return {
            exitCode: 124,
            stdout: status?.stdout ?? "",
            stderr:
              status?.stderr ??
              `Command timed out after ${Math.round(timeoutMs / 1000)}s in Boat.dev sandbox.`,
            timedOut: true,
          };
        }
      }
    }).pipe(Effect.onInterrupt(() => killRemoteProcess));
  });

  const runCommand = Effect.fn("BoatSandboxDriver.runCommand")(function* (
    externalId: string,
    script: string,
  ) {
    const result = yield* exec(externalId, {
      script,
      timeoutMs: 600_000,
    });
    if (result.timedOut || result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout || "Snapshot setup command failed.")
        .trim()
        .slice(0, 300);
      return yield* new SandboxError({
        operation: "bakeBaseSnapshot",
        code: "bootstrap_failed",
        detail: result.timedOut
          ? `Base snapshot setup timed out in Boat.dev sandbox: ${detail}`
          : `Base snapshot setup exited with code ${result.exitCode}: ${detail}`,
      });
    }
  });

  const snapshot = Effect.fn("BoatSandboxDriver.snapshot")(function* (
    externalId: string,
    name?: string,
  ) {
    const res = yield* requestJson("snapshot", "POST", "/saved-snapshots", BoatSnapshotResponse, {
      sandboxId: externalId,
      ...(name ? { name } : {}),
    });
    const snapshotId = res.snapshot?.id ?? res.snapshotId ?? res.id;
    if (!snapshotId) {
      return yield* new SandboxError({
        operation: "snapshot",
        code: "provider_request_failed",
        detail: "Boat.dev API did not return a snapshot id.",
      });
    }
    return { snapshotId };
  });

  const destroy = Effect.fn("BoatSandboxDriver.destroy")(function* (externalId: string) {
    yield* requestJson(
      "destroy",
      "DELETE",
      `/sandboxes/${encodeURIComponent(externalId)}`,
      Schema.Unknown,
    ).pipe(
      Effect.catchTags({
        SandboxError: (error) =>
          error.detail.includes("HTTP 404") ? Effect.void : Effect.fail(error),
      }),
    );
  });

  const list = Effect.fn("BoatSandboxDriver.list")(function* () {
    const res = yield* requestJson("list", "GET", "/sandboxes", BoatListResponse);
    const items = res.sandboxes ?? res.data ?? [];
    return items.map((box): SandboxDriverListItem => ({
      externalId: box.id,
      name: box.name ?? null,
      status: mapBoatStatus(box.state ?? box.status),
      endpointUrl: box.hostUrl ?? box.url ?? null,
    }));
  });

  const test = Effect.fn("BoatSandboxDriver.test")(function* () {
    const res = yield* requestJson("test", "GET", "/sandboxes?limit=1", BoatListResponse);
    const count = (res.sandboxes ?? res.data ?? []).length;
    return {
      ok: true,
      accountLabel: null,
      detail: `Connected to Boat.dev API (${count} sandbox${count === 1 ? "" : "es"} visible).`,
    };
  });

  return {
    create,
    status,
    pause,
    resume,
    snapshot,
    destroy,
    list,
    test,
    runCommand,
    exec,
  } satisfies SandboxDriver;
});
